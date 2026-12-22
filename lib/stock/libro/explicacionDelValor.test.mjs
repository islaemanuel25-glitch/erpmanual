// CANDADO: ¿POR QUÉ CAMBIÓ EL VALOR DEL STOCK?
//
//   node --import ./scripts/alias-loader.mjs --test lib/stock/libro/explicacionDelValor.test.mjs
//
// El movimiento físico partido por el ORIGEN REAL de cada movimiento del Libro
// de Stock, y la identidad que tiene que cerrar al centavo:
//
//   Σ categorías = movimiento físico
//
// Los datos tienen la forma de las consultas: versiones de costo como las de
// `COLUMNAS_BASE`/`COLUMNAS_UBICACION`, cierres como `sqlCierresPorDia` y grupos
// como `sqlEfectosPorOrigen` (delta en milésimas, con signo). Contra PostgreSQL
// y con escrituras reales, en `scripts/pruebas-db/valorDelStock.mjs`, sección J.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Prisma } from "@prisma/client";

import { ORIGEN_STOCK, ORIGEN_ACTIVACION, SIN_ORIGEN } from "./libroStock.js";
import {
  CATEGORIA,
  CATEGORIA_DEL_ORIGEN,
  DIRECCION,
  categoriaDelOrigen,
  explicacionDelMovimientoFisico,
  origenesDeLaCategoria,
  repartirMovimientoFisico,
  repartirParteEntreMovimientos,
} from "./explicacionDelValor.js";
import { cantidadesDeLaCadena, costoCongeladoPorDia, totalesDelValor, valorizarCadena } from "./valorDelStock.js";
import { explicacionApi } from "./stockDiarioApi.js";
import * as servidor from "./valorDelStockServer.js";

let version = 0;
const vBase = (dia, precioCosto, x = {}) => ({ version: String(++version), productoBaseId: 3, tipo: "CAMBIO", dia, precioCosto: String(precioCosto), unidadMedida: "unidad", factorPack: null, pesoReferenciaKg: null, pesoEsFijo: false, modoCompraProveedor: "BULTO", modoVentaDeposito: "PESO", esCombo: false, ...x });
const vUbic = (dia, x = {}) => ({ version: String(++version), productoLocalId: 7, productoBaseId: 3, tipo: "PUNTO_CERO", dia, precioCosto: null, esDeposito: false, ...x });
const cierre = (dia, q, tipo = "CAMBIO") => ({ productoLocalId: 7, dia, tipo, cantidadPosterior: String(q) });
/** Un grupo de `sqlEfectosPorOrigen`: delta en unidades → milésimas, dirección por el signo. */
const g = (origen, delta, movimientos = 1) => ({ origen, direccion: delta > 0 ? DIRECCION.ENTRADA : DIRECCION.SALIDA, delta: Math.round(delta * 1000), movimientos });

/** Una cadena valorizada con sus movimientos por origen, por el camino real. */
function cadena({ dias, abre, cierres = [], efectos = {}, bases, ubicaciones = [vUbic("2026-09-01")] }) {
  const { cantidadAlAbrir, cierres: mapa } = cantidadesDeLaCadena({ alAbrir: abre === null ? null : { tipo: "CAMBIO", cantidadPosterior: String(abre) }, cierres });
  const costoDelDia = costoCongeladoPorDia({ ubicaciones, basesPorId: new Map([[3, bases]]) });
  return valorizarCadena({ dias, cantidadAlAbrir, cierres: mapa, costoDelDia, efectosPorDia: new Map(Object.entries(efectos)) });
}
const pesos = (c) => (c === null ? null : c / 100);
const explicar = (cadenas, dias) => totalesDelValor(cadenas.map((v, i) => ({ productoLocalId: i + 1, valor: v })), dias, { conExplicacion: true });
const categoria = (t, c) => t.explicacion.categorias.find((x) => x.categoria === c);
const D1 = "2026-10-05";
const D2 = "2026-10-06";

// ── LA TABLA ─────────────────────────────────────────────────────────────

