// LA CAJA SE ABRE Y SE CIERRA EN $0 SIN ESCRIBIR NINGÚN NÚMERO.
//
//   node --import ./scripts/alias-loader.mjs --test app/modulos/pos-ventas/cajaEnCero.test.mjs
//
// Las tres pantallas montadas: abrir sin cambio, recibir un cambio y cerrar. Un
// conteo en $0 apagaba el botón, y para destrabarlo se cargaba $1 que después
// aparecía como sobrante. Los datos tienen la forma de lo que contestan las
// rutas (`serializarCambio`, `serializarCierre`).

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/modulos/pos-ventas", pretendToBeVisual: true });
for (const clave of ["window", "document", "HTMLElement", "Node", "Event", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "localStorage", "MutationObserver"]) {
  Object.defineProperty(globalThis, clave, { value: clave === "window" ? dom.window : dom.window[clave], configurable: true, writable: true });
}
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true, writable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const React = (await import("react")).default;
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { default: AbrirSinCambio } = await import("@/app/modulos/pos-ventas/aperturas/sin-cambio/page.jsx");
const { default: AbrirConCambio } = await import("@/app/modulos/pos-ventas/aperturas/[cambioId]/page.jsx");
const { default: Cerrar } = await import("@/app/modulos/pos-ventas/cierres/[token]/page.jsx");
const { UserProvider } = await import("@/app/context/UserContext.jsx");
const { OperadorProvider } = await import("@/app/context/OperadorContext.jsx");
const { SearchParamsContext, PathParamsContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime.js");
const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime.js");

// ── Las rutas ───────────────────────────────────────────────────────────────

let enviados = [];
let sobre = null;
let cierre = null;
let falla = null;

const BASE = "/api/pos-ventas";
globalThis.fetch = async (url, opciones = {}) => {
  const u = new URL(url, "http://localhost");
  const contesta = (cuerpo, status = 200) => ({ ok: status < 400, status, json: async () => cuerpo });
  if (opciones.method === "POST") {
    const cuerpo = JSON.parse(opciones.body);
    enviados.push({ ruta: u.pathname.replace(BASE, ""), cuerpo });
    if (falla) return contesta({ ok: false, error: falla }, 409);
    if (u.pathname === `${BASE}/turnos/abrir-sin-cambio`) {
      return contesta({ ok: true, montoInicial: 0, motivo: cuerpo.motivo || "Abrió en $0", origenDeclarado: Boolean(cuerpo.motivo), cambiosPendientesSinTomar: 0 });
    }
    if (u.pathname === `${BASE}/turnos/abrir-con-cambio`) {
      return contesta({ ok: true, aviso: "Turno abierto", recepcion: { montoInicial: 0, diferencia: 0 } });
    }
    assert.equal(u.pathname, `${BASE}/cierres/tok/confirmar`);
    return contesta({ ok: true, repetido: false, cierre: { turnoId: 7 }, cuentas: { totalContado: 0, totalCambio: 0, retiroFinal: 0, diferencia: -cierre.efectivoRetiradoEsperado } });
  }
  switch (u.pathname) {
    case "/api/me":
      return contesta({ ok: true, user: { id: 1, nombre: "Admin", email: "a@a", rolId: 1, permisos: ["*"] } });
    case "/api/operador/me":
      return contesta({ ok: true, operador: { operadorId: 3, nombre: "Ana", localId: 2 } });
    case "/api/contexto-activo/get":
      return contesta({ ok: true, localId: 2, nombre: "Local 1", esDeposito: false, grupoId: 1 });
    case "/api/config/turnos-operativos":
      return contesta({ ok: true, legado: true, turnos: [], reconocimiento: null, bloqueo: null });
    case `${BASE}/cambios-pendientes/listar`:
      return contesta({ ok: true, items: [] });
    case `${BASE}/cambios-pendientes/5`:
      return contesta({ ok: true, cambio: sobre });
    default:
      assert.equal(u.pathname, `${BASE}/cierres/tok`);
      return contesta({ ok: true, cierre, turno: { id: 7 }, local: { nombre: "Local 1" }, movimientos: null, cambioPendiente: null });
  }
};

const sobreDe = (total, desglose) => ({
  id: 5, estado: "RESERVADO", total, desglose, turnoOrigenId: 6, operadorOrigen: "María",
  reservaVenceEn: new Date(Date.now() + 600000).toISOString(),
});
const cierreDe = (retiroEsperado) => ({
  id: 9, token: "tok", turnoId: 7, estado: "PREPARANDO", corteEn: new Date().toISOString(),
  efectivoEsperadoCorte: retiroEsperado, efectivoRetiradoEsperado: retiroEsperado, cambioSeparadoEnCorte: true,
  totalCambio: 0, desgloseCambio: {},
});

// ── La pantalla ─────────────────────────────────────────────────────────────

let raiz = null;
const asentar = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
async function montar(Pagina, params = {}) {
  enviados = [];
  falla = null;
  const main = document.body.appendChild(document.createElement("main"));
  raiz = createRoot(main);
  const router = { push() {}, replace() {}, back() {}, prefetch() {}, refresh() {} };
  await act(async () => {
    raiz.render(
      React.createElement(AppRouterContext.Provider, { value: router },
        React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams() },
          React.createElement(PathParamsContext.Provider, { value: params },
            React.createElement(UserProvider, null,
              React.createElement(OperadorProvider, null, React.createElement(Pagina))))))
    );
  });
  await asentar();
  await asentar();
}
afterEach(async () => {
  await act(async () => raiz.unmount());
  document.body.replaceChildren();
  localStorage.clear();
});

