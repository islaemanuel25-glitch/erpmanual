// CANDADO: LA FICHA DEL PRODUCTO EN EL CELULAR (2026-12-02).
//
//   node --import ./scripts/alias-loader.mjs --test components/productos/formProductoCelular.test.mjs
//
// El diseño aprobado es Figma uKqV9nKnR7pfzNfi6wTWbx, página "Productos":
// 130:448 (editar), 130:565 (nuevo) y 130:680 (editar con las plegadas
// abiertas, que muestra dónde va cada campo). Lo que se afirma acá es lo que el
// diseño decide y ningún otro candado mira:
//
//   · en qué sección y en qué orden va cada campo (el `data-field`, en el orden
//     del documento, con las cinco secciones abiertas);
//   · que una sección plegada no monta sus campos, se abre y se pliega tocando el
//     encabezado, y muestra su resumen solo plegada;
//   · que si al guardar falla un campo de una sección plegada, la sección se abre
//     sola y el campo queda montado;
//   · que Proveedor 2 y 3 aparecen con "+ Agregar otro proveedor", y de entrada
//     si ya están cargados;
//   · que sin `formaCelular` el formulario es el de siempre.
//
// Que lo GUARDADO sea idéntico al del formulario de escritorio no se puede
// afirmar acá, sin base: lo ejerció el banco de la tanda contra PostgreSQL, por
// las rutas reales, con un pack, uno por kilo y uno de tres niveles.
//
// Los `initialData` tienen la forma de `/api/productos/obtener`
// (`mergeBaseLocalToUi`), no una escrita a mano.

import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/", pretendToBeVisual: true });
for (const clave of ["window", "document", "HTMLElement", "HTMLInputElement", "Node", "Event", "FocusEvent", "MouseEvent", "KeyboardEvent", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"]) {
  Object.defineProperty(globalThis, clave, { value: clave === "window" ? dom.window : dom.window[clave], configurable: true, writable: true });
}
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true, writable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// jsdom no dibuja: el formulario llama a los dos al montarse y al revelar un campo.
dom.window.HTMLElement.prototype.scrollTo = () => {};
dom.window.HTMLElement.prototype.scrollIntoView = () => {};

const React = (await import("react")).default;
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { default: FormProducto, RESUMEN_DE_SECCION, SECCIONES_CELULAR } = await import("@/components/productos/FormProducto.jsx");
const { UserProvider } = await import("@/app/context/UserContext");
const { mergeBaseLocalToUi } = await import("@/lib/mappers/producto");

const h = React.createElement;
const catalogos = { CATEGORIAS: [{ id: 1, nombre: "Bebidas" }], PROVEEDORES: [{ id: 1, nombre: "Carozo" }, { id: 2, nombre: "Als" }, { id: 3, nombre: "Vidal" }], AREAS: [] };
const base = (x = {}) => ({
  id: 7, nombre: "COCA-COLA ORIGINAL 2,25 L", unidad_medida: "pack", factor_pack: 8, precio_costo: "14400", precio_venta: "18720",
  margen: 30, redondeo_100: false, activo: true, es_combo: false, modalidad: "NORMAL", proveedor_id: 1, ...x,
});
const producto = (x, local = {}) => mergeBaseLocalToUi(base(x), { id: 70, localId: 2, precio_venta: "18720", ...local });

const fetchReal = globalThis.fetch;
const alertaReal = globalThis.alert;
let alertas = [];
before(() => {
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) });
  globalThis.alert = dom.window.alert = (m) => alertas.push(m);
});
after(() => {
  globalThis.fetch = fetchReal;
  globalThis.alert = alertaReal;
});

let raiz = null;
let contenedor = null;
beforeEach(async () => {
  if (raiz) await act(async () => raiz.unmount());
  contenedor?.remove();
  document.body.innerHTML = "";
  contenedor = document.createElement("div");
  document.body.appendChild(contenedor);
  raiz = createRoot(contenedor);
  alertas = [];
});

async function montar(props) {
  await act(async () => {
    raiz.render(h(UserProvider, null, h(FormProducto, { catalogos, onSubmit() {}, onCancel() {}, formaCelular: true, ...props })));
  });
}
const secciones = () => [...contenedor.querySelectorAll("section[data-sunmi-seccion]")];
const seccion = (titulo) => secciones().find((s) => s.querySelector("button[aria-expanded]")?.textContent.includes(titulo));
const campos = (raizDom) => [...raizDom.querySelectorAll("[data-field]")].map((e) => e.dataset.field);
async function tocar(el) {
  await act(async () => el.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })));
}
async function abrirTodas() {
  for (const s of secciones()) if (s.dataset.sunmiSeccion === "plegada") await tocar(s.querySelector("button[aria-expanded]"));
}
function escribir(campo, valor) {
  const input = contenedor.querySelector(`[data-field="${campo}"] input`);
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set;
  setter.call(input, String(valor));
  input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
}

// ── EL ORDEN, SECCIÓN POR SECCIÓN ───────────────────────────────────────

const TITULOS = ["Datos principales", "Precios", "Stock y configuración", "Configuración de ventas", "Otros datos"];

