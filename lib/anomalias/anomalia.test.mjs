// CANDADOS DE LAS PIEZAS PURAS DE LAS ANOMALÍAS (2026-12-17).
//
// Los detectores se prueban contra Postgres en
// `scripts/pruebas-db/mcpAnomaliasOperativas.mjs`. Acá, lo que no toca la base:
// que un umbral mal escrito no corra en silencio con su valor por defecto, que
// el id sea una huella y no dependa de la llamada, y que la gravedad salga del
// impacto con su piso.

import test from "node:test";
import assert from "node:assert/strict";

import { UMBRALES, umbralesCambiados, umbralesDeLaLlamada } from "./umbrales.js";
import { anomalia, enHoraArgentina, GRAVEDAD, gravedadPorImpacto, idDeAnomalia, sinInternos } from "./anomalia.js";
import { DETECTORES, TIPOS_DE_ANOMALIA } from "./detectores.js";
import { cargaSinComa, FACTORES_SIN_COMA } from "./detectoresStock.js";

test("sin pedidos, los umbrales por defecto", () => {
  assert.deepEqual(umbralesDeLaLlamada(null).umbrales, UMBRALES);
  assert.deepEqual(umbralesCambiados(umbralesDeLaLlamada({}).umbrales), {});
});

test("un umbral que no existe se rechaza diciendo cuáles sí", () => {
  const r = umbralesDeLaLlamada({ negativoImpactoMinim: 5 });
  assert.match(r.error, /No existe el umbral negativoImpactoMinim/);
  assert.match(r.error, /negativoImpactoMinimo/);
});

test("valores imposibles se rechazan", () => {
  assert.ok(umbralesDeLaLlamada({ saltoDeCostoVeces: 0 }).error);
  assert.ok(umbralesDeLaLlamada({ saltoDeCostoVeces: -3 }).error);
  assert.ok(umbralesDeLaLlamada({ fraccionQueLoRevierte: 1.5 }).error);
  assert.ok(umbralesDeLaLlamada({ diasPorDefecto: 7.5 }).error);
  assert.ok(umbralesDeLaLlamada({ impactoCritico: 10, impactoAlto: 100 }).error);
});

test("un umbral pasado pisa el suyo y la respuesta lo repite", () => {
  const { umbrales } = umbralesDeLaLlamada({ negativoImpactoMinimo: 50 });
  assert.equal(umbrales.negativoImpactoMinimo, 50);
  assert.equal(umbrales.ajusteImpactoMinimo, UMBRALES.ajusteImpactoMinimo);
  assert.deepEqual(umbralesCambiados(umbrales), { negativoImpactoMinimo: 50 });
});

test("el id es la huella de tipo + ubicación + producto + origen, y nada más", () => {
  const a = idDeAnomalia({ tipo: "t", ubicacionId: 1, productoId: 2, origen: "mov:3" });
  assert.equal(a, idDeAnomalia({ tipo: "t", ubicacionId: 1, productoId: 2, origen: "mov:3" }));
  assert.match(a, /^an_[0-9a-f]{20}$/);
  for (const otro of [{ tipo: "u" }, { ubicacionId: 9 }, { productoId: 9 }, { origen: "mov:4" }]) {
    assert.notEqual(a, idDeAnomalia({ tipo: "t", ubicacionId: 1, productoId: 2, origen: "mov:3", ...otro }));
  }
  // Los umbrales no entran: la misma anomalía con otros umbrales, el mismo id.
  const base = { tipo: "t", ubicacion: { id: 1 }, producto: { id: 2 }, origen: { clave: "mov:3" }, impacto: 500, estado: "pendiente" };
  const { umbrales: otros } = umbralesDeLaLlamada({ impactoMedio: 1, impactoAlto: 2, impactoCritico: 3 });
  assert.equal(anomalia(base, UMBRALES).id, anomalia(base, otros).id);
  assert.equal(anomalia(base, UMBRALES).id, a);
});

test("la gravedad sale del impacto, en valor absoluto, con piso", () => {
  assert.equal(gravedadPorImpacto(-63_380_646.4, UMBRALES), GRAVEDAD.CRITICA);
  assert.equal(gravedadPorImpacto(1_000_000, UMBRALES), GRAVEDAD.ALTA);
  assert.equal(gravedadPorImpacto(100_000, UMBRALES), GRAVEDAD.MEDIA);
  assert.equal(gravedadPorImpacto(99_999, UMBRALES), GRAVEDAD.BAJA);
  assert.equal(gravedadPorImpacto(null, UMBRALES), GRAVEDAD.BAJA);
  assert.equal(gravedadPorImpacto(10, UMBRALES, GRAVEDAD.MEDIA), GRAVEDAD.MEDIA);
  assert.equal(gravedadPorImpacto(50_000_000, UMBRALES, GRAVEDAD.MEDIA), GRAVEDAD.CRITICA);
});

