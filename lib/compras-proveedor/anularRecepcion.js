// lib/compras-proveedor/anularRecepcion.js
//
// ANULAR UNA RECEPCIÓN DE MERCADERÍA YA CONFIRMADA (2026-12-07, última tanda
// del relevamiento de reversiones). Las reglas, sin Prisma ni red.
//
// ── QUÉ SE HACE ────────────────────────────────────────────────────────────
//
// No se borra nada. La recepción queda ANULADA con quién, cuándo y por qué
// (`recepcionAnuladaEn`, la única columna de la que sale el estado, como la
// venta anulada), y con ella:
//
//   · el STOCK: sale del depósito (o del local dueño) exactamente lo que la
//     recepción ingresó, fila por fila, leído del libro de stock (origen
//     COMPRA_PROVEEDOR con la referencia del pedido) y no recalculado: es el
//     movimiento que el trigger anotó. Puede quedar en negativo —la mercadería
//     ya se vendió o se transfirió— y no se frena: se avisa;
//   · los COSTOS: vuelven al valor de antes, el que guardó el libro de costos
//     para la transacción del cierre, ficha y ubicaciones, con la herencia
//     (`restauracionesDeTransacciones`). Un producto que alguien tocó después
//     no se toca y se dice;
//   · la DEUDA: la cuenta por pagar queda anulada. Con pagos vigentes no se
//     anula nada: primero se anula el pago (el mismo freno que anular compra);
//   · las FACTURAS del pedido pasan a Anulado, y sus divisiones de renglón se
//     deshacen con la función de deshacer de siempre;
//   · el PEDIDO pasa a ANULADO: es el estado terminal del ERP para una compra
//     que no cuenta (`ERROR_COMPRA_ANULADA`: "Una compra anulada no genera
//     deuda"). Volver a ENVIADO lo devolvería a "Recibir mercadería" con una
//     cuenta que ya existe y no se puede volver a crear.
//
// Lo que ya pasó con esa mercadería —ventas, transferencias, valorizaciones
// con el costo nuevo— queda como está: la vista previa lo lista.

/** Por qué una recepción no se anula. */
export const MOTIVO_NO_ANULAR_RECEPCION = Object.freeze({
  NO_RECIBIDA: "NO_RECIBIDA",
  YA_ANULADA: "YA_ANULADA",
  TIENE_PAGOS: "TIENE_PAGOS",
  SIN_LIBRO: "SIN_LIBRO_DE_STOCK",
});

/** El estado en que queda el pedido de una recepción anulada. */
export const ESTADO_PEDIDO_RECEPCION_ANULADA = "ANULADO";

export const TEXTO_NO_ANULAR_RECEPCION = Object.freeze({
  [MOTIVO_NO_ANULAR_RECEPCION.NO_RECIBIDA]: (estado) =>
    `El pedido está ${estado ?? "sin estado"}: solo se anula una recepción ya confirmada (Recibido). Si no se recibió, se anula el pedido.`,
  [MOTIVO_NO_ANULAR_RECEPCION.YA_ANULADA]: () => "Esta recepción ya está anulada.",
  // El texto que pidió Emanuel, con el número.
  [MOTIVO_NO_ANULAR_RECEPCION.TIENE_PAGOS]: (n) =>
    `La cuenta de esta compra tiene pagos: anulá primero el pago (${n === 1 ? "hay 1 vigente" : `hay ${n} vigentes`}). Mientras ${n === 1 ? "esté" : "estén"}, la recepción no se anula y no se cambia nada.`,
  [MOTIVO_NO_ANULAR_RECEPCION.SIN_LIBRO]: () =>
    "Esta recepción es anterior al libro de stock: no hay registro de lo que ingresó fila por fila, y descontarlo recalculando sería inventar. No se anula.",
});

export const ERROR_FALTA_MOTIVO_RECEPCION = "Falta el motivo: anular una recepción pide por qué.";

/** El salteo de un costo, dicho para esta operación. */
export const TEXTO_COSTO_SALTEADO = Object.freeze({
  CAMBIO_POSTERIOR: "Después de la recepción alguien volvió a cambiar el costo o el precio de este producto: no se toca, para no pisar ese cambio.",
  SIN_HISTORIA_PREVIA: "El libro de costos no tiene el costo de antes de la recepción: no se sabe a qué volver, no se toca.",
});

