// lib/pos-ventas/clienteDeLaCorreccion.js
//
// ¿ESTE CLIENTE PUEDE QUEDAR EN UNA VENTA QUE SE CORRIGE? Una sola respuesta
// para la corrección simple, la revisión y la corrección completa (2026-12-27).
//
// La completa tomaba el cliente del cuerpo sin mirarlo y la simple solo miraba
// el grupo: en una venta fiada, la deuda podía pasar a la cuenta de un cliente
// de otro local.

import { alcanceDeClientesDelPos } from "@/lib/clientes/clienteDelPos";

export const COD_CLIENTE_INVALIDO = "cliente_invalido";
export const MSG_CLIENTE_DE_OTRO_LOCAL = "Ese cliente no es un cliente activo del local de la venta.";
export const MSG_CLIENTE_ES_UN_LOCAL =
  "Ese cliente representa a un local propio y no a un cliente de ese local: no puede quedar en una venta que se corrige.";

const rechazo = (error) => ({ ok: false, status: 400, code: COD_CLIENTE_INVALIDO, error });

/**
 * Se puede: dejar el que la venta ya tenía (aunque hoy esté inactivo), quitarlo,
 * o poner uno de los que el POS de ese local ofrece. No uno que represente a un
 * local propio: la venta se volvería interna sin tener su transferencia.
 *
 * @param {object} db prisma, o la transacción de la corrección.
 * @returns {Promise<{ok:true, cliente:{id:number,nombre:string}|null} | {ok:false, status:number, code:string, error:string}>}
 *   `cliente` viene solo cuando se cambió por otro.
 */
export async function clienteDeLaCorreccion(db, { clienteId, clienteDeLaVenta, localId, grupoId }) {
  if (clienteId == null || clienteId === (clienteDeLaVenta ?? null)) return { ok: true, cliente: null };
  if (!Number.isInteger(clienteId) || clienteId <= 0 || !grupoId || !localId) return rechazo(MSG_CLIENTE_DE_OTRO_LOCAL);
  const cliente = await db.cliente.findFirst({
    where: { id: clienteId, ...alcanceDeClientesDelPos({ grupoId, localId }) },
    select: { id: true, nombre: true, localVinculadoId: true },
  });
  if (!cliente) return rechazo(MSG_CLIENTE_DE_OTRO_LOCAL);
  if (cliente.localVinculadoId != null) return rechazo(MSG_CLIENTE_ES_UN_LOCAL);
  return { ok: true, cliente: { id: cliente.id, nombre: cliente.nombre } };
}