test("cada origen del libro tiene categoría: uno nuevo sin clasificar acá pone este candado en rojo", () => {
  const todos = [...Object.values(ORIGEN_STOCK), ORIGEN_ACTIVACION, SIN_ORIGEN];
  assert.deepEqual(todos.filter((o) => !(o in CATEGORIA_DEL_ORIGEN)), []);
  assert.equal(categoriaDelOrigen(ORIGEN_STOCK.COMPRA_PROVEEDOR), CATEGORIA.COMPRAS);
  assert.equal(categoriaDelOrigen(SIN_ORIGEN), CATEGORIA.SIN_CLASIFICAR, "SIN_ORIGEN no se reclasifica");
  assert.equal(categoriaDelOrigen("UN_ORIGEN_NUEVO"), CATEGORIA.OTROS, "un origen sin etiqueta tiene origen: no es 'sin clasificar'");
  assert.deepEqual(origenesDeLaCategoria(CATEGORIA.TRANSFERENCIAS).sort(), ["TRANSFERENCIA_CANCELACION", "TRANSFERENCIA_ENVIO", "TRANSFERENCIA_RECEPCION"]);
});

// ── 1-7 · UN ORIGEN A LA VEZ ─────────────────────────────────────────────

test("1. compra: +24 u a $50 → Compras +$1.200", () => {
  const v = cadena({ dias: [D1], abre: 96, cierres: [cierre(D1, 120)], efectos: { [D1]: [g("COMPRA_PROVEEDOR", 24)] }, bases: [vBase("2026-09-01", "50.00")] });
  const t = explicar([v], [D1]);
  assert.equal(pesos(categoria(t, CATEGORIA.COMPRAS).neto), 1200);
  assert.equal(t.explicacion.cuadra, true);
});

test("2. venta: −3 u a $50 → Ventas −$150", () => {
  const t = explicar([cadena({ dias: [D1], abre: 18, cierres: [cierre(D1, 15)], efectos: { [D1]: [g("VENTA", -3)] }, bases: [vBase("2026-09-01", "50.00")] })], [D1]);
  assert.equal(pesos(categoria(t, CATEGORIA.VENTAS).neto), -150);
  assert.equal(pesos(categoria(t, CATEGORIA.VENTAS).salidas), -150);
});

test("3-4. transferencia enviada y recibida", () => {
  const env = cadena({ dias: [D1], abre: 60, cierres: [cierre(D1, 48)], efectos: { [D1]: [g("TRANSFERENCIA_ENVIO", -12)] }, bases: [vBase("2026-09-01", "100.00")] });
  const rec = cadena({ dias: [D1], abre: 0, cierres: [cierre(D1, 12)], efectos: { [D1]: [g("TRANSFERENCIA_RECEPCION", 12)] }, bases: [vBase("2026-09-01", "100.00")] });
  const t = explicar([env, rec], [D1]);
  const tr = categoria(t, CATEGORIA.TRANSFERENCIAS);
  assert.deepEqual([pesos(tr.entradas), pesos(tr.salidas), pesos(tr.neto)], [1200, -1200, 0]);
  assert.deepEqual([tr.movimientosDeEntrada, tr.movimientosDeSalida], [1, 1]);
});

test("5-6. ajuste positivo y negativo: la dirección sale del delta, no del origen", () => {
  const v = cadena({ dias: [D1], abre: 3, cierres: [cierre(D1, 4)], efectos: { [D1]: [g("AJUSTE_MANUAL", 2), g("AJUSTE_MANUAL", -1)] }, bases: [vBase("2026-09-01", "10000.00")] });
  const a = categoria(explicar([v], [D1]), CATEGORIA.AJUSTES);
  assert.deepEqual([pesos(a.entradas), pesos(a.salidas), pesos(a.neto)], [20000, -10000, 10000]);
});

test("7. SIN_ORIGEN: se muestra como 'Sin clasificar' con su cantidad y su efecto; no desaparece", () => {
  const t = explicar([cadena({ dias: [D1], abre: 120, cierres: [cierre(D1, 96)], efectos: { [D1]: [g(SIN_ORIGEN, -24)] }, bases: [vBase("2026-09-01", "100.00")] })], [D1]);
  assert.deepEqual([t.explicacion.sinClasificar.movimientos, pesos(t.explicacion.sinClasificar.efecto)], [1, -2400]);
  assert.equal(pesos(categoria(t, CATEGORIA.SIN_CLASIFICAR).neto), -2400);
});

// ── 8-11 · VARIOS ORÍGENES Y PERÍODOS ────────────────────────────────────

