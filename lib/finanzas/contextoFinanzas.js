// lib/finanzas/contextoFinanzas.js
//
// DÓNDE ESTABA PARADO EL QUE MIRA, SERIALIZADO EN LA URL.
//
// ── POR QUÉ LA URL Y NO `useState` ──────────────────────────────────────
//
// Porque desde acá se entra a un turno y se vuelve. Con el período en el estado
// de React, volver cae SIEMPRE en el período de hoy: al desmontar la pantalla el
// estado se pierde por construcción. Transferencias pagó exactamente eso —33
// transferencias de una semana pasada, renavegando después de cada una— y está
// anotado en `lib/transferencias/contextoDelTablero.js`.
//
// Con el contexto en la barra, el back del navegador funciona solo, el botón
// "Volver" es un link como cualquier otro y un enlace a un período concreto se
// puede compartir.
//
// ── POR QUÉ NO SE REUSÓ `contextoDelTablero` ────────────────────────────
//
// Se reusa lo que de verdad es común —validar la unidad y el desplazamiento, que
// vive en `periodoFinanciero.js` y de ahí baja a `periodoDePago`— y no se reusa
// la serialización, por UNA diferencia que no se puede parametrizar sin
// deformar aquél: **el período por defecto es otro**.
//
// Transferencias abre en `-1`, el período que ya cerró, porque su pregunta es
// cuánto hay que cobrar. Finanzas abre en `0`, el que está corriendo, porque su
// pregunta es cómo viene el negocio. Y ese número no es solo un default: decide
// qué se escribe en la URL —lo que coincide con el default no se escribe— así
// que las dos funciones darían cadenas distintas para el mismo estado.
//
// Hacer que aquélla tome el default por argumento habría sido la otra salida.
// Se descartó porque `esContextoPorDefecto`, `serializarContextoDelTablero`,
// `urlDelTablero` y `urlDeVuelta` lo leen de la constante del módulo: pasarlo
// por argumento obliga a enhebrarlo por las cuatro y alcanza con que una lo
// olvide para que el tablero de Transferencias abra en el período equivocado, en
// silencio. El archivo está en `docs/architecture/volver-al-mismo-lugar.md` como
// el cuarto de su familia; éste es el quinto y queda anotado ahí mismo.

import {
  CLAVE_OTRO_FINANZAS,
  DESPLAZAMIENTO_POR_DEFECTO,
  UNIDADES_FINANCIERAS,
  UNIDAD_FINANCIERA_POR_DEFECTO,
  desplazamientoFinanciero,
  esUnidadFinanciera,
} from "./periodoFinanciero";
import { FILTRO_CUENTAS, filtroDeCuentas, leerFechaOpcional } from "./pagosProveedores";
import { FILTRO_GASTOS_POR_DEFECTO, filtroDeGastos } from "./gastos";
import { desplazamientoDePagos } from "./calendarioDePagos";

/** La puerta del módulo. */
export const RUTA_FINANZAS = "/modulos/finanzas";
/** La cuenta de un local. */
export const RUTA_LOCAL = "/modulos/finanzas/local";
/** Pagos a proveedores: la lista de cuentas por pagar. */
export const RUTA_PAGOS_PROVEEDORES = "/modulos/finanzas/pagos-proveedores";

// ── PAGOS A PROVEEDORES: LA PESTAÑA Y EL PERÍODO ─────────────────────────
//
// La lista tiene dos elecciones y las dos viajan: la pestaña —Pendientes,
// Pagados, Todos— y el período, con la unidad y el desplazamiento de Finanzas.
// Lo que coincide con el default no se escribe: Pendientes, Día, en curso.
//
// El desplazamiento se valida con `desplazamientoDePagos` y no con el de
// Finanzas, por una sola diferencia: Pendientes puede mirar períodos futuros,
// que es donde vencen las deudas. Está explicado en `calendarioDePagos.js`.

/**
 * Lee pestaña y período de la URL. Acepta, por compatibilidad, un filtro suelto
 * como texto: así llamaban las dos funciones de abajo antes de que la lista
 * tuviera período.
 *
 * @returns {{ estado: string, unidad: string, desp: number }}
 */
export function parseContextoPagos(input) {
  if (typeof input === "string") return parseContextoPagos({ estado: input });
  const get = leer(input);
  const estado = filtroDeCuentas(get("estado"));
  const { unidad, desde, hasta } = parseContextoFinanzas(input);
  if (unidad === CLAVE_OTRO_FINANZAS) return { estado, unidad, desp: DESPLAZAMIENTO_POR_DEFECTO, desde, hasta };
  const dRaw = get("desp");
  const desp = ausente(dRaw) ? DESPLAZAMIENTO_POR_DEFECTO : desplazamientoDePagos(dRaw, estado);
  return { estado, unidad, desp, desde: null, hasta: null };
}

