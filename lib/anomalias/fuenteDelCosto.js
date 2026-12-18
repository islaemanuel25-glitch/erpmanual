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
  // INC-0017: el precio del renglón, que es del bulto, llevado a la unidad de
  // su cantidad con el factor de la fecha de la venta.
  PRECIO_DEL_RENGLON: "precio del renglón llevado a la unidad",
});

/** Qué defecto tiene el renglón: cada uno con su firma propia. */
export const FIRMA = Object.freeze({
  // INC-0016: el costo de un renglón en unidades, dividido otra vez por el pack.
  DOBLE_DIVISION: "doble división",
  // INC-0017: la cantidad en unidades con el precio y el costo del bulto.
  CANTIDAD_EN_UNIDADES: "cantidad en unidades con costo por bulto",
});

/** El `tipoPrecioAplicado` de una venta al costo (lista a costo con margen 0). */
export const VENTA_AL_COSTO = "COSTO_PURO";
