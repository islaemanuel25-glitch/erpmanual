// EL PEDIDO #910 (producción, 2026-12-04 00:28): la IA del cliente cargó una
// factura de Mauro con crear_pedido_proveedor y el pedido dio $31.708.400
// contra una factura de $7.473.200. Cuatro renglones quedaron con el precio
// multiplicado por el factor del pack.
//
// Los productos tienen la forma del catálogo de /api/compras-proveedor/productos
// (`baseId`, `productoLocalId`, `precio_costo` del bulto, `factor_pack`,
// `unidad_medida: "pack"`), con los factores y costos de ficha del #910. Los
// renglones son lo que dio el #910 dividido como lo hizo la herramienta: los
// cuatro malos traían el precio del papel POR BULTO; Chester y Pacha Mama, POR
// UNIDAD (por eso salieron bien).

import { test } from "node:test";
import assert from "node:assert/strict";

const { prepararRenglonesDelPedido } = await import("./herramientasEscritura.js");
const { consolidarLineasImportadas } = await import("@/lib/compras-proveedor/importacion/payload");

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
const RENGLONES = [
  { codigo: "M1", descripcion: "Dover Rojo", cantidad: 50, precio: 8700 },
  { codigo: "M2", descripcion: "OCB Negro", cantidad: 5, precio: 17400 },
  { codigo: "M3", descripcion: "Papel Cellulosa Zeus", cantidad: 3, precio: 11500 },
  { codigo: "M4", descripcion: "Milenio uva", cantidad: 25, precio: 18000 },
  { codigo: "M5", descripcion: "Chester 20 comun", cantidad: 50, precio: 4650 },
  { codigo: "M6", descripcion: "Tabaco Pacha Mama", cantidad: 30, precio: 6250 },
];
const plata = (items) => items.reduce((s, i) => s + i.cantidad * i.precioCosto, 0);
const items = (lineas) =>
  consolidarLineasImportadas({ lineas, productosPorId: new Map(PRODUCTOS.map((p) => [String(p.productoLocalId), p])) });

test("#910: con la receta sin responder, un precio por bulto ya no se multiplica por el factor", () => {
  const lineas = prepararRenglonesDelPedido({ renglones: RENGLONES, productos: PRODUCTOS, facturaPorReceta: null });
  const it = items(lineas);
  assert.deepEqual(
    it.map((i) => [i.cantidad, i.unidad, i.precioCosto]),
    [
      [50, "BULTO", 8700],
      [5, "BULTO", 17400],
      [3, "BULTO", 11500],
      [25, "BULTO", 18000],
      [50, "UNIDAD", 4650],
      [30, "UNIDAD", 6250],
    ]
  );
  // Lo que suma el papel, renglón por renglón, y ni un peso más.
  assert.equal(plata(it), 50 * 8700 + 5 * 17400 + 3 * 11500 + 25 * 18000 + 50 * 4650 + 30 * 6250);
});

test("#910: lo que dice quien llama manda sobre la evidencia del precio", () => {
  const lineas = prepararRenglonesDelPedido({
    renglones: [{ ...RENGLONES[1], unidad: "bulto", precioPor: "bulto" }, { ...RENGLONES[4], cantidad: 5, unidad: "bulto", precio: 46500, precioPor: "bulto" }],
    productos: PRODUCTOS,
  });
  assert.deepEqual(items(lineas).map((i) => [i.cantidad, i.unidad, i.precioCosto]), [[5, "BULTO", 17400], [5, "BULTO", 46500]]);
});

test("#910: con subtotal, un precio leído en la escala equivocada se frena en vez de pasar", () => {
  // El papel dice 5 cajas, $17.400 la caja, $87.000 el renglón; quien llama se
  // equivoca y dice que el precio es por unidad.
  const [l] = prepararRenglonesDelPedido({
    renglones: [{ ...RENGLONES[1], unidad: "bulto", precioPor: "unidad", subtotal: 87000 }],
    productos: PRODUCTOS,
  });
  assert.equal(l.coherencia?.bloquea, true, "cantidad × precio no da el subtotal del papel y tiene que bloquear");
});
