// scripts/test/corridaDeBase.test.mjs
//
// Candado de la corrida de pruebas contra la base (`npm run test:db`): que una
// prueba en rojo NO pueda pasar como verde. Ver `corridaDeBase.mjs`.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";

const {
  CARPETA,
  NO_SON_PRUEBAS,
  CORREN_SOLAS,
  TOPE_POR_PRUEBA_MS,
  topeDe,
  elegirPruebas,
  LENTAS_PRIMERO,
  pruebasDeBase,
  planDeCorrida,
  nombreDeBaseDePrueba,
  veredicto,
  resumenDeCorrida,
  sinSecretos,
  afirmacionesQueFallaron,
} = await import("./corridaDeBase.mjs");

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
  const sale = (texto) => salidaConFallas.test(texto);
  // O se la da el arnés que comparten las entregas, `correr`: tiene que
  // importarlo Y correr adentro, y el que sale es él.
  const ARNES = `${CARPETA}lib/entregaPreparada.mjs`;
  const delArnes = sinComentarios(readFileSync(ARNES, "utf8")).split(/export async function correr\(/)[1] ?? "";
  assert.ok(sale(delArnes), "el arnés ya no sale con error");
  const correConElArnes = (texto) =>
    /import \{[^}]*\bcorrer\b[^}]*\} from "\.\/lib\/entregaPreparada\.mjs"/.test(texto) && /^await correr\(/m.test(texto);
  const muda = (texto) => !sale(texto) && !correConElArnes(texto);
  const mudas = pruebasDeBase(archivosDelRepo).filter((a) => muda(sinComentarios(readFileSync(a, "utf8"))));
  assert.deepEqual(mudas, []);
  assert.ok(muda('import { igual } from "./lib/entregaPreparada.mjs";\nigual("a", 1, 2);'), "importar el arnés sin correr adentro no alcanza");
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

// ── LA CORRIDA EN PARALELO (2026-12-06) ─────────────────────────────────────
//
// Correr de a varias no puede costar una sola prueba: el plan reparte y ordena,
// nunca saca ni repite. Y dos pruebas nunca comparten base: si compartieran,
// lo que una monta lo vería la otra, que es justo lo que obligaba a correrlas
// de a una.

test("el plan corre todas, cada una una sola vez, y las lentas primero", () => {
  const lista = pruebasDeBase(archivosDelRepo);
  const { enParalelo, solas } = planDeCorrida(lista);
  const juntas = [...enParalelo, ...solas];
  assert.equal(juntas.length, lista.length, "el plan perdió o repitió pruebas");
  assert.deepEqual([...juntas].sort(), [...lista].sort());
  for (const a of solas) assert.ok(Object.hasOwn(CORREN_SOLAS, a), `${a} corre sola sin estar en la lista`);
  const lentas = LENTAS_PRIMERO.filter((a) => lista.includes(a));
  assert.deepEqual(enParalelo.slice(0, lentas.length), lentas, "las lentas no arrancan primero");
  assert.deepEqual(planDeCorrida([]), { enParalelo: [], solas: [] });
});

test("cada prueba que corre sola, o que arranca primero, existe y es prueba", () => {
  const lista = pruebasDeBase(archivosDelRepo);
  for (const [a, { motivo }] of Object.entries(CORREN_SOLAS)) {
    assert.ok(lista.includes(a), `${a} no es una prueba de la corrida: sacarla de CORREN_SOLAS`);
    assert.ok(motivo.length > 20, `${a} sin motivo`);
  }
  for (const a of LENTAS_PRIMERO) assert.ok(lista.includes(a), `${a} no es una prueba de la corrida: sacarla de LENTAS_PRIMERO`);
});

test("el tope es de veinte minutos para todas, menos las contrapruebas enteras", () => {
  const lista = pruebasDeBase(archivosDelRepo);
  const otras = lista.filter((a) => topeDe(a) !== 20 * 60 * 1000);
  assert.equal(TOPE_POR_PRUEBA_MS, 20 * 60 * 1000);
  assert.deepEqual(otras, [`${CARPETA}contrapruebasRevision.mjs`]);
  assert.equal(topeDe(otras[0]), 60 * 60 * 1000);
  const corredor = sinComentarios(readFileSync("scripts/test/correrPruebasDeBase.mjs", "utf8"));
  // Las tres llamadas que corren una prueba le pasan SU tope.
  assert.equal(corredor.match(/topeMsDe\(archivo\)\), inicio\)/g)?.length, 3);
});