test("O1. cinco secciones, en el orden del diseño, y la foto arriba de todas", async () => {
  await montar({ initialData: producto({}) });
  assert.deepEqual(
    secciones().map((s) => s.querySelector("button[aria-expanded]").firstChild.textContent.trim()),
    TITULOS
  );
  const foto = contenedor.querySelector('[data-field="imagen_url"]');
  assert.ok(foto, "falta el bloque de la foto");
  assert.ok(foto.compareDocumentPosition(secciones()[0]) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING, "la foto va antes de Datos principales");
  assert.match(foto.textContent, /Sacar foto/, "sin foto, el botón dice Sacar foto");
  assert.doesNotMatch(contenedor.textContent, /Imagen URL/, "la url de la imagen no se ofrece en el celular");
});

test("O2. cada campo en su sección y en su orden, pack de edición", async () => {
  await montar({ initialData: producto({}) });
  await abrirTodas();
  assert.deepEqual(campos(seccion("Datos principales")), ["nombre", "codigo_barra", "categoria_id", "proveedor_id", "unidad_medida", "factor_pack", "activo"]);
  assert.deepEqual(campos(seccion("Precios")), ["precio_costo", "reglaPrecio", "margen", "precio_venta", "redondeo_100"]);
  assert.deepEqual(campos(seccion("Stock y configuración")), ["area_fisica_id", "modo_pedido", "modo_envio", "modoCompraProveedor"]);
  assert.deepEqual(campos(seccion("Configuración de ventas")), ["modalidad", "peso_kg", "volumen_ml", "iva_porcentaje"]);
  assert.deepEqual(campos(seccion("Otros datos")), ["codigo_barra_secundario", "sku", "codigo_barra_propio", "descripcion", "precio_sugerido", "fecha_vencimiento"]);
});

test("O3. los condicionales siguen siendo los de siempre: fiambre por pieza y tres niveles", async () => {
  await montar({ initialData: producto({ unidad_medida: "kg", factor_pack: null, modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 4.5 }) });
  await abrirTodas();
  assert.deepEqual(campos(seccion("Stock y configuración")), [
    "area_fisica_id", "modo_pedido", "modo_envio", "modoCompraProveedor",
    "pesoReferenciaKg", "pesoEsFijo", "modoVentaDeposito", "actualizaPromedioPorRecepcion",
  ]);

  await montar({ initialData: producto({ sueltos_por_unidad: 20, nombre_unidad: "atado", nombre_bulto: "cartón" }, { precio_venta_suelto: "100" }) });
  await abrirTodas();
  assert.deepEqual(campos(seccion("Datos principales")), [
    "nombre", "codigo_barra", "categoria_id", "proveedor_id", "unidad_medida",
    "factor_pack", "sueltos_por_unidad", "nombre_unidad", "nombre_bulto", "activo",
  ]);
  assert.deepEqual(campos(seccion("Configuración de ventas")), ["modalidad", "precio_venta_suelto", "peso_kg", "volumen_ml", "iva_porcentaje"]);
});

test("O4. debajo del factor, la equivalencia; debajo de la venta, el precio por unidad", async () => {
  await montar({ initialData: producto({}) });
  assert.equal(contenedor.querySelector("[data-equivalencia-pack]")?.textContent.trim(), "1 pack = 8 un");
  assert.equal(contenedor.querySelector("[data-venta-por-unidad]")?.textContent.trim(), "Por unidad: $2.340,00");
  assert.match(seccion("Precios").textContent, /Venta \* \(por bulto\) · este local/);
});

// ── LA SECCIÓN PLEGABLE ─────────────────────────────────────────────────

test("P1. Datos principales y Precios abren abiertas; las otras tres, plegadas, sin sus campos y con su resumen", async () => {
  await montar({ initialData: producto({}) });
  assert.deepEqual(secciones().map((s) => s.dataset.sunmiSeccion), ["abierta", "abierta", "plegada", "plegada", "plegada"]);
  for (const [titulo, clave] of [["Stock y configuración", SECCIONES_CELULAR.STOCK], ["Configuración de ventas", SECCIONES_CELULAR.VENTAS], ["Otros datos", SECCIONES_CELULAR.OTROS]]) {
    const s = seccion(titulo);
    assert.deepEqual(campos(s), [], `${titulo} plegada no monta sus campos`);
    assert.match(s.textContent, new RegExp(RESUMEN_DE_SECCION[clave]), `${titulo} plegada muestra su resumen`);
  }
  assert.doesNotMatch(seccion("Precios").textContent, new RegExp(RESUMEN_DE_SECCION[SECCIONES_CELULAR.PRECIOS]), "abierta, el resumen no se muestra");
});

test("P2. se abre y se pliega tocando el encabezado", async () => {
  await montar({ initialData: producto({}) });
  const boton = () => seccion("Otros datos").querySelector("button[aria-expanded]");
  await tocar(boton());
  assert.equal(seccion("Otros datos").dataset.sunmiSeccion, "abierta");
  assert.equal(boton().getAttribute("aria-expanded"), "true");
  assert.ok(campos(seccion("Otros datos")).includes("sku"));
  assert.doesNotMatch(seccion("Otros datos").textContent, new RegExp(RESUMEN_DE_SECCION[SECCIONES_CELULAR.OTROS]));
  await tocar(boton());
  assert.equal(seccion("Otros datos").dataset.sunmiSeccion, "plegada");
  assert.deepEqual(campos(seccion("Otros datos")), []);
});

