// Bot de WhatsApp para Bebop Store (WhatsApp Cloud API + webhook)
const express = require("express");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const puente = require("./crm-puente"); // copia de la conversación al CRM (no cambia las respuestas)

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
  ANTHROPIC_API_KEY = "", // clave de la API de Claude; si está vacía, el bot responde solo con reglas
  ANTHROPIC_MODEL = "claude-sonnet-5-6",
  OPENAI_API_KEY = "", // clave de OpenAI para transcribir los audios; si está vacía, el bot pide que escriban
  TRANSCRIPCION_MODEL = "gpt-4o-mini-transcribe",
  DATOS_DIR = path.join(__dirname, "datos"), // carpeta de las conversaciones; en Coolify debe ser un volumen persistente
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

// ----- ESCRITURA: palabras mal escritas por el cliente ("quiro", "tinen", "lle gan") se corrigen antes de leer la intención -----
// Se corrige una palabra de 5 letras o más que no esté en el vocabulario y que se parezca a una del vocabulario (una letra cambiada, sobrante o faltante).
// Las palabras cortas ("hola", "tela") no se tocan: se confundirían con otras. Los nombres de persona casi nunca se parecen a estas palabras.
const VOCABULARIO_CLIENTE = new Set(`
acondicionado agencia ahora aire algodon amarillo ambato auto avisar aviso ayuda ayudar azul azules babahoyo
barato barrio beige bien blanca blancas blanco blancos bosque buena buenas bueno buenos cafe calidad calle
cambiar cambio camisa camisas camiseta camisetas caqui caquis carro casa celeste cinco ciudad claro cobertor
cobertores cobertura cobran cobrar color colores como compra comprando comprar compras compro confirman
confirmar confirmo conoce contraentrega corta costar costo costos courier crema cual cuales cuando cuanta
cuantas cuanto cuantos cuatro cuello cuenca cuerina cuesta cuestan dale dame dan dar daule deme demora demoran
demorar descuento descuentos devolucion dias diez dime direccion dolares domicilio donde dos duran efectivo
entendido entiendo entrega entregan entregar entregas entregue envia enviada enviado enviame enviamos envian
enviar envien envio esmeraldas excelente favor fit forro forros foto fotos garantia gracias gratis gris grises
guayaquil habano habra hay haya hola horas hoy ibarra imagen imagenes impermeable impermeables kit kits larga
latacunga listo llega llegamos llegan llegar llegaran llegaria llego llegue lleguen lleva llevamos llevan
llevar llevaria llevo local machala manana manda mandame mandan mandar mandas mande mando manga manta marino
marron material medida medidas milagro morado naranja necesita necesitamos necesito negra negras negro negros
nueve ocho oferta ofertas oficina okey original oversize pack packs paga pagan pagar pagas pago pagos pedido
pedidos pedir perfecto pide pido pino plazo plomo podemos podria podrian poliester porfa porque portatil
portoviejo precio precios promo promocion promociones promos pronto provincia puede pueden puedo queremos
quevedo quien quienes quiere quieres quiero quisiera quito rapido rapidos rebaja recibe reciben recibir recibo
retiran retirar retiro riobamba roja rojo rosado sabe saber sabes salinas sector seis semana sepa servientrega
siete slim sucursal talla tallas tambien tarda tardan tardar tarjeta tela telas tenemos tener tengan tengo
tenis terracota terracotas tiempo tienda tiene tienen tienes total traje transferencia transportadora tres
tulcan ubicacion ubicados uno vale valen vende venden vendes verde verdes video videos vino waffle zapatillas
zapatos zona tarde mucho mucha muchos muchas poco poca pocas cosa cosas lugar nada algo solo sola todo toda
todos todas ser estar hacer haces hace puedes quieren usted ustedes gusta gustan gustaria mejor asi aqui alla
ahi esto eso este esta estos estas ese esa aca mismo misma mas pero sino aunque sin sobre desde hasta entre
cada otro otra otros otras nuevo nueva nuevos nuevas primero primera ultimo ultima ayer antes despues luego
siempre nunca verdad seguro segura nombre numero telefono celular correo cedula pais avenida edificio piso
departamento referencia referencias parroquia canton cuenta banco carta llamar llamo escribir escribo escribe
hablar hablo mensaje mensajes pregunta preguntas respuesta problema perdon disculpa error cliente dinero
despacho envios entregado recibido sabado domingo lunes martes miercoles jueves viernes whatsapp contacto
exacto bonito bonita igual ninguno ninguna recibi tardes noches mananas dia estan estoy estamos sean sea
preguntar preguntan pregunto pregunte preguntame confirme confirmen confirmas confirmame pague pagues paguen
paguemos pagaria reciba reciban recibimos recibiria enviara llegas llegarian demoro tarden entreguen entregara
compren avisen escriban pasen quieran llamen digan colon amazonas sucre bolivar pichincha carolina
`.split(/\s+/).filter(Boolean));
// Palabras que no se pegan con la de al lado ("por que" sigue siendo "por que")
const PALABRAS_QUE_NO_SE_PEGAN = new Set("de la el en a y o e que por con se me te lo le un una no si es al del los las su mi tu ya yo".split(" "));
const cacheEscritura = new Map();
// Cuántas letras hay que cambiar, quitar, agregar o intercambiar (dos letras seguidas) para pasar de una palabra a otra
function distanciaEscritura(a, b) {
  const d = [];
  for (let i = 0; i <= a.length; i++) d.push([i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const costo = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + costo);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}
// La palabra del vocabulario más parecida dentro de la tolerancia; si hay empate gana la que va primero en la lista (las más comunes van antes)
function palabraParecida(w, tolerancia) {
  let mejor = null;
  for (const v of VOCABULARIO_CLIENTE) {
    if (Math.abs(v.length - w.length) > tolerancia) continue;
    const d = distanciaEscritura(w, v);
    if (d > tolerancia) continue;
    if (!mejor || d < mejor.d) mejor = { v, d };
  }
  return mejor ? mejor.v : null;
}
function corregirEscritura(t) {
  if (typeof t !== "string" || t.length > 600 || !/[a-z]/.test(t)) return t;
  const previo = cacheEscritura.get(t);
  if (previo !== undefined) return previo;
  // Palabras partidas por un espacio: "lle gan" es "llegan"
  const partes = t.split(" ");
  for (let i = 0; i < partes.length - 1; i++) {
    const a = partes[i];
    const b = partes[i + 1];
    if (!/^[a-z]{2,4}$/.test(a) || !/^[a-z]{2,6}$/.test(b)) continue;
    if (PALABRAS_QUE_NO_SE_PEGAN.has(a) || PALABRAS_QUE_NO_SE_PEGAN.has(b) || VOCABULARIO_CLIENTE.has(a) || VOCABULARIO_CLIENTE.has(b)) continue;
    const junta = a + b;
    const pareja = VOCABULARIO_CLIENTE.has(junta) ? junta : junta.length >= 6 ? palabraParecida(junta, 1) : null;
    if (pareja) {
      partes.splice(i, 2, pareja);
      i--;
    }
  }
  let salida = partes.join(" ");
  // Palabras mal escritas
  salida = salida.replace(/\b[a-z]{5,}\b/g, (w) => {
    if (VOCABULARIO_CLIENTE.has(w)) return w;
    return palabraParecida(w, w.length >= 8 ? 2 : 1) || w;
  });
  if (cacheEscritura.size > 5000) cacheEscritura.clear();
  cacheEscritura.set(t, salida);
  return salida;
}
// Las palabras de los productos (nombre, palabras clave, colores) también cuentan como vocabulario
function agregarVocabularioProductos() {
  for (const p of Object.values(PRODUCTOS)) {
    const fuentes = [p.nombre, ...(p.palabras || []), ...(p.colores || []), ...Object.keys(p.sinonimos_colores || {})];
    for (const f of fuentes) {
      for (const w of String(f).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[^a-z]+/)) {
        if (w.length >= 4) VOCABULARIO_CLIENTE.add(w);
      }
    }
  }
  cacheEscritura.clear();
}
agregarVocabularioProductos();

// ----- TEXTOS GENERALES: cambia los [CAMBIAR: ...] por los datos reales de la tienda -----
const TEXTOS = {
  noEntendi: "No entendí bien 😊. ¿Me lo escribes de otra forma?",
  noLeiArchivo: "No alcancé a ver ese archivo 😊. ¿Me lo escribes, por favor?",
  audioNoEntendi: "No alcancé a escuchar tu audio 😊. ¿Me lo escribes, por favor?",
};
// Un botón de respuesta rápida o una opción de lista trae su texto: se contesta como si el cliente lo hubiera escrito
function botonComoTexto(m) {
  const titulo = m?.type === "button" ? m.button?.text : m?.type === "interactive" ? (m.interactive?.button_reply?.title || m.interactive?.list_reply?.title) : null;
  if (!titulo || typeof titulo !== "string") return m;
  return { ...m, type: "text", text: { body: titulo } };
}

const normBase = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[.,;]+(?=\s|$)/g, " ");
const norm = (s) => corregirEscritura(normBase(s));
// Teléfono de Ecuador como lo escribe la gente: 0999000111, +593 99 900 0111 o +5930999000111 (con un 0 de más después del 593).
// El (?<!\d) evita que el 9 del 593 se tome como el número: así el resto del texto no pierde dígitos
const PATRON_TELEFONO_SRC = String.raw`(?<!\d)(?:\+?593[\s-]?0?|0)?9\d[\s-]?\d{3}[\s-]?\d{4}`;
// Mismo patrón con grupos: prefijo (593, +593 o 0) y los 9 dígitos del número
const PATRON_TELEFONO_GRUPOS = new RegExp(String.raw`(?<!\d)(\+?593[\s-]?0?|0)?(9\d)[\s-]?(\d{3})[\s-]?(\d{4})`);

// Quita artículos para que "kit para la lluvia" y "kit para lluvia" coincidan
const quitarArticulos = (s) => s.replace(/\b(la|el|las|los|un|una|unos|unas|de|del)\b/g, " ").replace(/\s+/g, " ").trim();

// Cómo se nombra cada producto en el chat, y las palabras que lo identifican (sin tildes, en minúsculas)
const NOMBRE_CORTO = { "KIT-01": "el traje impermeable", "NB-530": "las zapatillas New Balance 530", "AIRE-01": "el aire acondicionado portátil", "FORRO-01": "el forro cobertor para carro", "CUERINA-01": "el forro de cuerina", "CAMI-01": "las camisetas waffle" };
// Precio que se muestra. Un producto por tramos (camisetas) muestra desde cuánto y qué promos hay
const precioTexto = (p) =>
  p.promos ? `desde $${Math.min(...p.promos.map((x) => x.precio)).toFixed(2)} (promos de ${promosQueSeOfrecen(p).map((x) => x.cantidad).join(", ")} piezas)` : `$${p.precio.toFixed(2)}`;
const MENCIONES_PRODUCTO = {
  "KIT-01": /traje|impermeable|chompa|pantalon|franja|\bkit\b|lluvia/,
  "NB-530": /zapatill|new balance|nb[- ]?530|tenis|zapatos?\b/,
  "AIRE-01": /aire acondicionado|airflow|aire portatil|refresca tus espacios/,
  "CAMI-01": /camisas?|camiseta|waffle|slim fit/,
  // El forro de felpa no se nombra en un texto que habla del forro de cuerina ("cobertor de cuerina")
  "FORRO-01": /^(?![\s\S]*cuerina)[\s\S]*(forro|cobertor|felpa|\bsuv\b)/,
  "CUERINA-01": /cuerina|cuero/,
};
// Qué productos nombra un texto (el del cliente o el de la IA)
function productosMencionados(texto) {
  const t = norm(String(texto || ""));
  return Object.keys(MENCIONES_PRODUCTO).filter((c) => MENCIONES_PRODUCTO[c].test(t));
}
// La IA no habla de un producto que el cliente no preguntó. Si ya hay un producto en el chat, tampoco habla del otro.
function productoFueraDeLugar(s, respuesta) {
  const ultimo = [...s.historial].reverse().find((h) => h.rol === "user")?.texto || "";
  const preguntados = productosMencionados(ultimo);
  const enfocado = preguntados.length ? preguntados : s.producto ? [s.producto.codigo] : [];
  if (!enfocado.length) return false;
  return productosMencionados(respuesta).some((c) => !enfocado.includes(c));
}
// "menú" con un producto ya elegido: solo los modelos de ese producto, o su bienvenida si no tiene modelos
function menuDelProducto(s) {
  const p = s.producto;
  if (p.modelos?.length) {
    const nombres = p.modelos.filter((m) => !m.solo_si_pregunta).map((m) => m.nombre).join(", ");
    return `Tenemos estos modelos de ${p.seguimiento || NOMBRE_CORTO[p.codigo]}: ${nombres}. ¿Cuál te gusta? 😊`;
  }
  return respuestaSaludo(p, s);
}

// Lo que mostramos cuando el cliente pide "menú" o saluda sin decir qué busca (sin IA)
// Así se presenta el asistente en el chat
const PRESENTACION = "Soy Alexis, el asistente de ventas de Vivo Store 😊.";
const PREGUNTA_IDENTIDAD = /\b(con quien (hablo|estoy hablando|habla)|quien (eres|es este|me (habla|escribe)|habla|escribe)|como te llamas|cual es tu nombre|eres (un |una )?(bot|robot|persona|humano|humana|ia|inteligencia artificial)|eres real)\b/;

function respuestaMenuFija() {
  const lista = Object.values(PRODUCTOS)
    .map((p) => `• ${p.nombre}: ${precioTexto(p)} con envío gratis, pagas al recibir`)
    .join("\n");
  return `${PRESENTACION}\n\nAhorita tenemos estos modelos:\n${lista}\n\n¿Por cuál de estos productos preguntas? 😊`;
}

// Lista de productos que tenemos, para preguntar cuál busca el cliente
function listaDeProductos() {
  const nombres = Object.values(NOMBRE_CORTO);
  return `${nombres.slice(0, -1).join(", ")} o ${nombres[nombres.length - 1]}`;
}

// Qué producto nombra un texto (por ejemplo, el título o el cuerpo de un anuncio). Si nombra más de uno, no se decide
function productoDeTexto(texto) {
  if (!texto) return undefined;
  const mencionados = productosMencionados(texto);
  if (mencionados.length) return mencionados.length === 1 ? PRODUCTOS[mencionados[0]] : undefined;
  const t = quitarArticulos(norm(texto));
  return Object.values(PRODUCTOS).find((p) => p.palabras.some((w) => t.includes(w)));
}

// Respuesta de reglas cuando todavía no sabemos qué producto busca el cliente:
// se pregunta cuál, sin un "no entendí" que deja al cliente sin salida
function respuestaPara(texto) {
  const t = norm(texto).trim();
  if (["hola", "buenas"].includes(t)) return respuestaMenuFija();
  return `Con gusto 😊. ¿Por cuál producto preguntas? Tenemos ${listaDeProductos()}.`;
}
// Saludo o agradecimiento sin producto ("hola", "gracias"): se presenta y pregunta por cuál producto pregunta
function saludoSinProducto(texto) {
  const saludo = /hola|buen/.test(norm(texto)) ? `¡Hola! ${PRESENTACION}` : "¡Con gusto! 😊";
  return `${saludo} ¿Por cuál producto preguntas? Tenemos ${listaDeProductos()}.`;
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
      modelo: null, // color o modelo del producto (solo los productos con "modelos", como las zapatillas)
      ciudad: null,
      intentos: 0,
      textoFormulario: "",
      historial: [], // últimos mensajes del cliente y del bot, para que la IA responda con contexto
      preguntasSinCierre: 0, // preguntas respondidas dentro del formulario desde el último cierre
      ultimoMensaje: null, // última vez que escribió el cliente (en ms)
      seguimientos: 0, // seguimientos enviados desde el último mensaje del cliente (máximo 2)
      ultimoSeguimiento: null,
      jornadaSeguimiento: null, // "M" o "T": jornada del último seguimiento
      pendienteRecordatorio: false, // hay datos del formulario sin terminar que todavía no se recordaron
      recordatorioClave: null, // lista de datos que falta que ya se mandó al cliente (no se vuelve a mandar igual)
      humanoHasta: null, // hasta cuándo una persona de la tienda atiende: el bot no manda recordatorios ni seguimientos
      proveedor: false, // chat de un proveedor (la tienda le pidió fotos y videos): el bot no contesta
      postventa: false, // cliente que ya compró y pregunta por su pedido: el equipo lo atiende, el bot no contesta
      pospuestoDesde: null, // cuándo dijo el cliente que está ocupado o que escribe después (ms); el bot no insiste mientras tanto
      acusesPospuesto: 0, // cuántas veces se le dio el acuse de "ocupado"
      acusesSinDatos: 0, // acuses que se dan en lugar de repetir la lista de datos
      asesoria: null, // "preguntada": el bot ya preguntó para qué lo necesita; "lista": ya lo asesoró y puede pedir los datos
    });
  }
  return sesiones.get(cliente);
}

// Qué pregunta hace el cliente (texto ya normalizado: sin tildes y en minúsculas)
const REGLAS_INTENCION = [
  // Cambio de talla: va antes que "talla" y "garantía" (que también nombran el cambio); se escala al equipo
  ["cambio_talla", /\b(cambi\w*|devol\w*)\b[\s\S]{0,30}\btallas?\b|\bmandar? a cambiar\b/],
  ["video", /video/],
  // Manga larga o cuello en V: la tienda no tiene esos modelos. Solo la contesta la ficha que tiene respuestas.sin_variante (la camiseta)
  ["sin_variante", /\bmangas? ?largas?\b|\bcuello (de |tipo |en )?v\b|\bescote (de |tipo |en )?v\b/],
  // "oversize" (también "overseas") es la línea de camisetas oversize: solo los productos con esa respuesta la contestan.
  // Incluye la mala escritura frecuente: oversise, overzise, overzie, oversaiz, oversight, overside, over size...
  ["oversize", /overs[ie]z|overseas|\bover ?(size|sise|sze|zise|zize|siz|zie|zi|saiz|saize|saise|sais|zaiz|zaize|side|sight|sigth|site|seis|seize|siez|sice)\b|\bo?vesize\b|\bovresize\b/],
  // "cómo es" (sin más texto) pide la descripción del producto
  ["descripcion", /^(y |ya |ok |entonces |bueno )?¿?(como (es|son)|que es|de que (se trata|trata)|que (ofrecen|venden))( (esto|eso|este|ese|el producto|la oferta))?\??$/],
  // "¿enfría?", "¿cuánto enfría?", "¿enfría de verdad?": solo lo tienen los productos con respuesta de enfriar (el aire).
  // Va antes que "confianza", para que "de verdad" no se tome como pregunta de confianza
  ["enfria", /enfri|refresc|\bfrio\b|calor|\bm2\b|m²|metros? cuadrad/],
  // "¿la tela es cómoda?", "¿pica?", "¿hace calor?": en las telas se contesta que no hacen calor y son cómodas.
  // Va después de "enfria" (el aire también dice "calor") y solo cuenta en los productos de tela (ver aplicaIntencion)
  ["comodidad", /comod|\bpic(a|an|ar)\b|\bcalor\b|\bcalurosa?s?\b|\bsudor|\bsofoc|\bcalient/],
  // Camisetas: "ver antes de comprar", "revisar antes de pagar", "probármela antes": en Quito se llevan varias tallas a domicilio para probarlas.
  // Va antes de "abrir" y "comprar", que también nombran el revisar antes de pagar. Solo aplica donde la ficha tiene respuestas.probar (ver aplicaIntencion)
  ["probar", /\b(?:ver(?:las?|los?|me|la|lo)?|revis\w*|medir\w*|prob\w*|prueb\w*)\b[\s\S]{0,30}\bantes\b|\bantes\b[\s\S]{0,30}\b(?:ver(?:las?|los?|me|la|lo)?|revis\w*|medir\w*|prob\w*|prueb\w*)\b/],
  // Abrir o revisar el paquete antes de pagar: va antes de "comprar" (que también atrapa "pedido"). Solo se contesta si el cliente lo pregunta
  ["abrir", /\babrir\w*|\bdesempa(c|q)\w*|\bdestap\w*|\brevis\w*[\s\S]{0,40}\b(paquete|caja)\b|\b(paquete|caja)\b[\s\S]{0,40}\brevis\w*|\brevis\w*[\s\S]{0,40}\bantes de pag/],
  ["comprar", /comprar|\bpedido\b|\bpedir\b|me lo llevo|lo compro|quiero (el|un|uno)\b/],
  // Precio de una sola pieza ("cuánto cuesta una camiseta"). Solo con cantidad de una: sin números mayores, promos, pack,
  // envío ni pago (esos tienen su respuesta). Solo aplica donde la ficha tiene respuestas.precio_unitario (ver aplicaIntencion)
  ["precio_unitario", /^(?![\s\S]*\b(?:envio|entrega|llega|pag\w*|cobr\w*|efectivo|demora|tarda|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|docena|docenas|pack|promos?|varias|varios|unas|unos|juntas|juntos)\b)(?![\s\S]*(?:[2-9]|\d\d))(?=[\s\S]*\b(?:una|un|uno|sola|solo|cada|1)\b)(?=[\s\S]*(?:precio|valor|costo|cuanto (?:cuesta|vale|es|sale)|a cuanto (?:sale|cuesta|vale)))/],
  // "cuánto sale" también pregunta el precio, salvo cuando habla del envío o del pago ("cuánto sale el envío")
  ["precio", /precio|cuanto (cuesta|vale|es|sale(?![\s\S]*(?:envio|entrega|llega|pag)))|\bvalor\b|\bcosto\b/],
  ["envio", /envio|entrega|llega|demora|tarda|cuantos dias|cuando llega|domicilio/],
  ["pago", /\bpag|efectivo|cobr|contra ?entrega/],
  ["retiro", /retir|agencia/],
  ["garantia", /garantia|danad|defect|\bdevol\w*(?![\s\S]{0,30}\btallas?\b)|\bcambi\w*(?![\s\S]{0,30}\btallas?\b)/],
  ["ubicacion", /donde estan|donde queda|donde estas|donde son|donde somos|donde es\b|ubicad|de donde|pelileo/],
  ["confianza", /confiable|confianza|estafa|fiable|es real|verdad|seguro/],
  ["pintura", /pintura|\braya|\brall?a|rayar|rasp|maltrat/],
  ["dimension", /dimension|tamano|tamanio|cuanto mide/],
  ["tallaje", /(?![\s\S]*\b(?:quier|quis|llevo|lleve)\w*)(?:\b(talla|tallas|zapatos?|calzado|numero)\b.*\b(grand|chic|peque|comun|normal|ajust)|\b(vienen|quedan?|ajustan?)\b.*\b(grand|chic|peque))/],
  // "¿fotos de la parte interna?", "¿cómo se ve por dentro?", "¿es grueso?", "¿es de buena calidad?": solo lo contestan los productos con respuesta de interior.
  // Va antes que "material", que también contesta "grueso"
  ["interior", /parte interna|fotos? internas?|fotos? interiores?|\binterna\b|\binteriores?\b|por dentro|\bgrueso|calidad/],
  ["material", /forrad|grueso|grosor|material|impermeable|resistente|reforzad|tela|lluvia|felpa|\bfin(o|os|a|as)\b|delgad/],
  ["colores", /color|modelo|verde|negro|militar/],
  ["medidas", /medida|centimetro|\bcm\b|largo|ancho/],
  // "cuál es la diferencia entre M y L": va antes que "talla", para que las letras M y L no se tomen como talla
  ["diferencia", /diferencia/],
  ["talla", /talla|\bxxxl\b|\bxxl\b|\bxl\b|\bl\b|\bm\b/],
];

// Si una intención aplica a este producto. "enfria" y "oversize" solo cuentan donde la ficha tiene su respuesta;
// "comodidad" solo en los productos de tela (el aire también dice "calor", pero para enfriar)
function aplicaIntencion(k, producto) {
  if (["enfria", "oversize", "interior", "sin_variante", "probar"].includes(k)) return Boolean(producto?.respuestas?.[k]);
  if (k === "comodidad") return Boolean(producto?.respuestas?.material);
  if (k === "precio_unitario") return Boolean(producto?.respuestas?.[k]);
  return true;
}
function intencion(tn, producto = null) {
  const regla = REGLAS_INTENCION.find(([k, re]) => re.test(tn) && aplicaIntencion(k, producto));
  return regla ? regla[0] : null;
}
// Respuestas que valen para todos los productos. La ficha de cada producto puede tener la suya, y esa es la que se usa
const RESPUESTAS_GENERALES = {
  pago: "Pagas al recibir el producto en tus manos, no antes, para tu seguridad 😊.",
  tallaje: "Déjame confirmarlo con el equipo para que la talla te quede bien 😊. Mientras tanto, ¿qué talla usas normalmente?",
  diferencia: "Las medidas exactas por talla te las confirma el equipo 😊.",
  comodidad: "No hacen calor y son muy cómodas 😊.",
  abrir: "Servientrega no deja abrir los pedidos 😊. Si tienes cobertura con nuestro correo propio, te podemos dar la opción de abrir el pedido, pero te avisamos con antelación.",
};
function respuestaDe(producto, intent) {
  // "cómo es" resume la oferta de cualquier producto (ver resumenOferta)
  if (intent === "descripcion" && producto) return resumenOferta(producto);
  return producto?.respuestas?.[intent] ?? RESPUESTAS_GENERALES[intent];
}
// Resumen de la oferta: qué es, precio, envío gratis, pago al recibir y la agencia de envío.
// Cada producto aporta su frase corta en "resumen"; el precio sale de sus datos.
function resumenOferta(producto) {
  const que = producto.resumen || `Este es ${producto.nombre}.`;
  const p = Number(producto.precio).toFixed(2);
  const precio = producto.precio_dos_pares
    ? `Cada par cuesta $${p}, o 2 pares por $${Number(producto.precio_dos_pares).toFixed(2)}.`
    : `Cuesta $${p}.`;
  return `${que} ${precio} Envío gratis. Pagas al recibir el producto en tus manos, no antes, para tu seguridad 😊. Hacemos todos los envíos con Servientrega, Gintracom o Laar Courier 🚚.`;
}
// Todas las intenciones del mensaje que tienen respuesta, en el orden de REGLAS_INTENCION
function intencionesDelMensaje(tn, producto) {
  const lista0 = REGLAS_INTENCION.filter(([k, re]) => re.test(tn) && aplicaIntencion(k, producto) && respuestaDe(producto, k)).map(([k]) => k);
  // La respuesta de interior ya dice que es grueso e impermeable: no se repite la de material
  const lista1 = lista0.includes("interior") ? lista0.filter((k) => k !== "material") : lista0;
  // "ver antes de pagar" (probar) ya dice que se paga al recibir y que se puede probar: no suma la de abrir ni la de pago
  const lista = lista1.includes("probar") ? lista1.filter((k) => k !== "abrir" && k !== "pago") : lista1;
  // "Las tallas vienen grandes" (tallaje) y "la diferencia entre M y L" no suman la respuesta de talla: la letra no es un dato
  const quitaTalla = lista.includes("tallaje") || lista.includes("diferencia");
  // "¿cuánto cuesta una camiseta?": la respuesta de una sola ya da el precio; no se suma el de las promos
  const sinPrecio = lista.includes("precio_unitario") ? lista.filter((k) => k !== "precio") : lista;
  // "¿enfría de verdad?" pregunta por el producto: no suma la respuesta de confianza en la tienda
  const sinConfianza = sinPrecio.includes("enfria") ? sinPrecio.filter((k) => k !== "confianza") : sinPrecio;
  // Cambio de talla: la respuesta es escalar al equipo; no se suman las tallas ni la garantía que también nombran el cambio
  if (sinConfianza.includes("cambio_talla")) return sinConfianza.filter((k) => k !== "talla" && k !== "garantia");
  return quitaTalla ? sinConfianza.filter((k) => k !== "talla") : sinConfianza;
}
// Tallas de EE. UU. (zapatos): cada talla de EE. UU. tiene su equivalente en Ecuador, en la tabla tallas_eeuu de la ficha
function equivalenciaEEUU(texto, producto) {
  const tabla = producto?.tallas_eeuu;
  const t = norm(texto);
  if (!tabla || !/\bee\.?\s?uu\b|eeuu|estados unidos|americ|\bus\b|\busa\b/.test(t)) return null;
  const numero = t.match(/\d+(?:[.,]\d+)?/)?.[0]?.replace(",", ".");
  if (!numero) return null;
  const pide = /hombre|varon|caballero|masculin/.test(t) ? "hombre" : /mujer|dama|femenin|senora/.test(t) ? "mujer" : null;
  const generos = pide ? [pide] : Object.keys(tabla).filter((g) => tabla[g][numero] !== undefined);
  if (generos.length === 0) return `No tengo la talla ${numero} de EE. UU. en la tabla 😊. ¿Me confirmas qué talla usas normalmente?`;
  if (generos.length > 1) return "¿Es para hombre o para mujer? Así te digo la talla en Ecuador 😊.";
  const genero = generos[0];
  const ec = tabla[genero][numero];
  if (ec === undefined) return `No tengo la talla ${numero} de EE. UU. para ${genero} en la tabla 😊. ¿Me confirmas qué talla usas normalmente?`;
  const tenemos = producto.tallas?.numericas?.includes(ec);
  return `La talla ${numero} de EE. UU. para ${genero} equivale a la ${ec} en Ecuador 😊. ${tenemos ? "Sí la tenemos." : "Esa talla todavía no la tengo confirmada; déjame confirmarlo con el equipo."}`;
}
// Respuesta a una talla de EE. UU. Si también pregunta por los modelos, se suma la lista de modelos
function respuestaEEUU(texto, tn, producto) {
  const eq = equivalenciaEEUU(texto, producto);
  if (!eq) return null;
  const textos = [eq];
  // Si pregunta también por el precio, el envío o el pago, se contestan también
  for (const k of intencionesDelMensaje(tn, producto)) {
    if (["precio", "envio", "pago"].includes(k)) textos.push(respuestaDe(producto, k));
  }
  if (/modelo/.test(tn) && producto.modelos && respuestaDe(producto, "colores")) textos.push(respuestaDe(producto, "colores"));
  return { texto: textos };
}
// Si el mensaje trae dos preguntas de texto ("el envío y el pago") se contestan las dos. El video va solo
// La guía de tallas solo se manda cuando el cliente la pide por su nombre ("guía de tallas", "tabla de tallas").
// Una pregunta de talla, o decir su talla ("mi talla es XL"), no la manda
const PIDE_GUIA_TALLAS = /\b(guias?|tablas?)\b[\s\S]{0,20}\b(tall\w*|medidas?)\b|\b(tall\w*|medidas?)\b[\s\S]{0,20}\b(guias?|tablas?)\b/;
function conGuiaDeTallas(r, producto, texto) {
  const guia = producto?.guia_tallas;
  if (!r || !guia?.length || !PIDE_GUIA_TALLAS.test(norm(String(texto || "")))) return r;
  const base = typeof r === "string" ? { texto: r } : r;
  const fotos = [...(base.fotos || [])];
  for (const f of guia) if (!fotos.some((x) => x.archivo === f.archivo)) fotos.push(f);
  return { ...base, fotos };
}
// Una pregunta por el interior (fotos de la parte interna, si es grueso o de buena calidad) también manda la foto del interior, si la ficha la tiene en fotos_interior
function conFotosInteriores(r, producto, intents) {
  const interior = producto?.fotos_interior;
  if (!r || !interior?.length || !intents.includes("interior")) return r;
  const base = typeof r === "string" ? { texto: r } : r;
  const fotos = [...(base.fotos || [])];
  for (const f of interior) if (!fotos.some((x) => x.archivo === f.archivo)) fotos.push(f);
  return { ...base, fotos: fotosExistentes({ ...producto, fotos }) };
}
// Camisetas: preguntar de dónde son (ubicación) manda las fotos de ubicación de la ficha, si las tiene
function conFotosUbicacion(r, producto, intents) {
  const ubicacion = producto?.fotos_ubicacion;
  if (!r || !ubicacion?.length || !intents.includes("ubicacion")) return r;
  const base = typeof r === "string" ? { texto: r } : r;
  const fotos = [...(base.fotos || [])];
  for (const f of ubicacion) if (!fotos.some((x) => x.archivo === f.archivo)) fotos.push(f);
  return { ...base, fotos: fotosExistentes({ ...producto, fotos }) };
}
// Manga larga o cuello en V: se manda la foto de los modelos, la carta de colores y las de maniquí (fotos_sin_variante de la ficha y fotos_maniqui)
function conFotosSinVariante(r, producto, intents) {
  const fotosVariante = producto?.fotos_sin_variante;
  if (!r || !fotosVariante?.length || !intents.includes("sin_variante")) return r;
  const base = typeof r === "string" ? { texto: r } : r;
  const fotos = [...(base.fotos || [])];
  for (const f of [...fotosVariante, ...fotosManiqui(producto)]) if (!fotos.some((x) => x.archivo === f.archivo)) fotos.push(f);
  return { ...base, fotos: fotosExistentes({ ...producto, fotos }) };
}
function respuestaDeVarias(intents, producto, s, texto = "") {
  return conFotosSinVariante(conFotosUbicacion(conFotosInteriores(conGuiaDeTallas(respuestaDeVariasBase(intents, conOferta(producto, s), s, texto), producto, texto), producto, intents), producto, intents), producto, intents);
}
// Pregunta por una talla concreta ("¿tienen talla L?"): si la ficha trae tallas_letras y la talla está, se dice que sí
function tallaConcretaEnPregunta(producto, texto) {
  const tallas = producto?.tallas_letras;
  if (!tallas?.length) return null;
  const m = norm(texto || "").match(/\btalla\s+(xxs|xs|s|m|l|xl|xxl|2xl|3xl|4xl|5xl|xxxl)\b/);
  if (!m) return null;
  const talla = m[1] === "2xl" ? "XXL" : m[1].toUpperCase();
  if (tallas.includes(talla)) return (producto.respuestas?.talla_si || "Sí tenemos talla {talla} 😊.").replace("{talla}", talla);
  return producto.respuestas?.talla_fuera || null;
}
function respuestaDeVariasBase(intents, producto, s, texto = "") {
  if (intents[0] === "video") return respuestaVideo(producto, s, texto);
  // Camisetas: "ver antes de pagar" depende de la ciudad (en Quito se llevan varias tallas a domicilio para probarlas)
  if (intents.includes("probar") && producto?.respuestas?.probar_quito) {
    const otras = intents.filter((k) => k !== "probar").map((k) => respuestaDe(producto, k));
    if (otras.every((t) => typeof t === "string")) return { texto: [respuestaProbarCamisetas(s, producto, texto), ...otras] };
  }
  if (intents[0] === "talla") {
    const concreta = tallaConcretaEnPregunta(producto, texto);
    if (concreta) return { texto: concreta };
  }
  // Camisetas: la ubicación es la de Quito sin local (sin el envío seguro); la entrega para probar solo se ofrece en Quito
  if (intents.includes("ubicacion") && producto?.respuestas?.ubicacion_quito) {
    const otras = intents.filter((k) => k !== "ubicacion").map((k) => respuestaDe(producto, k));
    if (otras.every((t) => typeof t === "string")) return { texto: [...respuestaUbicacionCamisetas(s, producto, texto), ...otras] };
  }
  if (intents.length >= 2 && intents.every((k) => typeof respuestaDe(producto, k) === "string")) {
    const textos = intents.map((k) => respuestaDe(producto, k));
    if (intents.includes("ubicacion")) textos.splice(intents.indexOf("ubicacion") + 1, 0, ENVIO_SEGURO);
    return { texto: textos };
  }
  const r = respuestaDe(producto, intents[0]);
  return intents[0] === "ubicacion" && typeof r === "string" ? { texto: [r, ENVIO_SEGURO] } : r;
}

// Si el cliente manda una de estas preguntas dentro del formulario, se responde y el formulario sigue igual
const PREGUNTAS_EN_FORMULARIO = ["precio", "precio_unitario", "envio", "garantia", "cambio_talla", "ubicacion", "confianza", "material", "interior", "colores", "medidas", "video", "pintura", "dimension", "pago", "tallaje", "diferencia", "descripcion", "comodidad", "oversize", "retiro", "sin_variante", "probar"];
// Palabras que indican que el mensaje trae un dato del pedido (calle, talla, agencia, color...)
const PISTA_DATO = /calle|avenida|\bav\b|frente|al lado|esquina|casa|referencia|talla|agencia|retir|servientrega|gintracom|laar|courier|cerca|parque|edificio|edif|depto|departamento|junto|conjunto|torre|bloque|marron|beige|crema|plomo|\b(xxxl|xxl|xl|l|m)\b|\b(verde|negro|militar|blanco|azul|plata|plateado|rojo|gris|marino|navy)\b/;
// "Ya lo mandé", "ya le di mis datos", "qué datos si ya lo mandé" (también con errores: "fatos", "mande")
const YA_MANDO = /\bya\b[^.?!]{0,16}\b((mand|envi|dej|escrib)\w*|(di|dimos)\b)|\b(que|qu[eé])\s+(dat[ao]s?|fat[ao]s|dats)\s+si\b/;

// Dentro del formulario, cada dos preguntas el bot vuelve a pedir los datos para cerrar la venta
const PREGUNTAS_PARA_CIERRE = 2;
const TEXTO_CIERRE_FORMULARIO = "Si te sirve, te dejo el pedido listo 😊 ¿Me ayudas con tus datos?";

// Ciudades base del bot, más las provincias, cantones, ciudades y parroquias de la base de logística (cobertura/lugares.json).
// Se generan con scripts/generar_lugares.js. Solo reconoce el nombre; no decide si hay envío.
const CIUDADES_BASE =
  /tungurahua|pelileo|ambato|pichincha|quito|guayas|guayaquil|azuay|cuenca|manabi|manta|portoviejo|el oro|machala|santo domingo|loja|imbabura|ibarra|cotopaxi|latacunga|chimborazo|riobamba|los rios|babahoyo|esmeraldas|santa elena|orellana|sucumbios|napo|pastaza|morona|zamora|galapagos|carchi|canar|bolivar|duran|milagro|daule|samborondon|la libertad|sangolqui|tena|puyo|tulcan/;
const LUGARES = require("./cobertura/lugares.json");
const escaparRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const alternativas = (lista) => [...lista].sort((a, b) => b.length - a.length).map(escaparRegex).join("|");
// Palabras que también son calles, apellidos, nombres de persona o palabras comunes (Vinces, Sucre, Colón, Mira...).
// No cuentan como ciudad por sí solas: en cada mensaje la IA decide si el cliente da uno de esos nombres como lugar de entrega (ver interpretarCiudad)
const AMBIGUOS = new Set([
  ...LUGARES.ambiguos, "bolivar", "duran", "ibarra", "zamora", "orellana", "milagro", "pichincha", "chimborazo", "cotopaxi", "tungurahua", "carchi", "libertad",
]);
// Provincia de cada ciudad (cabecera cantonal) del Ecuador. Si el cliente da la ciudad, el bot ya sabe la provincia:
// no la vuelve a preguntar, y la dirección no la cambia ("Cuenca" es Azuay aunque la calle diga "Pichincha")
const PROVINCIA_DE_CIUDAD = {
  // Azuay
  cuenca: "Azuay", gualaceo: "Azuay", giron: "Azuay", paute: "Azuay", sigsig: "Azuay", chordeleg: "Azuay", nabon: "Azuay", ona: "Azuay",
  pucara: "Azuay", "sevilla de oro": "Azuay", guachapala: "Azuay", "camilo ponce enriquez": "Azuay", "santa isabel": "Azuay",
  // Bolívar
  guaranda: "Bolívar", chillanes: "Bolívar", echeandia: "Bolívar", caluma: "Bolívar",
  // Cañar
  azogues: "Cañar", biblian: "Cañar", "la troncal": "Cañar", suscal: "Cañar", "el tambo": "Cañar", deleg: "Cañar",
  // Carchi
  tulcan: "Carchi", "san gabriel": "Carchi",
  // Chimborazo
  riobamba: "Chimborazo", alausi: "Chimborazo", guano: "Chimborazo", chambo: "Chimborazo", chunchi: "Chimborazo", colta: "Chimborazo",
  guamote: "Chimborazo", pallatanga: "Chimborazo", penipe: "Chimborazo", cumanda: "Chimborazo",
  // Cotopaxi
  latacunga: "Cotopaxi", "la mana": "Cotopaxi", pangua: "Cotopaxi", pujili: "Cotopaxi", salcedo: "Cotopaxi", saquisili: "Cotopaxi", sigchos: "Cotopaxi",
  // El Oro
  machala: "El Oro", arenillas: "El Oro", balsas: "El Oro", chilla: "El Oro", "el guabo": "El Oro", huaquillas: "El Oro", marcabeli: "El Oro",
  pinas: "El Oro", portovelo: "El Oro", zaruma: "El Oro", "las lajas": "El Oro", "santa rosa": "El Oro",
  // Esmeraldas
  esmeraldas: "Esmeraldas", atacames: "Esmeraldas", "eloy alfaro": "Esmeraldas", muisne: "Esmeraldas", quinide: "Esmeraldas",
  rioverde: "Esmeraldas", "san lorenzo": "Esmeraldas", "la concordia": "Esmeraldas",
  // Galápagos
  "puerto baquerizo moreno": "Galápagos", "puerto ayora": "Galápagos", "san cristobal": "Galápagos",
  // Guayas
  guayaquil: "Guayas", playas: "Guayas", daule: "Guayas", duran: "Guayas", milagro: "Guayas", samborondon: "Guayas", balzar: "Guayas", colimes: "Guayas",
  "el triunfo": "Guayas", empalme: "Guayas", naranjal: "Guayas", naranjito: "Guayas", palestina: "Guayas", "pedro carbo": "Guayas",
  salitre: "Guayas", "santa lucia": "Guayas", yaguachi: "Guayas", nobol: "Guayas", "isidro ayora": "Guayas",
  "lomas de sargentillo": "Guayas", "simon bolivar": "Guayas",
  // Imbabura
  ibarra: "Imbabura", "antonio ante": "Imbabura", atuntaqui: "Imbabura", cotacachi: "Imbabura", otavalo: "Imbabura", pimampiro: "Imbabura", urcuqui: "Imbabura",
  // Loja
  loja: "Loja", calvas: "Loja", catamayo: "Loja", celica: "Loja", chaguarpamba: "Loja", espindola: "Loja", gonzanama: "Loja", macara: "Loja",
  pindal: "Loja", puyango: "Loja", saraguro: "Loja", sozoranga: "Loja", zapotillo: "Loja", quilanga: "Loja",
  // Los Ríos
  babahoyo: "Los Ríos", montalvo: "Los Ríos", puebloviejo: "Los Ríos", quevedo: "Los Ríos", vinces: "Los Ríos", "buena fe": "Los Ríos",
  valencia: "Los Ríos", mocache: "Los Ríos", quinsaloma: "Los Ríos",
  // Manabí
  portoviejo: "Manabí", manta: "Manabí", chone: "Manabí", jipijapa: "Manabí", pedernales: "Manabí", "puerto lopez": "Manabí",
  rocafuerte: "Manabí", "san vicente": "Manabí", "santa ana": "Manabí", tosagua: "Manabí", montecristi: "Manabí",
  "bahia de caraquez": "Manabí", pajan: "Manabí", jama: "Manabí", "flavio alfaro": "Manabí", jaramijo: "Manabí",
  // Morona Santiago
  macas: "Morona Santiago", gualaquiza: "Morona Santiago", sucua: "Morona Santiago", logrono: "Morona Santiago", taisha: "Morona Santiago",
  tiwintza: "Morona Santiago", huamboya: "Morona Santiago", palora: "Morona Santiago",
  // Napo
  tena: "Napo", archidona: "Napo", "el chaco": "Napo",
  // Orellana
  "francisco de orellana": "Orellana", loreto: "Orellana", "la joya de los sachas": "Orellana", coca: "Orellana", "nuevo rocafuerte": "Orellana",
  // Pastaza
  puyo: "Pastaza", arajuno: "Pastaza",
  // Pichincha
  quito: "Pichincha", sangolqui: "Pichincha", cayambe: "Pichincha", machachi: "Pichincha", tabacundo: "Pichincha", "los bancos": "Pichincha",
  "puerto quito": "Pichincha", "pedro vicente maldonado": "Pichincha", "san miguel de los bancos": "Pichincha", ruminahui: "Pichincha",
  // Santa Elena
  "santa elena": "Santa Elena", "la libertad": "Santa Elena", salinas: "Santa Elena",
  // Santo Domingo de los Tsáchilas
  "santo domingo": "Santo Domingo de los Tsáchilas",
  // Sucumbíos
  "lago agrio": "Sucumbíos", "nueva loja": "Sucumbíos", shushufindi: "Sucumbíos", cascales: "Sucumbíos", cuyabeno: "Sucumbíos",
  "gonzalo pizarro": "Sucumbíos", putumayo: "Sucumbíos",
  // Tungurahua
  ambato: "Tungurahua", pelileo: "Tungurahua", pillaro: "Tungurahua", cevallos: "Tungurahua", tisaleo: "Tungurahua",
  // Zamora Chinchipe
  zamora: "Zamora Chinchipe", yantzaza: "Zamora Chinchipe", "el pangui": "Zamora Chinchipe", "centinela del condor": "Zamora Chinchipe",
  nangaritza: "Zamora Chinchipe", palanda: "Zamora Chinchipe", paquisha: "Zamora Chinchipe", yacuambi: "Zamora Chinchipe", zumba: "Zamora Chinchipe",
};
// Nombres que también son palabras, calles o apellidos: sirven para la provincia de su ciudad, pero no para reconocer
// la ciudad dentro de un mensaje ni para decir que el texto ya trae una provincia
const SIN_RECONOCER = new Set(["san gabriel", "el tambo", "ona", "san lorenzo", "santa rosa", "santa ana", "san vicente", "santa lucia",
  "san cristobal", "la mana", "el chaco", "la concordia", "santa isabel", "cevallos", "salcedo", "montalvo", "quevedo", "palanda", "macara",
  "colta", "chone", "empalme", "palestina", "simon bolivar", "pedro carbo", "eloy alfaro", "rocafuerte", "flavio alfaro", "isidro ayora",
  "gonzalo pizarro", "el pan", "los bancos", "chilla", "balsas", "valencia", "salinas", "loreto", "zumba", "guano", "jama", "zamora",
  "espindola", "cascales", "pinas", "pangua", "naranjal"]);
const NOMBRES_DE_CIUDAD = Object.keys(PROVINCIA_DE_CIUDAD).filter((n) => !SIN_RECONOCER.has(n));
const CIUDAD_CON_PROVINCIA = new RegExp(`(?<![a-z])(?:${alternativas(NOMBRES_DE_CIUDAD)})(?![a-z])`);
// Provincia de la ciudad dicha ("Cuenca" → Azuay), o null si no es una ciudad de la lista
const provinciaDeCiudad = (ciudad) => (ciudad ? PROVINCIA_DE_CIUDAD[norm(ciudad)] || null : null);
// Provincia del pedido: la de la ciudad que dijo el cliente, en el chat o en el formulario. Sin ciudad de la lista, null
const provinciaDelPedido = (s) => provinciaDeCiudad(s.ciudad || ciudadEtiquetada(s.textoFormulario) || ciudadEnTexto(sinLineasDeNombre(s.textoFormulario || "")));
const TODOS_LOS_NOMBRES = [...new Set([...LUGARES.nombres, ...CIUDADES_BASE.source.split("|"), ...NOMBRES_DE_CIUDAD])];
// Nombres seguros: el bot los reconoce directo
const CIUDADES = new RegExp(`(?<![a-z])(?:${alternativas(TODOS_LOS_NOMBRES.filter((n) => !AMBIGUOS.has(n)))})(?![a-z])`);
// Nombres dudosos: si aparecen en el mensaje, la IA decide
const DUDOSAS_RE = new RegExp(`(?<![a-z])(?:${alternativas(AMBIGUOS)})(?![a-z])`);
const PROVINCIAS =
  /azuay|bolivar|canar|carchi|chimborazo|cotopaxi|el oro|esmeraldas|galapagos|guayas|imbabura|loja|los rios|manabi|morona|napo|orellana|pastaza|pichincha|santa elena|santo domingo|sucumbios|tungurahua|zamora/;

// Revisa que el formulario tenga todos los datos. Devuelve lo que falta.
// "conocidos" son la talla y la ciudad que el cliente ya dio antes en el chat: no se vuelven a pedir.
// Nombre dentro de un mensaje largo: "mi nombre es William Iván Palma" o "Miguel Zambrano Vera WhatsApp 0985..."
const NOMBRE_CON_PALABRA = /(?:nombre(?:\s+completo)?(?:\s+es)?\s*:?|me llamo)\s+((?:[a-záéíóúñ]+\s+){1,3}[a-záéíóúñ]+)/i;
const NOMBRE_ANTES_DE_DATO = /((?:[a-záéíóúñ]+\s+){1,3}[a-záéíóúñ]+)\s+(?:whatsapp|wpp|whats|número|numero|teléfono|telefono|celular)\b/i;
const NO_ES_NOMBRE = /calle|avenida|\bav\b|talla|provincia|ciudad|canton|parroquia|sector|referencia|frente|agencia|servientrega|gintracom|laar|courier|envi|casa|colegio|quiero|verde|negro|militar|domicilio|retir|\bde\b|\bmi\b|hola|buen|noches|tardes|quisiera|tengo|camiseta|traje|kit|overs|promo|pedido|precio|cuanto|color|modelo/i;
// Nombre al inicio de un mensaje con todos los datos seguidos: "Nombre Apellido <teléfono> <ciudad>..." (el nombre va antes del primer número)
const NOMBRE_AL_INICIO = /^\s*((?:[a-záéíóúñ]+\s+){1,4}[a-záéíóúñ]+)\s+(?=\d)/i;
// Nombre con mayúsculas seguido de la calle: "Galo Ortega calle 10 de agosto" (sin mayúsculas no cuenta: "vivo en la calle" no es un nombre)
const NOMBRE_ANTES_DE_VIA = /^\s*((?:[A-ZÁÉÍÓÚÑ][a-záéíóúñ]+\s+){1,3}[A-ZÁÉÍÓÚÑ][a-záéíóúñ]+)\s+(?=(?:calle|av|avenida|pasaje|barrio|sector|km|urb|ciudadela)\b)/i;
// Palabras que empiezan otro dato del formulario ("Juan Pérez parroquia Chobo"): el nombre termina antes de ellas
const PALABRA_QUE_TERMINA_NOMBRE = /^(parroquia|calle|calles|av|avenida|pasaje|barrio|sector|ciudad|canton|provincia|referencia|ref|telefono|whatsapp|wpp|numero|celular|cedula|casa|frente|junto|cerca|domicilio|agencia|talla|color|colores|km|urb|ciudadela|direccion)$/;
// Nombre recortado en la primera palabra de otro dato. Si quedan menos de dos palabras, no es un nombre
function recortarNombre(nombre) {
  const util = [];
  for (const p of String(nombre || "").trim().split(/\s+/)) {
    if (PALABRA_QUE_TERMINA_NOMBRE.test(norm(p))) break;
    util.push(p);
  }
  return util.length >= 2 ? util.join(" ") : null;
}
// Cada línea es un mensaje o un dato: el nombre se busca dentro de su línea, sin cruzar a la siguiente
function nombreEnTexto(texto) {
  return String(texto || "").split("\n").some(nombreEnLinea);
}
function nombreEnLinea(texto) {
  // La cédula (la sigla "C I" y el número que va después) no es parte del nombre
  const sinCedula = texto.replace(/\bc\.?\s?i\b\.?|c[eé]dula/gi, " ");
  const porRegex = [NOMBRE_CON_PALABRA, NOMBRE_ANTES_DE_DATO, NOMBRE_AL_INICIO, NOMBRE_ANTES_DE_VIA].some((re) => {
    const m = sinCedula.match(re);
    const nombre = m && recortarNombre(m[1]);
    return Boolean(nombre) && !NO_ES_NOMBRE.test(nombre);
  });
  return porRegex || Boolean(nombreDeTexto(texto));
}

// ---------- Abreviaciones y errores de escritura de la entrega y la dirección ----------
// La gente escribe "serbi entrega", "cll", "av", "prov", "del oro", "e" entre calles... Antes de leer el dato se llevan
// a la palabra que el bot entiende. Solo toca palabras de entrega y dirección; el resto del mensaje queda igual.
function distancia(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return d[a.length][b.length];
}
// Cada palabra canónica: formas exactas (abreviaciones y errores comunes) y cuántas letras de diferencia se aceptan (margen)
const ENTREGA_CANON = {
  servientrega: { exactas: ["servi", "serbi", "sevi", "servien", "servie", "servientega"], margen: 2 },
  gintracom: { exactas: ["gintra", "gintrac"], margen: 2 },
  laar: { exactas: ["laar", "lar"], margen: 0 },
  courier: { exactas: ["curier", "cour"], margen: 1 },
  entrega: { exactas: ["entreg", "entrg", "entrga"], margen: 1 },
  retiro: { exactas: ["retir", "retira", "retirar"], margen: 1 },
  agencia: { exactas: ["agenc", "agencias"], margen: 1 },
  oficina: { exactas: ["ofi", "ofic", "oficin"], margen: 1 },
  domicilio: { exactas: ["domi", "dom", "domic"], margen: 2 },
  calle: { exactas: ["cll", "cl", "cal", "call", "cale", "calles", "kalle"], margen: 0 },
  avenida: { exactas: ["av", "avd", "avda", "avn"], margen: 1 },
  pasaje: { exactas: ["pje", "psje", "psj", "pasaj"], margen: 1 },
  provincia: { exactas: ["prov", "prv", "pcia", "provin"], margen: 2 },
  ciudad: { exactas: ["cdad", "cd", "cdd", "cuidad", "ciudd"], margen: 1 },
  canton: { exactas: ["cant", "cantn"], margen: 1 },
  parroquia: { exactas: ["parr", "parroq"], margen: 2 },
  referencia: { exactas: ["ref", "refe", "refer", "refrencia"], margen: 2 },
  sector: { exactas: ["sec", "sect", "secto"], margen: 0 },
  barrio: { exactas: ["barr", "bario"], margen: 0 },
  edificio: { exactas: ["edif"], margen: 2 },
  departamento: { exactas: ["depto", "dpto"], margen: 0 },
  esquina: { exactas: ["esq"], margen: 1 },
  urbanizacion: { exactas: ["urb"], margen: 1 },
  ciudadela: { exactas: ["cdla", "ciudadel"], margen: 1 },
  conjunto: { exactas: ["conj"], margen: 1 },
  manzana: { exactas: ["mz", "mzna"], margen: 0 },
  frente: { exactas: ["frnt", "frent"], margen: 0 },
  santo: { exactas: ["sto", "sto."], margen: 0 },
};
// Palabra canónica de w, o null si no es una de ellas. pareja: w viene de unir dos palabras ("serbi entrega")
function canonDe(w, pareja = false) {
  if (!w) return null;
  for (const [canon, { exactas, margen }] of Object.entries(ENTREGA_CANON)) {
    if (w === canon || exactas.includes(w)) return canon;
    if (margen > 0 && w.length >= (pareja ? 6 : 5) && distancia(w, canon) <= margen) return canon;
  }
  return null;
}
// Palabras de enlace: nunca se unen con la palabra de al lado ("servientrega en la…" no es "servientregaen")
const PALABRAS_DE_ENLACE = new Set(["en", "la", "el", "de", "del", "a", "al", "y", "e", "o", "los", "las"]);
function corregirEntrega(t) {
  const toks = String(t).split(/\s+/).filter(Boolean);
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    const a = toks[i].replace(/[.,]$/, "");
    const b = i + 1 < toks.length ? toks[i + 1].replace(/[.,]$/, "") : null;
    if (b && a.length + b.length >= 6 && !PALABRAS_DE_ENLACE.has(a) && !PALABRAS_DE_ENLACE.has(b)) {
      const pareja = canonDe(a + b, true);
      if (pareja) {
        out.push(pareja);
        i++;
        continue;
      }
    }
    if (a === "del" && b === "oro") {
      out.push("el", "oro");
      i++;
      continue;
    }
    out.push(canonDe(a) || toks[i]);
  }
  // "Luxemburgo e Portugal" (entre dos calles, con "e" en vez de "y")
  const conCalle = /\b(calle|avenida|pasaje)\b/.test(out.join(" "));
  return (conCalle ? out.map((w, i) => (w === "e" && i > 0 && i < out.length - 1 ? "y" : w)) : out).join(" ");
}

// Retiro en agencia: existe solo con Servientrega. Gintracom, Laar Courier y cualquier otra transportadora entregan solo a domicilio.
// "a domicilio" anula la agencia, que es lo que el cliente dijo último
// "No sé la calle", "no me acuerdo de las calles", "no conozco la dirección": el cliente sabe el lugar pero no la calle
const NO_SABE_CALLE = /\bno (se|conozco|recuerdo|me acuerdo|tengo)\b[^.,;]{0,25}\b(calles?|direccion)\b|\bno (se|conozco|me acuerdo)\b[^.,;]{0,12}\bla calle\b/;
// Incluye variantes de escritura ("gintracon", "LAR"): cualquier otra transportadora entrega solo a domicilio
const OTRA_TRANSPORTADORA = /gintra|laar|\blar\b|courier|correos|cooperativa/;
function detectaRetiro(tnCrudo, actual) {
  const tn = corregirEntrega(tnCrudo);
  if (/domicilio|a mi casa|mi direccion/.test(tn)) return false;
  // Nombrada otra transportadora (y no Servientrega): la entrega es a domicilio, no hay retiro
  if (OTRA_TRANSPORTADORA.test(tn) && !/servientrega/.test(tn)) return false;
  // "Dejar en servientrega, avenida…": el cliente quiere que se deje en la agencia (retiro), no a domicilio
  if (/servientrega/.test(tn) && /\b(dejar|dejalo|dejelo|dejarlo|dejen)\b/.test(tn)) return true;
  // "Servientrega en la Francisco de Orellana": el lugar de la agencia. "en la calle…" o "en la casa" no lo son
  if (/agencia|terminal|sucursal|retir|oficinas?\s+(de\s+|del\s+)?servientrega|servientrega\s+(de|del|en|al|a la|en la|en el|en los|en las)\s+(?!(casa|direccion|calle|avenida|av|domicilio)\b)[a-zñ]{3,}/.test(tn)) return true;
  // Servientrega con "no sé las calles": se entrega en la agencia, no hacen falta calles
  if (/servientrega/.test(tn) && NO_SABE_CALLE.test(tn)) return true;
  return actual;
}

// Forma de entrega en el formulario. "A domicilio" la deja decidida como domicilio. Un "Servientrega" a secas (sin lugar, sin dirección,
// sin dirección en el mensaje) es retiro en agencia: el bot pregunta "a domicilio o retiro en agencia de Servientrega" y esa es la respuesta
const DOMICILIO_DICHO = /\b(domicilio|a casa|mi casa|a la casa|mi direccion|a mi direccion)\b/;
// Palabras de dirección: si el mensaje trae una, el "servientrega" es el transporte y no una agencia para retirar
const DIRECCION_EN_MENSAJE = /\b(calle|avenida|av|pasaje|barrio|sector|casa|urbanizacion|conjunto|edificio|depto|departamento|frente|al lado|junto|cerca|esquina|referencia|km)\b/;
function leerEntrega(s, tnCrudo) {
  // "servi entrega", "serbi entrega", "servientrg": se leen como Servientrega antes de buscar la agencia
  const tn = corregirEntrega(tnCrudo);
  const sinTelefono = tn.replace(new RegExp(PATRON_TELEFONO_SRC, "g"), "");
  if (s.retiro) {
    s.entregaDecidida = true;
  } else if (DOMICILIO_DICHO.test(tn)) {
    s.entregaDecidida = true;
  } else if (!s.entregaDecidida && /\b(servientrega|agencia|oficina|sucursal|terminal)\b/.test(tn) && !/\d/.test(sinTelefono) && !DIRECCION_EN_MENSAJE.test(tn) && !/[?¿]/.test(tnCrudo)) {
    s.retiro = true;
    s.entregaDecidida = true;
  }
  return s;
}

// Extracción: una sola lectura del mensaje del cliente. La IA devuelve los datos del pedido que estén en el texto.
// El bot anota un dato solo si aparece en el mensaje y si es válido para el producto: así no inventa datos.
const DATOS_SYSTEM = `Extraes los datos de un pedido de una tienda de Ecuador. El cliente escribe por WhatsApp, a veces con abreviaciones y errores (cll, av, pje, prov, ref, "serbi entrega"). Responde solo JSON, sin texto fuera de él, con estas claves; usa null o false si el mensaje no lo dice:
{"nombre": "nombre y apellido" | null, "ciudad": "ciudad, cantón o parroquia" | null, "provincia": "provincia" | null, "entrega": "agencia" | "domicilio" | null, "agencia": true | false, "calles": true | false, "referencia": true | false, "talla": "talla" | null, "modelo": "uno de los modelos de la lista, escrito igual" | null}
- Copia nombre, ciudad, provincia y talla tal como aparecen en el mensaje.
- entrega = "agencia" solo si quiere recibirlo o retirarlo en una agencia u oficina de Servientrega, aunque lo diga con otras palabras. Gintracom y Laar Courier no tienen agencia: si pide una agencia de ellas, pon "domicilio".
- entrega = "domicilio" si quiere que llegue a una casa o dirección, o si pide Gintracom o Laar Courier. null si no se sabe.
- agencia = true si nombra el lugar de la agencia, terminal u oficina donde se recoge.
- calles = true si da una calle, una avenida o un cruce de calles, aunque esté abreviado.
- referencia = true si da un lugar para llegar: "al lado de...", "frente a...", una farmacia, un local, el color de la casa.
- Si no estás seguro, pon null o false. Nunca inventes un dato que no está en el mensaje.`;

// Campos que el formulario necesita y que la extracción puede completar
const CAMPOS_IA = ["nombre", "ciudad", "provincia", "talla", "modelo", "calles", "referencia", "agencia", "entrega"];

async function leerDatosIA(texto, producto) {
  if (!ANTHROPIC_API_KEY) return null;
  const modelos = (producto?.modelos || []).filter((m) => !m.solo_si_pregunta).map((m) => (typeof m === "string" ? m : m.nombre)).join(", ") || "ninguno";
  const tallas = producto?.sin_talla ? "ninguna" : producto?.tallas?.numericas ? producto.tallas.numericas.join(", ") : "M, L, XL, XXL, XXXL";
  const controlador = new AbortController();
  const tiempo = setTimeout(() => controlador.abort(), 15000);
  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: MODELO_INTERPRETE,
        max_tokens: 300,
        system: DATOS_SYSTEM,
        messages: [{ role: "user", content: `Mensaje del cliente: "${texto}"\nModelos del producto: ${modelos}\nTallas del producto: ${tallas}` }],
      }),
      signal: controlador.signal,
    });
    if (!res.ok) {
      console.error("IA_ERROR datos", res.status);
      return null;
    }
    const data = await res.json();
    const salida = (data.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
    const inicio = salida.indexOf("{");
    const fin = salida.lastIndexOf("}");
    if (inicio < 0 || fin < inicio) throw new Error("respuesta sin JSON");
    return JSON.parse(salida.slice(inicio, fin + 1));
  } catch (err) {
    console.error("IA_ERROR datos", err.name === "AbortError" ? "tiempo agotado" : err.message);
    return null;
  } finally {
    clearTimeout(tiempo);
  }
}

// Anota lo que la IA encontró, solo si: está en el mensaje (y no se había anotado antes) y es válido para el producto
function aplicarDatosIA(s, texto, producto, d) {
  const textoNorm = norm(texto);
  const limpio = (v) => (typeof v === "string" ? v.trim() : "");
  // Palabra completa: una talla "L" no cuenta si solo está dentro de otra palabra
  const enTexto = (v) => {
    if (!v) return false;
    const escapado = norm(v).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?<![a-z0-9])${escapado}(?![a-z0-9])`).test(textoNorm);
  };
  const nombre = limpio(d.nombre);
  if (!s.nombreIA && enTexto(nombre)) s.nombreIA = titulo(nombre);
  const provincia = limpio(d.provincia);
  if (!s.provinciaIA && enTexto(provincia)) s.provinciaIA = titulo(provincia);
  const ciudad = limpio(d.ciudad);
  if (!s.ciudad && enTexto(ciudad)) s.ciudad = titulo(ciudad);
  const talla = limpio(d.talla).toUpperCase();
  const tallaValida = producto.sin_talla ? false : producto.tallas?.numericas ? producto.tallas.numericas.map(String).includes(talla) : ["M", "L", "XL", "XXL", "XXXL"].includes(talla);
  if (!s.talla && tallaValida && enTexto(limpio(d.talla))) s.talla = talla;
  const modelo = limpio(d.modelo);
  if (!s.modelo && modelo && producto.modelos) {
    const nombres = producto.modelos.map((m) => (typeof m === "string" ? m : m.nombre));
    const encontrado = nombres.find((n) => norm(n) === norm(modelo));
    if (encontrado) s.modelo = encontrado;
  }
  s.entregaIA = {
    calles: Boolean(s.entregaIA?.calles || d.calles === true),
    referencia: Boolean(s.entregaIA?.referencia || d.referencia === true),
    agencia: Boolean(s.entregaIA?.agencia || d.agencia === true),
  };
  if (d.entrega === "agencia") s.retiro = true;
}

// Si las reglas dejan algún campo sin encontrar, la IA lee el mensaje completo una vez y completa solo eso
async function completarDatosIA(s, texto) {
  if (!ANTHROPIC_API_KEY) return;
  const { faltan } = revisarDatos(s.textoFormulario, s.retiro, conocidosDe(s), s.producto);
  if (!faltan.some((f) => CAMPOS_IA.includes(f))) return;
  // Una sola palabra ("Quito", "XL") la lee la regla; la IA se usa para mensajes con más de una palabra
  if (texto.trim().split(/\s+/).length < 2) return;
  const d = await leerDatosIA(texto, s.producto);
  if (!d) return;
  aplicarDatosIA(s, texto, s.producto, d);
}

// Nombre de agencia: "Servientrega Milagro..." cuenta. "Servientrega de los Ríos" o "de Guayaquil" solo dicen la ciudad o la provincia
const PALABRAS_QUE_NO_SON_AGENCIA = /^(de|del|en|la|el|los|las|varios|varias|cual|cuales|que|hay|es|por|para|sucursal|agencia|oficina|terminal|servientrega|gintracom|laar|courier|rios)$/;
function agenciaConNombre(t) {
  const patron = /(servientrega|agencia|oficina|terminal|sucursal)((?:\s+(?:de|del|en|la|el|los|las|a|al))*)\s+([a-zñ]{3,})/g;
  for (const m of t.matchAll(patron)) {
    const nombre = m[3];
    if (PALABRAS_QUE_NO_SON_AGENCIA.test(nombre) || CIUDADES.test(nombre) || PROVINCIAS.test(nombre)) continue;
    return true;
  }
  return false;
}
function revisarDatos(texto, esRetiro, conocidos = {}, producto = null) {
  const t = corregirEntrega(norm(texto));
  const valores = texto
    .split(/\n|,|;/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => (l.includes(":") ? l.split(":").slice(1).join(":").trim() : l));

  // El número desde el que escribe el cliente es su WhatsApp: no se le vuelve a pedir
  const telefono = new RegExp(PATRON_TELEFONO_SRC).test(t) || Boolean(conocidos.telefono);
  const sinTelefono = t.replace(new RegExp(PATRON_TELEFONO_SRC, "g"), "");
  // Un nombre suelto solo cuenta si parece nombre: "Esa tela no pica" o "Sería por Servientrega" no lo son
  const nombre = nombreEnTexto(texto) || Boolean(conocidos.nombre) || valores.some(
    (v) => pareceNombreSuelto(v) && !/calle|avenida|\bav\b|talla|provincia|ciudad|canton|referencia|frente|agencia|retir/.test(norm(v))
  );
  // La ciudad y la provincia no se buscan en la línea del nombre ("Vinces" puede ser un apellido)
  const tSinNombres = norm(sinLineasDeNombre(texto));
  const ciudad = CIUDADES.test(tSinNombres) || /provincia|ciudad|canton/.test(tSinNombres);
  // Si la ciudad que ya tiene el bot es una provincia ("Guayas"), la provincia ya está dada
  const provincia = PROVINCIAS.test(tSinNombres) || CIUDAD_CON_PROVINCIA.test(tSinNombres) || Boolean(provinciaDeCiudad(conocidos.ciudad)) || PROVINCIAS.test(norm(conocidos.ciudad || "")) || Boolean(conocidos.provincia) || /provincia/.test(tSinNombres);
  // "Km 1 Urb Río Grande" cuenta como calle: es una vía y una urbanización
  const marcas = (t.match(/\b(calle|av|avenida|pasaje|via|callejon|barrio|sector|bulevar|km|kilometro|urb|urbanizacion|ciudadela)\b/g) || []).length;
  const conector = /\s(y|e|entre|esquina|con)\s|\/|&/.test(t);
  // Calles: "calle X y calle Y", "Av. X y Y" o solo los nombres: "Luxemburgo y Portugal"
  const calles = Boolean(conocidos.calles) || marcas >= 2 || (marcas >= 1 && conector) || (conector && /[a-zñ]{4,}\s(y|e)\s[a-zñ]{4,}/.test(t));
  // Un lugar para llegar ("al lado de la farmacia", "frente al parque", "junto al UPS") sirve como referencia, aunque no haya calles
  const lugar = /\b(al lado|al costado|frente|enfrente|junto|cerca|esquina|cuadra|diagonal|detras)\b/.test(t) || Boolean(conocidos.referencia);
  const numero = /\d/.test(sinTelefono);
  // Descripción del domicilio: número de casa, color de la casa o un local cercano
  const descripcion = numero || /color|blanc|roja|azul|verde|amarill|negr|gris|cafe|naranj|rosad|celeste|porton|edificio|departamento|depto|piso|local|casa|marron|beige|crema|plomo|morad|dorad/.test(t);
  const referencia = numero || lugar || /referencia|\bref\b|frente|al lado|junto|cerca|esquina|edificio|\blocal\b|conjunto|porton|color|farmacia|banco|escuela|iglesia|parque|mercado|tienda|gasolinera|colegio|centro|sector|barrio|parroquia|ciudadela|urbanizacion/.test(t);
  // La talla se anota tal como la pide el cliente, también la M: el equipo la coordina con el proveedor.
  // Los zapatos (tallas numéricas) no tienen talla con letra
  // Si el mensaje trae más de una talla con X, vale la última ("ya no quiero XXX, ahora quiero XXXL")
  const tallasX = [...t.matchAll(/\b(xxxl|xxl|xl)\b/g)];
  const tallaM = producto?.tallas?.numericas || producto?.sin_talla ? null : (tallasX.length ? tallasX[tallasX.length - 1] : t.match(/\b(l|m)\b/));
  // Si no hay talla con letra, un número de la tabla dicho en el mensaje cuenta (42 → XL). El 38 (M o L) no se decide solo
  const numeroDeTalla = !tallaM && !conocidos.talla ? buscarNumeroTalla(texto, producto) : null;
  const talla = tallaM
    ? tallaM[1].toUpperCase()
    : numeroDeTalla && numeroDeTalla.opciones && numeroDeTalla.opciones.length === 1
      ? numeroDeTalla.opciones[0]
      : null;

  // Una ubicación de Google Maps o una foto de la dirección ya cuentan como calle, número y referencia
  const conUbicacion = /maps\.google\.com\/\?q=|Foto de la dirección:/.test(texto);
  const faltan = [];
  if (!nombre) faltan.push("nombre");
  if (!telefono) faltan.push("telefono");
  const agenciaConCiudad = /(servientrega|agencia)\s+(de|en|en la|en el)\s+[a-zñ]{3,}/.test(t);
  if (!ciudad && !conocidos.ciudad && !agenciaConCiudad) faltan.push("ciudad");
  if (!provincia && !(esRetiro && agenciaConCiudad)) faltan.push("provincia");
  if (esRetiro) {
    // Para retirar hace falta el nombre de la agencia y una calle o referencia: decir solo la ciudad no alcanza
    if (!conocidos.agencia && !agenciaConNombre(t)) faltan.push("agencia");
    if (!calles && !lugar && !conUbicacion) faltan.push("lugar_agencia");
  } else {
    // "No sé la calle": no se vuelve a pedir la calle, pero sigue haciendo falta un lugar para llegar
    const sinCalles = NO_SABE_CALLE.test(t);
    const conDireccion = calles || lugar || conUbicacion || sinCalles;
    // Sin dirección y sin decir la entrega: primero se pregunta si es a domicilio o retiro en agencia (no se piden calles aún)
    // En camisetas no se pregunta si es a domicilio o retiro: la persona lo dice al dar sus datos
    if (!conDireccion && !conocidos.entregaDecidida && !producto?.piezas) faltan.push("entrega");
    else {
      if (!calles && !lugar && !conUbicacion && !sinCalles) faltan.push("calles");
      if (!referencia && !calles && !conUbicacion) faltan.push("referencia");
    }
  }
  if (!producto?.sin_talla && !tallaSinElegir(producto) && !talla && !conocidos.talla) faltan.push("talla");
  // El modelo (color) lo recoge el bot en la conversación (ver capturarModelo); aquí solo se revisa que ya esté
  if (producto?.modelos && !conocidos.modelo) faltan.push("modelo");
  if (producto?.piezas && !conocidos.piezas) faltan.push("piezas");
  return { faltan, talla };
}

const PEDIR = {
  nombre: "tu nombre y apellido",
  telefono: "tu número de WhatsApp",
  ciudad: "tu ciudad",
  provincia: "tu provincia",
  agencia: "el nombre de la agencia donde lo retiras",
  lugar_agencia: "una calle o una referencia de la agencia",
  entrega: "saber si es a domicilio o retiro en agencia de Servientrega",
  calles: "las dos calles (por ejemplo: Luxemburgo y Portugal)",
  numero: "la descripción de tu domicilio (número de casa, color o un local cercano)",
  referencia: "la referencia (número de casa o un lugar cercano)",
  talla: "la talla",
  modelo: "el modelo (mira las fotos y dime cuál)",
  talla_m: "confirmar la talla (si usas M, te recomiendo XL)",
  color: "confirmar el color (por ahora tenemos negro)",
  piezas: "los colores y tallas de cada camiseta (por ejemplo: 2 negras M y 3 terracotas L)",
};

// Con pocos modelos se nombran en la pregunta; con más, se remite a las fotos. Los modelos que solo se ofrecen si los piden no se nombran
const pedirDe = (f, producto) => {
  const visibles = (producto?.modelos || []).filter((m) => !m.solo_si_pregunta);
  return f === "modelo" && visibles.length && visibles.length <= 3 ? `el modelo (${visibles.map((m) => m.nombre).join(" o ")})` : PEDIR[f];
};

function mensajeFaltan(faltan, producto) {
  const lista = faltan.map((f) => pedirDe(f, producto)).join("; ");
  return `Gracias. Para registrar tu pedido me falta: ${lista} 😊`;
}

// Respuesta a un mensaje que no trae datos: reacciona y pide lo que falta, sin decir que recibió datos
function mensajePedirDatos(faltan, producto) {
  const lista = faltan.map((f) => pedirDe(f, producto)).join("; ");
  return `Te leo 😊. Para registrar tu pedido me falta: ${lista}.`;
}

// Lo que se responde cuando faltan datos: lo anotado, la pregunta de las camisetas (si faltan) y lo demás que falta.
// Siempre termina con una pregunta: nunca se queda sin contestar
function textoFaltan(faltan, producto, piezas = null, base = mensajeFaltan) {
  // Si las camisetas no tienen nada anotado ni pregunta propia, se pide todo en una sola lista
  if (faltan.includes("piezas") && !piezas?.pregunta) return base(faltan, producto);
  const sinPiezas = faltan.filter((f) => f !== "piezas");
  const pregunta = faltan.includes("piezas") ? piezas?.pregunta || `Para registrar tu pedido me falta: ${pedirDe("piezas", producto)} 😊.` : null;
  const partes = [piezas?.anota, pregunta, sinPiezas.length ? base(sinPiezas, producto) : null].filter(Boolean);
  return partes.length === 1 ? partes[0] : partes;
}

// Clave de una lista de datos que falta: si el cliente ya recibió esa misma lista, no se vuelve a mandar
const claveLista = (faltan) => faltan.join("|");

// El cliente se molesta o dice que ya dio el dato ("me estás fastidiando", "ya está arriba", "léelo"): no se le repite la lista
const CHARLA_MOLESTA = /\b(fastidi\w*|enojad[oa]s?|molest\w*|cansad[oa]|repetitiv\w*|insisten\w*|ya (te|les) (lo )?dije|ya (est[aá]|esta) arriba|arriba (est[aá]|esta)|ya (lo|los|las) (mand|envi|escrib)\w*|l[eé]elo|lee lo|no me entiendes?)\b/;
// Sin ningún dato nuevo en el mensaje: se pide solo lo que falta. Si la misma lista ya salió, se responde sin repetirla
function pedirLoQueFalta(s, faltan, producto) {
  const repetida = s.recordatorioClave === claveLista(faltan);
  s.recordatorioClave = claveLista(faltan);
  s.pendienteRecordatorio = true;
  return { texto: repetida ? acuseSinDatos(s) : mensajeFaltan(faltan, producto) };
}
// Respuesta a una queja: se disculpa una vez, dice lo que ya está anotado y pide solo un dato (o el OK). Al tercer reclamo pasa al equipo
const QUEJA_DISCULPAS = ["Tienes razón, disculpa 😊.", "Perdona la molestia 😊.", "Disculpa, ya lo tengo 😊."];
const QUEJA_CIERRES = ["Disculpa las molestias 😊. Tus datos quedaron anotados; cuando quieras seguir, escríbeme y lo retomamos.", "Perdona la insistencia 😊. Todo quedó anotado; cuando quieras seguir, me escribes y lo retomamos."];
function respuestaQueja(s, producto) {
  s.quejas = (s.quejas || 0) + 1;
  if (s.quejas >= 3) return { texto: QUEJA_CIERRES[(s.quejas - 3) % QUEJA_CIERRES.length] };
  const disculpa = QUEJA_DISCULPAS[(s.quejas - 1) % QUEJA_DISCULPAS.length];
  // Antes del formulario todavía no hay datos que pedir: se pregunta qué necesita
  if (!["formulario", "confirmacion"].includes(s.estado)) return { texto: `${disculpa} ¿En qué te ayudo?` };
  const { faltan } = revisarDatos(s.textoFormulario, s.retiro, conocidosDe(s), producto);
  if (!faltan.length) return { texto: `${disculpa} Tus datos ya están anotados 😊.` };
  s.pendienteRecordatorio = true;
  s.recordatorioClave = claveLista(faltan);
  return { texto: `${disculpa} Ya tengo lo que me diste. Solo me falta: ${pedirDe(faltan[0], producto)}.` };
}

// Color del traje según lo que escribió el cliente. La foto de la dirección no cuenta: su color es el de la casa
function colorDe(s, producto) {
  const t = norm(s.textoFormulario.replace(/📷 Foto de la dirección:[^\n]*/g, ""));
  return /verde|militar/.test(t) && !/negro/.test(t) ? "verde militar" : producto.colores[0];
}

// Con ubicación o foto de la dirección el pedido ya queda registrado: el resumen confirma los datos sin pedir OK
// Frases de entrega que el cliente escribe ("Por Servientrega", "Al Servientrega de Quito"): no son datos del pedido.
// Se convierten en "Agencia: <lugar>" y la entrega va en su propia línea
const LINEA_ENTREGA = /^(?:(?:por|al|a|en|lo|quiero|es|la)\s+)*(?:servientrega|agencia|retiro|retirar|domicilio)\b(?:\s+(?:en\s+agencia|a\s+domicilio))?(?:\s+servientrega)?(?:\s+(?:de|del|en|al|a|la|el|los|las)\s+)*(.*)$/i;
function datosDelPedido(s, conEntrega = true) {
  const lineas = [];
  for (const l of (s.textoFormulario || "").split("\n").map((x) => x.trim()).filter(Boolean)) {
    const m = l.match(LINEA_ENTREGA);
    if (!m) lineas.push(l);
    else if (m[1].trim()) lineas.push(`Agencia: ${m[1].trim()}`);
  }
  if (conEntrega) lineas.push(s.retiro ? "Entrega: retiro en agencia Servientrega" : "Entrega: a domicilio");
  return lineas.join("\n");
}

// Resumen de camisetas con el formato del equipo: NOMBRE, TELEFONO, DIRECCIÓN, GUÍA y CAMISAS en negrita.
// La guía la pone el equipo al despachar, así que al confirmar sale "por asignar".
// Con código de país va completo: +593 y los 9 dígitos. Se usa en la compra web y cuando el número llega con 593
// (también el de WhatsApp, que siempre llega así). El 09 escrito a mano queda con 09
const formatoTelefonoPedido = (nacional, conCodigo) => (conCodigo ? `+593${nacional}` : `0${nacional}`);
function telefonoDePedido(s) {
  const m = (s.textoFormulario || "").match(PATRON_TELEFONO_GRUPOS);
  if (m) return formatoTelefonoPedido(m[2] + m[3] + m[4], Boolean(s.compraWeb) || /593/.test(m[1] || ""));
  const d = String(s.telefono || "").replace(/\D/g, "");
  if (/^(593|0)?9\d{8}$/.test(d)) return formatoTelefonoPedido(d.slice(-9), true);
  return s.telefono || "POR CONFIRMAR";
}

// Los datos vienen separados por comas o saltos de línea: se revisa cada pedazo por separado,
// así un nombre, un teléfono o una talla dentro de la misma línea no borran la dirección
// El nombre del comprador: lo saca la IA; si no lo sacó, la línea de los datos que parece un nombre ("Eduardo Chele")
function nombreDelPedido(s) {
  if (s.nombreIA) return s.nombreIA;
  const nombre = nombreDeTexto(s.textoFormulario || "");
  return nombre ? titulo(nombre) : null;
}

// Piezas dichas en el texto ("2 negras M y 1 blanca L", "1 camiseta caqui XL"): no son dirección
const PIEZAS_EN_TEXTO = /(?:\d+\s+(?:camisetas?\s+)?(?:negr[oa]s?|blanc[oa]s?|gris(?:es)?|caqui(?:s)?|terracota(?:s)?|verde(?:s)?(?:\s+(?:pino|bosque|oliva))?|oliv(?:a|as|o|os)|azul(?:es)?(?:\s+marino)?)\s*(?:(?:talla\s*)?(?:xxxl|xxl|xl|xs|m|l|s(?![a-záéíóúñ]))\b)?\s*(?:y\s+)?)+|\btallas?\s+(?:xxxl|xxl|xl|xs|m|l|s(?![a-záéíóúñ]))\b/gi;
// Palabras de colores y tallas: un pedazo que solo las tiene no es dirección ("casa verde" sí lo es)
const PALABRAS_DE_PIEZA = new Set("negra negras negro negros blanca blancas blanco blancos gris grises caqui caquis terracota terracotas verde verdes pino bosque oliva olivas olivo olivos azul azules marino talla tallas camiseta camisetas xxxl xxl xl xs m l s y".split(" "));
// La dirección sin lo que no lo es: el nombre, el teléfono, la ciudad y la provincia, las piezas y las notas de entrega ("Prefiero el sábado...")
// Si el texto trae una línea "Ciudad:", esa ciudad va antes que la provincia (Guayas también es un nombre de ciudad)
function ciudadDeTexto(texto) {
  return ciudadEtiquetada(texto) || ciudadEnTexto(texto || "");
}
// La ciudad que viene con su etiqueta ("Ciudad: Quito", "Cuidad. Guayaquil"); null si no hay
function ciudadEtiquetada(texto) {
  const etiqueta = (texto || "").match(/(?:ciudad|cuidad)\s*[:.]*\s*([^\n,;]+)/i);
  return etiqueta ? ciudadEnTexto(etiqueta[1]) : null;
}

function direccionLimpia(s) {
  const nombre = nombreDelPedido(s);
  let t = (s.textoFormulario || "").replace(/📷 Foto de la dirección:[^\n]*/g, "");
  if (nombre) t = t.replace(new RegExp(`(?:me llamo|mi nombre es|nombre(?: completo)?(?: es)?\\s*:?|soy)?\\s*${escaparRegex(nombre)}`, "gi"), " ");
  t = t
    .replace(/\b(me llamo|mi nombre es|soy)\b/gi, " ")
    .replace(new RegExp(PATRON_TELEFONO_SRC, "g"), " ")
    .replace(PIEZAS_EN_TEXTO, " ")
    .replace(/\bprefiero\b[^.;\n]*/gi, " ")
    .replace(/\b(quiero|quisiera|me gustaria|por favor|porfa|hola|gracias)\b/gi, " ")
    .replace(/\bprovincia\b\s*[:.]+[^,;\n]*|\bprovincia\b[^,.;\n]*/gi, " ")
    // Las etiquetas de una guía ("Calles:", "Referencia:", "Teléfono:") no van en la dirección; su valor sí
    .replace(/\b(calles?|referencias?|tel[eé]fono|celular|nombre|ciudad|cuidad|direcci[oó]n|agencia)\s*[:.]+/gi, " ")
    // La línea de cuántas camisetas ("Total 5") no es parte de la dirección
    .replace(/\btotal\s*:?\s*\d{1,2}\b/gi, " ");
  for (const u of [s.ciudad || ciudadDeTexto(s.textoFormulario), provinciaDelPedido(s)].filter(Boolean)) {
    t = t.replace(new RegExp(`(?<![a-záéíóúñ])${escaparRegex(u)}(?![a-záéíóúñ])`, "gi"), " ");
  }
  return t.replace(/[ \t]+/g, " ");
}

function direccionDeCamiseta(s) {
  const partes = (s.textoFormulario || "").split(/[\n,]/).map((x) => x.trim())
    .filter((p) => p && !/Foto de la dirección/.test(p));
  const ubicacion = [...new Set([s.ciudad || ciudadDeTexto(s.textoFormulario), provinciaDelPedido(s)].filter(Boolean))].join(", ");
  if (s.retiro) {
    const entrega = partes.map((p) => p.match(LINEA_ENTREGA)).find((m) => m && m[1].trim());
    const agencia = entrega ? entrega[1].trim() : "";
    // La calle o la referencia de la agencia también va en la fila, para que el equipo sepa dónde está
    const lugar = partes.filter((p) => /calle|avenida|\bav\b|esquina|referencia|frente|cerca|edificio|\blocal\b/.test(norm(p))
      && !new RegExp(PATRON_TELEFONO_SRC).test(p) && !LINEA_ENTREGA.test(p) && !/servientrega|agencia|retir/.test(norm(p))
      && !(nombreDelPedido(s) && norm(p).includes(norm(nombreDelPedido(s)))));
    return ["SERVIENTREGA" + (agencia ? `: ${agencia.toUpperCase()}` : ""), ...lugar, ubicacion].filter(Boolean).join(", ");
  }
  const direccion = direccionLimpia(s).split(/[\n,;]/).map((x) => x.trim().replace(/[.\s]+$/, "").trim())
    // Un pedazo sin letras ni números ("." de una frase) o solo con colores, tallas y cantidades ("3 camisetas") no es dirección
    .filter((p) => /[a-záéíóúñ0-9]/i.test(p))
    .filter((p) => !norm(p).split(/\s+/).every((w) => PALABRAS_DE_PIEZA.has(w) || /^\d+$/.test(w)))
    .filter((p) => !LINEA_ENTREGA.test(p))
    .filter((p) => !new RegExp(PATRON_TELEFONO_SRC).test(p))
    .filter((p) => !(nombreDelPedido(s) && norm(p).includes(norm(nombreDelPedido(s)))))
    .filter((p) => ![s.ciudad, provinciaDelPedido(s)].filter(Boolean).some((u) => norm(p) === norm(u)))
    // Lo que dice la persona al dar sus datos sobre la entrega ("a mi domicilio") o la confirmación ("OK") no es dirección
    .filter((p) => !/^(ok|si|sí|listo|gracias)$/i.test(p) && !/^(a\s+)?(mi\s+)?(domicilio|casa|direccion|dirección)$/i.test(p))
    // Frases del cliente sobre el pedido, no lugares ("Aquí mi nombre dirección", "Ya está arriba", "Léelo")
    .filter((p) => !/\b(arriba|fastidi\w*|enojad\w*|mi nombre|mi direccion|aqui mi|mi referencia|leelo|lee lo)\b/.test(norm(p)))
    .join(", ");
  return [direccion, ubicacion].filter(Boolean).join(", ") || "POR CONFIRMAR";
}

// Una línea por talla: los colores separados por guion, con la cantidad si son varias piezas del mismo color
function listaCamisetas(s) {
  if (!s.piezasPedido?.length) return [`* ${(s.piezas || "POR CONFIRMAR").toUpperCase()}`];
  const grupos = new Map();
  for (const p of s.piezasPedido) {
    const talla = p.tal ? p.tal.toUpperCase() : "POR CONFIRMAR";
    if (!grupos.has(talla)) grupos.set(talla, []);
    grupos.get(talla).push(p.n > 1 ? `${p.n} ${p.color}` : p.color);
  }
  return [...grupos].map(([talla, colores]) => `* ${colores.join(" - ").toUpperCase()} / TALLA ${talla}`);
}

function resumenCamisetas(s, registrado, conPregunta) {
  return [
    `*NOMBRE:* ${nombreDelPedido(s) ? nombreDelPedido(s).toUpperCase() : "POR CONFIRMAR"}`,
    `*TELEFONO:* ${telefonoDePedido(s)}`,
    `*DIRECCIÓN:* ${direccionDeCamiseta(s)}`,
    "*GUÍA:* por asignar al despachar",
    "*DEMORA:* 3 a 4 días en llegar",
    "",
    "*CAMISAS:*",
    "",
    ...listaCamisetas(s),
    registrado ? "Si algo no está bien, escríbeme antes del despacho 😊" : conPregunta ? "¿Está todo bien con tu pedido? 😊" : null,
  ].filter((l) => l !== null).join("\n");
}

function resumen(s, producto, registrado = false, conPregunta = true) {
  if (producto.piezas) return resumenCamisetas(s, registrado, conPregunta);
  const entrega = s.retiro ? "Retiro en agencia" : "A domicilio";
  const promo = s.cantidad === 2 && producto.precio_dos_pares;
  // Camisetas: el tramo de la promo que corresponde a la cantidad
  const tramo = producto.promos && s.cantidad ? tramoCamiseta(producto, s.cantidad) : null;
  return [
    registrado ? "Confirmo los datos de tu pedido:" : "Revisa tu pedido:",
    `Producto: ${producto.nombre}`,
    producto.sin_talla ? null : producto.talla_unica ? "Talla: única (cubre desde la S hasta la XL)" : `Talla: ${s.talla || "por confirmar"}`,
    // Kit de lluvia: se recalca al confirmar el pedido. Está hecho para que quede grande y cubra bien el cuerpo, y no le entre la lluvia
    producto.talla_unica ? "Importante: es talla única y está hecho para que te quede grande, así te cubre bien el cuerpo y no te entra la lluvia 🌧️." : null,
    producto.modelos ? `Modelo: ${s.modelo || "por confirmar"}` : producto.piezas ? null : producto.colores ? `Color: ${colorDe(s, producto)}` : null,
    producto.piezas ? `Camisetas: ${s.piezas || "por confirmar"}` : null,
    tramo
      ? `Pedido: ${etiquetaCamisetas(s.cantidad)} por $${tramo.precio.toFixed(2)} (promo), envío gratis, pagas al recibir`
      : promo
      ? `Pedido: 2 pares por $${producto.precio_dos_pares.toFixed(2)} (promo), envío gratis, pagas al recibir`
      : s.totalShopify
        ? `Total pagado en la tienda: ${s.totalShopify}, envío gratis, pagas al recibir`
        : `Precio: $${producto.precio.toFixed(2)}${producto.precio_unidad ? " " + producto.precio_unidad : producto.modelos ? " el par" : ""}, envío gratis, pagas al recibir`,
    `Entrega: ${entrega}`,
    "Tiempo de entrega: 3 a 4 días 🚚.",
    provinciaDelPedido(s) && `Provincia: ${provinciaDelPedido(s)}`,
    `Datos: ${datosDelPedido(s, false).slice(0, 400)}`,
    registrado
      ? "Si algo no está bien, escríbeme antes del despacho 😊"
      : conPregunta ? "¿Está todo bien con tu pedido? 😊" : null,
  ].filter(Boolean).join("\n");
}

// Registra el pedido en la hoja y en los logs. La respuesta al cliente no depende de la hoja
function registrarPedido(s, cliente, producto, cambioCliente = null) {
  // Si el pedido ya se había registrado, esta vez es una corrección: va a la hoja marcada y las camisetas no se vuelven a sumar
  const correccion = Boolean(s.pedidoRegistrado);
  s.pedidoRegistrado = true;
  s.estado = "pedido_recibido";
  // En los productos con modelo, el modelo va junto al código: así se ve en la hoja sin cambiar sus columnas
  const pedido = {
    cliente,
    producto: producto.modelos ? `${producto.codigo} - ${s.modelo || "sin modelo"}` : producto.codigo,
    retiro: Boolean(s.retiro),
    talla: producto.piezas ? "Varias (ver detalle)" : s.talla || "",
    datos: [provinciaDelPedido(s) ? `Provincia: ${provinciaDelPedido(s)}` : "", datosDelPedido(s), s.piezas ? `Camisetas: ${s.piezas}` : "", producto.promos && s.cantidad && tramoCamiseta(producto, s.cantidad) ? `Pedido: ${s.cantidad} camisetas por $${tramoCamiseta(producto, s.cantidad).precio.toFixed(2)}` : "", s.totalShopify ? `Total pagado en la tienda: ${s.totalShopify}` : "", s.cantidad === 2 && producto.precio_dos_pares ? `Pedido: 2 pares por $${producto.precio_dos_pares.toFixed(2)}` : "", s.faltanShopify ? `Faltan en la compra (revisar con el cliente): ${s.faltanShopify.join(", ")}` : ""].filter(Boolean).join("\n"),
  };
  if (producto.modelos) pedido.modelo = s.modelo || "";
  if (correccion) pedido.datos = `CORRECCIÓN DEL CLIENTE (revisa la fila anterior de este pedido): ${cambioCliente || "sin texto"}\n` + pedido.datos;
  // Camisetas: la hoja de camisetas tiene columnas propias (nombre, teléfono, dirección, camisas, guía y estatus)
  if (producto.piezas) Object.assign(pedido, {
    fecha: new Date().toLocaleString("es-EC", { timeZone: "America/Guayaquil" }),
    nombre: nombreDelPedido(s) ? nombreDelPedido(s).toUpperCase() : "POR CONFIRMAR",
    telefono: telefonoDePedido(s),
    direccion: direccionDeCamiseta(s),
    camisas: listaCamisetas(s).join("\n"),
    guia: "",
    estatus: "Pendiente",
    id: `CAM-${Date.now()}`,
  });
  s.faltanShopify = null; // la nota de lo que faltó va solo en este pedido
  // El pedido queda también en los logs, por si la hoja falla
  console.log("PEDIDO", JSON.stringify(pedido));
  guardarPedido(pedido, producto);
  if (producto.piezas && !correccion) {
    pedidosCamisetas.push({ id: pedido.id, fecha: new Date().toLocaleString("es-EC", { timeZone: "America/Guayaquil" }), texto: resumenCamisetas(s, false, false) });
    guardarPedidosCamisetas();
  }
}

// Plazo de entrega que se dice al confirmar cualquier pedido (todos los productos). Si la ficha tiene plazo_entrega, ese manda
const PLAZO_ENTREGA_PREDETERMINADO = "3 a 4 días";
function avisoPlazoEntrega(producto) {
  // Camisetas: el plazo depende de la cobertura de la zona, así que la ficha trae el aviso ya escrito (aviso_plazo)
  if (producto?.aviso_plazo) return producto.aviso_plazo;
  return `Tu pedido llega de ${producto?.plazo_entrega || PLAZO_ENTREGA_PREDETERMINADO} 🚚.`;
}
// Aviso que recibe todo cliente al registrar su pedido (todos los productos): la entrega puede ser por una agencia
const AVISO_COBERTURA = "Te aviso desde ahora: si tu zona no tiene cobertura directa, es probable que tu pedido llegue por una agencia de entrega (como Servientrega, Gintracom o Laar Courier), por ser una zona de riesgo o por las lluvias 😊.";
// Con todos los datos escritos, el cliente revisa el resumen y responde OK: el pedido se registra con ese OK, no antes.
// Con la ubicación o la foto de la dirección (registrarYa) el pedido se registra de una vez y el resumen queda para revisión
function cerrarDatos(s, producto, cliente, acuse = null, registrarYa = false) {
  // Con los datos completos el pedido se registra al mandar el resumen: el cliente no tiene que decir "sí"
  registrarPedido(s, cliente, producto);
  s.estado = "confirmacion"; // queda abierto solo para correcciones y preguntas
  const texto = [resumen(s, producto, true), "¡Gracias! 😊 Recibimos tu pedido. Te escribimos para coordinar el despacho.", avisoPlazoEntrega(producto), AVISO_COBERTURA];
  return { texto: acuse ? [acuse, ...texto] : texto };
}

// Cada respuesta de un producto termina con una pregunta que lleva al pedido: va en un mensaje aparte.
// Pregunta solo lo que falta: si ya hay talla, pide la ciudad; si ya hay ciudad, pide la talla; si no, pide las dos.
// Los productos deben tener "cierre_talla_ciudad", "cierre_talla" y "cierre_ciudad" en sus respuestas.
function conCierre(resp, s, producto, siempre = false) {
  const base = typeof resp === "string" ? { texto: resp } : resp;
  const r = producto.respuestas;
  // La pregunta de talla y ciudad no se repite después de cada respuesta: vuelve cada dos preguntas.
  // La bienvenida (siempre = true) sí la trae
  if (!siempre) {
    s.preguntasSinCierre = (s.preguntasSinCierre || 0) + 1;
    if (s.preguntasSinCierre < PREGUNTAS_PARA_CIERRE) return base;
    s.preguntasSinCierre = 0;
  }
  const cierre = cierreFaltante(s, producto);
  return cierre ? { ...base, cierre } : base;
}

// La pregunta que falta según la talla, el modelo y la ciudad que ya tenemos. Null si ya está todo.
// La clave es cierre_ más lo que falta, en ese orden: cierre_talla_ciudad, cierre_modelo_ciudad...
// La ciudad se pregunta sola, antes que la talla: con ella el bot confirma la cobertura y la forma de pago, y luego pide la talla
function cierreFaltante(s, producto) {
  // Con la oferta de anuncio, sus preguntas (por ejemplo, cuántas camisetas: 2, 3 o 4) reemplazan las del producto
  const r = conOferta(producto, s).respuestas;
  // Camisetas: primero la cantidad, después los colores y tallas de cada pieza, y al final la ciudad
  if (producto.piezas && !s.cantidad && r.cierre_cantidad) return r.cierre_cantidad;
  if (producto.piezas && !s.piezas && r.cierre_piezas) {
    // Si descartó colores ("menos blanca"), la pregunta solo nombra los que sí puede elegir
    const descartados = s.descartadosCamisetas || [];
    if (descartados.length) return `¿De qué colores las quieres? Puedes elegir entre ${enumerar(producto.colores.filter((c) => !descartados.includes(c)))} 😊`;
    if (s.cantidad === 1) return "¿De qué color y talla la quieres? 😊";
    return r.cierre_piezas;
  }
  // Ya dio la talla y falta el color: la pregunta pide color y ciudad juntos. Si no, la ciudad se repite y el color nunca se pide
  const tallaDada = Boolean(s.talla) || tallaSinElegir(producto);
  const faltaColorConTalla = producto.modelos && !s.modelo && tallaDada && r.cierre_modelo_ciudad;
  if (!s.ciudad && r.cierre_ciudad && !faltaColorConTalla) return r.cierre_ciudad;
  const falta = [!tallaDada && "talla", producto.modelos && !s.modelo && "modelo", !s.ciudad && "ciudad"].filter(Boolean);
  return falta.length ? r[`cierre_${falta.join("_")}`] || null : null;
}

// ¿La última respuesta del bot preguntó por la talla, el modelo o la ciudad?
function ultimaPreguntaFue(s) {
  const ultima = [...s.historial].reverse().find((h) => h.rol === "assistant");
  return Boolean(ultima && /talla|ciudad|modelo|color/i.test(ultima.texto));
}

// Si el cliente contesta con un nombre que no conocemos (un pueblo, por ejemplo), la IA decide si es una ciudad de Ecuador.
// Si no lo es, o no hay IA, devuelve null y el mensaje sigue su camino normal.
// La IA decide si una palabra dudosa es el lugar de entrega, o si es una calle, un apellido o un nombre.
// Devuelve la palabra si es ciudad, null si la IA dice que no, y undefined si la IA no respondió
const MODELO_INTERPRETE = process.env.MODELO_INTERPRETE || "claude-sonnet-5-6";
// Palabras comunes que no se toman como ciudad aunque la IA no responda
const PALABRAS_COMUNES = new Set(["mira", "sur", "norte", "centro", "central", "libre", "buena", "bueno", "sin", "nota", "real", "lomas", "pacto", "quero", "ventanas", "limon", "cambio", "firma", "deseo", "joya", "monjas", "palmar", "cajas", "colorado", "dorado", "caracol", "pasaje", "union", "victoria", "esperanza", "unidad", "progreso", "nueva", "nuevo"]);
async function interpretarCiudad(texto, palabras, s) {
  if (!ANTHROPIC_API_KEY) return undefined;
  const ultimo = [...(s.historial || [])].reverse().find((h) => h.rol === "assistant")?.texto || "";
  // Si el modelo de interpretación no responde, se prueba con el modelo de la conversación
  for (const modelo of [...new Set([MODELO_INTERPRETE, ANTHROPIC_MODEL])]) {
    const controlador = new AbortController();
    const tiempo = setTimeout(() => controlador.abort(), 15000);
    try {
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": ANTHROPIC_API_KEY,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: modelo,
          max_tokens: 60,
          system:
            "Eres el asistente de una tienda que envía productos a domicilio en Ecuador, por WhatsApp. " +
            "Algunas palabras del mensaje pueden ser el nombre de una ciudad, pueblo, cantón o parroquia de Ecuador, " +
            "pero también pueden ser una calle, un apellido, un nombre de persona o una palabra común. " +
            "Decide si el cliente da alguna de esas palabras como el lugar al que quiere que le envíen el pedido. " +
            "Si el mensaje es solo una de esas palabras y no es una palabra común de otro tipo, normalmente es el lugar de entrega. " +
            "Ejemplos: \"Calle Sucre 42, Quito\" -> null (Sucre es una calle); \"Vinces\" -> \"Vinces\"; " +
            "\"Para Vinces, talla L\" -> \"Vinces\"; \"Me llamo Lorenzo Mera\" -> null; \"Av. Pichincha y Olmedo\" -> null; " +
            "\"Vivo en Pichincha\" -> \"Pichincha\"; \"Mira cómo el bot es redundante\" -> null. " +
            "Responde solo JSON: {\"ciudad\": \"palabra tal como aparece en el mensaje\"} o {\"ciudad\": null}.",
          messages: [
            {
              role: "user",
              content: `Mensaje del cliente: "${texto}"\nPalabras que pueden ser ciudad: ${palabras.join(", ")}\nLo último que preguntó el bot: "${ultimo}"`,
            },
          ],
        }),
        signal: controlador.signal,
      });
      if (!res.ok) {
        const detalle = (await res.text()).slice(0, 200);
        console.error("IA_ERROR interpretar", modelo, res.status, detalle);
        continue;
      }
      const datos = await res.json();
      const salida = (datos.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
      const inicio = salida.indexOf("{");
      const fin = salida.lastIndexOf("}");
      if (inicio < 0 || fin < inicio) throw new Error("respuesta sin JSON");
      const { ciudad } = JSON.parse(salida.slice(inicio, fin + 1));
      const limpia = typeof ciudad === "string" ? norm(ciudad).trim() : null;
      const resultado = limpia && palabras.includes(limpia) ? limpia : null;
      console.log("INTERPRETA", JSON.stringify({ palabras, modelo, resultado }));
      return resultado;
    } catch (err) {
      console.error("IA_ERROR interpretar", modelo, err.name === "AbortError" ? "tiempo agotado" : err.message);
    } finally {
      clearTimeout(tiempo);
    }
  }
  return undefined;
}

async function clasificarCiudad(texto) {
  if (!ANTHROPIC_API_KEY) return null;
  const controlador = new AbortController();
  const tiempo = setTimeout(() => controlador.abort(), 10000);
  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: ANTHROPIC_MODEL,
        max_tokens: 60,
        system: 'Clasifica el mensaje de un cliente de Ecuador. Responde solo JSON: {"ciudad": "Nombre"} si el texto es el nombre de una ciudad, pueblo, parroquia o cantón de Ecuador; {"ciudad": null} si no lo es.',
        messages: [{ role: "user", content: texto }],
      }),
      signal: controlador.signal,
    });
    if (!res.ok) return null;
    const datos = await res.json();
    const salida = (datos.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
    const inicio = salida.indexOf("{");
    const fin = salida.lastIndexOf("}");
    if (inicio < 0 || fin < inicio) return null;
    const { ciudad } = JSON.parse(salida.slice(inicio, fin + 1));
    const limpia = typeof ciudad === "string" ? ciudad.trim() : "";
    return /^[a-záéíóúñ ]{3,40}$/i.test(limpia) ? limpia : null;
  } catch (err) {
    console.error("IA_ERROR ciudad", err.name === "AbortError" ? "tiempo agotado" : err.message);
    return null;
  } finally {
    clearTimeout(tiempo);
  }
}

// "sí" del cliente: se revisa sin signos, así "Sí, me gusta" cuenta igual que "sí"
const AFIRMA = /^(si|claro|dale|ok|okey|listo|perfecto|quiero|si quiero|me gusta|si me gusta|me encanta|de una|me lo llevo|comprar|si por favor|si porfa|si porfavor|si claro|claro que si|claro por favor|si gracias)$/;
// Cualquier respuesta hecha solo de palabras de afirmación cuenta como sí: "si si ésta bien", "si está bien", "ok gracias"
const PALABRAS_AFIRMAR = new Set(["si", "claro", "dale", "ok", "okey", "okay", "listo", "perfecto", "correcto", "bien", "esta", "asi", "es", "de", "acuerdo", "por", "favor", "porfa", "porfavor", "gracias", "ya", "eso", "todo", "me", "gusta", "encanta", "quiero", "la", "lo", "una", "bueno"]);
const CLAVE_AFIRMAR = /\b(si|claro|dale|ok|okey|okay|listo|perfecto|correcto|bien|asi|acuerdo|quiero|gusta|encanta|bueno)\b/;
const esAfirmacion = (tn) => {
  const t = tn.replace(/[.,!¡¿?;:]+/g, " ").replace(/\s+/g, " ").trim();
  if (AFIRMA.test(t)) return true;
  const palabras = t.split(" ").filter(Boolean);
  return palabras.length > 0 && palabras.length <= 6 && palabras.every((p) => PALABRAS_AFIRMAR.has(p)) && CLAVE_AFIRMAR.test(t);
};

// Palabras que pueden acompañar a la talla o a la ciudad ("talla XL para Quito")
const RELLENO_CIERRE = /^(talla|para|en|de|a|y|soy|estoy|es|mi|me|la|el|ciudad|provincia|quiero|necesito|necesita|necesitas|tengo|lo|enviar|mandar|envio|envien|llegue|lleguen|entregar|vivo|por|favor|porfa|porfavor|gracias|si|gusta|gustan|gustaria|envia|enviame|enviamelo|enviamela|mandame|las|los|este|esta|ese|esa|prefiero|dame|al|del|quisiera)$/;

// En los zapatos también se aceptan estas palabras junto a la talla y el modelo: "quiero los zapatos 40 modelo blanco con azul"
const RELLENO_CIERRE_NB = /^(talla|para|en|de|a|y|soy|estoy|es|mi|me|la|el|un|una|uno|par|pares|modelo|color|quiero|necesito|tengo|zapatos|zapatillas|zapato|tenis|new|balance|nb|530|lo|enviar|envio|vivo|por|favor|porfa|porfavor|gracias|ciudad|provincia|si|gusta|gustan|gustaria|envia|enviame|enviamelo|enviamela|mandame|las|los|este|esta|ese|esa|prefiero|dame|al|del|quisiera)$/;

// Colores como los escribe la gente: en femenino o plural ("blancas", "negros") y unidos con "y", "e", "/" o "-".
// Se llevan a la forma de la ficha ("blanco con negro"), así el modelo se reconoce igual
const GENERO_COLOR = { blancas: "blanco", blancos: "blanco", blanca: "blanco", negras: "negro", negros: "negro", negra: "negro", rojas: "rojo", rojos: "rojo", roja: "rojo", azules: "azul", grises: "gris", verdes: "verde", plateadas: "plateado", plateados: "plateado", plateada: "plateado" };
const COLOR_BASE = "blanco|negro|rojo|azul|gris|verde|plata|plateado";
function normalizarColores(t) {
  return t
    .replace(/\b(blancas?|blancos|negras?|negros|rojas?|rojos|azules|grises|verdes|plateadas?|plateados)\b/g, (w) => GENERO_COLOR[w] || w)
    .replace(new RegExp(`(?<![a-z])(${COLOR_BASE})\\s*(?:\\s(?:y|e)\\s|\\/|\\+|-)\\s*(?=(?:${COLOR_BASE})(?![a-z]))`, "g"), "$1 con ");
}

// Modelo (color) de un producto dicho en un texto ya normalizado. Los nombres más largos se buscan primero,
// así "blanco con azul" no deja que "azul" cuente aparte. Estricto: solo nombres de varias palabras, porque en la
// hoja de datos "negro" o "verde" pueden ser el color de la casa. Devuelve el modelo solo si nombra uno.
function quitarModelo(texto, producto, estricto) {
  const nombres = producto.modelos
    .flatMap((m) => m.alias.map((a) => ({ a, nombre: m.nombre })))
    .filter(({ a }) => !estricto || a.includes(" "))
    .sort((x, y) => y.a.length - x.a.length);
  let resto = normalizarColores(texto);
  const encontrados = new Set();
  for (const { a, nombre } of nombres) {
    const patron = `(?<![a-z])${escaparRegex(a)}(?![a-z])`;
    if (new RegExp(patron).test(resto)) {
      encontrados.add(nombre);
      resto = resto.replace(new RegExp(patron, "g"), " ");
    }
  }
  return { modelo: encontrados.size === 1 ? [...encontrados][0] : null, resto };
}

// El modelo que el cliente nombra en un texto (null si no nombra ninguno, o nombra varios)
function modeloEnTexto(texto, producto, estricto = false) {
  if (!producto?.modelos) return null;
  return quitarModelo(` ${norm(texto)} `, producto, estricto).modelo;
}

// En el formulario el modelo se toma del mensaje que lo nombre con claridad (ver quitarModelo)
function capturarModelo(s, texto) {
  if (!s.producto?.modelos || (s.modelo && !s.modeloDefecto)) return;
  // Con el modelo por defecto puesto, una pregunta ("¿tienen negro?") no lo cambia; el cliente lo cambia al pedir otro
  if (s.modeloDefecto && /[?¿]/.test(texto)) return;
  const modelo = modeloEnTexto(texto, s.producto, true) || modeloDeLineas(texto, s.producto);
  if (modelo) {
    s.modelo = modelo;
    s.modeloDefecto = false;
  }
}

// Modelo por defecto (el que va primero en la ficha, el verde militar en el kit): se usa si el cliente no nombra otro
function fijarModeloDefecto(s, producto) {
  const defecto = producto?.modelos?.find((m) => m.por_defecto);
  if (defecto && !s.modelo && !s.modeloConsultado) {
    s.modelo = defecto.nombre;
    s.modeloDefecto = true;
  }
}

// Modelo que solo se ofrece si lo piden ("¿tienen negro?"): devuelve ese modelo cuando el cliente lo pregunta
function consultaModeloOculto(texto, tn, producto) {
  if (!producto?.modelos || !(/[?¿]/.test(texto) || /\b(tienen|tienes|hay|existe|venden|manejan|tendran)\b/.test(tn))) return null;
  return producto.modelos.find((m) => m.solo_si_pregunta && m.alias.some((a) => new RegExp(`(?<![a-z])${escaparRegex(a)}(?![a-z])`).test(tn))) || null;
}

// Palabras que acompañan a un color o a una talla ("lo quiero en negro, talla L") sin ser otra cosa
const RELLENO_COLOR_TALLA = new Set(["talla", "tallas", "xs", "s", "m", "l", "xl", "xxl", "xxxl", "xxxxl", "quiero", "el", "la", "los", "las", "un", "una", "de", "del", "color", "colores", "modelo", "es", "en", "para", "dame", "mando", "prefiero", "y", "o", "con", "son", "seria", "sera", "por", "favor", "porfa", "me", "mi", "lo", "al", "todo", "todas", "todos", "uno"]);
// Una línea con calle, casa, sector... habla de la dirección: un número ahí no es una talla
const PISTA_DIRECCION_TALLA = /calle|avenida|\bav\b|\bcasa\b|sector|barrio|edificio|\bedif\b|depto|departamento|referencia|frente|esquina|conjunto|torre|bloque|urbaniz|ciudadela|\bkm\b/;

// El color que una parte del mensaje nombra sola: "negro", "negro talla XL", "lo quiero en verde militar".
// Una parte con otras palabras ("Casa negra", "portón negro") es una referencia y no cuenta. Se mira parte por parte
// (líneas o separadas por coma) para que lo que venga en otra línea no cambie el resultado
function modeloDeLineas(texto, producto) {
  const modelos = new Set();
  for (const parte of String(texto).split(/\n|,|;/)) {
    const { modelo, resto } = quitarModelo(` ${norm(parte)} `, producto, false);
    if (!modelo) continue;
    const otras = (norm(resto).match(/[a-z]+/g) || []).filter((p) => !RELLENO_COLOR_TALLA.has(p));
    if (!otras.length) modelos.add(modelo);
  }
  return modelos.size === 1 ? [...modelos][0] : null;
}

// La talla de zapatos (34 a 45) que el mensaje dice en una de sus líneas: "42", "talla 42", "42 blanco total".
// Cada línea se mira sola. Un número suelto solo cuenta si el mensaje no habla de una dirección
function tallaNumericaDeLineas(texto, producto) {
  if (!producto?.tallas?.numericas) return null;
  const direccion = PISTA_DIRECCION_TALLA.test(norm(texto));
  for (const linea of String(texto).split(/\n/)) {
    if (direccion && !/talla/.test(norm(linea))) continue;
    const { resto } = quitarModelo(` ${norm(linea)} `, producto, false);
    const r = buscarNumeroTalla(resto, producto);
    if (r?.opciones?.length === 1) return r.opciones[0];
  }
  return null;
}

// Lo que el mensaje dice de color y de talla antes de revisar los datos del formulario
function capturarColorYTalla(s, texto) {
  capturarModelo(s, texto);
  if (!s.talla) {
    const talla = tallaNumericaDeLineas(texto, s.producto);
    if (talla) s.talla = talla;
  }
}

// Palabras de saludo o agradecimiento. Un mensaje hecho solo de estas no pide nada: no se le ofrece ningún producto
const PALABRAS_CORTESIA = new Set(["hola", "buenas", "buenos", "buen", "dias", "tardes", "noches", "estimado", "estimada", "gracias", "muchas", "ok", "okey", "okay", "bien", "bueno", "perfecto", "genial", "excelente", "listo", "chevere", "vale", "si", "claro", "con", "gusto", "saludos", "jaja", "jajaja", "ya"]);
function esCortesia(texto) {
  if (/[?¿]/.test(texto)) return false;
  const palabras = norm(texto).match(/[a-z]+/g) || [];
  return palabras.length > 0 && palabras.length <= 6 && palabras.every((p) => PALABRAS_CORTESIA.has(p));
}
const RESPUESTA_CORTESIA = (texto) =>
  /hola|buen/.test(norm(texto)) ? `¡Hola! ${PRESENTACION.replace(" 😊.", " 😊.")} Estamos para ayudarte en lo que necesites.` : "¡Con gusto! 😊 Estamos para ayudarte en lo que necesites.";

// Lo que el formulario ya sabe de la talla, el modelo y la ciudad
const conocidosDe = (s) => ({ talla: s.talla, ciudad: s.ciudad, modelo: s.modelo, telefono: s.telefono, piezas: s.piezas, nombre: s.nombreIA, provincia: s.provinciaIA, calles: s.entregaIA?.calles, referencia: s.entregaIA?.referencia, agencia: s.entregaIA?.agencia, entregaDecidida: s.entregaDecidida });

// Lee una respuesta corta con talla, modelo y/o ciudad: "XL", "Quito", "XL, Quito", "talla L para Guayaquil",
// "40 blanco con azul para Quito". Si trae otras palabras, devuelve null y el mensaje se trata como una pregunta normal.
// Tallas de ropa como las escribe la gente: "3XL" y "3X" son XXXL, "2XL" es XXL, "4XL" es XXXXL (el kit no la tiene).
// Se cambian antes de leer el mensaje, para que las demás reglas vean solo letras
function normalizarTallas(texto) {
  return String(texto)
    .replace(/(?<![a-zA-Z0-9])(\d)x+(?:\s?l)?(?![a-zA-Z0-9])/gi, (_, n) => `${"X".repeat(Number(n))}L`)
    // "2 XL" y "3 XL" con espacio son XXL y XXXL. Con 4 o más es una cantidad ("5 xl 3 negras"): no se toca. Sin la L no se toca: "5 x 4" es una medida
    // Si el número es una cantidad ("quiero 3 xl", "son 2 XL", "3 camisetas xl") no se convierte en talla
    .replace(/(?<!(?:quiero|son|llevo|dame|pido|necesito|tomo|camisetas?|piezas?|unidades?)\s)(?<![a-zA-Z0-9])([23])\s+xl(?![a-zA-Z0-9])/gi, (_, n) => `${"X".repeat(Number(n))}L`)
    // "5en S", "5 en M": la cantidad pegada a "en" y la talla. Se separan para que "5 S" cuente 5 camisetas en esa talla
    .replace(/(?<![a-zA-Z0-9])(\d{1,2})\s*en\s+(xxl|xl|s|m|l)(?![a-zA-Z0-9])/gi, (_, n, t) => `${n} ${t}`)
    // "tallaL" o "tallaM" pegadas: la letra de atrás es la talla. "tallas" no cuenta
    .replace(/\btalla(xxl|xl|l|m)\b/gi, "talla $1")
    // Tallas escritas en inglés: "Talla small" es S, "medium" es M, "large" es L
    .replace(/(?<![a-zA-Z0-9])(small|medium|large)(?![a-zA-Z0-9])/gi, (t) => ({ small: "S", medium: "M", large: "L" })[t.toLowerCase()]);
}
// La última talla con X que dice el cliente ("ya no quiero 3X, ahora quiero 3XL" → XXXL). Devuelve en minúsculas: xl, xxl, xxxl, xxxxl
function ultimaTallaX(tn) {
  const todas = [...tn.matchAll(/(?<![a-z])(x{1,6}l)(?![a-z])/g)].map((m) => m[1]);
  return todas.length ? todas[todas.length - 1] : null;
}

function leerCierre(tn, producto = null) {
  let resto = ` ${tn.replace(/[,.;:!]+/g, " ").replace(/\s+/g, " ").trim()} `;
  let talla = null;
  let ciudad = null;
  let modelo = null;
  // Las tallas de los zapatos son números (39 a 43); las del traje son letras (M, L, XL...)
  const mt = producto?.tallas?.numericas
    ? resto.match(new RegExp(` (${Object.keys(tablaTallas(producto)).join("|")}) `))
    : resto.match(/ (xxxl|xxl|xl|l|m) /);
  if (mt && !producto?.sin_talla) {
    talla = mt[1];
    resto = resto.replace(mt[0], " ");
  }
  if (producto?.modelos) {
    const m = quitarModelo(resto, producto, false);
    modelo = m.modelo;
    resto = m.resto;
  }
  const mc = resto.match(new RegExp(`(?<![a-z])(?:${CIUDADES.source})(?![a-z])`));
  if (mc) {
    ciudad = mc[0];
    resto = resto.replace(mc[0], " ");
  }
  if (!talla && !ciudad && !modelo) return null;
  const relleno = producto?.modelos ? RELLENO_CIERRE_NB : RELLENO_CIERRE;
  const sobra = resto.trim().split(/\s+/).filter(Boolean).some((w) => !relleno.test(w));
  return sobra ? null : { talla, ciudad, modelo };
}

const titulo = (s) => s.replace(/\b\w/g, (c) => c.toUpperCase());

// Cada dato que falta, con su línea de la lista. Lo que ya se tiene (WhatsApp del chat, provincia de la ciudad, talla) no aparece
const LINEA_DATO = {
  nombre: "👤 Nombre y apellido",
  telefono: "📱 Número de WhatsApp",
  ciudad: "🏙️ Ciudad",
  provincia: "🗺️ Provincia",
  entrega: "🚚 Cómo lo recibes: a domicilio o retiro en agencia de Servientrega",
  calles: "📍 Dirección con calles y referencia",
  referencia: "📍 Dirección con calles y referencia",
  agencia: "🏬 Agencia de Servientrega donde lo retiras",
  talla: "👕 Talla",
  modelo: "👟 Modelo",
  piezas: "🎨 Colores y tallas de cada camiseta",
};
// La lista de datos que todavía faltan. Null si no falta nada
function listaFormulario(s, producto) {
  // El mensaje que se está contestando también cuenta (su dato todavía no está en el formulario)
  const { faltan } = revisarDatos([s.textoFormulario, s.datoRecibidoAhora].filter(Boolean).join("\n"), s.retiro, conocidosDe(s), producto);
  const lineas = [...new Set(faltan.map((f) => LINEA_DATO[f]).filter(Boolean))];
  return lineas.length ? `Para registrar tu pedido necesito estos datos:\n\n${lineas.join("\n")}` : null;
}

// Pide el formulario: solo los datos que faltan. Si ya hay talla y ciudad, no vuelve a pedirlas.
function pedirFormulario(s, r) {
  s.preguntasSinCierre = 0; // al pedir el formulario se reinicia la cuenta de preguntas
  const lista = listaFormulario(s, s.producto);
  if (lista) return `${lista}\n\n${PLAZO_DEMORA}`;
  const listo = Boolean((s.talla || tallaSinElegir(s.producto)) && s.ciudad && (!s.producto?.modelos || s.modelo));
  const texto = s.retiro
    ? (listo && r.formulario_retiro_listo ? r.formulario_retiro_listo : r.formulario_retiro)
    : (listo && r.formulario_listo ? r.formulario_listo : r.formulario);
  return `${texto}\n\n${PLAZO_DEMORA}`;
}

// Lo que el cliente necesita saber al dar su ciudad (todos los productos): hay cobertura, por qué transportadoras llega y cómo paga
// El envío gratis y el pago al recibir van en un mensaje aparte, para dar seguridad al cliente
const ENVIO_SEGURO = "El envío es gratis y pagas al recibir el producto en tus manos, no antes, para tu seguridad 😊.";
// El plazo se recalca al mandar el pedido para confirmar y al pedir los datos, para todos los productos
const PLAZO_DEMORA = "Tu envío demora de 3 a 4 días 📦.";
const textoCobertura = (ciudad) => [
  `Para ${ciudad} sí tenemos cobertura con entrega por Servientrega, Gintracom o Laar Courier 🚚.`,
  ENVIO_SEGURO,
];

// Oferta de anuncios (por ejemplo, entrega inmediata): aplica si el cliente llegó desde uno de sus anuncios
// o si su primer mensaje es el texto exacto que trae el anuncio (sin emojis ni signos). El ID del anuncio manda
const soloPalabras = (t) => norm(t).replace(/[^a-z0-9]+/g, " ").trim();
function ofertaDeAnuncio(producto, referral, texto) {
  const o = producto?.oferta_anuncios;
  if (!o) return false;
  return Boolean((referral?.source_id && o.anuncios.includes(String(referral.source_id))) || o.mensajes.includes(soloPalabras(texto)));
}
// Con la oferta activa en la conversación, sus textos reemplazan los del producto (bienvenida, envío y tiempo de entrega)
function conOferta(producto, s) {
  if (!s?.oferta || !producto?.oferta_anuncios) return producto;
  return { ...producto, respuestas: { ...producto.respuestas, ...producto.oferta_anuncios.respuestas } };
}

// Reacciona a lo que el cliente acaba de decir (talla y/o ciudad) antes de seguir con la siguiente pregunta
// La pregunta de cierre no se repite: si la última respuesta del bot ya la hizo, solo se confirma lo que dijo el cliente
function cierreNuevo(s, producto) {
  const c = cierreFaltante(s, producto);
  if (!c) return c;
  const ultimo = [...(s.historial || [])].reverse().find((h) => h.rol === "assistant")?.texto || "";
  return ultimo.includes(c) ? undefined : c;
}

// Lo que hace falta para registrar el pedido: talla, ciudad, y el modelo y las piezas si el producto los tiene
const datosCompletos = (s, producto) => Boolean((s.talla || tallaSinElegir(producto)) && s.ciudad && (!producto.modelos || s.modelo) && (!producto.piezas || s.piezas));
// Antes del formulario, el bot pregunta para qué lo necesita y lo asesora (ver etapaIA)
const PREGUNTA_USO = "¿Para qué lo necesitas? Así te digo cuál te conviene más 😊";
// Cuando el cliente quiere comprar ("sí", "quiero", "me gusta"...): primero se piden lo que falte (talla, modelo o ciudad),
// después se asesora, y solo al final se pasa al formulario de datos
function avanzarVenta(s, producto) {
  if (!datosCompletos(s, producto)) {
    const falta = cierreFaltante(s, producto) || "¿Qué talla necesitas y a qué ciudad te lo enviamos? 😊";
    // "quiero el pedido" no es un "perfecto": se dice qué pedido llevamos (si ya hay cantidad) y se pide lo que falta
    const llevamos = producto.piezas && s.cantidad ? `Tu pedido es de ${etiquetaCamisetas(s.cantidad)}.` : "";
    return { texto: `Claro 😊. ${llevamos}`.trim(), cierre: falta };
  }
  // Camisetas no pasan por la pregunta de uso: pasan directo a los datos (tampoco el kit, con sin_pregunta_uso)
  if (!s.asesoria && !producto.piezas && !producto.sin_pregunta_uso) {
    s.asesoria = "preguntada";
    return { texto: "Perfecto 😊.", cierre: PREGUNTA_USO };
  }
  s.estado = "formulario";
  s.intentos = 0;
  return respuestaFormulario(s, producto);
}

function responderCierre({ talla, ciudad, modelo }, s, producto) {
  const r = producto.respuestas;
  if (talla) s.talla = String(talla).toUpperCase();
  if (ciudad) s.ciudad = titulo(ciudad);
  if (modelo) s.modelo = modelo;
  const partes = [s.talla && !tallaSinElegir(producto) && `talla ${s.talla}`,s.modelo && producto.modelos && `modelo ${s.modelo}`].filter(Boolean).join(" y ");
  // Si el cliente acaba de dar la ciudad, primero se le confirma la cobertura y la forma de pago; la talla se pide después
  const cobertura = ciudad ? textoCobertura(s.ciudad) : null;
  // Con la oferta de anuncio, la cobertura también dice cuándo sale el pedido (en menos de 24 horas)
  const entregaOferta = cobertura && s.oferta && producto.oferta_anuncios ? [producto.oferta_anuncios.respuestas.tiempo_entrega] : [];
  const apertura = `Perfecto${partes ? `, ${partes}` : ""} 😊.`;

  if (datosCompletos(s, producto)) {
    // Asesoría: se confirma la cobertura y el envío gratis, y se pregunta para qué lo necesita antes de pedir los datos (no en camisetas ni en el kit)
    if (!s.asesoria && !producto.piezas && !producto.sin_pregunta_uso) {
      s.asesoria = "preguntada";
      const tiempo = cobertura && conOferta(producto, s).respuestas?.tiempo_entrega ? conOferta(producto, s).respuestas.tiempo_entrega : null;
      const confirma = cobertura
        ? [`${apertura} ${cobertura[0]}`, [cobertura[1], tiempo].filter(Boolean).join(" ")]
        : [partes ? `Perfecto, ${partes} para ${s.ciudad} 😊` : `Perfecto, te lo enviamos a ${s.ciudad} 😊`];
      return { texto: confirma, cierre: PREGUNTA_USO };
    }
    s.estado = "formulario";
    s.intentos = 0;
    const f = formularioConVideo(s, producto);
    const confirma = partes ? `Perfecto, ${partes} para ${s.ciudad} 😊` : `Perfecto, te lo enviamos a ${s.ciudad} 😊`;
    return { texto: [...(cobertura ? [`${apertura} ${cobertura[0]}`, cobertura[1], ...entregaOferta] : [confirma]), f.texto], ...(f.videos ? { videos: f.videos } : {}) };
  }
  const cierre = cierreNuevo(s, producto);
  if (cobertura) return { texto: [`${apertura} ${cobertura[0]}`, cobertura[1], ...entregaOferta], cierre };
  if (s.ciudad && partes) return { texto: `Perfecto, ${partes} para ${s.ciudad} 😊`, cierre };
  if (partes) return { texto: `Anotado, ${partes}.`, cierre };
  return { texto: `Perfecto, lo enviamos a ${s.ciudad}.`, cierre };
}

// ----- RESPUESTAS CON IA: para cualquier mensaje que las reglas no cubren -----
// Si ANTHROPIC_API_KEY está vacía, el bot sigue funcionando solo con reglas.

// Reacciones que no traen datos del pedido: "gracias", "ok", "jajaja", solo emojis.
const esSocial = (tn) =>
  /^(gracias|muchas gracias|ok|okey|okay|ya|perfecto|genial|excelente|bien|bueno|vale|chevere|buenos dias|buenas tardes|buenas noches)$/.test(
    tn.replace(/[!.¡?\s]+$/g, "").trim()
  ) ||
  /^(j[aeiou]){2,}$/.test(tn) ||
  /^[^a-z0-9]+$/.test(tn);
// Acuse simple ("sí", "ya está", "listo"): después de registrar el pedido no necesita respuesta
const esAcuse = (tn) => esSocial(tn) || /^(si|sii+|sip|ya esta|esta bien|todo bien|listo|de nada|dale)$/.test(tn.replace(/[!.¡?\s]+$/g, "").trim());
// Un mensaje con un dato o un "cambia/corrige" después de registrar: se guarda como corrección
const PARECE_CORRECCION = /\d|cambi|correg|\bmal\b|\bera\b|debe ser|en vez|en lugar|\bno es\b|se escribe|calle|avenida|\bav\b|agencia|retir|referencia|talla|nombre|ciudad|telefono|numero|entrega|color|cantidad/;

// "Este WhatsApp" o "mismo número": el número desde el que escribe el cliente es su teléfono de contacto
const DICE_MI_NUMERO = /\b(este|mismo|ese)\s+(mismo\s+)?(whatsapp|wasap|wa|numero|número|celular|cel|telefono|teléfono)\b/i;
function numeroDeQuienEscribe(cliente) {
  const d = String(cliente).replace(/\D/g, "");
  return /^593\d{9}$/.test(d) ? `0${d.slice(3)}` : d;
}
const reemplazarNumero = (texto, cliente) =>
  DICE_MI_NUMERO.test(texto) ? texto.replace(DICE_MI_NUMERO, numeroDeQuienEscribe(cliente)) : texto;

// Emojis que cuentan como "sí" cuando el cliente reacciona al resumen del pedido
const POSITIVOS = ["👍", "👌", "✅", "✔", "😊", "🙌", "🙏", "❤", "🔥", "💯", "👏", "😍", "🥰", "😃", "😄", "😀", "😁", "🤝", "🆗", "💪", "🎉", "☺"];
const esPositivo = (emoji) => POSITIVOS.some((e) => String(emoji || "").trim().startsWith(e));
// "ok" escrito de cualquier forma (ok, oky, okey, okay, okk, okis) es un sí al resumen del pedido
const OK_VARIANTE = /^o+k+[a-z]{0,3}\b/;

// Un mensaje que trae datos del pedido (nombre, WhatsApp, dirección) y no es una pregunta
// Una lista de colores de camisetas, una por línea o separada por comas ("Blanca\nGris oscuro\nAbano"), no son datos de entrega
function esListaDeColoresCamiseta(texto) {
  const producto = PRODUCTOS["CAMI-01"];
  if (!producto?.piezas) return false;
  const mapa = formasDeColor(producto);
  const formas = [...mapa.keys()];
  // Las formas más largas primero ("verde pino" antes que "verde"); cada una como palabra completa
  const colorRe = new RegExp(`(?<![a-z])(?:${[...formas].sort((a, b) => b.length - a.length).map(escaparRegex).join("|")})(?![a-z])`, "g");
  const ruido = /\b(\d{1,2}|un|una|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|xxl|xl|l|m|s|de|camisetas?|piezas?|unidades?|talla|tallas|en|todas?|todos|las|los|colou?r(?:es)?)\b/g;
  const segmentos = String(texto).split(/\n|,|;|\by\b/).map((x) => x.trim()).filter(Boolean);
  let hayColor = false;
  for (const seg of segmentos) {
    // Puntos, dos puntos y guiones separan: "Blanca.1..talla M" es "blanca 1 talla m"
    const limpio = normalizarTonosCamiseta(norm(normalizarTallas(seg))).replace(/[.:_-]+/g, " ").replace(/\s+/g, " ").trim();
    if (!limpio) continue;
    // El color se quita antes que las tallas, para que la letra de "azul m" no cuente como talla
    const colores = limpio.match(colorRe) || [];
    const resto = (colores.length === 1 ? limpio.replace(colorRe, " ") : limpio).replace(ruido, " ").replace(/\s+/g, " ").trim();
    if (!resto && colores.length === 0) continue; // solo números o palabras de talla
    if (colores.length === 1 && !resto) { hayColor = true; continue; }
    if (!mapa.has(corregirTypos(resto, formas).texto)) return false;
    hayColor = true;
  }
  return hayColor;
}
const esDatoSuelto = (texto) => {
  if (/[?¿]/.test(texto)) return false;
  // La lista de colores ("2 negras M y 1 blanca L") no cuenta como dato suelto, salvo que el mismo mensaje traiga teléfono o dirección
  if (esListaDeColoresCamiseta(texto) && !/\d{7,}|\b(calle|avenida|av|avda|casa|referencia|barrio|sector|pasaje|frente|esquina|edificio|urb|urbanizacion)\b/i.test(texto)) return false;
  // "para trabajar en la calle" dice dónde se usa el producto: no es una dirección
  if (/\b(en|por|de) la calle\b/i.test(texto) && !/\d/.test(texto)) return false;
  return (
    /\d{7,}/.test(texto) ||
    /:|\n/.test(texto) ||
    /\b(calle|avenida|av|frente|esquina|casa|referencia|servientrega|gintracom|laar|courier|agencia)\b/i.test(texto) ||
    /\b[A-ZÁÉÍÓÚÑ][a-zñáéíóú]+\s+[A-ZÁÉÍÓÚÑ][a-zñáéíóú]+/.test(texto)
  );
};

// Un mensaje con calle, teléfono o una agencia trae datos de entrega: se guarda entero en el formulario,
// aunque también diga la talla, la ciudad o las camisetas ("Galo Ortega calle 10 de agosto, Cuenca, 5 XL 3 negras")
const pareceDatosDeEntrega = (texto) =>
  esDatoSuelto(texto) && (/\d{7,}/.test(texto) || /\b(calle|avenida|av|casa|referencia|barrio|sector|pasaje|frente|esquina|servientrega|gintracom|laar|courier|agencia)\b/i.test(texto) || /:|\n/.test(texto));

// Nombre dicho con su frase ("Mi nombre es Ana Pérez", "me llamo Ana Pérez"): es dato del pedido aunque el mensaje no traiga teléfono ni calle
const nombreExplicito = (texto) => String(texto || "").split("\n").some((linea) => {
  const m = linea.replace(/\bc\.?\s?i\b\.?|c[eé]dula/gi, " ").match(NOMBRE_CON_PALABRA);
  const nombre = m && recortarNombre(m[1]);
  return Boolean(nombre) && !NO_ES_NOMBRE.test(nombre);
});
// Provincia, cantón, ciudad o palabra de entrega dicha en el mensaje ("provincia guayas", "servi entrega", "a domicilio")
const DATO_DE_UBICACION =/\b(provincia|canton|parroquia|ciudad|domicilio|retiro|agencia|servi|servientrega|serbi|gintracom|laar|courier|entrega|calle|avenida|av|pasaje|urbanizacion|ciudadela|sector|barrio)\b/;
const PROVINCIA_EXPLICITA = new RegExp(`\\b(?:${PROVINCIAS.source})\\b`);
const ubicacionExplicita = (texto) => String(texto || "").split("\n").some((l) => DATO_DE_UBICACION.test(norm(l)) || PROVINCIA_EXPLICITA.test(norm(l)));
// Mensaje con datos del pedido: teléfono, calle, ubicación o entrega, o el nombre dicho con su frase
const traeDatoDeEntrega = (texto) => pareceDatosDeEntrega(texto) || nombreExplicito(texto) || ubicacionExplicita(texto);
// Productos de talla única (el kit): la talla ya está dada y no se pregunta
const tallaSinElegir = (producto) => Boolean(producto?.sin_talla || producto?.talla_unica);

// Palabras que no son parte de un nombre: artículos, verbos y palabras de la venta ("Esa tela no pica" no es un nombre)
const PALABRAS_QUE_NO_SON_NOMBRE = new Set(
  "el la los las un una unos unas de del al en por para con sin que es son esa ese eso esta este esto esas esos no si pero y o a me mi mis tu tus su sus lo le les se ya ni hay tiene tienen tengo quiero quisiera puedo puede pueden podria podrian porque como cuando donde cuanto cuanta cuantos cual cuales pica tela telas solo pregunto pregunta preguntar duda consulta envio envia envien entrega pago pagas precio cuesta valor camiseta camisetas talla tallas color colores negro negra negros negras blanco blanca blancos blancas caqui abano verde azul rojo gris listo ok gracias hola buenas buenos noches tardes dias calle av avenida frente casa oficina agencia terminal retirar retirarla retiro servientrega gintracom laar courier sirve seria ayuda ayudar algo oversize oversight overzie muy bien bueno bonita bonito cambiar cambio domicilio urbanizacion urb privada villa etapa etp mz manzana edificio piso junto puente cruza barrio parroquia conjunto ciudadela cuadra via km pasaje esquina provincia ciudad canton prefiero sabado domingo lunes martes miercoles jueves viernes porque estare avda cll"
    .split(" ")
);
// Un nombre suelto: entre 2 y 4 palabras, sin números y sin palabras de la venta ("Ana María López Vera", "pedro gomez")
function pareceNombreSuelto(linea) {
  const v = String(linea || "").trim();
  if (!v || /\d/.test(v) || NO_ES_NOMBRE.test(v)) return false;
  const palabras = norm(v).match(/[a-zñ]+/g) || [];
  return palabras.length >= 2 && palabras.length <= 4 && palabras.every((p) => !PALABRAS_QUE_NO_SON_NOMBRE.has(p));
}
// Para buscar la ciudad no se mira la línea del nombre: un apellido puede ser el nombre de un pueblo ("Vinces")
const sinLineasDeNombre = (texto) => String(texto || "").split("\n").filter((l) => !pareceNombreSuelto(l)).join("\n");
// Saludos o frases antes del nombre ("hola", "buenas tardes", "me llamo", "soy", "mi nombre es")
const PREFIJO_NOMBRE = /^(?:hola[,!.\s]+|buenas?(?:\s+(?:tardes|noches|dias))?[,!.\s]+|buenos\s+dias[,!.\s]+)?(?:y\s+)?(?:me\s+llamo|mi\s+nombre\s+es|nombre(?:\s+completo)?(?:\s+es)?\s*:?|soy)?\s*/i;
// El nombre dentro de un mensaje, sea con palabra clave ("me llamo Ana Demo") o como un pedazo que empieza con el nombre
// y sigue con el teléfono o la dirección ("Nombre Apellido 09XXXXXXXX, ciudad"). Devuelve el nombre o null
// Las 1 a 3 palabras justo antes de un teléfono ("... Nombre Apellido 09XXXXXXXX")
const NOMBRE_ANTES_DE_TELEFONO = /((?:[a-záéíóúñ]+\s+){0,2}[a-záéíóúñ]+)\s+(?=(?:\+?593[\s-]?0?|0)?9\d[\s-]?\d{3})/i;
function nombreDeTexto(texto) {
  const limpio = String(texto || "").replace(/\bc\.?\s?i\b\.?|c[eé]dula/gi, " ");
  // Una ciudad o una provincia nunca es el nombre ("Guayaquil Guayas")
  const esNombre = (v) => v && pareceNombreSuelto(v) && !CIUDADES.test(norm(v)) && !PROVINCIAS.test(norm(v));
  const clave = limpio.match(NOMBRE_CON_PALABRA);
  const nombreClave = clave && recortarNombre(clave[1]);
  if (nombreClave && !NO_ES_NOMBRE.test(nombreClave)) return nombreClave;
  const junto = limpio.match(NOMBRE_ANTES_DE_TELEFONO);
  if (junto && esNombre(junto[1].trim())) return junto[1].trim();
  for (const pedazo of limpio.split(/[\n,;.]/)) {
    const antesDelNumero = pedazo.replace(PREFIJO_NOMBRE, "").split(/\d/)[0].trim();
    if (esNombre(antesDelNumero)) return antesDelNumero;
  }
  return null;
}
// ¿El mensaje trae un dato del pedido? Un número (teléfono, casa, cantidad), una calle, una referencia, una agencia o un domicilio,
// una ciudad o un nombre. Sin ninguno, es una pregunta o un comentario sobre el producto
function tieneDatoDelPedido(texto) {
  const t = norm(texto);
  return (
    /\d/.test(texto) ||
    /\b(calle|avenida|av|pasaje|via|barrio|sector|urbanizacion|ciudadela|conjunto|edificio|casa|departamento|depto|frente|al lado|al costado|esquina|junto|cerca|enfrente|referencia|servientrega|gintracom|laar|courier|agencia|oficina|terminal|sucursal|cooperativa|correos|retir\w*|domicilio|direccion)\b/.test(t) ||
    CIUDADES.test(t) ||
    texto.split(/\n|,/).some(pareceNombreSuelto)
  );
}
// Frases con las que el cliente dice que pregunta ("solo pregunto", "tengo una duda")
const MARCAS_CONSULTA = /\b(pregunt\w*|duda|consult\w*|curiosidad|quisiera saber|quiero saber|saber si|saber que|me explica\w*|me puede decir|me puedes decir)\b/;
// Lo que el cliente pregunta sobre el producto. Solo cuentan las que no pueden ser un dato del pedido ("cambiar", "seguro" o "ciudad" no lo son)
const INTENCIONES_CONSULTA = ["precio", "precio_unitario", "envio", "pago", "material", "interior", "comodidad", "medidas", "dimension", "pintura", "video", "descripcion", "tallaje", "diferencia", "oversize", "enfria", "sin_variante"];
// Una consulta: el cliente pregunta algo o comenta sobre el producto, tenga o no signo de interrogación ("Esa tela no pica / Solo pregunto").
// Una consulta no es un dato del pedido: no se guarda en el formulario
function esConsulta(texto, tn, producto = null) {
  if (/[?¿]/.test(texto)) return true;
  if (tieneDatoDelPedido(texto)) return false;
  return MARCAS_CONSULTA.test(tn) || intencionesDelMensaje(tn, producto).some((k) => INTENCIONES_CONSULTA.includes(k));
}
// Solo consulta: ningún dato del pedido en el mismo mensaje
const esConsultaSola = (texto, tn, producto = null) => esConsulta(texto, tn, producto) && !tieneDatoDelPedido(texto);
// Pregunta sin signo de interrogación ("Sería por Servientrega"): se contesta, no se guarda
const PREGUNTA_CONDICIONAL = /\b(seria|podria|sera posible|es posible)\b/;
// En un mensaje con datos, cada línea que es solo una pregunta se quita antes de guardar el pedido
// ("Esa tela no pica / Solo pregunto / Para retirarla en oficina" guarda solo la última línea)
// Una pregunta con signo ("¿Cuánto cuesta el envío a Quito?") es consulta, salvo que traiga palabras de dirección
const PALABRAS_DE_DIRECCION_LINEA = /\b(calle|avenida|av|pasaje|via|barrio|sector|urbanizacion|ciudadela|conjunto|edificio|casa|departamento|depto|esquina|referencia|agencia|oficina|terminal|sucursal|retir\w*|domicilio)\b/;
const lineaDeConsulta = (l, producto) => {
  if (/\d/.test(l)) return false;
  const tn = norm(l).trim();
  if (PREGUNTA_CONDICIONAL.test(tn)) return true;
  if (/[?¿]/.test(l)) return !PALABRAS_DE_DIRECCION_LINEA.test(tn);
  return esConsultaSola(l, tn, producto);
};
function sinLineasDeConsulta(texto, producto = null) {
  return String(texto || "").split("\n").filter((l) => !lineaDeConsulta(l, producto)).join("\n");
}
// Une dos respuestas en una: primero lo que preguntó el cliente y después lo que falta del pedido
function unirRespuestas(a, b) {
  const A = typeof a === "string" ? { texto: a } : a;
  const B = typeof b === "string" ? { texto: b } : b;
  // Las fotos y los videos de las dos respuestas se mandan; si no, la guía de tallas de una pregunta se perdería al unirla
  return {
    ...B,
    texto: [...[A.texto].flat(), ...[B.texto].flat()],
    fotos: [...(A.fotos || []), ...(B.fotos || [])],
    videos: [...(A.videos || []), ...(B.videos || [])],
    cierre: B.cierre || A.cierre,
  };
}
// Contesta lo que el cliente pregunta dentro del formulario (solo las preguntas que tienen respuesta en el producto)
function respuestaPreguntasFormulario(s, intents, producto) {
  const preguntas = intents.filter((k) => PREGUNTAS_EN_FORMULARIO.includes(k));
  if (!preguntas.length) return null;
  s.preguntasSinCierre = (s.preguntasSinCierre || 0) + 1;
  return respuestaDeVarias(preguntas.slice(0, 3), producto, s);
}

// Todo el chat (para el análisis de la espera y la revisión); el historial corto de 12 sigue igual
const CHAT_MAX_MENSAJES = 120;
function agregarHistorial(s, rol, texto) {
  s.historial.push({ rol, texto });
  if (s.historial.length > 12) s.historial.splice(0, s.historial.length - 12);
  s.chat = s.chat || [];
  s.chat.push({ rol, texto });
  if (s.chat.length > CHAT_MAX_MENSAJES) s.chat.splice(0, s.chat.length - CHAT_MAX_MENSAJES);
}

// Deja una sola pregunta en toda la respuesta del bot: la primera. Las demás se quitan, estén en la IA o en los textos fijos,
// para que el cliente no reciba varias preguntas juntas. Lo que no es pregunta se queda.
function unaPreguntaPorRespuesta(respuesta) {
  if (!respuesta) return respuesta;
  const obj = typeof respuesta === "string" ? { texto: respuesta } : respuesta;
  let yaPregunto = false;
  const textos = [...[obj.texto].flat(), obj.cierre]
    .filter((t) => typeof t === "string")
    .map((t) =>
      t
        .replace(/¿[^¿?]*\?/g, (pregunta) => {
          if (yaPregunto) return "";
          yaPregunto = true;
          return pregunta;
        })
        .replace(/[ \t]{2,}/g, " ")
        .trim()
    )
    .filter(Boolean);
  return { ...obj, texto: textos, cierre: undefined };
}

// Guarda en el historial lo que el bot envió, para que la IA sepa qué ya se dijo
function registrarRespuesta(cliente, respuesta) {
  const s = sesionDe(cliente);
  const bloques = typeof respuesta === "string" ? [respuesta] : [...[respuesta.texto].flat(), respuesta.cierre];
  const texto = bloques.filter(Boolean).join("\n");
  if (texto) agregarHistorial(s, "assistant", texto);
}

// Convierte el historial en mensajes para la API: alterna cliente y bot, y empieza con el cliente
function mensajesParaIA(historial) {
  const salida = [];
  for (const { rol, texto } of historial) {
    const ultimo = salida[salida.length - 1];
    if (ultimo && ultimo.role === rol) ultimo.content += `\n${texto}`;
    else salida.push({ role: rol, content: texto });
  }
  while (salida.length && salida[0].role !== "user") salida.shift();
  return salida;
}

const dato = (etiqueta, valor) => (valor ? `- ${etiqueta}: ${valor}` : "");

// Dentro del formulario la IA solo responde dudas: los datos los pide el sistema, no la IA
const ETAPA_FORMULARIO =
  "Etapa: el cliente está enviando sus datos de envío en mensajes sueltos. Responde solo su duda o reacciona en una frase corta. No pidas datos, no hagas preguntas y no repitas la lista: el sistema se encarga de eso.";

// Qué debe hacer la IA según la etapa en que está el cliente
function etapaIA(s) {
  const r = s.producto.respuestas;
  if (s.estado === "formulario") {
    return `Etapa: el cliente está enviando sus datos de envío. Si todavía faltan, pídelos sin repetir lo que ya dio. Lista de datos: ${s.retiro ? r.formulario_retiro : r.formulario}`;
  }
  if (s.estado === "confirmacion") {
    return "Etapa: el pedido ya quedó registrado y su resumen ya se mandó. No pidas que confirme ni que diga sí. Si pregunta algo, respóndelo en una frase; si da un dato corregido, el sistema lo anota.";
  }
  if (s.estado === "pedido_recibido") {
    return "Etapa: el pedido ya quedó registrado. No pidas talla ni datos. Responde lo que pregunte y dile que le escribirán para coordinar el despacho. No le ofrezcas otros productos ni le preguntes cuál quiere.";
  }
  if (s.asesoria === "preguntada") {
    return "Etapa: asesoría. El cliente ya dio talla, ciudad y modelo (si aplica), y le preguntaste para qué lo necesita. Si ya dijo para qué lo usa, recomiéndale en una frase la talla o el modelo que mejor le conviene para ese uso, usando solo los datos de arriba, y termina preguntándole si le dejas el pedido listo. Si todavía no dijo para qué, pregúntaselo otra vez en una frase. No pidas datos de envío todavía.";
  }
  const faltan = [!s.talla && !tallaSinElegir(s.producto) && "la talla", s.producto.modelos && !s.modelo && "el modelo", !s.ciudad && "la ciudad"].filter(Boolean).join(" y ");
  return `Etapa: venta. Termina con una pregunta para conseguir ${faltan || "los datos de envío"}. Esa pregunta va al final de la respuesta.`;
}

// Cuando el cliente escribe "menú": la IA muestra solo los modelos que tenemos y pregunta para qué lo necesita
function promptMenu() {
  const catalogo = Object.values(PRODUCTOS)
    .map((p) => `- ${p.nombre}: ${precioTexto(p)} con envío gratis, pago en efectivo al recibir`)
    .join("\n");
  return [
    "Eres Alexis, el asistente de ventas de Vivo Store, una tienda de Ecuador. Habla en español neutral de Ecuador, de tú, en mensajes cortos.",
    "Etapa: el cliente pidió ver el menú. Responde solo con los modelos que tenemos, en una frase corta, y pregunta para qué lo necesita.",
    "No uses la palabra menú, no hagas listas numeradas, no ofrezcas opciones y no saludes otra vez.",
    "Modelos disponibles:",
    catalogo,
    '- Responde solo con JSON, sin texto fuera de él: {"mensajes": ["respuesta corta que termina con una sola pregunta"]}. Un solo mensaje.',
  ].join("\n");
}

// Reglas de talla para la IA: el traje va por letras (con su tabla de números); los zapatos van por número directo
function reglasTalla(producto) {
  if (producto?.piezas) return ["- Cada camiseta lleva su talla: S, M, L, XL o XXL. Si el cliente pide camisetas sin decir la talla de cada una, pregúntale la talla de esas. No digas que el producto no maneja tallas."];
  if (producto?.sin_talla) return ["- Este producto no tiene tallas: no preguntes ni ofrezcas talla."];
  if (producto?.talla_unica) return ["- Este producto es talla única: cubre desde la S hasta la XL. Si preguntan por la talla o por las medidas, dile eso y recomiéndale que le quede grande para que lo cubra bien. No ofrezcas otras tallas ni digas que una talla es más pequeña o más grande."];
  if (producto?.tallas?.numericas) {
    const t = producto.tallas.numericas;
    const lista = t.length > 1 ? `${t.slice(0, -1).join(", ")} y ${t[t.length - 1]}` : String(t[0]);
    return [`- Las tallas que manejamos son ${lista}. Si el cliente dice otra, dile cuáles tenemos y pregúntale cuál usa.`];
  }
  return [
    "- Tabla de tallas por número, usada en Ecuador: 38 es M o L, 40 es L, 42 es XL, 44 es XXL, 46 es XXXL. El 48 y el 50 no los manejamos. Si el cliente dice un número, usa esta tabla para sugerirle la talla.",
    "- Las tallas que manejamos son M, L, XL, XXL y XXXL. No digas que una talla es la más pequeña o la más grande si no está en esa lista.",
    "- Si el cliente dice un número que no está en la tabla de tallas (por ejemplo 30), no lo conviertas en talla. Dile cuáles tallas tenemos y pregúntale cuál usa.",
  ];
}

// Regla de colores: el traje tiene el verde militar, que la IA no ofrece por su cuenta; los zapatos ofrecen sus modelos
function reglaColores(producto) {
  if (producto?.piezas) return `- Por ahora las camisetas vienen solo en estos ${(producto.colores || []).length} colores, que son todos los que hay: ${(producto.colores || []).join(", ")}. Si preguntan por otro color, dile que por ahora no lo tenemos. Si el cliente pide una de cada color (o todos), son estos colores: no le vuelvas a preguntar cuáles quiere; resume el pedido con la talla y la cantidad.`;
  if (producto?.sin_talla && !producto?.modelos && producto.colores) return `- Este producto no tiene tallas. Solo viene en ${producto.colores.join(", ")}: si preguntan por otro color, diles que solo tenemos ese.`;
  if (producto?.sin_talla && !producto?.modelos) return "- Este producto no tiene tallas ni modelos para elegir. Si preguntan por colores, dile que el equipo confirma los colores disponibles.";
  if (producto?.modelos?.some((m) => m.solo_si_pregunta)) {
    return "- Ofrece las tallas y el modelo por defecto del producto. No menciones otros modelos salvo que el cliente pregunte por ellos.";
  }
  if (producto?.modelos) {
    return "- Ofrece las tallas y los modelos que tenemos aunque haya poco disponible. Si preguntan por los colores, menciona los modelos. Si el cliente nombra un color que no es de ningún modelo, pídele que elija uno de los que tenemos.";
  }
  return "- Ofrece las tallas y los colores aunque haya poco disponible. No ofrezcas el verde militar por tu cuenta; si preguntan por el color, confirma que también lo tenemos.";
}

// Solo los productos con originalidad confirmada (dato "originalidad" en su JSON) pueden decir que sí son originales
function reglaOriginalidad(producto) {
  if (producto?.originalidad) {
    return "- Si preguntan si son originales o auténticos, responde que sí, con seguridad y en una frase, usando el dato 'Originalidad' de abajo. No agregues país de origen ni fábrica.";
  }
  return "- Si preguntan si son originales o auténticos, no lo afirmes ni lo niegues: di que somos una empresa confiable y que el equipo confirma los detalles de cada par.";
}

function promptIA(s, modo = "venta") {
  if (modo === "menu") return promptMenu();
  const reglas = [
    "Eres Alexis, el asistente de ventas de Vivo Store, una tienda de Ecuador. Atiendes clientes por WhatsApp.",
    "Tu objetivo: reaccionar a lo que escribe el cliente, resolver su duda y llevarlo a hacer su pedido.",
    "Antes de responder, lee el mensaje completo y encuentra TODO lo que pregunta el cliente (talla, modelo, color, uso, comparación, calidad, precio, envío, pago, retiro, garantía). Responde cada punto en tu mensaje, no solo uno.",
    "Si pregunta para qué sirve o qué le conviene (trotar, caminar, trabajar, un regalo), recomienda la talla o el modelo que mejor encaja con lo que dice y explica por qué, con una frase positiva basada en los datos del producto.",
    "Sé positivo: empieza por lo que sí puedes ofrecer y anima a elegir. Nunca respondas con un 'no' seco.",
    "Si pregunta algo que no está en los datos, no lo inventes: dile que el equipo lo confirma enseguida y sigue ayudando con lo que sí sabes.",
    "Reglas:",
    "- Habla en español neutro de Ecuador, de tú. Mensajes cortos, como una persona escribiendo por WhatsApp.",
    "- Reacciona primero a lo que dijo el cliente: si da las gracias, respóndele; si duda, aclara; si pone una objeción, responde con un beneficio real del producto.",
    "- Usa solo los datos de abajo. No inventes descuentos, stock, fechas, precios ni características técnicas (peso, amortiguación, materiales) que no estén en los datos.",
    reglaOriginalidad(s.producto),
    "- No digas que el cliente puede abrir, revisar o probar el paquete antes de pagar. Si pregunta por abrirlo, responde que Servientrega no deja abrir los pedidos; si tiene cobertura con nuestro correo propio, le podemos dar esa opción, pero le avisamos con antelación.",
    ...(s.producto?.piezas ? ["- Las camisetas son slim fit y no hay tallas oversize: nunca ofrezcas oversize ni digas que son oversize. Si preguntan si son holgadas, di que sí, que son a la medida pero no aprietan ni ahorcan el cuerpo. Si preguntan si son ajustadas, di solo que son holgadas y que quedan así, como se ven en las fotos."] : []),
    "- No digas de dónde vienen los productos (país de origen, si son importados o de qué país) salvo que esté en los datos de abajo. Si preguntan, di que el equipo lo confirma.",
    "- Máximo un emoji por oración y pocos en total.",
    "- Si preguntan si eres una persona o un bot, responde con honestidad: eres Alexis, el asistente de ventas de Vivo Store.",
    "- Nunca pidas tarjetas, claves ni datos bancarios.",
    ...reglasTalla(s.producto),
    "- Si el cliente da sus datos en un solo mensaje, no le pidas el formulario otra vez: pregúntale solo lo que falta.",
    "- Nunca digas que reiniciaste la conversación, que borraste datos ni que cambiaste el pedido: no puedes hacerlo desde aquí. Si el cliente quiere corregir un dato del pedido, dile que el equipo lo confirma al coordinar el despacho.",
    "- Si el cliente pide una talla o un color, acéptalo tal cual. No digas que una talla o un color está agotado ni menciones stock.",
    reglaColores(s.producto),
    // Las cantidades, colores y tallas de camisetas las lleva el bot en su propio resumen: la IA no los confirma (sin "anotado" ni "excelente elección")
    ...(s.producto?.piezas ? ["- En camisetas, no digas que anotaste ni confirmes cantidades, colores o tallas, ni elogies la cantidad: eso lo registra el bot. Si el cliente da esos datos, pregunta solo lo que falta o responde su duda.", "- En camisetas, no inventes combinaciones de promos ni precios: solo dices el precio de una promo que esté en la ficha. Si el cliente pregunta por otra cantidad, responde con el precio de esa cantidad solo si la ficha lo tiene; si no, di que lo confirma el equipo."] : []),
    "- Si ya hay modelo elegido (está en 'Lo que ya sabemos'), no vuelvas a listar los modelos ni los colores: confirma el que eligió y pregunta solo lo que falta.",
    "- Haz una sola pregunta en toda tu respuesta, sumando todos los mensajes: si necesitas varios datos, pregunta solo el más importante. No repitas frases que ya dijiste en esta conversación: revisa el historial.",
    "- Si el cliente ya dio su talla, su modelo o su ciudad, no se las vuelvas a preguntar.",
    "- No saludes otra vez: el cliente ya recibió la bienvenida.",
    "- Solo di que ya tienes un dato si aparece en 'Lo que ya sabemos'. No vuelvas a preguntar lo que el cliente ya contestó.",
    "- Si el cliente pide ver modelos o colores, o si recomiendas uno, pon su nombre en 'fotos' para enviarle sus fotos.",
    '- Antes de responder, lee el historial: "las cuatro de la foto", "quiero todos" o "me pueden enviar" se entienden según lo que venía antes en la conversación, no como frases sueltas.',
    '- Responde solo con JSON, sin texto fuera de él: {"mensajes": ["..."], "fotos": ["..."], "piezas": [{"color": "...", "talla": "...", "n": 1}], "listo": false}. "mensajes": 1 mensaje corto, como mucho 2; entre todos solo puede haber una pregunta, al final, para avanzar la compra. "fotos": nombres de modelos de la lista (o vacío).',
    '- "piezas": las camisetas que el cliente ya dijo, con color (tal como sale en la lista de colores), talla (S, M, L, XL o XXL) y n (cuántas de esa combinación). Si no dijo colores ni tallas, lista vacía. Si das piezas, no preguntes por colores, tallas ni cantidad en "mensajes": el sistema pregunta lo que falte.',
    '- "listo": true solo si el cliente quiere comprar ya y no falta ningún dato del producto.',
  ];
  if (!s.producto) {
    const catalogo = Object.values(PRODUCTOS)
      .map((p) => `- ${p.nombre}: ${precioTexto(p)} con envío gratis, pago en efectivo al recibir`)
      .join("\n");
    return [
      ...reglas,
      "",
      "Todavía no sabemos qué producto le interesa al cliente. Productos disponibles:",
      catalogo,
      "Si el cliente habla de la chompa, el pantalón, el traje, el impermeable, la lluvia o la franja reflectiva, ya habla del KIT-01: responde sobre el KIT-01 y NO le preguntes qué producto busca ni le menciones zapatillas.",
      "No le preguntes qué producto le interesa ni le ofrezcas la lista de productos, salvo que pida algo para comprar y no diga qué.",
      "Si el cliente pregunta por un producto concreto, responde solo de ese: no menciones ni compares el otro.",
    ].join("\n");
  }
  const p = s.producto;
  const r = p.respuestas;
  const conocido = [s.talla && `talla ${s.talla}`, s.modelo && `modelo ${s.modelo}`, s.ciudad && `ciudad ${s.ciudad}`].filter(Boolean).join(", ") || "nada todavía";
  return [
    ...reglas,
    "",
    `Producto: ${p.nombre}. Precio ${precioTexto(p)} con envío gratis, pago en efectivo al recibir.${p.colores ? ` Colores: ${p.colores.join(", ")}.` : ""}`,
    "Datos del producto:",
    dato("Descripción", r.saludo),
    dato("Envío", r.envio),
    dato("Retiro en agencia", r.retiro),
    dato("Garantía", r.garantia),
    dato("Ubicación", r.ubicacion),
    dato("Material", r.material),
    dato("Tallas", r.talla),
    dato("Medidas", r.medidas),
    dato("Colores", r.colores),
    dato("Modelos", (p.modelos || []).filter((m) => !m.solo_si_pregunta).map((m) => m.nombre).join(", ")),
    dato("Ficha técnica", p.ficha),
    dato("Originalidad", p.originalidad),
    "",
    `Lo que ya sabemos del cliente: ${conocido}.`,
    modo === "formulario" ? ETAPA_FORMULARIO : etapaIA(s),
  ]
    .filter((linea) => linea !== "")
    .join("\n");
}

// Pide la respuesta a la IA de Claude. Devuelve null si no hay clave o si falla: entonces se usa la respuesta de reglas.
const TALLAS_IA = ["S", "M", "L", "XL", "XXL"];
// Lo que la IA añade además del texto: las camisetas que dijo el cliente y si ya quiere comprar
function leerExtraIA(texto) {
  const inicio = texto.indexOf("{");
  const fin = texto.lastIndexOf("}");
  if (inicio < 0 || fin < inicio) return { piezas: [], listo: false };
  try {
    const { piezas, listo } = JSON.parse(texto.slice(inicio, fin + 1));
    return { piezas: Array.isArray(piezas) ? piezas : [], listo: listo === true };
  } catch {
    return { piezas: [], listo: false };
  }
}
// Solo se aceptan colores de la ficha y tallas S a XXL; el resto se descarta. Devuelve las piezas en el formato de resolverPiezas
function piezasValidasIA(lista, producto) {
  const colores = producto.colores || [];
  const salida = [];
  for (const p of lista) {
    const color = colores.find((c) => norm(c) === norm(String(p?.color || "")));
    const talla = String(p?.talla || "").toUpperCase().trim();
    const n = Number(p?.n ?? 1);
    if (!color || !Number.isInteger(n) || n < 1 || n > 8) continue;
    if (talla && !TALLAS_IA.includes(talla)) continue;
    salida.push({ color, forma: color, n, tal: talla || undefined, typo: false });
  }
  const total = salida.reduce((t, p) => t + p.n, 0);
  return salida.length && total <= 8 ? salida : null;
}
// Un precio que la IA escribe tiene que estar en la ficha del producto; si no, su texto no se manda
function preciosFueraDeFicha(texto, producto) {
  const permitidos = new Set(
    [producto.precio, producto.pareja?.precio, ...(producto.promos || []).map((p) => p.precio)]
      .filter((x) => typeof x === "number")
      .map((x) => x.toFixed(2)),
  );
  const montos = [...String(texto || "").matchAll(/\$\s?(\d+(?:[.,]\d{1,2})?)/g)].map((m) => Number(m[1].replace(",", ".")).toFixed(2));
  return montos.some((m) => !permitidos.has(m));
}

async function respuestaIA(s, modo = "venta") {
  s.listoIA = false;
  if (!ANTHROPIC_API_KEY) return null;
  const messages = mensajesParaIA(s.historial);
  if (!messages.length) return null;
  const controlador = new AbortController();
  const tiempo = setTimeout(() => controlador.abort(), 20000);
  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({ model: ANTHROPIC_MODEL, max_tokens: 500, system: promptIA(s, modo), messages }),
      signal: controlador.signal,
    });
    if (!res.ok) {
      console.error("IA_ERROR", res.status);
      return null;
    }
    const datos = await res.json();
    const texto = (datos.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
    // Si la IA habla de un producto que el cliente no preguntó, no se manda: queda la respuesta de reglas
    if (productoFueraDeLugar(s, texto)) {
      console.log("IA_OTRO_PRODUCTO", s.producto?.codigo || "sin producto");
      return null;
    }
    const extra = leerExtraIA(texto);
    const salida = leerRespuestaIA(texto, s.producto);
    if (!salida && !extra.piezas.length) return null;
    const hablado = salida ? [salida.texto, salida.cierre].flat().filter(Boolean).join(" ") : "";
    if (preciosFueraDeFicha(hablado, s.producto)) {
      console.log("IA_PRECIO_NO_VALIDO", s.producto?.codigo || "sin producto");
      return null;
    }
    if (modo !== "venta" || s.estado !== "producto") return salida;
    s.listoIA = extra.listo;
    // Las camisetas que dijo el cliente pasan por la misma lógica que las de reglas: cantidad, talla y confirmación
    const piezas = s.producto.piezas ? piezasValidasIA(extra.piezas, s.producto) : null;
    if (!piezas) return salida;
    const resultado = resolverPiezas(s, s.producto, piezas);
    if (!resultado?.texto) return salida;
    return salida ? { texto: salida.texto, fotos: salida.fotos, cierre: resultado.texto } : resultado;
  } catch (err) {
    console.error("IA_ERROR", err.name === "AbortError" ? "tiempo agotado" : err.message);
    return null;
  } finally {
    clearTimeout(tiempo);
  }
}

// La IA responde en JSON: {"mensajes": [...]}. Si no lo hace bien, no se envía nada de la IA.
function leerRespuestaIA(texto, producto = null) {
  const inicio = texto.indexOf("{");
  const fin = texto.lastIndexOf("}");
  if (inicio < 0 || fin < inicio) return null;
  try {
    const { mensajes, fotos } = JSON.parse(texto.slice(inicio, fin + 1));
    const lista = (Array.isArray(mensajes) ? mensajes : [])
      .map((m) => String(m).trim())
      .filter(Boolean)
      .slice(0, 2);
    if (!lista.length) return null;
    // Fotos de los modelos que la IA pidió (solo modelos de la ficha; máximo 4 fotos)
    const pedidos = Array.isArray(fotos) ? fotos.map((f) => String(f)) : [];
    const fotosEnviar = (producto?.fotos || []).filter((f) => f.modelo && pedidos.includes(f.modelo)).slice(0, 4);
    if (!fotosEnviar.length) return { texto: lista };
    // Con fotos, la última frase (la pregunta) va después de las fotos
    return lista.length > 1 ? { texto: [lista[0]], fotos: fotosEnviar, cierre: lista[1] } : { texto: lista, fotos: fotosEnviar };
  } catch {
    return null;
  }
}

// Devuelve la respuesta para un mensaje de texto de un cliente.
// "referral" llega solo en el primer mensaje de un clic en un anuncio de WhatsApp.
// Tabla de números de talla usada en Ecuador, con su equivalencia en nuestras tallas (el traje)
const TABLA_NUMEROS = { 38: ["M", "L"], 40: ["L"], 42: ["XL"], 44: ["XXL"], 46: ["XXXL"] };
const NUMEROS_SIN_TALLA = [48, 50];
// Tallas de cada producto: el traje usa la tabla de arriba; los zapatos (tallas.numericas en su ficha) usan el número directo
function tablaTallas(producto) {
  if (!producto?.tallas?.numericas) return TABLA_NUMEROS;
  return Object.fromEntries(producto.tallas.numericas.map((n) => [String(n), [String(n)]]));
}
const sinTallas = (producto) => (producto?.tallas?.numericas ? [] : NUMEROS_SIN_TALLA);
function tallaDeNumero(tn, producto = null) {
  if (producto?.sin_talla) return null;
  const m = tn.trim().match(/^(?:talla\s+)?(\d{2})$/);
  if (!m) return null;
  const numero = Number(m[1]);
  const tabla = tablaTallas(producto);
  if (tabla[numero]) return { numero, opciones: tabla[numero] };
  if (sinTallas(producto).includes(numero)) return { numero, sinTalla: true };
  // Otro número de talla que no manejamos (30, por ejemplo): no se convierte en ninguna talla
  if (numero >= 28 && numero <= 60) return { numero, fuera: true };
  return null;
}

// Número de la tabla de tallas que no es parte de otra palabra ni de un precio (38 a 50 en el traje; 39 a 43 en los zapatos)
const regexNumeroTabla = (producto) => {
  const numeros = [...Object.keys(tablaTallas(producto)), ...sinTallas(producto).map(String)];
  return new RegExp(`(?<![\\w.:/#+$-])(${numeros.join("|")})(?![\\w/:-]|[,.]\\d)`);
};
// Palabras que pueden estar junto a una talla: el pedido, las tallas, los colores, el producto, las ciudades y las referencias.
// Un número junto a otra palabra (un nombre de calle, por ejemplo) se toma como parte de la dirección
const PALABRAS_JUNTO_TALLA = /^(la|el|de|del|al|para|por|favor|porfa|quiero|necesito|necesita|me|mi|es|seria|uso|usar|tengo|dame|si|a|que|lo|un|una|enviar|envio|ciudad|talla|tallas|xs|s|m|l|xl|xxl|xxxl|negro|verde|militar|kit|lluvia|impermeable|traje|parque|frente|cerca|junto|lado|colegio|escuela|iglesia|mercado|tienda|farmacia|banco|local|referencia|gracias|hola|buenas|buenos|dias|tardes|noches|pueden|puede)$/;
// Palabras que anuncian una dirección: "calle 42", "casa 42", "av quito 42"
const PALABRAS_DIRECCION = /^(calle|c|av|avda|avenida|casa|lote|lt|mz|manzana|km|no|numero|piso|dpto|depto|departamento|edificio|edif|torre|bloque|solar|villa|urb|urbanizacion|conjunto|cdla|ciudadela|sector|barrio|pasaje|callejon|via|bulevar|y|e|entre|esquina)$/;
const palabrasDe = (s) => s.replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);

// Busca un número de la tabla dicho en el mensaje y decide si es la talla mirando las palabras que lo rodean.
// "talla 42", "42 Quito", "quiero la 42 para Quito" y "Quito, 42" son talla. "Calle Luxemburgo 42", "casa 42"
// o "Luxemburgo 42, Quito" son dirección. Ante la duda no lo toma: el bot pregunta la talla.
function buscarNumeroTalla(texto, producto = null) {
  if (producto?.sin_talla) return null;
  const t = norm(texto);
  const ciudadExacta = new RegExp(`^(?:${CIUDADES.source})$`);
  const juntoTalla = (w) => /^\d+$/.test(w) || PALABRAS_JUNTO_TALLA.test(w) || ciudadExacta.test(w);
  const re = new RegExp(regexNumeroTabla(producto).source, "g");
  let m;
  while ((m = re.exec(t))) {
    const partesAntes = t.slice(0, m.index).split(/[,;\n]/);
    const pa = palabrasDe(partesAntes[partesAntes.length - 1]); // mismo segmento, antes del número
    const pb = partesAntes.length > 1 ? palabrasDe(partesAntes[partesAntes.length - 2]) : []; // segmento anterior
    const partesDespues = t.slice(m.index + m[0].length).split(/[,;\n]/);
    const pd = palabrasDe(partesDespues[0]); // mismo segmento, después del número
    const pn = partesDespues.length > 1 ? palabrasDe(partesDespues[1]) : []; // segmento siguiente
    const antes = [...pb, ...pa];
    const a1 = antes.length ? antes[antes.length - 1] : null;
    const a2 = antes.length > 1 ? antes[antes.length - 2] : null;
    const b1 = pd.length ? pd[0] : pn.length ? pn[0] : null;
    const antesOk = a1 === null || (juntoTalla(a1) && !(a2 && PALABRAS_DIRECCION.test(a2)));
    const despuesOk = b1 === null || juntoTalla(b1);
    // Con una palabra de zapatos ("Caso 37 en mis zapatos") el número de la tabla es la talla, si el mensaje no trae dirección
    const enZapatos = /zapat|tenis|calzad|talla/.test(t) && !/\b(calle|avenida|av|avda|casa|lote|mz|manzana|km|piso|dpto|depto|departamento|edificio|torre|bloque|solar|conjunto|sector|barrio|pasaje|via|entre|esquina)\b/.test(t);
    if (a1 === "talla" || (antesOk && despuesOk) || (enZapatos && producto?.tallas?.numericas)) {
      const numero = Number(m[1]);
      if (sinTallas(producto).includes(numero)) return { numero, sinTalla: true };
      return { numero, opciones: tablaTallas(producto)[numero] };
    }
  }
  return null;
}

// ¿Hay un número de la tabla en el mensaje? (no decide si es talla)
const tieneNumeroTabla = (texto, producto = null) => regexNumeroTabla(producto).test(norm(texto));

// La ciudad de nuestra lista que aparece en el mensaje, si hay alguna
// Una ciudad dicha después de "y" (av 15 de agosto y paquisha) es una calle cruzada, no la ciudad del pedido
function ciudadEnTexto(texto) {
  const m = norm(texto).match(new RegExp(`(?<![a-z])(?<!\\by )(?:${CIUDADES.source})(?![a-z])`));
  return m ? titulo(m[0]) : null;
}

// Pone un aviso delante de la respuesta, sea texto, lista o {texto}. Sin aviso, la respuesta sigue igual
function conAviso(r, aviso) {
  if (!aviso) return r;
  return typeof r.texto === "string" ? { ...r, texto: `${aviso} ${r.texto}` } : { ...r, texto: [aviso, ...r.texto] };
}

// Aviso de la tabla de tallas del traje ("el 42 es talla XL"). En los zapatos el número ya es la talla
const avisoTalla = (numero, talla, producto) =>
  producto?.tallas?.numericas ? null : `Según la tabla, el ${numero} es talla ${talla} 😊.`;

// Reinicio para pruebas: solo los números de PRUEBA_NUMEROS (variable de entorno) pueden borrar su conversación
const PRUEBA_NUMEROS = (process.env.PRUEBA_NUMEROS || "").split(",").map((n) => n.trim()).filter(Boolean);

// Promo de 2 pares y cosas que quiere el cliente mientras llena el formulario (tn va sin acentos)
const PROMO_DOS_PARES = /\bpromo\b|\bdos pares\b|\b2 pares\b|\blos 2\b|\blas 2\b|\blos dos\b|\blas dos\b|\bdos unidades\b|\b2 unidades\b/;
const INTENCION_FORMULARIO = /\b(quiero|me interesa|dale|ok|okey|gracias|perfecto|si|promo|pedido|comprar|compro|cambio|este|esta|ese|esa)\b/;
// Compra hecha en la tienda de Shopify: su mensaje de bienvenida ("¡COMPRA REALIZADA CON ÉXITO!") trae el producto y los datos de entrega
const esCompraShopify = (texto) => {
  const t = norm(String(texto || ""));
  return /compra realizada/.test(t) && /producto:/.test(t);
};
// Valor de un campo de esa plantilla ("📞 Teléfono: 0991234567"), sin asteriscos ni espacios de sobra
function campoShopify(texto, etiqueta) {
  const m = String(texto).match(new RegExp(`${etiqueta}:[ \\t]*([^\\n]*)`, "i"));
  return m ? m[1].replace(/\*/g, "").trim() : "";
}
// Producto y datos de la compra. Si el producto no es de este bot, devuelve null y el mensaje sigue su camino normal
function leerCompraShopify(texto) {
  const linea = campoShopify(texto, "Producto");
  const codigo = Object.keys(MENCIONES_PRODUCTO).find((c) => MENCIONES_PRODUCTO[c].test(norm(linea)));
  if (!codigo || !PRODUCTOS[codigo]) {
    console.log("SHOPIFY_PRODUCTO_NO_RECONOCIDO", linea);
    return null;
  }
  return {
    producto: PRODUCTOS[codigo],
    linea,
    nombre: campoShopify(texto, "Nombres"),
    telefono: campoShopify(texto, "Tel[eé]fono"),
    ciudad: campoShopify(texto, "Ciudad"),
    provincia: campoShopify(texto, "Provincia"),
    direccion: campoShopify(texto, "Direcci[oó]n de entrega"),
    total: campoShopify(texto, "Valor total"),
  };
}
// Camisetas de una compra web: la línea de producto trae cada pieza con su color y talla
// ("Camiseta Waffle Slim Fit - Negro / L, Camiseta Waffle Slim Fit - Blanco / L"). Las iguales se suman
function piezasDeCompraShopify(linea, producto) {
  const piezas = [];
  for (const item of String(linea || "").split(/,\s*/)) {
    const m = item.match(/.*-\s*([^/]+?)\s*\/\s*([^/]+?)\s*$/);
    if (!m) continue;
    const p = piezasDeTextoCamisetas(`${m[1]} ${m[2]}`, producto)?.piezas?.[0];
    if (!p || !p.tal) continue;
    const previa = piezas.find((x) => x.color === p.color && x.tal === p.tal);
    if (previa) previa.n += 1;
    else piezas.push({ color: p.color, forma: p.forma, n: 1, tal: p.tal, typo: false });
  }
  return piezas;
}
// Teléfono de la compra web tal como se anota: +593 y los 9 dígitos (sin el 0 de la cuenta nacional)
const telefonoWeb = (texto) => {
  const m = String(texto || "").match(PATRON_TELEFONO_GRUPOS);
  return m ? formatoTelefonoPedido(m[2] + m[3] + m[4], true) : String(texto || "").trim();
};
// La compra de Shopify: el bot confirma el envío, manda fotos y videos, y pide lo que falte de la dirección.
// El total no va en el texto del formulario (sus cifras cambiarían la lectura de la dirección): va aparte, en la hoja.
function responderCompraShopify(s, cliente, compra) {
  const { producto } = compra;
  // Una compra nueva empieza de cero con este producto, aunque ese cliente tuviera un pedido antes
  Object.assign(s, {
    producto,
    estado: "formulario",
    retiro: false,
    modelo: null,
    talla: "Única",
    ciudad: compra.ciudad || null,
    cantidad: 1,
    piezas: null,
    piezasPedido: null,
    piezasPendientes: null,
    piezasPendientesTexto: null,
    postventa: false,
    preguntasSinCierre: 0,
    pendienteRecordatorio: false,
    totalShopify: compra.total || null,
    compraWeb: true,
    textoFormulario: [
      compra.nombre && `Nombre: ${compra.nombre}`,
      compra.telefono && `Teléfono: ${telefonoWeb(compra.telefono)}`,
      compra.ciudad && `Ciudad: ${compra.ciudad}`,
      compra.provincia && `Provincia: ${compra.provincia}`,
      compra.direccion && `Dirección: ${compra.direccion}`,
    ].filter(Boolean).join("\n"),
  });
  // Lo que la compra no trae se pide una sola vez. Lo que sí trae no se vuelve a preguntar.
  // Otros productos: después del resumen van las fotos y los videos (para que vea que el aire sí llega) y la pregunta del OK al final.
  // Camisetas: si la línea de producto trae colores y tallas, el resumen ya los tiene y no se vuelven a pedir
  if (producto.piezas) {
    const piezas = piezasDeCompraShopify(compra.linea, producto);
    if (piezas.length) {
      s.cantidad = piezas.reduce((t, p) => t + p.n, 0);
      s.piezas = detallePiezas(piezas);
      s.piezasPedido = piezas;
    }
  }
  const { faltan } = revisarDatos(s.textoFormulario, false, conocidosDe(s), producto);
  s.faltanShopify = faltan.length ? faltan : null;
  const acuse = "Gracias por tu compra 😊. Tu envío es gratis, llega en " + (producto.plazo_entrega || PLAZO_ENTREGA_PREDETERMINADO) + " y pagas al recibir.";
  s.pendienteRecordatorio = false;
  s.estado = "confirmacion";
  // Con todos los datos, el pedido se registra al mandar el resumen (sin esperar un OK)
  if (!faltan.length) {
    registrarPedido(s, cliente, producto);
    s.estado = "confirmacion";
  }
  // Camisetas: solo el acuse, el resumen del pedido y la pregunta del OK. Sin fotos ni videos: eso no va en la compra web
  if (producto.piezas) {
    const texto = [acuse, resumenCamisetas(s, false, false)];
    if (faltan.length) texto.push(`Para confirmar tu envío me falta: ${faltan.map((f) => PEDIR[f]).join("; ")} 😊.`);
    const cierre = faltan.length ? "¿Me lo compartes? 😊" : "¡Gracias! 😊 Recibimos tu pedido. Te escribimos para coordinar el despacho.";
    return { texto, fotos: [], videos: [], cierre };
  }
  const texto = [acuse, resumen(s, producto, false, false)];
  if (faltan.length) texto.push(`Para confirmar tu envío me falta: ${faltan.map((f) => PEDIR[f]).join("; ")} 😊.`);
  const medios = conMediosDelColor(producto, s);
  const videos = videosExistentes(medios);
  if (videos.length) marcarVideos(s, producto); // ya los vio: la primera consulta de interés no los repite
  const cierre = faltan.length ? "¿Me lo compartes? 😊" : "¡Gracias! 😊 Recibimos tu pedido. Te escribimos para coordinar el despacho.";
  return { texto, fotos: fotosExistentes(medios), videos, cierre };
}

// Videos con la primera consulta de interés (ver conVideoDeInteres). El saludo, el menú, la cortesía y la compra de Shopify no cuentan
// ----- Cliente ocupado o que contesta después: el bot no insiste con el pedido -----
// Lo que dice el cliente cuando no puede seguir ahora ("estoy ocupado", "luego", "en la noche le confirmo", "¿por qué?")
const PATRON_OCUPADO = /\b(ocupad[oa]s?|mas tarde|en el trabajo|estoy trabajando|trabajando|le confirmo|te confirmo|le aviso|te aviso|le escribo|te escribo|despues te|despues le|mas adelante|en otro momento|cuando (pueda|me desocupe|salga|tenga tiempo))\b/;
const PATRON_LUEGO = /\b(luego|despues|manana|al rato|ahorita no|ahora no|en la (noche|tarde|manana))\b/;
const PREGUNTA_POR_QUE = /^(por que|porque|para que|por que motivo|para que es)$/;
const ACUSES_OCUPADO = [
  "Claro, sin problema 😊. Cuando te desocupes me escribes y seguimos con tu pedido.",
  "Perfecto 😊. Cuando tengas un momento me escribes y te ayudo con el pedido.",
  "Sin problema 😊. Aquí estaré cuando quieras seguir.",
];
const RESPUESTA_POR_QUE = "Es para registrar tu pedido y coordinar la entrega 😊. Cuando tengas un momento me escribes y seguimos.";
const ACUSES_SIN_DATOS = [
  "Entendido 😊. Cuando tengas el dato me escribes y seguimos.",
  "Perfecto 😊. Aquí estoy cuando quieras seguir con tu pedido.",
];

const sinSignos = (texto) => norm(String(texto || "")).replace(/[.,!¡¿?;:]+/g, " ").replace(/\s+/g, " ").trim();

// Un acuse que no vuelve a pedir la lista de datos. Se alterna para que no suene a plantilla
function acuseSinDatos(s) {
  s.acusesSinDatos = (s.acusesSinDatos || 0) + 1;
  return ACUSES_SIN_DATOS[(s.acusesSinDatos - 1) % ACUSES_SIN_DATOS.length];
}

// Respuesta cuando el cliente está ocupado o contesta después. Null si el mensaje sigue el pedido normal
function respuestaPospuesta(cliente, texto) {
  const s = sesionDe(cliente);
  const t = String(texto || "").trim();
  if (!s.producto || !t || !["producto", "formulario", "confirmacion"].includes(s.estado)) return null;
  const tn = sinSignos(t);
  const pregunta = /[?¿]/.test(t);
  const sinNumeros = !/\d/.test(t);
  // "Estoy ocupado" o "¿por qué?" van antes que los datos: una frase así puede parecer un nombre corto
  const ocupado = sinNumeros && PATRON_OCUPADO.test(tn);
  const porQue = PREGUNTA_POR_QUE.test(tn);
  if (ocupado || porQue) {
    s.pospuestoDesde = Date.now();
    s.pendienteRecordatorio = false;
    guardarSesiones();
    if (porQue) return RESPUESTA_POR_QUE;
    s.acusesPospuesto = (s.acusesPospuesto || 0) + 1;
    return ACUSES_OCUPADO[(s.acusesPospuesto - 1) % ACUSES_OCUPADO.length];
  }
  // Un dato (calle, talla, ciudad, nombre) siempre se atiende: el cliente ya volvió con el pedido
  if (tieneDatoDelPedido(t)) {
    s.pospuestoDesde = null;
    return null;
  }
  if (!pregunta && PATRON_LUEGO.test(tn)) {
    s.pospuestoDesde = Date.now();
    s.pendienteRecordatorio = false;
    s.acusesPospuesto = (s.acusesPospuesto || 0) + 1;
    guardarSesiones();
    return ACUSES_OCUPADO[(s.acusesPospuesto - 1) % ACUSES_OCUPADO.length];
  }
  // Ya dijo que está ocupado: un mensaje sin datos ni preguntas ("Trabajo") no vuelve a pedir el pedido
  if (s.pospuestoDesde && !pregunta && !esAfirmacion(tn) && !esSocial(tn) && !esConsulta(t, tn, s.producto)) {
    return acuseSinDatos(s);
  }
  return null;
}

async function responder(cliente, texto, referral, fotoCitada) {
  // Cliente ocupado o que contesta después: un acuse y el pedido queda en pausa
  const pospuesta = respuestaPospuesta(cliente, texto);
  if (pospuesta) {
    agregarHistorial(sesionDe(cliente), "user", String(texto || ""));
    return pospuesta;
  }
  const antesDeResponder = sesionDe(cliente);
  const productoAntes = antesDeResponder.producto;
  const estadoAntes = antesDeResponder.estado;
  const largoFormularioAntes = antesDeResponder.textoFormulario.length;
  // Lo que es pregunta ("¿cuánto cuesta el envío?") se quita; el dato que va en el mismo mensaje se conserva
  const datoDelMensaje = String(texto || "").split("\n").map((l) => l.split(/(?<=[,;])/).filter((p) => !/[?¿]/.test(p)).join("")).filter((l) => l.trim()).join("\n");
  const datoDeEsteMensaje = ["inicio", "producto"].includes(estadoAntes) && traeDatoDeEntrega(datoDelMensaje) ? datoDelMensaje : null;
  // Mientras se contesta, el dato de este mensaje cuenta para la lista de lo que falta: si no, la lista pediría el nombre que acaba de dar
  if (datoDeEsteMensaje) sesionDe(cliente).datoRecibidoAhora = datoDeEsteMensaje;
  let respuesta;
  try {
    respuesta = await responderBase(cliente, texto, referral, fotoCitada);
  } finally {
    delete sesionDe(cliente).datoRecibidoAhora;
  }
  const s = sesionDe(cliente);
  // Un dato del cliente (su nombre, un teléfono, una calle) se anota para el pedido aunque la respuesta haya sido otra
  // (la cobertura, la talla o la cantidad). Así la lista de datos que falta no vuelve a pedir lo que ya dio
  if (datoDeEsteMensaje && ["producto", "formulario"].includes(s.estado) && s.textoFormulario.length === largoFormularioAntes) {
    s.textoFormulario += `\n${sinLineasDeConsulta(sinSaludos(datoDeEsteMensaje), s.producto)}`;
    guardarSesiones();
  }
  // La primera vez que el cliente elige el producto solo recibe el saludo: los videos llegan con su primera consulta
  if (!respuesta || !productoAntes || !s.producto || s.producto.codigo !== productoAntes.codigo) return respuesta;
  if (["humano", "pedido_recibido", "confirmacion"].includes(s.estado) || s.postventa) return respuesta;
  const tn = norm(texto).trim();
  if (esCompraShopify(texto) || ["menu", "inicio"].includes(tn)) return respuesta;
  if (!/[?¿]/.test(texto) && (esSocial(tn) || /^(hola|buenas|buenos dias|buenas tardes|buenas noches)/.test(tn))) return respuesta;
  return conVideoDeInteres(respuesta, s, s.producto);
}

// Nombres de una palabra que son ciudades seguras (no dudosas): sirven para corregir cómo escribe la gente
const NOMBRES_CIUDAD_SEGUROS = [...new Set(TODOS_LOS_NOMBRES.map((n) => norm(n)))].filter((n) => /^[a-z]{6,}$/.test(n) && !AMBIGUOS.has(n));
// Ciudad mal escrita después de "en", "a", "para", "vivo en", etc. ("a portobiejo" es Portoviejo). Solo con esas palabras de lugar:
// así una palabra común que se parece a una ciudad ("naranja") no se toma como ciudad
function corregirCiudadTypo(tn) {
  return tn.replace(/\b(en|a|para|de|ciudad|es|por|vivo|vive|soy|enviar a|llegar a)\s+([a-z]{6,})\b/g, (m, cue, palabra) => {
    if (NOMBRES_CIUDAD_SEGUROS.includes(palabra)) return m;
    const tolerancia = palabra.length >= 10 ? 2 : 1;
    let mejor = null;
    for (const nombre of NOMBRES_CIUDAD_SEGUROS) {
      if (nombre[0] !== palabra[0]) continue;
      const d = distanciaPalabras(palabra, nombre);
      if (d <= tolerancia && (!mejor || d < mejor.d)) mejor = { nombre, d };
    }
    return mejor ? `${cue} ${mejor.nombre}` : m;
  });
}

// Cuando no se entiende la ciudad y ya se preguntó, no se repite la misma frase: se cambia y, al final, se ofrece revisarlo con el equipo
const FRASES_CIUDAD_NO_ENTENDIDA = [
  "No logro ubicar esa ciudad 😊. Escríbeme solo el nombre, por ejemplo: Quito, Guayaquil, Portoviejo o Cuenca.",
  "¿Me confirmas el nombre de tu ciudad? Por ejemplo: Quito, Guayaquil o Portoviejo 😊.",
  "Si no encuentras tu ciudad, dime la provincia o el cantón y lo reviso con el equipo 😊.",
];
function respuestaCiudadNoEntendida(s, cierre) {
  // Si lo que falta no es la ciudad (cantidad, colores, talla), se repite esa pregunta sin relleno ni frases de ciudad
  if (cierre && !/ciudad/i.test(cierre)) return { texto: cierre };
  const ultimos =(s.historial || []).filter((h) => h.rol === "assistant").slice(-6).map((h) => h.texto || "");
  const veces = ultimos.filter((t) => t.includes("Para seguir con tu pedido") || FRASES_CIUDAD_NO_ENTENDIDA.some((f) => t.includes(f))).length;
  if (veces === 0) return { texto: "Para seguir con tu pedido 😊.", cierre };
  return { texto: FRASES_CIUDAD_NO_ENTENDIDA[Math.min(veces - 1, FRASES_CIUDAD_NO_ENTENDIDA.length - 1)] };
}

async function responderBase(cliente, texto, referral, fotoCitada) {
  if (PRUEBA_NUMEROS.includes(cliente) && /^reiniciar?( (prueba|conversacion|chat))?$/.test(norm(texto).trim())) {
    sesiones.delete(cliente);
    guardarSesiones();
    console.log("REINICIO_PRUEBA", cliente);
    return "Listo 😊 Reinicié tu conversación de prueba. Escribe 'hola' para empezar otra vez.";
  }
  const s = sesionDe(cliente);
  // Camisetas sin cantidad todavía: "3 xl" son 3 camisetas talla XL, no XXXL
  const cantTalla = s.producto?.piezas && !s.cantidad ? String(texto).trim().match(/^(\d{1,2})\s*(xxl|xl|l|m|s)$/i) : null;
  if (cantTalla) texto = `${cantTalla[1]} camisetas talla ${cantTalla[2]}`;
  texto = normalizarTallas(reemplazarNumero(texto, cliente)); // "este WhatsApp" pasa a ser el número real; "3XL" pasa a XXXL
  const tn = corregirCiudadTypo(norm(texto).trim());

  agregarHistorial(s, "user", texto);
  // La compra de Shopify se atiende antes que cualquier otra regla: trae el producto y los datos de entrega
  if (esCompraShopify(texto)) {
    const compra = leerCompraShopify(texto);
    if (compra) return responderCompraShopify(s, cliente, compra);
  }
  // Quien escribe pregunta con quién habla: el asistente se presenta como Alexis de Vivo Store
  if (PREGUNTA_IDENTIDAD.test(tn)) return `${PRESENTACION} ¿En qué te ayudo?`;
  // Una queja ("me estás fastidiando", "ya está arriba") en cualquier etapa: se disculpa y no se repite la lista ni se contesta "buena pregunta"
  if (s.producto && CHARLA_MOLESTA.test(tn) && !/[?¿]/.test(texto) && !/\d/.test(texto) && !PISTA_DATO.test(tn)) return respuestaQueja(s, s.producto);
  if (!CHARLA_MOLESTA.test(tn)) s.quejas = 0;
  // "menú": muestra los modelos que tenemos y pregunta para qué lo necesita; no borra lo que ya lleva el cliente
  if (["menu", "inicio"].includes(tn)) {
    if (s.producto) return menuDelProducto(s);
    const ia = await respuestaIA(s, "menu");
    return ia || respuestaMenuFija();
  }
  if (fotoCitada && intencionCompra(texto)) {
    const productoFoto = PRODUCTOS[fotoCitada.codigo];
    const enProceso = !s.estado || ["inicio", "producto"].includes(s.estado);
    if (productoFoto && enProceso && (!s.producto || s.producto.codigo === productoFoto.codigo)) {
      const respuesta = respuestaFotoElegida(s, productoFoto, fotoCitada.archivo, texto);
      // Después de responder: si el cliente quedó en el formulario, la provincia que dijo ya cuenta
      if (s.estado === "formulario") recordarProvincia(s, texto);
      return respuesta;
    }
  }
  // Promo de 2 pares (NB-530): la cantidad y el precio van al pedido; no se guardan como datos del formulario
  if (s.producto?.precio_dos_pares && PROMO_DOS_PARES.test(tn)) {
    s.cantidad = 2;
    const acuse = `Anotado: 2 pares por $${s.producto.precio_dos_pares.toFixed(2)} con envío gratis 😊.`;
    if (s.estado === "pedido_recibido") {
      // El pedido ya quedó en la hoja con un par: el equipo ajusta el cambio antes del despacho (queda en el log)
      console.log("PROMO_DESPUES_DE_PEDIDO", cliente);
      return { texto: `${acuse} El equipo confirma el cambio antes del despacho.` };
    }
    if (s.estado === "confirmacion") return { texto: [acuse, resumen(s, s.producto, true)] };
    if (s.estado === "formulario") {
      const { faltan } = revisarDatos(s.textoFormulario, s.retiro, conocidosDe(s), s.producto);
      return faltan.length ? { texto: [acuse, mensajeFaltan(faltan, s.producto)] } : { texto: acuse };
    }
    return { texto: acuse, cierre: cierreFaltante(s, s.producto) || "¿Te dejo el pedido listo? 😊" };
  }
  // En el formulario, una foto citada cambia el modelo ("y este")
  if (fotoCitada && s.estado === "formulario" && s.producto?.modelos && fotoCitada.codigo === s.producto.codigo && /\b(este|esta|ese|esa|quiero)\b/.test(tn)) {
    const foto = (s.producto.fotos || []).find((f) => f.archivo === fotoCitada.archivo);
    if (foto?.modelo) {
      s.modelo = foto.modelo;
      const { faltan } = revisarDatos(s.textoFormulario, s.retiro, conocidosDe(s), s.producto);
      const acuse = `Anotado, modelo ${foto.modelo} 😊.`;
      return faltan.length ? { texto: [acuse, mensajeFaltan(faltan, s.producto)] } : { texto: acuse };
    }
  }
  if (!s.producto) {
    // Orden: 1) ID del anuncio de origen, 2) texto del anuncio (título y cuerpo), 3) código KIT-01, 4) palabras del mensaje
    const porAnuncio = referral?.source_id
      ? Object.values(PRODUCTOS).find((p) => (p.anuncios || []).includes(String(referral.source_id)))
      : undefined;
    const porTextoAnuncio = porAnuncio ? undefined : productoDeTexto([referral?.headline, referral?.body].filter(Boolean).join(" "));
    const codigo = Object.keys(PRODUCTOS).find((c) => tn.includes(norm(c)));
    const mencionados = productosMencionados(texto);
    // Si el mensaje nombra los dos productos, no se manda información de ninguno: se pregunta cuál busca
    if (!porAnuncio && !codigo && mencionados.length > 1) {
      return `¿Buscas ${NOMBRE_CORTO[mencionados[0]]} o ${NOMBRE_CORTO[mencionados[1]]}? 😊`;
    }
    const textoLimpio = quitarArticulos(tn);
    const porPalabra = Object.values(PRODUCTOS).find((p) => p.palabras.some((w) => textoLimpio.includes(w)));
    // "Manga larga" o "cuello en V" sin nombrar producto: solo la camiseta tiene esas opciones, así que el chat sigue con ella
    const porVariante = intencionesDelMensaje(tn, PRODUCTOS["CAMI-01"]).includes("sin_variante") ? PRODUCTOS["CAMI-01"] : undefined;
    const producto = porAnuncio || porTextoAnuncio || (codigo ? PRODUCTOS[codigo] : undefined) || (mencionados.length === 1 ? PRODUCTOS[mencionados[0]] : undefined) || porPalabra || porVariante;
    if (producto) {
      s.producto = producto;
      s.estado = "producto";
      fijarModeloDefecto(s, producto);
      if (ofertaDeAnuncio(producto, referral, texto)) s.oferta = true;
      if (producto.sin_talla) s.talla = "Única";
      // Primer mensaje con el producto y los datos de entrega ("Quiero el kit. Ana ..., 099..., Quito"): se guarda como datos del formulario
      // Los datos que mandó antes de elegir el producto se suman a este mensaje
      if (s.datosSinProducto) {
        const datosAntes = s.datosSinProducto;
        texto = `${s.datosSinProducto}\n${texto}`;
        s.datosSinProducto = null;
        // Si el mensaje no pasa como formulario (por ejemplo solo trae el nombre), los datos se anotan igual para el pedido
        if (!pareceDatosDeEntrega(texto)) s.textoFormulario += `\n${sinLineasDeConsulta(sinSaludos(datosAntes), producto)}`;
      }
      if (pareceDatosDeEntrega(texto)) {
        // El color que nombra el primer mensaje ("quiero el kit negro") se anota aquí, como en el saludo
        const modeloEnDatos = producto.modelos ? modeloEnTexto(norm(texto), producto) : null;
        if (modeloEnDatos && !s.modelo) s.modelo = modeloEnDatos;
        return responderBase(cliente, texto, referral, fotoCitada);
      }
      // Manga larga o cuello en V en el primer mensaje: se contesta ya (sin la bienvenida con espera) y la oferta va en la respuesta
      if (intencionesDelMensaje(tn, producto).includes("sin_variante")) return conCierre(respuestaDeVarias(["sin_variante"], producto, s, texto), s, producto);
      // Camisetas: si el primer mensaje ya trae la cantidad o las piezas, se responde eso sin repetir la oferta
      if (producto.piezas) {
        const rc = responderCamisetas(s, producto, texto);
        // Las fotos van en esta primera respuesta, como en la bienvenida
        // Con la oferta de anuncio, la primera respuesta empieza con la bienvenida de la oferta (entrega inmediata)
        if (rc) return { ...rc, ...(s.oferta ? { texto: [producto.oferta_anuncios.intro, ...[rc.texto].flat()].filter(Boolean) } : {}), fotos: fotosExistentes(producto) };
      }
      // Si el primer mensaje ya trae la talla o el modelo ("dos kit en talla L"), se guarda: no se vuelve a preguntar
      const tallaEnMensaje = (tn.match(/\b(xxxl|xxl|xl)\b/g) || []).pop() || (tn.match(/\b(l|m)\b/) || [])[1];
      if (tallaEnMensaje && !producto.sin_talla && !s.talla) s.talla = tallaEnMensaje.toUpperCase();
      // Zapatos: la talla es un número (34 a 45)
      const numeroTallaMensaje = producto.tallas?.numericas ? (tn.match(/\b\d{2}\b/g) || []).find((n) => producto.tallas.numericas.includes(Number(n))) : undefined;
      if (numeroTallaMensaje && !s.talla) s.talla = numeroTallaMensaje;
      // El color y la ciudad del primer mensaje también cuentan ("traje negro para Cuenca"): no se vuelven a preguntar
      const modeloEnMensaje = producto.modelos ? modeloEnTexto(tn, producto) : null;
      if (modeloEnMensaje && !s.modelo) s.modelo = modeloEnMensaje;
      const ciudadEnMensaje = ciudadEnTexto(texto);
      if (ciudadEnMensaje) {
        // Con talla, modelo y ciudad ya en el primer mensaje: se confirma la cobertura y se pregunta para qué lo necesita
        if (datosCompletos({ ...s, ciudad: ciudadEnMensaje }, producto)) return responderCierre({ talla: null, ciudad: ciudadEnMensaje, modelo: null }, s, producto);
        s.ciudad = ciudadEnMensaje;
        // Orden: saludo, cobertura y, al final, la pregunta que falta (en los zapatos la pregunta va dentro de texto)
        const saludo = respuestaSaludo(producto, s);
        const [bienvenida, ...preguntas] = [saludo.texto].flat();
        return { ...saludo, texto: [bienvenida, ...textoCobertura(s.ciudad), ...preguntas] };
      }
      const bienvenida = respuestaSaludo(producto, s);
      // Si el primer mensaje pregunta el precio de una sola pieza, la bienvenida también lo contesta
      if (intencion(tn, producto) === "precio_unitario") return { ...bienvenida, texto: [...[bienvenida.texto].flat(), respuestaDe(producto, "precio_unitario")] };
      return bienvenida;
    }
    // Datos de entrega antes de elegir el producto ("Ana ..., 0990..., Quito..."): se guardan y se suman cuando diga el producto
    if (pareceDatosDeEntrega(texto) || (nombreExplicito(texto) && !/[?¿]/.test(texto))) {
      s.datosSinProducto = [s.datosSinProducto, texto].filter(Boolean).join("\n");
      guardarSesiones();
      return "Gracias 😊. ¿Qué producto te interesa?";
    }
    if (esCortesia(texto)) return saludoSinProducto(texto);
    // Chat genérico (ningún producto identificado por el anuncio, el texto ni las palabras): se pregunta por cuál pregunta.
    // En cuanto el cliente nombra un producto, el chat sigue con ese producto (rama de arriba)
    return respuestaPara(texto);
  }

  const producto = s.producto;
  const r = producto.respuestas;

  // Camisetas: las fotos de maniquí tienen su propia respuesta (no la de la carta de colores)
  if (producto.piezas && /maniqu/.test(norm(texto)) && (producto.fotos_maniqui || []).length) return respuestaManiqui(producto, texto);

  // Fotos a pedido: se mandan cuando el cliente las pide, no al empezar
  // (Una pregunta por el interior, "fotos de la parte interna", se contesta abajo con su propia foto)
  // "en la casa azul de la foto" dentro de unos datos de entrega: la foto es una referencia, no una petición de fotos
  // Camisetas: "las cuatro de la foto cuanto" o "los colores que están ahí" hablan de la carta que ya se mandó; no piden la foto otra vez
  const fotoDeReferencia = (FOTO_COMO_REFERENCIA.test(tn) && pareceDatosDeEntrega(texto)) || (producto.piezas && FOTO_DE_LOS_COLORES.test(tn) && !PIDE_FOTO.test(tn) && !/\b(fotos|imagenes)\b/.test(tn));
  if (/\bfotos?\b|\bimagenes?\b/.test(tn) && !FOTO_YA_ENVIADA.test(tn) && !fotoDeReferencia && (producto.fotos || []).length && intencion(tn, producto) !== "interior") {
    const medios = conMediosDelColor(producto, s, texto);
    const fotos = fotosExistentes(medios);
    if (fotos.length && producto.piezas) s.cartaVistaEn = Date.now();
    // "fotos y videos": si también pide videos, van los del mismo color
    const videos = /\bvideos?\b/.test(tn) ? videosExistentes(medios) : [];
    if (videos.length) marcarVideos(s, producto);
    return fotos.length ? { texto: videos.length ? "Claro 😊 Te envío las fotos y los videos." : "Claro 😊 Te envío las fotos.", fotos, ...(videos.length ? { videos } : {}) } : "Ahorita no tengo las fotos a la mano 😊. Déjame confirmarlo con el equipo.";
  }
  // Camisetas: dónde están o si hay local. Se contesta aquí, antes de leer cantidades (un "local físico" no es una cantidad)
  if (producto.respuestas?.ubicacion_quito && s.estado === "producto" && !/\d/.test(tn) && PREGUNTA_LOCAL_CAMISETAS.test(tn) && !OTRO_TEMA_CAMISETAS.test(tn) && !pareceDatosDeEntrega(texto) && !/\b(av|avenida|calle|casa|barrio|sector|edificio|conjunto|manzana|villa|mz|lote)\b/.test(tn)) {
    return { texto: respuestaUbicacionCamisetas(s, producto, texto), cierre: cierreFaltante(s, producto) };
  }
  if (producto.piezas) {
    if (s.confirmarPiezas) {
      s.confirmarPiezas = false;
      if (esAfirmativo(texto) || confirmaPiezas(texto)) return { texto: "Perfecto 😊.", cierre: cierreFaltante(s, producto) };
    }
    // Un "sí" suelto ("ai", "aja") mientras se espera la ciudad no es una ciudad: se repite la pregunta, sin frases de ciudad no entendida
    if (s.estado === "producto" && s.piezas && !s.ciudad && confirmaPiezas(texto)) return { texto: cierreFaltante(s, producto) };
    if (s.piezasPendientes) {
      const talla = tallaDeCamiseta(texto);
      if (talla) return fijarPiezasColores(s, producto, s.piezasPendientes, talla);
    }
  }
  // Camisetas: cantidad y colores/tallas de cada pieza. Si el mensaje no trae eso, sigue el flujo normal
  // Con cantidad y una pregunta de precio o promo ("la de 8 cuanto es?"), la contesta con esa promo
  const preguntaCamisetaConCantidad = (tn) => coloresFueraDeCarta(normalizarTonosCamiseta(tn)).length > 0 || (cantidadCamisetas(tn) ? /cuest|precio|valen|\bvale\b|cobr|promo|descuento|rebaja|cuanto (cuesta|vale|es|sale|salen|cobran)|\bpor\s*\$?\d/.test(tn) : DISPONIBILIDAD_CAMISETAS.test(tn) || AJUSTE_CAMISETAS.test(tn));
  // "Quiero 2 ... color azul y beige es posible?": dos colores nombrados con el 2 son un pedido de dos camisetas, aunque lleve pregunta
  const esParejaConColores = () => {
    const d = piezasDeTextoCamisetas(texto, producto, null);
    return Boolean(d && d.total === 2 && /\b(?:2|dos)\b/.test(tn));
  };
  if (producto.piezas && s.estado === "producto" && !pareceDatosDeEntrega(texto) && (!/[?¿]/.test(texto) || preguntaCamisetaConCantidad(tn) || esParejaConColores() || (/\b(cuanto|cuesta|cuestan|vale|valen|precio|sale|salen)\b/.test(tn) && !/envio|entrega|llega|pag/.test(tn) && pideTodosLosColoresDeLaCarta(tn, s)))) {
    const rc = responderCamisetas(s, producto, texto);
    if (rc) return rc;
  }
  if (s.estado === "humano") return "Ya avisé al equipo. Te responden en breve 😊";
  // Pregunta solo por el otro producto: no se contesta con datos de este. Si todavía no compra, el chat pasa al otro producto
  const nombrados = productosMencionados(texto);
  // Solo cuando pregunta algo: un dato de su pedido (una calle, un número) no se toma como otro producto
  const preguntaOtro = /[?¿]|cuant|precio|cuesta|valen|vale|tienen|tiene|info|quiero|interes/.test(tn) && !PISTA_DATO.test(tn);
  if (nombrados.length && !nombrados.includes(producto.codigo) && preguntaOtro) {
    if (["inicio", "producto"].includes(s.estado)) {
      s.producto = PRODUCTOS[nombrados[0]];
      s.talla = s.producto.sin_talla ? "Única" : null;
      s.modelo = null;
      s.asesoria = null;
      s.preguntasSinCierre = 0;
      return respuestaSaludo(s.producto, s);
    }
    return `Eso es otro producto 😊. Aquí seguimos con ${NOMBRE_CORTO[producto.codigo]}. ¿Qué necesitas de ese?`;
  }
  if (s.estado === "pedido_recibido") {
    if (esCortesia(texto)) return RESPUESTA_CORTESIA(texto);
    return (await respuestaIA(s)) || "Ya recibimos tu pedido 😊. Si necesitas algo más, escríbeme aquí.";
  }

  // Tallas con X (XL, XXL, XXXL...): la última que dice el cliente es la que cuenta. Una que el kit no tiene (4XL) se avisa.
  // Los productos sin talla o con tallas numéricas (zapatos) no entran aquí
  if (!producto.sin_talla && !producto.tallas?.numericas && ["producto", "formulario", "confirmacion"].includes(s.estado)) {
    const x = ultimaTallaX(tn);
    if (x && x.length - 1 >= 4) return r.talla_fuera || "Esa talla no la tenemos 😊. Tenemos L, XL, XXL y XXXL. ¿Cuál te sirve?";
    // Una pregunta ("¿tienen 3XL?") no anota la talla: se contesta con las tallas que hay
    // Sin números ni datos de dirección ("XXXL", "ahora quiero 3XL", "2XL Guayaquil"): la talla se anota aquí.
    // Un mensaje con números o con calle, casa o referencia lo lee el formulario
    const hayDatos = /\d/.test(texto) || /calle|avenida|\bav\b|casa|referencia|frente|esquina|edificio|\burb\b|\bkm\b|sector|conjunto|agencia|retir/.test(tn);
    if (x && s.estado === "producto" && !/[?¿]/.test(texto) && !hayDatos) {
      // El color que venga en el mismo mensaje ("negro talla XL") también se anota: sin datos de dirección, no es una casa
      return responderCierre({ talla: x, ciudad: ciudadEnTexto(texto) || null, modelo: modeloEnTexto(texto, producto) || null }, s, producto);
    }
  }
  // Un número de talla (38, 42...) se traduce con la tabla y se anota o se sugiere
  const numeroTalla = s.producto && !s.talla ? tallaDeNumero(tn, producto) : null;
  if (numeroTalla) {
    const { numero, opciones, sinTalla, fuera } = numeroTalla;
    if (fuera) return r.talla_fuera || "Esa talla no la tenemos por número 😊. Nuestras tallas son M, L, XL, XXL y XXXL. ¿Cuál usas?";
    if (sinTalla) return r.talla_sin || "Esa talla no la manejamos 😊. Tenemos L, XL, XXL y XXXL. ¿Cuál te sirve?";
    if (opciones.length > 1) return `Según la tabla, el ${numero} sería talla ${opciones.join(" o ")} 😊. ¿Cuál te queda mejor?`;
    const resp = responderCierre({ talla: opciones[0].toLowerCase(), ciudad: null, modelo: null }, s, producto);
    return conAviso(resp, avisoTalla(numero, opciones[0], producto));
  }
  // Un número de la tabla dicho en cualquier parte del mensaje ("42 Quito", "quiero la 42 para Quito") se relaciona con la talla.
  // Si el mensaje trae datos de dirección, lo lee el formulario (ver más abajo)
  const numeroEnMensaje = s.estado === "producto" && !s.talla && !/[?¿]/.test(texto) && !esDatoSuelto(texto) ? buscarNumeroTalla(texto, producto) : null;
  if (numeroEnMensaje) {
    const { numero, opciones, sinTalla } = numeroEnMensaje;
    if (sinTalla) return r.talla_sin || "Esa talla no la manejamos 😊. Tenemos L, XL, XXL y XXXL. ¿Cuál te sirve?";
    const ciudad = ciudadEnTexto(texto);
    if (opciones.length > 1) {
      if (ciudad) s.ciudad = ciudad;
      return `Según la tabla, el ${numero} sería talla ${opciones.join(" o ")} 😊. ¿Cuál te queda mejor?`;
    }
    const resp = responderCierre({ talla: opciones[0].toLowerCase(), ciudad, modelo: modeloEnTexto(texto, producto) }, s, producto);
    return conAviso(resp, avisoTalla(numero, opciones[0], producto));
  }

  // Nombres dudosos (Vinces, Sucre, Colón...): la IA decide en este mensaje si el cliente da un lugar de entrega.
  // Una calle o un apellido que se llama igual que un pueblo no cuenta como ciudad
  const dudosas = [...new Set(tn.match(new RegExp(DUDOSAS_RE.source, "g")) || [])];
  if (dudosas.length) {
    const palabrasMsg = palabrasDe(tn);
    const unaPalabra = palabrasMsg.length === 1 ? tn : null;
    // Respuesta corta mientras se pide la talla y la ciudad: "Vinces" o "Vinces 42" sin palabras de dirección son la ciudad; no hace falta la IA
    const respuestaCiudad =
      s.estado === "producto" &&
      !s.ciudad &&
      palabrasMsg.length <= 3 &&
      palabrasMsg.filter((p) => dudosas.includes(p) && !PALABRAS_COMUNES.has(p)).length === 1 &&
      !palabrasMsg.some((p) => PALABRAS_DIRECCION.test(p));
    let ciudadIA = respuestaCiudad ? palabrasMsg.find((p) => dudosas.includes(p)) : await interpretarCiudad(texto, dudosas, s);
    // Si la IA no respondió y el mensaje es una sola palabra del listado (que no es común), se toma como ciudad
    if (ciudadIA === undefined && unaPalabra && dudosas.includes(unaPalabra) && !PALABRAS_COMUNES.has(unaPalabra)) ciudadIA = unaPalabra;
    if (ciudadIA) {
      if (s.estado === "producto" && !/[?¿]/.test(texto)) {
        const sinCiudad = tn.replace(new RegExp(`(?<![a-z])${escaparRegex(ciudadIA)}(?![a-z])`), " ").trim();
        // Un número de talla que va con la ciudad: "Vinces 42" es talla XL en Vinces
        const numero = tallaDeNumero(sinCiudad, producto);
        const modelo = modeloEnTexto(sinCiudad, producto);
        if (numero && numero.opciones && numero.opciones.length === 1) return responderCierre({ talla: numero.opciones[0].toLowerCase(), ciudad: ciudadIA, modelo }, s, producto);
        const cierre = leerCierre(sinCiudad, producto);
        if (cierre) return responderCierre({ talla: cierre.talla, ciudad: ciudadIA, modelo: cierre.modelo || modelo }, s, producto);
        if (palabrasMsg.length <= 3) return responderCierre({ talla: null, ciudad: ciudadIA, modelo }, s, producto);
      }
      s.ciudad = titulo(ciudadIA);
    } else if (ciudadIA === null && unaPalabra && s.estado === "producto") {
      // Una sola palabra que no es ciudad: se vuelve a preguntar la ciudad, sin decir que se consulta con el equipo
      return respuestaCiudadNoEntendida(s, r.cierre_ciudad);
    }
  }

  // Un nombre que el bot no conoce, dicho cuando le preguntamos la talla o la ciudad ("Empalme"): la IA decide si es una ciudad
  if (s.estado === "producto" && !s.ciudad && !/[?¿\d]/.test(texto) && palabrasDe(texto).length <= 3 && ultimaPreguntaFue(s) && !esSocial(tn) && !esAfirmacion(tn) && !intencion(tn, producto) && !leerCierre(tn, producto)) {
    const ciudad = await clasificarCiudad(texto);
    if (ciudad) return responderCierre({ talla: null, ciudad }, s, producto);
  }

  if (s.estado === "confirmacion") {
    const esPregunta = /[?¿]/.test(texto);
    if (esPregunta) {
      const intents = intencionesDelMensaje(tn, producto).filter((k) => k !== "comprar");
      if (intents.length) {
        const r = respuestaDeVarias(intents.slice(0, 3), producto, s);
        return typeof r === "string" ? { texto: r } : r;
      }
      const ia = await respuestaIA(s);
      if (ia) return ia;
      return { texto: "Te lo confirma el equipo 😊." };
    }
    if (s.pedidoRegistrado) {
      // Pedido ya registrado: el cambio del cliente va a su fila para que el equipo lo revise antes del despacho (no se mezcla con la dirección)
      if (esAcuse(tn)) return { texto: [] };
      if (PARECE_CORRECCION.test(tn)) {
        registrarPedido(s, cliente, producto, texto);
        s.estado = "confirmacion";
        return { texto: "Anoté tu cambio 😊. Lo revisa el equipo antes del despacho." };
      }
      return { texto: "Dime qué dato quieres corregir y lo anoto 😊." };
    }
    // Todavía sin registrar: el mensaje puede traer los datos que faltan
    const esOK = /^(si|sii+|sip|confirmo|dale|listo|correcto|asi es|perfecto|todo bien|de acuerdo|exacto|claro|vale|ok|okey|gracias)\b/.test(tn) || OK_VARIANTE.test(tn) || esPositivo(texto);
    if (/\d/.test(texto) || PISTA_DATO.test(corregirEntrega(tn)) || (!esOK && !esSocial(tn))) {
      s.textoFormulario += `\n${texto}`;
      s.retiro = detectaRetiro(tn, s.retiro);
      leerEntrega(s, tn);
      await completarDatosIA(s, texto);
    }
    const { faltan: nuevos } = revisarDatos(s.textoFormulario, s.retiro, conocidosDe(s), producto);
    s.faltanShopify = nuevos.length ? nuevos : null;
    if (nuevos.length) return { texto: mensajeFaltan(nuevos, producto) };
    registrarPedido(s, cliente, producto);
    s.estado = "confirmacion";
    return { texto: [resumen(s, producto, true), "¡Gracias! 😊 Recibimos tu pedido. Te escribimos para coordinar el despacho.", avisoPlazoEntrega(producto), AVISO_COBERTURA] };
  }

  // Un cliente que manda sus datos sin haber dicho "sí" entra al formulario. Le damos la lista una sola vez;
  // después el bot espera en silencio, como en el formulario
  if (s.estado === "producto" && !esConsultaSola(texto, tn, producto) && (pareceDatosDeEntrega(texto) || (!leerCierre(tn, producto) && (esDatoSuelto(texto) || (!/[?¿]/.test(texto) && tieneNumeroTabla(texto, producto)))))) {
    s.estado = "formulario";
    s.textoFormulario += `\n${sinLineasDeConsulta(sinSaludos(texto), producto)}`;
    capturarColorYTalla(s, texto);
    s.retiro = detectaRetiro(tn, s.retiro);
    leerEntrega(s, tn);
    await completarDatosIA(s, texto);
    const piezasInfo = producto.piezas && !s.piezas ? leerPiezasFormulario(s, producto, texto) : null;
    const { faltan, talla } = revisarDatos(s.textoFormulario, s.retiro, conocidosDe(s), producto);
    if (talla) s.talla = talla;
    s.preguntasSinCierre = 0;
    if (faltan.length) {
      s.pendienteRecordatorio = true;
      s.recordatorioClave = claveLista(faltan);
      return { texto: textoFaltan(faltan, producto, piezasInfo, mensajePedirDatos) };
    }
    s.pendienteRecordatorio = false;
    return cerrarDatos(s, producto, cliente);
  }

  if (s.estado === "formulario") {
    // Una talla de EE. UU. se contesta con su equivalente en Ecuador
    const eeuu = respuestaEEUU(texto, tn, producto);
    if (eeuu) return eeuu;
    // "Talla" suelto en un producto de talla única: es una pregunta, no un dato. Se contesta la talla y se pide solo el dato que falta
    const preguntaTalla = tn.replace(/[¿?!.]/g, "").trim();
    if (tallaSinElegir(producto) && /^(cual es (la )?|que |y (la )?|la )?tallas?$/.test(preguntaTalla) && typeof respuestaDe(producto, "talla") === "string") {
      const { faltan } = revisarDatos(s.textoFormulario, s.retiro, conocidosDe(s), producto);
      const respuesta = respuestaDe(producto, "talla");
      return faltan.length ? { texto: respuesta, cierre: `Para registrar tu pedido me falta: ${pedirDe(faltan[0], producto)} 😊` } : { texto: respuesta };
    }
    // La forma de entrega que diga el cliente en cualquier mensaje cuenta: agencia o domicilio
    s.retiro = detectaRetiro(tn, s.retiro);
    leerEntrega(s, tn);
    const intents = intencionesDelMensaje(tn, producto);
    // Una talla que la tienda no tiene ("talla s") no se anota en el pedido: se dice cuáles hay
    // Si la ficha trae tallas_letras, una talla de esa lista sí se tiene (ej. camisetas: S a XXL)
    const tallaPreguntada = tn.match(/\btalla\s+(xxs|xs|s|4xl|5xl)\b/);
    if (tallaPreguntada && producto.respuestas?.talla_fuera && !producto.tallas?.numericas && !(producto.tallas_letras || []).includes(tallaPreguntada[1].toUpperCase())) {
      return { texto: producto.respuestas.talla_fuera };
    }
    // Camisetas: "5 S" o "okey sería 5en S" (solo cantidad y talla, sin datos) se contestan con la lógica de camisetas, no en silencio
    if (producto.piezas && /^(?:(?:okey|ok|si|bueno|vale|es|seria|son|quiero|serian|para|creo|que)\s+)*\d{1,2}\s+(?:xxl|xl|l|m|s)$/.test(tn.trim())) {
      const rc = responderCamisetas(s, producto, texto);
      if (rc) return rc;
    }
    // Camisetas ya anotadas con colores y talla: un número suelto de promo ("5") cambia la cantidad, no es un dato del formulario
    if (producto.piezas && s.piezas && /^\d{1,2}$/.test(tn.trim()) && tramoCamiseta(producto, Number(tn.trim())) && Number(tn.trim()) !== s.cantidad) {
      const rc = responderCamisetas(s, producto, texto);
      if (rc) return rc;
    }
    // Un "sí" ("sí por favor", "si") a lo que el bot preguntó: no es una consulta ni un dato. Se pide lo que falta, o se pasa al resumen
    if (esAfirmacion(tn)) {
      const { faltan } = revisarDatos(s.textoFormulario, s.retiro, conocidosDe(s), producto);
      if (!faltan.length) return cerrarDatos(s, producto, cliente);
      s.pendienteRecordatorio = true;
      s.recordatorioClave = claveLista(faltan);
      return { texto: ["Perfecto 😊.", mensajeFaltan(faltan, producto)] };
    }
    // Una consulta ("Esa tela no pica / Solo pregunto") se contesta y no se guarda como dato del pedido
    if (esConsultaSola(texto, tn, producto)) {
      const respuesta = respuestaPreguntasFormulario(s, intents, producto);
      if (respuesta) {
        if (s.preguntasSinCierre < PREGUNTAS_PARA_CIERRE) return respuesta;
        // Después de varias preguntas el bot no se queda solo respondiendo: vuelve a pedir los datos para cerrar
        const base = typeof respuesta === "string" ? { texto: respuesta } : respuesta;
        return { ...base, texto: [...[base.texto].flat(), TEXTO_CIERRE_FORMULARIO, pedirFormulario(s, r)] };
      }
      const ia = await respuestaIA(s, "formulario");
      if (ia) return ia;
      if (MARCAS_CONSULTA.test(tn)) return { texto: "Claro 😊, dime tu pregunta." };
      // Lo que no es pregunta y no se reconoció ("si si ésta bien" sin reconocer) no se contesta con "buena pregunta": se repite lo que falta
      const { faltan: sinResolver } = revisarDatos(s.textoFormulario, s.retiro, conocidosDe(s), producto);
      if (sinResolver.length && !/[?¿]|^(cual|cuales|como|que|cuanto|cuantos|donde|cuando|por que|tienen|hay)\b/.test(tn)) return pedirLoQueFalta(s, sinResolver, producto);
      return { texto: r.desconocida };
    }
    // "Ya lo mandé", "qué datos si ya lo mandé": el cliente cree que ya dio todo. Se le dice qué tiene anotado y qué falta
    if (YA_MANDO.test(tn) && !PISTA_DATO.test(tn) && !/\d{5,}/.test(texto)) {
      const { faltan } = revisarDatos(s.textoFormulario, s.retiro, conocidosDe(s), producto);
      if (!faltan.length) return cerrarDatos(s, producto, cliente);
      s.pendienteRecordatorio = true;
      s.recordatorioClave = claveLista(faltan);
      return { texto: `Tienes razón, disculpa 😊. Ya tengo lo que me diste. Solo me falta: ${faltan.map((f) => pedirDe(f, producto)).join("; ")}.` };
    }
    // Si trae una pregunta y un dato ("Ana López, Quito, ¿cuánto cuesta el envío?") la pregunta se contesta primero y el dato se guarda
    const antesDatos = esConsulta(texto, tn, producto) ? respuestaPreguntasFormulario(s, intents, producto) : null;
    const datos = await (async () => {
    // Una pregunta con signo de interrogación no es un dato solo por ser larga
    const pareceDato = /\d/.test(texto) || /:|\n/.test(texto) || texto.length > 60;
    if (esSocial(tn)) {
      const ia = await respuestaIA(s, "formulario");
      if (ia) return ia;
    }
    // Un mensaje sin ningún dato (por ejemplo "se ven finos") no se guarda en el pedido: el bot
    // reacciona a lo que dijo y vuelve a pedir lo que falta, sin sumar intentos
    const partesPiezas = producto.piezas ? lineasDeColoresCamiseta(texto, s) : { piezas: "", datos: "" };
    const soloDatos = partesPiezas.piezas ? partesPiezas.datos : texto;
    capturarColorYTalla(s, texto);
    const antes = revisarDatos(s.textoFormulario, s.retiro, conocidosDe(s), producto).faltan;
    const textoAntes = s.textoFormulario;
    if (soloDatos.trim()) s.textoFormulario += `\n${sinLineasDeConsulta(soloDatos, producto)}`;
    await completarDatosIA(s, texto);
    const piezasInfo = producto.piezas && !s.piezas ? leerPiezasFormulario(s, producto, partesPiezas.piezas || texto) : null;
    const { faltan, talla } = revisarDatos(s.textoFormulario, s.retiro, conocidosDe(s), producto);
    // Un nombre suelto solo cuenta si va con mayúsculas ("Juan Pérez"): "se ven finos" no es un nombre
    const quitados = antes.filter((x) => !faltan.includes(x));
    const nombreClaro = /\b[A-ZÁÉÍÓÚÑ][a-zñáéíóú]+\s+[A-ZÁÉÍÓÚÑ][a-zñáéíóú]+/.test(texto);
    const aportaDato = !antes.length || pareceDato || Boolean(partesPiezas.piezas) || PISTA_DATO.test(tn) || quitados.some((x) => x !== "nombre" || nombreClaro);
    if (!aportaDato) {
      s.textoFormulario = textoAntes;
      // Si pregunta algo o quiere algo, la IA responde. Si no, el bot reacciona y dice qué falta
      s.pendienteRecordatorio = true;
      const ia = await respuestaIA(s, "formulario");
      if (ia) return ia;
      if (!antes.length) return null;
      // La lista ya se mandó y el cliente no dio datos nuevos: no se repite
      // La misma lista otra vez: se pide lo que falta de nuevo, para que el cliente nunca se quede sin pregunta
      const repetidaLista = s.recordatorioClave === claveLista(antes);
      s.recordatorioClave = claveLista(antes);
      return { texto: repetidaLista ? acuseSinDatos(s) : mensajeFaltan(antes, producto) };
    }
    if (talla) s.talla = talla;
    s.preguntasSinCierre = 0;
    // Cada dato que llega se confirma y se dice qué falta. Si el cliente se queda en pausa, un recordatorio lo ayuda (ver recordatoriosFormulario)
    if (faltan.length) {
      s.pendienteRecordatorio = true;
      // Si el mensaje no quitó nada de la lista y ya se mandó esa misma lista, se vuelve a pedir lo que falta: nunca se queda sin pregunta
      const repetida = quitados.length === 0 && s.recordatorioClave === claveLista(faltan) && !piezasInfo;
      s.recordatorioClave = claveLista(faltan);
      return { texto: repetida ? acuseSinDatos(s) : textoFaltan(faltan, producto, piezasInfo) };
    }
    s.pendienteRecordatorio = false;
    return cerrarDatos(s, producto, cliente);
    })();
    if (!antesDatos) return datos;
    return datos ? unirRespuestas(antesDatos, datos) : antesDatos;
  }

  // El cliente responde a la pregunta de cierre: "sí" empieza el pedido; una talla, una ciudad o las dos
  // se reciben y el bot responde a eso antes de hacer la siguiente pregunta
  if (s.estado === "producto" && esAfirmacion(tn)) return avanzarVenta(s, producto);
  if (s.estado === "producto" && !/[?¿]/.test(texto)) {
    const cierre = leerCierre(tn, producto);
    if (cierre) return responderCierre(cierre, s, producto);
  }
  // Pregunta por un modelo que solo se ofrece si lo piden ("¿tienen negro?"): se confirma, se manda su foto y se pregunta cuál quiere
  const modeloPedido = s.estado === "producto" ? consultaModeloOculto(texto, tn, producto) : null;
  if (modeloPedido) {
    const yaElegido = s.modelo === modeloPedido.nombre && !s.modeloDefecto;
    if (!yaElegido) {
      s.modelo = null;
      s.modeloDefecto = false;
    }
    s.modeloConsultado = true;
    return {
      texto: modeloPedido.respuesta_disponible,
      fotos: fotosExistentes({ ...producto, fotos: modeloPedido.fotos || [] }),
      cierre: yaElegido ? cierreNuevo(s, producto) : modeloPedido.pregunta_disponible,
      cierreDespues: true,
    };
  }
  // Una talla, un modelo o una ciudad dichos dentro de una frase ("Perdón son dos kit porfavor en talla L") se registran,
  // en vez de contestar la lista de tallas como si fuera una pregunta. Solo cuando la frase es un dato o una elección
  if (s.estado === "producto" && !/[?¿]/.test(texto) && ["talla", "colores", null].includes(intencion(tn, producto))) {
    // "talla L", "tata l" (talla), "yo uso L", "uso XL" o solo "L": la talla que dice el cliente, no una pregunta de talla
    const tallaFrase = producto.sin_talla || producto.tallas?.numericas ? null : ((tn.match(/\b(?:talla|tala|tata|tallas|uso|usas|soy)\s+(xxxl|xxl|xl|l|m)\b/) || tn.match(/^\s*(xxxl|xxl|xl|l|m)\s*$/) || [])[1]);
    const modeloFrase = producto.modelos ? modeloEnTexto(tn, producto, true) : null;
    const mc = tn.match(CIUDADES);
    const ciudadFrase = mc && titulo(mc[0]) !== s.ciudad ? mc[0] : null;
    if (tallaFrase || modeloFrase || ciudadFrase) return responderCierre({ talla: tallaFrase, ciudad: ciudadFrase, modelo: modeloFrase }, s, producto);
  }

  // Asesoría: el bot ya preguntó para qué lo necesita. Lo que conteste lo asesora la IA. El precio, el envío, el pago,
  // la garantía, el retiro, la ubicación y el video siguen con las reglas
  // Si lo que escribe son datos de entrega (nombre, teléfono, provincia, agencia), no es una respuesta sobre el uso: entran al formulario
  if (s.estado === "producto" && s.asesoria === "preguntada" && !esDatoSuelto(texto) && !["precio", "precio_unitario", "envio", "pago", "garantia", "cambio_talla", "retiro", "ubicacion", "video", "comprar", "abrir"].includes(intencion(tn, producto))) {
    const ia = await respuestaIA(s);
    if (ia) {
      s.asesoria = "lista";
      return ia;
    }
  }
  // Un saludo repetido en la misma conversación vuelve a mandar la bienvenida completa, con las fotos
  // Un saludo con una pregunta ("Buenas noches... tiene talla 13 EEUU y qué modelos tiene?") no reinicia la conversación: se contesta la pregunta
  // "Hola, cuánto cuesta una camiseta" (sin ?) lleva una pregunta de precio: no es solo un saludo y se contesta el precio
  if (/^(hola|buenas|buenos dias|buenas tardes|buenas noches)/.test(tn) && !/[?¿]/.test(texto) && !equivalenciaEEUU(texto, producto) && !["precio", "precio_unitario"].includes(intencion(tn, producto))) {
    // Si el bot ya le habló, el saludo no vuelve a mandar la ficha del producto: se saluda y se sigue con la pregunta pendiente
    if ((s.historial || []).some((h) => h.rol === "assistant")) {
      const saludo = /^buenas (dias|tardes|noches)/.exec(tn)?.[0] ?? "hola";
      const saludoTexto = saludo === "hola" ? "¡Hola! 😊" : `¡${saludo[0].toUpperCase()}${saludo.slice(1)}! 😊`;
      const pendiente = cierreNuevo(s, producto);
      return pendiente ? { texto: saludoTexto, cierre: pendiente } : { texto: `${saludoTexto} ¿En qué te ayudo?` };
    }
    return respuestaSaludo(producto, s);
  }

  const intent = intencion(tn, producto);
  if (intent === "comprar") {
    // La IA responde a lo que pidió el cliente según el pedido que lleva. Solo si ve el pedido listo (y las camisetas ya confirmadas) se pasa al formulario
    const ia = await respuestaIA(s);
    if (ia && s.listoIA && !s.confirmarPiezas && datosCompletos(s, producto)) return avanzarVenta(s, producto);
    if (ia) return ia;
    return avanzarVenta(s, producto);
  }
  s.retiro = detectaRetiro(tn, s.retiro);
  if (intent === "video") return conCierre(respuestaVideo(producto, s, texto), s, producto);
  const eeuu = respuestaEEUU(texto, tn, producto);
  if (eeuu) return conCierre(eeuu, s, producto);
  const intents = intencionesDelMensaje(tn, producto);
  if (intent && intents[0] === intent) return conCierre(respuestaDeVarias(intents.slice(0, 3), producto, s, texto), s, producto, intent === "precio" || intent === "precio_unitario");

  const ia = await respuestaIA(s);
  if (ia) return ia;
  console.log("PREGUNTA SIN RESPUESTA:", cliente, texto);
  // Una palabra que coincide con varios modelos ("blanco"): se muestran las opciones
  const candidatos = modelosCandidatos(texto, s.producto);
  if (candidatos.length > 1) {
    const lista = candidatos.length > 2 ? `${candidatos.slice(0, -1).join(", ")} y ${candidatos[candidatos.length - 1]}` : candidatos.join(" y ");
    return { texto: `Tengo estos modelos: ${lista}. ¿Cuál te gusta? 😊` };
  }
  // Si ya le preguntamos la talla o la ciudad, no repetimos la pregunta completa: solo la que falta
  if (ultimaPreguntaFue(s) && cierreFaltante(s, producto)) {
    // Un cliente que repite su ciudad ya conocida no recibe la misma pregunta otra vez: se confirma en una línea
    if (s.ciudad && tn.includes(norm(s.ciudad)) && !cierreNuevo(s, producto) && !/[?¿]/.test(texto)) return { texto: "Anotado 😊." };
    const cierre = cierreFaltante(s, producto);
    // Una pregunta que no entendemos no se contesta con "no te entendí": se dice que el equipo lo confirma
    if (/[?¿]|^(cual|cuales|como|que|cuanto|cuantos|donde|cuando|por que)\b/.test(tn)) return { texto: r.desconocida, cierre };
    return respuestaCiudadNoEntendida(s, cierre);
  }
  // Un pedido en curso y un mensaje que no es pregunta ("me pueden enviar por favor"): no se contesta con "buena pregunta"; se pide lo que falta
  if (s.estado === "producto" && !/[?¿]|^(cual|cuales|como|que|cuanto|cuantos|donde|cuando|por que)\b/.test(tn)) {
    const falta = cierreFaltante(s, producto);
    if (falta) return { texto: "Te ayudo con eso 😊.", cierre: falta };
  }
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

// El CRM avisa aquí cuando el equipo le escribe a una clienta desde el CRM: el bot se queda callado con ella
// (igual que cuando la atiende una persona desde el teléfono). Solo responde con la clave compartida.
app.post("/crm/pausa", (req, res) => {
  const esperada = process.env.CLAVE_PUENTE || "";
  const recibida = req.get("x-clave-puente") || "";
  if (!esperada) return res.sendStatus(401);
  const a = Buffer.from(recibida);
  const b = Buffer.from(esperada);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.sendStatus(401);
  const tel = String(req.body?.tel || "").replace(/\D/g, "");
  if (!tel) return res.sendStatus(400);
  registrarActividadHumana(tel, null);
  console.log("CRM_PAUSA", tel);
  return res.json({ ok: true });
});

// Descarga un archivo que mandó el cliente (audio o foto) desde WhatsApp
async function descargarMedia(mediaId) {
  if (!mediaId) throw new Error("sin id de archivo");
  // 1) WhatsApp responde con la dirección temporal del archivo
  const meta = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${mediaId}`, {
    headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}` },
    signal: AbortSignal.timeout(15000),
  });
  if (!meta.ok) throw new Error(`media ${meta.status}`);
  const { url, mime_type } = await meta.json();
  // 2) Descarga el archivo
  const archivo = await fetch(url, {
    headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}` },
    signal: AbortSignal.timeout(20000),
  });
  if (!archivo.ok) throw new Error(`descarga ${archivo.status}`);
  return { bytes: Buffer.from(await archivo.arrayBuffer()), mime: mime_type || "application/octet-stream" };
}

// ----- AUDIOS: se transcriben con OpenAI y el texto entra al mismo flujo que un mensaje escrito -----
async function transcribirAudio(mediaId) {
  if (!OPENAI_API_KEY || !mediaId) return null;
  try {
    const { bytes, mime } = await descargarMedia(mediaId);
    const audio = new Blob([bytes], { type: mime === "application/octet-stream" ? "audio/ogg" : mime });
    // 3) Transcripción en español
    const form = new FormData();
    form.append("file", audio, "audio.ogg");
    form.append("model", TRANSCRIPCION_MODEL);
    form.append("language", "es");
    const res = await fetch("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: `Bearer ${OPENAI_API_KEY}` },
      body: form,
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) throw new Error(`transcripción ${res.status} ${await res.text()}`);
    const datos = await res.json();
    const texto = (datos.text || "").trim();
    console.log(`AUDIO_TRANSCRITO ${texto.length} caracteres`); // no se guarda el contenido en el log
    return texto || null;
  } catch (err) {
    console.error("AUDIO_NO_TRANSCRITO", err.message);
    return null;
  }
}

async function responderAudio(cliente, mensaje) {
  const texto = await transcribirAudio(mensaje.audio?.id);
  mensaje.textoAudio = texto || ""; // lo que dijo el cliente: decide si la respuesta también sale como nota de voz
  if (texto) return responder(cliente, texto, mensaje.referral);
  const s = sesionDe(cliente);
  // Dentro del formulario no interrumpe: el recordatorio se encarga después de la pausa
  if (s.estado === "formulario") {
    s.pendienteRecordatorio = true;
    return null;
  }
  return TEXTOS.audioNoEntendi;
}

// ----- NOTAS DE VOZ: si el cliente manda un audio, el bot le responde también con una nota de voz -----
// Voz de Google Cloud Text-to-Speech, español neutro. Sin GOOGLE_TTS_API_KEY el bot sigue solo con texto.
const GOOGLE_TTS_API_KEY = process.env.GOOGLE_TTS_API_KEY || "";
const VOZ_IDIOMA = "es-US";
const VOZ_NOMBRE = "es-US-Neural2-A";
const VOZ_MAX_CARACTERES = 600; // si el texto es más largo, no se manda nota de voz (se queda con el texto)
// Apagadas por ahora: no se mandan audios. Para volver a encenderlas, poner NOTAS_DE_VOZ_ACTIVAS=1 en Coolify (y reiniciar la app)
const NOTAS_DE_VOZ_ACTIVAS = process.env.NOTAS_DE_VOZ_ACTIVAS === "1";
console.log(!NOTAS_DE_VOZ_ACTIVAS ? "NOTAS_DE_VOZ desactivadas por configuración" : GOOGLE_TTS_API_KEY ? "NOTAS_DE_VOZ activadas" : "NOTAS_DE_VOZ desactivadas: falta GOOGLE_TTS_API_KEY");

// Lo que se lee en voz alta: el texto de la respuesta sin emojis, enlaces ni asteriscos
function textoParaVoz({ texto, cierre }) {
  return [...[texto].flat(), cierre]
    .filter((t) => typeof t === "string")
    .join(" ")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/\*/g, "")
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, "")
    .replace(/\s+([.,;:!?])/g, "$1") // "tienda 😊." queda "tienda."
    .replace(/\s{2,}/g, " ")
    .trim();
}

// Pide la nota a Google en OGG con códec Opus, el formato que WhatsApp acepta como nota de voz
async function sintetizarVoz(texto) {
  const res = await fetch("https://texttospeech.googleapis.com/v1/text:synthesize", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Goog-Api-Key": GOOGLE_TTS_API_KEY },
    body: JSON.stringify({
      input: { text: texto },
      voice: { languageCode: VOZ_IDIOMA, name: VOZ_NOMBRE },
      audioConfig: { audioEncoding: "OGG_OPUS" },
    }),
    signal: AbortSignal.timeout(20000),
  });
  const datos = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`voz ${res.status} ${datos.error?.message || ""}`.trim());
  if (!datos.audioContent) throw new Error("voz sin audio");
  return Buffer.from(datos.audioContent, "base64");
}

// Solo estos temas salen también como nota de voz. Usa las mismas palabras que el bot ya usa para reconocer cada tema
const TEMAS_CON_VOZ = ["ubicacion", "pago", "garantia"];
function preguntaDeTemaConVoz(texto) {
  const tn = norm(String(texto || ""));
  return REGLAS_INTENCION.some(([tema, regla]) => TEMAS_CON_VOZ.includes(tema) && regla.test(tn));
}

// Sube la nota a WhatsApp y devuelve su ID de archivo
async function subirNotaDeVoz(bytes) {
  const form = new FormData();
  form.append("messaging_product", "whatsapp");
  form.append("type", "audio/ogg");
  form.append("file", new Blob([bytes], { type: "audio/ogg" }), "nota.ogg");
  const res = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${PHONE_NUMBER_ID}/media`, {
    method: "POST",
    headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}` },
    body: form,
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`subida ${res.status} ${await res.text()}`);
  const datos = await res.json();
  if (!datos.id) throw new Error("subida sin id");
  return datos.id;
}

// Manda la nota de voz ya subida como mensaje de audio
async function enviarNotaDeVozMensaje(para, mediaId) {
  const res = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${PHONE_NUMBER_ID}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", to: para, type: "audio", audio: { id: mediaId } }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`envío ${res.status} ${await res.text()}`);
  const idNota = (await res.json().catch(() => ({}))).messages?.[0]?.id;
  registrarEnvio(idNota);
  return idNota;
}

// Se manda después del texto. Si algo falla, el cliente ya tiene el texto y el error solo queda en el log.
async function enviarNotaDeVozRespuesta(cliente, respuesta) {
  if (!NOTAS_DE_VOZ_ACTIVAS || !GOOGLE_TTS_API_KEY) return;
  const texto = textoParaVoz(respuesta);
  if (!texto || !/[a-záéíóúñ]/i.test(texto)) return;
  if (texto.length > VOZ_MAX_CARACTERES) {
    console.log("NOTA_DE_VOZ_OMITIDA largo", texto.length); // no se guarda el contenido en el log
    return;
  }
  try {
    const bytesVoz = await sintetizarVoz(texto);
    const mediaId = await subirNotaDeVoz(bytesVoz);
    const idNota = await enviarNotaDeVozMensaje(cliente, mediaId);
    puente.reenviarArchivoSaliente({ para: cliente, id: idNota, mime: "audio/ogg", bytes: bytesVoz });
    console.log("NOTA_DE_VOZ_ENVIADA", texto.length, "caracteres");
  } catch (err) {
    console.error("NOTA_DE_VOZ_NO_ENVIADA", err.message);
  }
}

// ----- UBICACIÓN Y FOTOS: cuentan como datos de envío, igual que un mensaje escrito -----
// Datos de envío en una imagen (guía, formulario o captura con los datos de quien recibe): entran al formulario del pedido.
// Los dos lectores de fotos la usan, así una guía se reconoce aunque uno de ellos no la marque como datos
const REGLA_DATOS_ENVIO = '- Si es una guía o un formulario de envío de Servientrega, Gintracom, Laar u otra agencia, o una captura con los datos de un cliente (de un pedido anterior, de la agencia o de un chat), pon tipo "datos". Una guía con nombre, ciudad, dirección o teléfono de quien recibe es "datos", aunque el cliente no haya escrito nada y aunque no trate de camisetas. En "texto" escribe solo los datos de quien RECIBE el producto (el destinatario, no el remitente ni la tienda), una línea por dato y con su etiqueta: "Nombre: ...", "Teléfono: ...", "Provincia: ...", "Ciudad: ...", "Agencia: ..." (solo si es para retirar en una oficina de Servientrega; con Gintracom o Laar la entrega es a domicilio y no va Agencia), "Calles: ...", "Referencia: ...". Omite lo que no se lea. No pongas la cédula.';
// Lo que la IA debe hacer con una imagen: qué producto muestra, dirección, pedido escrito o cualquier otra cosa
function promptImagen(s) {
  const catalogo = Object.values(PRODUCTOS).map(
    (p) => `- ${p.codigo}: ${p.nombre}, ${precioTexto(p)}. Se reconoce por: ${p.palabras.slice(0, 6).join(", ")}.`
  );
  const elegido = s.producto
    ? `El cliente ya eligió ${s.producto.nombre} (${s.producto.codigo}).`
    : "El cliente todavía no ha elegido producto.";
  return [
    "Eres Alexis, el asistente de ventas de Vivo Store, una tienda de Ecuador. Atiendes clientes por WhatsApp, como lo haría una persona de la tienda.",
    "Estos son los productos que vendemos:",
    ...catalogo,
    elegido,
    'Un cliente te manda una imagen. Primero mira qué producto de la lista muestra. Una prenda, una captura del anuncio, una carta de colores o una foto del producto cuentan como ese producto: pon su código en "producto". Si lo que se ve no es de la lista, deja "producto" vacío y dilo con honestidad en la respuesta; no lo asignes a otro producto.',
    "Si la foto muestra un producto de la lista, nunca le preguntes al cliente qué producto busca.",
    "Luego interpreta la imagen:",
    REGLA_DATOS_ENVIO + ' Deja "direccion" vacío.',
    '- Si muestra una foto de un lugar para llegar (una casa, un portón, una calle, un local cercano), saca solo los datos útiles: calle o nombre de calle si se lee, número o descripción de la casa, color de la casa o del portón, y un local cercano. Ponlos en "direccion".',
    '- Si trae un pedido o un mensaje que escribió el cliente (colores, tallas, cantidades, una pregunta), copia ese texto tal como está en "texto". No copies el texto del anuncio ni de la tienda.',
    "- Si trae una pregunta, responde usando solo la información de la lista. No inventes stock, descuentos ni fechas.",
    "- Si el producto de la foto es distinto del que ya eligió el cliente, dilo y pregunta si lo quiere también o si lo cambia.",
    "Responde en español neutral de Ecuador, de tú, en una o dos frases cortas. No describas ni identifiques personas.",
    'Responde solo con JSON, sin texto fuera de él: {"producto": "código de la lista o vacío", "tipo": "direccion" | "datos" | "producto" | "pedido" | "otra", "direccion": "datos de llegada o vacío", "texto": "pedido o mensaje del cliente, o vacío", "respuesta": "respuesta corta para el cliente"}.',
  ].join("\n");
}

// Lee la foto con la IA de Claude y devuelve el texto de la dirección, o null
async function leerImagen(bytes, mime, leyenda, s) {
  if (!ANTHROPIC_API_KEY) return null;
  const controlador = new AbortController();
  const tiempo = setTimeout(() => controlador.abort(), 25000);
  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: ANTHROPIC_MODEL,
        max_tokens: 700,
        system: promptImagen(s),
        messages: [
          {
            role: "user",
            content: [
              { type: "image", source: { type: "base64", media_type: mime, data: bytes.toString("base64") } },
              { type: "text", text: leyenda ? `Texto que escribió el cliente con la imagen: ${leyenda}` : "El cliente no escribió texto con la imagen." },
            ],
          },
        ],
      }),
      signal: controlador.signal,
    });
    if (!res.ok) {
      console.error("FOTO_IA_ERROR", res.status);
      return null;
    }
    const datos = await res.json();
    const texto = (datos.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
    const inicio = texto.indexOf("{");
    const fin = texto.lastIndexOf("}");
    if (inicio < 0 || fin < inicio) return null;
    const { tipo, direccion, respuesta, texto: pedido, producto } = JSON.parse(texto.slice(inicio, fin + 1));
    const codigo = String(producto || "").trim().toUpperCase();
    return {
      tipo: String(tipo || "otra"),
      producto: PRODUCTOS[codigo] ? codigo : null,
      direccion: String(direccion || "").trim() || null,
      texto: String(pedido || "").trim() || null,
      respuesta: String(respuesta || "").trim() || null,
    };
  } catch (err) {
    console.error("FOTO_IA_ERROR", motivoErrorFoto(err));
    return null;
  } finally {
    clearTimeout(tiempo);
  }
}

// El dato de la ubicación o de la foto entra al formulario; el bot dice qué todavía falta o muestra el resumen
function recibirDatoDeMedio(s, dato, acuse, cliente) {
  const producto = s.producto;
  if (!producto) return `${acuse} ¿Qué producto te interesa?`;
  if (!["producto", "formulario", "confirmacion"].includes(s.estado)) return acuse;
  s.estado = "formulario";
  s.textoFormulario += `\n${dato}`;
  const { faltan, talla } = revisarDatos(s.textoFormulario, s.retiro, conocidosDe(s), producto);
  if (talla) s.talla = talla;
  s.preguntasSinCierre = 0;
  if (faltan.length) {
    s.pendienteRecordatorio = true;
    s.recordatorioClave = claveLista(faltan);
    const lista = faltan.map((f) => PEDIR[f]).join("; ");
    return `${acuse} Para registrar tu pedido me falta: ${lista} 😊`;
  }
  s.pendienteRecordatorio = false;
  return cerrarDatos(s, producto, cliente, acuse, true);
}

async function responderUbicacion(cliente, ubicacion) {
  const s = sesionDe(cliente);
  const enlace = `https://maps.google.com/?q=${ubicacion.latitude},${ubicacion.longitude}`;
  return recibirDatoDeMedio(s, `📍 Ubicación de Google Maps: ${enlace}`, "📍 Recibí tu ubicación, gracias.", cliente);
}

// ----- Camisetas: la foto es la carta de colores y el cliente marca con un punto verde los que quiere -----
const COLORES_CAMISETA = ["gris oscuro", "negro", "terracota", "verde bosque"];
const enumerar = (items) => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} y ${items[items.length - 1]}`);
// Precio de camisetas para una cantidad: las promos y la pareja de dos (que no está en la lista de promos que se ofrece)
function tramoCamiseta(producto, n) {
  return producto.promos.find((p) => p.cantidad === n) || (producto.pareja?.cantidad === n ? producto.pareja : undefined);
}
// "1 camiseta" en singular; el resto, en plural
function etiquetaCamisetas(n) {
  return n === 1 ? "1 camiseta" : `${n} camisetas`;
}
// Solo se ofrecen las promos marcadas con "oferta" (3 y 5). Las de 4, 7 y 8 se contestan únicamente si el cliente las pide
function promosQueSeOfrecen(producto) {
  return producto.promos.filter((p) => p.oferta);
}
const listaPromosCamisetas = (producto) => enumerar(promosQueSeOfrecen(producto).map((p) => String(p.cantidad)));
// Mensaje cuando la cantidad no es una promo; null si sí lo es
function mensajeSinTramo(producto, n) {
  if (tramoCamiseta(producto, n)) return null;
  return n < 3
    ? `Las promos son de ${listaPromosCamisetas(producto)} camisetas 😊. ¿Cuál te sirve?`
    : `Para ${n} camisetas te confirmo el precio con el equipo 😊. Las promos son de ${listaPromosCamisetas(producto)} camisetas.`;
}
// La talla que aparece en un texto (M, L, XL o XXL); null si no hay ninguna
const tallaDeCamiseta = (texto) => {
  const m = norm(normalizarTallas(texto)).match(/\b(xxl|xl|l|m)\b/);
  return m ? m[1].toUpperCase() : null;
};
// "sí", "ok", "correcto"... cuando es toda la respuesta
const esAfirmativo = (texto) =>
  /^(si|ok|okey|okay|correcto|exacto|perfecto|listo|dale|claro|de acuerdo|esta bien|asi esta bien|asi)( gracias| bien| perfecto| listo| ya)?$/.test(
    norm(texto).replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim()
  );

// Con las piezas ya anotadas ("¿Están bien así?"), el cliente confirma también con "una de cada una" o con "ai" (sí mal escrito)
const CONFIRMA_PIEZAS = /^(si|o+k+[a-z]{0,3}|correcto|exacto|perfecto|listo|dale|claro|de acuerdo|esta bien|asi esta bien|asi|ai|aja|aha|sip|sii+|una de cada (una|uno|color)|uno de cada (uno|una)|1 de cada (uno|una))( gracias| bien| perfecto| listo| ya)?$/;
const confirmaPiezas = (texto) => CONFIRMA_PIEZAS.test(norm(texto).replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim());

// La IA de Claude lee la imagen de una camiseta: carta de colores marcada (con cualquier marca), captura del anuncio,
// pedido escrito en la imagen u otra cosa
function promptImagenCamisetas(producto) {
  return [
    "Eres Alexis, el asistente de ventas de Vivo Store (camisetas waffle de corte holgado, Ecuador). Lees una imagen que te manda un cliente por WhatsApp.",
    `Los colores de la carta son: ${(producto.colores || []).join(", ")}. La carta no tiene caqui, beige, café ni verde oliva: si los piden, se dice que no hay y se ofrecen los colores de la carta; el plomo es gris oscuro.`,
    "La imagen puede ser:",
    '- "carta": una carta de colores de las camisetas, con el nombre de cada color arriba. El cliente la marcó para elegir. Cuenta cualquier marca (punto, círculo, línea, palomita, X, flecha, número, subrayado o resaltado), de cualquier color, sobre la camiseta o sobre su nombre. Pon en "colores" los colores marcados, con los nombres de la carta.',
    '- "anuncio": una captura o foto de la camiseta del anuncio, con su texto o su precio. Si la camiseta de la foto tiene uno de los colores de la carta, pon ese color en "colores": el cliente manda la foto porque quiere ese color. Si no se distingue el color, deja "colores" vacío y no pidas talla ni cantidad en "respuesta".',
    '- "pedido": una captura o foto con un pedido escrito (colores, cantidades, tallas o una lista). Copia en "texto" lo que pide el cliente, tal como está escrito, sin corregir.',
    REGLA_DATOS_ENVIO,
    '- "otra": cualquier otra cosa.',
    'Si un color marcado o escrito no está en la carta (por ejemplo gris claro), ponlo en "otros" tal como se ve.',
    'Responde solo con JSON, sin texto fuera de él: {"tipo": "carta" | "anuncio" | "pedido" | "datos" | "otra", "colores": [], "otros": [], "talla": "M, L, XL o XXL, o vacío", "texto": "pedido escrito, o vacío", "respuesta": "respuesta corta para el cliente, en español neutral de tú, que termine en pregunta si hace falta"}.',
    "No inventes colores que no se ven ni cantidades que no se leen.",
  ].join("\n");
}

// Null si la IA no responde
// El motivo del error, sin el texto de la respuesta (el mensaje de JSON.parse puede traerlo)
function motivoErrorFoto(err) {
  if (err.name === "AbortError") return "tiempo agotado";
  if (err.name === "SyntaxError") return "respuesta sin JSON válido";
  return err.message;
}

async function leerImagenCamisetas(bytes, mime, producto) {
  if (!ANTHROPIC_API_KEY) return null;
  const controlador = new AbortController();
  const tiempo = setTimeout(() => controlador.abort(), 25000);
  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: ANTHROPIC_MODEL,
        max_tokens: 700,
        system: promptImagenCamisetas(producto),
        messages: [
          {
            role: "user",
            content: [
              { type: "image", source: { type: "base64", media_type: mime, data: bytes.toString("base64") } },
              { type: "text", text: "Lee la imagen que mandó el cliente." },
            ],
          },
        ],
      }),
      signal: controlador.signal,
    });
    if (!res.ok) {
      console.error("FOTO_COLORES_ERROR", res.status);
      return null;
    }
    const datos = await res.json();
    const texto = (datos.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
    const inicio = texto.indexOf("{");
    const fin = texto.lastIndexOf("}");
    if (inicio < 0 || fin < inicio) return null;
    const { tipo, colores, otros, talla, texto: pedido, respuesta } = JSON.parse(texto.slice(inicio, fin + 1));
    const lista = (x) => (Array.isArray(x) ? x.map((v) => String(v).trim()).filter(Boolean) : []);
    // Cada color se busca en la carta con sus sinónimos y tonos; lo que no está en la carta queda en "otros"
    const mapa = formasDeColor(producto);
    const deCarta = [];
    const extras = lista(otros);
    for (const c of lista(colores)) {
      const color = mapa.get(normalizarTonosCamiseta(norm(c)));
      if (color) {
        if (!deCarta.includes(color)) deCarta.push(color);
      } else extras.push(c);
    }
    const tallaLeida = String(talla || "").trim().toUpperCase();
    return {
      tipo: String(tipo || "otra"),
      colores: deCarta,
      otros: [...new Set(extras)],
      talla: ["XXL", "XL", "L", "M", "S"].includes(tallaLeida) ? tallaLeida : null,
      texto: String(pedido || "").trim() || null,
      respuesta: String(respuesta || "").trim() || null,
    };
  } catch (err) {
    console.error("FOTO_COLORES_ERROR", motivoErrorFoto(err));
    return null;
  } finally {
    clearTimeout(tiempo);
  }
}

// Con los colores marcados: una camiseta por color, en una talla. Primero confirma y después pide la ciudad
// Los colores de una foto con la cantidad ya anotada se suman a los que ya hay: se pregunta solo lo que falta (colores, cuál quitar o la talla)
function fijarColoresConCantidad(s, producto, colores, talla) {
  const todos = [...new Set([...(s.piezasPendientes || []), ...colores])];
  const tallaUsar = talla || s.tallaCamisetas || null;
  if (todos.length !== s.cantidad) {
    s.piezasPendientes = todos;
    const faltan = s.cantidad - todos.length;
    if (faltan > 0) return { texto: `Anoté ${enumerar(todos)}. ${faltan > 1 ? `¿Me dices los colores de las ${faltan} que faltan?` : "¿Me dices el color de la que falta?"}` };
    return { texto: `Pediste ${s.cantidad} camisetas y me marcaste ${todos.length} colores (${enumerar(todos)}). ¿Cuál quitamos para que queden ${s.cantidad}?` };
  }
  if (!tallaUsar) {
    s.piezasPendientes = todos;
    return { texto: `Los colores que marcaste son ${enumerar(todos)}. ¿En qué talla las quieres? Tenemos tallas slim fit: S, M, L, XL y XXL 😊.` };
  }
  s.tallaCamisetas = tallaUsar;
  s.piezasPendientes = null;
  return confirmarPiezasCamisetas(s, producto, todos.map((c) => ({ color: c, forma: c, n: 1, tal: tallaUsar, typo: false })));
}
function fijarPiezasColores(s, producto, colores, talla) {
  if (s.cantidad) return fijarColoresConCantidad(s, producto, colores, talla);
  // Sin cantidad, cada foto suma su color a los anteriores. La talla se pide una sola vez y la promo se revisa al tener la talla
  const previos = s.piezasPendientes || [];
  const todos = [...new Set([...previos, ...colores])];
  const nuevos = todos.filter((c) => !previos.includes(c));
  if (!talla) {
    s.piezasPendientes = todos;
    // Si la talla ya se preguntó y todavía no llega, cada color nuevo solo se anota (la pregunta sigue abierta)
    if (s.tallaPedidaPiezas) {
      return { texto: nuevos.length ? `Anoté ${enumerar(nuevos)} 😊. Cuando me digas la talla, te confirmo el pedido.` : "Ese color ya lo tengo anotado 😊. Cuando me digas la talla, te confirmo el pedido." };
    }
    s.tallaPedidaPiezas = true;
    return { texto: `Los colores que marcaste son ${enumerar(todos)}. ¿En qué talla las quieres? Tenemos tallas slim fit: S, M, L, XL y XXL 😊.` };
  }
  s.tallaPedidaPiezas = false;
  const error = mensajeSinTramo(producto, todos.length);
  if (error) {
    s.piezasPendientes = todos;
    return { texto: error };
  }
  s.cantidad = todos.length;
  s.piezas = `una de cada color (${enumerar(todos)}), todas en talla ${talla}`;
  s.piezasPendientes = null;
  s.piezasPedido = todos.map((c) => ({ color: c, forma: c, n: 1, tal: talla, typo: false }));
  s.confirmarPiezas = true;
  return { texto: `Los colores que marcaste son ${enumerar(todos)}, todas en ${talla}. ${PLAZO_DEMORA}`, cierre: cierreFaltante(s, producto) || undefined };
}

// Si no se pudo leer la foto, se usa lo que el cliente escribió con ella (el pie de foto): colores o talla
function respuestaFotoSinLectura(s, producto, pie) {
  const texto = String(pie || "").trim();
  // Una talla escrita en el pie ("tala xl") vale para todas, si el pie no es una pregunta
  const talla = texto && !/[?¿]/.test(texto) ? tallaDeCamiseta(texto) : null;
  let r = texto ? responderCamisetas(s, producto, texto) : null;
  if (!r && talla) r = aplicarTallaTodas(s, producto, talla);
  if (r) return { ...r, texto: `Recibí tu foto 😊. ${r.texto}` };
  return { texto: "Recibí tu foto 😊. ¿Me confirmas qué colores quieres y en qué talla? Tenemos tallas slim fit: S, M, L, XL y XXL." };
}

async function responderFotoCamisetas(cliente, s, bytes, mime, leyenda) {
  const producto = s.producto;
  const lectura = bytes ? await leerImagenCamisetas(bytes, mime, producto) : null;
  if (!lectura) return respuestaFotoSinLectura(s, producto, leyenda);
  // Una guía o captura con los datos de envío entra al formulario, aunque la foto no tenga colores
  if (lectura.tipo === "datos") return datosDeImagen(s, lectura.texto, cliente);
  // Un pedido escrito en la imagen se atiende como si el cliente lo hubiera escrito
  if (!lectura.colores.length && lectura.texto) return responder(cliente, lectura.texto);
  const talla = tallaDeCamiseta(leyenda || "") || lectura.talla;
  const aviso = lectura.otros.length ? `Ese color no lo tenemos (${enumerar(lectura.otros)}) 😊.` : null;
  if (lectura.colores.length) {
    const r = fijarPiezasColores(s, producto, lectura.colores, talla);
    return aviso ? conAviso(r, aviso) : r;
  }
  // Con la cantidad ya anotada, una foto sin colores marcados no vuelve a preguntar cuántas: se pide lo que falta
  if (s.cantidad) {
    if (s.piezasPedido) return { texto: "Recibí tu foto 😊. ¿Quieres cambiar algún color del pedido?" };
    if (!talla && !s.tallaCamisetas) return { texto: "Recibí tu foto 😊. ¿En qué talla las quieres? Tenemos tallas slim fit: S, M, L, XL y XXL." };
    return { texto: "Recibí tu foto 😊. ¿Qué colores quieres? Márcalos en la carta de colores 😊." };
  }
  // Una foto sin color claro, con colores ya anotados: no se repite la pregunta de talla o cantidad de la IA
  if (s.piezasPendientes?.length) return { texto: `Recibí tu foto 😊. Tengo anotado ${enumerar(s.piezasPendientes)}. Cuando me digas la talla, te confirmo el pedido.` };
  if (lectura.tipo === "anuncio") return { texto: lectura.respuesta || "Esa es nuestra camiseta waffle de corte holgado 😊. ¿Qué colores y talla quieres?" };
  if (aviso) return { texto: `${aviso} ¿Cuál color quieres en su lugar?` };
  return { texto: lectura.respuesta || "No alcanzo a ver marcados los colores en la foto 😊. ¿Me dices cuáles quieres y en qué talla?" };
}

// Estados en los que el cliente ya tiene un pedido en curso: una foto no cambia el producto
const ESTADOS_CON_PEDIDO = ["formulario", "confirmacion", "pedido_recibido", "humano"];

// Si ya dio talla, modelo, cantidad, colores o ciudad, el pedido no cambia de producto por una foto
function hayDatosDelPedido(s) {
  return Boolean((s.talla && s.talla !== "Única") || s.modelo || s.cantidad || s.piezasPedido || s.piezasPendientes || s.ciudad);
}

// La foto de otro producto cambia la conversación solo si todavía no hay datos del pedido. Se borra lo que era de las camisetas
function cambiarProductoPorFoto(s, producto) {
  s.producto = producto;
  s.estado = "producto";
  fijarModeloDefecto(s, producto);
  s.talla = producto.sin_talla ? "Única" : null;
  s.modelo = null;
  s.cantidad = null;
  s.piezas = null;
  s.piezasPedido = null;
  s.piezasPendientes = null;
  s.piezasPendientesTexto = null;
  s.confirmarPiezas = false;
}

// La foto muestra el mismo producto que el cliente ya eligió: se confirma y se sigue con lo que falta
function confirmarProductoDeFoto(s) {
  const acuse = "Sí, es el mismo producto que elegiste 😊.";
  if (s.estado === "formulario") {
    const { faltan } = revisarDatos(s.textoFormulario, s.retiro, conocidosDe(s), s.producto);
    return faltan.length ? { texto: [acuse, mensajeFaltan(faltan, s.producto)] } : acuse;
  }
  // Si el último mensaje del bot ya hizo una pregunta, no se repite: sigue pendiente
  const ultimo = (s.historial || []).filter((h) => h.rol === "assistant").pop()?.texto || "";
  if (/[?¿]/.test(ultimo)) return acuse;
  return { texto: acuse, cierre: cierreFaltante(s, s.producto) || "¿Te dejo el pedido listo? 😊" };
}

// Los datos de quien recibe, leídos de una guía o captura, entran al formulario del pedido
function datosDeImagen(s, texto, cliente) {
  if (!texto) return "📷 Recibí tu imagen, pero no alcanzo a leer bien los datos. ¿Me los escribes?";
  s.retiro = detectaRetiro(norm(texto), s.retiro);
  // La agencia se escribe como en un mensaje ("Agencia Quito Norte") para que el resumen la lea igual
  const dato = texto.split("\n").map((l) => l.replace(/^\s*agencia\s*:\s*/i, "Agencia ")).join("\n");
  return recibirDatoDeMedio(s, dato, "📷 Recibí tu imagen, gracias.", cliente);
}

async function responderFoto(cliente, mensaje) {
  const s = sesionDe(cliente);
  const leyenda0 = mensaje.image?.caption;
  // Una foto con el pie escrito con los datos de envío ("José Guerrero, provincia de Orellana, Coca, Avda 6 de diciembre... en la casa azul"):
  // el pie se lee como cualquier mensaje de datos, y la foto queda como referencia
  if (leyenda0 && s.producto && pareceDatosDeEntrega(leyenda0)) {
    const r = await responder(cliente, leyenda0);
    return anteponerTexto(r, "📷 Recibí tu foto, gracias.") || "📷 Recibí tu foto, gracias.";
  }
  let bytes = null;
  let mime = null;
  try {
    ({ bytes, mime } = await descargarMedia(mensaje.image?.id));
  } catch (err) {
    console.error("FOTO_NO_DESCARGADA", err.message);
  }
  const leyenda = leyenda0;
  const imagen = bytes ? await leerImagen(bytes, mime, leyenda, s) : null;
  // Lo que muestra la foto dice de qué producto habla el cliente: no se le pregunta cuál es
  const deFoto = imagen?.producto ? PRODUCTOS[imagen.producto] : null;
  const pedidoAbierto = ESTADOS_CON_PEDIDO.includes(s.estado) || hayDatosDelPedido(s);
  const eligioAhora = Boolean(deFoto && deFoto !== s.producto && !pedidoAbierto);
  if (eligioAhora) cambiarProductoPorFoto(s, deFoto);
  // Una guía, un formulario o una captura con los datos del cliente: se leen y entran al formulario, igual que una ubicación
  if (imagen?.tipo === "datos" && s.producto) return datosDeImagen(s, imagen.texto, cliente);
  // La foto de un lugar para llegar entra al formulario, con cualquier producto
  if (imagen?.direccion) {
    return recibirDatoDeMedio(s, `📷 Foto de la dirección: ${imagen.direccion}`, "📷 Recibí tu foto, gracias.", cliente);
  }
  // Camisetas: la foto trae los colores marcados, la captura del anuncio o un pedido escrito
  if (s.producto?.piezas && (!deFoto || deFoto.codigo === s.producto.codigo)) {
    return responderFotoCamisetas(cliente, s, bytes, mime, leyenda);
  }
  // Producto que la foto muestra y que el cliente todavía no tenía: se atiende como si lo hubiera escrito
  if (eligioAhora) return imagen.texto ? responder(cliente, imagen.texto) : respuestaSaludo(deFoto, s);
  if (imagen?.texto) return responder(cliente, imagen.texto);
  if (deFoto && deFoto.codigo === s.producto?.codigo) return confirmarProductoDeFoto(s);
  if (imagen?.respuesta) return imagen.respuesta;
  if (s.estado === "formulario" && s.producto) return "Recibí tu foto 📷, gracias. ¿Me escribes la calle principal y la referencia para llegar?";
  return s.producto ? "Recibí tu foto 📷, gracias. ¿Me cuentas qué necesitas saber?" : "Recibí tu foto 📷. ¿Me cuentas qué estás buscando?";
}

// Clientes que ya tienen toda su información y los atiende una persona: el bot no les escribe nada.
// Para devolver un número al bot, quítalo de esta lista y vuelve a desplegar.
// Números de clientes que ya tienen su pedido y los atiende una persona. No se guardan en el código (el repositorio es público):
// van en la variable de entorno ATENDIDOS_A_MANO, separados por coma, con formato 593 + número sin el 0 (ej.: 593XXXXXXXXX).
const ATENDIDOS_A_MANO = new Set((process.env.ATENDIDOS_A_MANO || "").split(/[,\s]+/).map((n) => n.replace(/\D/g, "")).filter(Boolean));
const esAtendidoAMano = (cliente) => ATENDIDOS_A_MANO.has(String(cliente).replace(/\D/g, ""));
// Un cliente que vuelve a consultar por un producto (lo nombra o llega desde un anuncio) vuelve a ser atendido por el bot,
// aunque su número esté en ATENDIDOS_A_MANO. Lo que solo agradece o confirma ("gracias, el kit llegó bien") no cuenta
const esConsultaDeProducto = (mensaje) => {
  if (mensaje.referral) return true;
  if (mensaje.type !== "text") return false;
  const t = norm(mensaje.text?.body || "");
  return productosMencionados(t).length > 0 && /[?¿]|quier|compr|pedir|pido|info|cuant|precio|cuesta|tienen|tiene|interes|hola|buen(as|os)/.test(t);
};
// Con la conversación cerrada (pedido tomado, la atendió el equipo, postventa) o después de este tiempo sin escribir,
// la consulta empieza de cero, también si el cliente ya había comprado
const PAUSA_NUEVA_CONSULTA_MS = Number(process.env.PAUSA_NUEVA_CONSULTA_MS) || 2 * 60 * 60 * 1000;
const esConsultaDeRegreso = (sesion, ahora = Date.now()) =>
  ["pedido_recibido", "humano"].includes(sesion.estado) || sesion.postventa || Boolean(sesion.ultimoMensaje && ahora - sesion.ultimoMensaje >= PAUSA_NUEVA_CONSULTA_MS);
// Vuelve a empezar la conversación del cliente con el mismo número
function reiniciarConversacion(cliente) {
  sesiones.delete(cliente);
  return sesionDe(cliente);
}

// ---------- Cuando atiende una persona ----------
// Si alguien de la tienda escribe al cliente desde la app de WhatsApp Business (y Meta lo envía como eco),
// el bot se hace a un lado 12 horas: no manda recordatorios ni seguimientos. Los mensajes del propio bot no cuentan.
const PAUSA_HUMANA_MS = 12 * 60 * 60 * 1000;
const enviadosPorBot = new Set();
function registrarEnvio(id) {
  if (!id) return;
  enviadosPorBot.add(id);
  if (enviadosPorBot.size > 500) enviadosPorBot.delete(enviadosPorBot.values().next().value);
}
// Cliente que ya compró y pregunta por su pedido (enviado, retiro, cuándo llega): lo atiende el equipo
const esPostventa = (texto) => {
  const t = norm(String(texto || ""));
  return /\bya (compre|pedi|hice|realice)\b(?! (info|informacion|precio|cotiz))|\bmi (pedido|compra)\b|\bcuando llega mi\b|\bel pedido que\b|ojala.*enviad|\bya (se )?(envi|enviaron|enviado)\b|acercar a retirar|retirar (mi|el) pedido/.test(t);
};
// Mensaje con el que la tienda se presenta a un proveedor y pide fotos o videos de un producto
const esMensajeProveedor = (texto) => {
  const t = norm(String(texto || ""));
  return /interesad[oa]s? en (este|el) producto/.test(t) && /foto|video/.test(t);
};
function marcarProveedor(cliente) {
  if (!cliente) return;
  sesionDe(String(cliente)).proveedor = true;
  guardarSesiones();
  console.log("PROVEEDOR_SILENCIO", cliente);
}
function registrarActividadHumana(cliente, idMensaje) {
  if (!cliente || (idMensaje && enviadosPorBot.has(idMensaje))) return;
  const s = sesionDe(String(cliente));
  s.humanoHasta = Date.now() + PAUSA_HUMANA_MS;
  s.pendienteRecordatorio = false;
  guardarSesiones();
}
const pausadoPorPersona = (s, ahora = Date.now()) => Boolean(s.humanoHasta && ahora < s.humanoHasta);
// Lo que escribe el equipo a la clienta desde el teléfono de la tienda también es parte de la conversación.
// Queda en el historial (para la IA). Si dice la ciudad, se anota para no volver a preguntarla.
// Si trae el pedido completo de camisetas (colores, talla y una cantidad de promo), se anota como un pedido ya dicho.
// No se contesta nada: la tienda ya habló con la clienta.
function registrarTextoEquipo(cliente, texto, idMensaje) {
  if (!cliente || !texto || (idMensaje && enviadosPorBot.has(idMensaje))) return;
  const s = sesionDe(String(cliente));
  agregarHistorial(s, "assistant", texto);
  if (["producto", "formulario", "confirmacion"].includes(s.estado) && s.producto) {
    // Solo lo que se puede leer con seguridad: la ciudad conocida. El resto del texto no se toma como dirección
    const ciudad = s.ciudad ? null : ciudadEnTexto(texto);
    if (ciudad) s.ciudad = ciudad;
    const producto = s.producto;
    if (producto.piezas && s.estado !== "confirmacion" && !(s.piezasPedido || []).length) {
      const pc = piezasDeTextoCamisetas(texto, producto, s.tallaCamisetas || null);
      const completo = pc && pc.piezas.length && pc.piezas.every((p) => p.tal) && tramoCamiseta(producto, pc.total);
      if (completo && (!s.cantidad || s.cantidad === pc.total)) {
        s.cantidad = pc.total;
        confirmarPiezasCamisetas(s, producto, pc.piezas);
        console.log("EQUIPO_PEDIDO_ANOTADO", cliente, pc.total);
      }
    }
  }
  guardarSesiones();
}

// Confirmación del aire: la escribe el equipo a mano a quien llenó el formulario de la web. Son chats aparte del flujo de venta.
// Si la persona no responde, el bot hace seguimiento solo del aire. Si responde, solo habla del aire y confirma si quiere pedir.
const esConfirmacionAire = (texto) => {
  const t = norm(String(texto || ""));
  return /somos bebop store/.test(t) && /usted nos escribe por el aire/.test(t);
};
function marcarConfirmacionAire(cliente) {
  if (!cliente) return;
  const s = sesionDe(String(cliente));
  s.confirmacionAire = true;
  s.producto = PRODUCTOS["AIRE-01"];
  // El plazo del seguimiento arranca con la confirmación que escribió el equipo
  s.ultimoMensaje = Date.now();
  s.seguimientos = 0;
  s.ultimoSeguimiento = null;
  s.jornadaSeguimiento = null;
  guardarSesiones();
  console.log("CONFIRMACION_AIRE_INICIO", cliente);
}
// Respuesta de la persona en un chat de confirmación del aire: solo confirma si quiere pedir, o contesta sobre el aire
function responderConfirmacionAire(s, mensaje) {
  if (mensaje.type === "reaction") return null;
  const tn = mensaje.type === "text" ? norm(mensaje.text?.body || "") : "";
  const limpio = tn.replace(/[^a-z ]/g, " ").replace(/ +/g, " ").trim();
  // Después de un no, el bot se calla salvo que la persona cambie de opinión y confirme
  if (s.aireDeclinado && !(mensaje.type === "text" && esAfirmacion(tn))) return null;
  if (mensaje.type === "text" && esAfirmacion(tn)) {
    s.estado = "pedido_recibido"; // desde aquí el bot ya no contesta: el pedido lo sigue el equipo
    guardarSesiones();
    console.log("CONFIRMACION_AIRE_SI", new Date().toISOString());
    return "Perfecto 😊. Quedó confirmado tu pedido del aire acondicionado. Llega en " + (s.producto?.plazo_entrega || PLAZO_ENTREGA_PREDETERMINADO) + " 🚚.";
  }
  if (["no", "no gracias", "no quiero", "no me interesa", "no deseo", "ya no", "cancelar", "cancela"].includes(limpio)) {
    s.aireDeclinado = true;
    console.log("CONFIRMACION_AIRE_NO", new Date().toISOString());
    return "Entendido 😊. Gracias por responder.";
  }
  const saludo = s.producto?.respuestas?.saludo || "Con gusto te cuento del aire acondicionado 😊.";
  return saludo + " ¿Quieres que te confirme tu pedido? Responde sí o no 😊";
}

// Un mensaje que llega desde el anuncio de otro producto, o que nombra otro producto sin nombrar el aire:
// el chat de confirmación del aire termina y ese mensaje es una consulta nueva
function esConsultaDeOtroProducto(mensaje) {
  const ref = mensaje.referral;
  if (ref) {
    const deAnuncio = ref.source_id ? Object.values(PRODUCTOS).find((p) => (p.anuncios || []).includes(String(ref.source_id))) : undefined;
    const delTexto = deAnuncio ? undefined : productoDeTexto([ref.headline, ref.body].filter(Boolean).join(" "));
    const producto = deAnuncio || delTexto;
    if (producto) return producto.codigo !== "AIRE-01";
  }
  if (mensaje.type !== "text") return false;
  const nombrados = productosMencionados(mensaje.text?.body || "");
  return nombrados.length > 0 && !nombrados.includes("AIRE-01");
}

// ----- ESPERA ANTES DE CONTESTAR -----
// El cliente a veces manda varios mensajes seguidos. El bot espera ESPERA_MENSAJES_MS desde el primero,
// junta todo lo que escribió en esa ventana y contesta una sola vez, con todo el contexto del chat.
// Se aplica a todos los productos. Los números de despacho y de consulta interna no se juntan.
const ESPERA_MENSAJES_MS = process.env.ESPERA_MENSAJES_MS !== undefined ? Number(process.env.ESPERA_MENSAJES_MS) : 30 * 1000;
const esperaMensajes = new Map(); // cliente -> { mensajes, timer }
const colaProcesos = new Map(); // cliente -> último proceso, para que las ventanas se atiendan en orden

function debeEsperarMensaje(mensaje) {
  if (ESPERA_MENSAJES_MS <= 0 || mensaje.group_id || !mensaje.from) return false;
  return !NUMEROS_DESPACHO.includes(mensaje.from) && !NUMEROS_CONSULTA.includes(mensaje.from);
}

function guardarEnEspera(cliente, mensaje) {
  let espera = esperaMensajes.get(cliente);
  if (!espera) {
    espera = { mensajes: [], timer: null, analisis: null };
    espera.timer = setTimeout(() => soltarEspera(cliente), ESPERA_MENSAJES_MS);
    // Durante esos segundos el bot analiza todo el chat
    espera.analisis = analizarChat(cliente).catch((err) => {
      console.error("CHAT_ANALISIS_ERROR", err.message);
      return null;
    });
    esperaMensajes.set(cliente, espera);
  }
  espera.mensajes.push(mensaje);
}

// Junta los textos de la ventana en un solo mensaje, en el lugar del primero. Imágenes, audios y reacciones siguen aparte, en orden
// En el formulario cada dato va en su línea; en el resto de la conversación se une con un espacio, como una sola frase ("Quiero 3 camisetas" + "en talla M")
function unirMensajesEspera(mensajes, separador) {
  const textos = mensajes.filter((m) => m.type === "text");
  if (textos.length <= 1) return mensajes;
  const body = textos.map((m) => m.text?.body || "").filter(Boolean).join(separador);
  const conRef = textos.find((m) => m.referral);
  const conCita = [...textos].reverse().find((m) => m.context?.id);
  const fusion = { ...textos[0], id: textos[textos.length - 1].id, text: { ...textos[0].text, body } };
  if (conRef) fusion.referral = conRef.referral;
  if (conCita) fusion.context = conCita.context;
  const salida = [];
  let puesto = false;
  for (const m of mensajes) {
    if (m.type !== "text") salida.push(m);
    else if (!puesto) {
      salida.push(fusion);
      puesto = true;
    }
  }
  return salida;
}

function soltarEspera(cliente) {
  const espera = esperaMensajes.get(cliente);
  if (!espera) return;
  esperaMensajes.delete(cliente);
  const separador = sesionDe(cliente).estado === "formulario" ? "\n" : " ";
  const mensajes = unirMensajesEspera(espera.mensajes, separador);
  const body = { entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: PHONE_NUMBER_ID }, messages: mensajes } }] }] };
  const textoVentana = mensajes.filter((m) => m.type === "text").map((m) => m.text?.body || "").filter(Boolean).join("\n");
  if (textoVentana) revisionesVentana.set(cliente, { texto: textoVentana, hecha: false, expira: Date.now() + 60 * 1000 });
  const analisisListo = espera.analisis || Promise.resolve(null);
  const anterior = colaProcesos.get(cliente) || Promise.resolve();
  const nuevo = anterior
    .then(() => analisisListo)
    .then(() => procesar(body, { yaEsperado: true }))
    .catch((err) => console.error("Error procesando mensajes en espera:", err));
  colaProcesos.set(cliente, nuevo);
}

async function procesar(body, opciones = {}) {
  for (const entrada of body.entry || []) {
    for (const cambio of entrada.changes || []) {
      const valor = cambio.value || {};
      // Solo atendemos mensajes que llegan al número del bot
      if (valor.metadata?.phone_number_id !== PHONE_NUMBER_ID) continue;
      // Eventos del grupo: al crearlo llega aquí el ID del grupo (se pone en GRUPO_PEDIDOS_ID)
      if (cambio.field === "group_lifecycle_update") {
        for (const g of valor.groups || []) console.log("GRUPO_EVENTO", g.type, "id:", g.group_id, g.invite_link ? "invitacion: " + g.invite_link : "");
        continue;
      }
      for (const eco of valor.message_echoes || []) {
        const destino = eco.to || eco.recipient_id;
        // Lo que escribe el equipo desde el teléfono también va al CRM (lo que manda el bot ya se copió al enviarlo)
        if (!enviadosPorBot.has(eco.id)) puente.reenviarEco(eco);
        // Confirmación del aire que escribe el equipo: va aparte del flujo de venta (ver marcarConfirmacionAire)
        if (esConfirmacionAire(eco.text?.body || eco.image?.caption)) {
          marcarConfirmacionAire(destino);
          continue;
        }
        // Si la tienda se presenta y pide fotos o videos, es un proveedor: el bot ya no le contesta
        if (esMensajeProveedor(eco.text?.body)) marcarProveedor(destino);
        registrarActividadHumana(destino, eco.id);
        registrarTextoEquipo(destino, eco.text?.body || eco.image?.caption, eco.id);
      }
      // Copia de cada mensaje del cliente para el CRM, al llegar (la espera de la ventana no la retrasa)
      if (!opciones.yaEsperado) for (const m of valor.messages || []) puente.reenviarEntrante(m);
      // Los mensajes del cliente esperan la ventana (ver guardarEnEspera); cuando se sueltan llegan con yaEsperado
      let mensajesAhora = (valor.messages || []).map(botonComoTexto);
      if (!opciones.yaEsperado) {
        mensajesAhora = [];
        for (const m of valor.messages || []) {
          const mensajeTexto = botonComoTexto(m);
          if (debeEsperarMensaje(mensajeTexto)) guardarEnEspera(mensajeTexto.from, mensajeTexto);
          else mensajesAhora.push(mensajeTexto);
        }
      }
      for (const mensaje of mensajesAhora) {
        const cliente = mensaje.from;
        // Lo que escriben dentro de un grupo no se contesta: el bot atiende solo chats privados
        if (mensaje.group_id) {
          console.log("GRUPO_MENSAJE_IGNORADO", mensaje.group_id);
          continue;
        }
        // Números del equipo que reenvían pedidos armados para la hoja de estados (DESPACHO_NUMEROS).
        // No entran al flujo de venta: si el mensaje no es un pedido, el bot no contesta nada.
        if (NUMEROS_DESPACHO.includes(cliente)) {
          if (mensaje.type === "text") await procesarMensajeDespacho(cliente, mensaje.id, mensaje.text?.body);
          continue;
        }
        // Un número de ATENDIDOS_A_MANO solo se contesta si vuelve a consultar por un producto (ver esConsultaDeProducto)
        const consultaNueva = esConsultaDeProducto(mensaje);
        if (esAtendidoAMano(cliente) && !consultaNueva) {
          console.log("ATENDIDO_A_MANO", cliente);
          continue;
        }
        // Consultas de pedidos de camisetas: solo los números de CONSULTA_PEDIDOS_NUMEROS. No cambian la sesión de ventas de nadie
        if (mensaje.type === "text" && NUMEROS_CONSULTA.includes(cliente) && esConsultaPedidos(mensaje.text?.body)) {
          console.log("CONSULTA_PEDIDOS", cliente);
          await responderConsultaPedidos(cliente);
          continue;
        }
        // Cualquier mensaje del cliente reinicia el plazo de seguimiento
        // Consulta de un producto con la conversación cerrada o después de un rato: el cliente vuelve a empezar
        let sesion = sesionDe(cliente);
        if (consultaNueva && esConsultaDeRegreso(sesion)) {
          console.log("CONSULTA_DE_REGRESO", cliente);
          sesion = reiniciarConversacion(cliente);
        }
        sesion.telefono = numeroDeQuienEscribe(cliente); // el número del chat es el WhatsApp del cliente
        sesion.ultimoMensaje = Date.now();
        sesion.seguimientos = 0;
        sesion.ultimoSeguimiento = null;
        sesion.jornadaSeguimiento = null;
        // Si hay una bienvenida en espera, sale ya: el cliente escribió antes de que se mandara
        await soltarBienvenida(cliente);
        const productoAntes = sesion.producto;
        const preguntaLocal = mensaje.type === "text" && preguntaDeLocal(mensaje.text?.body, sesion);
        // Pedido ya tomado: el equipo sigue la conversación y el bot no contesta nada (ni texto, ni fotos, ni audios)
        // Un cliente que ya compró no está en el formulario: si pregunta por su pedido, lo atiende el equipo
        if (mensaje.type === "text" && !["formulario", "confirmacion"].includes(sesion.estado) && esPostventa(mensaje.text?.body)) {
          sesion.postventa = true;
          console.log("POSTVENTA_SILENCIO", cliente);
        }
        // El reinicio de prueba (solo PRUEBA_NUMEROS) pasa aunque el pedido ya esté tomado; si no, nunca se podría volver a probar
        const reinicioPrueba = mensaje.type === "text" && PRUEBA_NUMEROS.includes(cliente) && /^reiniciar?( (prueba|conversacion|chat))?$/.test(norm(mensaje.text?.body || "").trim());
        // La compra de Shopify sí se atiende aunque el cliente tenga un pedido anterior tomado (puede comprar otra vez)
        const compraShopify = mensaje.type === "text" && esCompraShopify(mensaje.text?.body);
        // Pedido ya registrado: un "ok" o "gracias" no pide respuesta (un cambio sí llega al bot y se guarda)
        if (mensaje.type === "text" && sesion.estado === "confirmacion" && sesion.pedidoRegistrado && esAcuse(norm(mensaje.text?.body || "").trim())) {
          console.log("PEDIDO_CONFIRMADO_SILENCIO", cliente);
          guardarSesiones();
          continue;
        }
        if (!reinicioPrueba && ((!compraShopify && (sesion.estado === "pedido_recibido" || sesion.postventa)) || sesion.proveedor)) {
          console.log("PEDIDO_TOMADO_SILENCIO", cliente);
          guardarSesiones();
          continue;
        }
        // Chat de confirmación del aire: el bot solo habla del aire y confirma si quiere pedir (ver responderConfirmacionAire)
        // Un clic en el anuncio de otro producto (o un mensaje que lo nombra) termina el chat del aire: es una consulta nueva
        if (sesion.confirmacionAire && esConsultaDeOtroProducto(mensaje)) {
          console.log("CONFIRMACION_AIRE_FIN_OTRO_PRODUCTO", cliente);
          sesion = reiniciarConversacion(cliente);
        }
        if (sesion.confirmacionAire) {
          const respuestaAire = responderConfirmacionAire(sesion, mensaje);
          guardarSesiones();
          if (respuestaAire) await enviarRespuesta(cliente, sesion, respuestaAire, mensaje.type !== "reaction");
          continue;
        }
        // Para comprobar el ID del anuncio: si el cliente llegó desde un anuncio, aquí aparece el referral
        if (mensaje.referral) console.log("REFERRAL", cliente, JSON.stringify(mensaje.referral));
        // Una reacción con emoji positivo al resumen cuenta como "ok". El resto de reacciones no se contestan
        let respuesta;
        // Si el cliente cita una foto que le mandó el bot, se reconoce por el ID del mensaje citado
        const fotoCitada = mensaje.context?.id ? sesion.fotosEnviadas?.[mensaje.context.id] : undefined;
        // Datos del pedido: mientras el cliente escribe, el bot espera y responde una sola vez con todo (ver encolarDatosFormulario)
        if (mensaje.type === "text" && sesion.estado === "formulario" && !reinicioPrueba) {
          encolarDatosFormulario(cliente, mensaje.text.body, fotoCitada);
          guardarSesiones();
          continue;
        }
        if (mensaje.type === "text") respuesta = await responder(cliente, mensaje.text.body, mensaje.referral, fotoCitada);
        else if (mensaje.type === "reaction")
          respuesta = esPositivo(mensaje.reaction?.emoji) && sesion.estado === "confirmacion" ? await responder(cliente, "ok") : null;
        else if (mensaje.type === "audio") respuesta = await responderAudio(cliente, mensaje);
        else if (mensaje.type === "location") respuesta = await responderUbicacion(cliente, mensaje.location || {});
        else if (mensaje.type === "image") respuesta = await responderFoto(cliente, mensaje);
        // Un sticker no se contesta; cualquier otro archivo que el bot no puede leer pide que lo escriban
        else if (mensaje.type === "sticker") respuesta = null;
        else respuesta = TEXTOS.noLeiArchivo;
        if (respuesta === null) {
          guardarSesiones(); // silencio: el cliente sigue mandando sus datos
          continue;
        }
        // Primero la aclaración de que no hay local (sale ya); el resto de la respuesta sigue después, sin el "lo confirmo con el equipo"
        if (preguntaLocal) {
          await enviarRespuesta(cliente, sesion, { texto: [APERTURA_SIN_LOCAL] }, true);
          respuesta = sinDesconocida(respuesta, sesion.producto);
          if (respuesta === null) {
            guardarSesiones();
            continue;
          }
        }
        // La bienvenida de la primera vez que elige el producto espera un minuto o dos (si escribe antes, sale con la respuesta)
        if (!productoAntes && sesion.producto && respuesta?.esBienvenida && BIENVENIDA_ESPERA_MAX_MS > 0) {
          programarBienvenida(cliente, sesion, respuesta, mensaje.type !== "reaction");
          guardarSesiones();
          continue;
        }
        // Nota de voz solo si el cliente pregunta por ubicación, pago o garantía (texto o audio)
        const conVoz = preguntaDeTemaConVoz(mensaje.type === "text" ? mensaje.text?.body : mensaje.textoAudio);
        await enviarRespuesta(cliente, sesion, respuesta, mensaje.type !== "reaction", conVoz);
      }
    }
  }
}

// Envía la respuesta: texto, fotos, videos y, al final, la pregunta de cierre en su propio mensaje
// Lo que el bot ya dijo en sus dos últimas respuestas no se vuelve a mandar: el cliente no tiene que recibir la misma pregunta una y otra vez.
// Una pregunta repetida se quita; si no queda nada que decir ni mandar, la respuesta no sale.
function sinRepetirLoReciente(s, respuesta) {
  const obj = typeof respuesta === "string" ? { texto: respuesta } : respuesta;
  if (!obj) return null;
  const recientes = (s.historial || []).filter((h) => h.rol === "assistant").slice(-2).map((h) => String(h.texto || ""));
  // Solo se quitan las preguntas y los "Déjame confirmarlo" que ya salieron: una respuesta que el cliente pide otra vez sí se vuelve a mandar
  const pregunta = (t) => /[?¿]|déjame confirmarlo/i.test(t);
  const yaDicho = (t) => typeof t === "string" && pregunta(t) && t.trim().length >= 20 && recientes.some((h) => h.includes(t.trim()));
  const textos = [...[obj.texto].flat()].filter((t) => !yaDicho(t));
  const cierre = yaDicho(obj.cierre) ? undefined : obj.cierre;
  if (!textos.length && !cierre && !(obj.fotos || []).length && !(obj.videos || []).length) return null;
  return { ...obj, texto: textos, cierre };
}

// Bienvenida con espera: al elegir el producto, el bot espera entre 1 y 2 minutos antes de mandarla (BIENVENIDA_ESPERA_*).
// Si el cliente vuelve a escribir antes, la bienvenida sale ya, junto con la respuesta a ese mensaje; no se acumula para después.
const BIENVENIDA_ESPERA_MIN_MS = process.env.BIENVENIDA_ESPERA_MIN_MS !== undefined ? Number(process.env.BIENVENIDA_ESPERA_MIN_MS) : 60 * 1000;
const BIENVENIDA_ESPERA_MAX_MS = process.env.BIENVENIDA_ESPERA_MAX_MS !== undefined ? Number(process.env.BIENVENIDA_ESPERA_MAX_MS) : 120 * 1000;
const bienvenidasEnEspera = new Map(); // cliente -> { respuesta, sesion, registrar, timer }

function programarBienvenida(cliente, sesion, respuesta, registrar) {
  const ms = BIENVENIDA_ESPERA_MIN_MS + Math.random() * Math.max(0, BIENVENIDA_ESPERA_MAX_MS - BIENVENIDA_ESPERA_MIN_MS);
  const pendiente = { respuesta, sesion, registrar, timer: null };
  pendiente.timer = setTimeout(() => {
    if (bienvenidasEnEspera.get(cliente) !== pendiente) return;
    bienvenidasEnEspera.delete(cliente);
    enFila(cliente, () => enviarRespuesta(cliente, sesion, respuesta, registrar));
  }, ms);
  bienvenidasEnEspera.set(cliente, pendiente);
}

// El cliente volvió a escribir: la bienvenida pendiente sale ya, antes de la respuesta a su mensaje
async function soltarBienvenida(cliente) {
  const pendiente = bienvenidasEnEspera.get(cliente);
  if (!pendiente) return;
  clearTimeout(pendiente.timer);
  bienvenidasEnEspera.delete(cliente);
  // El cliente ya escribió y la respuesta a su mensaje sigue el hilo: la pregunta de cierre de la bienvenida no se manda
  const r = pendiente.respuesta;
  const sinPregunta = r && typeof r === "object" && r.cierreDespues ? { ...r, cierre: undefined, cierreDespues: false } : r;
  await enFila(cliente, () => enviarRespuesta(cliente, pendiente.sesion, sinPregunta, pendiente.registrar));
}

// Camisetas: preguntan dónde están o si hay local. Somos de Quito y sin local físico; la entrega para probar y pagar al recibir solo va a Quito
const PREGUNTA_LOCAL_CAMISETAS = /^direccion(es)?\b|\b(donde (estan|estas|queda|quedan|son|somos)|de donde (son|es|eres|estan)|ubicad[oa]s?|ubicacion)\b|\b(tienen?|disponen de|hay|tiene|tienes)\s+(un\s+|algun\s+|alguna\s+|una\s+)?(local|tienda|sucursal|oficina|almacen)\b|\b(local|tienda|sucursal)\s+(fisic[oa]|propi[oa])\b|\b(local|tienda|sucursal)\s+en\s+\S/;
// Lo que pregunta por otro dato (colores, talla, precio, envío, pago, fotos) no es solo una pregunta de ubicación: lo contesta su respuesta
const OTRO_TEMA_CAMISETAS = /\b(colores?|tallas?|fotos?|precio|cuanto|cuesta|vale|envio|entrega|llega|pag\w*|promos?)\b/;
// Una foto nombrada como lugar o referencia ("en la casa azul de la foto", "de la imagen")
const FOTO_COMO_REFERENCIA = /\b(en|de|del|la|el|con|y)\s+(la\s+|el\s+|una\s+|su\s+)?(foto|imagen|captura)\b/;
// La foto de la carta nombrada para hablar de lo que muestra: "las cuatro de la foto cuanto", "los colores que están ahí"
const FOTO_DE_LOS_COLORES = /\b(de|en|del)\s+(la|las|los|el|esta|esa|estas|esas)?\s*(foto|fotos|imagen|imagenes|captura|carta)\b|\b(ahi|alla|alli)\b/;
// El cliente pide que le manden la foto (no habla de ella)
const PIDE_FOTO = /\b(mand\w*|envi(?:e|es|a|as|ar|ame|en|enme)\b|pas(?:a|as|ame|enme|ar)\b|muestr\w*|reenvi\w*|ense\w*|comparte\w*)/;
// Con la carta a la vista: se sueltan los colores de la foto sin volver a preguntarlos durante este tiempo
const CARTA_VISTA_MS = 5 * 60 * 1000;
// "Me interesan estos colores que le reenvié. La foto": el cliente habla de una foto que ya mandó; no pide fotos
const FOTO_YA_ENVIADA = /\b(reenvie|te mande la foto|le mande la foto|te envie la foto|le envie la foto)\b/;
// Camisetas: "ver antes de pagar". La entrega para probar (varias tallas a domicilio) solo es en Quito; si no sabemos la ciudad, se dice igual
function respuestaProbarCamisetas(s, producto, texto = "") {
  const r = producto.respuestas;
  const ciudades = [s?.ciudad, ciudadDeTexto(s?.textoFormulario || ""), ciudadEnTexto(texto)].filter(Boolean);
  if (ciudades.includes("Quito")) return r.probar_quito;
  return ciudades.length ? r.probar_otras : r.probar_sin_ciudad;
}
// Respuesta de ubicación de camisetas: "somos de Quito, sin local"; la entrega para probar solo se ofrece si el cliente está en Quito
function respuestaUbicacionCamisetas(s, producto, texto = "") {
  const r = producto.respuestas;
  // La ciudad puede venir del pedido (s.ciudad), de los datos del formulario o del mensaje que pregunta
  const enQuito = [s?.ciudad, ciudadDeTexto(s?.textoFormulario || ""), ciudadEnTexto(texto)].includes("Quito");
  return [r.ubicacion, enQuito ? r.ubicacion_quito : r.ubicacion_otras].filter(Boolean);
}

// Pregunta si hay local en un lugar ("dirección en Guayaquil", "¿tienen local en Quito?"): casi siempre el cliente quiere saber si hay tienda ahí
const APERTURA_SIN_LOCAL = "No tenemos local en ese lugar 😊, pero los pedidos son únicamente a domicilio.";
function preguntaDeLocal(texto, s) {
  if (["formulario", "confirmacion"].includes(s?.estado)) return false;
  // Camisetas tienen su propia respuesta de ubicación (respuestaUbicacionCamisetas): no se suma esta aclaración
  if (s?.producto?.respuestas?.ubicacion_quito) return false;
  const tn = norm(String(texto || "")).replace(/[¿?¡!.,;:]/g, " ").replace(/\s+/g, " ").trim();
  if (!tn || tn.length > 80 || /\d/.test(tn)) return false;
  // Una dirección de entrega (calle, casa, barrio) es un dato del pedido, no una pregunta por el local
  if (/\b(av|avenida|calle|casa|barrio|sector|edificio|conjunto|manzana|villa|mz|lote)\b/.test(tn)) return false;
  // Pelileo sí es nuestra ciudad (ahí está el negocio): su respuesta de ubicación no cambia
  if (/\bpelileo\b/.test(tn)) return false;
  return /^direccion(es)?\b/.test(tn)
    || /\btienen?\s+(un\s+|algun\s+|alguna\s+)?(local|tienda|sucursal|agencia|oficina)\b/.test(tn)
    || /\b(local|tienda|sucursal)s?\s+en\s+\S/.test(tn);
}

// La respuesta de "no sé" del producto ("Déjame confirmarlo con el equipo") no se manda cuando la aclaración de local ya contestó
function sinDesconocida(respuesta, producto) {
  const d = producto?.respuestas?.desconocida;
  if (!d || respuesta === null || respuesta === undefined) return respuesta;
  if (typeof respuesta === "string") return respuesta === d ? null : respuesta;
  const textos = [...[respuesta.texto].flat()].filter((t) => t !== d);
  if (!textos.length && !(respuesta.fotos || []).length && !(respuesta.videos || []).length && !respuesta.cierre) return null;
  return { ...respuesta, texto: textos };
}

// ----- ANÁLISIS DEL CHAT (durante la espera) Y REVISIÓN ANTES DE MANDAR -----
// Durante los 30 segundos de espera, Claude lee todo el chat y lo resume. Al terminar la espera, revisa la respuesta
// contra el chat completo y lo que escribió el cliente en esa ventana, y solo agrega lo que falta.
const revisionesVentana = new Map(); // cliente -> { texto, hecha, expira }

function transcripcionChat(s) {
  return (s.chat || []).map((h) => `${h.rol === "user" ? "Cliente" : "Bot"}: ${h.texto}`).join("\n");
}

function leerJSON(texto) {
  const m = String(texto || "").match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    return JSON.parse(m[0]);
  } catch {
    return null;
  }
}

// Llamada a Claude con el modelo de interpretación y, si falla, con el de la conversación. Sin clave devuelve null
async function llamarClaude(system, user, maxTokens, timeoutMs) {
  if (!ANTHROPIC_API_KEY) return null;
  for (const modelo of [...new Set([MODELO_INTERPRETE, ANTHROPIC_MODEL])]) {
    const controlador = new AbortController();
    const tiempo = setTimeout(() => controlador.abort(), timeoutMs);
    try {
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model: modelo, max_tokens: maxTokens, system, messages: [{ role: "user", content: user }] }),
        signal: controlador.signal,
      });
      if (!res.ok) {
        console.error("CHAT_IA_ERROR", modelo, res.status);
        continue;
      }
      const datos = await res.json();
      return (datos.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
    } catch (err) {
      console.error("CHAT_IA_ERROR", err.name === "AbortError" ? "tiempo agotado" : err.message);
      return null;
    } finally {
      clearTimeout(tiempo);
    }
  }
  return null;
}

// Lee todo el chat y guarda un resumen: qué quiere el cliente, qué preguntas siguen abiertas y qué ya se dijo
async function analizarChat(cliente) {
  const s = sesionDe(cliente);
  const chat = transcripcionChat(s);
  if (!chat) return null;
  const texto = await llamarClaude(
    'Analizas una conversación de WhatsApp de una tienda de Ecuador. Lees el chat completo y respondes SOLO con JSON: {"resumen": "2 o 3 frases: qué quiere el cliente y en qué va su pedido", "preguntas_abiertas": ["preguntas del cliente que el bot todavía no contestó"], "ya_dicho": ["datos o respuestas que el bot ya dio, para no repetirlos"]}',
    `Chat completo:\n${chat}\n\nDatos del pedido ya anotados:\n${s.textoFormulario || "(ninguno)"}`,
    500,
    20000
  );
  const datos = leerJSON(texto);
  if (!datos) return null;
  s.analisis = {
    resumen: String(datos.resumen || ""),
    preguntas_abiertas: [].concat(datos.preguntas_abiertas || []).map(String).slice(0, 10),
    ya_dicho: [].concat(datos.ya_dicho || []).map(String).slice(0, 15),
    hecho: Date.now(),
  };
  return s.analisis;
}

// Antes de mandar: si la respuesta no contesta algo de lo que escribió el cliente en la ventana, Claude agrega solo eso
async function revisarRespuestaVentana(cliente, sesion, respuesta) {
  const revision = revisionesVentana.get(cliente);
  if (!revision || revision.hecha || Date.now() > revision.expira || !respuesta) return respuesta;
  const obj = typeof respuesta === "string" ? { texto: respuesta } : respuesta;
  // La bienvenida pendiente sale antes que la respuesta del lote: la revisión queda para esa respuesta
  if (obj.esBienvenida) return respuesta;
  const textos = [obj.texto].flat().filter(Boolean);
  // La aclaración de que no hay local sale aparte: no cuenta como la respuesta, así que la revisión espera al resto
  if (!textos.length || textos.every((t) => t === APERTURA_SIN_LOCAL)) return respuesta;
  revision.hecha = true;
  const base = sesion.producto ? promptIA(sesion, "venta") : "Eres Alexis, el asistente de ventas de una tienda de Ecuador que atiende por WhatsApp.";
  const system = `${base}\n\nTAREA DE REVISIÓN: revisas la respuesta que el bot está por mandar. Lees el chat completo y lo que el cliente escribió en esta ventana. Si la respuesta contesta todo lo que pidió, sin repetir lo que ya se dijo, responde {"ok": true}. Si falta algo, responde {"ok": false, "agregar": "el mensaje que el cliente va a leer para completar lo que falta: una o dos frases, tono amable, de tú, escrito como lo diría el bot, sin inventar precios ni datos"}. Lo que pongas en "agregar" lo lee el cliente tal cual: nunca des instrucciones ni notas internas, no hables del cliente en tercera persona, no le hagas una segunda pregunta y no repitas lo que ya se dijo. Responde solo JSON.`;
  const user = `Chat completo:\n${transcripcionChat(sesion)}\n\nResumen del análisis:\n${sesion.analisis?.resumen || "(sin análisis)"}\n\nLo que escribió el cliente en esta ventana:\n${revision.texto}\n\nRespuesta que el bot quiere mandar:\n${textos.join("\n")}`;
  const datos = leerJSON(await llamarClaude(system, user, 300, 20000));
  if (!datos || datos.ok !== false || !String(datos.agregar || "").trim()) return respuesta;
  const agregado = String(datos.agregar).trim();
  // Si lo que agregó no es un mensaje para el cliente (una instrucción o una nota interna), no se manda
  if (!agregadoParaCliente(agregado, textos)) {
    console.log("REVISION_DESCARTADA", cliente);
    return respuesta;
  }
  console.log("REVISION_AGREGA", cliente);
  return { ...obj, texto: [...textos, agregado] };
}
// Lo que agrega la revisión lo lee el cliente tal cual: se descarta si es una nota interna,
// si es muy largo o si trae una segunda pregunta junto a la de la respuesta
function agregadoParaCliente(agregado, textos) {
  if (!agregado || agregado.length > 300) return false;
  if (esNotaInterna(agregado)) return false;
  if (/[?¿]/.test(agregado) && textos.some((t) => /[?¿]/.test(t))) return false;
  return true;
}
// Texto que es una instrucción para el bot o una nota interna, no un mensaje para el cliente
// (por ejemplo "Dile que sí viste su mensaje..." o "Pregúntale qué necesita"). Aplica a todos los productos
const PATRON_NOTA_INTERNA = /\bdile(s)? (que|a)\b|\bpreguntale(s)?\b|\brespondele\b|\brecomiendale\b|\bofrecele\b|\bsin inventar\b|\bno le vuelvas\b|\bvuelvas a\b|\bel cliente (ya|quiere|pide|pidio|dijo|escribio)\b|\bla cliente (ya|quiere|pide|pidio|dijo|escribio)\b|\bel bot\b|\bya dijo\b|\btermina con\b|\bviste su mensaje\b/;
const esNotaInterna = (t) => PATRON_NOTA_INTERNA.test(normBase(String(t || "")));
const SALIDA_SIN_NOTA = "Con gusto te ayudo 😊. ¿Me cuentas qué necesitas?";
// Quita de la respuesta los textos que son notas internas. Si no queda nada que decir, contesta una frase neutra
// (y así la nota no queda en el historial, donde el bot podría repetirla)
function sinNotasInternas(cliente, respuesta) {
  if (!respuesta) return respuesta;
  const obj = typeof respuesta === "string" ? { texto: respuesta } : respuesta;
  const textos = [obj.texto].flat().filter((t) => typeof t === "string");
  const limpios = textos.filter((t) => !esNotaInterna(t));
  const cierre = obj.cierre && esNotaInterna(obj.cierre) ? undefined : obj.cierre;
  if (limpios.length === textos.length && cierre === obj.cierre) return respuesta;
  console.log("NOTA_INTERNA_OMITIDA", cliente);
  const hayMedia = (obj.fotos || []).length > 0 || (obj.videos || []).length > 0;
  if (!limpios.length && !hayMedia && !cierre) return { ...obj, texto: [SALIDA_SIN_NOTA], cierre: undefined };
  return { ...obj, texto: limpios, cierre };
}

async function enviarRespuesta(cliente, sesion, respuesta, registrar, conVoz = false) {
  // Bienvenida: su pregunta de cierre sale después de las fotos, en su propio mensaje.
  // Si el texto ya trae una pregunta, el cierre no la repite: la regla de una sola pregunta se aplica a la respuesta completa
  let cierreTrasFotos = null;
  if (typeof respuesta === "object" && respuesta !== null && respuesta.cierreDespues && respuesta.cierre) {
    const textos = unaPreguntaPorRespuesta({ texto: respuesta.texto }).texto;
    let cierre = unaPreguntaPorRespuesta({ texto: respuesta.cierre }).texto.join(" ");
    if (textos.some((t) => /¿[^¿?]*\?/.test(t))) cierre = cierre.replace(/¿[^¿?]*\?/g, "").replace(/[ \t]{2,}/g, " ").trim();
    respuesta = { ...respuesta, texto: textos, cierre: undefined };
    cierreTrasFotos = cierre || null;
  }
  // Una sola pregunta por respuesta, también en lo que se guarda; y no se repite lo que ya se dijo (también el cierre)
  // Sin producto elegido, la pregunta por el producto se vuelve a mandar si el cliente vuelve a escribir (no se queda sin respuesta)
  const unaPregunta = unaPreguntaPorRespuesta(respuesta);
  respuesta = sesion.producto ? sinRepetirLoReciente(sesion, unaPregunta) : unaPregunta;
  if (cierreTrasFotos) cierreTrasFotos = sinRepetirLoReciente(sesion, { texto: [], cierre: cierreTrasFotos })?.cierre || null;
  if (registrar && respuesta) respuesta = await revisarRespuestaVentana(cliente, sesion, respuesta);
  // Una nota interna no sale al cliente ni queda en el historial
  respuesta = sinNotasInternas(cliente, respuesta);
  if (cierreTrasFotos && esNotaInterna(cierreTrasFotos)) cierreTrasFotos = null;
  if (!respuesta && !cierreTrasFotos) {
    guardarSesiones();
    return;
  }
  respuesta = respuesta || { texto: [] };
  if (registrar) registrarRespuesta(cliente, cierreTrasFotos ? { ...respuesta, cierre: cierreTrasFotos } : respuesta);
  guardarSesiones();
  const pausa = pausaAleatoria();
  if (pausa > 0) await new Promise((r) => setTimeout(r, pausa));
  // Orden: texto, fotos, videos y, al final, la pregunta de cierre en su propio mensaje
  const { texto, videos = [], fotos = [], cierre: cierreFinal } = typeof respuesta === "string" ? { texto: respuesta } : respuesta;
  const cierre = cierreTrasFotos || cierreFinal;
  // Las fotos y los videos seguidos se mandan al mismo tiempo; la pausa de PAUSA_MENSAJES_MS solo va entre textos
  const mensajes = [
    // Un texto que solo tiene emojis ("😊") no se manda: queda de una pregunta que ya se quitó
    ...(Array.isArray(texto) ? texto : [texto]).filter((t) => typeof t === "string" && /[a-záéíóúñ\d]/i.test(t)).map((t) => ({ media: false, enviar: () => enviarTexto(cliente, t) })),
    ...fotos.map((foto) => ({ media: true, enviar: async () => registrarFoto(sesion, await enviarFoto(cliente, foto), foto.archivo, sesion.producto?.codigo) })),
    ...videos.map((video, i) => ({ media: true, enviar: () => enviarVideo(cliente, video, i === 0) })),
    ...(cierre ? [{ media: false, enviar: () => enviarTexto(cliente, cierre) }] : []),
  ];
  const pausaMensajes = Number(PAUSA_MENSAJES_MS) || 0;
  for (let i = 0; i < mensajes.length; ) {
    const m = mensajes[i];
    if (!m.media) {
      if (i > 0 && pausaMensajes > 0) await new Promise((resolver) => setTimeout(resolver, pausaMensajes));
      await m.enviar();
      i++;
      continue;
    }
    // Fotos y videos seguidos salen al mismo tiempo: no esperan a que se envíe la anterior
    let fin = i;
    while (fin < mensajes.length && mensajes[fin].media) fin++;
    await Promise.all(mensajes.slice(i, fin).map((x) => x.enviar()));
    i = fin;
  }
  // Si el cliente mandó un audio, la misma respuesta (lo que se leyó en el texto) también sale como nota de voz
  if (conVoz) await enviarNotaDeVozRespuesta(cliente, { texto, cierre });
}

// ---------- Datos del pedido: el bot espera mientras el cliente escribe ----------
// Cuando el cliente manda sus datos de entrega en varios mensajes, el bot no contesta a cada uno.
// Espera a que la persona deje de escribir (FORMULARIO_PAUSA_MS) y responde una sola vez con todo lo que mandó.
// Una pregunta no espera: primero se contestan los datos que estaban en espera y después la pregunta, sola. Tope: FORMULARIO_PAUSA_MAX_MS.
// Desde la espera general (ESPERA_MENSAJES_MS) ya se juntan los mensajes; por eso aquí no hay una espera adicional
const FORMULARIO_PAUSA_MS = Number(process.env.FORMULARIO_PAUSA_MS) || 0;
const FORMULARIO_PAUSA_MAX_MS = Number(process.env.FORMULARIO_PAUSA_MAX_MS) || 3 * 60 * 1000;
const datosEnEspera = new Map(); // cliente -> { textos, fotoCitada, inicio, timer }
const filaRespuestas = new Map(); // cliente -> última respuesta pendiente, para que salgan en orden

function enFila(cliente, tarea) {
  const anterior = filaRespuestas.get(cliente) || Promise.resolve();
  const nueva = anterior.then(tarea).catch((err) => console.error("Error en datos del pedido:", err));
  filaRespuestas.set(cliente, nueva);
  return nueva;
}

async function contestar(cliente, textos, fotoCitada) {
  const sesion = sesionDe(cliente);
  const respuesta = await responder(cliente, textos.join("\n"), undefined, fotoCitada);
  if (respuesta === null) {
    guardarSesiones(); // silencio: todavía no tiene que contestar
    return;
  }
  await enviarRespuesta(cliente, sesion, respuesta, true);
}

function encolarDatosFormulario(cliente, texto, fotoCitada) {
  const espera = datosEnEspera.get(cliente);
  const previos = espera?.textos || [];
  const fotoPrevia = espera?.fotoCitada;
  clearTimeout(espera?.timer);
  datosEnEspera.delete(cliente);
  // Una pregunta o un comentario sobre el producto ("Esa tela no pica / Solo pregunto") no espera: se contesta ya,
  // y antes se contestan los datos que estaban en espera
  if (esConsulta(texto, norm(texto).trim(), sesionDe(cliente).producto)) {
    if (previos.length) enFila(cliente, () => contestar(cliente, previos, fotoPrevia));
    enFila(cliente, () => contestar(cliente, [texto], fotoCitada));
    return;
  }
  const nuevo = {
    textos: [...previos, texto],
    fotoCitada: fotoCitada || fotoPrevia,
    inicio: espera?.inicio ?? Date.now(),
    timer: null,
  };
  const restante = nuevo.inicio + FORMULARIO_PAUSA_MAX_MS - Date.now();
  const demora = Math.max(0, Math.min(FORMULARIO_PAUSA_MS, restante));
  nuevo.timer = setTimeout(() => {
    if (datosEnEspera.get(cliente) !== nuevo) return;
    datosEnEspera.delete(cliente);
    enFila(cliente, () => contestar(cliente, nuevo.textos, nuevo.fotoCitada));
  }, demora);
  datosEnEspera.set(cliente, nuevo);
}

// Envía el pedido confirmado al script de Google, que lo escribe en la hoja de pedidos.
// Cada producto con "pedidos_sufijo" tiene su propia hoja: PEDIDOS_WEBHOOK_URL_<sufijo> y PEDIDOS_TOKEN_<sufijo>.
// Si esa variable no existe, el pedido no va a la hoja: queda en los logs (PEDIDO_SIN_HOJA).
// Si la hoja no responde "ok", el pedido se guarda en pedidos_pendientes.json y se reintenta cada 5 minutos.
// Así un fallo de Google no deja el pedido perdido: el bot ya lo dio por tomado y no vuelve a pedir datos.
const ARCHIVO_PEDIDOS_PENDIENTES = path.join(DATOS_DIR, "pedidos_pendientes.json");
const REINTENTO_PEDIDO_MS = Number(process.env.PEDIDO_REINTENTO_MS) || 5 * 60 * 1000;
const REINTENTOS_PEDIDO_MAX = Number(process.env.PEDIDO_REINTENTOS_MAX) || 24;
let pedidosPendientes = [];

function hojaDe(sufijo) {
  return sufijo
    ? { url: process.env[`PEDIDOS_WEBHOOK_URL_${sufijo}`], token: process.env[`PEDIDOS_TOKEN_${sufijo}`] }
    : { url: PEDIDOS_WEBHOOK_URL, token: PEDIDOS_TOKEN };
}

// true solo si la hoja respondió "ok"
async function escribirEnHoja(pedido, sufijo) {
  const { url, token } = hojaDe(sufijo);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, ...pedido }),
    });
    const texto = await res.text();
    if (res.ok && texto.trim() === "ok") return true;
    console.error("PEDIDO_NO_GUARDADO", res.status, texto.slice(0, 300), JSON.stringify(pedido));
    return false;
  } catch (err) {
    console.error("PEDIDO_NO_GUARDADO", err.message, JSON.stringify(pedido));
    return false;
  }
}

async function guardarPedido(pedido, producto = null) {
  const sufijo = producto?.pedidos_sufijo || null;
  if (!hojaDe(sufijo).url) {
    if (sufijo) console.error("PEDIDO_SIN_HOJA", sufijo, JSON.stringify(pedido));
    return;
  }
  if (await escribirEnHoja(pedido, sufijo)) return;
  pedidosPendientes.push({ pedido, sufijo, intentos: 1, proximo: Date.now() + REINTENTO_PEDIDO_MS });
  guardarPedidosPendientes();
  console.error("PEDIDO_PENDIENTE", JSON.stringify(pedido));
}

// Pedidos de camisetas para las consultas por WhatsApp: guarda el resumen que se le confirmó al cliente
const NUMEROS_CONSULTA = (process.env.CONSULTA_PEDIDOS_NUMEROS || "").split(",").map((n) => n.replace(/\D/g, "")).filter(Boolean);

// Hoja "Estados de pedidos" (despacho): los números de DESPACHO_NUMEROS reenvían el pedido armado y el bot agrega una fila.
// Nombre en la columna A, resto del pedido en la B. Nunca toca Estado ni Foto. La escritura la hace scripts/estados-pedidos.gs,
// configurada con PEDIDOS_WEBHOOK_URL_ESTADOS y PEDIDOS_TOKEN_ESTADOS.
const NUMEROS_DESPACHO = (process.env.DESPACHO_NUMEROS || "").split(",").map((n) => n.replace(/\D/g, "")).filter(Boolean);
const FORMATO_DESPACHO = "NOMBRE: ...\nTELEFONO: ...\nDIRECCIÓN: ...\nGUÍA: ... (opcional)\nCAMISAS:\n... / TALLA ...";
const DESPACHO_RECIBIDOS = new Set(); // ids de mensajes ya guardados: si WhatsApp reenvía el aviso, no se duplica la fila

// Separa el pedido en nombre y detalle, en el mismo orden en que llegó.
// null: no parece un pedido. { faltan }: le faltan datos. { nombre, detalle }: completo.
function parsearPedidoDespacho(texto) {
  if (!texto) return null;
  const lineas = texto.replace(/\*/g, "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const parecePedido = lineas.some((l) => /^(nombre|tel[eé]fono|direcci[oó]n|gu[ií]a|camisas?)\s*:/i.test(l));
  if (!parecePedido) return null;
  const tiene = (re) => lineas.some((l) => re.test(l));
  const linea = lineas.find((l) => /^nombre\s*:/i.test(l));
  const nombre = linea ? linea.replace(/^nombre\s*:/i, "").trim() : "";
  const faltan = [];
  if (!nombre) faltan.push("NOMBRE");
  if (!tiene(/^tel[eé]fono\s*:/i)) faltan.push("TELEFONO");
  if (!tiene(/^direcci[oó]n\s*:/i)) faltan.push("DIRECCIÓN");
  if (!tiene(/^camisas?\s*:/i)) faltan.push("CAMISAS");
  if (faltan.length) return { faltan };
  const detalle = lineas.filter((l) => !/^nombre\s*:/i.test(l)).join("\n");
  return { nombre, detalle };
}

// Manda la fila al script de la hoja. true solo si responde "ok". No registra el contenido del pedido en los logs
async function guardarPedidoDespacho(nombre, detalle) {
  const { url, token } = hojaDe("ESTADOS");
  if (!url) {
    console.error("DESPACHO_SIN_HOJA");
    return false;
  }
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, accion: "agregar", nombre, detalle }),
    });
    const respuesta = (await res.text()).trim();
    if (res.ok && respuesta.startsWith("ok")) {
      console.log("DESPACHO_GUARDADO", respuesta);
      return true;
    }
    console.error("DESPACHO_NO_GUARDADO", res.status, respuesta.slice(0, 100));
    return false;
  } catch (err) {
    console.error("DESPACHO_NO_GUARDADO", err.message);
    return false;
  }
}

// Mensaje de un número del equipo: guarda el pedido o le dice qué le falta. Si no es un pedido, no contesta
async function procesarMensajeDespacho(cliente, idMensaje, texto) {
  try {
    if (idMensaje && DESPACHO_RECIBIDOS.has(idMensaje)) {
      console.log("DESPACHO_REPETIDO", idMensaje);
      return;
    }
    const pedido = parsearPedidoDespacho(texto);
    if (!pedido) {
      console.log("DESPACHO_IGNORADO", cliente);
      return;
    }
    if (pedido.faltan) {
      await enviarTexto(cliente, `Me falta: ${pedido.faltan.join(", ")}.\nAsí debe venir el pedido:\n\n${FORMATO_DESPACHO}`);
      return;
    }
    const guardado = await guardarPedidoDespacho(pedido.nombre, pedido.detalle);
    if (guardado && idMensaje) DESPACHO_RECIBIDOS.add(idMensaje);
    await enviarTexto(cliente, guardado ? "Listo ✅ pedido guardado en la hoja." : "No pude guardarlo en la hoja. Vuelve a reenviarlo en unos minutos.");
  } catch (err) {
    console.error("DESPACHO_ERROR", err.message);
  }
}
const ARCHIVO_PEDIDOS_CAMISETAS = path.join(DATOS_DIR, "pedidos_camisetas.json");
let pedidosCamisetas = [];

function cargarPedidosCamisetas() {
  try {
    pedidosCamisetas = JSON.parse(fs.readFileSync(ARCHIVO_PEDIDOS_CAMISETAS, "utf8"));
  } catch (err) {
    if (err.code !== "ENOENT") console.error("No se pudieron leer los pedidos de camisetas:", err.message);
  }
}

function guardarPedidosCamisetas() {
  try {
    fs.mkdirSync(DATOS_DIR, { recursive: true });
    const temporal = `${ARCHIVO_PEDIDOS_CAMISETAS}.tmp`;
    fs.writeFileSync(temporal, JSON.stringify(pedidosCamisetas));
    fs.renameSync(temporal, ARCHIVO_PEDIDOS_CAMISETAS);
  } catch (err) {
    console.error("No se pudieron guardar los pedidos de camisetas:", err.message);
  }
}

// "resumen de pedidos", "pedidos" o "estatus": solo los números de CONSULTA_PEDIDOS_NUMEROS lo pueden pedir
const esConsultaPedidos = (texto) => /\b(resumen|pedidos?|estatus)\b/.test(norm(texto || ""));

// Lee las filas de la hoja de camisetas (el script de la hoja responde con las filas en JSON)
async function leerPedidosCamisetasHoja() {
  const { url, token } = hojaDe("CAMI01");
  if (!url) return null;
  try {
    const res = await fetch(`${url}?accion=lista&token=${encodeURIComponent(token || "")}`);
    const filas = await res.json();
    return Array.isArray(filas) ? filas : null;
  } catch (err) {
    console.error("CONSULTA_HOJA_FALLO", err.message);
    return null;
  }
}

// El bloque de cada pedido sale de su fila (GUIA lo cambia el equipo en la hoja)
function bloqueDePedidoFila(f) {
  return [
    `*NOMBRE:* ${f.NOMBRE || "POR CONFIRMAR"}`,
    `*TELEFONO:* ${f.TELEFONO || "POR CONFIRMAR"}`,
    `*DIRECCIÓN:* ${f.DIRECCION || "POR CONFIRMAR"}`,
    `*GUÍA:* ${f.GUIA || "por asignar al despachar"}`,
    `*HUELLA:* ${f.HUELLA || "por calcular"}`,
    "",
    "*CAMISAS:*",
    "",
    f.CAMISAS || "POR CONFIRMAR",
  ].join("\n");
}

// Marca en la hoja los pedidos ya enviados (ESTATUS = Enviado), para no repetirlos en la siguiente consulta
async function marcarPedidoEnviado(id) {
  const { url, token } = hojaDe("CAMI01");
  if (!url) return false;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, accion: "marcar", ids: [id] }),
    });
    return (await res.text()).trim() === "ok";
  } catch (err) {
    console.error("MARCAR_HOJA_FALLO", err.message);
    return false;
  }
}

// Cada número de CONSULTA_PEDIDOS_NUMEROS recibe todos los pedidos, uno por mensaje, y cada pedido una sola vez por número
const ARCHIVO_ENVIOS_CAMISETAS = path.join(DATOS_DIR, "envios_camisetas.json");
let enviosCamisetas = {}; // { numero: [id de pedido, ...] }

function cargarEnviosCamisetas() {
  try {
    enviosCamisetas = JSON.parse(fs.readFileSync(ARCHIVO_ENVIOS_CAMISETAS, "utf8"));
  } catch (err) {
    if (err.code !== "ENOENT") console.error("No se pudieron leer los envíos de camisetas:", err.message);
  }
}

function guardarEnviosCamisetas() {
  try {
    fs.mkdirSync(DATOS_DIR, { recursive: true });
    const temporal = `${ARCHIVO_ENVIOS_CAMISETAS}.tmp`;
    fs.writeFileSync(temporal, JSON.stringify(enviosCamisetas));
    fs.renameSync(temporal, ARCHIVO_ENVIOS_CAMISETAS);
  } catch (err) {
    console.error("No se pudieron guardar los envíos de camisetas:", err.message);
  }
}

const yaEnviadoA = (numero, id) => (enviosCamisetas[numero] || []).includes(id);
function anotarEnvioA(numero, id) {
  enviosCamisetas[numero] = [...(enviosCamisetas[numero] || []), id];
  guardarEnviosCamisetas();
}

async function responderConsultaPedidos(cliente) {
  const filas = await leerPedidosCamisetasHoja();
  if (filas) {
    const pendientes = filas.filter((f) => f.ID && !yaEnviadoA(cliente, f.ID));
    if (!pendientes.length) {
      await enviarTexto(cliente, "No hay pedidos nuevos por enviar.");
      return;
    }
    for (const f of pendientes) {
      await enviarTexto(cliente, bloqueDePedidoFila(f));
      anotarEnvioA(cliente, f.ID);
      // En la hoja pasa a Enviado cuando ya lo recibió cada número de la consulta
      if (NUMEROS_CONSULTA.every((n) => yaEnviadoA(n, f.ID))) await marcarPedidoEnviado(f.ID);
    }
    return;
  }
  // Si la hoja no responde, se usa el registro que guarda el bot
  const idLocal = (p) => p.id || p.fecha;
  const pendientes = pedidosCamisetas.filter((p) => !yaEnviadoA(cliente, idLocal(p)));
  if (!pendientes.length) {
    await enviarTexto(cliente, "No hay pedidos nuevos por enviar.");
    return;
  }
  for (const p of pendientes) {
    await enviarTexto(cliente, p.texto);
    anotarEnvioA(cliente, idLocal(p));
  }
}

function cargarPedidosPendientes() {
  try {
    pedidosPendientes = JSON.parse(fs.readFileSync(ARCHIVO_PEDIDOS_PENDIENTES, "utf8"));
    console.log("PEDIDOS_PENDIENTES_CARGADOS", pedidosPendientes.length);
  } catch (err) {
    if (err.code !== "ENOENT") console.error("No se pudieron leer los pedidos pendientes:", err.message);
  }
}

function guardarPedidosPendientes() {
  try {
    fs.mkdirSync(DATOS_DIR, { recursive: true });
    const temporal = `${ARCHIVO_PEDIDOS_PENDIENTES}.tmp`;
    fs.writeFileSync(temporal, JSON.stringify(pedidosPendientes));
    fs.renameSync(temporal, ARCHIVO_PEDIDOS_PENDIENTES);
  } catch (err) {
    console.error("No se pudieron guardar los pedidos pendientes:", err.message);
  }
}

// Reintenta los pedidos que la hoja no recibió. Después de REINTENTOS_PEDIDO_MAX intentos se registra como PEDIDO_PERDIDO
async function reintentarPedidosPendientes() {
  if (!pedidosPendientes.length) return;
  for (const p of [...pedidosPendientes]) {
    if (p.proximo > Date.now()) continue;
    if (await escribirEnHoja(p.pedido, p.sufijo)) {
      pedidosPendientes = pedidosPendientes.filter((x) => x !== p);
      console.log("PEDIDO_REENVIADO", JSON.stringify(p.pedido));
    } else {
      p.intentos++;
      if (p.intentos >= REINTENTOS_PEDIDO_MAX) {
        pedidosPendientes = pedidosPendientes.filter((x) => x !== p);
        console.error("PEDIDO_PERDIDO", JSON.stringify(p.pedido));
      } else {
        p.proximo = Date.now() + REINTENTO_PEDIDO_MS;
      }
    }
    guardarPedidosPendientes();
  }
}

// Fotos y videos del color que pide el cliente: el que nombra en el mensaje o el que ya eligió (s.modelo).
// Sin color, o con negro, van los de la ficha (negros). Solo cambia la lista de un modelo que tenga fotos o videos propios
function conMediosDelColor(producto, s, texto = "") {
  if (!producto?.modelos) return producto;
  const nombrado = texto ? modeloEnTexto(texto, producto) : null;
  const modelo = producto.modelos.find((m) => m.nombre === (nombrado || s?.modelo));
  if (!modelo || (!modelo.fotos && !modelo.videos)) return producto;
  return { ...producto, fotos: modelo.fotos || producto.fotos, videos: modelo.videos || producto.videos };
}
function fotosExistentes(producto) {
  return (producto.fotos || []).filter((f) => fs.existsSync(path.join(__dirname, "productos", "fotos", f.archivo)));
}
// Fotos de maniquí de cada color (camisetas): solo de los colores que están en la carta y que tienen su foto.
// Si un color sale de la carta, tampoco sale su foto
function fotosManiqui(producto) {
  const carta = producto.colores || [];
  return (producto.fotos_maniqui || []).filter((f) => carta.includes(f.color) && fs.existsSync(path.join(__dirname, "productos", "fotos", f.archivo)));
}
// Pedido de fotos en maniquí: las de los colores que nombra el cliente, o las de todos si no nombra ninguno.
// Un color que no está en la carta (verde oliva) se dice; un color de la carta sin foto de maniquí también se dice
function respuestaManiqui(producto, texto) {
  // Sin los colores que no hay: "verde oliva" no debe contar como verde bosque
  const nombrados = [...new Set((piezasDeTextoCamisetas(quitarColoresFueraDeCarta(norm(texto)), producto)?.piezas || []).map((p) => p.color))];
  const fuera = coloresFueraDeCarta(normalizarTonosCamiseta(norm(texto)));
  const pedidos = nombrados.length ? nombrados : producto.colores || [];
  const disponibles = fotosManiqui(producto);
  const fotos = disponibles.filter((f) => pedidos.includes(f.color));
  const sinFoto = pedidos.filter((c) => !disponibles.some((f) => f.color === c));
  const noHay = fuera.length ? `No tenemos ${enumerar(fuera)} 😊. ` : "";
  if (!fotos.length) {
    const carta = fotosExistentes({ ...producto, fotos: (producto.fotos || []).slice(0, 1) });
    return { texto: `${noHay}Te mando la carta de colores para que veas los que sí tenemos.`, fotos: carta };
  }
  const aviso = sinFoto.length ? ` De ${enumerar(sinFoto)} todavía no tenemos foto en maniquí 😊.` : "";
  const envio = fuera.length && !nombrados.length ? "Te envío las fotos en maniquí de los que sí tenemos." : "Claro 😊 Te envío las fotos en maniquí.";
  return { texto: `${noHay}${envio}${aviso}`, fotos };
}
// Videos del producto que existen en la carpeta productos/videos
function videosExistentes(producto) {
  return (producto.videos || []).filter((v) => {
    const existe = fs.existsSync(path.join(__dirname, "productos", "videos", v.archivo));
    if (!existe) console.error("VIDEO_NO_ENCONTRADO", v.archivo);
    return existe;
  });
}

// Los videos de cada producto se mandan una sola vez por conversación: cuando los pide o con la primera consulta de interés
function videosYaEnviados(s, producto) {
  return Boolean(s?.videosDe?.[producto.codigo]);
}
function marcarVideos(s, producto) {
  if (s) s.videosDe = { ...(s.videosDe || {}), [producto.codigo]: true };
}

// Respuesta a "quiero ver el video": el texto, y los videos que existan en la carpeta del producto
function respuestaVideo(producto, s, texto = "") {
  const videos = videosExistentes(conMediosDelColor(producto, s, texto));
  if (!videos.length) return producto.respuestas.video_no_disponible;
  marcarVideos(s, producto);
  // Camisetas: con el video van las fotos de referencia (cómo les quedan las camisetas a las personas) y las de maniquí de cada color, con su explicación
  const fotos = [...fotosExistentes({ ...producto, fotos: producto.fotos_referencia || [] }), ...fotosManiqui(producto)];
  if (!fotos.length || !producto.respuestas.video_referencia) return { texto: producto.respuestas.video, videos };
  return { texto: [producto.respuestas.video, producto.respuestas.video_referencia], fotos, videos };
}

// Al pasar al formulario (cierre), los productos con "video_al_cierre" mandan el video aparte, en su propio mensaje.
// Solo se manda una vez por conversación: si ya salió (porque lo pidieron), no se repite.
function formularioConVideo(s, producto) {
  const texto = pedirFormulario(s, producto.respuestas);
  if (!producto.video_al_cierre || videosYaEnviados(s, producto)) return { texto };
  const videos = videosExistentes(conMediosDelColor(producto, s));
  if (!videos.length) return { texto };
  marcarVideos(s, producto);
  return { texto, videos };
}
// Primera consulta de interés: los videos del producto van con la respuesta, antes del cierre. Una vez por producto
function conVideoDeInteres(resp, s, producto) {
  // Solo los productos con "video_en_interes" mandan videos sin que el cliente los pida
  if (!producto.video_en_interes || videosYaEnviados(s, producto)) return resp;
  const videos = videosExistentes(conMediosDelColor(producto, s));
  if (!videos.length) return resp;
  marcarVideos(s, producto);
  const base = typeof resp === "string" ? { texto: resp } : resp;
  return base.videos ? base : { ...base, videos };
}
function respuestaFormulario(s, producto) {
  const f = formularioConVideo(s, producto);
  return f.videos ? f : f.texto;
}

// Palabras de un mensaje que coinciden con el nombre de varios modelos ("blanco" → blanco con negro, blanco con plata...)
function modelosCandidatos(texto, producto) {
  if (!producto?.modelos) return [];
  const palabras = normalizarColores(norm(texto)).split(" ").filter((p) => p.length >= 4);
  return producto.modelos
    .filter((m) => palabras.some((p) => norm(m.nombre).split(" ").includes(p)))
    .map((m) => m.nombre);
}

// ----- Camisetas: colores y tallas de cada pieza, como los escribe el cliente -----
// Los colores de la carta y sus sinónimos ("café" es caqui, "vino" es terracota) vienen de la ficha del producto
const NUMEROS_PALABRA = { un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10 };
const escaparRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Palabras que no son colores: no se corrigen aunque se parezcan a uno
const POSICION_FOTO = /\b(abajo|arriba|debajo|encima)\b/;
const PALABRAS_SIN_COLOR = new Set(["camisetas", "camiseta", "quiero", "quieren", "tallas", "talla", "todas", "todos", "pedido", "colores", "color", "gracias", "hola", "buenas", "tienen", "quedan", "para", "favor", "pero", "tambien", "dame", "envio", "precio", "cuesta", "pago", "entrega", "promo", "promos", "abajo", "arriba", "debajo", "encima", "foto", "imagen", "fila", "derecha", "izquierda", "tela", "telas", "material", "algodon", "poliester", "calidad"]);
// Palabras que preguntan si hay un color ("¿tienen en vino?")
const DISPONIBILIDAD_CAMISETAS = /\b(tienen|tiene|tienes|hay|existe|existen|disponible|disponibles|queda|quedan|venden|manejan)\b/;
// Preguntas de precio o de descuento: con un número ("las 7", "7 no hay descuento") ese número es la promo que pregunta
const PRECIO_EN_PROMO = /cuanto|cuest|precio|\bvale\b|\bsale\b|cobr|descuento|rebaja/;
// Cuántas camisetas pide el cliente ("5 camisetas")
function cantidadCamisetas(tn) {
  // "la de 8" y "promo de 8" también cuentan: el cliente pregunta por esa promo
  // "7 quiero por cuánto sale": el número antes de "quiero", "por" o la pregunta de precio también es la cantidad
  // "cuánto me cuesta las 7" y "7 no hay descuento" también cuentan: el número con una pregunta de precio es la promo que pide
  const m = tn.match(/\b(\d{1,2})\s*(?:camisetas?|piezas?|unidades?)\b/) || tn.match(/\b(?:promo|promos|la|el|combo)\s+de\s+(\d{1,2})\b/) || tn.match(/\b(\d{1,2})\s+(?=(?:quiero|quisiera|por|cuanto|cuesta|sale|vale|no|hay)\b)/) || tn.match(/\b(?:precio|valor|costo)\s+(?:de\s+|del\s+)?(\d{1,2})\b/) || (PRECIO_EN_PROMO.test(tn) ? tn.match(/\b(?:las|los)\s+(\d{1,2})\b/) : null);
  return m ? Number(m[1]) : null;
}
// Una talla sola ("xxl", "talla L", "todas en XL"): vale para todas las piezas. Null si el mensaje trae otra cosa
function tallaSola(tn) {
  const t = tn.trim();
  if (/^(?:(?:talla|tallas|todas?|en)\s+)+s$/.test(t)) return "S";
  return /^(?:(?:talla|todas?|en|la|las|es|son|quiero|para)\s+)*(xxl|xl|l|m)$/.test(t) ? t.match(/(xxl|xl|l|m)$/)[1].toUpperCase() : null;
}
// Talla dicha junto con otras cosas: "5 xxl", "quiero 5 xl", "en la talla L"
function tallaDeMensaje(tn) {
  const m = tn.match(/\b(?:talla|tala|tallas)\s+(xxl|xl|l|m|s)\b/) || tn.match(/\b\d{1,2}\s+(xxl|xl|l|m|s)\b/) || tn.match(/\bquiero\s+(xxl|xl|l|m|s)\b/) || tn.match(/\b(xxl|xl)\b/);
  return m ? m[1].toUpperCase() : null;
}
// Cantidad sin la palabra "camisetas": "quiero 5", "son 5", "5 xxl"
function cantidadSinColores(tn) {
  const m = tn.match(/\b(?:quiero|son|serian|seria|llevo|dame|pido|necesito|seran|tomo)\s+(\d{1,2})\b/) || tn.match(/\b(\d{1,2})\s+(?:xxl|xl|l|m|s)\b/);
  return m ? Number(m[1]) : null;
}
// "las 5", "los cinco" (sin la palabra camisetas) son la cantidad. Una pregunta, o un mensaje de colores o tallas, no cuenta
function cantidadConArticulo(tn) {
  // Una hora ("a las 5 de la tarde", "llego las 5") o una dirección no es una cantidad
  if (/[?¿]|\bcolor\b|precio|cuanto|cuest|tienen|tiene|\bhay\b|envio|entrega|\b(a|de|entre|hasta|desde|para)\s+las\s+\d|\b(hora|horas|tarde|manana|noche|pm|am|llego|llegan|llegue|recibo|recibir|pasar|pasan)\b|\b(urb|urbanizacion|barrio|sector|ciudadela|lote|manzana|villa|bloque|provincia|ciudad|canton|parroquia)\b/.test(tn)) return null;
  const m = tn.match(/\b(?:las|los)\s+(\d{1,2}|dos|tres|cuatro|cinco|seis|siete|ocho)\b/);
  if (!m) return null;
  const n = /^\d/.test(m[1]) ? Number(m[1]) : NUMEROS_PALABRA[m[1]];
  return n || null;
}
// Un color va descartado si lo nombra después de "menos", "sin", "excepto", "salvo", "no" o "quita", y no hay un número entre medio
const NEGACION_COLOR = /\b(menos|sin|excepto|salvo|no|quita|quitar|quitamos|saca|sacar)\b/g;
function estaNegado(tn, pos) {
  const negs = [...tn.slice(0, pos).matchAll(NEGACION_COLOR)];
  if (!negs.length) return false;
  const ultima = negs[negs.length - 1];
  return !/\d/.test(tn.slice(ultima.index + ultima[0].length, pos));
}
// Colores que el cliente descarta en este mensaje ("son 5 menos blanca y negro" -> blanco y negro)
function coloresDescartados(texto, producto) {
  const mapa = formasDeColor(producto);
  const formas = [...mapa.keys()].sort((a, b) => b.length - a.length);
  if (!formas.length) return [];
  const { texto: tn } = corregirTypos(normalizarTonosCamiseta(norm(normalizarTallas(texto)).replace(/\s+/g, " ")), formas);
  const colorRe = new RegExp(`\\b(${formas.map(escaparRe).join("|")})\\b`, "g");
  const descartados = [...tn.matchAll(colorRe)].filter((m) => estaNegado(tn, m.index)).map((m) => mapa.get(m[0]));
  return [...new Set(descartados)];
}
// Tres vueltas sin acuerdo sobre el pedido de camisetas: el chat pasa a una persona y el bot deja de preguntar
function pasarAEquipoCamisetas(s) {
  s.estado = "humano";
  s.vueltasCamisetas = 0;
  console.log("CAMISETAS_SIN_ACUERDO: pasa a una persona");
  return { texto: "Creo que nos estamos confundiendo 😊. Lo reviso con el equipo y te escriben en breve." };
}
// Cada forma que puede escribir el cliente (normalizada) -> color de la carta
function formasDeColor(producto) {
  const mapa = new Map();
  for (const color of producto.colores || []) mapa.set(norm(color), color);
  for (const [color, sinonimos] of Object.entries(producto.sinonimos_colores || {})) {
    for (const sin of sinonimos) mapa.set(norm(sin), color);
  }
  return mapa;
}
// Tonos que el cliente nombra como beige o café: claro y oscuro son caqui, que ya no está en la carta (se dice que no hay)
// "Gris claro" no es gris oscuro: se deja como una palabra que no es color de la carta
const BASES_TONO = "beige|bhess|bhes|bess|bes|cafe|cafes|camel|marron";
const normalizarTonosCamiseta = (tn) =>
  tn
    .replace(new RegExp(`\\b(?:${BASES_TONO})\\s+(?:la\\s+|el\\s+)?(?:mas\\s+)?clar\\w*`, "g"), "caqui")
    .replace(new RegExp(`\\b(?:${BASES_TONO})\\s+(?:la\\s+|el\\s+)?(?:mas\\s+)?oscur\\w*`, "g"), "caqui")
    .replace(/\b(?:gris|plomo)\s+(?:la\s+|el\s+)?(?:mas\s+)?clar\w*/g, "grisclaro");
// ¿La forma escrita es el mismo color en otro género o número ("negra" de negro, "azul" de azul marino)?
function esVarianteDeColor(forma, color) {
  return norm(color).split(" ").some((palabra) => palabra.slice(0, 4) === forma.slice(0, 4));
}
// Cuántas letras cambian entre dos palabras ("caje" y "cafe" = 1)
function distanciaPalabras(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return d[a.length][b.length];
}
// Corrige colores mal escritos ("caje" -> cafe). Devuelve el texto corregido y las formas que se corrigieron
function corregirTypos(tn, formas) {
  const exactas = new Set([...formas, ...formas.flatMap((f) => f.split(" "))]);
  const simples = formas.filter((f) => !f.includes(" "));
  const corregidas = new Set();
  const texto = tn.replace(/\b[a-z]{4,}\b/g, (palabra) => {
    if (exactas.has(palabra) || PALABRAS_SIN_COLOR.has(palabra)) return palabra;
    let mejor = null;
    for (const f of simples) {
      if (f[0] !== palabra[0]) continue;
      const d = distanciaPalabras(palabra, f);
      // Los sinónimos cortos ("teja", "vino") solo cuentan escritos igual: "tela" no es "teja"
      if (f.length <= 4 && d > 0) continue;
      if (d <= (f.length >= 7 ? 2 : 1) && (!mejor || d < mejor.d)) mejor = { f, d };
    }
    if (!mejor) return palabra;
    corregidas.add(mejor.f);
    return mejor.f;
  });
  return { texto, corregidas };
}
// Lee las piezas del mensaje: "2 negras M y 3 blancas L", o "XXL negra vino blanco" (una de cada color, todas en XXL).
// Sin talla en el mensaje, vale la talla que el cliente dio antes (tallaDefault). Null si no trae ningún color
function piezasDeTextoCamisetas(texto, producto, tallaDefault = null) {
  const mapa = formasDeColor(producto);
  const formas = [...mapa.keys()].sort((a, b) => b.length - a.length);
  if (!formas.length) return null;
  const { texto: tn, corregidas } = corregirTypos(normalizarTonosCamiseta(norm(normalizarTallas(texto)).replace(/\s+/g, " ")), formas);
  const colorRe = new RegExp(`\\b(${formas.map(escaparRe).join("|")})\\b`, "g");
  const colores = [...tn.matchAll(colorRe)].map((m) => ({
    pos: m.index,
    fin: m.index + m[0].length,
    forma: m[0],
    color: mapa.get(m[0]),
    typo: corregidas.has(m[0]),
  })).filter((c) => !estaNegado(tn, c.pos)); // los colores descartados ("menos blanca") no son piezas del pedido
  if (!colores.length) return null;
  // La S solo cuenta con talla, número o color delante ("talla S", "2 S", "negras S"): una "s" suelta puede ser un "sí"
  const tallasS = [...tn.matchAll(/(?:\b(?:talla|tallas)\s+|\b\d{1,2}\s+|\b(?:negras?|blancas?|grises?|caquis?|terracotas?|verdes?|azules?|pino|marino|habanos?|plomos?|beiges?)\s+)s\b/g)]
    .map((m) => ({ pos: m.index + m[0].length - 1, fin: m.index + m[0].length, tal: "S" }));
  const tallas = [...tn.matchAll(/\b(xxl|xl|l|m)\b/g)].map((m) => ({ pos: m.index, fin: m.index + m[0].length, tal: m[0].toUpperCase() })).concat(tallasS).sort((a, b) => a.pos - b.pos);
  const numeros = [...tn.matchAll(/\b(\d{1,2}|un|una|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)\b/g)].map((m) => ({
    pos: m.index,
    fin: m.index + m[0].length,
    n: /^\d/.test(m[0]) ? Number(m[0]) : NUMEROS_PALABRA[m[0]],
  }));
  const distintas = [...new Set(tallas.map((t) => t.tal))];
  const tallaUnica = distintas.length === 1 ? distintas[0] : null;
  const piezas = [];
  colores.forEach((c, i) => {
    const anterior = i > 0 ? colores[i - 1].fin : 0;
    const siguiente = i + 1 < colores.length ? colores[i + 1].pos : Infinity;
    // Número pegado al color ("2 negras", "dos negras"); en "5 camisetas negras" no cuenta
    // También va después del color, con su talla: "vino 2 xxl" son 2 camisetas vino en XXL
    const numero =
      numeros.find((x) => x.fin <= c.pos && /^\s*(?:(?:de\s+)?colou?r(?:es)?\s+|de\s+|x\s*)?$/.test(tn.slice(x.fin, c.pos))) ||
      numeros.find((x) => x.pos >= c.fin && x.pos < siguiente && /^\s*$/.test(tn.slice(c.fin, x.pos)) && /^\s*(?:(?:talla|tallas)\s+(?:xxl|xl|l|m|s)|xxl|xl|l|m)\b/.test(tn.slice(x.fin)));
    // La talla va después del color ("negra M"). Antes del primero también ("XXL negra"), pero no si el color anterior ya tenía la suya
    const despues = tallas.find((t) => t.pos >= c.fin && t.pos < siguiente);
    const antes = i === 0 || !piezas[i - 1].propia ? tallas.filter((t) => t.fin <= c.pos && t.pos >= anterior).pop() : undefined;
    const propia = despues || antes;
    piezas.push({
      color: c.color,
      forma: c.forma,
      typo: c.typo,
      n: numero ? numero.n : 1,
      explicito: Boolean(numero),
      tal: propia ? propia.tal : tallaUnica || tallaDefault,
      propia: Boolean(propia),
    });
  });
  // "Negra y blanca talla L": la talla que sigue a una lista de colores vale para todos los de la lista
  for (let i = piezas.length - 2; i >= 0; i--) {
    if (!piezas[i].propia && piezas[i + 1].propia && /^[\s,y]*$/.test(tn.slice(colores[i].fin, colores[i + 1].pos))) {
      piezas[i].tal = piezas[i + 1].tal;
      piezas[i].propia = true;
    }
  }
  return { piezas, total: piezas.reduce((t, p) => t + p.n, 0) };
}
// Cómo se dice cada pieza: "2 negras", "1 terracota (vino)", "1 caqui" si el cliente escribió mal "cafe"
// Varias camisetas de un color que se dijo en singular ("en blanco") se nombran en femenino plural ("5 blancas")
const FORMA_PLURAL_PIEZA = { negro: "negras", blanco: "blancas" };
function nombrePieza(p) {
  let nombre;
  const forma = p.n > 1 && FORMA_PLURAL_PIEZA[p.forma] ? FORMA_PLURAL_PIEZA[p.forma] : p.forma;
  if (p.typo) nombre = p.color;
  else if (esVarianteDeColor(p.forma, p.color)) nombre = p.color.includes(" ") ? p.color : forma;
  else nombre = `${p.color} (${forma})`;
  return `${p.n} ${nombre}`;
}
// Resumen de las piezas: "1 negra, 1 terracota (vino), 1 blanco, todas en XXL" o "2 negras M y 3 blancas L"
function detallePiezas(piezas) {
  const tallas = [...new Set(piezas.map((p) => p.tal))];
  if (tallas.length === 1 && tallas[0]) return `${piezas.map(nombrePieza).join(", ")}, todas en ${tallas[0]}`;
  return enumerar(piezas.map((p) => `${nombrePieza(p)}${p.tal ? ` ${p.tal}` : ""}`));
}
// Anota las piezas ya completas (cantidad, colores y tallas) y el precio de la promo; después el bot confirma
function confirmarPiezasCamisetas(s, producto, piezas) {
  s.vueltasCamisetas = 0;
  s.piezas = detallePiezas(piezas);
  s.piezasPedido = piezas;
  s.confirmarPiezas = false; // no se espera un sí: se sigue con lo que falta
  s.piezasPendientesTexto = null;
  const texto = `Anotado: ${etiquetaCamisetas(s.cantidad)} por $${tramoCamiseta(producto, s.cantidad).precio.toFixed(2)} (${s.piezas}) 😊. ${PLAZO_DEMORA}`;
  const cierre = cierreFaltante(s, producto);
  return cierre ? { texto, cierre } : { texto };
}
// Con las piezas que hay: si no cuadran con la cantidad, pregunta solo lo que falta; si falta talla, la pide; si no, confirma
function resolverPiezas(s, producto, piezasDichas) {
  // Un color que el cliente descartó no cuenta como pieza, aunque se haya dicho antes
  const piezas = piezasDichas.filter((p) => !(s.descartadosCamisetas || []).includes(p.color));
  const total = piezas.reduce((t, p) => t + p.n, 0);
  const tramo = (n) => tramoCamiseta(producto, n);
  if (s.cantidad && total !== s.cantidad) {
    s.piezasPendientesTexto = piezas;
    s.vueltasCamisetas = (s.vueltasCamisetas || 0) + 1;
    if (s.vueltasCamisetas >= 3) return pasarAEquipoCamisetas(s);
    const faltan = s.cantidad - total;
    // Se nombran los colores que ya tiene anotados, para que el cliente vea exactamente qué quitar o qué falta
    const lista = piezas.length ? ` (${enumerar(piezas.map((p) => (p.n > 1 ? `${p.color} x${p.n}` : p.color)))})` : "";
    return { texto: `Me confirmas: pediste ${s.cantidad} camisetas y me indicas ${total}${lista}. ${faltan > 1 ? `¿Me dices los colores de las ${faltan} que faltan?` : faltan === 1 ? "¿Me dices el color de la que falta?" : `¿Cuál quitamos para que queden ${s.cantidad}?`}` };
  }
  if (!s.cantidad) {
    if (!tramo(total)) return { texto: `Las promos son de ${listaPromosCamisetas(producto)} camisetas 😊. ¿Cuál te sirve?` };
    s.cantidad = total;
  }
  if (piezas.some((p) => !p.tal)) {
    s.piezasPendientesTexto = piezas;
    const sinTalla = piezas.filter((p) => !p.tal);
    const quien = sinTalla.length === piezas.length ? "las quieres" : `le pongo a ${enumerar(sinTalla.map(nombrePieza))}`;
    return { texto: `Anoté ${detallePiezas(piezas)}. ¿En qué talla ${quien}? Tenemos tallas slim fit: S, M, L, XL y XXL 😊.` };
  }
  return confirmarPiezasCamisetas(s, producto, piezas);
}
// El cliente dice solo una talla: vale para todas las camisetas. Si ya hay colores anotados, se aplica a esos
function aplicarTallaTodas(s, producto, talla) {
  if (s.piezasPendientesTexto) {
    // Colores sin cantidad ("yo las quiero en blanco"): la talla queda anotada para ellos y se pregunta cuántas
    if (!s.cantidad && s.piezasPendientesTexto.every((p) => !p.explicito)) {
      s.tallaCamisetas = talla;
      s.piezasPendientesTexto = s.piezasPendientesTexto.map((p) => ({ ...p, tal: p.tal || talla }));
      return { texto: `Perfecto, todas en ${talla} 😊. ${producto.respuestas.cierre_cantidad}` };
    }
    // Si ninguna pieza tenía talla, se dice que la talla quedó para todas: así la respuesta no es igual a la anterior (y no se calla)
    const sinTallaAntes = s.piezasPendientesTexto.every((p) => !p.tal);
    const r = resolverPiezas(s, producto, s.piezasPendientesTexto.map((p) => ({ ...p, tal: p.tal || talla })));
    return sinTallaAntes && r && typeof r.texto === "string" ? { ...r, texto: `Perfecto, todas en ${talla} 😊. ${r.texto}` } : r;
  }
  if (s.piezasPedido) {
    // Ya tiene esa talla en todas: no se vuelve a preguntar, se sigue con la ciudad
    if (s.piezasPedido.every((p) => p.tal === talla)) {
      s.confirmarPiezas = false;
      return { texto: "Perfecto 😊.", cierre: cierreFaltante(s, producto) };
    }
    return resolverPiezas(s, producto, s.piezasPedido.map((p) => ({ ...p, tal: talla })));
  }
  // Todavía no hay colores: la talla queda para todas y solo se pide qué colores
  s.tallaCamisetas = talla;
  return { texto: `Perfecto, todas en ${talla} 😊. ${s.cantidad ? "¿Qué colores quieres?" : "¿Cuántas camisetas y de qué colores?"}` };
}
// Número y color de la casa o del edificio ("casa 12 blanca", "casa azul", "depto 3"): no son camisetas
const QUITAR_CASA = /\b(casa|edificio|departamento|depto|dpto|local|porton|fachada|pared|puerta|piso|numero|num)\b\.?(\s*#?\s*\d+[a-z]?)?(\s+(de\s+)?(color\s+)?(es\s+)?(blanc[oa]s?|negr[oa]s?|roj[oa]s?|verd[ea]s?|azul(es)?|amarill[oa]s?|gris(es)?|caf[ée]s?|naranj[ao]s?|rosad[oa]s?|celeste|crema|plomo|marr[óo]n|beige|morad[oa]|dorad[oa]|plata|platead[oa]s?|vino|caqui|terracota))?/gi;
// En el formulario también se leen la cantidad, los colores y las tallas de las camisetas ("5 XL 3 negras y 2 blancas").
// Devuelve lo que se anotó (anota) y la pregunta de lo que falta (pregunta). Null si el mensaje no habla de camisetas
// Separa un mensaje del formulario en las líneas de piezas (colores, tallas, cantidades) y las demás (datos del pedido)
// Una línea es pieza si trae colores de la carta, un color que no hay, una cantidad ("las 5") o una talla para todas ("Todas en XL").
// Un teléfono o una dirección nunca es pieza: si no, un dato del pedido se contaría como camiseta
const PISTA_DIRECCION = /calle|avenida|\bav\b|casa|referencia|edificio|depto|departamento|frente|esquina|conjunto/;
function esLineaDePieza(l, pendientes = false) {
  if (esListaDeColoresCamiseta(l) || /\b\d{1,2}\s*(camisetas?|piezas?|unidades?)\b/i.test(l)) return true;
  // Con piezas ya anotadas, un número solo es la cantidad que confirma el cliente
  // Solo un número que sea promo (3, 5, 7, 8 o la pareja): un 12 de la dirección no es una cantidad
  if (pendientes && /^\d{1,2}$/.test(l.trim()) && tramoCamiseta(PRODUCTOS["CAMI-01"], Number(l.trim()))) return true;
  const n = norm(l);
  if (/\d{7,}/.test(n) || PISTA_DIRECCION.test(n)) return false;
  return coloresFueraDeCarta(normalizarTonosCamiseta(n)).length > 0 || cantidadConArticulo(norm(normalizarTallas(l))) !== null || Boolean(tallaSola(norm(normalizarTallas(l))));
}
// Una línea de saludo o de interés ("Me interesa", "Hola") no es dato del pedido: si no, termina en la dirección
const SALUDO_O_INTERES = /^(me interesa|me interesan|me gustaria|quisiera|quiero|hola|buen[oa]s?( dias| tardes| noches)?|gracias|ok|okey|si|bueno|vale|perfecto)[\s!.,?¿]*$/;
const sinSaludos = (texto) => String(texto).split("\n").filter((l) => !SALUDO_O_INTERES.test(norm(l.trim()))).join("\n");
function lineasDeColoresCamiseta(texto, s = null) {
  const lineas = String(texto).split("\n").map((l) => l.trim()).filter(Boolean);
  const pendientes = Boolean(s?.piezasPendientesTexto?.length);
  const esPieza = (l) => esLineaDePieza(l, pendientes);
  return {
    piezas: lineas.filter(esPieza).join("\n"),
    datos: lineas.filter((l) => !esPieza(l) && !SALUDO_O_INTERES.test(norm(l))).join("\n"),
  };
}

function leerPiezasFormularioBase(s, producto, texto) {
  // El número de casa ("casa 12 blanca") no es una cantidad de camisetas: se quita antes de leer
  const sinCasa = texto.replace(QUITAR_CASA, " ");
  const tn = norm(normalizarTallas(sinCasa)).replace(/\s+/g, " ");
  const tramo = (n) => tramoCamiseta(producto, n);
  const soloTalla = s.piezasPendientesTexto ? tallaSola(tn) : null;
  const pc = soloTalla ? null : piezasDeTextoCamisetas(sinCasa, producto, s.tallaCamisetas || null);
  // La cantidad: "5 camisetas", o "las 5" si el mensaje no trae colores con número ("las 2 negras" son piezas)
  // Con piezas ya anotadas, un número solo ("5") es la cantidad que el cliente confirma
  const numeroSolo = s.piezasPendientesTexto && /^\d{1,2}$/.test(tn.trim()) && tramoCamiseta(producto, Number(tn.trim())) ? Number(tn.trim()) : null;
  const cant = cantidadCamisetas(tn) ?? (pc && pc.piezas.some((p) => p.explicito) ? null : cantidadConArticulo(tn)) ?? numeroSolo;
  // "Todas en XL" (o "XL" sola con piezas pendientes): la talla vale también para las piezas que lleguen después
  const tallaParaTodas = tn.match(/\btodas?\s+(?:en\s+|de\s+)?(?:talla\s+)?(xxl|xl|l|m|s)\b/);
  if (tallaParaTodas) s.tallaCamisetas = tallaParaTodas[1].toUpperCase();
  else if (soloTalla) s.tallaCamisetas = soloTalla;
  // "3 camisetas caqui XL": un solo color sin número y con cantidad son todas de ese color (como en la respuesta normal)
  if (pc && cant && cant > 1 && pc.piezas.length === 1 && !pc.piezas[0].explicito) {
    pc.piezas[0] = { ...pc.piezas[0], n: cant, explicito: true };
    pc.total = cant;
  }
  // Más camisetas que la promo más grande no es un pedido: es otro número del mensaje
  if (pc && pc.total > 8 && !cant) return null;
  // Una lista de colores sin números ("Blanco\nAbano\nVerde pino") también son las piezas del pedido, igual que fuera del formulario
  const listaDeColores = Boolean(pc) && esListaDeColoresCamiseta(sinCasa);
  const hayPiezas = Boolean(soloTalla || cant || (pc && pc.piezas.some((p) => p.explicito)) || (pc && s.piezasPendientesTexto) || listaDeColores);
  // Un solo color sin cantidad ni talla ("yo las quiero en blanco"): se guarda y se pregunta cuántas, como en la respuesta normal
  if (pc && !cant && !soloTalla && pc.piezas.length === 1 && !pc.piezas[0].explicito && !s.piezasPendientesTexto && !s.cantidad) {
    s.piezasPendientesTexto = pc.piezas;
    return { pregunta: `Anoté ${pc.piezas[0].color} 😊. ${producto.respuestas.cierre_cantidad}` };
  }
  if (!hayPiezas) return null;
  // Un color dicho antes que la cantidad ("yo las quiero en blanco" y luego "5 camisetas") es de esa cantidad
  if (cant && !(pc && pc.piezas.length) && s.piezasPendientesTexto?.length === 1 && !s.piezasPendientesTexto[0].explicito) s.piezasPendientesTexto = [{ ...s.piezasPendientesTexto[0], n: cant, explicito: true, tal: s.piezasPendientesTexto[0].tal || s.tallaCamisetas || null }];
  // Las piezas que quedaron sin talla reciben la talla que dice el cliente; las demás se suman a las que ya hay
  // Las piezas ya anotadas se conservan aunque llegue otra cantidad: nunca se descartan en silencio. Si un color se repite, la última vez lo reemplaza
  const nuevasPiezas = pc ? pc.piezas : [];
  const piezas = soloTalla
    ? s.piezasPendientesTexto.map((p) => ({ ...p, tal: p.tal || soloTalla }))
    : [...(s.piezasPendientesTexto ? s.piezasPendientesTexto.filter((p) => !nuevasPiezas.some((q) => q.color === p.color)) : []), ...nuevasPiezas];
  if (!piezas.length) {
    // Solo la cantidad ("quiero 5 camisetas"): se pregunta de qué colores y tallas
    if (!tramo(cant)) return { pregunta: `Las promos son de ${listaPromosCamisetas(producto)} camisetas 😊. ¿Cuál te sirve?` };
    s.cantidad = cant;
    return { pregunta: producto.respuestas.cierre_piezas };
  }
  const total = piezas.reduce((t, p) => t + p.n, 0);
  const cantidad = cant || s.cantidad || total;
  if (!tramo(cantidad)) {
    // Las piezas ya nombradas quedan guardadas: el cliente solo elige la promo y no se le vuelve a preguntar el color
    s.piezasPendientesTexto = piezas;
    return { pregunta: `Anoté ${detallePiezas(piezas)}. Las promos son de ${listaPromosCamisetas(producto)} camisetas 😊. ¿Cuál te sirve?` };
  }
  if (total !== cantidad) {
    s.cantidad = cantidad;
    s.piezasPendientesTexto = piezas;
    const faltan = cantidad - total;
    return { pregunta: `Me confirmas: pediste ${cantidad} camisetas y me indicas ${total}. ${faltan === 1 ? "¿Me dices el color de la que falta?" : faltan > 0 ? `¿Me dices los colores de las ${faltan} que faltan?` : `¿Cuál quitamos para que queden ${cantidad}?`}` };
  }
  s.cantidad = cantidad;
  if (piezas.some((p) => !p.tal)) {
    s.piezasPendientesTexto = piezas;
    const sinTalla = piezas.filter((p) => !p.tal);
    const quien = sinTalla.length === piezas.length ? "las quieres" : `le pongo a ${enumerar(sinTalla.map(nombrePieza))}`;
    return { pregunta: `Anoté ${detallePiezas(piezas)}. ¿En qué talla ${quien}? Tenemos tallas slim fit: S, M, L, XL y XXL 😊.` };
  }
  s.piezasPendientesTexto = null;
  s.piezasPedido = piezas;
  s.piezas = detallePiezas(piezas);
  return { anota: `Anotado: ${etiquetaCamisetas(cantidad)} por $${tramo(cantidad).precio.toFixed(2)} (${s.piezas}) 😊. ${PLAZO_DEMORA}` };
}

// Un color que no hay ("crema") no se descarta en silencio: se dice antes de las piezas. Como en la respuesta normal, la lista de colores sale una sola vez
function avisoColoresFuera(s, producto, texto) {
  const fuera = coloresFueraDeCarta(normalizarTonosCamiseta(norm(texto)));
  const yaAvisados = s.coloresFueraAvisados || [];
  const nuevos = fuera.filter((c) => !yaAvisados.includes(c));
  if (!nuevos.length) return null;
  s.coloresFueraAvisados = [...new Set([...yaAvisados, ...fuera])];
  const listaDicha = Boolean(s.coloresListaDicha);
  s.coloresListaDicha = true;
  return listaDicha ? `No tenemos ${enumerar(nuevos)} 😊.` : `No tenemos ${enumerar(nuevos)} 😊. Los colores que sí tenemos son ${enumerar(producto.colores)}.`;
}
// Lee las piezas del formulario y antepone el aviso de los colores que no hay
function leerPiezasFormulario(s, producto, texto) {
  const aviso = avisoColoresFuera(s, producto, texto);
  const r = leerPiezasFormularioBase(s, producto, texto);
  if (!aviso) return r;
  if (!r) return { pregunta: aviso };
  return { ...r, pregunta: r.pregunta ? `${aviso} ${r.pregunta}` : r.pregunta, anota: r.anota ? `${aviso} ${r.anota}` : r.anota };
}

// Preguntas de ajuste ("pero son ajustadas", "al cuerpo", "o son flojas"): no hablan de colores ni de cantidad
const AJUSTE_CAMISETAS = /\b(ajustad[oa]s?|ajustan?|al cuerpo|floj[oa]s?|holgad[oa]s?|apretad[oa]s?|apretan?|ahorc\w*|entallad[oa]s?|pegad[oa]s?|grand[ea]s?|chic[oa]s?)\b/;
// Holgadas o ajustadas: las camisetas son slim fit, a la medida, y no aprietan ni ahorcan el cuerpo. Estas preguntas mandan la foto de referencia (fotos_ajuste)
const AJUSTADA_CAMISETAS = /\b(ajustad[oa]s?|ajustan?|apretad[oa]s?|apretan?|entallad[oa]s?|pegad[oa]s?|ahorc\w*)\b/;
const HOLGADA_CAMISETAS = /\b(holgad[oa]s?|floj[oa]s?|al cuerpo)\b/;
// Las preguntas de ajuste no mandan la guía de tallas: solo la manda el cliente cuando la pide.
// Después de la primera respuesta no se repite la pregunta de colores: cada vez sale otra frase, para no sonar igual
const RESPUESTAS_AJUSTE_REPETIDA = [
  "Sí, son holgadas 😊. No aprietan el cuerpo.",
  "Como te digo, son holgadas 😊 y no aprietan el cuerpo.",
  "Es corte holgado 😊. Si quieres las medidas por talla, escríbeme “guía de tallas”.",
];
function respuestaAjusteCamiseta(s, producto, tn = "") {
  const fotosAjuste = fotosExistentes({ ...producto, fotos: producto.fotos_ajuste || [] });
  if (AJUSTADA_CAMISETAS.test(tn)) return { texto: "Son holgadas 😊. Quedan así, como se ven en las fotos.", fotos: fotosAjuste };
  if (HOLGADA_CAMISETAS.test(tn)) return { texto: "Sí, son holgadas 😊. Son a la medida, pero no aprietan ni ahorcan el cuerpo.", fotos: fotosAjuste };
  const veces = s.ajustesCamiseta || 0;
  s.ajustesCamiseta = veces + 1;
  if (veces === 0) {
    // Si ya anotó colores y falta la talla, la pregunta es la talla (no los colores otra vez)
    const faltaTalla = Boolean(s.cantidad && (s.piezasPendientes?.length || s.piezasPendientesTexto?.length) && !s.tallaCamisetas);
    const cierre = faltaTalla ? "¿En qué talla las quieres? Tenemos tallas slim fit: S, M, L, XL y XXL 😊." : cierreFaltante(s, producto);
    const explicacion = "Son holgadas 😊, no aprietan el cuerpo.";
    return { texto: cierre ? `${explicacion} ${cierre}` : explicacion };
  }
  return { texto: RESPUESTAS_AJUSTE_REPETIDA[Math.max(0, Math.min(veces - 1, RESPUESTAS_AJUSTE_REPETIDA.length - 1))] };
}
// Colores que no están en la carta de camisetas, con las formas en que los escribe el cliente.
// "Santa Rosa" (el lugar) no es el color rosado
const COLORES_FUERA_DE_CARTA = [
  ["petróleo", /\bpetroleos?\b/],
  ["rosado", /(?<!santa )\b(rosa|rosas|rosad[oa]s?)\b/],
  ["azul claro", /\bazul\s+(?:claro|cielo|bebes?)\b/],
  ["celeste", /\b(?:azul\s+)?celeste(?:s)?\b/],
  ["gris claro", /\bgris(?:es)?\s+claros?\b|\bgrisclaro\b/],
  ["blanco", /\bblanc(?:o|a|os|as)\b|\bwhite\b/],
  ["caqui", /\bcaqui(?:s)?\b|\bkh?aki\b|\bkaqui\b|\bhabanos?\b|\babanos?\b|\bbeige\b|\bcaf[eé]s?\b|\bcamel\b|\bmarron\b/],
  ["amarillo", /\bamarill[oa]s?\b/],
  ["naranja", /\bnaranjas?\b/],
  ["morado", /\bmorad[oa]s?\b|\blilas?\b|\bvioleta?s?\b/],
  ["turquesa", /\bturquesas?\b|\baguamarinas?\b/],
  ["mostaza", /\bmostazas?\b/],
  ["crema", /\bcremas?\b/],
  ["dorado", /\bdorad[oa]s?\b/],
  ["plateado", /\bplatead[oa]s?\b/],
  ["verde militar", /\bverde\s+militar(?:es)?\b/],
  ["verde oliva", /\bverde\s+oliv(?:a|as|o|os)\b|\boliv(?:a|as|o|os)\b/],
];
// Colores fuera de la carta que nombra el texto (ya normalizado)
const coloresFueraDeCarta = (tn) => COLORES_FUERA_DE_CARTA.filter(([, re]) => re.test(tn)).map(([nombre]) => nombre);
// Se quitan del texto antes de contar las piezas: "verde militar" no debe contar como verde pino
const quitarColoresFueraDeCarta = (tn) =>
  COLORES_FUERA_DE_CARTA.reduce((t, [, re]) => t.replace(new RegExp(re.source, "g"), " "), tn).replace(/\s+/g, " ").trim();
// Responde a la cantidad, a los colores y a las tallas del mensaje. Null si el mensaje no trae nada de eso
// Un color que no hay ("petróleo", "rosado", "celeste"): se dice cuáles no hay y cuáles sí, y se manda la carta de colores
// una sola vez en la conversación. Si el cliente vuelve a pedir uno que ya se le dijo que no hay, no se repite la lista ni la foto
// Colores y descuento en el mismo mensaje: la respuesta de colores va primero y el descuento se confirma con el equipo (igual que en un mensaje aparte)
// Pregunta por la entrega sin signo de pregunta ("si llegan ahora", "si lle gan ahora", "cuánto demora")
const PREGUNTA_ENTREGA_CAMISETAS = /\b(lle\s?g(a|an|aria|arian|ue|ar|o)|demor\w*|tardan?|tardar\w*)\b/;
// Antepone una frase al texto de una respuesta (texto, lista o objeto con texto); sin frase, la respuesta sale igual
function anteponerTexto(r, frase) {
  if (!r || !frase) return r;
  if (typeof r === "string") return `${frase} ${r}`;
  if (Array.isArray(r.texto)) return { ...r, texto: [frase, ...r.texto] };
  if (typeof r.texto === "string") return { ...r, texto: `${frase} ${r.texto}` };
  return r;
}
function responderCamisetas(s, producto, texto) {
  // "hay de 3 o 5?": pregunta por dos promos a la vez; se contesta con el precio de cada una (sin pedir colores)
  const dosPromos = norm(texto).match(/\bde\s+(\d{1,2})\s+o\s+(\d{1,2})\b/);
  if (dosPromos && !piezasDeTextoCamisetas(texto, producto, null)) {
    const tramos = [dosPromos[1], dosPromos[2]].map((n) => tramoCamiseta(producto, Number(n)));
    if (tramos.every(Boolean)) {
      return { texto: `Sí 😊. Tenemos ${tramos.map((t) => `${t.cantidad} camisetas por $${t.precio.toFixed(2)}`).join(" y ")}, con envío gratis y pagas al recibir 💵. ¿Cuál te sirve?` };
    }
  }
  // El azul ya no se vende: si lo piden y no hay otra pieza, se dice y se muestran los colores que sí hay
  if (/\b(azul|azules|marino|navy)\b/.test(norm(texto)) && !piezasDeTextoCamisetas(texto, producto, null)) {
    return { texto: `Ya no tenemos azul 😊. Tenemos ${enumerar(producto.colores)}. Mira la foto de colores.` };
  }
  const r0 = responderCamisetasColores(s, producto, texto);
  // Si pidió azul junto a otras piezas, las demás se anotan y se avisa que el azul ya no hay
  const avisoAzul = "Ya no tenemos azul 😊.";
  const rAzul = !r0 || !/\b(azul|azules|marino|navy)\b/.test(norm(texto)) ? r0
    : typeof r0 === "string" ? `${avisoAzul} ${r0}`
    : Array.isArray(r0.texto) ? { ...r0, texto: [avisoAzul, ...r0.texto] }
    : typeof r0.texto === "string" ? { ...r0, texto: `${avisoAzul} ${r0.texto}` } : r0;
  // "Negro, caqui y blanco pero si llegan ahora": la pregunta de entrega va con los colores (a veces sin signo de pregunta, o con una letra mal escrita).
  // Se contesta con el plazo de siempre, antes de lo que sigue en la respuesta; la pregunta que quede (la talla o la ciudad) sigue igual
  const tn = norm(texto);
  const entrega = PREGUNTA_ENTREGA_CAMISETAS.test(tn) && producto.respuestas?.tiempo_entrega && piezasDeTextoCamisetas(texto, producto, null)?.piezas.length && !/cobertura inmediata|demora de 3 a 4|llega de 3 a 4/.test(JSON.stringify(rAzul ?? "")) ? producto.respuestas.tiempo_entrega : null;
  const r = anteponerTexto(rAzul, entrega);
  const pideDescuento = /descuento|rebaja/.test(tn) && !/\bconfirmar\w*\b/.test(JSON.stringify(r?.texto ?? ""));
  if (!r || !pideDescuento || !piezasDeTextoCamisetas(texto, producto, null)?.piezas.length) return r;
  const aviso = "Sobre el descuento, déjame confirmarlo con el equipo 😊.";
  const base = typeof r === "string" ? { texto: r } : r;
  return { ...base, texto: typeof base.texto === "string" ? `${base.texto} ${aviso}` : [...base.texto, aviso] };
}
function responderCamisetasColores(s, producto, texto) {
  const tn = normalizarTonosCamiseta(norm(texto));
  // Manga larga o cuello en V: no se anota como pedido ("3 de manga larga" no son 3 camisetas). Se dice que no hay y se mandan modelos y colores
  if (intencionesDelMensaje(tn, producto).includes("sin_variante")) return conCierre(respuestaDeVarias(["sin_variante"], producto, s, texto), s, producto);
  const fuera = coloresFueraDeCarta(tn);
  if (!fuera.length) return responderCamisetasBase(s, producto, texto);
  const yaAvisados = s.coloresFueraAvisados || [];
  const nuevos = fuera.filter((c) => !yaAvisados.includes(c));
  s.coloresFueraAvisados = [...new Set([...yaAvisados, ...fuera])];
  const sinColor = quitarColoresFueraDeCarta(tn);
  const r = responderCamisetasBase(s, producto, sinColor);
  // Una pregunta de precio ("cuánto cuesta la celeste") la contesta el flujo normal: el aviso no la reemplaza
  if (!r && /cuest|precio|cuanto|valen|\bvale\b|cobr/.test(sinColor)) return null;
  // La lista de colores que sí hay se dice una vez: después, solo se avisa el color nuevo
  const listaDicha = Boolean(s.coloresListaDicha);
  const aviso = nuevos.length
    ? (listaDicha ? `No tenemos ${enumerar(nuevos)} 😊.` : `No tenemos ${enumerar(nuevos)} 😊. Los colores que sí tenemos son ${enumerar(producto.colores)}.`)
    : "Ese tampoco lo tenemos 😊.";
  if (nuevos.length) s.coloresListaDicha = true;
  // La carta de colores (primera foto del producto) sale una sola vez: si ya la mandó la bienvenida u otra respuesta, no se repite
  const archivoCarta = (producto.fotos || [])[0]?.archivo;
  const cartaSalio = Object.values(s.fotosEnviadas || {}).some((f) => f.archivo === archivoCarta);
  const carta = nuevos.length && !cartaSalio ? fotosExistentes({ ...producto, fotos: (producto.fotos || []).slice(0, 1) }) : [];
  if (!r) return carta.length ? { texto: aviso, fotos: carta } : { texto: aviso };
  const conAvisoTexto = conAviso(r, aviso);
  return carta.length ? { ...conAvisoTexto, fotos: [...(r.fotos || []), ...carta] } : conAvisoTexto;
}
// Colores de la carta que el cliente no descartó ("menos blanca y negra")
function coloresRestantesCamiseta(s, producto) {
  const descartados = s.descartadosCamisetas || [];
  return (producto.colores || []).filter((c) => !descartados.includes(c));
}
// "todos los colores", "las cuatro de la foto", "los 4 colores que están ahí", "los colores de la foto": con la carta a la vista
// son una camiseta de cada color. También "quiero todos" o "las cuatro" justo después de mandar la carta.
// "quiero 4" no cuenta: es una cantidad y los colores se preguntan
function pideTodosLosColoresDeLaCarta(tn, s) {
  const t = tn.replace(/\b(cuanto|cuesta|cuestan|vale|valen|precio|sale|salen|por favor|porfa)\b/g, " ").replace(/\s+/g, " ").trim();
  // Con talla, cantidades distintas o una pregunta por cuántos o cuáles colores, no es una de cada color
  if (/\b(talla|tallas|dos|tres|cinco|2|3|5|cuantos|cuales)\b/.test(t)) return false;
  const colores = /\bcolou?res?\b/.test(t);
  const todos = /\b(4|cuatro|tod(?:os|as))\b/.test(t);
  const foto = /\b(fotos?|imagen(?:es)?|carta|ahi|alla|alli)\b/.test(t);
  if ((todos && colores) || (colores && foto) || (todos && foto)) return true;
  const reciente = Boolean(s?.cartaVistaEn) && Date.now() - s.cartaVistaEn < CARTA_VISTA_MS;
  return reciente && /^(?:quiero |quisiera |dame |me das |yo quiero )?(?:(?:las|los) (?:cuatro|4)|tod(?:os|as))$/.test(t);
}
// Si el cliente también pregunta el precio, el de las piezas que pidió va antes del resumen de colores
function conPrecioAntes(resp, producto, n) {
  const tramo = tramoCamiseta(producto, n);
  if (!tramo || !resp || typeof resp !== "object" || !resp.texto) return resp;
  const linea = `${n === 1 ? "La camiseta sale" : `Las ${n} camisetas salen`} $${Number(tramo.precio).toFixed(2)} con envío gratis y pagas al recibir 💵.`;
  return { ...resp, texto: [linea, ...[resp.texto].flat()] };
}
// Lo que queda después de descartar colores: una camiseta de cada color. Con la talla ya dicha se confirma el pedido;
// si no, se resume lo que quiere y se pide solo la talla
function resumenColoresRestantes(s, producto, restantes) {
  if (s.cantidad !== restantes.length) {
    s.piezas = null;
    s.piezasPedido = null;
  }
  s.cantidad = restantes.length;
  const tal = s.tallaCamisetas || null;
  const piezas = restantes.map((c) => ({ color: c, forma: c, n: 1, tal }));
  if (tal) return confirmarPiezasCamisetas(s, producto, piezas);
  s.piezasPendientesTexto = piezas;
  return { texto: `Quieres estos colores, una camiseta de cada uno: ${enumerar(restantes)} 😊. ¿Me indicas la talla que deseas para todas? Tenemos tallas slim fit: S, M, L, XL y XXL.` };
}
function responderCamisetasBase(s, producto, texto) {
  const r = producto.respuestas;
  const tn = norm(normalizarTallas(texto));
  if (/\bxxxl\b/.test(tn)) return { texto: r.talla_fuera };
  // "blanco abajo": la posición en la foto no dice el color. Se anotan los colores y la talla que sí dijo y se pregunta el que falta
  if (POSICION_FOTO.test(tn)) {
    const dichos = piezasDeTextoCamisetas(texto, producto, null);
    const piezas = dichos ? dichos.piezas : [];
    const tallaDicha = tallaDeMensaje(tn);
    s.piezasPendientesTexto = piezas.length ? piezas.map((p) => ({ ...p, tal: p.tal || tallaDicha })) : null;
    if (tallaDicha) s.tallaCamisetas = tallaDicha;
    const colores = piezas.map((p) => p.color);
    const anotado = colores.length ? `Anoté ${colores.join(" y ")}${tallaDicha ? `, todas en ${tallaDicha}` : ""}. ` : "";
    return { texto: `${anotado}¿De qué color es el de abajo? 😊` };
  }
  // Lo que dice este mensaje, sin contar la talla que el cliente dio antes
  const delMensaje = piezasDeTextoCamisetas(texto, producto, null);
  // "Todas en XL" dentro de la lista: la talla vale también para las piezas que lleguen después ("Negro")
  const tallaParaTodasMensaje = tn.match(/\btodas?\s+(?:en\s+|de\s+)?(?:talla\s+)?(xxl|xl|l|m|s)\b/);
  if (tallaParaTodasMensaje) s.tallaCamisetas = tallaParaTodasMensaje[1].toUpperCase();
  // Colores que descarta ("menos blanca y negro"): quedan anotados y no son piezas del pedido
  const descartes = coloresDescartados(texto, producto);
  if (descartes.length) s.descartadosCamisetas = [...new Set([...(s.descartadosCamisetas || []), ...descartes])];
  // Un color que vuelve a pedir deja de estar descartado
  if (delMensaje && s.descartadosCamisetas) s.descartadosCamisetas = s.descartadosCamisetas.filter((c) => !delMensaje.piezas.some((p) => p.color === c));
  const conColores = Boolean(delMensaje && delMensaje.piezas.length);
  // "quita el azul" o "sin azul" con un pedido ya armado: se quita y se vuelve a revisar lo que hay
  if (descartes.length && !conColores && s.piezasPendientesTexto) return resolverPiezas(s, producto, s.piezasPendientesTexto);
  // La carta tiene solo estos colores (por ahora): "una de cada color" o nombrar todos es llevarse una de cada uno.
  // No se vuelven a preguntar los colores: se resume el pedido, con la talla si ya la dijo
  const coloresDeCarta = coloresRestantesCamiseta(s, producto);
  const sinPregunta = !/[?¿]/.test(texto);
  // "¿cuánto cuestan las cuatro de la foto?" también pregunta el precio: la pregunta no impide la respuesta de colores
  const preguntaPrecioCarta = /\b(cuanto|cuesta|cuestan|vale|valen|precio|sale|salen)\b/.test(tn) && !/envio|entrega|llega|pag/.test(tn);
  const pideUnaDeCada = (sinPregunta || preguntaPrecioCarta) && (/\b(una|uno|1)\s+de\s+cada\b|\btod(?:os|as)\s+(?:los\s+|las\s+)?colores\b/.test(tn) || pideTodosLosColoresDeLaCarta(tn, s));
  const nombraTodos = Boolean(delMensaje) && sinPregunta && !cantidadCamisetas(tn) && coloresDeCarta.length > 0 && delMensaje.total === coloresDeCarta.length && coloresDeCarta.every((c) => delMensaje.piezas.some((p) => p.color === c && p.n === 1));
  if ((pideUnaDeCada || nombraTodos) && coloresDeCarta.length && tramoCamiseta(producto, coloresDeCarta.length)) {
    const tallaDicha = tallaDeMensaje(tn) || tn.match(/\ben\s+(xxl|xl|l|m|s)\b/)?.[1]?.toUpperCase() || null;
    if (tallaDicha) s.tallaCamisetas = tallaDicha;
    const resumen = resumenColoresRestantes(s, producto, coloresDeCarta);
    return preguntaPrecioCarta ? conPrecioAntes(resumen, producto, coloresDeCarta.length) : resumen;
  }
  // La cantidad: "5 camisetas"; un número solo (cuando ya preguntamos cuántas); "quiero 5" o "5 xxl"; o las piezas con su número, aunque pregunte el precio
  // Con una cantidad ya anotada, 1 o 2 piezas nombradas son parte del pedido, no una cantidad nueva
  const piezasContadas = !/[?¿]/.test(texto) && delMensaje && delMensaje.piezas.some((p) => p.explicito) && !(s.cantidad && delMensaje.total < 3) ? delMensaje.total : null;
  // "2 xxl" con una cantidad ya anotada: 1 o 2 no son una cantidad nueva (no hay venta), así que el número es de piezas y la talla vale para todas
  const piezasDeTalla = Boolean(s.cantidad && !conColores && /\b\d{1,2}\s+(?:xxl|xl|l|m|s)\b/.test(tn) && (cantidadSinColores(tn) ?? 99) < 3);
  let cant = cantidadCamisetas(tn) ?? (conColores ? null : cantidadConArticulo(tn)) ?? (/^\d{1,2}$/.test(tn.trim()) ? Number(tn.trim()) : null) ?? (conColores || piezasDeTalla ? null : cantidadSinColores(tn)) ?? piezasContadas;
  // "Quiero 2 ... azul y beige": dos colores nombrados con el 2 son dos camisetas (la pareja), no una pregunta por la cantidad
  if (!cant && conColores && delMensaje && delMensaje.total === 2 && /\b(?:2|dos)\b/.test(tn)) cant = 2;
  if (piezasDeTalla && !cant && !/[?¿]/.test(texto)) {
    // Si las piezas ya tienen su talla, "2 xl" no cambia todas: se pregunta cuáles cambian
    if (s.piezasPedido?.length) return { texto: `Ya tienes las tallas anotadas 😊. ¿Qué camisetas quieres cambiar a ${tallaDeMensaje(tn)}?` };
    return aplicarTallaTodas(s, producto, tallaDeMensaje(tn));
  }
  const conTalla = Boolean(delMensaje && delMensaje.piezas.some((p) => p.tal));
  const disponibilidad = DISPONIBILIDAD_CAMISETAS.test(tn);
  const preguntaPrecio = /cuest|precio|cuanto|valen|\bvale\b|cobr|descuento|rebaja/.test(tn);
  // "¿Tiene alguna promo?" sin cantidad ni colores: se dan las promos que se ofrecen y, si el pedido no está empezado, se pregunta cuál sirve
  if (/\bpromos?\b|\bofertas?\b|\bpacks?\b/.test(tn) && !cant && !conColores && !conTalla && !preguntaPrecio) {
    const lista = enumerar(promosQueSeOfrecen(producto).map((p) => `${p.cantidad} por $${Number(p.precio).toFixed(2)}`));
    return { texto: `Sí tenemos promos 😊: ${lista}. Envío gratis y pagas al recibir.${s.cantidad ? "" : " ¿Cuál te sirve?"}` };
  }
  // Ajuste de la camiseta, sin cantidad, colores ni talla en el mensaje: se contesta con las medidas, sin volver a pedir colores
  if (!cant && !conColores && !conTalla && AJUSTE_CAMISETAS.test(tn)) return respuestaAjusteCamiseta(s, producto, tn);
  // Un descuento junto a colores ("negra blanca caqui ... algún descuento") no corta el pedido: los colores se anotan y el descuento se aclara después
  if (!cant && (disponibilidad || /[?¿]/.test(texto) || (preguntaPrecio && !(conColores && /descuento|rebaja/.test(tn))))) {
    // "¿tienen en vino?": se responde con el color de la carta. Las demás preguntas las responden las reglas de siempre
    if (disponibilidad && delMensaje && !conTalla && !preguntaPrecio) {
      const nombres = [...new Set(delMensaje.piezas.map((p) => nombrePieza({ ...p, n: 1 }).replace(/^1 /, "")))];
      return { texto: `Sí tenemos ${enumerar(nombres)} 😊. ¿Cuántas camisetas y en qué talla las quieres?` };
    }
    return null;
  }
  // Solo una talla ("xxl", "talla L"): vale para todas
  const talla = !cant && !delMensaje ? tallaSola(tn) : null;
  if (talla) return aplicarTallaTodas(s, producto, talla);
  let pc = conColores ? piezasDeTextoCamisetas(texto, producto, s.tallaCamisetas || null) : null;
  // Un solo color sin talla ni cantidad ("quiero negro") todavía no es un pedido. Con la cantidad ya anotada ("5 camisetas" y luego "1 beige claro"), sí es una pieza del pedido
  // Un solo color sin talla ni cantidad ("yo las quiero en blanco"): se guarda y se pregunta cuántas. La cantidad que llegue después es de ese color
  if (pc && !cant && !conTalla && pc.total === 1 && !s.piezasPendientesTexto && !s.cantidad) {
    s.piezasPendientesTexto = pc.piezas;
    return { texto: `Anoté ${enumerar(pc.piezas.map((p) => p.color))} 😊. ${r.cierre_cantidad}` };
  }
  // "Quiero todas menos caqui y verde", o "menos blanca y negra" con la cantidad ya anotada: lo que queda son las camisetas, una de cada color.
  // Solo si la cantidad coincide con los colores que quedan (o, sin cantidad, dijo "todos"); si no, se pregunta cuáles
  if (descartes.length && !conColores && !s.piezasPedido) {
    const restantes = coloresRestantesCamiseta(s, producto);
    const cantQueda = cant || s.cantidad;
    const quedanComoPiden = cantQueda ? cantQueda === restantes.length : /\btod(os|as)\b/.test(tn) && restantes.length > 0;
    if (restantes.length && quedanComoPiden && tramoCamiseta(producto, restantes.length)) return resumenColoresRestantes(s, producto, restantes);
  }
  if (!cant && !pc) {
    // Solo un descarte ("menos blanca y negra"): se anota y se pregunta lo que falta
    if (descartes.length) return { texto: `Anoté que no quieres ${enumerar(descartes)} 😊.`, cierre: cierreFaltante(s, producto) };
    // "...en la talla xl" sin colores: la talla queda para todas, igual que cuando la escribe sola
    const mt = !/[?¿]/.test(texto) ? tn.match(/\b(?:talla|tala|tallas)\s+(xxl|xl|l|m)\b/) : null;
    return mt ? aplicarTallaTodas(s, producto, mt[1].toUpperCase()) : null;
  }
  const tramo = (n) => tramoCamiseta(producto, n);
  // Piezas nombradas que suman una cantidad sin promo ("1 negra, 1 blanca, 1 caqui, 1 azul" = 4): no se pierden ni se pasan al equipo.
  // Se guardan, se dice lo anotado y se pregunta la promo; el siguiente mensaje ("5") usa esas mismas piezas
  if (cant && !tramo(cant) && delMensaje && delMensaje.total >= 3 && !cantidadCamisetas(tn) && !cantidadConArticulo(tn)) {
    const previas = s.piezasPendientesTexto ? s.piezasPendientesTexto.filter((p) => !delMensaje.piezas.some((q) => q.color === p.color)) : [];
    s.piezasPendientesTexto = [...previas, ...delMensaje.piezas];
    return { texto: `Anoté ${detallePiezas(s.piezasPendientesTexto)}. Las promos son de ${listaPromosCamisetas(producto)} camisetas 😊. ¿Cuál te sirve?` };
  }
  // Con 1 o 2 camisetas no hay venta, salvo la pareja de dos: si no hay tramo para la cantidad, solo se muestran las promos
  if (cant && cant < 3 && !tramoCamiseta(producto, cant)) return { texto: `Las promos son de ${listaPromosCamisetas(producto)} camisetas 😊. ¿Cuál te sirve?` };
  if (cant && !tramo(cant)) return { texto: `Para ${cant} camisetas te confirmo el precio con el equipo 😊. Las promos son de ${listaPromosCamisetas(producto)} camisetas.` };
  if (cant) {
    if (s.cantidad !== cant) {
      // Un número solo ("5" después de "3" colores ya confirmados) conserva los colores y tallas dichos: se pide solo lo que falta
      if (!conColores && !pc && !s.piezasPendientesTexto && s.piezasPedido?.length) s.piezasPendientesTexto = s.piezasPedido.map((p) => ({ ...p }));
      s.piezas = null; // si cambia la cantidad, el detalle de colores y tallas se vuelve a pedir
      s.piezasPedido = null;
    }
    s.cantidad = cant;
  }
  // Un color dicho antes que la cantidad ("yo las quiero en blanco" y luego "5 camisetas") es de esa cantidad (con o sin talla en el mensaje)
  if (cant && !pc && s.piezasPendientesTexto?.length === 1 && !s.piezasPendientesTexto[0].explicito) s.piezasPendientesTexto = [{ ...s.piezasPendientesTexto[0], n: cant, explicito: true, tal: s.piezasPendientesTexto[0].tal || s.tallaCamisetas || null }];
  // Cantidad y talla en el mismo mensaje ("quiero 5 xxl"): la talla vale para todas las piezas
  const tallaDicha = !conColores && !/[?¿]/.test(texto) ? tallaDeMensaje(tn) : null;
  if (cant && tallaDicha) {
    if (s.piezasPedido || s.piezasPendientesTexto) return aplicarTallaTodas(s, producto, tallaDicha);
    s.tallaCamisetas = tallaDicha;
  }
  // Solo la cantidad, con piezas ya anotadas ("5" después de la lista de colores): se usan esas piezas y solo se pregunta lo que falta
  if (cant && !pc && s.piezasPendientesTexto?.length) return resolverPiezas(s, producto, s.piezasPendientesTexto);
  if (pc) {
    // "5 camisetas negras": todo el pedido es de ese color
    // Un solo color sin número propio ("5 camisetas negras") lleva toda la cantidad; con su número ("2 camisetas y 1 blanca") ese número cuenta
    if (cant && pc.piezas.length === 1 && pc.total === 1 && !pc.piezas[0].explicito) {
      pc.piezas[0].n = cant;
      pc.total = cant;
    }
    // Colores que llegan en otro mensaje se suman a los que ya estaban pendientes, si este no trae cantidad nueva
    const previas = s.piezasPendientesTexto && !cant ? s.piezasPendientesTexto : [];
    // Un color que ya estaba pendiente y vuelve a decirse no se cuenta dos veces
    const nuevas = pc.piezas.filter((p) => !previas.some((q) => q.color === p.color));
    return resolverPiezas(s, producto, [...previas, ...nuevas]);
  }
  const detalle = s.piezas ? ` (${s.piezas})` : "";
  // Con colores y tallas, el bot confirma antes de pedir la ciudad
  if (s.piezas) {
    s.confirmarPiezas = true;
    return { texto: `Anotado: ${etiquetaCamisetas(s.cantidad)} por $${tramo(s.cantidad).precio.toFixed(2)}${detalle} 😊. ${PLAZO_DEMORA}`, cierre: cierreFaltante(s, producto) || undefined };
  }
  // Si ya dio talla, no se vuelve a preguntar: solo faltan los colores
  // La talla ya dicha va en la confirmación ("en talla XXL"); la pregunta de colores queda al final
  const cierre = s.tallaCamisetas ? "¿De qué colores las quieres? 😊" : cierreFaltante(s, producto);
  const prefijoDescarte = descartes.length ? `Anoté que no quieres ${enumerar(descartes)} 😊. ` : "";
  // Pregunta el precio de la promo y no trae colores ("7 quiero por cuánto sale"): se contesta el precio, no un pedido anotado
  const precioPromo = tramo(s.cantidad).precio.toFixed(2);
  // "7 no hay descuento": la promo de esa cantidad se confirma con su precio, no se cambia por otras promos
  const dichoDescuento = /descuento|rebaja/.test(tn) ? "Sí tenemos precio para " : "Las ";
  if (preguntaPrecio && !conColores && !/envio|entrega|llega|pag|contraentrega/.test(tn)) return { texto: `${prefijoDescarte}${dichoDescuento === "Las " ? (s.cantidad === 1 ? "La camiseta sale" : `Las ${s.cantidad} camisetas salen`) : `${dichoDescuento}${etiquetaCamisetas(s.cantidad)} por`} $${precioPromo} con envío gratis y pagas al recibir 💵.`, cierre };
  const enTalla = s.tallaCamisetas ? ` en talla ${s.tallaCamisetas}` : "";
  return { texto: `${prefijoDescarte}Anotado: ${etiquetaCamisetas(s.cantidad)}${enTalla} por $${precioPromo} 😊.`, cierre };
}

// Bienvenida: el texto del producto y las fotos que existan en la carpeta productos/fotos
function respuestaSaludo(producto, s) {
  const fotos = (producto.fotos || []).filter((f) => {
    const existe = fs.existsSync(path.join(__dirname, "productos", "fotos", f.archivo));
    if (!existe) console.error("FOTO_NO_ENCONTRADA", f.archivo);
    return existe;
  });
  const saludo = conOferta(producto, s).respuestas.saludo;
  // La carta de colores que se manda aquí es la que el cliente mira después ("las cuatro de la foto")
  if (producto.piezas) s.cartaVistaEn = Date.now();
  // Los zapatos: primero la pregunta de talla y modelo, y después las fotos para que las vea
  if (producto.consulta_antes_de_fotos) {
    const cierre = cierreFaltante(s, producto);
    return { texto: cierre ? [saludo, cierre] : saludo, fotos, esBienvenida: true };
  }
  // La pregunta de cierre (cantidad, talla, ciudad) va después de las fotos: primero el cliente ve el producto
  return { ...conCierre({ texto: saludo, fotos }, s, producto, true), cierreDespues: true, esBienvenida: true };
}

// Pie de cada video: aclara que es una referencia de cómo llega el producto (kit y NB-530)
const TEXTO_VIDEO_REFERENCIA = "Video de referencia: así te llega el producto";

// Las fotos se suben una vez a WhatsApp y se mandan por su ID. Así no depende de que WhatsApp pueda descargar el enlace público.
// El ID dura 30 días: se renueva a los 20 días. Si la subida falla, se manda el enlace como antes y queda el error en el log.
const FOTO_MEDIA_DIAS = 20;
const fotoMediaIds = new Map(); // archivo -> { id, subida }
async function subirFoto(foto) {
  const guardada = fotoMediaIds.get(foto.archivo);
  if (guardada && Date.now() - guardada.subida < FOTO_MEDIA_DIAS * 24 * 60 * 60 * 1000) return guardada.id;
  try {
    const ruta = path.join(__dirname, "productos", "fotos", foto.archivo);
    const mime = path.extname(foto.archivo).toLowerCase() === ".png" ? "image/png" : "image/jpeg";
    const form = new FormData();
    form.append("messaging_product", "whatsapp");
    form.append("type", mime);
    form.append("file", new Blob([fs.readFileSync(ruta)], { type: mime }), foto.archivo);
    const res = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${PHONE_NUMBER_ID}/media`, {
      method: "POST",
      headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}` },
      body: form,
    });
    if (!res.ok) {
      console.error("Error al subir foto:", foto.archivo, res.status, await res.text());
      return null;
    }
    const datos = await res.json().catch(() => null);
    if (!datos?.id) return null;
    fotoMediaIds.set(foto.archivo, { id: datos.id, subida: Date.now() });
    return datos.id;
  } catch (err) {
    console.error("Error al subir foto:", foto.archivo, err.message);
    return null;
  }
}

// Copia al CRM la foto o el video que mandó el bot (no espera ni cambia el envío)
const MIME_SALIENTE_CRM = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".mp4": "video/mp4", ".3gp": "video/3gpp" };
function copiarArchivoSaliente(para, ruta, id, texto = "") {
  try {
    const mime = MIME_SALIENTE_CRM[path.extname(ruta).toLowerCase()];
    if (!mime || !id || NUMEROS_DESPACHO.includes(para) || NUMEROS_CONSULTA.includes(para)) return;
    puente.reenviarArchivoSaliente({ para, id, mime, bytes: fs.readFileSync(ruta), texto });
  } catch (err) {
    console.error("CRM_COPIA_SALIENTE_FALLO", err.message);
  }
}

async function enviarFoto(para, foto) {
  const url = `https://graph.facebook.com/${GRAPH_VERSION}/${PHONE_NUMBER_ID}/messages`;
  const mediaId = await subirFoto(foto);
  const imagen = mediaId ? { id: mediaId } : { link: `${PUBLIC_BASE_URL}/fotos/${encodeURIComponent(foto.archivo)}` };
  // "pie": texto que sale debajo de la foto (ej. la carta de colores lleva "Estos son los colores que puedes escoger")
  if (foto.pie) imagen.caption = foto.pie;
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
      image: imagen,
    }),
  });
  if (!res.ok) {
    console.error("Error al enviar foto:", res.status, await res.text());
    return null;
  }
  // El ID del mensaje sirve para reconocer la foto cuando el cliente responde citándola
  const datos = await res.json().catch(() => null);
  const idFoto = datos?.messages?.[0]?.id || null;
  copiarArchivoSaliente(para, path.join(__dirname, "productos", "fotos", foto.archivo), idFoto, foto.pie || "");
  return idFoto;
}
// Guarda qué foto y qué producto tiene cada mensaje de foto que mandó el bot
function registrarFoto(sesion, id, archivo, codigo) {
  if (!id || !archivo) return;
  sesion.fotosEnviadas = sesion.fotosEnviadas || {};
  sesion.fotosEnviadas[id] = { archivo, codigo };
  const ids = Object.keys(sesion.fotosEnviadas);
  for (const viejo of ids.slice(0, Math.max(0, ids.length - 60))) delete sesion.fotosEnviadas[viejo];
  guardarSesiones();
}
// "quiero este", "este", "me gusta", "sí": el cliente elige la foto que citó
function intencionCompra(texto) {
  const t = norm(texto).trim();
  return t.length <= 60 && !/[?¿]/.test(texto) && /\b(quiero|este|esta|ese|esa|lo quiero|la quiero|me gusta|comprar|pedir|si|dale|ok|claro)\b/.test(t);
}
// Quita el nombre de una provincia del mensaje (las 24 del Ecuador; "Morona Santiago" y "Zamora Chinchipe" completos)
function quitarProvincias(texto) {
  return norm(texto).replace(new RegExp(`(?<![a-z])(?:morona santiago|santo domingo de los tsachilas|zamora chinchipe|${PROVINCIAS.source})(?![a-z])`, "g"), " ");
}
// Lo que queda del mensaje al quitar las palabras de "quiero este" (la talla, si la escribió)
function quitarIntencion(texto) {
  return norm(texto)
    .replace(/\b(quiero|este|esta|ese|esa|lo|la|me|gusta|comprar|pedir|si|dale|ok|claro|eso|el|un|una|por|favor|talla|en|es|de|para)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
// Ciudad del mensaje, sin contar los números de talla ("42 Quito" -> Quito)
function ciudadEnMensaje(texto, producto) {
  return leerCierre(texto.replace(/\b\d{2}\b/g, " "), producto)?.ciudad || null;
}
// El cliente eligió una foto: toma el modelo de esa foto; si además escribió una talla, se responde como cualquier talla
// Si el cliente ya dijo la provincia al citar una foto, queda en el formulario y no se vuelve a preguntar
function recordarProvincia(s, texto) {
  const m = norm(texto).match(new RegExp(`(?<![a-z])(morona santiago|santo domingo de los tsachilas|zamora chinchipe|${PROVINCIAS.source})(?![a-z])`));
  if (m) s.textoFormulario = `${s.textoFormulario || ""}\n${titulo(m[1])}`;
}
// Camisetas: el color de una foto (camiseta-01-color-verde-pino.jpg) es el de la carta cuyo nombre va en el archivo
function colorDeFotoCamiseta(producto, archivo) {
  const nombre = String(archivo || "");
  return (producto.colores || []).find((c) => nombre.endsWith(`-color-${norm(c).replace(/\s+/g, "-")}.jpg`)) || null;
}
function respuestaFotoElegida(s, producto, archivo, texto) {
  if (!s.producto) {
    s.producto = producto;
    s.estado = "producto";
    fijarModeloDefecto(s, producto);
    if (producto.sin_talla) s.talla = "Única";
  }
  // Camisetas: la foto de un color que el cliente cita ("esta") anota ese color para el pedido, sin esperar a escribirlo
  const colorFoto = producto.piezas ? colorDeFotoCamiseta(producto, archivo) : null;
  if (colorFoto) return fijarPiezasColores(s, producto, [colorFoto], tallaDeCamiseta(texto));
  const foto =(producto.fotos || []).find((f) => f.archivo === archivo);
  const modelo = producto.modelos && foto?.modelo ? foto.modelo : null;
  if (modelo) s.modelo = modelo;
  const aviso = (resp) => (modelo ? [`Anotado, modelo ${modelo}.`, resp] : resp);
  const resto = quitarIntencion(texto);
  const numero = tallaDeNumero(resto, producto);
  if (numero?.fuera) return { texto: aviso(producto.respuestas.talla_fuera || "Esa talla no la tenemos 😊. Nuestras tallas son M, L, XL, XXL y XXXL. ¿Cuál usas?") };
  if (numero?.sinTalla) return { texto: aviso(producto.respuestas.talla_sin || "Esa talla no la manejamos 😊. ¿Cuál te sirve?") };
  if (numero?.opciones?.length === 1) return responderCierre({ talla: numero.opciones[0].toLowerCase(), ciudad: null, modelo: null }, s, producto);
  if (numero?.opciones?.length > 1) return { texto: aviso(`Según la tabla, el ${numero.numero} sería talla ${numero.opciones.join(" o ")} 😊. ¿Cuál te queda mejor?`) };
  // Si la provincia ("Pichincha") estorba al leer la ciudad, se prueba sin ella
  // "Santo Domingo de los Tsáchilas" también es una ciudad: primero se prueba como ciudad
  const sinSufijo = quitarIntencion(norm(texto).replace("santo domingo de los tsachilas", "santo domingo"));
  const restoSinProvincia = quitarIntencion(quitarProvincias(texto));
  const cierre = [resto, sinSufijo, restoSinProvincia].map((x) => leerCierre(x, producto)).find((c) => c?.talla);
  if (cierre) return responderCierre({ talla: cierre.talla, ciudad: cierre.ciudad || null, modelo: null }, s, producto);
  // Si la ciudad no está en la lista (Vinces, Baños de Agua Santa), la talla igual se toma; la ciudad se pide después
  const sinDireccion = !/\b(calle|av|avda|avenida|casa|lote|mz|manzana|km|piso|dpto|depto|edificio|conjunto|urb|sector|barrio)\b/.test(norm(texto));
  const numeroSuelto = sinDireccion ? norm(texto).match(regexNumeroTabla(producto)) : null;
  const tallaSuelta = numeroSuelto ? tallaDeNumero(numeroSuelto[1], producto) : null;
  if (tallaSuelta?.opciones?.length === 1) return responderCierre({ talla: tallaSuelta.opciones[0].toLowerCase(), ciudad: ciudadEnMensaje(restoSinProvincia, producto), modelo: null }, s, producto);
  if (tallaSuelta?.opciones?.length > 1) return { texto: aviso(`Según la tabla, el ${numeroSuelto[1]} sería talla ${tallaSuelta.opciones.join(" o ")} 😊. ¿Cuál te queda mejor?`) };
  // El kit tiene tallas con letras (M, L, XL...): misma regla, sin mirar direcciones (una letra no es un número de casa)
  const letraSuelta = producto?.tallas?.numericas || producto?.sin_talla ? null : norm(texto).match(/(?<![a-z])(xxxl|xxl|xl|l|m)(?![a-z])/);
  if (letraSuelta) return responderCierre({ talla: letraSuelta[1], ciudad: null, modelo: null }, s, producto);
  // Un número de talla que no manejamos (44 en el NB-530, 30 en el kit) aunque venga junto a la ciudad: se avisa y se guarda la ciudad
  const numerosEnTexto = [...norm(texto).matchAll(/(?<![\w.:/#+$-])(\d{2})(?![\w/:-]|[,.]\d)/g)].map((m) => Number(m[1]));
  const tablaNum = tablaTallas(producto);
  const sinT = sinTallas(producto);
  const fuera = sinDireccion && !producto.sin_talla ? numerosEnTexto.find((n) => n >= 28 && n <= 60 && !tablaNum[n]) : undefined;
  if (fuera !== undefined) {
    const soloCiudad = leerCierre(restoSinProvincia.replace(/\b\d{2}\b/g, " "), producto);
    if (soloCiudad?.ciudad) s.ciudad = titulo(soloCiudad.ciudad);
    const mensajeFuera = sinT.includes(fuera)
      ? producto.respuestas?.talla_sin || "Esa talla no la manejamos 😊. ¿Cuál te sirve?"
      : producto.respuestas?.talla_fuera || "Esa talla no la tenemos 😊. Nuestras tallas son M, L, XL, XXL y XXXL. ¿Cuál usas?";
    return { texto: aviso(mensajeFuera) };
  }
  if (modelo) return responderCierre({ talla: null, ciudad: null, modelo }, s, producto);
  if (!cierreFaltante(s, producto)) return responderCierre({ talla: null, ciudad: null, modelo: null }, s, producto);
  return { texto: "Buena elección 😊.", cierre: cierreFaltante(s, producto) };
}

async function enviarVideo(para, video, primero = false) {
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
        caption: video.texto || (primero ? TEXTO_VIDEO_REFERENCIA : undefined),
      },
    }),
  });
  if (!res.ok) return console.error("Error al enviar video:", res.status, await res.text());
  const idVideo = (await res.json().catch(() => null))?.messages?.[0]?.id || null;
  copiarArchivoSaliente(para, path.join(__dirname, "productos", "videos", video.archivo), idVideo, video.texto || "");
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
  if (res.ok) {
    const idEnvio = (await res.json().catch(() => ({}))).messages?.[0]?.id;
    registrarEnvio(idEnvio);
    // Lo que responde el bot también se copia al CRM (sin los números internos del equipo)
    if (!NUMEROS_DESPACHO.includes(para) && !NUMEROS_CONSULTA.includes(para)) puente.reenviarSaliente(para, texto, idEnvio);
  }
  return res.ok;
}

// ---------- Grupo de pedidos (API de grupos de Meta) ----------
// El ID del grupo llega por webhook al crearlo (scripts/crear-grupo.js) y se guarda en GRUPO_PEDIDOS_ID.
// Solo se usa para mensajes que el equipo pide mandar al grupo; el bot no contesta dentro de grupos.
async function enviarAGrupo(texto) {
  const grupoId = process.env.GRUPO_PEDIDOS_ID || "";
  if (!grupoId) {
    console.error("GRUPO_SIN_ID: falta la variable GRUPO_PEDIDOS_ID");
    return false;
  }
  const url = `https://graph.facebook.com/${GRAPH_VERSION}/${PHONE_NUMBER_ID}/messages`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${WHATSAPP_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      recipient_type: "group",
      to: grupoId,
      type: "text",
      text: { body: texto },
    }),
  });
  if (!res.ok) console.error("Error al enviar al grupo:", res.status, await res.text());
  return res.ok;
}

// ---------- Conversaciones guardadas en disco ----------
// Así no se pierden al reiniciar o redesplegar: los seguimientos dependen de la fecha del último mensaje
const ARCHIVO_SESIONES = path.join(DATOS_DIR, "sesiones.json");

function cargarSesiones() {
  try {
    const datos = JSON.parse(fs.readFileSync(ARCHIVO_SESIONES, "utf8"));
    for (const [cliente, s] of Object.entries(datos)) {
      // La sesión guarda una copia del producto: al cargarla se toma la configuración actual (promos, pareja, seguimiento, textos)
      if (s.producto?.codigo && PRODUCTOS[s.producto.codigo]) s.producto = PRODUCTOS[s.producto.codigo];
      sesiones.set(cliente, s);
    }
    console.log("SESIONES_CARGADAS", sesiones.size);
  } catch (err) {
    if (err.code !== "ENOENT") console.error("No se pudieron leer las conversaciones:", err.message);
  }
}

function guardarSesiones() {
  try {
    fs.mkdirSync(DATOS_DIR, { recursive: true });
    const temporal = `${ARCHIVO_SESIONES}.tmp`;
    fs.writeFileSync(temporal, JSON.stringify(Object.fromEntries(sesiones)));
    fs.renameSync(temporal, ARCHIVO_SESIONES);
  } catch (err) {
    console.error("No se pudieron guardar las conversaciones:", err.message);
  }
}

// ---------- Seguimientos ----------
// Solo a clientes con producto que no terminaron el pedido y no contestaron. Un solo seguimiento por cada silencio:
// se manda entre 22 horas y 23 horas 55 minutos después de su último mensaje, en su jornada: casi a la misma hora del día siguiente.
// Así cae dentro de la ventana de 24 horas de WhatsApp, donde se puede escribir texto libre sin plantilla.
// Jornadas (hora de Ecuador): mañana de 9:00 a 12:00 y tarde de 14:00 a 20:00.
const SEGUIMIENTO_DESDE_MS = 22 * 60 * 60 * 1000;
const SEGUIMIENTO_HASTA_MS = (23 * 60 + 55) * 60 * 1000;

// Minutos desde medianoche en Ecuador
function minutosEcuador(ahora) {
  const partes = new Intl.DateTimeFormat("es-EC", {
    timeZone: "America/Guayaquil",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(ahora));
  const hora = Number(partes.find((p) => p.type === "hour").value);
  const minuto = Number(partes.find((p) => p.type === "minute").value);
  return hora * 60 + minuto;
}

// "M" (mañana), "T" (tarde) o null si no es hora de escribir
function jornadaActual(ahora) {
  const minutos = minutosEcuador(ahora);
  if (minutos >= 9 * 60 && minutos < 12 * 60) return "M";
  if (minutos >= 14 * 60 && minutos < 20 * 60) return "T";
  return null;
}

function textoSeguimiento(s) {
  if (s.confirmacionAire) return "Hola 😊 ¿Sigues interesado en el aire acondicionado? Si quieres que te confirme tu pedido, responde sí.";
  if (s.pospuestoDesde) return "Hola 😊 ¿Ya tienes un momento para seguir con tu pedido? Cuando te quede bien me escribes y lo dejamos listo.";
  const producto = s.producto?.seguimiento || "lo que pediste";
  if (s.estado === "confirmacion") return "Hola 😊 ¿Me pasas lo que falta de tu pedido para dejarlo listo para el envío?";
  if (s.estado === "formulario") {
    // Solo se dice lo que de verdad falta: un dato que el cliente ya dio no se le vuelve a pedir
    const { faltan } = revisarDatos(s.textoFormulario, s.retiro, conocidosDe(s), s.producto);
    const falta = faltan.length ? `Solo me falta: ${faltan.map((f) => pedirDe(f, s.producto)).join("; ")}.` : "Solo me faltan tus datos para dejarte el pedido listo.";
    return `Hola 😊 Te escribo para ver si todavía quieres ${producto}. ${falta}`;
  }
  const pedir = s.producto?.sin_talla ? "tu ciudad" : "tu talla y tu ciudad";
  return `Hola 😊 ¿Sigues interesado en ${producto}? Si quieres, dime ${pedir} y te dejo el pedido listo.`;
}

// Cuentagotas: los seguimientos salen de 5 en 5 (SEGUIMIENTO_LOTE). Después de cada lote se esperan 10 minutos antes del siguiente,
// y entre un mensaje y otro del mismo lote una pausa corta. SEGUIMIENTOS_ACTIVOS=0 apaga los seguimientos automáticos.
function valorConDefecto(valor, porDefecto) {
  return valor === undefined || valor === "" ? porDefecto : Number(valor);
}
const SEGUIMIENTOS_ACTIVOS = process.env.SEGUIMIENTOS_ACTIVOS !== "0";
const SEGUIMIENTO_LOTE = Math.max(1, valorConDefecto(process.env.SEGUIMIENTO_LOTE, 5));
const SEGUIMIENTO_PAUSA_LOTE_MS = valorConDefecto(process.env.SEGUIMIENTO_PAUSA_LOTE_MS, 10 * 60 * 1000);
const SEGUIMIENTO_PAUSA_CORTA_MIN_MS = valorConDefecto(process.env.SEGUIMIENTO_PAUSA_CORTA_MIN_MS, 3000);
const SEGUIMIENTO_PAUSA_CORTA_MAX_MS = valorConDefecto(process.env.SEGUIMIENTO_PAUSA_CORTA_MAX_MS, 8000);
let seguimientosEnCurso = false; // una tanda a la vez: si la anterior todavía envía, la nueva no empieza
let ultimoLoteAt = 0; // cuándo terminó el último lote; el siguiente espera SEGUIMIENTO_PAUSA_LOTE_MS

function esperar(minMs, maxMs) {
  const ms = minMs + Math.random() * Math.max(0, maxMs - minMs);
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

function esperar(minMs, maxMs) {
  const ms = minMs + Math.random() * Math.max(0, maxMs - minMs);
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

// ¿Toca el seguimiento ahora? Uno solo por silencio: entre 22 horas y 23 h 55 min después del último mensaje del cliente, en jornada.
// Si el cliente vuelve a escribir, su contador se reinicia y tiene un nuevo silencio.
function puedeSeguimiento(cliente, s, ahora) {
  if (esAtendidoAMano(cliente)) return false;
  if (!s.ultimoMensaje || !s.producto) return false;
  if (["pedido_recibido", "humano"].includes(s.estado) || (s.estado === "confirmacion" && s.pedidoRegistrado) || s.proveedor || s.postventa) return false;
  if (s.aireDeclinado) return false;
  // Si el formulario ya tiene todos los datos, no hay nada que pedir: no se le escribe "faltan tus datos"
  if (s.estado === "formulario" && revisarDatos(s.textoFormulario, s.retiro, conocidosDe(s), s.producto).faltan.length === 0) return false;
  if (pausadoPorPersona(s, ahora)) return false;
  if ((s.seguimientos || 0) >= 1) return false;
  const desde = ahora - s.ultimoMensaje;
  if (desde < SEGUIMIENTO_DESDE_MS || desde > SEGUIMIENTO_HASTA_MS) return false;
  return Boolean(jornadaActual(ahora));
}

async function ejecutarSeguimientos() {
  if (!SEGUIMIENTOS_ACTIVOS || seguimientosEnCurso) return;
  // Entre lote y lote pasan 10 minutos: si el último lote salió hace menos, se espera
  if (Date.now() - ultimoLoteAt < SEGUIMIENTO_PAUSA_LOTE_MS) return;
  seguimientosEnCurso = true;
  try {
    const ahora0 = Date.now();
    // Primero los que llevan más tiempo sin contestar: su ventana de 24 horas se cierra antes
    const lote = [...sesiones.keys()]
      .filter((cliente) => puedeSeguimiento(cliente, sesiones.get(cliente), ahora0))
      .sort((a, b) => sesiones.get(a).ultimoMensaje - sesiones.get(b).ultimoMensaje)
      .slice(0, SEGUIMIENTO_LOTE);
    if (!lote.length) return;
    console.log("SEGUIMIENTOS_LOTE", lote.length, new Date().toISOString());
    let enviados = 0;
    for (const cliente of lote) {
      if (enviados > 0) await esperar(SEGUIMIENTO_PAUSA_CORTA_MIN_MS, SEGUIMIENTO_PAUSA_CORTA_MAX_MS);
      // Antes de mandar, el bot lee el chat: espera ESPERA_MENSAJES_MS. Si el cliente escribió en ese tiempo, su mensaje se contesta y no sale el seguimiento
      const marcaAntes = sesiones.get(cliente)?.ultimoMensaje;
      await esperar(ESPERA_MENSAJES_MS, ESPERA_MENSAJES_MS);
      if (esperaMensajes.has(cliente) || sesiones.get(cliente)?.ultimoMensaje !== marcaAntes) continue;
      // Mientras esperábamos, el cliente pudo escribir o cambiar de estado: se revisa otra vez
      const ahora = Date.now();
      const s = sesiones.get(cliente);
      if (!s || !puedeSeguimiento(cliente, s, ahora)) continue;
      const jornada = jornadaActual(ahora);
      if (!(await enviarTexto(cliente, textoSeguimiento(s)))) continue;
      s.seguimientos = (s.seguimientos || 0) + 1;
      s.jornadaSeguimiento = jornada;
      s.ultimoSeguimiento = ahora;
      enviados++;
      console.log("SEGUIMIENTO", cliente, s.seguimientos, jornada, new Date().toISOString());
      guardarSesiones();
    }
    ultimoLoteAt = Date.now();
  } finally {
    seguimientosEnCurso = false;
  }
  guardarSesiones();
}

// ---------- Recordatorio de datos pendientes ----------
// Si el cliente deja de mandar datos y todavía faltan, después de una pausa le recordamos qué falta.
// Solo en horario de escribir (mañana y tarde), y una sola vez por pausa.
const RECORDATORIO_PAUSA_MS = Number(process.env.RECORDATORIO_PAUSA_MS) || 5 * 60 * 1000;

async function recordatoriosFormulario(ahora = Date.now()) {
  // Apagado: el seguimiento es el único mensaje automático que recibe el cliente (RECORDATORIO_FORMULARIO=1 lo enciende)
  if (process.env.RECORDATORIO_FORMULARIO !== "1") return;
  for (const [cliente, s] of sesiones) {
    if (esAtendidoAMano(cliente)) continue;
    if (s.estado !== "formulario" || !s.pendienteRecordatorio || !s.ultimoMensaje || !s.producto || s.proveedor || s.postventa) continue;
    const desde = ahora - s.ultimoMensaje;
    if (desde < RECORDATORIO_PAUSA_MS || desde > SEGUIMIENTO_HASTA_MS) continue;
    if (!jornadaActual(ahora)) continue;
    // Un cliente que dijo que está ocupado no recibe la lista: el seguimiento lo retoma con calma
    if (s.pospuestoDesde) {
      s.pendienteRecordatorio = false;
      continue;
    }
    s.pendienteRecordatorio = false;
    if (pausadoPorPersona(s, ahora)) continue;
    const { faltan } = revisarDatos(s.textoFormulario, s.retiro, conocidosDe(s), s.producto);
    if (!faltan.length) continue;
    // Nunca se repite la misma lista que el cliente ya recibió
    if (s.recordatorioClave === claveLista(faltan)) continue;
    s.recordatorioClave = claveLista(faltan);
    const lista = faltan.map((f) => PEDIR[f]).join("; ");
    await enviarTexto(cliente, `Ya casi 😊 Para registrar tu pedido todavía me falta: ${lista}.`);
  }
  guardarSesiones();
}

cargarSesiones();
cargarPedidosPendientes();
cargarPedidosCamisetas();
cargarEnviosCamisetas();
setInterval(() => {
  reintentarPedidosPendientes().catch((err) => console.error("Error al reintentar pedidos:", err));
  recordatoriosFormulario().catch((err) => console.error("Error en recordatorios:", err));
  ejecutarSeguimientos().catch((err) => console.error("Error en seguimientos:", err));
}, Number(process.env.SEGUIMIENTO_INTERVALO_MS) || 60 * 1000);

app.listen(PORT, () => {
  console.log(`Bot escuchando en el puerto ${PORT}`);
  // Solo se dice si la clave está cargada (nunca su valor): sin clave el bot contesta con reglas y no revisa el chat
  console.log(`ANTHROPIC_API_KEY: ${ANTHROPIC_API_KEY ? "cargada" : "NO cargada (el bot responde solo con reglas)"}`);
});
