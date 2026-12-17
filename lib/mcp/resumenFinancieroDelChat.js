// lib/mcp/resumenFinancieroDelChat.js
//
// EL RESUMEN FINANCIERO AMPLIADO PARA EL CHAT (2026-12-16): un rango de fechas,
// varios locales y la comparación contra el período anterior de igual largo.
//
// No hay otro motor. Cada número sale de `/api/finanzas/tablero` —la ruta de
// Finanzas → Resumen, corrida como el usuario, con su permiso y su alcance—
// pedida con `desglose=1`. El Resultado es el de la pantalla:
//
//   Ventas − Costo de lo vendido = Ganancia bruta
//   Ganancia bruta − Comisiones de cobro − Gastos = Resultado
//
// y el flujo de dinero va en otro bloque, informativo: nada de ahí resta del
// Resultado ni se cuenta dos veces (`desgloseDelResumenServer.js`).
//
// Lo único que se hace acá es ordenar, y restar entre DOS respuestas de la ruta
// para la comparación.

import { aCentavos, desdeCentavos } from "@/lib/caja/efectivoEsperado";
import { CLAVE_OTRO_FINANZAS } from "@/lib/finanzas/periodoFinanciero";
import { sumarDias } from "@/lib/transferencias/periodoDePago";

/** Cuántos locales se comparan de una vez. */
export const MAX_LOCALES_A_COMPARAR = 10;

export const CUENTA_DEL_RESULTADO = "Ventas − Costo de lo vendido = Ganancia bruta; Ganancia bruta − Comisiones de cobro (incluye la de Mercado Pago) − Gastos = Resultado.";

export const TEXTO_SIN_VENTAS_REGISTRADAS =
  "Este local no tiene ninguna venta registrada en el sistema: no vende por el ERP, así que no hay resultado que calcular. No es un resultado cero.";

/** ¿La llamada pide algo de lo nuevo? Sin nada nuevo, la herramienta contesta como siempre. */
export const pideLoNuevo = (a) => a.fechaDesde != null || a.fechaHasta != null || (a.localIds?.length ?? 0) > 0 || a.compararConAnterior === true;

/** Los parámetros de período de la ruta. Con fechas, «Otro»; sin ellas, la unidad y el desplazamiento. */
export function periodoDelPedido(a) {
  if (a.fechaDesde != null || a.fechaHasta != null) {
    const desde = a.fechaDesde ?? a.fechaHasta;
    const hasta = a.fechaHasta ?? a.fechaDesde;
    return { unidad: CLAVE_OTRO_FINANZAS, desde, hasta };
  }
  return { unidad: a.periodo, desplazamiento: a.desplazamiento };
}

/** El período anterior de IGUAL largo, pegado al pedido. */
export function periodoAnterior(rango) {
  const dias = Math.round((Date.parse(`${rango.hasta}T00:00:00Z`) - Date.parse(`${rango.desde}T00:00:00Z`)) / 86400000) + 1;
  return { unidad: CLAVE_OTRO_FINANZAS, desde: sumarDias(rango.desde, -dias), hasta: sumarDias(rango.desde, -1) };
}

/** Un local, ordenado en los tres bloques. `d` es la respuesta de la ruta (vista UN_LOCAL). */
export function bloquesDelLocal(d) {
  const r = d.resumen;
  const x = d.desglose;
  const nuncaVendio = d.primerMovimiento == null;
  const resultadoEconomico = nuncaVendio
    ? { sinVentasRegistradas: true, motivo: TEXTO_SIN_VENTAS_REGISTRADAS, gastos: { total: r.gastos, ...x.gastosPorTipo } }
    : {
        ventas: r.ventas,
        cantidadVentas: r.cantidadVentas,
        costoDeLoVendido: r.costoVendido,
        gananciaBruta: r.margenBruto,
        comisionesDeCobro: r.comisionesDeCobro,
        gastos: { total: r.gastos, ...x.gastosPorTipo },
        resultado: r.resultado,
        cuenta: CUENTA_DEL_RESULTADO,
        ...(r.comisionesPendientes ? { aviso: "Hay ventas con la comisión todavía sin determinar: las comisiones pueden estar subestimadas." } : {}),
        ...(r.cantidadVentas === 0 ? { nota: "No hubo ventas en este período (el local sí vende por el sistema)." } : {}),
      };
  const pd = r.pagoADeposito;
  return {
    local: { id: d.local.id, nombre: d.local.nombre, esDeposito: d.local.esDeposito },
    periodo: d.periodo,
    resultadoEconomico,
    flujoDeDinero: {
      nota: "Informativo: nada de este bloque resta del Resultado, y cada peso aparece una sola vez.",
      pagosAProveedores: x.flujoDeDinero.pagosAProveedores,
      pagoAlDeposito: pd?.aplica
        ? { recibidoYConfirmado: pd.total, transferencias: pd.cantidadTransferencias, pendienteDeConfirmar: pd.pendientes?.total ?? 0, transferenciasPendientes: pd.pendientes?.cantidadTransferencias ?? 0 }
        : { aplica: false, motivo: "El depósito no se paga a sí mismo." },
      comprasDelLocal: x.flujoDeDinero.comprasDelLocal,
      deudaConProveedoresHoy: x.flujoDeDinero.deudaConProveedoresHoy,
      caja: x.flujoDeDinero.caja,
      cobros: r.cobros,
    },
    faltantes: {
      ...x.faltantes,
      ...(nuncaVendio ? { sinVentasRegistradas: true } : {}),
    },
  };
}

const IMPORTES = ["ventas", "costoDeLoVendido", "gananciaBruta", "comisionesDeCobro", "resultado"];

/** La diferencia entre dos períodos de un local: importe contra importe, y los gastos. */
export function variacionContra(actual, anterior) {
  const a = actual.resultadoEconomico;
  const b = anterior.resultadoEconomico;
  if (a.sinVentasRegistradas || b.sinVentasRegistradas) return { sinDato: true, motivo: TEXTO_SIN_VENTAS_REGISTRADAS };
  const out = { periodoAnterior: anterior.periodo };
  for (const k of [...IMPORTES, "gastos"]) {
    const va = k === "gastos" ? a.gastos.total : a[k];
    const vb = k === "gastos" ? b.gastos.total : b[k];
    const dif = aCentavos(va) - aCentavos(vb);
    out[k] = { actual: va, anterior: vb, diferencia: desdeCentavos(dif), pct: aCentavos(vb) === 0 ? null : Math.round((dif / Math.abs(aCentavos(vb))) * 10000) / 100 };
  }
  return out;
}

/** Los importes del Resultado sumados entre locales: solo pesos, solo los que venden por el sistema. */
export function totalDeLosLocales(bloques) {
  const conVentas = bloques.filter((b) => !b.resultadoEconomico.sinVentasRegistradas);
  const t = {};
  for (const k of IMPORTES) t[k] = desdeCentavos(conVentas.reduce((acc, b) => acc + aCentavos(b.resultadoEconomico[k]), 0));
  t.gastos = desdeCentavos(conVentas.reduce((acc, b) => acc + aCentavos(b.resultadoEconomico.gastos.total), 0));
  const sinVentas = bloques.filter((b) => b.resultadoEconomico.sinVentasRegistradas);
  return {
    ...t,
    locales: bloques.length,
    sinVentasRegistradas: sinVentas.map((b) => ({ local: b.local.nombre, gastos: b.resultadoEconomico.gastos.total })),
    ...(sinVentas.length ? { nota: "Los locales sin ventas registradas no entran en este total, ni sus gastos: van aparte, con los suyos." } : {}),
  };
}
