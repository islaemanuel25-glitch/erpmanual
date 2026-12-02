// Candado del tamaño de SunmiTituloSeccion (2026-12-02).
//
// Debajo de md el título mide 15 px (`text-base2`), como está dibujado en Figma
// (uKqV9nKnR7pfzNfi6wTWbx, 160:448 y 165:448): con 12,25 px quedaba más chico
// que los importes de las tarjetas del celular de Reportes. Desde md tiene que
// quedar IDÉNTICO: 0,875rem de letra y el interlineado de `leading-tight`.
//
// La segunda mitad no se ve en las clases, se ve en la HOJA: `text-sm` trae su
// propio interlineado y, adentro de la media query, `md:text-sm` sale después
// del `leading-tight` de afuera y lo pisa. Por eso este candado compila la hoja
// con el config del proyecto y mira qué gana en cada ancho.
//
//   node --import ./scripts/alias-loader.mjs --test lib/sunmi/tituloSeccionTamano.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const React = (await import("react")).default;
const { renderToStaticMarkup } = await import("react-dom/server");
const { default: SunmiTituloSeccion } = await import("@/components/sunmi/SunmiTituloSeccion.jsx");

const requerir = createRequire(import.meta.url);
const postcss = requerir("postcss");
const tailwindcss = requerir("tailwindcss");
const config = requerir("../../tailwind.config.js");

const claseDelTitulo = (props = {}) => {
  const html = renderToStaticMarkup(React.createElement(SunmiTituloSeccion, { title: "Resumen financiero", subtitle: "Semana en curso", ...props }));
  return /<h2 class="([^"]*)"/.exec(html)[1].split(/\s+/);
};

/** La hoja que Tailwind arma para esas clases, con el config del proyecto. */
async function hojaPara(clases) {
  const r = await postcss([tailwindcss({ ...config, content: [{ raw: `<h2 class="${clases.join(" ")}"></h2>` }] })]).process("@tailwind utilities;", { from: undefined });
  return r.root;
}

/**
 * Lo que vale cada propiedad del título en un ancho: se recorren las reglas en
 * el orden de la hoja y, a igual especificidad, gana la última que aplica.
 */
async function computado(ancho) {
  const clases = claseDelTitulo();
  const raiz = await hojaPara(clases);
  const valor = {};
  raiz.walkRules((regla) => {
    const media = regla.parent?.type === "atrule" ? regla.parent.params : null;
    const desde = media ? Number(/min-width:\s*(\d+)px/.exec(media)?.[1]) : 0;
    if (ancho < desde) return;
    const clase = regla.selector.replace(/^\./, "").replace(/\\/g, "");
    if (!clases.includes(clase)) return;
    regla.walkDecls((d) => { valor[d.prop] = d.value; });
  });
  return valor;
}

test("debajo de md el título mide 15 px, con el interlineado de leading-tight", async () => {
  const c = await computado(360);
  assert.equal(c["font-size"], "15px");
  assert.equal(c["line-height"], "1.25");
  assert.equal(c["font-weight"], "700");
});

test("desde md queda IDÉNTICO a antes: 0,875rem y leading-tight", async () => {
  // Lo que computaba la clase vieja, `text-sm font-bold ... leading-tight`.
  const raizVieja = await hojaPara(["text-sm", "font-bold", "leading-tight"]);
  const viejo = {};
  raizVieja.walkRules((r) => r.walkDecls((d) => { viejo[d.prop] = d.value; }));
  for (const ancho of [768, 1366]) {
    const c = await computado(ancho);
    assert.equal(c["font-size"], viejo["font-size"], `${ancho}: cambió la letra`);
    assert.equal(c["line-height"], viejo["line-height"], `${ancho}: cambió el interlineado`);
    assert.equal(c["font-size"], "0.875rem");
    assert.equal(c["line-height"], "1.25");
  }
});

test("si la pantalla declara su propio tamaño, el título cede el suyo", () => {
  const clases = claseDelTitulo({ className: "text-xl2" });
  assert.ok(!clases.some((c) => /(^|:)text-(base2|sm)$/.test(c)), `quedó el tamaño propio: ${clases.join(" ")}`);
  assert.ok(clases.includes("font-bold"), "se llevó la negrita");
});

test("el subtítulo no cambia", () => {
  const html = renderToStaticMarkup(React.createElement(SunmiTituloSeccion, { title: "T", subtitle: "S" }));
  assert.match(html, /<p class="text-\[11px\] sunmi-text-muted leading-tight">S<\/p>/);
});
