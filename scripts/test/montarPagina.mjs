// UNA PÁGINA REAL MONTADA EN JSDOM, CON EL ANCHO QUE SE LE PIDE.
//
// Pone el DOM, el shell que captura título y acción, el router y un `fetch` que
// contesta lo que se le diga. Se importa ANTES que la página: los globales del
// navegador tienen que estar cuando se carga React.

import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/", pretendToBeVisual: true });
for (const clave of ["window", "document", "HTMLElement", "HTMLInputElement", "Node", "Event", "MouseEvent", "KeyboardEvent", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "localStorage", "sessionStorage", "MutationObserver"]) {
  Object.defineProperty(globalThis, clave, { value: clave === "window" ? dom.window : dom.window[clave], configurable: true, writable: true });
}
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true, writable: true });
let ancho = 1366;
dom.window.matchMedia = (q) => ({
  matches: ancho >= Number(/min-width:\s*(\d+)px/.exec(String(q))?.[1] ?? Infinity),
  media: q,
  addEventListener() {},
  removeEventListener() {},
});
globalThis.matchMedia = dom.window.matchMedia;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const React = (await import("react")).default;
const { act } = React;
const { createRoot } = await import("react-dom/client");
const { AccionDePaginaProvider, useAccionDelShell, useTituloDelShell } = await import("@/app/context/AccionDePaginaContext.jsx");
const { SearchParamsContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime.js");
const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime.js");
const { UserProvider } = await import("@/app/context/UserContext.jsx");
const { SunmiToaster } = await import("@/components/sunmi/SunmiToast.jsx");

/** Lo que pasó en la última página montada. */
export const visto = { titulo: null, pedidas: [], empujadas: [] };
let raiz = null;

function Shell({ children }) {
  const accion = useAccionDelShell();
  visto.titulo = useTituloDelShell();
  // La fila de la acción es solo del celular.
  return React.createElement("div", null, ancho < 768 ? React.createElement("aside", null, accion) : null, React.createElement("article", null, children));
}

export const asentar = async () => {
  for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 8)); });
};

/**
 * @param Pagina    el componente de la ruta
 * @param px        el ancho de la ventana
 * @param url       la dirección, con su consulta; el último tramo es el `id`
 * @param permisos  los de quien mira
 * @param rutas     `{ "/api/…": respuesta | (cuerpo) => respuesta }`
 */
export async function montarPagina(Pagina, { px = 1366, url, permisos = ["*"], rutas = {} }) {
  ancho = px;
  Object.assign(visto, { titulo: null, pedidas: [], empujadas: [] });
  dom.window.history.replaceState(null, "", url);
  const { pathname, searchParams } = new URL(url, "http://localhost");
  const id = pathname.split("/").pop();
  const respuestas = {
    "/api/me": { ok: true, user: { id: 1, nombre: "Alguien", permisos } },
    "/api/contexto-activo/get": { ok: true, localId: 1, nombre: "depo", esDeposito: true, grupoId: 1 },
    ...rutas,
  };
  globalThis.fetch = async (pedida, opciones) => {
    const { pathname: ruta, search } = new URL(pedida, "http://localhost");
    visto.pedidas.push({ ruta, consulta: search, cuerpo: typeof opciones?.body === "string" ? JSON.parse(opciones.body) : null });
    const respuesta = respuestas[ruta] ?? { ok: false };
    const datos = typeof respuesta === "function" ? await respuesta(visto.pedidas.at(-1).cuerpo) : respuesta;
    return { ok: true, status: 200, json: async () => datos };
  };
  document.body.innerHTML = "<main></main>";
  raiz = createRoot(document.querySelector("main"));
  const router = { push: (u) => visto.empujadas.push(u), replace() {}, back() {}, prefetch() {}, refresh() {} };
  const params = Object.assign(Promise.resolve({ id }), { status: "fulfilled", value: { id } });
  await act(async () => raiz.render(
    React.createElement(AppRouterContext.Provider, { value: router },
      React.createElement(SearchParamsContext.Provider, { value: searchParams },
        React.createElement(UserProvider, null,
          React.createElement(AccionDePaginaProvider, null,
            React.createElement(Shell, null, React.createElement(Pagina, { params })),
            React.createElement(SunmiToaster)))))
  ));
  await asentar();
}

export async function desmontarPagina() {
  if (raiz) await act(async () => raiz.unmount());
  raiz = null;
}

export const textoDe = (el) => el.textContent.replace(/\u00a0/g, " ").trim();
export const botones = (en = document) => [...en.querySelectorAll("button")].map(textoDe);
export const boton = (t, en = document) => [...en.querySelectorAll("button")].find((b) => textoDe(b) === t);
export async function tocar(el) {
  if (!el) throw new Error("no está lo que había que tocar");
  await act(async () => el.dispatchEvent(new window.MouseEvent("click", { bubbles: true })));
  await asentar();
}
