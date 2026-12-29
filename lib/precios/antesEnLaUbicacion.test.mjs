// EN UN LOCAL, EL "ANTES" DE UNA ACTUALIZACIÓN MASIVA ES EL PRECIO DE ESE LOCAL.
//
//   node --import ./scripts/alias-loader.mjs --test lib/precios/antesEnLaUbicacion.test.mjs
//
// ── EL CASO (2026-12-04, en vivo desde el chat) ───────────────────────────
//
// actualizar_precios_masivo en "mini el 7" (localId 2), proveedor 12, la 9 DE
// ORO CLASICAS (pack ×24): la previsualización dio un antes de 1.283,33 la
// unidad / 30.800 el pack, que es el precio GENERAL. El local la tiene a 1.400 /
// 33.600, y así la muestran ver_producto y buscar_productos.
//
// ── LA FORMA DE LOS DATOS ─────────────────────────────────────────────────
//
// Las filas son las que devuelve el `findMany` de la previsualización: las
// columnas de `ProductoBase` como `Prisma.Decimal`, y en un local `locales` con
// la fila de `ProductoLocal` de esa ubicación (o vacío si no la tiene), con sus
// columnas `precio_costo`, `precio_venta` y `margen` también Decimal o null.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { Prisma } from "@prisma/client";

import { antesEnLaUbicacion, operaEnUnLocal } from "./antesEnLaUbicacion.js";

const D = (v) => new Prisma.Decimal(v);
const DEPOSITO = 1;
const LOCAL = 2;

/** La fila de la 9 de oro, con lo que tenga su fila del local. */
const nueveDeOro = (filaDelLocal) => ({
  id: 8,
  nombre: "9 DE ORO CLASICAS",
  precio_costo: D("23280.00"),
  precio_venta: D("30800.00"),
  margen: D("32.30"),
  unidad_medida: "pack",
  factor_pack: 24,
  ...(filaDelLocal === undefined ? {} : { locales: filaDelLocal ? [filaDelLocal] : [] }),
});

test("PRODUCTO CON PRECIO PROPIO EN EL LOCAL: el antes es el del local (33.600), no el general (30.800)", () => {
  const p = nueveDeOro({ precio_costo: null, precio_venta: D("33600.00"), margen: null });
  const antes = antesEnLaUbicacion(p, { enLocal: true });
  assert.equal(antes.venta, 33600);
  // Sin costo ni margen propios, los de la ficha: es la misma resolución de ver_producto.
  assert.equal(antes.costo, 23280);
  assert.equal(antes.margen, 32.3);
});

const POR_MARGEN = { reglaPrecio: "MARGEN_PORCENTUAL", recargoFijoUnidad: null };

test("con costo y margen propios del local, también los del local", () => {
  const p = nueveDeOro({ precio_costo: D("24000.00"), precio_venta: D("33600.00"), margen: D("40.00"), ...POR_MARGEN });
  assert.deepEqual(antesEnLaUbicacion(p, { enLocal: true }), { costo: 24000, venta: 33600, margen: 40, ...POR_MARGEN });
});

test("SI EL DEPÓSITO VA POR RECARGO FIJO, el local que lo sigue lo muestra, y el que puso lo suyo no", () => {
  const delDeposito = { margen: D("32.30"), reglaPrecio: "RECARGO_FIJO_UNIDAD", recargoFijoUnidad: D("300.00") };
  const sigue = nueveDeOro({ precio_costo: D("23280.00"), precio_venta: D("30800.00"), margen: null, ...POR_MARGEN });
  const propio = nueveDeOro({ precio_costo: D("23280.00"), precio_venta: D("30800.00"), margen: D("40.00"), ...POR_MARGEN });
  const regla = (a) => ({ reglaPrecio: a.reglaPrecio, recargoFijoUnidad: a.recargoFijoUnidad && Number(a.recargoFijoUnidad) });
  const DEL_DEPOSITO = { reglaPrecio: "RECARGO_FIJO_UNIDAD", recargoFijoUnidad: 300 };
  assert.deepEqual(regla(antesEnLaUbicacion(sigue, { enLocal: true, delDeposito })), DEL_DEPOSITO);
  assert.deepEqual(regla(antesEnLaUbicacion(nueveDeOro(undefined), { enLocal: false, delDeposito })), DEL_DEPOSITO);
  assert.deepEqual(regla(antesEnLaUbicacion(propio, { enLocal: true, delDeposito })), POR_MARGEN);
});

