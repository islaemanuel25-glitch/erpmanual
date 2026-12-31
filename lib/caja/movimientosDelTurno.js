// lib/caja/movimientosDelTurno.js
//
// LO QUE MUESTRA "MOVIMIENTOS DE CAJA" (`PanelMovimientos`). Pura: la usan el
// resumen del turno, el retiro y el cierre, que lo armaban cada uno por su
// cuenta con la misma forma.
//
// Los manuales son los de "Caja +/−". Un fiado cobrado en efectivo también entró
// al cajón y está en el esperado, pero no lo cargó nadie a mano: va aparte, con
// su nombre. Hasta el 2026-12-31 se sacaba de la lista sin decirlo, y una caja
// con $2.000 esperados decía que no había movimientos.
//
// Los retiros de recaudación quedan afuera: tienen su propia pantalla. Los dos
// conjuntos se reconocen por el VÍNCULO, nunca por el texto del motivo.

import { desdeCentavos, desglosarMovimientos } from "./efectivoEsperado.js";

/**
 * @param {Array} movimientos  CajaMovimiento del turno, en orden de hora
 * @param {{ idsDeRetiro:Set<number>, idsDeCobro:Set<number> }} vinculos  los que
 *   nacieron de un retiro de recaudación y los que son el cobro de un fiado
 * @returns importes en PESOS. `ingresos`, `retiros` y `cantidad` son SOLO de los
 *   manuales; `neto` y `detalle`, de todo lo que se muestra.
 */
export function movimientosDelTurno(movimientos = [], { idsDeRetiro, idsDeCobro }) {
  const visibles = movimientos.filter((m) => !idsDeRetiro.has(m.id));
  const manuales = visibles.filter((m) => !idsDeCobro.has(m.id));
  const aMano = desglosarMovimientos(manuales);
  const todo = desglosarMovimientos(visibles);
  return {
    ingresos: desdeCentavos(aMano.ingresosCentavos),
    retiros: desdeCentavos(aMano.retirosCentavos),
    cobroDeFiado: desdeCentavos(todo.ingresosCentavos - aMano.ingresosCentavos),
    neto: desdeCentavos(todo.ingresosCentavos - todo.retirosCentavos),
    cantidad: manuales.length,
    // En orden de hora. El motivo va tal cual se guardó: vacío —solo en filas
    // viejas— lo resuelve la pantalla.
    detalle: visibles.map((m) => ({
      id: m.id,
      tipo: m.tipo,
      monto: Number(m.monto),
      motivo: m.motivo || null,
      fecha: m.createdAt,
      esCobroDeFiado: idsDeCobro.has(m.id),
    })),
  };
}
