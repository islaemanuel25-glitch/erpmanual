// lib/precios/renglonesDeActualizacion.js
//
// LO QUE LA PANTALLA ACTUALIZACIÓN DE PRECIOS MUESTRA Y MANDA A APLICAR.
//
// El renglón se arma una sola vez: la "Venta nueva" que se ve es la misma que se
// guarda. La venta se calcula sobre el costo YA redondeado a centavos, que es el
// que se escribe y sobre el que el servidor calcula la de cada local.
//
// Módulo puro: sin BD y sin React.

import { precioDeLaRegla } from "./reglaDeLaUbicacion.js";

export const MODOS_DE_VENTA = ["KEEP_VENTA", "RECALC_BY_MARGIN", "SET_VENTA"];

export function round2(n) {
  return Math.round(n * 100) / 100;
}

/**
 * La venta de un producto al que le cambia el costo: la de la regla que vale en
 * la ubicación, y sin una regla que dé un precio, la que ya tenía.
 *
 * @param {object} p  `{ margen, reglaPrecio, recargoFijoUnidad, redondeo100,
 *                      unidadMedida, factorPack }`, como los contesta `precios/preview`.
 */
export function ventaConCostoNuevo(p, { costo, ventaActual }) {
  const ficha = { redondeo_100: p.redondeo100 === true, unidad_medida: p.unidadMedida, factor_pack: p.factorPack };
  return precioDeLaRegla({ ficha, regla: p, costo }) ?? ventaActual;
}

/**
 * Pestaña Proveedor: el renglón de una fila editada, o null si no cambia nada.
 *
 * @param {object} fila  `{ productoBaseId, compraActual, ventaActual, compraNueva }`,
 *                       con `compraNueva` como texto, y la regla (`ventaConCostoNuevo`).
 */
export function renglonDeFila(fila) {
  const compraNueva = parseFloat(fila.compraNueva);
  if (isNaN(compraNueva) || compraNueva <= 0) return null;
  const costoNuevo = round2(compraNueva);
  if (costoNuevo === fila.compraActual) return null;
  return {
    productoBaseId: fila.productoBaseId,
    costoAnterior: fila.compraActual,
    costoNuevo,
    ventaAnterior: fila.ventaActual,
    ventaNueva: round2(
      ventaConCostoNuevo(fila, { costo: costoNuevo, ventaActual: fila.ventaActual })
    ),
  };
}

/**
 * Pestaña Excel: con `venta_nueva` es un precio puesto a mano; con solo
 * `compra_nueva` la venta sale de la regla. Cada renglón lleva su modo.
 *
 * @param {object} row       la fila del archivo.
 * @param {object} producto  el producto, como lo contesta `precios/preview`.
 */
export function renglonDeExcel(row, producto) {
  const costoNuevo = round2(Number(row.compra_nueva) || producto.costoAnterior);
  const ventaAMano = Number(row.venta_nueva);
  return {
    productoBaseId: producto.productoBaseId,
    costoAnterior: producto.costoAnterior,
    costoNuevo,
    ventaAnterior: producto.ventaAnterior,
    ventaNueva: round2(
      ventaAMano ||
        ventaConCostoNuevo(producto, { costo: costoNuevo, ventaActual: producto.ventaAnterior })
    ),
    pricingMode: ventaAMano ? "SET_VENTA" : "RECALC_BY_MARGIN",
  };
}

/** El modo de la tanda de un Excel: a mano solo si lo son todos sus renglones. */
export function modoDeLaTanda(renglones) {
  return renglones.every((r) => r.pricingMode === "SET_VENTA") ? "SET_VENTA" : "RECALC_BY_MARGIN";
}
