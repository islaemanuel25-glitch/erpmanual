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
import { listarPedidos } from "../../scripts/test/listarPedidos.mjs";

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
const { AccionDePaginaProvider, useAccionDelShell, useTituloDelShell } = await import("@/app/context/AccionDePaginaContext.jsx");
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
let tituloDeArriba = null;
function Shell({ children }) {
  const accion = useAccionDelShell();
  tituloDeArriba = useTituloDelShell();
  return React.createElement("div", null, ancho < 768 ? React.createElement("aside", null, accion) : null, children);
}

/** `url`: la de la lista (por defecto) o la de un pedido, con su consulta. */
async function montar({ px = 1366, url = RECIBIR, estado = "ENVIADO", items = [DE_12, DE_HOY, DE_5], crear = { ok: true, item: { id: 77 } }, demorado = false, item = {}, conElPedido = {}, rutas = {} } = {}) {
  ancho = px;
  pedidas = [];
  empujadas = [];
  dom.window.history.replaceState(null, "", url);
  const { pathname, searchParams } = new URL(url, "http://localhost");
  const id = pathname.split("/").pop();
  const esLista = pathname === RECIBIR;
  globalThis.fetch = async (pedida, opciones) => {
    const ruta = new URL(pedida, "http://localhost").pathname;
    pedidas.push({ ruta, cuerpo: typeof opciones?.body === "string" ? JSON.parse(opciones.body) : opciones?.body ?? null });
    const respuestas = {
      "/api/me": { ok: true, user: { id: 1, nombre: "Admin", permisos: ["compras.ver"] } },
      "/api/contexto-activo/get": { ok: true, localId: 2, nombre: "Local 1", esDeposito: false, grupoId: 1 },
      "/api/compras-proveedor/listar": listarPedidos(items, new URL(pedida, "http://localhost").search),
      "/api/proveedores/listar": { ok: true, items: [{ id: 5, nombre: "Arcor" }, { id: 6, nombre: "Mauro" }] },
      "/api/compras-proveedor/crear": crear,
      "/api/compras-proveedor/obtener": {
        ok: true,
        item: {
          id: Number(id), estado, proveedorId: 5, proveedor: { id: 5, nombre: "Arcor" }, deposito: { id: 1, nombre: "Depósito" }, detalles: [],
          createdAt: "2026-12-24T18:05:00-03:00", fechaEnviado: "2026-12-24T18:05:00-03:00",
          fechaRecibido: estado === "RECIBIDO" ? "2026-12-29T10:00:00-03:00" : null,
          ...item,
        },
        ...conElPedido,
      },
      ...rutas,
    };
    if (demorado && ruta === "/api/compras-proveedor/listar") return new Promise(() => {});
    // Una respuesta que depende de lo que se mandó va como función.
    const respuesta = respuestas[ruta] ?? { ok: false };
    const datos = typeof respuesta === "function" ? await respuesta(pedidas.at(-1).cuerpo) : respuesta;
    return { ok: true, status: 200, json: async () => datos };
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
  assert.deepEqual(empujadas, ["/modulos/compras-proveedor/1258?unidad=MES&viene=recibir"]);
  // Desde el 2027-01-02 a la base se le pide solo el período que se mira.
  assert.equal(pedidas.filter((p) => p.ruta === "/api/compras-proveedor/listar").length, 2, "la lista se pide una vez por período: la semana y el mes");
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
  assert.deepEqual(empujadas, ["/modulos/compras-proveedor/77?viene=recibir"]);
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
  const enLaLista = lugarDelVolver();
  assert.ok(enLaLista.primeraFila && enLaLista.ultimo);
  await tocar(boton("Llegó algo sin pedido"));
  assert.deepEqual(lugarDelVolver(), enLaLista);

  for (const c of enLaLista.camino) assert.doesNotMatch(c, /(^|[\s:])(p|px|py|pt|pr|m|mx|my|mt|mr)-/, "algo corre el Volver");
});

test("computadora · en el pedido el Volver va adentro de la tarjeta de arriba, y en ningún otro lado", async () => {
  for (const estado of ["ENVIADO", "RECIBIDO"]) {
    await montar({ estado, url: "/modulos/compras-proveedor/1258?viene=recibir" });
    assert.equal(volveres().length, 1);
    const tarjeta = volveres()[0].closest(estado === "ENVIADO" ? ".sunmi-fija-arriba" : "[data-pedido-recibido] > :first-child");
    assert.ok(tarjeta, `${estado}: quedó afuera de la tarjeta`);
    assert.ok(tarjeta.textContent.includes("#1258"));
    // `ok` y no `equal`: comparar un nodo imprime la página entera al fallar.
    assert.ok(!tarjeta.previousElementSibling, "hay algo arriba de la tarjeta");
    await desmontar();
  }
});

function lugarDelVolver() {
  const camino = [];
  for (let e = boton("Volver").parentElement; e.tagName !== "MAIN"; e = e.parentElement) camino.push(e.className);
  const fila = boton("Volver").parentElement.parentElement;
  return { camino, primeraFila: fila.parentElement.firstElementChild === fila, ultimo: !boton("Volver").nextElementSibling };
}

// ── DE LA LISTA AL CIERRE (2026-12-30, segunda pasada) ───────────────────

