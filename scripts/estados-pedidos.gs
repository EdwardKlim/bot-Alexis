// Script de la hoja "Estados de pedidos: diciembre 2026".
// Lo llama el bot (server.js, guardarPedidoDespacho) cuando dos números del equipo reenvían un pedido armado.
// Escribe SOLO las columnas A (nombre) y B (detalle) en la primera fila libre.
// Nunca toca la columna Estado ni la de Foto de evidencia.
//
// Instalación: abrir el Apps Script de la hoja nueva, pegar este código, cambiar TOKEN,
// luego Implementar > Nueva implementación > Aplicación web (Ejecutar como: yo; Quién tiene acceso: Cualquier usuario).

const TOKEN = "PEGA_AQUI_LA_CLAVE";   // la misma que PEDIDOS_TOKEN_ESTADOS en Coolify
const GID_HOJA = 1733507279;           // pestaña "DESPACHO BODEGA DICIEMBRE" (A1: "Estados de pedidos: diciembre 2026")
const PRIMERA_FILA = 5;                // la fila 4 es el encabezado

function doPost(e) {
  const lock = LockService.getScriptLock();
  let bloqueado = false;
  try {
    const datos = JSON.parse(e.postData.contents);
    if (datos.token !== TOKEN) return responder("denegado");
    if (datos.accion !== "agregar") return responder("accion_no_valida");

    // Si dos reenvíos llegan a la vez, uno espera al otro: así no escriben en la misma fila
    lock.waitLock(20000);
    bloqueado = true;

    const hoja = SpreadsheetApp.getActiveSpreadsheet().getSheets().find((h) => h.getSheetId() === GID_HOJA);
    if (!hoja) return responder("sin_hoja");

    // Última fila con datos en A o B (desde PRIMERA_FILA); la nueva va justo debajo
    const filas = hoja.getRange(PRIMERA_FILA, 1, hoja.getMaxRows() - PRIMERA_FILA + 1, 2).getValues();
    let ultima = -1;
    filas.forEach((f, i) => {
      if (String(f[0]).trim() !== "" || String(f[1]).trim() !== "") ultima = i;
    });
    const fila = PRIMERA_FILA + ultima + 1;

    hoja.getRange(fila, 1, 1, 2).setValues([[seguro(datos.nombre), seguro(datos.detalle)]]);
    return responder("ok " + fila);
  } catch (err) {
    return responder("error");
  } finally {
    if (bloqueado) lock.releaseLock();
  }
}

// Un texto que empieza con = + - o @ se volvería fórmula en la hoja: se escribe como texto
function seguro(valor) {
  const t = String(valor || "").trim();
  return /^[=+\-@]/.test(t) ? "'" + t : t;
}

function responder(texto) {
  return ContentService.createTextOutput(texto).setMimeType(ContentService.MimeType.TEXT);
}

// Solo lee, no escribe. Ejecutar desde el editor (elegir "diagnostico" y Ejecutar) y revisar el registro:
// dice si el script está ligado a la hoja y si encuentra la pestaña de pedidos.
function diagnostico() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    Logger.log("NO está ligado a una hoja: hay que abrirlo desde la hoja nueva.");
    return;
  }
  const hoja = ss.getSheets().find((h) => h.getSheetId() === GID_HOJA);
  Logger.log("Hoja: " + ss.getName());
  Logger.log("Pestaña de pedidos: " + (hoja ? hoja.getName() : "NO ENCONTRADA"));
}
