// LA FICHA DEL CLIENTE, MONTADA.
//
//   node --import ./scripts/alias-loader.mjs --test app/modulos/clientes/fichaDelCliente.test.mjs
//
// La página de verdad, con las respuestas que dan las rutas. Recargada, la
// ubicación llega después del primer dibujo: la ficha tiene que esperarla en vez
// de avisar que no hay y quedarse así.

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body><main></main></body></html>", { url: "http://localhost/modulos/clientes/7", pretendToBeVisual: true });
for (const clave of ["window", "document", "HTMLElement", "Node", "Event", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "localStorage", "MutationObserver"]) {
  Object.defineProperty(globalThis, clave, { value: clave === "window" ? dom.window : dom.window[clave], configurable: true, writable: true });
}
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true, writable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const React = (await import("react")).default;
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { default: Ficha } = await import("@/app/modulos/clientes/[id]/page.jsx");
const { UserProvider } = await import("@/app/context/UserContext.jsx");
const { PathParamsContext, SearchParamsContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime.js");
const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime.js");

const CONTEXTO = { ok: true, localId: 2, nombre: "Local 1", esDeposito: false, grupoId: 1 };
const CLIENTE = { id: 7, grupoId: 1, localId: 2, nombre: "Marta", documento: null, telefono: null, email: null, direccion: null, activo: true, limiteCredito: null, descuentoPorcentaje: null, listaPrecio: null, tags: [] };

let raiz = null;
let soltarContexto = null;
let pedidos = [];
let idas = [];
let turnos = [];
let cobrado = [];
let deLaCuenta = [];

const respuesta = (cuerpo, status = 200) => ({ ok: status < 400, status, json: async () => cuerpo });
const asentar = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const texto = () => document.querySelector("main").textContent;

/** Abre la ficha 7. La ubicación queda retenida hasta `soltarContexto(cuerpo, status)`. */
async function abrirFicha() {
  pedidos = [];
  idas = [];
  const contexto = new Promise((r) => { soltarContexto = (cuerpo, status) => r(respuesta(cuerpo, status)); });
  globalThis.fetch = async (url, opciones) => {
    const u = new URL(url, "http://localhost");
    pedidos.push(`${u.pathname}${u.search}`);
    // El usuario de una cuenta sin local fijo: la ubicación la eligió al entrar.
    if (u.pathname === "/api/me") return respuesta({ ok: true, user: { id: 1, nombre: "Admin", email: "a@a", rolId: 1, localId: null, permisos: ["*"] } });
    if (u.pathname === "/api/contexto-activo/get") return contexto;
    if (u.pathname === "/api/clientes/7") return respuesta({ ok: true, cliente: CLIENTE });
    if (u.pathname === "/api/clientes/7/cuenta-corriente") return respuesta({ ok: true, items: deLaCuenta, saldo: 1500 });
    if (u.pathname === "/api/finanzas/pagos-proveedores/turnos-operativos") return respuesta({ ok: true, turnos });
    if (u.pathname === "/api/clientes/7/cuenta-corriente/pagos") {
      cobrado.push(JSON.parse(opciones.body));
      return respuesta({ ok: true, movimiento: { id: 1 } });
    }
    throw new Error(`pedido no previsto: ${u.pathname}`);
  };
  raiz = createRoot(document.querySelector("main"));
  const router = { push: (a) => idas.push(a), replace() {}, back() {}, prefetch() {}, refresh() {} };
  await act(async () => {
    raiz.render(
      React.createElement(AppRouterContext.Provider, { value: router },
        React.createElement(PathParamsContext.Provider, { value: { id: "7" } },
          React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams() },
            React.createElement(UserProvider, null, React.createElement(Ficha))))),
    );
  });
  await asentar();
}

afterEach(() => act(async () => raiz.unmount()));

test("recargada: mientras la ubicación no llega espera, y al llegar muestra al cliente", async () => {
  await abrirFicha();
  assert.equal(texto(), "Cargando...", "avisó antes de saber la ubicación");
  assert.ok(!pedidos.some((p) => p.startsWith("/api/clientes/")), "pidió el cliente sin ubicación");

  await act(async () => soltarContexto(CONTEXTO));
  await asentar();
  assert.match(texto(), /Cliente: Marta/);
  assert.ok(!texto().includes("No hay contexto"));
  assert.ok(pedidos.includes("/api/clientes/7?localId=2"), pedidos.join(" · "));
});

test("sin ubicación elegida manda a elegirla, igual que la lista", async () => {
  await abrirFicha();
  await act(async () => soltarContexto({ ok: false, needsContexto: true }, 409));
  await asentar();
  assert.deepEqual(idas, ["/inicio"]);
  assert.ok(!texto().includes("No hay contexto"));
});

