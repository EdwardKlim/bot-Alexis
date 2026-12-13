// Saca de la base de logística los nombres de provincias, cantones, ciudades y parroquias de Ecuador.
// Los guarda en cobertura/lugares.json para que el bot los reconozca en el chat.
// Uso: node scripts/generar_lugares.js ruta/a/BASE_CONOCIMIENTO_LOGISTICA.md
const fs = require("fs");
const path = require("path");

const origen = process.argv[2];
if (!origen) {
  console.error("Falta la ruta del archivo .md");
  process.exit(1);
}
const lineas = fs.readFileSync(origen, "utf8").split("\n");

// Columnas que nombran lugares (las de sector o barrio no se usan: son nombres de calles y zonas)
const COLUMNAS_LUGAR = new Set([
  "Provincia", "Provincia corregida", "Provincia original", "Cantón", "Localidad",
  "Ciudad / cantón", "Ciudad/centro", "Ciudad base", "Ciudad", "Otros nombres en las listas",
  "Localidades incluidas", "Localidades excluidas listadas",
]);

// Palabras que son nombres de lugar pero también aparecen en el chat de forma normal, o nombres de persona comunes
const NO_USAR = new Set([
  "mira", "pasaje", "playas", "limon", "ventanas", "central", "progreso", "union", "victoria", "esperanza",
  "asuncion", "unidad", "banos", "palenque", "norte", "sur", "centro", "mirador", "cabecera", "barrio",
  "sector", "ciudad", "canton", "parroquia", "provincia", "general", "urbano", "rural", "sin", "nota",
  "todas", "todos", "resto", "otras", "otros", "varios", "quero", "santa", "santo", "puerto", "nueva", "nuevo",
  "santiago", "lorenzo", "julio", "eloy", "alfredo", "simon", "andres", "cristobal", "pablo", "javier",
  "mariano", "jacinto", "marcos", "miguel", "carlos", "victor", "rosa", "ana", "luis", "jose", "maria",
  "mercedes", "pedro", "juan", "sofia", "rafael", "gabriel", "daniel", "esteban", "marcelino", "francisco",
  "tomas", "vicente", "antonio", "manuel", "raul", "teodoro", "isidro", "leonidas", "libre", "buena", "bueno",
  "real", "lomas", "pacto", "chimbo",
  "angel", "aurora", "americas", "brisas", "carmen", "boliche", "shell", "rios", "cajas", "caracol", "colorado", "dorado", "cambio", "firma", "deseo", "joya", "monjas", "palmar", "merced", "paltas", "nono", "lorena", "julia", "guano", "loreto", "carmelo", "canuto", "lajas", "chota", "colon", "sucre", "olmedo", "espejo", "mejia", "montalvo", "rocafuerte", "vargas", "valdivia", "valencia", "ricaurte", "cevallos", "mera", "benitez", "calderon", "proano", "villegas", "quiroga", "lasso", "vinces", "espindola",
]);

const normalizar = (s) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\*/g, "")
    .replace(/\(.*?\)/g, " ")
    .replace(/[^a-z ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const nombres = new Set();
const agregar = (nombre) => {
  if (nombre.length < 4 || nombre.split(" ").length > 4) return;
  if (NO_USAR.has(nombre)) return;
  nombres.add(nombre);
};

let cabecera = null;
let esperaCabecera = true;
for (const linea of lineas) {
  if (!linea.startsWith("|")) {
    esperaCabecera = true;
    continue;
  }
  const celdas = linea.split("|").slice(1, -1).map((c) => c.trim());
  if (celdas.every((c) => /^:?-+:?$/.test(c))) continue;
  if (esperaCabecera) {
    esperaCabecera = false;
    cabecera = celdas;
    continue;
  }
  cabecera.forEach((titulo, i) => {
    if (!COLUMNAS_LUGAR.has(titulo)) return;
    for (const parte of (celdas[i] || "").split(/[;,\/]/)) {
      const nombre = normalizar(parte);
      if (!nombre) continue;
      agregar(nombre);
      // "El Empalme" también se reconoce como "Empalme", igual que en el chat
      const sinArticulo = nombre.replace(/^(el|la|los|las) /, "");
      if (sinArticulo !== nombre) agregar(sinArticulo);
    }
  });
}

const salida = {
  fuente: "BASE MAESTRA DE CONOCIMIENTO — LOGÍSTICA ECUADOR / GOO + LAAR (12/12/2026): provincias, cantones, ciudades y parroquias",
  nombres: [...nombres].sort((a, b) => b.length - a.length || a.localeCompare(b)),
};
fs.writeFileSync(path.join(__dirname, "..", "cobertura", "lugares.json"), JSON.stringify(salida, null, 1) + "\n");
console.log(`nombres: ${salida.nombres.length}, de una palabra: ${salida.nombres.filter((n) => !n.includes(" ")).length}`);
