// Candados del qué y el porqué de un producto con pérdida (2026-12-03).
//
// Las ventas tienen la forma que les da `app/api/reportes-ventas/general/route.js`
// con su select, sobre lo que guarda el POS (`app/api/pos-ventas/crear/route.js`):
//   · la línea es precio × cantidad, con la oferta ya aplicada en `precio` y el
//     precio sin oferta en `precioNormal` (sin oferta, los dos iguales);
//   · total = subtotal − descuento + recargo, comisionBancaria = suma de pagos;
//   · los pagos con medio, monto, comisión y neto, como `VentaPago`.
// Las versiones del Libro de Costos tienen la forma que devuelve Prisma:
// `version` BigInt, `instante` y `dia` Date, `precioCosto` en texto (Decimal).
//
//   node --import ./scripts/alias-loader.mjs --test lib/reportes-ventas/porQuePerdio.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";

import { rentabilidadPorProducto } from "./rentabilidadProductos.js";
import {
  explicarPerdidas,
  queLePaso,
  cadenaDeCosto,
  cadenasDesdeElLibro,
  fichasAConsultar,
  QUE_PERDIDA,
  UMBRAL_COSTO_SOSPECHOSO,
} from "./porQuePerdio.js";

const r2 = (v) => Math.round(v * 100) / 100;
let siguienteVenta = 1;

/**
 * Una venta como la guarda el POS. lineas: { nombre, cantidad, precio, costo,
 * lista?, oferta?, base? }. `lista` es el precio sin oferta.
 */
function venta(lineas, { fecha = "2026-11-30T15:00:00.000Z", descuento = 0, recargo = 0, medio = "EFECTIVO", comision = 0 } = {}) {
  const detalles = lineas.map((l) => ({
    nombre: l.nombre,
    cantidad: String(l.cantidad),
    precio: l.precio.toFixed(2),
    subtotal: (l.cantidad * l.precio).toFixed(2),
    precioCosto: l.costo.toFixed(2),
    ganancia: "0.00",
    esServicio: false,
    productoBaseId: l.base ?? 100,
    precioNormal: (l.lista ?? l.precio).toFixed(2),
    ofertaId: l.oferta ? 7 : null,
    ofertaNombre: l.oferta ? "2x1 efectivo" : null,
  }));
  const subtotal = detalles.reduce((a, d) => a + Number(d.subtotal), 0);
  const costo = lineas.reduce((a, l) => a + l.cantidad * l.costo, 0);
  const total = r2(subtotal - descuento + recargo);
  return {
    id: siguienteVenta++,
    fecha: new Date(fecha),
    subtotal: subtotal.toFixed(2),
    descuento: descuento.toFixed(2),
    recargoPagoImporte: recargo ? recargo.toFixed(2) : null,
    recargoPagoMedio: recargo ? medio : null,
    corregida: false,
    total: total.toFixed(2),
    comisionBancaria: comision.toFixed(2),
    gananciaNeta: r2(total - comision - costo).toFixed(2),
    formaPago: medio.toLowerCase(),
    esFiado: false,
    pagos: [{ medio, monto: total.toFixed(2), comision: comision.toFixed(2), neto: r2(total - comision).toFixed(2) }],
    detalles,
  };
}

/** Una versión del libro como la devuelve Prisma. */
let siguienteVersion = 1n;
function version({ instante, precioCosto, tipo = "CAMBIO", productoBaseId = 100 }) {
  return {
    productoBaseId,
    version: siguienteVersion++,
    tipo,
    instante: new Date(instante),
    dia: new Date(`${instante.slice(0, 10)}T00:00:00.000Z`),
    precioCosto: precioCosto == null ? null : precioCosto.toFixed(2),
  };
}

/**
 * Lo que hace la ruta: productos, cadenas del libro y explicación. Al libro se
 * le pasan TODAS las versiones del caso, también las de fichas que la ruta no
 * pediría: así se prueba que cada línea lee la cadena de su ficha.
 */
