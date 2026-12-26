// Servidor del CRM de camisetas: entrega la página y guarda los datos en un archivo JSON.
// Sin dependencias externas. Requiere las variables CRM_USUARIO y CRM_PASSWORD.
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR || "/data";
const DATA_FILE = path.join(DATA_DIR, "crm.json");
const USUARIO = process.env.CRM_USUARIO || "";
const PASSWORD = process.env.CRM_PASSWORD || "";
const MAX_CUERPO = 2 * 1024 * 1024;
const RUTA_VALIDA = /^[A-Za-z0-9_-]{1,80}(\/[A-Za-z0-9_-]{1,80})?$/;

if (!USUARIO || !PASSWORD) {
  console.error("Faltan las variables CRM_USUARIO y CRM_PASSWORD. El CRM no arranca sin ellas.");
  process.exit(1);
}

const HTML = fs.readFileSync(path.join(__dirname, "index.html"));

// Todos los datos viven en un objeto: { "pedidos/x1": {...}, "config/listas": {...} }
let documentos = {};
try {
  documentos = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
} catch (e) {
  if (e.code !== "ENOENT") throw e;
}

function guardarEnDisco() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DATA_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(documentos));
  fs.renameSync(tmp, DATA_FILE);
}

class ErrorHttp extends Error {
  constructor(status, mensaje) {
    super(mensaje);
    this.status = status;
  }
}

const huella = (texto) => crypto.createHash("sha256").update(String(texto)).digest();
const USUARIO_HUELLA = huella(USUARIO);
const PASSWORD_HUELLA = huella(PASSWORD);

function autorizado(req) {
  const cabecera = req.headers.authorization || "";
  if (!cabecera.startsWith("Basic ")) return false;
  const texto = Buffer.from(cabecera.slice(6), "base64").toString("utf8");
  const sep = texto.indexOf(":");
  if (sep < 0) return false;
  const usuarioOk = crypto.timingSafeEqual(huella(texto.slice(0, sep)), USUARIO_HUELLA);
  const passOk = crypto.timingSafeEqual(huella(texto.slice(sep + 1)), PASSWORD_HUELLA);
  return usuarioOk && passOk;
}

function responder(res, status, tipo, cuerpo, extra = {}) {
  res.writeHead(status, {
    "Content-Type": tipo,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extra,
  });
  res.end(cuerpo);
}

function responderJson(res, status, objeto) {
  responder(res, status, "application/json; charset=utf-8", JSON.stringify(objeto));
}

function leerCuerpo(req) {
  return new Promise((resolver, rechazar) => {
    const trozos = [];
    let total = 0;
    req.on("data", (trozo) => {
      total += trozo.length;
      if (total > MAX_CUERPO) {
        rechazar(new ErrorHttp(413, "Los datos son demasiado grandes."));
        req.destroy();
        return;
      }
      trozos.push(trozo);
    });
    req.on("end", () => {
      try {
        resolver(JSON.parse(Buffer.concat(trozos).toString("utf8") || "{}"));
      } catch (e) {
        rechazar(new ErrorHttp(400, "Los datos no son JSON válido."));
      }
    });
    req.on("error", rechazar);
  });
}

function rutaValida(ruta) {
  if (typeof ruta !== "string" || !RUTA_VALIDA.test(ruta)) {
    throw new ErrorHttp(400, "Ruta no válida.");
  }
  return ruta;
}

// Sin barra: colección (todos sus documentos). Con barra: un documento.
function leer(ruta) {
  if (!ruta.includes("/")) {
    const prefijo = ruta + "/";
    const docs = Object.keys(documentos)
      .filter((k) => k.startsWith(prefijo))
      .map((k) => ({ id: k.slice(prefijo.length), data: documentos[k] }));
    return { tipo: "coleccion", docs };
  }
  const existe = Object.prototype.hasOwnProperty.call(documentos, ruta);
  return { tipo: "doc", existe, data: existe ? documentos[ruta] : null };
}

function escribir(ruta, op, datos) {
  if (!ruta.includes("/")) {
    throw new ErrorHttp(400, "Hay que escribir en un documento, no en una colección.");
  }
  if (op === "delete") {
    delete documentos[ruta];
  } else {
    if (!datos || typeof datos !== "object" || Array.isArray(datos)) {
      throw new ErrorHttp(400, "Datos no válidos.");
    }
    if (op === "set") {
      documentos[ruta] = datos;
    } else if (op === "update") {
      if (!Object.prototype.hasOwnProperty.call(documentos, ruta)) {
        throw new ErrorHttp(404, "El documento no existe.");
      }
      documentos[ruta] = { ...documentos[ruta], ...datos };
    } else {
      throw new ErrorHttp(400, "Operación no válida.");
    }
  }
  guardarEnDisco();
}

const servidor = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");

    if (url.pathname === "/healthz") {
      return responder(res, 200, "text/plain; charset=utf-8", "ok");
    }

    if (!autorizado(req)) {
      await new Promise((r) => setTimeout(r, 1000));
      return responder(res, 401, "text/plain; charset=utf-8", "Hace falta usuario y contraseña.", {
        "WWW-Authenticate": 'Basic realm="CRM", charset="UTF-8"',
      });
    }

    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      return responder(res, 200, "text/html; charset=utf-8", HTML);
    }

    if (req.method === "GET" && url.pathname === "/api/leer") {
      const ruta = rutaValida(url.searchParams.get("path"));
      return responderJson(res, 200, leer(ruta));
    }

    if (req.method === "POST" && url.pathname === "/api/escribir") {
      const cuerpo = await leerCuerpo(req);
      const ruta = rutaValida(cuerpo.path);
      if (!["set", "update", "delete"].includes(cuerpo.op)) {
        throw new ErrorHttp(400, "Operación no válida.");
      }
      escribir(ruta, cuerpo.op, cuerpo.data);
      return responderJson(res, 200, { ok: true });
    }

    return responder(res, 404, "text/plain; charset=utf-8", "No encontrado.");
  } catch (e) {
    if (!(e instanceof ErrorHttp)) console.error("Error interno:", e.message);
    if (res.headersSent) return;
    const status = e instanceof ErrorHttp ? e.status : 500;
    const mensaje = e instanceof ErrorHttp ? e.message : "Error interno del servidor.";
    responderJson(res, status, { error: mensaje });
  }
});

servidor.listen(PORT, () => console.log(`CRM escuchando en el puerto ${PORT}`));
