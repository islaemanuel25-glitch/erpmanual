// lib/productos/presentacion/cambioDePresentacion.js
//
// CAMBIAR LA PRESENTACIÓN DE UN PRODUCTO EXISTENTE: EL FACTOR DEL PACK Y LA
// UNIDAD DE MEDIDA (2026-12-08). Puro: recibe la foto que arma
// `cambioDePresentacionServer.js` y decide qué se escribe. Lo usan
// `cambiar_presentacion` y `deshacer_cambio_presentacion` del MCP.
//
// ── LO QUE MANDA TODO EL DISEÑO: CÓMO GUARDA HOY EL ERP ────────────────────
//
// · `StockLocal.cantidad` cuenta UNIDADES (sueltos, si el producto los tiene)
//   en TODA ubicación y con cualquier `modo_stock`: la recepción suma unidades
//   y los bultos que se ven salen de dividir (`fromUnidades`). Por eso cambiar
//   el factor NO cambia el stock: cambia cuántos bultos se leen de él.
// · `precio_costo` y `precio_venta` (de la ficha y de cada ubicación) están POR
//   BULTO cuando la unidad es pack o cajón con factor > 1 (`factorDeUnidad`), y
//   el unitario se deriva dividiendo. Cambiar el factor sin tocarlos cambia el
//   costo y el precio por unidad: por eso este cambio los reescribe.
//
// ── LOS DOS MOTIVOS ────────────────────────────────────────────────────────
//
// · cambio_proveedor: la mercadería que hay es real. Las unidades de stock no
//   cambian en ninguna ubicación (no se escribe stock).
// · correccion: el factor estaba mal cargado. La operación elige qué era
//   verdad: las unidades (no se escribe stock) o los bultos (cada ubicación
//   conserva sus bultos enteros y sus sueltas; las unidades se ajustan). Sin
//   elegir, no se puede aplicar.
//
// En los dos el costo conserva por defecto el valor POR UNIDAD (el del bulto
// pasa a ser unidad × factor nuevo); `conservarCosto: "bulto"` hace lo
// contrario. En los locales el precio de venta POR UNIDAD no cambia; en el
// depósito el precio sigue la regla del producto (`ventaSegunRegla`, la misma
// del editor) cuando su costo cambió, y si no tiene regla queda el precio fijo.
// Lo heredado sigue heredado mientras el unitario que se ve no cambie.

import { createHash } from "node:crypto";

import { fromUnidades, unidadesDeStockPorEscalon } from "../../conversiones/stock.js";
import { REGLA_RECARGO, factorDeUnidad } from "../../precios/recargoFijoUnidad.js";
import { ventaSegunRegla } from "../../precios/ventaSegunRegla.js";
import { precioDeLaUbicacion } from "../../precios/precioDeLaUbicacion.js";
import { esProductoDeDeposito, puedeEditarBaseProducto } from "../propiedadCosto.js";
import { estable } from "../../proveedores/identidad/correccionDeCodigos.js";

export const MOTIVO_PRESENTACION = Object.freeze({ CAMBIO_PROVEEDOR: "cambio_proveedor", CORRECCION: "correccion" });
export const CONSERVAR_COSTO = Object.freeze({ UNIDAD: "unidad", BULTO: "bulto" });
export const CONSERVAR_STOCK = Object.freeze({ UNIDADES: "unidades", BULTOS: "bultos" });

/** Las unidades que admiten un factor. El kilo no tiene pack. */
export const UNIDADES_CON_FACTOR = Object.freeze(["unidad", "pack", "cajon"]);
export const FACTOR_MINIMO = 2;
export const FACTOR_MAXIMO = 10000;

export const RESULTADO = Object.freeze({ CAMBIA: "CAMBIA", BLOQUEADA: "BLOQUEADA", SIN_CAMBIO: "SIN_CAMBIO" });

/** Diferencia por unidad que todavía cuenta como "el mismo precio": medio centavo de redondeo. */
const TOLERANCIA_UNITARIO = 0.01;

