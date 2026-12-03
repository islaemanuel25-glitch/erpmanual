// Candados de la ganancia real por producto (2026-12-02).
//
// Las ventas se arman con la forma en que las guarda el POS, leída en
// `app/api/pos-ventas/crear/route.js` y `lib/ofertas/motorVenta.js`:
//   · la línea es precio × cantidad, sin descuento ni recargo;
//   · total = subtotal − descuento + recargo (el recargo va aparte, en
//     `recargoPagoImporte`);
//   · comisionBancaria = suma de las comisiones de los pagos;
//   · gananciaNeta = total − comisión − costo.
// Una venta corregida rearma total = subtotal − descuento (sin recargo) y
// guarda gananciaNeta = subtotal − costo − comisión.
//
// En el ERP el recargo NUNCA está incluido en la línea. El caso "recargo ya
// incluido" que existe es el de la venta corregida: su total ya no lo trae
// aunque la columna conserve el de antes, y no puede contarse.
//
//   node --import ./scripts/alias-loader.mjs --test lib/reportes-ventas/rentabilidadProductos.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  repartirVenta,
  rentabilidadPorProducto,
  listasDeProductos,
  recargoDeLaVenta,
  MAX_POR_LISTA,
  ORDEN_PRODUCTOS,
} from "./rentabilidadProductos.js";

const r2 = (v) => Math.round(v * 100) / 100;

/** Una venta como la crea el POS. lineas: [nombre, cantidad, precio, costoUnitario, esServicio?] */
function ventaDelPos(lineas, { descuento = 0, recargo = 0, comisiones = [0] } = {}) {
  const detalles = lineas.map(([nombre, cantidad, precio, costo, esServicio = false]) => ({
    nombre,
    cantidad: String(cantidad),
    subtotal: (cantidad * precio).toFixed(2),
    precioCosto: costo.toFixed(2),
    esServicio,
  }));
  const subtotal = detalles.reduce((a, d) => a + Number(d.subtotal), 0);
  const costoTotal = lineas.reduce((a, [, c, , costo]) => a + c * costo, 0);
  const total = r2(subtotal - descuento + recargo);
  const comision = comisiones.reduce((a, c) => a + c, 0);
  return {
    subtotal: subtotal.toFixed(2),
    descuento: descuento.toFixed(2),
    recargoPagoImporte: recargo ? recargo.toFixed(2) : null,
    corregida: false,
    total: total.toFixed(2),
    comisionBancaria: comision.toFixed(2),
    gananciaNeta: r2(total - comision - costoTotal).toFixed(2),
    detalles,
  };
}

/** La misma venta después de pasar por corregir: sin recargo en el total. */
function corregida(venta) {
  const subtotal = Number(venta.subtotal);
  const costo = venta.detalles.reduce((a, d) => a + Number(d.precioCosto) * Number(d.cantidad), 0);
  return {
    ...venta,
    corregida: true,
    total: (subtotal - Number(venta.descuento)).toFixed(2),
    gananciaNeta: r2(subtotal - costo - Number(venta.comisionBancaria)).toFixed(2),
  };
}

const suma = (xs, k) => xs.reduce((a, x) => a + x[k], 0);

test("sin recargo: lo cobrado es la línea y la ganancia es venta − costo", () => {
  const [a] = repartirVenta(ventaDelPos([["Yerba", 2, 3000, 2000]]));
  assert.equal(a.cobrado, 6000);
  assert.equal(a.recargo, 0);
  assert.equal(a.comision, 0);
  assert.equal(a.ganancia, 2000);
});

test("recargo aparte: se reparte por peso y lo cobrado suma el total de la venta", () => {
  const v = ventaDelPos([["Yerba", 1, 6000, 4000], ["Azúcar", 1, 4000, 3000]], { recargo: 1000, comisiones: [550] });
  const [yerba, azucar] = repartirVenta(v);
  assert.equal(yerba.recargo, 600);
  assert.equal(azucar.recargo, 400);
  assert.equal(yerba.comision, 330);
  assert.equal(azucar.comision, 220);
  assert.equal(r2(suma([yerba, azucar], "cobrado")), Number(v.total));
  // 6000 + 600 − 330 − 4000
  assert.equal(r2(yerba.ganancia), 2270);
});

test("recargo ya incluido en el total por una corrección: no se cuenta dos veces", () => {
  const original = ventaDelPos([["Yerba", 1, 6000, 4000]], { recargo: 1000, comisiones: [300] });
  const v = corregida(original);
  assert.equal(v.recargoPagoImporte, "1000.00", "la columna conserva el recargo de antes");
  assert.equal(recargoDeLaVenta(v), 0);
  const [yerba] = repartirVenta(v);
  assert.equal(yerba.recargo, 0);
  assert.equal(yerba.cobrado, Number(v.total));
});

// La corrección SIMPLE (`app/api/pos-ventas/corregir-simple/[id]`) cambia
// cliente, observaciones o referencia y marca `corregida: true`, pero no toca
// total, subtotal ni recargo. Medido con la caja el 2026-12-03: crédito con
// 10 % de recargo, subtotal 5.300, total 5.830, y después una corrección simple.
/** La misma venta después de una corrección simple: solo cambia la marca. */
function corregidaSimple(venta) {
  return { ...venta, corregida: true };
}