function explicar(ventas, { base = [] } = {}) {
  const productos = rentabilidadPorProducto(ventas);
  return explicarPerdidas(ventas, productos, cadenasDesdeElLibro(base));
}

// ── EL QUÉ ────────────────────────────────────────────────────────────────

test("con ganancia cero o positiva no hay explicación", () => {
  const e = explicar([venta([{ nombre: "Yerba", cantidad: 2, precio: 3000, costo: 2000 }])]);
  assert.equal(e.size, 0);
  assert.equal(queLePaso({ ganancia: 0, cantidad: 1, totalVenta: 1, totalCosto: 1 }), null);
});

test("debajo del costo, sin motivo que el ERP sepa: solo el qué, con precio y costo promedio", () => {
  // Precio de lista 2000, costo 2100: no hay oferta, no hay libro, y el costo no
  // llega al doble de la lista.
  const e = explicar([
    venta([{ nombre: "Pancho", cantidad: 2, precio: 2000, costo: 2100 }]),
    venta([{ nombre: "Pancho", cantidad: 1, precio: 2000, costo: 2100 }]),
  ]);
  const p = e.get("Pancho");
  assert.equal(p.que, QUE_PERDIDA.DEBAJO_DEL_COSTO);
  assert.equal(p.porque, null);
  assert.equal(p.texto, "Vendido debajo del costo (precio $ 2.000,00, costo $ 2.100,00).");
});

test("el precio del qué es con el descuento restado y sin el recargo", () => {
  // 1000 − 150 de descuento = 850 por unidad, contra 900 de costo. El recargo
  // de 200 no entra en el precio.
  const e = explicar([venta([{ nombre: "Queso", cantidad: 1, precio: 1000, costo: 900 }], { descuento: 150, recargo: 200, medio: "CREDITO", comision: 0 })]);
  // Con el recargo la ganancia queda 1000 − 150 + 200 − 900 = 150: no hay pérdida.
  assert.equal(e.size, 0);
  const e2 = explicar([venta([{ nombre: "Queso", cantidad: 1, precio: 1000, costo: 900 }], { descuento: 150, recargo: 20, medio: "CREDITO", comision: 0 })]);
  assert.equal(e2.get("Queso").texto, "Vendido debajo del costo (precio $ 850,00, costo $ 900,00).");
});

test("el descuento se comió la ganancia: cuenta en cuántas ventas hubo", () => {
  // 1000 − 50 = 950 cubre el costo de 900; la comisión de 80 lo deja en −30, y
  // sin el descuento daba +20.
  const e = explicar([
    venta([{ nombre: "Fernet", cantidad: 1, precio: 1000, costo: 900 }], { descuento: 50, medio: "DEBITO", comision: 80 }),
    venta([{ nombre: "Fernet", cantidad: 1, precio: 1000, costo: 900 }], { descuento: 50, medio: "DEBITO", comision: 80 }),
    // Sin descuento, también con pérdida: no cuenta como venta con descuento.
    venta([{ nombre: "Fernet", cantidad: 1, precio: 1000, costo: 900 }], { medio: "DEBITO", comision: 110 }),
  ]);
  const p = e.get("Fernet");
  assert.equal(p.que, QUE_PERDIDA.DESCUENTO);
  assert.equal(p.texto, "El descuento se comió la ganancia: se aplicaron descuentos en 2 ventas.");
});

test("la comisión se comió la ganancia: crédito sin recargo", () => {
  const e = explicar([venta([{ nombre: "Vino", cantidad: 1, precio: 1000, costo: 950 }], { medio: "CREDITO", comision: 80 })]);
  const p = e.get("Vino");
  assert.equal(p.que, QUE_PERDIDA.COMISION);
  assert.equal(p.texto, "La comisión se comió la ganancia: se cobró con Crédito sin recargo.");
});

