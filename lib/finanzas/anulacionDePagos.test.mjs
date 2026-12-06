// lib/finanzas/anulacionDePagos.test.mjs
//
// LA REGLA DE ANULAR PAGOS (tanda 9, 2026-12-06), sin base: qué se puede
// anular, dónde va la compensación de caja, y cómo se clasifica después el
// movimiento. Lo que pasa contra Postgres —la deuda que vuelve, el ingreso en
// el turno, el cierre ajustado, la Bitácora— está en
// `scripts/pruebas-db/anularGastosYPagos.mjs`.

import test from "node:test";
import assert from "node:assert/strict";

import {
  CODIGOS_ANULAR_PAGO,
  STATUS_POR_CODIGO_PAGO,
  TIPO_PAGO,
  cajaDelPago,
  compensacionesPorTurno,
  motivoDelIngresoCompensatorio,
  renglonesDeLaCaja,
  veredictoAnulacionDePagos,
} from "./anulacionDePagos.js";
import { CLASE_MOVIMIENTO, clasificarMovimientos, esMovimientoDeUnPago, paraElEsperado, soloManuales } from "./movimientosDeCaja.js";
import { esPagoDesdeCaja, tipoDeEgreso } from "../caja/tipoEgreso.js";
import { ajusteDelCierrePorEfectivo } from "../pos-ventas/reversionVenta.js";

const ABIERTO = { cierre: null, anuladoEn: null, cierreEnPreparacionEn: null };
const CERRADO = { cierre: new Date("2026-12-05T20:00:00Z"), anuladoEn: null, cierreEnPreparacionEn: null };
const pago = (id, extra = {}) => ({ id, monto: 1000, anuladoEn: null, cajaMovimientoId: 50 + id, turnoId: 7, turno: ABIERTO, ...extra });

// ── QUÉ SE PUEDE ANULAR ─────────────────────────────────────────────────

test("un pago que no salió de una caja no tiene nada que compensar", () => {
  assert.equal(cajaDelPago(pago(1, { cajaMovimientoId: null })), null);
  const v = veredictoAnulacionDePagos([pago(1, { cajaMovimientoId: null })]);
  assert.deepEqual([v.puede, v.cajas], [true, []]);
});

test("caja abierta: se compensa en ella, sin permiso extra", () => {
  assert.deepEqual(cajaDelPago(pago(1)), { puede: true, turnoId: 7, turnoCerrado: false });
});

test("caja cerrada: hace falta el permiso de turno cerrado, y con él va a ESE turno", () => {
  const sin = cajaDelPago(pago(1, { turno: CERRADO }));
  assert.equal(sin.codigo, CODIGOS_ANULAR_PAGO.SIN_PERMISO_TURNO_CERRADO);
  assert.equal(STATUS_POR_CODIGO_PAGO[sin.codigo], 403);
  assert.deepEqual(cajaDelPago(pago(1, { turno: CERRADO }), { puedeTurnoCerrado: true }), { puede: true, turnoId: 7, turnoCerrado: true });
});

test("un corte en preparación, un turno anulado o una caja que no está, frenan", () => {
  assert.equal(cajaDelPago(pago(1, { turno: { ...ABIERTO, cierreEnPreparacionEn: new Date() } })).codigo, CODIGOS_ANULAR_PAGO.TURNO_EN_CIERRE);
  assert.equal(cajaDelPago(pago(1, { turno: { ...CERRADO, anuladoEn: new Date() } }), { puedeTurnoCerrado: true }).codigo, CODIGOS_ANULAR_PAGO.TURNO_ANULADO);
  assert.equal(cajaDelPago(pago(1, { turno: null })).codigo, CODIGOS_ANULAR_PAGO.SIN_TURNO);
});

test("un pago ya anulado no se anula dos veces, y el primer rechazo de un gasto manda", () => {
  assert.equal(veredictoAnulacionDePagos([pago(1, { anuladoEn: new Date() })]).codigo, CODIGOS_ANULAR_PAGO.YA_ANULADO);
  // Anular un gasto: si UN pago no se puede, no se anula ninguno.
  const v = veredictoAnulacionDePagos([pago(1), pago(2, { turno: CERRADO, turnoId: 8 })]);
  assert.equal(v.codigo, CODIGOS_ANULAR_PAGO.SIN_PERMISO_TURNO_CERRADO);
  const ok = veredictoAnulacionDePagos([pago(1), pago(2, { turno: CERRADO, turnoId: 8 })], { puedeTurnoCerrado: true });
  assert.deepEqual(ok.cajas, [
    { pagoId: 1, turnoId: 7, turnoCerrado: false, monto: 1000 },
    { pagoId: 2, turnoId: 8, turnoCerrado: true, monto: 1000 },
  ]);
});

// ── LA COMPENSACIÓN ─────────────────────────────────────────────────────

