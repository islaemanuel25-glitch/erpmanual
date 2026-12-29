// QUÉ REGLA VALE EN UNA UBICACIÓN, CUÁNDO UN LOCAL TOCÓ LA SUYA Y QUÉ PRECIO LE
// QUEDA A CADA UNA (la regla de Emanuel, 2026-12-29).
//
// Los mismos casos por las rutas reales y contra la base están en
// `scripts/pruebas-db/masivoPrecioPorLocal.mjs` y `listaPrecioPorLocal.mjs`.

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import {
  filaNuevaDeUbicacion,
  reglaQueQueda,
  reglaQueVale,
  sigueAlDeposito,
  ventasDeLasUbicaciones,
} from "./reglaDeLaUbicacion.js";

const PCT = "MARGEN_PORCENTUAL";
const FIJO = "RECARGO_FIJO_UNIDAD";
const FICHA = {
  id: 1, creadoEnLocalId: 9, precio_costo: 1000, precio_venta: 1400, margen: 40, redondeo_100: true,
  unidad_medida: "unidad", factor_pack: null, es_combo: false, modalidad: "NORMAL",
};
/** Una `ProductoLocal`; sin nada más, sigue al depósito. */
const fila = (id, extra = {}) => ({ id, localId: id, precio_venta: 1400, margen: null, reglaPrecio: PCT, recargoFijoUnidad: null, ...extra });
const DEPOSITO = fila(9, { margen: 40 });

// ── QUÉ VALE ───────────────────────────────────────────────────────────────

test("sigue al depósito solo la fila sin %, sin recargo y con la regla de %", () => {
  assert.equal(sigueAlDeposito(fila(2)), true);
  assert.equal(sigueAlDeposito(null), true);
  assert.equal(sigueAlDeposito(fila(2, { margen: 0 })), false, "un 0 % cargado es suyo");
  assert.equal(sigueAlDeposito(fila(2, { reglaPrecio: FIJO, recargoFijoUnidad: 300 })), false);
});

test("vale la suya, o la del depósito si lo sigue: su % o su recargo", () => {
  assert.equal(reglaQueVale({ ficha: FICHA, fila: fila(2, { margen: 30 }), duena: DEPOSITO }).margen, 30);
  assert.equal(reglaQueVale({ ficha: FICHA, fila: fila(2), duena: DEPOSITO }).margen, 40);
  const porRecargo = fila(9, { reglaPrecio: FIJO, recargoFijoUnidad: 500 });
  assert.deepEqual(reglaQueVale({ ficha: FICHA, fila: fila(2), duena: porRecargo }), { reglaPrecio: FIJO, margen: 40, recargoFijoUnidad: 500 });
  assert.equal(reglaQueVale({ ficha: FICHA, fila: fila(2, { margen: 30 }), duena: porRecargo }).reglaPrecio, PCT);
});

test("un combo y un servicio no siguen a nadie", () => {
  const porRecargo = fila(9, { reglaPrecio: FIJO, recargoFijoUnidad: 500 });
  for (const extra of [{ es_combo: true }, { modalidad: "IMPORTE_VARIABLE" }]) {
    assert.equal(reglaQueVale({ ficha: { ...FICHA, ...extra }, fila: fila(2), duena: porRecargo }).reglaPrecio, PCT);
  }
});

// ── ¿TOCÓ LA SUYA? ─────────────────────────────────────────────────────────

const queda = (pedido, { propia = null, precioActual = 1400, ...p } = {}) =>
  reglaQueQueda({
    ficha: FICHA,
    vigente: reglaQueVale({ ficha: FICHA, fila: fila(2, { margen: propia }), duena: DEPOSITO }),
    pedido, precioActual, costo: 1000, seguia: propia === null, ...p,
  });

test("reenviar lo que vale no escribe ninguna regla", () => {
  assert.equal(queda({ margen: 40, reglaPrecio: PCT, precio_venta: 1400 }), null);
  assert.equal(queda({ margen: 30, precio_venta: 1300 }, { propia: 30, precioActual: 1300 }), null);
  assert.equal(queda({ margen: null, precio_venta: 1400 }), null, "un % vacío no cambia la regla");
});

test("un precio que solo cambia por el redondeo del formulario no es un cambio", () => {
  assert.equal(queda({ margen: 40, precio_venta: 1400 }, { precioActual: 1350 }), null);
});

test("un % distinto pasa a ser suyo; un precio distinto deja el % de ese precio", () => {
  assert.deepEqual(queda({ margen: 30, precio_venta: 1300 }), { reglaPrecio: PCT, margen: 30, recargoFijoUnidad: null });
  assert.deepEqual(queda({ precio_venta: 1700 }), { reglaPrecio: PCT, margen: 70, recargoFijoUnidad: null });
});

test("un precio distinto que es el que da su regla no la cambia", () => {
  // Venía atrasado en 1.200 y le ponen los 1.400 que le tocan.
  assert.equal(queda({ precio_venta: 1400 }, { precioActual: 1200 }), null);
});

test("de seguir a un recargo propio, queda anotado también el %", () => {
  const r = queda({ reglaPrecio: FIJO, recargoFijoUnidad: 300, precio_venta: 1300 });
  assert.deepEqual(r, { reglaPrecio: FIJO, recargoFijoUnidad: 300, margen: 40 });
});