test("la comisión se comió la ganancia: el recargo no la cubre", () => {
  const e = explicar([venta([{ nombre: "Vino", cantidad: 1, precio: 1000, costo: 950 }], { medio: "CREDITO", recargo: 20, comision: 80 })]);
  assert.equal(e.get("Vino").texto, "La comisión se comió la ganancia: el recargo de Crédito no cubre la comisión.");
});

test("la comisión nombra el medio que más comisión le cobró al producto", () => {
  const e = explicar([
    venta([{ nombre: "Vino", cantidad: 1, precio: 1000, costo: 990 }], { medio: "DEBITO", comision: 20 }),
    venta([{ nombre: "Vino", cantidad: 1, precio: 1000, costo: 990 }], { medio: "MERCADOPAGO", comision: 60 }),
  ]);
  assert.equal(e.get("Vino").texto, "La comisión se comió la ganancia: se cobró con Mercado Pago sin recargo.");
});

// ── EL PORQUÉ DE "DEBAJO DEL COSTO" ───────────────────────────────────────

test("se vendió en oferta", () => {
  const e = explicar([
    venta([{ nombre: "Coca", cantidad: 2, precio: 900, lista: 1200, costo: 1000, oferta: true }]),
  ]);
  assert.equal(e.get("Coca").texto, "Vendido debajo del costo (precio $ 900,00, costo $ 1.000,00): se vendió en oferta.");
});

test("subió el costo y el precio no se actualizó: la fecha y los dos costos, en la escala de la venta", () => {
  // La ficha es un pack de 10: el libro guarda el bulto (20.000 → 24.320) y la
  // venta es por unidad (2.432). La conversión es la proporción de ese día.
  const base = [
    version({ instante: "2026-11-01T12:00:00.000Z", precioCosto: 20000, tipo: "PUNTO_CERO" }),
    version({ instante: "2026-11-28T13:00:00.000Z", precioCosto: 24320 }),
  ];
  const e = explicar([venta([{ nombre: "Pancho", cantidad: 7, precio: 2000, costo: 2432 }], { fecha: "2026-11-30T15:00:00.000Z" })], { base });
  assert.equal(
    e.get("Pancho").texto,
    "Vendido debajo del costo (precio $ 2.000,00, costo $ 2.432,00): subió el costo el 28/11 (de $ 2.000,00 a $ 2.432,00) y el precio no se actualizó.",
  );
});

test("un aumento posterior a la venta no la explica", () => {
  const base = [
    version({ instante: "2026-11-01T12:00:00.000Z", precioCosto: 2100, tipo: "PUNTO_CERO" }),
    version({ instante: "2026-12-01T13:00:00.000Z", precioCosto: 2500 }),
  ];
  const e = explicar([venta([{ nombre: "Pancho", cantidad: 1, precio: 2000, costo: 2100 }], { fecha: "2026-11-30T15:00:00.000Z" })], { base });
  assert.equal(e.get("Pancho").porque, null);
});

test("se lee la historia de la ficha de la línea, no la de otra", () => {
  // La caja congela el costo desde la ficha (`mapasDeProductos.js`): un aumento
  // en otra ficha no explica esta venta.
  const base = [
    version({ instante: "2026-11-01T12:00:00.000Z", precioCosto: 1000, tipo: "PUNTO_CERO", productoBaseId: 100 }),
    version({ instante: "2026-11-20T12:00:00.000Z", precioCosto: 1100, productoBaseId: 100 }),
    version({ instante: "2026-11-01T12:00:00.000Z", precioCosto: 500, tipo: "PUNTO_CERO", productoBaseId: 200 }),
    version({ instante: "2026-11-25T12:00:00.000Z", precioCosto: 600, productoBaseId: 200 }),
  ];
  const e = explicar([venta([{ nombre: "Pan", cantidad: 1, precio: 1050, costo: 1100, base: 100 }])], { base });
  assert.match(e.get("Pan").texto, /subió el costo el 20\/11 \(de \$ 1\.000,00 a \$ 1\.100,00\)/);
});