test("corrección simple: el recargo cobrado se sigue contando", () => {
  const v = corregidaSimple(ventaDelPos([["Chester 20", 1, 5300, 4998]], { recargo: 530, comisiones: [349.8] }));
  assert.equal(v.total, "5830.00");
  assert.equal(recargoDeLaVenta(v), 530);
  const [chester] = repartirVenta(v);
  assert.equal(chester.recargo, 530);
  assert.equal(r2(chester.cobrado), Number(v.total));
  // La ganancia de la línea es la ganancia neta de la venta: 5830 − 349,8 − 4998.
  assert.equal(r2(chester.ganancia), Number(v.gananciaNeta));
});

test("venta mixta: la comisión total de los dos pagos se reparte igual", () => {
  // Efectivo sin comisión + crédito con 480 de comisión.
  const v = ventaDelPos([["Aceite", 3, 2000, 1500], ["Fideos", 2, 1000, 600]], { recargo: 400, comisiones: [0, 480] });
  const lineas = repartirVenta(v);
  assert.equal(r2(suma(lineas, "comision")), 480);
  assert.equal(r2(lineas[0].comision), 360); // 6000 de 8000
  assert.equal(r2(lineas[1].comision), 120);
});

test("comisión cero: ninguna línea carga comisión", () => {
  const lineas = repartirVenta(ventaDelPos([["Pan", 4, 500, 300], ["Leche", 1, 1200, 900]], { comisiones: [0] }));
  assert.ok(lineas.every((l) => l.comision === 0));
});

test("el descuento se reparte solo entre la mercadería, como lo calcula el POS", () => {
  const v = ventaDelPos([["Yerba", 1, 6000, 4000], ["Carga SUBE", 1, 4000, 4000, true]], { descuento: 600 });
  const [yerba, carga] = repartirVenta(v);
  assert.equal(yerba.descuento, 600);
  assert.equal(carga.descuento, 0);
  assert.equal(r2(yerba.cobrado + carga.cobrado), Number(v.total));
});

test("control: la suma de las ganancias da la ganancia neta del resumen", () => {
  const ventas = [
    ventaDelPos([["Yerba", 1, 6000, 4000], ["Azúcar", 1, 4000, 3000]], { recargo: 1000, comisiones: [550] }),
    ventaDelPos([["Yerba", 2, 6000, 4000]], { descuento: 1200 }),
    ventaDelPos([["Aceite", 3, 2000, 1500], ["Fideos", 2, 1000, 600]], { recargo: 400, comisiones: [0, 480] }),
    ventaDelPos([["Pan", 7, 333.33, 250]], { comisiones: [17.5] }),
    corregida(ventaDelPos([["Fideos", 5, 1000, 600]], { recargo: 250, comisiones: [80] })),
  ];
  const productos = rentabilidadPorProducto(ventas);
  const gananciaNeta = ventas.reduce((a, v) => a + Number(v.gananciaNeta), 0);
  assert.ok(Math.abs(suma(productos, "ganancia") - gananciaNeta) < 0.05, `${suma(productos, "ganancia")} contra ${gananciaNeta}`);
});

test("control: en una corregida con descuento falta exactamente el descuento (la diferencia conocida)", () => {
  const v = corregida(ventaDelPos([["Yerba", 2, 6000, 4000]], { descuento: 1200, comisiones: [100] }));
  const [p] = rentabilidadPorProducto([v]);
  assert.equal(r2(Number(v.gananciaNeta) - p.ganancia), 1200);
});

test("margen = ganancia / lo cobrado, y cuenta ventas distintas", () => {
  const ventas = [
    ventaDelPos([["Yerba", 1, 6000, 4000], ["Yerba", 1, 6000, 4000]]),
    ventaDelPos([["Yerba", 1, 6000, 4000]], { recargo: 600, comisiones: [300] }),
  ];
  const [yerba] = rentabilidadPorProducto(ventas);
  assert.equal(yerba.ventas, 2, "dos renglones en una venta son una venta");
  assert.equal(yerba.cobrado, 18600);
  assert.equal(yerba.ganancia, 18600 - 300 - 12000);
  assert.equal(r2(yerba.margen), r2((6300 / 18600) * 100));
});

test("listas: más vendidos por total; las de margen sin los de una sola venta, y la pérdida primero", () => {
  const p = (nombre, totalVenta, margen, ventas = 2) => ({ nombre, totalVenta, margen, ventas });
  const listas = listasDeProductos([
    p("A", 500, 10), p("B", 900, -5), p("C", 100, 40, 1), p("D", 300, 25), p("E", 50, null),
  ]);
  assert.deepEqual(listas[ORDEN_PRODUCTOS.VENDIDOS].map((x) => x.nombre), ["B", "A", "D", "C", "E"]);
  assert.deepEqual(listas[ORDEN_PRODUCTOS.MENOS_MARGEN].map((x) => x.nombre), ["B", "A", "D"]);
  assert.deepEqual(listas[ORDEN_PRODUCTOS.MAS_MARGEN].map((x) => x.nombre), ["D", "A", "B"]);
});

test("listas: muestran como mucho 20, de entre todos los productos del período", () => {
  // 30 productos: los de margen más bajo NO están entre los 20 más vendidos.
  const productos = Array.from({ length: 30 }, (_, i) => ({ nombre: `P${String(i).padStart(2, "0")}`, totalVenta: 1000 - i, margen: 30 - i, ventas: 3 }));
  const listas = listasDeProductos(productos);
  assert.equal(MAX_POR_LISTA, 20);
  for (const l of Object.values(listas)) assert.equal(l.length, 20);
  assert.equal(listas[ORDEN_PRODUCTOS.MENOS_MARGEN][0].nombre, "P29", "la lista de margen salió solo de los más vendidos");
});
