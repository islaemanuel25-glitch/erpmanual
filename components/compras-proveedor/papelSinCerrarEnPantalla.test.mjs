// EL RECUADRO DEL PAPEL QUE NO CIERRA: LOS KILOS SON KILOS, Y EL SINGULAR (2027-01-01).
//
//   node --import ./scripts/alias-loader.mjs --test components/compras-proveedor/papelSinCerrarEnPantalla.test.mjs
//
// Un salame facturado por kilo decía "41 unidades". La lectura es la que devuelve
// `lecturaDesdeLoGuardado` y los kilos los marca el servidor, que tiene la ficha.
// Que la ruta los marque se prueba contra la base en `kilosDelPapel.mjs`.

import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import AsiLoEntendio from "./AsiLoEntendio.jsx";
import { SALAME } from "./salamePorKilo.fixture.mjs";
import { lecturaDesdeLoGuardado } from "@/lib/compras-proveedor/comprobante/lecturaGuardada";
import { comoLoEntendio, conLosKilosMarcados } from "@/lib/compras-proveedor/comprobante/pruebaDeExplicacion";

const ALFAJOR = { ...SALAME, unidad_medida: "unidad", pesoReferenciaKg: null, modoCompraProveedor: "BULTO" };
const QUESO = { ...SALAME, pesoReferenciaKg: null, modoCompraProveedor: "BULTO" };

/** @param renglones  `[nombre, cantidad, precio, ficha, kilos en su columna]` */
const recuadro = (renglones) => {
  const lectura = lecturaDesdeLoGuardado({
    estado: "MAL_LEIDO", totalLeido: 1, lineasEnElPapel: renglones.length, conceptosDelPieLeidos: [],
    lineas: renglones.map(([textoCrudo, cantidad, precio, , pesoKg = null], i) => ({
      orden: i + 1, textoCrudo, cantidad, pesoKg, netoUnitario: precio, subtotalImpreso: cantidad * precio, costoFinalRenglon: cantidad * precio,
      subtotalCorregido: null, internoUnitario: null, bonificacionPct: null, ivaPct: null, enQueViene: null, tipoRenglon: "MERCADERIA", noVino: false,
    })),
  });
  const marcada = conLosKilosMarcados(lectura, (_, i) => renglones[i][3] ?? null);
  return renderToStaticMarkup(React.createElement(AsiLoEntendio, { resultado: comoLoEntendio({ lectura: marcada }) }))
    .replace(/<[^>]*>/g, "|").replace(/\u00a0/g, " ").replace(/\|+/g, "|");
};

test("lo que va por kilo dice los kilos y el precio del kilo", () => {
  const t = recuadro([["SALAME", 41, 6000, SALAME], ["QUESO", 5, 6600, QUESO], ["MOZZARELLA", 14.13, 6300, QUESO]]);
  assert.match(t, /SALAME\|41 kg · \$ ?6\.000,00 el kilo\|/);
  assert.match(t, /QUESO\|5 kg · \$ ?6\.600,00 el kilo\|/);
  assert.match(t, /MOZZARELLA\|14,13 kg · \$ ?6\.300,00 el kilo\|/);
  assert.doesNotMatch(t, /unidad/);
});

test("lo demás sigue como estaba: por unidad, sin producto, y las piezas con su columna de kilos", () => {
  const t = recuadro([["ALFAJOR", 41, 300, ALFAJOR], ["NO SE SABE", 1, 300], ["FOX", 2, 6000, SALAME, 8.06]]);
  assert.match(t, /ALFAJOR\|41 unidades\|/);
  assert.match(t, /NO SE SABE\|1 unidad\|/);
  assert.match(t, /FOX\|2 piezas · 8\.06 kg\|/);
});

test("el botón que muestra el resto, con uno y con dos", () => {
  const de = (n) => recuadro(Array.from({ length: n }, (_, i) => [`P${i}`, 2, 100]));
  assert.doesNotMatch(de(3), /restantes|que falta/);
  assert.match(de(4), /\|Ver el que falta\|/);
  assert.match(de(5), /\|Ver los 2 restantes\|/);
});
