// CANDADO: UNA CAJA EN $0 SE CIERRA SIN ESCRIBIR NINGÚN NÚMERO.
//
//   node --import ./scripts/alias-loader.mjs --test lib/caja/cierreSinRetiro.test.mjs
//
// ── EL DEFECTO, MEDIDO ──────────────────────────────────────────────────────
//
// Con todo el efectivo retirado en los arqueos, el retiro del cierre es $0. La
// pantalla habilitaba "Confirmar" solo con un desglose que sumara algo, así que
// los cajeros cargaban $0,01 o $1 para destrabarlo y ese importe aparecía como
// sobrante en casi todas las cajas.
//
// Hubo un arreglo intermedio, un botón para declarar el $0, que pedía un paso
// más por algo que el sistema ya sabía. Ahora: si se espera $0, el conteo ya
// vale $0; un 0 escrito es un conteo; y cerrar en $0 esperando plata se puede,
// pero avisando la falta que queda. Las cajas viejas no se corrigen.
//
// Lo que se ve y lo que se manda está ejercido con las pantallas montadas en
// app/modulos/pos-ventas/cajaEnCero.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { conteoCargado, desgloseVacio } from "./conteoBilletes.js";
import { calcularCierreDesdeRetiro, renglonesCierreEnCero } from "./cierreRelevo.js";
import { evaluarDesproporcionDesglose, validarDesgloseServidor } from "./desgloseServidor.js";

const sinComentarios = (ruta) =>
  readFileSync(ruta, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1").replace(/\{\/\*[\s\S]*?\*\/\}/g, "");

const PAGINA = "app/modulos/pos-ventas/cierres/[token]/page.jsx";
const PANTALLAS = [
  PAGINA,
  "app/modulos/pos-ventas/aperturas/sin-cambio/page.jsx",
  "app/modulos/pos-ventas/aperturas/[cambioId]/page.jsx",
];
const RUTA = "app/api/pos-ventas/cierres/[token]/confirmar/route.js";

test("sin tocar nada no hay conteo; un 0 escrito sí es un conteo", () => {
  assert.equal(conteoCargado({}), false);
  assert.equal(conteoCargado(), false);
  assert.equal(conteoCargado({ 1000: 0 }), true, "un 0 escrito no contó");
  assert.equal(conteoCargado({ monedas: 0 }), true, "un 0 en monedas no contó");
  assert.equal(conteoCargado({ 1000: 2 }), true);
  // Escribir y borrar deja la fila como si no se hubiera tocado.
  assert.equal(conteoCargado({ 1000: "" }), false);
  assert.equal(conteoCargado({ 1000: null, 500: undefined }), false);
  assert.equal(conteoCargado({ 1000: -1 }), false);
  // Y son dos preguntas distintas: el 0 escrito cuenta, y suma $0.
  assert.equal(desgloseVacio({ 1000: 0 }), true);
});

test("si se espera $0 o menos ya vale $0 sin tocar nada; con plata esperada no", () => {
  assert.equal(conteoCargado({}, { esperado: 0 }), true);
  assert.equal(conteoCargado({}, { esperado: -500 }), true);
  assert.equal(conteoCargado({}, { esperado: 0.004 }), true, "menos de medio centavo es $0");
  assert.equal(conteoCargado({}, { esperado: 0.01 }), false);
  assert.equal(conteoCargado({}, { esperado: 1 }), false);
  assert.equal(conteoCargado({ 1000: 0 }, { esperado: 1 }), true);
  // Sin saber cuánto se espera no se da nada por contado.
  assert.equal(conteoCargado({}, { esperado: null }), false);
  assert.equal(conteoCargado({}, { esperado: undefined }), false);
});

test("las tres pantallas usan esa función y ninguna tiene una regla propia", () => {
  for (const pagina of PANTALLAS) {
    const src = sinComentarios(pagina);
    assert.match(src, /= conteoCargado\(/, `${pagina} no usa la regla`);
    // El `desgloseContado` del cierre es el camino de los cortes viejos, que
    // sigue con su regla: por eso ahí solo se mira el retiro.
    const vieja = pagina === PAGINA ? /desgloseVacio\(desgloseRetiro\)/ : /desgloseVacio\(/;
    assert.doesNotMatch(src, vieja, `${pagina} volvió a mirar si suma $0`);
  }
});

test("el cierre no se traba por no haber cargado nada, y no pide declarar el $0", () => {
  const src = sinComentarios(PAGINA);
  assert.match(src, /const hayRetiroContado = conteoCargado\(desgloseRetiro, \{ esperado: retiroEsperado \}\);/);
  const [, regla] = src.match(/puedeConfirmar = conCorteNuevo\s*\?([^:]*):/) ?? [];
  assert.ok(regla, "no se encontró la regla del botón de confirmar");
  assert.doesNotMatch(regla, /hayRetiroContado/, "el botón volvió a depender de que se cargue algo");
  assert.match(regla, /proporcion\.valido/, "se perdió el aviso de cantidad fuera de proporción");
  assert.doesNotMatch(src, /No queda nada para retirar|sinRetiro/i);
});

test("la hoja del cierre en $0 dice cuánto se espera y cuánto queda faltando", () => {
  assert.deepEqual(renglonesCierreEnCero(1), [
    "El sistema espera un retiro de $1,00.",
    "Si cerrás así, queda una falta de $1,00.",
  ]);
  assert.match(renglonesCierreEnCero(45300.5)[0], /\$45\.300,50\./);
});

test("el servidor acepta el retiro vacío y lo cierra en $0, sin movimiento", () => {
  // Lo que hace la ruta con un desglose vacío, ejercido con sus mismas piezas.
  const retiro = validarDesgloseServidor({}, { etiqueta: "conteo del dinero retirado", permitirVacio: true });
  assert.equal(retiro.valido, true, retiro.error);
  assert.equal(retiro.total, 0);
  const proporcion = evaluarDesproporcionDesglose({ desglose: retiro.desglose, referencia: 0, etiquetaReferencia: "x" });
  assert.equal(proporcion.valido, true);
  const cuentas = calcularCierreDesdeRetiro({ totalRetiroContado: retiro.total, totalCambio: 20000, efectivoRetiradoEsperado: 0 });
  assert.equal(cuentas.valido, true, cuentas.error);
  assert.equal(cuentas.retiroFinal, 0);
  assert.equal(cuentas.diferencia, 0, "un $0 con $0 esperado tiene que dar sin diferencia, no un sobrante");

  // Y la ruta usa esas piezas así: vacío permitido, y el movimiento de caja
  // solo si se retiró algo.
  const src = sinComentarios(RUTA);
  assert.match(src, /validarDesgloseServidor\(body\?\.desgloseRetiroContado, \{[\s\S]{0,120}permitirVacio: true/);
  assert.match(src, /if \(cuentas\.retiroFinal > 0\) \{/);
});
