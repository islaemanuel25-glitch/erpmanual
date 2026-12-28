// CANDADO: EN LA CAJA SE NOTA DÓNDE SE ESCRIBE, EN LOS CATORCE TEMAS.
//
//   node --import ./scripts/alias-loader.mjs --test lib/sunmi/campoDestacado.test.mjs
//
// En `ambarCaja` el campo tenía el mismo fondo que la tarjeta y un borde con
// contraste 1,23: no se distinguía de un recuadro que solo informa. La variante
// `destacado` de SunmiInput y SunmiTextarea lo resuelve, por ahora en la caja.
//
// Los colores no están escritos acá: se leen de la regla de `styles/sunmi.css` y
// de los temas de `app/globals.css`, y se mezclan como los mezcla el navegador.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import SunmiInput from "@/components/sunmi/SunmiInput";
import SunmiTextarea from "@/components/sunmi/SunmiTextarea";
import { SUNMI_THEMES } from "@/lib/sunmiThemes";

const sinComentarios = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
const KIT = readFileSync("styles/sunmi.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const GLOBALS = readFileSync("app/globals.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

function regla(selector) {
  const i = KIT.indexOf(`\n${selector} {`);
  assert.ok(i >= 0, `no está la regla ${selector}`);
  const cuerpo = KIT.slice(KIT.indexOf("{", i) + 1, KIT.indexOf("}", i));
  return Object.fromEntries(
    cuerpo.split(";").map((d) => d.trim()).filter(Boolean)
      .map((d) => [d.slice(0, d.indexOf(":")).trim(), d.slice(d.indexOf(":") + 1).trim().replace(/\s+/g, " ")])
  );
}

const DESTACADO = regla(".sunmi-input-destacado:enabled");
const CON_FOCO = regla(".sunmi-input-destacado:enabled:focus");

// ── Los temas y las cuentas de color ────────────────────────────────────────

function variablesDe(tema) {
  const i = GLOBALS.indexOf(`html[data-theme="${tema}"]`);
  assert.ok(i >= 0, `el tema ${tema} no está en globals.css`);
  const cuerpo = GLOBALS.slice(GLOBALS.indexOf("{", i) + 1, GLOBALS.indexOf("}", i));
  return Object.fromEntries([...cuerpo.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}

function color(texto) {
  const hex = /^#([0-9a-f]{6})$/i.exec(texto);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)).concat(1);
  const rgba = /^rgba?\(([^)]+)\)$/.exec(texto);
  assert.ok(rgba, `color que este candado no sabe leer: ${texto}`);
  const [r, g, b, a = 1] = rgba[1].split(",").map(Number);
  return [r, g, b, a];
}

/** `color-mix(in srgb, var(--a) N%, var(--b))`, con las variables de un tema. */
function mezcla(expresion, vars) {
  const m = /^color-mix\(in srgb, var\((--[\w-]+)\) (\d+)%, var\((--[\w-]+)\)\)$/.exec(expresion);
  assert.ok(m, `mezcla que este candado no sabe leer: ${expresion}`);
  const [a, b] = [color(vars[m[1]]), color(vars[m[3]])];
  return a.map((c, i) => (c * m[2] + b[i] * (100 - m[2])) / 100);
}

/** Lo que se ve de un color con transparencia sobre un fondo opaco. */
const sobre = ([r, g, b, a], fondo) => [r, g, b].map((c, i) => c * a + fondo[i] * (1 - a));

function luminancia(rgb) {
  const [r, g, b] = rgb.map((c) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contraste(a, b) {
  const [alto, bajo] = [luminancia(a), luminancia(b)].sort((x, y) => y - x);
  return (alto + 0.05) / (bajo + 0.05);
}

const TEMAS = Object.keys(SUNMI_THEMES);

test("los temas son catorce y están todos", () => {
  assert.equal(TEMAS.length, 14);
  // La cuenta sabe reconocer el defecto: el borde de hoy en ambarCaja no llega.
  const v = variablesDe("ambarCaja");
  assert.ok(contraste(color(v["--app-input-border"]), color(v["--app-input-bg"])) < 1.3);
});

for (const tema of TEMAS) {
  test(`${tema}: el borde y lo escrito se ven`, () => {
    const v = variablesDe(tema);
    const pagina = color(v["--app-bg"]);
    const campo = sobre(color(v["--app-input-bg"]), pagina);
    const tarjeta = sobre(color(v["--card-bg"]), pagina);
    const borde = mezcla(DESTACADO["--campo-borde"], v).slice(0, 3);
    const relleno = mezcla(DESTACADO.background, v).slice(0, 3);
    for (const [contra, fondo] of [["--app-input-bg", campo], ["--card-bg", tarjeta], ["el fondo destacado", relleno]]) {
      const c = contraste(borde, fondo);
      assert.ok(c >= 3, `el borde da ${c.toFixed(2)} contra ${contra}`);
    }
    const texto = contraste(color(v["--app-fg"]).slice(0, 3), relleno);
    assert.ok(texto >= 4.5, `lo escrito da ${texto.toFixed(2)} contra el fondo destacado`);
    // Mientras se escribe, el borde separa el campo de la tarjeta: se mide contra
    // ella. Contra el relleno propio, en ambarCaja, da 2,93.
    const foco = contraste(color(v["--pos-link"]).slice(0, 3), tarjeta);
    assert.ok(foco >= 3, `el borde de donde se escribe da ${foco.toFixed(2)} contra --card-bg`);
  });
}

test("el campo mide lo mismo en todos los estados: lo extra va hacia adentro", () => {
  assert.match(DESTACADO["box-shadow"], /^inset 0 0 0 0\.5px var\(--campo-borde\)$/);
  assert.match(CON_FOCO["box-shadow"], /^inset 0 0 0 1px var\(--campo-borde\), /);
  assert.match(CON_FOCO["--campo-borde"], /^var\(--pos-link/);
  // El halo es el mismo del campo común.
  assert.ok(CON_FOCO["box-shadow"].endsWith(regla(".sunmi-input:focus")["box-shadow"]));
  // Ninguna regla de la variante toca una propiedad que cambie la medida, y
  // todas exigen :enabled: deshabilitado se ve como siempre.
  const reglas = [...KIT.matchAll(/([^{}]*sunmi-input-destacado[^{}]*)\{([^}]*)\}/g)];
  assert.equal(reglas.length, 3);
  for (const [, selector, cuerpo] of reglas) {
    assert.match(selector, /:enabled/);
    assert.doesNotMatch(cuerpo, /(^|[;\s])(border|border-width|padding[\w-]*|margin[\w-]*|height|width|font-size|line-height)\s*:/);
  }
});

// ── Las piezas ──────────────────────────────────────────────────────────────

const clases = (Pieza, props) => /class="([^"]*)"/.exec(renderToStaticMarkup(createElement(Pieza, props)))[1];

for (const [nombre, Pieza] of [["SunmiInput", SunmiInput], ["SunmiTextarea", SunmiTextarea]]) {
  test(`${nombre}: sin la prop, las clases de siempre; con la prop, suma una y negocia igual`, () => {
    assert.equal(clases(Pieza, {}), "sunmi-input disabled:opacity-60 disabled:cursor-not-allowed w-full");
    assert.equal(clases(Pieza, { className: "w-24" }), "sunmi-input disabled:opacity-60 disabled:cursor-not-allowed w-24");
    assert.equal(clases(Pieza, { destacado: false }), clases(Pieza, {}));
    assert.equal(
      clases(Pieza, { destacado: true, className: "w-24" }),
      "sunmi-input disabled:opacity-60 disabled:cursor-not-allowed sunmi-input-destacado w-24"
    );
    // Es del kit, no del navegador: no llega al HTML como atributo.
    assert.doesNotMatch(renderToStaticMarkup(createElement(Pieza, { destacado: true })), /\sdestacado=/);
  });
}

test("todos los campos de escribir de components/caja van destacados", () => {
  const archivos = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "components/caja/*.jsx"],
    { encoding: "utf8" }
  ).trim().split("\n");
  let vistos = 0;
  for (const archivo of archivos) {
    const src = sinComentarios(readFileSync(archivo, "utf8"));
    for (const [etiqueta] of src.matchAll(/<(?:SunmiInput|SunmiTextarea)\b[\s\S]*?\/>/g)) {
      vistos += 1;
      assert.match(etiqueta, /^<\w+\s+destacado\s/, `${archivo}: un campo sin destacar\n${etiqueta}`);
    }
  }
  assert.ok(vistos >= 10, `solo se encontraron ${vistos} campos: el candado dejó de mirar donde están`);
});
