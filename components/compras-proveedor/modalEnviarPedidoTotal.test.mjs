// LA VENTANA QUE SE ABRE AL GUARDAR UN PEDIDO COBRA LOS KILOS, NO LAS PIEZAS.
//
//   node --import ./scripts/alias-loader.mjs --test components/compras-proveedor/modalEnviarPedidoTotal.test.mjs
//
// 3 salames de 4 kg a $8.000 el kilo y 10 packs a $13.950: la ventana decía
// $163.500 y son $235.500, lo mismo que dicen la pantalla del pedido y la
// prefactura. Un pedido de packs dice lo de siempre.

import "../../scripts/test/montarPagina.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { default: ModalEnviarPedido } = await import("./ModalEnviarPedido.jsx");

const linea = (id, cantidad, unidad, precioCosto, base) => ({
  id, cantidad, unidad, precioCosto,
  producto: { base: { nombre: `P${id}`, sku: null, factor_pack: null, pesoReferenciaKg: null, pesoPromedioKg: null, ...base } },
});
const SALAME = linea(1, "3", "UNIDAD", "8000", { unidad_medida: "kg", modoCompraProveedor: "UNIDAD", pesoReferenciaKg: "4" });
const GASEOSA = linea(2, "10", "BULTO", "13950", { unidad_medida: "pack", factor_pack: 6, modoCompraProveedor: "BULTO" });

async function loQueDice(detalles) {
  const caja = document.body.appendChild(document.createElement("div"));
  const raiz = createRoot(caja);
  const pedido = { id: 64, estado: "CONFIRMADO", proveedor: { nombre: "Dyssa" }, detalles };
  await act(async () => raiz.render(createElement(ModalEnviarPedido, { pedido, onClose() {}, onEnviado() {} })));
  const texto = document.body.textContent;
  await act(async () => raiz.unmount());
  caja.remove();
  return texto;
}

test("por pieza y pagado por kilo: 2 productos · $ 235.500,00", async () => {
  const texto = await loQueDice([SALAME, GASEOSA]);
  assert.match(texto, /2 productos · \$\s?235\.500,00/);
});

test("un pedido de packs dice lo de siempre", async () => {
  assert.match(await loQueDice([GASEOSA]), /1 producto · \$\s?139\.500,00/);
});
