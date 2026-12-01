// «OTRO» EN LA CUENTA DE TRANSFERENCIAS DE UN LOCAL.
//
//   node --import ./scripts/alias-loader.mjs --test lib/transferencias/otroEnLaCuenta.test.mjs
//
// Hasta el 2026-12-01 el hook traducía OTRO a SEMANA antes de consultar: el
// chip quedaba marcado y la lista mostraba la semana. Ahora el rango viaja
// entero —pantalla, hook y ruta— y la ruta lo usa como período mirado. Este
// candado mira los tres eslabones, sin comentarios, para que el desvío no
// vuelva por ninguno.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const sinComentarios = (t) =>
  t.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
const leer = (r) => sinComentarios(readFileSync(r, "utf8"));

test("el hook manda «Otro» con desde y hasta, y nunca lo cambia por la semana", () => {
  const hook = leer("components/transferencias/useCuentaDeLocal.js");
  assert.doesNotMatch(hook, /CLAVE_OTRO\s*\?\s*UNIDADES/, "volvió la traducción de OTRO a otra unidad");
  assert.match(hook, /url\.searchParams\.set\("unidad", unidad\)/);
  assert.match(hook, /url\.searchParams\.set\("desde", ctx\.desde\)/);
  assert.match(hook, /url\.searchParams\.set\("hasta", ctx\.hasta\)/);
  assert.match(hook, /onElegirRango/);
});

test("la pantalla dibuja el selector de Tesorería con el rango", () => {
  const pantalla = leer("components/transferencias/CuentaDeUnLocal.jsx");
  assert.match(pantalla, /<SelectorDePeriodo[\s\S]*?onElegirRango=\{onElegirRango\}/);
  assert.doesNotMatch(pantalla, /<ChipsDePeriodo|<NavegadorDePeriodo/);
});

test("la ruta usa el rango elegido como período mirado, y sin las dos fechas es 400", () => {
  const ruta = leer("app/api/transferencias/tablero/route.js");
  assert.match(ruta, /const otroDelLocal = esOtro && localPedido \? rangoFijo : null;/);
  assert.match(ruta, /const periodoMirado = otroDelLocal\s*\?\s*otroDelLocal/);
  assert.match(ruta, /if \(esOtro && localPedido && !rangoFijo\)[\s\S]{0,200}status: 400/);
  assert.match(ruta, /descripcionDelPeriodo\(\{ rangoFijo: otroDelLocal, hoy \}\)/);
  // Las dos respuestas de un local (envío y recepción) usan lo mismo.
  assert.equal((ruta.match(/descripcion: descripcionMirada/g) || []).length, 2);
  assert.equal((ruta.match(/puedeAvanzar: avanza/g) || []).length, 2);
});
