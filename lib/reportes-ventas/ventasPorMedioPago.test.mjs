// Candados de las piezas puras de `ventasPorMedioPago.js`. Lo que vive en la
// base —la consulta, la paridad con Reportes de ventas, que no escribe— lo
// prueba `scripts/pruebas-db/ventasPorMedioPago.mjs` contra Postgres.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  leerParametros,
  leerFranja,
  repartirCentavos,
  tipoRealDelPago,
  TIPO_NO_REGISTRADO,
  LIMITE_POR_DEFECTO,
} from "./ventasPorMedioPago.js";
import { whereVentaComercial } from "../ventas/filtroVentaComercial.js";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const sinComentarios = (rel) =>
  fs.readFileSync(path.join(RAIZ, rel), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1").replace(/--[^\n]*/g, "");
const FUENTE = "lib/reportes-ventas/ventasPorMedioPago.js";

const base = { fechaDesde: "2026-10-12", fechaHasta: "2026-12-12" };

test("los valores por defecto: semana de lunes, top 20 por cantidad, día entero", () => {
  const r = leerParametros(base);
  assert.equal(r.ok, true);
  assert.deepEqual(
    [r.parametros.agrupacion, r.parametros.inicioSemana, r.parametros.orden, r.parametros.limite, r.parametros.pagina, r.parametros.franjas],
    ["semana", 1, "cantidad", LIMITE_POR_DEFECTO, 1, []]
  );
});

test("16:00–00:00 es hasta el fin del día, y 24:00 también", () => {
  assert.deepEqual(leerFranja("16:00-00:00").franja, { desde: 960, hasta: 1440, cruza: false });
  assert.deepEqual(leerFranja({ desde: "16:00", hasta: "24:00" }).franja, { desde: 960, hasta: 1440, cruza: false });
  assert.deepEqual(leerFranja("00:00-08:00").franja, { desde: 0, hasta: 480, cruza: false });
});

test("una franja con el hasta antes del desde cruza la medianoche", () => {
  assert.deepEqual(leerFranja("22:00-02:00").franja, { desde: 1320, hasta: 120, cruza: true });
});

test("las tres franjas del informe se aceptan juntas: 00–08, 08–16, 16–24", () => {
  const r = leerParametros({ ...base, franjas: "00:00-08:00,08:00-16:00,16:00-24:00" });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.parametros.franjas.length, 3);
});

test("franjas que se pisan se rechazan, también cuando una cruza la medianoche", () => {
  assert.equal(leerParametros({ ...base, franjas: "08:00-16:00,15:00-18:00" }).ok, false);
  assert.equal(leerParametros({ ...base, franjas: "22:00-02:00,01:00-03:00" }).ok, false);
  assert.equal(leerParametros({ ...base, franjas: "22:00-02:00,02:00-08:00" }).ok, true);
  assert.equal(leerParametros({ ...base, franjas: "10:00-10:00" }).ok, false);
});

test("inicioSemana, días y medios se leen sin tildes ni mayúsculas, y lo desconocido se rechaza", () => {
  const r = leerParametros({ ...base, inicioSemana: "Domingo", diasSemana: "sábado,miércoles", mediosPago: "MercadoPago,efectivo" });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual([r.parametros.inicioSemana, r.parametros.diasSemana, r.parametros.mediosPago], [7, [6, 3], ["MERCADOPAGO", "EFECTIVO"]]);
  assert.equal(leerParametros({ ...base, mediosPago: "qr" }).ok, false, "no se inventa un medio QR");
  assert.equal(leerParametros({ ...base, diasSemana: "feriado" }).ok, false);
});

test("las fechas: formato, orden y tope", () => {
  assert.equal(leerParametros({ fechaDesde: "2026-12-12", fechaHasta: "2026-10-12" }).ok, false);
  assert.equal(leerParametros({ fechaDesde: "2026-02-30", fechaHasta: "2026-03-01" }).ok, false);
  assert.equal(leerParametros({ fechaDesde: "2024-01-01", fechaHasta: "2026-01-01" }).ok, false);
});

test("repartir centavos: la suma de las partes es exactamente el total redondeado", () => {
  assert.deepEqual(repartirCentavos([100 / 3, 100 / 3, 100 / 3]), [33.34, 33.33, 33.33]);
  const partes = [1234.5678, -12.3449, 0.004, 999.995];
  const total = Math.round(partes.reduce((a, b) => a + b, 0) * 100) / 100;
  const r = repartirCentavos(partes);
  assert.equal(Math.round(r.reduce((a, b) => a + b, 0) * 100), Math.round(total * 100));
  r.forEach((v, i) => assert.ok(Math.abs(v - partes[i]) < 0.01, `${v} lejos de ${partes[i]}`));
});

test("tipoReal: la modalidad guardada, o 'no registrado' para Mercado Pago sin ella; nunca se infiere", () => {
  assert.equal(tipoRealDelPago("MERCADOPAGO", null), TIPO_NO_REGISTRADO);
  assert.equal(tipoRealDelPago("CREDITO", "Crédito"), "Crédito");
  assert.equal(tipoRealDelPago("DEBITO", null), "debito");
  assert.equal(tipoRealDelPago("EFECTIVO", null), "efectivo");
});

// ── LA COPIA EN SQL DE `whereVentaComercial` ─────────────────────────────────
//
// El análisis agrupa en la base, así que la condición de venta comercial está
// escrita en SQL al lado de la de Prisma. Si `whereVentaComercial` gana o
// pierde una condición, este candado se pone rojo y obliga a mirar la copia.

const CONDICIONES_COPIADAS = ["anuladaEn", "transferencia"];

/** Las condiciones que agrega `whereVentaComercial` sobre un where vacío. */
const condicionesDelFiltro = (fn) => Object.keys(fn({})).sort();

test("whereVentaComercial pone exactamente las condiciones que el SQL copia", () => {
  assert.deepEqual(condicionesDelFiltro(whereVentaComercial), CONDICIONES_COPIADAS);
  const sql = sinComentarios(FUENTE);
  assert.match(sql, /v\."anuladaEn" IS NULL/);
  assert.match(sql, /NOT EXISTS \(SELECT 1 FROM "Transferencia" tr WHERE tr\."ventaId" = v\.id\)/);
});

test("contraprueba: una condición nueva en el filtro pondría rojo el candado", () => {
  const conUnaMas = (w) => ({ ...whereVentaComercial(w), esPrueba: false });
  assert.notDeepEqual(condicionesDelFiltro(conUnaMas), CONDICIONES_COPIADAS);
});

test("el medio de una venta sin pagos lo decide tendersParaAgregar, no una copia en SQL", () => {
  const src = sinComentarios(FUENTE);
  assert.match(src, /tendersParaAgregar\(\{ formaPago: d\.formaPago, esFiado: d\.esFiado, pagos: \[\] \}\)/);
  assert.doesNotMatch(src, /'mercado pago'|'tarjeta debito'|'cuenta corriente'/i, "el mapa de medios viejos no se copia al SQL");
});

test("todas las consultas corren en una transacción de solo lectura", () => {
  const src = sinComentarios(FUENTE);
  assert.match(src, /SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY/);
  assert.doesNotMatch(src, /\b(INSERT|UPDATE|DELETE)\s/);
});
