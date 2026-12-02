// lib/finanzas/calendarioDeGastos.js
//
// DÓNDE CAE CADA GASTO EN LA LISTA, Y QUÉ SE LE PIDE A LA API. Puro.
//
// ── UNA SOLA FECHA: LA DEL GASTO ─────────────────────────────────────────
//
// A diferencia de una cuenta por pagar, un gasto no se ubica por vencimiento ni
// por pago: se ubica por su `fecha`, el día al que corresponde. Es la fecha que
// filtra la API (`fechaDesde` / `fechaHasta`) y la que pone cada gasto en su
// día. Así el período de la pantalla y el de la consulta son el mismo.
//
// ── ANTERIORES CON SALDO, Y POR QUÉ ES UNA SEGUNDA CONSULTA ──────────────
//
// Filtrar por la fecha del gasto hace que un gasto de hace dos semanas que
// todavía debe plata desaparezca de "esta semana". En Pagos eso lo resuelven
// las Vencidas; acá, en Pendientes, se pide aparte lo pendiente ANTERIOR al
// comienzo del período —`fechaHasta` es el día antes de `desde`— y va en su
// banda arriba. Las dos consultas no se pisan por construcción, y además se
// descartan ids repetidos: un gasto está en un solo lugar de la lista.
//
// ── EL TOPE DE LA API ────────────────────────────────────────────────────
//
// La API pagina: se piden hasta `PAGE_SIZE_MAX` por consulta, y si el total
// dice que hay más, la pantalla lo avisa en vez de cortar callada.
//
// ── Y POR ESO LA BÚSQUEDA NO SIEMPRE PUEDE QUEDARSE EN LA PANTALLA ───────
//
// Buscar sobre lo cargado es correcto solo si lo cargado ES el conjunto. Con
// 201 gastos en el período se cargan los 200 más nuevos, y el que se busca
// puede ser el 201: filtrar en la pantalla contestaría "ninguno coincide" sobre
// un gasto que existe. Así que la búsqueda tiene dos caminos, y el que decide
// es el `total` que manda la API (`busquedaEnElServidor`):
//
//   · lo cargado está completo → se filtra en la pantalla, como en Pagos, sin
//     pedir nada;
//   · falta algo → se le pide a la MISMA ruta con `q`, período y anteriores
//     con la misma pestaña, rango y categoría. Dos consultas por término, no
//     una por fila.

import { aCentavos, desdeCentavos } from "@/lib/caja/efectivoEsperado";
import { PAGE_SIZE_MAX } from "@/lib/turnos/filtrosListado";
import { sumarDias } from "@/lib/transferencias/periodoDePago";
import { normalizarTexto } from "@/lib/productos/busquedaFuzzyProducto";

import { descripcionDePagos, filasDelCalendario, importeDeLaCuenta, tituloDelDiaDePago } from "./calendarioDePagos";
import { ESTADO_CUENTA, FILTRO_CUENTAS, cuentasDelFiltro, filtroDeCuentas } from "./pagosProveedores";

/** Cuántos se piden por consulta: el máximo que acepta la API. */
export const GASTOS_POR_CONSULTA = PAGE_SIZE_MAX;

/**
 * El estado de un GASTO: "Pagado", no "Pagada". La API manda el rótulo de una
 * cuenta —femenino— y el estado es el mismo; lo que cambia es el género.
 */
export const ROTULO_ESTADO_GASTO = Object.freeze({
  [ESTADO_CUENTA.PENDIENTE]: "Pendiente",
  [ESTADO_CUENTA.PARCIAL]: "Parcial",
  [ESTADO_CUENTA.PAGADA]: "Pagado",
});

/**
 * El rótulo del estado de UN gasto. El del consumo del personal no es
 * "Pagado": no se paga, y el servidor lo marca con `sinPago`.
 */
export function rotuloEstadoDelGasto(g) {
  if (g?.sinPago) return g.rotuloEstado || "No se paga";
  return ROTULO_ESTADO_GASTO[g?.estado] || g?.estado;
}

// ── LAS CONSULTAS ────────────────────────────────────────────────────────

/**
 * Los parámetros de la consulta del PERÍODO: la pestaña, la categoría y el
 * rango del período sobre la FECHA DEL GASTO.
 */
