// lib/precios/historialDePrecios.js
//
// LA HISTORIA DE COSTO Y PRECIO DE UN PRODUCTO, Y CÓMO SE VUELVE ATRÁS UN
// CAMBIO (tanda 10 del relevamiento, 2026-12-06; reescrito tras la auditoría
// sobre 10530898).
//
// Lee las dos historias que escriben los triggers —el libro de costos
// (`CostoBaseVersion`, `CostoUbicacionVersion`) y la del precio de venta
// (`PrecioVentaVersion`)— y no escribe nada. Las tres comparten
// `libro_costo_seq`: un solo orden, así que "después" es "con versión mayor".
//
// ── QUÉ VE UNA UBICACIÓN EN EL HISTORIAL ───────────────────────────────────
//
// Lo general (la ficha: costo y venta de ProductoBase) y lo de ESA ubicación
// (su ProductoLocal). Lo de otro local no.
//
// ── VOLVER ATRÁS UN CAMBIO: UNA SOLA REGLA, POR SERIE ─────────────────────
//
// Un cambio es una OPERACIÓN (`editor:…`, `masivo:<id>`, `lista:<id>`,
// `deshacer:…`) o, en el cierre de una recepción, una TRANSACCIÓN (`txid`):
// todo lo que escribió una misma acción. Las dos cosas que lo vuelven atrás
// —deshacer un cambio de precio y anular una recepción— usan la misma regla,
// `restauracionDeVersiones`, mirando cada SERIE por separado: la ficha, y cada
// ubicación (ProductoLocal) del producto, de TODOS los locales.
//
//   · cada serie vuelve al valor de ANTES de la primera versión de la acción
//     en esa serie —el `precioAntes` y el `margenAntes` de la venta, la
//     versión anterior del libro para el costo—, NULL incluido;
//   · si en la FICHA hay una versión posterior de otra acción, el producto no
//     se toca y se dice por qué;
//   · si la hay en una UBICACIÓN —un local se puso después su propio precio—,
//     esa serie conserva lo suyo (el precio; su costo, si nadie lo tocó
//     después, vuelve), se dice en la vista previa, y las demás vuelven igual;
//   · lo que la acción no tocó no se escribe: un local creado después, que
//     hereda de la ficha, sigue heredando y ve la ficha vuelta.
//
// ── POR QUÉ SE ESCRIBE DIRECTO, Y NO POR EL EDITOR ────────────────────────
//
// En `ProductoLocal`, `precio_venta`, `margen` y `precio_costo` en NULL
// significan que la ubicación HEREDA los de la ficha. El editor de producto no
// puede escribir un NULL (para él NULL es "no cambiar") y, cuando lo usa la
// dueña de la ficha, lo que cambia llega a TODAS las ubicaciones
// (`propagarCostoALocales`). Así lo hacía el deshacer
// hasta la auditoría: un local que después se había puesto su propio precio lo
// perdía —aunque la vista previa dijera que lo conservaba, porque el plan solo
// miraba la ficha y el depósito— y un local creado después que heredaba
// quedaba con valores fijos. Por eso el deshacer escribe ahora cada fila con
// el valor que guardó la historia, como ya lo hacía anular una recepción, y la
// ruta que lo hace (`app/api/productos/precios/deshacer`, POST) recalcula el
// plan del producto en su transacción.

import { nombresDeQuienAnulo } from "@/lib/finanzas/pagosProveedoresServer";
import { localPropietarioDelCosto, puedeEditarCosto } from "@/lib/productos/propiedadCosto";
import { SIGUE_AL_DEPOSITO } from "@/lib/precios/reglaDeLaUbicacion";

/** Por qué un producto no se vuelve atrás. */
export const MOTIVO_SALTEO = Object.freeze({
  POSTERIOR: "CAMBIO_POSTERIOR",
  YA_ESTA: "YA_ESTA_COMO_ANTES",
  SIN_HISTORIA: "SIN_HISTORIA_PREVIA",
  NO_EXISTE: "PRODUCTO_NO_EXISTE",
});

