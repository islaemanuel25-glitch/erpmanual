// Candados de la memoria de Reportes de ventas (2026-12-03).
//
// Afirma el vencimiento de `VIGENCIA_MEMORIA_MS` justo en el borde, que la
// memoria es de sus filtros (la página incluida), que la venta visitada no
// depende de la página, y que un almacenamiento roto o un dato que no se
// entiende NUNCA rompe: se comporta como si no hubiera memoria.
//
//   node --import ./scripts/alias-loader.mjs --test lib/reportes-ventas/memoriaDelReporte.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  VIGENCIA_MEMORIA_MS,
  CLAVE_MEMORIA,
  guardarMemoria,
  leerMemoria,
  olvidarMemoria,
  guardarVisitada,
  leerVisitada,
  marcarVentaModificada,
  leerVentaModificada,
  olvidarVentaModificada,
} from "./memoriaDelReporte.js";

function almacen() {
  const datos = new Map();
  return {
    getItem: (k) => (datos.has(k) ? datos.get(k) : null),
    setItem: (k, v) => datos.set(k, String(v)),
    removeItem: (k) => datos.delete(k),
    datos,
  };
}
const roto = { getItem() { throw new Error("bloqueado"); }, setItem() { throw new Error("cuota"); }, removeItem() { throw new Error("bloqueado"); } };

const FILTROS = { fechaDesde: "2026-11-30", fechaHasta: "2026-12-06", localId: 2, formaPago: "", formaLista: "efectivo", pagina: 3 };
const DATOS = { reporte: { ok: true }, listado: [{ id: 1 }] };

test("son cinco minutos, con nombre", () => {
  assert.equal(VIGENCIA_MEMORIA_MS, 5 * 60 * 1000);
});

test("vale hasta un milisegundo antes de los cinco minutos, y no después", () => {
  const s = almacen();
  guardarMemoria({ filtros: FILTROS, datos: DATOS, ahora: 1_000_000 }, s);
  assert.deepEqual(leerMemoria(FILTROS, { ahora: 1_000_000 }, s), DATOS);
  assert.deepEqual(leerMemoria(FILTROS, { ahora: 1_000_000 + VIGENCIA_MEMORIA_MS - 1 }, s), DATOS);
  assert.equal(leerMemoria(FILTROS, { ahora: 1_000_000 + VIGENCIA_MEMORIA_MS }, s), null);
  // Un reloj que va para atrás no la hace eterna.
  assert.equal(leerMemoria(FILTROS, { ahora: 999_999 }, s), null);
});

test("es de sus filtros: otro período, local, forma de pago, chip o página no la usan", () => {
  const s = almacen();
  guardarMemoria({ filtros: FILTROS, datos: DATOS, ahora: 0 }, s);
  for (const [k, v] of [["fechaDesde", "2026-12-01"], ["fechaHasta", "2026-12-07"], ["localId", 3], ["formaPago", "debito"], ["formaLista", null], ["pagina", 1]]) {
    assert.equal(leerMemoria({ ...FILTROS, [k]: v }, { ahora: 1 }, s), null, `${k} distinto la usó`);
  }
  // Lo que la URL no trae y lo que la pantalla tiene vacío es lo mismo.
  guardarMemoria({ filtros: { ...FILTROS, formaPago: null, localId: null }, datos: DATOS, ahora: 0 }, s);
  assert.deepEqual(leerMemoria({ ...FILTROS, formaPago: undefined, localId: undefined }, { ahora: 1 }, s), DATOS);
  // El local de la URL llega como número; guardado como texto da igual.
  guardarMemoria({ filtros: { ...FILTROS, localId: "2" }, datos: DATOS, ahora: 0 }, s);
  assert.deepEqual(leerMemoria(FILTROS, { ahora: 1 }, s), DATOS);
});

test("leer no la borra (React llama dos veces a los inicializadores); olvidar sí", () => {
  const s = almacen();
  guardarMemoria({ filtros: FILTROS, datos: DATOS, ahora: 0 }, s);
  leerMemoria(FILTROS, { ahora: 1 }, s);
  assert.deepEqual(leerMemoria(FILTROS, { ahora: 1 }, s), DATOS);
  olvidarMemoria(s);
  assert.equal(leerMemoria(FILTROS, { ahora: 1 }, s), null);
});

test("la venta visitada no depende de la página, sí del resto de los filtros", () => {
  const s = almacen();
  guardarVisitada({ ventaId: 42, filtros: FILTROS }, s);
  assert.equal(leerVisitada({ ...FILTROS, pagina: 1 }, s), 42);
  assert.equal(leerVisitada({ ...FILTROS, formaLista: null }, s), null);
  assert.equal(leerVisitada({ ...FILTROS, fechaDesde: "2026-11-23" }, s), null);
});

test("la venta modificada se lee y se olvida", () => {
  const s = almacen();
  assert.equal(leerVentaModificada(s), null);
  marcarVentaModificada("17", s);
  assert.equal(leerVentaModificada(s), "17");
  olvidarVentaModificada(s);
  assert.equal(leerVentaModificada(s), null);
});

test("un almacenamiento roto o un dato que no se entiende no rompen: es como no tener memoria", () => {
  assert.doesNotThrow(() => guardarMemoria({ filtros: FILTROS, datos: DATOS }, roto));
  assert.equal(leerMemoria(FILTROS, {}, roto), null);
  assert.doesNotThrow(() => olvidarMemoria(roto));
  assert.equal(leerVisitada(FILTROS, roto), null);
  assert.equal(leerVentaModificada(roto), null);
  const s = almacen();
  for (const basura of ["{no es json", "null", "42", JSON.stringify({ filtros: FILTROS, guardadoEn: "ayer", datos: DATOS }), JSON.stringify({ filtros: FILTROS, guardadoEn: 0 })]) {
    s.setItem(CLAVE_MEMORIA, basura);
    assert.equal(leerMemoria(FILTROS, { ahora: 1 }, s), null, `entendió ${basura}`);
  }
});
