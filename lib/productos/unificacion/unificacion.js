// lib/productos/unificacion/unificacion.js
//
// UNIFICAR PRODUCTOS DUPLICADOS EN UNO PRINCIPAL, Y DESHACERLO (2026-12-08).
// Puro: recibe la foto que arma `unificacionServer.js` y decide qué se escribe.
// Lo usan `unificar_productos` y `deshacer_unificacion` del MCP.
//
// ── CÓMO GUARDA HOY EL ERP, QUE ES LO QUE MANDA ────────────────────────────
//
// · `StockLocal.cantidad` cuenta UNIDADES en toda ubicación (sueltos, si el
//   producto los tiene). Por eso unificar SUMA UNIDADES, nunca bultos: +40 y
//   −40 dan 0. Un factor de pack distinto no cambia la suma; la previsualización
//   lo marca porque cambia cuántos bultos se leen.
// · Lo que no se cuenta en la misma escala no se suma: kilo contra unidad, un
//   fiambre que el depósito cuenta en piezas contra uno que no, sueltos por
//   unidad distintos. Ahí no se unifica.
// · Costo y precio de un pack o cajón están POR BULTO (`factorDeUnidad`). Tomar
//   el costo o el precio de un duplicado con otro factor conserva el valor POR
//   UNIDAD: se divide por su factor y se multiplica por el del principal.
// · Códigos de barras: la ficha tiene DOS (principal y secundario) y cada
//   ubicación un código propio. No hay tabla de códigos alternativos. Lo que no
//   entra se lista y se pide elegir; los duplicados se quedan sin códigos.
//
// ── LO QUE NO SE TOCA ──────────────────────────────────────────────────────
//
// Ventas, compras, transferencias, recepciones, pedidos y movimientos: siguen
// apuntando al producto con el que se hicieron. El duplicado se desactiva, no se
// borra. La marca "unificado en #principal" es la fila de la Bitácora, con
// fecha, usuario y motivo: es el único lugar donde vive (un hecho, una columna).

import { createHash } from "node:crypto";

import { esFiambreFijo, fromUnidades } from "../../conversiones/stock.js";
import { REGLA_MARGEN, factorDeUnidad } from "../../precios/recargoFijoUnidad.js";
import { precioDeLaUbicacion } from "../../precios/precioDeLaUbicacion.js";
import { SIGUE_AL_DEPOSITO } from "../../precios/reglaDeLaUbicacion.js";
import { esProductoDeDeposito, puedeEditarBaseProducto } from "../propiedadCosto.js";
import { estable } from "../../proveedores/identidad/correccionDeCodigos.js";
import { normalizarCodigoPropio } from "../codigoBarraPropio.js";

export const MAX_DUPLICADOS = 10;

/** Lo que se puede elegir conservar de un duplicado; por defecto, todo del principal. */
export const CAMPOS_A_CONSERVAR = Object.freeze(["costo", "precio", "margen", "categoria", "proveedores", "limites", "nombre"]);

const r2 = (x) => Math.round((Number(x) + Number.EPSILON) * 100) / 100;
const r3 = (x) => Math.round((Number(x) + Number.EPSILON) * 1000) / 1000;
const num = (v) => (v === null || v === undefined || v === "" ? null : Number(v));
/** ¿Es un valor propio de verdad? Nulo y cero son "hereda" (`precioDeLaUbicacion`). */
const propio = (v) => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v)) && Number(v) !== 0;
const sha = (texto) => createHash("sha256").update(texto).digest("hex");
const iguales = (a, b) => estable(a ?? null) === estable(b ?? null);
const nombreDe = (p, id) => (p?.base?.nombre ? `«${p.base.nombre}» (#${p.base.id})` : `#${id}`);

