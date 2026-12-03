// LA PANTALLA DE "CORREGIR VENTA" ARMA EL TOTAL CON LA CUENTA DE LA CAJA
// (2026-12-03).
//
// La ruta `venta/[id]/corregir` exige que los pagos sumen el total con el
// descuento de la venta restado y el recargo de la forma de pago sumado. Si la
// pantalla calculara otro total, el "Saldo automático" mandaría otro importe y
// la corrección se rechazaría. Antes la pantalla sumaba las líneas y nada más:
// borraba el descuento y no veía el recargo.
//
// Monta el editor REAL en jsdom con lo que contestó `/editar` de verdad
// (`editorCorreccion.fixture.json`, escrito por
// `erpazul-fixtures-dev/corregir-importes.mjs` contra Postgres local con ventas
// hechas por la caja): una a crédito con $ 500 de descuento y 10 % de recargo
// (8.800 − 500 + 830 = 9.130) y una en efectivo sin nada (7.000).
//
//   node --import ./scripts/alias-loader.mjs --test components/reportes-ventas/editorCorreccionCuenta.test.mjs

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

const FIXTURE = JSON.parse(readFileSync(new URL("./editorCorreccion.fixture.json", import.meta.url), "utf8"));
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

async function montar(caso) {
  const respuesta = FIXTURE[caso];
  globalThis.fetch = async (url) => {
    const u = new URL(url, "http://localhost");
    if (u.pathname === `/api/pos-ventas/venta/${respuesta.venta.id}/editar`) return { ok: true, status: 200, json: async () => respuesta };
    return { ok: true, status: 200, json: async () => ({ ok: true, items: [] }) };
  };
  contenedor = document.createElement("div");
  document.body.appendChild(contenedor);
  raiz = createRoot(contenedor);
  await act(async () => raiz.render(React.createElement(Editor, { ventaId: respuesta.venta.id, onVolver() {}, onCorregido() {} })));
  await asentar();
  return respuesta;
}

/** El texto del valor que sigue al rótulo, en el resumen. */
function valorDe(rotulo) {
  const span = [...contenedor.querySelectorAll("span")].find((s) => s.textContent.trim() === rotulo);
  return span?.nextElementSibling?.textContent.trim() ?? null;
}
/** El importe del (único) pago: el campo que sigue al "$" de la fila de pagos. */
const importeDelPago = () => {
  const titulo = [...contenedor.querySelectorAll("h3")].find((h) => h.textContent.trim() === "Pagos");
  const panel = titulo?.closest("[data-sunmi-panel]");
  const signo = [...(panel?.querySelectorAll("span") ?? [])].find((s) => s.textContent.trim() === "$");
  return signo?.parentElement?.querySelector("input")?.value ?? null;
};

test("crédito con descuento y recargo: el total corregido es el de la caja y el pago lo absorbe", async () => {
  const r = await montar("desc_rec");
  assert.equal(r.venta.descuento, 500);
  assert.equal(r.venta.recargosPorMedio.CREDITO, 10);
  assert.equal(valorDe("Total corregido") === pesos(9130), true, `total corregido: ${valorDe("Total corregido")}`);
  assert.equal(valorDe("Diferencia") === pesos(0), true, `sin tocar nada no hay diferencia: ${valorDe("Diferencia")}`);
  const cuenta = contenedor.querySelector("[data-cuenta-correccion]")?.textContent.replace(/\s+/g, " ").trim() ?? "";
  assert.equal(cuenta.includes(`descuento ${pesos(500)}`), true, cuenta);
  assert.equal(cuenta.includes(`recargo 10 % ${pesos(830)}`), true, cuenta);
  const pago = importeDelPago();
  assert.equal(Number(String(pago).replace(/\./g, "").replace(",", ".")) === 9130, true, `importe del pago: ${pago}`);
});

test("efectivo sin descuento ni recargo: el total es la suma de las líneas y no hay renglón de cuenta", async () => {
  await montar("control_simple");
  assert.equal(valorDe("Total corregido") === pesos(7000), true, `total corregido: ${valorDe("Total corregido")}`);
  assert.equal(contenedor.querySelector("[data-cuenta-correccion]") == null, true);
});
