// Bot de WhatsApp para Bebop Store (WhatsApp Cloud API + webhook)
const express = require("express");
const crypto = require("crypto");

const {
  WHATSAPP_TOKEN,
  PHONE_NUMBER_ID,
  VERIFY_TOKEN,
  APP_SECRET,
  GRAPH_VERSION = "v25.0",
  PORT = 3000,
} = process.env;

for (const [nombre, valor] of Object.entries({ WHATSAPP_TOKEN, PHONE_NUMBER_ID, VERIFY_TOKEN, APP_SECRET })) {
  if (!valor) {
    console.error(`Falta la variable de entorno ${nombre}`);
    process.exit(1);
  }
}

// ----- TEXTOS DEL BOT: cambia los [CAMBIAR: ...] por los datos reales de la tienda -----
const TEXTOS = {
  menu:
    "Hola, soy el asistente de Bebop Store. Escribe el número de la opción que necesitas:\n\n" +
    "1. Productos y precios\n" +
    "2. Envíos y entregas\n" +
    "3. Estado de mi pedido\n" +
    "4. Hablar con una persona",
  precios: "Revisa nuestros productos y precios aquí: [CAMBIAR: enlace de la tienda]",
  envios: "Hacemos entregas en [CAMBIAR: ciudades]. El costo y el tiempo dependen de tu ciudad. Escribe 'menú' para volver a las opciones.",
  pedido: "Para revisar tu pedido, envíanos tu número de pedido y te responderemos lo antes posible.",
  humano: "Te paso con una persona del equipo. Nuestro horario de atención es [CAMBIAR: horario].",
  noEntendi: "No entendí tu mensaje. Escribe 'menú' para ver las opciones.",
  soloTexto: "Por ahora solo puedo leer mensajes de texto. Escribe 'menú' para ver las opciones.",
};

// Respuestas con opciones fijas (no es un chatbot abierto, como exige la política de WhatsApp)
function respuestaPara(texto) {
  const t = texto.trim().toLowerCase();
  if (["hola", "menu", "menú", "inicio", "buenas"].includes(t)) return TEXTOS.menu;
  if (t === "1") return TEXTOS.precios;
  if (t === "2") return TEXTOS.envios;
  if (t === "3") return TEXTOS.pedido;
  if (t === "4") return TEXTOS.humano;
  return TEXTOS.noEntendi;
}

const app = express();

// Guardamos el cuerpo original para verificar la firma que manda Meta
app.use(
  express.json({
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    },
  })
);

app.get("/", (_req, res) => res.send("ok"));

// Meta llama a esta ruta una vez al configurar el webhook
app.get("/webhook", (req, res) => {
  const modo = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const reto = req.query["hub.challenge"];
  if (modo === "subscribe" && token === VERIFY_TOKEN) return res.status(200).send(reto);
  return res.sendStatus(403);
});

function firmaValida(req) {
  const recibida = req.get("x-hub-signature-256") || "";
  const esperada = "sha256=" + crypto.createHmac("sha256", APP_SECRET).update(req.rawBody).digest("hex");
  const a = Buffer.from(recibida);
  const b = Buffer.from(esperada);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

app.post("/webhook", (req, res) => {
  if (!req.rawBody || !firmaValida(req)) return res.sendStatus(401);
  res.sendStatus(200); // Meta necesita una respuesta rápida
  procesar(req.body).catch((err) => console.error("Error procesando:", err));
});

async function procesar(body) {
  for (const entrada of body.entry || []) {
    for (const cambio of entrada.changes || []) {
      const valor = cambio.value || {};
      // Solo atendemos mensajes que llegan al número del bot
      if (valor.metadata?.phone_number_id !== PHONE_NUMBER_ID) continue;
      for (const mensaje of valor.messages || []) {
        const cliente = mensaje.from;
        const respuesta = mensaje.type === "text" ? respuestaPara(mensaje.text.body) : TEXTOS.soloTexto;
        await enviarTexto(cliente, respuesta);
      }
    }
  }
}

async function enviarTexto(para, texto) {
  const url = `https://graph.facebook.com/${GRAPH_VERSION}/${PHONE_NUMBER_ID}/messages`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${WHATSAPP_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to: para,
      type: "text",
      text: { body: texto },
    }),
  });
  if (!res.ok) console.error("Error al enviar:", res.status, await res.text());
}

app.listen(PORT, () => console.log(`Bot escuchando en el puerto ${PORT}`));
