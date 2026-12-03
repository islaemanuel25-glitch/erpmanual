// "VER VENTA" EN EL CELULAR, MONTADA COMO LA VE LA PERSONA (2026-12-03).
//
//   node --import ./scripts/alias-loader.mjs --test components/reportes-ventas/verVentaCelular.test.mjs
//
// Se monta la PÁGINA de verdad (`app/modulos/reportes-ventas/[ventaId]`) en un
// DOM (jsdom), adentro del proveedor del shell, y `fetch` contesta con las
// respuestas REALES de `GET /api/reportes-ventas/detalle/[id]`
// (`verVentaReal.fixture.json`). Las escribió ../erpazul-fixtures-dev/
// reportes-ver-venta.mjs sobre una base local sembrada POR LA CAJA: una venta
// en efectivo, una con crédito y recargo, una con descuento, una corregida,
// una anulada y una con crédito corregida por la vía simple. Ninguna se armó a
// mano.
//
// Lo que afirma, cada cosa con su contraprueba hecha al escribirlo:
//   · el volver va en el slot del shell y vuelve por el mismo camino de antes;
//     en el contenido ya no hay "Volver a ventas"; en la computadora nada de
//     eso cambia;
//   · la fecha aparece UNA vez;
//   · Anular va al final de todo, y no aparece donde hoy no aparece;
//   · descuento y recargo, solo si hubo;
//   · la cuenta cierra, renglón por renglón, con lo que está escrito;
//   · la cinta de anulada sigue.

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

let ancho = 360;
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/modulos/reportes-ventas/1", pretendToBeVisual: true });
for (const clave of ["window", "document", "HTMLElement", "HTMLInputElement", "Node", "Event", "MouseEvent", "KeyboardEvent", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "localStorage", "sessionStorage", "MutationObserver"]) {
  Object.defineProperty(globalThis, clave, { value: clave === "window" ? dom.window : dom.window[clave], configurable: true, writable: true });
}
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true, writable: true });
dom.window.matchMedia = (q) => {
  const px = /min-width:\s*(\d+)px/.exec(String(q));
  return { matches: px ? ancho >= Number(px[1]) : false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} };
};
globalThis.matchMedia = dom.window.matchMedia;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const React = (await import("react")).default;
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { default: Pagina } = await import("@/app/modulos/reportes-ventas/[ventaId]/page.jsx");
const { AccionDePaginaProvider, useAccionDelShell, useTituloDelShell } = await import("@/app/context/AccionDePaginaContext.jsx");
const { SearchParamsContext, PathParamsContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime.js");
const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime.js");
const { buildVolverUrl } = await import("@/lib/reportes-ventas/returnParams");
const { fechaCortaAR, fechaHoraAR } = await import("@/lib/fechas/formatearFechaHora");

const real = JSON.parse(readFileSync("components/reportes-ventas/verVentaReal.fixture.json", "utf8"));
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
// El contexto de vuelta con que se llega desde el listado: la pestaña, la
// página y la venta marcada.
const PARAMS = "tab=venta&page=2&fechaDesde=2026-12-01&fechaHasta=2026-12-03";

let raiz = null;
afterEach(async () => {
  if (raiz) await act(async () => raiz.unmount());
  raiz = null;
  ancho = 360;
});

/** Monta la página con la respuesta de un caso. Devuelve el DOM, el shell y el router. */
async function montar(caso, { anchoPx = 360 } = {}) {
  ancho = anchoPx;
  const cuerpo = real[caso];
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => cuerpo });
  document.body.innerHTML = "<div id='shell'></div><main></main>";
  const shell = { accion: null, titulo: null };
  function Shell() {
    shell.accion = useAccionDelShell();
    shell.titulo = useTituloDelShell();
    return null;
  }
  const empujados = [];
  const router = { push: (u) => empujados.push(u), replace() {}, back: () => empujados.push("<back>"), prefetch() {}, refresh() {} };
  raiz = createRoot(document.querySelector("main"));
  await act(async () => {
    raiz.render(
      React.createElement(AppRouterContext.Provider, { value: router },
        React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams(PARAMS) },
          React.createElement(PathParamsContext.Provider, { value: { ventaId: String(cuerpo.venta.id) } },
            React.createElement(AccionDePaginaProvider, null,
              React.createElement(Shell),
              React.createElement(Pagina))))),
    );
  });
  for (let i = 0; i < 10; i++) await act(async () => { await esperar(5); });
  return { main: document.querySelector("main"), shell, empujados, router, venta: cuerpo.venta };
}

const texto = (el) => (el ? el.textContent.replace(/\s+/g, " ").trim() : "");
const renglon = (main, clave) => main.querySelector(`[data-renglon="${clave}"]`);
// Si existe, en booleano. Comparar un nodo de jsdom con `assert.equal` hace que
// un rojo intente escribir el nodo entero en el mensaje, y eso se queda sin
// memoria antes de decir qué falló (pasó con la contraprueba).
const hay = (main, selector) => main.querySelector(selector) !== null;
/** "$ 7.260,00" → 7260. "sin comisión" → 0. */
function importe(el) {
  const m = /\$\s*([\d.]+,\d{2})/.exec(texto(el));
  return m ? Number(m[1].replace(/\./g, "").replace(",", ".")) : 0;
}
const c2 = (v) => Math.round(v * 100) / 100;

