// lib/productos/tomarProductos.js
//
// TOMAR LAS FICHAS (Y SUS UBICACIONES) ANTES DE LEERLAS PARA ESCRIBIR.
//
// Quien lee un producto y después escribe lo que calculó con esa lectura tiene
// que tomar la fila primero: si no, un cambio que entra en el medio se pisa sin
// que nadie lo note (2026-12-27: recibir convertía con los sueltos viejos y
// aplicar una lista pisaba un costo recién cambiado).
//
// ── EL ORDEN, QUE ES LA MITAD DE LA PIEZA ──────────────────────────────────
//
// Siempre lo propio (el pedido, la cabecera de la lista), después las fichas por
// id, después las ubicaciones por id, y el stock al final. Es el de
// `anularRecepcion`, `cambiarSueltosPorUnidad` y la unificación: dos que toman
// lo mismo en otro orden se esperan en cruz y Postgres corta a uno.
//
// FOR NO KEY UPDATE y no FOR UPDATE: una venta tiene tomado el stock y pide KEY
// SHARE sobre la ficha por la clave foránea de su detalle. Con FOR UPDATE se
// esperaría con ella; así la venta pasa, y otra edición de la ficha espera.

const limpiar = (ids) => [...new Set((ids ?? []).filter((x) => Number.isInteger(x)))];

/** Toma las fichas, por id. Lo que se lea después en `tx` ya no cambia. */
export async function tomarFichas(tx, ids) {
  const lista = limpiar(ids);
  if (lista.length === 0) return;
  await tx.$queryRaw`SELECT "id" FROM "ProductoBase" WHERE "id" = ANY(${lista}::int[]) ORDER BY "id" FOR NO KEY UPDATE`;
}

/** Toma las fichas y después sus `ProductoLocal`, cada grupo por id. */
export async function tomarFichasYUbicaciones(tx, ids) {
  const lista = limpiar(ids);
  if (lista.length === 0) return;
  await tomarFichas(tx, lista);
  await tx.$queryRaw`SELECT "id" FROM "ProductoLocal" WHERE "baseId" = ANY(${lista}::int[]) ORDER BY "id" FOR NO KEY UPDATE`;
}
