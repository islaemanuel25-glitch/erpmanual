// CUÁNTO SE ESTIMÓ EL DÍA QUE SE PIDIÓ (2026-12-31).
//
// Es una foto de ese día y no cambia al recibir: pasaba de $54.600 a $45.000 al
// corregir una cantidad, porque la pantalla sumaba lo contado. Sale de lo que se
// pidió, `cantidad`, por el costo que tenía la línea en ese momento. Al aceptar
// el precio del papel ese costo se pisa, y el de antes queda en
// `precioPedidoPrevio` del renglón: ése es el que vale acá.
//
// No entran los kilos pesados al recibir ni lo que se agregó con el pedido ya
// enviado: ninguno de los dos se estimó al pedir.
//
// Lo usan la bandeja (`listar`) y el detalle (`obtener`).

import { totalPedido } from "@/lib/compras-proveedor/calculoPedido";

/**
 * Las líneas a las que se les aceptó un precio, con el que tenían antes.
 *
 * @returns {Promise<Map<number, number>>} por id de la línea del pedido
 */
export async function preciosDeAntesDeAceptar(prisma, pedidoIds) {
  if (!pedidoIds.length) return new Map();
  const renglones = await prisma.comprobanteLinea.findMany({
    where: { precioPedidoPrevio: { not: null }, pedidoDetalleId: { not: null }, comprobante: { pedidoId: { in: pedidoIds } } },
    select: { pedidoDetalleId: true, precioPedidoPrevio: true },
    // Con varios renglones del producto vale el primero: uno que llegó después
    // guarda el precio que ya se había aceptado.
    orderBy: { id: "asc" },
  });
  const deAntes = new Map();
  for (const r of renglones) if (!deAntes.has(r.pedidoDetalleId)) deAntes.set(r.pedidoDetalleId, Number(r.precioPedidoPrevio));
  return deAntes;
}

/**
 * @param pedido   `{ fechaEnviado, nacidoDeFactura, detalles: [{ id, cantidad, precioCosto, createdAt, producto: { base } }] }`
 * @param deAntes  lo que devuelve `preciosDeAntesDeAceptar`
 */
export function estimadoAlPedir(pedido, deAntes = new Map()) {
  // El que nació de una factura no se pidió: sus líneas son todas de después.
  const enviado = pedido?.fechaEnviado && !pedido.nacidoDeFactura ? new Date(pedido.fechaEnviado) : null;
  return totalPedido(
    (pedido?.detalles ?? [])
      .filter((d) => !(enviado && d.createdAt && new Date(d.createdAt) > enviado))
      .map((d) => ({ base: d.producto?.base ?? null, cantidad: d.cantidad, costo: deAntes.get(d.id) ?? d.precioCosto }))
      // Una línea sin costo cargado no suma CERO: no suma. Si ninguna tiene
      // costo el total da 0 y la pantalla lo muestra como lo que es —no se sabe
      // cuánto vale— en vez de afirmar que vale nada.
      .filter((l) => Number(l.costo) > 0)
  );
}
