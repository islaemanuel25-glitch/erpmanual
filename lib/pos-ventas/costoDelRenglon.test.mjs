// AUD-56 · EL COSTO DE UN RENGLÓN DE VENTA, SIN BASE.
//
//   node --import ./scripts/alias-loader.mjs --test lib/pos-ventas/costoDelRenglon.test.mjs
//
// `costoDelRenglon` es lo que vale una unidad de stock (`costoUnitarioComponente`)
// por las unidades de stock que descuenta una de las que se cobran
// (`cantidadParaStockNormal`). Acá se fija el resultado en cada escala, con la
// bolsa de 78 (la 2210) por bulto y por unidad. La prueba contra Postgres, por
// la ruta, es `scripts/pruebas-db/aud56CostoDelRenglon.mjs`.
//
// Contraprueba (2026-12-21): multiplicando dos veces por las unidades de stock,
// rojo en "la bolsa de 78 por bulto" (608.400) y en "el suelto"; con la ficha
// sin costo devolviendo `sinCosto: false`, rojo en "sin costo"; con el costo
// local en 0 mandando sobre la ficha, rojo en "el local".

import { test } from "node:test";
import assert from "node:assert/strict";

import { costoDelRenglon, costoDelRenglonCongelado, comboSinCosto } from "./costoDelRenglon.js";
import { MODO_SUELTO } from "./consumoStock.js";

// La escala como la arma `cargarMapasDeProductos` (factor en `factorPack`).
const BOLSA_78 = { unidad_medida: "pack", factorPack: 78, modoVentaDeposito: "PESO", pesoReferenciaKg: 0, modoCompraProveedor: "BULTO", pesoEsFijo: false };
const KILO = { unidad_medida: "kg", factorPack: 1, modoVentaDeposito: "PESO", pesoReferenciaKg: 0 };
const PIEZA = { unidad_medida: "kg", factorPack: 1, modoVentaDeposito: "PIEZA", pesoReferenciaKg: 3.5, modoCompraProveedor: "UNIDAD", pesoEsFijo: true };
const CON_SUELTOS = { unidad_medida: "pack", factorPack: 10, sueltos_por_unidad: 20, modoVentaDeposito: "PESO" };
const costo = (a) => costoDelRenglon(a).costoUnitario;

test("la bolsa de 78: por bulto el bulto, por unidad la unidad — el factor una sola vez", () => {
  assert.equal(costo({ costoBase: 7800, baseStock: BOLSA_78, esDeposito: true, cantidad: 2, modoVentaLinea: "NORMAL" }), 7800, "por bulto en el depósito");
  assert.equal(costo({ costoBase: 7800, baseStock: BOLSA_78, esDeposito: true, cantidad: 3, modoVentaLinea: "UNIDAD_REMANENTE" }), 100, "por unidad en el depósito");
  assert.equal(costo({ costoBase: 7800, baseStock: BOLSA_78, esDeposito: false, cantidad: 5, modoVentaLinea: "NORMAL" }), 100, "en un local se vende la unidad");
  // Con el precio de producción, que no se divide exacto por 78: la bolsa entera
  // vale la bolsa, no 93,81 × 78 = 7.317,18 (se redondea una vez, al final).
  assert.equal(costo({ costoBase: 7316.96, baseStock: BOLSA_78, esDeposito: true, cantidad: 1, modoVentaLinea: "NORMAL" }), 7316.96);
  assert.equal(costo({ costoBase: 7316.96, baseStock: BOLSA_78, esDeposito: false, cantidad: 1 }), 93.81);
  // Con la cantidad en 0 (un renglón que no descuenta) se pregunta por una.
  assert.equal(costo({ costoBase: 7800, baseStock: BOLSA_78, esDeposito: true, cantidad: 0 }), 7800);
});

