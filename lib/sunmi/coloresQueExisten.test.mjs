// `border-current/10` Y `bg-current/5` NO EXISTEN EN ESTA VERSIÓN DE TAILWIND (2026-12-31).
//
//   node --test lib/sunmi/coloresQueExisten.test.mjs
//
// Tailwind 3 no le pone opacidad a `current`: la clase no se genera, el color se
// pierde y el borde sale del color del texto. "Últimas ventas" y "Actividad
// reciente" tenían el marco y las líneas blancas. El borde y el fondo salen del
// tema: `sunmi-divider`, `sunmi-surface-soft`, `hover:bg-[var(--pos-surface-hover)]`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

// `ref.current/2` es una división, no una clase: la clase lleva el guion.
const CLASE = /[a-z]-current\/[\w[]/;

test("la regla: encuentra la clase y no una división", () => {
  for (const x of ["border-current/[0.06]", "hover:bg-current/5", "divide-current/10"]) assert.match(x, CLASE);
  for (const x of ["border-current", "ref.current/2", "bg-red-500/10"]) assert.doesNotMatch(x, CLASE);
});

test("el motivo: Tailwind no genera esas clases", async () => {
  const require = createRequire(import.meta.url);
  const css = async (clase) => (await require("postcss")([require("tailwindcss")({ content: [{ raw: clase }], corePlugins: { preflight: false } })]).process("@tailwind utilities;", { from: undefined })).css;
  assert.doesNotMatch(await css("border-current/10 bg-current/5"), /current/);
  assert.match(await css("border-current"), /currentColor/);
});

test("NO QUEDA NINGUNA", () => {
  const archivos = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "app", "components", "lib"], { encoding: "utf8" })
    .split("\n")
    .filter((f) => /\.(jsx?|css)$/.test(f));
  assert.ok(archivos.length > 500, `se miraron ${archivos.length} archivos`);
  const malas = archivos.flatMap((f) => readFileSync(f, "utf8").split("\n").flatMap((l, i) => (CLASE.test(l) ? [`${f}:${i + 1}`] : [])));
  assert.deepEqual(malas, []);
});
