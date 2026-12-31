// NINGÚN CÓDIGO DE ACCIÓN DE STOCK LLEGA A LA PANTALLA (2026-12-31).
//
//   node --import ./scripts/alias-loader.mjs --test lib/stock/textoDeAccionDeStock.test.mjs
//
// El Panel mostraba "Stock: CONTROL_CONTEO (20 → 18)". Las acciones salen de
// donde se definen, y lo que escribe cada `auditoriaStock.create` se lee del
// código: una acción nueva sin texto pone esto en rojo.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { ACCION_LIMITES, TEXTO_DE_ACCION_DE_STOCK, esDelControlDeStock, textoDeAccionDeStock } from "./textoDeAccionDeStock.js";
import { ACCION_AUDITORIA_AJUSTE } from "./ajusteManual.js";
import { ACCION_AUDITORIA_CONTROL } from "./control/controlStock.js";
import { ACCIONES_RECEPCION } from "../transferencias/recepcion.js";

const CON_NOMBRE = { ACCION_AUDITORIA_AJUSTE, ACCION_AUDITORIA_CONTROL, ACCIONES_RECEPCION };

test("CADA ACCIÓN QUE SE GUARDA TIENE SU TEXTO, y ninguno es un código", () => {
  const todas = [...Object.values(CON_NOMBRE).flatMap((x) => Object.values(x)), ACCION_LIMITES];
  assert.deepEqual(todas.filter((a) => !Object.hasOwn(TEXTO_DE_ACCION_DE_STOCK, a)), []);
  for (const t of Object.values(TEXTO_DE_ACCION_DE_STOCK)) assert.doesNotMatch(t, /_|[A-Z]{3,}/);
  assert.equal(new Set(Object.values(TEXTO_DE_ACCION_DE_STOCK)).size, todas.length, "dos acciones dicen lo mismo");
});

test("NADIE ESCRIBE OTRA ACCIÓN: los literales que se guardan están en la lista", () => {
  const archivos = execFileSync("git", ["grep", "--untracked", "-lE", "auditoriaStock\\.create", "--", "app/**/*.js", "lib/**/*.js"], { encoding: "utf8" }).split("\n").filter(Boolean);
  assert.ok(archivos.length >= 4, `se miraron ${archivos.length}`);
  let vistos = 0;
  for (const f of archivos) {
    const codigo = readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
    // Desde cada `auditoriaStock.create` hasta su `accion`, sin pasarse a lo
    // que viene después: la bitácora también tiene una `accion`.
    for (const [, valor] of codigo.matchAll(/auditoriaStock\.create(?:Many)?\((?:(?!\}\);)[\s\S]){0,600}?accion: ([^,\n]+)/g)) {
      vistos += 1;
      const literal = valor.match(/^"([^"]+)"$/)?.[1];
      if (literal) assert.ok(Object.hasOwn(TEXTO_DE_ACCION_DE_STOCK, literal), `${f}: ${literal}`);
    }
  }
  assert.ok(vistos >= 4, `se vieron ${vistos} acciones`);
});

test("una acción que ya no se usa: un texto general, nunca el código", () => {
  assert.equal(textoDeAccionDeStock("ACCION_VIEJA"), "Cambio de stock");
  assert.equal(textoDeAccionDeStock("toString"), "Cambio de stock");
  assert.equal(textoDeAccionDeStock(null), "Cambio de stock");
});

test("solo los conteos son del Control de stock", () => {
  for (const a of Object.values(ACCION_AUDITORIA_CONTROL)) assert.equal(esDelControlDeStock(a), true, a);
  for (const a of [...Object.values(ACCION_AUDITORIA_AJUSTE), ...Object.values(ACCIONES_RECEPCION), ACCION_LIMITES]) assert.equal(esDelControlDeStock(a), false, a);
});
