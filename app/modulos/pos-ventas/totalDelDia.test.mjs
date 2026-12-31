// EL TOTAL DEL DÍA ARRIBA DEL POS SE VE CON LA MISMA REGLA QUE EN EL PANEL.
//
//   node --import ./scripts/alias-loader.mjs --test app/modulos/pos-ventas/totalDelDia.test.mjs
//
// Al cajero le salía "4 ventas $15.600", con ventas de otra persona: la ruta
// pedía solo `pos.usar`. Acá está montado el POS entero, y la ruta que contesta
// el permiso es la de verdad (sin permiso corta antes de tocar la base).

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import jwt from "jsonwebtoken";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/modulos/pos-ventas", pretendToBeVisual: true });
for (const clave of ["window", "document", "HTMLElement", "Node", "Event", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "localStorage", "sessionStorage", "MutationObserver"]) {
  Object.defineProperty(globalThis, clave, { value: clave === "window" ? dom.window : dom.window[clave], configurable: true, writable: true });
}
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true, writable: true });
globalThis.matchMedia = dom.window.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
process.env.AUTH_SECRET ||= "prueba-total-del-dia-0123456789";

const React = (await import("react")).default;
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { default: Pos } = await import("@/app/modulos/pos-ventas/page.jsx");
const { UserProvider } = await import("@/app/context/UserContext.jsx");
const { OperadorProvider } = await import("@/app/context/OperadorContext.jsx");
const { SearchParamsContext, PathParamsContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime.js");
const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime.js");
const { CAJERO, DEFAULT_PERMISOS_SISTEMA, ENCARGADO } = await import("@/lib/rbac/systemRoles.js");
const { permisosEfectivos } = await import("@/lib/rbac/permisosDelOperador.js");
const { OperadorCookie, firmarTokenOperador } = await import("@/lib/operador.js");
const { GET: statsDia } = await import("@/app/api/pos-ventas/stats-dia/route.js");

// Lo que contesta `/api/me`: los permisos ya vienen con la resta del operador.
let permisos = [];
let conPin = false;
let pedidasDeStats = 0;
let demoraDeStats = null; // una promesa: la ruta todavía no contestó
const operador = { operadorId: 3, nombre: "Ana", localId: 2 };
globalThis.fetch = async (url) => {
  const { pathname } = new URL(url, "http://localhost");
  const contesta = (cuerpo, status = 200) => ({ ok: status < 400, status, json: async () => cuerpo });
  switch (pathname) {
    case "/api/me":
      return contesta({ ok: true, user: { id: 1, nombre: "Cuenta", email: "a@a", rolId: 1, permisos: permisosEfectivos(permisos, conPin), localId: 2, exigirOperador: false, operadorActivo: conPin } });
    case "/api/operador/me":
      return contesta({ ok: true, operador: conPin ? operador : null });
    case "/api/contexto-activo/get":
      return contesta({ ok: true, localId: 2, nombre: "Local 1", esDeposito: false, grupoId: 1 });
    case "/api/pos-ventas/turnos/actual":
      return contesta({ ok: true, turno: { id: 7, localId: 2, apertura: new Date().toISOString(), montoInicial: 0 } });
    case "/api/pos-ventas/stats-dia":
      pedidasDeStats += 1;
      await demoraDeStats;
      return contesta({ ok: true, stats: { ventas: 4, total: 15600, items: 9 } });
    default:
      return contesta({ ok: true, items: [], ventas: [], productos: [] });
  }
};

let raiz = null;
const asentar = () => act(async () => { await new Promise((r) => setTimeout(r, 60)); });
async function montar() {
  pedidasDeStats = 0;
  const main = document.body.appendChild(document.createElement("main"));
  raiz = createRoot(main);
  const router = { push() {}, replace() {}, back() {}, prefetch() {}, refresh() {} };
  await act(async () => {
    raiz.render(
      React.createElement(AppRouterContext.Provider, { value: router },
        React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams() },
          React.createElement(PathParamsContext.Provider, { value: {} },
            React.createElement(UserProvider, null,
              React.createElement(OperadorProvider, null, React.createElement(Pos))))))
    );
  });
  for (let i = 0; i < 4; i++) await asentar();
}
afterEach(async () => {
  await act(async () => raiz?.unmount());
  raiz = null;
  document.body.replaceChildren();
  localStorage.clear();
});
const barra = () => [...document.querySelectorAll("span")].find((s) => s.textContent === "Local 1")?.parentElement;

