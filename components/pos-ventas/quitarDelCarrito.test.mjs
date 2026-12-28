// CANDADO: LA ✕ DEL CARRITO SACA UN PRODUCTO SOLO Y DICE CUÁL.
//
//   node --import ./scripts/alias-loader.mjs --test components/pos-ventas/quitarDelCarrito.test.mjs
//
// El defecto: al quitar un renglón la lista sube un lugar y el que sigue queda
// debajo del dedo, así que un doble toque borraba dos productos, sin aviso. En
// el depósito eso es mercadería que viaja y no se cobra.
//
// El carrito es el de verdad, montado en jsdom, con el reductor del POS, el
// aviso del kit y el `handleEliminar` de la pantalla: se toma de su archivo y se
// ejecuta, así lo que se prueba es lo que corre y no una copia. El reloj es del
// candado, para que los intervalos sean exactos.

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/", pretendToBeVisual: true });
for (const clave of ["window", "document", "HTMLElement", "Node", "Event", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "MutationObserver"]) {
  Object.defineProperty(globalThis, clave, { value: clave === "window" ? dom.window : dom.window[clave], configurable: true, writable: true });
}
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true, writable: true });
globalThis.matchMedia = dom.window.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const React = (await import("react")).default;
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { default: toast } = await import("react-hot-toast");
const { showSuccess, SunmiToaster } = await import("@/components/sunmi/SunmiToast.jsx");
const { default: CarritoVenta, MS_ENTRE_TOQUES_DE_QUITAR } = await import("@/components/pos-ventas/CarritoVenta.jsx");
const { posVentaReducer, initialState, ActionTypes } = await import("@/app/modulos/pos-ventas/reducer/posVentaReducer.js");

const h = React.createElement;

// ── El `handleEliminar` de la pantalla ──────────────────────────────────────
const PANTALLA = fs.readFileSync(path.resolve(import.meta.dirname, "../../app/modulos/pos-ventas/page.jsx"), "utf8");
const [, FUENTE] = /const handleEliminar = useCallback\(([\s\S]*?), \[state\.carrito\]\);/.exec(PANTALLA) ?? [];
assert.ok(FUENTE, "no se encontró handleEliminar en la pantalla");
const armarHandleEliminar = new Function("state", "dispatch", "ActionTypes", "setPreviousCarrito", "showSuccess", `return ${FUENTE};`);

test("la pantalla le pasa ese handler al carrito", () => {
  assert.match(PANTALLA, /<CarritoVenta\s[\s\S]*?onEliminar=\{handleEliminar\}/);
});

// Lo que el reductor necesita de un renglón de `buscar-producto`, por unidad.
const producto = (id, nombre) => ({
  productoBaseId: id, productoLocalId: 500 + id, nombre, codigoBarra: `779000000000${id}`,
  precioVenta: 1500, precioVentaUnitario: 1500, precioVentaBulto: 1500,
  precioCosto: 900, precioCostoUnitario: 900, precioCostoBulto: 900,
  stock: 40, sinStock: false, allowNegativeStock: false, disponibleParaVenta: true,
  unidadMedida: "unidad", factorPack: 1, modoEnvio: null, modoSalidaDefault: "UNIDAD",
  aplicacionLista: null, sueltosPorUnidad: null, precioVentaSuelto: null, precioCostoSuelto: null,
});
const PRODUCTOS = [producto(1, "Paleta Fela"), producto(2, "Queso cremoso"), producto(3, "Yerba suave")];

let reloj;
const relojReal = performance.now;
let raiz;
let estado;
let anterior;

function Pos() {
  const [state, dispatch] = React.useReducer(
    posVentaReducer,
    // El reductor pone arriba lo último que se agrega: se cargan de atrás para
    // adelante, así la pantalla los muestra en el orden de la lista.
    PRODUCTOS.reduceRight((s, p) => posVentaReducer(s, { type: ActionTypes.ADD_ITEM, payload: { producto: p } }), initialState)
  );
  estado = state;
  return h(React.Fragment, null,
    h(CarritoVenta, {
      items: state.carrito,
      onCantidadChange: () => {},
      onEliminar: armarHandleEliminar(state, dispatch, ActionTypes, (c) => { anterior = c; }, showSuccess),
      onLimpiar: () => {},
      subtotal: 0,
    }),
    h(SunmiToaster)
  );
}

beforeEach(async () => {
  reloj = 5000;
  anterior = null;
  performance.now = () => reloj;
  raiz = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => raiz.render(h(Pos)));
  assert.equal(estado.carrito.length, 3);
});
afterEach(async () => {
  performance.now = relojReal;
  await act(async () => toast.remove());
  await act(async () => raiz.unmount());
  document.body.replaceChildren();
});

const enCarrito = () => estado.carrito.map((i) => i.nombre);
const equis = (titulo) => [...document.querySelectorAll(`button[title="${titulo}"]`)];
/** Un toque en la primera ✕ que haya en ese momento, `ms` después del anterior. */
async function tocarLaPrimera(titulo, ms) {
  reloj += ms;
  await act(async () => equis(titulo)[0].click());
}

for (const [donde, titulo] of [["lista del celular", "Quitar"], ["tabla de escritorio", "Eliminar"]]) {
  test(`${donde}: dos toques seguidos en la primera ✕ sacan solo el primer producto`, async () => {
    assert.equal(equis(titulo).length, 3);
    await tocarLaPrimera(titulo, 0);
    await tocarLaPrimera(titulo, 150);
    assert.deepEqual(enCarrito(), ["Queso cremoso", "Yerba suave"]);
    // Y lo que guarda Ctrl+Z sigue siendo el carrito de antes de quitar.
    assert.equal(anterior.length, 3);
  });

  test(`${donde}: dos toques separados sacan dos`, async () => {
    await tocarLaPrimera(titulo, 0);
    await tocarLaPrimera(titulo, MS_ENTRE_TOQUES_DE_QUITAR + 1);
    assert.deepEqual(enCarrito(), ["Yerba suave"]);
  });

  test(`${donde}: al quitar sale el aviso con el nombre, uno por producto quitado`, async () => {
    reloj += 1000;
    await act(async () => equis(titulo)[1].click());
    await tocarLaPrimera(titulo, 100);
    const avisos = [...document.querySelectorAll('[role="status"]')].map((a) => a.textContent);
    assert.deepEqual(avisos, ["Se quitó Queso cremoso del carrito"]);
  });
}

test("una ráfaga de toques sigue siendo un solo toque", async () => {
  for (let i = 0; i < 4; i++) await tocarLaPrimera("Quitar", 300);
  assert.equal(enCarrito().length, 2);
  assert.equal(MS_ENTRE_TOQUES_DE_QUITAR, 400);
});