const r2 = (x) => Math.round((Number(x) + Number.EPSILON) * 100) / 100;
const r3 = (x) => Math.round((Number(x) + Number.EPSILON) * 1000) / 1000;
const num = (v) => (v === null || v === undefined || v === "" ? null : Number(v));
/** ¿Es un valor propio de verdad? Nulo y cero son "hereda" (`precioDeLaUbicacion`). */
const propio = (v) => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v)) && Number(v) !== 0;
const igual = (a, b) => (a == null && b == null) || (a != null && b != null && Math.abs(Number(a) - Number(b)) < 0.0005);

export const TEXTO_PRESENTACION = Object.freeze({
  NO_EXISTE: (id) => `El producto #${id} no existe en tu empresa.`,
  REPETIDO: "El producto está dos veces en la llamada: mandá un solo cambio por producto.",
  COMBO: "Es un combo: no tiene presentación propia ni stock.",
  KILO: "Se vende por kilo: el kilo no tiene factor de pack. Para cambiar la unidad de medida a o desde kilo, usá editar_producto.",
  UNIDAD: `La unidad de medida tiene que ser una de ${UNIDADES_CON_FACTOR.join(", ")}.`,
  FACTOR: `El factor tiene que ser un número entero entre ${FACTOR_MINIMO} y ${FACTOR_MAXIMO}. Para que deje de tener pack, usá editar_producto.`,
  MOTIVO: 'Falta el motivo: "cambio_proveedor" (el proveedor cambió la presentación) o "correccion" (el factor estaba mal cargado).',
  CONSERVAR_COSTO: 'conservarCosto tiene que ser "unidad" o "bulto".',
  SIN_ELEGIR_STOCK:
    'Es una corrección: decí qué era verdad del stock, conservarStock "unidades" o "bultos". La previsualización muestra, por ubicación, cómo queda cada una.',
  CONSERVAR_STOCK: 'conservarStock tiene que ser "unidades" o "bultos".',
  NO_ES_DUENO: "La ficha de este producto la administra otra ubicación: el cambio de presentación lo hace quien la administra (el depósito, o el local que lo creó).",
  NADA: "Ya tiene esa presentación: no hay nada que cambiar.",
  TRANSITO:
    "Conservar los bultos reescribe el stock, y hay mercadería en tránsito o un Control de stock abierto en una ubicación del producto: recibila, cancelala o cerrá el control primero, o conservá las unidades.",
});

/** La presentación que pide la operación: la unidad nueva (o la de hoy) y el factor. */
function presentacionPedida(op, base) {
  return { unidad: op.unidadMedida ?? base.unidad_medida, factor: Number(op.factorPack) };
}

/** Por qué no se puede, o null. */
function motivoDeBloqueo(op, prod, { operandoEnLocalId, depositoLocalId, repetido }) {
  if (!prod) return TEXTO_PRESENTACION.NO_EXISTE(op.productoId);
  if (repetido) return TEXTO_PRESENTACION.REPETIDO;
  const { base } = prod;
  if (base.es_combo) return TEXTO_PRESENTACION.COMBO;
  const nueva = presentacionPedida(op, base);
  if (base.unidad_medida === "kg" || nueva.unidad === "kg") return TEXTO_PRESENTACION.KILO;
  if (!UNIDADES_CON_FACTOR.includes(nueva.unidad)) return TEXTO_PRESENTACION.UNIDAD;
  if (!Number.isInteger(nueva.factor) || nueva.factor < FACTOR_MINIMO || nueva.factor > FACTOR_MAXIMO) return TEXTO_PRESENTACION.FACTOR;
  if (!Object.values(MOTIVO_PRESENTACION).includes(op.motivo)) return TEXTO_PRESENTACION.MOTIVO;
  if (op.conservarCosto != null && !Object.values(CONSERVAR_COSTO).includes(op.conservarCosto)) return TEXTO_PRESENTACION.CONSERVAR_COSTO;
  if (op.conservarStock != null && !Object.values(CONSERVAR_STOCK).includes(op.conservarStock)) return TEXTO_PRESENTACION.CONSERVAR_STOCK;
  if (!puedeEditarBaseProducto(operandoEnLocalId, base.creadoEnLocalId, depositoLocalId)) return TEXTO_PRESENTACION.NO_ES_DUENO;
  if (nueva.unidad === base.unidad_medida && nueva.factor === Number(base.factor_pack ?? 0)) return TEXTO_PRESENTACION.NADA;
  return null;
}

