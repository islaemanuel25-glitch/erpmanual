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
      usuarioId: v.usuarioId ?? null,
      origen: v.origen,
      operacion: v.operacion ?? null,
      instante: v.instante,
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
export function planDelProducto({ operacion, versiones, actual, administraCosto }) {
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

  // Lo que se ve en la ubicación es su propio valor y, si no tiene, el general.
  const efectivo = (propio, general) => (propio ?? general);
  const ahora = { costo: efectivo(actual.costoUbicacion, actual.costoGeneral), venta: efectivo(actual.ventaUbicacion, actual.ventaGeneral) };
  const antes = { costo: efectivo(costoUbicacion.valor, costoGeneral.valor), venta: efectivo(ventaUbicacion.valor, ventaGeneral.valor) };
  // Un local que no administra el costo no lo vuelve atrás: solo su precio.
  const tocaCosto = administraCosto && !igual(ahora.costo, antes.costo);
  const tocaVenta = !igual(ahora.venta, antes.venta);
  if (!tocaCosto && !tocaVenta) return { deshace: false, motivo: MOTIVO_SALTEO.YA_ESTA };
  return {
    deshace: true,
    actual: ahora,
    vuelveA: { costo: tocaCosto ? antes.costo : ahora.costo, venta: antes.venta },
    tocaCosto,
    ...(administraCosto || igual(ahora.costo, antes.costo) ? {} : { costoNoSeToca: antes.costo }),
  };
}

// ── LO QUE SE LEE DE LA BASE ───────────────────────────────────────────────

const SELECT_COSTO_BASE = { version: true, productoBaseId: true, tipo: true, precioCosto: true, camposCambiados: true, usuarioId: true, origen: true, operacion: true, instante: true };
const SELECT_COSTO_UBICACION = { ...SELECT_COSTO_BASE, productoLocalId: true, localId: true };
const SELECT_VENTA = { version: true, productoBaseId: true, productoLocalId: true, localId: true, precioAntes: true, precioDespues: true, usuarioId: true, origen: true, operacion: true, instante: true };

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
    select: { id: true, nombre: true, precio_costo: true, precio_venta: true, creadoEnLocalId: true },
  });
  // Lo de otro grupo no existe para esta ubicación: ni se nombra.
  if (!bases.length) return { encontrada: false, items: [], salteados: [], enOtrasUbicaciones: 0 };
  const ids = bases.map((b) => b.id);
  const ubicaciones = await db.productoLocal.findMany({
    where: { baseId: { in: ids }, localId },
    select: { baseId: true, precio_costo: true, precio_venta: true },
  });
  const ubicacionDe = new Map(ubicaciones.map((u) => [u.baseId, u]));
  const porProducto = await versionesQueVe(db, ids, localId);

  const items = [];
  const salteados = [];
  let enOtrasUbicaciones = 0;
  for (const b of bases) {
    const u = ubicacionDe.get(b.id);
    const plan = planDelProducto({
      operacion,
      versiones: porProducto.get(b.id),
      actual: {
        costoGeneral: num(b.precio_costo),
        ventaGeneral: num(b.precio_venta),
        costoUbicacion: num(u?.precio_costo),
        ventaUbicacion: num(u?.precio_venta),
      },
      administraCosto: puedeEditarCosto(localId, b.creadoEnLocalId, depositoLocalId),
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
    items: plan.items.map((i) => [i.productoId, i.actual.costo, i.actual.venta, i.vuelveA.costo, i.vuelveA.venta, i.tocaCosto]),
    salteados: plan.salteados.map((s) => [s.productoId, s.motivo, s.posterior?.version ?? null]),
    enOtrasUbicaciones: plan.enOtrasUbicaciones,
  };
}
