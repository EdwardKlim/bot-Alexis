// Bot de WhatsApp para Bebop Store (WhatsApp Cloud API + webhook)
const express = require("express");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const {
  WHATSAPP_TOKEN,
  PHONE_NUMBER_ID,
  VERIFY_TOKEN,
  APP_SECRET,
  GRAPH_VERSION = "v25.0",
  PORT = 3000,
  RETRASO_MIN_MS = "0", // pausa antes de responder, en milisegundos (0 = sin pausa)
  RETRASO_MAX_MS = "0",
  PEDIDOS_WEBHOOK_URL = "", // URL del script de Google que guarda los pedidos en la hoja (opcional)
  PEDIDOS_TOKEN = "", // clave que debe coincidir con la del script
  PUBLIC_BASE_URL = "https://bot.alexisarakne.com", // dirección pública donde WhatsApp descarga los videos
  PAUSA_MENSAJES_MS = "1500", // pausa entre un mensaje y el siguiente, para que se sienta más natural (0 = sin pausa)
} = process.env;

for (const [nombre, valor] of Object.entries({ WHATSAPP_TOKEN, PHONE_NUMBER_ID, VERIFY_TOKEN, APP_SECRET })) {
  if (!valor) {
    console.error(`Falta la variable de entorno ${nombre}`);
    process.exit(1);
  }
}

// ----- PRODUCTOS: cada archivo de la carpeta productos/ es la ficha de un producto -----
const PRODUCTOS = {};
const carpetaProductos = path.join(__dirname, "productos");
for (const archivo of fs.readdirSync(carpetaProductos).filter((f) => f.endsWith(".json"))) {
  const ficha = JSON.parse(fs.readFileSync(path.join(carpetaProductos, archivo), "utf8"));
  PRODUCTOS[ficha.codigo.toUpperCase()] = ficha;
}

// ----- TEXTOS GENERALES: cambia los [CAMBIAR: ...] por los datos reales de la tienda -----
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

const norm = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

// Quita artículos para que "kit para la lluvia" y "kit para lluvia" coincidan
const quitarArticulos = (s) => s.replace(/\b(la|el|las|los|un|una|unos|unas|de|del)\b/g, " ").replace(/\s+/g, " ").trim();

// Respuestas con opciones fijas para el menú general
function respuestaPara(texto) {
  const t = texto.trim().toLowerCase();
  if (["hola", "menu", "menú", "inicio", "buenas"].includes(t)) return TEXTOS.menu;
  if (t === "1") return TEXTOS.precios;
  if (t === "2") return TEXTOS.envios;
  if (t === "3") return TEXTOS.pedido;
  if (t === "4") return TEXTOS.humano;
  return TEXTOS.noEntendi;
}

// ----- CONVERSACIÓN POR PRODUCTO -----
// Estado en memoria por cliente. Se borra si el servidor se reinicia.
const sesiones = new Map();

function sesionDe(cliente) {
  if (!sesiones.has(cliente)) {
    sesiones.set(cliente, {
      producto: null,
      estado: "inicio", // inicio | producto | formulario | confirmacion | pedido_recibido | humano
      retiro: false,
      talla: null,
      ciudad: null,
      intentos: 0,
      textoFormulario: "",
    });
  }
  return sesiones.get(cliente);
}

// Qué pregunta hace el cliente (texto ya normalizado: sin tildes y en minúsculas)
const REGLAS_INTENCION = [
  ["video", /video/],
  ["comprar", /comprar|\bpedido\b|\bpedir\b|me lo llevo|lo compro|quiero (el|un|uno)\b/],
  ["precio", /precio|cuanto (cuesta|vale|es)|\bvalor\b|\bcosto\b/],
  ["envio", /envio|entrega|llega|demora|tarda|cuantos dias|cuando llega|domicilio/],
  ["retiro", /retir|agencia/],
  ["garantia", /garantia|cambi|devol|danad|defect/],
  ["ubicacion", /donde estan|donde queda|donde estas|donde son|ubicad|de donde|pelileo/],
  ["confianza", /confiable|confianza|estafa|fiable|es real|verdad|seguro/],
  ["material", /forrad|grueso|grosor|material|impermeable|resistente|reforzad|tela|lluvia/],
  ["colores", /color|verde|negro|militar/],
  ["medidas", /medida|centimetro|\bcm\b|largo|ancho/],
  ["talla", /talla|\bxxxl\b|\bxxl\b|\bxl\b|\bl\b|\bm\b/],
];