export const TEXTO_SALTEO = Object.freeze({
  [MOTIVO_SALTEO.POSTERIOR]: "Después de este cambio alguien volvió a tocar el costo o el precio de este producto: no se deshace, para no pisar ese cambio.",
  [MOTIVO_SALTEO.YA_ESTA]: "Ya tiene el costo y el precio que tenía antes del cambio: no hay nada que deshacer.",
  [MOTIVO_SALTEO.SIN_HISTORIA]: "El libro no tiene el costo de antes de este cambio: no se puede saber a qué volver.",
  [MOTIVO_SALTEO.NO_EXISTE]: "El producto ya no existe.",
});

/** Lo que una ubicación tenía antes de la acción, campo por campo. */
export const ESTADO_UBICACION = Object.freeze({
  HEREDA: "HEREDA_DE_LA_FICHA",
  PROPIO: "PROPIO",
});

/** Lo que dice la vista previa de una ubicación que conserva un cambio posterior. */
export const TEXTO_CONSERVA =
  "Alguien cambió esta ubicación después de la operación: conserva ese cambio y no vuelve a heredar de la ficha.";

/** Lo mismo, por campo: lo que la ubicación conserva. */
export const TEXTO_CONSERVA_CAMPO = Object.freeze({
  venta: "Alguien cambió el precio de esta ubicación después de la operación: conserva ese precio y su margen.",
  costo: "Alguien cambió el costo de esta ubicación después de la operación: conserva ese costo.",
});

const TEXTO_CAMPO = Object.freeze({ venta: "el precio", margen: "el margen", costo: "el costo" });

