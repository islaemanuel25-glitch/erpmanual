// EN UN LOCAL, EL PRECIO Y EL COSTO QUE MANDA EL CHAT SON POR UNIDAD.
//
//   node --import ./scripts/alias-loader.mjs --test lib/mcp/precioPorUnidadEnLocal.test.mjs
//
// ── EL CASO (2026-12-04) ──────────────────────────────────────────────────
//
// Desde el chat se pidió la 9 DE ORO CLASICAS (productoBaseId 8, pack ×24) a
// $1.400 en "mini el 7" (localId 2). `cambiar_precio_venta` guardó 1400 como
// precio del PACK: la unidad quedó a $58 y el margen en −94 %. Hubo que mandar
// 33600 a mano. Regla de negocio: los locales venden por unidad, así que en un
// local el importe se toma por unidad y se pasa al bulto que guarda la ficha,
// con la cuenta del formulario (`bultoDelUnitario`). En el depósito, como la
// ficha: por bulto.
//
// ── DE DÓNDE SALE LA FORMA DE LOS DATOS ───────────────────────────────────
//
// La ficha que devuelve `/api/productos/obtener` se arma acá con la MISMA
// función que usa esa ruta (`mergeBaseLocalToUi`) sobre filas con los nombres
// de columna de `ProductoBase` y `ProductoLocal`. Los renglones de la
// previsualización masiva tienen los campos que arma
// `app/api/productos/precios/preview/route.js`, incluidos `unidadMedida` y
// `factorPack`. El costo de la 9 de oro es aproximado (el margen de −94 % con
// la unidad a $58 da un pack de unos $23.300): lo que se afirma es la escala,
// no el importe.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { HERRAMIENTAS_ESCRITURA, importeParaLaFicha } from "./herramientasEscritura.js";
import { mergeBaseLocalToUi } from "@/lib/mappers/producto";
import { bultoDelUnitario, fichaTienePrecioPorBulto, unitarioDelBulto } from "@/lib/productos/formularioDeProducto";

const herramienta = (nombre) => HERRAMIENTAS_ESCRITURA.find((h) => h.nombre === nombre);
const DEPOSITO = 1;
const LOCAL = 2;

/** La 9 DE ORO CLASICAS, con las columnas de la base. */
function nueveDeOro({ creadoEnLocalId = DEPOSITO } = {}) {
  return {
    base: {
      id: 8,
      nombre: "9 DE ORO CLASICAS",
      unidad_medida: "pack",
      factor_pack: 24,
      precio_costo: "23280.00",
      precio_venta: "27900.00",
      margen: "20.00",
      redondeo_100: false,
      activo: true,
      creadoEnLocalId,
    },
    local: { id: 50, localId: LOCAL, precio_costo: null, precio_venta: null, margen: null, activo: true },
  };
}

/**
 * El `consultar` de la herramienta, con las dos rutas de la ficha: obtener lee
 * con `mergeBaseLocalToUi`, y editar guarda lo que recibe en la fila de la
 * ubicación —la del local en un local, la ficha en el depósito—.
 */
function rutasDeLaFicha(filas, { enLocal, puedeEditarCosto = true }) {
  const guardados = [];
  const consultar = async (_handler, ruta, _parametros, opciones = {}) => {
    if (ruta === "/api/productos/obtener") {
      return { status: 200, datos: { ok: true, item: mergeBaseLocalToUi(filas.base, enLocal ? filas.local : null), puedeEditarCosto, puedeEditarBase: !enLocal } };
    }
    if (ruta.startsWith("/api/productos/editar/")) {
      const cuerpo = opciones.cuerpo;
      guardados.push(cuerpo);
      const fila = enLocal ? filas.local : filas.base;
      fila.precio_venta = String(cuerpo.precio_venta);
      if (cuerpo.precio_costo !== undefined) fila.precio_costo = String(cuerpo.precio_costo);
      return { status: 200, datos: { ok: true } };
    }
    throw new Error(`ruta inesperada ${ruta}`);
  };
  return { consultar, guardados };
}

const ctxDe = (esDeposito) => ({ esDeposito: async () => esDeposito, localId: esDeposito ? DEPOSITO : LOCAL });

test("EN UN LOCAL: cambiar_precio_venta con 1400 deja la unidad en 1400 y el bulto en 33600", async () => {
  const filas = nueveDeOro();
  const { consultar, guardados } = rutasDeLaFicha(filas, { enLocal: true });
  const r = await herramienta("cambiar_precio_venta").ejecutar({ productoId: 8, precioVenta: 1400, localId: LOCAL }, consultar, ctxDe(false));
  assert.equal(r.status, 200, JSON.stringify(r.datos));
  assert.equal(guardados[0].precio_venta, 33600, "a la ruta viaja el precio del bulto");
  assert.equal(filas.local.precio_venta, "33600", "y es lo que queda en la fila del local");
  assert.deepEqual(
    { ventaPorUnidad: r.datos.precios.despues.ventaPorUnidad, ventaPorBulto: r.datos.precios.despues.ventaPorBulto, unidadesPorBulto: r.datos.precios.despues.unidadesPorBulto },
    { ventaPorUnidad: 1400, ventaPorBulto: 33600, unidadesPorBulto: 24 }
  );
  // El antes, también en las dos escalas: 27.900 el pack son 1.162,50 la unidad.
  assert.equal(r.datos.precios.antes.ventaPorBulto, 27900);
  assert.equal(r.datos.precios.antes.ventaPorUnidad, 1162.5);
  assert.match(r.datos.importe, /POR UNIDAD/);
  // El margen sale de la venta del bulto contra el costo del bulto: positivo, no −94 %.
  assert.ok(guardados[0].margen > 0, `margen ${guardados[0].margen}`);
});

