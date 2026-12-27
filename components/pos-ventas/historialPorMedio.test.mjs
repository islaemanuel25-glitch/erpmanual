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
//
// Y el selector de cajeros: ofrece los operadores del PIN y la cuenta con las
// ventas sin operador, elegir uno pide lo suyo, y filtrar no lo achica.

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

const BELEN = { id: 11, nombre: "Belen" };
const TIFFANY = { id: 12, nombre: "Tiffany" };
const venta = (id, total, formaPago, pagos, operador) => ({
  ...armarVentaParaTicket({
    id, numero: id, fecha: "2026-12-27T15:00:00.000Z", total, subtotal: total, formaPago, esFiado: formaPago === "fiado",
    detalles: [], pagos: pagos.map(([medio, monto]) => ({ medio, monto, comision: 0, neto: monto })),
    vendedor: { id: 1, nombre: "Minimarket unidas" },
  }),
  operador,
  turnoId: null,
  turno: null,
});
const MIXTA = venta(1, 3000, "mixto", [["EFECTIVO", 1200], ["MERCADOPAGO", 1800]], BELEN);
const EFECTIVO = venta(2, 500, "efectivo", [["EFECTIVO", 500]], TIFFANY);
const MP = venta(3, 900, "mercadopago", [["MERCADOPAGO", 900]], null);
/** Lo que contesta `historial-dia` para cada `formaPago`, antes de mirar el cajero. */
const RESPUESTAS = { TODAS: [MIXTA, EFECTIVO, MP], efectivo: [MIXTA, EFECTIVO], mercadopago: [MIXTA, MP] };

let raiz = null;
let pedidos = [];
let ultimo = null; // los parámetros del último pedido
async function montar(props = {}) {
  pedidos = [];
  globalThis.fetch = async (url) => {
    ultimo = Object.fromEntries(new URL(url, "http://localhost").searchParams);
    const { formaPago: medio = "TODAS", operadorId, vendedorId } = ultimo;
    pedidos.push(medio);
    const items = RESPUESTAS[medio].filter((v) =>
      operadorId ? String(v.operador?.id) === operadorId : vendedorId ? !v.operador && String(v.vendedor.id) === vendedorId : true);
    return { ok: true, json: async () => ({ ok: true, items }) };
  };
  document.body.innerHTML = "<div></div>";
  raiz = createRoot(document.body.firstChild);
  await act(async () => raiz.render(React.createElement(HistorialDia, { localId: 1, onCerrar() {}, onReimprimir() {}, ...props })));
  await act(async () => {});
}
afterEach(async () => {
  if (raiz) await act(async () => raiz.unmount());
  raiz = null;
});

const tocar = (nodo) => act(async () => { nodo.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
const boton = (texto) => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === texto);
const opciones = () => [...document.querySelectorAll(".sunmi-select-dropdown .cursor-pointer")];
async function elegir(actual, medio) {
  await tocar(boton(actual));
  const opcion = opciones().find((o) => o.textContent.trim() === medio);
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

// ── LOS CAJEROS ────────────────────────────────────────────────────────────

const renglones = () => [...document.querySelectorAll(".sunmi-row-hover")].map((x) => x.textContent);
/** Abre el selector de cajeros, lee lo que ofrece y lo cierra. */
async function ofrecidos(actual) {
  await tocar(boton(actual));
  const textos = opciones().map((o) => o.textContent.trim());
  await tocar(boton(actual));
  return textos;
}
const TODOS = ["Todos los cajeros", "Belen", "Tiffany", "Minimarket unidas"];

test("cajeros: ofrece a los operadores y a la cuenta sin operador, y elegir uno pide lo suyo", async () => {
  await montar({ puedeVerTodosCajeros: true });
  assert.deepEqual(await ofrecidos("Todos los cajeros"), TODOS);

  await elegir("Todos los cajeros", "Tiffany");
  await tocar(boton("Buscar"));
  assert.deepEqual(ultimo, { operadorId: "12" });
  assert.equal(renglones().length, 1);
  assert.match(renglones()[0], /#2.*Tiffany/);
  assert.deepEqual(await ofrecidos("Tiffany"), TODOS, "elegir un cajero achicó la lista");

  await elegir("Tiffany", "Minimarket unidas");
  await tocar(boton("Buscar"));
  assert.deepEqual(ultimo, { vendedorId: "1" });
  assert.equal(renglones().length, 1);
  assert.match(renglones()[0], /#3.*Minimarket unidas/);

  await elegir("Minimarket unidas", "Todos los cajeros");
  await tocar(boton("Buscar"));
  assert.deepEqual(ultimo, {});
  assert.equal(renglones().length, 3);
});

test("cajeros: filtrar por medio o por número no achica la lista", async () => {
  await montar({ puedeVerTodosCajeros: true });
  await elegir("Todas", "Efectivo");
  await tocar(boton("Buscar"));
  assert.equal(renglones().length, 2);
  assert.deepEqual(await ofrecidos("Todos los cajeros"), TODOS);

  await elegir("Efectivo", "Todas");
  const numero = document.querySelector('input[type="number"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(numero, "2");
    numero.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
  RESPUESTAS.TODAS = [EFECTIVO]; // lo que contesta la ruta con ese número
  try {
    await tocar(boton("Buscar"));
  } finally {
    RESPUESTAS.TODAS = [MIXTA, EFECTIVO, MP];
  }
  assert.deepEqual(ultimo, { numero: "2" });
  assert.equal(renglones().length, 1);
  assert.deepEqual(await ofrecidos("Todos los cajeros"), TODOS);
});

test("cajeros: el renglón y el detalle dicen el operador, y sin operador la cuenta", async () => {
  await montar();
  assert.equal(boton("Todos los cajeros"), undefined, "sin ver todo no hay selector");
  for (const [i, nombre] of ["Belen", "Tiffany", "Minimarket unidas"].entries()) {
    assert.ok(renglones()[i].includes(nombre), renglones()[i]);
    await tocar(document.querySelectorAll(".sunmi-row-hover")[i]);
    assert.ok(document.body.textContent.includes(`Cajero: ${nombre}`), nombre);
    await tocar([...document.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Cerrar").at(-1));
  }
});
