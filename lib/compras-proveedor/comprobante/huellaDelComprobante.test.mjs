// LA HUELLA DE UN PAPEL SIN NÚMERO: el mismo papel da la misma huella aunque
// llegue con los renglones en otro orden o con otros espacios y mayúsculas, y
// cualquier dato que lo hace OTRA compra la cambia.
//
//   node --import ./scripts/alias-loader.mjs --test lib/compras-proveedor/comprobante/huellaDelComprobante.test.mjs
//
// La forma de los datos es la que manda `preparar_recepcion_factura` a
// `comprobantes/desde-datos` (los renglones del #910).

import { test } from "node:test";
import assert from "node:assert/strict";

import { huellaDelComprobante } from "./huellaDelComprobante.js";

const DATOS = {
  tipo: "B",
  fecha: "2026-12-05",
  total: 1426500,
  renglones: [
    { codigoProveedor: "MD1", descripcion: "DOVER ROJO X10", cantidad: 50, enQueViene: "bulto", precioUnitario: 8700, subtotal: 435000 },
    { codigoProveedor: "MD2", descripcion: "OCB NEGRO X25", cantidad: 5, precioUnitario: 17400, subtotal: 87000 },
    { descripcion: "TABACO PM 30G", cantidad: 30, precioUnitario: 6250, subtotal: 187500 },
  ],
};
const huella = (datos, extra = {}) => huellaDelComprobante({ proveedorId: 7, localId: 3, datos, ...extra });

test("el mismo papel da la misma huella: otro orden, otros espacios, otras mayúsculas", () => {
  const otraVez = {
    ...DATOS,
    tipo: " b ",
    renglones: [
      { descripcion: "  tabaco   pm 30g ", cantidad: 30, precioUnitario: 6250, subtotal: 187500 },
      { codigoProveedor: " md2", descripcion: "otra descripción, manda el código", cantidad: 5, precioUnitario: 17400, subtotal: 87000 },
      { codigoProveedor: "MD1 ", descripcion: "Dover", cantidad: 50, precioUnitario: 8700, subtotal: 435000 },
    ],
  };
  assert.match(huella(DATOS), /^[0-9a-f]{64}$/);
  assert.equal(huella(otraVez), huella(DATOS));
});

test("lo que la hace otra compra cambia la huella", () => {
  const base = huella(DATOS);
  const cambiar = (f) => huella(f(structuredClone(DATOS)));
  assert.notEqual(huella(DATOS, { proveedorId: 8 }), base, "proveedor");
  assert.notEqual(huella(DATOS, { localId: 4 }), base, "local");
  assert.notEqual(cambiar((d) => ((d.tipo = "A"), d)), base, "tipo");
  assert.notEqual(cambiar((d) => ((d.fecha = "2026-12-06"), d)), base, "fecha");
  assert.notEqual(cambiar((d) => ((d.total = 1426400), d)), base, "total");
  assert.notEqual(cambiar((d) => ((d.renglones[0].cantidad = 49), d)), base, "cantidad");
  assert.notEqual(cambiar((d) => ((d.renglones[0].precioUnitario = 8701), d)), base, "precio unitario");
  assert.notEqual(cambiar((d) => ((d.renglones[0].subtotal = 435001), d)), base, "subtotal");
  assert.notEqual(cambiar((d) => ((d.renglones[2].descripcion = "TABACO PM 50G"), d)), base, "descripción sin código");
  assert.notEqual(cambiar((d) => ((d.renglones[1].codigoProveedor = "MD9"), d)), base, "código");
  assert.notEqual(cambiar((d) => (d.renglones.pop(), d)), base, "un renglón menos");
});
