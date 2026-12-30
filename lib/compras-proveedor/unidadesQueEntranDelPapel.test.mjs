// LAS UNIDADES QUE ENTRAN VIAJAN SIEMPRE (2026-12-30).
//
//   node --import ./scripts/alias-loader.mjs --test lib/compras-proveedor/unidadesQueEntranDelPapel.test.mjs
//
// 18 pagas y 6 de regalo sin tocar nada viajaban como recibido 7 y sueltas 6,
// sin las unidades, y la ruta los contaba como bultos: con dos renglones no
// controla la escala. Las filas salen de `conciliar`, como las de la pantalla.

import { test } from "node:test";
import assert from "node:assert/strict";

import { CASOS, LINEA, conciliarPagoYRegalo, pagoYRegalo, unidadesDe } from "./comprobante/pagoYRegalo.fixture.mjs";
import { loContadoDelCierre } from "./cierreDeRecepcion.js";

const filasDe = (caso, opciones) => conciliarPagoYRegalo(pagoYRegalo(caso, opciones)).grupos.flatMap((g) => g.filas);
/** Lo que arranca puesto en la pantalla: la cantidad de la línea del pedido. */
const alAbrir = (caso) => {
  const pedida = { [LINEA]: pagoYRegalo(caso).detalles[0].cantidad };
  return { recibidos: pedida, porDefecto: pedida };
};

test("sin tocar nada, y marcados sin contar, van las unidades del papel", () => {
  for (const caso of CASOS) {
    for (const revisada of [false, true]) {
      const filas = filasDe(caso).map((f) => ({ ...f, revisada }));
      assert.equal(loContadoDelCierre({ ...alAbrir(caso), filas }).fisicas[LINEA], unidadesDe(caso), caso.nombre);
    }
    const [pago] = filasDe(caso, { conRegalo: false });
    assert.equal(loContadoDelCierre({ ...alAbrir(caso), filas: [pago] }).fisicas[LINEA], caso.pagas * (caso.pack ?? 1), "con un renglón solo");
  }
});

test("si de un renglón no se saben, no se manda una suma a medias", () => {
  const [caso] = CASOS;
  const [pago, regalo] = filasDe(caso);
  const sinLeer = { ...regalo, unidad: null };
  const { fisicas } = loContadoDelCierre({ ...alAbrir(caso), filas: [pago, sinLeer], fisicas: { [LINEA]: 48 } });
  assert.ok(!(LINEA in fisicas));
});

test("lo que contó una persona no se toca", () => {
  const [caso] = CASOS;
  const filas = filasDe(caso).map((f) => ({ ...f, revisada: true }));
  const contado = loContadoDelCierre({ filas, recibidos: { [LINEA]: 4 }, fisicas: { [LINEA]: 48 }, porDefecto: {} });
  assert.deepEqual([contado.contados[LINEA], contado.fisicas[LINEA]], [4, 48]);
});
