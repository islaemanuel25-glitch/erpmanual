// Candados de las tres correcciones de Reportes de ventas pedidas por Emanuel
// usándola en el celular (2026-12-02):
//
//   1. La tarjeta de filtros no repite el título "Ventas" que ya dice el shell.
//   2. No hay «Generar reporte»: el reporte se carga solo al entrar y cada vez
//      que cambia el período o la forma de pago, y una respuesta vieja que llega
//      tarde no pisa a la última.
//   3. Al volver de "Ver venta" —con el atrás del celular o con «Volver a
//      ventas»— la pantalla queda donde estaba: período (con su chip), forma de
//      pago, pestaña, página y el lugar de la lista.
//
// Monta la página REAL en jsdom. El servidor es simulado, y las respuestas tienen
// la forma que arman las rutas (`app/api/reportes-ventas/{general,listado}`):
// importes como texto con dos decimales, `estado` "cobrado" | "fiado", etc. La
// carga contra Postgres por las rutas reales se ejerció aparte, con el arnés de
// `erpazul-fixtures-dev/reportes-carga-sola.mjs`.
//
//   node --import ./scripts/alias-loader.mjs --test components/reportes-ventas/cargaSolaYVolver.test.mjs

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/modulos/reportes-ventas", pretendToBeVisual: true });
for (const clave of ["window", "document", "HTMLElement", "HTMLInputElement", "Node", "Event", "MouseEvent", "KeyboardEvent", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "localStorage", "sessionStorage", "MutationObserver"]) {
  Object.defineProperty(globalThis, clave, { value: clave === "window" ? dom.window : dom.window[clave], configurable: true, writable: true });
}
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true, writable: true });
// ANCHO DE COMPUTADORA desde el 2026-12-02. Estos candados manejan el
// desplegable de forma de pago, que desde el rediseño del celular existe solo de
// md para arriba (en el celular lo reemplazan los chips de la lista). Lo que
// afirman —carga sola, respuesta vieja, volver al mismo lugar— es el mismo
// mecanismo en los dos anchos; el volver del celular, con su chip, lo cubre
// `components/reportes-ventas/celularRediseno.test.mjs`.
dom.window.matchMedia = (q) => {
  const px = /min-width:\s*(\d+)px/.exec(String(q));
  return { matches: px ? 1366 >= Number(px[1]) : false, media: q, addEventListener() {}, removeEventListener() {} };
};
globalThis.matchMedia = dom.window.matchMedia;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const React = (await import("react")).default;
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { default: Pagina } = await import("@/app/modulos/reportes-ventas/page.jsx");
const { UserProvider } = await import("@/app/context/UserContext.jsx");
const { SearchParamsContext, PathParamsContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime.js");
const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime.js");
const { buildVolverUrl } = await import("@/lib/reportes-ventas/returnParams.js");
const { hoyArgentinaISO } = await import("@/lib/fechas/rangoArgentina.js");
const { descripcionDelPeriodo } = await import("@/lib/transferencias/descripcionDelPeriodo.js");
const { CLAVE_MEMORIA } = await import("@/lib/reportes-ventas/memoriaDelReporte.js");

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const asentar = async (veces = 30) => {
  for (let i = 0; i < veces; i++) await act(async () => { await esperar(15); });
};

const ME = { ok: true, user: { id: 1, nombre: "Admin", email: "a@a", rolId: 1, rolNombre: "ADMIN", permisos: ["*"] } };
const CONTEXTO = { ok: true, localId: 2, nombre: "Local 1", esDeposito: false, grupoId: 1 };
const venta = (id) => ({
  id, numero: 1000 + id, fecha: "2026-11-30T14:00:00.000Z", total: "1000.00", formaPago: "efectivo", estado: "cobrado",
  cliente: { id: 1, nombre: `Cliente ${id}` }, vendedor: { id: 1, nombre: "Marcela" }, local: { id: 2, nombre: "Local 1" },
  items: 1, corregida: false, version: 0, anulada: false,
});
const general = (cantidadVentas) => ({
  ok: true,
  resumen: { cantidadVentas, totalBruto: "1000.00", totalDescuentos: "0.00", totalComisiones: "0.00", totalNeto: "1000.00", totalCostos: "500.00", gananciaNeta: "500.00", estadoFinanciero: null },
  desglosePago: [],
  topProductos: [],
  // Las ventas del listado de abajo tienen cliente con nombre: hay pestaña
  // «Por cliente».
  hayClientes: true,
});

/**
 * El servidor. `responder(ruta, params)` puede devolver un objeto o una promesa
 * (para demorar una respuesta a propósito). Anota cada pedido de Reportes.
 */
let pedidos = [];
function servidor(responder = null) {
  pedidos = [];
  globalThis.fetch = async (url) => {
    const u = new URL(url, "http://localhost");
    const params = Object.fromEntries(u.searchParams);
    let cuerpo;
    if (u.pathname === "/api/me") cuerpo = ME;
    else if (u.pathname === "/api/contexto-activo/get") cuerpo = CONTEXTO;
    else {
      if (u.pathname.startsWith("/api/reportes-ventas")) pedidos.push({ ruta: u.pathname.replace("/api/reportes-ventas/", ""), ...params });
      // Una red de verdad tarda más que dos cuadros de animación. Con respuestas
      // instantáneas, la restauración vieja del scroll —que corría al montar y
      // esperaba dos cuadros— encontraba la lista ya dibujada y daba verde.
      await esperar(80);
      cuerpo = responder ? await responder(u.pathname, params) : null;
      if (!cuerpo) {
        if (u.pathname.endsWith("/general")) cuerpo = general(7);
        else if (u.pathname.endsWith("/listado")) cuerpo = { ok: true, ventas: [venta(1), venta(2), venta(3)], paginacion: { page: Number(params.page), limit: 50, total: 120, totalPaginas: 3 } };
        else cuerpo = { ok: true, orden: params.orden, clientes: [], totales: { clientes: 0, tickets: 0, total: "0.00" } };
      }
    }
    return { ok: true, status: 200, json: async () => cuerpo };
  };
}

let raiz = null;
let empujadas = [];
async function montar(busqueda = "") {
  pedidos = []; // cada montaje cuenta sus propios pedidos
  dom.reconfigure({ url: `http://localhost/modulos/reportes-ventas${busqueda}` });
  document.body.innerHTML = "<main></main>";
  const main = document.querySelector("main");
  // jsdom no tiene layout, así que el contenedor que scrollea se modela como en
  // un navegador: su alto depende de lo que hay dibujado (300 px por cada venta
  // a la vista) y el scroll se RECORTA a lo que alcanza. Con un alto fijo, el
  // scroll "llegaba" aunque la lista todavía estuviera vacía, y la contraprueba
  // de la restauración vieja —la que consumía la marca al montar— daba verde.
  let y = 0;
  // 600 px por cada "Ver venta" a la vista. Eran 300 cuando cada venta tenía dos
  // botones —la tarjeta escondida del celular y la fila de la tabla—; desde el
  // 2026-12-02 la computadora tiene uno solo por venta.
  const alto = () => 200 + 600 * [...main.querySelectorAll("button")].filter((b) => b.textContent.trim() === "Ver venta").length;
  Object.defineProperty(main, "scrollHeight", { get: alto, configurable: true });
  Object.defineProperty(main, "clientHeight", { value: 600, configurable: true });
  Object.defineProperty(main, "scrollTop", { get: () => y, set: (v) => { y = Math.max(0, Math.min(v, alto() - 600)); }, configurable: true });
  empujadas = [];
  const router = { push: (u) => empujadas.push(u), replace() {}, back() {}, prefetch() {}, refresh() {} };
  raiz = createRoot(main);
  await act(async () => {
    raiz.render(
      React.createElement(AppRouterContext.Provider, { value: router },
        React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams(busqueda) },
          React.createElement(PathParamsContext.Provider, { value: {} },
            React.createElement(UserProvider, null, React.createElement(Pagina))))),
    );
  });
  await asentar();
  return main;
}
afterEach(async () => {
  if (raiz) await act(async () => raiz.unmount());
  raiz = null;
  try { sessionStorage.clear(); } catch {}
});