export function consultaDelPeriodo({ filtro, rango, categoriaId = null, q = "", destino = null } = {}) {
  const qs = new URLSearchParams();
  qs.set("estado", filtroDeCuentas(filtro));
  if (rango?.desde) qs.set("fechaDesde", rango.desde);
  if (rango?.hasta) qs.set("fechaHasta", rango.hasta);
  if (categoriaId) qs.set("categoriaId", String(categoriaId));
  // El local que mira el depósito/admin. La API lo valida contra el alcance.
  if (destino) qs.set("destino", String(destino));
  ponerBusqueda(qs, q);
  qs.set("pageSize", String(GASTOS_POR_CONSULTA));
  return qs.toString();
}

/** La búsqueda viaja como `q`, el filtro que la API ya tiene; vacía no viaja. */
function ponerBusqueda(qs, q) {
  const termino = textoDeBusqueda(q);
  if (termino) qs.set("q", termino);
}

/**
 * Los de ANTES del período que todavía tienen saldo, o `null` si no
 * corresponde pedirlos: solo en Pendientes, y solo si el período tiene
 * comienzo. Pendientes en la API ya es "con saldo", parciales incluidos.
 */
export function consultaDeAnteriores({ filtro, rango, categoriaId = null, q = "", destino = null } = {}) {
  if (filtroDeCuentas(filtro) !== FILTRO_CUENTAS.PENDIENTES || !rango?.desde) return null;
  const qs = new URLSearchParams();
  qs.set("estado", FILTRO_CUENTAS.PENDIENTES);
  qs.set("fechaHasta", sumarDias(rango.desde, -1));
  if (categoriaId) qs.set("categoriaId", String(categoriaId));
  if (destino) qs.set("destino", String(destino));
  ponerBusqueda(qs, q);
  qs.set("pageSize", String(GASTOS_POR_CONSULTA));
  return qs.toString();
}

/** ¿La respuesta trajo menos de los que hay? Entonces la lista está incompleta. */
export function respuestaIncompleta(respuesta) {
  const total = Number(respuesta?.paginacion?.total ?? 0);
  return total > (respuesta?.gastos?.length ?? 0);
}

// ── LAS TRES SOLAPAS DE UN SOLO PEDIDO (2026-12-02) ──────────────────────
//
// El filtro de estado muestra cuántos gastos lista cada botón, así que la
// pantalla ya no pide la solapa elegida: pide el período con `estado=TODAS` y
// los anteriores con saldo SIEMPRE —son parte de lo que lista Pendientes—, y
// separa cada solapa acá. Cambiar de botón no vuelve a pedir nada.
//
// La separación es `cuentasDelFiltro` sobre el `estado` que manda la API, que
// sale de `estadoDelGasto`: la misma regla que `SQL_GASTO_SALDADO` dice en SQL
// (lo pagado llega al total, o es consumo del personal). Por eso la lista de
// una solapa es la misma que devolvía la API pidiéndola sola, y en el mismo
// orden: filtrar no reordena.

/**
 * Lo cargado, visto desde UNA solapa: las dos respuestas con la forma de
 * siempre, para que todo lo que sigue —calendario, búsqueda, lista
 * incompleta— no se entere de que se pidió todo junto.
 *
 * `paginacion.total` se reescribe a lo que quedó cuando lo cargado estaba
 * completo; si no lo estaba, queda el de todas, que es mayor que lo que quedó
 * y sigue diciendo "incompleta": de lo que no llegó no se sabe de qué solapa
 * es. Los anteriores solo existen para Pendientes.
 *
 * @param {object} args
 * @param {object|null} args.periodo     la respuesta del período, de TODAS
 * @param {object|null} args.anteriores  la de los pendientes de antes
 * @param {string}      args.filtro      la solapa
 */
export function respuestasDelFiltro({ periodo = null, anteriores = null, filtro } = {}) {
  const f = filtroDeCuentas(filtro);
  if (!periodo) return { periodo: null, anteriores: null };
  const gastos = cuentasDelFiltro(periodo.gastos, f);
  const paginacion = respuestaIncompleta(periodo) ? periodo.paginacion : { ...periodo.paginacion, total: gastos.length };
  return {
    periodo: { ...periodo, gastos, paginacion },
    anteriores: f === FILTRO_CUENTAS.PENDIENTES ? anteriores : null,
  };
}

/**
 * EL NÚMERO DE CADA BOTÓN: cuántas filas lista la pantalla al elegirlo, con
 * `respuestasDelFiltro` y `calendarioDeGastos`, que es lo que la dibuja.
 *
 * `null` —el botón va sin número— cuando lo cargado no alcanza para saberlo:
 *   · la solapa tiene otro período que el cargado (mirando una semana futura
 *     en Pendientes, Pagados y Todos listan la en curso: `descripcionDePagos`);
 *   · lo cargado está incompleto: de lo que no llegó no se sabe la solapa.
 * Un número inventado sería peor que ninguno.
 *
 * @param {object} args
 * @param {{rango:{desde:string,hasta:string}, periodo:object, anteriores:object|null}|null} args.cargado
 * @returns {Record<string, number|null>}  por clave de `FILTRO_CUENTAS`
 */