export const TEXTO_UNIFICACION = Object.freeze({
  NO_EXISTE: (id) => `El producto #${id} no existe en tu empresa.`,
  SIN_DUPLICADOS: "Falta al menos un duplicado.",
  DEMASIADOS: `Se unifican hasta ${MAX_DUPLICADOS} duplicados por llamada.`,
  REPETIDO: (id) => `El producto #${id} está dos veces (o es el principal y un duplicado a la vez).`,
  PRINCIPAL_INACTIVO: (n) => `${n} está inactivo: el principal tiene que estar activo.`,
  YA_UNIFICADO: (n, en, op) => `${n} ya está unificado en #${en} (${op}): deshacé esa unificación primero.`,
  ABSORBIO: (n, ids) => `${n} absorbió a ${ids.map((x) => `#${x}`).join(", ")}: deshacé esa unificación o unificá esos productos directamente en el principal.`,
  COMBO: (n) => `${n} es un combo: no tiene stock propio y no se unifica.`,
  NO_ES_DUENO: (n) => `${n}: su ficha la administra otra ubicación; la unificación la hace quien administra las fichas (el depósito, o el local que las creó).`,
  KILO: (n, p) => `${n} se mide en kilos y ${p} no (o al revés): kilo contra unidad no se suma, no se unifica.`,
  FIAMBRE: (n, p) => `${n} y ${p} no se cuentan igual en el depósito (uno en piezas, el otro en kilos): no se unifica.`,
  SUELTOS: (n, p) => `${n} y ${p} cuentan sueltos distintos por unidad: el stock está en otra escala, no se unifica.`,
  MODALIDAD: (n, p) => `${n} y ${p} son de distinta modalidad (importe variable contra producto normal): no se unifica.`,
  FACTOR: (n, fd, fp) => `${n} viene en bultos de ${fd} y el principal de ${fp}: se suman UNIDADES, no bultos.`,
  NO_SE_VE: (n, local) => `El principal es un producto propio de otra ubicación y ${n} tiene stock o ficha en ${local}: ahí el principal no se ve. Elegí como principal uno del depósito.`,
  CONSERVAR: (campo, id) => `conservar.${campo} tiene que ser el id del principal o de un duplicado: #${id} no es ninguno.`,
  TRANSITO: (n, local) => `${n} tiene mercadería en tránsito en ${local}: recibí o cancelá esa transferencia antes.`,
  CONTROL: (local, id) => `Hay un Control de stock abierto en ${local} (#${id}) y la unificación mueve stock ahí: cerralo antes.`,
  CODIGOS_NO_ENTRAN: (todos) =>
    `Entre el principal y los duplicados hay ${todos.length} códigos de barras distintos (${todos.join(", ")}) y la ficha guarda dos (principal y secundario); el ERP no tiene códigos alternativos. Elegí cuáles quedan con codigosDeBarras (el primero es el principal); los demás se pierden.`,
  CODIGO_ELEGIDO: (c) => `El código ${c} no es de ninguno de estos productos.`,
  PROPIO_NO_ENTRA: (local, cs) =>
    `En ${local} hay dos códigos propios distintos (${cs.join(", ")}) y cada ubicación guarda uno. Elegí cuál queda con codigosPropios.`,
});

// ── LA FOTO DE UN PRODUCTO ─────────────────────────────────────────────────

/** La escala en que se cuenta el stock: si difiere, no se suma. */
function escala(base) {
  return {
    kilo: String(base.unidad_medida) === "kg",
    fiambrePieza: esFiambreFijo(base),
    sueltos: Number(base.sueltos_por_unidad ?? 1) || 1,
    modalidad: base.modalidad ?? "NORMAL",
  };
}

/** Los códigos globales válidos de una ficha, sin repetir. */
const codigosDe = (base) => [...new Set([normalizarCodigoPropio(base.codigo_barra), normalizarCodigoPropio(base.codigo_barra_secundario)].filter(Boolean))];

/** Un monto por bulto de un producto pasado al bulto de otro, conservando el valor por unidad. */
export function montoEnOtroFactor(monto, { desde, hacia }) {
  if (!propio(monto)) return null;
  const fd = factorDeUnidad(desde.unidad_medida, desde.factor_pack);
  const fh = factorDeUnidad(hacia.unidad_medida, hacia.factor_pack);
  return r2((Number(monto) / fd) * fh);
}

/** Un monto por unidad y por bulto, para mostrar. */
function porUnidadYBulto(monto, base) {
  if (monto == null) return null;
  const f = factorDeUnidad(base.unidad_medida, base.factor_pack);
  return { unidad: r2(Number(monto) / f), bulto: r2(Number(monto)) };
}

/** El stock en unidades partido en bultos y sueltas con el factor del principal. */
export function stockEnBultos(cantidad, base) {
  const p = fromUnidades({ unidades: Number(cantidad ?? 0), factorPack: factorDeUnidad(base.unidad_medida, base.factor_pack), sueltosPorUnidad: base.sueltos_por_unidad });
  return { unidades: r3(cantidad ?? 0), bultos: p.bultos, sueltas: p.sueltas };
}

// ── LOS BLOQUEOS ───────────────────────────────────────────────────────────

/** Los documentos abiertos de un duplicado, cada uno con su texto para resolverlo. */
export function pendientesDelDuplicado(prod) {
  const n = nombreDe(prod, prod?.base?.id);
  const d = prod.documentos ?? {};
  const out = [];
  for (const p of d.pedidosProveedor ?? []) out.push({ productoId: prod.base.id, tipo: "pedido_proveedor", id: p.id, texto: `${n}: pedido a proveedor #${p.id} abierto (${p.estado}). Recibilo o anulalo.` });
  for (const p of d.pedidosDeposito ?? []) out.push({ productoId: prod.base.id, tipo: "pedido_deposito", id: p.id, texto: `${n}: pedido al depósito #${p.id} abierto (${p.estado}${p.local ? `, de ${p.local}` : ""}). Terminalo o cancelalo.` });
  for (const t of d.transferencias ?? []) out.push({ productoId: prod.base.id, tipo: "transferencia", id: t.id, texto: `${n}: transferencia #${t.id} ${t.origen} → ${t.destino} sin recibir (${t.estado}). Recibila o cancelala.` });
  for (const r of d.recepciones ?? []) out.push({ productoId: prod.base.id, tipo: "recepcion_preparada", id: r.id, texto: `${n}: recepción preparada #${r.id} del pedido #${r.pedidoId}. Confirmala o borrala.` });
  for (const v of d.ventasEnEspera ?? []) out.push({ productoId: prod.base.id, tipo: "venta_en_espera", id: v.id, texto: `${n}: venta en espera #${v.id} en ${v.local}. Cobrala o descartala.` });
  for (const c of d.combos ?? []) out.push({ productoId: prod.base.id, tipo: "combo", id: c.id, texto: `${n}: es componente del combo «${c.nombre}» en ${c.local}. Sacalo del combo primero.` });
  return out;
}

