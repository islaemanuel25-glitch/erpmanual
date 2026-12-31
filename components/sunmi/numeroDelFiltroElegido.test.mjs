// EL NÚMERO DEL FILTRO ELEGIDO SE LEE: USA EL COLOR DE SU TEXTO.
//
//   node --import ./scripts/alias-loader.mjs --test components/sunmi/numeroDelFiltroElegido.test.mjs
//
// El elegido se pinta con `sunmi-btn-primary` (fondo `--pos-accent`, texto
// `--app-bg`). `sunmi-text-muted` sale de `--app-fg`, o sea del color OPUESTO al
// del texto del botón: sobre la marca no se lee, ni en claro ni en oscuro. Sin
// clase de color el número hereda la del botón, que vale en los dos.

import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import SunmiFiltroEstado from "./SunmiFiltroEstado.jsx";
import SunmiChipsFiltro from "./SunmiChipsFiltro.jsx";
import FiltroEstadoCompacto from "../transferencias/FiltroEstadoCompacto.jsx";

const opciones = [
  { clave: "TODOS", texto: "Todas", cantidad: 12 },
  { clave: "PENDIENTES", texto: "Pendientes", cantidad: 3 },
  { clave: "DIFERENCIAS", texto: "Diferencias", cantidad: 0 },
];

const botones = (html) => html.match(/<button[\s\S]*?<\/button>/g) || [];

for (const [nombre, Pieza] of Object.entries({ SunmiFiltroEstado, SunmiChipsFiltro, FiltroEstadoCompacto })) {
  test(`${nombre}: el número del elegido no pide color propio, y el de los demás sigue apagado`, () => {
    for (const elegida of opciones) {
      const html = renderToStaticMarkup(
        React.createElement(Pieza, { opciones, valor: elegida.clave, textoTodas: null })
      );
      const todos = botones(html);
      assert.equal(todos.length, opciones.length);
      for (const [i, o] of opciones.entries()) {
        const numero = todos[i].match(/<span[^>]*data-cantidad[^>]*>[^<]*<\/span>/)?.[0];
        assert.ok(numero?.includes(String(o.cantidad)), `${o.texto}: no se dibujó su número`);
        const es = o.clave === elegida.clave;
        assert.equal(todos[i].includes('aria-pressed="true"'), es);
        if (es) assert.doesNotMatch(numero, /class=/, `${o.texto} elegido: el número pide un color propio`);
        else assert.match(numero, /class="sunmi-text-muted"/, `${o.texto} sin elegir: el número dejó de ir apagado`);
      }
    }
  });
}