export function cantidadesDeGastosPorFiltro({ cargado = null, unidad, desplazamiento = 0, hoy, rangoFijo = null } = {}) {
  const completo = cargado?.periodo && !busquedaEnElServidor(cargado);
  return Object.fromEntries(
    Object.values(FILTRO_CUENTAS).map((filtro) => {
      const { rango } = descripcionDePagos({ unidad, desplazamiento, filtro, hoy, rangoFijo });
      const mismoPeriodo = rango?.desde === cargado?.rango?.desde && rango?.hasta === cargado?.rango?.hasta;
      if (!completo || !mismoPeriodo) return [filtro, null];
      const delFiltro = respuestasDelFiltro({ ...cargado, filtro });
      const calendario = calendarioDeGastos({
        gastos: delFiltro.periodo.gastos,
        anteriores: delFiltro.anteriores?.gastos || [],
        filtro,
      });
      return [filtro, filasDelCalendario(calendario)];
    })
  );
}

// ── LA BÚSQUEDA ──────────────────────────────────────────────────────────

/**
 * Cuánto se espera después de la última tecla antes de preguntarle al
 * servidor: el patrón de los buscadores de pedidos y de clientes. Solo corre
 * cuando la búsqueda va al servidor; en la pantalla filtra al instante.
 */
export const ESPERA_BUSQUEDA_MS = 350;

/** Lo que se busca, sin los espacios de los bordes. */
export function textoDeBusqueda(texto) {
  return String(texto ?? "").trim();
}

/**
 * ¿La búsqueda tiene que ir al servidor? Sí cuando alguna de las dos consultas
 * —el período o los anteriores— trajo menos de los que hay: ahí buscar en lo
 * cargado puede decir "ninguno" sobre uno que existe.
 */
export function busquedaEnElServidor({ periodo, anteriores } = {}) {
  return respuestaIncompleta(periodo) || respuestaIncompleta(anteriores);
}

/**
 * LOS DOS VACÍOS, que dicen cosas distintas:
 *
 *   · PERIODO  — no hay nada para listar. Lo dice el resumen con su nota
 *     ("No hay gastos con saldo en este período."), que es el estado "Período
 *     sin gastos" del diseño y el de Pagos; no hay buscador que mostrar.
 *   · BUSQUEDA — hay gastos, y ninguno coincide con lo escrito.
 *
 * Mientras la búsqueda espera al servidor, o si falló, no hay vacío: decir
 * "ninguno coincide" antes de tener la respuesta es el falso negativo que esta
 * función existe para no producir.
 */
export const VACIO_DE_LA_LISTA = Object.freeze({ PERIODO: "PERIODO", BUSQUEDA: "BUSQUEDA" });

export function vacioDeLaLista({ busqueda = "", hayFilas = false, grupos = [], esperando = false, error = "" } = {}) {
  if (esperando || error) return null;
  if (!hayFilas) return VACIO_DE_LA_LISTA.PERIODO;
  if (textoDeBusqueda(busqueda) && grupos.length === 0) return VACIO_DE_LA_LISTA.BUSQUEDA;
  return null;
}

/**
 * De qué consulta es un resultado de búsqueda: la del período con `q`, que ya
 * lleva la pestaña, el rango y la categoría. Los anteriores se derivan de lo
 * mismo, así que no agregan nada a la clave.
 */
export function claveDeBusqueda({ filtro, rango, categoriaId = null } = {}, busqueda = "") {
  return consultaDelPeriodo({ filtro, rango, categoriaId, q: busqueda });
}

/**
 * LO QUE SE LISTA, con o sin búsqueda.
 *
 * @param {object}  args
 * @param {object}  args.periodo     la respuesta del período, SIN búsqueda
 * @param {object}  [args.anteriores] la de los anteriores, SIN búsqueda
 * @param {string}  [args.busqueda]  lo escrito en el buscador
 * @param {object}  args.contexto    `{ filtro, rango, categoriaId }` de la pantalla
 * @param {object}  [args.resultado] la respuesta del servidor CON `q`:
 *                                   `{ clave, periodo, anteriores }`
 * @returns {{ gastos: object[], anteriores: object[], esperando: boolean,
 *             enElServidor: boolean, incompleta: boolean }}
 *
 * `esperando` es que la búsqueda va al servidor y todavía no volvió la
 * respuesta DE ESTA consulta —término, pestaña, período y categoría, en
 * `claveDeBusqueda`—: una respuesta vieja no se muestra como si fuera la de
 * ahora. `incompleta` es de lo que se lista: con la búsqueda en el servidor,
 * del resultado; si no, de lo cargado.
 */
