// Candados de la caja de varios bultos (DAB #1104, 2026-12-16).
//
//   node --import ./scripts/alias-loader.mjs --test lib/compras-proveedor/comprobante/cajaDeBultos.test.mjs
//
// DAB factura el café La Virginia en cajas madre de 10 cajitas, y la cajita
// de 20 sobres es el bulto de la ficha. Las lecturas del motor eran tres
// —unidad, bulto, pack del papel— y ninguna pasaba del bulto: "5 a
// $67.355,70" ganaba "por el bulto de 20" con +905 % por la regla del triple,
// y con "X10" en el nombre no ganaba nadie.
//
// Los costos del ERP —$6.700 y $4.250 la cajita— son los del andamio de
// `scripts/pruebas-db/mcpEditarRenglonRecepcion.mjs`; los del papel son los del
// #1104 tal cual.

import { test } from "node:test";
import assert from "node:assert/strict";

import { analizarPrecioDeLinea } from "@/lib/compras-proveedor/comprobante/precioDeLinea";
import {
  CAJA_SOLO_POR_PRECIO_DESDE,
  UNIDAD,
  bultosPorCajaQueDiceElPapel,
  deducirUnidad,
  explicarVeredicto,
  lecturaElegida,
} from "@/lib/compras-proveedor/comprobante/unidadPorPrecio";
import { preguntaDeLectura } from "@/lib/compras-proveedor/comprobante/preguntaDeLectura";

const cajita = (costo) => ({ precio_costo: costo, factor_pack: 20, unidad_medida: "pack", modoCompraProveedor: "BULTO" });

/** Un renglón del papel con la forma que lee la recepción. */
function analizar({ texto, cantidad, unitario, subtotal = Math.round(cantidad * unitario * 100) / 100, producto }) {
  const linea = { orden: 1, textoCrudo: texto, cantidad, netoUnitario: unitario, subtotalImpreso: subtotal, costoFinalRenglon: subtotal, enQueViene: null };
  return analizarPrecioDeLinea({ linea, producto, proveedor: { nombre: "DAB" } });
}

test("#1104, 7 G: 5 CAJAS DE 10 CAJITAS = 50 BULTOS A $6.735,57, SUBTOTAL $336.778,50", () => {
  const r = analizar({ texto: "CAFE LA VIRGINIA 7G", cantidad: 5, unitario: 67355.7, subtotal: 336778.5, producto: cajita(6700) });
  assert.equal(r.unidad.unidad, UNIDAD.POR_PRESENTACION, "leía por el bulto de 20, +905 %");
  assert.equal(r.unidad.unidadesPorFacturada, 200);
  assert.equal(r.unidad.requiereDecision, false);
  const l = lecturaElegida(r.unidad);
  assert.equal(l.bultos, 50);
  assert.equal(l.bultos * 20, 1000, "1.000 sobres");
  assert.equal(l.costoPorBulto, 6735.57);
  assert.equal(Math.round(l.costoPorBulto * l.bultos * 100) / 100, 336778.5, "el subtotal del papel no cambia");
  assert.equal(r.precioAEscribir, 6735.57);
  assert.match(r.unidad.porque, /por la caja de 10 bultos \(\+0,5 %\)/);
  assert.match(r.unidad.porque, /cierra contra el subtotal impreso: 50 bultos a \$6\.735,57/);
  assert.equal(r.unidad.explicacion.frase, "DAB lo trae por caja de 10 bultos: 5 cajas de 10 bultos = 50 bultos de 20");
});

test("#1104, 5 G: 7 CAJAS DE 10 CAJITAS = 70 BULTOS A $4.263,02, SUBTOTAL $298.411,40", () => {
  const r = analizar({ texto: "CAFE LA VIRGINIA 5G", cantidad: 7, unitario: 42630.2, subtotal: 298411.4, producto: cajita(4250) });
  assert.equal(r.unidad.unidadesPorFacturada, 200);
  const l = lecturaElegida(r.unidad);
  assert.equal(l.bultos, 70);
  assert.equal(l.bultos * 20, 1400, "1.400 sobres");
  assert.equal(l.costoPorBulto, 4263.02);
  assert.equal(Math.round(l.costoPorBulto * l.bultos * 100) / 100, 298411.4);
});

test("CON «X10» EN EL PAPEL, LA CAJA LA DICE EL PAPEL Y NO HACE FALTA EL SUBTOTAL", () => {
  // Antes: NO_SE_PUEDE_DECIDIR entre el bulto (+905 %), el pack de 10 (+1.911 %) y la unidad.
  const d = deducirUnidad({ costoAnteriorFinal: 6700, precioFacturaFinal: 67355.7, factorPack: 20, descripcion: "CAFE LA VIRGINIA 7G X10" });
  assert.equal(d.unidad, UNIDAD.POR_PRESENTACION);
  assert.equal(d.unidadesPorFacturada, 200);
  assert.equal(d.origen, "CONFIRMADA_POR_EL_PAPEL");
  for (const texto of ["CAFE LA VIRGINIA 7G 10 CAJITAS", "CAFE LA VIRGINIA 7G CAJA DE 10"]) {
    assert.equal(deducirUnidad({ costoAnteriorFinal: 6700, precioFacturaFinal: 67355.7, factorPack: 20, descripcion: texto }).unidadesPorFacturada, 200, texto);
  }
});

