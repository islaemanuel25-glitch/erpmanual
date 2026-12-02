// Candado del tamaño compacto de SunmiTarjetaMetrica (2026-12-02).
//
// La forma compacta es la del resumen del celular de Reportes de ventas (Figma
// uKqV9nKnR7pfzNfi6wTWbx, 160:448 corregido). Afirma:
//   1. el importe va en UN renglón y, si no entra, baja un escalón de letra del
//      tema en vez de partirse. Los anchos del modelo son los MEDIDOS en la
//      página real a 360 px: "$ 9.999.999,99" ocupa 128 px a 17 px y 113,2 a
//      15 px, y la tarjeta deja 127,3 px;
//   2. la opción compacta la usa SOLO el resumen del celular de Reportes: la
//      computadora y Transferencias siguen con la tarjeta normal;
//   3. sin la opción, la tarjeta no carga nada de la compacta.
//
//   node --import ./scripts/alias-loader.mjs --test lib/sunmi/tarjetaMetricaCompacta.test.mjs

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

import { etiquetasDeApertura } from "../hardcodeo/contador.mjs";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/", pretendToBeVisual: true });
for (const clave of ["window", "document", "HTMLElement", "Node", "Event", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "MutationObserver"]) {
  Object.defineProperty(globalThis, clave, { value: clave === "window" ? dom.window : dom.window[clave], configurable: true, writable: true });
}
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true, writable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const React = (await import("react")).default;
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { renderToStaticMarkup } = await import("react-dom/server");
const { ShoppingCart } = await import("lucide-react");
const { default: SunmiTarjetaMetrica, ESCALONES_DEL_IMPORTE } = await import("@/components/sunmi/SunmiTarjetaMetrica.jsx");

// El ancho que ocupa cada texto según su letra, medido en la página real.
const ANCHO_MEDIDO = { "text-lg2": 128, "text-base2": 113.2, "text-base": 105.6, "text-sm3": 98.1 };
const DISPONIBLE = 127.3;
const proto = dom.window.HTMLElement.prototype;
Object.defineProperty(proto, "clientWidth", { configurable: true, get() { return this.hasAttribute("data-importe") ? Math.floor(DISPONIBLE) : 0; } });
Object.defineProperty(proto, "scrollWidth", {
  configurable: true,
  get() {
    if (!this.hasAttribute("data-importe")) return 0;
    const letra = this.className.split(/\s+/).find((c) => c in ANCHO_MEDIDO);
    // Un importe corto ("9999") entra en cualquier letra.
    return this.textContent.length < 10 ? 44 : Math.ceil(ANCHO_MEDIDO[letra]);
  },
});

let raiz = null;
async function montar(props) {
  document.body.innerHTML = "<div></div>";
  raiz = createRoot(document.body.firstChild);
  await act(async () => raiz.render(React.createElement(SunmiTarjetaMetrica, { icon: ShoppingCart, label: "Total bruto", tone: "accent", tamano: "compacto", ...props })));
  await act(async () => {});
  return document.querySelector("[data-importe]");
}
afterEach(async () => {
  if (raiz) await act(async () => raiz.unmount());
  raiz = null;
});

test("el importe más largo no entra a 17 px en 360: baja a 15 y queda en un renglón", async () => {
  const importe = await montar({ value: "$ 9.999.999,99" });
  const clases = importe.className.split(/\s+/);
  assert.ok(clases.includes("text-base2"), `tenía que bajar a 15 px y quedó en ${clases.find((c) => c in ANCHO_MEDIDO)}`);
  assert.ok(!clases.includes("text-lg2"), "quedaron dos tamaños");
  assert.ok(clases.includes("whitespace-nowrap"), "el importe se puede partir");
});

test("un importe que entra se queda en 17 px", async () => {
  const importe = await montar({ value: "9999" });
  assert.ok(importe.className.split(/\s+/).includes("text-lg2"));
});

test("los escalones son del tema, del más grande al más chico", () => {
  assert.deepEqual([...ESCALONES_DEL_IMPORTE], ["text-lg2", "text-base2", "text-base", "text-sm3"]);
});

test("la opción compacta la usa SOLO el resumen del celular de Reportes", () => {
  // Etiqueta por etiqueta, con el mismo lector que usa el contador del
  // trinquete: esas páginas usan `tamano="compacto"` en OTRAS piezas (el
  // selector de período), y eso no es la tarjeta. `--untracked`: un archivo
  // nuevo sin commitear que dibuje la tarjeta también cuenta.
  const archivos = execSync(`git grep --untracked -l "<SunmiTarjetaMetrica" -- '*.jsx' ':!components/sunmi/' || true`, { encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
  assert.ok(archivos.length >= 3, `se encontraron ${archivos.length} consumidores: la enumeración no vale`);
  const conTamano = [];
  const sinTamano = new Set();
  for (const f of archivos) {
    for (const { texto } of etiquetasDeApertura(readFileSync(f, "utf8"), "SunmiTarjetaMetrica")) {
      if (/\btamano=/.test(texto)) conTamano.push(f);
      else sinTamano.add(f);
    }
  }
  assert.deepEqual([...new Set(conTamano)], ["components/reportes-ventas/ReporteVentasCelular.jsx"], "otro consumidor usa el tamaño compacto");
  for (const consumidor of ["app/modulos/reportes-ventas/page.jsx", "app/modulos/transferencias/page.jsx"]) {
    assert.ok(sinTamano.has(consumidor), `${consumidor} dejó de dibujar su tarjeta normal`);
    assert.ok(!conTamano.includes(consumidor), `${consumidor} pasó un tamaño a su tarjeta`);
  }
});

test("sin la opción, la tarjeta no carga nada de la compacta", () => {
  const html = renderToStaticMarkup(
    React.createElement(SunmiTarjetaMetrica, { icon: ShoppingCart, label: "Ventas", value: "$ 9.999.999,99", tone: "link", explicacion: "no va", signo: "−" }),
  );
  assert.ok(!html.includes("data-importe") && !html.includes("data-rotulo"), "la tarjeta normal dibujó la compacta");
  assert.ok(!html.includes("no va") && !html.includes("−"), "la tarjeta normal dibujó la explicación o el signo");
  assert.ok(html.includes("text-[11px] sunmi-text-muted leading-tight"), "la tarjeta normal dejó de ser la de siempre");
});