// ── REGISTRAR PAGO (2026-12-30) ────────────────────────────────────────────

const TURNO = { id: 31, apertura: "2026-12-30T11:00:00.000Z", quien: "Marta" };
const boton = (t) => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === t);
const tocar = async (nodo) => {
  await act(async () => { nodo.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
  await asentar();
};
const opcion = (t) => [...document.querySelectorAll(".sunmi-select-dropdown .cursor-pointer")].find((o) => o.textContent.trim() === t);

/** Abre "Registrar Pago" con $1.500 escritos y el medio elegido. */
async function abrirCobro({ abiertos, medio }) {
  turnos = abiertos;
  cobrado = [];
  await abrirFicha();
  await act(async () => soltarContexto(CONTEXTO));
  await asentar();
  await tocar(boton("Cuenta Corriente"));
  await tocar(boton("Registrar Pago"));
  const monto = document.querySelector('input[aria-label="Monto del pago"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(monto, "1500");
    monto.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
  assert.equal(boton("Registrar").disabled, true, "deja registrar sin decir con qué pagó");
  await tocar(boton("Seleccionar..."));
  await tocar(opcion(medio));
}

test("cobrar en efectivo: dice a dónde entra, trae elegida la única caja abierta y la manda", async () => {
  await abrirCobro({ abiertos: [TURNO], medio: "Efectivo" });
  assert.match(texto(), /Entra a: Local 1/);
  assert.ok(!texto().includes("Sale de"));
  await tocar(boton("Registrar"));
  assert.equal(cobrado.length, 1);
  const { idempotencyKey, ...resto } = cobrado[0];
  assert.deepEqual(resto, { monto: 1500, medio: "EFECTIVO", turnoId: "31", nota: null });
  assert.match(idempotencyKey, /^pago-cc-7-/);
  assert.equal(boton("Registrar"), undefined, "el formulario no se cerró");
});

test("sin caja abierta, el efectivo no se puede registrar y lo dice", async () => {
  await abrirCobro({ abiertos: [], medio: "Efectivo" });
  assert.match(texto(), /El efectivo entra a un cajón que está operando, y esta ubicación no tiene ninguno\./);
  assert.equal(boton("Registrar").disabled, true);
});

test("con otro medio no pide ni manda caja", async () => {
  await abrirCobro({ abiertos: [TURNO], medio: "Mercado Pago" });
  assert.ok(!texto().includes("Turno de caja"));
  await tocar(boton("Registrar"));
  assert.deepEqual([cobrado[0].medio, cobrado[0].turnoId], ["MERCADOPAGO", null]);
});

test("cada cobro dice con qué se pagó y si entró a la caja; los de antes, solo Pago", async () => {
  // La forma que manda GET /api/clientes/[id]/cuenta-corriente (`cobroDeFiado.mjs`, casos 1, 4 y 5).
  const item = (id, extra) => ({ id, tipo: "PAGO", direccion: "CREDITO", monto: 1500, ventaId: null, nota: null, createdAt: "2026-12-31T12:00:00.000Z", medio: null, entroALaCaja: false, ...extra });
  deLaCuenta = [
    item(4, { medio: "EFECTIVO", entroALaCaja: true }),
    item(3, { medio: "MERCADOPAGO" }),
    item(2, {}),
    item(1, { tipo: "VENTA", direccion: "DEBITO", ventaId: 9 }),
  ];
  try {
    await abrirFicha();
    await act(async () => soltarContexto(CONTEXTO));
    await asentar();
    await tocar(boton("Cuenta Corriente"));
    const tipos = [...document.querySelectorAll("tbody tr")].map((tr) => [...tr.children[1].children].map((x) => x.textContent));
    assert.deepEqual(tipos, [["Pago", "Efectivo · entró a la caja"], ["Pago", "Mercado Pago · no entró a la caja"], ["Pago"], ["Venta"]]);
  } finally {
    deLaCuenta = [];
  }
  // La lista de clientes dibuja el renglón con la misma pieza.
  assert.match(readFileSync("app/modulos/clientes/page.jsx", "utf8"), /<TipoDeMovimientoCC mov=\{m\} \/>/);
});

test("las dos pantallas cobran con el mismo formulario", () => {
  for (const f of ["app/modulos/clientes/page.jsx", "app/modulos/clientes/[id]/page.jsx"]) {
    const src = readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
    assert.match(src, /<FormularioCobroFiado\s/, f);
    assert.ok(!src.includes("cuenta-corriente/pagos"), `${f} cobra por su cuenta`);
  }
});

test("si la ubicación no se pudo leer, ahí sí avisa", async () => {
  await abrirFicha();
  await act(async () => soltarContexto({ ok: false, error: "Error interno" }, 500));
  await asentar();
  assert.match(texto(), /No hay contexto operativo activo\./);
});