/** El stock de una ubicación partido en bultos, unidades y sueltos con un factor. */
export function stockEnBultos(cantidad, { factor, sueltos }) {
  const p = fromUnidades({ unidades: Number(cantidad ?? 0), factorPack: factor, sueltosPorUnidad: sueltos });
  return { unidades: r3(cantidad ?? 0), bultos: p.bultos, sueltas: p.sueltas, ...(p.sueltos !== undefined ? { sueltos: p.sueltos } : {}) };
}

/**
 * LO QUE QUEDA DEL STOCK DE UNA UBICACIÓN CONSERVANDO LOS BULTOS: los bultos
 * enteros de hoy pasan a valer el factor nuevo; las sueltas siguen iguales.
 * Con stock negativo, los bultos vienen con el mismo signo (`fromUnidades`).
 */
export function cantidadConservandoBultos(cantidad, { factorViejo, factorNuevo, sueltos }) {
  const viejo = unidadesDeStockPorEscalon({ factor_pack: factorViejo, sueltos_por_unidad: sueltos }).bulto;
  const nuevo = unidadesDeStockPorEscalon({ factor_pack: factorNuevo, sueltos_por_unidad: sueltos }).bulto;
  const { bultos } = fromUnidades({ unidades: Number(cantidad ?? 0), factorPack: factorViejo, sueltosPorUnidad: sueltos });
  return r3(Number(cantidad ?? 0) + bultos * (nuevo - viejo));
}

/** Un monto por unidad y por bulto, con el divisor de la unidad de venta y el del bulto de stock. */
function porUnidadYBulto(monto, { unidad, factor }) {
  if (monto == null) return { unidad: null, bulto: null };
  const fv = factorDeUnidad(unidad, factor);
  const porUnidad = Number(monto) / fv;
  const fb = Number(factor) > 1 ? Number(factor) : 1;
  return { unidad: r2(porUnidad), bulto: r2(porUnidad * fb) };
}

/**
 * COSTOS Y PRECIOS NUEVOS DE UN PRODUCTO. `r` es el cociente de los factores
 * de la unidad de venta: lo que se multiplica un monto por bulto para que su
 * valor por unidad quede igual.
 */
export function montosNuevos({ base, ubicaciones, nueva, conservarCosto, depositoLocalId }) {
  const fpViejo = factorDeUnidad(base.unidad_medida, base.factor_pack);
  const fpNuevo = factorDeUnidad(nueva.unidad, nueva.factor);
  const r = fpNuevo / fpViejo;
  const escalar = (v) => (propio(v) ? r2(Number(v) * r) : num(v));
  const porUnidad = conservarCosto !== CONSERVAR_COSTO.BULTO;
  const redondeo100 = !!base.redondeo_100;

  const costoBase = porUnidad ? escalar(base.precio_costo) : num(base.precio_costo);
  const deDeposito = esProductoDeDeposito(base.creadoEnLocalId, depositoLocalId);
  let ventaBase = num(base.precio_venta);
  if (deDeposito) {
    // La ficha del depósito sigue la regla del producto cuando su costo cambió.
    if (!igual(costoBase, base.precio_costo)) {
      const v = ventaSegunRegla({ costo: costoBase, margenBase: num(base.margen), unidadMedida: nueva.unidad, factorPack: nueva.factor, redondeo100 });
      if (v.aplica) ventaBase = r2(v.precioVenta);
    }
  } else {
    // La ficha de un local: vende por unidad, el unitario no cambia.
    ventaBase = escalar(base.precio_venta);
  }

  const avisos = [];
  const locales = [];
  for (const u of ubicaciones) {
    if (!u.pl) continue;
    const pl = u.pl;
    const costo = porUnidad ? escalar(pl.precio_costo) : num(pl.precio_costo);
    let venta = num(pl.precio_venta);
    if (u.esDeposito) {
      if (propio(pl.precio_venta)) {
        const costoAntes = precioDeLaUbicacion(num(base.precio_costo), num(pl.precio_costo));
        const costoDespues = precioDeLaUbicacion(costoBase, costo);
        const recalcula = !igual(costoAntes, costoDespues) || (pl.reglaPrecio === REGLA_RECARGO && fpNuevo !== fpViejo);
        if (recalcula) {
          const v = ventaSegunRegla({
            costo: costoDespues,
            reglaPrecio: pl.reglaPrecio,
            recargoFijoUnidad: num(pl.recargoFijoUnidad),
            margenLocal: num(pl.margen),
            margenBase: num(base.margen),
            unidadMedida: nueva.unidad,
            factorPack: nueva.factor,
            redondeo100,
          });
          if (v.aplica) venta = r2(v.precioVenta);
        }
      }
    } else if (propio(pl.precio_venta)) {
      venta = escalar(pl.precio_venta);
    } else {
      // Hereda: sigue heredando si el unitario de la ficha nueva es el que veía.
      const vistoAntes = num(base.precio_venta);
      if (vistoAntes != null && ventaBase != null) {
        const antesU = vistoAntes / fpViejo;
        const despuesU = ventaBase / fpNuevo;
        if (Math.abs(antesU - despuesU) > TOLERANCIA_UNITARIO) {
          venta = escalar(vistoAntes);
          avisos.push(
            `${u.local}: heredaba el precio de la ficha y deja de heredarlo, porque el precio nuevo de la ficha cambiaría su precio por unidad; queda con precio propio ${venta} para que el unitario siga igual.`
          );
        }
      }
    }
    locales.push({ id: pl.id, localId: u.localId, costo, venta });
  }
  return { r, costoBase, ventaBase, locales, avisos };
}