// ── EL PLAN ────────────────────────────────────────────────────────────────

/**
 * Qué pasa si se unifican los duplicados en el principal.
 *
 * @param productos Map(id → foto) de `unificacionServer.foto`.
 * @returns `{ sePuede, bloqueos, pendientes, avisos, ubicaciones, codigos, escritura, huella, ... }`.
 */
export function planificarUnificacion({
  principalId,
  duplicadoIds = [],
  conservar = {},
  codigosDeBarras = null,
  codigosPropios = null,
  productos,
  operandoEnLocalId = null,
  depositoLocalId = null,
}) {
  const bloqueos = [];
  const avisos = [];
  const pid = Number(principalId);
  const dids = duplicadoIds.map(Number);
  const vacio = (extra = {}) => ({ sePuede: false, bloqueos, pendientes: [], avisos, ubicaciones: [], codigos: null, huella: null, escritura: null, ...extra });

  if (!dids.length) bloqueos.push(TEXTO_UNIFICACION.SIN_DUPLICADOS);
  if (dids.length > MAX_DUPLICADOS) bloqueos.push(TEXTO_UNIFICACION.DEMASIADOS);
  const vistos = new Set([pid]);
  for (const d of dids) {
    if (vistos.has(d)) bloqueos.push(TEXTO_UNIFICACION.REPETIDO(d));
    vistos.add(d);
  }
  const principal = productos.get(pid);
  if (!principal) bloqueos.push(TEXTO_UNIFICACION.NO_EXISTE(pid));
  const duplicados = [];
  for (const d of [...new Set(dids)].filter((x) => x !== pid)) {
    const p = productos.get(d);
    if (!p) bloqueos.push(TEXTO_UNIFICACION.NO_EXISTE(d));
    else duplicados.push(p);
  }
  if (bloqueos.length || !principal) return vacio();

  const P = principal.base;
  const nP = nombreDe(principal, pid);
  if (!P.activo) bloqueos.push(TEXTO_UNIFICACION.PRINCIPAL_INACTIVO(nP));
  for (const prod of [principal, ...duplicados]) {
    const n = nombreDe(prod, prod.base.id);
    if (prod.base.es_combo) bloqueos.push(TEXTO_UNIFICACION.COMBO(n));
    if (prod.unificacion?.absorbidoEn) bloqueos.push(TEXTO_UNIFICACION.YA_UNIFICADO(n, prod.unificacion.absorbidoEn.principalId, prod.unificacion.absorbidoEn.operacion));
    if (!puedeEditarBaseProducto(operandoEnLocalId, prod.base.creadoEnLocalId, depositoLocalId)) bloqueos.push(TEXTO_UNIFICACION.NO_ES_DUENO(n));
  }
  const eP = escala(P);
  for (const prod of duplicados) {
    const D = prod.base;
    const n = nombreDe(prod, D.id);
    if ((prod.unificacion?.absorbio ?? []).length) bloqueos.push(TEXTO_UNIFICACION.ABSORBIO(n, prod.unificacion.absorbio));
    const eD = escala(D);
    if (eD.kilo !== eP.kilo) bloqueos.push(TEXTO_UNIFICACION.KILO(n, nP));
    else if (eD.fiambrePieza !== eP.fiambrePieza) bloqueos.push(TEXTO_UNIFICACION.FIAMBRE(n, nP));
    if (eD.sueltos !== eP.sueltos) bloqueos.push(TEXTO_UNIFICACION.SUELTOS(n, nP));
    if (eD.modalidad !== eP.modalidad) bloqueos.push(TEXTO_UNIFICACION.MODALIDAD(n, nP));
    const fd = factorDeUnidad(D.unidad_medida, D.factor_pack);
    const fp = factorDeUnidad(P.unidad_medida, P.factor_pack);
    if (fd !== fp && !eD.kilo && !eP.kilo) avisos.push(TEXTO_UNIFICACION.FACTOR(n, fd, fp));
  }

  // De quién se toma cada campo: el principal por defecto.
  const fuente = {};
  for (const campo of CAMPOS_A_CONSERVAR) {
    const id = conservar?.[campo] == null ? pid : Number(conservar[campo]);
    const prod = id === pid ? principal : duplicados.find((d) => d.base.id === id);
    if (!prod) bloqueos.push(TEXTO_UNIFICACION.CONSERVAR(campo, conservar[campo]));
    fuente[campo] = prod ?? principal;
  }

  // ── Pendientes de los duplicados ─────────────────────────────────────
  const pendientes = duplicados.flatMap(pendientesDelDuplicado);

  // ── Ubicaciones y stock ──────────────────────────────────────────────
  const localIds = [...new Set([principal, ...duplicados].flatMap((p) => p.ubicaciones.map((u) => u.localId)))].sort((a, b) => a - b);
  const deDeposito = esProductoDeDeposito(P.creadoEnLocalId, depositoLocalId);
  const ubicaciones = [];
  const escritura = { principalId: pid, base: null, locales: [], stocks: [], duplicados: [], vinculos: [], surtidos: [] };
  const deP = (localId) => principal.ubicaciones.find((u) => u.localId === localId);
  const deFuente = (campo, localId) => fuente[campo].ubicaciones.find((u) => u.localId === localId);

  for (const localId of localIds) {
    const uP = deP(localId);
    const enDups = duplicados.map((d) => ({ prod: d, u: d.ubicaciones.find((x) => x.localId === localId) })).filter((x) => x.u);
    const local = uP?.local ?? enDups[0]?.u?.local ?? `local #${localId}`;
    if (!uP && enDups.length && !deDeposito && Number(P.creadoEnLocalId) !== localId) {
      for (const { prod } of enDups) bloqueos.push(TEXTO_UNIFICACION.NO_SE_VE(nombreDe(prod, prod.base.id), local));
      continue;
    }
    const recibe = enDups.filter(({ u }) => u.stock && Number(u.stock.cantidad) !== 0).map(({ prod, u }) => ({ productoId: prod.base.id, stockId: u.stock.id, cantidad: r3(u.stock.cantidad) }));
    for (const { prod, u } of enDups) {
      if (u.stock && Number(u.stock.enTransito ?? 0) !== 0) bloqueos.push(TEXTO_UNIFICACION.TRANSITO(nombreDe(prod, prod.base.id), local));
    }
    const antes = uP?.stock ? r3(uP.stock.cantidad) : 0;
    const despues = r3(antes + recibe.reduce((a, r) => a + r.cantidad, 0));
    if (recibe.length) {
      for (const c of [principal, ...duplicados].flatMap((p) => p.documentos?.controlesAbiertos ?? []).filter((c) => c.localId === localId)) {
        const t = TEXTO_UNIFICACION.CONTROL(local, c.id);
        if (!bloqueos.includes(t)) bloqueos.push(t);
      }
    }

    // Lo que queda en la ubicación del principal: lo suyo, o lo elegido.
    const plAntes = uP?.pl
      ? { precio_costo: uP.pl.precio_costo, precio_venta: uP.pl.precio_venta, margen: uP.pl.margen, reglaPrecio: uP.pl.reglaPrecio, recargoFijoUnidad: uP.pl.recargoFijoUnidad, codigo_barra_propio: uP.pl.codigo_barra_propio ?? null }
      : null;
    const plDespues = { ...(plAntes ?? { precio_costo: null, precio_venta: null, ...SIGUE_AL_DEPOSITO, codigo_barra_propio: null }) };
    if (fuente.costo !== principal) plDespues.precio_costo = montoEnOtroFactor(deFuente("costo", localId)?.pl?.precio_costo, { desde: fuente.costo.base, hacia: P });
    if (fuente.precio !== principal) plDespues.precio_venta = montoEnOtroFactor(deFuente("precio", localId)?.pl?.precio_venta, { desde: fuente.precio.base, hacia: P });
    if (fuente.margen !== principal) {
      const f = deFuente("margen", localId)?.pl;
      plDespues.margen = f?.margen ?? null;
      plDespues.reglaPrecio = f?.reglaPrecio ?? REGLA_MARGEN;
      plDespues.recargoFijoUnidad = f?.recargoFijoUnidad ?? null;
    }

    // Códigos propios: el del principal, o el único que traiga un duplicado.
    const propiosDups = enDups.map(({ prod, u }) => ({ productoId: prod.base.id, plId: u.pl?.id, codigo: normalizarCodigoPropio(u.pl?.codigo_barra_propio) })).filter((x) => x.codigo);
    const candidatos = [...new Set([normalizarCodigoPropio(plAntes?.codigo_barra_propio), ...propiosDups.map((x) => x.codigo)].filter(Boolean))];
    let propioQueda = candidatos[0] ?? null;
    if (candidatos.length > 1) {
      const elegido = normalizarCodigoPropio(codigosPropios?.[localId] ?? codigosPropios?.[String(localId)]);
      if (elegido && candidatos.includes(elegido)) propioQueda = elegido;
      else bloqueos.push(TEXTO_UNIFICACION.PROPIO_NO_ENTRA(local, candidatos));
    }
    plDespues.codigo_barra_propio = propioQueda;

    const crearPl = !uP?.pl && enDups.length > 0;
    if (crearPl) avisos.push(`${local}: el principal no estaba en esta ubicación; se crea, heredando el costo y el precio de la ficha salvo lo elegido.`);
    if (crearPl || (plAntes && !iguales(plAntes, plDespues))) escritura.locales.push({ id: uP?.pl?.id ?? null, localId, antes: plAntes, despues: plDespues });

    // Mínimos y máximos.
    const limAntes = uP?.stock ? { stockMin: uP.stock.stockMin ?? null, stockMax: uP.stock.stockMax ?? null, limitesConfiguradosAt: uP.stock.limitesConfiguradosAt ?? null } : null;
    let limDespues = limAntes ?? { stockMin: null, stockMax: null, limitesConfiguradosAt: null };
    if (fuente.limites !== principal) {
      const s = deFuente("limites", localId)?.stock;
      limDespues = { stockMin: s?.stockMin ?? null, stockMax: s?.stockMax ?? null, limitesConfiguradosAt: s?.limitesConfiguradosAt ?? null };
    }
    const cambiaStock = recibe.length > 0 || (limAntes && !iguales(limAntes, limDespues)) || (!uP?.stock && enDups.some(({ u }) => u.stock));
    if (cambiaStock) {
      escritura.stocks.push({
        id: uP?.stock?.id ?? null,
        localId,
        antes: uP?.stock ? { cantidad: antes, ...limAntes } : null,
        despues: { cantidad: despues, ...limDespues },
        recibe,
      });
    }
    const costoAntes = precioDeLaUbicacion(P.precio_costo, plAntes?.precio_costo);
    const ventaAntes = precioDeLaUbicacion(P.precio_venta, plAntes?.precio_venta);
    ubicaciones.push({
      localId,
      local,
      esDeposito: uP?.esDeposito ?? enDups[0]?.u?.esDeposito ?? false,
      seCreaEnElPrincipal: crearPl,
      stock: {
        principal: stockEnBultos(antes, P),
        duplicados: enDups.map(({ prod, u }) => ({ productoId: prod.base.id, unidades: r3(u.stock?.cantidad ?? 0) })),
        despues: stockEnBultos(despues, P),
      },
      // Lo de después se completa cuando se conoce la ficha que queda.
      _antes: { costo: costoAntes, venta: ventaAntes },
      _pl: plDespues,
    });
  }

  // ── La ficha que queda ────────────────────────────────────────────────
  const todosLosCodigos = [...new Set([principal, ...duplicados].flatMap((p) => codigosDe(p.base)))];
  let par = todosLosCodigos.slice(0, 2);
  let noEntran = [];
  if (Array.isArray(codigosDeBarras) && codigosDeBarras.length) {
    const elegidos = [...new Set(codigosDeBarras.map(normalizarCodigoPropio).filter(Boolean))].slice(0, 2);
    const ajenos = elegidos.filter((c) => !todosLosCodigos.includes(c));
    for (const c of ajenos) bloqueos.push(TEXTO_UNIFICACION.CODIGO_ELEGIDO(c));
    par = elegidos;
    noEntran = todosLosCodigos.filter((c) => !elegidos.includes(c));
  } else if (todosLosCodigos.length > 2) {
    bloqueos.push(TEXTO_UNIFICACION.CODIGOS_NO_ENTRAN(todosLosCodigos));
    noEntran = todosLosCodigos.slice(2);
  }
  // Un código propio que quedó igual a uno global de la ficha es redundante.
  for (const u of ubicaciones) if (u._pl.codigo_barra_propio && par.includes(u._pl.codigo_barra_propio)) u._pl.codigo_barra_propio = null;
  for (const l of escritura.locales) {
    const u = ubicaciones.find((x) => x.localId === l.localId);
    l.despues.codigo_barra_propio = u._pl.codigo_barra_propio;
  }

  const baseAntes = {
    nombre: P.nombre,
    categoria_id: P.categoria_id ?? null,
    proveedor_id: P.proveedor_id ?? null,
    proveedor2_id: P.proveedor2_id ?? null,
    proveedor3_id: P.proveedor3_id ?? null,
    precio_costo: num(P.precio_costo),
    precio_venta: num(P.precio_venta),
    margen: num(P.margen),
    codigo_barra: P.codigo_barra ?? null,
    codigo_barra_secundario: P.codigo_barra_secundario ?? null,
  };
  const baseDespues = {
    ...baseAntes,
    nombre: fuente.nombre.base.nombre,
    categoria_id: fuente.categoria.base.categoria_id ?? null,
    proveedor_id: fuente.proveedores.base.proveedor_id ?? null,
    proveedor2_id: fuente.proveedores.base.proveedor2_id ?? null,
    proveedor3_id: fuente.proveedores.base.proveedor3_id ?? null,
    precio_costo: fuente.costo === principal ? baseAntes.precio_costo : montoEnOtroFactor(fuente.costo.base.precio_costo, { desde: fuente.costo.base, hacia: P }) ?? 0,
    precio_venta: fuente.precio === principal ? baseAntes.precio_venta : montoEnOtroFactor(fuente.precio.base.precio_venta, { desde: fuente.precio.base, hacia: P }) ?? 0,
    margen: fuente.margen === principal ? baseAntes.margen : num(fuente.margen.base.margen),
    codigo_barra: par[0] ?? null,
    codigo_barra_secundario: par[1] ?? null,
  };
  escritura.base = { antes: baseAntes, despues: baseDespues };

  for (const u of ubicaciones) {
    u.costo = { antes: porUnidadYBulto(u._antes.costo, P), despues: porUnidadYBulto(precioDeLaUbicacion(baseDespues.precio_costo, u._pl.precio_costo), P), hereda: !propio(u._pl.precio_costo) };
    u.precio = { antes: porUnidadYBulto(u._antes.venta, P), despues: porUnidadYBulto(precioDeLaUbicacion(baseDespues.precio_venta, u._pl.precio_venta), P), hereda: !propio(u._pl.precio_venta) };
    delete u._antes;
    delete u._pl;
  }

  // ── Los duplicados: sin códigos, sin stock, desactivados ──────────────
  for (const prod of duplicados) {
    const D = prod.base;
    escritura.duplicados.push({
      productoId: D.id,
      nombre: D.nombre,
      base: {
        antes: { activo: !!D.activo, codigo_barra: D.codigo_barra ?? null, codigo_barra_secundario: D.codigo_barra_secundario ?? null },
        despues: { activo: false, codigo_barra: null, codigo_barra_secundario: null },
      },
      locales: prod.ubicaciones
        .filter((u) => u.pl && normalizarCodigoPropio(u.pl.codigo_barra_propio))
        .map((u) => ({ id: u.pl.id, localId: u.localId, antes: { codigo_barra_propio: u.pl.codigo_barra_propio }, despues: { codigo_barra_propio: null } })),
      stocks: prod.ubicaciones
        .filter((u) => u.stock && Number(u.stock.cantidad) !== 0)
        .map((u) => ({ id: u.stock.id, localId: u.localId, antes: { cantidad: r3(u.stock.cantidad) }, despues: { cantidad: 0 } })),
    });
  }

  // ── Macheo: vínculos y surtidos pasan al principal ────────────────────
  const vinculos = duplicados.flatMap((p) => (p.vinculos ?? []).map((v) => ({ id: v.id, desde: p.base.id, proveedorId: v.proveedorId, codigoInterno: v.codigoInterno, activo: v.activo })));
  escritura.vinculos = vinculos;
  const surtidos = new Map();
  for (const prod of [principal, ...duplicados]) for (const s of prod.surtidos ?? []) surtidos.set(s.id, s);
  for (const s of [...surtidos.values()].sort((a, b) => a.id - b.id)) {
    const antes = s.candidatos.map(Number);
    const despues = [...new Set(antes.map((c) => (dids.includes(c) ? pid : c)))];
    if (!iguales(antes, despues)) {
      escritura.surtidos.push({ id: s.id, codigoInterno: s.codigoInterno, antes, despues });
      if (despues.length < 2) avisos.push(`El surtido ${s.codigoInterno} queda con una sola variedad (el principal).`);
    }
  }

  const codigos = {
    principal: par[0] ?? null,
    secundario: par[1] ?? null,
    todos: todosLosCodigos,
    noEntran,
    pierdenLosDuplicados: duplicados.map((p) => ({ productoId: p.base.id, codigos: codigosDe(p.base), propios: escritura.duplicados.find((x) => x.productoId === p.base.id).locales.map((l) => ({ localId: l.localId, codigo: l.antes.codigo_barra_propio })) })),
  };

  const sePuede = bloqueos.length === 0 && pendientes.length === 0;
  const huella = sha(
    estable({
      principalId: pid,
      duplicadoIds: duplicados.map((d) => d.base.id),
      conservar: Object.fromEntries(CAMPOS_A_CONSERVAR.map((c) => [c, fuente[c].base.id])),
      codigos,
      productos: [principal, ...duplicados].map((p) => ({ base: p.base, ubicaciones: p.ubicaciones, vinculos: p.vinculos, surtidos: p.surtidos })),
      escritura,
    })
  );
  return {
    sePuede,
    bloqueos,
    pendientes,
    avisos,
    principal: { productoId: pid, nombre: P.nombre, antes: baseAntes, despues: baseDespues },
    duplicados: duplicados.map((d) => ({ productoId: d.base.id, nombre: d.base.nombre, factorPack: d.base.factor_pack ?? null, unidadMedida: d.base.unidad_medida })),
    conservar: Object.fromEntries(CAMPOS_A_CONSERVAR.map((c) => [c, fuente[c].base.id])),
    ubicaciones,
    codigos,
    macheo: { vinculos: vinculos.length, surtidos: escritura.surtidos.length },
    escritura,
    huella,
  };
}

