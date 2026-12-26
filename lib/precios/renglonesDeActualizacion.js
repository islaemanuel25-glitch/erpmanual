// lib/precios/renglonesDeActualizacion.js
//
// LO QUE LA PANTALLA ACTUALIZACIÓN DE PRECIOS MUESTRA Y MANDA A APLICAR.
//
// El renglón se arma una sola vez: la "Venta nueva" que se ve es la misma que se
// guarda. La venta se calcula sobre el costo YA redondeado a centavos, que es el
// que se escribe y sobre el que el servidor calcula la de cada local.
//
// Módulo puro: sin BD y sin React.

import { ventaConCostoNuevo } from "./precioDesdeMargen.js";

export const MODOS_DE_VENTA = ["KEEP_VENTA", "RECALC_BY_MARGIN", "SET_VENTA"];

export function round2(n) {
  return Math.round(n * 100) / 100;
}

/**
 * Pestaña Proveedor: el renglón de una fila editada, o null si no cambia nada.
 *
 * @param {object} fila  `{ productoBaseId, compraActual, ventaActual, margen,
 *                          redondeo100, compraNueva }`, con `compraNueva` como texto.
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
      ventaConCostoNuevo({
        costo: costoNuevo,
        margen: fila.margen,
        redondeo100: fila.redondeo100,
        ventaActual: fila.ventaActual,
      })
    ),
  };
}

/**
 * Pestaña Excel: con `venta_nueva` es un precio puesto a mano; con solo
 * `compra_nueva` la venta sale del margen. Cada renglón lleva su modo.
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
        ventaConCostoNuevo({
          costo: costoNuevo,
          margen: producto.margen,
          redondeo100: producto.redondeo100,
          ventaActual: producto.ventaAnterior,
        })
    ),
    pricingMode: ventaAMano ? "SET_VENTA" : "RECALC_BY_MARGIN",
  };
}

/** El modo de la tanda de un Excel: a mano solo si lo son todos sus renglones. */
export function modoDeLaTanda(renglones) {
  return renglones.every((r) => r.pricingMode === "SET_VENTA") ? "SET_VENTA" : "RECALC_BY_MARGIN";
}
