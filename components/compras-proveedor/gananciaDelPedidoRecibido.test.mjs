// "GANÁS" ES LA RESTA DE LOS DOS IMPORTES QUE SE VEN ARRIBA (2026-12-31).
//
//   node --import ./scripts/alias-loader.mjs --test components/compras-proveedor/gananciaDelPedidoRecibido.test.mjs
//
// 3 pagas a $21.000 y 1 de regalo, con tu precio en $20.000, ya recibidas: decía
// "Te facturó 63.000", "A tus precios vale 80.000" y "Ganás −$4.000,00 … 5,0 %".
//
// Las filas tienen los campos y los valores que deja la conciliación de ese caso
// ya cerrado; la cuenta, con las filas de la base, está en la sección G de
// `scripts/pruebas-db/costoConRegalo.mjs`.

import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import PedidoRecibido from "./PedidoRecibido.jsx";
import { formatearMoneda } from "@/lib/moneda";

const plano = (html) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

const linea = {
  productoLocalId: 10,
  pedidoDetalleId: 20,
  producto: "PELOTA",
  unidad: null,
  unidadPedido: "UNIDAD",
  factorPack: null,
  cantidadPedida: 4,
  cantidadRecibida: 4,
  unidadesSueltas: 0,
  unidadesFisicas: 4,
  costoCatalogo: 20000,
};
const cuenta = { plata: 63000, pagas: 3, regalo: 1, regaloDelPapel: 1, costoDelPago: 21000, unidadesPorCosto: 1, porCantidad: 1, enKilos: false, deRegalo: 1, costo: 15750, porUnidad: 15750 };
const pago = { ...linea, lineaId: 1, cantidad: 3, costoFactura: 21000, importeDelPapel: 63000, costoConRegalo: cuenta };
const regalo = { ...linea, lineaId: 2, cantidad: 1, bonificado: true, costoFactura: null, importeDelPapel: 0, delPago: cuenta };

const dibujar = (filas, totalDelPapel) =>
  plano(
    renderToStaticMarkup(
      React.createElement(PedidoRecibido, {
        pedido: { id: 1, estado: "RECIBIDO", detalles: [], proveedor: { nombre: "Dyssa" } },
        filas,
        totalDelPapel,
        conciliacion: { grupos: [{ comprobante: { id: 1 }, filas }] },
        comprobante: { id: 1, estado: "CARGADO" },
      })
    )
  );

test("CON REGALO: 80.000 − 63.000 = 17.000, y el porcentaje con su signo", () => {
  const texto = dibujar([pago, regalo], 63000);
  assert.match(texto, /Te facturó Dyssa \$ ?63\.000,00 A tus precios vale \$ ?80\.000,00/);
  assert.ok(texto.includes(`Ganás ${formatearMoneda(17000)}`), texto);
  assert.match(texto, /con esta compra : 21,3 %|con esta compra: 21,3 %/);
});

test("PERDIENDO, EL PORCENTAJE LLEVA EL MENOS", () => {
  const texto = dibujar([{ ...pago, costoConRegalo: null, cantidadRecibida: 3, unidadesFisicas: 3 }], 63000);
  assert.ok(texto.includes(`Ganás ${formatearMoneda(-3000)}`), texto);
  assert.match(texto, /con esta compra: −5,0 %/);
});

test("SI EL PAPEL COBRA MÁS QUE LO QUE SE COMPARA, EL IMPORTE QUE SE RESTA ESTÁ A LA VISTA", () => {
  // Una percepción de $1.000 en el total.
  const conPercepcion = dibujar([pago, regalo], 64000);
  assert.ok(conPercepcion.includes(`De eso, lo que se compara ${formatearMoneda(63000)} A tus precios vale ${formatearMoneda(80000)}`), conPercepcion);
  assert.ok(conPercepcion.includes(`Ganás ${formatearMoneda(17000)}`));
  // Y un producto pago sin tu precio: queda afuera y se dice.
  const otro = { ...linea, lineaId: 3, productoLocalId: 11, pedidoDetalleId: 21, cantidad: 4, costoFactura: 500, importeDelPapel: 2000, costoCatalogo: null };
  const conAfuera = dibujar([pago, regalo, otro], 65000);
  assert.ok(conAfuera.includes(`De eso, lo que se compara ${formatearMoneda(63000)}`), conAfuera);
  assert.ok(conAfuera.includes(`El otro no tiene tu precio cargado (${formatearMoneda(2000)})`), conAfuera);
  assert.ok(!dibujar([pago, regalo], 63000).includes("De eso, lo que se compara"), "sin diferencia no se repite el importe");
});
