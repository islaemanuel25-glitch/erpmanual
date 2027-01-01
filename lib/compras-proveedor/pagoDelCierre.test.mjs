// CANDADO: EL PAGO AL PROVEEDOR AL CERRAR LA COMPRA, la regla pura.
//
//   node --import ./scripts/alias-loader.mjs --test lib/compras-proveedor/pagoDelCierre.test.mjs
//
// La deuda, el pago inicial y lo que la hoja deja confirmar. Lo que necesita
// base —la transacción, el stock, la caja, los permisos contra la ruta— está en
// `scripts/pruebas-db/finanzas.mjs`, contra PostgreSQL.

import test from "node:test";
import assert from "node:assert/strict";

import {
  ERROR_FALTA_ORIGEN,
  ERROR_FALTA_TOTAL,
  ERROR_FALTA_TOTAL_SIN_FACTURA,
  ERROR_FALTA_TURNO,
  ERROR_PAGADA_NO_CUBRE,
  ERROR_PARCIAL_FUERA_DE_RANGO,
  ERROR_TOTAL_DISTINTO_DE_LA_FACTURA,
  ERROR_TOTAL_NO_CONFIRMADO,
  ERROR_ESTADO_PAGO,
  estadoSacaPlata,
  pagoDelCierreEnPantalla,
  planDelPagoInicial,
  resolverTotalDelCierre,
  totalDeLasFacturasDelCierre,
} from "@/lib/compras-proveedor/pagoDelCierre";

// ── EL TOTAL ES EL DE LA FACTURA ────────────────────────────────────────

test("una factura de $485.300: la deuda es $485.300", () => {
  assert.deepEqual(resolverTotalDelCierre({ totales: ["485300.00"] }), {
    centavos: 48530000,
    desdeLaFactura: true,
  });
});

test("la percepción está en la deuda: productos $480.000, factura $511.968,28", () => {
  // Lo que valen los productos no entra en esta cuenta: la función ni lo recibe.
  const r = resolverTotalDelCierre({ totales: [511968.28] });
  assert.equal(r.centavos, 51196828);
});

test("varias facturas: la deuda es la suma de sus totales impresos", () => {
  const r = resolverTotalDelCierre({ totales: ["300000.10", "185300.20", 26668] });
  assert.equal(r.centavos, 51196830);
});

test("si UNA factura no trae total, no se suma lo que hay: se pide el total", () => {
  const facturas = totalDeLasFacturasDelCierre([300000, null]);
  assert.equal(facturas.completo, false);
  assert.equal(facturas.total, null);
  assert.deepEqual(resolverTotalDelCierre({ totales: [300000, null] }), {
    error: ERROR_FALTA_TOTAL,
    pideTotal: true,
  });
});

test("sin ningún comprobante también se pide el total", () => {
  assert.equal(resolverTotalDelCierre({ totales: [] }).pideTotal, true);
});

// El pedido que llegó sin factura veía "Alguna factura de este pedido no trae
// total impreso", hablándole de un papel que no existe. El texto es del
// servidor y de la hoja a la vez —los dos llaman a esta función—.
test("sin ningún comprobante el motivo dice que llegó sin factura, no que una factura no trae total", () => {
  assert.deepEqual(resolverTotalDelCierre({ totales: [] }), {
    error: ERROR_FALTA_TOTAL_SIN_FACTURA,
    pideTotal: true,
  });
  assert.doesNotMatch(ERROR_FALTA_TOTAL_SIN_FACTURA, /alguna factura/i);
  // Con papel sigue el de siempre.
  assert.equal(resolverTotalDelCierre({ totales: [null] }).error, ERROR_FALTA_TOTAL);
});

test("el total escrito vale solo CONFIRMADO", () => {
  assert.deepEqual(resolverTotalDelCierre({ totales: [null], totalConfirmado: "511.968,28" }), {
    error: ERROR_TOTAL_NO_CONFIRMADO,
    pideTotal: true,
  });
  assert.deepEqual(
    resolverTotalDelCierre({ totales: [null], totalConfirmado: "511.968,28", confirmado: true }),
    { centavos: 51196828, desdeLaFactura: false }
  );
});

test("con total impreso, uno escrito distinto frena en vez de pisarlo", () => {
  assert.deepEqual(
    resolverTotalDelCierre({ totales: [485300], totalConfirmado: 480000, confirmado: true }),
    { error: ERROR_TOTAL_DISTINTO_DE_LA_FACTURA, pideTotal: false }
  );
});

// ── EL PAGO INICIAL ─────────────────────────────────────────────────────

const TOTAL = 48530000;

test("PENDIENTE: no hay pago inicial", () => {
  assert.deepEqual(planDelPagoInicial({ estado: "PENDIENTE", totalCentavos: TOTAL }), {
    pagoInicial: null,
  });
});

test("PARCIAL $300.000 por transferencia", () => {
  assert.deepEqual(
    planDelPagoInicial({
      estado: "PARCIAL",
      totalCentavos: TOTAL,
      pago: { monto: "300.000", medio: "TRANSFERENCIA" },
    }),
    { pagoInicial: { monto: 300000, medio: "TRANSFERENCIA", turnoId: null } }
  );
});

test("PARCIAL exige más de cero y menos del total", () => {
  for (const monto of [0, -1, "", null, 485300, 485300.01]) {
    assert.deepEqual(
      planDelPagoInicial({ estado: "PARCIAL", totalCentavos: TOTAL, pago: { monto, medio: "OTRO" } }),
      { error: ERROR_PARCIAL_FUERA_DE_RANGO },
      `monto ${String(monto)}`
    );
  }
});

