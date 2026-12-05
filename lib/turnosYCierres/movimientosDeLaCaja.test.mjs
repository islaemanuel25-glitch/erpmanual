// lib/turnosYCierres/movimientosDeLaCaja.test.mjs
//
// LOS MOVIMIENTOS DE UNA CAJA SON EL ESPERADO DEL ARQUEO, RENGLÓN POR RENGLÓN.
//
// `movimientosDeLaCaja` arma lo que `consultar_caja` muestra con un turno: cada
// cosa que entra al efectivo esperado, con su signo. Lo que no puede pasar es
// que esa lista sea una segunda cuenta: el total sale de
// `calcularEfectivoEsperado` y los signos de `paraElEsperado` +
// `desglosarMovimientos`, las piezas del arqueo.
//
// Las filas son las de `filasReales.fixture.json`, la salida del lector contra
// la base de desarrollo (ver turnosYCierres.test.mjs): la forma del dato de
// prueba es la del dato real. Lo que el fixture no tiene —un ingreso, un pago a
// proveedor, ventas anuladas, internas o corregidas— se arma copiando una fila
// suya y cambiando solo el campo que la vuelve de ese tipo.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { calcularEfectivoEsperado } from "@/lib/caja/efectivoEsperado.js";
import { CLASE_MOVIMIENTO, paraElEsperado } from "@/lib/finanzas/movimientosDeCaja.js";
import {
  ENTIDAD_EN_LA_BITACORA,
  ORIGEN_DEL_MOVIMIENTO,
  TIPO_MOVIMIENTO_CAJA,
  movimientosDeLaCaja,
  resumenDeCaja,
  signoEnElEsperado,
} from "@/lib/turnosYCierres/lecturaTurnosYCierres.js";

const F = JSON.parse(readFileSync("lib/turnosYCierres/filasReales.fixture.json", "utf8"));
const cajaDe = (id) => F.cajas.find((c) => c.id === id);
const ventasDe = (id) => F.ventas.filter((v) => v.turnoId === id);
const movsDe = (id) => F.movimientos.filter((m) => m.turnoId === id);
const T = TIPO_MOVIMIENTO_CAJA;

const deLaCaja = (id, extra = {}) => movimientosDeLaCaja({ caja: cajaDe(id), ventas: ventasDe(id), movimientos: movsDe(id), ...extra });
const deTipo = (r, tipo) => r.movimientos.filter((m) => m.tipo === tipo);
const suma = (r) => r.movimientos.reduce((s, m) => s + m.signo * Math.round(m.importe * 100), 0) / 100;

// Una venta que pasó en la caja y el esperado deja afuera, con la forma de
// `SELECT_VENTA_FUERA_DEL_ESPERADO`: la venta 1 del fixture (efectivo $150.000).
const ventaFuera = (cambios) => {
  const v = F.ventas.find((x) => x.id === 1);
  return {
    id: 901, numero: 901, fecha: "2026-10-12T05:00:00.000Z", total: v.total, formaPago: v.formaPago, esFiado: false,
    anuladaEn: null, anuladaPorId: null, corregida: false, ultimaCorreccionId: null,
    pagos: v.pagos.map(({ medio, monto }) => ({ medio, monto })), transferencia: null,
    operador: null, vendedor: { nombre: "Mariangel" }, autor: "Mariangel",
    ...cambios,
  };
};