/** Lo que se ve de un documento abierto, con qué pasa con él. */
function avisosDeDocumentos(docs, { viejo, nuevo }) {
  const avisos = [];
  const lista = (xs, f) => xs.map(f).join(", ");
  const t = docs.transferencias ?? [];
  const congeladas = t.filter((x) => x.congelada);
  const sueltas = t.filter((x) => !x.congelada);
  // La línea de una transferencia mueve UNIDADES y guarda la presentación con
  // que se valorizó (`valorizacion*`); la del envío (`presentacionEnvio`) solo
  // la guardan las líneas nuevas.
  if (congeladas.length) {
    avisos.push(
      `Transferencias enviadas sin recibir que guardaron la presentación del envío y la de su valorización: siguen con la vieja (x${viejo}); el stock que mueven está en unidades y no cambia: ${lista(congeladas, (x) => `#${x.id} ${x.origen} → ${x.destino}`)}.`
    );
  }
  if (sueltas.length) {
    avisos.push(
      `Transferencias enviadas sin recibir cuya línea NO guardó la presentación del envío: el stock que mueven está en unidades y su valorización quedó guardada, pero los bultos que muestran se van a leer con el factor nuevo (x${nuevo}): ${lista(sueltas, (x) => `#${x.id} ${x.origen} → ${x.destino}`)}.`
    );
  }
  if (docs.pedidosDeposito?.length) {
    avisos.push(
      `Pedidos al depósito abiertos: lo sugerido o preparado en bultos no guarda el factor, así que se va a convertir con el nuevo (x${nuevo} en vez de x${viejo}): ${lista(docs.pedidosDeposito, (x) => `#${x.id} (${x.estado}, ${x.local})`)}.`
    );
  }
  if (docs.pedidosProveedor?.length) {
    avisos.push(
      `Pedidos a proveedor abiertos: la cantidad está en bultos y el costo de la línea por bulto, sin el factor; al recibir, cada bulto entra como x${nuevo} unidades y el costo de la línea queda el que se cargó: ${lista(docs.pedidosProveedor, (x) => `#${x.id} (${x.estado})`)}.`
    );
  }
  if (docs.recepciones?.length) {
    avisos.push(
      `Recepciones preparadas sin confirmar: la línea no guarda el factor, al confirmarla se convierte con el nuevo (x${nuevo}): ${lista(docs.recepciones, (x) => `comprobante #${x.id} (pedido #${x.pedidoId})`)}.`
    );
  }
  if (docs.ventasEnEspera?.length) {
    avisos.push(
      `Ventas en espera con este producto: guardan la cantidad y no el precio, que se toma al cobrar; se cobran con el precio nuevo: ${lista(docs.ventasEnEspera, (x) => `#${x.id} (${x.local})`)}.`
    );
  }
  if (docs.controlesAbiertos?.length) {
    avisos.push(`Controles de stock abiertos en: ${lista(docs.controlesAbiertos, (x) => x.local)}. El conteo compara contra unidades.`);
  }
  return avisos;
}