test("LO QUE DICE EL PAPEL: «X10», «10 CAJITAS», «CAJA DE 10»; NADA SI NO LO DICE", () => {
  assert.deepEqual(bultosPorCajaQueDiceElPapel("CAFE LA VIRGINIA 7G X10"), [10]);
  assert.deepEqual(bultosPorCajaQueDiceElPapel("CAFE 10 CAJITAS"), [10]);
  assert.deepEqual(bultosPorCajaQueDiceElPapel("CAFE CAJA DE 10"), [10]);
  assert.deepEqual(bultosPorCajaQueDiceElPapel("CAFE LA VIRGINIA 7G"), []);
});

test("SIN PAPEL NI SUBTOTAL, EL PRECIO SOLO NO DECIDE LA CAJA: QUEDA COMO ANTES", () => {
  const d = deducirUnidad({ costoAnteriorFinal: 6700, precioFacturaFinal: 67355.7, factorPack: 20, descripcion: "CAFE LA VIRGINIA 7G" });
  assert.equal(d.unidad, UNIDAD.POR_BULTO);
});

test("SI EL COSTO DE LA CAJITA NO CIERRA CONTRA EL SUBTOTAL IMPRESO, NO HAY CAJA", () => {
  // 3 cajas a $67.355,71: $202.067,13 ÷ 30 = $6.735,571, que redondeado no vuelve a dar el subtotal.
  const d = deducirUnidad({
    costoAnteriorFinal: 6700, precioFacturaFinal: 67355.71, factorPack: 20, descripcion: "CAFE LA VIRGINIA 7G",
    cantidad: 3, subtotalCentavos: 20206713,
  });
  assert.equal(d.unidad, UNIDAD.POR_BULTO);
});

test("UN PRECIO QUE ES EL DOBLE O EL TRIPLE NO ES UNA CAJA: PUEDE SER UN AUMENTO U OTRO PRODUCTO", () => {
  assert.equal(CAJA_SOLO_POR_PRECIO_DESDE, 4);
  for (const veces of [2, 3]) {
    const d = deducirUnidad({
      costoAnteriorFinal: 12000, precioFacturaFinal: 12000 * veces, factorPack: 20, descripcion: "GALLETITAS",
      cantidad: 3, subtotalCentavos: 3 * 12000 * veces * 100,
    });
    assert.equal(d.unidad, UNIDAD.POR_BULTO, `${veces} veces`);
  }
  const cuatro = deducirUnidad({
    costoAnteriorFinal: 12000, precioFacturaFinal: 48000, factorPack: 20, descripcion: "GALLETITAS", cantidad: 3, subtotalCentavos: 14400000,
  });
  assert.equal(cuatro.unidadesPorFacturada, 80, "desde 4, la caja");
});

test("UN NÚMERO IGUAL AL BULTO DE LA FICHA ES LO QUE TRAE EL BULTO, NO UNA CAJA DE BULTOS", () => {
  // "DURAZNO X 12" con bulto de 12, a 9,2 veces el bulto: no es una caja de 12 bultos.
  const d = deducirUnidad({ costoAnteriorFinal: 38400, precioFacturaFinal: 354173, factorPack: 12, descripcion: "DURAZNO EN MITADES X 12" });
  assert.notEqual(d.unidadesPorFacturada, 144);
});

test("SI DOS CAJAS DEL PAPEL EXPLICAN EL PRECIO, SE PREGUNTA, CON LA CAJA ENTRE LAS OPCIONES", () => {
  // "10 CAJITAS X 12" y un precio 11 veces el bulto: la de 10 (+10 %) y la de
  // 12 (−8,3 %) empatan. Sin subtotal, para que compitan solo las del papel
  // (con él entra la de 11, que sale del precio y gana sola).
  const d = deducirUnidad({ costoAnteriorFinal: 6700, precioFacturaFinal: 73700, factorPack: 20, descripcion: "CAFE 10 CAJITAS X 12" });
  const r = { unidad: d };
  assert.equal(r.unidad.unidad, UNIDAD.NO_SE_PUEDE_DECIDIR);
  assert.equal(r.unidad.requiereDecision, true);
  const p = preguntaDeLectura({ unidad: r.unidad, cantidad: 2 });
  const textos = p.opciones.map((o) => o.texto);
  assert.ok(textos.includes("Por la caja de 10 bultos de 20"), textos.join(" | "));
  assert.ok(textos.includes("Por la caja de 12 bultos de 20"), textos.join(" | "));
  assert.ok(p.opciones.some((o) => o.valor === "PACK_200"), "elegida, se guarda como PACK_200 y el motor la vuelve a leer");
  assert.equal(explicarVeredicto({ veredicto: r.unidad, cantidad: 2, precioFinal: 73700, factorPack: 20 }).elegida, null);
});

test("BULTO, UNIDAD Y PACK DE SIEMPRE NO CAMBIAN", () => {
  // Bulto: el precio del papel es el de la cajita.
  assert.equal(deducirUnidad({ costoAnteriorFinal: 6700, precioFacturaFinal: 6735.57, factorPack: 20, cantidad: 50, subtotalCentavos: 33677850 }).unidad, UNIDAD.POR_BULTO);
  // Unidad suelta: el precio es el de un sobre.
  assert.equal(deducirUnidad({ costoAnteriorFinal: 6700, precioFacturaFinal: 336.78, factorPack: 20, cantidad: 1000, subtotalCentavos: 33678000 }).unidad, UNIDAD.POR_UNIDAD);
  // Pack de 6 del papel en una plancha de 24.
  const pack = deducirUnidad({ costoAnteriorFinal: 24000, precioFacturaFinal: 5900, factorPack: 24, descripcion: "7UP LATA X 6", cantidad: 8, subtotalCentavos: 4720000 });
  assert.equal(pack.unidadesPorFacturada, 6);
});
