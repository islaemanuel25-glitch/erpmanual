// EL SELECTOR DE FECHA DE TESORERÍA EN LAS PANTALLAS QUE FILTRAN EN EL CLIENTE.
//
//   node --import ./scripts/alias-loader.mjs --test components/periodo/usePeriodoEnPantalla.test.mjs
//
// Recibir mercadería y Pedidos pendientes dibujan `SelectorDePeriodo` con lo que
// arma `usePeriodoEnPantalla`. Se monta de verdad y se toca como lo hace la
// persona: el defecto que esto cierra era de comportamiento —tocar "Otro"
// marcaba el chip y la lista seguía en la semana—, y leyendo el código no se ve.

import { test } from "node:test";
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
const { default: usePeriodoEnPantalla } = await import("@/components/periodo/usePeriodoEnPantalla.js");
const { default: SelectorDePeriodo } = await import("@/components/periodo/SelectorDePeriodo.jsx");
const { descripcionDelPeriodo } = await import("@/lib/transferencias/descripcionDelPeriodo");
const { hoyArgentinaISO } = await import("@/lib/fechas/rangoArgentina");

let ultimo = null;
function Pantalla() {
  const r = usePeriodoEnPantalla();
  ultimo = r;
  return React.createElement(SelectorDePeriodo, r.selector);
}

async function montar() {
  const raiz = document.createElement("div");
  document.body.appendChild(raiz);
  const root = createRoot(raiz);
  await act(async () => root.render(React.createElement(Pantalla)));
  return { raiz, desmontar: () => act(async () => root.unmount()) };
}
const botonQueDice = (raiz, t) => [...raiz.querySelectorAll("button")].find((b) => b.textContent.trim() === t);
const tocar = (b) => act(async () => b.dispatchEvent(new MouseEvent("click", { bubbles: true })));

test("arranca en la semana en curso, con el mismo título que daba el cálculo de antes", async () => {
  const { raiz, desmontar } = await montar();
  const esperado = descripcionDelPeriodo({ unidad: "SEMANA", desplazamiento: 0, hoy: hoyArgentinaISO() });
  assert.equal(ultimo.periodo.titulo, esperado.titulo);
  assert.deepEqual(ultimo.periodo.rango, esperado.rango);
  assert.ok(raiz.textContent.includes(esperado.titulo), "el navegador no muestra el título de la semana");
  await desmontar();
});

test("las flechas: atrás cambia el período, adelante no pasa del período en curso", async () => {
  const { raiz, desmontar } = await montar();
  const enCurso = ultimo.periodo.rango;
  await act(async () => ultimo.selector.onAdelante());
  assert.deepEqual(ultimo.periodo.rango, enCurso, "adelante se fue al futuro");
  await act(async () => ultimo.selector.onAtras());
  assert.notDeepEqual(ultimo.periodo.rango, enCurso, "atrás no cambió el período");
  assert.equal(ultimo.selector.datos.puedeAvanzar, true);
  await desmontar();
  void raiz;
});

test("Otro ya no miente: aparece el calendario, dice «Período elegido» y las flechas se apagan", async () => {
  const { raiz, desmontar } = await montar();
  const semana = ultimo.periodo.rango;
  const otro = botonQueDice(raiz, "Otro");
  assert.ok(otro, "falta el chip Otro");
  assert.ok(!otro.disabled, "Otro está apagado");
  const botonesAntes = raiz.querySelectorAll("button").length;
  await tocar(otro);
  // El calendario de rango del kit entra como un botón más (el que lo abre).
  assert.equal(raiz.querySelectorAll("button").length, botonesAntes + 1, "no apareció el calendario de rango");
  assert.equal(ultimo.periodo.titulo, "Período elegido");
  // Arranca en lo que se estaba mirando: la lista no queda vacía mientras se eligen fechas.
  assert.deepEqual(ultimo.periodo.rango, semana);
  assert.equal(ultimo.selector.datos.puedeAvanzar, false);
  assert.equal(ultimo.selector.datos.puedeRetroceder, false);
  assert.ok(raiz.textContent.includes("Período elegido"));

  await act(async () => ultimo.selector.onElegirRango("2026-11-01", "2026-11-10"));
  assert.deepEqual(ultimo.periodo.rango, { desde: "2026-11-01", hasta: "2026-11-10" });

  // Volver a una unidad vuelve al período en curso de esa unidad.
  await tocar(botonQueDice(raiz, "Mes"));
  const mes = descripcionDelPeriodo({ unidad: "MES", desplazamiento: 0, hoy: hoyArgentinaISO() });
  assert.deepEqual(ultimo.periodo.rango, mes.rango);
  await desmontar();
});

const sinComentarios = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

