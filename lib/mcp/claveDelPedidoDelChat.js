// lib/mcp/claveDelPedidoDelChat.js
//
// LA CLAVE DEL INTENTO CUANDO EL PEDIDO A PROVEEDOR LO CREA EL CHAT (AUD-57).
//
// `crear_pedido_proveedor` y `preparar_recepcion_factura` son de un solo paso
// —no tienen confirmacionId del que sacar la clave, como los gastos—. Lo que
// se repite en un reintento del chat (la respuesta se perdió, el modelo vuelve
// a llamar) es quién llama y con qué argumentos: de eso sale la clave.
//
// Va con un tramo de tiempo para que pedir lo mismo mañana sea otro pedido, y
// se mira también el tramo anterior: un reintento que cae justo del otro lado
// del borde tiene que encontrar el pedido igual. Por eso devuelve dos.

import { hashear } from "@/lib/mcp/oauth";
import { jsonEstable } from "@/lib/mcp/confirmaciones";

/** Cuánto dura un tramo. Un reintento cae siempre en este tramo o el anterior. */
export const TRAMO_DE_LA_CLAVE_MS = 10 * 60 * 1000;

/**
 * Las claves de este intento: la del tramo de ahora, que es con la que se
 * crea, y la del anterior, que solo se busca.
 */
export function clavesDelPedidoDelChat({ usuarioId, clienteId = null, herramienta, argumentos, ahora = Date.now() }) {
  const huella = hashear(jsonEstable({ usuarioId, clienteId, herramienta, argumentos })).slice(0, 40);
  const tramo = Math.floor(Number(ahora) / TRAMO_DE_LA_CLAVE_MS);
  return {
    actual: `mcp-pedido-${huella}-${tramo}`,
    anterior: `mcp-pedido-${huella}-${tramo - 1}`,
  };
}

/**
 * El pedido que ya creó este mismo intento en el tramo anterior, o null. La
 * clave lleva la huella de quién y con qué, así que encontrarla es encontrar
 * el mismo pedido.
 */
export async function pedidoDelTramoAnterior(db, { clave, usuarioId }) {
  if (!db?.pedidoProveedor || usuarioId == null) return null;
  return db.pedidoProveedor.findFirst({
    where: { idempotencyKey: clave, creadoPorId: usuarioId },
  });
}