/** "Vuelve a heredar el precio y el margen de la ficha; vuelve a su costo propio." */
export function textoDeLaUbicacion(estado) {
  if (estado.posterior) return TEXTO_CONSERVA;
  const de = (e) => ["venta", "margen", "costo"].filter((c) => estado[c] === e).map((c) => TEXTO_CAMPO[c]);
  const juntar = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} y ${xs.at(-1)}` : xs[0]);
  const partes = [];
  const hereda = de(ESTADO_UBICACION.HEREDA);
  const propio = de(ESTADO_UBICACION.PROPIO);
  if (hereda.length) partes.push(`vuelve a heredar ${juntar(hereda)} de la ficha`);
  if (propio.length) partes.push(`vuelve a tener ${propio.length > 1 ? "propios" : "propio"} ${juntar(propio)}`);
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

// ── LA REGLA: VOLVER CADA SERIE A COMO ESTABA ANTES DE LA ACCIÓN ───────────

/**
 * Lo que hay que escribir para que UN producto vuelva a como estaba antes de
 * una acción (una operación o una transacción). Puro: recibe TODAS sus
 * versiones, de todas las ubicaciones.
 *
 * @param esDe          `(cambio) => boolean`: si la versión es de la acción.
 * @param versiones     `{ costoBase, costoUbicacion, venta }`.
 * @param conFicha      si se puede volver la ficha (la dueña del costo, o la
 *                      recepción). Sin ficha, las versiones generales no se
 *                      miran ni se escriben.
 * @param soloLocalId   si se da, solo la ubicación de ese local (un local que
 *                      no administra la ficha solo vuelve lo suyo).
 * @param conCostoDeUbicacion  si el costo de las ubicaciones se vuelve.
 *
 * @returns null si la acción no tocó nada de lo que se mira;
 *   `{ vuelve: false, motivo, posterior? }` si la ficha no puede volver;
 *   `{ vuelve: true, base, ubicaciones, conservan }`: `base` los campos de la
 *   ficha; `ubicaciones` `[{ productoLocalId, localId, data, estado }]`, con
 *   `estado` lo que cada campo tenía antes (heredaba o propio); `conservan`
 *   `[{ productoLocalId, localId, campo, posterior }]`, lo de una ubicación
 *   que alguien cambió después —su precio o su costo— y no se toca.
 */
export function restauracionDeVersiones({ esDe, versiones, conFicha = true, soloLocalId = null, conCostoDeUbicacion = true }) {
  const todos = cambiosDelProducto(versiones);
  const seMira = (c) => (c.alcance === "general" ? conFicha : soloLocalId === null || Number(c.localId) === Number(soloLocalId));
  const cambios = todos.filter(seMira);
  const deLaAccion = cambios.filter(esDe);
  if (!deLaAccion.length) return null;

  // Una SERIE es una historia: el costo de la ficha, su venta (con el
  // margen), y el costo y la venta de cada ubicación. Un local que después se
  // puso su precio conserva el precio, y su costo —que nadie tocó después—
  // vuelve igual.
  const general = (c) => c.alcance === "general";
  const clave = (c) => `${general(c) ? "g" : c.productoLocalId}:${c.campo}`;
  // La primera versión de la acción en cada serie, y la primera posterior de
  // otra acción en esa misma serie.
  const primeraDe = new Map();
  for (const c of deLaAccion) if (!primeraDe.has(clave(c))) primeraDe.set(clave(c), big(c.version));
  const posteriorDe = new Map();
  for (const c of cambios) {
    const k = clave(c);
    const desde = primeraDe.get(k);
    if (desde === undefined || posteriorDe.has(k)) continue;
    if (big(c.version) > desde && !esDe(c)) posteriorDe.set(k, c);
  }
  const posteriorEnLaFicha = [...posteriorDe.entries()].filter(([k]) => k.startsWith("g:")).map(([, c]) => c);
  if (posteriorEnLaFicha.length) {
    const primera = posteriorEnLaFicha.sort((a, b) => (big(a.version) < big(b.version) ? -1 : 1))[0];
    return { vuelve: false, motivo: MOTIVO_SALTEO.POSTERIOR, posterior: primera };
  }

  const base = {};
  const porUbicacion = new Map();
  const conservan = new Map();
  const margenCambio = new Set();
  const margenDeAntes = new Map();
  const vacio = (x) => x === null || x === undefined || Number(x) === 0;
  const { HEREDA, PROPIO } = ESTADO_UBICACION;
  // En orden de versión: la primera de cada serie es la que guarda el antes.
  for (const c of deLaAccion) {
    const k = clave(c);
    if (!general(c) && posteriorDe.has(k)) {
      if (!conservan.has(k)) conservan.set(k, { productoLocalId: c.productoLocalId, localId: c.localId, campo: c.campo, posterior: posteriorDe.get(k) });
      continue;
    }
    let u = null;
    if (!general(c)) {
      const pl = c.productoLocalId;
      if (!porUbicacion.has(pl)) porUbicacion.set(pl, { productoLocalId: pl, localId: c.localId, data: {}, estado: { venta: null, margen: null, costo: null } });
      u = porUbicacion.get(pl);
    }
    const data = u ? u.data : base;
    if (c.campo === "costo") {
      if (u && !conCostoDeUbicacion) continue;
      if (u ? u.estado.costo !== null : "precio_costo" in data) continue;
      // Sin versión anterior de la ficha no se sabe a qué costo volver; en una
      // ubicación, sin versión anterior es que heredaba (NULL).
      if (c.antes === null && !u) return { vuelve: false, motivo: MOTIVO_SALTEO.SIN_HISTORIA };
      data.precio_costo = c.antes;
      if (u) u.estado.costo = c.antes === null ? HEREDA : PROPIO;
    } else {
      // El margen vuelve si CUALQUIER versión de la acción en la serie lo
      // cambió —el editor escribe el precio y, en otra versión de la misma
      // operación, alinea el margen—, al de antes de la primera.
      if (!igual(c.margenAntes, c.margenDespues)) margenCambio.add(k);
      if (u ? u.estado.venta !== null : "precio_venta" in data) continue;
      data.precio_venta = c.antes;
      margenDeAntes.set(k, c.margenAntes);
      if (u) {
        u.estado.venta = vacio(c.antes) ? HEREDA : PROPIO;
        u.estado.margen = c.margenAntes == null ? HEREDA : PROPIO;
      }
    }
  }
  for (const k of margenCambio) {
    const [quien] = k.split(":");
    if (quien === "g") base.margen = margenDeAntes.get(k);
    else porUbicacion.get(Number(quien)).data.margen = margenDeAntes.get(k);
  }
  const porLocal = (a, b) => a.localId - b.localId || (a.campo < b.campo ? -1 : 1);
  return {
    vuelve: true,
    base,
    ubicaciones: [...porUbicacion.values()].sort(porLocal),
    conservan: [...conservan.values()].sort(porLocal),
  };
}

/** La restauración de lo que escribió la transacción `txid` (anular una recepción). */
export function restauracionDeUnaTransaccion({ txid, costoBase = [], costoUbicacion = [], venta = [] }) {
  const t = String(txid);
  return restauracionDeVersiones({ esDe: (c) => c.txid === t, versiones: { costoBase, costoUbicacion, venta } });
}

// ── LO QUE SE LEE DE LA BASE ───────────────────────────────────────────────

const SELECT_COSTO_BASE = { version: true, productoBaseId: true, tipo: true, precioCosto: true, camposCambiados: true, usuarioId: true, origen: true, operacion: true, instante: true };
const SELECT_COSTO_UBICACION = { ...SELECT_COSTO_BASE, productoLocalId: true, localId: true };
const SELECT_VENTA = {
  version: true, productoBaseId: true, productoLocalId: true, localId: true, precioAntes: true, precioDespues: true,
  margenAntes: true, margenDespues: true, usuarioId: true, origen: true, operacion: true, instante: true,
};
const SELECT_CON_TXID = { txid: true };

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
  return agruparPorProducto(productoBaseIds, { costoBase, costoUbicacion, venta });
}

/** TODAS las versiones de estos productos, de todas las ubicaciones. */
async function todasLasVersiones(db, productoBaseIds, { conTxid = false } = {}) {
  const extra = conTxid ? SELECT_CON_TXID : {};
  const deEstos = { productoBaseId: { in: productoBaseIds } };
  const [costoBase, costoUbicacion, venta] = await Promise.all([
    db.costoBaseVersion.findMany({ where: deEstos, select: { ...SELECT_COSTO_BASE, ...extra } }),
    db.costoUbicacionVersion.findMany({ where: deEstos, select: { ...SELECT_COSTO_UBICACION, ...extra } }),
    db.precioVentaVersion.findMany({ where: deEstos, select: { ...SELECT_VENTA, ...extra } }),
  ]);
  return agruparPorProducto(productoBaseIds, { costoBase, costoUbicacion, venta });
}

function agruparPorProducto(ids, { costoBase, costoUbicacion, venta }) {
  const porProducto = new Map(ids.map((id) => [id, { costoBase: [], costoUbicacion: [], venta: [] }]));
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
  const todos = cambiosDelProducto(porProducto.get(productoBaseId)).reverse();
  const cambios = todos.slice(0, limite);
  const nombres = await nombresDeQuienAnulo(db, cambios.map((c) => c.usuarioId));
  // Los más viejos que el tope quedan afuera y SE DICE cuántos (2026-12-10).
  const afuera = todos.length - cambios.length;
  return {
    producto: { id: base.id, nombre: base.nombre },
    localId,
    cambios: cambios.map((c) => enTexto(c, nombres)),
    total: todos.length,
    ...(afuera > 0 ? { recorte: { mostrados: cambios.length, quedaronAfuera: afuera, aviso: `Van los ${cambios.length} cambios más nuevos de ${todos.length}: quedaron afuera ${afuera} más viejos.` } } : {}),
  };
}

// ── DE LA REGLA A LO QUE SE MUESTRA Y SE ESCRIBE ───────────────────────────

const valores = (f) => ({ costo: num(f?.precio_costo), venta: num(f?.precio_venta), margen: num(f?.margen) });
const aplicado = (ahora, data) => ({
  costo: "precio_costo" in data ? num(data.precio_costo) : ahora.costo,
  venta: "precio_venta" in data ? num(data.precio_venta) : ahora.venta,
  margen: "margen" in data ? num(data.margen) : ahora.margen,
});
const cambia = (ahora, vuelveA) => !igual(ahora.costo, vuelveA.costo) || !igual(ahora.venta, vuelveA.venta) || !igual(ahora.margen, vuelveA.margen);

/**
 * De una restauración a lo que se muestra y se escribe: la ficha y cada
 * ubicación con su valor de ahora, al que vuelve, lo que vuelve a heredar y el
 * texto; las que conservan un cambio posterior, con su texto. Solo quedan las
 * filas que de verdad cambian. `null` si no cambia nada (ya está como antes).
 */
function itemDeLaRestauracion(r, { base, filaDe, nombreDeLocal }) {
  const ahoraBase = valores(base);
  const vueltaBase = aplicado(ahoraBase, r.base);
  const ubicaciones = r.ubicaciones
    .map((u) => {
      const fila = filaDe.get(u.productoLocalId);
      const ahora = valores(fila);
      const vuelveA = aplicado(ahora, u.data);
      return {
        productoLocalId: u.productoLocalId,
        localId: u.localId,
        local: nombreDeLocal.get(u.localId) ?? null,
        ahora,
        vuelveA,
        vuelveAHeredar: Object.keys(u.data).filter((k) => u.data[k] === null),
        data: u.data,
        venta: u.estado.venta,
        margen: u.estado.margen,
        costo: u.estado.costo,
        texto: textoDeLaUbicacion(u.estado),
        cambia: fila ? cambia(ahora, vuelveA) || Object.keys(u.data).some((k) => u.data[k] === null && fila[k] != null) : false,
      };
    })
    .filter((u) => u.cambia)
    .map(({ cambia: _c, ...u }) => u);
  const fichaCambia = cambia(ahoraBase, vueltaBase);
  if (!fichaCambia && !ubicaciones.length) return null;
  return {
    base: { ahora: ahoraBase, vuelveA: vueltaBase, data: fichaCambia ? r.base : {} },
    ubicaciones,
    conservan: r.conservan.map((u) => ({
      productoLocalId: u.productoLocalId,
      localId: u.localId,
      local: nombreDeLocal.get(u.localId) ?? null,
      campo: u.campo,
      conservaCambioPosterior: true,
      texto: TEXTO_CONSERVA_CAMPO[u.campo] ?? TEXTO_CONSERVA,
      posterior: { version: u.posterior.version, operacion: u.posterior.operacion ?? null },
    })),
  };
}

async function filasYNombres(db, ids) {
  const filas = await db.productoLocal.findMany({
    where: { baseId: { in: ids } },
    select: { id: true, baseId: true, localId: true, precio_costo: true, precio_venta: true, margen: true, local: { select: { nombre: true } } },
  });
  return {
    filaDe: new Map(filas.map((f) => [f.id, f])),
    filasDe: (baseId) => filas.filter((f) => f.baseId === baseId),
    nombreDeLocal: new Map(filas.map((f) => [f.localId, f.local?.nombre ?? null])),
  };
}

async function salteadosEnTexto(db, salteados) {
  const nombres = await nombresDeQuienAnulo(db, salteados.map((s) => s.posterior?.usuarioId));
  return salteados.map((s) => ({ ...s, texto: TEXTO_SALTEO[s.motivo], ...(s.posterior ? { posterior: enTexto(s.posterior, nombres) } : {}) }));
}

// ── EL DESHACER DE UNA OPERACIÓN ───────────────────────────────────────────

/**
 * El plan de deshacer una operación desde la ubicación `localId`. No escribe.
 *
 * La dueña de la ficha (`puedeEditarCosto`) vuelve la ficha y TODAS las
 * ubicaciones que la operación tocó; un local, solo la suya y sin el costo.
 *
 * `items`: por producto, lo que ve la ubicación que opera (`actual`, `vuelveA`,
 * `tocaCosto`), la ficha (`base`), cada ubicación que vuelve (`ubicaciones`) y
 * las que conservan un cambio posterior (`conservan`). `salteados`: lo que no
 * se deshace, con el motivo. `enOtrasUbicaciones`: cuántos productos tocó la
 * operación SOLO en lo que esta ubicación no puede volver.
 *
 * `productoBaseIds`: limitarlo a esos productos (el POST, uno por vez).
 */
export async function planDelDeshacer(db, { operacion, grupoId, localId, depositoLocalId, productoBaseIds = null }) {
  const deLaOperacion = { operacion, ...(productoBaseIds ? { productoBaseId: { in: productoBaseIds } } : {}) };
  const [enVenta, enCostoBase, enCostoUbicacion] = await Promise.all([
    db.precioVentaVersion.findMany({ where: deLaOperacion, select: { productoBaseId: true }, distinct: ["productoBaseId"] }),
    db.costoBaseVersion.findMany({ where: deLaOperacion, select: { productoBaseId: true }, distinct: ["productoBaseId"] }),
    db.costoUbicacionVersion.findMany({ where: deLaOperacion, select: { productoBaseId: true }, distinct: ["productoBaseId"] }),
  ]);
  const tocados = [...new Set([...enVenta, ...enCostoBase, ...enCostoUbicacion].map((f) => f.productoBaseId))].sort((a, b) => a - b);
  const vacio = { encontrada: false, items: [], salteados: [], enOtrasUbicaciones: 0 };
  if (!tocados.length) return vacio;

  const bases = await db.productoBase.findMany({
    where: { id: { in: tocados }, grupoId },
    select: { id: true, nombre: true, precio_costo: true, precio_venta: true, margen: true, creadoEnLocalId: true },
    orderBy: { id: "asc" },
  });
  // Lo de otro grupo no existe para esta ubicación: ni se nombra.
  if (!bases.length) return vacio;
  const ids = bases.map((b) => b.id);
  const porProducto = await todasLasVersiones(db, ids);
  const { filaDe, filasDe, nombreDeLocal } = await filasYNombres(db, ids);

  const items = [];
  const salteados = [];
  let enOtrasUbicaciones = 0;
  for (const b of bases) {
    const administra = puedeEditarCosto(localId, b.creadoEnLocalId, depositoLocalId);
    const r = restauracionDeVersiones({
      esDe: (c) => c.operacion === operacion,
      versiones: porProducto.get(b.id),
      conFicha: administra,
      soloLocalId: administra ? null : localId,
      conCostoDeUbicacion: administra,
    });
    if (r === null) {
      enOtrasUbicaciones += 1;
      continue;
    }
    if (!r.vuelve) {
      salteados.push({ productoId: b.id, nombre: b.nombre, motivo: r.motivo, ...(r.posterior ? { posterior: r.posterior } : {}) });
      continue;
    }
    const item = itemDeLaRestauracion(r, { base: b, filaDe, nombreDeLocal });
    if (!item) {
      // Nada cambia: ya está como antes. Si es porque la ubicación que opera
      // conserva un cambio posterior, se dice eso.
      const propia = r.conservan.find((u) => Number(u.localId) === Number(localId));
      salteados.push(
        propia
          ? { productoId: b.id, nombre: b.nombre, motivo: MOTIVO_SALTEO.POSTERIOR, posterior: propia.posterior }
          : { productoId: b.id, nombre: b.nombre, motivo: MOTIVO_SALTEO.YA_ESTA }
      );
      continue;
    }
    // El local que vuelve a no tener margen seguía al depósito, y vuelve a seguirlo
    // entero: también se le saca el recargo que se haya puesto. El dueño de la ficha
    // no sigue a nadie, y conserva el suyo.
    const dueno = localPropietarioDelCosto(b.creadoEnLocalId, depositoLocalId);
    for (const u of item.ubicaciones) {
      if (u.data.margen === null && Number(u.localId) !== Number(dueno)) u.data = { ...u.data, ...SIGUE_AL_DEPOSITO };
    }
    // Lo que ve la ubicación que opera: su fila y, si no tiene valor, la ficha.
    const propia = filasDe(b.id).find((f) => Number(f.localId) === Number(localId));
    const suya = item.ubicaciones.find((u) => Number(u.localId) === Number(localId));
    const ahoraPropia = valores(propia);
    const vueltaPropia = suya ? suya.vuelveA : ahoraPropia;
    const efectivo = (u, g) => ({ costo: u.costo ?? g.costo, venta: u.venta ?? g.venta, margen: u.margen ?? g.margen });
    const actual = efectivo(ahoraPropia, item.base.ahora);
    const vuelveA = efectivo(vueltaPropia, item.base.vuelveA);
    items.push({
      productoId: b.id,
      nombre: b.nombre,
      actual,
      vuelveA,
      tocaCosto: !igual(actual.costo, vuelveA.costo),
      ...item,
    });
  }
  return { encontrada: true, items, salteados: await salteadosEnTexto(db, salteados), enOtrasUbicaciones };
}

/**
 * La huella del plan: lo que, si cambia entre la previsualización y la
 * confirmación, hace que no se aplique. Cada producto con lo que se ve, la
 * ficha y cada ubicación (ahora y a lo que vuelve), y las que conservan; cada
 * salteado con su motivo y el cambio que lo frena.
 */
export function huellaDelDeshacer(plan) {
  return {
    items: plan.items.map(huellaDeUnItem),
    salteados: plan.salteados.map((s) => [s.productoId, s.motivo, s.posterior?.version ?? null]),
    enOtrasUbicaciones: plan.enOtrasUbicaciones,
  };
}

/** La huella de un producto del plan: la que el POST compara antes de escribirlo. */
export function huellaDeUnItem(i) {
  return [
    i.productoId,
    [i.base.ahora, i.base.vuelveA],
    (i.ubicaciones ?? []).map((u) => [u.productoLocalId, u.ahora, u.vuelveA, u.venta, u.margen, u.costo]),
    (i.conservan ?? []).map((u) => [u.productoLocalId, u.campo ?? null, u.posterior?.version ?? null]),
  ];
}

// ── VOLVER LO QUE ESCRIBIÓ UNA TRANSACCIÓN (anular una recepción, 2026-12-07) ──
//
// El cierre de una recepción no declara operación: el costo lo escribe
// `actualizarCostoRealProducto` y el libro lo anota con origen COMPRA_PROVEEDOR,
// la referencia del pedido y el `txid` de esa transacción. Lo que una
// recepción cambió es, entonces, todo lo que escribió ESE txid, y vuelve con la
// misma regla que el deshacer (`restauracionDeVersiones`).

/**
 * LO QUE VUELVE, PRODUCTO POR PRODUCTO, de lo que escribieron estas
 * transacciones en el grupo. No escribe.
 *
 * `items`: `{ productoId, nombre, txid, base: { ahora, vuelveA, data },
 * ubicaciones: [{ productoLocalId, localId, local, ahora, vuelveA,
 * vuelveAHeredar, data }], conservan }`. `salteados`: los que no vuelven, con
 * el motivo y el cambio posterior que lo frena.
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
  const porProducto = await todasLasVersiones(db, ids, { conTxid: true });
  const { filaDe, nombreDeLocal } = await filasYNombres(db, ids);

  const items = [];
  const salteados = [];
  for (const b of bases) {
    // Con varias transacciones, cada una sobre lo suyo: hoy una recepción es una.
    for (const t of ts) {
      const r = restauracionDeUnaTransaccion({ txid: t, ...porProducto.get(b.id) });
      if (r === null) continue;
      if (!r.vuelve) {
        salteados.push({ productoId: b.id, nombre: b.nombre, motivo: r.motivo, ...(r.posterior ? { posterior: r.posterior } : {}) });
        continue;
      }
      const item = itemDeLaRestauracion(r, { base: b, filaDe, nombreDeLocal });
      if (!item) continue;
      items.push({ productoId: b.id, nombre: b.nombre, txid: String(t), ...item });
    }
  }
  return { items, salteados: await salteadosEnTexto(db, salteados) };
}
