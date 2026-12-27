// Puente entre el bot y el CRM de camisetas (crm.arakneec.com).
// Copia cada mensaje de la conversación al CRM: lo que escribe el cliente, lo que responde el bot
// y lo que escribe el equipo desde el teléfono. Las fotos, videos y audios viajan como archivo.
// No cambia en nada cómo responde el bot.
// Sin CRM_URL y CLAVE_PUENTE configurados, no hace nada.
"use strict";

const CRM_URL = (process.env.CRM_URL || "").replace(/\/+$/, "");
const CLAVE_PUENTE = process.env.CLAVE_PUENTE || "";
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN || "";
const GRAPH_VERSION = process.env.GRAPH_VERSION || "v25.0";
const ACTIVO = Boolean(CRM_URL && CLAVE_PUENTE);
// Tipos de archivo que el CRM acepta (los mismos que manda WhatsApp)
const TIPOS_ARCHIVO = ["image/jpeg", "image/png", "image/webp", "video/mp4", "video/3gpp", "audio/ogg", "audio/mpeg", "audio/mp4", "audio/aac", "audio/amr"];
const MAX_ARCHIVO = 20 * 1024 * 1024;
const TIPOS_CON_ARCHIVO = ["image", "video", "audio"];

function textoDeMensaje(m) {
  const pie = m.image?.caption || m.video?.caption || "";
  switch (m.type) {
    case "text":
      return m.text?.body || "";
    case "audio":
      return "[audio]";
    case "image":
      return ["[foto]", pie].filter(Boolean).join(" ");
    case "video":
      return ["[video]", pie].filter(Boolean).join(" ");
    case "document":
      return "[documento]";
    case "location":
      return "[ubicación]";
    case "sticker":
      return "[sticker]";
    default:
      return "[" + (m.type || "mensaje") + "]";
  }
}

function fechaDe(m) {
  const segundos = Number(m.timestamp);
  return new Date(segundos ? segundos * 1000 : Date.now()).toISOString();
}

// Envío en segundo plano: si el CRM no responde, el bot sigue atendiendo igual
function enviarAlCrm(datos) {
  if (!ACTIVO || !datos.tel || !datos.texto) return;
  fetch(CRM_URL + "/api/whatsapp/entrante", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Clave-Puente": CLAVE_PUENTE },
    body: JSON.stringify(datos),
    signal: AbortSignal.timeout(8000),
  })
    .then((r) => {
      if (!r.ok) console.error("CRM_ENTRANTE_ERROR", r.status);
    })
    .catch((e) => console.error("CRM_ENTRANTE_FALLO", e.message));
}

// Descarga una foto, video o audio desde WhatsApp (misma forma que usa el bot para leer fotos y audios)
async function descargarDeWhatsapp(mediaId) {
  if (!mediaId) throw new Error("sin id de archivo");
  const meta = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${mediaId}`, {
    headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}` },
    signal: AbortSignal.timeout(15000),
  });
  if (!meta.ok) throw new Error(`media ${meta.status}`);
  const { url, mime_type } = await meta.json();
  const archivo = await fetch(url, {
    headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}` },
    signal: AbortSignal.timeout(20000),
  });
  if (!archivo.ok) throw new Error(`descarga ${archivo.status}`);
  return {
    bytes: Buffer.from(await archivo.arrayBuffer()),
    mime: String(mime_type || "").split(";")[0].trim().toLowerCase(),
  };
}

// Manda el archivo al CRM con la clave compartida. El cuerpo es el archivo tal cual.
async function enviarArchivoAlCrm({ tel, de, id, texto, fecha, mime, bytes }) {
  if (!ACTIVO || !tel || !bytes?.length) return false;
  if (!TIPOS_ARCHIVO.includes(mime) || bytes.length > MAX_ARCHIVO) return false;
  const query = new URLSearchParams({ tel, de, mime, fecha, texto: (texto || "").slice(0, 1000) });
  if (id) query.set("id", String(id));
  const res = await fetch(CRM_URL + "/api/whatsapp/archivo?" + query.toString(), {
    method: "POST",
    headers: { "Content-Type": mime, "X-Clave-Puente": CLAVE_PUENTE },
    body: bytes,
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`CRM ${res.status}`);
  return true;
}

// Foto, video o audio que llega de un cliente o del equipo: se guarda en el CRM.
// Si no se puede, el CRM recibe el texto de siempre ([foto], [video]...).
function reenviarArchivo(m, de, tel, respaldo) {
  const contenido = m[m.type] || {};
  descargarDeWhatsapp(contenido.id)
    .then(({ bytes, mime }) =>
      enviarArchivoAlCrm({ tel, de, id: m.id, texto: contenido.caption || "", fecha: fechaDe(m), mime, bytes })
    )
    .then((copiado) => {
      if (!copiado) enviarAlCrm(respaldo);
    })
    .catch((e) => {
      console.error("CRM_ARCHIVO_FALLO", e.message);
      enviarAlCrm(respaldo);
    });
}

// Mensaje que llega del cliente
function reenviarEntrante(m) {
  if (!ACTIVO || !m || !m.from) return;
  const datos = { id: m.id, tel: m.from, de: "Cliente", texto: textoDeMensaje(m), fecha: fechaDe(m) };
  if (TIPOS_CON_ARCHIVO.includes(m.type)) return reenviarArchivo(m, "Cliente", m.from, datos);
  enviarAlCrm(datos);
}

// Mensaje que el equipo escribió desde el teléfono de la tienda
function reenviarEco(m) {
  const destino = m.to || m.recipient_id;
  if (!ACTIVO || !destino) return;
  const datos = { id: m.id, tel: destino, de: "Yo", texto: textoDeMensaje(m), fecha: fechaDe(m) };
  if (TIPOS_CON_ARCHIVO.includes(m.type)) return reenviarArchivo(m, "Yo", destino, datos);
  enviarAlCrm(datos);
}

// Respuesta que mandó el bot
function reenviarSaliente(para, texto, id) {
  if (!ACTIVO || !para || !texto) return;
  enviarAlCrm({ id, tel: para, de: "Bot", texto, fecha: new Date().toISOString() });
}

// Foto, video o audio que mandó el bot: se guarda en el CRM con los bytes que el bot ya tiene
function reenviarArchivoSaliente({ para, id, mime, bytes, texto }) {
  if (!ACTIVO || !para || !bytes) return;
  enviarArchivoAlCrm({ tel: para, de: "Bot", id, texto, fecha: new Date().toISOString(), mime, bytes })
    .catch((e) => console.error("CRM_ARCHIVO_SALIENTE_FALLO", e.message));
}

module.exports = { ACTIVO, reenviarEntrante, reenviarEco, reenviarSaliente, reenviarArchivoSaliente };
