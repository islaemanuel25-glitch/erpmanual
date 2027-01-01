// scripts/test/repartoDeCasos.test.mjs
//
// Candado del reparto de las contrapruebas: que partirlas entre máquinas no
// pierda ni repita un caso, y que el workflow corra TODAS las partes. Una parte
// que falta no da rojo sola: la corrida queda verde con casos sin correr.
// Ver `repartoDeCasos.mjs`.

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import yaml from "js-yaml";
import { casosDeLaParte, leerParte } from "./repartoDeCasos.mjs";

const DE_CANDADOS = "scripts/contrapruebas-revision.mjs";
const DE_BASE = "scripts/pruebas-db/contrapruebasRevision.mjs";
const WORKFLOW = ".github/workflows/verificacion.yml";

// Solo se listan los casos: la URL no llega a usarse.
const listar = (script, ...args) =>
  execFileSync(process.execPath, ["--import", "./scripts/alias-loader.mjs", script, "--listar", ...args], {
    encoding: "utf8",
    env: { ...process.env, __ERPAZUL_ALIAS_LOADER__: undefined, DATABASE_URL: "postgresql://nadie:nada@127.0.0.1:1/ninguna" },
  })
    .trim()
    .split("\n");

const partes = (n) => Array.from({ length: n }, (_, i) => i + 1);

/** Lo que falta y lo que sobra al juntar las partes. Vacío es un reparto sano. */
function problemasDelReparto(casos, n, repartir) {
  const juntos = partes(n).flatMap((k) => repartir(casos, { k, n }));
  const veces = new Map();
  for (const c of juntos) veces.set(c, (veces.get(c) ?? 0) + 1);
  return casos.filter((c) => veces.get(c) !== 1).concat(juntos.filter((c) => !casos.includes(c)));
}

/** Los pasos del workflow que reparten, con las partes de su matrix. */
function repartosDelWorkflow(doc) {
  return Object.entries(doc.jobs).flatMap(([job, { strategy, steps = [], ...resto }]) =>
    steps
      .filter((s) => /--parte=/.test(s.run ?? ""))
      .map((s) => {
        const m = /(scripts\/\S+\.mjs) --parte=\$\{\{ matrix\.parte \}\}\/(\d+)\s*$/.exec(s.run);
        return { job, script: m?.[1], n: Number(m?.[2]), partes: strategy?.matrix?.parte, matrix: strategy?.matrix, strategy, resto, paso: s };
      })
  );
}

/** Lo que está mal en los repartos del workflow. Vacío es que corre todo. */
function problemasDelWorkflow(doc) {
  const repartos = repartosDelWorkflow(doc);
  const mal = [];
  for (const script of [DE_CANDADOS, DE_BASE]) {
    const suyos = repartos.filter((r) => r.script === script);
    if (suyos.length !== 1) mal.push(`${script} se reparte en ${suyos.length} lugares`);
  }
  for (const r of repartos) {
    if (JSON.stringify(r.partes) !== JSON.stringify(partes(r.n || 0))) mal.push(`${r.job}: las partes ${JSON.stringify(r.partes)} no van de 1 a ${r.n}`);
    if (Object.keys(r.matrix ?? {}).join() !== "parte") mal.push(`${r.job}: la matrix tiene algo más que las partes`);
    if (r.strategy?.["fail-fast"] !== false) mal.push(`${r.job}: una parte en rojo corta las demás`);
    if (r.paso.if || r.resto.if) mal.push(`${r.job}: el reparto corre con condición`);
  }
  return mal;
}

const workflow = () => yaml.load(readFileSync(WORKFLOW, "utf8"));

test("la suma de las partes da todos los casos, sin faltar ni repetirse, de 1 a 8", () => {
  for (const script of [DE_CANDADOS, DE_BASE]) {
    const casos = listar(script);
    assert.ok(casos.length >= 180, `${script}: solo ${casos.length} casos`);
    assert.equal(new Set(casos).size, casos.length, `${script}: dos casos con el mismo nombre`);
    for (const n of partes(8)) {
      assert.deepEqual(problemasDelReparto(casos, n, casosDeLaParte), [], `${script} en ${n}`);
      const tamanos = partes(n).map((k) => casosDeLaParte(casos, { k, n }).length);
      assert.ok(Math.max(...tamanos) - Math.min(...tamanos) <= 1, `${script} en ${n}: desparejo ${tamanos}`);
    }
  }
});

