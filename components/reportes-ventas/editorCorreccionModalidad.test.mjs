// "CORREGIR VENTA" EN UN LOCAL CON MODALIDADES (2026-12-03).
//
// Desde que `corregir` resuelve los pagos como la caja (`resolverTenders`), una
// forma de pago con modalidades en el local exige elegir modalidad. La pantalla
// no dejaba elegirla, así que corregir una venta en ese local quedaba trabado
// (409). La regla decidida:
//
//   · misma forma de pago que la venta original → la modalidad original, sin
//     preguntar;
//   · otra forma CON modalidades → el selector de la caja (`SelectorModalidad`,
//     la misma pieza) y no se puede revisar ni guardar hasta elegir;
//   · otra forma SIN modalidades → como siempre.
//
// Monta el editor REAL en jsdom con lo que contestó `/editar` de verdad
// (`editorCorreccionModalidad.fixture.json`, escrito por
// `erpazul-fixtures-dev/corregir-modalidades.mjs` contra Postgres local): un
// local cuyo Mercado Pago tiene "Débito MP" (sin recargo) y "Crédito 3 cuotas"
// (15 %), una venta cobrada con "Crédito 3 cuotas" ($ 14.100 + 15 % = 16.215) y
// otra en efectivo ($ 7.700).
//
//   node --import ./scripts/alias-loader.mjs --test components/reportes-ventas/editorCorreccionModalidad.test.mjs

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/modulos/reportes-ventas", pretendToBeVisual: true });
for (const clave of ["window", "document", "HTMLElement", "HTMLInputElement", "Node", "Event", "MouseEvent", "KeyboardEvent", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "localStorage", "sessionStorage", "MutationObserver"]) {
  Object.defineProperty(globalThis, clave, { value: clave === "window" ? dom.window : dom.window[clave], configurable: true, writable: true });
}
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true, writable: true });
dom.window.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} });
globalThis.matchMedia = dom.window.matchMedia;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const React = (await import("react")).default;
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { default: Editor } = await import("@/components/reportes-ventas/EditorVentaCorreccion.jsx");