function intencion(tn) {
  const regla = REGLAS_INTENCION.find(([, re]) => re.test(tn));
  return regla ? regla[0] : null;
}

// Si el cliente manda una de estas preguntas dentro del formulario, se responde y el formulario sigue igual
const PREGUNTAS_EN_FORMULARIO = ["precio", "envio", "garantia", "ubicacion", "confianza", "material", "colores", "medidas", "video"];

const CIUDADES =
  /tungurahua|pelileo|ambato|pichincha|quito|guayas|guayaquil|azuay|cuenca|manabi|manta|portoviejo|el oro|machala|santo domingo|loja|imbabura|ibarra|cotopaxi|latacunga|chimborazo|riobamba|los rios|babahoyo|esmeraldas|santa elena|orellana|sucumbios|napo|pastaza|morona|zamora|galapagos|carchi|canar|bolivar|duran|milagro|daule|samborondon|la libertad|sangolqui|tena|puyo|tulcan/;

// Revisa que el formulario tenga todos los datos. Devuelve lo que falta.
// "conocidos" son la talla y la ciudad que el cliente ya dio antes en el chat: no se vuelven a pedir.
function revisarDatos(texto, esRetiro, conocidos = {}) {
  const t = norm(texto);
  const valores = texto
    .split(/\n|,|;/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => (l.includes(":") ? l.split(":").slice(1).join(":").trim() : l));

  const telefono = /(\+?593\s?|0)?9\d[\s-]?\d{3}[\s-]?\d{4}/.test(t);
  const sinTelefono = t.replace(/(\+?593\s?|0)?9\d[\s-]?\d{3}[\s-]?\d{4}/g, "");
  const nombre = valores.some(
    (v) =>
      /^[a-zñáéíóú]{2,}\s+[a-zñáéíóú]{2,}/i.test(v) &&
      !/\d/.test(v) &&
      !/calle|avenida|\bav\b|talla|provincia|ciudad|canton|referencia|frente|agencia|retir/.test(norm(v))
  );
  const ciudad = CIUDADES.test(t) || /provincia|ciudad|canton/.test(t);
  const marcas = (t.match(/\b(calle|av|avenida|pasaje|via|callejon|barrio|sector|bulevar)\b/g) || []).length;
  const conector = /\s(y|e|entre|esquina|con)\s|\/|&/.test(t);
  const calles = marcas >= 2 || (marcas >= 1 && conector);
  const numero = /\d/.test(sinTelefono);
  const referencia =
    /referencia|\bref\b|frente|al lado|junto|cerca|esquina|edificio|\blocal\b|conjunto|porton|color|farmacia|banco|escuela|iglesia|parque|mercado|tienda|gasolinera|colegio|centro/.test(t);
  const tallaM = t.match(/\b(xxxl|xxl|xl|l)\b/);
  const talla = tallaM ? tallaM[1].toUpperCase() : null;
  const esM = !talla && /\bm\b/.test(t);
  const pideVerde = /verde|militar/.test(t) && !/negro/.test(t);

  const faltan = [];
  if (!nombre) faltan.push("nombre");
  if (!telefono) faltan.push("telefono");
  if (!ciudad && !conocidos.ciudad) faltan.push("ciudad");
  if (esRetiro) {
    if (!/agencia|servientrega|gintracom|oficina/.test(t)) faltan.push("agencia");
  } else {
    if (!calles) faltan.push("calles");
    if (!numero) faltan.push("numero");
    if (!referencia) faltan.push("referencia");
  }
  if (!talla && !conocidos.talla) faltan.push(esM ? "talla_m" : "talla");
  if (pideVerde) faltan.push("color");
  return { faltan, talla };
}

const PEDIR = {
  nombre: "tu nombre y apellido",
  telefono: "tu número de WhatsApp",
  ciudad: "tu provincia y ciudad",
  agencia: "la agencia donde lo retiras",
  calles: 'la calle principal y la calle secundaria (con "frente a" o "al lado de" no alcanza para la entrega)',
  numero: "el número de casa",
  referencia: "una referencia clara (color de la casa, esquina o local cercano)",
  talla: "la talla",
  talla_m: "confirmar la talla (si usas M, te recomiendo XL)",
  color: "confirmar el color (por ahora tenemos negro)",
};

function mensajeFaltan(faltan) {
  const lista = faltan.map((f) => PEDIR[f]).join("; ");
  return `Gracias por tus datos. Para registrar tu pedido todavía me falta: ${lista}. Sin esos datos no puedo registrar el pedido, así que envíamelos por favor 😊`;
}

