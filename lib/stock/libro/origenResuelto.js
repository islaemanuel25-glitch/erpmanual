// lib/stock/libro/origenResuelto.js
//
// EL ORIGEN DE UN MOVIMIENTO DEL LIBRO DE STOCK: el que dice el libro, y si el
// libro dice SIN_ORIGEN, el anotado al lado en "OrigenAnotadoDeStock".
//
// El libro no se edita (trigger `MovimientoStock_inmutable`). Los movimientos que
// se escribieron sin origen antes de que la aplicación lo declarara siguen así en
// el libro; la tanda SIN-ORIGEN-30-09 anotó aparte el documento de los que se
// emparejaron UNO A UNO (prisma/migrations/20261220152536_sin_origen_30_09_anotacion).
//
// ÉSTA ES LA ÚNICA PUERTA A ESA TABLA. La usan el detector de anomalías
// (`lib/anomalias/contexto.js`, para `stock_movimiento_sin_comprobante`) y el
// Valor del Stock (`valorDelStockServer.js`, la clasificación de "¿Por qué
// cambió?"), así los dos ven lo mismo. Nadie más la lee: candado en
// `origenResuelto.test.mjs`.
//
// Es un FROM: una tabla derivada con las columnas del libro que leen esas
// consultas, el `origen` y el `origenRef` ya resueltos. Sin el tránsito a
// propósito: ninguna de las que la usan lo lee, y dos candados exigen que el
// tránsito no aparezca en ellas. Se usa en lugar de
// `"MovimientoStock"` con el mismo alias, y el resto de la consulta no cambia:
//
//   FROM ${movimientosConOrigenResuelto()} m
//
// PostgreSQL la aplana —es un join simple, sin agregados—, así que los filtros
// por `localId` y `dia` siguen bajando al índice del libro.

import { Prisma } from "@prisma/client";

import { SIN_ORIGEN } from "./origenesDeStock.js";

export const TABLA_ORIGEN_ANOTADO = "OrigenAnotadoDeStock";

/**
 * Los movimientos del libro con el origen resuelto. Solo se toma lo anotado si
 * el libro dice SIN_ORIGEN: lo que el libro declaró manda siempre.
 */
export function movimientosConOrigenResuelto() {
  return Prisma.sql`(
    SELECT l."id", l."localId", l."productoLocalId", l."productoBaseId", l."tipo",
           l."cantidadAnterior", l."cantidadPosterior", l."instante", l."dia",
           CASE WHEN l."origen" = ${SIN_ORIGEN} AND a."movimientoId" IS NOT NULL THEN a."origen" ELSE l."origen" END AS "origen",
           CASE WHEN l."origen" = ${SIN_ORIGEN} AND a."movimientoId" IS NOT NULL THEN a."origenRef" ELSE l."origenRef" END AS "origenRef"
    FROM "MovimientoStock" l
    LEFT JOIN "OrigenAnotadoDeStock" a ON a."movimientoId" = l."id"
  )`;
}
