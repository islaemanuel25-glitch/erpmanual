import { test } from "node:test";
import assert from "node:assert/strict";
import { comprobanteEnAlcance, ownerLocalIdDePedido, pedidoEnAlcance } from "./scope.js";

test("ownerLocalIdDePedido: usa creadoEnLocalId; cae a depositoId si falta", () => {
  assert.equal(ownerLocalIdDePedido({ creadoEnLocalId: 5, depositoId: 1 }), 5);
  assert.equal(ownerLocalIdDePedido({ creadoEnLocalId: null, depositoId: 1 }), 1); // legacy
  assert.equal(ownerLocalIdDePedido(null), null);
});

test("pedidoEnAlcance: mismo grupo + misma ubicación dueña → true", () => {
  const pedido = { grupoId: 10, creadoEnLocalId: 2, depositoId: 1 };
  assert.equal(pedidoEnAlcance(pedido, { grupoId: 10, localId: 2 }), true);
});

test("pedidoEnAlcance: mismo grupo, OTRA ubicación → false", () => {
  const pedido = { grupoId: 10, creadoEnLocalId: 2, depositoId: 1 };
  assert.equal(pedidoEnAlcance(pedido, { grupoId: 10, localId: 3 }), false);
  assert.equal(pedidoEnAlcance(pedido, { grupoId: 10, localId: 1 }), false); // ni el depósito
});

test("pedidoEnAlcance: OTRO grupo → false", () => {
  const pedido = { grupoId: 10, creadoEnLocalId: 2, depositoId: 1 };
  assert.equal(pedidoEnAlcance(pedido, { grupoId: 99, localId: 2 }), false);
});

test("pedidoEnAlcance: pedido legacy (creadoEnLocalId null) → dueño = depósito", () => {
  const pedido = { grupoId: 10, creadoEnLocalId: null, depositoId: 1 };
  assert.equal(pedidoEnAlcance(pedido, { grupoId: 10, localId: 1 }), true); // depósito
  assert.equal(pedidoEnAlcance(pedido, { grupoId: 10, localId: 2 }), false); // un local
});

// ── Los papeles del pedido (2026-12-26) ──────────────────────────────────

const papel = (extra = {}) => ({ id: 7, grupoId: 10, pedidoId: 50, localOperativoId: 2, ...extra });
const pedidoDe = (creadoEnLocalId, extra = {}) => ({ id: 50, grupoId: 10, creadoEnLocalId, depositoId: 1, ...extra });

test("comprobanteEnAlcance: manda el dueño del pedido, no quién cargó el papel", () => {
  assert.equal(comprobanteEnAlcance(papel(), pedidoDe(2), { grupoId: 10, localId: 2 }), true);
  assert.equal(comprobanteEnAlcance(papel(), pedidoDe(3), { grupoId: 10, localId: 2 }), false);
  assert.equal(comprobanteEnAlcance(papel(), pedidoDe(3), { grupoId: 10, localId: 3 }), true);
});

test("comprobanteEnAlcance: pedido viejo sin creadoEnLocalId → es del depósito", () => {
  assert.equal(comprobanteEnAlcance(papel(), pedidoDe(null), { grupoId: 10, localId: 1 }), true);
  assert.equal(comprobanteEnAlcance(papel(), pedidoDe(null), { grupoId: 10, localId: 2 }), false);
});

test("comprobanteEnAlcance: sin pedido → es de quien lo cargó", () => {
  const suelto = papel({ pedidoId: null });
  assert.equal(comprobanteEnAlcance(suelto, null, { grupoId: 10, localId: 2 }), true);
  assert.equal(comprobanteEnAlcance(suelto, null, { grupoId: 10, localId: 1 }), false);
});

test("comprobanteEnAlcance: otro grupo, sin papel o sin ubicación → false", () => {
  assert.equal(comprobanteEnAlcance(papel(), pedidoDe(2), { grupoId: 99, localId: 2 }), false);
  assert.equal(comprobanteEnAlcance(papel(), pedidoDe(2, { grupoId: 99 }), { grupoId: 10, localId: 2 }), false);
  assert.equal(comprobanteEnAlcance(null, null, { grupoId: 10, localId: 2 }), false);
  for (const localId of [undefined, null, 0]) {
    assert.equal(comprobanteEnAlcance(papel({ pedidoId: null, localOperativoId: localId }), null, { grupoId: 10, localId }), false);
  }
});

test("pedidoEnAlcance: pedido nulo → false", () => {
  assert.equal(pedidoEnAlcance(null, { grupoId: 10, localId: 2 }), false);
});
