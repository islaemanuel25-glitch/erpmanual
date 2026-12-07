// LA DEUDA DE UN PEDIDO ANULADO SE ANULA CON ÉL.
//
// Una sola puerta para las dos formas de anular una compra: anular el pedido
// (`app/api/compras-proveedor/anular/[id]`, la pantalla y `anular_pedido_proveedor`
// del MCP) y anular la recepción (`anularRecepcionServer.js`).
//
// ── EL CASO (auditoría sobre 10530898) ────────────────────────────────────
//
// "Pagar → Proveedor" del POS crea un pedido ENVIADO con su cuenta por pagar.
// Desde 4805f44b, anular el pago habilita anular el pedido, y la ruta pasaba el
// pedido a ANULADO sin tocar la cuenta: quedaba Pendiente con todo su saldo,
// sumando a la deuda y con el botón de pagar disponible. Anular la recepción ya
// la anulaba, escrita a mano en su propio archivo: ahora las dos pasan por acá.
//
// Va adentro de la transacción del llamador, con el pedido ya bloqueado. Si la
// cuenta todavía tiene pagos vigentes no se toca y se devuelve el rechazo: el
// freno de los pagos (`frenoPorPagos`) es del llamador y ya corrió; esto es la
// red por si alguien llega sin él.

/**
 * Anula la cuenta por pagar del pedido, si tiene una vigente.
 *
 * @returns `{ cuenta: null }` sin cuenta o ya anulada;
 *          `{ cuenta: { id, total } }` si la anuló;
 *          `{ pagosVigentes: n }` si no la tocó porque tiene pagos vigentes.
 */
export async function anularCuentaDelPedido(tx, { pedidoId, usuarioId, motivo, ahora = new Date() }) {
  const cuenta = await tx.cuentaPorPagarProveedor.findUnique({
    where: { pedidoProveedorId: Number(pedidoId) },
    select: { id: true, total: true, anuladaEn: true, _count: { select: { pagos: { where: { anuladoEn: null } } } } },
  });
  if (!cuenta || cuenta.anuladaEn != null) return { cuenta: null };
  if (cuenta._count.pagos > 0) return { pagosVigentes: cuenta._count.pagos };
  await tx.cuentaPorPagarProveedor.update({
    where: { id: cuenta.id },
    data: { anuladaEn: ahora, anuladaPorId: usuarioId ?? null, motivoAnulacion: motivo },
  });
  return { cuenta: { id: cuenta.id, total: Number(cuenta.total) } };
}
