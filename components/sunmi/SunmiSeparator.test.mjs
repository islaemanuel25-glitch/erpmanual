// EL SEPARADOR SIN TEXTO ES UNA SOLA LÍNEA; CON TEXTO, UNA DE CADA LADO.
//
//   node --import ./scripts/alias-loader.mjs --test components/sunmi/SunmiSeparator.test.mjs
//
// Sin texto dibujaba dos líneas con un hueco en el medio. Se mira lo que sale.

import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import SunmiSeparator from "./SunmiSeparator.jsx";
import { SunmiThemeProvider } from "./SunmiThemeProvider.jsx";

const h = React.createElement;
/** Lo de adentro, en orden: "línea" o el texto. */
const partes = (props) => {
  const html = renderToStaticMarkup(h(SunmiThemeProvider, null, h(SunmiSeparator, props)));
  return [...html.matchAll(/<div class="(flex-1 h-px [^"]+)"><\/div>|<span class="whitespace-nowrap">([^<]*)<\/span>/g)].map((m) => (m[1] ? "línea" : m[2]));
};

test("sin texto: una sola línea entera", () => {
  assert.deepEqual(partes({}), ["línea"]);
  assert.deepEqual(partes({ className: "my-0" }), ["línea"]);
  assert.deepEqual(partes({ label: "" }), ["línea"]);
});

test("con texto: línea, texto y línea, como siempre", () => {
  assert.deepEqual(partes({ label: "Paso 1" }), ["línea", "Paso 1", "línea"]);
});
