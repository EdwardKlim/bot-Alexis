# CRM de camisetas

Un solo archivo HTML (`index.html`) y un servidor pequeño (`server.js`) que guarda los datos en un archivo JSON dentro del volumen `/data`.

## Variables de entorno (en Coolify)

- `CRM_USUARIO`: usuario para entrar.
- `CRM_PASSWORD`: contraseña para entrar. Usa una larga. Sin ella el CRM no arranca.
- `PORT`: 3000 (opcional, ya viene por defecto).

## Volumen persistente

Montar un volumen en `/data`. Ahí queda el archivo `crm.json` con todos los pedidos, stock, actividades y mensajes. Si el volumen se pierde, se pierden los datos.

## Ruta de salud

`/healthz` responde `ok` sin pedir usuario.