function resumen(s, producto) {
  const entrega = s.retiro ? "Retiro en agencia (máximo 3 días)" : "A domicilio";
  return [
    "Revisa tu pedido:",
    `Producto: ${producto.nombre}`,
    `Talla: ${s.talla || "por confirmar"}`,
    `Color: ${producto.colores[0]}`,
    `Precio: $${producto.precio.toFixed(2)}, envío gratis, pagas al recibir`,
    `Entrega: ${entrega}`,
    `Datos: ${s.textoFormulario.trim().slice(0, 400)}`,
    "¿Confirmas el pedido? Responde sí 😊",
  ].join("\n");
}

// Cada respuesta de un producto termina con una pregunta que lleva al pedido: va en un mensaje aparte.
// Pregunta solo lo que falta: si ya hay talla, pide la ciudad; si ya hay ciudad, pide la talla; si no, pide las dos.
// Los productos deben tener "cierre_talla_ciudad", "cierre_talla" y "cierre_ciudad" en sus respuestas.
function conCierre(resp, s, producto) {
  const base = typeof resp === "string" ? { texto: resp } : resp;
  const r = producto.respuestas;
  const cierre = s.talla ? r.cierre_ciudad : s.ciudad ? r.cierre_talla : r.cierre_talla_ciudad;
  return cierre ? { ...base, cierre } : base;
}

const AFIRMA = /^(si|claro|dale|ok|listo|quiero|si quiero|me lo llevo|comprar)$/;

// Palabras que pueden acompañar a la talla o a la ciudad ("talla XL para Quito")
const RELLENO_CIERRE = /^(talla|para|en|de|a|y|soy|estoy|es|mi|me|la|el|ciudad|provincia|quiero|lo|enviar|envio|vivo|por|favor|porfa|porfavor|gracias)$/;

// Lee una respuesta corta con talla y/o ciudad: "XL", "Quito", "XL, Quito", "talla L para Guayaquil".
// Si trae otras palabras, devuelve null y el mensaje se trata como una pregunta normal.
function leerCierre(tn) {
  let resto = ` ${tn.replace(/[,.;:!]+/g, " ").replace(/\s+/g, " ").trim()} `;
  let talla = null;
  let ciudad = null;
  const mt = resto.match(/ (xxxl|xxl|xl|l|m) /);
  if (mt) {
    talla = mt[1];
    resto = resto.replace(mt[0], " ");
  }
  const mc = resto.match(new RegExp(`(?<![a-z])(?:${CIUDADES.source})(?![a-z])`));
  if (mc) {
    ciudad = mc[0];
    resto = resto.replace(mc[0], " ");
  }
  if (!talla && !ciudad) return null;
  const sobra = resto.trim().split(/\s+/).filter(Boolean).some((w) => !RELLENO_CIERRE.test(w));
  return sobra ? null : { talla, ciudad };
}

const titulo = (s) => s.replace(/\b\w/g, (c) => c.toUpperCase());

// Pide el formulario. Si ya hay talla y ciudad, no vuelve a pedirlas.
function pedirFormulario(s, r) {
  const listo = Boolean(s.talla && s.ciudad);
  if (s.retiro) return listo && r.formulario_retiro_listo ? r.formulario_retiro_listo : r.formulario_retiro;
  return listo && r.formulario_listo ? r.formulario_listo : r.formulario;
}

// Reacciona a lo que el cliente acaba de decir (talla y/o ciudad) antes de seguir con la siguiente pregunta
function responderCierre({ talla, ciudad }, s, producto) {
  const r = producto.respuestas;
  const esM = talla === "m";
  if (talla) s.talla = esM ? "XL" : talla.toUpperCase();
  if (ciudad) s.ciudad = titulo(ciudad);

  if (s.talla && s.ciudad) {
    s.estado = "formulario";
    s.textoFormulario = "";
    s.intentos = 0;
    const aviso = esM ? "Si usas M, te recomiendo XL. " : "";
    return { texto: [`${aviso}Perfecto, talla ${s.talla} para ${s.ciudad} 😊`, pedirFormulario(s, r)] };
  }
  if (s.talla) {
    const texto = esM ? "Si usas M, te recomiendo XL. Te la anoto en talla XL." : `Anotado, talla ${s.talla}.`;
    return { texto, cierre: r.cierre_ciudad };
  }
  return { texto: `Perfecto, lo enviamos a ${s.ciudad}.`, cierre: r.cierre_talla };
}

