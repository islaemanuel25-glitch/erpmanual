// LA ESCALA DEL PRECIO DE CADA RENGLÓN: PANTALLA Y MCP, CON LA MISMA REGLA.
//
//   node --import ./scripts/alias-loader.mjs --test lib/compras-proveedor/importacion/escalaDelPrecio.test.mjs
//
// ── EL CASO (pedido #910, 2026-12-04) ─────────────────────────────────────
//
// La cantidad y el precio de un renglón se leían con fuentes distintas: la
// cantidad por el precio o por lo que decía el papel, el precio por la receta
// del proveedor, que sin respuesta valía "por unidad". Un precio POR BULTO
// terminaba multiplicado otra vez por el pack: Dover Rojo, 50 bultos a $8.700,
// salía a $87.000. Le pasaba a `crear_pedido_proveedor` y a la pantalla "Crear
// borrador desde archivo", que preparan con la misma función.
//
// Medido sobre los seis renglones del #910 con la llamada de la pantalla: el
// papel suma $1.426.500 y la pantalla daba $12.307.500.
//
// ── LA FORMA DE LOS DATOS ─────────────────────────────────────────────────
//
// Los productos tienen la forma de /api/compras-proveedor/productos (los del
// candado del #910). La receta de impuestos tiene la forma EXACTA que devuelve
// /api/compras-proveedor/recetas/obtener: `respuestas.facturaPor` es "UNIDAD"
// también cuando no hay fila, y nunca null. El primer candado del #910 le pasaba
// null a la herramienta y por eso no vio que con datos reales la regla no corría.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import {
  escalaDeLaRecetaDeImpuestos,
  prepararLineasImportadas,
  recalcularLineaConProducto,
} from "./prepararLineas.js";
import { consolidarLineasImportadas } from "./payload.js";

const { HERRAMIENTAS_ESCRITURA } = await import("@/lib/mcp/herramientasEscritura");

const ficha = (id, nombre, factor, costo) => ({
  baseId: id,
  productoLocalId: 100 + id,
  nombre,
  factor_pack: factor,
  unidad_medida: "pack",
  precio_costo: costo,
  modoCompraProveedor: "BULTO",
  codigosInternos: [`M${id}`],
});
const PRODUCTOS = [
  ficha(1, "Dover Rojo", 10, 8800),
  ficha(2, "OCB Negro", 25, 17400),
  ficha(3, "Papel Cellulosa Zeus", 25, 12500),
  ficha(4, "Milenio uva", 10, 18300),
  ficha(5, "Chester 20 comun", 10, 49980),
  ficha(6, "Tabaco Pacha Mama", 5, 29500),
];
// [código, descripción, cantidad, precio del papel]. Los cuatro primeros traen
// el precio POR BULTO; Chester y Pacha Mama, POR UNIDAD.
const PAPEL = [
  ["M1", "Dover Rojo", 50, 8700],
  ["M2", "OCB Negro", 5, 17400],
  ["M3", "Papel Cellulosa Zeus", 3, 11500],
  ["M4", "Milenio uva", 25, 18000],
  ["M5", "Chester 20 comun", 50, 4650],
  ["M6", "Tabaco Pacha Mama", 30, 6250],
];
const TOTAL_DEL_PAPEL = PAPEL.reduce((s, [, , c, p]) => s + c * p, 0);
const SIN_RESPUESTA = { facturaPor: "UNIDAD" }; // lo que manda la ruta sin fila
const porId = new Map(PRODUCTOS.map((p) => [String(p.productoLocalId), p]));
const items = (lineas) => consolidarLineasImportadas({ lineas: lineas.map((l) => ({ ...l, incluida: true })), productosPorId: porId });
const plata = (its) => its.reduce((s, i) => s + i.cantidad * i.precioCosto, 0);

/** La llamada de la pantalla al analizar un archivo, con la receta como la lee. */
const comoLaPantalla = (lineas, respuestas = SIN_RESPUESTA) =>
  prepararLineasImportadas({
    lineas,
    productos: PRODUCTOS,
    facturaPor: escalaDeLaRecetaDeImpuestos(respuestas),
    hayColumnaSubtotal: false,
    cantidadEn: null,
  });
const renglon = ([codigo, descripcion, cantidad, precioUnitario], extra = {}) => ({
  codigo,
  descripcion,
  cantidad,
  unidad: null,
  precioUnitario,
  subtotal: null,
  bonificacionPct: null,
  ...extra,
});

test("la receta de impuestos: solo BULTO es una respuesta; el UNIDAD que manda la ruta sin fila no", () => {
  assert.equal(escalaDeLaRecetaDeImpuestos({ facturaPor: "BULTO" }), "BULTO");
  assert.equal(escalaDeLaRecetaDeImpuestos(SIN_RESPUESTA), null);
  assert.equal(escalaDeLaRecetaDeImpuestos(undefined), null);
});

test("PANTALLA, #910: precios por bulto y por unidad dan el total del papel", () => {
  const its = items(comoLaPantalla(PAPEL.map((r) => renglon(r))));
  assert.deepEqual(
    its.map((i) => [i.cantidad, i.unidad, i.precioCosto]),
    [
      [50, "BULTO", 8700],
      [5, "BULTO", 17400],
      [3, "BULTO", 11500],
      [25, "BULTO", 18000],
      [50, "UNIDAD", 4650],
      [30, "UNIDAD", 6250],
    ]
  );
  assert.equal(plata(its), TOTAL_DEL_PAPEL);
});

