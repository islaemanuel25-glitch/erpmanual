// CANDADO: EL NÚMERO DE CADA BOTÓN DEL FILTRO DE ESTADO, EN PAGOS Y EN GASTOS.
//
//   node --import ./scripts/alias-loader.mjs --test lib/finanzas/numeroDelFiltroDeEstado.test.mjs
//
// Decidido por Emanuel el 2026-12-02: un solo filtro de estado en todo el ERP,
// con nombre y número. El número de un botón es CUÁNTAS FILAS LISTA LA PANTALLA
// AL ELEGIRLO, en el período que está en pantalla. Si dijera otra cosa —sin las
// vencidas, sin los sin fecha, con el período de otra solapa— el filtro
// mentiría justo en lo que existe para decir.
//
// Se para en el miércoles 2026-12-02: la semana financiera en curso es del
// domingo 29 de noviembre al sábado 5 de diciembre.
//
// ── LOS DATOS SALEN DE LA BASE, NO DE LA IMAGINACIÓN ──────────────────────
//
// Cuentas y gastos son los que cargó `erpazul-fixtures-dev/sembrar-pagos-gastos.mjs`
// con el código de la app (`crearCuentaPorPagarDesdeCompra`, `crearGasto`), con
// los importes, fechas y estados que devolvió la API. Se arman acá con las
// mismas dos funciones que usan los serializadores —`estadoDeCuenta` y
// `diaEnQueSeSaldo`—, y con la `paginacion` que manda la ruta de gastos.
//
// Los números esperados no se calculan: son los que se contaron en la API el
// 2026-12-02, pidiendo cada solapa sola como la pedía la pantalla antes.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { FILTRO_CUENTAS, cuentasDelFiltro, diaEnQueSeSaldo, estadoDeCuenta } from "@/lib/finanzas/pagosProveedores";
import {
  calendarioDeCuentas,
  cantidadesPorFiltro,
  descripcionDePagos,
  filasDelCalendario,
} from "@/lib/finanzas/calendarioDePagos";
import {
  calendarioDeGastos,
  cantidadesDeGastosPorFiltro,
  consultaDeAnteriores,
  consultaDelPeriodo,
  respuestaIncompleta,
  respuestasDelFiltro,
} from "@/lib/finanzas/calendarioDeGastos";

const HOY = "2026-12-02";
const { PENDIENTES, PAGADAS, TODAS } = FILTRO_CUENTAS;
const FILTROS = [PENDIENTES, PAGADAS, TODAS];

const pago = (id, monto, dia) => ({ id, monto, fecha: new Date(`${dia}T12:00:00-03:00`) });

function cuenta(id, { total, vence = null, pagos = [] }) {
  return {
    id,
    ...estadoDeCuenta({ total, pagos }),
    vencimientoProveedor: vence,
    createdAt: new Date("2026-12-02T03:10:00Z").toISOString(),
    saldadaEl: diaEnQueSeSaldo({ total, pagos }),
  };
}

// En el orden de la ruta: `createdAt` descendente.
const CUENTAS = [
  cuenta(8, { total: 8000, pagos: [pago(5, 8000, "2026-11-30")] }),
  cuenta(7, { total: 7000, vence: "2026-11-05", pagos: [pago(4, 7000, "2026-11-10")] }),
  cuenta(6, { total: 6000, vence: "2026-12-03", pagos: [pago(3, 6000, "2026-12-01")] }),
  cuenta(5, { total: 5000, vence: "2026-11-25", pagos: [pago(2, 500, "2026-11-26")] }),
  cuenta(4, { total: 4000, vence: "2026-12-15", pagos: [pago(1, 1000, "2026-12-01")] }),
  cuenta(3, { total: 3000, vence: "2026-12-04" }),
  cuenta(2, { total: 2000 }),
  cuenta(1, { total: 1000, vence: "2026-11-20" }),
];

/** Lo que lista la pantalla de Pagos al elegir `filtro`: las filas de su calendario. */
function filasQueListaPagos(filtro, { unidad = "SEMANA", desplazamiento = 0, rangoFijo = null } = {}) {
  const { rango } = descripcionDePagos({ unidad, desplazamiento, filtro, hoy: HOY, rangoFijo });
  const cal = calendarioDeCuentas({ cuentas: cuentasDelFiltro(CUENTAS, filtro), filtro, rango, hoy: HOY });
  return [cal.vencidas, ...cal.dias, cal.sinFecha].filter(Boolean).flatMap((g) => g.cuentas).length;
}

// ── PAGOS ─────────────────────────────────────────────────────────────────

test("Pagos, semana en curso: Pendientes cuenta Vencidas y Sin fecha —4—, Pagados 2, Todos 8", () => {
  const n = cantidadesPorFiltro({ cuentas: CUENTAS, unidad: "SEMANA", desplazamiento: 0, hoy: HOY });
  assert.deepEqual(n, { PENDIENTES: 4, PAGADAS: 2, TODAS: 8 });
});