const botones = () => [...document.querySelectorAll("button")];
const boton = (texto) => botones().find((b) => b.textContent.trim() === texto);
const tocar = async (el) => {
  await act(async () => el.dispatchEvent(new window.MouseEvent("click", { bubbles: true })));
  await asentar();
};
const generales = () => pedidos.filter((p) => p.ruta === "general");
const listados = () => pedidos.filter((p) => p.ruta === "listado");
const hoy = hoyArgentinaISO();
const rango = (unidad, desplazamiento = 0) => descripcionDelPeriodo({ unidad, desplazamiento, hoy }).rango;
/** El número de la tarjeta "Ventas" del resumen. */
const ventasDelResumen = () => {
  const rotulo = [...document.querySelectorAll("div")].find((d) => d.children.length === 0 && d.textContent.trim() === "Ventas");
  return rotulo?.nextElementSibling?.textContent.trim() ?? null;
};

// ── 1. EL TÍTULO NO SE REPITE ───────────────────────────────────────────────

test("1. la tarjeta de filtros no repite «Ventas» ni el subtítulo: el shell ya lo dice", async () => {
  servidor();
  await montar();
  // Se compara un booleano y no el elemento: un assert que falla contra un nodo
  // de jsdom intenta imprimir el documento entero y se queda sin memoria.
  assert.ok(!document.querySelector("h1"), "volvió un título de página adentro de la tarjeta");
  assert.ok(!document.body.textContent.includes("Análisis de ventas, comisiones y rentabilidad"), "volvió el subtítulo");
  // Lo que la tarjeta sí tiene que seguir teniendo.
  assert.ok(boton("Semana") && boton("Mes"), "se perdieron los chips de período");
  assert.ok(document.body.textContent.includes("Forma de pago"), "se perdió la forma de pago");
});