test("M1 · en cada caja del fixture el esperado es el del resumen (el del arqueo), y los renglones lo suman con sus signos", () => {
  for (const c of F.cajas) {
    const r = deLaCaja(c.id);
    const resumen = resumenDeCaja({ caja: c, ventas: ventasDe(c.id), movimientos: movsDe(c.id) });
    assert.equal(r.esperado.efectivoEsperado, resumen.efectivo.teniaQueHaber, `caja ${c.id}`);
    assert.equal(r.esperado.efectivoEsperado, calcularEfectivoEsperado({ montoInicial: c.montoInicial, ventas: ventasDe(c.id), movimientos: paraElEsperado(movsDe(c.id)) }).efectivoEsperado);
    assert.equal(r.cuadra, true, `caja ${c.id}`);
    assert.equal(suma(r), r.esperado.efectivoEsperado, `caja ${c.id}`);
  }
  // Y el de las cajas cerradas es el que guardó el cierre.
  for (const c of F.cajas.filter((x) => x.cierre && x.montoEsperadoEfectivo != null)) {
    assert.equal(deLaCaja(c.id).esperado.efectivoEsperado, Number(c.montoEsperadoEfectivo), `caja ${c.id}`);
  }
});

test("M2 · los signos: el cambio inicial y el efectivo suman, el retiro y el gasto restan, la entrega del cierre y los otros medios no entran", () => {
  const r1 = deLaCaja(1);
  assert.deepEqual(r1.movimientos[0], {
    tipo: T.CAMBIO_INICIAL, id: null, instante: cajaDe(1).apertura, autor: "Mariangel", concepto: "Cambio inicial", importe: 20000, signo: 1, origen: null,
  });
  // Ventas por forma de pago, con la cantidad: el pago mixto (venta 3) cuenta en efectivo y en Mercado Pago.
  assert.deepEqual(
    deTipo(r1, T.VENTAS).map((m) => [m.medio, m.cantidad, m.importe, m.signo]),
    [["EFECTIVO", 3, 202000, 1], ["DEBITO", 1, 25000, 0], ["MERCADOPAGO", 2, 88000, 0], ["FIADO", 1, 6000, 0]]
  );
  assert.deepEqual(deTipo(r1, T.RETIRO).map((m) => [m.id, m.importe, m.signo, m.concepto]), [[1, 100000, -1, "Retiro de recaudación"]]);
  assert.deepEqual(deTipo(r1, T.ENTREGA_AL_CERRAR).map((m) => [m.id, m.importe, m.signo]), [[2, 102000.01, 0]]);
  assert.deepEqual(deTipo(deLaCaja(2), T.GASTO).map((m) => [m.id, m.importe, m.signo, m.concepto]), [[3, 3000, -1, "Gasto · Pan"]]);
});

test("M3 · un ingreso suma, un pago a proveedor resta, y un tipo desconocido no entra — lo mismo que el esperado", () => {
  const base = movsDe(1).find((m) => m.clase === CLASE_MOVIMIENTO.RECAUDACION);
  const ingreso = { ...base, id: 801, tipo: "INGRESO", clase: CLASE_MOVIMIENTO.MANUAL, monto: "5000", motivo: "Cambio del dueño", createdAt: "2026-10-12T07:00:00.000Z" };
  const pago = { ...base, id: 802, clase: CLASE_MOVIMIENTO.PAGO_PROVEEDOR, monto: "7000", proveedorNombre: "Acme", createdAt: "2026-10-12T08:00:00.000Z" };
  const raro = { ...base, id: 803, tipo: "AJUSTE", clase: CLASE_MOVIMIENTO.MANUAL, monto: "999", createdAt: "2026-10-12T09:00:00.000Z" };
  const movimientos = [...movsDe(1), ingreso, pago, raro];
  const r = movimientosDeLaCaja({ caja: cajaDe(1), ventas: ventasDe(1), movimientos });
  assert.deepEqual(deTipo(r, T.INGRESO).map((m) => [m.importe, m.signo, m.concepto]), [[5000, 1, "Ingreso · Cambio del dueño"]]);
  assert.deepEqual(deTipo(r, T.PAGO_PROVEEDOR).map((m) => [m.importe, m.signo, m.concepto]), [[7000, -1, "Pago a proveedor · Acme"]]);
  assert.deepEqual(deTipo(r, T.OTRO).map((m) => [m.importe, m.signo]), [[999, 0]]);
  assert.equal(r.esperado.efectivoEsperado, 122000 + 5000 - 7000);
  assert.equal(r.esperado.efectivoEsperado, resumenDeCaja({ caja: cajaDe(1), ventas: ventasDe(1), movimientos }).efectivo.teniaQueHaber);
  assert.equal(r.cuadra, true);
  for (const m of movimientos) assert.equal(signoEnElEsperado(m), { INGRESO: 1, RETIRO: m.clase === CLASE_MOVIMIENTO.CIERRE ? 0 : -1 }[m.tipo] ?? 0, `mov ${m.id}`);
});

