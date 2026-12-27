// lib/pos-ventas/ventaParaTicket.js
//
// LA VENTA COMO LA NECESITAN EL DETALLE Y EL TICKET: qué se lee de la base, cómo
// se arma la respuesta y cómo se pasa al papel. Una sola pieza (2026-12-27).
//
// Salió de `pos-ventas/venta/[id]`. El historial del día tenía su propio
// `select`, más corto: sin los pagos, el recargo ni la oferta, una venta con dos
// medios se reimprimía como "Efectivo" por todo el importe, y una con recargo
// mostraba un subtotal y un total distintos sin decir por qué.
//
// Puro: no toca la base. Lo usan las rutas `pos-ventas/venta/[id]` y
// `pos-ventas/historial-dia`, y las pantallas que reimprimen.

import { esVentaFiada } from "./correccion.js";

/** Lo que se lee de `Venta`. Con orden fijo: la misma venta da siempre el mismo papel. */
export const SELECT_VENTA_PARA_TICKET = Object.freeze({
  id: true,
  numero: true,
  fecha: true,
  localId: true,
  subtotal: true,
  descuento: true,
  total: true,
  descuentoPromocional: true,
  totalAntesRecargo: true,
  recargoPagoPct: true,
  recargoPagoImporte: true,
  recargoPagoMedio: true,
  formaPago: true,
  esFiado: true,
  comisionBancaria: true,
  netoRecibido: true,
  comisionPendiente: true,
  pagos: {
    select: { medio: true, monto: true, comisionPct: true, comision: true, neto: true },
    orderBy: { id: "asc" },
  },
  cliente: { select: { id: true, nombre: true, documento: true, telefono: true, direccion: true } },
  vendedor: { select: { id: true, nombre: true, email: true } },
  local: { select: { id: true, nombre: true } },
  detalles: {
    select: {
      id: true,
      nombre: true,
      precio: true,
      cantidad: true,
      subtotal: true,
      esServicio: true,
      importeBaseServicio: true,
      recargoServicioPct: true,
      recargoServicioImporte: true,
      precioNormal: true,
      ofertaNombre: true,
      descuentoPromocional: true,
    },
    orderBy: { id: "asc" },
  },
});

/** La respuesta de una venta leída con `SELECT_VENTA_PARA_TICKET`. */
export function armarVentaParaTicket(venta) {
  return {
    id: venta.id,
    numero: venta.numero,
    fecha: venta.fecha,
    subtotal: venta.subtotal,
    descuento: venta.descuento,
    total: venta.total,
    // ── CONDICIÓN COMERCIAL CONGELADA ────────────────────────────────────
    //
    // Sale de las columnas de ESTA venta, no de las ofertas de hoy. Una
    // reimpresión de hace tres meses tiene que decir lo que se cobró aquel
    // día: recalcular la oferta vigente ahora daría otro papel para la misma
    // operación, y el que quedó en la mano del cliente sería el falso.
    descuentoPromocional: venta.descuentoPromocional,
    totalAntesRecargo: venta.totalAntesRecargo,
    recargoPagoPct: venta.recargoPagoPct,
    recargoPagoImporte: venta.recargoPagoImporte,
    recargoPagoMedio: venta.recargoPagoMedio,
    formaPago: venta.formaPago,
    esFiado: esVentaFiada(venta),
    comisionBancaria: venta.comisionBancaria,
    netoRecibido: venta.netoRecibido,
    // Viaja con la venta porque de acá salen la reimpresión del ticket y el
    // detalle: los dos tienen que poder decir "pendiente" en vez de "$0".
    comisionPendiente: venta.comisionPendiente === true,
    // Tenders congelados (pago dividido). Para venta de 1 medio, un solo pago.
    pagos: venta.pagos.map((p) => ({
      medio: p.medio,
      monto: p.monto,
      comisionPct: p.comisionPct,
      comision: p.comision,
      neto: p.neto,
    })),
    cliente: venta.cliente
      ? {
          id: venta.cliente.id,
          nombre: venta.cliente.nombre,
          documento: venta.cliente.documento || null,
          telefono: venta.cliente.telefono || null,
          direccion: venta.cliente.direccion || null,
        }
      : null,
    vendedor: venta.vendedor
      ? { id: venta.vendedor.id, nombre: venta.vendedor.nombre || venta.vendedor.email }
      : null,
    local: venta.local ? { id: venta.local.id, nombre: venta.local.nombre } : null,
    detalles: venta.detalles.map((d) => ({
      id: d.id,
      nombre: d.nombre,
      precio: d.precio,
      cantidad: d.cantidad,
      subtotal: d.subtotal,
      // Snapshot de servicio de importe variable (para desglose en detalle/reimpresión).
      esServicio: d.esServicio,
      importeBaseServicio: d.importeBaseServicio,
      recargoServicioPct: d.recargoServicioPct,
      recargoServicioImporte: d.recargoServicioImporte,
      // Snapshot de la oferta. `precio` (arriba) YA es lo cobrado; esto es lo
      // que habría costado sin ella y cómo se llamaba. El nombre está
      // congelado en la fila, así que sigue leyéndose aunque la oferta se
      // haya finalizado o borrado.
      precioNormal: d.precioNormal,
      ofertaNombre: d.ofertaNombre,
      descuentoPromocional: d.descuentoPromocional,
    })),
  };
}

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const numONull = (v) => (v != null ? num(v) : null);

