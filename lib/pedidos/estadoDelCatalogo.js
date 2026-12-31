// lib/pedidos/estadoDelCatalogo.js
//
// QUÉ DICE LA LISTA DEL CATÁLOGO DE PEDIDOS CUANDO NO TIENE PRODUCTOS.
//
// "No se encontraron productos" solo se puede decir cuando la lectura de LO QUE
// ESTÁ ESCRITO Y ELEGIDO AHORA terminó y no trajo nada. Antes salía también al
// entrar y mientras se escribía, porque la pantalla espera 300 ms para pedir y
// en ese rato no estaba "cargando".
//
// Lo usan el celular (`app/modulos/pedidos/page.jsx`) y la computadora
// (`components/pedidos/PedidosEscritorio.jsx`).

/** Qué catálogo se está mirando. La página no entra: cambiarla no lo vacía. */
export const claveDelCatalogo = ({ busqueda, categoriaId, pageSize }) =>
  JSON.stringify([busqueda.trim(), String(categoriaId), pageSize]);

/**
 * @param {{ clave: string, ok: boolean }|null} leido  la última lectura terminada.
 * @param {string} clave       la de lo escrito y elegido ahora.
 * @param {boolean} leyendo    hay una lectura en viaje.
 * @param {number} cuantos     los productos en pantalla.
 */
export function estadoDelCatalogo({ leido, clave, leyendo, cuantos }) {
  return {
    // Con productos a la vista, los de antes se quedan hasta que salga el pedido.
    cargando: leyendo || (cuantos === 0 && leido?.clave !== clave),
    vacio: leido?.ok === false ? "No se pudieron cargar los productos. Probá de nuevo." : "No se encontraron productos.",
  };
}

/** El "Todas · N" del filtro. Sin el número todavía, "Todas". */
export const textoDeTodas = (totalCatalogo) => (totalCatalogo == null ? "Todas" : `Todas · ${totalCatalogo}`);