test("PAGADA cubre el total completo, y un monto distinto se rechaza", () => {
  assert.equal(
    planDelPagoInicial({ estado: "PAGADA", totalCentavos: TOTAL, pago: { medio: "EFECTIVO", turnoId: 7 } })
      .pagoInicial.monto,
    485300
  );
  assert.deepEqual(
    planDelPagoInicial({ estado: "PAGADA", totalCentavos: TOTAL, pago: { monto: 1, medio: "OTRO" } }),
    { error: ERROR_PAGADA_NO_CUBRE }
  );
});

test("sin estado elegido no se cierra", () => {
  assert.deepEqual(planDelPagoInicial({ estado: null, totalCentavos: TOTAL }), {
    error: ERROR_ESTADO_PAGO,
  });
});

test("solo pagada y parcial sacan plata", () => {
  assert.equal(estadoSacaPlata("PAGADA"), true);
  assert.equal(estadoSacaPlata("PARCIAL"), true);
  assert.equal(estadoSacaPlata("PENDIENTE"), false);
  assert.equal(estadoSacaPlata(undefined), false);
});

// ── LO QUE LA HOJA DEJA CONFIRMAR ───────────────────────────────────────

test("la hoja muestra saldo completo en PENDIENTE y deja confirmar", () => {
  const r = pagoDelCierreEnPantalla({ totales: [485300], estado: "PENDIENTE" });
  assert.equal(r.listo, true);
  assert.equal(r.saldo, 485300);
});

test("la hoja calcula el saldo restante de un parcial", () => {
  const r = pagoDelCierreEnPantalla({
    totales: [485300],
    estado: "PARCIAL",
    pago: { monto: "300000", medio: "TRANSFERENCIA", localOrigenId: "3" },
  });
  assert.equal(r.listo, true);
  assert.equal(r.saldo, 185300);
});

test("la hoja no deja pagar sin origen, ni efectivo sin turno", () => {
  assert.equal(
    pagoDelCierreEnPantalla({ totales: [485300], estado: "PAGADA", pago: { medio: "TRANSFERENCIA" } }).error,
    ERROR_FALTA_ORIGEN
  );
  assert.equal(
    pagoDelCierreEnPantalla({
      totales: [485300],
      estado: "PAGADA",
      pago: { medio: "EFECTIVO", localOrigenId: "3" },
    }).error,
    ERROR_FALTA_TURNO
  );
});

test("sin total impreso, la hoja no deja confirmar hasta confirmar el total", () => {
  const sinConfirmar = pagoDelCierreEnPantalla({
    totales: [null],
    totalEscrito: "511.968,28",
    estado: "PENDIENTE",
  });
  assert.equal(sinConfirmar.listo, false);
  assert.equal(sinConfirmar.pideTotal, true);
  assert.equal(sinConfirmar.total, 511968.28, "lo escrito se muestra aunque no esté confirmado");
  const confirmado = pagoDelCierreEnPantalla({
    totales: [null],
    totalEscrito: "511.968,28",
    totalConfirmado: 51196828,
    estado: "PENDIENTE",
  });
  assert.equal(confirmado.listo, true);
  assert.equal(confirmado.saldo, 511968.28);
  // Lo confirmado vale para ese importe: con otro, se vuelve a confirmar.
  assert.equal(pagoDelCierreEnPantalla({ totales: [null], totalEscrito: "500.000", totalConfirmado: 51196828, estado: "PENDIENTE" }).listo, false);
});

// ── EL CALCULADO (2027-01-01) ───────────────────────────────────────────

test("el calculado viene puesto, no pide confirmar y baja con lo contado; uno escrito queda y se confirma", () => {
  const con = (otros) => pagoDelCierreEnPantalla({ totales: [], propuesto: 458541200, estado: "PENDIENTE", ...otros });
  const calculado = con();
  assert.deepEqual([calculado.listo, calculado.calculado, calculado.pideConfirmar, calculado.saldo], [true, true, false, 4585412]);
  assert.equal(con({ propuesto: 400000000 }).saldo, 4000000);
  const escrito = con({ totalEscrito: "1", propuesto: 400000000 });
  assert.deepEqual([escrito.listo, escrito.calculado, escrito.pideConfirmar, escrito.total], [false, false, true, 1]);
  assert.equal(con({ totalEscrito: "1", totalConfirmado: 100 }).listo, true);
});

test("si falta el precio de algo, el calculado se confirma; y si cambia, se vuelve a confirmar", () => {
  const con = (otros) => pagoDelCierreEnPantalla({ totales: [], propuesto: 1000000, faltan: ["Azúcar"], estado: "PENDIENTE", ...otros });
  assert.deepEqual([con().listo, con().error, con().total], [false, ERROR_TOTAL_NO_CONFIRMADO, 10000]);
  assert.equal(con({ totalConfirmado: 1000000 }).listo, true);
  assert.equal(con({ totalConfirmado: 1000000, propuesto: 900000 }).listo, false);
});

test("el servidor recibe el calculado solo si es el que le da a él", () => {
  const con = (otros) => resolverTotalDelCierre({ totales: [], calculado: true, propuesto: 1000000, totalConfirmado: 10000, ...otros });
  assert.deepEqual(con(), { centavos: 1000000, desdeLaFactura: false });
  for (const otro of [{ totalConfirmado: 9999.99 }, { propuesto: null }, { totalConfirmado: 9999, confirmado: true }]) {
    assert.deepEqual(con(otro), { error: ERROR_TOTAL_DISTINTO_DE_LA_FACTURA, pideTotal: false });
  }
  assert.equal(con({ faltan: ["Azúcar"] }).error, ERROR_TOTAL_NO_CONFIRMADO);
  // Con la factura que trae su total, el calculado no manda.
  assert.equal(con({ totales: [500] }).error, ERROR_TOTAL_DISTINTO_DE_LA_FACTURA);
});
