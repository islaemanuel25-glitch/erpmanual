// lib/compras-proveedor/sugeridoDeCompra.js
//
// CUÁNTO SUGERIRLE COMPRAR A UN PROVEEDOR, EN LA UNIDAD EN QUE SE COMPRA.
//
// La usan los dos lugares que sugieren: el catálogo del pedido
// (`/api/compras-proveedor/productos`, lo que ve la pantalla) y
// `propuestaDeCompra` (`lib/mcp/herramientasCompras.js`, lo que contesta el
// chat). Hasta el 2026-12-26 cada uno tenía su cuenta, y las dos erraban igual:
//
//   · con sueltos, lo que falta está en sueltos y se dividía solo por el pack:
//     donde faltaban 10 cartones de 10 atados de 20, sugería 200;
//   · el fiambre fijo del depósito se cuenta en piezas y se dividía por el peso
//     como si fueran kilos: donde faltaban 18 piezas de 4,5 kg, sugería 4.
//
// Acá no hay regla de conversión propia: cuántas unidades de stock trae un bulto
// lo dice `unidadesDeStockPorEscalon`, y si el stock se cuenta en piezas,
// `esFiambreFijoEnUbicacion`.
//
// Módulo puro: sin React y sin Prisma.

import { esFiambreFijoEnUbicacion } from "@/lib/conversiones/stock";
import { bultosYSueltas, unidadesDeStockPorEscalon } from "@/lib/unidades/reglaDeUnidades";
import { naturalezaLinea } from "@/lib/compras-proveedor/calculoPedido";

/** Cuántas unidades de `StockLocal.cantidad` entran con UNA de lo que se compra. */
export function stockPorCadaCompra({ base, esDeposito, pesoPieza }) {
  if (naturalezaLinea(base) === "FIAMBRE") {
    return esFiambreFijoEnUbicacion(base, esDeposito) ? 1 : pesoPieza;
  }
  return unidadesDeStockPorEscalon(base).bulto;
}

/**
 * La compra que cubre un faltante.
 *
 * @param {number} p.falta  lo que falta, en la unidad del stock.
 * @returns {{ cantidad: number, exacta: number, porCada: number }} `cantidad`,
 *   redondeada para arriba a lo entero; `exacta`, sin redondear.
 */
export function sugeridoDeCompra({ base, esDeposito, pesoPieza, falta }) {
  const porCada = stockPorCadaCompra({ base, esDeposito, pesoPieza });
  if (!(falta > 0)) return { cantidad: 0, exacta: 0, porCada };
  const exacta = falta / porCada;
  return { cantidad: Math.ceil(exacta - 1e-9), exacta, porCada };
}

/**
 * El stock, los límites y el sugerido de un producto del catálogo del pedido.
 *
 * @param {object}      p.base       la ficha (`ProductoBase`).
 * @param {object|null} p.stock      `{ cantidad, stockMin, stockMax }`.
 * @param {boolean}     p.esDeposito si la ubicación que compra es el depósito.
 */
export function stockYSugeridoDelCatalogo({ base, stock, esDeposito }) {
  const cantidadRaw = Number(stock?.cantidad ?? 0);
  const stockMinRaw = stock?.stockMin != null ? Number(stock.stockMin) : null;
  const stockMaxRaw = stock?.stockMax != null ? Number(stock.stockMax) : null;
  const sinParametros = stockMinRaw == null || stockMaxRaw == null;
  // Los mismos tres en la unidad del stock, sin pasar a bultos enteros
  // (2026-12-10): `consultar_faltantes_proveedor` del chat descuenta lo pedido
  // y no recibido y recién redondea al final. La pantalla no los lee.
  const enUnidades = { stockUnidades: cantidadRaw, stockMinUnidades: stockMinRaw, stockMaxUnidades: stockMaxRaw };
  const faltaEnStock = sinParametros ? 0 : Math.max(0, stockMaxRaw - cantidadRaw);

  if (naturalezaLinea(base) === "FIAMBRE") {
    // Se pide en piezas. El stock queda en su unidad: kilos, o piezas si es el
    // fijo del depósito.
    const pesoRef = Number(base.pesoReferenciaKg || 0);
    const pesoRefKg = base.pesoEsFijo ? pesoRef : Number(base.pesoPromedioKg || 0) || pesoRef || 1;
    return {
      ...enUnidades,
      stockActual: cantidadRaw,
      stockMin: stockMinRaw,
      stockMax: stockMaxRaw,
      faltante: faltaEnStock,
      // El redondeo de siempre de la pantalla, sobre la cuenta sin redondear: el
      // fiambre por kilo tiene que sugerir exactamente lo que sugería.
      sugerido: Math.ceil(sugeridoDeCompra({ base, esDeposito, pesoPieza: pesoRefKg, falta: faltaEnStock }).exacta),
      sinParametros,
      bajoMin: !sinParametros && cantidadRaw < stockMinRaw,
      pesoRefKg,
    };
  }

  // Lo demás se muestra en bultos completos, con la partición de la pieza única.
  const porCada = stockPorCadaCompra({ base, esDeposito });
  const completos = (u) => (u == null ? null : bultosYSueltas({ unidades: u, factor: porCada }).completos);
  const stockActual = completos(cantidadRaw);
  const stockMin = completos(stockMinRaw);
  const stockMax = completos(stockMaxRaw);

  // Con sueltos se mira lo que falta de verdad, en sueltos: un cartón es mucho
  // para decidir por cartones completos. Sin sueltos, la cuenta de siempre de
  // la pantalla: completos contra completos.
  const conSueltos = unidadesDeStockPorEscalon(base).unidad > 1;
  const sugerido = conSueltos
    ? sugeridoDeCompra({ base, esDeposito, falta: faltaEnStock }).cantidad
    : sugeridoDeCompra({ base, esDeposito, falta: sinParametros ? 0 : (stockMax - stockActual) * porCada }).exacta;

  return {
    ...enUnidades,
    stockActual,
    stockMin,
    stockMax,
    faltante: sugerido,
    sugerido,
    sinParametros,
    bajoMin: !sinParametros && (conSueltos ? cantidadRaw < stockMinRaw : stockActual < stockMin),
    pesoRefKg: null,
  };
}