test("en un combo, un precio a mano no le pone un %", () => {
  assert.equal(queda({ precio_venta: 1700 }, { ficha: { ...FICHA, es_combo: true } }), null);
});

// ── QUÉ PRECIO LE QUEDA A CADA UNA ─────────────────────────────────────────

const FILAS = [fila(2, { margen: 30, precio_venta: 1300 }), DEPOSITO, fila(3, { precio_venta: 1200 })];
const ventas = (p) => Object.fromEntries(ventasDeLasUbicaciones({ ficha: FICHA, filas: FILAS, duenoLocalId: 9, costoAnterior: 1000, costoNuevo: 1000, ...p }));

test("cambia el costo: cada uno el de su regla, y el que sigue, el del depósito", () => {
  assert.deepEqual(ventas({ costoNuevo: 1500 }), { 2: 2000, 3: 2100, 9: 2100 });
  assert.deepEqual(ventas({ costoNuevo: 1500, ventaDelDueno: 1900 }), { 2: 2000, 3: 1900, 9: 1900 });
});

test("cambia solo el precio del depósito: sube o baja el que lo sigue, y al otro no se lo toca", () => {
  assert.deepEqual(ventas({ ventaDelDueno: 1100, cambioElDueno: true }), { 3: 1100, 9: 1100 });
});

test("si no cambió nada, no se mueve ningún precio", () => {
  assert.deepEqual(ventas({}), {});
});

test("sin % en el depósito, el costo nuevo no mueve su precio ni el de quien lo sigue", () => {
  const sinRegla = { ficha: { ...FICHA, margen: null }, filas: [fila(9), fila(3, { precio_venta: 1200 })] };
  assert.deepEqual(ventas({ ...sinRegla, costoNuevo: 1500 }), {});
  assert.deepEqual(ventas({ ...sinRegla, costoNuevo: 1500, ventaDelDueno: 1900 }), { 3: 1900, 9: 1900 });
});

test("en listas y masiva, si el costo no baja, el precio de un local no baja", () => {
  const filas = [fila(2, { margen: 30, precio_venta: 9000 }), DEPOSITO, fila(3, { precio_venta: 9000 })];
  assert.deepEqual(ventas({ filas, costoNuevo: 1500, sinBajar: true }), { 9: 2100 });
  assert.deepEqual(ventas({ filas, costoNuevo: 900, sinBajar: true }), { 2: 1200, 3: 1300, 9: 1300 });
});

// ── LA FILA NUEVA ──────────────────────────────────────────────────────────

test("nace siguiendo al depósito, con su precio; la del dueño, con su %", () => {
  const nueva = (localId, extra = {}) => {
    const f = filaNuevaDeUbicacion({ ficha: { ...FICHA, ...extra }, localId, duenoLocalId: 9, duena: { precio_venta: 1450 } });
    return [f.precio_costo, f.precio_venta, f.margen, f.reglaPrecio, f.recargoFijoUnidad];
  };
  assert.deepEqual(nueva(2), [1000, 1450, null, PCT, null]);
  assert.deepEqual(nueva(9), [1000, 1400, 40, PCT, null]);
  assert.deepEqual(nueva(2, { es_combo: true }), [1000, 1400, 40, PCT, null]);
});

// ── NADIE CREA UNA FILA NI ELIGE LA REGLA POR SU CUENTA ────────────────────

const RAIZ = path.resolve(import.meta.dirname, "../..");
/** Los fuentes de la app, sin comentarios. También lo que todavía no se commiteó. */
const FUENTES = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "app", "lib"], { cwd: RAIZ, encoding: "utf8" })
  .split("\n")
  .filter((r) => /\.jsx?$/.test(r) && fs.existsSync(path.join(RAIZ, r)))
  .map((ruta) => [ruta, fs.readFileSync(path.join(RAIZ, ruta), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "")]);

/** Los que crean una fila de otra manera, y por qué. */
const APARTE = {
  "lib/combos/service.js": "un combo no sigue a nadie: su única fila es la del local que lo creó",
  "lib/productos/unificacion/unificacionServer.js":
    "la arma el plan (`unificacion.js`) con SIGUE_AL_DEPOSITO, sin costo ni precio propios, más lo que se haya elegido de un duplicado",
};

test("toda fila nueva de un producto sale de `filaNuevaDeUbicacion`", () => {
  const crean = FUENTES.filter(([, t]) => /\bproductoLocal\.(create|createMany|upsert)\(/.test(t));
  assert.ok(crean.length >= 8, `solo encontré ${crean.length}: la búsqueda no anda`);
  const porSuCuenta = crean.filter(([, t]) => !/filaNuevaDeUbicacion|filasNuevasDeUbicaciones|filasNuevasEnElLocal/.test(t)).map(([r]) => r);
  assert.deepEqual(porSuCuenta, Object.keys(APARTE));
  assert.match(FUENTES.find(([r]) => r === "lib/productos/unificacion/unificacion.js")[1], /plAntes \?\? \{[^}]*\.\.\.SIGUE_AL_DEPOSITO/);
});