test("M4 · las ventas anuladas, internas y corregidas aparecen con signo cero y no mueven el esperado", () => {
  const sin = deLaCaja(1);
  const fuera = [
    ventaFuera({ id: 901, numero: 901, anuladaEn: "2026-10-12T05:30:00.000Z", anuladaPorId: 3, autor: "Supervisora" }),
    ventaFuera({ id: 902, numero: 902, transferencia: { id: 44 } }),
    ventaFuera({ id: 903, numero: 903, corregida: true, ultimaCorreccionId: 12, autor: "Encargado" }),
  ];
  const con = deLaCaja(1, { ventasFueraDelEsperado: fuera });
  assert.equal(con.esperado.efectivoEsperado, sin.esperado.efectivoEsperado);
  assert.equal(con.cuadra, true);
  assert.deepEqual(
    con.movimientos.filter((m) => [T.VENTA_ANULADA, T.VENTA_INTERNA, T.VENTA_CORREGIDA].includes(m.tipo)).map((m) => [m.tipo, m.id, m.importe, m.signo, m.autor, m.medio]),
    [
      [T.VENTA_ANULADA, 901, 150000, 0, "Supervisora", "Efectivo"],
      [T.VENTA_INTERNA, 902, 150000, 0, "Mariangel", "Efectivo"],
      [T.VENTA_CORREGIDA, 903, 150000, 0, "Encargado", "Efectivo"],
    ]
  );
  // La anulada lleva la hora en que se anuló.
  assert.equal(con.movimientos.find((m) => m.id === 901 && m.tipo === T.VENTA_ANULADA).instante, "2026-10-12T05:30:00.000Z");
});

test("M5 · de dónde salió cada pago, según la Bitácora: chat, pantalla, o null si no hay fila", () => {
  const r = deLaCaja(2, {
    datosDeMovimientos: new Map([[3, { autor: "Damaris", pagoProveedorId: null, gastoId: 77 }]]),
    bitacora: [{ entidad: ENTIDAD_EN_LA_BITACORA.GASTO, entidadId: "77", origen: "MCP" }],
  });
  assert.deepEqual(deTipo(r, T.GASTO).map((m) => [m.autor, m.origen]), [["Damaris", ORIGEN_DEL_MOVIMIENTO.CHAT]]);
  const pantalla = deLaCaja(2, {
    datosDeMovimientos: new Map([[3, { autor: "Damaris", gastoId: 77 }]]),
    bitacora: [{ entidad: ENTIDAD_EN_LA_BITACORA.GASTO, entidadId: "77", origen: null }],
  });
  assert.equal(deTipo(pantalla, T.GASTO)[0].origen, ORIGEN_DEL_MOVIMIENTO.PANTALLA);
  // La fila de otra entidad con el mismo id no es de este gasto.
  const ajena = deLaCaja(2, {
    datosDeMovimientos: new Map([[3, { autor: "Damaris", gastoId: 77 }]]),
    bitacora: [{ entidad: ENTIDAD_EN_LA_BITACORA.PAGO_PROVEEDOR, entidadId: "77", origen: "MCP" }],
  });
  assert.equal(deTipo(ajena, T.GASTO)[0].origen, null);
  // Un retiro no lo anota la Bitácora: siempre null.
  assert.equal(deTipo(deLaCaja(1), T.RETIRO)[0].origen, null);
});
