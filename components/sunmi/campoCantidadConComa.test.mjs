// UNA COMA NO PUEDE CONVERTIR 3,5 EN 35.
//
//   node --import ./scripts/alias-loader.mjs --test components/sunmi/campoCantidadConComa.test.mjs
//
// El campo de enteros descartaba la coma y dejaba "3"; la cifra siguiente se le
// pegaba atrás. Se escribe tecla por tecla sobre lo que el campo muestra, que es
// lo que hace un teclado, con cada forma en que lo usan las pantallas.

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/", pretendToBeVisual: true });
for (const clave of ["window", "document", "HTMLElement", "HTMLInputElement", "Node", "Event", "FocusEvent", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"]) {
  Object.defineProperty(globalThis, clave, { value: clave === "window" ? dom.window : dom.window[clave], configurable: true, writable: true });
}
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true, writable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const React = (await import("react")).default;
const { act, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { default: SunmiCampoCantidad } = await import("./SunmiCampoCantidad.jsx");

let raiz = null;
const desmontar = async () => {
  if (raiz) await act(async () => raiz.unmount());
  raiz = null;
};
afterEach(desmontar);

/** El campo, con un consumidor que guarda lo que recibe (`guarda` lo traduce). */
async function montar(props, inicial = "", guarda = (s) => s) {
  await desmontar();
  function Consumidor() {
    const [valor, setValor] = useState(inicial);
    return React.createElement(SunmiCampoCantidad, { etiqueta: "Cantidad", ...props, valor, onCambiar: (s) => setValor(guarda(s)) });
  }
  const lugar = document.createElement("div");
  document.body.replaceChildren(lugar);
  raiz = createRoot(lugar);
  await act(async () => raiz.render(React.createElement(Consumidor)));
  return document.querySelector("input");
}

const poner = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set;
async function disparar(campo, texto) {
  await act(async () => {
    poner.call(campo, texto);
    campo.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
}
async function teclas(campo, cuales) {
  await act(async () => campo.focus());
  for (const t of cuales) await disparar(campo, campo.value + t);
  return campo.value;
}

const CARRITO = { minimo: 1, normalizaAlSalir: true, conMarco: false };
const numero = (s) => (s === "" ? "" : Number(s));

test("en un campo de enteros, 3 , 5 queda en 3", async () => {
  for (const [quien, props, guarda] of [
    ["Pedidos", { minimo: 0, minimoComoGuia: true }],
    ["el carrito", CARRITO, numero],
    ["el conteo", { minimo: 0, tipo: "text" }],
  ]) {
    for (const coma of [",", "."]) {
      assert.equal(await teclas(await montar(props, "", guarda), ["3", coma, "5"]), "3", `${quien}, con «${coma}»`);
      assert.equal(await teclas(await montar(props, "", guarda), ["1", "2", coma, "5", "0"]), "12", `${quien}, con «${coma}»`);
    }
  }
});

test("una coma suelta tampoco deja entrar las cifras que siguen", async () => {
  assert.equal(await teclas(await montar({ minimo: 0 }), [",", "5"]), "");
});

test("borrar o salir del campo lo deja como siempre", async () => {
  const campo = await montar({ minimo: 0 });
  await teclas(campo, ["3", ",", "5"]);
  await disparar(campo, "");
  assert.equal(await teclas(campo, ["3", "5"]), "35", "borrar no olvidó la coma");

  const otro = await montar({ minimo: 0 });
  await teclas(otro, ["3", ","]);
  await act(async () => otro.blur());
  assert.equal(await teclas(otro, ["5"]), "35", "salir no olvidó la coma");

  // Con el + el número ya es otro: lo que se escribe se le agrega a ése.
  const tercero = await montar({ minimo: 0 });
  await teclas(tercero, ["3", ","]);
  await act(async () => document.querySelector('button[aria-label^="Sumar"]').click());
  await disparar(tercero, "45");
  assert.equal(tercero.value, "45");
});

test("un campo numérico: la coma recién escrita llega vacía, y lo que había sigue", async () => {
  // En un `type="number"` el navegador contesta "" con `badInput` mientras se
  // escribe la coma; con la cifra, ya contesta el número entero.
  const campo = await montar({ minimo: 0, tipo: "number" });
  await teclas(campo, ["3"]);
  Object.defineProperty(campo, "validity", { value: { badInput: true }, configurable: true });
  await disparar(campo, "");
  Object.defineProperty(campo, "validity", { value: { badInput: false }, configurable: true });
  assert.equal(campo.value, "3", "la coma borró lo que había");
  await disparar(campo, "35");
  assert.equal(campo.value, "3");
  // Y el que contesta "3.5" de una, y después otra cifra.
  const otro = await montar({ minimo: 0, tipo: "number" });
  await teclas(otro, ["3"]);
  await disparar(otro, "3.5");
  assert.equal(otro.value, "3");
  await disparar(otro, "35");
  assert.equal(otro.value, "3");
});

test("el kilo del carrito: 1,5 es 1,5 y no 15; 0,5 y 1,05 también", async () => {
  const kilo = { minimo: 0.001, paso: 0.001, maximo: 9999, normalizaAlSalir: true, conMarco: false };
  for (const [escrito, queda] of [["1,5", "1.5"], ["0,5", "0.5"], ["1.05", "1.05"], ["12,345", "12.345"], ["15", "15"]]) {
    assert.equal(await teclas(await montar(kilo, "", numero), [...escrito]), queda, escrito);
  }
});