test("EN EL DEPÓSITO: sin cambio, el precio es el del bulto como en la ficha", async () => {
  const filas = nueveDeOro();
  const { consultar, guardados } = rutasDeLaFicha(filas, { enLocal: false });
  const r = await herramienta("cambiar_precio_venta").ejecutar({ productoId: 8, precioVenta: 33600, localId: DEPOSITO }, consultar, ctxDe(true));
  assert.equal(r.status, 200, JSON.stringify(r.datos));
  assert.equal(guardados[0].precio_venta, 33600, "el depósito manda el bulto y se guarda tal cual");
  assert.equal(r.datos.precios.despues.ventaPorUnidad, 1400);
  // Y un número chico en el depósito NO se multiplica: es el bulto.
  const otra = rutasDeLaFicha(nueveDeOro(), { enLocal: false });
  await herramienta("cambiar_precio_venta").ejecutar({ productoId: 8, precioVenta: 1400, localId: DEPOSITO }, otra.consultar, ctxDe(true));
  assert.equal(otra.guardados[0].precio_venta, 1400);
});

test("EN UN LOCAL: cambiar_costo de un pack ×24 propio del local también es por unidad", async () => {
  const filas = nueveDeOro({ creadoEnLocalId: LOCAL });
  const { consultar, guardados } = rutasDeLaFicha(filas, { enLocal: true });
  const r = await herramienta("cambiar_costo").ejecutar({ productoId: 8, precioCosto: 970, localId: LOCAL }, consultar, ctxDe(false));
  assert.equal(r.status, 200, JSON.stringify(r.datos));
  assert.equal(guardados[0].precio_costo, 23280);
  assert.equal(r.datos.precios.despues.costoPorUnidad, 970);
  assert.equal(r.datos.precios.despues.costoPorBulto, 23280);
});

test("EN EL DEPÓSITO: cambiar_costo queda por bulto", async () => {
  const { consultar, guardados } = rutasDeLaFicha(nueveDeOro(), { enLocal: false });
  await herramienta("cambiar_costo").ejecutar({ productoId: 8, precioCosto: 23280, localId: DEPOSITO }, consultar, ctxDe(true));
  assert.equal(guardados[0].precio_costo, 23280);
});

test("un producto por unidad o por kilo no se convierte en ningún lado", () => {
  for (const unidad_medida of ["unidad", "kg"]) {
    assert.equal(importeParaLaFicha({ unidad_medida, factor_pack: 24 }, 1400, { esLocal: true }), 1400, unidad_medida);
  }
  // Un pack con factor 1: el bulto ES la unidad.
  assert.equal(importeParaLaFicha({ unidad_medida: "pack", factor_pack: 1 }, 1400, { esLocal: true }), 1400);
});

// ── LAS MASIVAS ───────────────────────────────────────────────────────────

/** Un renglón de la previsualización, con los campos de la ruta. */
const renglon = ({ costoNuevo = 23280, ventaNueva = 27900 } = {}) => ({
  productoBaseId: 8,
  nombre: "9 DE ORO CLASICAS",
  codigoBarra: null,
  margen: 20,
  costoAnterior: 23280,
  costoNuevo,
  ventaAnterior: 27900,
  ventaNueva,
  alertas: [],
  unidadMedida: "pack",
  factorPack: 24,
});

/** La previsualización: devuelve lo que pidió cada edición manual, como la ruta. */
function rutaDePrevisualizacion() {
  const pedidos = [];
  const consultar = async (_handler, ruta, _p, opciones = {}) => {
    if (ruta !== "/api/productos/precios/preview") throw new Error(`ruta inesperada ${ruta}`);
    const c = opciones.cuerpo;
    pedidos.push(c);
    const edit = (c.manualEdits || []).find((e) => Number(e.productoBaseId) === 8);
    const it = renglon({
      costoNuevo: edit?.costoNuevo ?? 23280,
      ventaNueva: c.pricingMode === "SET_VENTA" && edit?.ventaNueva !== undefined ? edit.ventaNueva : 27900,
    });
    return { status: 200, datos: { ok: true, items: [it], summary: {} } };
  };
  const ctx = (esDeposito) => ({
    ...ctxDe(esDeposito),
    usuario: { id: 7 },
    clienteId: 3,
    herramienta: "x",
    db: { mcpConfirmacion: { create: async () => ({}) } },
  });
  return { consultar, pedidos, ctx };
}