test("8. varias categorías el mismo día, con costos que no dividen justo, cierran al centavo", () => {
  // Pack x7 a $1.000: la unidad vale 142,857… Los redondeos no suman solos.
  const pack7 = { unidadMedida: "pack", factorPack: 7 };
  const v = cadena({
    dias: [D1],
    abre: 10,
    cierres: [cierre(D1, 18.001)],
    efectos: { [D1]: [g("COMPRA_PROVEEDOR", 13), g("VENTA", -4, 3), g("AJUSTE_MANUAL", -1), g(SIN_ORIGEN, 0.001)] },
    bases: [vBase("2026-09-01", "1000.00", pack7)],
    ubicaciones: [vUbic("2026-09-01", { esDeposito: true })],
  });
  const t = explicar([v], [D1]);
  const suma = t.explicacion.categorias.reduce((s, c) => s + c.neto, 0);
  assert.equal(suma, t.fisico, "las categorías no suman el movimiento físico");
  assert.equal(t.explicacion.cuadra, true);
  assert.ok(Math.abs(t.explicacion.desvioMaximoDeRedondeo) <= 2, `el redondeo repartido fue ${t.explicacion.desvioMaximoDeRedondeo}`);
});

test("9-11. semana, mes y rango: se suman los movimientos de cada día con el costo de ESE día, no los saldos", () => {
  const dias = Array.from({ length: 30 }, (_, i) => `2026-10-${String(i + 1).padStart(2, "0")}`);
  const cierres = [];
  const efectos = {};
  let q = 100;
  for (const [i, d] of dias.entries()) {
    const venta = -(i % 4) - 1;
    const compra = i % 7 === 0 ? 20 : 0;
    q += venta + compra;
    cierres.push(cierre(d, q));
    efectos[d] = [g("VENTA", venta, 2), ...(compra ? [g("COMPRA_PROVEEDOR", compra)] : [])];
  }
  const bases = [vBase("2026-09-01", "33.33"), vBase("2026-10-10", "41.17")];
  for (const n of [7, 30, 12]) {
    const t = explicar([cadena({ dias: dias.slice(0, n), abre: 100, cierres, efectos, bases })], dias.slice(0, n));
    assert.equal(t.explicacion.cuadra, true, `${n} días`);
    assert.equal(t.cuadra, true);
    assert.equal(categoria(t, CATEGORIA.VENTAS).movimientosDeSalida, n * 2);
  }
});

// ── 12-15 · LO QUE NO ES MOVIMIENTO FÍSICO ───────────────────────────────

test("12-13. CONTRAPRUEBA: un cambio de costo (intradía o entre días) es revalorización, nunca una compra o una venta", () => {
  // Ningún movimiento: el costo sube de $100 a $120 el 05 a la tarde.
  const v = cadena({ dias: [D1, D2], abre: 20, bases: [vBase("2026-09-01", "100.00"), vBase(D1, "120.00")] });
  const t = explicar([v], [D1, D2]);
  assert.equal(pesos(t.revalorizacion), 400);
  assert.equal(t.fisico, 0);
  assert.ok(t.explicacion.categorias.every((c) => c.neto === 0 && c.movimientos === 0), "la revalorización se coló como un origen");
});

test("14. la reexpresión por escala tampoco es un origen: queda en su componente", () => {
  const pack = (f) => ({ unidadMedida: "pack", factorPack: f });
  const v = cadena({ dias: [D1, D2], abre: 36, bases: [vBase("2026-09-01", "600.00", pack(6)), vBase(D1, "600.00", pack(12))], ubicaciones: [vUbic("2026-09-01", { esDeposito: true })] });
  const t = explicar([v], [D1, D2]);
  assert.equal(pesos(t.reexpresion), -1800);
  assert.equal(t.explicacion.total, 0);
});

test("15. el producto nacido en el día: su ALTA se explica con su origen y su costo de alta", () => {
  const alta = vUbic(D1, { tipo: "ALTA" });
  const bases = [vBase(D1, "500.00", { tipo: "ALTA" })];
  bases[0].version = String(Number(alta.version) - 1);
  const v = cadena({ dias: [D1], abre: null, cierres: [cierre(D1, 10, "ALTA")], efectos: { [D1]: [g("ALTA_PRODUCTO_DESDE_STOCK", 10)] }, bases, ubicaciones: [alta] });
  const t = explicar([v], [D1]);
  assert.equal(pesos(categoria(t, CATEGORIA.ALTAS_Y_BAJAS).neto), 5000);
  assert.equal(t.explicacion.cuadra, true);
});

