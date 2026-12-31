// EL ENTER AGREGA SOLO DE LO QUE ESTÁ ESCRITO (2026-12-31).
//
//   node --import ./scripts/alias-loader.mjs --test components/pos-ventas/enterDeLoEscrito.test.mjs
//
// Con "prueba ga" a la vista se cambió lo escrito por el código 990023 y se
// apretó Enter antes de que llegara la búsqueda nueva: entró la Gaseosa, el
// primero de la lista VIEJA. El servidor es `fetch` con la forma de
// `buscar-producto`, y contesta cuando el candado lo suelta. Lo mismo en
// "agregar producto" de una transferencia.

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/", pretendToBeVisual: true });
for (const clave of ["window", "document", "HTMLElement", "HTMLInputElement", "Node", "Event", "KeyboardEvent", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"]) {
  Object.defineProperty(globalThis, clave, { value: clave === "window" ? dom.window : dom.window[clave], configurable: true, writable: true });
}
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true, writable: true });
globalThis.Audio = class { addEventListener() {} };
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const errores = console.error;
console.error = (...a) => (String(a[0]).startsWith("Error buscando") ? undefined : errores(...a));

const React = (await import("react")).default;
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { default: BuscadorProductos } = await import("@/components/pos-ventas/BuscadorProductos.jsx");
const { default: BuscadorManual } = await import("@/components/pos-transferencias/nueva/BuscadorManual.jsx");
const { useBuscarProductos } = await import("@/lib/pos-transferencias/useBuscarProductos.js");

const producto = (id, nombre, codigoBarra) => ({ productoBaseId: id, productoLocalId: id, nombre, codigoBarra, precioVenta: 1000, stock: 10, factorPack: 1, unidadMedida: "unidad", esFiambreFijo: false, disponibleParaVenta: true });
const GASEOSA = producto(1, "Prueba Gaseosa", "990021");
const GALLETITAS = producto(2, "Prueba Galletitas", "990022");
const YERBA = producto(3, "Prueba Yerba", "990023");
const CAFE = producto(4, "Café", "990024");

let enViaje = [];
globalThis.fetch = (url) =>
  new Promise((ok, mal) => {
    enViaje.push({
      q: new URL(url, "http://localhost").searchParams.get("q"),
      contestar: (cuerpo) => ok({ ok: true, status: 200, json: async () => cuerpo }),
      cortar: () => mal(new Error("sin red")),
    });
  });

let raiz = null;
let agregados = [];
const onAgregar = (p) => agregados.push(p.nombre);
async function montar(Componente, props) {
  if (raiz) await act(async () => raiz.unmount());
  enViaje = [];
  agregados = [];
  const caja = document.createElement("div");
  document.body.replaceChildren(caja);
  raiz = createRoot(caja);
  await act(async () => raiz.render(React.createElement(Componente, props)));
}

const pasar = (ms) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
async function escribir(valor) {
  const campo = document.querySelector("input");
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(campo, valor);
    campo.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
}
const tecla = (key) => act(async () => { document.querySelector("input").dispatchEvent(new dom.window.KeyboardEvent("keydown", { key, bubbles: true })); });
const contestar = (i, ...items) => act(async () => { enViaje[i].contestar({ ok: true, items }); });
const seVe = (p) => document.body.textContent.includes(p.nombre);