// ── DESHACER ───────────────────────────────────────────────────────────────

/**
 * Qué vuelve al deshacer una unificación. `registro` es lo que guardó la
 * Bitácora (`escritura` del plan); `actuales` el estado de hoy de cada fila que
 * se escribió. Lo que alguien cambió después no se toca y se informa; el stock
 * se devuelve SIEMPRE, exactamente lo que se pasó, aunque quede negativo.
 */
export function planDeshacerUnificacion({ registro, actuales }) {
  const informes = [];
  const avisos = [];
  const pid = Number(registro.principalId);
  const P = actuales.bases.get(pid);
  const escritura = { principalId: pid, base: null, locales: [], stocks: [], duplicados: [], vinculos: [], surtidos: [] };
  const campos = (o, ks) => Object.fromEntries(ks.map((k) => [k, o?.[k] ?? null]));

  // La ficha del principal: por grupo de campos, vuelve lo que nadie tocó.
  const GRUPOS = {
    nombre: ["nombre"],
    categoria: ["categoria_id"],
    proveedores: ["proveedor_id", "proveedor2_id", "proveedor3_id"],
    costo: ["precio_costo"],
    precio: ["precio_venta"],
    margen: ["margen"],
    codigos: ["codigo_barra", "codigo_barra_secundario"],
  };
  const baseDespues = {};
  const baseAhora = {};
  let codigosVuelven = false;
  for (const [g, ks] of Object.entries(GRUPOS)) {
    const antes = campos(registro.base.antes, ks);
    const despues = campos(registro.base.despues, ks);
    const ahora = campos(P, ks);
    if (iguales(antes, despues)) continue;
    if (iguales(ahora, despues)) {
      Object.assign(baseDespues, antes);
      Object.assign(baseAhora, ahora);
      if (g === "codigos") codigosVuelven = true;
    } else {
      informes.push(`La ficha del principal (${g}) cambió después de unificar: queda como está.`);
    }
  }
  if (Object.keys(baseDespues).length) escritura.base = { antes: baseAhora, despues: baseDespues };

  // Las ubicaciones del principal: costo, precio, regla y código propio.
  for (const l of registro.locales) {
    if (!l.id && !l.creada) continue;
    const id = l.id ?? l.creada;
    const ahora = actuales.locales.get(Number(id));
    if (!ahora) continue;
    if (!l.antes) {
      // La creó la unificación: se queda, y el código propio que trajo vuelve al duplicado.
      if (l.despues.codigo_barra_propio && ahora.codigo_barra_propio === l.despues.codigo_barra_propio) {
        escritura.locales.push({ id, localId: l.localId, antes: { codigo_barra_propio: ahora.codigo_barra_propio }, despues: { codigo_barra_propio: null } });
      }
      continue;
    }
    const ks = Object.keys(l.antes);
    if (iguales(campos(ahora, ks), campos(l.despues, ks))) {
      escritura.locales.push({ id, localId: l.localId, antes: campos(ahora, ks), despues: l.antes });
    } else {
      informes.push(`El principal en ${actuales.nombresLocales.get(l.localId) ?? `local #${l.localId}`}: su costo, precio o código propio cambió después de unificar; queda como está.`);
    }
  }

  // El stock: el principal devuelve lo que recibió de cada duplicado.
  const stocksDelPrincipal = [];
  for (const s of registro.stocks) {
    const id = s.id ?? s.creado;
    const ahora = actuales.stocks.get(Number(id));
    if (!ahora) continue;
    const devuelve = r3((s.recibe ?? []).reduce((a, r) => a + Number(r.cantidad), 0));
    const despues = { cantidad: r3(Number(ahora.cantidad) - devuelve) };
    const limKs = ["stockMin", "stockMax", "limitesConfiguradosAt"];
    if (s.antes && !iguales(campos(s.antes, limKs), campos(s.despues, limKs))) {
      if (iguales(campos(ahora, limKs), campos(s.despues, limKs))) Object.assign(despues, campos(s.antes, limKs));
      else informes.push(`Los mínimos y máximos del principal en ${actuales.nombresLocales.get(s.localId) ?? `local #${s.localId}`} cambiaron después: quedan como están.`);
    }
    if (devuelve !== 0 || Object.keys(despues).length > 1) {
      escritura.stocks.push({ id, localId: s.localId, antes: { cantidad: r3(ahora.cantidad) }, despues });
      stocksDelPrincipal.push({ localId: s.localId, local: actuales.nombresLocales.get(s.localId) ?? `local #${s.localId}`, antes: r3(ahora.cantidad), despues: despues.cantidad, devuelve });
      if (despues.cantidad < 0) avisos.push(`El principal queda con stock negativo en ${actuales.nombresLocales.get(s.localId) ?? `local #${s.localId}`} (${despues.cantidad}): después de unificar se vendió o se movió más de lo que tenía antes.`);
    }
  }

  // Los códigos propios que este mismo deshacer le saca al principal: están "en
  // uso" hasta que se escribe, y se escriben antes que los de los duplicados.
  const liberados = new Set(
    escritura.locales
      .filter((l) => l.antes?.codigo_barra_propio && l.antes.codigo_barra_propio !== (l.despues?.codigo_barra_propio ?? null))
      .map((l) => `${l.localId}:${l.antes.codigo_barra_propio}`)
  );

  // Los duplicados: vuelven a estar activos, con sus códigos y su stock.
  const devueltosA = [];
  for (const d of registro.duplicados) {
    const ahora = actuales.bases.get(Number(d.productoId));
    if (!ahora) continue;
    const despues = {};
    if (!ahora.activo) despues.activo = true;
    const codigosAhora = campos(ahora, ["codigo_barra", "codigo_barra_secundario"]);
    const tenia = campos(d.base.antes, ["codigo_barra", "codigo_barra_secundario"]);
    if (!iguales(codigosAhora, tenia) && (tenia.codigo_barra || tenia.codigo_barra_secundario)) {
      if (codigosVuelven && !codigosAhora.codigo_barra && !codigosAhora.codigo_barra_secundario) Object.assign(despues, tenia);
      else informes.push(`«${d.nombre}» (#${d.productoId}): sus códigos de barras no vuelven, porque el principal o el duplicado los cambió después de unificar.`);
    }
    if (Object.keys(despues).length) escritura.duplicados.push({ productoId: d.productoId, nombre: d.nombre, base: { antes: campos(ahora, Object.keys(despues)), despues }, locales: [], stocks: [] });
    const item = escritura.duplicados.find((x) => x.productoId === d.productoId) ?? { productoId: d.productoId, nombre: d.nombre, base: null, locales: [], stocks: [] };
    for (const l of d.locales) {
      const pl = actuales.locales.get(Number(l.id));
      if (!pl) continue;
      const k = `${l.localId}:${l.antes.codigo_barra_propio}`;
      if (!pl.codigo_barra_propio && (!actuales.propiosEnUso.has(k) || liberados.has(k))) item.locales.push({ id: l.id, localId: l.localId, antes: { codigo_barra_propio: null }, despues: l.antes });
      else informes.push(`«${d.nombre}» (#${d.productoId}): su código propio ${l.antes.codigo_barra_propio} no vuelve en ${actuales.nombresLocales.get(l.localId) ?? `local #${l.localId}`}, porque ese código está en uso.`);
    }
    for (const s of d.stocks) {
      const st = actuales.stocks.get(Number(s.id));
      if (!st) continue;
      const despuesSt = r3(Number(st.cantidad) + Number(s.antes.cantidad));
      item.stocks.push({ id: s.id, localId: s.localId, antes: { cantidad: r3(st.cantidad) }, despues: { cantidad: despuesSt } });
      devueltosA.push({ productoId: d.productoId, nombre: d.nombre, localId: s.localId, local: actuales.nombresLocales.get(s.localId) ?? `local #${s.localId}`, antes: r3(st.cantidad), despues: despuesSt, recibe: r3(s.antes.cantidad) });
    }
    if (!escritura.duplicados.includes(item) && (item.locales.length || item.stocks.length)) escritura.duplicados.push(item);
  }

  // El macheo: vuelve lo que sigue apuntando al principal como quedó.
  for (const v of registro.vinculos) {
    const ahora = actuales.vinculos.get(Number(v.id));
    if (ahora && Number(ahora.productoBaseId) === pid && ahora.codigoInterno === v.codigoInterno && ahora.proveedorId === v.proveedorId) {
      escritura.vinculos.push({ id: v.id, desde: pid, hacia: v.desde, codigoInterno: v.codigoInterno, proveedorId: v.proveedorId });
    } else {
      informes.push(`El vínculo del código ${v.codigoInterno} del proveedor #${v.proveedorId} cambió después de unificar: queda como está.`);
    }
  }
  for (const s of registro.surtidos) {
    const ahora = actuales.surtidos.get(Number(s.id));
    if (ahora && iguales(ahora.candidatos.map(Number), s.despues)) escritura.surtidos.push({ id: s.id, codigoInterno: s.codigoInterno, antes: s.despues, despues: s.antes });
    else informes.push(`El surtido ${s.codigoInterno} cambió después de unificar: queda como está.`);
  }

  const huella = sha(estable({ registro, escritura }));
  return { escritura, informes, avisos, stocksDelPrincipal, devueltosA, huella };
}

/** El resumen de la operación para la Bitácora: lo que el deshacer y el historial leen. */
export function cambiosParaLaBitacora({ plan, operacion, motivo, ultimoMovimiento, creados }) {
  return [
    {
      unificacion: {
        operacion,
        principalId: plan.principal.productoId,
        principalNombre: plan.principal.nombre,
        duplicados: plan.duplicados.map((d) => ({ productoId: d.productoId, nombre: d.nombre })),
        motivo: motivo ?? null,
        conservar: plan.conservar,
        ultimoMovimiento,
        escritura: {
          ...plan.escritura,
          locales: plan.escritura.locales.map((l) => (l.id ? l : { ...l, creada: creados.locales.get(l.localId) ?? null })),
          stocks: plan.escritura.stocks.map((s) => (s.id ? s : { ...s, creado: creados.stocks.get(s.localId) ?? null })),
        },
      },
    },
  ];
}
