// lib/pos-ventas/ventaDuplicadaReciente.js
//
// LA MISMA VENTA DOS VECES, CON DOS IDS DISTINTOS.
//
// La idempotencia de `/api/pos-ventas/crear` es por `clientTxnId` (índice único
// en `Venta`): un reintento con el MISMO id recibe la venta que ya existe. Eso
// no alcanza cuando el id se pierde en el navegador. El 2026-12-14 el depósito
// cobró dos veces el mismo carrito de 43 productos a Minimarket Unidas
// —tickets #1880 y #1881, 6,8 segundos de diferencia, $1.839.206,87 cada uno—
// y cada venta creó su transferencia (#832 y #833). El id vivía solo en la
// memoria de la pestaña y el carrito en el almacenamiento del navegador: una
// recarga, o la misma caja abierta en otra pestaña, devolvía el carrito con un
// id nuevo, y para el servidor era otra venta.
//
// Este control es la segunda barrera, del lado del servidor y adentro de la
// transacción: una venta con CLIENTE identificado no se escribe si la MISMA caja
// (local + turno) registró en los últimos dos minutos una venta vigente al MISMO
// cliente, con el mismo total y exactamente las mismas líneas (producto,
// cantidad y precio). Corre con el candado del local tomado
// (`tomarCandadoDelLocal`), que serializa las ventas del local: dos pedidos
// simultáneos no pueden pasar los dos.
//
// Solo con cliente, y es a propósito: sin cliente, dos ventas idénticas seguidas
// son lo normal en un mostrador (dos personas que compran lo mismo). Con
// cliente —una venta interna que mueve mercadería a un local, un fiado que
// carga la cuenta corriente— repetir el mismo carrito al mismo cliente en dos
// minutos no tiene un caso legítimo, y equivocarse cuesta la mercadería entera.
// Si alguna vez lo tuviera, alcanza con esperar a que pase la ventana: el
// mensaje lo dice.

/** Cuánto hacia atrás se mira. */
export const VENTANA_DUPLICADO_MS = 2 * 60 * 1000;

/** El rechazo, con la venta que ya estaba. */
export class ErrorVentaDuplicadaReciente extends Error {
  constructor({ ventaId, numero, segundos }) {
    super(mensajeVentaDuplicada({ numero, segundos }));
    this.esVentaDuplicadaReciente = true;
    this.ventaId = ventaId;
    this.numero = numero;
    this.segundos = segundos;
  }
}

/** Lo que lee el cajero. */
export function mensajeVentaDuplicada({ numero, segundos }) {
  const hace = Number.isFinite(segundos) ? ` hace ${Math.max(0, Math.round(segundos))} segundos` : "";
  return (
    `Esta venta ya se registró: es igual a la venta #${numero}, cobrada${hace} a este mismo cliente en esta caja. ` +
    "No se cobró de nuevo. Si de verdad es otra venta, esperá dos minutos y volvé a cobrar."
  );
}

/** ¿Este pedido pasa por el control? Solo con cliente identificado. */
export function aplicaControlDeDuplicado({ clienteId }) {
  return clienteId != null;
}

/**
 * Las líneas de una venta como texto comparable: producto, cantidad y precio,
 * ordenadas. Lee lo que quedó ESCRITO en `VentaDetalle` (Decimal o número), no
 * lo que mandó la pantalla, así las dos ventas se comparan con la misma regla.
 */
export function firmaDeDetalles(detalles) {
  return (detalles || [])
    .map((d) => `${d.productoBaseId}:${Number(d.cantidad).toFixed(3)}:${Number(d.precio).toFixed(2)}`)
    .sort()
    .join("|");
}

/**
 * Busca, con la venta nueva YA escrita en la transacción, otra vigente que sea
 * su gemela. Si la hay, lanza `ErrorVentaDuplicadaReciente` y la transacción
 * entera se revierte —venta, pagos, stock, transferencia, cuenta corriente—.
 *
 * @param {object} tx cliente de la transacción, con el candado del local tomado
 * @param {{ id:number, localId:number, turnoId:number, clienteId:number|null, total:any, fecha:Date }} venta
 */
export async function frenarVentaDuplicadaReciente(tx, venta) {
  if (!aplicaControlDeDuplicado(venta)) return;
  const desde = new Date(new Date(venta.fecha).getTime() - VENTANA_DUPLICADO_MS);
  const candidatas = await tx.venta.findMany({
    where: {
      localId: venta.localId,
      turnoId: venta.turnoId,
      clienteId: venta.clienteId,
      anuladaEn: null,
      total: venta.total,
      id: { not: venta.id },
      fecha: { gte: desde },
    },
    orderBy: { fecha: "desc" },
    take: 5,
    select: { id: true, numero: true, fecha: true, detalles: { select: { productoBaseId: true, cantidad: true, precio: true } } },
  });
  if (candidatas.length === 0) return;
  const propias = await tx.ventaDetalle.findMany({
    where: { ventaId: venta.id },
    select: { productoBaseId: true, cantidad: true, precio: true },
  });
  const firma = firmaDeDetalles(propias);
  const gemela = candidatas.find((c) => firmaDeDetalles(c.detalles) === firma);
  if (!gemela) return;
  throw new ErrorVentaDuplicadaReciente({
    ventaId: gemela.id,
    numero: gemela.numero,
    segundos: (new Date(venta.fecha).getTime() - new Date(gemela.fecha).getTime()) / 1000,
  });
}