test("PANTALLA: con la cantidad DECLARADA en el papel, el precio igual se lee por su cuenta", () => {
  const its = items(
    comoLaPantalla([renglon(PAPEL[0], { unidad: "BULTO" }), renglon(PAPEL[4], { unidad: "UNIDAD" })])
  );
  // Dover, declarado en bultos, a $8.700 el bulto (no $87.000).
  assert.deepEqual([its[0].cantidad, its[0].unidad, its[0].precioCosto], [50, "BULTO", 8700]);
  // Chester puede quedar expresado en bultos (5 a $46.500): es la misma compra.
  assert.equal(plata(its), 50 * 8700 + 50 * 4650);
});

test("lo declarado manda: una receta que dice BULTO, o el precioPor del renglón", () => {
  const [conReceta] = comoLaPantalla([renglon(PAPEL[1])], { facturaPor: "BULTO" });
  assert.equal(conReceta.facturaPor, "BULTO");
  // El renglón dice que su precio es por unidad: se respeta aunque el precio se parezca al bulto.
  const [declarado] = comoLaPantalla([renglon(PAPEL[1], { precioPor: "unidad" })]);
  assert.equal(declarado.facturaPor, "UNIDAD");
});

test("PRODUCTO ELEGIDO DESPUÉS: la escala del precio se vuelve a leer con el costo de ese producto", () => {
  // Un renglón que no se vincula solo: sin producto, la escala cae en UNIDAD.
  const [suelto] = comoLaPantalla([renglon(["", "DOVER RJ X10 CARTON", 50, 8700])]);
  assert.equal(suelto.productoLocalId, "");
  assert.equal(suelto.facturaPor, "UNIDAD");
  // La persona elige Dover: $8.700 es el precio de su bulto.
  const elegido = recalcularLineaConProducto(suelto, PRODUCTOS[0], { facturaPor: suelto.facturaPor, hayColumnaSubtotal: false });
  assert.equal(elegido.facturaPor, "BULTO");
  // Declarado por unidad, se queda en unidad.
  const [declarado] = comoLaPantalla([renglon(["", "DOVER RJ X10 CARTON", 50, 8700], { precioPor: "unidad" })]);
  assert.equal(recalcularLineaConProducto(declarado, PRODUCTOS[0], { facturaPor: "UNIDAD", hayColumnaSubtotal: false }).facturaPor, "UNIDAD");
});

test("MCP, DE PUNTA A PUNTA: crear_pedido_proveedor con la receta como la manda la ruta guarda el total del papel", async () => {
  const herramienta = HERRAMIENTAS_ESCRITURA.find((h) => h.nombre === "crear_pedido_proveedor");
  let cuerpo = null;
  const consultar = async (_h, ruta, _p, opciones = {}) => {
    if (ruta === "/api/compras-proveedor/productos") return { status: 200, datos: { ok: true, items: PRODUCTOS } };
    if (ruta === "/api/compras-proveedor/recetas/obtener") {
      return { status: 200, datos: { ok: true, proveedor: { id: 3, nombre: "Mauro" }, tieneReceta: false, respuestas: SIN_RESPUESTA } };
    }
    if (ruta === "/api/compras-proveedor/crear") {
      cuerpo = opciones.cuerpo;
      return { status: 200, datos: { ok: true, item: { id: 910, numero: 910, estado: "BORRADOR" } } };
    }
    throw new Error(`ruta inesperada ${ruta}`);
  };
  // Como en el flujo real: la primera llamada devuelve los pendientes y la
  // segunda confirma cada producto (productoId) y el precio del papel.
  const renglones = PAPEL.map(([codigo, descripcion, cantidad, precio], i) => ({ codigo, descripcion, cantidad, precio, productoId: i + 1, usarPrecio: "papel" }));
  const r = await herramienta.ejecutar({ proveedorId: 3, renglones }, consultar, { origen: "https://operix.cloud" });
  assert.equal(r.status, 200, JSON.stringify(r.datos));
  assert.equal(r.datos.creado, true, JSON.stringify(r.datos.pendientes ?? r.datos));
  assert.equal(plata(cuerpo.items), TOTAL_DEL_PAPEL);
});

// ── LA PANTALLA Y LA HERRAMIENTA USAN ESTA REGLA, Y NINGUNA OTRA ──────────

const sinComentarios = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
const leer = (rel) => sinComentarios(fs.readFileSync(new URL(`../../../${rel}`, import.meta.url), "utf8"));

test("la pantalla lee la receta con escalaDeLaRecetaDeImpuestos y recalcula cada renglón con su escala", () => {
  const pantalla = leer("components/compras-proveedor/ImportarPedidoDesdeArchivo.jsx");
  assert.match(pantalla, /setFacturaPor\(escalaDeLaRecetaDeImpuestos\(dataReceta\.respuestas\)\)/);
  assert.match(pantalla, /useState\(null\);/);
  assert.equal((pantalla.match(/facturaPor: escalaDelRenglon\((linea|siguiente)\)/g) || []).length, 6, "los seis recálculos de un renglón");
  assert.doesNotMatch(pantalla, /respuestas\?\.facturaPor === "BULTO" \? "BULTO" : "UNIDAD"/, "volvió el UNIDAD inventado");
});

test("la herramienta no tiene regla propia: lee la receta igual y delega en el preparador", () => {
  const mcp = leer("lib/mcp/herramientasEscritura.js");
  assert.match(mcp, /escalaDeLaRecetaDeImpuestos\(receta\.datos\.respuestas\)/);
  assert.doesNotMatch(mcp, /ORIGEN_UNIDAD_PAPEL|EVIDENCIA_PRECIO/, "volvió una regla de escala escrita al lado");
});