// ── 2. SE CARGA SOLO ────────────────────────────────────────────────────────

test("2a. no hay «Generar reporte» ni «Seleccioná las fechas»", async () => {
  servidor();
  await montar();
  assert.ok(!botones().some((b) => /Generar reporte|Cargando…/.test(b.textContent)), "volvió el botón");
  assert.ok(!document.body.textContent.includes("Seleccioná las fechas"), "volvió el texto de antes de generar");
});

test("2b. al entrar carga sola la semana en curso, sin tocar nada", async () => {
  servidor();
  await montar();
  const semana = rango("SEMANA");
  assert.equal(generales().length, 1, "al entrar tiene que pedir el reporte una vez, solo");
  assert.deepEqual([generales()[0].fechaDesde, generales()[0].fechaHasta], [semana.desde, semana.hasta]);
  assert.equal(generales()[0].localId, "2", "el local sale del contexto activo");
  assert.equal(listados()[0].page, "1");
  assert.equal(ventasDelResumen(), "7", "el resumen tiene que estar a la vista");
});

test("2c. cambiar a Mes, ir para atrás y elegir una forma de pago vuelve a cargar solo", async () => {
  servidor();
  await montar();
  await tocar(boton("Mes"));
  const mes = rango("MES");
  assert.deepEqual([generales().at(-1).fechaDesde, generales().at(-1).fechaHasta], [mes.desde, mes.hasta], "Mes no recargó");
  await tocar(botones().find((b) => b.getAttribute("aria-label") === "Período anterior"));
  const anterior = rango("MES", -1);
  assert.deepEqual([generales().at(-1).fechaDesde, generales().at(-1).fechaHasta], [anterior.desde, anterior.hasta], "‹ no recargó");
  // La forma de pago: el desplegable del kit.
  await tocar(document.querySelector(".sunmi-select-trigger"));
  const efectivo = [...document.querySelectorAll("*")].find((e) => e.children.length === 0 && e.textContent.trim() === "Efectivo");
  await tocar(efectivo);
  assert.equal(generales().at(-1).formaPago, "efectivo", "la forma de pago no recargó");
  assert.equal(listados().at(-1).formaPago, "efectivo");
  assert.equal(generales().length, 4, "una carga por cambio, ni más ni menos");
});

test("2d. dos períodos seguidos: se ve la respuesta del último, nunca una vieja que llega tarde", async () => {
  // La semana en curso contesta al toque (7). Mes se demora y contesta 111;
  // Día contesta enseguida 222. Mes llega DESPUÉS que Día.
  let soltarMes;
  const mesDemorado = new Promise((r) => { soltarMes = r; });
  const dia = rango("DIA");
  const mes = rango("MES");
  servidor((ruta, params) => {
    if (!ruta.endsWith("/general")) return null;
    if (params.fechaDesde === mes.desde && params.fechaHasta === mes.hasta) return mesDemorado.then(() => general(111));
    if (params.fechaDesde === dia.desde && params.fechaHasta === dia.hasta) return general(222);
    return null;
  });
  await montar();
  await act(async () => boton("Mes").dispatchEvent(new window.MouseEvent("click", { bubbles: true })));
  await act(async () => boton("Día").dispatchEvent(new window.MouseEvent("click", { bubbles: true })));
  await asentar();
  assert.equal(ventasDelResumen(), "222", "la del último pedido");
  soltarMes();
  await asentar();
  assert.equal(ventasDelResumen(), "222", "la respuesta vieja de Mes llegó tarde y pisó a la de Día");
});

// ── 3. VOLVER DE UNA VENTA ──────────────────────────────────────────────────

/** Deja la pantalla en: semana anterior, efectivo, página 2, scroll 1234. Abre la venta 2. */
async function irYAbrirUnaVenta() {
  servidor();
  const main = await montar();
  await tocar(botones().find((b) => b.getAttribute("aria-label") === "Período anterior"));
  await tocar(document.querySelector(".sunmi-select-trigger"));
  await tocar([...document.querySelectorAll("*")].find((e) => e.children.length === 0 && e.textContent.trim() === "Efectivo"));
  await tocar(boton("Siguiente"));
  main.scrollTop = 1234;
  const verVenta = botones().filter((b) => b.textContent.trim() === "Ver venta");
  await tocar(verVenta[1]);
  return { urlDelListado: window.location.search, urlDelDetalle: empujadas.at(-1) };
}