export function serializarContextoPagos(ctx = {}) {
  const c = parseContextoPagos(ctx);
  const qs = new URLSearchParams();
  if (c.estado !== FILTRO_CUENTAS.PENDIENTES) qs.set("estado", c.estado);
  escribirPeriodo(qs, c);
  return qs.toString();
}

/**
 * Una cuenta por pagar, llevándose la pestaña y el período de los que se vino
 * para que "Volver" caiga en el mismo lugar.
 */
export function urlDeCuentaPorPagar(cuentaId, ctx = null) {
  const id = Number(cuentaId);
  if (!Number.isInteger(id) || id <= 0) return RUTA_PAGOS_PROVEEDORES;
  const base = `${RUTA_PAGOS_PROVEEDORES}/${id}`;
  const qs = ctx ? serializarContextoPagos(ctx) : "";
  return qs ? `${base}?${qs}` : base;
}

/** La lista de cuentas, en una pestaña y un período. */
export function urlDePagosProveedores(ctx = null) {
  const qs = ctx ? serializarContextoPagos(ctx) : "";
  return qs ? `${RUTA_PAGOS_PROVEEDORES}?${qs}` : RUTA_PAGOS_PROVEEDORES;
}

// ── GASTOS: LO MISMO QUE PAGOS, MÁS LA CATEGORÍA ─────────────────────────
//
// La pestaña y el período son los de Pagos a proveedores —el mismo parseo, la
// misma regla de que Pendientes puede mirar adelante—, así que se leen con
// `parseContextoPagos` y no con una copia. Dos diferencias: la categoría
// elegida en los chips, `cat`, que también tiene que sobrevivir a entrar a un
// gasto y volver; y la pestaña por defecto, que en Gastos es TODAS desde el
// 2026-10-19 (`filtroDeGastos`): un gasto pagado desde el POS nace saldado y
// con Pendientes no se veía.

/** Gastos: la lista de gastos de la ubicación. */
export const RUTA_GASTOS = "/modulos/finanzas/gastos";

/**
 * Sueldos: los pagos a los empleados del local (2026-10-19). Su contexto
 * —período con Mes por defecto y la vista abierta— vive en
 * `lib/finanzas/contextoSueldos.js`: acá solo la ruta, al lado de las demás.
 */
export const RUTA_SUELDOS = "/modulos/finanzas/sueldos";

// ── PAGO A DEPÓSITO: LA VISTA FINANCIERA DE LAS RECEPCIONES ──────────────
//
// Es una lectura financiera de Transferencias: cuánto se reconoció como pago al
// depósito en el período. Usa el MISMO período que el resto de Finanzas —la
// unidad y el desplazamiento de `parseContextoFinanzas`— así que no hay un
// contexto propio: se serializa con `serializarContextoFinanzas`, igual que la
// cuenta de un local.

/** La puerta de la herramienta. */
export const RUTA_PAGO_A_DEPOSITO = "/modulos/finanzas/pago-a-deposito";
/** La cuenta de un local, a la que entra el depósito desde la lista. */
export const RUTA_PAGO_A_DEPOSITO_LOCAL = "/modulos/finanzas/pago-a-deposito/local";

// ── TESORERÍA: QUÉ PLATA CONOCEMOS DEL PERÍODO ───────────────────────────
//
// Las dos puertas, como Pago a depósito: la del local —o la lista, para el
// depósito— y la de un local elegido desde la lista. El contexto propio —que
// suma «Otro» con desde/hasta y la vista abierta— vive en
// `lib/tesoreria/contextoTesoreria.js`: acá solo las rutas, al lado de las demás.

/** La puerta de la herramienta. */
export const RUTA_TESORERIA = "/modulos/finanzas/tesoreria";
/** La Tesorería de un local, a la que entra el depósito desde la lista. */
export const RUTA_TESORERIA_LOCAL = "/modulos/finanzas/tesoreria/local";

/** La URL de la cuenta de un local, con el período adentro. */
export function urlDeLocalPagoADeposito(localId, ctx = {}) {
  const id = Number(localId);
  if (!Number.isInteger(id) || id <= 0) return RUTA_PAGO_A_DEPOSITO;
  const qs = serializarContextoFinanzas(ctx);
  return qs ? `${RUTA_PAGO_A_DEPOSITO_LOCAL}/${id}?${qs}` : `${RUTA_PAGO_A_DEPOSITO_LOCAL}/${id}`;
}