test("sin opciones corre todo; --sin saca solo lo nombrado y un nombre que no existe frena", () => {
  const lista = pruebasDeBase(archivosDelRepo);
  const contra = `${CARPETA}contrapruebasRevision.mjs`;
  assert.deepEqual(elegirPruebas(lista, []), { aCorrer: lista, afuera: [] });
  const sin = elegirPruebas(lista, ["--sin=contrapruebasRevision"]);
  assert.deepEqual(sin.afuera, [contra]);
  assert.deepEqual([...sin.aCorrer, contra].sort(), lista);
  assert.deepEqual(elegirPruebas(lista, ["cierreCaja"]).aCorrer, [`${CARPETA}cierreCaja.mjs`]);
  assert.throws(() => elegirPruebas(lista, ["--sin=contraprueba"]), /no existen/);
  assert.throws(() => elegirPruebas(lista, ["noExiste"]), /no existen/);
});

test("dos pruebas nunca comparten base, y el nombre entra en Postgres", () => {
  const lista = pruebasDeBase(archivosDelRepo);
  for (const base of ["erpazul_al", "erpazul_al_con_un_nombre_bastante_largo_para_cortar"]) {
    const nombres = lista.map((a) => nombreDeBaseDePrueba(base, a));
    assert.equal(new Set(nombres).size, nombres.length, `dos pruebas comparten base sobre ${base}`);
    for (const n of nombres) {
      assert.ok(n.length <= 63, `${n} no entra en los 63 de Postgres`);
      assert.notEqual(n, base, "una prueba usaría la base de la corrida");
      assert.notEqual(n, `${base}_t_plantilla`, "una prueba usaría la plantilla");
    }
  }
});

test("el corredor le da a cada prueba en paralelo SU base, no la de la corrida", () => {
  const corredor = sinComentarios(readFileSync("scripts/test/correrPruebasDeBase.mjs", "utf8"));
  assert.match(corredor, /nombreDeBaseDePrueba\(BASE_CORRIDA, archivo\)/);
  assert.match(corredor, /DATABASE_URL: urlDe\(nombre\)/);
  assert.match(corredor, /TEMPLATE "\$\{PLANTILLA\}"/);
  assert.match(corredor, /planDeCorrida\(aCorrer\)/);
});

// La salida es la de verdad: una prueba de `node:test` corrida como la corre
// el corredor (`node archivo.mjs`, que escribe TAP), con la afirmación que
// falla ANTES de otras que pasan —el caso que el final de la salida cortaba—,
// y un renglón `✗` como el de las pruebas que llevan su propia cuenta.
test("lo que falló se muestra entero aunque no sea lo último de la salida", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "corrida-"));
  const archivo = path.join(dir, "falla.mjs");
  writeFileSync(
    archivo,
    [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'test("la que falla", () => { assert.equal(1, 2, "MOTIVO-DE-LA-FALLA"); });',
      ...Array.from({ length: 30 }, (_, i) => `test("pasa ${i}", () => {});`),
      'console.log("  ✗ una propia — RENGLON-PROPIO");',
    ].join("\n")
  );
  // Sin el contexto del `node --test` que corre ESTE archivo: con él, el hijo
  // le habla al padre en su protocolo y no escribe el TAP que ve el corredor.
  const { NODE_TEST_CONTEXT: _ctx, ...env } = process.env;
  const r = spawnSync(process.execPath, [archivo], { encoding: "utf8", env });
  rmSync(dir, { recursive: true, force: true });
  const salida = r.stdout + r.stderr;
  assert.ok(!salida.split("\n").slice(-25).join("\n").includes("MOTIVO-DE-LA-FALLA"), "el caso no reproduce el corte: el motivo ya entra en el final");
  const fallaron = afirmacionesQueFallaron(salida).join("\n");
  assert.match(fallaron, /not ok 1 - la que falla/);
  assert.match(fallaron, /MOTIVO-DE-LA-FALLA/);
  assert.match(fallaron, /RENGLON-PROPIO/);
  assert.doesNotMatch(fallaron, /pasa 3/, "se mezclaron las que pasaron");
});

test("el corredor muestra lo que falló de cada prueba roja", () => {
  const corredor = sinComentarios(readFileSync("scripts/test/correrPruebasDeBase.mjs", "utf8"));
  assert.match(corredor, /afirmacionesQueFallaron\(r\.salida\)/);
});