// ── 16-17 · NEGATIVO Y TRÁNSITO ──────────────────────────────────────────

test("16. stock negativo: una venta que lo lleva abajo de cero se explica igual, con su signo", () => {
  const v = cadena({ dias: [D1], abre: 2, cierres: [cierre(D1, -3)], efectos: { [D1]: [g("VENTA", -5)] }, bases: [vBase("2026-09-01", "10.00")] });
  const t = explicar([v], [D1]);
  assert.equal(v.stockNegativo, true);
  assert.equal(pesos(categoria(t, CATEGORIA.VENTAS).neto), -50);
});

// Una fila de la lectura única del período (`sqlMovimientosDeCategoria` con
// `todos`): la forma que devuelve la base, cantidades en texto.
const filaLibro = (id, pl, dia, tipo, origen, ant, post, extra = {}) => ({
  id, productoLocalId: pl, productoBaseId: 3, tipo, origen, origenRef: null,
  cantidadAnterior: ant, cantidadPosterior: post, instante: `${dia}T12:00:00.000Z`, dia, total: null, ...extra,
});

test("17. tránsito separado: los movimientos con delta físico cero (los que solo cambian enTransito) no son efectos", () => {
  // Un envío que solo movió el tránsito (5 → 5 disponible) y un ESTADO_INICIAL:
  // ninguno es un efecto ni un movimiento valorizable; los dos sí cierran el día.
  const libro = [
    filaLibro(1, 7, D1, "ESTADO_INICIAL", "SIN_ORIGEN", null, "5.000"),
    filaLibro(2, 7, D1, "CAMBIO", "TRANSFERENCIA_ENVIO", "5.000", "5.000", { enTransitoAnterior: "0.000", enTransitoPosterior: "2.000" }),
  ];
  const r = servidor.delLibroDelPeriodo(libro);
  assert.equal(r.efectos.has(7), false, "el tránsito entró en el stock disponible");
  assert.deepEqual(r.movidos, []);
  assert.deepEqual(r.conMovimiento, [7], "la cadena se movió igual: entra en el período");
  assert.equal(r.cierresPorCadena.get(7).length, 1);
  // Y la lectura no trae el tránsito: el delta es solo de cantidad.
  assert.doesNotMatch(servidor.sqlMovimientosDeCategoria({ localId: 1, desde: D1, hasta: D2, todos: true }).sql, /enTransito/);
});

test("17·bis. del libro del período: el cierre del día es el de id mayor, y los grupos suman como el GROUP BY", () => {
  // Las filas llegan por (día, instante, id): la de id 9 es anterior en el
  // tiempo a la de id 5 y aun así cierra el día, como el DISTINCT ON por id.
  const libro = [
    filaLibro(9, 7, D1, "CAMBIO", "VENTA", "10.000", "9.000", { instante: `${D1}T10:00:00.000Z` }),
    filaLibro(5, 7, D1, "CAMBIO", "VENTA", "9.000", "8.500", { instante: `${D1}T11:00:00.000Z` }),
    filaLibro(6, 7, D1, "CAMBIO", "COMPRA_PROVEEDOR", "8.500", "12.000", { instante: `${D1}T12:00:00.000Z` }),
    filaLibro(11, 7, D2, "BAJA", "AJUSTE", "12.000", null),
  ];
  const r = servidor.delLibroDelPeriodo(libro);
  assert.deepEqual(r.cierresPorCadena.get(7), [
    { productoLocalId: 7, dia: D1, tipo: "CAMBIO", cantidadPosterior: "9.000" },
    { productoLocalId: 7, dia: D2, tipo: "BAJA", cantidadPosterior: null },
  ]);
  assert.deepEqual(r.efectos.get(7).get(D1), [
    { origen: "COMPRA_PROVEEDOR", direccion: DIRECCION.ENTRADA, delta: 3500, movimientos: 1 },
    { origen: "VENTA", direccion: DIRECCION.SALIDA, delta: -1500, movimientos: 2 },
  ]);
  assert.deepEqual(r.efectos.get(7).get(D2), [{ origen: "AJUSTE", direccion: DIRECCION.SALIDA, delta: -12000, movimientos: 1 }], "una BAJA vale su anterior entero");
  assert.deepEqual(r.movidos.map((f) => f.id), [9, 5, 6, 11], "los movimientos, en el orden de la lectura");
});

