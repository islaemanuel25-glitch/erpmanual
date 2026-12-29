// RECIBIR MERCADERÍA SE VE Y SE USA EN LA COMPUTADORA.
//
//   node --import ./scripts/alias-loader.mjs --test components/compras-proveedor/recibirMercaderiaEscritorio.test.mjs
//
// Desde f0238d9b (2026-09-20) la página dibujaba solo la versión del celular,
// con `md:hidden`, y desde 768 px quedaba vacía. Build y suite en verde.
//
// Monta la página REAL en jsdom con el ancho que se le pide. Los pedidos tienen
// la forma que arma `app/api/compras-proveedor/listar/route.js` en `mapped`.
//
// Contraprueba (2026-12-29): sacando de la página el `if (desdeMd)`, dan rojo
// los cinco de la computadora y sigue verde el del celular.

import { afterEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

// Martes 29 de diciembre: los de hace 5 y 12 días caen en el mismo mes.
mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-29T15:00:00-03:00") });

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://localhost/modulos/compras-proveedor/recepcion",
  pretendToBeVisual: true,
});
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
const { default: Pagina } = await import("@/app/modulos/compras-proveedor/recepcion/page.jsx");
const { UserProvider } = await import("@/app/context/UserContext.jsx");
const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime.js");

const pedido = (id, enviado, extra = {}) => ({
  id, estado: "ENVIADO", notas: null, proveedorNombre: `Proveedor ${id}`, proveedorId: id,
  depositoNombre: "Depósito", depositoId: 1, cantItems: 4, totalEstimado: 1000, totalFacturado: null,
  pagoParcial: false, fechaConfirmado: enviado, fechaEnviado: enviado, fechaRecibido: null, createdAt: enviado, ...extra,
});
const DE_12 = pedido(1250, "2026-12-17T10:00:00-03:00", { totalFacturado: 1234.5 });
const DE_5 = pedido(1258, "2026-12-24T18:05:00-03:00");
const DE_HOY = pedido(1262, "2026-12-29T09:30:00-03:00");

let raiz = null;
let pedidas = [];
let empujadas = [];
const asentar = async () => {
  for (let i = 0; i < 10; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
};

async function montar({ px = 1366, items = [DE_12, DE_HOY, DE_5], crear = { ok: true, item: { id: 77 } }, demorado = false } = {}) {
  ancho = px;
  pedidas = [];
  empujadas = [];
  globalThis.fetch = async (url, opciones) => {
    const ruta = new URL(url, "http://localhost").pathname;
    pedidas.push({ ruta, cuerpo: opciones?.body ? JSON.parse(opciones.body) : null });
    const respuestas = {
      "/api/me": { ok: true, user: { id: 1, nombre: "Admin", permisos: ["compras.ver"] } },
      "/api/contexto-activo/get": { ok: true, localId: 2, nombre: "Local 1", esDeposito: false, grupoId: 1 },
      "/api/compras-proveedor/listar": { ok: true, items, total: items.length },
      "/api/proveedores/listar": { ok: true, items: [{ id: 5, nombre: "Arcor" }, { id: 6, nombre: "Mauro" }] },
      "/api/compras-proveedor/crear": crear,
    };
    if (demorado && ruta === "/api/compras-proveedor/listar") return new Promise(() => {});
    return { ok: true, status: 200, json: async () => respuestas[ruta] };
  };
  document.body.innerHTML = "<main></main>";
  raiz = createRoot(document.querySelector("main"));
  const router = { push: (u) => empujadas.push(u), replace() {}, back() {}, prefetch() {}, refresh() {} };
  await act(async () => raiz.render(
    React.createElement(AppRouterContext.Provider, { value: router },
      React.createElement(UserProvider, null, React.createElement(Pagina)))
  ));
  await asentar();
}
afterEach(async () => {
  if (raiz) await act(async () => raiz.unmount());
  raiz = null;
});

const texto = () => document.querySelector("main").textContent;
const boton = (t) => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === t);
const hoja = (t) => [...document.querySelectorAll("main *")].find((e) => !e.children.length && e.textContent.trim() === t);
const tocar = async (el) => {
  assert.ok(el, "no está lo que había que tocar");
  await act(async () => el.dispatchEvent(new window.MouseEvent("click", { bubbles: true })));
  await asentar();
};
const buscar = async (t) => {
  const campo = document.querySelector("main input");
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(campo, t);
    campo.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await asentar();
};
const renglones = () => [...document.querySelectorAll("tr[data-sunmi-row]")];
const celdas = (fila) => [...fila.children].map((td) => td.textContent.trim());

