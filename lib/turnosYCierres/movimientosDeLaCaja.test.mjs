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

// El desglose del efectivo (2026-12-07): el retiro de un pago anulado y el
// ingreso que lo compensa se cancelan entre sí y no son ni un ingreso ni un
// pago. Antes "Ingresos" sumaba el contramovimiento mientras "Pagos desde la
// caja" ya dejaba afuera el retiro: los renglones no sumaban "tenía que haber".
test("M7 · un pago anulado no infla Ingresos: el desglose suma lo que tenía que haber", () => {
  const base = movsDe(2);
  const retiro = { ...base.find((m) => m.id === 3), clase: CLASE_MOVIMIENTO.PAGO_ANULADO };
  const ingreso = { ...retiro, id: 99, tipo: "INGRESO", motivo: "Anulación del pago" };
  const con = [retiro, ingreso, ...base.filter((m) => m.id !== 3)];
  const sin = base.filter((m) => m.id !== 3);
  const resumen = (movimientos) => resumenDeCaja({ caja: cajaDe(2), ventas: ventasDe(2), movimientos }).efectivo;
  const e = resumen(con);
  // Lo que tenía que haber, igual que sin el pago (se anulan entre sí).
  assert.equal(e.teniaQueHaber, resumen(sin).teniaQueHaber);
  // Y los renglones del desglose lo suman.
  const c = (n) => Math.round(n * 100);
  assert.equal(c(e.cambioInicial) + c(e.ventasEfectivo) + c(e.ingresos) - c(e.pagosDesdeCaja) - c(e.retiradoArqueos), c(e.teniaQueHaber));
  assert.equal(e.ingresos, resumen(sin).ingresos, "el contramovimiento contó como ingreso");
  assert.equal(e.pagosDesdeCaja, resumen(sin).pagosDesdeCaja);
  // Lo mismo en lo que muestra el MCP (consultar_caja): ni ingreso ni retiro.
  const mcp = movimientosDeLaCaja({ caja: cajaDe(2), ventas: ventasDe(2), movimientos: con }).esperado;
  const mcpSin = movimientosDeLaCaja({ caja: cajaDe(2), ventas: ventasDe(2), movimientos: sin }).esperado;
  assert.deepEqual([mcp.ingresos, mcp.retiros, mcp.efectivoEsperado], [mcpSin.ingresos, mcpSin.retiros, mcpSin.efectivoEsperado]);
});

// La tanda del MCP (2026-12-07): el origen se guarda en el movimiento
// (`CajaMovimiento.origen`) y en la corrección que anula una venta
// (`VentaCorreccion.origen`). La Bitácora queda para los de antes de la
// columna, y ahí el del alta sale de la fila del ALTA y el de la anulación de
// la suya: antes salía de cualquier fila, y un pago hecho en pantalla y
// anulado por el chat figuraba entero como del chat.
test("M6 · el origen guardado manda; sin él, el alta de su fila y la anulación de la suya", () => {
  // El pago (id 50) se hizo en pantalla y lo anuló el chat. El movimiento 3
  // del fixture, copiado como su retiro; un ingreso que lo compensa, como el 99.
  const base = movsDe(2);
  const retiro = { ...base.find((m) => m.id === 3), clase: CLASE_MOVIMIENTO.PAGO_ANULADO };
  const ingreso = { ...retiro, id: 99, tipo: "INGRESO", motivo: "Anulación del pago" };
  const movimientos = [retiro, ingreso, ...base.filter((m) => m.id !== 3)];
  const filas = [
    { entidad: ENTIDAD_EN_LA_BITACORA.PAGO_PROVEEDOR, entidadId: "50", accion: "pago_proveedor.registrar", origen: null },
    { entidad: ENTIDAD_EN_LA_BITACORA.PAGO_PROVEEDOR, entidadId: "50", accion: "pago_proveedor.anular", origen: "MCP" },
  ];
  const datosDeMovimientos = new Map([
    [3, { autor: "Damaris", pagoProveedorId: 50 }],
    [99, { autor: "Damaris", anulaPagoProveedorId: 50 }],
  ]);
  const viejos = movimientosDeLaCaja({ caja: cajaDe(2), ventas: ventasDe(2), movimientos, datosDeMovimientos, bitacora: filas });
  const origenDe = (r, id) => r.movimientos.find((m) => m.id === id)?.origen;
  assert.deepEqual([origenDe(viejos, 3), origenDe(viejos, 99)], [ORIGEN_DEL_MOVIMIENTO.PANTALLA, ORIGEN_DEL_MOVIMIENTO.CHAT]);
  // Sin la fila de la anulación, el ingreso no toma el origen del alta.
  const sinAnulacion = movimientosDeLaCaja({ caja: cajaDe(2), ventas: ventasDe(2), movimientos, datosDeMovimientos, bitacora: [filas[0]] });
  assert.deepEqual([origenDe(sinAnulacion, 3), origenDe(sinAnulacion, 99)], [ORIGEN_DEL_MOVIMIENTO.PANTALLA, null]);

  // Con el origen guardado, manda él, aunque la Bitácora diga otra cosa; y un
  // retiro de recaudación, que la Bitácora no anota, también lo tiene.
  const guardados = movimientosDeLaCaja({
    caja: cajaDe(2), ventas: ventasDe(2), datosDeMovimientos, bitacora: filas,
    movimientos: movimientos.map((m) => (m.id === 3 ? { ...m, origen: "MCP" } : m.id === 99 ? { ...m, origen: "PANTALLA" } : m.id === 4 ? { ...m, origen: "POS" } : m)),
  });
  assert.deepEqual([origenDe(guardados, 3), origenDe(guardados, 99), origenDe(guardados, 4), origenDe(guardados, 5)], [
    ORIGEN_DEL_MOVIMIENTO.CHAT, ORIGEN_DEL_MOVIMIENTO.PANTALLA, ORIGEN_DEL_MOVIMIENTO.POS, null,
  ]);

  // La venta anulada: el de su corrección; sin él, solo el chat de su fila.
  const anulada = (cambios) => ventaFuera({ id: 901, numero: 901, anuladaEn: "2026-10-12T05:30:00.000Z", anuladaPorId: 3, ...cambios });
  const deLaAnulada = (venta, bitacora = []) =>
    deTipo(deLaCaja(1, { ventasFueraDelEsperado: [venta], bitacora }), T.VENTA_ANULADA)[0].origen;
  const fila = (origen) => [{ entidad: ENTIDAD_EN_LA_BITACORA.VENTA, entidadId: "901", accion: "venta.anular", origen }];
  assert.equal(deLaAnulada(anulada({ origenGuardado: "POS" }), fila("MCP")), ORIGEN_DEL_MOVIMIENTO.POS);
  assert.equal(deLaAnulada(anulada({ origenGuardado: "MCP" })), ORIGEN_DEL_MOVIMIENTO.CHAT);
  assert.equal(deLaAnulada(anulada({}), fila("MCP")), ORIGEN_DEL_MOVIMIENTO.CHAT);
  // La fila sin origen es la pantalla O el POS: no se sabe cuál.
  assert.equal(deLaAnulada(anulada({}), fila(null)), null);
});
