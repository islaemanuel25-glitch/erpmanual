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
  // `<SunmiNavegadorDePeriodo`: el mismo navegador, mudado al kit el 2026-12-02.
  assert.doesNotMatch(pantalla, /<ChipsDePeriodo|<(Sunmi)?NavegadorDePeriodo/);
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

// Un día con forma ISO que no existe en el calendario. Ejercido contra Postgres
// el 2026-12-01: con la regex sola, 2026-13-01 daba 500 con la consulta de
// Prisma entera en el mensaje, y 2026-02-31 daba 200 sobre el 3 de marzo.
test("la ruta lee el rango con la función de Finanzas, que rechaza días que no existen", async () => {
  const ruta = leer("app/api/transferencias/tablero/route.js");
  assert.match(ruta, /const rangoLeido = leerRangoElegido\(\{/);
  assert.match(ruta, /const rangoFijo = rangoLeido\.rango \|\| null;/);
  assert.match(ruta, /error: rangoLeido\.error \}, \{ status: 400 \}/);
  assert.doesNotMatch(ruta, /ISO\.test\(/, "volvió la regex que solo mira la forma");

  const { leerRangoElegido } = await import("../finanzas/periodoFinanciero.js");
  for (const [desde, hasta] of [
    ["2026-13-01", "2026-13-05"],
    ["2026-02-31", "2026-03-02"],
    ["2026-11-29", "2026-02-30"],
  ]) {
    const r = leerRangoElegido({ desde, hasta });
    assert.equal(r.rango, undefined, `${desde}..${hasta} no es un rango`);
    assert.match(r.error, /inválida/);
  }
  assert.deepEqual(leerRangoElegido({ desde: "2026-11-29", hasta: "2026-12-05" }).rango, {
    desde: "2026-11-29",
    hasta: "2026-12-05",
  });
});
