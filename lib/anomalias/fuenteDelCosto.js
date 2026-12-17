// DE DÓNDE SALE EL COSTO CORRECTO DE UN RENGLÓN REPARADO (INC-0016).
//
// Aparte y sin imports a propósito: lo leen la selección
// (`costoDivididoPorElPack.js`, que arrastra a Prisma) y el armado del SQL de
// la reparación (`scripts/correcciones/reparacionCostoDividido.mjs`, que es
// puro y lo importa también la reversión). Definido una vez.

/** Se guarda tal cual en "ReparacionCostoVenta"."fuenteDelCosto". */
export const FUENTE_DEL_COSTO = Object.freeze({
  LIBRO: "libro del día",
  VENTA_AL_COSTO: "precio de la venta al costo",
});

/** El `tipoPrecioAplicado` de una venta al costo (lista a costo con margen 0). */
export const VENTA_AL_COSTO = "COSTO_PURO";