// ── 18 · RECONCILIACIÓN Y SUS CONTRAPRUEBAS ──────────────────────────────

test("18. las dos identidades del período cierran al centavo", () => {
  const dias = [D1, D2];
  const a = cadena({ dias, abre: 7, cierres: [cierre(D1, 5), cierre(D2, 11)], efectos: { [D1]: [g("VENTA", -2)], [D2]: [g("COMPRA_PROVEEDOR", 6)] }, bases: [vBase("2026-09-01", "333.33"), vBase(D1, "341.07")] });
  const b = cadena({ dias, abre: 3.5, cierres: [cierre(D2, 1.25)], efectos: { [D2]: [g("TRANSFERENCIA_ENVIO", -2.25)] }, bases: [vBase("2026-09-01", "1234.56", { unidadMedida: "kg" })] });
  const t = explicar([a, b], dias);
  assert.equal(t.variacion, t.fisico + t.revalorizacion + t.reexpresion);
  assert.equal(t.explicacion.categorias.reduce((s, c) => s + c.neto, 0), t.fisico);
  assert.equal(explicacionApi(t.explicacion).total, t.fisico / 100);
});

test("CONTRAPRUEBA: si se saca una categoría de la suma, la reconciliación queda en rojo", () => {
  const v = cadena({ dias: [D1], abre: 10, cierres: [cierre(D1, 18)], efectos: { [D1]: [g("COMPRA_PROVEEDOR", 13), g("VENTA", -5)] }, bases: [vBase("2026-09-01", "100.00")] });
  const porOrigen = v.porOrigen;
  const sinVentas = new Map([...porOrigen].filter(([k]) => !k.startsWith("VENTA|")));
  const e = explicacionDelMovimientoFisico([sinVentas], v.fisico);
  assert.equal(e.cuadra, false, "la identidad no mira todas las categorías");
  assert.equal(explicacionDelMovimientoFisico([porOrigen], v.fisico).cuadra, true);
});

test("una cadena que no es continua (deltas que no suman cierre − apertura) se DELATA en el desvío, no se esconde", () => {
  const v = cadena({ dias: [D1], abre: 10, cierres: [cierre(D1, 18)], efectos: { [D1]: [g("COMPRA_PROVEEDOR", 9)] }, bases: [vBase("2026-09-01", "100.00")] });
  assert.equal(v.desvioMaximo, -10000, "le sobra una unidad de $100 a la explicación");
  assert.equal(explicar([v], [D1]).explicacion.cuadra, true, "la suma sigue cerrando: el desvío se informa aparte");
});

test("el reparto del redondeo: la suma de las partes es SIEMPRE el objetivo, y va al grupo más grande", () => {
  const r = repartirMovimientoFisico([g("VENTA", -1), g("VENTA", -1), g("COMPRA_PROVEEDOR", 3)], 1000 / 3, 33333);
  assert.equal(r.partes.reduce((s, p) => s + p.centavos, 0), 33333);
  const vacio = repartirMovimientoFisico([], 100, 500);
  assert.deepEqual([vacio.partes[0].origen, vacio.partes[0].centavos], [SIN_ORIGEN, 500], "un cambio sin movimiento no se inventa un origen");
});

// ── 19 · EL DETALLE DE UNA CATEGORÍA SUMA SU TOTAL, AL CENTAVO ────────────

/** Movimientos reales de una parte: id y delta en unidades → milésimas. */
const movs = (...pares) => pares.map(([id, u]) => ({ id, delta: Math.round(u * 1000) }));
const sumaDe = (m) => [...m.values()].reduce((s, c) => s + c, 0);