/**
 * `destino` es el local que mira el depósito/admin, el mismo parámetro que ya
 * acepta la ruta de gastos (`leerFiltrosDeGastos`). Viaja para que entrar a los
 * gastos de un local desde su Resumen —y navegar período o pestaña adentro— no
 * pierda de qué local se trata. Un local mirando lo suyo no lo necesita: lo
 * resuelve el servidor con su sesión.
 *
 * @returns {{ estado: string, unidad: string, desp: number, cat: number|null, destino: number|null }}
 */
export function parseContextoGastos(input) {
  const get = typeof input === "string" ? (k) => (k === "estado" ? input : null) : leer(input);
  // La pestaña de Gastos abre en TODAS (`filtroDeGastos`), no en la de Pagos.
  // El desplazamiento lo valida `parseContextoPagos` con la pestaña ya resuelta:
  // Pendientes sigue pudiendo mirar adelante.
  const estado = filtroDeGastos(get("estado"));
  const base = parseContextoPagos({ estado, unidad: get("unidad"), desp: get("desp"), desde: get("desde"), hasta: get("hasta") });
  const n = Number(get("cat"));
  const d = Number(get("destino"));
  return {
    ...base,
    cat: Number.isInteger(n) && n > 0 ? n : null,
    destino: Number.isInteger(d) && d > 0 ? d : null,
  };
}

export function serializarContextoGastos(ctx = {}) {
  const { cat, destino, estado, ...resto } = parseContextoGastos(ctx);
  // La pestaña se escribe cuando NO es Todas, el default de Gastos; el período,
  // con las reglas de Pagos. Se le pasa PENDIENTES porque es SU default —así no
  // escribe la pestaña— y porque no recorta un desplazamiento que
  // `parseContextoGastos` ya validó con la pestaña real. Estado primero.
  const periodo = new URLSearchParams(serializarContextoPagos({ ...resto, estado: FILTRO_CUENTAS.PENDIENTES }));
  const qs = new URLSearchParams();
  if (estado !== FILTRO_GASTOS_POR_DEFECTO) qs.set("estado", estado);
  for (const [k, v] of periodo) qs.set(k, v);
  if (cat) qs.set("cat", String(cat));
  if (destino) qs.set("destino", String(destino));
  return qs.toString();
}

/** La lista de gastos, en una pestaña, un período y una categoría. */
export function urlDeGastos(ctx = null) {
  const qs = ctx ? serializarContextoGastos(ctx) : "";
  return qs ? `${RUTA_GASTOS}?${qs}` : RUTA_GASTOS;
}

/**
 * EL "VER GASTOS" DEL RESUMEN: los gastos que forman el total económico del
 * período, en el MISMO conjunto que suma el Resumen.
 *
 * Abre la pestaña TODAS —el resultado económico incluye los gastos impagos,
 * parciales y pagados por su `Gasto.fecha`, no solo los pendientes— y conserva
 * la unidad y el desplazamiento. Lleva `destino` solo cuando mira el depósito o
 * un admin: un local abre lo suyo, que resuelve el servidor.
 */
export function urlDeGastosDelResumen({ localId = null, unidad, desp, desde = null, hasta = null, esDeposito = false } = {}) {
  // `estado=TODAS` va escrito aunque desde el 2026-10-19 sea el default de la
  // lista: el enlace del Resumen no depende de un default de pantalla, y queda
  // idéntico al de antes. Con «Otro», el rango viaja.
  const resto = serializarContextoGastos({ unidad, desp, desde, hasta, destino: esDeposito ? localId : null });
  return `${RUTA_GASTOS}?estado=${FILTRO_CUENTAS.TODAS}${resto ? `&${resto}` : ""}`;
}

/** Un gasto, llevándose el contexto de la lista para que "Volver" caiga ahí. */
export function urlDeGasto(gastoId, ctx = null) {
  const id = Number(gastoId);
  if (!Number.isInteger(id) || id <= 0) return urlDeGastos(ctx);
  const qs = ctx ? serializarContextoGastos(ctx) : "";
  return qs ? `${RUTA_GASTOS}/${id}?${qs}` : `${RUTA_GASTOS}/${id}`;
}

function leer(input) {
  if (input && typeof input.get === "function") return (k) => input.get(k);
  if (input && typeof input === "object") return (k) => input[k];
  return () => null;
}