export function gastosDeLaLista({ periodo, anteriores = null, busqueda = "", contexto = {}, resultado = null } = {}) {
  const termino = textoDeBusqueda(busqueda);
  const todos = periodo?.gastos || [];
  const previos = anteriores?.gastos || [];
  const cargadoIncompleto = busquedaEnElServidor({ periodo, anteriores });
  if (!termino) {
    return { gastos: todos, anteriores: previos, esperando: false, enElServidor: false, incompleta: cargadoIncompleto };
  }
  if (!cargadoIncompleto) {
    return {
      gastos: todos.filter((g) => gastoCoincideConBusqueda(g, termino)),
      anteriores: previos.filter((g) => gastoCoincideConBusqueda(g, termino)),
      esperando: false,
      enElServidor: false,
      incompleta: false,
    };
  }
  if (!resultado || resultado.clave !== claveDeBusqueda(contexto, termino)) {
    return { gastos: [], anteriores: [], esperando: true, enElServidor: true, incompleta: false };
  }
  return {
    gastos: resultado.periodo?.gastos || [],
    anteriores: resultado.anteriores?.gastos || [],
    esperando: false,
    enElServidor: true,
    incompleta: busquedaEnElServidor(resultado),
  };
}

/**
 * ¿El gasto coincide con lo que se escribió? Concepto, beneficiario y
 * comprobante —lo mismo que busca la API—, sin acentos ni mayúsculas, con
 * `normalizarTexto`, como el buscador de Pagos. Vacío coincide con todo.
 */
export function gastoCoincideConBusqueda(gasto, texto) {
  const buscado = normalizarTexto(String(texto ?? ""));
  if (!buscado) return true;
  const donde = normalizarTexto([gasto?.concepto, gasto?.beneficiario, gasto?.comprobanteNumero].join(" "));
  return donde.includes(buscado);
}

// ── LOS GRUPOS ───────────────────────────────────────────────────────────

/** "1 gasto", "3 gastos". */
export function rotuloDeGastos(n) {
  return `${n} ${n === 1 ? "gasto" : "gastos"}`;
}

/**
 * Un grupo con la forma de los de Pagos —`clave`, `titulo`, `cantidad`,
 * `importe`— para que `totalDelPeriodo` y `DiaConBanda` lo lean igual. La
 * cifra de cada gasto es `importeDeLaCuenta`: el saldo en Pendientes, el total
 * en Pagados y en Todos.
 */
function grupo(clave, titulo, gastos, filtro) {
  const importe = gastos.reduce((acc, g) => acc + aCentavos(importeDeLaCuenta(g, filtro)), 0);
  return { clave, titulo, gastos, cantidad: gastos.length, importe: desdeCentavos(importe) };
}

/**
 * LOS GASTOS PUESTOS EN LA LISTA.
 *
 * @param {object} args
 * @param {object[]} args.gastos      los del período, como los mandó la API
 * @param {object[]} [args.anteriores] los pendientes de antes del período
 * @param {string}   args.filtro      la pestaña
 * @returns {{ anteriores: object|null, dias: object[] }}
 *
 * Los días van del más reciente al más viejo, como la API los ordena; adentro
 * de cada día, el orden de la API. Un id que ya está en el período no se repite
 * en Anteriores.
 */
export function calendarioDeGastos({ gastos = [], anteriores = [], filtro } = {}) {
  const f = filtroDeCuentas(filtro);
  const porDia = new Map();
  const vistos = new Set();
  for (const g of gastos || []) {
    if (!g?.fecha || vistos.has(g.id)) continue;
    vistos.add(g.id);
    if (!porDia.has(g.fecha)) porDia.set(g.fecha, []);
    porDia.get(g.fecha).push(g);
  }
  const antes = [];
  for (const g of anteriores || []) {
    if (!g || vistos.has(g.id)) continue;
    vistos.add(g.id);
    antes.push(g);
  }
  const claves = [...porDia.keys()].sort().reverse();
  return {
    anteriores: antes.length ? grupo("anteriores", "Anteriores con saldo", antes, f) : null,
    dias: claves.map((dia) => grupo(dia, tituloDelDiaDePago(dia), porDia.get(dia), f)),
  };
}
