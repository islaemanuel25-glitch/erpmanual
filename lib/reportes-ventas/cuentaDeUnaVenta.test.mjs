// Candados de la cuenta de una venta (2026-12-03).
//
//   node --import ./scripts/alias-loader.mjs --test lib/reportes-ventas/cuentaDeUnaVenta.test.mjs
//
// La venta tiene la forma con que la guarda la caja y la lee el detalle
// (`app/api/reportes-ventas/detalle/[id]`): los números son los de una venta
// con crédito y 10 % de recargo hecha por `POST /api/pos-ventas/crear` sobre la
// base local (../erpazul-fixtures-dev/reportes-ver-venta.mjs) — Yerba 4.200
// (costo 3.000) y dos Galletitas 1.200 (costo 700), comisión de crédito 6 %.
// Prisma devuelve los decimales como texto: van como texto.

import { test } from "node:test";
import assert from "node:assert/strict";
import { cuentaDeUnaVenta } from "./cuentaDeUnaVenta.js";
import { resumirVentas } from "./resumenVentas.js";

const credito = Object.freeze({
  id: 2,
  subtotal: "6600.00",
  descuento: "0.00",
  recargoPagoImporte: "660.00",
  corregida: false,
  total: "7260.00",
  comisionBancaria: "435.60",
  comisionPendiente: false,
  netoRecibido: "6824.40",
  costoTotal: "4400.00",
  gananciaBruta: "2200.00",
  gananciaNeta: "2424.40",
  formaPago: "credito",
  esFiado: false,
  pagos: [{ medio: "CREDITO", monto: "7260.00", comision: "435.60", neto: "6824.40" }],
  detalles: [
    { subtotal: "4200.00", cantidad: "1", precioCosto: "3000.00", esServicio: false },
    { subtotal: "2400.00", cantidad: "2", precioCosto: "700.00", esServicio: false },
  ],
});

test("la cuenta cierra renglón por renglón", () => {
  const c = cuentaDeUnaVenta(credito);
  assert.equal(c.subtotal - c.descuento + c.recargo, c.total);
  assert.equal(Math.round((c.total - c.comision) * 100) / 100, c.neto);
  assert.equal(Math.round((c.neto - c.costo) * 100) / 100, c.ganancia);
  assert.deepEqual([c.recargo, c.total, c.comision, c.neto, c.costo, c.ganancia], [660, 7260, 435.6, 6824.4, 4400, 2424.4]);
});

test("son los números que la venta aporta al resumen del reporte", () => {
  const c = cuentaDeUnaVenta(credito);
  const r = resumirVentas([credito]);
  assert.deepEqual(
    [c.total, c.comision, c.neto, c.costo, c.ganancia],
    [r.totalBruto, r.totalComisiones, r.totalNeto, r.totalCostos, r.gananciaNeta].map(Number),
  );
});

test("la ganancia de cada línea sale del reparto del reporte y suma la ganancia", () => {
  const { lineas, ganancia } = cuentaDeUnaVenta(credito);
  assert.deepEqual(lineas.map((l) => l.ganancia), [1342.8, 1081.6]);
  assert.equal(Math.round(lineas.reduce((a, l) => a + l.ganancia, 0) * 100) / 100, ganancia);
  assert.equal(lineas[0].margen.toFixed(1), "29.1");
});
