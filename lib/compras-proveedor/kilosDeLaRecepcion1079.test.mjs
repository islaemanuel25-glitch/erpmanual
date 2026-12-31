// LOS KILOS DE UNA LÍNEA POR PIEZA QUE EL PAPEL FACTURA EN KILOS (#1079).
//
//   node --import ./scripts/alias-loader.mjs --test lib/compras-proveedor/kilosDeLaRecepcion1079.test.mjs
//
// ── EL CASO, MEDIDO EN PRODUCCIÓN EL 2026-12-15 ──────────────────────────
//
// Recepción #1079 del depósito, proveedor Progreso. "CREMAC BARRA": el papel
// factura 35,63 kg. La línea del pedido nació del papel con `cantidad` 35,63
// —kilos— y sin `kgRecibidos`. Al abrir, la pantalla y el MCP estimaban los
// kilos como `cantidad × pesoReferenciaKg` = 35,63 × 4,4 = 156,772, y esa
// estimación pisaba a los kilos del papel: entraban 121 kg de más. El queso
// cremoso del mismo papel daba bien solo porque alguien había abierto su hoja
// y guardado `kgRecibidos` = 70.
//
// ── DE DÓNDE SALE CADA DATO ──────────────────────────────────────────────
//
// Las líneas del pedido son las que devolvió `consultar_compras` del #1079,
// con los campos que lee la estimación. Las filas del papel son las de la
// conciliación: `pedidoDetalleId`, `cantidadEnKilos` y `peso` tal como los mostró
// `previsualizar_confirmar_recepcion` (escala "kilos", del papel 35,63 y 70).

import { test } from "node:test";
import assert from "node:assert/strict";
import { kilosEstimados } from "./calculoPedido.js";
import { kilosCargados, kilosDelCierre, kilosQueTraeElPapel } from "./cierreDeRecepcion.js";

const DETALLES = [
  {
    id: 4811, cantidad: "3", unidad: "BULTO", kgRecibidos: null,
    producto: { base: { id: 2085, unidad_medida: "pack", factor_pack: 24, modoCompraProveedor: "BULTO", pesoReferenciaKg: null, pesoPromedioKg: null } },
  },
  {
    id: 4812, cantidad: "35.63", unidad: "UNIDAD", kgRecibidos: null,
    producto: { base: { id: 2364, unidad_medida: "kg", factor_pack: null, modoCompraProveedor: "UNIDAD", pesoReferenciaKg: "4.4", pesoPromedioKg: null } },
  },
  {
    id: 4813, cantidad: "70", unidad: "UNIDAD", kgRecibidos: "70",
    producto: { base: { id: 2086, unidad_medida: "kg", factor_pack: null, modoCompraProveedor: "UNIDAD", pesoReferenciaKg: "4.5", pesoPromedioKg: "4.45" } },
  },
];

const FILAS = [
  { pedidoDetalleId: 4812, cantidadEnKilos: true, peso: 35.63 },
  { pedidoDetalleId: 4813, cantidadEnKilos: true, peso: 70 },
];

test("al abrir: solo los kilos que alguien cargó", () => {
  assert.deepEqual(kilosCargados(DETALLES), { 4813: 70 });
});

test("al cerrar: la barra cremac ingresa los 35,63 kg del papel, no 156,772", () => {
  const kg = kilosDelCierre({ filas: FILAS, kgRecibidos: kilosCargados(DETALLES) });
  assert.equal(kg[4812], 35.63);
  assert.equal(kg[4813], 70);
});

test("lo tecleado sigue mandando sobre el papel", () => {
  assert.equal(kilosDelCierre({ filas: FILAS, kgRecibidos: { ...kilosCargados(DETALLES), 4812: 34.9 } })[4812], 34.9);
});

