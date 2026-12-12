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
  medioDeLaFila,
  periodoRecortado,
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

test("inicioSemana y días se leen sin tildes ni mayúsculas, y lo desconocido se rechaza", () => {
  const r = leerParametros({ ...base, inicioSemana: "Domingo", diasSemana: "sábado,miércoles" });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual([r.parametros.inicioSemana, r.parametros.diasSemana], [7, [6, 3]]);
  assert.equal(leerParametros({ ...base, diasSemana: "feriado" }).ok, false);
});

// Desde el 2026-12-12 el medio es el NOMBRE del medio que cobró (el de cada
// local, `VentaPago.medioNombre`) y no el tipo contable: un nombre que no está
// configurado no es un error, no trae ventas. Lo que se rechaza es lo que no se
// puede leer.
test("el filtro de medio: el medio solo junta sus modalidades; con '·' o ':', una; 'sin registrar', las que no guardaron", () => {
  const r = leerParametros({ ...base, mediosPago: ["MercadoPago", "Mercado Pago · Débito o QR", "mercadopago:sin registrar", "Efectivo"] });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.parametros.mediosPago, [
    { medio: "mercadopago", modalidad: undefined },
    { medio: "mercadopago", modalidad: "debitooqr" },
    { medio: "mercadopago", modalidad: null },
    { medio: "efectivo", modalidad: undefined },
  ]);
  assert.equal(leerParametros({ ...base, mediosPago: "Mercado Pago, mercado pago" }).parametros.mediosPago.length, 1, "repetido no duplica");
  assert.equal(leerParametros({ ...base, mediosPago: "Mercado Pago ·" }).ok, false, "separador sin modalidad");
  assert.equal(leerParametros({ ...base, mediosPago: ": Crédito" }).ok, false, "modalidad sin medio");
});

test("el medio de la fila: medio + modalidad, 'sin registrar' solo en Mercado Pago sin modalidad", () => {
  assert.deepEqual(medioDeLaFila({ medioNombre: "Mercado Pago", tipo: "DEBITO", modalidad: "Débito o QR" }), {
    medio: "Mercado Pago · Débito o QR", medioCobro: "Mercado Pago", modalidad: "Débito o QR", tipoModalidad: "DEBITO", tipoContable: "debito", tipoReal: "Débito o QR",
  });
  assert.deepEqual(medioDeLaFila({ medioNombre: "Mercado Pago", tipo: "MERCADOPAGO", modalidad: null }), {
    medio: "Mercado Pago · sin registrar", medioCobro: "Mercado Pago", modalidad: null, tipoModalidad: null, tipoContable: "mercadopago", tipoReal: TIPO_NO_REGISTRADO,
  });
  assert.equal(medioDeLaFila({ medioNombre: "Efectivo", tipo: "EFECTIVO", modalidad: null }).medio, "Efectivo");
  assert.equal(medioDeLaFila({ medioNombre: "Débito", tipo: "DEBITO", modalidad: null }).tipoReal, "debito", "un débito de banco ya dice qué es");
});

test("el período se corta al rango: un rango que empieza y termina a mitad de semana", () => {
  // Del miércoles 2/12 al martes 15/12, semanas de lunes.
  assert.deepEqual(periodoRecortado("2026-11-30", "semana", "2026-12-02", "2026-12-15"), { desde: "2026-12-02", hasta: "2026-12-06" });
  assert.deepEqual(periodoRecortado("2026-12-07", "semana", "2026-12-02", "2026-12-15"), { desde: "2026-12-07", hasta: "2026-12-13" });
  assert.deepEqual(periodoRecortado("2026-12-14", "semana", "2026-12-02", "2026-12-15"), { desde: "2026-12-14", hasta: "2026-12-15" });
  // El caso del informe: del lunes 12/10 al sábado 12/12, la última semana no llega al 13.
  assert.deepEqual(periodoRecortado("2026-12-07", "semana", "2026-10-12", "2026-12-12"), { desde: "2026-12-07", hasta: "2026-12-12" });
  assert.deepEqual(periodoRecortado("2026-12-01", "mes", "2026-10-12", "2026-12-12"), { desde: "2026-12-01", hasta: "2026-12-12" });
  assert.deepEqual(periodoRecortado("2026-10-01", "mes", "2026-10-12", "2026-12-12"), { desde: "2026-10-12", hasta: "2026-10-31" });
  assert.deepEqual(periodoRecortado("2026-12-03", "dia", "2026-12-02", "2026-12-15"), { desde: "2026-12-03", hasta: "2026-12-03" });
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
