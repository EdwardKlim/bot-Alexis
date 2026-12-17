// Crea el grupo de pedidos con la API de grupos de Meta. Se corre una sola vez, con las mismas variables del bot:
// WHATSAPP_TOKEN y PHONE_NUMBER_ID. Meta avisa por webhook (group_lifecycle_update) con el ID del grupo:
// búscalo en el log del bot como GRUPO_EVENTO y ponlo en la variable GRUPO_PEDIDOS_ID.
// Uso: node scripts/crear-grupo.js "Nombre del grupo"
const nombre = process.argv.slice(2).join(" ").trim() || "Pedidos (bot)";
const token = process.env.WHATSAPP_TOKEN;
const numero = process.env.PHONE_NUMBER_ID;
const version = process.env.GRAPH_VERSION || "v25.0";

if (!token || !numero) {
  console.error("Faltan WHATSAPP_TOKEN o PHONE_NUMBER_ID");
  process.exit(1);
}

(async () => {
  const res = await fetch(`https://graph.facebook.com/${version}/${numero}/groups`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", subject: nombre.slice(0, 128) }),
  });
  console.log(res.status, await res.text());
})();