const leerCss = async (ruta) => (await import("node:fs")).readFileSync(ruta, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
/** El cuerpo de una regla `@…{ }`, contando llaves. */
const cuerpoDe = (css, desde) => {
  const i = css.indexOf("{", desde);
  let n = 0;
  for (let j = i; j < css.length; j++) {
    if (css[j] === "{") n++;
    if (css[j] === "}" && --n === 0) return css.slice(i + 1, j);
  }
  return "";
};

test("el <main> reserva el lugar de la barra desde 768 px, y en el celular no", async () => {
  const css = await leerCss("styles/sunmi.css");
  const usos = [...css.matchAll(/\.sunmi-lugar-de-barra\b/g)].map((m) => m.index);
  assert.equal(usos.length, 1, "una sola regla");
  const media = css.lastIndexOf("@media", usos[0]);
  assert.match(css.slice(media, css.indexOf("{", media)), /\(min-width: 768px\)/);
  assert.match(cuerpoDe(css, media), /\.sunmi-lugar-de-barra\s*\{\s*scrollbar-gutter: stable;\s*\}/);
  assert.match(await leerCss("components/LayoutBase.jsx"), /<main\s+className=\{`[^>]* overflow-auto sunmi-lugar-de-barra /);
});

test("la columna de Recibir es fija solo mientras la tabla no entra, y opaca", async () => {
  await montar();
  await tocar(boton("Mes"));
  const fijas = [...document.querySelectorAll(".sunmi-columna-fija")].map((e) => e.cellIndex);
  assert.deepEqual(fijas, [7, 7, 7, 7], "el encabezado y las tres filas, solo la última columna");
  assert.ok(document.querySelector("table").closest(".sunmi-caja-de-tabla"));
  const css = await leerCss("styles/sunmi.css");
  const { minWidth } = (await import("../../tailwind.config.js")).default.theme.extend;
  let sinCajas = css;
  for (const [nombre, ancho] of [["caja-de-tabla", minWidth.tablaRecibir], ["caja-de-productos", minWidth.tablaProductos], ["caja-de-pendientes", minWidth.tablaPendientes]]) {
    assert.match(css, new RegExp(`\\.sunmi-${nombre}\\s*\\{\\s*container: ${nombre} / inline-size;`));
    const caja = css.indexOf(`@container ${nombre} `);
    const tope = Number(/max-width: ([\d.]+)px/.exec(css.slice(caja))[1]);
    assert.ok(tope < parseFloat(ancho) && tope > parseFloat(ancho) - 1, "el tramo es el ancho mínimo de la tabla");
    const regla = cuerpoDe(css, caja);
    assert.match(regla, /position: sticky;/);
    assert.match(regla, /right: 0;/);
    assert.match(regla, /background-color: var\(--app-bg\);\s*background-image: var\(--fondo-columna-fija\);/, "opaca, y con el fondo de su fila");
    assert.match(regla, /box-shadow: var\(--sombra-columna-fija\);/, "tapa el importe a la mitad sin que se note");
    sinCajas = sinCajas.replace(regla, "");
  }
  assert.doesNotMatch(sinCajas, /position: sticky;\s*right: 0;/, "la columna fija se escapó del tramo");
  // Borde y sombra, los dos del lado izquierdo y con colores del tema. Al final
  // del desplazamiento no tapa nada y se le van.
  assert.match(css, /--sombra-columna-fija: -1px 0 0 var\(--app-border\), -8px 0 8px -4px color-mix\(in srgb, var\(--app-fg\)/);
  const movil = css.indexOf("@supports (animation-timeline: scroll(x nearest))");
  assert.match(cuerpoDe(css, movil), /\.sunmi-columna-fija\s*\{[^}]*sunmi-ya-no-tapa/, "sin soporte la animación la dejaría sin sombra");
  assert.match(css, /@keyframes sunmi-ya-no-tapa\s*\{[\s\S]*?to \{ box-shadow: none; \}/);
});

// Un papel con la forma de `comprobantes/listar`, y su conciliación armada con
// las mismas funciones que la ruta.
const { filasDeConciliacion } = await import("@/lib/compras-proveedor/comprobante/filasDeConciliacion.js");
const { aplanarDetalles } = await import("@/lib/compras-proveedor/comprobante/analisisDeComprobante.js");
const { renglonesSinProductoDelMcp } = await import("@/lib/compras-proveedor/comprobante/lecturaDesdeDatos.js");
const { formatearMoneda } = await import("@/lib/moneda.js");

const DETALLES = [
  { id: 2565, cantidad: 4, precioCosto: 40500, unidad: "BULTO", cantidadRecibida: null, llegoSinPapel: null, productoLocalId: 91,
    producto: { baseId: 2019, base: { id: 2019, nombre: "Marlboro 20 Crafted Box", factor_pack: 10, precio_costo: 40500 } } },
];
const LINEAS = [
  { id: 120, orden: 1, textoCrudo: "M.CRAFTED 20 BOX", cantidad: 4, costoFinalRenglon: 162000, subtotalImpreso: 162000, productoLocalId: 91, pedidoDetalleId: 2565 },
  { id: 121, orden: 2, textoCrudo: "LIVERPOOL ROJO", cantidad: 2, costoFinalRenglon: 26400, subtotalImpreso: 26400, productoLocalId: null, pedidoDetalleId: null },
];
const papel = (extra = {}) => ({
  id: 155, estado: "CARGADO", tipo: "A", puntoVenta: 1, numero: 20, totalLeido: 188400, createdAt: "2026-12-29T13:05:09.000Z",
  leidoEn: "2026-12-29T13:06:00.000Z", modeloLectura: "gemini-3.1-pro-preview", usoRespaldo: false, intentosLectura: 1, imagenBorradaEn: null,
  proveedor: { id: 5, nombre: "Arcor" }, fotos: 1, archivos: [{ id: 1, orden: 1, mime: "image/jpeg", tamanoBytes: 1000 }], _count: { lineas: 2 },
  leyendo: false, lineasVinculadas: 1, productosDelPapel: 2, conProducto: 1, renglonesDelPapel: 2, ...extra,
});
const conFactura = ({ modeloLectura, lineas = LINEAS, papeles, nacidoDeFactura = false } = {}) => {
  const detalles = aplanarDetalles(DETALLES);
  const c = { ...papel(modeloLectura ? { modeloLectura } : {}), lineas: lineas.map((l) => ({ ...l, pedidoDetalle: detalles.find((d) => d.id === l.pedidoDetalleId) ?? null })) };
  const r = filasDeConciliacion({ comprobantes: [c], detalles, nacidoDeFactura });
  return {
    item: { detalles: DETALLES, nacidoDeFactura },
    rutas: {
      "/api/compras-proveedor/conciliacion/1258": { ok: true, ...r, sinProductoDelChat: renglonesSinProductoDelMcp([c]) },
      "/api/compras-proveedor/comprobantes/listar": {
        ok: true, items: papeles ?? [papel(modeloLectura ? { modeloLectura } : {})], cuota: null,
        cobertura: { totalPedido: 1, nacidoDeFactura, productosDelPapel: 2, conProducto: 1 },
      },
    },
  };
};
const PEDIDO = "/modulos/compras-proveedor/1258?viene=recibir";
const todo = () => document.body.textContent.replace(/\s+/g, " ");

test("punto 8 · preparada desde el chat con un renglón sin producto: apagado y con el motivo; por foto, se puede", async () => {
  for (const px of [1366, 390]) {
    await montar({ px, url: PEDIDO, ...conFactura({ modeloLectura: "mcp" }) });
    assert.equal(boton("Recibir mercadería").disabled, true, `${px}`);
    assert.ok(todo().includes("Antes de recibir, elegí el producto de «LIVERPOOL ROJO» en Corregir, o marcá que no vino."), `${px}`);
    await desmontar();
    // Marcado que no vino, se puede.
    await montar({ px, url: PEDIDO, ...conFactura({ modeloLectura: "mcp", lineas: [LINEAS[0], { ...LINEAS[1], noVino: true }] }) });
    assert.equal(boton("Recibir mercadería").disabled, false, `${px}`);
    await desmontar();
    // Leída de una foto, el servidor la deja: la ventana dice qué pasa con él.
    await montar({ px, url: PEDIDO, ...conFactura() });
    assert.ok(!todo().includes("Antes de recibir"));
    await tocar(boton("Recibir mercadería"));
    assert.ok(todo().includes("Lo que no tiene producto no entra al stock, aunque se paga."));
    assert.ok(todo().includes("Se puede cerrar igual"));
    await desmontar();
  }
});

test("punto 8 · nacido de la factura, la ventana no habla de un pedido que la respalde", async () => {
  for (const nacidoDeFactura of [true, false]) {
    await montar({ url: PEDIDO, ...conFactura({ nacidoDeFactura }) });
    await tocar(boton("Recibir mercadería"));
    assert.equal(todo().includes("tienen un comprobante que los respalda"), !nacidoDeFactura);
    await desmontar();
  }
});

test("la foto que ya estaba cargada: si no entró ninguna va solo el motivo; con una nueva, las dos cosas", async () => {
  // Lo que contesta la ruta con cada una, probado contra la base en `papelesPorUbicacion.mjs`.
  const repetida = (nombre, queHacer) => ({ nombre, ok: false, codigo: "YA_SUBIDO", error: "Este archivo ya se había subido para este proveedor.", queHacer, comprobanteId: 155 });
  const nueva = { nombre: "b.jpg", ok: true, comprobanteId: 300, archivoId: 9, orden: 1 };
  const OTRO = "Esta foto ya está cargada en el pedido #1190.";
  const ACA = "No hace falta subirlo de nuevo: ya está en la lista.";
  const SE_AGRUPAN = "Se agrupan en facturas al leerlas: cada una cierra donde está su total impreso.";
  for (const px of [1366, 390]) {
    for (const [resultados, dice] of [
      [[repetida("a.jpg", OTRO)], [OTRO]],
      [[repetida("a.jpg", ACA)], [ACA]],
      [[repetida("a.jpg", OTRO), repetida("c.jpg", OTRO)], [OTRO]],
      [[repetida("a.jpg", OTRO), repetida("c.jpg", ACA)], [`a.jpg: ${OTRO}`, `c.jpg: ${ACA}`]],
      [[repetida("a.jpg", OTRO), nueva], [`1 foto subida. ${SE_AGRUPAN}`, `a.jpg: ${OTRO}`]],
      [[nueva], [`1 foto subida. ${SE_AGRUPAN}`]],
    ]) {
      const f = conFactura();
      const subidos = resultados.filter((x) => x.ok).length;
      f.rutas["/api/compras-proveedor/comprobantes/subir"] = { ok: subidos > 0, subidos, rechazados: resultados.length - subidos, resultados };
      await montar({ px, url: PEDIDO, ...f });
      const campo = document.querySelector('input[type="file"]');
      Object.defineProperty(campo, "files", { configurable: true, value: resultados.map((x) => new File(["x"], x.nombre, { type: "image/jpeg" })) });
      await act(async () => campo.dispatchEvent(new window.Event("change", { bubbles: true })));
      await asentar();
      assert.equal(pedidas.find((p) => p.ruta.endsWith("/comprobantes/subir"))?.cuerpo.get("pedidoId"), "1258", "no se subió a este pedido");
      const parrafos = [...document.querySelectorAll("p")].map((p) => p.textContent.trim()).filter((t) => /foto|en la lista/.test(t) && /subid|cargada|hace falta/.test(t));
      assert.deepEqual(parrafos, dice, `${px} px`);
      await desmontar();
    }
  }
});

test("el botón que lee lo que falta: en singular con una, con su número con dos", async () => {
  const sinLeer = (id) => papel({ id, estado: "PENDIENTE_LECTURA", tipo: null, puntoVenta: null, numero: null, totalLeido: null, leidoEn: null });
  // En la computadora, con una sola alcanza el «Leer» de su fila.
  for (const [px, cuantas, dice] of [[390, 1, "Leer la que falta"], [390, 2, "Leer las 2 sin leer"], [1366, 1, null], [1366, 2, "Leer las 2 sin leer"]]) {
    await montar({ px, url: PEDIDO, ...conFactura({ papeles: [papel(), ...[201, 202].slice(0, cuantas).map(sinLeer)] }) });
    assert.deepEqual(
      [...document.querySelectorAll("button")].map((b) => b.textContent.trim()).filter((t) => /^Leer las? /.test(t)),
      dice ? [dice] : [],
      `${px} px, ${cuantas}`
    );
    await desmontar();
  }
});

test("punto 11 · nacido de la factura, arriba y en Comprobantes el mismo número de productos del papel", async () => {
  for (const px of [1366, 390]) {
    await montar({ px, url: PEDIDO, ...conFactura({ nacidoDeFactura: true }) });
    const dichos = [...document.querySelectorAll("main *")]
      .filter((e) => !e.children.length)
      .map((e) => /(\d+) productos? del papel/.exec(e.textContent)?.[1])
      .filter(Boolean);
    assert.ok(dichos.length >= 1, "nadie dice cuántos");
    assert.deepEqual([...new Set(dichos)], ["2"], `${px}: ${dichos}`);
    await desmontar();
  }
});

test("nacido de la factura, mientras el panel no contestó cuántos trae el papel, no se muestra ninguna cifra", async () => {
  for (const px of [1366, 390]) {
    const f = conFactura({ nacidoDeFactura: true });
    f.rutas["/api/compras-proveedor/comprobantes/listar"] = { ok: false, error: "No se pudo leer" };
    await montar({ px, url: PEDIDO, ...f });
    assert.ok(todo().includes("Nació de una factura"), `${px}`);
    assert.doesNotMatch(todo(), /\d+ productos? del papel/, `${px}: dijo los del pedido`);
    await desmontar();
  }
});

test("las tres ventanas van al medio en la computadora y siguen abajo en el celular", async () => {
  const css = async (r) => (await leerCss(r)).replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  for (const h of ["HojaCorregirLinea", "HojaDividirRenglon", "HojaCerrarRecepcion"]) {
    const fuente = await css(`components/compras-proveedor/${h}.jsx`);
    assert.ok(!/forma="hoja"/.test(fuente), `${h} quedó pegada abajo en la computadora`);
  }
  // A 1024: desde 1280 Corregir va en el panel del costado.
  await montar({ px: 1024, url: PEDIDO, ...conFactura() });
  const forma = async (abrir) => {
    await tocar(abrir());
    const tarjeta = [...document.querySelectorAll("[data-sunmi-modal]")].at(-1);
    const clases = [];
    for (let e = tarjeta; e && e !== document.body; e = e.parentElement) clases.push(e.className);
    const cerrar = [...tarjeta.querySelectorAll("button")].find((b) => b.textContent.trim() === "Cerrar");
    assert.match(cerrar.className, /(^| )shrink-0( |$)/, "Cerrar se achica con un título largo");
    assert.ok(tarjeta.querySelector(".sunmi-cuerpo-de-hoja"), "la barra tapa lo de la derecha");
    await tocar(cerrar);
    return clases.join(" ");
  };
  for (const abrir of [() => boton("Corregir"), () => boton("Recibir mercadería")]) {
    const c = await forma(abrir);
    assert.match(c, /items-end/, "en el celular va abajo");
    assert.match(c, /(sm|md):items-center/, "en la computadora va al medio");
  }
  const regla = await leerCss("styles/sunmi.css");
  const media = regla.lastIndexOf("@media", regla.indexOf(".sunmi-cuerpo-de-hoja"));
  const cuerpo = /\.sunmi-cuerpo-de-hoja\s*\{([^}]*)\}/.exec(cuerpoDe(regla, media))[1];
  assert.match(cuerpo, /scrollbar-gutter: stable;/);
  // Lo que se come el margen menos la barra: el contenido termina con el pie.
  assert.match(cuerpo, /margin-right: -0\.75rem;\s*padding-right: calc\(0\.75rem - 8px\);/);
  assert.match(cuerpo, /margin-top: 0\.75rem;/, "la primera línea queda pegada a «Cerrar»");
  assert.match(await leerCss("app/globals.css"), /::-webkit-scrollbar\s*\{[^}]*width: 8px;/, "la barra ya no mide lo que se descuenta");
});

const recarga = async (opciones) => {
  await desmontar();
  await montar(opciones);
};
const SIN_FACTURA = {
  url: PEDIDO,
  item: { detalles: DETALLES },
  rutas: {
    "/api/compras-proveedor/comprobantes/listar": { ok: true, items: [], cobertura: { totalPedido: 1, nacidoDeFactura: false, productosDelPapel: 0, conProducto: 0 }, cuota: null },
    "/api/compras-proveedor/conciliacion/1258": { ok: true, ...filasDeConciliacion({ comprobantes: [], detalles: aplanarDetalles(DETALLES) }), sinProductoDelChat: [] },
  },
};

for (const px of [1366, 390]) {
  test(`${px} px · punto 12 · «Llegó sin factura» tiene vuelta atrás, no pierde lo contado y sobrevive a recargar`, async () => {
    sessionStorage.clear();
    const opciones = { ...SIN_FACTURA, px };
    const guardado = () => JSON.parse(sessionStorage.getItem(Object.keys(sessionStorage).find((k) => /recep/i.test(k))) ?? "null");
    // La tarjeta dice "Llegó 3"; la tabla, "3" en la columna Llegó.
    const loContado = () => (px >= 768 ? celdas(renglones()[0])[1] : /Llegó\s*(\d.*)/.exec(texto())?.[1]);
    await montar(opciones);
    assert.ok(!boton("Tengo la factura"));
    await tocar(boton("Llegó sin factura"));
    assert.ok(!document.querySelector("main").textContent.includes("Comprobantes"), "quedó la tabla vacía");
    assert.ok(!/una foto de la factura|Subí la factura/.test(texto()), "sigue pidiendo la foto");
    await recarga(opciones);
    assert.ok(boton("Tengo la factura"), "al recargar no se sabe que era sin factura");

    // Lo contado, como queda guardado en la pestaña: 3 de 4.
    sessionStorage.setItem(Object.keys(sessionStorage).find((k) => /recep/i.test(k)), JSON.stringify({ ...guardado(), recibidos: { 2565: 3 } }));
    await recarga(opciones);
    assert.match(loContado(), /^3/, "no se ve lo contado");
    await tocar(boton("Tengo la factura"));
    assert.ok(boton("Llegó sin factura"), "no volvió al recuadro para subirla");
    assert.notEqual(guardado().sinFactura, true, "la pestaña sigue diciendo sin factura");
    assert.equal(guardado().recibidos[2565], 3);
    await recarga(opciones);
    assert.ok(boton("Llegó sin factura") && !boton("Tengo la factura"), "al recargar volvió a sin factura");
    await tocar(boton("Llegó sin factura"));
    assert.match(loContado(), /^3/, "se perdió lo contado");
    sessionStorage.clear();
  });
}

test("punto 12 · «Cargar a mano, sin papel» también tiene la vuelta", async () => {
  sessionStorage.clear();
  await montar({ ...SIN_FACTURA, item: { detalles: DETALLES, nacidoDeFactura: true } });
  await tocar(boton("Cargar a mano, sin papel"));
  await tocar(boton("Tengo la factura"));
  assert.ok(boton("Cargar a mano, sin papel"));
  sessionStorage.clear();
});

// La foto se subió y la lectura falló: el papel está, sin ningún renglón.
const FOTO_SIN_LEER = papel({ estado: "PENDIENTE_LECTURA", leidoEn: null, modeloLectura: null, _count: { lineas: 0 }, lineasVinculadas: 0, productosDelPapel: 0, conProducto: 0, renglonesDelPapel: 0 });
const conFotoSinLeer = (nacidoDeFactura, extra = {}) => {
  const foto = { ...FOTO_SIN_LEER, ...extra };
  return {
    url: PEDIDO,
    item: { detalles: DETALLES, nacidoDeFactura },
    rutas: {
      "/api/compras-proveedor/comprobantes/listar": { ok: true, items: [foto], cobertura: { totalPedido: 1, nacidoDeFactura, productosDelPapel: 0, conProducto: 0 }, cuota: null },
      "/api/compras-proveedor/conciliacion/1258": { ok: true, ...filasDeConciliacion({ comprobantes: [{ ...foto, lineas: [] }], detalles: aplanarDetalles(DETALLES), nacidoDeFactura }), sinProductoDelChat: [] },
    },
  };
};
for (const px of [1366, 390]) {
  for (const nacido of [true, false]) {
    test(`${px} px · 9.2 · con una foto que no se pudo leer se carga a mano sin borrarla (${nacido ? "nacida de factura" : "pedido"})`, async () => {
      sessionStorage.clear();
      await montar({ px, ...conFotoSinLeer(nacido) });
      await tocar(boton("Cargar a mano, sin papel"));
      assert.ok(hoja("Marlboro 20 Crafted Box"), "no aparecen los productos");
      assert.ok(boton("Recibir mercadería"));
      assert.match(texto(), /Factura 1/, "se perdió la foto");
      assert.ok(!boton("Cargar a mano, sin papel"));
      assert.ok(!pedidas.some((p) => p.ruta.includes("/borrar/")));
      await tocar(boton("Tengo la factura"));
      assert.ok(boton("Cargar a mano, sin papel"));
      sessionStorage.clear();
    });
  }
}

test("9.2 · con la factura leída, o leyéndose, no se ofrece cargar a mano", async () => {
  sessionStorage.clear();
  await montar({ url: PEDIDO, ...conFactura({ nacidoDeFactura: true }) });
  assert.ok(!boton("Cargar a mano, sin papel"));
  await desmontar();
  const enCurso = conFotoSinLeer(true, { leyendo: true });
  enCurso.rutas["/api/compras-proveedor/comprobantes/leer/155"] = () => new Promise(() => {});
  await montar(enCurso);
  assert.ok(!boton("Cargar a mano, sin papel"));
});

test("punto 13 · en la computadora un solo botón que abre archivos; en el celular, los dos de siempre", async () => {
  sessionStorage.clear();
  await montar(SIN_FACTURA);
  assert.ok(boton("Subir la factura") && !boton("Sacar foto") && !boton("Subir desde el teléfono"));
  assert.ok(hoja("Subí la factura"));
  assert.ok(hoja("Una foto, un PDF o un Excel. Si es larga, una foto por hoja."));
  assert.ok(!texto().includes("Sacá una foto"));
  const abiertos = [];
  for (const campo of document.querySelectorAll("input[type=file]")) campo.click = () => abiertos.push(campo);
  await tocar(boton("Subir la factura"));
  assert.equal(abiertos.length, 1);
  assert.equal(abiertos[0].hasAttribute("capture"), false, "abre la cámara");
  assert.match(abiertos[0].accept, /pdf/);
  await desmontar();
  await montar({ ...SIN_FACTURA, px: 390 });
  assert.ok(!boton("Subir la factura") && boton("Sacar foto") && boton("Subir desde el teléfono"));
  assert.ok(hoja("Sacale una foto a la factura"));
});

test("390 px · una factura que nunca tuvo foto dice «Sin foto»; «vencidas», solo si las hubo", async () => {
  const sinFotos = { fotos: 0, archivos: [] };
  for (const [cual, dice, noDice] of [[sinFotos, "Sin foto", "vencidas"], [{ ...sinFotos, imagenBorradaEn: "2026-12-30T03:00:00.000Z" }, "fotos vencidas", "Sin foto"]]) {
    await montar({ px: 390, url: PEDIDO, ...conFactura({ papeles: [papel(cual)] }) });
    const tarjeta = [...document.querySelectorAll("button")].find((b) => b.textContent.startsWith("Factura 1"));
    assert.ok(tarjeta?.textContent.includes(dice) && !tarjeta.textContent.includes(noDice), tarjeta?.textContent);
    await desmontar();
  }
});

const facturas = () => [...document.querySelectorAll("[data-factura]")];
const botonDe = (donde, t) => [...donde.querySelectorAll("button")].find((b) => b.textContent.trim() === t);

test("las facturas en la computadora: una fila fina cada una, y a la derecha una sola vez lo que llegó", async () => {
  await montar({ url: PEDIDO, ...conFactura() });
  const [uno] = facturas();
  assert.ok(!uno.querySelector("input"), "con una sola no hay con qué unirla");
  assert.match(uno.textContent, /^Factura 1A 1-20 · 2 productos✓ cierra/);
  assert.ok(!/gemini|mcp|Falta conciliarlo/.test(uno.textContent));
  assert.ok(!document.querySelector("main").textContent.includes("Comprobantes"), "quedó la tabla de comprobantes");
  const [ver, leer, borrar] = ["Ver la foto", "Leer de nuevo", "Borrar"].map((t) => botonDe(uno, t));
  assert.match(leer.className, /sunmi-btn-slate|slate/);
  assert.match(borrar.className, /sunmi-border-danger/);
  assert.match(borrar.className, /sunmi-text-danger/);
  assert.equal([...document.querySelectorAll("button")].filter((b) => b.textContent.trim() === "+ Agregar comprobante").length, 1);
  assert.equal(document.querySelector("main").textContent.split("Pedido contra facturas").length, 2);
  const antes = document.querySelectorAll("[data-sunmi-modal], [role=dialog]").length;
  await tocar(ver);
  assert.ok(document.querySelectorAll("[data-sunmi-modal], [role=dialog]").length > antes || document.querySelector("img[src*='155']"), "no abrió el visor");
  await desmontar();

  const sinLeer = papel({ id: 156, estado: "SUBIDO", leidoEn: null, modeloLectura: null });
  const sinFotos = papel({ id: 157, fotos: 0, archivos: [], modeloLectura: "mcp" });
  await montar({ url: PEDIDO, ...conFactura({ papeles: [sinLeer, sinFotos] }) });
  const [una, otra] = facturas();
  assert.ok(una.querySelector("input[type=checkbox]") && otra.querySelector("input[type=checkbox]"));
  assert.ok(otra.textContent.startsWith("Factura 2") && otra.textContent.includes("Sin foto") && !botonDe(otra, "Ver la foto"));
  assert.match(botonDe(una, "Leer").className, /sunmi-btn-primary/, "la primera lectura es la principal");
  await desmontar();
  const enCurso = conFactura({ papeles: [{ ...sinLeer, leyendo: true }] });
  // La lectura sigue: preguntar cómo va no contesta todavía.
  enCurso.rutas["/api/compras-proveedor/comprobantes/leer/156"] = () => new Promise(() => {});
  await montar({ url: PEDIDO, ...enCurso });
  assert.match(facturas()[0].textContent, /[Ll]eyendo/);
  await desmontar();

  await montar({ url: PEDIDO, ...conFactura({ nacidoDeFactura: true, papeles: [papel({ fotos: 3, archivos: [1, 2, 3].map((id) => ({ id, orden: id, mime: "image/jpeg", tamanoBytes: 1 })) })] }) });
  assert.ok(botonDe(facturas()[0], "Ver las 3 hojas"));
  assert.match(texto(), /Productos del papel: 1 de 2 con producto/);
  assert.ok(!texto().includes("Pedido contra facturas"));
});

test("punto 15 · el costo del producto extra va como plata", async () => {
  const fuente = await leerCss("app/modulos/compras-proveedor/[id]/page.jsx");
  assert.match(fuente, /\{p\.precio_costo \? formatearMoneda\(p\.precio_costo\) : "-"\}/);
  assert.equal(formatearMoneda("40380"), "$40.380,00");
});

// ── VOLVER DESPUÉS DE RECIBIR ────────────────────────────────────────────

test("recibido, vuelve a Recibir mercadería si se entró desde ahí: en Semana y en Mes con búsqueda", async () => {
  for (const [armar, chip, buscado] of [
    [async () => {}, "Semana", ""],
    [async () => { await tocar(boton("Mes")); await buscar("1258"); }, "Mes", "1258"],
  ]) {
    await montar();
    await armar();
    await tocar(renglones().find((f) => f.textContent.includes("#1258"))?.querySelector("button") ?? boton("Recibir"));
    const [alPedido] = empujadas;
    await desmontar();
    await montar({ url: alPedido.replace(/\/\d+/, "/1258"), estado: "RECIBIDO" });
    await tocar(volveres()[0]);
    const [vuelta] = empujadas;
    assert.ok(vuelta.startsWith(RECIBIR), vuelta);
    assert.ok(!vuelta.includes("viene="), "la lista no lleva la marca");
    await desmontar();
    await montar({ url: vuelta });
    assert.equal(boton(chip).getAttribute("aria-pressed"), "true");
    assert.equal(document.querySelector("main input").value, buscado);
    await desmontar();
  }
});

test("el lápiz lleva y trae de dónde se vino, y nada más", async () => {
  const { linkEditarProducto, urlRetornoPedido, ORIGENES } = await import("@/lib/compras-proveedor/retornoPedido.js");
  const base = { baseId: 7, localId: 1, origen: ORIGENES.PEDIDO_DETALLE, pedidoId: 1258 };
  const vuelta = (consulta) => urlRetornoPedido(new URL(linkEditarProducto({ ...base, consulta }), "http://localhost").searchParams);
  assert.equal(vuelta("?unidad=MES&busqueda=1258&viene=recibir"), "/modulos/compras-proveedor/1258?unidad=MES&busqueda=1258&viene=recibir");
  assert.equal(vuelta(""), "/modulos/compras-proveedor/1258");
  assert.equal(vuelta("?otro=//malo.com&viene=recibir"), "/modulos/compras-proveedor/1258?viene=recibir");
});

// ── EL PEDIDO ABIERTO EN LA COMPUTADORA (2026-12-30, tercera pasada) ─────
//
// Las filas son las que contestó la conciliación en la #915
// (`dividirSkyy915.fixture.json`), con otro id y otro nombre: nada escrito a mano.

const { readFileSync } = await import("node:fs");
const REALES = JSON.parse(readFileSync("components/compras-proveedor/dividirSkyy915.fixture.json", "utf8"));
const copia = (x) => JSON.parse(JSON.stringify(x));
const filaReal = (n, extra = {}) => ({
  ...copia(REALES.filaDelRenglon), lineaId: n, pedidoDetalleId: 5000 + n, productoLocalId: 6000 + n, productoBaseId: 7000 + n,
  producto: `Producto ${n}`, textoCrudo: `PAPEL ${n}`, nacidoDeFactura: false,
  correccionDelPapel: { comprobanteId: 155, orden: n, cantidad: 84, importe: 722400, corregidoAMano: false }, ...extra,
});
const surtida = (n) => ({ ...copia(REALES.filaSurtido), lineaId: n, textoCrudo: `SURTIDO ${n}` });
const sinProductoReal = (n) => ({ ...surtida(n), surtido: false, origen: null, textoCrudo: `SIN PRODUCTO ${n}`, correccionDelPapel: { comprobanteId: 155, orden: n, cantidad: 84, importe: 722400, corregidoAMano: false } });

const TODO_PERMITIDO = { "/api/me": { ok: true, user: { id: 1, nombre: "Admin", permisos: ["*"] } } };
/**
 * El pedido con sus facturas y un servidor que se acuerda de lo que le mandan.
 * `falla`: `{ ruta: motivo }`, se puede cambiar con la página montada.
 */
function pedidoCon(facturas, { nacidoDeFactura = false, sinComprobante = [], ...item } = {}) {
  const grupos = facturas.map((filas, i) => ({
    tipo: "COMPROBANTE",
    comprobante: { id: 155 + i, estado: "CARGADO", identidad: null, letra: "A", totalDelPapel: 722400 * filas.length, totalAPagar: 722400 * filas.length, avisoDeImpuestos: null },
    filas: copia(filas),
  }));
  const todas = () => grupos.flatMap((g) => g.filas);
  const detalles = [...todas().filter((f) => f.pedidoDetalleId != null), ...sinComprobante].map((f) => ({
    id: f.pedidoDetalleId, cantidad: f.cantidadPedida, precioCosto: f.costoCatalogo, unidad: "BULTO", cantidadRecibida: null, llegoSinPapel: null, productoLocalId: 6000 + f.pedidoDetalleId,
    producto: { baseId: 7000 + f.pedidoDetalleId, base: { id: 7000 + f.pedidoDetalleId, nombre: f.producto, factor_pack: 12, precio_costo: f.costoCatalogo } },
  }));
  const falla = {};
  const o = (ruta, hacer) => (cuerpo) => {
    if (falla[ruta]) return { ok: false, error: falla[ruta] };
    hacer(cuerpo);
    return { ok: true };
  };
  const rutas = {
    ...TODO_PERMITIDO,
    "/api/compras-proveedor/conciliacion/1258": () => copia({
      ok: true, grupos, sinComprobante, sinProductoDelChat: [], hayFaltantes: sinComprobante.length > 0, totales: {},
      cobertura: { texto: `${detalles.length - sinComprobante.length} de ${detalles.length} llegaron` },
    }),
    "/api/compras-proveedor/comprobantes/listar": {
      ok: true, items: grupos.map((g, i) => papel({ id: g.comprobante.id, numero: 20 + i, productosDelPapel: g.filas.length })), cuota: null,
      cobertura: { totalPedido: detalles.length, nacidoDeFactura, productosDelPapel: todas().length, conProducto: todas().filter((f) => f.producto).length },
    },
    "/api/compras-proveedor/comprobantes/marcar-revisada": o("marcar", ({ lineaId, revisada }) => {
      todas().find((f) => f.lineaId === lineaId).revisada = revisada;
    }),
    "/api/compras-proveedor/recepcion/correccion": o("correccion", () => {}),
    "/api/compras-proveedor/comprobantes/dividir-renglon": () => copia(REALES.vistaAlAbrir),
  };
  for (const g of grupos) {
    rutas[`/api/compras-proveedor/comprobantes/corregir/${g.comprobante.id}`] = o("papel", ({ renglones: puestos }) => {
      for (const [orden, puesto] of Object.entries(puestos)) {
        const f = g.filas.find((x) => x.correccionDelPapel?.orden === Number(orden));
        if (puesto.noVino != null) f.noVino = puesto.noVino;
        if (puesto.cantidad != null) f.cantidad = f.correccionDelPapel.cantidad = Number(puesto.cantidad);
      }
    });
  }
  return { url: PEDIDO, item: { detalles, nacidoDeFactura, ...item }, rutas, falla };
}

const panel = () => document.querySelector("[data-panel-corregir]");
const fila = (n) => document.querySelector(`[data-linea="${n}"]`)?.closest("tr");
const corregir = (n) => tocar([...fila(n).querySelectorAll("button")].find((b) => ["Corregir", "Elegir producto"].includes(b.textContent.trim())));
const seguir = () => tocar(boton("✓ Revisado y seguir"));
const enElPanel = () => panel().querySelector("h2")?.textContent ?? panel().textContent.trim();
const campo = (etiqueta, donde = document) => donde.querySelector(`input[aria-label="${etiqueta}"]`);
const escribir = async (el, v) => {
  assert.ok(el, "no está el campo");
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(el, v);
    el.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await asentar();
};
const enUnaLinea = (e) => e.textContent.replace(/\s+/g, " ").trim();

const ANCHOS = [768, 1024, 1280, 1366, 1920];
const envase = { ...filaReal(90), pedidoDetalleId: null, producto: null, textoCrudo: "CAJON VACIO", envase: true, cantidad: 3, subtotal: 900 };
const CASOS = {
  "una factura": {
    armar: () => pedidoCon([[filaReal(1), filaReal(2), envase]]),
    mirar: () => {
      assert.deepEqual([...document.querySelectorAll("th")].map((t) => t.textContent), ["Producto", "Factura", "Papel", "ERP", "Total", ""]);
      assert.deepEqual(celdas(fila(1)).slice(0, 5), ["Producto 1", "7 PACK x12el papel dice 84 u", "$103.200,00por bulto", "$103.200,00+0,0 %", "$722.400,00"]);
      assert.ok(boton("Recibir mercadería") && !texto().includes("Factura 2"));
      const final = renglones().slice(2).map(enUnaLinea);
      assert.deepEqual(final, ["Envases", "CAJON VACIO · 3$900,00"], "lo que no es mercadería va al final, con su título");
      assert.equal(renglones()[2].cells.length, 1);
    },
  },
  "varias facturas": {
    armar: () => pedidoCon([[filaReal(1)], [filaReal(2), filaReal(3)]]),
    mirar: () => {
      assert.deepEqual(renglones().map((r) => (r.cells.length === 1 ? enUnaLinea(r) : r.querySelector("[data-linea]").dataset.linea)), ["Factura 1", "1", "Factura 2", "2", "3"]);
      assert.deepEqual(facturas().map((f) => f.querySelector("span").textContent), ["Factura 1", "Factura 2"]);
    },
  },
  "un renglón dividido": {
    armar: () => pedidoCon([REALES.filasDivididas], { nacidoDeFactura: true }),
    mirar: () => {
      const [papelDividido, ...partes] = renglones();
      assert.match(enUnaLinea(papelDividido), /SKYY SABORIZADOS.*Dividido en 3 productos/);
      assert.ok(botonDe(papelDividido, "Modificar") && botonDe(papelDividido, "Deshacer"));
      assert.equal(partes.length, 3);
      for (const p of partes) assert.match(p.querySelector("[data-linea]").className, /pl-6/, "las partes van corridas hacia adentro");
    },
  },
  "un surtido": {
    armar: () => pedidoCon([[surtida(1), filaReal(2)]], { nacidoDeFactura: true }),
    mirar: () => {
      assert.match(botonDe(fila(1), "Dividir renglón")?.className ?? "", /sunmi-btn-primary/);
      assert.ok(!botonDe(fila(2), "Dividir renglón"), "en los demás está adentro de Corregir");
      assert.equal(boton("Recibir mercadería").disabled, true);
      const motivo = document.querySelector("[data-no-deja-recibir]");
      assert.ok(motivo.closest(".sunmi-fija-arriba"), "el motivo va al pie de la tarjeta de arriba");
    },
  },
  "sin comprobantes": {
    armar: () => ({ ...SIN_FACTURA, rutas: { ...SIN_FACTURA.rutas, ...TODO_PERMITIDO } }),
    mirar: () => {
      assert.ok(boton("Subir la factura") && boton("Llegó sin factura"));
      assert.ok(!boton("Recibir mercadería") && !texto().includes("revisadas") && !document.querySelector("table"));
    },
  },
  "sin factura": {
    armar: () => ({ ...SIN_FACTURA, rutas: { ...SIN_FACTURA.rutas, ...TODO_PERMITIDO } }),
    antes: () => tocar(boton("Llegó sin factura")),
    mirar: () => {
      assert.deepEqual([...document.querySelectorAll("th")].map((t) => t.textContent), ["Producto", "Llegó", "Costo", "Total", ""]);
      assert.match(enUnaLinea(document.querySelector("[data-llego-sin-factura]")), /^Llegó sin factura · Contá lo que llegó\. Va a tu precio de compra\.Tengo la factura$/);
      assert.match(texto(), /Lo que entra, a tu precio de compra\$162\.000,00/);
      assert.ok(!texto().includes("Ganancia") && boton("+ Agregar producto extra"));
    },
  },
  "nacida de factura": {
    armar: () => pedidoCon([[filaReal(1, { nacidoDeFactura: true }), sinProductoReal(2)]], { nacidoDeFactura: true }),
    mirar: () => {
      assert.ok(texto().includes("Llegó sin pedido"));
      assert.ok(!/pediste|falta \d/.test(texto()), "no hay pedido con qué comparar");
      assert.match(botonDe(fila(2), "Elegir producto").className, /sunmi-btn-primary/);
      assert.match(fila(2).className, /sunmi-fila-aviso/);
      assert.match(texto(), /Productos del papel: 1 de 2 con producto/);
    },
  },
};

for (const px of ANCHOS) {
  for (const [nombre, { armar, antes, mirar }] of Object.entries(CASOS)) {
    test(`${px} px · ${nombre}`, async () => {
      sessionStorage.clear();
      await montar({ px, ...armar() });
      await antes?.();
      mirar();
      assert.equal(tituloDeArriba, "Recibir mercadería");
      assert.equal(volveres().length, 1);
      assert.ok(volveres()[0].closest(".sunmi-fija-arriba"));
      const conLista = Boolean(document.querySelector("table"));
      assert.equal(Boolean(panel()), px >= 1280 && conLista, "el panel, desde 1280");
      if (conLista && px >= 1280) assert.equal(enElPanel(), "Tocá Corregir en un producto", "se abrió uno solo al entrar");
      if (conLista) {
        assert.ok(boton("Recibir mercadería").closest(".sunmi-fija-arriba"));
        assert.equal([...document.querySelectorAll("button.sunmi-btn-primary")].filter((b) => b.textContent.trim() === "Recibir mercadería").length, 1);
        // Los filtros, a la izquierda y no a todo el ancho.
        assert.match(boton(/^Todas/.exec(texto()) ? "Todas" : [...document.querySelectorAll("button")].find((b) => b.textContent.startsWith("Todas")).textContent.trim()).parentElement.className, /inline-flex/);
        assert.ok(document.querySelector("table").closest(".sunmi-caja-de-productos"));
      }
      const anular = boton("Anular pedido");
      assert.ok(anular, "no está Anular pedido");
      assert.doesNotMatch(anular.className, /w-full/);
      assert.match(anular.className, /sunmi-border-danger/);
      // Con el panel, al final de la columna de la lista: debajo de las dos lo empujaba (2.9).
      const donde = conLista && px >= 1280 ? document.querySelector("table").closest(".col-span-2") : document.querySelector("[data-recepcion-escritorio]");
      assert.ok(!anular.nextElementSibling && anular.parentElement === donde, "va abajo y solo");
      sessionStorage.clear();
    });
  }
}

const RECIBIDA = () => {
  const o = pedidoCon([[filaReal(1, { revisada: true, cantidadRecibida: 7, unidadesFisicas: 84 }), filaReal(2, { revisada: true, cantidadRecibida: 7, unidadesFisicas: 84 })]], {
    sinComprobante: [{ pedidoDetalleId: 5009, producto: "Suelto 9", cantidadPedida: 2, cantidadRecibida: 2, llegoSinPapel: true, unidad: "BULTO", costoCatalogo: 1000, factorPack: 12 }],
  });
  return { ...o, estado: "RECIBIDO", conElPedido: { cuentaPorPagar: { id: 4, total: 1444800, pagado: 0, saldo: 1444800, estado: "PENDIENTE", rotuloEstado: "Pendiente" } } };
};
for (const px of [390, 1366]) {
  // Una compra de un local decía que ganaba el depósito (2027-01-01).
  test(`${px} px · recibida: dice si gana el local o el depósito`, async () => {
    for (const [es_deposito, quien] of [[false, "el local"], [true, "el depósito"]]) {
      const o = RECIBIDA();
      await montar({ px, ...o, conElPedido: { ...o.conElPedido, ubicacionDuena: { id: 2, nombre: "Uno", es_deposito } } });
      assert.match(texto(), new RegExp(`Es lo que gana ${quien} con esta compra`));
      await desmontar();
    }
  });
}
for (const px of ANCHOS) {
  test(`${px} px · recibida`, async () => {
    await montar({ px, ...RECIBIDA() });
    assert.equal(tituloDeArriba, "Pedido recibido");
    assert.match(texto(), /Pedido #1258Recibido.*Arcor · llegó el 29\/12 a las 10:00/);
    assert.deepEqual([...document.querySelectorAll("th")].map((t) => t.textContent), ["Producto", "Cantidad", "Costo", "Total"]);
    assert.ok(texto().includes("Producto 1") && texto().includes("Este entró sin papel"));
    assert.match(enUnaLinea(document.querySelector("table").querySelector("tfoot") ?? [...document.querySelectorAll("tr")].at(-1)), /^3 productos/);
    assert.ok(texto().includes("Te facturó Arcor") && texto().includes("Pago al proveedor"));
    assert.ok(!panel() && !boton("Recibir mercadería"));
    // Al costado de la tabla desde 1024; antes, debajo.
    const alCostado = hoja("Pago al proveedor").closest(".lg\\:grid-cols-3");
    assert.ok(alCostado && alCostado.contains(document.querySelector("table")));
  });
  test(`${px} px · anulada`, async () => {
    const o = RECIBIDA();
    const anulacionDeLaRecepcion = { en: "2026-12-29T15:00:00.000Z", porNombre: "Paty", motivo: "Estaba repetida" };
    await montar({ px, ...o, conElPedido: { ...o.conElPedido, anulacionDeLaRecepcion } });
    assert.match(texto(), /Anulada por Paty el 29\/12\/2026 12:00 · Motivo: Estaba repetida/);
    assert.ok(!texto().includes("Entró esto") && !texto().includes("Te facturó"), "habla de lo que entró, y se anuló");
    assert.ok(!boton("Anular recepción"));
    assert.equal(volveres().length, 1);
  });
}

// ── CORREGIR AL COSTADO ──────────────────────────────────────────────────

const deLaRuta = (r) => pedidas.filter((p) => p.ruta === `/api/compras-proveedor/${r}`);

test("panel · «Revisado y seguir» guarda, marca y pasa al siguiente; al final, «Está todo revisado»", async () => {
  await montar({ px: 1366, ...pedidoCon([[filaReal(1), filaReal(2), filaReal(3)]]) });
  await corregir(2);
  assert.equal(enElPanel(), "Producto 2");
  assert.ok(panel().textContent.startsWith("Producto 2 de 3"));
  assert.ok(!document.querySelector("[data-sunmi-modal]"), "abrió también la ventana");
  assert.notEqual(fila(2).className, fila(1).className, "la elegida no se marca en la tabla");
  await seguir();
  assert.equal(enElPanel(), "Producto 3");
  assert.equal(deLaRuta("recepcion/correccion")[0].cuerpo.pedidoDetalleId, 5002);
  assert.match(enUnaLinea(fila(2)), /✓ CoincideCorregir$/);
  assert.ok(!botonDe(fila(2), "✓ Coincide"), "ya revisada, es una insignia y no un botón");
  assert.match(texto(), /1 \/ 3 revisadas2 sin revisar/);
  await seguir();
  // Después del último se vuelve al primero que falta.
  assert.equal(enElPanel(), "Producto 1");
  await seguir();
  assert.equal(enElPanel(), "Está todo revisado");
  assert.match(texto(), /3 \/ 3 revisadasTodo revisado/);
  assert.deepEqual(renglones().map((r) => r.querySelector("[data-linea]").dataset.linea), ["1", "2", "3"], "las revisadas siguen en su lugar");
});

test("panel · primero los del filtro puesto y después los de toda la lista", async () => {
  await montar({ px: 1366, ...pedidoCon([[filaReal(1), filaReal(2, { costoCatalogo: 90000, costoMaestroHoy: 90000 }), filaReal(3), filaReal(4, { costoCatalogo: 90000, costoMaestroHoy: 90000 })]]) });
  const distintas = [...document.querySelectorAll("button")].find((b) => b.textContent.startsWith("Distintas"));
  await tocar(distintas);
  assert.deepEqual(renglones().map((r) => r.querySelector("[data-linea]").dataset.linea), ["2", "4"]);
  await tocar([...fila(4).querySelectorAll("button")].at(-1));
  // Sin elegir el precio puede no avanzar: "No vino" también revisa y sigue.
  await tocar(botonDe(panel(), "No vino"));
  assert.equal(enElPanel(), "Producto 2");
  await tocar(botonDe(panel(), "No vino"));
  assert.ok(["Producto 1", "Producto 3"].includes(enElPanel()), enElPanel());
});

test("panel · con cambios sin guardar, tocar otro no los pierde", async () => {
  await montar({ px: 1366, ...pedidoCon([[filaReal(1), filaReal(2)]]) });
  await corregir(1);
  await corregir(2);
  assert.equal(enElPanel(), "Producto 2", "sin cambios pasa derecho");
  await corregir(1);
  await escribir(campo("Sueltas", panel()), "3");
  await corregir(2);
  assert.equal(enElPanel(), "Producto 1");
  assert.ok(panel().textContent.includes("Hay cambios sin guardar"));
  await tocar(boton("Seguir acá"));
  assert.equal(campo("Sueltas", panel()).value, "3");
  assert.ok(!boton("Seguir acá"));
  await corregir(2);
  await tocar(boton("Descartar y pasar al otro"));
  assert.equal(enElPanel(), "Producto 2");
  await corregir(1);
  assert.notEqual(campo("Sueltas", panel()).value, "3", "se descartó");
  assert.equal(deLaRuta("recepcion/correccion").length, 0);
});

for (const [ruta, px] of [["correccion", 1366], ["marcar", 1366], ["correccion", 1024]]) {
  test(`${px} px · un guardado que falla (${ruta}) lo dice con el nombre y no queda revisado`, async () => {
    const o = pedidoCon([[filaReal(1), filaReal(2)]]);
    await montar({ px, ...o });
    await corregir(1);
    o.falla[ruta] = "Se cortó la conexión.";
    await seguir();
    assert.ok(document.body.textContent.includes("No se pudo guardar Producto 1: Se cortó la conexión."), todo().slice(-400));
    assert.match(texto(), /0 \/ 2 revisadas/);
    assert.ok(botonDe(fila(1), "✓ Coincide"), "la fila quedó como revisada");
    delete o.falla[ruta];
    await seguir();
    assert.match(texto(), /1 \/ 2 revisadas/);
    if (px >= 1280) assert.equal(enElPanel(), "Producto 2");
    else assert.ok(!document.querySelector("[data-sunmi-modal]"), "en la ventana, se cierra");
  });
}

test("de 768 a 1279 Corregir es la ventana centrada, y el celular no cambia", async () => {
  for (const px of [768, 1279]) {
    await montar({ px, ...pedidoCon([[filaReal(1)]]) });
    await corregir(1);
    assert.ok(document.querySelector("[data-sunmi-modal]") && !panel(), `${px}`);
    await desmontar();
  }
});

test("«Dividir renglón» en un renglón con producto está adentro de Corregir, y abre su ventana", async () => {
  await montar({ px: 1366, ...pedidoCon([[filaReal(1, { nacidoDeFactura: true })]], { nacidoDeFactura: true }) });
  await corregir(1);
  const dividir = botonDe(panel(), "Dividir renglón");
  assert.match(dividir.className, /slate/);
  await tocar(dividir);
  assert.match(document.querySelector("[data-sunmi-modal]").textContent, /Dividir renglón/);
  assert.equal(enElPanel(), "Producto 1", "el panel sigue en el mismo");
});

// ── UN RENGLÓN SIN PRODUCTO ──────────────────────────────────────────────

for (const px of [390, 1024, 1366]) {
  test(`${px} px · sin producto se elige, o se corrige el papel, o se marca que no vino`, async () => {
    const o = pedidoCon([[filaReal(1), sinProductoReal(2)]], { nacidoDeFactura: true });
    await montar({ px, ...o });
    await tocar(px < 768 ? [...document.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Corregir").at(-1) : botonDe(fila(2), "Elegir producto"));
    const t = todo();
    assert.ok(t.includes("Lo que dice el papel") && boton("No vino"), "no está lo que dice el papel");
    assert.ok(!boton("✓ Revisado y seguir"));
    assert.equal(boton("Guardar lo que dice el papel").disabled, true, "sin cambios no hay qué guardar");
    await escribir(campo("Cantidad"), "48");
    await tocar(boton("Guardar lo que dice el papel"));
    const [{ cuerpo }] = deLaRuta("comprobantes/corregir/155");
    assert.deepEqual(cuerpo.renglones[2], { cantidad: 48, importe: 722400 }, "el importe del papel no cambia");
    assert.equal(deLaRuta("comprobantes/marcar-revisada").length, 0, "guardar el papel no lo da por revisado");
    if (!boton("No vino")) await corregir(2);
    await tocar(boton("No vino"));
    assert.equal(deLaRuta("comprobantes/corregir/155").at(-1).cuerpo.renglones[2].noVino, true);
    if (px < 768) return;
    assert.match(enUnaLinea(fila(2)), /No vinoCorregir$/);
    await corregir(2);
    await tocar(boton("Vino: deshacer «No vino»"));
    assert.equal(deLaRuta("comprobantes/corregir/155").at(-1).cuerpo.renglones[2].noVino, false);
    assert.ok(botonDe(fila(2), "Elegir producto"), "deshecho, vuelve a faltar el producto");
    if (px >= 1280) assert.equal(enElPanel(), "SIN PRODUCTO 2", "deshacer no es revisar: el panel no pasa a otro");
  });
}

// ── LOS NÚMEROS Y LO QUE SE MANDA, IGUALES EN LAS DOS ─────────────────────

test("los totales, la ganancia y lo que se manda al confirmar son los mismos que en el celular", async () => {
  const visto = {};
  for (const px of [390, 1366]) {
    sessionStorage.clear();
    const o = pedidoCon([[filaReal(1, { costoCatalogo: 120000, costoMaestroHoy: 120000, revisada: true }), filaReal(2, { revisada: true })]]);
    o.rutas["/api/compras-proveedor/recibir/1258"] = { ok: true };
    await montar({ px, ...o });
    const importes = todo().match(/\$\s?[\d.]+,\d\d/g).map((x) => x.replace(/\s/g, ""));
    await tocar([...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Recibir mercadería"));
    await tocar(boton("Pendiente"));
    await tocar(boton("Confirmar cierre de compra"));
    visto[px] = { tiene: ["$1.444.800,00", "$1.562.400,00", "$117.600,00"].map((x) => importes.includes(x)), cuerpo: deLaRuta("recibir/1258")[0]?.cuerpo };
    await desmontar();
  }
  assert.deepEqual(visto[390].tiene, [true, true, true]);
  assert.ok(visto[390].cuerpo, "no se mandó nada");
  assert.deepEqual(visto[1366], visto[390]);
  sessionStorage.clear();
});

// ── LO QUE SE CONTÓ ES LO QUE ENTRA (2026-12-30, cuarta pasada) ──────────
//
// La entrega de dos papeles del pedido 593 (`vinos593.fixture.json`), por
// `conciliar`, que es lo que contesta la ruta. El servidor guarda lo que le
// mandan y contesta con lo que tiene guardado en ese momento.

const VINOS = JSON.parse(readFileSync("lib/compras-proveedor/comprobante/vinos593.fixture.json", "utf8"));
const { conciliar } = await import("@/lib/compras-proveedor/comprobante/conciliacionDelPedido.js");
const { costoQueProponeElPapel } = await import("@/lib/compras-proveedor/costoConRegalo.js");
const TORO = 3785;
const delCodigo = (codigo, comprobanteId = 87) => copia(VINOS.lineas.find((l) => l.codigoProveedor === codigo && l.comprobanteId === comprobanteId));
/** El mismo renglón con otra cantidad y al precio del ERP: no hay nada que decidir. */
const conCantidad = (linea, cantidad, porBulto = false) => {
  const { baseId } = VINOS.detalles.find((d) => d.id === linea.pedidoDetalleId);
  const ficha = VINOS.fichas.find((b) => b.id === baseId);
  const netoUnitario = porBulto ? ficha.precio_costo : ficha.precio_costo / ficha.factor_pack;
  const importe = cantidad * netoUnitario;
  return {
    ...linea, cantidad, netoUnitario, subtotalImpreso: importe, costoFinalRenglon: importe,
    enQueViene: porBulto ? "bulto de 12" : "unidad", unidadElegida: porBulto ? "POR_BULTO" : "POR_UNIDAD",
  };
};
/** El vino Toro: 5 packs de 12. */
const toro = (cantidad = 60) => conCantidad(delCodigo("45620"), cantidad);
/** Otro, 5 packs de 6. */
const otroVino = (codigo = "87353") => conCantidad(delCodigo(codigo), 30);

function entrega(lineas, { fichas: lasFichas = VINOS.fichas, detalles: losDetalles = null, nacidoDeFactura = false } = {}) {
  const fichas = new Map(lasFichas.map((b) => [b.id, b]));
  const detalles = losDetalles ?? VINOS.detalles
    .filter((d) => lineas.some((l) => l.pedidoDetalleId === d.id))
    .map((d) => ({ ...d, cantidad: 5, llegoSinPapel: null, producto: { id: d.productoLocalId, baseId: d.baseId, base: fichas.get(d.baseId) } }));
  const comprobantes = VINOS.comprobantes.filter((k) => lineas.some((l) => l.comprobanteId === k.id));
  // `espera[ruta]`: la respuesta se arma al llegar el pedido y sale cuando se cumple.
  const espera = {};
  // Lo que cambia del pedido, si la prueba lo recibe.
  const delPedido = {};
  const contesta = (ruta, armar) => async (cuerpo) => {
    const respuesta = copia(armar(cuerpo));
    await espera[ruta];
    return respuesta;
  };
  const decisionPorBase = new Map();
  const conciliacion = ({ entran = null } = {}) => {
    const r = conciliar({
      entran,
      pedido: { id: 593, estado: "ENVIADO", proveedorId: 9, nacidoDeFactura },
      detallesPlanos: aplanarDetalles(detalles),
      // El total es el de los renglones que quedaron, sin impuestos.
      comprobantes: comprobantes.map((k) => {
        const suyas = lineas.filter((l) => l.comprobanteId === k.id);
        const totalLeido = suyas.reduce((a, l) => a + l.subtotalImpreso, 0);
        return { ...k, totalLeido, netoLeido: null, ivaLeido: null, conceptosDelPieLeidos: [], proveedor: { id: 9, nombre: "Vinos" }, lineas: suyas };
      }),
      contexto: {
        datos: { codigosProveedor: [], productos: [] }, catalogo: [], catalogoNormalizado: [], decisionPorBase,
        nombrePorBase: new Map(lasFichas.map((b) => [b.id, b.nombre])), datosPorBase: fichas,
      },
      porProductoLocal: new Map(detalles.map((d) => [d.productoLocalId, { id: d.productoLocalId, baseId: d.baseId }])),
      variacionNormalPct: 10,
    });
    return { ok: true, ...r, sinProductoDelChat: [], variacionNormalPct: 10 };
  };
  const rutas = {
    ...TODO_PERMITIDO,
    "/api/compras-proveedor/obtener": contesta("obtener", () => ({
      ok: true,
      item: {
        id: 593, estado: "ENVIADO", nacidoDeFactura, proveedorId: 9, proveedor: { id: 9, nombre: "Vinos" }, deposito: { id: 1, nombre: "Depósito" }, detalles,
        createdAt: "2026-12-24T18:05:00-03:00", fechaEnviado: "2026-12-24T18:05:00-03:00", fechaRecibido: null, ...delPedido,
      },
    })),
    "/api/compras-proveedor/conciliacion/593": contesta("conciliacion", () => conciliacion()),
    "/api/compras-proveedor/comprobantes/listar": {
      ok: true, items: comprobantes.map((k) => papel({ id: k.id, numero: k.numero, productosDelPapel: 1 })), cuota: null,
      cobertura: { totalPedido: detalles.length, nacidoDeFactura, productosDelPapel: lineas.length, conProducto: lineas.length },
    },
    // Marca el renglón y los otros de su misma línea que vinieron, y borra lo
    // contado si lo que queda es el papel, como la ruta.
    "/api/compras-proveedor/comprobantes/marcar-revisada": contesta("marcar", ({ lineaId, revisada, comoElPapel }) => {
      const suyo = lineas.find((l) => l.id === lineaId);
      const marcados = lineas.filter((l) => l === suyo || (l.pedidoDetalleId === suyo.pedidoDetalleId && !l.noVino));
      const borroLoContado = revisada && comoElPapel === true && !marcados.some((l) => l.revisadoEnRecepcion);
      if (borroLoContado) {
        Object.assign(detalles.find((d) => d.id === suyo.pedidoDetalleId), {
          cantidadRecibida: null, unidadesSueltas: null, unidadesFisicas: null, kgRecibidos: null, motivoPrincipal: null, motivoDetalle: null,
        });
      }
      for (const l of marcados) l.revisadoEnRecepcion = revisada;
      return { ok: true, borroLoContado };
    }),
    "/api/compras-proveedor/recepcion/correccion": contesta("correccion", ({ pedidoId, pedidoDetalleId, unidadElegida, unidadesPorFacturada, ...puesto }) => {
      Object.assign(detalles.find((d) => d.id === pedidoDetalleId), puesto);
      return { ok: true };
    }),
    // Guarda la decisión con los dos precios que se le mostraron, sobre lo que la
    // hoja dice que entra; aceptar además escribe el costo.
    "/api/compras-proveedor/comprobantes/aceptar-precio": contesta("precio", ({ lineaId, decision, entra }) => {
      const suyo = lineas.find((l) => l.id === lineaId);
      const det = detalles.find((d) => d.id === suyo.pedidoDetalleId);
      const fila = conciliacion({ entran: entra ? { [det.id]: entra } : null }).grupos.flatMap((g) => g.filas).find((f) => f.lineaId === lineaId);
      const nuevo = costoQueProponeElPapel(fila);
      decisionPorBase.set(det.baseId, { decision, precioFacturado: nuevo, precioPropio: fila.costoCatalogo, costoMaestroObservado: fila.costoMaestroCatalogo });
      if (decision !== "ACEPTA_FACTURA") return { ok: true };
      det.precioCosto = nuevo;
      det.producto.base.precio_costo = nuevo;
      return { ok: true, precioNuevo: nuevo };
    }),
    "/api/compras-proveedor/recibir/593": { ok: true },
  };
  for (const k of comprobantes) {
    rutas[`/api/compras-proveedor/comprobantes/corregir/${k.id}`] = contesta("papel", ({ renglones: puestos }) => {
      for (const [orden, puesto] of Object.entries(puestos)) {
        const l = lineas.find((x) => x.comprobanteId === k.id && x.orden === Number(orden));
        if (puesto.importe != null) l.subtotalImpreso = l.costoFinalRenglon = Number(puesto.importe);
        if ("noVino" in puesto) l.noVino = puesto.noVino;
      }
      return { ok: true };
    });
  }
  return { url: "/modulos/compras-proveedor/593?viene=recibir", rutas, espera, detalles, lineas, delPedido };
}

const losQueDicen = (t) => [...document.querySelectorAll("button")].filter((b) => b.textContent.trim() === t);
/** Abre el renglón que está en ese lugar: con "Corregir" o, en el celular ya revisado, tocándolo. */
const abrirEl = (i) =>
  tocar([...document.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Corregir" || b.getAttribute("aria-label")?.startsWith("Ver VINO"))[i]);
const desmarcarEl = async (i) => {
  await abrirEl(i);
  await tocar(boton("Desmarcar este producto"));
};
const campoDeBultos = () => [...document.querySelectorAll("input")].find((e) => /^(Bultos|Packs?)/i.test(e.getAttribute("aria-label") ?? ""));
const contar = async (bultos, sueltas = null) => {
  await escribir(campoDeBultos(), String(bultos));
  if (sueltas !== null) await escribir(campo("Sueltas"), String(sueltas));
  const motivo = boton("Faltante") ?? boton("Sobrante");
  if (motivo && motivo.getAttribute("aria-pressed") !== "true") await tocar(motivo);
  await seguir();
};
/** Abre el cierre, confirma y devuelve lo que se manda a recibir. */
const loQueSeManda = async () => {
  await tocar(boton("Recibir mercadería"));
  const alCerrar = todo();
  await tocar(boton("Pendiente"));
  const total = campo("Total a pagar al proveedor");
  if (total && !total.value) await escribir(total, "100000");
  if (boton("Confirmo que el total es éste")) await tocar(boton("Confirmo que el total es éste"));
  await tocar(boton("Confirmar cierre de compra"));
  const enviado = deLaRuta("recibir/593").at(-1)?.cuerpo;
  assert.ok(enviado, `no se mandó nada: ${todo().slice(-600)}`);
  return { ...enviado, alCerrar };
};
const delToro = ({ recibidos, sueltas, fisicas }) => [recibidos?.[TORO] ?? null, sueltas?.[TORO] ?? null, fisicas?.[TORO] ?? null];
const enLaPestana = () => JSON.parse(sessionStorage.getItem("comprasRecepcionEnCurso"));

for (const px of [390, 1366]) {
  const montarEntrega = async (lineas) => {
    sessionStorage.clear();
    const o = entrega(lineas);
    await montar({ px, ...o });
    return o;
  };

  test(`${px} px · contado en Corregir, al recibir viaja lo contado`, async () => {
    for (const [bultos, sueltas, esperado] of [[0, null, [0, 0]], [3, null, [3, 36]], [3, 5, [3, 41]]]) {
      await montarEntrega([toro()]);
      await abrirEl(0);
      await contar(bultos, sueltas);
      const enviado = await loQueSeManda();
      const [recibidos, sueltasQueVan, fisicas] = delToro(enviado);
      assert.deepEqual([recibidos, fisicas], esperado, `${bultos} y ${sueltas}`);
      assert.equal(sueltasQueVan ?? 0, sueltas ?? 0);
      assert.ok(!/sin mirar/.test(enviado.alCerrar), "está todo revisado y dice que falta mirar");
      await desmontar();
    }
  });

  test(`${px} px · lo contado distinto del papel se ve en el renglón revisado, y está en Distintas`, async () => {
    const distintas = () => Number(/Distintas\s*(\d+)/.exec(todo())?.[1]);
    await montarEntrega([toro()]);
    assert.equal(distintas(), 0);
    // El papel trae 5 bultos de 12 y se cuentan 4.
    await abrirEl(0);
    await contar(4);
    assert.ok(todo().includes("contaste 4 · falta 1"), todo().slice(0, 1500));
    assert.equal(distintas(), 1, "el filtro no se movió al guardar");
    // 4 bultos y 5 sueltas; y de más.
    await abrirEl(0);
    await contar(4, 5);
    assert.ok(todo().includes("contaste 4 PACK x12 y 5 u · falta 7 u"));
    await abrirEl(0);
    await contar(6, 0);
    assert.ok(todo().includes("contaste 6 · sobra 1"));
    // Sin marcar deja de valer, y con lo del papel no hay nada que decir.
    await desmarcarEl(0);
    assert.ok(!/contaste/.test(todo()));
    assert.equal(distintas(), 0);
  });

  test(`${px} px · corregir lo que llegó no cambia el estimado al pedir`, async () => {
    sessionStorage.clear();
    const o = entrega([toro()]);
    o.delPedido.totalEstimado = 54600;
    await montar({ px, ...o });
    assert.match(todo(), /\$54\.600,00 estimado al pedir/);
    await abrirEl(0);
    await contar(3);
    assert.match(todo(), /\$54\.600,00 estimado al pedir/);
    await desmontar();
  });

  test(`${px} px · al confirmar, el pedido recibido espera la respuesta nueva: nada de antes a la vista`, async () => {
    const o = await montarEntrega([toro()]);
    let soltar;
    o.rutas["/api/compras-proveedor/recibir/593"] = ({ recibidos, fisicas }) => {
      Object.assign(o.delPedido, { estado: "RECIBIDO", fechaRecibido: "2026-12-31T10:00:00-03:00" });
      Object.assign(o.detalles[0], { cantidadRecibida: recibidos[TORO], unidadesFisicas: fisicas[TORO] });
      // Lo que se pida de acá en más no contesta hasta soltarlo.
      o.espera.conciliacion = new Promise((r) => { soltar = r; });
      return { ok: true };
    };
    await loQueSeManda();
    await asentar();
    assert.match(todo(), /Recibido/);
    for (const viejo of ["Entró esto", "no se contó", "Te facturó", "Ganás", "$0,00"]) {
      assert.ok(!todo().includes(viejo), `mientras carga dice «${viejo}»: ${todo().slice(0, 600)}`);
    }
    assert.ok(document.querySelector(".animate-spin"), "no se ve que está cargando");
    soltar();
    await asentar();
    assert.match(todo(), /Entró esto/);
    assert.match(todo(), /Te facturó/);
    assert.ok(!document.querySelector(".animate-spin"));
  });

  test(`${px} px · «Coincide» manda lo del papel, y lo que no completa un bulto va como sueltas`, async () => {
    for (const [unidades, esperado] of [[60, [5, 0, 60]], [65, [5, 5, 65]]]) {
      await montarEntrega([toro(unidades)]);
      // Con 65 contra 5 pedidos no hay «Coincide»: se abre y se cuenta eso.
      if (unidades === 60) await tocar(boton("✓ Coincide"));
      else {
        await abrirEl(0);
        await contar(5, 5);
      }
      const enviado = await loQueSeManda();
      const [r, s, f] = delToro(enviado);
      assert.deepEqual([r, s ?? 0, f], esperado, `${unidades} unidades`);
      assert.ok(!/sin mirar/.test(enviado.alCerrar));
      await desmontar();
      // Sin tocar nada también manda el papel, y no lo pedido.
      await montarEntrega([toro(unidades)]);
      const [r2, s2] = delToro(await loQueSeManda());
      assert.deepEqual([r2, s2 ?? 0], esperado.slice(0, 2), "sin revisar");
      await desmontar();
      // Marcado en otro teléfono, sin contar: lo pedido que se ve no es un conteo.
      await montarEntrega([{ ...toro(unidades), revisadoEnRecepcion: true }]);
      const [r3, s3, f3] = delToro(await loQueSeManda());
      assert.deepEqual([r3, s3 ?? 0, f3], esperado, "marcado en otro lado");
      await desmontar();
    }
  });

  test(`${px} px · dos renglones sin juntar de la misma línea: «Coincide» en los dos manda la suma`, async () => {
    await montarEntrega([conCantidad(delCodigo("45620"), 5, true), conCantidad(delCodigo("45620", 88), 60)]);
    assert.equal(losQueDicen("✓ Coincide").length, 2, "se juntaron");
    await tocar(losQueDicen("✓ Coincide")[0]);
    await tocar(losQueDicen("✓ Coincide")[0]);
    assert.equal(deLaRuta("comprobantes/marcar-revisada").length, 2);
    assert.equal(enLaPestana().recibidos[TORO], 10, "en la pantalla quedó lo de uno solo");
    const [r, s, f] = delToro(await loQueSeManda());
    assert.deepEqual([r, s ?? 0, f], [10, 0, 120]);
  });

  test(`${px} px · contado 3, desmarcado y «Coincide»: manda el papel, también después de recargar y de cerrar la aplicación`, async () => {
    for (const como of ["en el momento", "recargada", "cerrada"]) {
      const o = await montarEntrega([toro()]);
      await abrirEl(0);
      await contar(3, 2);
      assert.equal(o.detalles[0].cantidadRecibida, 3);
      await desmarcarEl(0);
      await tocar(boton("✓ Coincide"));
      if (como === "cerrada") sessionStorage.clear();
      if (como !== "en el momento") await recarga({ px, ...o });
      const enviado = await loQueSeManda();
      const [r, s, f] = delToro(enviado);
      assert.deepEqual([r, s ?? 0, f], [5, 0, 60], como);
      assert.equal(enviado.motivos?.[TORO] ?? null, null, "el motivo de lo contado antes no viaja");
      await desmontar();
    }
  });

  test(`${px} px · el motivo viaja con lo contado, y no con lo desmarcado: también después de recargar`, async () => {
    for (const desmarcado of [false, true]) {
      for (const como of ["en el momento", "recargada", "cerrada"]) {
        const o = await montarEntrega([toro()]);
        await abrirEl(0);
        await contar(3);
        assert.equal(o.detalles[0].motivoPrincipal, "Faltante");
        if (desmarcado) await desmarcarEl(0);
        if (como === "cerrada") sessionStorage.clear();
        if (como !== "en el momento") await recarga({ px, ...o });
        const { motivos, fisicas } = await loQueSeManda();
        const caso = `desmarcado: ${desmarcado}, ${como}`;
        // En null, que la ruta escribe: sin mandarlo, queda el de la base.
        assert.ok(TORO in motivos, caso);
        assert.deepEqual([motivos[TORO]?.principal ?? null, fisicas[TORO]], desmarcado ? [null, 60] : ["Faltante", 36], caso);
        await desmontar();
      }
    }
  });

  test(`${px} px · si «Coincide» no se pudo guardar, vuelve lo contado con sus sueltas y su motivo`, async () => {
    const o = await montarEntrega([toro()]);
    await abrirEl(0);
    await contar(3, 2);
    await desmarcarEl(0);
    const antes = enLaPestana();
    const marcar = o.rutas["/api/compras-proveedor/comprobantes/marcar-revisada"];
    o.rutas["/api/compras-proveedor/comprobantes/marcar-revisada"] = { ok: false, error: "No hay conexión." };
    await recarga({ px, ...o });
    await tocar(boton("✓ Coincide"));
    o.rutas["/api/compras-proveedor/comprobantes/marcar-revisada"] = marcar;
    const despues = enLaPestana();
    for (const mapa of ["recibidos", "sueltas", "fisicas", "motivos"]) assert.deepEqual(despues[mapa], antes[mapa], mapa);
  });

  test(`${px} px · desmarcar desmarca los dos renglones de la línea`, async () => {
    await montarEntrega([conCantidad(delCodigo("45620"), 5, true), conCantidad(delCodigo("45620", 88), 60)]);
    await tocar(losQueDicen("✓ Coincide")[0]);
    await tocar(losQueDicen("✓ Coincide")[0]);
    await desmarcarEl(0);
    assert.equal(losQueDicen("✓ Coincide").length, 2);
  });

  test(`${px} px · una relectura que salió antes de guardar no pisa lo guardado`, async () => {
    const o = await montarEntrega([toro()]);
    await abrirEl(0);
    await contar(3);
    await abrirEl(0);
    let soltar;
    o.espera.obtener = new Promise((r) => { soltar = r; });
    await escribir(campo("Importe"), "80000");
    const antes = deLaRuta("obtener").length;
    await contar(4);
    assert.equal(deLaRuta("comprobantes/corregir/87").length, 1, "no corrigió el papel");
    assert.equal(deLaRuta("obtener").length, antes + 1, "no volvió a leer el pedido");
    assert.equal(o.detalles[0].cantidadRecibida, 4);
    soltar();
    await asentar();
    assert.equal(enLaPestana().recibidos[TORO], 4);
    assert.deepEqual(delToro(await loQueSeManda()).filter((_, i) => i !== 1), [4, 48]);
  });

  test(`${px} px · guardado 3, desmarcado y «Coincide»: corregir el papel de otro no lo vuelve a 3, y lo que cambió en la base entra`, async () => {
    const o = await montarEntrega([toro(), otroVino(), otroVino("87349")]);
    const otro = o.lineas[2].pedidoDetalleId;
    await abrirEl(0);
    await contar(3);
    await desmarcarEl(0);
    await tocar(losQueDicen("✓ Coincide")[0]);
    assert.equal(enLaPestana().recibidos[TORO], 5);
    // Mientras tanto, en otro teléfono se contó uno que acá nadie tocó.
    Object.assign(o.detalles.find((d) => d.id === otro), { cantidadRecibida: 2, unidadesFisicas: 24 });
    await abrirEl(1);
    await escribir(campo("Importe"), String(o.lineas[1].subtotalImpreso * 0.95));
    const antes = deLaRuta("obtener").length;
    await seguir();
    assert.equal(deLaRuta("obtener").length, antes + 1, "no volvió a leer el pedido");
    assert.equal(enLaPestana().recibidos[TORO], 5, "volvió lo de antes");
    assert.equal(enLaPestana().recibidos[otro], 2, "no entró lo que cambió en la base");
  });
}

// ── EL PAGO Y EL REGALO DEL MISMO PRODUCTO, EN DOS RENGLONES (2026-12-30) ──
//
// Son una sola línea del pedido: entra la suma, y contar es contar todo junto.

const { CASOS: PAGO_Y_REGALO, pagoYRegalo, unidadesDe } = await import("@/lib/compras-proveedor/comprobante/pagoYRegalo.fixture.mjs");
/** Las unidades que se mandan a recibir: es lo que la ruta entra al stock. */
const enUnidades = ({ fisicas }) => fisicas[TORO];
const dosRenglones = (caso, opciones) => {
  // Sin precio que decidir: acá se prueba lo que entra. Con el costo distinto del
  // dividido, el renglón pago se abre y se elige (más abajo).
  const { ficha, lineas, detalles } = pagoYRegalo(caso, { coincide: true, ...opciones });
  return entrega(lineas, { fichas: [ficha], detalles, nacidoDeFactura: true });
};
/** Lo que dice "Cuánto entró", en unidades. El casillero cuenta packs de 12. */
const enElCampo = () => Number(campoDeBultos().value) * 12 + Number(campo("Sueltas").value || 0);
const ponerUnidades = async (u) => {
  await escribir(campoDeBultos(), String(Math.floor(u / 12)));
  await escribir(campo("Sueltas"), String(u % 12));
};
const de18y6 = PAGO_Y_REGALO.find((c) => c.pagas === 18);

for (const px of [390, 1366]) {
  const montarDos = async (caso, opciones) => {
    sessionStorage.clear();
    const o = dosRenglones(caso, opciones);
    await montar({ px, ...o });
    return { px, ...o };
  };

  for (const caso of PAGO_Y_REGALO) {
    test(`${px} px · ${caso.nombre}: entra la suma, sin tocar nada, con «Coincide» en uno, en los dos, y vuelto a abrir`, async () => {
      for (const regaloPrimero of [false, true]) {
        for (const toques of [0, 1, 2]) {
          for (const sinPestana of toques ? [false, true] : [false]) {
            const o = await montarDos(caso, { regaloPrimero });
            for (let i = 0; i < toques; i++) await tocar(losQueDicen("✓ Coincide")[0]);
            assert.equal(deLaRuta("comprobantes/marcar-revisada").length, toques);
            if (sinPestana) {
              sessionStorage.clear();
              await recarga(o);
            }
            const enviado = await loQueSeManda();
            assert.equal(enUnidades(enviado), unidadesDe(caso), JSON.stringify({ regaloPrimero, toques, sinPestana }));
            await desmontar();
          }
        }
      }
    });
  }

  test(`${px} px · Corregir abre con la suma desde cualquiera de los dos, lo dice, y contar la suma no pide motivo`, async () => {
    for (const caso of PAGO_Y_REGALO) {
      for (const cual of [0, 1]) {
        await montarDos(caso);
        await abrirEl(cual);
        assert.equal(enElCampo(), unidadesDe(caso), `${caso.nombre}, renglón ${cual}`);
        const { pack = 1 } = caso;
        assert.ok(todo().includes(`Viene en 2 renglones: ${caso.pagas * pack} + ${caso.regalo * pack}. Contá todo junto.`), caso.nombre);
        assert.ok(!boton("Faltante"), "pide motivo con la suma");
        await seguir();
        assert.equal(enUnidades(await loQueSeManda()), unidadesDe(caso));
        await desmontar();
      }
    }
  });

  test(`${px} px · 18 + 6: contado 4 en uno y marcado el otro, queda 4; contado 0, entra 0`, async () => {
    for (const contadas of [4, 0]) {
      for (const cual of [0, 1]) {
        const o = await montarDos(de18y6);
        await abrirEl(cual);
        await ponerUnidades(18);
        assert.ok(boton("Faltante"), "18 de 24 es una diferencia");
        await ponerUnidades(contadas);
        await tocar(boton("Faltante"));
        await seguir();
        // Lo que falta cambió el costo del pago. Contado en el pago, se eligió al
        // guardar y quedaron los dos marcados; en el regalo, el pago se abre.
        if (cual === 1) await abrirEl(0).then(seguir);
        assert.equal(losQueDicen("✓ Coincide").length, 0, "el otro no quedó marcado");
        assert.equal(o.detalles[0].unidadesFisicas, contadas, "en la base");
        // Desde el otro renglón se ve lo mismo que se contó.
        await abrirEl(1 - cual);
        assert.equal(enElCampo(), contadas);
        assert.equal(boton("Faltante")?.getAttribute("aria-pressed"), "true");
        await desmontar();
        for (const recargado of [false, true]) {
          if (recargado) sessionStorage.clear();
          await montar(o);
          assert.equal(enUnidades(await loQueSeManda()), contadas, JSON.stringify({ contadas, cual, recargado }));
          await desmontar();
        }
      }
    }
  });

  test(`${px} px · 18 + 6: contado en el de regalo, «Coincide» en el pago no pisa lo contado`, async () => {
    for (const contadas of [4, 0]) {
      // El ERP tiene el precio del pago: con el regalo sin llegar no hay precio
      // que decidir, y el pago ofrece «Coincide».
      const o = await montarDos(de18y6, { coincide: false });
      await abrirEl(1);
      await ponerUnidades(contadas);
      await tocar(boton("Faltante"));
      await seguir();
      assert.equal(losQueDicen("✓ Coincide").length, 1, "el pago sigue comparando con el costo dividido");
      const falta = contadas ? "contaste 4 u de 2 PACK x12 · falta 1 PACK x12 y 8 u" : "contaste 0 de 2 · falta 2";
      assert.ok(todo().includes(falta), todo().slice(0, 1500));
      await tocar(losQueDicen("✓ Coincide")[0]);
      assert.equal(losQueDicen("✓ Coincide").length, 0, "no quedó marcado");
      assert.equal(o.detalles[0].unidadesFisicas, contadas, "en la base");
      assert.equal(enUnidades(await loQueSeManda()), contadas);
      await desmontar();
    }
  });

  test(`${px} px · 18 + 6: el que «No vino» sale de la suma`, async () => {
    await montarDos(de18y6);
    await abrirEl(1);
    assert.match(todo(), /Entra al stock24 unidades/);
    await tocar(boton("No vino"));
    await abrirEl(1);
    assert.ok(boton("Vino: deshacer «No vino»"));
    assert.match(todo(), /Entra al stock0 unidades/, "dice que entra lo que no vino");
    await abrirEl(0);
    assert.equal(enElCampo(), 18);
    assert.ok(!todo().includes("Contá todo junto"));
    await seguir();
    assert.equal(enUnidades(await loQueSeManda()), 18);
  });
}

// ── AL REABRIR CORREGIR ESTÁ LO QUE SE CONTÓ (2027-01-01) ────────────────
//
// Guardar no vuelve a pedir la conciliación, y la hoja arrancaba con esa fila:
// contados 6 bultos y 2 sueltas decía los 5 del papel, y otro toque los pisaba.

const { SALAME } = await import("./salamePorKilo.fixture.mjs");
const elCasillero = () => {
  const campos = [...document.querySelectorAll("input")];
  return campos.find((i) => /^(Bultos|Unidades)/.test(i.getAttribute("aria-label") ?? "")) ?? campo("Kilos");
};
const enLosCampos = () => ({
  cuantos: elCasillero().value,
  sueltas: campo("Sueltas")?.value ?? "",
  kilos: campo("Kilos")?.value ?? null,
  motivo: ["Faltante", "Dañado", "Sobrante", "Otro"].find((m) => boton(m)?.getAttribute("aria-pressed") === "true") ?? null,
  detalle: campo("Qué pasó")?.value ?? "",
});
/** Escribe lo que dice `contado` y guarda. Devuelve lo que se mandó a guardar. */
const contarYGuardar = async ({ cuantos, sueltas, kilos, motivo, detalle }) => {
  if (cuantos != null) await escribir(elCasillero(), String(cuantos));
  if (sueltas != null) await escribir(campo("Sueltas"), String(sueltas));
  if (kilos != null) await escribir(campo("Kilos"), String(kilos));
  if (motivo) await tocar(boton(motivo));
  if (detalle) await escribir(campo("Qué pasó"), detalle);
  return guardarAsi();
};
const guardarAsi = async () => {
  const antes = deLaRuta("recepcion/correccion").length;
  await seguir();
  const mandados = deLaRuta("recepcion/correccion");
  assert.equal(mandados.length, antes + 1, `no se guardó: ${todo().slice(-400)}`);
  return mandados.at(-1).cuerpo;
};
const volverAAbrir = (i = 0) =>
  tocar([...document.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Corregir" || /^Ver (VINO|SALAME|Producto)/.test(b.getAttribute("aria-label") ?? ""))[i]);

/** Un salame por pieza que entra por kilo: 10 piezas, 41 kg. `enKilos`: el papel dice 41 kilos y ninguna pieza, en los renglones de `partes`. */
const conSalame = (enKilos = false, partes = [41]) => {
  const ficha = { ...SALAME, nombre: "SALAME" };
  const [de] = VINOS.detalles;
  const linea = (kilos, i) => {
    const cantidad = enKilos ? kilos : 10;
    const neto = enKilos ? 6000 : 24600;
    const de1 = toro();
    return { ...de1, id: de1.id + i, orden: de1.orden + i, textoCrudo: "SALAME", codigoProveedor: null, productoLocalId: 11, cantidad, pesoKg: enKilos ? null : kilos, netoUnitario: neto, subtotalImpreso: cantidad * neto, costoFinalRenglon: cantidad * neto, unidadElegida: null, enQueViene: "unidad" };
  };
  return entrega(
    partes.map(linea),
    { fichas: [ficha], detalles: [{ ...de, cantidad: 10, unidad: "UNIDAD", precioCosto: 6000, productoLocalId: 11, baseId: ficha.id, llegoSinPapel: null, producto: { id: 11, baseId: ficha.id, base: ficha } }] }
  );
};
/** Sin factura: 4 pedidos de un pack de 10, o 10 piezas que entran por kilo. */
const sinFactura = (ficha = null) => {
  const o = sinPapelCon(1);
  const [d] = o.item.detalles;
  if (ficha) Object.assign(d, { cantidad: 10, unidad: "UNIDAD", precioCosto: 6000, producto: { baseId: ficha.id, base: { ...ficha, nombre: "SALAME" } } });
  o.rutas["/api/compras-proveedor/conciliacion/1258"] = () => ({ ok: true, ...filasDeConciliacion({ comprobantes: [], detalles: aplanarDetalles(o.item.detalles) }), sinProductoDelChat: [] });
  o.rutas["/api/compras-proveedor/recepcion/correccion"] = ({ pedidoId, pedidoDetalleId, ...puesto }) => {
    Object.assign(d, puesto);
    return { ok: true };
  };
  return o;
};

const AL_REABRIR = [
  ["de más, bultos y sueltas", () => entrega([toro()]), { cuantos: "6", sueltas: "2", motivo: "Sobrante" }],
  ["de menos", () => entrega([toro()]), { cuantos: "3", motivo: "Faltante" }],
  ["con el motivo contado", () => entrega([toro()]), { cuantos: "4", sueltas: "7", motivo: "Otro", detalle: "Vino una caja abierta" }],
  ["contado 0", () => entrega([toro()]), { cuantos: "0", motivo: "Faltante" }],
  ["kilos pesados a mano", () => conSalame(), { cuantos: "8", kilos: "33.5", motivo: "Faltante" }],
  ["facturado en kilos, con piezas y pesado", () => conSalame(true), { cuantos: "8", kilos: "33.5", motivo: "Faltante" }],
  ["facturado en kilos, pesado sin contar piezas", () => conSalame(true), { cuantos: "", kilos: "33.5", motivo: "Faltante" }],
  ["facturado en kilos, pesado casi lo del papel", () => conSalame(true), { cuantos: "", kilos: "39" }],
  ["facturado en kilos, contado 0", () => conSalame(true), { cuantos: "0", motivo: "Faltante" }],
  ["sin factura, de más y con sueltas", () => sinFactura(), { cuantos: "5", sueltas: "4", motivo: "Sobrante" }],
  ["sin factura, contado 0", () => sinFactura(), { cuantos: "0", motivo: "Faltante" }],
  ["sin factura por kilo", () => sinFactura(SALAME), { cuantos: "8", kilos: "33.5", motivo: "Faltante" }],
  ["en dos renglones", () => dosRenglones(de18y6), { cuantos: "1", sueltas: "4", motivo: "Faltante" }],
];

for (const px of [390, 1366]) {
  const abrirEntrega = async (o) => {
    sessionStorage.clear();
    await montar({ px, ...o });
    if (boton("Llegó sin factura") && o.item) await tocar(boton("Llegó sin factura"));
    await volverAAbrir();
  };

  for (const [nombre, armar, contado] of AL_REABRIR) {
    test(`${px} px · al reabrir está lo contado, y guardar sin tocar manda lo mismo: ${nombre}`, async () => {
      const esperado = { sueltas: "", motivo: null, detalle: "", ...contado };
      const o = armar();
      await abrirEntrega(o);
      const mandado = await contarYGuardar({ ...contado, cuantos: contado.cuantos || null });
      await volverAAbrir();
      const { kilos, ...campos } = enLosCampos();
      const { kilos: pesados, ...losDemas } = esperado;
      assert.deepEqual(campos, losDemas);
      if (pesados) assert.equal(kilos, pesados);
      assert.deepEqual(await guardarAsi(), mandado);
      // Con la conciliación pedida de nuevo, lo mismo.
      const recibidos = enLaPestana();
      await desmontar();
      await montar({ px, ...o });
      await volverAAbrir();
      assert.deepEqual(enLosCampos(), { ...campos, kilos }, "renovada");
      assert.deepEqual(await guardarAsi(), mandado, "renovada");
      for (const mapa of ["recibidos", "sueltas", "fisicas", "kgRecibidos"]) assert.deepEqual(enLaPestana()[mapa], recibidos[mapa], mapa);
      sessionStorage.clear();
    });
  }

  // ── VACÍO NO ES 0 (2027-01-01) ──────────────────────────────────────────
  //
  // Se borraba el casillero, la hoja decía "Entra al stock 0 unidades" y al
  // cerrar entraban los bultos contados antes, o lo del papel.
  const PONE_CUANTO = "Poné cuánto entró. Si no llegó nada, poné 0.";
  for (const [nombre, armar, contado, conKilos] of [
    ["nadie había contado", () => entrega([toro()]), null],
    ["contado antes, con sueltas", () => entrega([toro()]), { cuantos: 6, sueltas: 2, motivo: "Sobrante" }],
    ["sin factura", () => sinFactura(), null],
    ["sin factura, contado antes", () => sinFactura(), { cuantos: 5, sueltas: 4, motivo: "Sobrante" }],
    ["sin factura por kilo", () => sinFactura(SALAME), null],
    ["en dos renglones", () => dosRenglones(de18y6), null],
    ["en dos renglones, contado antes", () => dosRenglones(de18y6), { cuantos: 1, sueltas: 4, motivo: "Faltante" }],
    ["por kilo con piezas", () => conSalame(), null, "41 kg"],
    ["por kilo con piezas, pesado antes", () => conSalame(), { cuantos: 8, kilos: 33.5, motivo: "Faltante" }, "33,5 kg"],
  ]) {
    test(`${px} px · con la cantidad vacía no se guarda y avisa: ${nombre}`, async () => {
      await abrirEntrega(armar());
      if (contado) {
        await contarYGuardar(contado);
        await volverAAbrir();
      }
      const antes = [deLaRuta("recepcion/correccion").length, enLaPestana()];
      for (const sueltas of campo("Sueltas") ? ["", "3"] : [null]) {
        await escribir(elCasillero(), "");
        if (sueltas !== null) await escribir(campo("Sueltas"), sueltas);
        assert.ok(todo().includes(`Entra al stock${conKilos ?? "—"}`), todo().slice(-700));
        await seguir();
        assert.deepEqual([deLaRuta("recepcion/correccion").length, enLaPestana()], antes, "guardó");
        assert.equal(todo().split(PONE_CUANTO).length, 2, "el aviso va una vez");
        // En su bloque: entre el título y lo que entra al stock.
        const t = todo();
        assert.ok(t.indexOf("Cuánto entró") < t.indexOf(PONE_CUANTO) && t.indexOf(PONE_CUANTO) < t.indexOf("Entra al stock"));
        // Al escribir algo, se va.
        await escribir(elCasillero(), "1");
        assert.ok(!todo().includes(PONE_CUANTO));
      }
      // El 0 escrito sí es una respuesta: pide el motivo y entra 0.
      await escribir(elCasillero(), "0");
      if (campo("Sueltas")) await escribir(campo("Sueltas"), "");
      assert.match(todo(), /Entra al stock0 (unidades|kg)/);
      if (!contado) {
        await seguir();
        assert.ok(todo().includes("Elegí por qué la cantidad no coincide."));
      }
      const mandado = await contarYGuardar({ motivo: "Faltante" });
      assert.deepEqual([mandado.cantidadRecibida, mandado.unidadesFisicas], [0, 0]);
      sessionStorage.clear();
    });
  }

  test(`${px} px · «Coincide» y Desmarcar: al reabrir, lo del papel`, async () => {
    for (const conSueltas of [false, true]) {
      const o = entrega([toro()]);
      sessionStorage.clear();
      await montar({ px, ...o });
      if (conSueltas) {
        await volverAAbrir();
        await contarYGuardar({ cuantos: 3, sueltas: 2, motivo: "Faltante" });
        // También con la fila de una conciliación que ya la trae contada.
        await recarga({ px, ...o });
        await desmarcarEl(0);
      } else await tocar(boton("✓ Coincide"));
      await volverAAbrir();
      assert.deepEqual(enLosCampos(), { cuantos: "5", sueltas: "", kilos: null, motivo: null, detalle: "" }, `contado antes: ${conSueltas}`);
      await desmontar();
    }
    sessionStorage.clear();
  });

  // Entraban las 10 piezas del papel con los 33,5 kg pesados (2027-01-01).
  for (const [nombre, enKilos, contado] of [
    ["con piezas", false, { cuantos: 8, kilos: 33.5, motivo: "Faltante" }],
    ["facturado en kilos", true, { cuantos: 8, kilos: 33.5, motivo: "Faltante" }],
    ["facturado en kilos, sin contar piezas", true, { kilos: 33.5, motivo: "Faltante" }],
  ]) {
    test(`${px} px · pesado entran los kilos pesados, y desmarcado los del papel: ${nombre}`, async () => {
      for (const desmarcado of [false, true]) {
        for (const como of ["en el momento", "recargada", "cerrada"]) {
          const o = conSalame(enKilos);
          const id = o.detalles[0].id;
          await abrirEntrega(o);
          await contarYGuardar(contado);
          if (desmarcado) {
            await volverAAbrir();
            await tocar(boton("Desmarcar este producto"));
          }
          if (como === "cerrada") sessionStorage.clear();
          if (como !== "en el momento") await recarga({ px, ...o });
          const caso = `desmarcado: ${desmarcado}, ${como}`;
          if (desmarcado) {
            assert.ok(!todo().includes("33,5"), caso);
            await volverAAbrir();
            assert.equal(campo("Kilos").value, "41", caso);
            // En la computadora la hoja va al costado y no tapa el botón de recibir.
            if (px === 390) await tocar(boton("Cerrar") ?? document.querySelector('[aria-label="Cerrar"]'));
          }
          const { kgRecibidos, recibidos } = await loQueSeManda();
          assert.equal(kgRecibidos[id], desmarcado ? 41 : 33.5, caso);
          if (!enKilos) assert.equal(recibidos[id], desmarcado ? 10 : 8, caso);
          await desmontar();
        }
      }
      sessionStorage.clear();
    });
  }

  // Decía «41 kg» y ✓, y la ganancia seguía con los 41 (2027-01-01).
  const enElFiltro = (t) => Number(new RegExp(`${t}\\s*(\\d+)`).exec(todo())?.[1]);
  const laPlata = (aTusPrecios, ganancia, que) => {
    assert.ok(todo().includes(`A tus precios: ${aTusPrecios}`), `${que}: ${/A tus precios: \S+/.exec(todo())?.[0]}`);
    assert.ok(todo().includes(ganancia), `${que}: no dice ${ganancia}`);
  };
  for (const [cual, partes, texto, chica] of [
    ["en un renglón", [41], "contaste 33,5 kg · falta 7,5 kg", "contaste 39 kg · falta 2 kg"],
    ["en dos renglones", [20.5, 20.5], "contaste 33,5 kg de 41 kg · falta 7,5 kg", "contaste 39 kg de 41 kg · falta 2 kg"],
  ]) {
    test(`${px} px · pesado sin contar piezas se ve en la lista y en la ganancia, y pide el motivo: ${cual}`, async () => {
      const o = conSalame(true, partes);
      const id = o.detalles[0].id;
      await abrirEntrega(o);
      laPlata("$246.000,00", "$0,00", "del papel");
      await escribir(campo("Kilos"), "33.5");
      await seguir();
      assert.ok(todo().includes("Elegí por qué la cantidad no coincide."), "no pide el motivo");
      assert.deepEqual([Boolean(boton("Faltante")), Boolean(boton("Sobrante"))], [true, false]);
      await contarYGuardar({ motivo: "Faltante" });
      for (const como of ["al guardar", "recargada"]) {
        if (como === "recargada") await recarga({ px, ...o });
        assert.ok(todo().includes(texto), `${como}: ${/contaste[^·]*· \S+ \S+ kg/.exec(todo())?.[0]}`);
        assert.ok(enElFiltro("Distintas") >= 1 && enElFiltro("Coinciden") === 0, como);
        laPlata("$201.000,00", "−$45.000,00", como);
      }
      assert.equal((await loQueSeManda()).kgRecibidos[id], 33.5, "lo que entra es lo que se ve");
      await desmontar();
      sessionStorage.clear();
    });

    test(`${px} px · pesado casi lo del papel: se ve y no pide el motivo; borrado, vuelve el papel: ${cual}`, async () => {
      const o = conSalame(true, partes);
      const id = o.detalles[0].id;
      await abrirEntrega(o);
      await escribir(campo("Kilos"), "39");
      assert.deepEqual([Boolean(boton("Faltante")), Boolean(boton("Sobrante"))], [false, false]);
      await seguir();
      assert.ok(todo().includes(chica), /contaste[^·]*· \S+ \S+ kg/.exec(todo())?.[0]);
      assert.equal(enElFiltro("Coinciden"), 0);
      laPlata("$234.000,00", "−$12.000,00", "39 kg");
      await volverAAbrir();
      await escribir(campo("Kilos"), "");
      await seguir();
      assert.ok(!todo().includes("contaste"), `sin kilos escritos vale el papel: ${todo().slice(-700)}`);
      laPlata("$246.000,00", "$0,00", "borrado");
      assert.equal((await loQueSeManda()).kgRecibidos[id], 41);
      await desmontar();
      sessionStorage.clear();
    });
  }

  // Con 0 cargado decía «41 kg» y ✓, y la ganancia seguía con los 41 (2027-01-01).
  for (const [cual, armar, contado, texto, manda] of [
    ["0 kilos", () => conSalame(true), { kilos: 0 }, "contaste 0 kg · falta 41 kg", undefined],
    ["0 kilos, en dos renglones", () => conSalame(true, [20.5, 20.5]), { kilos: 0 }, "contaste 0 kg de 41 kg · falta 41 kg", undefined],
    ["0 piezas donde el papel dice los kilos", () => conSalame(true), { cuantos: 0 }, "contaste 0 kg · falta 41 kg", 0],
    ["0 piezas donde el papel dice piezas y kilos", () => conSalame(), { cuantos: 0 }, "contaste 0 kg · falta 41 kg", 0],
  ]) {
    test(`${px} px · contado en 0 se ve en 0, también al recargar, y no entra nada: ${cual}`, async () => {
      const o = armar();
      const id = o.detalles[0].id;
      await abrirEntrega(o);
      await contarYGuardar({ ...contado, motivo: "Faltante" });
      for (const como of ["al guardar", "recargada", "cerrada"]) {
        if (como === "cerrada") sessionStorage.clear();
        if (como !== "al guardar") await recarga({ px, ...o });
        assert.ok(todo().includes(texto), `${como}: ${/contaste[^·]*· \S+ \S+/.exec(todo())?.[0]}`);
        assert.ok(enElFiltro("Distintas") >= 1 && enElFiltro("Coinciden") === 0, como);
        laPlata("$0,00", "−$246.000,00", como);
      }
      const { kgRecibidos, recibidos, motivos } = await loQueSeManda();
      assert.deepEqual([kgRecibidos[id], recibidos[id], motivos[id]?.principal], [undefined, manda, "Faltante"]);
      await desmontar();
      // Con los kilos borrados y sin piezas, vuelve a valer el papel.
      if (contado.kilos === 0) {
        sessionStorage.clear();
        await recarga({ px, ...o });
        await volverAAbrir();
        await escribir(campo("Kilos"), "");
        await seguir();
        assert.ok(!todo().includes("contaste"), "borrado");
        laPlata("$246.000,00", "$0,00", "borrado");
        assert.equal((await loQueSeManda()).kgRecibidos[id], 41);
        await desmontar();
      }
      sessionStorage.clear();
    });
  }

  // Lo que deja escrito el cierre en cada caso, según `scripts/pruebas-db/loContadoEnCero.mjs`.
  for (const [cual, armar, escrito, cantidad, entro, gano] of [
    ["0 kilos cargados en la pantalla", () => conSalame(true), { kgRecibidos: 0, stockIngresado: 0 }, "0 kg", "$0,00", "−$246.000,00"],
    ["0 dicho por el chat", () => conSalame(true), { cantidadRecibida: 0, stockIngresado: 0 }, "0 kg", "$0,00", "−$246.000,00"],
    ["0 dicho por el chat, con el papel en piezas", () => conSalame(), { cantidadRecibida: 0, stockIngresado: 0 }, "0 kg", "$0,00", "−$246.000,00"],
    ["0 dicho por el chat, con los kilos de un conteo anterior", () => conSalame(), { cantidadRecibida: 0, kgRecibidos: 33.5, unidadesFisicas: 8, stockIngresado: 0 }, "0 kg", "$0,00", "−$246.000,00"],
    ["0 bultos dichos por el chat", () => entrega([toro()]), { cantidadRecibida: 0, stockIngresado: 0 }, "0 bultos de 12", "$0,00", "−$96.000,00"],
    ["pesado sin contar piezas", () => conSalame(true), { cantidadRecibida: 0, kgRecibidos: 33.5, stockIngresado: 33.5 }, "33,5 kg", "$201.000,00", "−$45.000,00"],
    ["sin contar", () => conSalame(true), { cantidadRecibida: 10, kgRecibidos: 41, stockIngresado: 41 }, "41 kg", "$246.000,00", "$0,00"],
    ["un pedido viejo, sin el dato de cuánto entró", () => conSalame(true), { cantidadRecibida: 0, stockIngresado: null }, "41 kg", "$246.000,00", "$0,00"],
    ["nadie la contó y no entró nada", () => conSalame(true), { cantidadRecibida: null, stockIngresado: 0 }, "41 kg", "$246.000,00", "$0,00"],
  ]) {
    test(`${px} px · ya recibida, ${cual}: dice ${cantidad} y ${entro}`, async () => {
      const o = armar();
      Object.assign(o.detalles[0], { cantidadRecibida: null, kgRecibidos: null, unidadesFisicas: null, unidadesSueltas: null, ...escrito });
      Object.assign(o.delPedido, { estado: "RECIBIDO", fechaRecibido: "2026-12-31T10:00:00-03:00" });
      sessionStorage.clear();
      await montar({ px, ...o });
      // El renglón de la lista, sin los importes que en la compu van debajo.
      const lista = todo().split("Entró esto")[1].split("Te facturó")[0];
      assert.match(lista, new RegExp(`(SALAME|1L)${cantidad}\\D`), lista);
      assert.ok(lista.includes(entro), lista);
      assert.ok(todo().includes(`A tus precios vale${entro}Ganás${gano}`), todo().slice(-500));
      await desmontar();
    });
  }

  test(`${px} px · pesado de más sin contar piezas ofrece «Sobrante», y adentro de la variación del proveedor nada`, async () => {
    await abrirEntrega(conSalame(true));
    for (const [kilos, motivo] of [["46", "Sobrante"], ["45", null], ["36", "Faltante"], ["37", null], ["0", "Faltante"]]) {
      await escribir(campo("Kilos"), kilos);
      assert.deepEqual(["Faltante", "Sobrante"].filter((m) => boton(m)), motivo ? [motivo] : [], `${kilos} kg`);
    }
    await desmontar();
    sessionStorage.clear();
  });

  test(`${px} px · sin factura, Desmarcar vuelve a lo pedido: en la lista, al reabrir y al recargar`, async () => {
    const o = sinFactura();
    await abrirEntrega(o);
    await contarYGuardar({ cuantos: 5, sueltas: 4, motivo: "Sobrante" });
    assert.match(todo(), /5 PACK x10 y 4 u/);
    await volverAAbrir();
    await tocar(boton("Desmarcar este producto"));
    for (const recargada of [false, true]) {
      if (recargada) {
        sessionStorage.clear();
        await recarga({ px, ...o });
        await tocar(boton("Llegó sin factura"));
      }
      assert.match(todo(), /4 PACK x10/);
      assert.doesNotMatch(todo(), /5 PACK x10/);
      await volverAAbrir();
      assert.deepEqual(enLosCampos(), { cuantos: "4", sueltas: "", kilos: null, motivo: null, detalle: "" }, `recargada: ${recargada}`);
    }
    sessionStorage.clear();
  });

  test(`${px} px · sin factura, contados 3 bultos de 10 y el producto pasa a bultos de 6: abre en 5`, async () => {
    const o = sinFactura();
    await abrirEntrega(o);
    await contarYGuardar({ cuantos: 3, motivo: "Faltante" });
    o.item.detalles[0].producto.base.factor_pack = 6;
    await recarga({ px, ...o });
    await volverAAbrir();
    assert.deepEqual([elCasillero().getAttribute("aria-label"), elCasillero().value], ["Bultos de 6", "5"]);
    assert.match(todo(), /Entra al stock30 unidades/);
    sessionStorage.clear();
  });

  test(`${px} px · deshecho un «No vino», abre con lo del papel si nadie contó y con lo contado si se contó`, async () => {
    for (const cuantos of [null, 3]) {
      await abrirEntrega(entrega([toro(), otroVino()]));
      if (cuantos) {
        await contarYGuardar({ cuantos, motivo: "Faltante" });
        await volverAAbrir();
      }
      await tocar(boton("No vino"));
      await volverAAbrir();
      await tocar(boton("Vino: deshacer «No vino»"));
      await volverAAbrir();
      assert.equal(enLosCampos().cuantos, String(cuantos ?? 5));
      await desmontar();
    }
    sessionStorage.clear();
  });

  test(`${px} px · llega una conciliación nueva con la hoja reabierta: no se pierde lo escrito ni vuelve el papel`, async () => {
    for (const escrito of [false, true]) {
      const o = entrega([toro(), otroVino()]);
      await abrirEntrega(o);
      await contarYGuardar({ cuantos: 6, sueltas: 2, motivo: "Sobrante" });
      // Corregir el papel del otro vuelve a pedirla; tarda en llegar.
      let soltar;
      o.espera.conciliacion = new Promise((r) => { soltar = r; });
      await volverAAbrir(1);
      await escribir(campo("Importe"), String(o.lineas[1].subtotalImpreso * 0.95));
      await seguir();
      await volverAAbrir(0);
      if (escrito) await escribir(elCasillero(), "7");
      soltar();
      await asentar();
      assert.deepEqual([elCasillero().value, campo("Sueltas").value], [escrito ? "7" : "6", "2"]);
      await desmontar();
    }
    sessionStorage.clear();
  });
}

// ── EL COSTO SE DIVIDE CON LO QUE VINO GRATIS (2026-12-31) ───────────────
//
// 5 bultos de 6 pagos a $59.718,55 y 1 de regalo.

const { entrega: conRegalo } = await import("@/lib/compras-proveedor/comprobante/pagoYRegalo.fixture.mjs");
const cincoMasUno = (erp, regalo = {}) => {
  const { ficha, papeles, detalles } = conRegalo({
    erp, renglones: [{ cantidad: 5, precio: 59718.55, unidadElegida: "POR_BULTO" }, { cantidad: 1, precio: 0, ...regalo }],
  });
  return entrega(papeles.flatMap((p) => p.lineas), { fichas: [ficha], detalles, nacidoDeFactura: true });
};
const opcion = (titulo) => [...document.querySelectorAll("button[aria-pressed]")].find((e) => e.textContent.startsWith(titulo));
const loQueSeEligio = () => deLaRuta("comprobantes/aceptar-precio").map(({ cuerpo }) => [cuerpo.decision, cuerpo.entra?.unidades]);

for (const px of [390, 1366]) {
  const montarRegalo = async (...args) => {
    sessionStorage.clear();
    const o = cincoMasUno(...args);
    await montar({ px, ...o });
    return o;
  };

  test(`${px} px · 5 + 1: la lista compara con el dividido, y Corregir dice de dónde sale y propone el más alto`, async () => {
    for (const [erp, marcada, decision] of [[42900, "Aceptar el precio nuevo", "ACEPTA_FACTURA"], [55000, "Dejar el que tenía", "DEJA_EL_MIO"]]) {
      await montarRegalo(erp);
      assert.ok(todo().includes("$49.765,46"), "la lista no dice el dividido");
      assert.ok(todo().includes("con 1 de regalo"), "ni con qué");
      await abrirEl(0);
      assert.ok(todo().includes("5 pagas + 1 de regalo → queda $49.765,46 el bulto, $8.294,24 la unidad"), todo().slice(-900));
      assert.ok(!todo().includes("El precio es el mismo"));
      assert.equal(opcion(marcada).getAttribute("aria-pressed"), "true", marcada);
      await seguir();
      assert.deepEqual(loQueSeEligio(), [[decision, 36]], "lo elegido, con lo que entra");
      await desmontar();
    }
  });

  test(`${px} px · 5 + 1: «A tus precios» y la ganancia cambian al guardar el renglón, sin recargar`, async () => {
    const dice = (vale, gana, que) => {
      assert.ok(todo().includes("Ganancia sobre 1 de 1 productos"), que);
      assert.ok(todo().includes(`A tus precios: ${vale}`), `${que}: ${/A tus precios: \S+/.exec(todo())?.[0]}`);
      assert.ok(todo().includes(gana), `${que}: no dice ${gana}`);
    };
    // Se pagaron $298.592,75 y entran 6 bultos a $55.000.
    await montarRegalo(55000);
    dice("$330.000,00", "$31.407,25", "al entrar");
    const lecturas = deLaRuta("obtener").length;
    await abrirEl(0);
    await escribir(campoDeBultos(), "5");
    await tocar(boton("Faltante"));
    await tocar(opcion("Dejar el que tenía"));
    await seguir();
    dice("$275.000,00", "−$23.592,75", "con 5 contados");
    assert.equal(deLaRuta("obtener").length, lecturas, "recargó la página");
    await desmontar();
    // Aceptado el dividido, ganancia cero.
    await montarRegalo(42900);
    await abrirEl(0);
    await seguir();
    dice("$298.592,75", "$0,00", "aceptado el dividido");
    await desmontar();
  });

  test(`${px} px · 5 + 1: contar de menos cambia el costo a la vista, sin borrar lo contado, y es el que se guarda`, async () => {
    const o = await montarRegalo(42900);
    await abrirEl(0);
    await escribir(campoDeBultos(), "5");
    assert.equal(campoDeBultos().value, "5", "contar no vuelve a arrancar la hoja");
    assert.match(todo(), /El regalo no vino[^.]*\$59\.718,55/);
    assert.ok(!todo().includes("queda $49.765,46"));
    await escribir(campoDeBultos(), "6");
    assert.ok(todo().includes("queda $49.765,46"));
    await escribir(campoDeBultos(), "4");
    await tocar(boton("Faltante"));
    await tocar(opcion("Aceptar el precio nuevo"));
    await seguir();
    assert.deepEqual(loQueSeEligio(), [["ACEPTA_FACTURA", 24]]);
    assert.equal(o.detalles[0].precioCosto, 59718.55);
  });

  test(`${px} px · 5 + 1: aceptado el dividido, si después falta el regalo se vuelve a preguntar`, async () => {
    await montarRegalo(42900);
    await abrirEl(0);
    await seguir();
    assert.deepEqual(loQueSeEligio(), [["ACEPTA_FACTURA", 36]]);
    await abrirEl(1);
    assert.match(todo(), /Vino bonificado\. Entra 1 [^.]*tu costo queda en \$49\.765,46/);
    await escribir(campoDeBultos(), "5");
    await tocar(boton("Faltante"));
    await seguir();
    await abrirEl(0);
    assert.match(todo(), /El regalo no vino/);
    assert.ok(opcion("Aceptar el precio nuevo") && opcion("Dejar"), "no vuelve a preguntar");
  });
}

// ── EL PANEL ABIERTO MIENTRAS SE HACE OTRA COSA ──────────────────────────

test("panel · con algo escrito, «Recibir mercadería» no abre el cierre: avisa", async () => {
  sessionStorage.clear();
  const cierreAbierto = () => Boolean(boton("Confirmar cierre de compra"));
  await montar({ px: 1366, ...entrega([toro(), otroVino()]) });
  await abrirEl(0);
  await escribir(campoDeBultos(), "2");
  await tocar(boton("Recibir mercadería"));
  assert.ok(!cierreAbierto(), "abrió el cierre");
  assert.ok(panel().textContent.includes("Hay cambios sin guardar"));
  assert.ok(!boton("Descartar y pasar al otro"));
  await tocar(boton("Seguir acá"));
  assert.equal(campoDeBultos().value, "2");
  assert.ok(!boton("Descartar y recibir"));
  await tocar(boton("Recibir mercadería"));
  await tocar(boton("Descartar y recibir"));
  assert.ok(cierreAbierto());
  assert.equal(deLaRuta("recepcion/correccion").length, 0, "guardó lo descartado");
  await desmontar();
  sessionStorage.clear();
  await montar({ px: 1366, ...entrega([toro(), otroVino()]) });
  await abrirEl(0);
  await tocar(boton("Recibir mercadería"));
  assert.ok(cierreAbierto(), "sin cambios abre derecho");
  sessionStorage.clear();
});

test("panel · con algo escrito, «Tengo la factura» avisa, y sin cambios va derecho", async () => {
  sessionStorage.clear();
  const armar = async () => {
    await montar({ px: 1366, ...sinPapelCon(2) });
    await tocar(boton("Llegó sin factura"));
    await abrirEl(0);
  };
  await armar();
  await escribir(campoDeBultos(), "2");
  await tocar(boton("Tengo la factura"));
  assert.ok(boton("Tengo la factura") && panel().textContent.includes("Hay cambios sin guardar"));
  await tocar(boton("Seguir acá"));
  assert.equal(campoDeBultos().value, "2");
  await tocar(boton("Tengo la factura"));
  await tocar(boton("Descartar y seguir"));
  assert.ok(boton("Llegó sin factura") && !boton("Tengo la factura"));
  await desmontar();
  sessionStorage.clear();
  await armar();
  await tocar(boton("Tengo la factura"));
  assert.ok(boton("Llegó sin factura"));
  sessionStorage.clear();
});

test("panel · mientras se guarda un producto, «Recibir mercadería» está apagado desde el primer pedido", async () => {
  sessionStorage.clear();
  const o = entrega([toro(), otroVino()]);
  await montar({ px: 1366, ...o });
  await abrirEl(0);
  await escribir(campo("Importe"), "80000");
  let soltar;
  o.espera.papel = new Promise((r) => { soltar = r; });
  await seguir();
  assert.equal(deLaRuta("recepcion/correccion").length, 0, "el papel se guarda primero");
  assert.equal(boton("Recibir mercadería").disabled, true);
  soltar();
  await asentar();
  assert.equal(boton("Recibir mercadería").disabled, false);
  sessionStorage.clear();
});

test("panel · la conciliación que llega tarde pone al día el producto abierto, salvo que tenga algo escrito", async () => {
  for (const [escrito, cambiando] of [[false, false], [true, false], [false, true]]) {
    sessionStorage.clear();
    const o = entrega([toro(), otroVino()]);
    await montar({ px: 1366, ...o });
    const precio = () => campo("Importe", panel()).value;
    await abrirEl(0);
    await escribir(campo("Importe"), "80000");
    let soltar;
    o.espera.conciliacion = new Promise((r) => { soltar = r; });
    // En la base cambió también el del que sigue.
    o.lineas[1].subtotalImpreso = o.lineas[1].costoFinalRenglon = 99000;
    await seguir();
    const segundo = enElPanel();
    const viejo = precio();
    assert.notEqual(viejo, "99000");
    if (escrito) await escribir(campoDeBultos(), "2");
    if (cambiando) await tocar(botonDe(panel(), "Cambiar"));
    assert.equal(Boolean(campo("Importe", panel())), !cambiando);
    soltar();
    await asentar();
    assert.equal(enElPanel(), segundo);
    if (cambiando) assert.ok(!campo("Importe", panel()), "se cerró «Cambiar» solo");
    else assert.equal(precio(), escrito ? viejo : "99000");
    if (escrito) assert.equal(campoDeBultos().value, "2", "le pisó lo escrito");
    await desmontar();
  }
  sessionStorage.clear();
});

// ── SIN FACTURA ──────────────────────────────────────────────────────────

const sinPapelCon = (n) => {
  const sinComprobante = Array.from({ length: n }, (_, i) => ({ pedidoDetalleId: 5001 + i, producto: `Producto ${i + 1}`, cantidadPedida: 4, unidad: "BULTO", costoCatalogo: 1000 }));
  const detalles = sinComprobante.map((d) => ({
    id: d.pedidoDetalleId, cantidad: 4, precioCosto: 1000, unidad: "BULTO", cantidadRecibida: null, llegoSinPapel: null, productoLocalId: 6000 + d.pedidoDetalleId,
    producto: { baseId: 7000 + d.pedidoDetalleId, base: { id: 7000 + d.pedidoDetalleId, nombre: d.producto, factor_pack: 10, precio_costo: 1000 } },
  }));
  return {
    url: PEDIDO, item: { detalles },
    rutas: {
      ...SIN_FACTURA.rutas, ...TODO_PERMITIDO,
      "/api/compras-proveedor/conciliacion/1258": { ok: true, ...filasDeConciliacion({ comprobantes: [], detalles: aplanarDetalles(detalles) }), sinProductoDelChat: [] },
      "/api/compras-proveedor/recepcion/correccion": { ok: true },
    },
  };
};

for (const px of [390, 1366]) {
  test(`${px} px · lo contado sin factura no se pierde al ir a «Tengo la factura» y volver, ni al recargar`, async () => {
    sessionStorage.clear();
    const o = { px, ...sinPapelCon(2) };
    await montar(o);
    await tocar(boton("Llegó sin factura"));
    await tocar(px < 768 ? boton("Corregir") : botonDe(renglones()[0], "Corregir"));
    await escribir([...document.querySelectorAll("input")].find((i) => /^Bultos/.test(i.getAttribute("aria-label") ?? "")), "3");
    await tocar(boton("Faltante") ?? [...document.querySelectorAll("button")].find((b) => /falt/i.test(b.textContent) && b.hasAttribute("aria-pressed")));
    await seguir();
    const revisadas = () => /(\d) \/ 2/.exec(texto())?.[1] ?? /(\d) de 2/.exec(texto())?.[1];
    // Revisada, la del celular queda en un renglón: se mira lo guardado.
    const guardado = () => JSON.parse(sessionStorage.getItem(Object.keys(sessionStorage).find((k) => /recep/i.test(k))));
    const entra = () => guardado().recibidos[5001] === 3 && (px < 768 || celdas(renglones()[0])[1].startsWith("3"));
    assert.equal(revisadas(), "1");
    assert.ok(entra());
    if (px >= 768) assert.match(texto(), /Lo que entra, a tu precio de compra\$7\.000,00/);
    await tocar(boton("Tengo la factura"));
    await tocar(boton("Llegó sin factura"));
    assert.equal(revisadas(), "1", "al volver se perdió");
    await recarga(o);
    assert.equal(revisadas(), "1", "al recargar se perdió");
    assert.ok(entra());
    sessionStorage.clear();
  });
}

test("sin factura · el total a pagar viene calculado, baja con lo contado, se corrige y borrado vuelve", async () => {
  sessionStorage.clear();
  const total = () => campo("Total a pagar al proveedor");
  const confirmar = () => boton("Confirmo que el total es éste");
  for (const px of [1366, 390]) {
    await montar({ px, ...sinPapelCon(1) });
    await tocar(boton("Llegó sin factura"));
    await tocar(boton("✓ Coincide"));
    await tocar(boton("Recibir mercadería"));
    assert.equal(total().value, "4000");
    assert.ok(todo().includes("Calculado con lo que contaste, a tu precio de compra."));
    assert.equal(confirmar(), undefined, "el calculado no se confirma");
    // Escrito a mano: se confirma, con el calculado al lado.
    await escribir(total(), "3500");
    assert.ok(todo().includes("Calculado: $4.000,00."));
    assert.ok(confirmar());
    // Borrado queda vacío para escribir otro, y al salir vuelve el calculado.
    await escribir(total(), "");
    assert.equal(total().value, "");
    await act(async () => total().dispatchEvent(new window.FocusEvent("focusout", { bubbles: true })));
    assert.equal(total().value, "4000");
    assert.equal(confirmar(), undefined);
    await desmontar();
    sessionStorage.clear();
  }
});

test("sin factura · el producto extra se agrega en una ventana con el buscador", async () => {
  sessionStorage.clear();
  await montar({ px: 1366, ...sinPapelCon(1) });
  await tocar(boton("Llegó sin factura"));
  const antes = document.querySelectorAll("input").length;
  await tocar(boton("+ Agregar producto extra"));
  const ventana = document.querySelector("[data-sunmi-modal]");
  assert.ok(ventana.textContent.includes("Agregar producto extra"));
  assert.ok(ventana.querySelector("input") && document.querySelectorAll("input").length > antes);
  sessionStorage.clear();
});

// ── LO QUE SE VIO USÁNDOLO A 820 Y A 1366 (2.9, 2026-12-31) ────────────────

test("la tabla de productos entra entera desde 768 px, y el total nunca queda tapado", async () => {
  const css = await leerCss("styles/sunmi.css");
  const { minWidth } = (await import("../../tailwind.config.js")).default.theme.extend;
  // 768 − 56 del menú − 1 de su borde − 28 de márgenes − 8 de la barra − 2 del borde.
  const LUGAR_A_768 = 673;
  assert.ok(parseFloat(minWidth.tablaProductos) <= LUGAR_A_768, "a 768 hay que correrla de costado");
  await montar({ px: 820, ...pedidoCon([[filaReal(1)]]) });
  const clases = [...document.querySelectorAll("th")].map((t) => [...t.classList].find((c) => c.startsWith("sunmi-columna-") && c !== "sunmi-columna-fija"));
  assert.deepEqual(clases, [undefined, "sunmi-columna-factura", "sunmi-columna-papel", "sunmi-columna-precio", "sunmi-columna-total", "sunmi-columna-acciones"]);
  // Sin consulta de contenedor: la medida de la ventana angosta.
  const angosta = css.slice(css.indexOf(".sunmi-columna-cantidad,"), css.indexOf("@container caja-de-productos (min-width: 740px)"));
  const ancho = (c) => Number(new RegExp(`\\.${c}(?:,\\s*\\.[\\w-]+)*\\s*\\{ width: (\\d+)px`).exec(angosta)[1]);
  const fijas = clases.slice(1).map(ancho);
  assert.ok(parseFloat(minWidth.tablaProductos) - fijas.reduce((a, b) => a + b) >= 120, "no queda lugar para el nombre");
  // "$99.999.999,99" en 13 px seminegrita mide 103, y la celda tiene 7 de cada lado.
  assert.ok(ancho("sunmi-columna-total") >= 117);
  assert.match(document.querySelector("tr[data-sunmi-row] .sunmi-columna-fija > span").className, /flex-wrap/, "angosta, los dos botones no entran al lado");
  // Lo que mide cada columna en una caja de ese ancho: la última regla que entra.
  const enUnaCajaDe = (caja, columna) => {
    const reglas = [...css.matchAll(/@container caja-de-productos \(min-width: (\d+)px\) \{([\s\S]*?)\n\}/g)]
      .filter(([, desde, dentro]) => Number(desde) <= caja && dentro.includes(`.${columna} {`))
      .map(([, , dentro]) => Number(new RegExp(`\\.${columna} \\{ width: (\\d+)px`).exec(dentro)[1]));
    return reglas.at(-1) ?? ancho(columna);
  };
  // 9.4 y 2027-01-01: "contaste 32,8 kg · falta 8,2 kg" en dos renglones como
  // mucho. En 11 px "contaste 32,8 kg ·" mide 94 (99 con la letra de reserva),
  // los dos juntos 155 (166), y la celda tiene 7 de cada lado.
  // A 1280 de ventana la caja mide 785, u 823 con el menú arriba; a 1024, 929.
  for (const [caja, renglones] of [[785, 2], [823, 2], [929, 2], [1000, 1]]) {
    assert.ok(enUnaCajaDe(caja, "sunmi-columna-factura") - 14 >= (renglones === 1 ? 166 : 99), `a ${caja} lo contado se parte de más`);
    const nombre = caja - clases.slice(1).reduce((a, c) => a + enUnaCajaDe(caja, c), 0);
    assert.ok(nombre >= 174, `a ${caja} al nombre le quedan ${nombre}`);
  }
});

test("el fondo del renglón sigue en la columna fija: el tono y el del marcado", async () => {
  const css = await leerCss("styles/sunmi.css");
  assert.match(css, /--tono-de-la-fila: color-mix\(in srgb, var\(--fila-color, transparent\) var\(--fila-mezcla, 8%\), transparent\);/);
  assert.match(css, /--fondo-columna-fija:\s*linear-gradient\(var\(--fila-encima, transparent\)[^;]*var\(--tono-de-la-fila\)[^;]*var\(--card-bg\)/);
  assert.match(css, /tr\[data-seleccionada\] > \.sunmi-columna-fija\s*\{\s*--fila-encima: var\(--table-row-hover\);/);
  await montar({ px: 1366, ...pedidoCon([[filaReal(1), filaReal(2)]]) });
  await corregir(1);
  assert.deepEqual(renglones().map((r) => r.hasAttribute("data-seleccionada")), [true, false]);
});

test("el número y su unidad van juntos, y cada importe del papel con su rótulo", async () => {
  await montar({ px: 1366, ...pedidoCon([[filaReal(1)]]) });
  const juntos = (celda) => [...celda.querySelectorAll(".whitespace-nowrap")].map((e) => e.textContent);
  assert.ok(juntos(fila(1).cells[1]).includes("84 u"), enUnaLinea(fila(1).cells[1]));
  await desmontar();
  // La unidad que quedó es un pack más chico que el bulto: el papel dice los dos precios.
  const f = filaReal(1);
  const enPack = { ...f, unidad: { unidad: "POR_PRESENTACION", unidadesPorFacturada: 6, requiereDecision: false } };
  await montar({ px: 1366, ...pedidoCon([[enPack]]) });
  const [pack, rotulo, unidad] = juntos(fila(1).cells[2]);
  assert.match(pack, /^\$[\d.]+,\d\d$/);
  assert.equal(rotulo, "el pack de 6");
  assert.match(unidad, /^\$[\d.]+,\d\d \/ u$/);
});

// Una línea del pedido que ningún papel trae, con su precio de compra como lo
// arma `precioDeCompraDeLaLinea`.
const suelto = {
  pedidoDetalleId: 5009, producto: "Suelto 9", cantidadPedida: 100, cantidadRecibida: null, llegoSinPapel: null, unidad: "UNIDAD", costoCatalogo: 1012.5, factorPack: 1,
  compra: { costo: 1012.5, falta: null, unidad: "UNIDAD", base: { factor_pack: 1, modoCompraProveedor: "UNIDAD", modoVentaDeposito: null, unidad_medida: "unidad", pesoReferenciaKg: null, pesoPromedioKg: null, pesoEsFijo: false } },
};

test("lo que va después de la lista no empuja el panel abajo de la tarjeta fija", async () => {
  for (const px of [1366, 1024]) {
    await montar({ px, ...pedidoCon([[filaReal(1)]], { sinComprobante: [suelto] }) });
    const raiz = document.querySelector("[data-recepcion-escritorio]");
    const columna = document.querySelector("table").closest(".col-span-2");
    const sinBoleta = document.querySelector("[data-sin-boleta]");
    if (px === 1024) {
      assert.equal(columna, null);
      assert.equal(sinBoleta.parentElement, raiz);
    } else {
      assert.ok(columna.contains(sinBoleta) && columna.contains(boton("Anular pedido")), "quedó debajo de las dos columnas");
      assert.ok(raiz.lastElementChild.contains(panel()), "hay algo después de la celda del panel");
    }
    await desmontar();
  }
});

test("«No están en ninguna boleta»: una fila por producto y el total al pie", async () => {
  await montar({ px: 1366, ...pedidoCon([[filaReal(1)]], { sinComprobante: [suelto] }) });
  const tarjeta = document.querySelector("[data-sin-boleta]");
  assert.match(enUnaLinea(tarjeta), /Suelto 9Pediste 100 · costo del ERP \$1\.012,50/);
  assert.match(enUnaLinea(tarjeta), /Sin papel: \$/);
  await tocar([...tarjeta.querySelectorAll("button")].find((b) => b.textContent.includes("Llegó sin papel")));
  assert.equal(deLaRuta("recepcion/correccion").at(-1).cuerpo.llegoSinPapel, true);
  assert.match(enUnaLinea(document.querySelector("[data-sin-boleta]")), /Sin papel: \$101\.250,00/);
});

// ── LA TARJETA DE ARRIBA, EL PANEL Y LA FOTO, EN EL CSS ───────────────────

test("lo que queda fijo: la tarjeta de arriba solo con 700 px de alto, y el panel con su desplazamiento", async () => {
  const css = await leerCss("styles/sunmi.css");
  const media = css.indexOf("@media (min-width: 768px) and (min-height: 700px)");
  assert.match(cuerpoDe(css, media), /\.sunmi-fija-arriba\s*\{\s*position: sticky;/);
  assert.equal([...css.matchAll(/\.sunmi-fija-arriba\s*\{[^}]*position: sticky/g)].length, 1, "también queda fija con la ventana baja");
  assert.match(css, /\.sunmi-panel-al-costado\s*\{[^}]*position: sticky;[^}]*max-height: calc\(/);
  await montar({ px: 1366, ...pedidoCon([[filaReal(1)]]) });
  await corregir(1);
  const cuerpo = panel().querySelector(".sunmi-cuerpo-de-hoja");
  assert.match(cuerpo.className, /overflow-y-auto/);
  assert.ok(!cuerpo.contains(boton("✓ Revisado y seguir")), "el botón se va con el desplazamiento");
});

const { default: VisorDeFoto } = await import("./VisorDeFoto.jsx");
const visor = async (px, meta) => {
  ancho = px;
  const guardados = [];
  globalThis.fetch = async (url, o) => {
    if (o?.method === "POST") guardados.push(JSON.parse(o.body).giro);
    return { ok: true, status: 200, json: async () => ({ ok: true, ...meta }) };
  };
  document.body.innerHTML = "<main></main>";
  raiz = createRoot(document.querySelector("main"));
  await act(async () => raiz.render(React.createElement(VisorDeFoto, { comprobanteId: 155, abierto: true, onCerrar() {} })));
  await asentar();
  return guardados;
};
const giroDeLaFoto = () => {
  const img = document.querySelector("img[alt='La foto del comprobante']");
  return Number(/(\d+)deg/.exec(img.style.transform || img.parentElement.style.getPropertyValue("--giro"))[1]);
};

for (const px of [390, 1366]) {
  test(`${px} px · la foto no se gira dos veces: el EXIF lo aplica el navegador`, async () => {
    // Lo que contestaba la ruta antes, con el giro del EXIF sumado.
    for (const giroExif of [90, 180, 270, 0]) {
      await visor(px, { giroExif, giroElegido: 0, giro: giroExif });
      assert.equal(giroDeLaFoto(), 0, `con EXIF ${giroExif} sale dada vuelta`);
      await desmontar();
    }
    const guardados = await visor(px, { giroElegido: 90 });
    assert.equal(giroDeLaFoto(), 90, "el giro elegido a mano sí");
    for (const espera of [180, 270, 0, 90]) {
      await tocar(boton("Girar"));
      assert.equal(giroDeLaFoto(), espera);
    }
    assert.deepEqual(guardados, [180, 270, 0, 90], "cuatro veces vuelve al principio");
  });
}

test("390 px · 9.3 · girada, la foto entra entera a lo ancho y se llega a los cuatro bordes", async () => {
  await visor(390, { giroElegido: 90 });
  const img = document.querySelector("img[alt='La foto del comprobante']");
  for (const [k, v] of [["naturalWidth", 1000], ["naturalHeight", 2000]]) Object.defineProperty(img, k, { value: v, configurable: true });
  await act(async () => img.dispatchEvent(new window.Event("load", { bubbles: false })));
  const h = img.parentElement;
  // La hoja mide lo que la foto ya girada: nada queda a la izquierda del cero.
  assert.ok(h.matches(".sunmi-foto-hoja[data-al-ancho][data-decostado]"));
  assert.equal(h.style.getPropertyValue("--proporcion"), "2");
  assert.equal(img.style.width, "", "vuelve a medir el alto de la pantalla");
  assert.match(h.parentElement.className, /overflow-auto/);
  assert.equal(h.parentElement.style.touchAction, "pan-x pan-y pinch-zoom", "con un dedo no se desliza");
  assert.match(await leerCss("styles/sunmi.css"), /\.sunmi-foto-hoja\[data-al-ancho\] \{\s*width: 100%;/);
  await desmontar();
  // Derecha sigue como estaba.
  await visor(390, { giroElegido: 0 });
  assert.ok(!document.querySelector(".sunmi-foto-hoja"));
});

test("la ruta de la foto manda solo el giro elegido, y nadie más lee el EXIF para el visor", async () => {
  const ruta = (await leerCss("app/api/compras-proveedor/comprobantes/foto/[id]/route.js")).replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  assert.match(ruta, /giroElegido/);
  assert.doesNotMatch(ruta, /giroExif|orientacionExif/);
});

test("en la computadora la foto se abre con la hoja entera; un clic la agranda y otro la vuelve", async () => {
  await visor(1366, { giroElegido: 0 });
  assert.ok(document.body.textContent.includes("Hacé clic para agrandar") && !document.body.textContent.includes("dos dedos"));
  const caja = () => document.querySelector(".sunmi-foto");
  const medir = async (w, h) => {
    const img = document.querySelector(".sunmi-foto img");
    for (const [k, v] of [["naturalWidth", w], ["naturalHeight", h]]) Object.defineProperty(img, k, { value: v, configurable: true });
    await act(async () => img.dispatchEvent(new window.Event("load", { bubbles: false })));
  };
  await medir(1000, 2000);
  const hojaDeFoto = () => document.querySelector(".sunmi-foto-hoja");
  assert.equal(hojaDeFoto().style.getPropertyValue("--proporcion"), "0.5");
  assert.ok(!caja().hasAttribute("data-agrandada"));
  await tocar(hojaDeFoto());
  assert.ok(caja().hasAttribute("data-agrandada"));
  assert.ok(document.body.textContent.includes("Hacé clic para ver la hoja entera") && !document.body.textContent.includes("para agrandar"));
  await tocar(hojaDeFoto());
  assert.ok(!caja().hasAttribute("data-agrandada"));
  await tocar(boton("Girar"));
  await medir(1000, 2000);
  assert.equal(hojaDeFoto().style.getPropertyValue("--proporcion"), "2", "de costado, la hoja da vuelta su proporción");
  assert.ok(hojaDeFoto().hasAttribute("data-decostado"));
  await desmontar();
  await visor(390, { giroElegido: 0 });
  assert.ok(!caja() && document.body.textContent.includes("Con dos dedos se agranda."));
});
