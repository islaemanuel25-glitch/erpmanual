// lib/precios/historialDePrecios.js
//
// LA HISTORIA DE COSTO Y PRECIO DE UN PRODUCTO, Y CÓMO SE DESHACE UN CAMBIO
// (tanda 10 del relevamiento, 2026-12-06).
//
// Lee las dos historias que escriben los triggers —el libro de costos
// (`CostoBaseVersion`, `CostoUbicacionVersion`) y la del precio de venta
// (`PrecioVentaVersion`)— y no escribe nada. Las tres comparten
// `libro_costo_seq`: un solo orden, así que "después" es "con versión mayor".
//
// ── QUÉ VE UNA UBICACIÓN ───────────────────────────────────────────────────
//
// Lo general (la ficha: costo y venta de ProductoBase) y lo de ESA ubicación
// (su ProductoLocal). Lo de otro local no: ni en el historial ni en el
// deshacer. Un local no deshace en otro.
//
// ── DESHACER UN CAMBIO ─────────────────────────────────────────────────────
//
// Un cambio es una OPERACIÓN (`editor:…`, `masivo:<id>`, `lista:<id>`,
// `deshacer:…`): todo lo que escribió una misma acción. Para cada producto
// que esa operación tocó en lo que ve la ubicación:
//
//   · al que vuelve es el valor de ANTES de la primera versión de la
//     operación —el `precioAntes` de la venta; para el costo, la versión
//     anterior del libro—, por campo y por alcance (general o de la ubicación);
//   · si DESPUÉS de esa primera versión hay otra que no es de la operación
//     —alguien volvió a tocar el producto, en lo general o en esta ubicación—,
//     el producto NO se deshace y se dice por qué: no se pisa un cambio
//     posterior;
//   · si ya está como antes, no hay nada que hacer y también se dice.
//
// La escritura NO se hace acá: la hace el editor de producto, por la misma
// ruta y con las mismas reglas que la pantalla (margen, redondeo a 100, regla
// por ubicación, propiedad del costo). Esto solo arma el plan.
//
// ── HEREDAR DE LA FICHA ES UN ESTADO, Y TAMBIÉN VUELVE ────────────────────
//
// En `ProductoLocal`, `precio_venta`, `margen` y `precio_costo` en NULL
// significan que la ubicación HEREDA los de la ficha: sigue sus cambios. El
// editor no puede escribir un NULL (para él NULL es "no cambiar"), y recalcula
// el margen desde la venta, así que volver solo los VALORES deja escrito uno
// propio igual al de la ficha y la ubicación queda descolgada: deja de seguir a
// la ficha para siempre. Es el mecanismo que ya descolgó productos en
// producción con el margen por ubicación.
//
// Por eso el plan dice además, por ubicación, si antes de la operación
// heredaba o tenía propio (`estadoDeLaUbicacion`, sacado de la historia: el
// antes NULL de la venta y del margen, y la versión anterior del costo), y el
// deshacer, después de pasar por el editor, vuelve a NULL lo que heredaba
// (`herenciaParaRestaurar`, que escribe la ruta del deshacer). Las
// ubicaciones son la que opera y, si la que opera es la dueña de la ficha,
// todas las que la operación tocó: el editor las reescribe a todas al volver
// la ficha.

import { nombresDeQuienAnulo } from "@/lib/finanzas/pagosProveedoresServer";
import { puedeEditarCosto } from "@/lib/productos/propiedadCosto";

/** Por qué un producto no se deshace. */
export const MOTIVO_SALTEO = Object.freeze({
  POSTERIOR: "CAMBIO_POSTERIOR",
  YA_ESTA: "YA_ESTA_COMO_ANTES",
  SIN_HISTORIA: "SIN_HISTORIA_PREVIA",
  NO_EXISTE: "PRODUCTO_NO_EXISTE",
});

export const TEXTO_SALTEO = Object.freeze({
  [MOTIVO_SALTEO.POSTERIOR]: "Después de este cambio alguien volvió a tocar el costo o el precio de este producto en esta ubicación: no se deshace, para no pisar ese cambio.",
  [MOTIVO_SALTEO.YA_ESTA]: "Ya tiene el costo y el precio que tenía antes del cambio: no hay nada que deshacer.",
  [MOTIVO_SALTEO.SIN_HISTORIA]: "El libro no tiene el costo de antes de este cambio: no se puede saber a qué volver.",
  [MOTIVO_SALTEO.NO_EXISTE]: "El producto ya no existe.",
});

/** Lo que una ubicación tenía antes de la operación, campo por campo. */
export const ESTADO_UBICACION = Object.freeze({
  HEREDA: "HEREDA_DE_LA_FICHA",
  PROPIO: "PROPIO",
});

const TEXTO_CAMPO = Object.freeze({ venta: "el precio", margen: "el margen", costo: "el costo" });