// ── El volver ────────────────────────────────────────────────────────────

test("celular: el volver va en el slot del shell y el título es «Venta #N»", async () => {
  const { main, shell, empujados, router, venta } = await montar("efectivo");
  assert.ok(main.querySelector("[data-venta-celular]"), "se dibuja el detalle del celular");
  assert.equal(shell.titulo, `Venta #${venta.numero}`);
  assert.ok(shell.accion, "hay acción en el slot");

  // El nodo del slot, dibujado como lo dibuja el shell —adentro del mismo
  // router—, y tocado.
  const enShell = createRoot(document.getElementById("shell"));
  await act(async () => enShell.render(React.createElement(AppRouterContext.Provider, { value: router }, shell.accion)));
  const boton = document.querySelector("#shell button");
  assert.match(texto(boton), /Volver/);
  await act(async () => boton.click());
  assert.deepEqual(empujados, [buildVolverUrl(new URLSearchParams(PARAMS))], "vuelve al listado con su contexto, como antes");
  await act(async () => enShell.unmount());
});

test("celular: «Volver a ventas» ya no está en el contenido", async () => {
  const { main } = await montar("credito");
  assert.doesNotMatch(main.textContent, /Volver a ventas/);
});

test("computadora: sin acción ni título en el shell, y el botón de siempre", async () => {
  const { main, shell } = await montar("efectivo", { anchoPx: 1366 });
  assert.equal(shell.accion === null, true, "sin acción en el slot");
  assert.equal(shell.titulo, null);
  assert.equal(hay(main, "[data-venta-celular]"), false);
  assert.match(main.textContent, /← Volver a ventas/);
});

// ── La fecha, una vez ────────────────────────────────────────────────────

test("celular: la fecha aparece una sola vez, en la cabecera", async () => {
  const { main, venta } = await montar("descuento");
  const dia = fechaCortaAR(venta.fecha);
  const veces = main.textContent.split(dia).length - 1;
  assert.equal(veces, 1, `«${dia}» aparece ${veces} veces`);
  assert.match(texto(main.querySelector("[data-cabecera] [data-fecha]")), new RegExp(dia));
  // Ni el renglón de «Fecha y hora» de la información general ni la fecha larga.
  assert.doesNotMatch(main.textContent, /Fecha y hora/);
  assert.equal(main.textContent.includes(fechaHoraAR(venta.fecha)), false);
});

// ── Anular, al final ─────────────────────────────────────────────────────

