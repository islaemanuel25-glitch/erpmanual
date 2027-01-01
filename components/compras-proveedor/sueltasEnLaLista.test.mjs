// SIN FACTURA, LAS SUELTAS CONTADAS SE VEN EN LA LISTA (2027-01-01).
//
// Gaseosa por pack de 6: con 2 bultos y 3 sueltas decía "2 PACK x6 · falta 1", y
// con 0 y 5, "0 · $11.625,00".

import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { aplanarDetalles } from "@/lib/compras-proveedor/comprobante/analisisDeComprobante";
import { filaSinPapel, filasDeConciliacion } from "@/lib/compras-proveedor/comprobante/filasDeConciliacion";
import { filasDeLaTabla } from "@/lib/compras-proveedor/recepcion/listaDeLaRecepcion";
import TablaDeLaRecepcion from "./TablaDeLaRecepcion.jsx";
import TarjetaLineaFactura from "./TarjetaLineaFactura.jsx";

const detalle = ({ pedidas, unidad = "BULTO", contado = {} }) =>
  filasDeConciliacion({
    comprobantes: [],
    detalles: aplanarDetalles([{
      id: 1, cantidad: pedidas, unidad, precioCosto: 13950, cantidadRecibida: null, unidadesSueltas: null, unidadesFisicas: null, kgRecibidos: null,
      motivoPrincipal: null, motivoDetalle: null, ...contado,
      producto: { id: 11, baseId: 21, base: { id: 21, nombre: "Gaseosa", factor_pack: 6, precio_costo: 13950, es_combo: false } },
    }]),
  }).sinComprobante[0];

const texto = (el) => renderToStaticMarkup(el).replace(/<[^>]*>/g, " ").replace(/\u00a0/g, " ").replace(/\s+/g, " ");

/** Lo que dice cada una de las tres listas de la misma fila. */
const enLasTres = (fila) => ({
  tabla: texto(React.createElement(TablaDeLaRecepcion, {
    items: filasDeLaTabla({ visibles: [fila] }), sinPapel: true, corregida: () => false, yaRevisada: () => false, onCorregir() {}, onCoincide() {}, ocupadas: {},
  })),
  tarjeta: texto(React.createElement(TarjetaLineaFactura, { fila })),
  revisada: texto(React.createElement(TarjetaLineaFactura, { fila, revisada: true })),
});

const contando = (bultos, sueltas, pedidas = 3) =>
  filaSinPapel(detalle({ pedidas }), { cantidadRecibida: bultos, unidadesSueltas: sueltas, unidadesFisicas: bultos * 6 + sueltas });

for (const [nombre, fila, cantidad, total, diferencia] of [
  ["2 bultos y 3 sueltas de 3", contando(2, 3), "2 PACK x6 y 3 u", "$34.875,00", "falta 3 u"],
  ["0 y 5 de 3", contando(0, 5), "5 u", "$11.625,00", "falta 2 PACK x6 y 1 u"],
  ["de más, bultos y sueltas", contando(5, 2), "5 PACK x6 y 2 u", "$74.400,00", "sobra 2 PACK x6 y 2 u"],
  ["sueltas que completan lo pedido", contando(2, 6), "3 PACK x6", "$41.850,00", null],
  ["una suelta de más", contando(3, 1), "3 PACK x6 y 1 u", "$44.175,00", "sobra 1 u"],
  ["contado otra vez, sin las sueltas de antes", filaSinPapel(detalle({ pedidas: 3, contado: { cantidadRecibida: 3, unidadesSueltas: 5, unidadesFisicas: 23 } }), { cantidadRecibida: 2, unidadesSueltas: 3, unidadesFisicas: 15 }), "2 PACK x6 y 3 u", "$34.875,00", "falta 3 u"],
]) {
  test(`${nombre}: ${cantidad}${diferencia ? ` · ${diferencia}` : ""}, en la tabla, la tarjeta y los revisados`, () => {
    const dicen = enLasTres(fila);
    for (const [donde, t] of Object.entries(dicen)) {
      assert.ok(t.includes(cantidad), `${donde}: ${t}`);
      assert.ok(t.replace(/\$ /g, "$").includes(total), `${donde}, el importe: ${t}`);
    }
    for (const t of [dicen.tabla, dicen.tarjeta]) {
      if (diferencia) assert.ok(t.includes(diferencia), t);
      else assert.doesNotMatch(t, /falta|sobra/, t);
    }
  });
}

test("bultos justos: la diferencia en número, y los tres dicen la presentación", () => {
  const justos = enLasTres(contando(2, 0));
  assert.match(justos.tabla, /2 PACK x6 falta 1 /);
  assert.match(justos.tarjeta, /2 PACK x6 falta 1 /);
  assert.match(justos.revisada, /2 PACK x6 · \$/);
  assert.doesNotMatch(enLasTres(contando(3, 0)).tarjeta, /falta|sobra/);
});