// Devuelve la respuesta para un mensaje de texto de un cliente.
// "referral" llega solo en el primer mensaje de un clic en un anuncio de WhatsApp.
async function responder(cliente, texto, referral) {
  const s = sesionDe(cliente);
  const tn = norm(texto).trim();

  if (["menu", "inicio"].includes(tn)) {
    sesiones.delete(cliente);
    return TEXTOS.menu;
  }
  if (!s.producto) {
    // Orden: 1) ID del anuncio de origen, 2) código KIT-01, 3) palabras del mensaje predefinido
    const porAnuncio = referral?.source_id
      ? Object.values(PRODUCTOS).find((p) => (p.anuncios || []).includes(String(referral.source_id)))
      : undefined;
    const codigo = Object.keys(PRODUCTOS).find((c) => tn.includes(norm(c)));
    const textoLimpio = quitarArticulos(tn);
    const porPalabra = Object.values(PRODUCTOS).find((p) => p.palabras.some((w) => textoLimpio.includes(w)));
    const producto = porAnuncio || (codigo ? PRODUCTOS[codigo] : undefined) || porPalabra;
    if (producto) {
      s.producto = producto;
      s.estado = "producto";
      return respuestaSaludo(producto, s);
    }
    return respuestaPara(texto);
  }

  const producto = s.producto;
  const r = producto.respuestas;

  if (s.estado === "humano") return "Ya avisé al equipo. Te responden en breve 😊";
  if (s.estado === "pedido_recibido") return "Ya recibimos tu pedido 😊. Si necesitas algo más, escríbeme aquí.";

  if (s.estado === "confirmacion") {
    if (/^(si|confirmo|ok|dale|listo|correcto|asi es)\b/.test(tn)) {
      s.estado = "pedido_recibido";
      const pedido = {
        cliente,
        producto: producto.codigo,
        retiro: Boolean(s.retiro),
        talla: s.talla || "",
        datos: s.textoFormulario.trim(),
      };
      // El pedido queda también en los logs, por si la hoja falla
      console.log("PEDIDO", JSON.stringify(pedido));
      guardarPedido(pedido); // no se espera: la respuesta al cliente no depende de la hoja
      return "¡Gracias! 😊 Recibimos tu pedido. Te escribimos para coordinar el despacho.";
    }
    s.estado = "formulario"; // el cliente cambió algún dato: se vuelve a revisar
  }

  if (s.estado === "formulario") {
    const intent = intencion(tn);
    const pareceDato = /\d/.test(texto) || /:|\n/.test(texto) || texto.length > 60;
    if (intent && PREGUNTAS_EN_FORMULARIO.includes(intent) && !pareceDato) {
      return intent === "video" ? respuestaVideo(producto) : r[intent];
    }

    s.textoFormulario += `\n${texto}`;
    const { faltan, talla } = revisarDatos(s.textoFormulario, s.retiro, { talla: s.talla, ciudad: s.ciudad });
    if (talla) s.talla = talla;
    if (faltan.length) {
      s.intentos += 1;
      if (s.intentos >= 3) {
        s.estado = "humano";
        console.log("HANDOFF", cliente, faltan.join(","));
        return "Te paso con una persona del equipo para terminar tu pedido 😊";
      }
      return mensajeFaltan(faltan);
    }
    s.estado = "confirmacion";
    return resumen(s, producto);
  }

  // El cliente responde a la pregunta de cierre: "sí" empieza el pedido; una talla, una ciudad o las dos
  // se reciben y el bot responde a eso antes de hacer la siguiente pregunta
  if (s.estado === "producto" && AFIRMA.test(tn)) {
    s.estado = "formulario";
    s.textoFormulario = "";
    s.intentos = 0;
    return pedirFormulario(s, r);
  }
  if (s.estado === "producto" && !/[?¿]/.test(texto)) {
    const cierre = leerCierre(tn);
    if (cierre) return responderCierre(cierre, s, producto);
  }

  // Un saludo repetido en la misma conversación vuelve a mandar la bienvenida completa, con las fotos
  if (/^(hola|buenas|buenos dias|buenas tardes|buenas noches)/.test(tn)) return respuestaSaludo(producto, s);

  const intent = intencion(tn);
  if (intent === "comprar") {
    s.estado = "formulario";
    s.textoFormulario = "";
    s.intentos = 0;
    return pedirFormulario(s, r);
  }
  if (/domicilio/.test(tn)) s.retiro = false;
  if (/retir|agencia/.test(tn)) s.retiro = true;
  if (intent === "video") return conCierre(respuestaVideo(producto), s, producto);
  if (intent) return conCierre(r[intent], s, producto);

  console.log("PREGUNTA SIN RESPUESTA:", cliente, texto);
  return conCierre(r.desconocida, s, producto);
}

