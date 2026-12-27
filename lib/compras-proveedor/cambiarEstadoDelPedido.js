// lib/compras-proveedor/cambiarEstadoDelPedido.js
//
// PASAR UN PEDIDO DE UN ESTADO A OTRO SOLO SI SIGUE EN EL PRIMERO (2026-12-27).
//
// Confirmar y marcar enviado leían el estado y después escribían sin condición:
// una anulación que entraba en el medio quedaba pisada y el pedido volvía a
// CONFIRMADO o ENVIADO ya anulado. Con el estado esperado en el `where`, la
// base decide: si otro lo cambió antes, no toca ninguna fila.

/**
 * @returns {Promise<{ok:true, pedido:object} | {ok:false, status:409, estado:string|null, error:string}>}
 */
export async function cambiarEstadoDelPedido(db, { pedidoId, desde, data, accion }) {
  const { count } = await db.pedidoProveedor.updateMany({ where: { id: pedidoId, estado: desde }, data });
  const pedido = await db.pedidoProveedor.findUnique({ where: { id: pedidoId } });
  if (count > 0) return { ok: true, pedido };
  const estado = pedido?.estado ?? null;
  return {
    ok: false,
    status: 409,
    estado,
    error: `No se pudo ${accion}: el pedido cambió mientras tanto y ahora está en estado ${estado ?? "desconocido"}.`,
  };
}
