// LO CONTADO CONTRA EL PAPEL, EN LA FILA (2026-12-31). La pantalla entera se
// prueba en `recibirMercaderiaEscritorio.test.mjs`; acá, qué se compara con qué.

import test from "node:test";
import assert from "node:assert/strict";

import { FILTRO, opcionesDeFiltro, pasaFiltro } from "../estadoDeLineaFacturada.js";
import { loQueDiceLaLinea } from "../loQueDiceLaLinea.js";
import { filasConLoContado } from "./loContadoALaVista.js";

const fila = (mas = {}) => ({
  lineaId: 1,
  pedidoDetalleId: 7,
  productoLocalId: 3,
  cantidad: 5,
  cantidadPedida: 5,
  unidadPedido: "BULTO",
  factorPack: 6,
  revisada: true,
  ...mas,
});
const conLoContado = (filas, { unidades, ...lleva }) =>
  filasConLoContado(filas, {
    filas,
    recibidos: { 7: unidades === undefined ? 1 : unidades / 6 },
    fisicas: unidades === undefined ? {} : { 7: unidades },
    ...lleva,
  });
const dice = (filas, lleva) => conLoContado(filas, lleva).map((f) => loQueDiceLaLinea(f).contado);

test("un renglón: lo contado y la diferencia, solo si es distinto", () => {
  assert.deepEqual(dice([fila()], { unidades: 24 }), ["contaste 4 · falta 1"]);
  assert.deepEqual(dice([fila()], { unidades: 0 }), ["contaste 0 · falta 5"]);
  assert.deepEqual(dice([fila()], { unidades: 30 }), [null]);
});

test("el pago y el regalo se comparan juntos: con todo contado no falta nada en ninguno", () => {
  const dos = [fila(), fila({ lineaId: 2, cantidad: 1, bonificado: true })];
  assert.deepEqual(dice(dos, { unidades: 36 }), [null, null]);
  assert.deepEqual(dice(dos, { unidades: 30 }), ["contaste 5 de 6 · falta 1", "contaste 5 de 6 · falta 1"]);
  // El regalo que «No vino» no se espera.
  assert.deepEqual(dice([dos[0], { ...dos[1], noVino: true }], { unidades: 30 }), [null, null]);
});

test("un «Coincide», lo pedido por defecto y uno sin revisar no son un conteo", () => {
  assert.deepEqual(dice([fila()], { unidades: 24, comoElPapel: { 7: true } }), [null]);
  assert.deepEqual(dice([fila()], { unidades: 24, porDefecto: { 7: 4 } }), [null]);
  assert.deepEqual(dice([fila({ revisada: false })], { unidades: 24 }), [null]);
});

test("por kilo se compara en kilos, y sin pesar no hay con qué comparar", () => {
  const kilo = [fila({ porKilo: true, factorPack: null, unidadPedido: "UNIDAD", cantidad: 1, cantidadPedida: 1, peso: 4 })];
  assert.deepEqual(dice(kilo, { recibidos: { 7: 1 }, kgRecibidos: { 7: 3.8 } }), ["contaste 3,8 kg · falta 0,2 kg"]);
  assert.deepEqual(dice(kilo, { recibidos: { 7: 1 }, kgRecibidos: {} }), [null]);
});

