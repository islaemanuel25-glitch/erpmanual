// Candados de la anulación de una recepción ya confirmada (2026-12-07).
//
// Lo que defienden, en las piezas puras:
//  · a qué vuelve cada costo y cada precio (`restauracionDeUnaTransaccion`):
//    al antes de la recepción, en la ficha y en cada ubicación, y la ubicación
//    que heredaba vuelve a heredar (NULL); un cambio posterior de otra
//    transacción la frena; sin el costo de antes en la ficha no se inventa;
//  · el orden de los rechazos (`bloqueoDeLaAnulacion`): lo que no es una
//    recepción confirmada se dice antes que los pagos;
//  · lo que salió del stock sale del libro (`ingresosDelLibro`), fila por fila;
//  · que la huella cambie con el stock, los pagos y los costos.
//
// LAS FILAS SON DE VERDAD. Las versiones son las que dejó en `erpazul_al` una
// recepción confirmada por `recibir/[id]` en `scripts/pruebas-db/anularRecepcion.mjs`
// (sección A, producto YERBA): la ficha a 1.000 / 2.000 con margen 100, el
// depósito y el local A con costo propio, el local B heredando (ALTA con
// costo NULL), y la recepción a 1.150 / 2.300 en la transacción 1098407. Los
// números de versión y de transacción son los que dio la base; los SELECT son
// los de `historialDePrecios.js`. Lo que corre contra la base completa —el
// cierre, la anulación, la Bitácora— está en esa prueba.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  MOTIVO_NO_ANULAR_RECEPCION,
  bloqueoDeLaAnulacion,
  huellaDeLaAnulacionDeRecepcion,
  ingresosDelLibro,
  motivoDeLaAnulacion,
} from "./anularRecepcion.js";
import { MOTIVO_SALTEO, restauracionDeUnaTransaccion } from "../precios/historialDePrecios.js";

const T_RECEPCION = 1098407n;
const instante = new Date("2026-12-07T03:40:00Z");
const base = (version, tipo, precioCosto, txid, origen = "SIN_ORIGEN", camposCambiados = tipo === "CAMBIO" ? ["precio_costo"] : []) => ({
  version: BigInt(version), productoBaseId: 18936, tipo, precioCosto, camposCambiados, usuarioId: null, origen, operacion: null, instante, txid: BigInt(txid),
});
const ubic = (version, productoLocalId, localId, tipo, precioCosto, txid, origen = "SIN_ORIGEN") => ({
  ...base(version, tipo, precioCosto, txid, origen), productoLocalId, localId,
});
const venta = (version, productoLocalId, localId, precioAntes, precioDespues, margenAntes, margenDespues, txid, origen = "SIN_ORIGEN") => ({
  version: BigInt(version), productoBaseId: 18936, productoLocalId, localId, precioAntes, precioDespues, margenAntes, margenDespues, usuarioId: null, origen, operacion: null, instante, txid: BigInt(txid),
});

/** Las versiones del producto hasta la recepción, tal cual la base. */
const versionesDeLaRecepcion = () => ({
  costoBase: [base(91737, "ALTA", "1000.00", 1098389), base(91751, "CAMBIO", "1150.00", T_RECEPCION, "COMPRA_PROVEEDOR")],
  costoUbicacion: [
    ubic(91739, 23025, 6567, "ALTA", "1000.00", 1098390),
    ubic(91741, 23026, 6568, "ALTA", "1000.00", 1098392),
    ubic(91743, 23027, 6569, "ALTA", null, 1098394),
    ubic(91753, 23025, 6567, "CAMBIO", "1150.00", T_RECEPCION, "COMPRA_PROVEEDOR"),
    ubic(91755, 23026, 6568, "CAMBIO", "1150.00", T_RECEPCION, "COMPRA_PROVEEDOR"),
    ubic(91757, 23027, 6569, "CAMBIO", "1150.00", T_RECEPCION, "COMPRA_PROVEEDOR"),
  ],
  venta: [
    venta(91738, null, null, null, "2000.00", null, "100.00", 1098389),
    venta(91740, 23025, 6567, null, "2000.00", null, null, 1098390),
    venta(91742, 23026, 6568, null, "2000.00", null, null, 1098392),
    venta(91752, null, null, "2000.00", "2300.00", "100.00", "100.00", T_RECEPCION, "COMPRA_PROVEEDOR"),
    venta(91754, 23025, 6567, "2000.00", "2300.00", null, null, T_RECEPCION, "COMPRA_PROVEEDOR"),
    venta(91756, 23026, 6568, "2000.00", "2300.00", null, null, T_RECEPCION, "COMPRA_PROVEEDOR"),
    venta(91758, 23027, 6569, null, "2300.00", null, null, T_RECEPCION, "COMPRA_PROVEEDOR"),
  ],
});

