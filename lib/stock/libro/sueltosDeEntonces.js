// lib/stock/libro/sueltosDeEntonces.js
//
// CUÁNTOS SUELTOS POR UNIDAD TENÍA UN PRODUCTO EN UN MOMENTO (2026-12-27).
//
// La venta y la transferencia congelan los sueltos en su línea. El movimiento
// del Libro y el "puesto en cero" de un control no: guardan una cantidad en la
// escala de su momento y nada más. Deshacerlos después de cargar, cambiar o
// vaciar los sueltos (`cambioDeEscala.js`) movía la cantidad vieja sobre un
// stock ya convertido: entraban 10 atados, se cargaban 20 sueltos (200) y anular
// la recepción sacaba 10.
//
// El dato sale de `ReinterpretacionDeStock`, que el trigger de la ficha escribe
// en cada cambio. Lo usan los dos deshacer; la conversión es la de siempre,
// `cantidadDeStockEnLaEscalaDeHoy`.

import { cantidadDeStockEnLaEscalaDeHoy } from "../../conversiones/stock.js";

/**
 * Lo que valía justo antes del primer cambio POSTERIOR al momento; sin ninguno,
 * lo de hoy.
 *
 * @param {object} p
 * @param {Array<{instante: Date, valorAnterior: string|null}>} [p.cambios]  los
 *   de "sueltos_por_unidad" de ESE producto, en cualquier orden.
 * @param {Date} p.momento
 * @param {number|null} p.sueltosHoy
 * @returns {number|null} null = sin sueltos
 */
export function sueltosEnElMomento({ cambios = [], momento, sueltosHoy = null }) {
  let primero = null;
  for (const c of cambios) {
    if (c.instante > momento && (primero === null || c.instante < primero.instante)) primero = c;
  }
  if (primero === null) return sueltosHoy;
  return primero.valorAnterior === null ? null : Number(primero.valorAnterior);
}

/**
 * Los sueltos de unas fichas, hoy y en el pasado, de una sola lectura. Quien va
 * a escribir la llama con las filas de stock ya tomadas: un cambio de sueltos
 * las necesita, así que lo leído no cambia hasta confirmar.
 *
 * @returns {Promise<(baseId: number, momento: Date) => { sueltosAlMoverse: number|null, sueltosHoy: number|null }>}
 */
export async function leerSueltosDeEntonces(db, baseIds) {
  const ids = [...new Set(baseIds)];
  if (!ids.length) return () => ({ sueltosAlMoverse: null, sueltosHoy: null });
  const [fichas, cambios] = await Promise.all([
    db.productoBase.findMany({ where: { id: { in: ids } }, select: { id: true, sueltos_por_unidad: true } }),
    db.reinterpretacionDeStock.findMany({
      where: { entidad: "ProductoBase", campo: "sueltos_por_unidad", entidadId: { in: ids } },
      select: { entidadId: true, instante: true, valorAnterior: true },
    }),
  ]);
  const hoyDe = new Map(fichas.map((f) => [f.id, f.sueltos_por_unidad]));
  return (baseId, momento) => {
    const sueltosHoy = hoyDe.get(baseId) ?? null;
    const suyos = cambios.filter((c) => c.entidadId === baseId);
    return { sueltosAlMoverse: sueltosEnElMomento({ cambios: suyos, momento, sueltosHoy }), sueltosHoy };
  };
}

/** La cantidad guardada, como número y en la escala de hoy. */
export const enLaEscalaDeHoy = (cantidad, { sueltosAlMoverse, sueltosHoy }) =>
  Number(cantidadDeStockEnLaEscalaDeHoy({ cantidad, sueltosAlMoverse, sueltosHoy }));

/**
 * ¿Era entera y convertida dejó de serlo? 15 cigarrillos sueltos sin sueltos en
 * la ficha son 0,75 atados: no se redondea, no se deshace. Lo que ya venía con
 * decimales (los kilos) no entra.
 */
export const dejoDeSerEntera = (original, convertida) => Number.isInteger(Number(original)) && !Number.isInteger(convertida);