test("PRODUCTO SIN PRECIO PROPIO EN EL LOCAL: el antes es el general", () => {
  // Sin fila del local.
  assert.deepEqual(antesEnLaUbicacion(nueveDeOro(null), { enLocal: true }), { costo: 23280, venta: 30800, margen: 32.3, ...POR_MARGEN });
  // Con fila pero sin precio.
  assert.equal(antesEnLaUbicacion(nueveDeOro({ precio_costo: null, precio_venta: null, margen: null }), { enLocal: true }).venta, 30800);
  // Un cero guardado no es un precio (precioDeLaUbicacion): cae al general.
  assert.equal(antesEnLaUbicacion(nueveDeOro({ precio_costo: null, precio_venta: D("0.00"), margen: null }), { enLocal: true }).venta, 30800);
});

test("EN EL DEPÓSITO: sin cambio, el antes es el de la ficha y el margen la columna tal cual", () => {
  const p = nueveDeOro(undefined);
  const antes = antesEnLaUbicacion(p, { enLocal: false });
  assert.equal(antes.costo, 23280);
  assert.equal(antes.venta, 30800);
  // Aunque viniera una fila de ubicación con otro precio, el depósito lee la ficha.
  const conFila = antesEnLaUbicacion(nueveDeOro({ precio_costo: D("1.00"), precio_venta: D("33600.00"), margen: D("99.00") }), { enLocal: false });
  assert.equal(conFila.venta, 30800);
  assert.equal(conFila.costo, 23280);
  assert.equal(antes.margen, p.margen, "la misma columna que leía la ruta");
});

test("¿opera en un local? el depósito no, un local sí; sin ubicación no; sin depósito en el grupo, todo local es local", () => {
  assert.equal(operaEnUnLocal(LOCAL, DEPOSITO), true);
  assert.equal(operaEnUnLocal(DEPOSITO, DEPOSITO), false);
  assert.equal(operaEnUnLocal(null, DEPOSITO), false);
  assert.equal(operaEnUnLocal(LOCAL, null), true);
});

// ── LA RUTA LO USA EN LAS DOS RAMAS, CON LA FILA DE ESE LOCAL ─────────────

const sinComentarios = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
const ruta = sinComentarios(fs.readFileSync(new URL("../../app/api/productos/precios/preview/route.js", import.meta.url), "utf8"));

test("la previsualización resuelve la ubicación como apply y pide la fila de ESE local, solo en un local", () => {
  assert.match(ruta, /const scope = await resolveScope\(req, \{ explicitLocalId: body\?\.localId \}\);/);
  assert.match(ruta, /operaEnUnLocal\(localId, await getDepositoIdDeGrupo\(grupoId\)\)/);
  assert.match(
    ruta,
    /const filaDelLocal = enLocal\s*\?\s*\{ locales: \{ where: \{ localId \}, take: 1, select: \{ precio_costo: true, precio_venta: true, \.\.\.SELECT_REGLA \} \} \}\s*:\s*\{\};/
  );
  assert.equal((ruta.match(/\.\.\.filaDelLocal,/g) || []).length, 2, "en la consulta de las dos ramas");
});

test("las dos ramas toman el antes de antesEnLaUbicacion; ninguna lee más la venta o el costo de la ficha a mano", () => {
  // La de costos lleva además el recargo del depósito; la de margen pone un % y no lo usa.
  assert.match(ruta, /const antes = antesEnLaUbicacion\(p, \{ enLocal, delDeposito: recargos\.get\(p\.id\) \?\? null \}\);/);
  assert.match(ruta, /const antes = antesEnLaUbicacion\(p, \{ enLocal \}\);/);
  assert.match(ruta, /const costoAnterior = antes\.costo;/);
  assert.match(ruta, /const ventaAnterior = antes\.venta;/);
  assert.match(ruta, /const precioCosto = antes\.costo;/);
  assert.match(ruta, /const ventaActual = antes\.venta;/);
  assert.doesNotMatch(ruta, /Number\(p\.precio_(venta|costo)\)/, "volvió a leer la ficha");
  assert.match(ruta, /handleMargenMasivoPreview\(\{ body, grupoId, enLocal, filaDelLocal \}\)/);
});
