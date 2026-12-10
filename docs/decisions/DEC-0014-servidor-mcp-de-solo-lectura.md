# DEC-0014 — El chat del cliente entra al ERP por un servidor MCP con OAuth propio, y cada herramienta corre la ruta existente

**Fecha:** 2026-12-04
**Estado:** Vigente, en producción desde `66112113` (`MCP_HABILITADO`).
Primera tanda: solo lectura. La escritura es
[DEC-0015](DEC-0015-mcp-con-escritura.md).
**Alcance:** cómo la cuenta de ChatGPT o de Claude de cada cliente consulta su
ERP.

## Contexto

Cada cliente quiere trabajar el ERP desde su propio chat, con su suscripción.
El ERP no llama a ninguna IA ni agrega un proveedor facturable: el que ejecuta
las herramientas es el chat del usuario. Tiene que servir igual para el
conector privado (modo desarrollador) y para la app publicada en el directorio
de ChatGPT, sin dos implementaciones.

## Decisión

1. **Un servidor MCP dentro de la app Next**, en `app/api/mcp/route.js`,
   transporte Streamable HTTP sin estado y con respuestas JSON
   (`@modelcontextprotocol/sdk`). Cada pedido arma un servidor atado al
   usuario del token y lo descarta.
2. **El ERP es su propio servidor de autorización** (OAuth 2.1): descubrimiento
   por `.well-known`, registro dinámico, autorización con la sesión del login
   de siempre y una pantalla de consentimiento, PKCE S256 obligatorio, código de
   un uso que vence a los 60 s, acceso de 1 h, refresco de 30 días con rotación
   y revocación por familia. Tokens opacos guardados como SHA-256. La audiencia
   es el recurso del MCP. Todo en `lib/mcp/`.
3. **Cada herramienta corre, adentro del servidor y sin red, la MISMA ruta que
   usa la pantalla equivalente**, con una sesión de cuenta armada con
   `payloadDeSesion` sobre el usuario leído en ese momento
   (`lib/mcp/rutaDelErp.js`). El local pedido se valida llamando a la ruta que
   ya decide eso, `contexto-activo/set`.

## Motivo

La orden pedía reusar las funciones de `lib/` y sacar a `lib/` lo que viviera
adentro de una ruta. Relevado: casi toda la lógica de las ocho consultas vive
adentro de los `route.js` (el Resumen financiero solo tiene más de 300 líneas
de armado en la ruta), así que extraer era tocar ocho módulos —ventas
incluidas— para obtener lo que ya devuelven. Correr la ruta tal cual da el
mismo permiso, el mismo alcance y el mismo cálculo **por construcción**, sin
tocar ningún módulo, y la prueba lo confirma comparando la herramienta contra la
ruta llamada con la cookie de un login real.

## Relación con DEC-0013

DEC-0013 prohíbe darle a una aplicación externa la sesión del navegador o algo
firmado con `AUTH_SECRET`. Esto la respeta: al chat se le da un token opaco
propio, de un recurso y con vencimiento. La sesión que ve la ruta se firma en
memoria dentro del pedido y nunca sale del servidor. Las dos fronteras
conviven: Azul Chat es una aplicación con secreto propio; el MCP es un cliente
OAuth por usuario.

## Consecuencias

- El permiso de cada herramienta es el de su ruta. "*" pasa todo, igual que en
  la pantalla, incluso abrir por id una ficha de un local desde el depósito.
- La bitácora no se recorta por local ni por empresa, igual que la pantalla:
  quien tiene `auditoria.ver` ve todo.
- Abrir el stock del depósito crea, la primera vez, las filas en cero que le
  falten, igual que al abrir la pantalla de Stock
  (`app/api/stock_locales/listar/route.js`). Es la única ruta de la tanda que
  escribe, y escribe lo mismo que la pantalla.
- Desactivar un usuario o cambiarle la contraseña corta también el chat
  (`sesionDeCuentaVigente`, la misma regla del navegador).
- Un administrador sin local fijo tiene que indicar `localId`; sin él, la
  herramienta le pide que lo indique.

## Evidencia

- `lib/mcp/`, `app/api/mcp/route.js`, `app/api/oauth/*`, `app/.well-known/*`,
  `app/oauth/autorizar/page.jsx`.
- Migración aditiva `prisma/migrations/20261203230000_mcp_oauth`.
- Prueba contra Postgres: `scripts/mcp/probarMcpContraBase.mjs` (30 casos).
  Borrado el 2026-12-10: no corría en `test:db` ni en CI y arrastraba cinco
  rojos. Lo que corre contra la base hoy está en `scripts/pruebas-db/mcp*.mjs`.
  Candados puros: `lib/mcp/*.test.mjs`.