test("EN UN LOCAL: actualizar_precios_masivo con 1400 previsualiza el bulto en 33600 y muestra las dos escalas", async () => {
  const { consultar, pedidos, ctx } = rutaDePrevisualizacion();
  const r = await herramienta("actualizar_precios_masivo").ejecutar({ precios: [{ productoId: 8, precioVenta: 1400 }], proveedorId: 5, localId: LOCAL }, consultar, ctx(false));
  assert.equal(r.status, 200, JSON.stringify(r.datos));
  const ultimo = pedidos.at(-1);
  assert.equal(ultimo.manualEdits[0].ventaNueva, 33600);
  assert.deepEqual(r.datos.cambios[0].ventaDespues, { unidad: 1400, bulto: 33600 });
  assert.deepEqual(r.datos.cambios[0].ventaAntes, { unidad: 1162.5, bulto: 27900 });
});

test("EN EL DEPÓSITO: actualizar_precios_masivo manda el precio tal cual, sin leer escalas", async () => {
  const { consultar, pedidos, ctx } = rutaDePrevisualizacion();
  await herramienta("actualizar_precios_masivo").ejecutar({ precios: [{ productoId: 8, precioVenta: 33600 }], proveedorId: 5, localId: DEPOSITO }, consultar, ctx(true));
  assert.equal(pedidos.length, 1, "una sola previsualización, la de siempre");
  assert.equal(pedidos[0].manualEdits[0].ventaNueva, 33600);
});

test("EN UN LOCAL: actualizar_costos_masivo pasa al bulto los costos y el monto; el porcentaje no se toca", async () => {
  const costos = rutaDePrevisualizacion();
  await herramienta("actualizar_costos_masivo").ejecutar({ proveedorId: 5, costos: [{ productoId: 8, precioCosto: 970 }], localId: LOCAL }, costos.consultar, costos.ctx(false));
  assert.equal(costos.pedidos.at(-1).manualEdits[0].costoNuevo, 23280);

  const monto = rutaDePrevisualizacion();
  await herramienta("actualizar_costos_masivo").ejecutar({ proveedorId: 5, aumento: { tipo: "monto", valor: 10 }, localId: LOCAL }, monto.consultar, monto.ctx(false));
  const m = monto.pedidos.at(-1);
  assert.equal(m.metodo, "MANUAL");
  assert.equal(m.manualEdits[0].costoNuevo, 23280 + 240, "$10 por unidad son $240 por pack de 24");

  const pct = rutaDePrevisualizacion();
  await herramienta("actualizar_costos_masivo").ejecutar({ proveedorId: 5, aumento: { tipo: "porcentaje", valor: 10 }, localId: LOCAL }, pct.consultar, pct.ctx(false));
  assert.equal(pct.pedidos.length, 1);
  assert.deepEqual(pct.pedidos[0].increase, { kind: "PCT", value: 10 });
});

test("EN EL DEPÓSITO: actualizar_costos_masivo sigue como estaba (monto por bulto, por la ruta)", async () => {
  const { consultar, pedidos, ctx } = rutaDePrevisualizacion();
  await herramienta("actualizar_costos_masivo").ejecutar({ proveedorId: 5, aumento: { tipo: "monto", valor: 240 }, localId: DEPOSITO }, consultar, ctx(true));
  assert.equal(pedidos.length, 1);
  assert.equal(pedidos[0].metodo, "AUMENTO");
  assert.deepEqual(pedidos[0].increase, { kind: "ABS", value: 240 });
});

// ── LA CUENTA ES LA DEL FORMULARIO, Y LAS DESCRIPCIONES LO DICEN ─────────

test("la conversión es la del formulario: FormProducto usa las mismas tres funciones", () => {
  const sinComentarios = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  const form = sinComentarios(fs.readFileSync(new URL("../../components/productos/FormProducto.jsx", import.meta.url), "utf8"));
  assert.match(form, /const showPreciosRef = fichaTienePrecioPorBulto\(form\);/);
  assert.match(form, /unitarioDelBulto\(form, precioBulto\)/);
  assert.equal((form.match(/bultoDelUnitario\(form, ref\)/g) || []).length, 2, "costo y venta unitarios");
  assert.doesNotMatch(form, /ref \* factorPackPrecios/, "volvió la cuenta escrita en el componente");
  // Las cuentas, con el pack de 24.
  const p = { unidad_medida: "pack", factor_pack: 24 };
  assert.equal(fichaTienePrecioPorBulto(p), true);
  assert.equal(bultoDelUnitario(p, 1400), 33600);
  assert.equal(unitarioDelBulto(p, 33600), 1400);
  assert.equal(unitarioDelBulto(p, ""), "");
});

test("las cuatro herramientas dicen que en un local el importe es por unidad", () => {
  for (const nombre of ["cambiar_precio_venta", "cambiar_costo", "actualizar_precios_masivo", "actualizar_costos_masivo"]) {
    assert.match(herramienta(nombre).descripcion, /EN UN LOCAL los importes son POR UNIDAD/, nombre);
  }
});