/** ¿Hay algo que impida reescribir el stock? */
function hayTransito(prod) {
  const d = prod.documentos ?? {};
  return (d.transferencias?.length ?? 0) > 0 || (d.controlesAbiertos?.length ?? 0) > 0 || prod.ubicaciones.some((u) => u.stock && Number(u.stock.enTransito ?? 0) !== 0);
}

/** La foto de un producto, en la forma que entra a la huella. */
function fotoDelProducto(prod) {
  const d = prod.documentos ?? {};
  const ids = (xs) => (xs ?? []).map((x) => [x.id, x.estado ?? null]);
  return {
    base: prod.base,
    ubicaciones: prod.ubicaciones.map((u) => ({ localId: u.localId, pl: u.pl, stock: u.stock })),
    documentos: {
      transferencias: (d.transferencias ?? []).map((x) => [x.id, x.estado, !!x.congelada]),
      pedidosDeposito: ids(d.pedidosDeposito),
      pedidosProveedor: ids(d.pedidosProveedor),
      recepciones: ids(d.recepciones),
      ventasEnEspera: ids(d.ventasEnEspera),
      controlesAbiertos: ids(d.controlesAbiertos),
    },
  };
}

const sha = (texto) => createHash("sha256").update(texto).digest("hex");

/**
 * EL PLAN DE UNA LLAMADA: una o varias operaciones, todas o ninguna.
 *
 * @param {object} p
 * @param {Array} p.operaciones  `{ productoId, factorPack, unidadMedida?, motivo, conservarCosto?, conservarStock? }`
 * @param {Map<number, object>} p.productos  `id → { base, ubicaciones: [{ localId, local, esDeposito, pl, stock }], documentos }`
 * @returns `{ pasos, escrituras, bloqueadas, cambia, huella }`
 */
