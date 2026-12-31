// QUÉ COSTO DA LA LECTURA AL CERRAR, Y CUÁNDO LO ACEPTADO NO ENTRARÍA (2026-12-31).
//
//   node --import ./scripts/alias-loader.mjs --test lib/compras-proveedor/lecturaDelCierre.test.mjs
//
// El camino entero, contra la base, en `scripts/pruebas-db/costoAceptadoPorKilo.mjs`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { aceptadoQueNoEntraria, costoMaestroDeLaLectura } from "./lecturaDelCierre.js";

// El Queso Azul Vanguard, como lo arma `filasDeConciliacion`: la cantidad son kilos y no hay unidad.
const QUESO = {
  cantidad: 2.08, peso: 2.08, cantidadEnKilos: true, porKilo: true, faltanKilos: false, unidad: null, bonificado: false, noVino: false,
  costoFactura: 16386.45, costoConRegalo: null, costoCatalogo: 15455.05, costoMaestroCatalogo: 15455.05, costoAceptado: null, sinJuntar: false,
};
const BASE = { precio_costo: "15455.05", factor_pack: null, modoCompraProveedor: "UNIDAD", unidad_medida: "kg", pesoReferenciaKg: "4", modoVentaDeposito: "PESO" };
const costo = (cambios) => costoMaestroDeLaLectura({ filas: [{ ...QUESO, ...cambios }], base: BASE, aceptado: () => true })?.costoMaestro ?? null;

test("LA CANTIDAD EN KILOS ESTÁ DECIDIDA: da el costo del kilo", () => {
  assert.equal(costo({}), 16386.45);
});

test("lo que no tiene precio, o pide elegir la unidad, no da ninguno", () => {
  assert.equal(costo({ faltanKilos: true, cantidadEnKilos: false, costoFactura: null }), null, "faltan los kilos");
  assert.equal(costo({ costoFactura: null }), null, "sin costo del papel");
  assert.equal(costo({ bonificado: true }), null);
  assert.equal(costo({ noVino: true }), null);
  assert.equal(costo({ unidad: { requiereDecision: true } }), null);
});

const noEntraria = (cambios, args = {}) => aceptadoQueNoEntraria({ filas: [{ ...QUESO, costoAceptado: 16386.45, ...cambios }], base: BASE, ...args });

test("ACEPTADO Y QUE NO VA A ENTRAR: se dice, y por qué", () => {
  assert.deepEqual(noEntraria({}), { aceptado: 16386.45, seMovioLaFicha: true });
  assert.deepEqual(noEntraria({ costoFactura: 17000 }), { aceptado: 16386.45, seMovioLaFicha: false }, "cambió el papel");
});

test("no se reclama lo que no tiene costo que perder", () => {
  assert.equal(noEntraria({ costoAceptado: null }), null, "nadie aceptó");
  assert.equal(noEntraria({}, { dejado: true }), null, "después se dejó el que tenía");
  assert.equal(noEntraria({ noVino: true }), null);
  assert.equal(noEntraria({ bonificado: true }), null);
  assert.equal(noEntraria({ costoFactura: null }), null);
  assert.equal(noEntraria({ sinJuntar: true }), null, "en dos escalas no hay precio que elegir");
  assert.equal(noEntraria({}, { base: { ...BASE, precio_costo: "16386.45" } }), null, "la ficha ya lo tiene");
});
