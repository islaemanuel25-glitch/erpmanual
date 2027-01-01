// LO QUE LA RECEPCIÓN DICE ES CIERTO: EL PRECIO QUE SUBIÓ, LAS CANTIDADES CON SU
// UNIDAD Y LA GANANCIA QUE ES LA RESTA DE LO QUE SE VE (2026-12-30).
//
//   node --import ./scripts/alias-loader.mjs --test components/compras-proveedor/recibirLoQueDice.test.mjs
//
// Los precios son los del #1227 (MAGISTRAL) y las ganancias las del #1267 y del
// #473, leídas en la pantalla. De esos dos pedidos se sabe el total y no renglón
// por renglón: acá va uno solo que arrastra el mismo redondeo.

import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import HojaCerrarRecepcion from "./HojaCerrarRecepcion.jsx";
import HojaCorregirLinea from "./HojaCorregirLinea.jsx";
import ListaDeLaFactura from "./ListaDeLaFactura.jsx";
import TarjetaLineaFactura from "./TarjetaLineaFactura.jsx";
import { filasDeConciliacion } from "@/lib/compras-proveedor/comprobante/filasDeConciliacion";
import { cuentaDelCierre } from "@/lib/compras-proveedor/cuentaDelCierre";
import { gananciaDelDeposito, textoDeLaGanancia } from "@/lib/compras-proveedor/gananciaDelDeposito";
import { opcionesDeFiltro } from "@/lib/compras-proveedor/estadoDeLineaFacturada";
import { textoDeSinProductoDelChat } from "@/lib/compras-proveedor/recepcion/renglonDividido";
import { renglonesDeLaTarjeta, textoDeLoFacturado, textoDeLoPedido } from "@/lib/compras-proveedor/tarjetaDeRecepcion";

const aLaVista = (el) =>
  renderToStaticMarkup(el).replace(/<[^>]*>/g, " ").replace(/&nbsp;| /g, " ").replace(/\s+/g, " ");

/** Una fila por el camino de la conciliación. */
const filaDe = ({ detalle = {}, linea = {} } = {}) => {
  const det = {
    id: 5, cantidad: 12, unidad: "UNIDAD", precioCosto: 2290.14, costoMaestroHoy: 2290.14, nombre: "MAGISTRAL 300ml MARINA",
    productoBaseId: 900, factorPack: 1, ...detalle,
  };
  return filasDeConciliacion({
    comprobantes: [{ id: 1, estado: "CARGADO", lineas: [{ id: 7, orden: 1, textoCrudo: "MAGISTRAL", cantidad: 12, costoFinalRenglon: 27481.68, costoFinalUnitario: 2290.14, pedidoDetalleId: 5, productoLocalId: 77, pedidoDetalle: det, ...linea }] }],
    detalles: [det],
  }).grupos[0].filas[0];
};

test("#1227 · MAGISTRAL: tenías $1.800,00, la factura trae $2.290,14: subió 27,2 %, en la tarjeta y en Corregir", () => {
  // El pedido nació de la factura, así que su costo es el del papel; el del
  // catálogo se movió después. `catalogoMovido` y `costoMaestroHoy` lo dicen.
  const fila = { ...filaDe(), costoFactura: 2290.14, costoCatalogo: 2290.14, costoMaestroHoy: 1800, catalogoMovido: true };
  const { erp } = renglonesDeLaTarjeta(fila);
  assert.equal(Math.round(erp.variacion * 10) / 10, 27.2);
  assert.match(aLaVista(React.createElement(TarjetaLineaFactura, { fila })), /\$ ?1\.800,00/);
  const hoja = aLaVista(React.createElement(HojaCorregirLinea, { fila, abierta: true }));
  assert.match(hoja, /El precio subió 27,2 %/);
  assert.match(hoja, /Tenías \$ ?1\.800,00/);
  assert.match(hoja, /la factura trae \$ ?2\.290,14/);
  assert.doesNotMatch(hoja, /0,0 %/);
});

test("sin movimiento del catálogo, el costo del ERP sigue siendo el del pedido", () => {
  const fila = { ...filaDe(), costoFactura: 2290.14, costoCatalogo: 2000, costoMaestroHoy: 1800, catalogoMovido: false };
  assert.equal(Math.round(renglonesDeLaTarjeta(fila).erp.variacion * 10) / 10, 14.5);
});

