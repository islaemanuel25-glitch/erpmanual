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
// los cinco de la computadora y sigue verde el del celular. La de cada arreglo
// del 2026-12-30 se corrió sacando ese arreglo: ver el commit.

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
const { default: Pedido } = await import("@/app/modulos/compras-proveedor/[id]/page.jsx");
const { AccionDePaginaProvider, useAccionDelShell } = await import("@/app/context/AccionDePaginaContext.jsx");
const { SearchParamsContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime.js");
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
const RECIBIR = "/modulos/compras-proveedor/recepcion";
const asentar = async () => {
  for (let i = 0; i < 10; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
};

// El shell pone la acción de la página en una fila que es solo del celular.
function Shell({ children }) {
  const accion = useAccionDelShell();
  return React.createElement("div", null, ancho < 768 ? React.createElement("aside", null, accion) : null, children);
}

/** `url`: la de la lista (por defecto) o la de un pedido, con su consulta. */
async function montar({ px = 1366, url = RECIBIR, estado = "ENVIADO", items = [DE_12, DE_HOY, DE_5], crear = { ok: true, item: { id: 77 } }, demorado = false } = {}) {
  ancho = px;
  pedidas = [];
  empujadas = [];
  dom.window.history.replaceState(null, "", url);
  const { pathname, searchParams } = new URL(url, "http://localhost");
  const id = pathname.split("/").pop();
  const esLista = pathname === RECIBIR;
  globalThis.fetch = async (pedida, opciones) => {
    const ruta = new URL(pedida, "http://localhost").pathname;
    pedidas.push({ ruta, cuerpo: opciones?.body ? JSON.parse(opciones.body) : null });
    const respuestas = {
      "/api/me": { ok: true, user: { id: 1, nombre: "Admin", permisos: ["compras.ver"] } },
      "/api/contexto-activo/get": { ok: true, localId: 2, nombre: "Local 1", esDeposito: false, grupoId: 1 },
      "/api/compras-proveedor/listar": { ok: true, items, total: items.length },
      "/api/proveedores/listar": { ok: true, items: [{ id: 5, nombre: "Arcor" }, { id: 6, nombre: "Mauro" }] },
      "/api/compras-proveedor/crear": crear,
      "/api/compras-proveedor/obtener": {
        ok: true,
        item: {
          id: Number(id), estado, proveedorId: 5, proveedor: { id: 5, nombre: "Arcor" }, deposito: { id: 1, nombre: "Depósito" }, detalles: [],
          createdAt: "2026-12-24T18:05:00-03:00", fechaEnviado: "2026-12-24T18:05:00-03:00",
          fechaRecibido: estado === "RECIBIDO" ? "2026-12-29T10:00:00-03:00" : null,
        },
      },
    };
    if (demorado && ruta === "/api/compras-proveedor/listar") return new Promise(() => {});
    return { ok: true, status: 200, json: async () => respuestas[ruta] ?? { ok: false } };
  };
  document.body.innerHTML = "<main></main>";
  raiz = createRoot(document.querySelector("main"));
  const router = { push: (u) => empujadas.push(u), replace() {}, back() {}, prefetch() {}, refresh() {} };
  const params = Object.assign(Promise.resolve({ id }), { status: "fulfilled", value: { id } });
  await act(async () => raiz.render(
    React.createElement(AppRouterContext.Provider, { value: router },
      React.createElement(SearchParamsContext.Provider, { value: searchParams },
        React.createElement(UserProvider, null,
          React.createElement(AccionDePaginaProvider, null,
            React.createElement(Shell, null, esLista ? React.createElement(Pagina) : React.createElement(Pedido, { params }))))))
  ));
  await asentar();
}
async function desmontar() {
  if (raiz) await act(async () => raiz.unmount());
  raiz = null;
}
afterEach(desmontar);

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
const resumen = () => document.querySelector("[data-resumen]").textContent.trim();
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
  assert.deepEqual(empujadas, ["/modulos/compras-proveedor/1258?unidad=MES"]);
  assert.equal(pedidas.filter((p) => p.ruta === "/api/compras-proveedor/listar").length, 1, "la lista se pide una sola vez");
});

test("computadora · arranca en Semana, y con un solo pedido el resumen va en singular", async () => {
  await montar({ items: [pedido(9, "2026-12-28T10:00:00-03:00")] });
  assert.equal(boton("Semana").getAttribute("aria-pressed"), "true");
  assert.ok(texto().includes("1 pedido esperando · $1.000,00 estimado al pedir · enviado hace 1 día"));
  assert.equal(celdas(renglones()[0])[3], "1 día");
  await tocar(boton("Volver"));
  assert.deepEqual(empujadas, ["/modulos/compras"]);
});

