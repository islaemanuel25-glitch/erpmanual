// Candados de los sueltos por unidad que tenía un producto en un momento
// (2026-12-27). Las filas tienen la forma de `ReinterpretacionDeStock`: el
// valor es texto, y null cuando la ficha no tenía sueltos. El camino entero,
// contra la base, está en `scripts/pruebas-db/escalaAlDeshacer.mjs`.

import { test } from "node:test";
import assert from "node:assert/strict";

import { dejoDeSerEntera, enLaEscalaDeHoy, sueltosEnElMomento } from "./sueltosDeEntonces.js";

const a = (hora) => new Date(`2026-12-27T${hora}:00.000Z`);
const momento = a("12:00");

test("sin ningún cambio, los sueltos de hoy", () => {
  assert.equal(sueltosEnElMomento({ momento, sueltosHoy: 20 }), 20);
  assert.equal(sueltosEnElMomento({ cambios: [], momento, sueltosHoy: null }), null);
});

test("un cambio posterior: lo que valía antes de él", () => {
  assert.equal(sueltosEnElMomento({ cambios: [{ instante: a("13:00"), valorAnterior: null }], momento, sueltosHoy: 20 }), null);
  assert.equal(sueltosEnElMomento({ cambios: [{ instante: a("13:00"), valorAnterior: "20" }], momento, sueltosHoy: null }), 20);
});

test("dos cambios posteriores: manda el primero, vengan en el orden que vengan", () => {
  const cambios = [{ instante: a("14:00"), valorAnterior: "10" }, { instante: a("13:00"), valorAnterior: "20" }];
  assert.equal(sueltosEnElMomento({ cambios, momento, sueltosHoy: null }), 20);
  assert.equal(sueltosEnElMomento({ cambios: cambios.toReversed(), momento, sueltosHoy: null }), 20);
});

test("un cambio anterior al momento no cuenta", () => {
  const antes = { instante: a("11:00"), valorAnterior: null };
  assert.equal(sueltosEnElMomento({ cambios: [antes], momento, sueltosHoy: 20 }), 20);
  assert.equal(sueltosEnElMomento({ cambios: [antes, { instante: a("13:00"), valorAnterior: "20" }], momento, sueltosHoy: 10 }), 20);
});

test("la cantidad se convierte con los dos, y sin cambio queda igual", () => {
  assert.equal(enLaEscalaDeHoy("10.000", { sueltosAlMoverse: null, sueltosHoy: 20 }), 200);
  assert.equal(enLaEscalaDeHoy("200.000", { sueltosAlMoverse: 20, sueltosHoy: null }), 10);
  assert.equal(enLaEscalaDeHoy("8.075", { sueltosAlMoverse: null, sueltosHoy: null }), 8.075);
});

test("deja de ser entera solo la que lo era", () => {
  assert.equal(dejoDeSerEntera("15.000", 0.75), true);
  assert.equal(dejoDeSerEntera("200.000", 10), false);
  assert.equal(dejoDeSerEntera("8.075", 8.075), false);
});
