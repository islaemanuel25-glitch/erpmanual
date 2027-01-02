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
// ── LA COMPRA QUE NACIÓ DE UNA FACTURA ────────────────────────────────────
//
// Ésa no se pidió: con la factura leída, su total es el de la factura. Y si el
// papel no trae total, las cantidades de sus líneas las puso el papel: donde
// factura los kilos ya son kilos, y multiplicarlos por el peso de la pieza daba
// $698.920 sobre una factura de $311.080 (la 1309).
//
// Lo usan la bandeja (`listar`), el detalle (`obtener`) y el chat, que los lee.

import { totalPedido } from "@/lib/compras-proveedor/calculoPedido";
import { kilosQueFacturaElRenglon } from "@/lib/compras-proveedor/comprobante/precioDeLinea";

/**
 * Lo que dicen los papeles de esos pedidos, para el total de cada uno.
 *
 * @param pedidos  `[{ id, detalles: [{ id, producto: { base } }] }]`
 * @returns `{ facturado, deAntes, enKilos, facturas }`: lo facturado por pedido, el
 *   costo de antes de aceptar un precio, las líneas cuya cantidad son kilos del
 *   papel y cuántas facturas tiene cada pedido.
 */
export async function loQueDicenLosPapeles(prisma, pedidos) {
  const facturado = new Map();
  const deAntes = new Map();
  const enKilos = new Set();
  const facturas = new Map();
  const comprobantes = pedidos.length
    ? await prisma.comprobanteProveedor.findMany({
        where: { pedidoId: { in: pedidos.map((p) => p.id) } },
        select: {
          pedidoId: true, estado: true, leidoEn: true, totalLeido: true,
          lineas: {
            where: { pedidoDetalleId: { not: null } },
            select: { id: true, pedidoDetalleId: true, precioPedidoPrevio: true, cantidad: true, pesoKg: true, costoFinalRenglon: true },
          },
        },
      })
    : [];

  // Con varios renglones del producto vale el primero: uno que llegó después
  // guarda el precio que ya se había aceptado.
  for (const l of comprobantes.flatMap((x) => x.lineas).sort((a, b) => a.id - b.id)) {
    if (l.precioPedidoPrevio != null && !deAntes.has(l.pedidoDetalleId)) deAntes.set(l.pedidoDetalleId, Number(l.precioPedidoPrevio));
  }

  const vigentes = comprobantes.filter((x) => x.estado !== "ANULADO");
  for (const x of vigentes) {
    facturas.set(x.pedidoId, (facturas.get(x.pedidoId) ?? 0) + 1);
    const total = x.leidoEn ? Number(x.totalLeido) || 0 : 0;
    if (total > 0) facturado.set(x.pedidoId, Math.round(((facturado.get(x.pedidoId) ?? 0) + total) * 100) / 100);
  }

  const renglonesDe = new Map();
  for (const l of vigentes.flatMap((x) => x.lineas)) renglonesDe.set(l.pedidoDetalleId, [...(renglonesDe.get(l.pedidoDetalleId) ?? []), l]);
  for (const p of pedidos.filter((x) => x.nacidoDeFactura)) {
    for (const d of p.detalles) {
      const renglones = renglonesDe.get(d.id) ?? [];
      // Con los kilos en su columna, la cantidad son piezas.
      const sonKilos = (l) => !(Number(l.pesoKg) > 0) && kilosQueFacturaElRenglon({ linea: l, producto: d.producto?.base }).kilos !== null;
      if (renglones.length && renglones.every(sonKilos)) enKilos.add(d.id);
    }
  }
  return { facturado, deAntes, enKilos, facturas };
}

/**
 * @param pedido   `{ id, fechaEnviado, nacidoDeFactura, detalles: [{ id, cantidad, precioCosto, createdAt, producto: { base } }] }`
 * @param papeles  lo que devuelve `loQueDicenLosPapeles`
 */
export function estimadoAlPedir(pedido, { facturado = new Map(), deAntes = new Map(), enKilos = new Set() } = {}) {
  if (pedido?.nacidoDeFactura && facturado.has(pedido.id)) return facturado.get(pedido.id);
  const enviado = pedido?.fechaEnviado && !pedido.nacidoDeFactura ? new Date(pedido.fechaEnviado) : null;
  return totalPedido(
    (pedido?.detalles ?? [])
      .filter((d) => !(enviado && d.createdAt && new Date(d.createdAt) > enviado))
      .map((d) => ({ base: d.producto?.base ?? null, cantidad: d.cantidad, costo: deAntes.get(d.id) ?? d.precioCosto, ...(enKilos.has(d.id) ? { kg: d.cantidad } : {}) }))
      // Una línea sin costo cargado no suma CERO: no suma. Si ninguna tiene
      // costo el total da 0 y la pantalla lo muestra como lo que es —no se sabe
      // cuánto vale— en vez de afirmar que vale nada.
      .filter((l) => Number(l.costo) > 0)
  );
}
