// lib/proveedores/listas/tomarLista.js
//
// TOMAR UNA LISTA ANTES DE ESCRIBIRLA (2026-12-27).
//
// Aplicar, deshacer y cancelar leían el estado de la lista sin tomarla: dos a la
// vez pasaban los dos el chequeo. Con la cabecera tomada, el segundo espera y
// lee el estado que dejó el primero.
//
// ES LO PRIMERO DE LA TRANSACCIÓN, también en las que solo tocan un renglón
// (confirmar, vincular, terminar): esas escriben el renglón y después los
// contadores de la cabecera. Si tomaran la cabecera al final, tendrían el
// renglón que aplicar espera mientras esperan la cabecera que aplicar tiene.

/**
 * @returns {Promise<string|null>} el estado de ahora; null si la lista no existe
 */
export async function tomarLista(tx, importacionId) {
  const [fila] = await tx.$queryRaw`SELECT "estado"::text AS "estado" FROM "ImportacionListaProveedor" WHERE "id" = ${importacionId} FOR UPDATE`;
  return fila?.estado ?? null;
}