// Con una hoja abierta se busca ahí: la cabecera también tiene un "Volver".
const boton = (texto) =>
  [...(document.querySelector("[data-sunmi-modal]") ?? document).querySelectorAll("button")].find((b) => b.textContent.trim() === texto);
const tocar = async (texto) => {
  const b = boton(texto);
  assert.ok(b, `no está el botón «${texto}»`);
  assert.equal(b.disabled, false, `«${texto}» está apagado`);
  await act(async () => { b.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
  await asentar();
};
const escribir = async (id, valor) => {
  const campo = document.getElementById(id);
  assert.ok(campo, `no está el campo ${id}`);
  const poner = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set;
  await act(async () => {
    poner.call(campo, valor);
    campo.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
};
const hoja = () => document.querySelector("[data-sunmi-modal]")?.textContent ?? null;
const pantalla = () => document.body.textContent.replace(/\u00a0/g, " ");
/** Los valores que muestra la pantalla al lado de un rótulo, en las cifras y en el resumen. */
const valoresDe = (rotulo) =>
  [...document.querySelectorAll("div, span")]
    .filter((n) => n.children.length === 0 && n.textContent.trim() === rotulo && n.nextElementSibling)
    .map((n) => n.nextElementSibling.textContent.replace(/\u00a0/g, " ").trim());
const todos = (rotulo, valor) => {
  const v = valoresDe(rotulo);
  assert.ok(v.length >= 2, `«${rotulo}» no está en las dos partes: ${v}`);
  assert.deepEqual([...new Set(v)], [valor], `«${rotulo}»`);
};

// ── Abrir sin cambio ────────────────────────────────────────────────────────

const ABRIR = "Abrir caja con este conteo";

test("abrir sin escribir nada: pregunta; Volver no manda nada; confirmar abre", async () => {
  await montar(AbrirSinCambio);
  await tocar(ABRIR);
  assert.match(hoja(), /Abrir la caja en \$0/);
  assert.match(hoja(), /No cargaste billetes: la caja abre con \$0,00\./);
  await tocar("Volver");
  assert.equal(hoja(), null);
  assert.deepEqual(enviados, []);

  await tocar(ABRIR);
  await tocar("Abrir en $0");
  assert.equal(enviados.length, 1);
  assert.equal(enviados[0].ruta, "/turnos/abrir-sin-cambio");
  assert.deepEqual(enviados[0].cuerpo.desgloseContado, {});
  assert.match(pantalla(), /Caja abierta/);
  assert.doesNotMatch(pantalla(), /El origen quedó registrado/);
});

test("abrir en $0 con el origen escrito lo manda y lo dice", async () => {
  await montar(AbrirSinCambio);
  await escribir("apertura-1000", "0");
  await escribir("motivo-sin-cambio", "local nuevo");
  await tocar(ABRIR);
  await tocar("Abrir en $0");
  assert.equal(enviados[0].cuerpo.motivo, "local nuevo");
  assert.match(pantalla(), /El origen quedó registrado/);
});

test("si el servidor rechaza la apertura, la hoja se cierra y se lee el error", async () => {
  await montar(AbrirSinCambio);
  falla = "Ya tenés un turno abierto en este local.";
  await tocar(ABRIR);
  await tocar("Abrir en $0");
  assert.equal(hoja(), null);
  assert.match(pantalla(), /Ya tenés un turno abierto en este local\./);
});

test("con plata pide el origen y no pregunta nada nuevo", async () => {
  await montar(AbrirSinCambio);
  await escribir("apertura-1000", "2");
  assert.equal(boton(ABRIR).disabled, true, "con plata y sin origen se podía abrir");
  await escribir("motivo-sin-cambio", "del depósito");
  await tocar(ABRIR);
  assert.equal(hoja(), null);
  assert.equal(enviados.length, 1);
});

// ── Recibir un cambio ───────────────────────────────────────────────────────

test("recibir un cambio de $0 se confirma sin escribir nada", async () => {
  sobre = sobreDe(0, {});
  await montar(AbrirConCambio, { cambioId: "5" });
  todos("Total recibido", "$ 0,00");
  todos("Diferencia", "$ 0,00");
  await tocar("Confirmar cambio e iniciar turno");
  assert.equal(enviados[0].ruta, "/turnos/abrir-con-cambio");
  assert.deepEqual(enviados[0].cuerpo.desgloseRecibido, {});
  assert.match(pantalla(), /Caja abierta/);
});

test("recibir $30.000: sin tocar nada está apagado; un 0 escrito muestra la falta y pide el motivo", async () => {
  sobre = sobreDe(30000, { 10000: 3 });
  await montar(AbrirConCambio, { cambioId: "5" });
  const confirmar = () => boton("Confirmar faltante e iniciar turno");
  assert.equal(confirmar().disabled, true);
  todos("Total recibido", "—");
  todos("Diferencia", "—");
  assert.equal(document.getElementById("motivo-recepcion"), null);

  await escribir("recibido-10000", "0");
  todos("Total recibido", "$ 0,00");
  assert.match(pantalla(), /Falta \$30\.000,00/);
  assert.equal(confirmar().disabled, true, "la falta se confirmaba sin motivo");
  await escribir("motivo-recepcion", "el sobre estaba vacío");
  assert.equal(confirmar().disabled, false);

  // Borrar el 0 vuelve a "no contó".
  await escribir("recibido-10000", "");
  assert.equal(confirmar().disabled, true);
});

test("un 0 escrito sobrevive al guardar el conteo y volver", async () => {
  sobre = sobreDe(30000, { 10000: 3 });
  await montar(AbrirConCambio, { cambioId: "5" });
  await escribir("recibido-10000", "0");
  await tocar("Guardar conteo");
  await act(async () => raiz.unmount());
  document.body.replaceChildren();
  await montar(AbrirConCambio, { cambioId: "5" });
  todos("Total recibido", "$ 0,00");
});

// ── Cerrar ──────────────────────────────────────────────────────────────────

test("cerrar con retiro esperado $0: los importes están desde el principio y confirma directo", async () => {
  cierre = cierreDe(0);
  await montar(Cerrar, { token: "tok" });
  todos("Diferencia", "$ 0,00");
  assert.equal(boton("No queda nada para retirar"), undefined);
  await tocar("Confirmar cierre");
  assert.equal(hoja(), null);
  assert.equal(enviados.length, 1);
  assert.deepEqual(enviados[0].cuerpo.desgloseRetiroContado, {});
  assert.match(pantalla(), /Caja cerrada/);
});

test("un retiro esperado negativo también confirma directo, con su diferencia a la vista", async () => {
  cierre = cierreDe(-500);
  await montar(Cerrar, { token: "tok" });
  todos("Diferencia", "$ 500,00");
  await tocar("Confirmar cierre");
  assert.equal(hoja(), null);
  assert.equal(enviados.length, 1);
});

test("cerrar en $0 esperando $1: avisa la falta, Volver a contar no manda y Cerrar en $0 cierra", async () => {
  cierre = cierreDe(1);
  await montar(Cerrar, { token: "tok" });
  todos("Diferencia", "—");
  await escribir("retiro-1000", "0");
  todos("Diferencia", "$ -1,00");
  await escribir("retiro-1000", "");
  todos("Diferencia", "—");

  await tocar("Confirmar cierre");
  assert.match(hoja(), /Cerrar la caja en \$0/);
  assert.match(hoja(), /El sistema espera un retiro de \$1,00\./);
  assert.match(hoja(), /Si cerrás así, queda una falta de \$1,00\./);
  await tocar("Volver a contar");
  assert.equal(hoja(), null);
  assert.deepEqual(enviados, []);

  await tocar("Confirmar cierre");
  await tocar("Cerrar en $0");
  assert.equal(enviados.length, 1);
  assert.equal(enviados[0].ruta, "/cierres/tok/confirmar");
  assert.match(pantalla(), /Caja cerrada/);
});

test("contando algo no aparece la hoja, aunque falte plata", async () => {
  cierre = cierreDe(3000);
  await montar(Cerrar, { token: "tok" });
  await escribir("retiro-1000", "2");
  await tocar("Confirmar cierre");
  assert.equal(hoja(), null);
  assert.equal(enviados.length, 1);
});
