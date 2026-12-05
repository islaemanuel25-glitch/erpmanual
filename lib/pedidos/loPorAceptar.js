// lib/pedidos/loPorAceptar.js
//
// LO QUE EL CHAT DEJÓ POR ACEPTAR, CUANDO YA NO SE PUEDE ACEPTAR.
//
// `PosTransferenciaPorAceptar` guarda lo que el chat sumó a un pedido ya
// enviado al depósito, esperando que el local lo acepte o lo descarte
// (`app/api/pedidos/sumar-al-enviado`). Aceptar solo se puede mientras el
// depósito no empezó (`depositoEmpezo`). Hasta el relevamiento sobre 76987ee,
// si el pedido se cancelaba, se enviaba o el depósito empezaba a prepararlo,
// esas filas quedaban para siempre: ninguna pantalla las mostraba y nadie las
// podía sacar.
//
// Ahora se borran en esos tres momentos, adentro de la misma transacción que
// los produce, y la Bitácora dice qué se descartó y por qué: el motivo se
// siembra en el contexto de auditoría y el interceptor lo pone en la fila
// (`lib/auditoria/interceptor.js`, dominio "Transferencia POS").

import { seedAuditoria } from "@/lib/auditoria/contexto";
import { depositoEmpezo } from "@/lib/pedidos/bloqueoDelPedido";

export const MOTIVO_DESCARTE_POR_ACEPTAR = Object.freeze({
  CANCELADO: "El pedido se canceló: lo que el chat había sumado ya no se puede aceptar.",
  ENVIADO: "El pedido se envió: lo que el chat había sumado ya no se puede aceptar.",
  EMPEZADO: "El depósito empezó a preparar el pedido: lo que el chat había sumado ya no se puede aceptar.",
});

/** La acción de la Bitácora cuando la fila es solo este descarte. */
export const ACCION_DESCARTE_POR_ACEPTAR = "pos_transferencia.descartar_por_aceptar";

/**
 * Borra lo por aceptar de un pedido y deja el motivo para la Bitácora.
 *
 * @param {object} tx      transacción de Prisma ya abierta, con el pedido bloqueado
 * @param {number} posId
 * @param {string} motivo  uno de `MOTIVO_DESCARTE_POR_ACEPTAR`
 * @returns {Promise<number>} cuántas filas se descartaron
 */
export async function descartarLoPorAceptar(tx, posId, motivo) {
  const { count } = await tx.posTransferenciaPorAceptar.deleteMany({ where: { posTransferenciaId: Number(posId) } });
  if (count > 0) seedAuditoria({ motivoPorAceptar: motivo });
  return count;
}

/**
 * Si con lo que se acaba de escribir el depósito ya empezó el pedido, descarta
 * lo por aceptar. Se llama DESPUÉS de escribir la línea, con el mismo bloqueo.
 *
 * @param {object} tx
 * @param {{ id: number, estado: string }} fila  la fila del pedido, bloqueada
 */
export async function descartarSiElDepositoEmpezo(tx, fila) {
  if (!fila) return 0;
  if (!(await depositoEmpezo(tx, fila))) return 0;
  return descartarLoPorAceptar(tx, fila.id, MOTIVO_DESCARTE_POR_ACEPTAR.EMPEZADO);
}