test("las compensaciones se juntan por turno: un ajuste por cierre, en centavos", () => {
  const r = compensacionesPorTurno([
    { pagoId: 1, turnoId: 8, turnoCerrado: true, monto: 1000.1 },
    { pagoId: 2, turnoId: 7, turnoCerrado: false, monto: 500 },
    { pagoId: 3, turnoId: 8, turnoCerrado: true, monto: 0.2 },
  ]);
  assert.deepEqual(r, [
    { turnoId: 7, turnoCerrado: false, montoCentavos: 50000, pagoIds: [2] },
    { turnoId: 8, turnoCerrado: true, montoCentavos: 100030, pagoIds: [1, 3] },
  ]);
});

test("el motivo del ingreso nombra el pago anulado", () => {
  assert.equal(motivoDelIngresoCompensatorio({ tipo: TIPO_PAGO.PROVEEDOR, pagoId: 9, proveedorNombre: "Arcor" }), "Anulación del pago #9 a proveedor: Arcor");
  assert.equal(motivoDelIngresoCompensatorio({ tipo: TIPO_PAGO.GASTO, pagoId: 4, gastoId: 2, concepto: "Luz" }), "Anulación del pago #4 del gasto #2: Luz");
});

test("cerrado: el ajuste SUBE el esperado y BAJA la diferencia; lo contado no se toca", () => {
  const turno = { id: 8, ...CERRADO, montoEsperadoEfectivo: 3000, montoRealEfectivo: 3000, diferenciaEfectivo: 0, totalVentasEfectivo: 5000, totalVentasDigital: 0, cantidadVentas: 2 };
  // Menos un negativo: el pago anulado devuelve plata al esperado.
  const a = ajusteDelCierrePorEfectivo({ turnoIdEsperado: 8, de: "del pago", turno, menosEsperadoCentavos: -100000 });
  assert.equal(a.ok, true, a.error);
  assert.deepEqual([a.cierre.esperadoAntes, a.cierre.esperadoDespues, a.cierre.diferenciaAntes, a.cierre.diferenciaDespues, a.cierre.contado], [3000, 4000, 0, -1000, 3000]);
  const t = a.filas.find((f) => f.entidad === "Turno");
  assert.deepEqual(Object.keys(t.despues).sort(), ["diferenciaEfectivo", "montoEsperadoEfectivo"], "solo cambian el esperado y la diferencia: ni ventas ni lo contado");
  assert.deepEqual(renglonesDeLaCaja({ turnoId: 8, turnoCerrado: true, montoCentavos: 100000, ajuste: a }).slice(1), [
    "Su efectivo esperado pasa de $ 3.000,00 a $ 4.000,00.",
    "La diferencia de su cierre pasa de sin diferencia a faltante $ 1.000,00. Lo que se contó al cerrar no cambia.",
  ]);
  // El cierre de otro turno no se ajusta.
  assert.equal(ajusteDelCierrePorEfectivo({ turnoIdEsperado: 9, de: "del pago", turno, menosEsperadoCentavos: -100000 }).ok, false);
});

// ── DESPUÉS: CÓMO SE LEE EL MOVIMIENTO ──────────────────────────────────

test("el retiro de un pago anulado y su ingreso son PAGO_ANULADO: suman al esperado y no son pago, gasto ni manual", () => {
  const movs = [
    { id: 1, tipo: "RETIRO", monto: 1000, tipoEgreso: "PROVEEDOR" },
    { id: 2, tipo: "INGRESO", monto: 1000, tipoEgreso: null },
    { id: 3, tipo: "RETIRO", monto: 500, tipoEgreso: "PROVEEDOR" },
  ];
  // El retiro 1 sigue siendo `cajaMovimientoId` de su pago: el anulado gana.
  const c = clasificarMovimientos(movs, { idsDePagoProveedor: [1, 3], idsDePagoAnulado: [1, 2] });
  assert.deepEqual(c.map((m) => m.clase), [CLASE_MOVIMIENTO.PAGO_ANULADO, CLASE_MOVIMIENTO.PAGO_ANULADO, CLASE_MOVIMIENTO.PAGO_PROVEEDOR]);
  assert.deepEqual(paraElEsperado(c).map((m) => m.id), [1, 2, 3], "los dos entran al esperado, y se anulan entre sí");
  assert.deepEqual(soloManuales(c), [], "no son Caja +/−");
  assert.deepEqual(c.map((m) => esPagoDesdeCaja(m)), [false, false, true], "no son pagos desde la caja");
  assert.deepEqual(c.map((m) => tipoDeEgreso(m)), [null, null, "PROVEEDOR"], "no son un egreso de la ganancia");
  assert.ok(c.every(esMovimientoDeUnPago), "Tesorería los saltea: el pago se lee de su tabla");
});