test("un reparto que saltea o repite un caso se ve", () => {
  const casos = ["a", "b", "c", "d", "e", "f", "g"];
  const saltea = (c, p) => casosDeLaParte(c, p).filter((x) => x !== "e");
  const repite = (c, p) => [...casosDeLaParte(c, p), ...(p.k === 2 ? ["a"] : [])];
  assert.deepEqual(problemasDelReparto(casos, 3, saltea), ["e"]);
  assert.deepEqual(problemasDelReparto(casos, 3, repite), ["a"]);
});

test("cada script corre la parte que le piden, y las del workflow suman todo", () => {
  for (const { script, n } of repartosDelWorkflow(workflow())) {
    const casos = listar(script);
    const dichas = partes(n).map((k) => listar(script, `--parte=${k}/${n}`));
    dichas.forEach((d, i) => assert.deepEqual(d, casosDeLaParte(casos, { k: i + 1, n }), `${script} ${i + 1}/${n}`));
    assert.deepEqual(dichas.flat().sort(), [...casos].sort(), script);
  }
});

test("una parte mal pedida frena: no corre todo ni nada en silencio", () => {
  assert.deepEqual(leerParte(["MC-", "--parte=2/6"]), { parte: { k: 2, n: 6 }, resto: ["MC-"] });
  assert.deepEqual(leerParte(["MC-"]), { parte: null, resto: ["MC-"] });
  for (const mala of ["--parte=0/6", "--parte=7/6", "--parte=1", "--parte", "--parte=/6", "--parte=1/0", "--parte=a/6"]) {
    assert.throws(() => leerParte([mala]), /parte inválida/, mala);
  }
  assert.throws(() => leerParte(["--parte=1/2", "--parte=2/2"]), /parte inválida/);
});

test("el workflow corre las partes de la 1 a la N, sin saltos, con la N que recibe --parte", () => {
  assert.deepEqual(problemasDelWorkflow(workflow()), []);
  // Y se ve cuando no: una parte menos, una repetida, otra N, o un job borrado.
  for (const job of repartosDelWorkflow(workflow()).map((r) => r.job)) {
    const romper = (f) => {
      const doc = workflow();
      f(doc.jobs[job], doc);
      return problemasDelWorkflow(doc);
    };
    assert.notDeepEqual(romper((j) => j.strategy.matrix.parte.pop()), [], `${job}: falta la última`);
    assert.notDeepEqual(romper((j) => j.strategy.matrix.parte.splice(1, 1)), [], `${job}: falta una del medio`);
    assert.notDeepEqual(romper((j) => (j.strategy.matrix.parte[1] = 1)), [], `${job}: una repetida`);
    assert.notDeepEqual(romper((j) => j.strategy.matrix.parte.push(j.strategy.matrix.parte.length + 1)), [], `${job}: una de más`);
    assert.notDeepEqual(romper((j) => (j.strategy.matrix.exclude = [{ parte: 1 }])), [], `${job}: una excluida`);
    assert.notDeepEqual(romper((_, doc) => delete doc.jobs[job]), [], `${job}: borrado`);
  }
});

test("lo único que pruebas_de_base deja afuera es lo que corre repartido", () => {
  const pasos = Object.values(workflow().jobs).flatMap((j) => (j.steps ?? []).map((s) => s.run ?? ""));
  const corridas = pasos.filter((r) => /npm run test:db/.test(r));
  assert.deepEqual(corridas, ["npm run test:db -- --sin=contrapruebasRevision"]);
});

test("el tope que el corredor compara es el del job", () => {
  const { jobs } = workflow();
  for (const nombre of ["pruebas_de_base", ...repartosDelWorkflow(workflow()).map((r) => r.job)]) {
    assert.equal(Number(jobs[nombre].env.TOPE_DEL_JOB_MIN), jobs[nombre]["timeout-minutes"], nombre);
  }
});

test("la imagen espera a que toda la verificación dé verde", () => {
  const imagen = yaml.load(readFileSync(".github/workflows/build-imagen.yml", "utf8"));
  assert.equal(imagen.jobs.verificacion.uses, `./${WORKFLOW}`);
  assert.deepEqual([imagen.jobs.construir.needs].flat(), ["verificacion"]);
  assert.equal(imagen.jobs.construir.if, undefined, "construir corre con condición: podría saltearse el rojo");
  assert.ok(existsSync(WORKFLOW));
  for (const doc of [imagen, workflow()]) assert.doesNotMatch(JSON.stringify(doc), /continue-on-error/);
});
