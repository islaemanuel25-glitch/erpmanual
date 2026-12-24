// EL TOPE DEL CIERRE DE UNA RECEPCIÓN (2026-12-10).
//
// confirmar_recepcion del MCP guarda las elecciones de costo de cada renglón
// y cierra la recepción en UNA transacción (`recibir/[id]` con
// `decisionesDePrecio`). Este es su tope, explícito, y desde el 2026-12-24
// también el del cierre de la pantalla, que corría con los 5 s de Prisma.
//
// ── POR QUÉ 30 s ───────────────────────────────────────────────────────────
//
// Medido con el máximo del esquema —300 renglones con el costo elegido en cada
// uno— la transacción entera tarda 4 a 6 s en la máquina de desarrollo
// (`scripts/pruebas-db/confirmarRecepcionEnLote.mjs`), y el candado de topes
// (`scripts/pruebas-db/topesDeTransaccion.mjs`) falla si pasa de la mitad.
//
// Y no puede ser más largo: el cierre escribe `CompraConSaldo`, que Azul Chat
// lee con un margen de 60 s (`comprasSaldoEventos.js`). Una fila escrita al
// empezar la transacción se ve recién al confirmarla, así que el tope tiene
// que ser a lo sumo la mitad del margen, como el de la venta interna
// (`lib/integraciones/azul-chat/frontera.test.mjs` lo compara).
//
// Módulo sin dependencias a propósito: lo importan la ruta, el candado de
// Azul Chat y las pruebas de base.

export const OPCIONES_TX_CIERRE_CON_PRECIOS = Object.freeze({ maxWait: 5_000, timeout: 30_000 });

/** Cuántas elecciones entran en un cierre: el máximo del esquema de confirmar_recepcion. */
export const MAX_DECISIONES_EN_EL_CIERRE = 300;