test("19. el detalle de una parte suma el importe de la parte, al centavo, aunque cada movimiento redondee distinto", () => {
  // Pack x7 a $1.000: la unidad vale $142,857…; tres ventas de 1 u redondeadas
  // una por una dan −$428,58, y la parte vale −$428,57.
  const v = cadena({
    dias: [D1],
    abre: 10,
    cierres: [cierre(D1, 20)],
    efectos: { [D1]: [g("COMPRA_PROVEEDOR", 13, 2), g("VENTA", -3, 3)] },
    bases: [vBase("2026-09-01", "1000.00", { unidadMedida: "pack", factorPack: 7 })],
    ubicaciones: [vUbic("2026-09-01", { esDeposito: true })],
  });
  const t = explicar([v], [D1]);
  const { costo, partes } = v.partesPorDia.get(D1);
  const parte = (o) => partes.find((p) => p.origen === o);
  const detalle = {
    VENTA: movs([11, -1], [12, -1], [13, -1]),
    COMPRA_PROVEEDOR: movs([21, 6.5], [22, 6.5]),
  };

  // El caso produce residuo: redondear cada fila por su cuenta NO da la parte.
  const sinReparto = detalle.VENTA.reduce((s, m) => s + Math.round((m.delta * costo) / 10), 0);
  assert.notEqual(sinReparto, parte("VENTA").centavos, "el caso no produce residuo de centavos: no prueba nada");

  let todas = 0;
  for (const [origen, lista] of Object.entries(detalle)) {
    const r = repartirParteEntreMovimientos(lista, costo, parte(origen).centavos);
    assert.equal(sumaDe(r), parte(origen).centavos, `Σ filas de ${origen} ≠ su parte`);
    for (const m of lista) assert.ok(Math.abs(r.get(m.id) - (m.delta * costo) / 10) < 1.5, "un movimiento se llevó más de un centavo de ajuste");
    todas += sumaDe(r);
  }
  assert.equal(sumaDe(repartirParteEntreMovimientos(detalle.VENTA, costo, parte("VENTA").centavos)), categoria(t, CATEGORIA.VENTAS).neto, "Σ filas ≠ total de la categoría");
  assert.equal(todas, t.fisico, "Σ categorías del detalle ≠ movimiento físico");
});

test("19. el valor de un movimiento no depende de la página ni del orden en que se piden", () => {
  const costo = 1000 / 7;
  const lista = movs([5, -1], [3, -1], [9, -1], [4, -2]);
  // Redondeadas de a una suman −$714,29; la parte vale −$714,28 (el residuo del
  // día la pudo mover un centavo). Sobra un centavo que alguien tiene que llevar.
  const total = -71428;
  const a = repartirParteEntreMovimientos(lista, costo, total);
  assert.equal(sumaDe(a), total);
  for (const orden of [[...lista].reverse(), [lista[2], lista[0], lista[3], lista[1]]]) {
    assert.deepEqual([...repartirParteEntreMovimientos(orden, costo, total)].sort((x, y) => x[0] - y[0]), [...a].sort((x, y) => x[0] - y[0]));
  }
  // Una página con solo el id 9 no lo cambia: su valor sale de la parte entera.
  // A igual distancia (3, 5 y 9 valen lo mismo), el centavo va al id menor.
  assert.deepEqual([a.get(3), a.get(5), a.get(9), a.get(4)], [-14285, -14286, -14286, -28571]);
  assert.equal(sumaDe(repartirParteEntreMovimientos([], costo, 0)), 0);
});

// ── RENDIMIENTO ──────────────────────────────────────────────────────────

test("la explicación sale de UNA lectura del período: el resumen sigue sin consultar por producto ni por día", () => {
  // AUD-51: los cierres y los efectos salen de la misma lectura del período,
  // que se hace una sola vez por pedido y abarca la ubicación entera.
  const fuente = readFileSync("lib/stock/libro/valorDelStockServer.js", "utf8").replace(/\/\/[^\n]*/g, "");
  const motor = fuente.slice(fuente.indexOf("export async function valorDelPeriodo"), fuente.indexOf("export const LIBRO_DEL_PERIODO"));
  assert.equal((motor.match(/sqlMovimientosDeCategoria\(\{ localId: l,/g) || []).length, 1, "el período se lee una sola vez por pedido");
  assert.equal((motor.match(/delLibroDelPeriodo\(/g) || []).length, 1);
  const sql = servidor.sqlMovimientosDeCategoria({ localId: 1, desde: D1, hasta: D2, todos: true }).sql;
  assert.doesNotMatch(sql, /"productoLocalId" = /, "la lectura es de la ubicación entera, no de un producto");
  assert.doesNotMatch(sql, /LIMIT/);
  assert.ok(Prisma.sql);
});