function pausaAleatoria() {
  const min = Number(RETRASO_MIN_MS) || 0;
  const max = Number(RETRASO_MAX_MS) || 0;
  if (max <= 0) return 0;
  return min + Math.random() * (max - min);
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

// Los videos de los productos se sirven desde esta ruta; WhatsApp los descarga desde la URL pública
app.use("/videos", express.static(path.join(__dirname, "productos", "videos")));
app.use("/fotos", express.static(path.join(__dirname, "productos", "fotos")));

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
        // Para comprobar el ID del anuncio: si el cliente llegó desde un anuncio, aquí aparece el referral
        if (mensaje.referral) console.log("REFERRAL", cliente, JSON.stringify(mensaje.referral));
        const respuesta =
          mensaje.type === "text" ? await responder(cliente, mensaje.text.body, mensaje.referral) : TEXTOS.soloTexto;
        const pausa = pausaAleatoria();
        if (pausa > 0) await new Promise((r) => setTimeout(r, pausa));
        // Orden: texto, fotos, videos y, al final, la pregunta de cierre en su propio mensaje
        const { texto, videos = [], fotos = [], cierre } = typeof respuesta === "string" ? { texto: respuesta } : respuesta;
        const mensajes = [
          ...(Array.isArray(texto) ? texto : [texto]).map((t) => () => enviarTexto(cliente, t)),
          ...fotos.map((foto) => () => enviarFoto(cliente, foto)),
          ...videos.map((video) => () => enviarVideo(cliente, video)),
          ...(cierre ? [() => enviarTexto(cliente, cierre)] : []),
        ];
        const pausaMensajes = Number(PAUSA_MENSAJES_MS) || 0;
        for (const [i, enviar] of mensajes.entries()) {
          if (i > 0 && pausaMensajes > 0) await new Promise((resolver) => setTimeout(resolver, pausaMensajes));
          await enviar();
        }
      }
    }
  }
}

// Envía el pedido confirmado al script de Google, que lo escribe en la hoja de pedidos
async function guardarPedido(pedido) {
  if (!PEDIDOS_WEBHOOK_URL) return;
  try {
    const res = await fetch(PEDIDOS_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: PEDIDOS_TOKEN, ...pedido }),
    });
    const texto = await res.text();
    if (!res.ok || texto.trim() !== "ok") {
      console.error("PEDIDO_NO_GUARDADO", res.status, texto, JSON.stringify(pedido));
    }
  } catch (err) {
    console.error("PEDIDO_NO_GUARDADO", err.message, JSON.stringify(pedido));
  }
}

// Respuesta a "quiero ver el video": el texto, y los videos que existan en la carpeta del producto
function respuestaVideo(producto) {
  const videos = (producto.videos || []).filter((v) => {
    const existe = fs.existsSync(path.join(__dirname, "productos", "videos", v.archivo));
    if (!existe) console.error("VIDEO_NO_ENCONTRADO", v.archivo);
    return existe;
  });
  if (!videos.length) return producto.respuestas.video_no_disponible;
  return { texto: producto.respuestas.video, videos };
}

// Bienvenida: el texto del producto y las fotos que existan en la carpeta productos/fotos
function respuestaSaludo(producto, s) {
  const fotos = (producto.fotos || []).filter((f) => {
    const existe = fs.existsSync(path.join(__dirname, "productos", "fotos", f.archivo));
    if (!existe) console.error("FOTO_NO_ENCONTRADA", f.archivo);
    return existe;
  });
  return conCierre({ texto: producto.respuestas.saludo, fotos }, s, producto);
}

async function enviarFoto(para, foto) {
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
      type: "image",
      image: { link: `${PUBLIC_BASE_URL}/fotos/${encodeURIComponent(foto.archivo)}` },
    }),
  });
  if (!res.ok) console.error("Error al enviar foto:", res.status, await res.text());
}

async function enviarVideo(para, video) {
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
      type: "video",
      video: {
        link: `${PUBLIC_BASE_URL}/videos/${encodeURIComponent(video.archivo)}`,
        caption: video.texto || undefined,
      },
    }),
  });
  if (!res.ok) console.error("Error al enviar video:", res.status, await res.text());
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