const FIXTURE = JSON.parse(readFileSync(new URL("./editorCorreccionModalidad.fixture.json", import.meta.url), "utf8"));
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const asentar = async (veces = 20) => { for (let i = 0; i < veces; i++) await act(async () => { await esperar(10); }); };
const pesos = (n) => `$ ${Number(n).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

let raiz = null;
let contenedor = null;
afterEach(async () => {
  if (raiz) await act(async () => raiz.unmount());
  raiz = null;
  contenedor?.remove();
});

// Lo que la pantalla le manda a `/revisar` (el mismo `pagos` que después va a
// `/corregir`): es lo que el servidor resuelve y guarda.
let cuerpoRevisar = null;

async function montar(caso) {
  const respuesta = FIXTURE[caso];
  cuerpoRevisar = null;
  globalThis.fetch = async (url, init) => {
    const u = new URL(url, "http://localhost");
    if (u.pathname === `/api/pos-ventas/venta/${respuesta.venta.id}/editar`) return { ok: true, status: 200, json: async () => respuesta };
    if (u.pathname === `/api/pos-ventas/venta/${respuesta.venta.id}/revisar`) {
      cuerpoRevisar = JSON.parse(init.body);
      return { ok: true, status: 200, json: async () => ({ ok: false, error: "fin de la prueba" }) };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, items: [] }) };
  };
  contenedor = document.createElement("div");
  document.body.appendChild(contenedor);
  raiz = createRoot(contenedor);
  await act(async () => raiz.render(React.createElement(Editor, { ventaId: respuesta.venta.id, onVolver() {}, onCorregido() {} })));
  await asentar();
  return respuesta;
}

function valorDe(rotulo) {
  const span = [...contenedor.querySelectorAll("span")].find((s) => s.textContent.trim() === rotulo);
  return span?.nextElementSibling?.textContent.trim() ?? null;
}
const filaDelPago = () => contenedor.querySelector("[data-pago-correccion]");
const botonRevisar = () => [...contenedor.querySelectorAll("button")].find((b) => b.textContent.trim() === "Revisar cambios");
const textoDe = (el) => el?.textContent.replace(/\s+/g, " ").trim() ?? "";

async function clic(el) {
  await act(async () => { el.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
  await asentar(5);
}

/** Toca "Revisar cambios" y devuelve los pagos que la pantalla mandó. */
async function pagosMandados() {
  await clic(botonRevisar());
  assert.equal(cuerpoRevisar != null, true, "no se mandó nada a /revisar");
  return cuerpoRevisar.pagos;
}
const medioDe = (caso, tipo) => FIXTURE[caso].venta.medios.find((m) => m.tipoContable === tipo);

/** Elige una forma de pago en el selector de la fila del pago. */
async function elegirForma(texto) {
  await clic(filaDelPago().querySelector("button"));
  const opcion = [...document.querySelectorAll("div")].find((d) => d.textContent.trim() === texto && /sunmi-select-item/.test(d.className));
  assert.equal(opcion != null, true, `no aparece la forma "${texto}" en el selector`);
  await clic(opcion);
}

test("los medios de la caja vienen en /editar con las modalidades del local (el fixture es el real)", () => {
  const mp = FIXTURE.misma_forma.venta.medios.find((m) => m.tipoContable === "MERCADOPAGO");
  assert.deepEqual(mp.modalidades.map((m) => [m.nombre, m.tipoContable, Number(m.recargoPct)]), [["Débito MP", "DEBITO", 0], ["Crédito 3 cuotas", "CREDITO", 15]]);
  const [pago] = FIXTURE.misma_forma.venta.pagos;
  assert.equal(pago.medioCobroLocalId === mp.id, true);
  assert.equal(pago.modalidadId === mp.modalidades[1].id, true);
});

test("misma forma de pago: se queda con la modalidad original, sin preguntar, y el total lleva su recargo", async () => {
  await montar("misma_forma");
  assert.equal(contenedor.querySelector("[data-elegir-modalidad]") == null, true, "no debe pedir modalidad");
  assert.equal(textoDe(contenedor.querySelector("[data-modalidad-elegida]")).includes("Mercado Pago: Crédito 3 cuotas"), true, textoDe(contenedor.querySelector("[data-modalidad-elegida]")));
  assert.equal(valorDe("Total corregido") === pesos(16215), true, `total corregido: ${valorDe("Total corregido")}`);
  assert.equal(botonRevisar()?.disabled === false, true);
  const [original] = FIXTURE.misma_forma.venta.pagos;
  assert.deepEqual(await pagosMandados(), [{ medio: "CREDITO", medioCobroLocalId: original.medioCobroLocalId, modalidadId: original.modalidadId, monto: 16215 }]);
});

test("pasar a Mercado Pago: aparece el selector de la caja y no se puede revisar hasta elegir; elegida, el total es el de esa modalidad", async () => {
  await montar("a_modalidades");
  assert.equal(valorDe("Total corregido") === pesos(7700), true);
  await elegirForma("Mercado Pago");
  const selector = contenedor.querySelector("[data-elegir-modalidad]");
  assert.equal(selector != null, true, "debe pedir modalidad");
  const opciones = [...selector.querySelectorAll("button")];
  assert.deepEqual(opciones.map((b) => textoDe(b.querySelector("span span"))), ["Débito MP", "Crédito 3 cuotas"]);
  // El importe de cada opción es el total de la venta corregida con ella.
  assert.equal(textoDe(opciones[1]).includes("8.855,00"), true, textoDe(opciones[1]));
  assert.equal(botonRevisar()?.disabled === true, true, "sin modalidad no se revisa");

  await clic(opciones[1]);
  assert.equal(contenedor.querySelector("[data-elegir-modalidad]") == null, true);
  assert.equal(textoDe(contenedor.querySelector("[data-modalidad-elegida]")).includes("Crédito 3 cuotas"), true);
  assert.equal(valorDe("Total corregido") === pesos(8855), true, `total corregido: ${valorDe("Total corregido")}`);
  assert.equal(botonRevisar()?.disabled === false, true);
  const mp = medioDe("a_modalidades", "MERCADOPAGO");
  assert.deepEqual(await pagosMandados(), [{ medio: "CREDITO", medioCobroLocalId: mp.id, modalidadId: mp.modalidades[1].id, monto: 8855 }]);
});

test("pasar a una forma sin modalidades: no pregunta nada y el recargo de la modalidad se va", async () => {
  await montar("misma_forma");
  await elegirForma("Efectivo");
  assert.equal(contenedor.querySelector("[data-elegir-modalidad]") == null, true);
  assert.equal(contenedor.querySelector("[data-modalidad-elegida]") == null, true);
  assert.equal(valorDe("Total corregido") === pesos(14100), true, `total corregido: ${valorDe("Total corregido")}`);
  assert.equal(botonRevisar()?.disabled === false, true);
  const efectivo = medioDe("misma_forma", "EFECTIVO");
  assert.deepEqual(await pagosMandados(), [{ medio: "EFECTIVO", medioCobroLocalId: efectivo.id, modalidadId: null, monto: 14100 }]);
});
