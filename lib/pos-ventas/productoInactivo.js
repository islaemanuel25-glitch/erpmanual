// lib/pos-ventas/productoInactivo.js
//
// UN PRODUCTO INACTIVO NO SE VENDE EN NINGÚN LADO.
//
// Inactivo es cualquiera de los dos: la ficha (`ProductoBase.activo`, la que
// apaga una unificación) o su fila de esta ubicación (`ProductoLocal.activo`).
// El buscador del POS y el escáner ya los dejaban afuera
// (`busquedaComoLaCaja.js`, `busquedaCodigoBarra.js`), pero el servidor los
// vendía igual si llegaban de una pantalla vieja, de una venta en espera armada
// antes o en carrera con una unificación: así quedó un duplicado ya unificado
// con −2. Este es el texto y el error de ese rechazo, en un solo lugar.

/** ¿La fila de la ubicación (con su ficha en `base`) está inactiva? */
export const estaInactivo = (productoLocal) => productoLocal?.activo !== true || productoLocal?.base?.activo !== true;

/** El mensaje del rechazo, para la caja y para el chat. */
export function mensajeProductoInactivo({ productoBaseId, nombre = null }) {
  return `El producto #${productoBaseId} está inactivo${nombre ? ` («${nombre}»)` : ""}: no se vende.`;
}

/** El error tipado que corta la venta. La ruta lo traduce a 409 con su código. */
export function errProductoInactivo({ productoBaseId, nombre = null }) {
  const e = new Error(mensajeProductoInactivo({ productoBaseId, nombre }));
  e.esProductoInactivo = true;
  e.status = 409;
  e.productoBaseId = productoBaseId;
  return e;
}