test("computadora · sin pedidos, sin coincidencias y cargando, adentro de la tabla", async () => {
  await montar({ items: [] });
  assert.ok(texto().includes("Sin pedidos esperando"));
  assert.equal(document.querySelector("tbody").textContent, "No hay pedidos esperando mercadería en este período.");
  await buscar("zzz");
  assert.equal(resumen(), "Sin coincidencias");
  assert.equal(document.querySelector("tbody").textContent, "No hay pedidos que coincidan con “zzz”.");
  await desmontar();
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
  const pantalla = document.querySelector("main > div > :not(aside)");
  assert.equal(pantalla.className, "md:hidden p-2");
  assert.ok(!document.querySelector("table"));
  assert.ok(texto().includes("Sacale una foto a la factura y se arma solo"));
});

// ── LOS ARREGLOS DEL 2026-12-30 ──────────────────────────────────────────

for (const px of [1366, 390]) {
  test(`${px} px · "#1227", "1227" y "pyg" encuentran el pedido #1227, y "#" solo no esconde nada`, async () => {
    await montar({ px, items: [pedido(1227, "2026-12-29T09:30:00-03:00", { proveedorNombre: "PYG Distribuidora" }), DE_HOY] });
    for (const t of ["#1227", "1227", "pyg"]) {
      await buscar(t);
      assert.ok(texto().includes("#1227"), `"${t}" no lo encontró`);
      assert.ok(!texto().includes("#1262"), `"${t}" trajo también otro`);
    }
    await buscar("#");
    assert.ok(texto().includes("#1227") && texto().includes("#1262"));
  });
}

test("computadora · los tres textos del resumen, cada uno en su caso", async () => {
  const hoy = (id) => pedido(id, "2026-12-29T09:30:00-03:00", { totalEstimado: 7479705 });
  const casos = [
    [[hoy(1), hoy(2)], "2 pedidos esperando · $14.959.410,00 estimado al pedir · el más viejo, de hoy"],
    [[hoy(1)], "1 pedido esperando · $7.479.705,00 estimado al pedir · enviado hoy"],
    [[DE_5], "1 pedido esperando · $1.000,00 estimado al pedir · enviado hace 5 días"],
  ];
  for (const [items, esperado] of casos) {
    await montar({ items });
    await tocar(boton("Mes"));
    assert.equal(resumen(), esperado);
    await desmontar();
  }
  await montar();
  await buscar("zzz");
  assert.equal(resumen(), "Sin coincidencias");
  await buscar("   ");
  assert.ok(resumen().includes("esperando ·"), "unos espacios no son una búsqueda");
});

// La caja que rodea al período: la fila del selector, el lugar de los chips y
// el del recuadro.
const lugarDelPeriodo = () => {
  const fila = boton("Semana").closest("[role=group]").parentElement.parentElement;
  return [fila, ...fila.children].map((e) => e.className);
};
const lugares = () => ({
  columnas: [...document.querySelectorAll("th")].map((e) => e.className),
  tabla: document.querySelector("table").className,
  buscador: document.querySelector("main input").className,
  resumen: document.querySelector("[data-resumen]").className,
  filaDelBuscador: document.querySelector("[data-resumen]").parentElement.className,
  periodo: lugarDelPeriodo(),
});

test("computadora · nada cambia de lugar: cargando, vacía, sin coincidencias, con un pedido, con ocho y en cada período", async () => {
  const ocho = Array.from({ length: 8 }, (_, i) => pedido(1250 + i, "2026-12-29T09:30:00-03:00", { totalEstimado: 28920931.76, totalFacturado: 88888888.88 }));
  const vistos = {};
  for (const [caso, opciones, t] of [
    ["ocho", { items: ocho }],
    ["cargando", { demorado: true }],
    ["vacía", { items: [] }],
    ["sin coincidencias", { items: ocho }, "zzz"],
    ["uno", { items: [DE_HOY] }],
  ]) {
    await montar(opciones);
    if (t) await buscar(t);
    vistos[caso] = lugares();
    if (caso === "ocho") {
      for (const chip of ["Día", "Mes", "Otro"]) {
        await tocar(boton(chip));
        vistos[chip] = lugares();
      }
    }
    await desmontar();
  }
  for (const [caso, visto] of Object.entries(vistos)) assert.deepEqual(visto, vistos.ocho, caso);

  // Que sean iguales no alcanza: tienen que ser fijas.
  const { columnas, tabla, buscador, periodo, resumen: r } = vistos.ocho;
  const anchos = columnas.map((c) => Number(/(?:^| )w-(\d+)p(?: |$)/.exec(c)?.[1]));
  assert.equal(anchos.reduce((a, b) => a + b, 0), 100, "las ocho columnas reparten la tabla entera");
  assert.match(tabla, /(^| )table-fixed( |$)/);
  assert.match(buscador, /(^| )min-h-boton( |$)/);
  assert.match(r, /lg:w-resumenRecibir/);
  assert.match(periodo[0], /(^| )h-12( |$)/);
  assert.match(periodo[2], /(^| )w-periodo( |$)/);
});

