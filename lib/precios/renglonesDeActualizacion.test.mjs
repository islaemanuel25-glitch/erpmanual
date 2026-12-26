// lib/precios/renglonesDeActualizacion.test.mjs
//
// Lo que la pantalla Actualización de precios muestra y manda a aplicar. El
// recorrido completo, contra Postgres, está en
// `scripts/pruebas-db/masivoPrecioPorLocal.mjs`.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { modoDeLaTanda, renglonDeExcel, renglonDeFila } from "./renglonesDeActualizacion.js";

const fila = (d) => ({ productoBaseId: 1, compraActual: 780, ventaActual: 900, margen: 30, redondeo100: true, compraNueva: "820", ...d });

test("Proveedor: la venta sale del margen, con el redondeo a 100 de la ficha", () => {
  assert.deepEqual(renglonDeFila(fila()), {
    productoBaseId: 1, costoAnterior: 780, costoNuevo: 820, ventaAnterior: 900, ventaNueva: 1100,
  });
  assert.equal(renglonDeFila(fila({ redondeo100: false })).ventaNueva, 1066);
});

test("Proveedor: sin margen mayor que cero queda la venta que tenía, no el costo", () => {
  for (const margen of [null, 0, -5]) {
    assert.equal(renglonDeFila(fila({ compraActual: 1000, ventaActual: 1500, margen, compraNueva: "1200" })).ventaNueva, 1500);
  }
});

test("Proveedor: la venta se calcula sobre el costo que se guarda, redondeado a centavos", () => {
  const r = renglonDeFila(fila({ compraNueva: "1000.004" }));
  assert.deepEqual([r.costoNuevo, r.ventaNueva], [1000, 1300]);
});

test("Proveedor: una fila que no cambia el costo no se manda", () => {
  for (const compraNueva of ["", "780", "780.001", "0", "-10"]) assert.equal(renglonDeFila(fila({ compraNueva })), null);
});

const producto = { productoBaseId: 7, costoAnterior: 1000, ventaAnterior: 1300, margen: 30, redondeo100: true };

test("Excel: con venta_nueva es a mano y no se toca; con solo compra_nueva sale del margen", () => {
  const aMano = renglonDeExcel({ compra_nueva: 1500, venta_nueva: 2050 }, producto);
  const soloCosto = renglonDeExcel({ compra_nueva: 1500 }, producto);
  assert.deepEqual([aMano.ventaNueva, aMano.pricingMode], [2050, "SET_VENTA"]);
  assert.deepEqual([soloCosto.ventaNueva, soloCosto.pricingMode], [2000, "RECALC_BY_MARGIN"]);
  assert.equal(renglonDeExcel({ compra_nueva: 1500 }, { ...producto, margen: null }).ventaNueva, 1300);
  assert.equal(renglonDeExcel({ venta_nueva: 1400 }, producto).costoNuevo, 1000);
  assert.equal(modoDeLaTanda([aMano]), "SET_VENTA");
  assert.equal(modoDeLaTanda([aMano, soloCosto]), "RECALC_BY_MARGIN");
});

test("la pantalla usa estos renglones para mostrar y para aplicar, sin cuenta propia", () => {
  const src = fs
    .readFileSync(new URL("../../components/productos/actualizacion-precios/ActualizacionPreciosPage.jsx", import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  assert.match(src, /redondeo100: p\.redondeo100,/);
  assert.match(src, /filas\.map\(renglonDeFila\)/);
  assert.match(src, /const items = itemsConCambios;/);
  assert.match(src, /const vn = renglonDeFila\(f\)\?\.ventaNueva;/);
  assert.match(src, /\.\.\.renglonDeExcel\(row, product\)/);
  assert.match(src, /metodo: "AUMENTO",\s*pricingMode: "RECALC_BY_MARGIN",\s*items,/);
  assert.match(src, /metodo: "XLSX",\s*pricingMode: modoDeLaTanda\(items\),\s*items,/);
  assert.doesNotMatch(src, /1 \+ \(?margen|calcVentaNueva/);
});
