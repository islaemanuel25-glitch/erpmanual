// lib/pedidos/itemDelPedido.js
//
// UN RENGLÓN DE UN PEDIDO AL DEPÓSITO, COMO LO MANDAN LAS RUTAS DEL LOCAL.
//
// Salió de `app/api/pedidos/carrito/route.js` el 2026-10-22, donde estaba
// escrito dos veces —el borrador y el pedido enviado—, cuando el detalle de un
// pedido del historial (`app/api/pedidos/historial/[id]/route.js`) necesitó el
// mismo renglón para dibujar la misma tarjeta. Una sola copia: la tarjeta
// (`components/pedidos/TarjetaPedido.jsx`) lee estos nombres.
//
// Espera la línea con `producto: { ...ProductoLocal, base: ProductoBase }`.
// Si la base trae su `categoria` —el carrito y el detalle de un pedido la
// piden con `BASE_CON_CATEGORIA`, para la columna CATEGORÍA de la
// computadora—, va `categoriaNombre`, el mismo nombre que manda el catálogo;
// si no, `null`.

import { defaultModoEnvio, elDepositoCuentaPorKilo, esProductoFiambre } from "@/lib/conversiones/stock";

/**
 * Lo que hace falta para decir en qué se pide un producto por peso
 * (`preparacionDelPedido.js`), con los nombres que lee la línea: lo mandan las
 * rutas del local —catálogo, borrador, historial— y el PDF.
 */
export function camposDelPeso(base) {
  const esFiambre = esProductoFiambre(base);
  return {
    esFiambre,
    modoVentaDeposito: base?.modoVentaDeposito || "PESO",
    pesoReferenciaKg: esFiambre ? Number(base?.pesoReferenciaKg || 0) : null,
    seCargaEnKilos: elDepositoCuentaPorKilo(base),
  };
}

/** En qué se pide un producto: el bulto y el peso, como los lee la pantalla. */
export function comoSePide(base) {
  return {
    factorPack: Number(base?.factor_pack || 1),
    modoEnvio: base?.modo_envio || defaultModoEnvio(base?.unidad_medida),
    unidadMedida: base?.unidad_medida || "unidad",
    ...camposDelPeso(base),
  };
}

/** El `include` del producto de una línea: su base, con el nombre de su categoría. */
export const BASE_CON_CATEGORIA = Object.freeze({ base: { include: { categoria: { select: { nombre: true } } } } });

export function itemDelPedido(d) {
  const pl = d.producto;
  const base = pl?.base;
  return {
    detalleId: d.id,
    productoLocalId: d.productoId,
    baseId: pl?.baseId,
    nombre: pl?.nombre || base?.nombre || "",
    codigoBarra: base?.codigo_barra || null,
    sugerido: Number(d.sugerido || 0),
    preparado: Number(d.preparado || 0),
    unidadSugerida: d.unidadSugerida,
    ...comoSePide(base),
    imagenUrl: base?.imagen_url || null,
    categoriaNombre: base?.categoria?.nombre ?? null,
    // El nombre del producto que fue EN LUGAR de éste (2026-11-03), null si
    // fue lo pedido. Solo cuando la línea se leyó con su `reemplazo` —el
    // detalle de un pedido del historial—: el carrito no lo pide y su renglón
    // queda como siempre.
    ...(d.reemplazo !== undefined ? { reemplazoNombre: d.reemplazo ? d.reemplazo.nombre || d.reemplazo.base?.nombre || "" : null } : {}),
  };
}