test("vuelve al costo y la venta de antes, en la ficha y en cada ubicación; la que heredaba vuelve a NULL", () => {
  assert.deepEqual(restauracionDeUnaTransaccion({ txid: T_RECEPCION, ...versionesDeLaRecepcion() }), {
    vuelve: true,
    // El margen de la ficha no cambió (100 → 100): no se escribe.
    base: { precio_costo: 1000, precio_venta: 2000 },
    // `estado`: lo que cada campo tenía antes —el margen de las tres
    // ubicaciones heredaba (margenAntes NULL) aunque no se escriba—.
    ubicaciones: [
      { productoLocalId: 23025, localId: 6567, data: { precio_costo: 1000, precio_venta: 2000 }, estado: { venta: "PROPIO", margen: "HEREDA_DE_LA_FICHA", costo: "PROPIO" } },
      { productoLocalId: 23026, localId: 6568, data: { precio_costo: 1000, precio_venta: 2000 }, estado: { venta: "PROPIO", margen: "HEREDA_DE_LA_FICHA", costo: "PROPIO" } },
      { productoLocalId: 23027, localId: 6569, data: { precio_costo: null, precio_venta: null }, estado: { venta: "HEREDA_DE_LA_FICHA", margen: "HEREDA_DE_LA_FICHA", costo: "HEREDA_DE_LA_FICHA" } },
    ],
    conservan: [],
  });
});

test("un cambio posterior de OTRA transacción en la FICHA frena el producto, y dice cuál", () => {
  const v = versionesDeLaRecepcion();
  // Lo que deja `cambiar_costo` después (sección C de la prueba de base): otra transacción.
  v.costoBase.push(base(91790, "CAMBIO", "1200.00", 1098500, "EDICION_PRODUCTO"));
  const r = restauracionDeUnaTransaccion({ txid: T_RECEPCION, ...v });
  assert.equal(r.vuelve, false);
  assert.equal(r.motivo, MOTIVO_SALTEO.POSTERIOR);
  assert.equal(r.posterior.version, "91790");
});

test("un local que se puso después su propio precio lo CONSERVA, y el resto del producto vuelve igual", () => {
  // Hasta la auditoría sobre 10530898, un cambio posterior en cualquier
  // ubicación frenaba el producto entero; y el deshacer, que no lo miraba, la
  // pisaba. Ahora es por serie: esa ubicación conserva, las demás vuelven.
  const w = versionesDeLaRecepcion();
  w.venta.push(venta(91791, 23026, 6568, "2300.00", "2500.00", null, null, 1098501, "EDICION_PRODUCTO"));
  const r = restauracionDeUnaTransaccion({ txid: T_RECEPCION, ...w });
  assert.equal(r.vuelve, true);
  assert.deepEqual(r.base, { precio_costo: 1000, precio_venta: 2000 });
  // La 23026 conserva su precio; su costo, que nadie tocó después, vuelve.
  assert.deepEqual(r.ubicaciones.map((u) => [u.productoLocalId, u.data]), [
    [23025, { precio_costo: 1000, precio_venta: 2000 }],
    [23026, { precio_costo: 1000 }],
    [23027, { precio_costo: null, precio_venta: null }],
  ]);
  assert.equal(r.conservan.length, 1);
  assert.deepEqual([r.conservan[0].productoLocalId, r.conservan[0].campo, r.conservan[0].posterior.version], [23026, "venta", "91791"]);
});

test("lo anterior a la recepción no frena, y una transacción que no tocó el producto da null", () => {
  assert.equal(restauracionDeUnaTransaccion({ txid: T_RECEPCION, ...versionesDeLaRecepcion() }).vuelve, true);
  assert.equal(restauracionDeUnaTransaccion({ txid: 1, ...versionesDeLaRecepcion() }), null);
});

test("sin el costo de antes en la ficha no se inventa uno: SIN_HISTORIA", () => {
  const v = { costoBase: [base(91751, "ALTA", "1150.00", T_RECEPCION, "COMPRA_PROVEEDOR")], costoUbicacion: [], venta: [] };
  assert.deepEqual(restauracionDeUnaTransaccion({ txid: T_RECEPCION, ...v }), { vuelve: false, motivo: MOTIVO_SALTEO.SIN_HISTORIA });
});

test("los rechazos, en orden: anulada, no recibida, con pagos, sin libro", () => {
  const M = MOTIVO_NO_ANULAR_RECEPCION;
  const recibido = { estado: "RECIBIDO", recepcionAnuladaEn: null };
  assert.equal(bloqueoDeLaAnulacion({ pedido: recibido }), null);
  assert.equal(bloqueoDeLaAnulacion({ pedido: { estado: "ANULADO", recepcionAnuladaEn: new Date() }, pagosVigentes: 2 }).codigo, M.YA_ANULADA);
  assert.equal(bloqueoDeLaAnulacion({ pedido: { estado: "ENVIADO", recepcionAnuladaEn: null }, pagosVigentes: 2 }).codigo, M.NO_RECIBIDA);
  const conPagos = bloqueoDeLaAnulacion({ pedido: recibido, pagosVigentes: 1, conLibro: false });
  assert.equal(conPagos.codigo, M.TIENE_PAGOS);
  assert.match(conPagos.texto, /tiene pagos: anulá primero el pago \(hay 1 vigente\)/);
  assert.equal(bloqueoDeLaAnulacion({ pedido: recibido, conLibro: false }).codigo, M.SIN_LIBRO);
});

