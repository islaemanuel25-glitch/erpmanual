// lib/pos-ventas/cajeroDeVenta.js
//
// QUIÉN ES EL CAJERO DE UNA VENTA DEL HISTORIAL DEL DÍA.
//
// El operador del PIN si la venta lo tiene; si no, la cuenta que la hizo. Con
// la cuenta compartida del mostrador, mirar solo la cuenta mostraba a todos los
// cajeros con el mismo nombre. Lo usan el renglón, el detalle y el selector.
//
// El ticket no pasa por acá: sigue diciendo la cuenta (`ticketDeVenta`).
//
// Puro.

/**
 * @param {object} venta un item de `historial-dia`
 * @returns {{ filtro: "operadorId"|"vendedorId", id: number, nombre: string } | null}
 *   `filtro` es el parámetro con que la ruta trae las ventas de ese cajero.
 */
export function cajeroDeVenta(venta) {
  const { operador, vendedor } = venta;
  if (operador) return { filtro: "operadorId", id: operador.id, nombre: operador.nombre };
  if (vendedor) return { filtro: "vendedorId", id: vendedor.id, nombre: vendedor.nombre || vendedor.email || `#${vendedor.id}` };
  return null;
}

/** Los cajeros de una lista de ventas, sin repetir: los operadores y después las cuentas. */
export function cajerosDeVentas(ventas) {
  const porClave = new Map();
  for (const venta of ventas) {
    const cajero = cajeroDeVenta(venta);
    if (cajero) porClave.set(`${cajero.filtro}:${cajero.id}`, cajero);
  }
  const todos = Array.from(porClave, ([clave, cajero]) => ({ clave, ...cajero }));
  return [
    ...todos.filter((c) => c.filtro === "operadorId"),
    ...todos.filter((c) => c.filtro === "vendedorId"),
  ];
}
