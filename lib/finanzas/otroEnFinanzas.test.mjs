// «OTRO» EN FINANZAS: GASTOS, PAGOS A PROVEEDORES, PAGO A DEPÓSITO Y RESUMEN.
//
//   node --import ./scripts/alias-loader.mjs --test lib/finanzas/otroEnFinanzas.test.mjs
//
// Hasta el 2026-11-30 el chip «Otro» estaba apagado en estas cuatro pantallas.
// Desde entonces el rango elegido viaja en la URL —`unidad=OTRO&desde&hasta`,
// los nombres de Tesorería—, se describe como "Período elegido" y se le pide a
// la API sin desplazamiento. Estos candados cuidan los eslabones puros.

import { test } from "node:test";
import assert from "node:assert/strict";

const {
  parseContextoFinanzas,
  serializarContextoFinanzas,
  parseContextoPagos,
  serializarContextoPagos,
  parseContextoGastos,
  urlDeGastos,
  urlDeGastosDelResumen,
  urlDelLocal,
  periodoParaLaApi,
} = await import("@/lib/finanzas/contextoFinanzas");
const { descripcionDePagos } = await import("@/lib/finanzas/calendarioDePagos");

const RANGO = { desde: "2026-11-01", hasta: "2026-11-10" };

test("el contexto de Finanzas lee y escribe «Otro» con desde/hasta, sin desplazamiento", () => {
  const c = parseContextoFinanzas(new URLSearchParams("unidad=OTRO&desde=2026-11-01&hasta=2026-11-10&desp=-3"));
  assert.deepEqual(c, { unidad: "OTRO", desp: 0, ...RANGO });
  assert.equal(serializarContextoFinanzas(c), "unidad=OTRO&desde=2026-11-01&hasta=2026-11-10");
  assert.equal(urlDelLocal(7, c), "/modulos/finanzas/local/7?unidad=OTRO&desde=2026-11-01&hasta=2026-11-10");
});

test("una fecha mal escrita se descarta y queda pidiendo el rango", () => {
  const c = parseContextoFinanzas({ unidad: "OTRO", desde: "2026-02-30", hasta: "2026-03-05" });
  assert.equal(c.unidad, "OTRO");
  assert.equal(c.desde, null);
  assert.equal(c.hasta, "2026-03-05");
  assert.equal(periodoParaLaApi(c), null, "con una sola fecha no se le pide nada a la API");
});

test("a la API: con «Otro» van las fechas y no el desplazamiento; sin «Otro», al revés", () => {
  assert.equal(periodoParaLaApi({ unidad: "OTRO", ...RANGO }).toString(), "unidad=OTRO&desde=2026-11-01&hasta=2026-11-10");
  assert.equal(periodoParaLaApi({ unidad: "SEMANA", desp: -2 }).toString(), "unidad=SEMANA&desplazamiento=-2");
  assert.equal(periodoParaLaApi({}).toString(), "unidad=DIA&desplazamiento=0");
});

test("Pagos y Gastos conservan la pestaña y el rango; volver de una cuenta cae en el mismo lugar", () => {
  const pagos = parseContextoPagos(new URLSearchParams("estado=PAGADAS&unidad=OTRO&desde=2026-11-01&hasta=2026-11-10"));
  assert.deepEqual(pagos, { estado: "PAGADAS", unidad: "OTRO", desp: 0, ...RANGO });
  assert.equal(serializarContextoPagos(pagos), "estado=PAGADAS&unidad=OTRO&desde=2026-11-01&hasta=2026-11-10");

  const gastos = parseContextoGastos(new URLSearchParams("unidad=OTRO&desde=2026-11-01&hasta=2026-11-10&cat=4"));
  assert.equal(gastos.unidad, "OTRO");
  assert.equal(gastos.desde, RANGO.desde);
  assert.equal(urlDeGastos(gastos), "/modulos/finanzas/gastos?unidad=OTRO&desde=2026-11-01&hasta=2026-11-10&cat=4");
});

test("el «Ver gastos» del Resumen lleva el rango elegido", () => {
  const url = urlDeGastosDelResumen({ unidad: "OTRO", desp: null, ...RANGO, localId: 3, esDeposito: true });
  assert.equal(url, "/modulos/finanzas/gastos?estado=TODAS&unidad=OTRO&desde=2026-11-01&hasta=2026-11-10&destino=3");
  // Y sin «Otro» queda idéntico a como era.
  assert.equal(urlDeGastosDelResumen({ unidad: "SEMANA", desp: -1 }), "/modulos/finanzas/gastos?estado=TODAS&unidad=SEMANA&desp=-1");
});

test("con un rango elegido, Pagos y Gastos describen «Período elegido» con ese rango", () => {
  const d = descripcionDePagos({ unidad: "OTRO", filtro: "PENDIENTES", hoy: "2026-11-30", rangoFijo: RANGO });
  assert.equal(d.titulo, "Período elegido");
  assert.deepEqual(d.rango, RANGO);
  // Sin rango, igual que siempre.
  const sem = descripcionDePagos({ unidad: "SEMANA", desplazamiento: 0, filtro: "PENDIENTES", hoy: "2026-11-30" });
  assert.notEqual(sem.titulo, "Período elegido");
});