export function planificarCambioDePresentacion({ operaciones = [], productos, operandoEnLocalId = null, depositoLocalId = null }) {
  const pasos = [];
  const escrituras = [];
  const vistos = new Map();
  for (const op of operaciones) vistos.set(Number(op?.productoId), (vistos.get(Number(op?.productoId)) ?? 0) + 1);

  operaciones.forEach((op, i) => {
    const productoId = Number(op?.productoId);
    const prod = productos.get(productoId) ?? null;
    const n = i + 1;
    const bloqueo = motivoDeBloqueo(op ?? {}, prod, { operandoEnLocalId, depositoLocalId, repetido: (vistos.get(productoId) ?? 0) > 1 });
    if (bloqueo && (!prod || bloqueo !== TEXTO_PRESENTACION.NADA)) {
      pasos.push({ n, productoId, nombre: prod?.base?.nombre ?? null, resultado: RESULTADO.BLOQUEADA, texto: bloqueo });
      return;
    }
    const { base } = prod;
    if (bloqueo === TEXTO_PRESENTACION.NADA) {
      pasos.push({ n, productoId, nombre: base.nombre, resultado: RESULTADO.SIN_CAMBIO, texto: bloqueo });
      return;
    }

    const nueva = presentacionPedida(op, base);
    const viejo = { unidad: base.unidad_medida, factor: num(base.factor_pack) };
    const sueltos = num(base.sueltos_por_unidad);
    const esCorreccion = op.motivo === MOTIVO_PRESENTACION.CORRECCION;
    const conservarStock = esCorreccion ? op.conservarStock ?? null : CONSERVAR_STOCK.UNIDADES;
    const conservarCosto = op.conservarCosto ?? CONSERVAR_COSTO.UNIDAD;
    const montos = montosNuevos({ base, ubicaciones: prod.ubicaciones, nueva, conservarCosto, depositoLocalId });

    const conFactor = (f) => ({ factor: f, sueltos });
    const ubicaciones = prod.ubicaciones.map((u) => {
      const cantidad = u.stock ? Number(u.stock.cantidad) : null;
      const opciones =
        cantidad == null
          ? null
          : {
              unidades: stockEnBultos(cantidad, conFactor(nueva.factor)),
              bultos: stockEnBultos(cantidadConservandoBultos(cantidad, { factorViejo: viejo.factor, factorNuevo: nueva.factor, sueltos }), conFactor(nueva.factor)),
            };
      const l = montos.locales.find((x) => x.localId === u.localId);
      const costoAntes = u.pl ? precioDeLaUbicacion(num(base.precio_costo), num(u.pl.precio_costo)) : num(base.precio_costo);
      const costoDespues = u.pl ? precioDeLaUbicacion(montos.costoBase, l.costo) : montos.costoBase;
      const ventaAntes = u.pl ? precioDeLaUbicacion(num(base.precio_venta), num(u.pl.precio_venta)) : num(base.precio_venta);
      const ventaDespues = u.pl ? precioDeLaUbicacion(montos.ventaBase, l.venta) : montos.ventaBase;
      return {
        localId: u.localId,
        local: u.local,
        esDeposito: !!u.esDeposito,
        stock:
          cantidad == null
            ? null
            : {
                antes: stockEnBultos(cantidad, conFactor(viejo.factor)),
                despues: conservarStock ? opciones[conservarStock] : null,
                ...(esCorreccion ? { opciones } : {}),
              },
        costo: { antes: porUnidadYBulto(costoAntes, viejo), despues: porUnidadYBulto(costoDespues, nueva), hereda: u.pl ? !propio(l.costo) : true },
        precio: { antes: porUnidadYBulto(ventaAntes, viejo), despues: porUnidadYBulto(ventaDespues, nueva), hereda: u.pl ? !propio(l.venta) : true },
      };
    });

    const avisos = [...montos.avisos, ...avisosDeDocumentos(prod.documentos ?? {}, { viejo: viejo.factor ?? 1, nuevo: nueva.factor })];
    const paso = {
      n,
      productoId,
      nombre: base.nombre,
      motivo: op.motivo,
      conservarCosto,
      conservarStock,
      antes: viejo,
      despues: nueva,
      ficha: {
        costo: { antes: porUnidadYBulto(num(base.precio_costo), viejo), despues: porUnidadYBulto(montos.costoBase, nueva) },
        precio: { antes: porUnidadYBulto(num(base.precio_venta), viejo), despues: porUnidadYBulto(montos.ventaBase, nueva) },
      },
      ubicaciones,
      avisos,
    };

    if (esCorreccion && !conservarStock) {
      pasos.push({ ...paso, resultado: RESULTADO.BLOQUEADA, texto: TEXTO_PRESENTACION.SIN_ELEGIR_STOCK });
      return;
    }
    if (conservarStock === CONSERVAR_STOCK.BULTOS && hayTransito(prod)) {
      pasos.push({ ...paso, resultado: RESULTADO.BLOQUEADA, texto: TEXTO_PRESENTACION.TRANSITO });
      return;
    }

    const stocks = [];
    if (conservarStock === CONSERVAR_STOCK.BULTOS) {
      for (const u of prod.ubicaciones) {
        if (!u.stock) continue;
        const antes = r3(u.stock.cantidad);
        const despues = cantidadConservandoBultos(antes, { factorViejo: viejo.factor, factorNuevo: nueva.factor, sueltos });
        if (!igual(antes, despues)) stocks.push({ id: u.stock.id, localId: u.localId, local: u.local, antes: { cantidad: antes }, despues: { cantidad: despues } });
      }
    }
    const locales = [];
    for (const l of montos.locales) {
      const u = prod.ubicaciones.find((x) => x.localId === l.localId);
      const antes = { precio_costo: num(u.pl.precio_costo), precio_venta: num(u.pl.precio_venta) };
      const despues = { precio_costo: l.costo, precio_venta: l.venta };
      if (!igual(antes.precio_costo, despues.precio_costo) || !igual(antes.precio_venta, despues.precio_venta)) {
        locales.push({ id: l.id, localId: l.localId, local: u.local, antes, despues });
      }
    }
    escrituras.push({
      productoId,
      nombre: base.nombre,
      motivo: op.motivo,
      conservarCosto,
      conservarStock,
      base: {
        antes: { unidad_medida: viejo.unidad, factor_pack: viejo.factor, precio_costo: num(base.precio_costo), precio_venta: num(base.precio_venta) },
        despues: { unidad_medida: nueva.unidad, factor_pack: nueva.factor, precio_costo: montos.costoBase, precio_venta: montos.ventaBase },
      },
      locales,
      stocks,
    });
    pasos.push({ ...paso, resultado: RESULTADO.CAMBIA, texto: textoDelPaso(paso) });
  });

  const bloqueadas = pasos.filter((p) => p.resultado === RESULTADO.BLOQUEADA).length;
  const huella = sha(
    estable({
      operaciones: operaciones.map((o) => ({ ...o })),
      operandoEnLocalId,
      depositoLocalId,
      foto: [...new Set(operaciones.map((o) => Number(o?.productoId)))].map((id) => (productos.get(id) ? fotoDelProducto(productos.get(id)) : null)),
      pasos: pasos.map(({ n, productoId, resultado, texto }) => ({ n, productoId, resultado, texto })),
      escrituras,
    })
  );
  return { pasos, escrituras, bloqueadas, cambia: escrituras.length > 0, huella };
}

