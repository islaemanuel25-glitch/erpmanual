// lib/mcp/pagoProveedorDelChat.test.mjs
//
// Las piezas puras de `registrar_pago_proveedor`. Las cuentas salen de
// `serializarCuenta` sobre filas con la forma de `SELECT_CUENTA`, que es lo que
// manda `GET /api/finanzas/pagos-proveedores`. Lo que la herramienta hace
// contra la base lo probaba `scripts/mcp/probarMcpContraBase.mjs`, borrado el
// 2026-12-10 porque no corría en `test:db` ni en CI.
//
//   node --import ./scripts/alias-loader.mjs --test lib/mcp/pagoProveedorDelChat.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { serializarCuenta } from "@/lib/finanzas/pagosProveedoresServer";
import { ERROR_MONTO_MAYOR_AL_SALDO, cuerpoDelPagoProveedor } from "@/lib/finanzas/pagosProveedores";
import {
  cuentasDichas,
  cuentasEnOrdenDeLaPantalla,
  cuerpoDeLaImputacion,
  esLaFactura,
  fechaDelPago,
  imputar,
  motivoDePagarDeMas,
  proveedorDelPago,
  proveedoresDeLasCuentas,
  queFaltaDelPago,
} from "./pagoProveedorDelChat.js";

const ACME = { id: 1, nombre: "Acme Bebidas" };
const ACMEX = { id: 2, nombre: "Acme Lácteos" };
const LIMPIO = { id: 3, nombre: "Limpieza Sur" };

/** Una fila de `SELECT_CUENTA`, pasada por `serializarCuenta`. */
const cuenta = (id, proveedor, total, { pagado = 0, vence = null, factura = null, creada = "2026-11-01" } = {}) =>
  serializarCuenta({
    id,
    grupoId: 1,
    pedidoProveedorId: 100 + id,
    localGastoId: 7,
    total: String(total),
    vencimientoProveedor: vence ? new Date(`${vence}T00:00:00.000Z`) : null,
    fechaPrevistaPago: null,
    createdAt: new Date(`${creada}T15:00:00.000Z`),
    proveedor,
    localGasto: { id: 7, nombre: "Mini" },
    pedido: { id: 100 + id, nroFactura: factura, fechaFactura: null },
    pagos: pagado ? [{ id: 900 + id, monto: String(pagado), fecha: new Date("2026-11-02T12:00:00.000Z") }] : [],
  });

const HOY = "2026-12-05";

test("el proveedor: exacto, el único que coincide, el id elegido; ambiguo o ajeno vuelve con candidatos", () => {
  const ps = [ACME, ACMEX, LIMPIO];
  assert.equal(proveedorDelPago({ proveedor: "limpieza" }, ps).proveedor.id, 3);
  assert.equal(proveedorDelPago({ proveedor: "ACME BEBIDAS" }, ps).proveedor.id, 1);
  assert.equal(proveedorDelPago({ proveedorId: 2 }, ps).proveedor.id, 2);
  const amb = proveedorDelPago({ proveedor: "acme" }, ps);
  assert.match(amb.pendiente, /coincide con 2 proveedores/);
  assert.deepEqual(amb.candidatos.map((c) => c.proveedorId), [1, 2]);
  assert.match(proveedorDelPago({ proveedor: "Coto" }, ps, { local: "Mini" }).pendiente, /No hay un proveedor «Coto» con cuentas en Mini/);
  assert.ok(proveedorDelPago({ proveedorId: 9 }, ps).pendiente);
  assert.match(proveedorDelPago({}, ps).pendiente, /Falta el proveedor/);
  assert.deepEqual(proveedoresDeLasCuentas([cuenta(1, ACME, 10), cuenta(2, ACME, 10), cuenta(3, LIMPIO, 10)]).map((p) => p.id), [1, 3]);
});

test("el orden de la solapa Pendientes: vencidas (la más vieja primero), después por vencimiento, sin vencimiento al final; las pagadas no", () => {
  const cs = [
    cuenta(1, ACME, 100, { vence: "2026-12-20" }),
    cuenta(2, ACME, 100),
    cuenta(3, ACME, 100, { vence: "2026-11-10" }),
    cuenta(4, ACME, 100, { vence: "2026-12-06" }),
    cuenta(5, ACME, 100, { vence: "2026-11-01", pagado: 100 }),
    cuenta(6, ACME, 100, { vence: "2026-10-01" }),
  ];
  assert.deepEqual(cuentasEnOrdenDeLaPantalla(cs, HOY).map((c) => c.id), [6, 3, 4, 1, 2]);
});