/**
 * De la respuesta de una venta a lo que reciben `imprimirTicketTermico` y
 * `generarTicketPDF`. Lo usan las dos reimpresiones del POS y la de Reportes de
 * ventas, así el mismo ticket sale igual de los tres lados.
 *
 * @param {object} venta la forma de `armarVentaParaTicket`, ya pasada por JSON.
 */
export function ticketDeVenta(venta) {
  return {
    localNombre: venta.local?.nombre || "POS Ventas",
    numero: venta.numero,
    fecha: venta.fecha, // fecha ORIGINAL (histórica)
    vendedor: venta.vendedor?.nombre || "-",
    cliente: venta.cliente
      ? {
          nombre: venta.cliente.nombre,
          documento: venta.cliente.documento || null,
          telefono: venta.cliente.telefono || null,
          direccion: venta.cliente.direccion || null,
        }
      : null,
    items: (venta.detalles || []).map((d) => ({
      nombre: d.nombre,
      cantidad: num(d.cantidad),
      precio: num(d.precio),
      esServicio: !!d.esServicio,
      importeBaseServicio: numONull(d.importeBaseServicio),
      recargoServicioPct: numONull(d.recargoServicioPct),
      recargoServicioImporte: numONull(d.recargoServicioImporte),
    })),
    subtotal: num(venta.subtotal),
    descuento: num(venta.descuento),
    total: num(venta.total),
    // La condición comercial CONGELADA de esa venta: por qué el total no es el
    // subtotal. No se vuelve a resolver contra las ofertas de hoy.
    descuentoPromocional: num(venta.descuentoPromocional),
    recargoPagoPct: num(venta.recargoPagoPct),
    recargoPagoImporte: num(venta.recargoPagoImporte),
    recargoPagoMedio: venta.recargoPagoMedio || null,
    comisionBancaria: num(venta.comisionBancaria),
    netoRecibido: num(venta.netoRecibido),
    // El ticket necesita saberlo para no imprimir una comisión de $0 que nadie
    // cobró. `comisionEsExacta` falla cerrado, así que si esto no viajara toda
    // reimpresión diría "pendiente".
    comisionPendiente: venta.comisionPendiente === true,
    formaPago: venta.formaPago,
    esFiado: venta.esFiado === true,
    // Snapshot de tenders para el desglose de pagos del ticket.
    pagos: (venta.pagos || []).map((p) => ({ medio: p.medio, monto: num(p.monto) })),
  };
}