function textoDelPaso(p) {
  const pres = (x) => `${x.unidad} x${x.factor ?? 1}`;
  const stock =
    p.conservarStock === CONSERVAR_STOCK.BULTOS
      ? "conserva los bultos de cada ubicación (las unidades se ajustan)"
      : "las unidades de stock no cambian en ninguna ubicación";
  const costo = p.conservarCosto === CONSERVAR_COSTO.BULTO ? "el costo por bulto queda igual" : "el costo por unidad queda igual";
  return `${p.nombre}: de ${pres(p.antes)} a ${pres(p.despues)} (${p.motivo}); ${stock}; ${costo}.`;
}

/** Lo que se anota en la Bitácora de una escritura: los campos para leer y el estado para deshacer. */
export function cambiosParaLaBitacora(escrituras = [], { operacionDePrecio = null, ultimoMovimiento = null } = {}) {
  return escrituras.map((e) => {
    const campos = [
      { label: "Motivo del cambio", antes: null, despues: e.motivo },
      { label: "Unidad de medida", antes: e.base.antes.unidad_medida, despues: e.base.despues.unidad_medida },
      { label: "Factor del pack", antes: e.base.antes.factor_pack, despues: e.base.despues.factor_pack },
      { label: "Costo de la ficha", antes: e.base.antes.precio_costo, despues: e.base.despues.precio_costo },
      { label: "Precio de la ficha", antes: e.base.antes.precio_venta, despues: e.base.despues.precio_venta },
      ...e.locales.flatMap((l) => [
        { label: `Costo en ${l.local}`, antes: l.antes.precio_costo, despues: l.despues.precio_costo },
        { label: `Precio en ${l.local}`, antes: l.antes.precio_venta, despues: l.despues.precio_venta },
      ]),
      ...e.stocks.map((s) => ({ label: `Stock en ${s.local} (unidades)`, antes: s.antes.cantidad, despues: s.despues.cantidad })),
    ];
    return {
      entidad: "Producto",
      nombre: e.nombre,
      id: String(e.productoId),
      campos,
      presentacion: {
        productoId: e.productoId,
        motivo: e.motivo,
        conservarCosto: e.conservarCosto,
        conservarStock: e.conservarStock,
        operacionDePrecio,
        ultimoMovimiento,
        base: e.base,
        locales: e.locales.map(({ id, localId, local, antes, despues }) => ({ id, localId, local, antes, despues })),
        stocks: e.stocks.map(({ id, localId, local, antes, despues }) => ({ id, localId, local, antes, despues })),
      },
    };
  });
}

// ── DESHACER ───────────────────────────────────────────────────────────────

export const AL_DESHACER = Object.freeze({ VUELVE: "VUELVE", CAMBIO: "CAMBIO", YA_ESTA: "YA_ESTA" });

const CAMPOS_BASE = ["unidad_medida", "factor_pack", "precio_costo", "precio_venta"];
const CAMPOS_LOCAL = ["precio_costo", "precio_venta"];
const mismos = (a, b, campos) => campos.every((c) => (typeof a?.[c] === "string" || typeof b?.[c] === "string" ? a?.[c] === b?.[c] : igual(a?.[c], b?.[c])));

/**
 * QUÉ VUELVE DE UN CAMBIO DE PRESENTACIÓN, producto por producto.
 *
 * La ficha (unidad, factor, costo y precio) vuelve SOLO si sigue exactamente
 * como la dejó el cambio: si alguien la tocó después, el producto entero no se
 * toca —volver el factor con un precio posterior cambiaría su unitario—.
 * Cada ubicación vuelve si su costo y su precio siguen como quedaron. El stock
 * que el cambio ajustó (conservando bultos) vuelve restando exactamente ese
 * ajuste: si después hubo ventas o entradas, se conservan.
 *
 * @param {object[]} cambios  los `presentacion` de la fila de la Bitácora.
 * @param {object} actuales  `{ bases: Map, locales: Map, stocks: Map }` por id.
 */
