# Bot de WhatsApp - Bebop Store

Número del bot: **+593 98 602 1729** (ID del número: 1395442156996448)
Cuenta de WhatsApp: 2424957578038871
App: Bebop asistente (910915858715312)

## Antes de empezar (en Meta)

1. **Token permanente.** En Configuración del negocio del portafolio 110252730156996:
   Usuarios → Usuarios del sistema → Agregar. Asigna la cuenta de WhatsApp de Bebop Store con control total y la app Bebop asistente. Luego pulsa Generar token, marca los permisos `whatsapp_business_messaging` y `whatsapp_business_management`, y guarda el token como `WHATSAPP_TOKEN`.
2. **Clave secreta de la app.** Mis apps → Bebop asistente → Configuración de la app → Básica → Clave secreta (Mostrar). Esa es `APP_SECRET`.
3. **Mismo portafolio.** Confirma que la app Bebop asistente y la cuenta de WhatsApp estén en el mismo portafolio. Si no, el webhook no recibirá mensajes.

## Paso A: DNS

En tu proveedor de dominio crea un registro **A**:
- Nombre: `bot`
- Valor: `189.12.111.11` (IP de tu servidor de Coolify)

## Paso B: código en GitHub

Crea un repositorio **público** llamado `bot-Alexis` y sube los archivos `server.js`, `package.json`, `Dockerfile`, `.env.example` y `README.md`. No subas `node_modules`, `package-lock.json` ni un archivo `.env` con valores reales.

## Paso C: desplegar en Coolify

1. New Resource → Public Git Repository → URL `https://github.com/EdwardKlim/bot-Alexis`, rama `main`.
2. Build Pack: **Dockerfile**. Port: **3000**.
3. Domain: `https://bot.alexisarakne.com`.
4. Environment Variables: pon las del `.env.example` con tus valores reales (`WHATSAPP_TOKEN`, `PHONE_NUMBER_ID`, `VERIFY_TOKEN`, `APP_SECRET`, `GRAPH_VERSION`).
5. Deploy.

Prueba: abre `https://bot.alexisarakne.com/` en el navegador. Debe mostrar `ok`.

## Paso D: webhook en Meta

En la app Bebop asistente: Casos de uso → Personalizar → Configuración.
- URL de devolución de llamada: `https://bot.alexisarakne.com/webhook`
- Token de verificación: el mismo `VERIFY_TOKEN`
- Pulsa **Verificar y guardar** y suscribe el campo **messages**.

## Paso E: suscribir la cuenta de WhatsApp a la app

Con Postman o curl:

```
POST https://graph.facebook.com/v25.0/2424957578038871/subscribed_apps
Authorization: Bearer TU_TOKEN
```

Respuesta esperada: `{"success": true}`.

## Paso F: prueba

Desde tu teléfono personal, escribe **menú** al +593 98 602 1729. Debe responder con el menú. Si no responde, revisa los logs del servicio en Coolify.

## Cambiar los textos

En `server.js` busca los `[CAMBIAR: ...]` dentro de `TEXTOS` (enlace de la tienda, ciudades, horario). Guarda en GitHub y vuelve a desplegar.

## Limitaciones actuales

- El bot no guarda el estado de cada cliente: si el servicio se reinicia, empieza de nuevo.
- La opción 3 (estado del pedido) no consulta pedidos: pasa el caso a una persona.
- Solo responde mensajes de texto con opciones fijas. No es un chatbot abierto, porque Meta lo prohíbe para este tipo de cuentas.
- Si el número está activo en la app WhatsApp Business del teléfono, revisa la coexistencia antes de registrarlo para la API.
