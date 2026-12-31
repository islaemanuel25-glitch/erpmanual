// "NO SE ENCONTRARON PRODUCTOS" SOLO DESPUÉS DE BUSCAR LO ESCRITO (2026-12-31).
//
//   node --import ./scripts/alias-loader.mjs --test components/pos-ventas/noSeEncontraronTermino.test.mjs
//
// La búsqueda sale 300 ms después de la última letra, y en ese rato el POS ya
// decía "No se encontraron productos." de algo que todavía no había buscado. El
// servidor es `fetch` con la forma de `app/api/pos-ventas/buscar-producto`, y
// contesta cuando el candado lo suelta.

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/", pretendToBeVisual: true });
for (const clave of ["window", "document", "HTMLElement", "HTMLInputElement", "Node", "Event", "KeyboardEvent", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"]) {
  Object.defineProperty(globalThis, clave, { value: clave === "window" ? dom.window : dom.window[clave], configurable: true, writable: true });
}
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true, writable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const React = (await import("react")).default;
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { default: BuscadorProductos } = await import("@/components/pos-ventas/BuscadorProductos.jsx");

const NADA = "No se encontraron productos.";
const FALLO = "No se pudo buscar. Probá de nuevo.";
const BUSCANDO = "Buscando...";

/** Las búsquedas en viaje: `{ q, contestar(cuerpo) }`. */
let enViaje = [];
globalThis.fetch = (url) =>
  new Promise((ok) => {
    enViaje.push({ q: new URL(url, "http://localhost").searchParams.get("q"), contestar: (cuerpo) => ok({ ok: true, status: 200, json: async () => cuerpo }) });
  });

let raiz = null;
beforeEach(async () => {
  if (raiz) await act(async () => raiz.unmount());
  enViaje = [];
  const caja = document.createElement("div");
  document.body.replaceChildren(caja);
  raiz = createRoot(caja);
  await act(async () => raiz.render(React.createElement(BuscadorProductos, { localId: 1, clienteId: null, onAgregar() {} })));
});

const pasar = (ms) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
async function escribir(valor) {
  const campo = document.querySelector("input");
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(campo, valor);
    campo.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
}
const contestar = (i, cuerpo) => act(async () => { enViaje[i].contestar(cuerpo); });
/** Lo que se lee: `[no se encontraron, buscando, falló]`. */
const seLee = () => [NADA, BUSCANDO, FALLO].map((t) => document.body.textContent.includes(t));

test("RECIÉN ESCRITO, ANTES DE QUE SALGA LA BÚSQUEDA: se ve buscando", async () => {
  await escribir("zzz");
  assert.equal(enViaje.length, 0, "todavía no salió");
  assert.deepEqual(seLee(), [false, true, false]);
  await pasar(400);
  assert.deepEqual(enViaje.map((x) => x.q), ["zzz"]);
  assert.deepEqual(seLee(), [false, true, false], "en viaje");
  await contestar(0, { ok: true, items: [] });
  assert.deepEqual(seLee(), [true, false, false], "terminó y no trajo nada");
});

test("se sigue escribiendo: vuelve a buscar, y lo dice de ese texto", async () => {
  await escribir("zzz");
  await pasar(400);
  await contestar(0, { ok: true, items: [] });
  await escribir("zzzy");
  assert.deepEqual(seLee(), [false, true, false]);
  await pasar(400);
});

test("LA RESPUESTA DE UN TEXTO VIEJO no dice nada del nuevo", async () => {
  await escribir("zzz");
  await pasar(400);
  await escribir("zzzy");
  await pasar(400);
  assert.deepEqual(enViaje.map((x) => x.q), ["zzz", "zzzy"]);
  await contestar(0, { ok: true, items: [] });
  assert.deepEqual(seLee(), [false, true, false], "contestó la vieja y la nueva sigue en viaje");
  await contestar(1, { ok: true, items: [] });
  assert.deepEqual(seLee(), [true, false, false]);
});

test("si la búsqueda falló, no dice que no hay: dice que no se pudo buscar", async () => {
  await escribir("zzz");
  await pasar(400);
  await contestar(0, { ok: false, error: "Error interno" });
  assert.deepEqual(seLee(), [false, false, true]);
});

// Un resultado con la forma de `buscar-producto`.
const COCA = { productoBaseId: 7, nombre: "Coca Cola 1,5 L", codigoBarra: "7790895000997", precioVenta: 2500, stock: 10, factorPack: 1, unidadMedida: "unidad", esFiambreFijo: false, disponibleParaVenta: true };
const tecla = (key) => act(async () => { document.querySelector("input").dispatchEvent(new dom.window.KeyboardEvent("keydown", { key, bubbles: true })); });

for (const [como, vaciar] of [
  ["se toca el producto", () => act(async () => { [...document.querySelectorAll("div")].filter((d) => d.textContent === COCA.nombre).at(-1).click(); })],
  ["se agrega con Enter", () => tecla("Enter")],
  ["se borra con Escape", () => tecla("Escape")],
  ["se borra lo escrito", () => escribir("")],
]) {
  test(`LA MISMA BÚSQUEDA OTRA VEZ, después de que ${como}: se ve buscando`, async () => {
    await escribir("coca");
    await pasar(400);
    await contestar(0, { ok: true, items: [COCA] });
    assert.ok(document.body.textContent.includes(COCA.nombre), "está en la lista");
    await vaciar();
    assert.ok(!document.body.textContent.includes(COCA.nombre), "la lista se vació");
    await escribir("coca");
    assert.deepEqual(seLee(), [false, true, false]);
    await pasar(400);
    await contestar(1, { ok: true, items: [COCA] });
    assert.ok(document.body.textContent.includes(COCA.nombre), "y la trae de nuevo");
  });
}

test("sin nada escrito no dice nada", async () => {
  await escribir("zzz");
  await escribir("");
  await pasar(400);
  assert.deepEqual(seLee(), [false, false, false]);
});