export function planDeDeshacerPresentacion({ cambios = [], actuales }) {
  return cambios.map((c) => {
    const base = actuales.bases.get(Number(c.productoId)) ?? null;
    const nombre = base?.nombre ?? `producto #${c.productoId}`;
    if (!base) return { productoId: c.productoId, nombre, decision: AL_DESHACER.CAMBIO, texto: `${nombre}: ya no existe; no se toca.`, locales: [], stocks: [] };
    const ahoraBase = Object.fromEntries(CAMPOS_BASE.map((k) => [k, k === "unidad_medida" ? base[k] : num(base[k])]));
    if (mismos(ahoraBase, c.base.antes, CAMPOS_BASE) && c.locales.every((l) => mismos(actuales.locales.get(Number(l.id)), l.antes, CAMPOS_LOCAL))) {
      return { productoId: c.productoId, nombre, decision: AL_DESHACER.YA_ESTA, texto: `${nombre}: ya está como antes del cambio.`, locales: [], stocks: [] };
    }
    if (!mismos(ahoraBase, c.base.despues, CAMPOS_BASE)) {
      const distintos = CAMPOS_BASE.filter((k) => !mismos(ahoraBase, c.base.despues, [k]));
      return {
        productoId: c.productoId,
        nombre,
        decision: AL_DESHACER.CAMBIO,
        texto: `${nombre}: la ficha cambió después del cambio de presentación (${distintos.join(", ")}); no se toca nada de este producto.`,
        ahora: ahoraBase,
        locales: [],
        stocks: [],
      };
    }
    const locales = c.locales.map((l) => {
      const fila = actuales.locales.get(Number(l.id));
      const ahora = fila ? { precio_costo: num(fila.precio_costo), precio_venta: num(fila.precio_venta) } : null;
      const vuelve = !!ahora && mismos(ahora, l.despues, CAMPOS_LOCAL);
      return { ...l, ahora, vuelve, texto: vuelve ? null : `${l.local}: su costo o su precio cambió después; no se toca.` };
    });
    const stocks = c.stocks.map((s) => {
      const fila = actuales.stocks.get(Number(s.id));
      if (!fila) return { ...s, ahora: null, vuelve: false, texto: `${s.local}: la fila de stock ya no existe; no se toca.` };
      const ahora = r3(fila.cantidad);
      const ajuste = r3(s.despues.cantidad - s.antes.cantidad);
      const queda = r3(ahora - ajuste);
      const movio = !igual(ahora, s.despues.cantidad);
      return {
        ...s,
        ahora: { cantidad: ahora },
        queda: { cantidad: queda },
        vuelve: true,
        texto: movio
          ? `${s.local}: el stock se movió después (${s.despues.cantidad} → ${ahora}); se resta solo el ajuste de la conversión (${ajuste}) y queda ${queda}.`
          : null,
      };
    });
    const noVuelven = [...locales, ...stocks].filter((x) => x.texto).map((x) => x.texto);
    return {
      productoId: c.productoId,
      nombre,
      decision: AL_DESHACER.VUELVE,
      texto: `${nombre}: vuelve a ${c.base.antes.unidad_medida} x${c.base.antes.factor_pack ?? 1}${noVuelven.length ? `. ${noVuelven.join(" ")}` : "."}`,
      ahora: ahoraBase,
      base: c.base,
      locales,
      stocks,
    };
  });
}

/** La huella del deshacer: lo que tiene que seguir igual para aplicarlo. */
export const huellaDelDeshacerPresentacion = (items = []) =>
  sha(
    estable(
      items.map((i) => ({
        productoId: i.productoId,
        decision: i.decision,
        ahora: i.ahora ?? null,
        locales: (i.locales ?? []).map((l) => [l.id, l.ahora, l.vuelve]),
        stocks: (i.stocks ?? []).map((s) => [s.id, s.ahora, s.vuelve]),
      }))
    )
  );
