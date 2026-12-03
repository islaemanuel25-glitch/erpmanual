// lib/reportes-ventas/returnParams.js
//
// Contexto de RETORNO del listado de ventas, serializado en query params VALIDADOS.
// Se usa para: (a) construir el link "Ver venta" → /modulos/reportes-ventas/[id]?<ctx>,
// y (b) reconstruir "Volver a ventas" con el mismo contexto. Todo pasa por una
// WHITELIST estricta: cualquier clave/valor no reconocido se descarta.
//
// NO acepta: rutas, URLs completas, javascript:, ni parámetros arbitrarios (returnTo).
// Las URLs que produce SIEMPRE son rutas internas con el prefijo BASE.

import { ORDEN_PRODUCTOS } from "./rentabilidadProductos.js";

const BASE = "/modulos/reportes-ventas";
const TABS = new Set(["venta", "cliente"]);
const FORMAS = new Set(["efectivo", "mercadopago", "debito", "credito"]);
const RE_FECHA = /^\d{4}-\d{2}-\d{2}$/;
const MAX_PAGE = 100000;
// El chip del período y cuántos períodos hacia atrás (2026-12-02). Con las dos
// fechas solas, volver dejaba el chip en «Otro» aunque se estuviera mirando la
// semana en curso: el rango era el mismo, el período que se veía no.
// Son las unidades de `usePeriodoEnPantalla`: las de `periodoDePago` más «Otro».
const UNIDADES_DE_PERIODO = new Set(["DIA", "SEMANA", "MES", "OTRO"]);
const MAX_DESPLAZAMIENTO = 10000;
// El chip de forma de pago de la lista del celular (2026-12-02). Es otra clave
// que `formaPago` porque filtra OTRA cosa: `formaPago` es el filtro del reporte
// entero en computadora; el chip filtra solo la lista, con el resumen siempre
// de todas las formas. Sus valores son las claves del desglose por medio, que
// incluyen las viejas (`mixto`, `digital`, `fiado`): se admite cualquier
// palabra corta en minúsculas y el servidor decide qué significa.
const RE_FORMA_LISTA = /^[a-z]{2,20}$/;
// El chip de la sección de productos del celular (2026-12-02). «Más vendidos»
// es el de entrada y no viaja: solo se escriben los otros dos.
const ORDENES_DE_PRODUCTOS = new Set([ORDEN_PRODUCTOS.MENOS_MARGEN, ORDEN_PRODUCTOS.MAS_MARGEN]);

function toInt(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isInteger(n) ? n : null;
}

// YYYY-MM-DD con fecha real (rechaza 2026-13-40).
function fechaValida(s) {
  if (typeof s !== "string" || !RE_FECHA.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return false;
  return d.toISOString().slice(0, 10) === s;
}

// Lee de un URLSearchParams / ReadonlyURLSearchParams / objeto plano / Map.
function reader(input) {
  if (input && typeof input.get === "function") return (k) => input.get(k);
  if (input && typeof input === "object") return (k) => input[k];
  return () => null;
}

/**
 * Parsea y VALIDA el contexto de retorno. Devuelve un objeto canónico solo con las
 * claves reconocidas y válidas (las demás se ignoran). `page` se descarta si tab es
 * "cliente" (esa vista no pagina).
 */
export function parseReturnParams(input) {
  const get = reader(input);
  const out = {};

  const tabRaw = get("tab");
  if (tabRaw != null && TABS.has(String(tabRaw))) out.tab = String(tabRaw);

  const fd = get("fechaDesde");
  if (fd != null && fechaValida(String(fd))) out.fechaDesde = String(fd);
  const fh = get("fechaHasta");
  if (fh != null && fechaValida(String(fh))) out.fechaHasta = String(fh);

  const lid = toInt(get("localId"));
  if (lid != null && lid >= 1) out.localId = lid;

  const fp = get("formaPago");
  if (fp != null && FORMAS.has(String(fp).toLowerCase())) out.formaPago = String(fp).toLowerCase();

  // page: entero >= 1; irrelevante en la vista "cliente" (no pagina) → se descarta.
  const page = toInt(get("page"));
  if (page != null && page >= 1 && page <= MAX_PAGE && out.tab !== "cliente") out.page = page;

  const unidad = get("unidad");
  if (unidad != null && UNIDADES_DE_PERIODO.has(String(unidad))) out.unidad = String(unidad);

  // Hacia atrás nada más: el período en curso es 0 y no hay períodos futuros.
  const desp = toInt(get("desp"));
  if (desp != null && desp <= 0 && desp >= -MAX_DESPLAZAMIENTO && out.unidad && out.unidad !== "OTRO") out.desp = desp;

  const formaLista = get("formaLista");
  if (formaLista != null && RE_FORMA_LISTA.test(String(formaLista))) out.formaLista = String(formaLista);

  const productos = get("productos");
  if (productos != null && ORDENES_DE_PRODUCTOS.has(String(productos))) out.productos = String(productos);

  return out;
}

/**
 * Serializa un contexto a query string (revalidando). Orden estable. Devuelve "" si
 * no hay nada válido. NUNCA emite claves fuera de la whitelist.
 */
export function serializeReturnParams(params) {
  const c = parseReturnParams(params || {});
  const sp = new URLSearchParams();
  if (c.tab) sp.set("tab", c.tab);
  if (c.page != null) sp.set("page", String(c.page));
  if (c.fechaDesde) sp.set("fechaDesde", c.fechaDesde);
  if (c.fechaHasta) sp.set("fechaHasta", c.fechaHasta);
  if (c.localId != null) sp.set("localId", String(c.localId));
  if (c.formaPago) sp.set("formaPago", c.formaPago);
  if (c.unidad) sp.set("unidad", c.unidad);
  if (c.desp != null) sp.set("desp", String(c.desp));
  if (c.formaLista) sp.set("formaLista", c.formaLista);
  if (c.productos) sp.set("productos", c.productos);
  return sp.toString();
}

/** URL interna del detalle de una venta con el contexto de retorno embebido. */
export function buildDetalleUrl(ventaId, ctx) {
  const id = Number(ventaId);
  if (!Number.isInteger(id) || id <= 0) return BASE; // fail-safe: nunca una URL inválida
  const qs = serializeReturnParams(ctx || {});
  return `${BASE}/${id}${qs ? `?${qs}` : ""}`;
}

/** URL interna de la página de CORRECCIÓN de una venta, con el contexto de retorno. */
export function buildCorregirUrl(ventaId, ctx) {
  const id = Number(ventaId);
  if (!Number.isInteger(id) || id <= 0) return BASE; // fail-safe
  const qs = serializeReturnParams(ctx || {});
  return `${BASE}/${id}/corregir${qs ? `?${qs}` : ""}`;
}

/** URL interna de regreso al listado, reconstruida desde params validados. */
export function buildVolverUrl(input) {
  const qs = serializeReturnParams(parseReturnParams(input || {}));
  return qs ? `${BASE}?${qs}` : BASE;
}

export const REPORTES_VENTAS_BASE = BASE;