/**
 * ¿Se puede anular? El orden importa: lo que no es una recepción confirmada
 * se dice antes que los pagos.
 *
 * @param pedido  `{ estado, recepcionAnuladaEn }`
 * @param pagosVigentes  cuántos pagos sin anular tiene la cuenta
 * @param conLibro  si el libro de stock tiene lo que ingresó (o si no ingresó nada)
 * @returns `{ codigo, texto }` o null
 */
export function bloqueoDeLaAnulacion({ pedido, pagosVigentes = 0, conLibro = true }) {
  const M = MOTIVO_NO_ANULAR_RECEPCION;
  const T = TEXTO_NO_ANULAR_RECEPCION;
  if (pedido?.recepcionAnuladaEn) return { codigo: M.YA_ANULADA, texto: T[M.YA_ANULADA]() };
  if (pedido?.estado !== "RECIBIDO") return { codigo: M.NO_RECIBIDA, texto: T[M.NO_RECIBIDA](pedido?.estado) };
  const n = Number(pagosVigentes) || 0;
  if (n > 0) return { codigo: M.TIENE_PAGOS, texto: T[M.TIENE_PAGOS](n) };
  if (!conLibro) return { codigo: M.SIN_LIBRO, texto: T[M.SIN_LIBRO]() };
  return null;
}

/** El motivo, recortado, o null si falta. */
export function motivoDeLaAnulacion(m) {
  const t = typeof m === "string" ? m.trim() : "";
  return t ? t.slice(0, 300) : null;
}

/**
 * Lo que entró, por fila de stock, del libro: la suma de lo que movió cada
 * movimiento de la recepción (posterior menos anterior; una fila nueva parte
 * de cero).
 *
 * @param movimientos `[{ stockLocalId, localId, productoLocalId, cantidadAnterior, cantidadPosterior }]`
 * @returns `[{ stockLocalId, localId, productoLocalId, ingreso }]`, sin las que no movieron
 */
export function ingresosDelLibro(movimientos = []) {
  const por = new Map();
  for (const m of movimientos) {
    const delta = Number(m.cantidadPosterior ?? 0) - Number(m.cantidadAnterior ?? 0);
    const previo = por.get(m.stockLocalId) ?? { stockLocalId: m.stockLocalId, localId: m.localId, productoLocalId: m.productoLocalId, ingreso: 0 };
    previo.ingreso = Math.round((previo.ingreso + delta) * 1000) / 1000;
    por.set(m.stockLocalId, previo);
  }
  return [...por.values()].filter((x) => x.ingreso !== 0).sort((a, b) => a.stockLocalId - b.stockLocalId);
}

/**
 * La huella del plan: si algo de esto cambia entre la vista previa y la
 * confirmación, no se aplica. El stock actual de cada fila, lo que sale, cada
 * costo que vuelve (con lo que hay ahora), cada salteado con el cambio que lo
 * frena, la cuenta y sus pagos, las facturas y las divisiones.
 */
export function huellaDeLaAnulacionDeRecepcion(plan) {
  return {
    pedido: [plan.pedido?.id ?? null, plan.pedido?.estado ?? null, plan.pedido?.recepcionAnuladaEn ?? null],
    bloqueo: plan.bloqueo?.codigo ?? null,
    stock: (plan.stock ?? []).map((s) => [s.stockLocalId, s.actual, s.sale]),
    costos: (plan.costos?.items ?? []).map((i) => [
      i.productoId,
      i.base.ahora,
      i.base.vuelveA,
      i.ubicaciones.map((u) => [u.productoLocalId, u.ahora, u.vuelveA]),
    ]),
    salteados: (plan.costos?.salteados ?? []).map((s) => [s.productoId, s.motivo, s.posterior?.version ?? null]),
    cuenta: plan.deuda ? [plan.deuda.cuentaId, plan.deuda.total, plan.deuda.pagosVigentes, plan.deuda.anulada] : null,
    facturas: (plan.facturas ?? []).map((f) => [f.id, f.estado]),
    divisiones: (plan.divisiones ?? []).map((d) => [d.comprobanteId, d.lineaId, d.partes]),
  };
}
