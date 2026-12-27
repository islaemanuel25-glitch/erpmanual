// EL HISTORIAL DEL DÍA, FILTRADO POR UN MEDIO, SUMA LO QUE SE PAGÓ CON ESE MEDIO.
//
//   node --import ./scripts/alias-loader.mjs --test components/pos-ventas/historialPorMedio.test.mjs
//
// La pantalla montada, con el selector y el botón de verdad. Las ventas tienen
// la forma que arma `armarVentaParaTicket`, la que contesta `historial-dia`.
//
// Lo que se afirma: con Efectivo, el total de arriba es la suma de los importes
// de la lista y ninguno trae plata de otro medio; elegir otro medio en el
// selector sin tocar Buscar no mueve ningún importe; y el selector tiene
// opciones —le llegaban por `options`, que la pieza no lee, y se abría vacío—.

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/", pretendToBeVisual: true });
for (const clave of ["window", "document", "HTMLElement", "Node", "Event", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "MutationObserver"]) {
  Object.defineProperty(globalThis, clave, { value: clave === "window" ? dom.window : dom.window[clave], configurable: true, writable: true });
}
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true, writable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const React = (await import("react")).default;
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { armarVentaParaTicket } = await import("@/lib/pos-ventas/ventaParaTicket");
const { default: HistorialDia } = await import("@/components/pos-ventas/HistorialDia.jsx");

const venta = (id, total, formaPago, pagos) => ({
  ...armarVentaParaTicket({
    id, numero: id, fecha: "2026-12-27T15:00:00.000Z", total, subtotal: total, formaPago, esFiado: formaPago === "fiado",
    detalles: [], pagos: pagos.map(([medio, monto]) => ({ medio, monto, comision: 0, neto: monto })),
    vendedor: { id: 1, nombre: "Ana" },
  }),
  turnoId: null,
  turno: null,
});
const MIXTA = venta(1, 3000, "mixto", [["EFECTIVO", 1200], ["MERCADOPAGO", 1800]]);
const EFECTIVO = venta(2, 500, "efectivo", [["EFECTIVO", 500]]);
const MP = venta(3, 900, "mercadopago", [["MERCADOPAGO", 900]]);
/** Lo que contesta `historial-dia` para cada `formaPago`. */
const RESPUESTAS = { TODAS: [MIXTA, EFECTIVO, MP], efectivo: [MIXTA, EFECTIVO], mercadopago: [MIXTA, MP] };

let raiz = null;
let pedidos = [];
async function montar() {
  pedidos = [];
  globalThis.fetch = async (url) => {
    const medio = new URL(url, "http://localhost").searchParams.get("formaPago") ?? "TODAS";
    pedidos.push(medio);
    return { ok: true, json: async () => ({ ok: true, items: RESPUESTAS[medio] }) };
  };
  document.body.innerHTML = "<div></div>";
  raiz = createRoot(document.body.firstChild);
  await act(async () => raiz.render(React.createElement(HistorialDia, { localId: 1, onCerrar() {}, onReimprimir() {} })));
  await act(async () => {});
}
afterEach(async () => {
  if (raiz) await act(async () => raiz.unmount());
  raiz = null;
});

const tocar = (nodo) => act(async () => { nodo.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
const boton = (texto) => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === texto);
async function elegir(actual, medio) {
  await tocar(boton(actual));
  const opcion = [...document.querySelectorAll(".sunmi-select-dropdown .cursor-pointer")].find((o) => o.textContent.trim() === medio);
  assert.ok(opcion, `el selector no ofrece "${medio}"`);
  await tocar(opcion);
}
/** El total de arriba y el importe de cada renglón, como se leen. */
const importes = () => [...document.body.textContent.matchAll(/\$([\d.]+,\d\d)/g)].map((m) => m[1]);

test("con Efectivo: el total y cada importe son lo pagado en efectivo; sin filtro, todo como siempre", async () => {
  await montar();
  assert.deepEqual(importes(), ["4.400,00", "3.000,00", "500,00", "900,00"]);

  await elegir("Todas", "Efectivo");
  assert.deepEqual(importes(), ["4.400,00", "3.000,00", "500,00", "900,00"], "elegir sin buscar movió los importes");
  await tocar(boton("Buscar"));
  assert.deepEqual(importes(), ["1.700,00", "1.200,00", "500,00"]);

  await elegir("Efectivo", "MercadoPago");
  assert.deepEqual(importes(), ["1.700,00", "1.200,00", "500,00"], "elegir sin buscar movió los importes");
  await tocar(boton("Buscar"));
  assert.deepEqual(importes(), ["2.700,00", "1.800,00", "900,00"]);
  assert.deepEqual(pedidos.filter((m, i) => m !== pedidos[i - 1]), ["TODAS", "efectivo", "mercadopago"]);
});

test("al abrir la venta se ve entera, con sus dos pagos", async () => {
  await montar();
  await elegir("Todas", "Efectivo");
  await tocar(boton("Buscar"));
  await tocar([...document.querySelectorAll(".sunmi-row-hover")].find((x) => x.textContent.includes("#1")));
  const detalle = document.body.textContent;
  for (const importe of ["3.000,00", "1.200,00", "1.800,00"]) assert.ok(detalle.includes(importe), `falta ${importe}`);
});