test("computadora · tres pedidos: un renglón cada uno, del más reciente al más viejo, con sus datos", async () => {
  await montar();
  await tocar(boton("Mes"));
  assert.ok(!document.querySelector("main").innerHTML.includes("md:hidden"), "dibujó la versión del celular");
  assert.deepEqual([...document.querySelectorAll("th")].map((t) => t.textContent), ["Pedido", "Proveedor", "Enviado", "Espera", "Productos", "Estimado al pedir", "Te facturó", ""]);
  assert.deepEqual(renglones().map(celdas), [
    ["#1262", "Proveedor 1262", "29/12/2026 09:30", "Hoy", "4", "$1.000,00", "—", "Recibir"],
    ["#1258", "Proveedor 1258", "24/12/2026 18:05", "5 días", "4", "$1.000,00", "—", "Recibir"],
    ["#1250", "Proveedor 1250", "17/12/2026 10:00", "12 días", "4", "$1.000,00", "$1.234,50", "Recibir"],
  ]);
  const enRojo = renglones().filter((f) => f.querySelector(".sunmi-text-danger")).map((f) => celdas(f)[0]);
  assert.deepEqual(enRojo, ["#1250"], "el rojo va solo en el que pasó los días operativos");
  assert.ok(texto().includes("3 pedidos esperando · $3.000,00 estimado al pedir · el más viejo hace 12 días"));
  await tocar(renglones()[1].querySelector("button"));
  assert.deepEqual(empujadas, ["/modulos/compras-proveedor/1258"]);
  assert.equal(pedidas.filter((p) => p.ruta === "/api/compras-proveedor/listar").length, 1, "la lista se pide una sola vez");
});

test("computadora · arranca en Semana, y con un solo pedido el resumen va en singular", async () => {
  await montar({ items: [pedido(9, "2026-12-28T10:00:00-03:00")] });
  assert.equal(boton("Semana").getAttribute("aria-pressed"), "true");
  assert.ok(texto().includes("1 pedido esperando · $1.000,00 estimado al pedir · el más viejo hace 1 día"));
  assert.equal(celdas(renglones()[0])[3], "1 día");
  await tocar(boton("Volver"));
  assert.deepEqual(empujadas, ["/modulos/compras"]);
});

test("computadora · sin pedidos, sin coincidencias y cargando, adentro de la tabla", async () => {
  await montar({ items: [] });
  assert.ok(texto().includes("Sin pedidos esperando"));
  assert.equal(document.querySelector("tbody").textContent, "No hay pedidos esperando mercadería en este período.");
  await buscar("zzz");
  assert.equal(document.querySelector("tbody").textContent, "No hay pedidos que coincidan con “zzz”.");
  await act(async () => raiz.unmount());
  await montar({ demorado: true });
  assert.ok(document.querySelector("tbody .animate-spin"), "cargando no muestra el anillo");
  assert.ok(!texto().includes("Sin pedidos"), "mientras carga no se sabe si hay pedidos");
});

test("computadora · «Llegó algo sin pedido» muestra los proveedores y elegir uno manda la clave de intento", async () => {
  await montar();
  await tocar(boton("Llegó algo sin pedido"));
  assert.ok(hoja("Arcor") && hoja("Mauro"), "no están los proveedores");
  assert.equal(renglones().length, 0);
  await tocar(hoja("Arcor"));
  const { cuerpo } = pedidas.find((p) => p.ruta === "/api/compras-proveedor/crear");
  assert.equal(cuerpo.proveedorId, 5);
  assert.equal(cuerpo.nacidoDeFactura, true);
  assert.ok(cuerpo.idempotencyKey, "no mandó la clave de intento");
  assert.deepEqual(empujadas, ["/modulos/compras-proveedor/77"]);
});

test("computadora · si no se pudo crear, el error se ve, el reintento lleva la misma clave y Volver regresa a la lista", async () => {
  await montar({ crear: { ok: false, error: "El proveedor está inactivo." } });
  await tocar(boton("Llegó algo sin pedido"));
  await tocar(hoja("Arcor"));
  assert.equal(document.querySelector("[role=alert]")?.textContent, "El proveedor está inactivo.");
  await tocar(hoja("Arcor"));
  const claves = pedidas.filter((p) => p.ruta === "/api/compras-proveedor/crear").map((p) => p.cuerpo.idempotencyKey);
  assert.equal(claves.length, 2);
  assert.equal(claves[0], claves[1]);
  await tocar(boton("Volver"));
  assert.ok(renglones().length > 0, "Volver no regresó a la lista");
  assert.deepEqual(empujadas, []);
});

test("celular · debajo de 768 px sigue la versión del celular, sin tabla", async () => {
  await montar({ px: 767 });
  const pantalla = document.querySelector("main").firstElementChild;
  assert.equal(pantalla.className, "md:hidden p-2");
  assert.ok(!document.querySelector("table"));
  assert.ok(texto().includes("Sacale una foto a la factura y se arma solo"));
});