test("Historial, y Pendientes en la compu: el selector de Tesorería y no Desde / Hasta / Ver todo", () => {
  const filtros = sinComentarios(readFileSync("components/compras-proveedor/FiltrosPedidosProveedor.jsx", "utf8"));
  assert.ok(filtros.includes("<SelectorDePeriodo"), "los filtros no dibujan el selector");
  for (const viejo of ['type="date"', "Ver todo", "onFechaDesde"]) {
    assert.ok(!filtros.includes(viejo), `a los filtros les quedó ${viejo}`);
  }
  // Pendientes usa la bandeja que comparte con Recibir, y el período va adentro.
  const bandeja = sinComentarios(readFileSync("components/compras-proveedor/BandejaDePedidosEscritorio.jsx", "utf8"));
  assert.ok(bandeja.includes("<SelectorDePeriodo {...selector}"), "la bandeja no dibuja el selector");
  for (const viejo of ['type="date"', "Ver todo", "<SunmiCampoFecha"]) {
    assert.ok(!bandeja.includes(viejo), `a la bandeja le quedó ${viejo}`);
  }
  for (const [ruta, loPasa] of [
    ["app/modulos/compras-proveedor/historial/page.jsx", /<FiltrosPedidosProveedor[\s\S]*?periodo=\{selector\}/],
    ["app/modulos/compras-proveedor/pendientes/page.jsx", /<PedidosPendientesEscritorio[\s\S]*?selector=\{selector\}/],
  ]) {
    const codigo = sinComentarios(readFileSync(ruta, "utf8"));
    assert.match(codigo, loPasa, `${ruta} no le pasa el período a la compu`);
    assert.match(codigo, /fechaDesde:\s*periodo\.rango\.desde/, `${ruta} no filtra la consulta por el período`);
  }
});

// Las pantallas que tenían Desde / Hasta con el calendario del navegador y
// pasaron al selector de Tesorería. Se suman acá a medida que se pasan.
const PASADAS_DEL_CALENDARIO_VIEJO = [
  "app/modulos/compras-proveedor/ganancia/page.jsx",
  "app/modulos/notificaciones/page.jsx",
  "components/auditoria/BitacoraAuditoria.jsx",
  "app/modulos/auditoria-pos-ventas/productos/page.jsx",
  "app/modulos/auditoria-pos-ventas/balances/page.jsx",
  "app/modulos/clientes/analytics/page.jsx",
  "app/modulos/reportes-ventas/page.jsx",
  "app/modulos/transferencias/page.jsx",
];

test("reiniciar vuelve a la semana en curso desde cualquier lado", async () => {
  const { desmontar } = await montar();
  const enCurso = ultimo.periodo.rango;
  await act(async () => ultimo.fijarRango("2026-01-01", "2026-01-31"));
  await act(async () => ultimo.reiniciar());
  assert.equal(ultimo.selector.ctx.unidad, "SEMANA");
  assert.deepEqual(ultimo.periodo.rango, enCurso);
  await desmontar();
});

test("volver del detalle con un rango exacto deja el selector en «Otro» con ese rango", async () => {
  const { raiz, desmontar } = await montar();
  await act(async () => ultimo.fijarRango("2026-10-03", "2026-10-09"));
  assert.equal(ultimo.selector.ctx.unidad, "OTRO");
  assert.deepEqual(ultimo.periodo.rango, { desde: "2026-10-03", hasta: "2026-10-09" });
  assert.ok(raiz.textContent.includes("Período elegido"));
  await desmontar();
});

test("las pantallas pasadas del calendario viejo dibujan el selector y no vuelven a Desde / Hasta", () => {
  for (const ruta of PASADAS_DEL_CALENDARIO_VIEJO) {
    const codigo = sinComentarios(readFileSync(ruta, "utf8"));
    assert.ok(codigo.includes("<SelectorDePeriodo"), `${ruta} no dibuja el selector`);
    assert.ok(codigo.includes("usePeriodoEnPantalla("), `${ruta} no usa usePeriodoEnPantalla`);
    assert.ok(!codigo.includes('type="date"'), `${ruta} volvió al calendario del navegador`);
    // Desde el 2026-12-02 el kit tiene `SunmiCampoFecha`, que ES el calendario
    // del navegador con otro nombre: sin esta línea, volver a Desde / Hasta por
    // ese camino pasaría en verde.
    assert.ok(!codigo.includes("<SunmiCampoFecha"), `${ruta} volvió al calendario del navegador por SunmiCampoFecha`);
  }
});

test("las dos pantallas de Compras usan el selector de Tesorería y no arman el período a mano", () => {
  for (const ruta of ["app/modulos/compras-proveedor/recepcion/page.jsx", "app/modulos/compras-proveedor/pendientes/page.jsx"]) {
    const codigo = sinComentarios(readFileSync(ruta, "utf8"));
    assert.ok(codigo.includes("<SelectorDePeriodo"), `${ruta} no usa SelectorDePeriodo`);
    assert.ok(codigo.includes("usePeriodoEnPantalla("), `${ruta} no usa usePeriodoEnPantalla`);
    // `<SunmiNavegadorDePeriodo` es el mismo navegador, mudado al kit el
    // 2026-12-02: armarlo a mano con el nombre nuevo también es armarlo a mano.
    for (const viejo of ["<ChipsDePeriodo", "<NavegadorDePeriodo", "<SunmiNavegadorDePeriodo", "CLAVE_OTRO"]) {
      assert.ok(!codigo.includes(viejo), `${ruta} todavía arma el período a mano (${viejo})`);
    }
  }
});
