// LOS RENGLONES DEL MISMO PRODUCTO EN LOS PAPELES DE UNA MISMA RECEPCIÓN.
//
// Vinos, 2026-11-11: el proveedor entrega con dos papeles —una factura y un
// presupuesto— y el mismo producto viene en los dos. La pantalla los muestra
// juntos en una sola fila, con el costo promediado (`juntarElMismoProducto`),
// así que lo que una persona decide sobre esa fila —revisado, en qué viene, el
// precio aceptado— vale para todos sus renglones. Se escribe en todos: si se
// escribiera en uno solo, la fila volvería a preguntar o el cierre no
// encontraría el precio aceptado en los demás.
//
// Son hermanos los renglones atados a la misma línea del pedido, de cualquier
// papel no anulado del mismo pedido, menos los que una persona sacó ("no vino")
// y menos el original de un renglón dividido, que ya no decide nada.

import { RENGLON_VIGENTE } from "@/lib/compras-proveedor/recepcion/renglonDividido";

/**
 * @param prisma   el cliente o la transacción
 * @param linea    `{ id, pedidoDetalleId, comprobante: { pedidoId } }`
 * @returns los ids de todos los renglones del producto, incluido el propio
 */
export async function hermanosDelRenglon(prisma, linea) {
  const pedidoId = linea?.comprobante?.pedidoId ?? null;
  if (linea?.pedidoDetalleId == null || pedidoId == null) return [linea.id];
  const filas = await prisma.comprobanteLinea.findMany({
    where: { ...SON_HERMANOS, pedidoDetalleId: linea.pedidoDetalleId, comprobante: { ...SON_HERMANOS.comprobante, pedidoId } },
    select: { id: true },
  });
  return conElPropio(linea, filas.map((f) => f.id));
}

const SON_HERMANOS = Object.freeze({ noVino: false, ...RENGLON_VIGENTE, comprobante: { estado: { not: "ANULADO" } } });

function conElPropio(linea, ids) {
  return ids.includes(linea.id) ? ids : [linea.id, ...ids];
}

/**
 * Los hermanos de muchos renglones a la vez, con el mismo criterio
 * (2026-12-11): confirmar 300 renglones desde el chat hacía una consulta por
 * renglón adentro de la transacción del cierre. Una por pedido.
 *
 * @returns un arreglo de ids por renglón, en el mismo orden que `lineas`
 */
export async function hermanosDeLosRenglones(prisma, lineas) {
  const porPedido = new Map();
  for (const l of lineas) {
    const pedidoId = l?.comprobante?.pedidoId ?? null;
    if (l?.pedidoDetalleId == null || pedidoId == null) continue;
    if (!porPedido.has(pedidoId)) porPedido.set(pedidoId, new Set());
    porPedido.get(pedidoId).add(l.pedidoDetalleId);
  }
  const ids = new Map();
  for (const [pedidoId, detalles] of porPedido) {
    const filas = await prisma.comprobanteLinea.findMany({
      where: { ...SON_HERMANOS, pedidoDetalleId: { in: [...detalles] }, comprobante: { ...SON_HERMANOS.comprobante, pedidoId } },
      select: { id: true, pedidoDetalleId: true },
      orderBy: { id: "asc" },
    });
    for (const f of filas) {
      const clave = `${pedidoId}:${f.pedidoDetalleId}`;
      if (!ids.has(clave)) ids.set(clave, []);
      ids.get(clave).push(f.id);
    }
  }
  return lineas.map((l) => {
    const pedidoId = l?.comprobante?.pedidoId ?? null;
    if (l?.pedidoDetalleId == null || pedidoId == null) return [l.id];
    return conElPropio(l, ids.get(`${pedidoId}:${l.pedidoDetalleId}`) ?? []);
  });
}