/** La ruta de verdad con esa cuenta, y el PIN si lo hay. */
async function laRuta() {
  const sesion = jwt.sign({ id: 1, nombre: "Cuenta", email: "a@a", localId: 2, permisos }, process.env.AUTH_SECRET);
  const cookie = [`erpazul_sesion=${sesion}`, conPin ? `${OperadorCookie.nombre}=${firmarTokenOperador(operador)}` : null].filter(Boolean).join("; ");
  const req = new Request("http://localhost/api/pos-ventas/stats-dia?localId=2", { headers: { cookie } });
  Object.defineProperty(req, "nextUrl", { value: new URL(req.url) });
  const r = await statsDia(req);
  return { status: r.status, cuerpo: await r.json() };
}

const DEL_ENCARGADO = [...DEFAULT_PERMISOS_SISTEMA[ENCARGADO]];
for (const [quien, suyos, pin] of [
  ["un cajero sin PIN", [...DEFAULT_PERMISOS_SISTEMA[CAJERO]], false],
  ["un cajero con PIN", [...DEFAULT_PERMISOS_SISTEMA[CAJERO]], true],
  ["la cuenta del encargado con un PIN activo", DEL_ENCARGADO, true],
  ["el administrador con un PIN activo", ["*"], true],
]) {
  test(`${quien} no ve cuánto vendió el local, ni queda el hueco, y la ruta no lo dice`, async () => {
    [permisos, conPin] = [suyos, pin];
    await montar();
    assert.ok(barra(), `el POS no se montó: ${document.body.textContent.slice(0, 200)}`);
    assert.ok(!/15\.600|\d+ ventas/.test(document.body.textContent), "se ve el total del día");
    assert.equal(barra().querySelector(".border-l"), null, "queda el hueco en la barra");
    assert.equal(pedidasDeStats, 0);
    const r = await laRuta();
    assert.equal(r.status, 403);
    assert.deepEqual(Object.keys(r.cuerpo).sort(), ["error", "ok"]);
  });
}

for (const [quien, suyos] of [["el encargado", DEL_ENCARGADO], ["el administrador", ["*"]]]) {
  test(`${quien} sin PIN lo sigue viendo, en la barra y en el celular`, async () => {
    [permisos, conPin] = [suyos, false];
    await montar();
    assert.ok(barra(), `el POS no se montó: ${document.body.textContent.slice(0, 200)}`);
    assert.match(barra().querySelector(".border-l").textContent, /4 ventas\$15\.600/);
    assert.equal(document.body.textContent.match(/15\.600/g).length, 2);
  });
}

test("hasta que la ruta contesta no se muestra ninguna cifra: ni «0 ventas $0»", async () => {
  [permisos, conPin] = [["*"], false];
  let contestar;
  demoraDeStats = new Promise((r) => { contestar = r; });
  await montar();
  assert.ok(barra(), "el POS no se montó");
  assert.ok(pedidasDeStats > 0, "la ruta no se pidió: la prueba no prueba nada");
  assert.doesNotMatch(document.body.textContent, /\d ventas/);
  contestar();
  await asentar();
  assert.match(document.body.textContent, /4 ventas\$15\.600/);
  demoraDeStats = null;
});

// ── LOS BOTONES DE ARRIBA ENTRAN EN EL CELULAR (2026-12-31) ───────────────
//
// En un solo renglón que no se achica corrían toda la página de costado, y
// «Cerrar Turno» y «Salir» quedaban afuera.
test("en una pantalla chica los botones de arriba pasan abajo; en la computadora, un renglón", async () => {
  [permisos, conPin] = [["*"], false];
  await montar();
  const botones = document.querySelector("[data-botones-del-pos]");
  for (const t of ["Cerrar Turno", "Salir"]) assert.match(botones.textContent, new RegExp(t));
  for (const fila of [botones, botones.parentElement]) {
    const c = fila.className.split(/\s+/);
    assert.ok(c.includes("flex-wrap") && c.includes("lg:flex-nowrap"), fila.className);
  }
  const suyas = botones.className.split(/\s+/);
  assert.ok(suyas.includes("lg:shrink-0") && !suyas.includes("shrink-0"), "no se achica: vuelve a ser más ancha que la pantalla");
});
