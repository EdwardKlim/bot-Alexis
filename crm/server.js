// Servidor del CRM de camisetas: entrega la página y guarda los datos en un archivo JSON.
// Sin dependencias externas. Requiere las variables CRM_USUARIO y CRM_PASSWORD.
// Puente con WhatsApp: CLAVE_PUENTE (la misma que en el bot), BOT_URL, WHATSAPP_TOKEN, PHONE_NUMBER_ID.
// Canales de Meta (Messenger e Instagram): META_APP_ID, META_APP_SECRET, META_VERIFY_TOKEN, PUBLIC_URL y, si se usa, META_LOGIN_CONFIG_ID.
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
// Fotos, videos y audios que llegan por WhatsApp (el límite de WhatsApp para video y audio es 16 MB)
const MAX_ARCHIVO = 20 * 1024 * 1024;
const CARPETA_ARCHIVOS = path.join(DATA_DIR, "archivos");
const EXTENSION_ARCHIVO = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "video/mp4": "mp4", "video/3gpp": "3gp", "audio/ogg": "ogg", "audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/aac": "aac", "audio/amr": "amr" };
const MIME_ARCHIVO = Object.fromEntries(Object.entries(EXTENSION_ARCHIVO).map(([mime, ext]) => [ext, mime]));
const RUTA_VALIDA = /^[A-Za-z0-9_-]{1,80}(\/[A-Za-z0-9_-]{1,80})?$/;
const CLAVE_PUENTE = process.env.CLAVE_PUENTE || "";
const BOT_URL = (process.env.BOT_URL || "").replace(/\/+$/, "");
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN || "";
const PHONE_NUMBER_ID = process.env.PHONE_NUMBER_ID || "";
const GRAPH_VERSION = process.env.GRAPH_VERSION || "v25.0";
// Canales de Meta (Messenger e Instagram)
const META_APP_ID = process.env.META_APP_ID || "";
const META_APP_SECRET = process.env.META_APP_SECRET || "";
const META_VERIFY_TOKEN = process.env.META_VERIFY_TOKEN || "";
const META_LOGIN_CONFIG_ID = process.env.META_LOGIN_CONFIG_ID || "";
const PUBLIC_URL = (process.env.PUBLIC_URL || "https://crm.arakneec.com").replace(/\/+$/, "");
const CANALES_FILE = path.join(DATA_DIR, "canales.json");
// Direcciones de Meta. Solo se cambian para pruebas locales con un servidor falso.
const GRAPH_BASE = (process.env.GRAPH_BASE || "https://graph.facebook.com").replace(/\/+$/, "");
const DIALOGO_BASE = (process.env.DIALOGO_BASE || "https://www.facebook.com").replace(/\/+$/, "");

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

// Cuerpo tal cual llega (hace falta para comprobar la firma que manda Meta)
function leerCrudo(req) {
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
    req.on("end", () => resolver(Buffer.concat(trozos)));
    req.on("error", rechazar);
  });
}

