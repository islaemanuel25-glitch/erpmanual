// scripts/test/avisoDeTope.test.mjs
//
// Candado del aviso de tiempos: que lo que se acerca a su tope se diga antes de
// que lo corte, y que los tres corredores lo digan. Ver `avisoDeTope.mjs`.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resumenDeTiempos, topeDelJobMs } from "./avisoDeTope.mjs";
import { sinComentarios } from "./sinComentarios.mjs";

const MIN = 60 * 1000;
const avisos = (lineas) => lineas.filter((l) => l.startsWith("::warning"));

test("dice lo más lento y avisa recién pasado el 60 % de SU tope", () => {
  // Los tiempos son los de la corrida 53189487225 de main.
  const medidas = [
    { que: "topesDeTransaccion.mjs", ms: 253_000, topeMs: 20 * MIN },
    { que: "contrapruebasRevision.mjs", ms: 1_124_000, topeMs: 20 * MIN },
  ];
  const lineas = resumenDeTiempos(medidas);
  assert.equal(lineas[0], "Lo más lento: contrapruebasRevision.mjs, 1124 s de 1200 s (94 %)");
  assert.equal(avisos(lineas).length, 1);
  assert.match(avisos(lineas)[0], /contrapruebasRevision\.mjs: 1124 s de 1200 s/);
  // El mismo tiempo contra el tope propio de una hora no avisa.
  assert.deepEqual(avisos(resumenDeTiempos([{ ...medidas[1], topeMs: 60 * MIN }])), []);
  // El borde: justo en el 60 % no, apenas pasado sí.
  assert.equal(avisos(resumenDeTiempos([{ que: "x", ms: 12 * MIN, topeMs: 20 * MIN }])).length, 0);
  assert.equal(avisos(resumenDeTiempos([{ que: "x", ms: 12 * MIN + 1, topeMs: 20 * MIN }])).length, 1);
});

test("el total se compara contra el tope del job, y sin tope no avisa", () => {
  assert.equal(topeDelJobMs({ TOPE_DEL_JOB_MIN: "20" }), 20 * MIN);
  assert.equal(topeDelJobMs({}), null);
  const caso = [{ que: "el caso MC-1", ms: 40_000 }];
  const cerca = resumenDeTiempos(caso, { que: "la parte 2 de 6", ms: 15 * MIN, topeMs: 20 * MIN });
  assert.deepEqual(cerca.slice(0, 2), ["Lo más lento: el caso MC-1, 40 s", "En total: la parte 2 de 6, 900 s de 1200 s (75 %)"]);
  assert.equal(avisos(cerca).length, 1);
  assert.deepEqual(avisos(resumenDeTiempos(caso, { que: "la corrida", ms: 99 * MIN, topeMs: null })), []);
});

test("los tres corredores lo imprimen y el aviso no cambia su salida", () => {
  for (const archivo of ["scripts/test/correrPruebasDeBase.mjs", "scripts/contrapruebas-revision.mjs", "scripts/pruebas-db/contrapruebasRevision.mjs"]) {
    const fuente = sinComentarios(readFileSync(archivo, "utf8"));
    assert.match(fuente, /for \(const l of resumenDeTiempos\([\s\S]{0,300}?\)\) console\.log\(l\);/, archivo);
    assert.match(fuente, /topeMs: topeDelJobMs\(process\.env\)/, archivo);
    assert.match(fuente, /process\.exit\((?:codigo|fallas === 0 \? 0 : 1)\);\s*$/, archivo);
  }
});
