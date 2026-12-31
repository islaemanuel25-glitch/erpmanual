// EL PANEL EN LA COMPUTADORA: NADA SE PISA, LOS DECIMALES VAN CON COMA, Y LOS
// ENLACES QUE NO SE PUEDEN ABRIR NO SE MUESTRAN.
//
//   node --import ./scripts/alias-loader.mjs --test components/dashboard/panelEscritorio.test.mjs
//
// Monta la página REAL del Panel con respuestas que tienen la forma de las tres
// rutas (`app/api/dashboard/{resumen,ventas-recientes,actividad}`).

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/modulos/dashboard", pretendToBeVisual: true });
for (const clave of ["window", "document", "HTMLElement", "Node", "Event", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "localStorage", "sessionStorage", "MutationObserver"]) {
  Object.defineProperty(globalThis, clave, { value: clave === "window" ? dom.window : dom.window[clave], configurable: true, writable: true });
}
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true, writable: true });
globalThis.matchMedia = dom.window.matchMedia = () => ({ matches: true, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const React = (await import("react")).default;
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { default: Panel } = await import("@/app/modulos/dashboard/page.jsx");
const { default: StatsDelDia } = await import("@/components/pos-ventas/StatsDelDia.jsx");
const { UserProvider } = await import("@/app/context/UserContext.jsx");
const { PathnameContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime.js");
const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime.js");

const RESUMEN = { totalVentas: 15600, cantidadVentas: 4, ticketPromedio: 3900, itemsVendidos: 5.5, estadoFinanciero: { pendientes: 0 } };
const VENTA = { id: 9, numero: 120, fecha: "2026-12-30T18:15:00.000Z", total: 1500, formaPago: "efectivo", cliente: "Consumidor final" };
const ACTIVIDAD = { tipo: "venta", id: 9, descripcion: "Venta #120 — $1.500,00", usuario: "Marcela", fecha: "2026-12-30T18:15:00.000Z" };

let permisos = [];
globalThis.fetch = async (url) => {
  const { pathname } = new URL(url, "http://localhost");
  const contesta = (cuerpo) => ({ ok: true, status: 200, json: async () => cuerpo });
  switch (pathname) {
    case "/api/me":
      return contesta({ ok: true, user: { id: 1, nombre: "Cuenta", email: "a@a", rolId: 1, permisos, localId: 2 } });
    case "/api/dashboard/resumen":
      return contesta({ ok: true, resumen: RESUMEN });
    case "/api/dashboard/ventas-recientes":
      return contesta({ ok: true, ventas: [VENTA] });
    case "/api/dashboard/actividad":
      return contesta({ ok: true, actividad: [ACTIVIDAD] });
    case "/api/pos-ventas/stats-dia":
      return contesta({ ok: true, stats: { ventas: 4, total: 15600, items: 5.5 } });
    default:
      return contesta({ ok: true, items: [] });
  }
};

let raiz = null;
async function montar(pieza, suyos) {
  permisos = suyos;
  const main = document.body.appendChild(document.createElement("main"));
  raiz = createRoot(main);
  const router = { push() {}, replace() {}, back() {}, prefetch() {}, refresh() {} };
  await act(async () => {
    raiz.render(
      React.createElement(AppRouterContext.Provider, { value: router },
        React.createElement(PathnameContext.Provider, { value: "/modulos/dashboard" },
          React.createElement(UserProvider, null, pieza)))
    );
  });
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  return main;
}
afterEach(async () => {
  await act(async () => raiz?.unmount());
  raiz = null;
  document.body.replaceChildren();
});

const panel = (suyos) => montar(React.createElement(Panel), suyos);
const clases = (el) => (el.getAttribute("class") || "").split(/\s+/);

test("la grilla de accesos no tiene un alto fijo que la suba arriba de su título", async () => {
  const main = await panel(["*"]);
  const titulo = [...main.querySelectorAll("h3")].find((h) => h.textContent === "Accesos rápidos" && h.parentElement.textContent.includes("Personalizar"));
  assert.ok(titulo, "no se dibujó el bloque de accesos con Personalizar");
  const tarjeta = titulo.parentElement.parentElement;
  const cuerpo = titulo.parentElement.nextElementSibling;
  assert.ok(cuerpo.querySelectorAll("a").length > 6, "el administrador ve más de dos filas de accesos: si no, no prueba nada");
  // Un alto fijo en la fila, o un `min-h-0` que deje achicar el bloque, hacen
  // que la grilla centrada se derrame para los dos lados.
  for (const el of [cuerpo, tarjeta, tarjeta.parentElement]) {
    assert.deepEqual(clases(el).filter((c) => /^(\w+:)?(h|max-h)-|^(\w+:)?min-h-0$/.test(c)), [], `alto fijo o que se achica en «${el.className}»`);
  }
  // Las ventas no estiran la fila: ocupan el alto que dan los accesos.
  assert.ok(tarjeta.nextElementSibling.querySelector(":scope > .lg\\:absolute"), "la lista de ventas estira la fila");
});

test("5.5 se escribe 5,5: en el Panel y en la barra del POS", async () => {
  const main = await panel(["*"]);
  assert.match(main.textContent, /5,5/);
  assert.doesNotMatch(main.textContent, /5\.5/);
  await act(async () => raiz.unmount());
  const barra = await montar(React.createElement(StatsDelDia, { localId: 2 }), ["*"]);
  assert.match(barra.textContent, /5,5 items/);
});

test("«Ver todas» y «Ver historial» solo a quien puede abrir Reportes de ventas", async () => {
  for (const suyos of [["*"], ["ventas.ver_dia", "stock.ver", "reportes.ver"]]) {
    const con = await panel(suyos);
    assert.match(con.textContent, /Ver todas/, suyos.join(", "));
    assert.match(con.textContent, /Ver historial/, suyos.join(", "));
    await act(async () => raiz.unmount());
  }

  // `auditoria.ver` muestra el grupo Reportes en el menú, pero la pantalla de
  // ventas pide `reportes.ver`: con ese solo, el enlace llevaba a "sin permisos".
  for (const suyos of [["pos.usar"], ["stock.ver", "auditoria.ver"]]) {
    const sin = await panel(suyos);
    assert.match(sin.textContent, /Consumidor final/, "las ventas no se dibujaron: la prueba no prueba nada");
    assert.doesNotMatch(sin.textContent, /Ver todas|Ver historial/, suyos.join(", "));
    await act(async () => raiz.unmount());
  }
});

test("un cobro por Mercado Pago lo dice con su nombre, no «mercadopago»", async () => {
  VENTA.formaPago = "mercadopago";
  try {
    const main = await panel(["*"]);
    assert.match(main.textContent, /Mercado Pago/);
    assert.doesNotMatch(main.textContent, /mercadopago/);
  } finally {
    VENTA.formaPago = "efectivo";
  }
});

test("LA VENTA DE OTRO DÍA DICE EL DÍA, en «Últimas ventas» y en «Actividad reciente»; la de hoy, la hora sola", async () => {
  const veces = (main, x) => main.textContent.split(x).length - 1;
  // Las dos tarjetas, en las dos composiciones que arma la página.
  assert.equal(veces(await panel(["*"]), "30/12 15:15"), 4);
  await act(async () => raiz.unmount());
  const [antesVenta, antesActividad] = [VENTA.fecha, ACTIVIDAD.fecha];
  VENTA.fecha = ACTIVIDAD.fecha = new Date().toISOString();
  try {
    const main = await panel(["*"]);
    assert.ok(veces(main, "Consumidor final") > 0, "no se dibujó la venta");
    assert.doesNotMatch(main.textContent, /\d\d\/\d\d \d\d:\d\d/);
  } finally {
    [VENTA.fecha, ACTIVIDAD.fecha] = [antesVenta, antesActividad];
  }
});