// Archivo tal cual llega (foto, video o audio)
function leerArchivo(req) {
  return new Promise((resolver, rechazar) => {
    const trozos = [];
    let total = 0;
    req.on("data", (trozo) => {
      total += trozo.length;
      if (total > MAX_ARCHIVO) {
        rechazar(new ErrorHttp(413, "El archivo es demasiado grande."));
        req.destroy();
        return;
      }
      trozos.push(trozo);
    });
    req.on("end", () => resolver(Buffer.concat(trozos)));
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

function guardarMensaje({ id, tel, de, texto, fecha, nombre, tipo, archivo }) {
  const clave = id ? idDeMensaje(id) : "m_" + Date.now().toString(36) + crypto.randomBytes(3).toString("hex");
  const ruta = "mensajes/" + clave;
  if (Object.prototype.hasOwnProperty.call(documentos, ruta)) return false;
  const dato = { tel, de, texto, fecha };
  if (nombre) dato.nombre = nombre;
  if (archivo) Object.assign(dato, { tipo, archivo });
  documentos[ruta] = dato;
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

// ---------- Canales de Meta: Messenger e Instagram ----------
// Los tokens se guardan solo en canales.json del servidor. Nunca se envían al navegador.
const PERMISOS_MENSAJES = [
  "pages_show_list",
  "pages_messaging",
  "pages_manage_metadata",
  "pages_read_engagement",
  "business_management",
  "instagram_basic",
  "instagram_manage_messages",
];
const VIGENCIA_ESTADO_MS = 10 * 60 * 1000;
const estadosOauth = new Map(); // state -> { creado }

let canales = { usuario: null, paginas: [] };
try {
  canales = { ...canales, ...JSON.parse(fs.readFileSync(CANALES_FILE, "utf8")) };
} catch (e) {
  if (e.code !== "ENOENT") throw e;
}

function guardarCanales() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = CANALES_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(canales), { mode: 0o600 });
  fs.renameSync(tmp, CANALES_FILE);
}

function nuevoEstadoOauth() {
  const ahora = Date.now();
  for (const [clave, v] of estadosOauth) {
    if (ahora - v.creado > VIGENCIA_ESTADO_MS) estadosOauth.delete(clave);
  }
  const state = crypto.randomBytes(24).toString("hex");
  estadosOauth.set(state, { creado: ahora });
  return state;
}

// Cada estado sirve una sola vez y caduca a los 10 minutos
function consumirEstadoOauth(state) {
  const v = estadosOauth.get(state);
  estadosOauth.delete(state);
  return Boolean(v) && Date.now() - v.creado <= VIGENCIA_ESTADO_MS;
}

function pruebaSecreto(token) {
  return crypto.createHmac("sha256", META_APP_SECRET).update(token).digest("hex");
}

// Llamada a la API de Meta. Si Meta responde con error, se muestra su mensaje.
async function graph(metodo, ruta, { token, params = {}, cuerpo } = {}) {
  if (!META_APP_ID || !META_APP_SECRET) {
    throw new ErrorHttp(412, "Faltan META_APP_ID y META_APP_SECRET en el CRM.");
  }
  const url = new URL(`${GRAPH_BASE}/${GRAPH_VERSION}/${ruta}`);
  for (const [clave, valor] of Object.entries(params)) url.searchParams.set(clave, String(valor));
  if (token) {
    url.searchParams.set("access_token", token);
    url.searchParams.set("appsecret_proof", pruebaSecreto(token));
  }
  const opciones = { method: metodo, signal: AbortSignal.timeout(20000) };
  if (cuerpo) {
    opciones.method = "POST";
    opciones.headers = { "Content-Type": "application/json" };
    opciones.body = JSON.stringify(cuerpo);
  }
  let res;
  try {
    res = await fetch(url, opciones);
  } catch (e) {
    throw new ErrorHttp(502, "No se pudo conectar con Meta. Inténtalo de nuevo.");
  }
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.error) {
    throw new ErrorHttp(502, "Meta respondió: " + (j.error?.message || "error " + res.status));
  }
  return j;
}

function urlDeInicioSesion(state) {
  const u = new URL(`${DIALOGO_BASE}/${GRAPH_VERSION}/dialog/oauth`);
  u.searchParams.set("client_id", META_APP_ID);
  u.searchParams.set("redirect_uri", PUBLIC_URL + "/api/canales/callback");
  u.searchParams.set("state", state);
  u.searchParams.set("response_type", "code");
  if (META_LOGIN_CONFIG_ID) {
    u.searchParams.set("config_id", META_LOGIN_CONFIG_ID);
  } else {
    u.searchParams.set("scope", PERMISOS_MENSAJES.join(","));
  }
  return u.toString();
}

// Hace que Meta envíe los mensajes de la página a este servidor
async function suscribirPagina(p) {
  try {
    await graph("POST", `${p.id}/subscribed_apps`, {
      token: p.token,
      params: { subscribed_fields: "messages,messaging_postbacks" },
    });
  } catch (e) {
    console.error("SUSCRIPCION_FALLO", e.message);
  }
}

// Trae las páginas (y cuentas de Instagram) que la persona eligió al dar permiso
async function sincronizarPaginas() {
  const usuario = canales.usuario;
  if (!usuario?.token) throw new ErrorHttp(409, "Primero conecta tu cuenta de Facebook.");
  if (usuario.expira && Date.now() > usuario.expira) {
    throw new ErrorHttp(409, "La conexión con Meta venció. Vuelve a conectar.");
  }
  const j = await graph("GET", "me/accounts", {
    token: usuario.token,
    params: { fields: "id,name,access_token,instagram_business_account{id,username}", limit: 100 },
  });
  const anteriores = new Map(canales.paginas.map((p) => [p.id, p]));
  canales.paginas = (j.data || [])
    .filter((p) => p.access_token)
    .map((p) => ({
      id: p.id,
      nombre: p.name || "",
      token: p.access_token,
      ig: p.instagram_business_account
        ? { id: p.instagram_business_account.id, usuario: p.instagram_business_account.username || "" }
        : null,
      conectadaEn: anteriores.get(p.id)?.conectadaEn || new Date().toISOString(),
    }));
  for (const p of canales.paginas) await suscribirPagina(p);
  guardarCanales();
  return canales.paginas.length;
}

// Cambia el código de Meta por un token de larga duración y guarda las páginas
async function completarConexion(code) {
  const corto = await graph("GET", "oauth/access_token", {
    params: {
      client_id: META_APP_ID,
      client_secret: META_APP_SECRET,
      redirect_uri: PUBLIC_URL + "/api/canales/callback",
      code,
    },
  });
  const largo = await graph("GET", "oauth/access_token", {
    params: {
      grant_type: "fb_exchange_token",
      client_id: META_APP_ID,
      client_secret: META_APP_SECRET,
      fb_exchange_token: corto.access_token,
    },
  });
  const persona = await graph("GET", "me", { token: largo.access_token, params: { fields: "id,name" } });
  canales.usuario = {
    token: largo.access_token,
    nombre: persona.name || "",
    expira: largo.expires_in ? Date.now() + Number(largo.expires_in) * 1000 : null,
    conectadoEn: new Date().toISOString(),
  };
  await sincronizarPaginas();
}

// Trae las conversaciones que ya existían en la página (Messenger y, si hay, Instagram)
async function importarConversaciones(pagina) {
  const plataformas = [{ canal: "fb", plataforma: "messenger" }];
  if (pagina.ig) plataformas.push({ canal: "ig", plataforma: "instagram" });
  let nuevos = 0;
  for (const { canal, plataforma } of plataformas) {
    const j = await graph("GET", `${pagina.id}/conversations`, {
      token: pagina.token,
      params: {
        platform: plataforma,
        fields: "participants,messages.limit(10){id,message,from,created_time}",
        limit: 25,
      },
    });
    for (const conv of j.data || []) {
      const cliente = (conv.participants?.data || []).find(
        (x) => x.id !== pagina.id && x.id !== pagina.ig?.id
      );
      if (!cliente) continue;
      const tel = `${canal}:${pagina.id}:${cliente.id}`;
      for (const m of conv.messages?.data || []) {
        if (!m.message) continue;
        const yo = m.from?.id === pagina.id || (pagina.ig && m.from?.id === pagina.ig.id);
        const guardado = guardarMensaje({
          id: m.id,
          tel,
          de: yo ? "Yo" : "Cliente",
          texto: String(m.message).slice(0, 4000),
          fecha: m.created_time || new Date().toISOString(),
          nombre: yo ? "" : String(cliente.name || cliente.username || "").slice(0, 120),
        });
        if (guardado) nuevos++;
      }
    }
  }
  return nuevos;
}

// Envía un mensaje a un cliente de Messenger o Instagram con el token de la página
async function enviarMeta(tel, texto) {
  const [, paginaId, psid] = tel.split(":");
  const pagina = canales.paginas.find((p) => p.id === paginaId);
  if (!pagina) throw new ErrorHttp(404, "Esa página ya no está conectada.");
  const j = await graph("POST", "me/messages", {
    token: pagina.token,
    cuerpo: { recipient: { id: psid }, messaging_type: "RESPONSE", message: { text: texto } },
  });
  return j.message_id || null;
}

// Lo que ve el navegador: sin tokens
function vistaCanales() {
  return {
    configurado: Boolean(META_APP_ID && META_APP_SECRET),
    whatsapp: { conectado: Boolean(WHATSAPP_TOKEN && PHONE_NUMBER_ID) },
    facebook: { conectado: Boolean(canales.usuario), nombre: canales.usuario?.nombre || "" },
    paginas: canales.paginas.map((p) => ({
      id: p.id,
      nombre: p.nombre,
      ig: p.ig ? { id: p.ig.id, usuario: p.ig.usuario } : null,
    })),
  };
}

function firmaValida(req, crudo) {
  if (!META_APP_SECRET) return false;
  const firma = String(req.headers["x-hub-signature-256"] || "");
  const esperada = "sha256=" + crypto.createHmac("sha256", META_APP_SECRET).update(crudo).digest("hex");
  const a = Buffer.from(firma);
  const b = Buffer.from(esperada);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Mensajes que llegan por webhook: de Messenger ("page") o de Instagram ("instagram")
function procesarEventosMeta(cuerpo) {
  const objeto = cuerpo.object;
  if (objeto !== "page" && objeto !== "instagram") return;
  for (const entrada of cuerpo.entry || []) {
    const pagina =
      objeto === "instagram"
        ? canales.paginas.find((p) => p.ig && p.ig.id === entrada.id)
        : canales.paginas.find((p) => p.id === entrada.id);
    if (!pagina) {
      console.error("META_PAGINA_DESCONOCIDA", objeto);
      continue;
    }
    for (const evento of entrada.messaging || []) {
      const m = evento.message;
      if (!m) continue;
      const texto = m.text || (m.attachments ? "[adjunto]" : "");
      if (!texto) continue;
      const eco = Boolean(m.is_echo); // true cuando lo envió la página
      const psid = eco ? evento.recipient.id : evento.sender.id;
      const tel = `${objeto === "instagram" ? "ig" : "fb"}:${pagina.id}:${psid}`;
      guardarMensaje({
        id: m.mid,
        tel,
        de: eco ? "Yo" : "Cliente",
        texto: texto.slice(0, 4000),
        fecha: new Date(evento.timestamp || Date.now()).toISOString(),
      });
    }
  }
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

    // El bot manda aquí cada foto, video o audio, con la clave compartida. El cuerpo es el archivo tal cual.
    if (req.method === "POST" && url.pathname === "/api/whatsapp/archivo") {
      if (!claveDePuenteValida(req)) return responderJson(res, 401, { error: "Clave no válida." });
      const mime = String(url.searchParams.get("mime") || "").split(";")[0].trim().toLowerCase();
      const extension = EXTENSION_ARCHIVO[mime];
      if (!extension) return responderJson(res, 415, { error: "Tipo de archivo no permitido." });
      const bytes = await leerArchivo(req);
      const tel = String(url.searchParams.get("tel") || "").replace(/\D/g, "");
      if (!bytes.length || !tel) throw new ErrorHttp(400, "Faltan el archivo o el teléfono.");
      const id = String(url.searchParams.get("id") || "").slice(0, 200) || null;
      if (id && Object.prototype.hasOwnProperty.call(documentos, "mensajes/" + idDeMensaje(id))) {
        return responderJson(res, 200, { ok: true, repetido: true });
      }
      const de = ["Cliente", "Yo", "Bot"].includes(url.searchParams.get("de")) ? url.searchParams.get("de") : "Cliente";
      const texto = String(url.searchParams.get("texto") || "").slice(0, 1000);
      const fechaRecibida = url.searchParams.get("fecha");
      const fecha = Number.isNaN(Date.parse(fechaRecibida)) ? new Date().toISOString() : new Date(fechaRecibida).toISOString();
      const nombre = crypto.createHash("sha1").update(id || crypto.randomBytes(8)).digest("hex") + "." + extension;
      const tipo = { image: "imagen", video: "video", audio: "audio" }[mime.split("/")[0]];
      fs.mkdirSync(CARPETA_ARCHIVOS, { recursive: true });
      fs.writeFileSync(path.join(CARPETA_ARCHIVOS, nombre), bytes);
      guardarMensaje({ id, tel, de, texto, fecha, tipo, archivo: nombre });
      return responderJson(res, 200, { ok: true });
    }

    // Meta regresa aquí cuando la persona da permiso. No pide usuario y contraseña: el parámetro state lo protege.
    if (req.method === "GET" && url.pathname === "/api/canales/callback") {
      const volver = (resultado) => {
        res.writeHead(302, { Location: `/?canales=${resultado}#config`, "Cache-Control": "no-store" });
        res.end();
      };
      if (!consumirEstadoOauth(url.searchParams.get("state") || "")) return volver("error-estado");
      if (url.searchParams.get("error")) return volver("cancelado");
      const code = url.searchParams.get("code");
      if (!code) return volver("error");
      try {
        await completarConexion(code);
        return volver("ok");
      } catch (e) {
        console.error("CANALES_FALLO", e.message);
        return volver("error");
      }
    }

    // Meta manda aquí los mensajes de Messenger e Instagram. Se valida con la firma, no con usuario y contraseña.
    if (url.pathname === "/webhook-meta") {
      if (req.method === "GET") {
        const valido =
          url.searchParams.get("hub.mode") === "subscribe" &&
          META_VERIFY_TOKEN !== "" &&
          url.searchParams.get("hub.verify_token") === META_VERIFY_TOKEN;
        if (!valido) return responder(res, 403, "text/plain; charset=utf-8", "Token no válido.");
        return responder(res, 200, "text/plain; charset=utf-8", url.searchParams.get("hub.challenge") || "");
      }
      if (req.method === "POST") {
        const crudo = await leerCrudo(req);
        if (!firmaValida(req, crudo)) return responderJson(res, 401, { error: "Firma no válida." });
        let cuerpo;
        try {
          cuerpo = JSON.parse(crudo.toString("utf8"));
        } catch (e) {
          return responderJson(res, 400, { error: "Los datos no son JSON válido." });
        }
        procesarEventosMeta(cuerpo);
        return responder(res, 200, "text/plain; charset=utf-8", "EVENT_RECEIVED");
      }
    }

    if (!autorizado(req)) {
      await new Promise((r) => setTimeout(r, 1000));
      return responder(res, 401, "text/plain; charset=utf-8", "Hace falta usuario y contraseña.", {
        "WWW-Authenticate": 'Basic realm="CRM", charset="UTF-8"',
      });
    }

    // Fotos, videos y audios guardados: solo con usuario y contraseña
    if (req.method === "GET" && url.pathname.startsWith("/api/archivos/")) {
      const nombre = url.pathname.slice("/api/archivos/".length);
      const tipoArchivo = MIME_ARCHIVO[path.extname(nombre).slice(1)];
      if (!/^[a-f0-9]{40}\.[a-z0-9]{2,4}$/.test(nombre) || !tipoArchivo) {
        return responder(res, 404, "text/plain; charset=utf-8", "No encontrado.");
      }
      const ruta = path.join(CARPETA_ARCHIVOS, nombre);
      if (!fs.existsSync(ruta)) return responder(res, 404, "text/plain; charset=utf-8", "No encontrado.");
      res.writeHead(200, {
        "Content-Type": tipoArchivo,
        "Content-Length": fs.statSync(ruta).size,
        "Cache-Control": "private, max-age=86400",
        "X-Content-Type-Options": "nosniff",
      });
      fs.createReadStream(ruta).pipe(res);
      return;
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

    // ---------- Canales de Meta (con usuario y contraseña) ----------
    if (req.method === "GET" && url.pathname === "/api/canales") {
      return responderJson(res, 200, vistaCanales());
    }

    // Manda a la persona a Facebook para que elija la página y dé permisos
    if (req.method === "GET" && url.pathname === "/api/canales/conectar") {
      const canal = url.searchParams.get("canal");
      if (!["messenger", "instagram"].includes(canal)) throw new ErrorHttp(400, "Canal no válido.");
      res.writeHead(302, {
        Location: META_APP_ID && META_APP_SECRET
          ? urlDeInicioSesion(nuevoEstadoOauth())
          : "/?canales=sin-configurar#config",
        "Cache-Control": "no-store",
      });
      return res.end();
    }

    if (req.method === "POST" && url.pathname === "/api/canales/sincronizar") {
      await sincronizarPaginas();
      return responderJson(res, 200, vistaCanales());
    }

    if (req.method === "POST" && url.pathname === "/api/canales/desconectar") {
      const cuerpo = await leerCuerpo(req);
      const id = String(cuerpo.id || "");
      canales.paginas = canales.paginas.filter((p) => p.id !== id);
      guardarCanales();
      return responderJson(res, 200, vistaCanales());
    }

    if (req.method === "POST" && url.pathname === "/api/canales/importar") {
      let nuevos = 0;
      const avisos = [];
      for (const p of canales.paginas) {
        try {
          nuevos += await importarConversaciones(p);
        } catch (e) {
          avisos.push(e.message);
        }
      }
      return responderJson(res, 200, { ok: true, nuevos, avisos });
    }

    if (req.method === "POST" && url.pathname === "/api/canales/enviar") {
      const cuerpo = await leerCuerpo(req);
      const tel = String(cuerpo.tel || "");
      const texto = String(cuerpo.texto || "").trim().slice(0, 4000);
      if (!/^(ig|fb):[0-9]+:[0-9]+$/.test(tel) || !texto) {
        throw new ErrorHttp(400, "Falta el contacto o el mensaje.");
      }
      const idMeta = await enviarMeta(tel, texto);
      guardarMensaje({ id: idMeta, tel, de: "Yo", texto, fecha: new Date().toISOString() });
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
