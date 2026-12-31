// UNA LÍNEA DE SEPARACIÓN NO SE PINTA CON `sunmi-border` (2026-12-31).
//
//   node --test lib/sunmi/lineaNoCaja.test.mjs
//
// `.sunmi-border` pone el borde de los CUATRO lados. Junto a `border-t` o
// `border-b` gana, y la línea que iba arriba o abajo sale como una caja con el
// texto pegado al borde ("Total" al contar billetes, el pie de varias
// ventanas: eran 29). La línea lleva una clase que solo da el color:
// `sunmi-divider` o `sunmi-border-base`.
//
// Mira cada cadena de código de `app/` y `components/`, sin los comentarios:
// dos lo nombran para contarlo. `border-0 border-b` no se salva: el orden lo
// decide la hoja de estilos, no el atributo.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const CADENA = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
const sinComentarios = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");

/** Las cadenas que combinan una línea de un lado con el borde de los cuatro. */
export function lineasQueSonCajas(texto) {
  return (sinComentarios(texto).match(CADENA) || []).filter((s) => {
    const clases = s.split(/[\s"'`]+/).map((c) => c.split(":").at(-1));
    return clases.includes("sunmi-border") && clases.some((c) => /^border-[tb](-|$)/.test(c));
  });
}

test("la regla: encuentra la combinación, y no lo que se le parece", () => {
  const encuentra = (s) => lineasQueSonCajas(s).length;
  assert.equal(encuentra('<div className="mt-2 border-t sunmi-border pt-2">'), 1);
  assert.equal(encuentra("<div className={`p-2 md:border-b-2 sunmi-border ${x}`}>"), 1);
  assert.equal(encuentra('<div className="border-t sunmi-divider">'), 0);
  assert.equal(encuentra('<div className="border-t sunmi-border-base">'), 0);
  assert.equal(encuentra('<div className="border sunmi-border rounded-lg">'), 0);
  assert.equal(encuentra('// "border-t sunmi-border" era una caja'), 0);
  assert.equal(encuentra('{/* "border-t sunmi-border" era una caja */}'), 0);
});

test("NINGUNA PANTALLA DIBUJA UNA LÍNEA COMO UNA CAJA", () => {
  const archivos = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "app", "components"], { encoding: "utf8" })
    .split("\n")
    .filter((f) => /\.jsx?$/.test(f));
  assert.ok(archivos.length > 500, `se miraron ${archivos.length} archivos`);
  const malas = archivos.flatMap((f) => lineasQueSonCajas(readFileSync(f, "utf8")).map((s) => `${f}: ${s.slice(0, 120)}`));
  assert.deepEqual(malas, []);
});
