// Candado: el listado de Reportes de ventas filtra por forma de pago con la
// MISMA regla que el resumen y el desglose (2026-12-02).
//
// Antes el listado comparaba la columna `Venta.formaPago` y el resumen buscaba
// un pago de ese medio: una venta mixta contaba en el resumen y en el desglose
// de efectivo, y no aparecía en la lista filtrada por efectivo. Con los chips
// del celular —"Efectivo · N", con N del desglose— la diferencia se habría visto
// en cada toque.
//
// La consulta se ejerció contra Postgres por la ruta real con el arnés de
// `erpazul-fixtures-dev/reportes-chips-lista.mjs`.
//
//   node --import ./scripts/alias-loader.mjs --test lib/reportes-ventas/condicionDeMedio.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { condicionDeMedio, whereVentasDelPeriodo } from "./resumenVentas.js";

test("un medio va por los pagos de la venta; una clave vieja, por la columna", () => {
  assert.deepEqual(condicionDeMedio("efectivo"), { pagos: { some: { medio: "EFECTIVO" } } });
  assert.deepEqual(condicionDeMedio("mercadopago"), { pagos: { some: { medio: "MERCADOPAGO" } } });
  assert.deepEqual(condicionDeMedio("mixto"), { formaPago: "mixto" });
  assert.deepEqual(condicionDeMedio(""), {});
  assert.deepEqual(condicionDeMedio(null), {});
});

test("el resumen usa la misma condición", () => {
  const w = JSON.stringify(whereVentasDelPeriodo({ fechaDesde: "2026-12-01", fechaHasta: "2026-12-02", localId: 1, formaPago: "efectivo" }));
  assert.ok(w.includes(JSON.stringify(condicionDeMedio("efectivo")).slice(1, -1)), "el resumen dejó de filtrar por los pagos");
});

test("el listado filtra con la condición compartida y no por la columna", () => {
  const fuente = fs
    .readFileSync("app/api/reportes-ventas/listado/route.js", "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "");
  assert.match(fuente, /condicionDeMedio\(formaPagoParam\)/, "el listado dejó de usar la regla del resumen");
  assert.doesNotMatch(fuente, /where\.formaPago\s*=/, "el listado volvió a comparar la columna formaPago");
});
