// lib/mcp/anulacionDelChat.js
//
// LO QUE DICEN LAS HERRAMIENTAS DE ANULAR CON COMPENSACIÓN ANTES DE TOCAR NADA
// (tanda 7 del relevamiento, 2026-12-05).
//
// Las cuatro herramientas de `herramientasAnulacion.js` corren la MISMA ruta
// del botón de la pantalla. Acá van las piezas puras de su previsualización:
// la huella del estado que se mostró —lo que tiene que seguir igual para que
// confirmar sea confirmar lo que se vio— y los renglones en palabras, que son
// los del panel de la pantalla. Puro: no consulta nada.

import { money } from "@/lib/proveedores/listas/presentacion";

const n = (v) => (v === null || v === undefined || v === "" ? null : Number(v));

/** "faltante $ 11.400,00", "sobrante $ 200,00" o "sin diferencia": las palabras del panel. */
export function diferenciaEnPalabras(d) {
  const x = Number(d || 0);
  if (Math.round(x * 100) === 0) return "sin diferencia";
  return `${x < 0 ? "faltante" : "sobrante"} ${money(Math.abs(x))}`;
}

// ── ANULAR UNA VENTA ───────────────────────────────────────────────────────

/**
 * Los renglones de "Al anular:" de `PanelAnularVenta`, en el mismo orden y con
 * las mismas ramas, escritos con lo que devuelve el GET de la ruta.
 */
export function renglonesDelPanelDeAnular(previa) {
  const r = [
    "El stock vuelve al local. La venta deja de contar para reportes y estadísticas.",
    "El ticket conserva su número y queda marcado como anulado.",
  ];
  const c = previa?.cierreDelTurnoOriginal;
  if (c) {
    r.push("El turno de esta venta ya está CERRADO. La anulación se refleja en ese cierre, no en la caja de hoy.");
    r.push(
      Number(c.efectivoAnulado) > 0
        ? `Su efectivo esperado BAJA ${money(c.efectivoAnulado)}: de ${money(c.esperadoAntes)} a ${money(c.esperadoDespues)}.`
        : "Su efectivo esperado no se mueve: la venta no se cobró en efectivo."
    );
    r.push(
      c.contado == null
        ? "Ese turno se cerró sin conteo: no hay diferencia que recalcular."
        : `La diferencia de su cierre pasa de ${diferenciaEnPalabras(c.diferenciaAntes)} a ${diferenciaEnPalabras(c.diferenciaDespues)}. Lo que se contó al cerrar no cambia.`
    );
  } else if (!previa?.arqueo?.contabaEnArqueo) {
    r.push("El arqueo no se mueve: esta venta no contaba para el esperado.");
  } else if (previa.arqueo.deltaEfectivo) {
    r.push(`El efectivo esperado de la caja BAJA ${money(Math.abs(previa.arqueo.deltaEfectivo))}.`);
  } else {
    r.push("El efectivo esperado no se mueve: la venta no se cobró en efectivo.");
  }
  return r;
}

/**
 * La cuenta corriente: la reversa que escribe `ajustarCuentaCorriente` con "el
 * después es nada": un crédito por el total, solo si la venta era fiada a un
 * cliente.
 */
export function cuentaCorrienteDeLaAnulacion(venta) {
  if (!venta?.esFiado || !venta?.cliente) return "No toca ninguna cuenta corriente: la venta no era fiada.";
  return `La deuda de ${venta.cliente.nombre} en cuenta corriente baja ${money(venta.total)} (se le acredita la venta).`;
}

/**
 * Los puntos: la anulación llama a `ajustarPuntosCorreccion` con
 * `puntosOriginal: null`, y con eso no emite ningún movimiento (la rama del
 * cliente anterior pide `puntosOriginal > 0`). Se dice lo que hace la ruta, no
 * lo que debería: si la venta le sumó puntos a alguien, quedan.
 */
export function puntosDeLaAnulacion(venta, puntosSumados) {
  if (!venta?.cliente) return "No toca puntos: la venta no tiene cliente.";
  const p = Number(puntosSumados) || 0;
  if (p <= 0) return `No toca puntos: la venta no le sumó puntos a ${venta.cliente.nombre}.`;
  return `Los ${p} punto(s) que la venta le sumó a ${venta.cliente.nombre} NO se descuentan: anular hoy no toca los puntos.`;
}

/** Lo que tiene que seguir igual entre la previsualización y la confirmación. */
export function huellaDeLaAnulacion(ventaId, version, previa) {
  return {
    venta: ventaId,
    version: n(version),
    anulable: previa?.anulable === true,
    turnoOriginalCerrado: previa?.turnoOriginalCerrado ?? null,
    arqueo: previa?.arqueo ?? null,
    cierre: previa?.cierreDelTurnoOriginal ?? null,
  };
}

// ── CANCELAR UNA TRANSFERENCIA ─────────────────────────────────────────────

/** Estado, lo recibido renglón por renglón, la venta y lo que se saltea. */
export function huellaDeLaCancelacion(previa, transferencia, renglones) {
  return {
    transferencia: transferencia.id,
    estado: transferencia.estado,
    recibido: (transferencia.detalle ?? []).map((d) => [d.id, n(d.recibido)]),
    venta: previa?.venta ? [previa.venta.id, n(previa.venta.total)] : null,
    renglones: (renglones ?? []).map((r) => [r.detalleId, n(r.unidades), r.saltea ?? null]),
  };
}

// ── DESHACER UNA LISTA DE PROVEEDOR ────────────────────────────────────────

/** El resumen que compara la ruta, y además cada producto y cada omitido mostrado. */
export function huellaDeLaReversionDeLista(previa) {
  return {
    lista: previa?.importacionId ?? null,
    resumen: {
      revierten: n(previa?.resumen?.revierten),
      ventasQueSeTocan: n(previa?.resumen?.ventasQueSeTocan),
      omitidos: n(previa?.resumen?.omitidos),
    },
    items: (previa?.items ?? []).map((x) => [x.productoBaseId, n(x.costoActual), n(x.costoDestino), n(x.ventaActual), n(x.ventaDestino), n(x.ubicaciones)]),
    omitidos: (previa?.omitidos ?? []).map((o) => [o.productoBaseId, o.motivo ?? null]),
  };
}

// ── DESHACER UN CONTEO ─────────────────────────────────────────────────────

/**
 * Por producto: el conteo vigente y el ajuste que le hizo el control. NO el
 * stock vivo: deshacer resta el ajuste a lo que haya al aplicar, igual que
 * vaciar el campo en la pantalla, y una venta en el medio no cambia qué se
 * deshace.
 */
export function huellaDelBorradoDeConteo(previas) {
  return (previas ?? []).map((p) => [p.controlId, p.productoLocalId, n(p.contadoTotal), p.contadoEn ? new Date(p.contadoEn).toISOString() : null, n(p.ajusteNeto)]);
}