test("computadora · los anchos fijos existen en el tema y las proporciones suman lo que dicen", async () => {
  const { width, minWidth, minHeight } = (await import("../../tailwind.config.js")).default.theme.extend;
  for (const n of ["8", "9", "10", "11", "14", "15", "18"]) assert.equal(width[`${n}p`], `${n}%`);
  assert.ok(width.periodo && width.resumenRecibir && minWidth.tablaRecibir && minHeight.boton);
});

test("computadora · Recibir va en el color de acento, sobre un fondo que no deja pasar el de la fila", async () => {
  await montar();
  const clases = boton("Recibir").className.split(/\s+/);
  for (const c of ["border", "sunmi-border-accent", "sunmi-text-accent", "sunmi-bg-card-opaca"]) assert.ok(clases.includes(c), c);
  const css = (await import("node:fs")).readFileSync("styles/sunmi.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  for (const c of [".sunmi-text-accent ", ".sunmi-bg-card-opaca "]) {
    assert.ok(css.indexOf(`\n${c}`) > css.indexOf("\n.sunmi-btn-ghost "), `${c}tiene que ir después de la del botón para ganarle`);
  }
});

const volveres = () => [...document.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Volver");

for (const [estado, destino] of [["ENVIADO", RECIBIR], ["RECIBIDO", "/modulos/compras-proveedor"]]) {
  for (const px of [1366, 390]) {
    test(`${px} px · el pedido ${estado} tiene un solo Volver y va a ${destino}`, async () => {
      await montar({ px, estado, url: "/modulos/compras-proveedor/1258" });
      assert.equal(volveres().length, 1);
      assert.equal(Boolean(volveres()[0].closest("aside")), px < 768, "en el celular lo dibuja el shell; en la computadora, la página");
      await tocar(volveres()[0]);
      assert.deepEqual(empujadas, [destino]);
    });
  }
}

test("computadora · salir desde Mes con algo buscado y volver deja Mes y la búsqueda", async () => {
  await montar();
  await tocar(boton("Mes"));
  await buscar("1258");
  assert.equal(window.location.search, "?unidad=MES&busqueda=1258", "el atrás del navegador vuelve a esta dirección");
  await tocar(boton("Recibir"));
  const alPedido = empujadas[0];
  await desmontar();
  await montar({ url: alPedido });
  await tocar(volveres()[0]);
  const deVuelta = empujadas[0];
  await desmontar();
  await montar({ url: deVuelta });
  assert.equal(boton("Mes").getAttribute("aria-pressed"), "true");
  assert.equal(document.querySelector("main input").value, "1258");
  assert.deepEqual(renglones().map((f) => celdas(f)[0]), ["#1258"]);
});

test("computadora · también vuelve a una semana anterior y al rango de «Otro»", async () => {
  await montar();
  await tocar(document.querySelector("[aria-label='Período anterior']"));
  const titulo = document.querySelector("[aria-label='Período anterior']").nextElementSibling.textContent;
  const { search } = window.location;
  assert.equal(search, "?unidad=SEMANA&desp=-1");
  await desmontar();
  await montar({ url: `${RECIBIR}${search}` });
  assert.equal(document.querySelector("[aria-label='Período anterior']").nextElementSibling.textContent, titulo);
  await desmontar();
  const otro = "?fechaDesde=2026-12-16&fechaHasta=2026-12-18&unidad=OTRO";
  await montar({ url: `/modulos/compras-proveedor/1250${otro}` });
  await tocar(volveres()[0]);
  const [vuelta] = empujadas;
  await desmontar();
  await montar({ url: vuelta });
  assert.equal(boton("Otro").getAttribute("aria-pressed"), "true");
  assert.deepEqual(renglones().map((f) => celdas(f)[0]), ["#1250"]);
});

test("entrar desde Compras arranca en Semana y sin búsqueda; el celular no escribe nada en la dirección", async () => {
  await montar();
  assert.equal(boton("Semana").getAttribute("aria-pressed"), "true");
  assert.equal(document.querySelector("main input").value, "");
  assert.equal(window.location.search, "");
  await desmontar();
  await montar({ px: 390 });
  await tocar(boton("Mes"));
  await buscar("1258");
  assert.equal(window.location.search, "");
  await tocar([...document.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith("Recibir")));
  assert.deepEqual(empujadas, ["/modulos/compras-proveedor/1258"]);
});

test("computadora · el Volver está en la misma fila y el mismo lugar en la lista y en «Llegó algo sin pedido»", async () => {
  await montar();
  const lugar = () => {
    const camino = [];
    for (let e = boton("Volver").parentElement; e.tagName !== "MAIN"; e = e.parentElement) camino.push(e.className);
    const fila = boton("Volver").parentElement.parentElement;
    return { camino, primeraFila: fila.parentElement.firstElementChild === fila, ultimo: !boton("Volver").nextElementSibling };
  };
  const enLaLista = lugar();
  assert.ok(enLaLista.primeraFila && enLaLista.ultimo);
  await tocar(boton("Llegó algo sin pedido"));
  assert.deepEqual(lugar(), enLaLista);
});
