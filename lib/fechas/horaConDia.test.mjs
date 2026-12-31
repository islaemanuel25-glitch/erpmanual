// LA HORA DICE EL DÍA CUANDO NO ES DE HOY, Y "HOY" ES EL DE ARGENTINA (2026-12-31).
//
//   node --import ./scripts/alias-loader.mjs --test lib/fechas/horaConDia.test.mjs
//
// "Últimas ventas" mostraba solo la hora: la de ayer a las 21:13 parecía de
// hoy. "Actividad reciente" decidía el día con el reloj del aparato, y la
// "Abierto desde 21:16" de una caja no decía que era de anoche.

import { test } from "node:test";
import assert from "node:assert/strict";
import { esDeHoyAR, horaConDiaAR } from "./horaConDia.js";

// 31/12/2026 09:00 de Argentina.
const AHORA = new Date("2026-12-31T12:00:00.000Z");

test("de hoy: la hora sola", () => {
  assert.equal(horaConDiaAR("2026-12-31T11:05:00.000Z", AHORA), "08:05");
});

test("de ayer a las 21:13: con el día, aunque en UTC ya sea hoy", () => {
  // 00:13 del 31 en UTC, 21:13 del 30 en Argentina.
  assert.equal(horaConDiaAR("2026-12-31T00:13:00.000Z", AHORA), "30/12 21:13");
  assert.equal(esDeHoyAR("2026-12-31T00:13:00.000Z", AHORA), false);
});

test("a los dos lados de las 00:00 de Argentina", () => {
  assert.equal(horaConDiaAR("2026-12-31T02:59:00.000Z", AHORA), "30/12 23:59");
  assert.equal(horaConDiaAR("2026-12-31T03:00:00.000Z", AHORA), "00:00");
  // De noche: en UTC ya es 1 de enero y acá sigue siendo el 31.
  assert.equal(horaConDiaAR("2026-12-31T11:05:00.000Z", new Date("2027-01-01T01:30:00.000Z")), "08:05");
});

test("NO DEPENDE DEL RELOJ DEL APARATO: el mismo resultado en otra zona", () => {
  const antes = process.env.TZ;
  try {
    for (const tz of ["Asia/Tokyo", "America/Los_Angeles", "UTC"]) {
      process.env.TZ = tz;
      assert.equal(horaConDiaAR("2026-12-31T00:13:00.000Z", AHORA), "30/12 21:13", tz);
      assert.equal(horaConDiaAR("2026-12-31T11:05:00.000Z", AHORA), "08:05", tz);
    }
  } finally {
    if (antes === undefined) delete process.env.TZ;
    else process.env.TZ = antes;
  }
});

test("sin fecha, o con una que no es: la raya", () => {
  for (const x of [null, undefined, "", "cualquier cosa"]) assert.equal(horaConDiaAR(x, AHORA), "—");
});
