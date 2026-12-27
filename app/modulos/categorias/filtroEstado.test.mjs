// EL FILTRO DE ESTADO DE CATEGORÍAS SE ABRE CON SUS TRES OPCIONES Y FILTRA.
//
//   node --import ./scripts/alias-loader.mjs --test app/modulos/categorias/filtroEstado.test.mjs
//
// La página montada, con el selector de verdad. Las opciones le llegaban por
// `options`, que `SunmiSelectAdv` no lee, y se abría vacío.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body><main></main></body></html>", { url: "http://localhost/modulos/categorias", pretendToBeVisual: true });
for (const clave of ["window", "document", "HTMLElement", "Node", "Event", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "localStorage", "MutationObserver"]) {
  Object.defineProperty(globalThis, clave, { value: clave === "window" ? dom.window : dom.window[clave], configurable: true, writable: true });
}
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true, writable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const React = (await import("react")).default;
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { default: Pagina } = await import("@/app/modulos/categorias/page.jsx");
const { UserProvider } = await import("@/app/context/UserContext.jsx");
const { SearchParamsContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime.js");
const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime.js");

const CATEGORIAS = [{ id: 1, nombre: "Almacén", activo: true }, { id: 2, nombre: "Juguetes", activo: false }];
const pedidos = [];
globalThis.fetch = async (url) => {
  const u = new URL(url, "http://localhost");
  let cuerpo;
  if (u.pathname === "/api/me") cuerpo = { ok: true, user: { id: 1, nombre: "Admin", email: "a@a", rolId: 1, permisos: ["*"] } };
  else if (u.pathname === "/api/contexto-activo/get") cuerpo = { ok: true, localId: 2, nombre: "Local 1", esDeposito: false, grupoId: 1 };
  else {
    assert.equal(u.pathname, "/api/categorias/listar");
    const estado = u.searchParams.get("estado");
    pedidos.push(estado);
    const items = CATEGORIAS.filter((c) => estado === "todos" || c.activo === (estado === "activas"));
    cuerpo = { ok: true, items, total: items.length, totalPages: 1, tieneSinCategoria: false, error: null };
  }
  return { ok: true, status: 200, json: async () => cuerpo };
};

const raiz = createRoot(document.querySelector("main"));
after(() => act(async () => raiz.unmount()));

// Más que los 250 ms con que la página vuelve a la primera hoja.
const asentar = () => act(async () => { await new Promise((r) => setTimeout(r, 350)); });
const tocar = async (nodo) => {
  await act(async () => { nodo.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
  await asentar();
};
const boton = (texto) => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === texto);
const opciones = () => [...document.querySelectorAll(".sunmi-select-dropdown .cursor-pointer")];

test("se abre con Todas, Activas e Inactivas, y elegir Inactivas pide y muestra las inactivas", async () => {
  const router = { push() {}, replace() {}, back() {}, prefetch() {}, refresh() {} };
  await act(async () => {
    raiz.render(
      React.createElement(AppRouterContext.Provider, { value: router },
        React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams() },
          React.createElement(UserProvider, null, React.createElement(Pagina)))),
    );
  });
  await asentar();
  assert.deepEqual([...new Set(pedidos)], ["todos"]);

  assert.ok(boton("Todas"), "el selector cerrado no dice lo que está elegido");
  await tocar(boton("Todas"));
  assert.deepEqual(opciones().map((o) => o.textContent.trim()), ["Todas", "Activas", "Inactivas"]);

  await tocar(opciones()[2]);
  assert.equal(pedidos.at(-1), "inactivas");
  assert.ok(boton("Inactivas"));
  const tabla = document.querySelector("table").textContent;
  assert.ok(tabla.includes("Juguetes") && !tabla.includes("Almacén"), tabla);
});
