// EL CHIP "En espera · N" DEL POS, COMO LO VE LA CAJA.
//
//   node --import ./scripts/alias-loader.mjs --test components/pos-ventas/chipVentasEnEspera.test.mjs
//
// El defecto (2026-12-04, a49b154f): con la misma venta en espera, el chip se
// veía en la computadora y NO en el celular. Vivía en la barra de la caja, una
// sola fila con los botones a la derecha que no se encogen y miden más que el
// teléfono: el grupo de la izquierda —el local y el chip— quedaba en ancho
// cero, tapado. Además el chip solo se enteraba de una venta nueva al recargar.
//
// Acá se monta el hook y el chip de verdad en un DOM (jsdom), con la fila del
// título del shell, y el servidor es `fetch` contestando con la forma de la
// ruta (`{ ok, local, cantidad, items }`, los items armados por
// `vistaDeLaVentaEnEspera`, la misma función que usa el servidor). El reloj de
// 30 s es el de `mock.timers`: se adelanta, no se espera.

import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/", pretendToBeVisual: true });
for (const clave of ["window", "document", "HTMLElement", "Node", "Event", "MouseEvent", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"]) {
  Object.defineProperty(globalThis, clave, { value: clave === "window" ? dom.window : dom.window[clave], configurable: true, writable: true });
}
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true, writable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const React = (await import("react")).default;
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { AccionDePaginaProvider, useAccionDelShell } = await import("@/app/context/AccionDePaginaContext.jsx");
const { ChipVentasEnEspera, useChipVentasEnEsperaEnElTitulo } = await import("@/components/pos-ventas/HojaVentasEnEspera.jsx");
const { CADA_CUANTO_CONSULTA_MS, useVentasEnEspera } = await import("@/components/pos-ventas/useVentasEnEspera.js");
const { vistaDeLaVentaEnEspera } = await import("@/lib/pos-ventas/ventaEnEspera.js");

const LOCAL = 3;

// Una venta en espera como la devuelve la ruta: armada por la función del
// servidor y pasada por JSON, como viaja.
const venta = (id) =>
  JSON.parse(
    JSON.stringify(
      vistaDeLaVentaEnEspera(
        { id, localId: LOCAL, clienteId: null, origen: "CHAT", creadoEn: new Date("2026-12-04T15:00:00Z"), renglones: [{ productoLocalId: 10, cantidad: "1", orden: 0 }] },
        new Map(),
        { local: "Depósito", autor: "Ana" }
      )
    )
  );

/** El servidor: `ventas` son las de ahora; `falla` ("red" | "500") simula un error. */
function servidor() {
  const s = { ventas: [], falla: null, pedidos: [] };
  globalThis.fetch = async (url) => {
    const u = new URL(url, "http://localhost");
    s.pedidos.push(Object.fromEntries(u.searchParams));
    assert.equal(u.pathname, "/api/pos-ventas/en-espera");
    if (s.falla === "red") throw new TypeError("Failed to fetch");
    if (s.falla === "500") return { ok: false, status: 500, json: async () => ({ ok: false, error: "No se pudieron leer las ventas en espera." }) };
    const datos = { ok: true, local: "Depósito", cantidad: s.ventas.length, items: s.ventas };
    return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(datos)) };
  };
  return s;
}