test("el kilo, la pieza y el suelto", () => {
  assert.equal(costo({ costoBase: 8000, baseStock: KILO, esDeposito: true, cantidad: 0.5 }), 8000, "el kilo, por kilo");
  assert.equal(costo({ costoBase: 9000, baseStock: PIEZA, esDeposito: true, cantidad: 2 }), 31500, "la pieza en el depósito: kilo × 3,5");
  assert.equal(costo({ costoBase: 9000, baseStock: PIEZA, esDeposito: false, cantidad: 2 }), 9000, "en un local se vende por kilo");
  // El Chisito: PIEZA, comprado por bulto. El consumo lo descuenta en kilos
  // (`esFiambreFijoEnUbicacion` exige compra por unidad), así que se costea por kilo.
  assert.equal(costo({ costoBase: 9000, baseStock: { ...PIEZA, modoCompraProveedor: "BULTO" }, esDeposito: true, cantidad: 2 }), 9000);
  assert.equal(costo({ costoBase: 12000, baseStock: CON_SUELTOS, esDeposito: false, cantidad: 3, modoVentaLinea: MODO_SUELTO }), 60, "un suelto: 12.000 ÷ 10 ÷ 20");
  assert.equal(costo({ costoBase: 12000, baseStock: CON_SUELTOS, esDeposito: false, cantidad: 3, modoVentaLinea: "NORMAL" }), 1200, "una unidad con 20 sueltos");
});

test("el costo de la ubicación manda, salvo que esté vacío o en 0", () => {
  assert.equal(costo({ costoBase: 7800, costoLocal: 15600, baseStock: BOLSA_78, esDeposito: false, cantidad: 1 }), 200);
  assert.equal(costo({ costoBase: 7800, costoLocal: 0, baseStock: BOLSA_78, esDeposito: false, cantidad: 1 }), 100, "un 0 no es un precio");
  assert.equal(costo({ costoBase: 7800, costoLocal: null, baseStock: BOLSA_78, esDeposito: false, cantidad: 1 }), 100);
});

test("sin costo en la ficha: SIN COSTO, no un 0 que parece real", () => {
  for (const [costoBase, costoLocal] of [[null, null], [0, null], [0, 0], [undefined, undefined], ["", null], [-5, null]]) {
    assert.deepEqual(costoDelRenglon({ costoBase, costoLocal, baseStock: BOLSA_78, esDeposito: false, cantidad: 1 }), { costoUnitario: 0, sinCosto: true }, `${costoBase}/${costoLocal}`);
  }
  assert.equal(costoDelRenglon({ costoBase: 7800, baseStock: BOLSA_78, esDeposito: false, cantidad: 1 }).sinCosto, false);
});

test("el combo queda SIN COSTO si a algún componente le falta", () => {
  assert.equal(comboSinCosto([{ costoUnitario: 100 }, { costoUnitario: 50 }]), false);
  assert.equal(comboSinCosto([{ costoUnitario: 100 }, { costoUnitario: 0 }]), true);
  assert.equal(comboSinCosto([{ costoUnitario: null }]), true);
});

test("corregir: el renglón que ya estaba conserva lo que congeló, en la escala nueva", () => {
  const bulto = { precioCosto: 7800, cantidad: 2, cantidadStock: 156, sinCosto: false };
  assert.deepEqual(costoDelRenglonCongelado({ original: bulto, cantidad: 3, cantidadStock: 234 }), { costoUnitario: 7800, sinCosto: false }, "sigue por bulto");
  assert.deepEqual(costoDelRenglonCongelado({ original: bulto, cantidad: 3, cantidadStock: 3 }), { costoUnitario: 100, sinCosto: false }, "pasó a unidad");
  assert.deepEqual(costoDelRenglonCongelado({ original: { precioCosto: 950, cantidad: 1, cantidadStock: null }, cantidad: 2, cantidadStock: 2 }), { costoUnitario: 950, sinCosto: false }, "un renglón viejo sin consumo congelado, tal cual");
  assert.deepEqual(costoDelRenglonCongelado({ original: { precioCosto: 0, cantidad: 1, cantidadStock: 1 }, cantidad: 1, cantidadStock: 1 }), { costoUnitario: 0, sinCosto: true }, "un 0 de antes queda SIN COSTO");
  assert.deepEqual(costoDelRenglonCongelado({ original: { precioCosto: 500, cantidad: 1, cantidadStock: 1, sinCosto: true }, cantidad: 1, cantidadStock: 1 }), { costoUnitario: 0, sinCosto: true });
});