/** "Vuelve a heredar el precio y el margen de la ficha; vuelve a su costo propio." */
export function textoDeLaUbicacion(estado) {
  const de = (e) => ["venta", "margen", "costo"].filter((c) => estado[c] === e).map((c) => TEXTO_CAMPO[c]);
  const juntar = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} y ${xs.at(-1)}` : xs[0]);
  const partes = [];
  const hereda = de(ESTADO_UBICACION.HEREDA);
  const propio = de(ESTADO_UBICACION.PROPIO);
  if (hereda.length) partes.push(`vuelve a heredar ${juntar(hereda)} de la ficha`);
  if (propio.length) partes.push(`vuelve a tener ${propio.length > 1 ? "propios" : "propio"} ${juntar(propio)}`);
  if (estado.posterior) return "Alguien cambió esta ubicación después de la operación: conserva ese cambio y no vuelve a heredar de la ficha.";
  const texto = partes.join("; ");
  return texto ? `${texto.charAt(0).toUpperCase()}${texto.slice(1)}.` : "";
}

const num = (v) => (v === null || v === undefined ? null : Number(v));
const igual = (a, b) => (a === null || b === null ? a === b : Math.abs(a - b) < 0.005);
const big = (v) => BigInt(v);

/** La forma de una operación que se le puede pedir al historial o al deshacer. */
export const FORMA_OPERACION_PEDIDA = /^[a-z]{3,20}:[A-Za-z0-9-]{1,79}$/;

// ── LAS VERSIONES, EN UNA SOLA FORMA ───────────────────────────────────────

/**
 * Las versiones de un producto, normalizadas: `{ version, campo, alcance,
 * productoLocalId, localId, antes, despues, usuarioId, origen, operacion,
 * instante }`. `campo` es "costo" o "venta"; `alcance`, "general" o
 * "ubicacion".
 *
 * El libro de costos guarda el ESTADO (el costo que quedó), no el cambio: el
 * antes es la versión anterior de la misma serie. Solo cuentan las que
 * cambiaron el costo —un alta, o un CAMBIO con `precio_costo`—; el PUNTO_CERO
 * no es un cambio, pero es el antes del primero.
 */
export function cambiosDelProducto({ costoBase = [], costoUbicacion = [], venta = [] }) {
  const salida = [];
  const serie = (filas, alcance) => {
    const porSerie = new Map();
    for (const f of [...filas].sort((a, b) => (big(a.version) < big(b.version) ? -1 : 1))) {
      const clave = alcance === "general" ? "g" : String(f.productoLocalId);
      const previo = porSerie.get(clave);
      porSerie.set(clave, f);
      const cambio = f.tipo === "ALTA" || (f.tipo === "CAMBIO" && (f.camposCambiados || []).includes("precio_costo"));
      if (!cambio) continue;
      salida.push({
        version: String(f.version),
        campo: "costo",
        alcance,
        productoLocalId: f.productoLocalId ?? null,
        localId: f.localId ?? null,
        antes: previo ? num(previo.precioCosto) : null,
        despues: num(f.precioCosto),
        usuarioId: f.usuarioId ?? null,
        origen: f.origen,
        operacion: f.operacion ?? null,
        instante: f.instante,
        ...(f.txid != null ? { txid: String(f.txid) } : {}),
      });
    }
  };
  serie(costoBase, "general");
  serie(costoUbicacion, "ubicacion");
  for (const v of venta) {
    salida.push({
      version: String(v.version),
      campo: "venta",
      alcance: v.productoLocalId == null ? "general" : "ubicacion",
      productoLocalId: v.productoLocalId ?? null,
      localId: v.localId ?? null,
      antes: num(v.precioAntes),
      despues: num(v.precioDespues),
      margenAntes: num(v.margenAntes),
      margenDespues: num(v.margenDespues),
      usuarioId: v.usuarioId ?? null,
      origen: v.origen,
      operacion: v.operacion ?? null,
      instante: v.instante,
      ...(v.txid != null ? { txid: String(v.txid) } : {}),
    });
  }
  return salida.sort((a, b) => (big(a.version) < big(b.version) ? -1 : big(a.version) > big(b.version) ? 1 : 0));
}

// ── EL PLAN DEL DESHACER, PRODUCTO POR PRODUCTO ────────────────────────────

/**
 * El plan para UN producto en UNA ubicación. Puro: recibe sus versiones
 * (las generales y las de esta ubicación, nada de otros locales), el estado
 * actual y si esta ubicación administra el costo.
 *
 * Devuelve null si la operación no tocó nada que esta ubicación vea; si no,
 * `{ deshace: true, actual, vuelveA, tocaCosto }` o
 * `{ deshace: false, motivo, posterior? }`.
 */
export function planDelProducto({ operacion, versiones, actual, administraCosto, herenciaPendiente = false }) {
  const cambios = cambiosDelProducto(versiones);
  const deLaOperacion = cambios.filter((c) => c.operacion === operacion);
  if (!deLaOperacion.length) return null;
  const primera = big(deLaOperacion[0].version);
  const posterior = cambios.find((c) => big(c.version) > primera && c.operacion !== operacion);
  if (posterior) return { deshace: false, motivo: MOTIVO_SALTEO.POSTERIOR, posterior };

  // El de antes, por campo y alcance: el `antes` del primer cambio de la
  // operación en esa serie; sin cambio de la operación en esa serie, el actual.
  const antesDe = (campo, alcance, vigente) => {
    const c = deLaOperacion.find((x) => x.campo === campo && x.alcance === alcance);
    if (!c) return { valor: vigente, conocido: true };
    // Un costo general sin versión anterior no se sabe; uno de la ubicación sin
    // versión anterior es que heredaba (null).
    if (c.antes === null && campo === "costo" && alcance === "general") return { valor: null, conocido: false };
    return { valor: c.antes, conocido: true };
  };
  const costoGeneral = antesDe("costo", "general", actual.costoGeneral);
  const costoUbicacion = antesDe("costo", "ubicacion", actual.costoUbicacion);
  const ventaGeneral = antesDe("venta", "general", actual.ventaGeneral);
  const ventaUbicacion = antesDe("venta", "ubicacion", actual.ventaUbicacion);
  if (!costoGeneral.conocido) return { deshace: false, motivo: MOTIVO_SALTEO.SIN_HISTORIA };

  // El margen de antes es el que guardó la primera versión de venta de la
  // operación en esa serie (OLD.margen, NULL incluido); sin versión, el actual.
  const margenAntesDe = (alcance, vigente) => {
    const c = deLaOperacion.find((x) => x.campo === "venta" && x.alcance === alcance);
    return c ? c.margenAntes : vigente;
  };

  // Lo que se ve en la ubicación es su propio valor y, si no tiene, el general.
  // El margen, en cambio, es el de lo que escribe el editor: la ficha si esta
  // ubicación la administra, y si no el de la ubicación (el propio o el de la
  // ficha que hereda).
  const efectivo = (propio, general) => (propio ?? general);
  const margenAhora = administraCosto ? num(actual.margenGeneral) : efectivo(num(actual.margenUbicacion), num(actual.margenGeneral));
  const margenGeneralAntes = margenAntesDe("general", num(actual.margenGeneral));
  const margenAntes = administraCosto ? margenGeneralAntes : efectivo(margenAntesDe("ubicacion", num(actual.margenUbicacion)), margenGeneralAntes);
  const ahora = { costo: efectivo(actual.costoUbicacion, actual.costoGeneral), venta: efectivo(actual.ventaUbicacion, actual.ventaGeneral), margen: margenAhora };
  const antes = { costo: efectivo(costoUbicacion.valor, costoGeneral.valor), venta: efectivo(ventaUbicacion.valor, ventaGeneral.valor), margen: margenAntes };
  // Un local que no administra el costo no lo vuelve atrás: solo su precio.
  const tocaCosto = administraCosto && !igual(ahora.costo, antes.costo);
  const tocaVenta = !igual(ahora.venta, antes.venta);
  const tocaMargen = !igual(ahora.margen, antes.margen);
  // Con los valores iguales, puede faltar igual volver a heredar: el valor es
  // el mismo, pero escrito como propio.
  if (!tocaCosto && !tocaVenta && !tocaMargen && !herenciaPendiente) return { deshace: false, motivo: MOTIVO_SALTEO.YA_ESTA };
  return {
    deshace: true,
    actual: ahora,
    vuelveA: { costo: tocaCosto ? antes.costo : ahora.costo, venta: antes.venta, margen: antes.margen },
    tocaCosto,
    ...(administraCosto || igual(ahora.costo, antes.costo) ? {} : { costoNoSeToca: antes.costo }),
  };
}

/**
 * Qué tenía UNA ubicación antes de la operación: por campo, si heredaba de la
 * ficha o tenía valor propio. Puro: recibe las versiones de venta y de costo de
 * esa ubicación.
 *
 *   · venta: el `precioAntes` de la primera versión de la operación (NULL o
 *     cero es heredar, como lo lee `precioDeLaUbicacion`);
 *   · margen: el `margenAntes` de esa misma versión (NULL es heredar);
 *   · costo: la versión del libro ANTERIOR a la primera de la operación
 *     (NULL es heredar; sin anterior no se sabe y no se toca).
 *
 * Un campo que la operación no tocó queda en null. `posterior` es la primera
 * versión de otra operación —que no sea `excluir`, el deshacer que está
 * corriendo— hecha después: con ella la ubicación no vuelve a heredar.
 * Devuelve null si la operación no tocó esta ubicación.
 */
export function estadoDeLaUbicacion({ operacion, venta = [], costoUbicacion = [], excluir = null }) {
  const porVersion = (a, b) => (big(a.version) < big(b.version) ? -1 : big(a.version) > big(b.version) ? 1 : 0);
  const v = [...venta].sort(porVersion);
  const cu = [...costoUbicacion].sort(porVersion);
  const primeraVenta = v.find((f) => f.operacion === operacion) ?? null;
  const iCosto = cu.findIndex((f) => f.operacion === operacion);
  if (!primeraVenta && iCosto === -1) return null;
  const primeras = [primeraVenta?.version, cu[iCosto]?.version].filter((x) => x !== undefined).map(big);
  const desde = primeras.reduce((a, b) => (a < b ? a : b));
  const posterior = [...v, ...cu].sort(porVersion).find((f) => big(f.version) > desde && f.operacion !== operacion && (excluir === null || f.operacion !== excluir)) ?? null;
  const vacio = (x) => x === null || x === undefined || Number(x) === 0;
  const { HEREDA, PROPIO } = ESTADO_UBICACION;
  return {
    venta: primeraVenta ? (vacio(primeraVenta.precioAntes) ? HEREDA : PROPIO) : null,
    margen: primeraVenta ? (primeraVenta.margenAntes == null ? HEREDA : PROPIO) : null,
    costo: iCosto > 0 ? (cu[iCosto - 1].precioCosto == null ? HEREDA : PROPIO) : null,
    posterior: posterior ? { version: String(posterior.version), operacion: posterior.operacion ?? null } : null,
  };
}

/**
 * Lo que hay que volver a NULL en una ubicación para que herede como antes:
 * los campos que heredaba y hoy tienen valor. Nada si alguien la cambió
 * después.
 */
export function camposQueVuelvenAHeredar(estado, filaActual) {
  if (!estado || estado.posterior || !filaActual) return {};
  const { HEREDA } = ESTADO_UBICACION;
  const data = {};
  if (estado.venta === HEREDA && filaActual.precio_venta != null) data.precio_venta = null;
  if (estado.margen === HEREDA && filaActual.margen != null) data.margen = null;
  if (estado.costo === HEREDA && filaActual.precio_costo != null) data.precio_costo = null;
  return data;
}

// ── LO QUE SE LEE DE LA BASE ───────────────────────────────────────────────

const SELECT_COSTO_BASE = { version: true, productoBaseId: true, tipo: true, precioCosto: true, camposCambiados: true, usuarioId: true, origen: true, operacion: true, instante: true };
const SELECT_COSTO_UBICACION = { ...SELECT_COSTO_BASE, productoLocalId: true, localId: true };
const SELECT_VENTA = {
  version: true, productoBaseId: true, productoLocalId: true, localId: true, precioAntes: true, precioDespues: true,
  margenAntes: true, margenDespues: true, usuarioId: true, origen: true, operacion: true, instante: true,
};

/**
 * Las ubicaciones que el deshacer reescribe, con su estado de antes: la que
 * opera y, si administra la ficha (el editor la vuelve y se propaga a todas),
 * todas las que la operación tocó. Por producto: `Map<productoBaseId,
 * [{ productoLocalId, localId, estado }]>`.
 */
async function estadosDeUbicaciones(db, { operacion, excluir = null, productoBaseIds, localId, todasDe = new Set() }) {
  const salida = new Map(productoBaseIds.map((id) => [id, []]));
  if (!productoBaseIds.length) return salida;
  const deEstaUbicacion = { productoBaseId: { in: productoBaseIds }, productoLocalId: { not: null } };
  const [venta, costo] = await Promise.all([
    db.precioVentaVersion.findMany({ where: deEstaUbicacion, select: SELECT_VENTA }),
    db.costoUbicacionVersion.findMany({ where: { productoBaseId: { in: productoBaseIds } }, select: SELECT_COSTO_UBICACION }),
  ]);
  const porUbicacion = new Map();
  const agregar = (f, campo) => {
    if (f.localId !== localId && !todasDe.has(f.productoBaseId)) return;
    const clave = f.productoLocalId;
    if (!porUbicacion.has(clave)) porUbicacion.set(clave, { productoBaseId: f.productoBaseId, localId: f.localId, venta: [], costoUbicacion: [] });
    porUbicacion.get(clave)[campo].push(f);
  };
  for (const f of venta) agregar(f, "venta");
  for (const f of costo) agregar(f, "costoUbicacion");
  for (const [productoLocalId, u] of porUbicacion) {
    const estado = estadoDeLaUbicacion({ operacion, excluir, venta: u.venta, costoUbicacion: u.costoUbicacion });
    if (estado) salida.get(u.productoBaseId)?.push({ productoLocalId, localId: u.localId, estado });
  }
  for (const lista of salida.values()) lista.sort((a, b) => a.localId - b.localId);
  return salida;
}

/**
 * Lo que el deshacer tiene que volver a NULL para un producto, ya pasado por el
 * editor: por ubicación, los campos que heredaban de la ficha. `excluir` es la
 * operación del deshacer que está corriendo, que no cuenta como cambio
 * posterior. `null` si el producto no es del grupo.
 */
export async function herenciaParaRestaurar(db, { operacion, excluir, productoBaseId, grupoId, localId, depositoLocalId }) {
  const base = await db.productoBase.findFirst({ where: { id: productoBaseId, grupoId }, select: { id: true, creadoEnLocalId: true } });
  if (!base) return null;
  const administra = puedeEditarCosto(localId, base.creadoEnLocalId, depositoLocalId);
  const estados = (await estadosDeUbicaciones(db, { operacion, excluir, productoBaseIds: [base.id], localId, todasDe: administra ? new Set([base.id]) : new Set() })).get(base.id);
  const filas = await db.productoLocal.findMany({
    where: { id: { in: estados.map((e) => e.productoLocalId) } },
    select: { id: true, precio_venta: true, margen: true, precio_costo: true },
  });
  const filaDe = new Map(filas.map((f) => [f.id, f]));
  return estados
    .map((e) => ({ productoLocalId: e.productoLocalId, localId: e.localId, data: camposQueVuelvenAHeredar(e.estado, filaDe.get(e.productoLocalId)) }))
    .filter((x) => Object.keys(x.data).length > 0);
}

/** Las versiones de estos productos que ve la ubicación `localId`: las generales y las suyas. */
async function versionesQueVe(db, productoBaseIds, localId) {
  const [costoBase, costoUbicacion, venta] = await Promise.all([
    db.costoBaseVersion.findMany({ where: { productoBaseId: { in: productoBaseIds } }, select: SELECT_COSTO_BASE }),
    db.costoUbicacionVersion.findMany({ where: { productoBaseId: { in: productoBaseIds }, localId }, select: SELECT_COSTO_UBICACION }),
    db.precioVentaVersion.findMany({
      where: { productoBaseId: { in: productoBaseIds }, OR: [{ productoLocalId: null }, { localId }] },
      select: SELECT_VENTA,
    }),
  ]);
  const porProducto = new Map(productoBaseIds.map((id) => [id, { costoBase: [], costoUbicacion: [], venta: [] }]));
  for (const f of costoBase) porProducto.get(f.productoBaseId)?.costoBase.push(f);
  for (const f of costoUbicacion) porProducto.get(f.productoBaseId)?.costoUbicacion.push(f);
  for (const f of venta) porProducto.get(f.productoBaseId)?.venta.push(f);
  return porProducto;
}

const enTexto = (c, nombres) => ({
  version: c.version,
  campo: c.campo,
  alcance: c.alcance,
  ...(c.localId ? { localId: c.localId } : {}),
  antes: c.antes,
  despues: c.despues,
  ...(c.campo === "venta" ? { margenAntes: c.margenAntes, margenDespues: c.margenDespues } : {}),
  quien: c.usuarioId ? { id: c.usuarioId, nombre: nombres.get(c.usuarioId) ?? null } : null,
  cuando: c.instante instanceof Date ? c.instante.toISOString() : c.instante,
  origen: c.origen,
  operacion: c.operacion,
});

/**
 * El historial de costo y precio de un producto en una ubicación, del más nuevo
 * al más viejo. `null` si el producto no es del grupo.
 */
export async function historialDelProducto(db, { productoBaseId, grupoId, localId, limite = 100 }) {
  const base = await db.productoBase.findFirst({ where: { id: productoBaseId, grupoId }, select: { id: true, nombre: true } });
  if (!base) return null;
  const porProducto = await versionesQueVe(db, [productoBaseId], localId);
  const cambios = cambiosDelProducto(porProducto.get(productoBaseId)).reverse().slice(0, limite);
  const nombres = await nombresDeQuienAnulo(db, cambios.map((c) => c.usuarioId));
  return { producto: { id: base.id, nombre: base.nombre }, localId, cambios: cambios.map((c) => enTexto(c, nombres)) };
}

/**
 * El plan de deshacer una operación en la ubicación `localId`. No escribe.
 *
 * `items`: lo que se deshace, producto por producto, con el valor actual y al
 * que vuelve. `salteados`: lo que no, con el motivo (y el cambio posterior que
 * lo frena). `enOtrasUbicaciones`: cuántos productos tocó la operación SOLO en
 * otros locales —no se deshacen desde acá—.
 */
export async function planDelDeshacer(db, { operacion, grupoId, localId, depositoLocalId }) {
  const [enVenta, enCostoBase, enCostoUbicacion] = await Promise.all([
    db.precioVentaVersion.findMany({ where: { operacion }, select: { productoBaseId: true }, distinct: ["productoBaseId"] }),
    db.costoBaseVersion.findMany({ where: { operacion }, select: { productoBaseId: true }, distinct: ["productoBaseId"] }),
    db.costoUbicacionVersion.findMany({ where: { operacion }, select: { productoBaseId: true }, distinct: ["productoBaseId"] }),
  ]);
  const tocados = [...new Set([...enVenta, ...enCostoBase, ...enCostoUbicacion].map((f) => f.productoBaseId))].sort((a, b) => a - b);
  if (!tocados.length) return { encontrada: false, items: [], salteados: [], enOtrasUbicaciones: 0 };

  const bases = await db.productoBase.findMany({
    where: { id: { in: tocados }, grupoId },
    select: { id: true, nombre: true, precio_costo: true, precio_venta: true, margen: true, creadoEnLocalId: true },
  });
  // Lo de otro grupo no existe para esta ubicación: ni se nombra.
  if (!bases.length) return { encontrada: false, items: [], salteados: [], enOtrasUbicaciones: 0 };
  const ids = bases.map((b) => b.id);
  const ubicaciones = await db.productoLocal.findMany({
    where: { baseId: { in: ids }, localId },
    select: { baseId: true, precio_costo: true, precio_venta: true, margen: true },
  });
  const ubicacionDe = new Map(ubicaciones.map((u) => [u.baseId, u]));
  const porProducto = await versionesQueVe(db, ids, localId);
  const administra = new Map(bases.map((b) => [b.id, puedeEditarCosto(localId, b.creadoEnLocalId, depositoLocalId)]));
  const estados = await estadosDeUbicaciones(db, {
    operacion,
    productoBaseIds: ids,
    localId,
    todasDe: new Set(ids.filter((id) => administra.get(id))),
  });
  const tocadas = [...estados.values()].flat();
  const [filasTocadas, locales] = await Promise.all([
    db.productoLocal.findMany({ where: { id: { in: tocadas.map((e) => e.productoLocalId) } }, select: { id: true, precio_venta: true, margen: true, precio_costo: true } }),
    db.local.findMany({ where: { id: { in: [...new Set(tocadas.map((e) => e.localId))] } }, select: { id: true, nombre: true } }),
  ]);
  const filaDe = new Map(filasTocadas.map((f) => [f.id, f]));
  const nombreDeLocal = new Map(locales.map((l) => [l.id, l.nombre]));

  const items = [];
  const salteados = [];
  let enOtrasUbicaciones = 0;
  for (const b of bases) {
    const u = ubicacionDe.get(b.id);
    const susUbicaciones = estados.get(b.id) ?? [];
    const plan = planDelProducto({
      operacion,
      versiones: porProducto.get(b.id),
      actual: {
        costoGeneral: num(b.precio_costo),
        ventaGeneral: num(b.precio_venta),
        margenGeneral: num(b.margen),
        costoUbicacion: num(u?.precio_costo),
        ventaUbicacion: num(u?.precio_venta),
        margenUbicacion: num(u?.margen),
      },
      administraCosto: administra.get(b.id),
      herenciaPendiente: susUbicaciones.some((e) => Object.keys(camposQueVuelvenAHeredar(e.estado, filaDe.get(e.productoLocalId))).length > 0),
    });
    if (plan === null) {
      enOtrasUbicaciones += 1;
      continue;
    }
    if (!plan.deshace) {
      salteados.push({ productoId: b.id, nombre: b.nombre, motivo: plan.motivo, ...(plan.posterior ? { posterior: plan.posterior } : {}) });
      continue;
    }
    items.push({
      productoId: b.id,
      nombre: b.nombre,
      actual: plan.actual,
      vuelveA: plan.vuelveA,
      tocaCosto: plan.tocaCosto,
      ...(plan.costoNoSeToca !== undefined ? { costoNoSeToca: plan.costoNoSeToca } : {}),
      // Por ubicación: si vuelve a heredar de la ficha o a su valor propio.
      ubicaciones: susUbicaciones.map((e) => ({
        localId: e.localId,
        local: nombreDeLocal.get(e.localId) ?? null,
        venta: e.estado.venta,
        margen: e.estado.margen,
        costo: e.estado.costo,
        ...(e.estado.posterior ? { conservaCambioPosterior: true } : {}),
        texto: textoDeLaUbicacion(e.estado),
      })),
    });
  }
  const nombres = await nombresDeQuienAnulo(db, salteados.map((s) => s.posterior?.usuarioId));
  return {
    encontrada: true,
    items,
    salteados: salteados.map((s) => ({
      ...s,
      texto: TEXTO_SALTEO[s.motivo],
      ...(s.posterior ? { posterior: enTexto(s.posterior, nombres) } : {}),
    })),
    enOtrasUbicaciones,
  };
}

/**
 * La huella del plan: lo que, si cambia entre la previsualización y la
 * confirmación, hace que no se aplique. Cada producto con su actual, al que
 * vuelve y si toca el costo; cada salteado con su motivo y el cambio que lo
 * frena.
 */
export function huellaDelDeshacer(plan) {
  return {
    items: plan.items.map((i) => [
      i.productoId, i.actual.costo, i.actual.venta, i.actual.margen ?? null, i.vuelveA.costo, i.vuelveA.venta, i.vuelveA.margen ?? null, i.tocaCosto,
      (i.ubicaciones ?? []).map((u) => [u.localId, u.venta, u.margen, u.costo, u.conservaCambioPosterior === true]),
    ]),
    salteados: plan.salteados.map((s) => [s.productoId, s.motivo, s.posterior?.version ?? null]),
    enOtrasUbicaciones: plan.enOtrasUbicaciones,
  };
}

// ── VOLVER LO QUE ESCRIBIÓ UNA TRANSACCIÓN (anular una recepción, 2026-12-07) ──
//
// El cierre de una recepción no declara operación: el costo lo escribe
// `actualizarCostoRealProducto` y el libro lo anota con origen COMPRA_PROVEEDOR,
// la referencia del pedido y el `txid` de esa transacción. Lo que una
// recepción cambió es, entonces, todo lo que escribió ESE txid.
//
// Las reglas son las del deshacer de arriba, sobre la misma historia y con
// `cambiosDelProducto`: se vuelve al `antes` de la primera versión de la
// transacción en cada serie (la ficha y cada ubicación), y si DESPUÉS hay una
// versión de otra transacción en cualquier serie del producto, el producto no
// se toca y se dice cuál. La recepción reescribe TODAS las ubicaciones del
// producto (`propagarCostoALocales`), así que la pregunta es por todas.
//
// Y la herencia vuelve sola: en `ProductoLocal` un NULL es "hereda de la ficha"
// (ver el encabezado), y el antes que guardó el libro es ese NULL. Por eso acá
// se escribe el valor guardado tal cual, NULL incluido, y no se recalcula con
// el margen: recalcular es lo que descuelga una ubicación de la ficha.

/**
 * Lo que hay que escribir para que UN producto vuelva a como estaba antes de
 * la transacción `txid`. Puro: recibe TODAS sus versiones (de todas las
 * ubicaciones), porque el `antes` de cada serie es su versión anterior.
 *
 * @returns null si la transacción no tocó el producto; `{ vuelve: false,
 *   motivo, posterior? }`; o `{ vuelve: true, base, ubicaciones }`, con `base`
 *   los campos de la ficha y `ubicaciones` `[{ productoLocalId, localId, data }]`.
 */
export function restauracionDeUnaTransaccion({ txid, costoBase = [], costoUbicacion = [], venta = [] }) {
  const t = String(txid);
  const cambios = cambiosDelProducto({ costoBase, costoUbicacion, venta });
  const deLaTransaccion = cambios.filter((c) => c.txid === t);
  if (!deLaTransaccion.length) return null;
  const primera = big(deLaTransaccion[0].version);
  const posterior = cambios.find((c) => big(c.version) > primera && c.txid !== t);
  if (posterior) return { vuelve: false, motivo: MOTIVO_SALTEO.POSTERIOR, posterior };

  const base = {};
  const porUbicacion = new Map();
  const datosDe = (c) => {
    if (c.alcance === "general") return base;
    if (!porUbicacion.has(c.productoLocalId)) porUbicacion.set(c.productoLocalId, { productoLocalId: c.productoLocalId, localId: c.localId, data: {} });
    return porUbicacion.get(c.productoLocalId).data;
  };
  // En orden de versión: la primera de cada serie es la que guarda el antes.
  for (const c of deLaTransaccion) {
    const data = datosDe(c);
    if (c.campo === "costo") {
      if ("precio_costo" in data) continue;
      // Sin versión anterior de la ficha no se sabe a qué costo volver; en una
      // ubicación, sin versión anterior es que heredaba (NULL).
      if (c.antes === null && c.alcance === "general") return { vuelve: false, motivo: MOTIVO_SALTEO.SIN_HISTORIA };
      data.precio_costo = c.antes;
    } else {
      if ("precio_venta" in data) continue;
      data.precio_venta = c.antes;
      if (!igual(c.margenAntes, c.margenDespues)) data.margen = c.margenAntes;
    }
  }
  return { vuelve: true, base, ubicaciones: [...porUbicacion.values()].sort((a, b) => a.localId - b.localId) };
}

const SELECT_CON_TXID = { txid: true };

/**
 * LO QUE VUELVE, PRODUCTO POR PRODUCTO, de lo que escribieron estas
 * transacciones en el grupo. No escribe.
 *
 * `items`: `{ productoId, nombre, base: { antes, vuelveA }, ubicaciones:
 * [{ productoLocalId, localId, local, ahora, vuelveA, vuelveAHeredar }] }` —
 * `ahora` y `vuelveA` con costo, venta y margen—. `salteados`: los que no
 * vuelven, con el motivo y el cambio posterior que lo frena.
 */
export async function restauracionesDeTransacciones(db, { txids = [], grupoId }) {
  const ts = [...new Set(txids.map((t) => BigInt(t)))];
  if (!ts.length) return { items: [], salteados: [] };
  const deEstas = { txid: { in: ts } };
  const [enVenta, enCostoBase, enCostoUbicacion] = await Promise.all([
    db.precioVentaVersion.findMany({ where: deEstas, select: { productoBaseId: true }, distinct: ["productoBaseId"] }),
    db.costoBaseVersion.findMany({ where: deEstas, select: { productoBaseId: true }, distinct: ["productoBaseId"] }),
    db.costoUbicacionVersion.findMany({ where: deEstas, select: { productoBaseId: true }, distinct: ["productoBaseId"] }),
  ]);
  const tocados = [...new Set([...enVenta, ...enCostoBase, ...enCostoUbicacion].map((f) => f.productoBaseId))].sort((a, b) => a - b);
  if (!tocados.length) return { items: [], salteados: [] };
  const bases = await db.productoBase.findMany({
    where: { id: { in: tocados }, grupoId },
    select: { id: true, nombre: true, precio_costo: true, precio_venta: true, margen: true },
    orderBy: { id: "asc" },
  });
  const ids = bases.map((b) => b.id);
  const [costoBase, costoUbicacion, venta, filas] = await Promise.all([
    db.costoBaseVersion.findMany({ where: { productoBaseId: { in: ids } }, select: { ...SELECT_COSTO_BASE, ...SELECT_CON_TXID } }),
    db.costoUbicacionVersion.findMany({ where: { productoBaseId: { in: ids } }, select: { ...SELECT_COSTO_UBICACION, ...SELECT_CON_TXID } }),
    db.precioVentaVersion.findMany({ where: { productoBaseId: { in: ids } }, select: { ...SELECT_VENTA, ...SELECT_CON_TXID } }),
    db.productoLocal.findMany({
      where: { baseId: { in: ids } },
      select: { id: true, localId: true, precio_costo: true, precio_venta: true, margen: true, local: { select: { nombre: true } } },
    }),
  ]);
  const de = (lista, id) => lista.filter((f) => f.productoBaseId === id);
  const filaDe = new Map(filas.map((f) => [f.id, f]));
  const valores = (f) => ({ costo: num(f?.precio_costo), venta: num(f?.precio_venta), margen: num(f?.margen) });
  const aplicado = (ahora, data) => ({
    costo: "precio_costo" in data ? num(data.precio_costo) : ahora.costo,
    venta: "precio_venta" in data ? num(data.precio_venta) : ahora.venta,
    margen: "margen" in data ? num(data.margen) : ahora.margen,
  });

  const items = [];
  const salteados = [];
  for (const b of bases) {
    const versiones = { costoBase: de(costoBase, b.id), costoUbicacion: de(costoUbicacion, b.id), venta: de(venta, b.id) };
    // Con varias transacciones, cada una sobre lo suyo: hoy una recepción es una.
    for (const t of ts) {
      const r = restauracionDeUnaTransaccion({ txid: t, ...versiones });
      if (r === null) continue;
      if (!r.vuelve) {
        salteados.push({ productoId: b.id, nombre: b.nombre, motivo: r.motivo, ...(r.posterior ? { posterior: r.posterior } : {}) });
        continue;
      }
      const ahoraBase = valores(b);
      items.push({
        productoId: b.id,
        nombre: b.nombre,
        txid: String(t),
        base: { ahora: ahoraBase, vuelveA: aplicado(ahoraBase, r.base), data: r.base },
        ubicaciones: r.ubicaciones.map((u) => {
          const fila = filaDe.get(u.productoLocalId);
          const ahora = valores(fila);
          return {
            productoLocalId: u.productoLocalId,
            localId: u.localId,
            local: fila?.local?.nombre ?? null,
            ahora,
            vuelveA: aplicado(ahora, u.data),
            vuelveAHeredar: Object.keys(u.data).filter((k) => u.data[k] === null),
            data: u.data,
          };
        }),
      });
    }
  }
  const nombres = await nombresDeQuienAnulo(db, salteados.map((s) => s.posterior?.usuarioId));
  return {
    items,
    salteados: salteados.map((s) => ({ ...s, texto: TEXTO_SALTEO[s.motivo], ...(s.posterior ? { posterior: enTexto(s.posterior, nombres) } : {}) })),
  };
}
