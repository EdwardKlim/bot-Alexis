// Puente entre el bot y el CRM de camisetas (crm.arakneec.com).
// Copia cada mensaje de la conversación al CRM: lo que escribe el cliente, lo que responde el bot
// y lo que escribe el equipo desde el teléfono. No cambia en nada cómo responde el bot.
// Sin CRM_URL y CLAVE_PUENTE configurados, no hace nada.
"use strict";

const CRM_URL = (process.env.CRM_URL || "").replace(/\/+$/, "");
const CLAVE_PUENTE = process.env.CLAVE_PUENTE || "";
const ACTIVO = Boolean(CRM_URL && CLAVE_PUENTE);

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

// Mensaje que llega del cliente
function reenviarEntrante(m) {
  if (!ACTIVO || !m || !m.from) return;
  enviarAlCrm({ id: m.id, tel: m.from, de: "Cliente", texto: textoDeMensaje(m), fecha: fechaDe(m) });
}

// Mensaje que el equipo escribió desde el teléfono de la tienda
function reenviarEco(m) {
  const destino = m.to || m.recipient_id;
  if (!ACTIVO || !destino) return;
  enviarAlCrm({ id: m.id, tel: destino, de: "Yo", texto: textoDeMensaje(m), fecha: fechaDe(m) });
}

// Respuesta que mandó el bot
function reenviarSaliente(para, texto, id) {
  if (!ACTIVO || !para || !texto) return;
  enviarAlCrm({ id, tel: para, de: "Bot", texto, fecha: new Date().toISOString() });
}

module.exports = { ACTIVO, reenviarEntrante, reenviarEco, reenviarSaliente };
