// UN RENGLÓN QUE NO ES MERCADERÍA, MANDADO POR EL MCP — Pritty, #1006.
//
//   node --import ./scripts/alias-loader.mjs --test lib/compras-proveedor/comprobante/renglonQueNoEsMercaderiaDelMcp.test.mjs
//
// El caso (2026-12-10): la factura B 0002-00016134 de Pritty trae "PROMO
// EXIBIDOR R2", código 004370, $15.455,02. Emanuel: "es un exhibidor, nada
// más". Por el MCP todo renglón entraba como mercadería, así que quedaba sin
// producto y la recepción no se podía confirmar nunca. Con `queEs: "cargo"`
// entra con el mismo tipo que el lector de fotos le pone a un flete: no es
// producto y su costo se reparte entre la mercadería (`cargos.js`).
//
// Los renglones son los de la llamada 3653 del MCP, tal cual (dos de
// mercadería y el exhibidor; el total es el de esos tres).

import { test } from "node:test";
import assert from "node:assert/strict";

import { lecturaDesdeDatos, renglonesSinProductoDelMcp, MODELO_MCP, QUE_ES } from "./lecturaDesdeDatos.js";
import { cargosDelPapel } from "./cargos.js";
import { TIPO_RENGLON } from "./lector/lecturaInterpretada.js";
import { analizarLineas } from "./analisisDeComprobante.js";
import { resumenDeLaRecepcion } from "@/lib/compras-proveedor/recepcion/resumenDeLaRecepcion";

const RENGLONES = [
  { cantidad: 5, subtotal: 57267.9, enQueViene: "bulto", descripcion: "PRITTY LIMON 1000 X 9 UNID.", precioUnitario: 11453.58, codigoProveedor: "000012", unidadesPorBulto: 9 },
  { cantidad: 2, subtotal: 14470.6, enQueViene: "bulto", descripcion: "LIVRA PERA 1500 X 6 UNID", precioUnitario: 7235.3, codigoProveedor: "000533", unidadesPorBulto: 6 },
  { cantidad: 1, subtotal: 15455.02, enQueViene: "bulto", descripcion: "PROMO EXIBIDOR R2", precioUnitario: 15455.02, codigoProveedor: "004370" },
];
const TOTAL = 57267.9 + 14470.6 + 15455.02;
const factura = (queEsDelExhibidor) => ({
  tipo: "B", numero: "0002 - 00016134", total: TOTAL,
  renglones: RENGLONES.map((r, i) => (i === 2 && queEsDelExhibidor ? { ...r, queEs: queEsDelExhibidor } : r)),
});

/** Los renglones como los guarda `guardarLaLectura`. */
const guardados = (lectura) =>
  lectura.lineas.map((l, i) => ({
    orden: i + 1, codigoProveedor: l.codigoProveedor ?? null, textoCrudo: l.descripcion, cantidad: l.cantidad,
    subtotalImpreso: l.subtotalImpreso, costoFinalRenglon: l.costoFinal ?? null, enQueViene: l.enQueViene ?? null,
    tipoRenglon: l.tipo ?? null, productoLocalId: null, pedidoDetalleId: null,
  }));

test("contraprueba: sin queEs, el exhibidor entra como mercadería y frena la confirmación", () => {
  const lineas = guardados(lecturaDesdeDatos(factura(null)));
  assert.equal(lineas[2].tipoRenglon, TIPO_RENGLON.MERCADERIA);
  const frenan = renglonesSinProductoDelMcp([{ id: 155, modeloLectura: MODELO_MCP, lineas }]);
  assert.ok(frenan.some((f) => f.descripcion === "PROMO EXIBIDOR R2"));
});

test("con queEs 'cargo' el exhibidor es un CARGO: no frena y su costo se reparte entre la mercadería", () => {
  const lineas = guardados(lecturaDesdeDatos(factura(QUE_ES.CARGO)));
  assert.equal(lineas[2].tipoRenglon, TIPO_RENGLON.CARGO);
  assert.equal(lineas[0].tipoRenglon, TIPO_RENGLON.MERCADERIA);
  // Con los dos de mercadería ya vinculados, nada frena: el exhibidor no pide producto.
  const vinculados = lineas.map((l, i) => (i < 2 ? { ...l, productoLocalId: 900 + i } : l));
  assert.deepEqual(renglonesSinProductoDelMcp([{ id: 155, modeloLectura: MODELO_MCP, lineas: vinculados }]), []);
  // El reparto: los $15.455,02 van enteros a los dos de mercadería, en proporción.
  const reparto = cargosDelPapel(lineas);
  assert.equal([...reparto.values()].reduce((a, c) => a + c, 0), 1545502);
  assert.deepEqual([...reparto.keys()].sort(), [1, 2]);
});

test("'envase' no toca costos y tampoco frena", () => {
  const lineas = guardados(lecturaDesdeDatos(factura(QUE_ES.ENVASE)));
  assert.equal(lineas[2].tipoRenglon, TIPO_RENGLON.ENVASE);
  assert.equal(cargosDelPapel(lineas).size, 0);
});

test("la respuesta del MCP no lo pide como pendiente y dice que es un cargo", () => {
  const lineas = guardados(lecturaDesdeDatos(factura(QUE_ES.CARGO)));
  const contexto = {
    datos: { codigosProveedor: [], productos: [], lecturasRecordadas: new Map() },
    listaGuardada: null, catalogo: [], catalogoNormalizado: [],
    nombrePorBase: new Map(), datosPorBase: new Map(), decisionPorBase: new Map(),
  };
  const analizadas = analizarLineas({ comprobante: { id: 155, proveedor: { id: 28 }, lineas }, contexto });
  const resumen = resumenDeLaRecepcion({ conciliacion: { analizados: [{ id: 155, lineas: analizadas }] }, comprobanteId: 155 });
  const exhibidor = resumen.find((r) => r.renglon === 3);
  assert.deepEqual(exhibidor.pendiente, []);
  assert.equal(exhibidor.noEsMercaderia, "cargo");
  // Y la mercadería sin vincular sigue pendiente: el arreglo no apaga el control.
  assert.ok(resumen.find((r) => r.renglon === 1).pendiente.includes("SIN_PRODUCTO"));
});