test("P3. si al guardar falla un campo de una sección plegada, la sección se abre sola", async () => {
  let enviado = null;
  await montar({ initialData: { unidad_medida: "pack", modoCompraProveedor: "UNIDAD" }, onSubmit: (p) => (enviado = p) });
  await act(async () => {
    escribir("nombre", "Producto de prueba");
    escribir("factor_pack", 6);
    escribir("precio_costo", 100);
    escribir("margen", 30);
  });
  assert.equal(seccion("Stock y configuración").dataset.sunmiSeccion, "plegada");
  const guardar = [...contenedor.querySelectorAll("[data-pie-fijo] button")].find((b) => /Crear producto|Guardar cambios/.test(b.textContent));
  await tocar(guardar);
  await act(async () => new Promise((r) => setTimeout(r, 10)));
  assert.equal(enviado, null, "no se guarda con la validación en falta");
  assert.match(alertas[0] || "", /Por pieza \/ barra/);
  assert.equal(seccion("Stock y configuración").dataset.sunmiSeccion, "abierta");
  assert.ok(seccion("Stock y configuración").querySelector('[data-field="modoCompraProveedor"]'), "y el campo que falló queda montado");
});

// ── LOS PROVEEDORES ─────────────────────────────────────────────────────

test("V1. Proveedor 2 y 3 aparecen con el enlace, y de entrada si ya están cargados", async () => {
  await montar({ initialData: producto({}) });
  const enlace = () => [...seccion("Datos principales").querySelectorAll("button")].find((b) => b.textContent.includes("+ Agregar otro proveedor"));
  assert.ok(enlace());
  await tocar(enlace());
  assert.deepEqual(campos(seccion("Datos principales")).filter((c) => c.startsWith("proveedor")), ["proveedor_id", "proveedor2_id"]);
  await tocar(enlace());
  assert.deepEqual(campos(seccion("Datos principales")).filter((c) => c.startsWith("proveedor")), ["proveedor_id", "proveedor2_id", "proveedor3_id"]);
  assert.equal(enlace(), undefined, "con los tres a la vista no hay más que agregar");

  await montar({ initialData: producto({ proveedor2_id: 2 }) });
  assert.deepEqual(campos(seccion("Datos principales")).filter((c) => c.startsWith("proveedor")), ["proveedor_id", "proveedor2_id"]);
});

// ── EL PIE Y EL ESCRITORIO ──────────────────────────────────────────────

test("F1. el pie fijo: Cancelar y el botón de guardar, cada uno a medio ancho", async () => {
  await montar({ initialData: producto({}), submitLabel: "Guardar cambios" });
  const pie = contenedor.querySelector("[data-pie-fijo]");
  assert.ok(pie && /\bsticky\b/.test(pie.className) && /\bbottom-0\b/.test(pie.className));
  assert.deepEqual([...pie.querySelectorAll(".grid button")].map((b) => b.textContent.trim()), ["Cancelar", "Guardar cambios"]);
});

test("E1. sin formaCelular es el formulario de siempre: sin secciones plegables, con la url de la imagen", async () => {
  await montar({ initialData: producto({}), formaCelular: false });
  assert.equal(secciones().length, 0);
  assert.equal(contenedor.querySelector("[data-pie-fijo]"), null);
  assert.match(contenedor.textContent, /Identidad/);
  assert.match(contenedor.textContent, /Imagen URL/);
});

// ── LAS DOS PÁGINAS ─────────────────────────────────────────────────────

const sinComentarios = (ruta) => fs.readFileSync(ruta, "utf8").replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\/[^\n]*/g, "");

test("G1. las páginas eligen por ancho, y solo el celular pierde la cinta y registra título y Volver", () => {
  for (const [ruta, titulo] of [["app/modulos/productos/nuevo/page.jsx", "Nuevo producto"], ["app/modulos/productos/[id]/editar/page.jsx", "Editar producto"]]) {
    const src = sinComentarios(ruta);
    assert.match(src, /const desdeMd = useDesdeMd\(\);/, ruta);
    assert.match(src, /const celular = desdeMd === false;/, ruta);
    assert.match(src, new RegExp(`useTituloDePagina\\(celular \\? "${titulo}" : null\\);`), ruta);
    assert.match(src, /useAccionDePagina\(\(\) => \(celular \? <SunmiBackButton href=(\{[^}]+\}|"[^"]+") \/> : null\)/, ruta);
    assert.match(src, /if \(desdeMd === null\) return null;/, `${ruta}: no se monta ninguna forma hasta saber el ancho`);
    assert.equal((src.match(/formaCelular/g) || []).length, 1, `${ruta}: solo el celular pide la forma celular`);
    assert.match(src, new RegExp(`<SunmiHeader title="${titulo}" />`), `${ruta}: el escritorio conserva su cinta`);
  }
});
