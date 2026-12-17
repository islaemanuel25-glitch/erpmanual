// lib/mcp/detalleDeVentaDelChat.js
//
// LOS RENGLONES DE UNA VENTA, DE A PÁGINAS, PARA `consultar_ventas` CON ventaId.
//
// Puro: recibe lo que devolvió `GET /api/reportes-ventas/detalle/[id]` y lo
// devuelve con `venta.detalles` cortado en la página pedida.
//
// ── POR QUÉ ─────────────────────────────────────────────────────────────────
//
// El armazón del chat recorta toda lista a 50 elementos (`MAX_ELEMENTOS` de
// `resultado.js`) y avisa cuántos quedaron afuera, pero el detalle de una venta
// no tenía con qué pedir el resto: una venta interna del depósito de 120
// renglones mostraba 50 y el renglón 73 no se podía ver. Al investigar la venta
// 105262 (2026-12-17) el renglón del Aceite estaba afuera del recorte.
//
// ── LO QUE NO CAMBIA ────────────────────────────────────────────────────────
//
// Sin `pagina`, `tamanioPagina` ni `productoId`, la respuesta es la de siempre,
// tal cual la da la ruta (y el armazón la recorta como antes). Con alguno de
// los tres, `venta.detalles` trae solo esa página y `venta.paginaDelDetalle`
// dice cuántos renglones hay en total, con el filtro y sin él.

import { MAX_ELEMENTOS } from "./resultado.js";

/** Renglones por página del detalle: el tope es el del armazón, así una página llega entera. */
export const RENGLONES_POR_PAGINA_MAXIMO = MAX_ELEMENTOS;
export const RENGLONES_POR_PAGINA_POR_DEFECTO = MAX_ELEMENTOS;

/** ¿La llamada pidió paginar el detalle? Si no, la respuesta queda como siempre. */
export function pideDetallePaginado({ pagina, tamanioPagina, productoId } = {}) {
  return pagina != null || tamanioPagina != null || productoId != null;
}

/**
 * La respuesta del detalle con `venta.detalles` en la página pedida.
 *
 * `productoId` es el id de la ficha (`productoBaseId`), el mismo que usan
 * ver_producto y buscar_productos. Una página fuera de rango vuelve vacía con
 * los totales, como en los demás listados del chat.
 */
export function detalleDeVentaPaginado(datos, { pagina = null, tamanioPagina = null, productoId = null } = {}) {
  const venta = datos?.venta;
  if (!venta || !Array.isArray(venta.detalles)) return datos;
  const tam = Math.min(RENGLONES_POR_PAGINA_MAXIMO, Math.max(1, Number(tamanioPagina) || RENGLONES_POR_PAGINA_POR_DEFECTO));
  const pag = Math.max(1, Number(pagina) || 1);
  const filtrados = productoId == null ? venta.detalles : venta.detalles.filter((d) => Number(d.productoBaseId) === Number(productoId));
  const totalPaginas = Math.max(1, Math.ceil(filtrados.length / tam));
  return {
    ...datos,
    venta: {
      ...venta,
      detalles: filtrados.slice((pag - 1) * tam, pag * tam),
      paginaDelDetalle: {
        pagina: pag,
        tamanioPagina: tam,
        totalPaginas,
        totalRenglones: filtrados.length,
        totalRenglonesDeLaVenta: venta.detalles.length,
        productoId: productoId == null ? null : Number(productoId),
      },
    },
  };
}