test("facturado en kilos y pesado sin contar piezas: es un conteo, también en dos renglones", () => {
  const enKilos = (mas) => fila({ porKilo: true, cantidadEnKilos: true, factorPack: null, unidadPedido: "UNIDAD", cantidad: 41, cantidadPedida: 10, peso: 41, ...mas });
  const pesado = { recibidos: {}, kgRecibidos: { 7: 33.5 } };
  assert.deepEqual(dice([enKilos()], pesado), ["contaste 33,5 kg · falta 7,5 kg"]);
  const dos = [enKilos({ peso: 20.5 }), enKilos({ lineaId: 2, peso: 20.5 })];
  assert.deepEqual(dice(dos, pesado), Array(2).fill("contaste 33,5 kg de 41 kg · falta 7,5 kg"));
  // Un renglón en kilos y el otro en piezas con su peso: los dos lo dicen.
  const mixta = [enKilos({ cantidad: 5, peso: 20.5, cantidadEnKilos: false }), { ...dos[1], cantidad: 20.5 }];
  assert.deepEqual(dice(mixta, pesado), Array(2).fill("contaste 33,5 kg de 41 kg · falta 7,5 kg"));
  // Los kilos del papel, sin revisar o con un «Coincide», no son un conteo.
  assert.deepEqual(dice([enKilos({ revisada: false })], pesado), [null]);
  assert.deepEqual(dice([enKilos()], { ...pesado, comoElPapel: { 7: true } }), [null]);
});

test("contada en 0 son 0 kilos: con los kilos en 0, o sin ninguna pieza", () => {
  const enKilos = (mas) => fila({ porKilo: true, cantidadEnKilos: true, factorPack: null, unidadPedido: "UNIDAD", cantidad: 41, cantidadPedida: 10, peso: 41, ...mas });
  // El 0 no está entre los que viajan al cierre: llega en lo que cargó la persona.
  const enCero = { recibidos: {}, kgRecibidos: {}, pesados: { 7: 0 } };
  assert.deepEqual(dice([enKilos()], enCero), ["contaste 0 kg · falta 41 kg"]);
  assert.deepEqual(dice([enKilos()], { recibidos: { 7: 0 }, kgRecibidos: {} }), ["contaste 0 kg · falta 41 kg"]);
  // Sin revisar o con un «Coincide» vale el papel.
  assert.deepEqual(dice([enKilos({ revisada: false })], enCero), [null]);
  assert.deepEqual(dice([enKilos()], { ...enCero, comoElPapel: { 7: true } }), [null]);
  // 0 kilos con piezas contadas, o con otro renglón en piezas: esas entran igual, y no se dice que no llegó nada.
  assert.deepEqual(dice([enKilos({ cantidadEnKilos: false, cantidad: 10 })], { recibidos: { 7: 10 }, kgRecibidos: {}, pesados: { 7: 0 } }), [null]);
  const mixta = [enKilos({ cantidad: 5, peso: 20.5, cantidadEnKilos: false }), enKilos({ lineaId: 2, cantidad: 20.5, peso: 20.5 })];
  assert.deepEqual(dice(mixta, enCero), [null, null]);
});

test("«Distintas» trae la contada distinto, y deja de ser de las que coinciden", () => {
  const coincide = { costoFactura: 100, costoCatalogo: 100, importeDelPapel: 500 };
  const [distinta] = conLoContado([fila(coincide)], { unidades: 24 });
  const [igual] = conLoContado([fila(coincide)], { unidades: 30 });
  assert.equal(pasaFiltro(distinta, FILTRO.REVISAR), true);
  assert.equal(pasaFiltro(distinta, FILTRO.COINCIDEN), false);
  assert.equal(pasaFiltro(igual, FILTRO.REVISAR), false);
  assert.equal(pasaFiltro(igual, FILTRO.COINCIDEN), true);
  assert.equal(opcionesDeFiltro([distinta, igual]).find((o) => o.clave === FILTRO.REVISAR).cantidad, 1);
});

test("«No vino» es una distinta, no una que coincide", () => {
  const [noVino] = conLoContado([fila({ costoFactura: 100, costoCatalogo: 100, importeDelPapel: 500, noVino: true })], { unidades: 30 });
  assert.equal(pasaFiltro(noVino, FILTRO.REVISAR), true);
  assert.equal(pasaFiltro(noVino, FILTRO.COINCIDEN), false);
  assert.deepEqual(opcionesDeFiltro([noVino]).map((o) => o.cantidad), [1, 1, 0, 0]);
});
