// EL SALDO DE PUNTOS DE UN CLIENTE, LEÍDO CON SU FILA TOMADA (AUD-60 / AUD-61).
//
// La regla (Emanuel, 2026-12-21): el saldo de puntos de un cliente NUNCA queda
// negativo, y una anulación de venta NUNCA se rechaza por culpa de los puntos.
//
// El saldo no es una columna: se deriva del libro (`ClientePuntoMovimiento`).
// Leerlo y después escribir un débito es un "leer y decidir" que, sin nada que
// lo serialice, se cruza con otro débito del mismo cliente: un canje y una
// anulación leían los dos 100, descontaban los dos 100, y el saldo quedaba en
// −100 (AUD-60). O la anulación leía el saldo al principio, el canje se lo
// gastaba mientras ella esperaba el stock, y al escribir lo releía y se
// rechazaba entera (AUD-61).
//
// La serialización es la fila del `Cliente`, con FOR UPDATE: todo lo que
// DESCUENTA puntos —el canje de la venta, el canje suelto, la anulación y la
// corrección— la toma antes de leer el saldo y la suelta al terminar su
// transacción. Así el segundo lee el saldo ya con el débito del primero.
//
// EL ORDEN (AUD-22b): la fila del cliente es el ÚLTIMO candado. La venta toma
// el candado del local y después el stock; la anulación la fila de la venta y
// después el stock; la corrección el stock. Las tres llegan al cliente con lo
// suyo ya tomado y no esperan nada después de él, así que no pueden trabarse
// en círculo entre sí. Lo que se haga con el cliente tomado tiene que ser corto
// y no pedir otro candado.

/** El saldo derivado del libro, sin tomar nada. Para validar antes de abrir la transacción. */
export async function saldoDePuntos(db, { clienteId, localId, grupoId }) {
  const agg = await db.clientePuntoMovimiento.groupBy({
    by: ["direccion"],
    where: { clienteId, localId, grupoId },
    _sum: { puntos: true },
  });
  let credito = 0;
  let debito = 0;
  for (const r of agg) {
    if (r.direccion === "CREDITO") credito = Number(r._sum.puntos || 0);
    if (r.direccion === "DEBITO") debito = Number(r._sum.puntos || 0);
  }
  return credito - debito;
}

/**
 * Toma las filas de varios clientes, en orden de id, sin leer nada: la
 * anulación las toma todas antes de releer su plan de puntos.
 */
export async function tomarClientes(tx, clienteIds) {
  const ids = [...new Set((clienteIds || []).map(Number).filter(Number.isFinite))].sort((a, b) => a - b);
  if (ids.length === 0) return;
  await tx.$queryRaw`SELECT id FROM "Cliente" WHERE id = ANY(${ids}) ORDER BY id FOR UPDATE`;
}

/**
 * Toma la fila del cliente y lee su saldo. Dentro de una transacción abierta:
 * la fila queda tomada hasta que esa transacción termine.
 */
export async function saldoDePuntosConElClienteTomado(tx, { clienteId, localId, grupoId }) {
  await tx.$queryRaw`SELECT id FROM "Cliente" WHERE id = ${clienteId} FOR UPDATE`;
  return saldoDePuntos(tx, { clienteId, localId, grupoId });
}
