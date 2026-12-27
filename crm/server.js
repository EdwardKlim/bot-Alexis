// Servidor del CRM de camisetas: entrega la página y guarda los datos en un archivo JSON.
// Sin dependencias externas. Requiere las variables CRM_USUARIO y CRM_PASSWORD.
// Puente con WhatsApp: CLAVE_PUENTE (la misma que en el bot), BOT_URL, WHATSAPP_TOKEN, PHONE_NUMBER_ID.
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
const CLAVE_PUENTE = process.env.CLAVE_PUENTE || "";
const BOT_URL = (process.env.BOT_URL || "").replace(/\/+$/, "");
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN || "";
const PHONE_NUMBER_ID = process.env.PHONE_NUMBER_ID || "";
const GRAPH_VERSION = process.env.GRAPH_VERSION || "v25.0";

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

// ---------- WhatsApp: mensajes que entran (desde el bot) y mensajes que se envían (desde el CRM) ----------

function claveDePuenteValida(req) {
  if (!CLAVE_PUENTE) return false;
  return crypto.timingSafeEqual(huella(req.headers["x-clave-puente"] || ""), huella(CLAVE_PUENTE));
}

// Id estable por mensaje de WhatsApp: así el mismo mensaje no se guarda dos veces
function idDeMensaje(idWhatsapp) {
  return "w_" + crypto.createHash("sha256").update(String(idWhatsapp)).digest("hex").slice(0, 40);
}

function guardarMensaje({ id, tel, de, texto, fecha }) {
  const clave = id ? idDeMensaje(id) : "m_" + Date.now().toString(36) + crypto.randomBytes(3).toString("hex");
  const ruta = "mensajes/" + clave;
  if (Object.prototype.hasOwnProperty.call(documentos, ruta)) return false;
  documentos[ruta] = { tel, de, texto, fecha };
  guardarEnDisco();
  return true;
}

function mensajeEntranteValido(c) {
  const tel = String(c.tel || "").replace(/\D/g, "");
  const texto = String(c.texto || "").slice(0, 4000);
  if (!tel || !texto) throw new ErrorHttp(400, "Faltan el teléfono o el texto.");
  const de = ["Cliente", "Yo", "Bot"].includes(c.de) ? c.de : "Cliente";
  const fecha = Number.isNaN(Date.parse(c.fecha)) ? new Date().toISOString() : new Date(c.fecha).toISOString();
  return { id: c.id ? String(c.id).slice(0, 200) : null, tel, de, texto, fecha };
}

async function enviarWhatsapp(tel, texto) {
  if (!WHATSAPP_TOKEN || !PHONE_NUMBER_ID) {
    throw new ErrorHttp(500, "Falta configurar WHATSAPP_TOKEN o PHONE_NUMBER_ID en el CRM.");
  }
  const res = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${PHONE_NUMBER_ID}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", to: tel, type: "text", text: { body: texto } }),
    signal: AbortSignal.timeout(15000),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ErrorHttp(502, "WhatsApp no envió el mensaje: " + (j.error?.message || "error " + res.status));
  }
  return j.messages?.[0]?.id || null;
}

// Avisa al bot para que se quede callado con esa clienta, como cuando la atiende una persona
function avisarPausaAlBot(tel) {
  if (!BOT_URL || !CLAVE_PUENTE) return;
  fetch(BOT_URL + "/crm/pausa", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Clave-Puente": CLAVE_PUENTE },
    body: JSON.stringify({ tel }),
    signal: AbortSignal.timeout(8000),
  })
    .then((r) => {
      if (!r.ok) console.error("PAUSA_BOT_ERROR", r.status);
    })
    .catch((e) => console.error("PAUSA_BOT_FALLO", e.message));
}

const servidor = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");

    if (url.pathname === "/healthz") {
      return responder(res, 200, "text/plain; charset=utf-8", "ok");
    }

    // El bot manda aquí cada mensaje, con la clave compartida (sin usuario y contraseña)
    if (req.method === "POST" && url.pathname === "/api/whatsapp/entrante") {
      if (!claveDePuenteValida(req)) return responderJson(res, 401, { error: "Clave no válida." });
      const datos = mensajeEntranteValido(await leerCuerpo(req));
      guardarMensaje(datos);
      return responderJson(res, 200, { ok: true });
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

    // El equipo escribe desde el CRM: sale por la API de WhatsApp y el bot se queda callado con esa clienta
    if (req.method === "POST" && url.pathname === "/api/whatsapp/enviar") {
      const cuerpo = await leerCuerpo(req);
      const tel = String(cuerpo.tel || "").replace(/\D/g, "");
      const texto = String(cuerpo.texto || "").trim().slice(0, 4000);
      if (!tel || !texto) throw new ErrorHttp(400, "Falta el teléfono o el mensaje.");
      const idWhatsapp = await enviarWhatsapp(tel, texto);
      guardarMensaje({ id: idWhatsapp, tel, de: "Yo", texto, fecha: new Date().toISOString() });
      avisarPausaAlBot(tel);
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