test("el motivo es obligatorio: en blanco no cuenta", () => {
  assert.equal(motivoDeLaAnulacion("   "), null);
  assert.equal(motivoDeLaAnulacion(undefined), null);
  assert.equal(motivoDeLaAnulacion("  se cargó dos veces "), "se cargó dos veces");
});

test("lo que sale es lo que el libro dice que entró, fila por fila", () => {
  // La forma de MovimientoStock: una fila nueva (ALTA) trae cantidadAnterior null.
  const movs = [
    { stockLocalId: 7, localId: 6567, productoLocalId: 23025, cantidadAnterior: "10.000", cantidadPosterior: "12.000" },
    { stockLocalId: 9, localId: 6567, productoLocalId: 23040, cantidadAnterior: null, cantidadPosterior: "6.000" },
    { stockLocalId: 9, localId: 6567, productoLocalId: 23040, cantidadAnterior: "6.000", cantidadPosterior: "6.500" },
    { stockLocalId: 8, localId: 6567, productoLocalId: 23026, cantidadAnterior: "4.000", cantidadPosterior: "4.000" },
  ];
  assert.deepEqual(ingresosDelLibro(movs), [
    { stockLocalId: 7, localId: 6567, productoLocalId: 23025, ingreso: 2 },
    { stockLocalId: 9, localId: 6567, productoLocalId: 23040, ingreso: 6.5 },
  ]);
});

test("cada movimiento sale en la escala de hoy, y lo que deja de ser entero se marca", () => {
  const mov = (stockLocalId, cantidadAnterior, cantidadPosterior, sueltosAlMoverse, sueltosHoy) =>
    ({ stockLocalId, localId: 1, productoLocalId: stockLocalId, cantidadAnterior, cantidadPosterior, sueltosAlMoverse, sueltosHoy });
  const sale = (...movs) => ingresosDelLibro(movs).map((i) => [i.ingreso, i.noEntero === true]);
  assert.deepEqual(sale(mov(1, "10.000", "20.000", null, 20)), [[200, false]]);
  assert.deepEqual(sale(mov(1, "200.000", "400.000", 20, null)), [[10, false]]);
  // Dos movimientos de la misma fila, uno de cada escala: primero se convierte y después se suma.
  assert.deepEqual(sale(mov(1, "0.000", "1.000", null, 20), mov(1, "20.000", "60.000", 20, 20)), [[60, false]]);
  // Dos mitades que juntas dan un entero sí salen.
  assert.deepEqual(sale(mov(1, "0.000", "10.000", 20, null), mov(1, "10.000", "20.000", 20, null)), [[1, false]]);
  assert.deepEqual(sale(mov(1, "5.000", "20.000", 20, null)), [[0.75, true]]);
  // Los kilos ya venían con decimales: no se marcan.
  assert.deepEqual(sale(mov(1, "1.250", "3.750", null, null)), [[2.5, false]]);
});

test("lo que no da entero bloquea y nombra el producto; los otros rechazos van antes", () => {
  const recibido = { estado: "RECIBIDO", recepcionAnuladaEn: null };
  const b = bloqueoDeLaAnulacion({ pedido: recibido, noEnteros: ["Marlboro Box", "Philip Morris"] });
  assert.equal(b.codigo, MOTIVO_NO_ANULAR_RECEPCION.NO_ENTERO);
  assert.match(b.texto, /Marlboro Box, Philip Morris.*no da un número entero/);
  assert.equal(bloqueoDeLaAnulacion({ pedido: recibido, pagosVigentes: 1, noEnteros: ["x"] }).codigo, MOTIVO_NO_ANULAR_RECEPCION.TIENE_PAGOS);
});

test("la huella cambia si cambia el stock, un pago o un costo", () => {
  const plan = {
    pedido: { id: 1, estado: "RECIBIDO", recepcionAnuladaEn: null },
    bloqueo: null,
    stock: [{ stockLocalId: 7, actual: 12, sale: 2 }],
    costos: { items: [{ productoId: 18936, base: { ahora: { costo: 1150 }, vuelveA: { costo: 1000 } }, ubicaciones: [] }], salteados: [] },
    deuda: { cuentaId: 3, total: 2300, pagosVigentes: 0, anulada: false },
    facturas: [{ id: 4, estado: "CARGADO" }],
    divisiones: [],
  };
  const h = JSON.stringify(huellaDeLaAnulacionDeRecepcion(plan));
  const con = (cambio) => JSON.stringify(huellaDeLaAnulacionDeRecepcion({ ...plan, ...cambio }));
  assert.notEqual(con({ stock: [{ stockLocalId: 7, actual: 20, sale: 2 }] }), h);
  assert.notEqual(con({ deuda: { ...plan.deuda, pagosVigentes: 1 } }), h);
  assert.notEqual(con({ costos: { items: [{ ...plan.costos.items[0], base: { ahora: { costo: 1200 }, vuelveA: { costo: 1000 } } }], salteados: [] } }), h);
  assert.equal(con({}), h);
});