// Hasta el 2026-12-03 esto afirmaba "al volver carga una vez". Desde que
// «Ver venta» guarda lo que había (`memoriaDelReporte.js`), volver con la
// memoria vigente NO carga: la pantalla aparece con lo de antes. Se afirman
// los dos casos: con memoria, cero pedidos y el mismo lugar; sin ella (vencida
// o de otros filtros), una carga con el período, la forma de pago y la página
// de antes. El lugar de la lista vale para los dos.
function comprobarQueVolvioIgual(main, rotulo, conMemoria) {
  const semanaAnterior = rango("SEMANA", -1);
  if (conMemoria) {
    assert.equal(pedidos.length, 0, `${rotulo}: con memoria, volver no tiene que pedir nada`);
    const p = new URLSearchParams(window.location.search);
    assert.deepEqual([p.get("fechaDesde"), p.get("fechaHasta"), p.get("formaPago"), p.get("page")], [semanaAnterior.desde, semanaAnterior.hasta, "efectivo", "2"], `${rotulo}: volvió a otro período, forma de pago o página`);
  } else {
    const g = generales()[0];
    const l = listados()[0];
    assert.equal(generales().length, 1, `${rotulo}: sin memoria, al volver carga una vez`);
    assert.deepEqual([g.fechaDesde, g.fechaHasta, g.formaPago], [semanaAnterior.desde, semanaAnterior.hasta, "efectivo"], `${rotulo}: cambió el período o la forma de pago`);
    assert.equal(l.page, "2", `${rotulo}: volvió a otra página del listado`);
  }
  assert.equal(boton("Semana").getAttribute("aria-pressed"), "true", `${rotulo}: el chip tiene que seguir en Semana, no en Otro`);
  assert.equal(boton("Otro").getAttribute("aria-pressed"), "false", `${rotulo}: quedó en Otro`);
  assert.equal(main.scrollTop, 1234, `${rotulo}: perdió el lugar de la lista`);
}

// El `sessionStorage` como lo dejó «Ver venta», para volver con memoria y sin ella.
const copiarAlmacen = () => Object.fromEntries(Object.keys(sessionStorage).map((k) => [k, sessionStorage.getItem(k)]));
async function volverConYSinMemoria(busqueda, rotulo) {
  const almacen = copiarAlmacen();
  for (const conMemoria of [true, false]) {
    await act(async () => raiz.unmount());
    sessionStorage.clear();
    for (const [k, v] of Object.entries(almacen)) sessionStorage.setItem(k, v);
    if (!conMemoria) sessionStorage.removeItem(CLAVE_MEMORIA);
    const main = await montar(busqueda);
    comprobarQueVolvioIgual(main, `${rotulo}, ${conMemoria ? "con memoria" : "sin memoria"}`, conMemoria);
  }
}

test("3a. la URL del listado lleva el estado, así el atrás del celular vuelve al mismo lugar", async () => {
  const { urlDelListado } = await irYAbrirUnaVenta();
  const p = new URLSearchParams(urlDelListado);
  assert.equal(p.get("unidad"), "SEMANA");
  assert.equal(p.get("desp"), "-1");
  assert.equal(p.get("formaPago"), "efectivo");
  assert.equal(p.get("page"), "2");
  assert.equal(p.get("tab"), "venta");
  // El atrás: el navegador vuelve a esa URL y la página se monta de nuevo.
  await volverConYSinMemoria(urlDelListado, "atrás del celular");
});

test("3b. «Volver a ventas» arma desde el detalle la misma URL y llega al mismo lugar", async () => {
  const { urlDelDetalle } = await irYAbrirUnaVenta();
  assert.match(urlDelDetalle, /^\/modulos\/reportes-ventas\/2\?/, "no navegó al detalle de la venta 2");
  const volver = buildVolverUrl(new URL(urlDelDetalle, "http://localhost").searchParams);
  await volverConYSinMemoria(volver.replace("/modulos/reportes-ventas", ""), "Volver a ventas");
});

test("3c. la pestaña Por cliente también vuelve", async () => {
  servidor();
  await montar();
  await tocar(boton("Por cliente"));
  assert.equal(new URLSearchParams(window.location.search).get("tab"), "cliente");
  const url = window.location.search;
  await act(async () => raiz.unmount());
  await montar(url);
  assert.ok(boton("Por cliente").className.includes("sunmi-pill-link"), "volvió a Por venta");
});
