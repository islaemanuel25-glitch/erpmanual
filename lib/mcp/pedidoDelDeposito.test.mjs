// lib/mcp/pedidoDelDeposito.test.mjs
//
// La regla del avance de un pedido en el depósito: la usan la lista y el
// detalle de `consultar_pedidos_deposito` y lo que devuelve
// `preparar_pedido_deposito`. Los renglones con datos reales —cada estado,
// el stock, el depósito que lo resolvió— se probaban contra la base en
// `scripts/mcp/probarMcpContraBase.mjs`, sección "CONSULTAR LOS PEDIDOS",
// borrado el 2026-12-10 porque no corría en `test:db` ni en CI.

import { test } from "node:test";
import assert from "node:assert/strict";

const { avanceDePreparacion } = await import("../pedidos/preparacionDelPedido.js");
const { ETAPA, etapaDelAvance, enlaceDelPedido } = await import("./pedidoDelDeposito.js");

test("avance: listo para enviar recién cuando no queda nada sin definir, y nunca con el pedido vacío", () => {
  assert.deepEqual(avanceDePreparacion({ total: 5, sinDefinir: 1 }), { preparados: 4, sinDefinir: 1, total: 5, porcentaje: 80, listoParaEnviar: false });
  assert.deepEqual(avanceDePreparacion({ total: 5, sinDefinir: 0 }), { preparados: 5, sinDefinir: 0, total: 5, porcentaje: 100, listoParaEnviar: true });
  assert.deepEqual(avanceDePreparacion({ total: 0, sinDefinir: 0 }), { preparados: 0, sinDefinir: 0, total: 0, porcentaje: 0, listoParaEnviar: false });
  // Redondea como un porcentaje que se lee: 1 de 3 es 33.
  assert.equal(avanceDePreparacion({ total: 3, sinDefinir: 2 }).porcentaje, 33);
});

test("etapa: nuevo sin nada preparado, en preparación a medias, listo sin pendientes", () => {
  assert.equal(etapaDelAvance(avanceDePreparacion({ total: 2, sinDefinir: 2 })), ETAPA.NUEVO);
  assert.equal(etapaDelAvance(avanceDePreparacion({ total: 2, sinDefinir: 1 })), ETAPA.EN_PREPARACION);
  assert.equal(etapaDelAvance(avanceDePreparacion({ total: 2, sinDefinir: 0 })), ETAPA.LISTO);
});

test("enlace: el depósito va a la pantalla de preparar, el local a su historial", () => {
  assert.equal(enlaceDelPedido("https://erp", 7), "https://erp/modulos/pos-transferencias/nueva?posId=7");
  assert.equal(enlaceDelPedido("https://erp", 7, { esLocal: true }), "https://erp/modulos/pedidos/historial/7");
});