test("el reparto: cada cuenta hasta su saldo, la última parcial; pasar lo que se debe no reparte", () => {
  const cs = [cuenta(1, ACME, 1000, { pagado: 400 }), cuenta(2, ACME, 500)];
  assert.deepEqual(imputar(800, cs).imputaciones.map((i) => [i.cuenta.id, i.centavos]), [[1, 60000], [2, 20000]]);
  assert.deepEqual(imputar(300, cs).imputaciones.map((i) => [i.cuenta.id, i.centavos]), [[1, 30000]]);
  assert.deepEqual(imputar(1100, cs).imputaciones.map((i) => i.centavos), [60000, 50000]);
  assert.deepEqual(imputar(1100.01, cs), { excede: true, debe: 1100 });
  assert.match(motivoDePagarDeMas({ importe: 2000, debe: 1100, proveedor: "Acme" }), new RegExp(`^${ERROR_MONTO_MAYOR_AL_SALDO}`));
});

test("los comprobantes dichos: por número con o sin punto de venta y ceros, o por cuentaId; uno ajeno, ambiguo o pagado vuelve pendiente", () => {
  const cs = [cuenta(1, ACME, 100, { factura: "0003-00001234" }), cuenta(2, ACME, 100, { factura: "0004-00005678" }), cuenta(3, ACME, 100, { factura: "0005-00009", pagado: 100 })];
  assert.ok(esLaFactura("1234", "0003-00001234"));
  assert.ok(esLaFactura("3-1234", "0003-00001234"));
  assert.ok(!esLaFactura("123", "0003-00001234"));
  assert.deepEqual(cuentasDichas({ comprobantes: ["5678", "1234"] }, cs).cuentas.map((c) => c.id), [2, 1]);
  assert.deepEqual(cuentasDichas({ cuentaIds: [1] }, cs).cuentas.map((c) => c.id), [1]);
  const no = cuentasDichas({ comprobantes: ["777"] }, cs);
  assert.match(no.pendiente, /No hay una cuenta de este proveedor con la factura «777»/);
  assert.deepEqual(no.candidatos.map((c) => c.cuentaId), [1, 2]);
  assert.match(cuentasDichas({ comprobantes: ["9"] }, cs).pendiente, /ya está pagada/);
  assert.ok(cuentasDichas({ cuentaIds: [99] }, cs).pendiente);
});

test("lo que falta se dice; la fecha: hoy por defecto, nunca futura, y el efectivo siempre hoy sin fecha", () => {
  assert.match(queFaltaDelPago({ formaPago: "efectivo" }), /importe/);
  assert.match(queFaltaDelPago({ importe: 10 }), /forma de pago/);
  assert.equal(queFaltaDelPago({ importe: 10, formaPago: "otro" }), null);
  assert.deepEqual(fechaDelPago({ formaPago: "transferencia" }, HOY), { fecha: HOY });
  assert.deepEqual(fechaDelPago({ formaPago: "transferencia", fecha: "2026-12-01" }, HOY), { fecha: "2026-12-01" });
  assert.match(fechaDelPago({ formaPago: "transferencia", fecha: "2026-12-06" }, HOY).pendiente, /posterior a hoy/);
  assert.deepEqual(fechaDelPago({ formaPago: "efectivo" }, HOY), { fecha: null });
  assert.ok(fechaDelPago({ formaPago: "efectivo", fecha: "2026-12-01" }, HOY).pendiente);
});

test("el cuerpo de cada imputación es el de 'Registrar pago' (cuerpoDelPagoProveedor), y el modal arma el suyo con la misma función", () => {
  assert.deepEqual(
    cuerpoDeLaImputacion({ formaPago: "efectivo", detalle: " op 12 " }, { centavos: 150050, turno: { id: 8 }, fecha: null }),
    cuerpoDelPagoProveedor({ monto: 1500.5, medio: "EFECTIVO", turnoId: 8, fecha: null, nota: "op 12" }, null)
  );
  assert.deepEqual(cuerpoDeLaImputacion({ formaPago: "mercado_pago" }, { centavos: 100, fecha: "2026-12-01" }), {
    monto: 1, medio: "MERCADO_PAGO", turnoId: null, fecha: "2026-12-01", nota: "", idempotencyKey: null,
  });
  const sinComentarios = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  const modal = sinComentarios(fs.readFileSync(new URL("../../components/finanzas/pagos/ModalRegistrarPago.jsx", import.meta.url), "utf8"));
  assert.match(modal, /body: JSON\.stringify\(cuerpoDelPagoProveedor\(\{ monto, medio, turnoId, fecha, nota \}, claveRef\.current\)\)/);
});
