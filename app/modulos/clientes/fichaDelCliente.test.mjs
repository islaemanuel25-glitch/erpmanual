// LA FICHA DEL CLIENTE, MONTADA.
//
//   node --import ./scripts/alias-loader.mjs --test app/modulos/clientes/fichaDelCliente.test.mjs
//
// La página de verdad, con las respuestas que dan las rutas. Recargada, la
// ubicación llega después del primer dibujo: la ficha tiene que esperarla en vez
// de avisar que no hay y quedarse así.

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body><main></main></body></html>", { url: "http://localhost/modulos/clientes/7", pretendToBeVisual: true });
for (const clave of ["window", "document", "HTMLElement", "Node", "Event", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "localStorage", "MutationObserver"]) {
  Object.defineProperty(globalThis, clave, { value: clave === "window" ? dom.window : dom.window[clave], configurable: true, writable: true });
}
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true, writable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const React = (await import("react")).default;
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { default: Ficha } = await import("@/app/modulos/clientes/[id]/page.jsx");
const { UserProvider } = await import("@/app/context/UserContext.jsx");
const { PathParamsContext, SearchParamsContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime.js");
const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime.js");

const CONTEXTO = { ok: true, localId: 2, nombre: "Local 1", esDeposito: false, grupoId: 1 };
const CLIENTE = { id: 7, grupoId: 1, localId: 2, nombre: "Marta", documento: null, telefono: null, email: null, direccion: null, activo: true, limiteCredito: null, descuentoPorcentaje: null, listaPrecio: null, tags: [] };

let raiz = null;
let soltarContexto = null;
let pedidos = [];
let idas = [];

const respuesta = (cuerpo, status = 200) => ({ ok: status < 400, status, json: async () => cuerpo });
const asentar = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const texto = () => document.querySelector("main").textContent;

/** Abre la ficha 7. La ubicación queda retenida hasta `soltarContexto(cuerpo, status)`. */
async function abrirFicha() {
  pedidos = [];
  idas = [];
  const contexto = new Promise((r) => { soltarContexto = (cuerpo, status) => r(respuesta(cuerpo, status)); });
  globalThis.fetch = async (url) => {
    const u = new URL(url, "http://localhost");
    pedidos.push(`${u.pathname}${u.search}`);
    // El usuario de una cuenta sin local fijo: la ubicación la eligió al entrar.
    if (u.pathname === "/api/me") return respuesta({ ok: true, user: { id: 1, nombre: "Admin", email: "a@a", rolId: 1, localId: null, permisos: ["*"] } });
    if (u.pathname === "/api/contexto-activo/get") return contexto;
    if (u.pathname === "/api/clientes/7") return respuesta({ ok: true, cliente: CLIENTE });
    throw new Error(`pedido no previsto: ${u.pathname}`);
  };
  raiz = createRoot(document.querySelector("main"));
  const router = { push: (a) => idas.push(a), replace() {}, back() {}, prefetch() {}, refresh() {} };
  await act(async () => {
    raiz.render(
      React.createElement(AppRouterContext.Provider, { value: router },
        React.createElement(PathParamsContext.Provider, { value: { id: "7" } },
          React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams() },
            React.createElement(UserProvider, null, React.createElement(Ficha))))),
    );
  });
  await asentar();
}

afterEach(() => act(async () => raiz.unmount()));

test("recargada: mientras la ubicación no llega espera, y al llegar muestra al cliente", async () => {
  await abrirFicha();
  assert.equal(texto(), "Cargando...", "avisó antes de saber la ubicación");
  assert.ok(!pedidos.some((p) => p.startsWith("/api/clientes/")), "pidió el cliente sin ubicación");

  await act(async () => soltarContexto(CONTEXTO));
  await asentar();
  assert.match(texto(), /Cliente: Marta/);
  assert.ok(!texto().includes("No hay contexto"));
  assert.ok(pedidos.includes("/api/clientes/7?localId=2"), pedidos.join(" · "));
});

test("sin ubicación elegida manda a elegirla, igual que la lista", async () => {
  await abrirFicha();
  await act(async () => soltarContexto({ ok: false, needsContexto: true }, 409));
  await asentar();
  assert.deepEqual(idas, ["/inicio"]);
  assert.ok(!texto().includes("No hay contexto"));
});

test("si la ubicación no se pudo leer, ahí sí avisa", async () => {
  await abrirFicha();
  await act(async () => soltarContexto({ ok: false, error: "Error interno" }, 500));
  await asentar();
  assert.match(texto(), /No hay contexto operativo activo\./);
});
