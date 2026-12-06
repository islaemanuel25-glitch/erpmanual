// lib/libros/formaDelOrigen.js
//
// LA FORMA DE UN ORIGEN DE LOS LIBROS, SIN NADA DE SERVIDOR.
//
// Salió de `origenDeTransaccion.js` el 2026-12-07, tal cual, porque la validación
// de un origen la usan también módulos que llegan al navegador (la pantalla de
// Control de stock, por `lib/stock/libro/origenesDeStock.js`), y
// `origenDeTransaccion.js` arrastra la anotación de la prueba del MCP, que usa
// `node:async_hooks`. `origenDeTransaccion.js` la re-exporta: sus importadores
// no cambian. El candado es `scripts/soloServidorFueraDelNavegador.test.mjs`.

/** Un origen es un identificador en MAYÚSCULAS: A-Z, 0-9 y guion bajo. */
export const FORMA_DEL_ORIGEN = /^[A-Z][A-Z0-9_]{1,63}$/;