test("de lo que nadie pesó no viaja nada: el cierre estima con lo contado, no con lo pedido", () => {
  assert.equal(4812 in kilosDelCierre({ filas: [], kgRecibidos: kilosCargados(DETALLES) }), false);
  const [, cremac] = DETALLES.map((d) => d.producto.base);
  assert.equal(kilosEstimados(cremac, 8), 8 * 4.4);
  assert.equal(kilosEstimados(cremac, null), null);
  // Sin peso de referencia, el promedio; y lo que solo se recibe en kilos ya los trae.
  assert.equal(kilosEstimados({ ...cremac, pesoReferenciaKg: null, pesoPromedioKg: "4.1", factor_pack: 2 }, 2), 8.2);
  assert.equal(kilosEstimados({ ...cremac, pesoReferenciaKg: null, pesoPromedioKg: "4.1" }, 14.13), 14.13);
  // Sin ser por kilo, o por bulto, no hay kilos que estimar.
  assert.equal(kilosEstimados({ ...cremac, unidad_medida: "unidad" }, 8), null);
  assert.equal(kilosEstimados({ ...cremac, modoCompraProveedor: "BULTO" }, 8), null);
});

// ── LOS KILOS EN SU PROPIA COLUMNA (Paty, 2026-12-31) ────────────────────
//
// Recepción 866: Salame Fox, 3 piezas y 6,70 kg en el papel; entraban 6,60.
const FOX = [{
  id: 1, cantidad: "3", unidad: "UNIDAD", kgRecibidos: null,
  producto: { base: { unidad_medida: "kg", factor_pack: 1, modoCompraProveedor: "UNIDAD", pesoReferenciaKg: "2.2", pesoPromedioKg: null } },
}];
const pago = { pedidoDetalleId: 1, cantidad: 3, porKilo: true, cantidadEnKilos: false, peso: 6.7 };
const cierre = (filas, detalles = FOX, contados = {}) => kilosDelCierre({ filas, kgRecibidos: kilosCargados(detalles), contados })[1];

test("con piezas y kilos en el papel entran los kilos, y los renglones se suman", () => {
  assert.equal(cierre([pago]), 6.7);
  assert.equal(cierre([pago, { ...pago, cantidad: 1, peso: 2.13, bonificado: true }]), 8.83);
  assert.equal(cierre([pago, { ...pago, cantidad: 1, peso: 2.13, noVino: true }]), 6.7);
});

test("si a un renglón le faltan los kilos no se mezcla: no va ninguno y se estima", () => {
  assert.equal(cierre([pago, { ...pago, cantidad: 1, peso: null }]), undefined);
  // Sin columna, el lector toma la cantidad como kilos: ese 1 es una pieza.
  assert.equal(cierre([pago, { ...pago, cantidad: 1, peso: 1, cantidadEnKilos: true }]), undefined);
  assert.equal(kilosQueTraeElPapel([]), null);
});

test("los que cargó una persona mandan aunque sean los de la estimación; lo que no vino no entra", () => {
  assert.equal(cierre([pago], [{ ...FOX[0], kgRecibidos: "6.6" }]), 6.6);
  assert.equal(cierre([pago], [{ ...FOX[0], kgRecibidos: "6.4" }]), 6.4);
  assert.equal(cierre([{ ...pago, noVino: true }]), undefined);
});

test("lo que el depósito cuenta por pieza no toma los kilos del papel", () => {
  assert.equal(cierre([{ ...pago, porKilo: false }]), undefined);
});

test("los kilos del papel son los de sus piezas: con otras contadas van en proporción, y con ninguna no entra nada", () => {
  assert.equal(cierre([pago], FOX, { 1: 3 }), 6.7);
  // Hasta el 2026-12-31 no viajaba nada y el cierre estimaba con el peso de la
  // ficha: 4,40. La cuenta con el papel es la que muestra la hoja.
  assert.equal(cierre([pago], FOX, { 1: 2 }), 4.467);
  assert.equal(cierre([pago], [{ ...FOX[0], kgRecibidos: "4.5" }], { 1: 2 }), 4.5);
  assert.equal(cierre([pago], [{ ...FOX[0], kgRecibidos: "6.7" }], { 1: 0 }), undefined);
  // Con los kilos en la cantidad no se sabe cuántas piezas son: contarlas no los cambia.
  const das = { pedidoDetalleId: 1, cantidad: 10.94, porKilo: true, cantidadEnKilos: true, peso: 10.94 };
  assert.equal(cierre([das], FOX, { 1: 5 }), 10.94);
  assert.equal(cierre([das], FOX, { 1: 0 }), undefined);
});