const visibilidad = (estado) => {
  Object.defineProperty(document, "visibilityState", { value: estado, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
};

// La fila del título del shell, como la arma `LayoutBase` debajo de md.
function FilaDelShell() {
  return React.createElement("div", { "data-fila-shell": "" }, React.createElement("span", null, "POS Ventas"), useAccionDelShell());
}

const abiertas = [];
let consultarDesdeAfuera = null;

// Lo que hace la página con el hook y el chip, nada más.
function Pos({ localId }) {
  const { ventas, consultar } = useVentasEnEspera(localId);
  consultarDesdeAfuera = consultar;
  const abrir = React.useCallback(() => abiertas.push(true), []);
  useChipVentasEnEsperaEnElTitulo(ventas, abrir);
  return React.createElement("div", { "data-barra": "" }, React.createElement(ChipVentasEnEspera, { ventas, onAbrir: abrir, className: "hidden md:inline-flex" }));
}

const montadas = [];
async function montar(localId = LOCAL) {
  const raiz = document.createElement("div");
  document.body.appendChild(raiz);
  const root = createRoot(raiz);
  montadas.push(root);
  await act(async () => {
    root.render(React.createElement(AccionDePaginaProvider, null, React.createElement(FilaDelShell), React.createElement(Pos, { localId })));
  });
  await act(async () => {});
  return raiz;
}

// Las comparaciones van sobre el texto, nunca sobre el nodo: un `assert` que
// falla con un nodo de jsdom intenta imprimir el DOM entero y se queda sin memoria.
const chipDelShell = (raiz) => raiz.querySelector("[data-fila-shell] [data-chip-en-espera]");
const chipDeLaBarra = (raiz) => raiz.querySelector("[data-barra] [data-chip-en-espera]");

async function pasan30s() {
  await act(async () => mock.timers.tick(CADA_CUANTO_CONSULTA_MS));
  await act(async () => {});
}

beforeEach(() => {
  mock.timers.enable({ apis: ["setInterval"] });
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  abiertas.length = 0;
});

afterEach(async () => {
  for (const r of montadas.splice(0)) await act(async () => r.unmount());
  document.body.innerHTML = "";
  mock.timers.reset();
});

// Ninguna clase que lo esconda en pantalla chica: ni `hidden` suelto ni con
// una variante que aplique debajo de md.
const ESCONDE = /^(?:(?:max-[\w-]+|sm|xs):)?(?:hidden|invisible|sr-only|collapse)$/;
function clasesQueEsconden(nodo, hasta) {
  const malas = [];
  for (let n = nodo; n && n !== hasta; n = n.parentElement) {
    for (const c of n.classList) if (ESCONDE.test(c)) malas.push(c);
    if (n.hidden || n.style.display === "none" || n.style.visibility === "hidden") malas.push("estilo");
  }
  return malas;
}

// ══════════════════════════════════════════════════════════════════════════
test("sin ventas en espera no hay chip en ningún lado, y la fila del título queda solo con el título", async () => {
  const s = servidor();
  const raiz = await montar();
  assert.equal(s.pedidos.length, 1, "consulta al abrir");
  assert.deepEqual(s.pedidos[0], { localId: String(LOCAL) });
  assert.equal(raiz.querySelector("[data-chip-en-espera]")?.textContent ?? null, null);
  assert.equal(raiz.querySelector("[data-fila-shell]").childElementCount, 1);
});

test("aparece una venta con el POS abierto: a los 30 s el chip está en la fila del título, visible, sin recargar", async () => {
  const s = servidor();
  const raiz = await montar();
  assert.equal(chipDelShell(raiz)?.textContent ?? null, null);
  assert.equal(CADA_CUANTO_CONSULTA_MS, 30_000, "cada 30 segundos, lo pedido");
  s.ventas = [venta(7)];
  await pasan30s();
  assert.equal(s.pedidos.length, 2);
  const chip = chipDelShell(raiz);
  assert.ok(chip, "el chip está en la fila del título");
  assert.equal(chip.textContent, "En espera · 1");
  // En el celular: ninguna clase de pantalla chica lo oculta, ni a él ni a la
  // fila (que en el shell es `md:hidden`: se ve justamente debajo de md).
  assert.deepEqual(clasesQueEsconden(chip, raiz), []);
  // Y abre la hoja.
  await act(async () => chip.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  assert.equal(abiertas.length, 1);
});

test("en la computadora sigue igual: el chip de la barra existe y solo se muestra desde md; el shell no dibuja el del título", async () => {
  const s = servidor();
  s.ventas = [venta(7), venta(8)];
  const raiz = await montar();
  const barra = chipDeLaBarra(raiz);
  assert.equal(barra.textContent, "En espera · 2");
  assert.ok(barra.classList.contains("hidden") && barra.classList.contains("md:inline-flex"));
  // La fila del título del shell es solo del celular, y el encabezado de
  // escritorio no lee el slot de acción.
  const layout = readFileSync("components/LayoutBase.jsx", "utf8").replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
  assert.match(layout, /<div className="md:hidden px-4 py-3 text-xl2 font-bold">\s*\{accionDePagina \? \(\s*<div className="flex items-center justify-between gap-3">\s*<span className="min-w-0 truncate">\{tituloMobile\}<\/span>\s*\{accionDePagina\}/);
  const header = readFileSync("components/Header.jsx", "utf8").replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(header, /useAccionDelShell/);
});

test("con la pestaña oculta no consulta; al volver a la vista, consulta en el acto", async () => {
  const s = servidor();
  const raiz = await montar();
  visibilidad("hidden");
  s.ventas = [venta(7)];
  await pasan30s();
  await pasan30s();
  assert.equal(s.pedidos.length, 1, "oculta: ninguna consulta nueva");
  assert.equal(chipDelShell(raiz)?.textContent ?? null, null);
  await act(async () => visibilidad("visible"));
  await act(async () => {});
  assert.equal(s.pedidos.length, 2);
  assert.equal(chipDelShell(raiz).textContent, "En espera · 1");
});

test("un error de red o un 500 no rompe nada: el chip queda como estaba, y la siguiente consulta lo pone al día", async () => {
  const s = servidor();
  s.ventas = [venta(7)];
  const raiz = await montar();
  assert.equal(chipDelShell(raiz).textContent, "En espera · 1");
  s.ventas = [];
  s.falla = "red";
  await pasan30s();
  assert.equal(chipDelShell(raiz).textContent, "En espera · 1");
  s.falla = "500";
  await pasan30s();
  assert.equal(chipDelShell(raiz).textContent, "En espera · 1");
  assert.equal(s.pedidos.length, 3);
  s.falla = null;
  await pasan30s();
  assert.equal(chipDelShell(raiz)?.textContent ?? null, null);
});

test("después de retomar, la página vuelve a consultar y el chip baja", async () => {
  const s = servidor();
  s.ventas = [venta(7), venta(8)];
  const raiz = await montar();
  assert.equal(chipDelShell(raiz).textContent, "En espera · 2");
  // La caja se llevó la 7: la página llama a `consultar` en el finally.
  s.ventas = [venta(8)];
  await act(async () => consultarDesdeAfuera());
  assert.equal(chipDelShell(raiz).textContent, "En espera · 1");
  assert.equal(chipDeLaBarra(raiz).textContent, "En espera · 1");
  s.ventas = [];
  await act(async () => consultarDesdeAfuera());
  assert.equal(raiz.querySelector("[data-chip-en-espera]")?.textContent ?? null, null);
});

test("solo cuenta la última respuesta: una consulta vieja que vuelve tarde no repone la venta retomada", async () => {
  const s = servidor();
  const raiz = await montar();
  let soltarVieja;
  const fetchReal = globalThis.fetch;
  globalThis.fetch = (url) =>
    new Promise((r) => {
      soltarVieja = () => r({ ok: true, status: 200, json: async () => ({ ok: true, items: [venta(7)] }) });
    });
  const vieja = consultarDesdeAfuera();
  globalThis.fetch = fetchReal;
  s.ventas = [];
  await act(async () => consultarDesdeAfuera());
  await act(async () => {
    soltarVieja();
    await vieja;
  });
  assert.equal(chipDelShell(raiz)?.textContent ?? null, null);
});