/**
 * AUSENTE DE VERDAD.
 *
 * `URLSearchParams.get` devuelve **null** cuando la clave no está, y
 * `Number(null)` es **0**. Acá 0 ES el default, así que el descuido no se vería
 * — y por eso mismo hay que escribirlo: el día que el default cambie, sin este
 * filtro la pantalla abriría en el período equivocado sin que nada falle. Ya
 * pasó del otro lado, con el default en -1.
 */
function ausente(v) {
  return v === null || v === undefined || v === "";
}

/**
 * Parsea y VALIDA el contexto. Todo lo que no reconoce, lo descarta.
 *
 * Devuelve siempre un objeto completo —con los defaults puestos— para que quien
 * lo use no tenga que volver a decidir qué hacer con lo que faltó.
 */
export function parseContextoFinanzas(input) {
  const get = leer(input);

  // «Otro» (2026-11-30): el rango elegido en el calendario, con los nombres de
  // Tesorería —`desde` y `hasta`—. Una fecha mal escrita se descarta y queda
  // pidiendo el rango; la validación que manda es la del servidor.
  const u = String(get("unidad") ?? "");
  if (u.toUpperCase() === CLAVE_OTRO_FINANZAS) {
    return { unidad: CLAVE_OTRO_FINANZAS, desp: DESPLAZAMIENTO_POR_DEFECTO, desde: diaValido(get("desde")), hasta: diaValido(get("hasta")) };
  }
  const unidad = esUnidadFinanciera(u) ? u : UNIDAD_FINANCIERA_POR_DEFECTO;

  const dRaw = get("desp");
  const desp = ausente(dRaw) ? DESPLAZAMIENTO_POR_DEFECTO : desplazamientoFinanciero(dRaw);

  return { unidad, desp, desde: null, hasta: null };
}

/** Un día `AAAA-MM-DD` válido, o null. La misma validación estricta de Finanzas. */
function diaValido(v) {
  if (ausente(v)) return null;
  const r = leerFechaOpcional(String(v));
  return r.error ? null : r.valor;
}

/** Escribe el período en `qs`: con «Otro», las fechas; si no, el desplazamiento. */
function escribirPeriodo(qs, { unidad, desp, desde, hasta }) {
  if (unidad !== UNIDAD_FINANCIERA_POR_DEFECTO) qs.set("unidad", unidad);
  if (unidad === CLAVE_OTRO_FINANZAS) {
    if (desde) qs.set("desde", desde);
    if (hasta) qs.set("hasta", hasta);
  } else if (desp !== DESPLAZAMIENTO_POR_DEFECTO) {
    qs.set("desp", String(desp));
  }
}

/**
 * Los parámetros de período que se le piden a una API de Finanzas, o `null` si
 * todavía no hay período que pedir («Otro» sin las dos fechas). Con «Otro» no
 * va `desplazamiento` —el servidor contesta 400—, y sin «Otro» no van fechas.
 * Es la misma regla que `consultaDeTesoreria`.
 */
export function periodoParaLaApi(ctx = {}) {
  const { unidad, desp, desde, hasta } = parseContextoFinanzas(ctx);
  const qs = new URLSearchParams();
  qs.set("unidad", unidad);
  if (unidad === CLAVE_OTRO_FINANZAS) {
    if (!desde || !hasta) return null;
    qs.set("desde", desde);
    qs.set("hasta", hasta);
  } else {
    qs.set("desplazamiento", String(desp));
  }
  return qs;
}

/**
 * Los parámetros, como cadena. Vacía cuando no hay nada que decir.
 *
 * LOS DEFAULTS NO SE ESCRIBEN: una URL con `?unidad=DIA&desp=0` dice lo mismo
 * que la URL pelada y se ve como si alguien hubiera navegado. Al abrir la
 * pantalla desde el menú, la barra queda limpia.
 */
export function serializarContextoFinanzas(ctx = {}) {
  const qs = new URLSearchParams();
  escribirPeriodo(qs, parseContextoFinanzas(ctx));
  return qs.toString();
}

/** La URL de la cuenta de un local, con el contexto adentro. */
export function urlDelLocal(localId, ctx = {}) {
  const id = Number(localId);
  if (!Number.isInteger(id) || id <= 0) return RUTA_FINANZAS;
  const qs = serializarContextoFinanzas(ctx);
  return qs ? `${RUTA_LOCAL}/${id}?${qs}` : `${RUTA_LOCAL}/${id}`;
}

// `urlDelTurno` —la ficha del turno colgando del local— se borró el 2026-11-01
// con esa pantalla: el turno se abre en su caja de /modulos/turnos-y-cierres
// (`urlDeCaja` de lib/turnosYCierres/pantallaTurnosYCierres.js).