test("Pagos, semana próxima en Pendientes: Pagados y Todos cuentan SU semana, la en curso", () => {
  // Pendientes puede mirar adelante; las otras dos no (`desplazamientoDePagos`).
  // Elegirlas lista la semana en curso, y su número tiene que ser ése.
  const n = cantidadesPorFiltro({ cuentas: CUENTAS, unidad: "SEMANA", desplazamiento: 1, hoy: HOY });
  assert.deepEqual(n, { PENDIENTES: 3, PAGADAS: 2, TODAS: 8 });
});

test("Pagos: cada botón dice exactamente las filas que lista al elegirlo, en cada período", () => {
  const periodos = [
    { unidad: "DIA", desplazamiento: 0 },
    { unidad: "DIA", desplazamiento: -1 },
    { unidad: "SEMANA", desplazamiento: 2 },
    { unidad: "MES", desplazamiento: 0 },
    { unidad: "MES", desplazamiento: -1 },
    { unidad: "OTRO", rangoFijo: { desde: "2026-11-01", hasta: "2026-11-30" } },
  ];
  for (const p of periodos) {
    const n = cantidadesPorFiltro({ cuentas: CUENTAS, hoy: HOY, ...p });
    for (const f of FILTROS) assert.equal(n[f], filasQueListaPagos(f, p), `${JSON.stringify(p)} ${f}`);
  }
});

test("Pagos, «Otro» en noviembre: Todos es 0 —todas nacieron en diciembre— y Pendientes sigue con Vencidas y Sin fecha", () => {
  const n = cantidadesPorFiltro({ cuentas: CUENTAS, unidad: "OTRO", hoy: HOY, rangoFijo: { desde: "2026-11-01", hasta: "2026-11-30" } });
  assert.deepEqual(n, { PENDIENTES: 3, PAGADAS: 2, TODAS: 0 });
});

// ── GASTOS ────────────────────────────────────────────────────────────────

function gasto(id, { fecha, total, pagado = 0 }) {
  return { id, fecha, concepto: `Gasto de prueba ${id}`, ...estadoDeCuenta({ total, pagos: pagado ? [{ monto: pagado }] : [] }) };
}
const respuesta = (gastos, total = gastos.length) => ({
  ok: true,
  puedeCrear: false,
  variasUbicaciones: true,
  gastos,
  paginacion: { page: 1, pageSize: 200, total, totalPaginas: 1 },
});

const RANGO_SEMANA = descripcionDePagos({ unidad: "SEMANA", desplazamiento: 0, filtro: TODAS, hoy: HOY }).rango;
// La semana en curso pedida en TODAS, en el orden de la ruta (fecha e id descendentes).
const PERIODO = respuesta([
  gasto(6, { fecha: "2026-12-02", total: 600 }),
  gasto(2, { fecha: "2026-12-01", total: 200, pagado: 200 }),
  gasto(1, { fecha: "2026-12-01", total: 100 }),
  gasto(3, { fecha: "2026-11-30", total: 300, pagado: 100 }),
]);
// Lo pendiente de antes del período.
const ANTERIORES = respuesta([
  gasto(7, { fecha: "2026-11-20", total: 700, pagado: 300 }),
  gasto(4, { fecha: "2026-11-15", total: 400 }),
]);
const CARGADO = { rango: RANGO_SEMANA, periodo: PERIODO, anteriores: ANTERIORES };

function filasQueListaGastos(cargado, filtro) {
  const r = respuestasDelFiltro({ ...cargado, filtro });
  const cal = calendarioDeGastos({ gastos: r.periodo.gastos, anteriores: r.anteriores?.gastos || [], filtro });
  return [cal.anteriores, ...cal.dias].filter(Boolean).flatMap((g) => g.gastos).length;
}

test("Gastos, semana en curso: Pendientes cuenta los Anteriores con saldo —5—, Pagados 1, Todos 4", () => {
  const n = cantidadesDeGastosPorFiltro({ cargado: CARGADO, unidad: "SEMANA", desplazamiento: 0, hoy: HOY });
  assert.deepEqual(n, { PENDIENTES: 5, PAGADAS: 1, TODAS: 4 });
  for (const f of FILTROS) assert.equal(n[f], filasQueListaGastos(CARGADO, f), f);
});

test("Gastos: lo que se pide son las tres solapas —el período en TODAS y los anteriores en Pendientes—", () => {
  assert.equal(new URLSearchParams(consultaDelPeriodo({ filtro: TODAS, rango: RANGO_SEMANA })).get("estado"), "TODAS");
  assert.equal(new URLSearchParams(consultaDeAnteriores({ filtro: PENDIENTES, rango: RANGO_SEMANA })).get("estado"), "PENDIENTES");
});

