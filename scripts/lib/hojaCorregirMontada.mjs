// LA HOJA DE CORREGIR, MONTADA Y USADA COMO LA USA UNA PERSONA.
//
// La usan los tests de la hoja y las pruebas contra la base: ahí lo que se
// guarda es LO QUE MANDA LA HOJA, no un cuerpo escrito a mano. El 2026-12-31 el
// ayudante mandaba los kilos vacíos y la hoja los del papel, así que contar 8
// de 10 estaba en verde y en la pantalla entraban los 10.
//
// El navegador existe solo mientras la hoja está abierta: las rutas del
// servidor corren en el mismo proceso y no tienen que encontrarlo.

import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/", pretendToBeVisual: true });
const CLAVES = ["window", "document", "HTMLElement", "HTMLInputElement", "Node", "Event", "FocusEvent", "MouseEvent", "KeyboardEvent", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "navigator"];
dom.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
dom.window.HTMLElement.prototype.scrollIntoView = function () { dom.window.seMostro = this; dom.window.vecesQueSeMostro++; };

const deAntes = {};
function ponerNavegador() {
  for (const clave of CLAVES) {
    deAntes[clave] = Object.getOwnPropertyDescriptor(globalThis, clave);
    Object.defineProperty(globalThis, clave, { value: clave === "window" ? dom.window : dom.window[clave], configurable: true, writable: true });
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
}
function sacarNavegador() {
  for (const clave of CLAVES) {
    if (deAntes[clave]) Object.defineProperty(globalThis, clave, deAntes[clave]);
    else delete globalThis[clave];
  }
}

ponerNavegador();
const React = (await import("react")).default;
const { act } = React;
const { createRoot } = await import("react-dom/client");
const { default: HojaCorregirLinea } = await import("../../components/compras-proveedor/HojaCorregirLinea.jsx");
sacarNavegador();

const poner = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set;

/**
 * Abre la hoja sobre esa fila, corre `usar` y la cierra.
 *
 * @param props  las de la página (`onGuardar`, `lineaEntera`…)
 * @param usar   `(hoja) => …`, con lo que se puede hacer y mirar
 */
export async function conLaHoja(fila, props, usar) {
  ponerNavegador();
  const lugar = document.createElement("div");
  document.body.replaceChildren(lugar);
  dom.window.seMostro = null;
  dom.window.vecesQueSeMostro = 0;
  let guardando = false;
  const raiz = createRoot(lugar);
  const campo = (etiqueta) => [...document.querySelectorAll("input")].find((i) => i.getAttribute("aria-label") === etiqueta);
  const boton = (texto) => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === texto);
  const hoja = {
    texto: () => document.body.textContent.replace(/\s+/g, " "),
    entra: () => /Entra al stock\s*([\d.,]+ (?:kg|unidad(?:es)?))/.exec(document.body.textContent)?.[1] ?? null,
    valor: (etiqueta) => campo(etiqueta)?.value ?? null,
    boton,
    /** El texto entero del botón que contiene eso, para tocarlo. */
    elQueDice: (parte) => [...document.querySelectorAll("button")].find((b) => b.textContent.includes(parte))?.textContent.trim(),
    /** Hasta dónde se desplazó la hoja la última vez, y cuántas veces lo hizo. */
    seMostro: () => dom.window.seMostro,
    cuantasVecesSeMostro: () => dom.window.vecesQueSeMostro,
    async escribir(etiqueta, valor) {
      const c = campo(etiqueta);
      if (!c) throw new Error(`no hay un casillero "${etiqueta}"`);
      await act(async () => {
        poner.call(c, String(valor));
        c.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      });
    },
    /** Las piezas o los bultos, y las sueltas: el casillero que haya. */
    async contar(cuantos, sueltas = null) {
      const rotulos = [...document.querySelectorAll("input")].map((i) => i.getAttribute("aria-label") ?? "");
      // Lo que solo se recibe en kilos no tiene otro casillero.
      await hoja.escribir(rotulos.find((r) => /^(Unidades|Bultos)/.test(r)) ?? "Kilos", cuantos);
      if (sueltas !== null) await hoja.escribir("Sueltas", sueltas);
    },
    async tocar(texto) {
      const b = boton(texto);
      if (!b) throw new Error(`no hay un botón "${texto}"`);
      await act(async () => {
        b.click();
        // Guardar son varios pedidos: se espera a que terminen.
        do await new Promise((r) => setTimeout(r, 5));
        while (guardando);
      });
    },
  };
  try {
    await act(async () => raiz.render(React.createElement(HojaCorregirLinea, { fila, abierta: true, onCerrar() {}, alGuardar: (si) => { guardando = si; }, ...props })));
    return await usar(hoja);
  } finally {
    await act(async () => raiz.unmount());
    sacarNavegador();
  }
}