test("sin impacto, se dice por qué; y lo interno no sale", () => {
  const a = sinInternos(anomalia({ tipo: "t", origen: { clave: "x" }, impacto: null, impactoSinDato: "no hay costo", estado: "pendiente" }, UMBRALES));
  assert.deepEqual(a.impactoEconomico, { sinDato: true, motivo: "no hay costo" });
  assert.equal("_orden" in a, false);
});

test("las fechas van en hora de Argentina: una venta a las 22:30 es de su día", () => {
  // 22:30 del 5 en Argentina es 01:30 del 6 en UTC.
  assert.equal(enHoraArgentina("2026-12-06T01:30:00.000Z"), "2026-12-05T22:30:00.000-03:00");
  assert.equal(enHoraArgentina(new Date("2026-12-06T01:30:00.000Z")), "2026-12-05T22:30:00.000-03:00");
  assert.equal(enHoraArgentina("2026-12-05T03:00:00Z"), "2026-12-05T00:00:00.000-03:00");
  // Es el mismo instante.
  assert.equal(Date.parse(enHoraArgentina("2026-12-06T01:30:00.123Z")), Date.parse("2026-12-06T01:30:00.123Z"));
  // Lo que no es un instante en UTC queda igual: un día, un texto, null.
  for (const x of ["2026-12-05", "mov:123", null, 5]) assert.equal(enHoraArgentina(x), x);
  // Y en la anomalía: la fecha y los instantes del origen y la evidencia.
  const a = anomalia({ tipo: "t", origen: { clave: "x", instante: "2026-12-06T01:30:00.000Z" }, fecha: "2026-12-06T01:30:00.000Z", evidencia: { loCerro: { instante: "2026-12-06T01:30:00.000Z", dia: "2026-12-05" } }, estado: "pendiente" }, UMBRALES);
  assert.deepEqual([a.fecha, a.origen.instante, a.evidencia.loCerro.instante, a.evidencia.loCerro.dia, a.origen.clave], ["2026-12-05T22:30:00.000-03:00", "2026-12-05T22:30:00.000-03:00", "2026-12-05T22:30:00.000-03:00", "2026-12-05", "x"]);
});

test("carga sin coma: el factor más chico que devuelve el saldo o la cantidad a la escala", () => {
  // Supremas en pruebas: el ajuste 16907 dejó 9.900 kg; su mayor saldo era 13 kg.
  const h = { n: 8, mayor: 12.202, mayorSaldo: 13 };
  assert.deepEqual(cargaSinComa({ posterior: 9900, delta: 9910 }, h), { que: "saldo", valor: 9900, factor: 1000, seria: 9.9, escala: 13 });
  // 120 con escala 13: dividido por 10 son 12.
  assert.equal(cargaSinComa({ posterior: 120, delta: 110 }, h).factor, 10);
  // Se mira el SALDO, no lo que movió (2026-12-17, corrida con datos reales):
  // un conteo que cancela un negativo grande y deja un saldo de su escala no es
  // una carga sin coma. DERNA PETACA −1.116 → 300 y Fernet −60 → 24.
  assert.equal(cargaSinComa({ posterior: 0, delta: -9900 }, h), null);
  assert.equal(cargaSinComa({ posterior: 300, delta: 1416 }, { n: 8, mayor: 240, mayorSaldo: 360 }), null);
  assert.equal(cargaSinComa({ posterior: 24, delta: 84 }, { n: 8, mayor: 12, mayorSaldo: 30 }), null);
  // En su escala, o tan grande que ni por mil entra: nada.
  assert.equal(cargaSinComa({ posterior: 10, delta: -50 }, { n: 1, mayor: 60, mayorSaldo: 60 }), null);
  assert.equal(cargaSinComa({ posterior: 500000, delta: 500000 }, h), null);
  // Sin historial no se dice nada.
  assert.equal(cargaSinComa({ posterior: 9900, delta: 9910 }, { n: 0, mayor: null, mayorSaldo: null }), null);
  assert.equal(cargaSinComa({ posterior: 9900, delta: 9910 }, undefined), null);
  assert.deepEqual([...FACTORES_SIN_COMA], [10, 100, 1000]);
});

test("un tipo por detector, sin repetidos, cada uno dice qué servicio reutiliza", () => {
  assert.equal(new Set(TIPOS_DE_ANOMALIA).size, DETECTORES.length);
  for (const d of DETECTORES) {
    assert.ok(typeof d.detectar === "function", d.tipo);
    assert.ok(d.reutiliza && d.reutiliza.length > 20, d.tipo);
  }
});