test("el costo cargado parece mal: hoy el costo es otro, y no se lo llama aumento", () => {
  // Se cargó 10 veces el costo el 25/11 y se corrigió el 2/12. Un salto así no
  // es un aumento creíble: va a costo mal cargado, con el costo de hoy.
  const base = [
    version({ instante: "2026-11-01T12:00:00.000Z", precioCosto: 1000, tipo: "PUNTO_CERO" }),
    version({ instante: "2026-11-25T12:00:00.000Z", precioCosto: 10000 }),
    version({ instante: "2026-12-02T12:00:00.000Z", precioCosto: 1000 }),
  ];
  const e = explicar([venta([{ nombre: "Salame", cantidad: 1, precio: 1500, costo: 10000 }])], { base });
  assert.equal(
    e.get("Salame").texto,
    "Vendido debajo del costo (precio $ 1.500,00, costo $ 10.000,00): el costo cargado parece mal: hoy el costo es $ 1.000,00.",
  );
});

test("el costo cargado parece mal contra el precio de lista, sin libro: no se inventa el de hoy", () => {
  const e = explicar([venta([{ nombre: "Salame", cantidad: 1, precio: 1500, costo: 1500 * UMBRAL_COSTO_SOSPECHOSO + 1 }])]);
  assert.equal(e.get("Salame").porque, "el costo cargado parece mal");
});

test("causas distintas: se nombra la que perdió más plata y se agrega «y otras»", () => {
  const base = [
    version({ instante: "2026-11-01T12:00:00.000Z", precioCosto: 1000, tipo: "PUNTO_CERO" }),
    version({ instante: "2026-11-28T12:00:00.000Z", precioCosto: 1300 }),
  ];
  const e = explicar(
    [
      // En oferta: pierde 100 × 1.
      venta([{ nombre: "Leche", cantidad: 1, precio: 1200, lista: 1400, costo: 1300, oferta: true }]),
      // Sin oferta, después del aumento: pierde 100 × 5.
      venta([{ nombre: "Leche", cantidad: 5, precio: 1200, costo: 1300 }]),
    ],
    { base },
  );
  assert.match(e.get("Leche").porque, /^subió el costo el 28\/11 .* y otras$/);
});

// ── LAS PIEZAS ────────────────────────────────────────────────────────────

test("la cadena va en orden, se salta las versiones que no cambian el costo y las bajas", () => {
  const cadena = cadenaDeCosto([
    version({ instante: "2026-11-10T00:00:00.000Z", precioCosto: 150 }),
    version({ instante: "2026-11-01T00:00:00.000Z", precioCosto: 100, tipo: "PUNTO_CERO" }),
    // Un cambio de escala: otra versión, el mismo costo.
    version({ instante: "2026-11-05T00:00:00.000Z", precioCosto: 100 }),
    version({ instante: "2026-11-15T00:00:00.000Z", precioCosto: 150, tipo: "BAJA" }),
  ]);
  assert.deepEqual(cadena.map((p) => [p.dia, p.costo]), [["2026-11-01", 100], ["2026-11-10", 150]]);
});

test("al libro solo se le preguntan las fichas vendidas por debajo del costo y sin oferta", () => {
  const ventas = [
    venta([{ nombre: "A", cantidad: 1, precio: 900, costo: 1000, base: 11 }]),
    venta([{ nombre: "B", cantidad: 1, precio: 900, lista: 1100, costo: 1000, oferta: true, base: 12 }]),
    venta([{ nombre: "C", cantidad: 1, precio: 1100, costo: 1000, base: 13 }]),
  ];
  assert.deepEqual(fichasAConsultar(ventas, rentabilidadPorProducto(ventas)), [11]);
});
