// lib/stock/libro/libroStock.js
//
// LO QUE LA APLICACIÓN SABE DEL LIBRO HISTÓRICO FÍSICO DE STOCK.
//
// El libro lo escribe PostgreSQL: un trigger sobre `StockLocal` que corre en la
// misma transacción que cada cambio. La migración es
// `prisma/migrations/20260927120000_libro_stock/migration.sql`, y el porqué de
// cada columna está en `prisma/schema.prisma`, junto a `MovimientoStock`.
//
// Acá viven dos cosas y nada más:
//
//   1. Los NOMBRES que el SQL y el JavaScript tienen que compartir —las
//      configuraciones del origen, los triggers, los tipos, la zona—. Desde el
//      2026-12-07 se definen en `origenesDeStock.js` y este archivo los
//      re-exporta: el SQL no puede importarlos, así que `libroStock.test.mjs`
//      exige que la migración diga exactamente lo mismo.
//   2. `declararOrigenDeStock`, la única forma de decirle al trigger POR QUÉ
//      cambió el stock.
//
// ── SOLO SERVIDOR ───────────────────────────────────────────────────────────
//
// Declarar el origen anota la transacción en la prueba del MCP, y eso usa
// `node:async_hooks`. Un módulo que llega al navegador NO importa este archivo:
// importa `origenesDeStock.js`. Lo exige
// `scripts/soloServidorFueraDelNavegador.test.mjs`, porque la vez que la
// pantalla de Control de stock lo arrastró, `next build` se cortó.
//
// ── LOS ESCRITORES DECLARAN, Y LA LISTA SALIÓ DE ELLOS ──────────────────────
//
// Cada escritor de `StockLocal` de la aplicación declara su origen con uno de
// `ORIGEN_STOCK`, y el censo de `origenDeStock.test.mjs` se pone rojo si
// aparece uno que no. La lista no se adivinó: es un origen por cada operación
// que el censo encontró escribiendo.
//
// Los movimientos anteriores al despliegue de esa migración de escritores
// quedaron como SIN_ORIGEN y así siguen: el libro es inmutable y no se les
// deduce una causa por cercanía en el tiempo. Eso NO vuelve dudosa la cantidad
// —el trigger la capturó igual—; lo que falta es el porqué, y el verificador lo
// informa por separado.

// Imports relativos: lo importan también módulos de `lib/` que resuelven en Node
// puro, como `crearTransferencia.js`, igual que `origenDeCosto.js`.
import { motivoDeClienteInvalido, escribirOrigenEnTransaccion } from "../../libros/origenDeTransaccion.js";
import { CONFIG_ORIGEN, CONFIG_ORIGEN_REF, motivoDeOrigenInvalido } from "./origenesDeStock.js";

export {
  ZONA_DEL_LIBRO,
  CONFIG_ORIGEN,
  CONFIG_ORIGEN_REF,
  SIN_ORIGEN,
  ORIGEN_ACTIVACION,
  ORIGEN_STOCK,
  TIPO_MOVIMIENTO,
  TRIGGERS_OBLIGATORIOS,
  CAMPOS_QUE_REINTERPRETAN,
  motivoDeOrigenInvalido,
} from "./origenesDeStock.js";

/**
 * Le dice al trigger del libro por qué va a cambiar el stock en ESTA transacción.
 *
 * Tiene que llamarse con el cliente de la transacción —el `tx` de
 * `prisma.$transaction(async (tx) => …)`— y ANTES de escribir `StockLocal`. La
 * configuración es local a la transacción (`set_config(…, true)`): muere con
 * ella, así que no pasa a la próxima que use la misma conexión del pool.
 *
 * Con el cliente raíz no serviría de nada: cada sentencia sería su propia
 * transacción y la configuración moriría antes de la escritura. Por eso se
 * rechaza en vez de dejar pasar un origen que nunca llega.
 *
 * Declarar de nuevo dentro de la misma transacción reemplaza lo anterior, y una
 * referencia que no se pasa se borra: no se hereda la de la declaración previa.
 *
 * @param {object} tx  el cliente de la transacción interactiva de Prisma
 * @param {{ origen: string, referencia?: string|number|null }} declaracion
 */
export async function declararOrigenDeStock(tx, { origen, referencia = null } = {}) {
  const cliente = motivoDeClienteInvalido(tx, "declararOrigenDeStock");
  if (cliente) throw new Error(cliente);
  const motivo = motivoDeOrigenInvalido(origen);
  if (motivo) throw new Error(motivo);

  await escribirOrigenEnTransaccion(tx, {
    claveOrigen: CONFIG_ORIGEN,
    claveReferencia: CONFIG_ORIGEN_REF,
    origen,
    referencia,
  });
}