for (const [donde, props] of [
  ["el POS", { avisarNoEncontrado: true, conSueltos: true }],
  ["ofertas y combos", { apiPath: "/api/ofertas/buscar-producto" }],
]) {
  const listaVieja = async () => {
    await montar(BuscadorProductos, { localId: 1, onAgregar, ...props });
    await escribir("prueba ga");
    await pasar(350);
    await contestar(0, GASEOSA, GALLETITAS);
    assert.ok(seVe(GASEOSA));
  };

  test(`${donde}: otro CÓDIGO y Enter antes de que se busque: entra el del código, no el de la lista vieja`, async () => {
    await listaVieja();
    await escribir(YERBA.codigoBarra);
    await tecla("Enter");
    assert.deepEqual(agregados, []);
    assert.deepEqual(enViaje.map((x) => x.q), ["prueba ga", YERBA.codigoBarra], "se busca en el acto");
    await contestar(1, YERBA);
    assert.deepEqual(agregados, [YERBA.nombre]);
    await pasar(350);
    assert.equal(enViaje.length, 2, "y no se busca otra vez");
  });

  test(`${donde}: otro NOMBRE y Enter: muestra la lista, y el próximo Enter agrega el primero`, async () => {
    await listaVieja();
    await escribir("caf");
    await tecla("Enter");
    await tecla("Enter");
    assert.equal(enViaje.length, 2, "otro Enter mientras viaja no lo vuelve a pedir");
    await contestar(1, CAFE, YERBA);
    assert.deepEqual(agregados, []);
    assert.ok(seVe(CAFE) && !seVe(GASEOSA));
    await tecla("Enter");
    assert.deepEqual(agregados, [CAFE.nombre]);
  });

  test(`${donde}: Enter con la búsqueda nueva ya en viaje, y después de que contestó`, async () => {
    await listaVieja();
    await escribir("caf");
    await pasar(350);
    await tecla("Enter");
    assert.deepEqual(agregados, []);
    await contestar(1, CAFE);
    await tecla("Enter");
    assert.deepEqual(agregados, [CAFE.nombre]);
  });

  for (const [como, fallar] of [["contesta que no", (x) => x.contestar({ ok: false, error: "Error interno" })], ["no hay red", (x) => x.cortar()]]) {
    test(`${donde}: la búsqueda falla porque ${como}: el Enter no agrega de la lista de antes`, async () => {
      await listaVieja();
      await escribir("caf");
      await pasar(350);
      await act(async () => fallar(enViaje[1]));
      await tecla("Enter");
      assert.deepEqual(agregados, []);
      assert.equal(enViaje.length, 3, "prueba de nuevo");
      await contestar(2, CAFE);
      await tecla("Enter");
      assert.deepEqual(agregados, [CAFE.nombre]);
    });
  }

  test(`${donde}: con la lista de lo escrito a la vista, el Enter agrega el primero, como siempre`, async () => {
    await listaVieja();
    await tecla("Enter");
    assert.deepEqual(agregados, [GASEOSA.nombre]);
  });

  test(`${donde}: tocar un resultado lo agrega, como siempre`, async () => {
    await listaVieja();
    await act(async () => { [...document.querySelectorAll("div")].filter((d) => d.textContent === GALLETITAS.nombre).at(-1).click(); });
    assert.deepEqual(agregados, [GALLETITAS.nombre]);
  });

  test(`${donde}: el lector, con una lista vieja a la vista, agrega el que leyó`, async () => {
    await listaVieja();
    for (const letra of YERBA.codigoBarra) await tecla(letra);
    await tecla("Enter");
    assert.deepEqual(agregados, []);
    assert.equal(enViaje.at(-1).q, YERBA.codigoBarra);
    await act(async () => enViaje.at(-1).contestar({ ok: true, items: [YERBA] }));
    assert.deepEqual(agregados, [YERBA.nombre]);
  });
}

// ── LA TRANSFERENCIA ─────────────────────────────────────────────────────

function Transferencia() {
  const b = useBuscarProductos(1);
  return React.createElement(BuscadorManual, { texto: b.texto, onTextoChange: b.setTexto, onBuscar: b.buscar, loading: b.buscando, resultados: b.resultados, onAgregar });
}

test("transferencia: la respuesta de lo que se había escrito antes no agrega nada", async () => {
  await montar(Transferencia, {});
  await escribir("prueba ga");
  await escribir("caf");
  // La vieja llega tarde y con un solo producto, que se agrega solo.
  await contestar(0, GASEOSA);
  assert.deepEqual(agregados, []);
  await contestar(1, CAFE);
  assert.deepEqual(agregados, [CAFE.nombre]);
  assert.equal(document.querySelector("input").value, "");
});

test("transferencia: Enter sobre el elegido de la lista vieja no lo agrega", async () => {
  await montar(Transferencia, {});
  await escribir("prueba ga");
  await contestar(0, GASEOSA, GALLETITAS);
  await tecla("ArrowDown");
  await escribir("caf");
  await tecla("Enter");
  assert.deepEqual(agregados, []);
  await contestar(1, CAFE, YERBA);
  await tecla("ArrowDown");
  await tecla("Enter");
  assert.equal(agregados.length, 1);
  assert.ok([CAFE.nombre, YERBA.nombre].includes(agregados[0]));
});

test("transferencia: lo que llega con el campo ya vacío no aparece ni se agrega", async () => {
  await montar(Transferencia, {});
  await escribir("prueba ga");
  await escribir("");
  await contestar(0, GASEOSA);
  assert.deepEqual(agregados, []);
});
