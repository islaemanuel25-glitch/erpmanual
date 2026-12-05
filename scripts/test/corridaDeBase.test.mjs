// scripts/test/corridaDeBase.test.mjs
//
// Candado de la corrida de pruebas contra la base (`npm run test:db`): que una
// prueba en rojo NO pueda pasar como verde. Ver `corridaDeBase.mjs`.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const { CARPETA, NO_SON_PRUEBAS, pruebasDeBase, veredicto, resumenDeCorrida, sinSecretos } = await import("./corridaDeBase.mjs");

const sinComentarios = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

// Con --others: una prueba recién escrita también cuenta (regla 10).
const archivosDelRepo = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "scripts/pruebas-db"], {
  encoding: "utf8",
})
  .split("\n")
  .filter(Boolean);

test("verde es SOLO salir con 0 por sí misma", () => {
  assert.equal(veredicto({ status: 0 }), "verde");
  assert.equal(veredicto({ status: 1 }), "roja");
  assert.equal(veredicto({ status: 2 }), "roja");
  assert.equal(veredicto({ status: null, signal: "SIGTERM" }), "colgada");
  assert.equal(veredicto({ status: 0, signal: "SIGKILL" }), "colgada");
  assert.equal(veredicto({ status: null, error: { code: "ETIMEDOUT" } }), "colgada");
  assert.equal(veredicto({ status: 0, error: { code: "ENOENT" } }), "no_corrio");
  assert.equal(veredicto({}), "roja");
});

test("una roja pone la corrida en rojo y queda listada por nombre", () => {
  const r = resumenDeCorrida([
    { archivo: `${CARPETA}a.mjs`, status: 0 },
    { archivo: `${CARPETA}b.mjs`, status: 1 },
    { archivo: `${CARPETA}c.mjs`, status: null, error: { code: "ETIMEDOUT" } },
  ]);
  assert.equal(r.codigo, 1);
  assert.deepEqual(r.malas.map((m) => m.archivo), [`${CARPETA}b.mjs`, `${CARPETA}c.mjs`]);
  assert.match(r.lineas.join("\n"), /✗ scripts\/pruebas-db\/b\.mjs — salió con 1/);
  assert.match(r.lineas.join("\n"), /✗ scripts\/pruebas-db\/c\.mjs — se colgó/);
  assert.match(r.lineas[0], /1 de 3/);
});

test("todas verdes sale con 0; ninguna corrida no vale", () => {
  assert.equal(resumenDeCorrida([{ archivo: "x", status: 0 }]).codigo, 0);
  assert.equal(resumenDeCorrida([]).codigo, 1);
  assert.equal(resumenDeCorrida(undefined).codigo, 1);
});

test("entran todas las de la carpeta, sin los ayudantes ni lib/", () => {
  const lista = pruebasDeBase(archivosDelRepo);
  for (const t of ["pedidosEnviarCancelar", "azulChatVentasResumen", "cierreCaja", "cajaMovimientoAtomico", "bitacoraCompleta"]) {
    assert.ok(lista.includes(`${CARPETA}${t}.mjs`), `falta ${t}`);
  }
  assert.ok(lista.every((a) => !a.includes("/lib/")), "entró algo de lib/");
  for (const a of Object.keys(NO_SON_PRUEBAS)) assert.ok(!lista.includes(a), `entró ${a}`);
  assert.ok(lista.length >= 60, `solo ${lista.length}`);
});

test("cada exención existe y dice por qué", () => {
  for (const [a, motivo] of Object.entries(NO_SON_PRUEBAS)) {
    assert.ok(existsSync(a), `${a} ya no existe: sacarla de la lista`);
    assert.ok(motivo.length > 20, `${a} sin motivo`);
  }
});

test("cada prueba puede salir con error: si no, su rojo no llega a la corrida", () => {
  // `process.exit(0)` y `process.exit(2)` (el aborto por falta de URL o de
  // secreto) no cuentan: hace falta una salida que dependa de las fallas.
  const salidaConFallas = /process\.exit\(\s*(?!0\s*\)|2\s*\))[^)\s][^)]*\)|process\.exitCode\s*=/;
  const mudas = pruebasDeBase(archivosDelRepo).filter((a) => !salidaConFallas.test(sinComentarios(readFileSync(a, "utf8"))));
  assert.deepEqual(mudas, []);
});

test("npm run test:db es este corredor", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  assert.equal(pkg.scripts["test:db"], "node scripts/test/correrPruebasDeBase.mjs");
  const corredor = sinComentarios(readFileSync("scripts/test/correrPruebasDeBase.mjs", "utf8"));
  assert.match(corredor, /"--others"/);
  assert.match(corredor, /process\.exit\(codigo\)/);
  assert.match(corredor, /sinSecretos\(/);
});

test("la salida que se muestra no lleva la URL de la base", () => {
  assert.equal(sinSecretos("Base: postgresql://erp:clave@localhost:5432/erpazul_al ok"), "Base: postgresql://… ok");
  assert.equal(sinSecretos("postgres://u:p@h/db"), "postgresql://…");
});
