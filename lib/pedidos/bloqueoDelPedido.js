// lib/pedidos/bloqueoDelPedido.js
//
// LOS BLOQUEOS DE UN PEDIDO AL DEPÓSITO, Y CUÁNDO EL DEPÓSITO YA LO EMPEZÓ.
//
// Un pedido (`PosTransferencia`) lo tocan dos lados: el local, que lo arma y le
// suma productos con `/api/pedidos/set-cantidad` —también después de enviarlo,
// hasta que el depósito lo empiece— y lo envía con
// `/api/pos-transferencias/solicitar` (AUD-58), y el depósito, que lo prepara
// (`/api/pos-transferencias/detalle/editar`, `detalle/agregar`, `agregarItem`)
// y lo despacha (`/api/pos-transferencias/enviar`). Para que no se pisen, todos
// toman los MISMOS dos bloqueos, en el mismo orden, adentro de su transacción:
//
// 1. El del PAR depósito→local (un bloqueo consultivo, con la clave del espacio
//    del par de `lib/bloqueos/claveDeBloqueo.js`): hace esperar a cualquier
//    otro escritor del mismo par hasta que éste termine. Va sobre el par y no
//    sobre la fila porque al armar un pedido nuevo todavía no hay fila: sin
//    esto, dos pedidos simultáneos abrían dos borradores (medido en 9e2f438).
//
// 2. La fila del pedido, `FOR UPDATE`, releída: lo que se decida se decide con
//    el estado de AHORA, no con el que se leyó antes de esperar.
//
// Las funciones reciben `tx`, el cliente de la transacción: un bloqueo `xact`
// tomado afuera de una transacción se suelta en el acto y no protege nada.

import { ESTADO_PEDIDO, sinCancelados } from "./estados.js";
import { ESPACIO_DE_BLOQUEO, tomarBloqueo } from "../bloqueos/claveDeBloqueo.js";
import { WHERE_LINEA_REVISADA } from "./revisionDeLinea.js";

/**
 * El bloqueo del par depósito→local. `origenId` es el depósito; `destinoId`, el
 * local. Su clave sale de `lib/bloqueos/claveDeBloqueo.js`, en el espacio del
 * par: antes era la forma de dos enteros con los ids pelados, que podía coincidir
 * con la de los códigos de barras o la del borrador de transferencia (AUD-59).
 */
export async function bloquearParDelPedido(tx, origenId, destinoId) {
  await tomarBloqueo(tx, ESPACIO_DE_BLOQUEO.PAR_DEL_PEDIDO, origenId, destinoId);
}

/** La fila del pedido, bloqueada y releída. `null` si no existe. */
export async function bloquearFilaDelPedido(tx, posId) {
  const [fila] = await tx.$queryRaw`SELECT id, estado FROM "PosTransferencia" WHERE id = ${Number(posId)} FOR UPDATE`;
  return fila ?? null;
}

/**
 * ¿El depósito ya empezó este pedido enviado?
 *
 * No hay un estado "tomado" ni "preparando" para un pedido Solicitado: el
 * depósito lo prepara escribiendo lo PREPARADO en las líneas —`detalle/editar`
 * y `detalle/agregar` escriben `preparado`, y `agregarItem` también— y después
 * lo despacha con `enviar`, que es el único cambio de estado (Solicitado →
 * Enviando → Enviado). Así que "lo empezó" es una de dos:
 *
 * · ya no está Solicitado (salió o está saliendo), o
 * · alguna línea está REVISADA (`lib/pedidos/revisionDeLinea.js`): tiene algo
 *   preparado, o el depósito la decidió —también en 0— desde la pantalla del
 *   celular (2026-10-22). Antes era solo `preparado > 0`, y un pedido donde el
 *   depósito ya había dicho "este no va" seguía abierto para el local.
 *
 * Lo que NO lo marca, y conviene saberlo: que el depósito QUITE una línea
 * (`detalle/quitar`) no deja rastro en lo preparado.
 *
 * @param {object} cliente `tx` o `prisma`.
 * @param {{ id: number, estado: string }} pos
 */
export async function depositoEmpezo(cliente, pos) {
  if (!pos) return false;
  if (pos.estado !== ESTADO_PEDIDO.SOLICITADO) return true;
  const preparadas = await cliente.posTransferenciaDetalle.count({
    where: { posTransferenciaId: Number(pos.id), ...WHERE_LINEA_REVISADA, pos: sinCancelados() },
  });
  return preparadas > 0;
}

/**
 * Lo que devuelven las rutas del depósito cuando, ya con el bloqueo puesto, la
 * fila está Cancelada: el local lo canceló entre la primera lectura de la ruta
 * —que filtra con `sinCancelados`— y el bloqueo. Sin esto, lo preparado se
 * escribía en un pedido cancelado.
 */
export const CANCELADO_EN_EL_MEDIO = Object.freeze({ canceladoEnElMedio: true });
export const MENSAJE_CANCELADO_EN_EL_MEDIO = "El local canceló este pedido. Actualizá la lista.";