test("Gastos: una solapa sacada de TODAS no se lee como incompleta, y los anteriores son solo de Pendientes", () => {
  const pagados = respuestasDelFiltro({ ...CARGADO, filtro: PAGADAS });
  assert.deepEqual(pagados.periodo.gastos.map((g) => g.id), [2]);
  assert.equal(respuestaIncompleta(pagados.periodo), false, "4 de 4 en Todas es 1 de 1 en Pagados, no 1 de 4");
  assert.equal(pagados.anteriores, null);
  assert.deepEqual(respuestasDelFiltro({ ...CARGADO, filtro: PENDIENTES }).periodo.gastos.map((g) => g.id), [6, 1, 3], "en el orden de la ruta");
});

test("Gastos: sin número cuando lo cargado no alcanza para saberlo", () => {
  // Semana próxima en Pendientes: Pagados y Todos listarían la en curso, que no está cargada.
  const futuro = descripcionDePagos({ unidad: "SEMANA", desplazamiento: 1, filtro: PENDIENTES, hoy: HOY }).rango;
  const n = cantidadesDeGastosPorFiltro({
    cargado: { rango: futuro, periodo: respuesta([]), anteriores: ANTERIORES },
    unidad: "SEMANA",
    desplazamiento: 1,
    hoy: HOY,
  });
  assert.deepEqual(n, { PENDIENTES: 2, PAGADAS: null, TODAS: null });
  // Más de los 200 que manda la ruta: de lo que no llegó no se sabe la solapa.
  const incompleto = { ...CARGADO, periodo: respuesta(PERIODO.gastos, 250) };
  assert.deepEqual(cantidadesDeGastosPorFiltro({ cargado: incompleto, unidad: "SEMANA", hoy: HOY }), { PENDIENTES: null, PAGADAS: null, TODAS: null });
  assert.equal(respuestaIncompleta(respuestasDelFiltro({ ...incompleto, filtro: PAGADAS }).periodo), true, "y la lista lo sigue avisando");
});

test("filasDelCalendario suma todas las bandas: Vencidas, Anteriores, los días y Sin fecha", () => {
  const g = (cantidad) => ({ cantidad });
  assert.equal(filasDelCalendario({ vencidas: g(2), dias: [g(1), g(3)], sinFecha: g(1) }), 7);
  assert.equal(filasDelCalendario({ anteriores: g(2), dias: [g(4)] }), 6);
  assert.equal(filasDelCalendario({ vencidas: null, dias: [], sinFecha: null }), 0);
});

// ── LAS PANTALLAS ─────────────────────────────────────────────────────────

// Sin comentarios: un candado que busca texto encuentra la prosa (CLAUDE.md, regla 5).
const codigo = (ruta) => fs.readFileSync(ruta, "utf8").replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\/[^\n]*/g, "");

test("Pagos: pide TODAS una sola vez y el filtro es el estándar, con el número de cada botón", () => {
  const src = codigo("components/finanzas/pagos/ListaCuentasPorPagar.jsx");
  assert.match(src, /url\.searchParams\.set\("estado", FILTRO_CUENTAS\.TODAS\)/);
  assert.match(src, /setCargando\(false\);\s*\}\s*\}, \[\]\);/, "cambiar de botón no puede volver a pedir");
  assert.match(src, /const cuentas = cuentasDelFiltro\(todas, filtro\);/);
  assert.match(src, /<SunmiFiltroEstado[\s\S]*?cantidad: listas \? cantidades\[o\.clave\] : null/);
  assert.match(src, /cantidadesPorFiltro\(\{ cuentas: todas, unidad, desplazamiento: desp, hoy, rangoFijo: rangoElegido \}\)/);
  assert.doesNotMatch(src, /SunmiSelectorDeOpciones/);
});

test("Gastos: el período en TODAS, los anteriores siempre, y la carga no depende de la solapa", () => {
  const src = codigo("components/finanzas/gastos/ListaGastos.jsx");
  assert.match(src, /consultaDelPeriodo\(\{ filtro: FILTRO_CUENTAS\.TODAS, rango, categoriaId: cat, destino \}\)/);
  assert.match(src, /consultaDeAnteriores\(\{ filtro: FILTRO_CUENTAS\.PENDIENTES, rango, categoriaId: cat, destino \}\)/);
  assert.match(src, /\}, \[desde, hasta, cat, destino\]\);/, "cambiar de botón no puede volver a pedir");
  assert.match(src, /respuestasDelFiltro\(\{ periodo: cargado\?\.periodo, anteriores: cargado\?\.anteriores, filtro \}\)/);
  assert.equal((src.match(/<SunmiFiltroEstado\s+opciones=\{opcionesDeEstado\}/g) || []).length, 2, "celular y escritorio");
  assert.doesNotMatch(src, /SunmiSelectorDeOpciones/);
});
