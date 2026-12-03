// lib/reportes-ventas/cuentaDeUnaVenta.js
//
// LA CUENTA DE UNA VENTA, CON LOS MISMOS NÚMEROS QUE ESA VENTA APORTA AL
// RESUMEN DEL REPORTE (2026-12-03).
//
// El detalle de "Ver venta" en el celular muestra los totales como una cuenta
// en renglones —subtotal, descuento, recargo, total cobrado, comisión, neto,
// costo y ganancia— y la ganancia y el margen de cada producto. Lo que diga ese
// detalle tiene que coincidir con lo que la venta suma en el resumen del
// período. Por eso no se calcula nada nuevo acá: se le pasa la venta, sola, a
// las MISMAS funciones del reporte.
//
//   · total, comisión, neto, costo y ganancia: `resumirVentas([venta])`, la que
//     arma el resumen (`app/api/reportes-ventas/general`).
//   · recargo: `recargoDeLaVenta`, el que usa la ganancia real de los
//     productos (en una venta corregida, lo que el total tiene de más sobre
//     subtotal − descuento).
//   · la ganancia y el margen de cada línea: `repartirVenta`, la ganancia real
//     del reporte (descuento, recargo y comisión repartidos por lo que pesó
//     cada línea).
//
// Lo único que no sale del resumen es el subtotal, que el resumen no suma: es
// `Venta.subtotal`, la suma de las líneas.
//
// Sin Prisma adentro: la venta llega con el `select` del resumen
// (`SELECT_RESUMEN_VENTA`) más `recargoPagoImporte`, `corregida` y sus
// `detalles` (subtotal, cantidad, precioCosto, esServicio).

import { resumirVentas } from "@/lib/reportes-ventas/resumenVentas";
import { recargoDeLaVenta, repartirVenta } from "@/lib/reportes-ventas/rentabilidadProductos";

const redondear = (v) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;

/**
 * @returns {{
 *   subtotal:number, descuento:number, recargo:number, total:number,
 *   comision:number, neto:number, costo:number, ganancia:number,
 *   lineas: Array<{ganancia:number, margen:number|null}>
 * }} En números, redondeados a centavos; `lineas` en el orden de `detalles`.
 *   `margen` va en por ciento, sin redondear (cada pantalla lo escribe a su
 *   manera), y es null si la línea no cobró nada.
 */
export function cuentaDeUnaVenta(venta) {
  const r = resumirVentas([venta]);
  return {
    subtotal: redondear(venta.subtotal),
    descuento: redondear(r.totalDescuentos),
    recargo: redondear(recargoDeLaVenta(venta)),
    total: redondear(r.totalBruto),
    comision: redondear(r.totalComisiones),
    neto: redondear(r.totalNeto),
    costo: redondear(r.totalCostos),
    ganancia: redondear(r.gananciaNeta),
    lineas: repartirVenta(venta).map((l) => ({
      ganancia: redondear(l.ganancia),
      margen: l.cobrado > 0 ? (l.ganancia / l.cobrado) * 100 : null,
    })),
  };
}