test("celular: Anular venta va al final de toda la pantalla, solo y en rojo", async () => {
  const { main } = await montar("credito");
  const bloques = [...main.querySelector("[data-venta-celular]").children];
  const ultimo = bloques.at(-1);
  assert.ok(ultimo.hasAttribute("data-anular"), "el último bloque es el de anular");
  const botones = [...main.querySelectorAll("button")].filter((b) => /Anular venta/.test(b.textContent));
  assert.equal(botones.length, 1, "un solo botón de anular");
  assert.ok(ultimo.contains(botones[0]));
  assert.match(botones[0].className, /w-full/);
  // Después de los totales.
  const totales = main.querySelector("[data-seccion=totales]");
  assert.ok(totales.compareDocumentPosition(botones[0]) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
});

test("celular: una venta ya anulada no ofrece anular, igual que hoy", async () => {
  const { main } = await montar("anulada");
  assert.equal(hay(main, "[data-anular]"), false);
  assert.doesNotMatch(main.textContent, /Anular venta/);
});

test("celular: las acciones van sin emojis", async () => {
  const { main } = await montar("efectivo");
  const textos = [...main.querySelectorAll("[data-acciones] button, [data-anular] button")].map((b) => b.textContent);
  assert.deepEqual(textos, ["Reimprimir", "PDF", "Compartir", "Historial", "Corrección simple", "Corregir venta", "Anular venta"]);
});

// ── El texto de los botones, centrado (2026-12-03, visto en producción) ──
//
// `SunmiButton` no fija el justificado a propósito —`styles/sunmi.css`: el
// default de flex es `flex-start` y así no se movió ningún botón que ya
// alineaba a la izquierda—, así que en un ancho repartido el texto quedaba a
// la izquierda. Lo pide la pantalla, como `SunmiBotonAncho`.

test("celular: todos los botones de acciones centran su texto", async () => {
  const { main } = await montar("efectivo");
  const botones = [...main.querySelectorAll("[data-acciones] button, [data-anular] button")];
  assert.equal(botones.length, 7);
  for (const b of botones) {
    const clases = b.className.split(/\s+/);
    assert.ok(clases.includes("justify-center"), `«${b.textContent}» no centra`);
    assert.ok(!clases.some((c) => /^justify-(start|end|between)$/.test(c)), `«${b.textContent}» pide otro justificado`);
  }
});

test("celular: Reimprimir, PDF, Compartir e Historial van de a dos por fila", async () => {
  // En cuatro columnas, a 360 px "Reimprimir" no entraba con margen.
  const { main } = await montar("efectivo");
  const fila = [...main.querySelectorAll("[data-acciones] button")].find((b) => b.textContent === "Reimprimir").parentElement;
  assert.ok(fila.className.split(/\s+/).includes("grid-cols-2"), fila.className);
  assert.deepEqual([...fila.children].map((b) => b.textContent), ["Reimprimir", "PDF", "Compartir", "Historial"]);
});

// ── La forma de pago, entera ─────────────────────────────────────────────

test("celular: la forma de pago va entera, en su renglón debajo del cliente", async () => {
  const { FORMA_PAGO_LABEL } = await import("@/components/reportes-ventas/VentaDetalleAdmin.jsx");
  const masLarga = Object.values(FORMA_PAGO_LABEL).reduce((a, b) => (b.length > a.length ? b : a));
  // La venta corregida del fixture se cobró con Mercado Pago, el nombre más
  // largo que puede mostrar el ERP: es el caso que se cortaba.
  const { main } = await montar("corregida");
  const forma = main.querySelector("[data-cabecera] [data-forma-pago]");
  assert.equal(texto(forma), masLarga);
  // Nada entre ella y la cabecera la puede cortar con puntos suspensivos.
  const cabecera = main.querySelector("[data-cabecera]");
  for (let el = forma; el && el !== cabecera; el = el.parentElement) {
    const clases = el.className.split(/\s+/);
    assert.ok(!clases.some((c) => ["truncate", "text-ellipsis", "overflow-hidden", "whitespace-nowrap", "line-clamp-1"].includes(c)), `corta: ${el.className}`);
  }
  // Su propio renglón, debajo del cliente.
  const cliente = main.querySelector("[data-cabecera] [data-cliente]");
  assert.equal(cliente.nextElementSibling === forma, true, "no va debajo del cliente");
  assert.equal(texto(cliente).includes(masLarga), false, "va pegada al cliente");
});

// ── Descuento y recargo, solo si hubo ────────────────────────────────────

test("celular: descuento y recargo aparecen solo si hubo", async () => {
  const sinNada = await montar("efectivo");
  assert.equal(hay(sinNada.main, '[data-renglon="descuento"]'), false);
  assert.equal(hay(sinNada.main, '[data-renglon="recargo"]'), false);
  await act(async () => raiz.unmount()); raiz = null;

  const conRecargo = await montar("credito");
  assert.equal(hay(conRecargo.main, '[data-renglon="descuento"]'), false);
  assert.equal(importe(renglon(conRecargo.main, "recargo")), 660);
  await act(async () => raiz.unmount()); raiz = null;

  const conDescuento = await montar("descuento");
  assert.equal(importe(renglon(conDescuento.main, "descuento")), 500);
  assert.equal(hay(conDescuento.main, '[data-renglon="recargo"]'), false);
});

// ── La cuenta cierra ─────────────────────────────────────────────────────

for (const caso of Object.keys(real)) {
  test(`celular, ${caso}: la cuenta escrita cierra renglón por renglón`, async () => {
    const { main, venta } = await montar(caso);
    const [sub, desc, rec, total, com, neto, costo, gan] =
      ["subtotal", "descuento", "recargo", "total", "comision", "neto", "costo", "ganancia"].map((k) => importe(renglon(main, k)));
    assert.equal(c2(sub - desc + rec), total, "subtotal − descuento + recargo = total cobrado");
    assert.equal(c2(total - com), neto, "total − comisión = neto recibido");
    assert.equal(c2(neto - costo), gan, "neto − costo = ganancia");
    // El total de la cuenta es el de la cabecera y el que la venta guarda.
    assert.equal(importe(main.querySelector("[data-cabecera] [data-total]")), total);
    assert.equal(total, Number(venta.totales.total));
    // Y las ganancias de los productos suman la ganancia.
    const lineas = [...main.querySelectorAll("[data-producto]")].map((p) => {
      const m = /Ganancia \$\s*(-?[\d.]+,\d{2})/.exec(texto(p));
      return m ? Number(m[1].replace(/\./g, "").replace(",", ".")) : NaN;
    });
    assert.equal(c2(lineas.reduce((a, b) => a + b, 0)), gan, "las ganancias de los productos suman la ganancia");
    assert.doesNotMatch(main.textContent, /Ganancia bruta/);
  });
}

// ── La cinta de anulada ──────────────────────────────────────────────────

test("celular: la cinta de venta anulada sigue, antes de la cabecera", async () => {
  const { main } = await montar("anulada");
  const detalle = main.querySelector("[data-venta-celular]");
  assert.match(texto(detalle.firstElementChild), /VENTA ANULADA/);
  const cabecera = main.querySelector("[data-cabecera]");
  assert.ok(detalle.firstElementChild.compareDocumentPosition(cabecera) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
});

test("celular: la marca de corregida sigue, con su versión", async () => {
  const { main } = await montar("corregida");
  assert.match(main.textContent, /Venta corregida/);
  assert.match(main.textContent, /versión 1/);
});