test("lo pedido y lo facturado dicen de qué son", () => {
  const bultos = (cantidadPedida) => ({ cantidadPedida, unidadPedido: "BULTO" });
  assert.equal(textoDeLoPedido(bultos(1)), "1 bulto");
  assert.equal(textoDeLoPedido(bultos(2)), "2 bultos");
  assert.equal(textoDeLoPedido({ cantidadPedida: 90, unidadPedido: "UNIDAD" }), "90 unidades");
  assert.match(textoDeLoPedido({ cantidadPedida: 14.13, unidadPedido: "UNIDAD", recibeEnKilos: true }), /14,13 ?kg/);
  const fila = filaDe();
  assert.equal(textoDeLoFacturado(fila), "12 unidades");
  assert.match(aLaVista(React.createElement(HojaCorregirLinea, { fila, abierta: true })), /Pediste 12 unidades · la factura dice 12 unidades/i);
});

test("el filtro dice «Distintas», y trae y cuenta lo mismo", () => {
  const distinta = { ...filaDe(), costoCatalogo: 1500, revisada: true };
  const [todas, distintas] = opcionesDeFiltro([filaDe(), distinta]);
  assert.equal(todas.cantidad, 2);
  assert.equal(distintas.texto, "Distintas");
  assert.equal(distintas.clave, "revisar");
});

/** Un renglón cuyo precio por unidad quedó redondeado: arrastra `desvio`. */
const conRedondeo = ({ papel, ganancia, desvio, cantidad = 24 }) => ({
  ...filaDe(), cantidad, cantidadPedida: cantidad, importeDelPapel: papel, subtotal: papel,
  costoFactura: (papel + desvio) / cantidad, costoCatalogo: (papel + ganancia) / cantidad,
});

for (const [pedido, papel, ganancia, desvio, antes] of [["#1267", 250000, 16930.84, -0.12, "16.930,96"], ["#473", 90000, 2444.29, 0.22, "2.444,07"]]) {
  test(`${pedido} · la ganancia es la resta de los dos números que se ven`, () => {
    const filas = [conRedondeo({ papel, ganancia, desvio })];
    const c = gananciaDelDeposito(filas, { totalDelPapel: papel });
    assert.equal(c.ganancia, ganancia);
    assert.equal(Math.round((c.interno - c.factura) * 100) / 100, c.ganancia);
    const t = aLaVista(React.createElement(ListaDeLaFactura, { comprobante: { id: 1, estado: "CARGADO" }, filas, totalDelPapel: papel, onCorregir() {}, onCoincide() {} }));
    assert.ok(t.includes(ganancia.toLocaleString("es-AR", { minimumFractionDigits: 2 })), t);
    assert.ok(!t.includes(antes));
  });
}

test("con más de un peso de diferencia, o con un producto afuera, la ganancia da lo mismo que antes", () => {
  const f = conRedondeo({ papel: 250000, ganancia: 16930.84, desvio: -0.12 });
  // El papel trae además una percepción: no es redondeo.
  const conPercepcion = gananciaDelDeposito([f], { totalDelPapel: 262386.53 });
  assert.equal(conPercepcion.esLaResta, false);
  assert.equal(Math.round(conPercepcion.ganancia * 100), 1693096);
  const suelto = { ...f, lineaId: 8, pedidoDetalleId: null, productoLocalId: null, costoCatalogo: null, importeDelPapel: 5000, subtotal: 5000 };
  const conUnoAfuera = gananciaDelDeposito([f, suelto], { totalDelPapel: 255000 });
  assert.equal(conUnoAfuera.esLaResta, false);
  assert.equal(Math.round(conUnoAfuera.ganancia * 100), 1693096);
  assert.match(textoDeLaGanancia(conUnoAfuera), /El otro no tiene producto elegido \(\$ ?5\.000,00\)\./);
  // Con producto y sin precio, lo de siempre; y con los dos motivos, cada uno.
  const sinPrecio = { ...suelto, lineaId: 9, pedidoDetalleId: 6, productoLocalId: 78 };
  assert.match(textoDeLaGanancia(gananciaDelDeposito([f, sinPrecio])), /El otro no tiene tu precio cargado/);
  assert.match(textoDeLaGanancia(gananciaDelDeposito([f, suelto, { ...suelto, lineaId: 10 }])), /Los otros 2 no tienen producto elegido/);
  assert.match(textoDeLaGanancia(gananciaDelDeposito([f, suelto, sinPrecio])), /Uno no tiene producto elegido .* Uno no tiene tu precio cargado/);
});

test("la ventana de cierre dice qué pasa con cada cosa que queda a medias, y solo si la hay", () => {
  const cierre = (filas) => aLaVista(React.createElement(HojaCerrarRecepcion, { abierta: true, filas, cuenta: cuentaDelCierre({ grupos: [{ comprobante: { id: 1, totalAPagar: 27481.68 }, filas }] }), contados: {} }));
  const igual = { ...filaDe(), revisada: true, costoFactura: 2290.14 };
  assert.doesNotMatch(cierre([igual]), /queda como está|no entra al stock, aunque/);
  const conPrecio = { ...igual, revisada: true, costoCatalogo: 2200, costoMaestroHoy: 2200 };
  assert.match(cierre([conPrecio]), /En ese producto tu costo queda como está\./);
  assert.match(cierre([conPrecio, { ...conPrecio, lineaId: 8, pedidoDetalleId: 6, productoLocalId: 78 }]), /En esos productos tu costo queda como está\./);
  const sinProducto = { ...igual, pedidoDetalleId: null, productoLocalId: null, costoCatalogo: null };
  assert.match(cierre([sinProducto]), /Lo que no tiene producto no entra al stock, aunque se paga\./);
});

// ── LOS TEXTOS DE CORREGIR Y EL AVISO QUE FRENA (2026-12-30) ─────────────

const hojaDe = (fila) => aLaVista(React.createElement(HojaCorregirLinea, { fila, abierta: true, onCorregirPapel() {} }));

test("un bulto de 1 se dice «unidades», en la frase y en el rótulo del campo", () => {
  const deUno = { ...filaDe(), unidadPedido: "BULTO", factorPack: 1, cantidadPedida: 21, cantidad: 21 };
  assert.equal(textoDeLoPedido(deUno), "21 unidades");
  const hoja = hojaDe(deUno);
  assert.match(hoja, /la factura dice 21 unidades/i);
  assert.doesNotMatch(hoja, /\d+ bultos?\b|Bultos/);
  assert.equal(textoDeLoPedido({ ...deUno, factorPack: 6 }), "21 bultos");
});

test("el porcentaje se dice una sola vez, en el título, y no al revés abajo", () => {
  const hoja = hojaDe({ ...filaDe(), costoFactura: 2290.14, costoCatalogo: 2290.14, costoMaestroHoy: 2053.93, catalogoMovido: true });
  assert.match(hoja, /El precio subió 11,5 %/);
  assert.equal(hoja.match(/\d+,\d %/g).length, 1, hoja);
});

test("#473 · el importe del papel sin impuestos dice que lo es, y cuánto es con impuestos", () => {
  const fila = { ...filaDe(), importeDelPapel: 46578.96, correccionDelPapel: { comprobanteId: 1, orden: 1, cantidad: 12, importe: 37563.68, corregidoAMano: false } };
  const hoja = hojaDe(fila);
  assert.match(hoja, /Importe sin impuestos/);
  assert.match(hoja, /Con impuestos: \$ ?46\.578,96/);
  const iguales = hojaDe({ ...fila, importeDelPapel: 37563.68 });
  assert.doesNotMatch(iguales, /impuestos/);
});

test("#1227 · el aviso que frena nombra «Dividir renglón» solo si ese renglón se puede dividir", () => {
  const combo = { ...filaDe(), productoLocalId: null, pedidoDetalleId: null, correccionDelPapel: { comprobanteId: 1, orden: 3, cantidad: 4, importe: 94818.44 } };
  const renglones = [{ comprobanteId: 1, orden: 3, descripcion: "COMBO PANTENE + SECRET" }];
  const aviso = (o) => textoDeSinProductoDelChat(renglones, { filas: [combo], ...o });
  assert.equal(aviso({ sinPedidoPrevio: true }), "Antes de recibir, elegí el producto de «COMBO PANTENE + SECRET» en Corregir, tocá «Dividir renglón» si trae varios productos, o marcá que no vino.");
  assert.doesNotMatch(aviso({ sinPedidoPrevio: false }), /Dividir/);
});
