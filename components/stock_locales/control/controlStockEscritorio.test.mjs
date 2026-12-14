// components/stock_locales/control/controlStockEscritorio.test.mjs
//
//   node --import ./scripts/alias-loader.mjs --test components/stock_locales/control/controlStockEscritorio.test.mjs
//
// LA VISTA DE ESCRITORIO DEL CONTROL DE STOCK (2026-12-14).
//
// Los datos son los de `lecturaReal.fixture.json`: respuestas REALES de las
// rutas del control, escritas por `scripts/pruebas-db/controlStock.mjs`. Lo que
// depende de la base —el costo por unidad que contesta `control/productos`, y
// que coincide con el informe— lo prueba la sección 15 de ese script.
//
// Y el candado que la orden pidió aparte: los archivos de la vista del celular,
// y las piezas de Recibir transferencia que esta vista usa, NO cambiaron.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";

import ControlStockEscritorio from "@/components/stock_locales/control/ControlStockEscritorio.jsx";
import { CONSULTA_ESCRITORIO } from "@/hooks/useEsEscritorio.js";
import { FILTRO_CONTROL, VISTA_CONTROL } from "@/lib/stock/control/controlStock.js";
import {
  TEXTO_TERMINAR_CONTROL,
  faltanteDelInforme,
  importeDeLaDiferencia,
  previaDelConteo,
  textoDeLaPrevia,
  vaEnEscritorio,
  vecinoEnLaLista,
} from "@/lib/stock/control/controlStockEscritorio.js";

const real = JSON.parse(readFileSync("components/stock_locales/control/lecturaReal.fixture.json", "utf8"));
const sinComentarios = (t) => t.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
const fuente = (r) => sinComentarios(readFileSync(r, "utf8"));
const texto = (html) =>
  html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const nada = () => {};

// ── EL CELULAR NO SE TOCA ──────────────────────────────────────────────────
//
// La huella de git de cada archivo, tomada sobre `main` (20666c6) al escribir
// la vista. Si uno de estos cambia, este candado se pone rojo: la vista de
// escritorio no puede servirse tocando el celular. Un cambio A PROPÓSITO al
// celular, pedido aparte, actualiza la huella acá en el mismo commit.
const HUELLAS_DEL_CELULAR = Object.freeze({
  "components/stock_locales/control/PantallaControlStock.jsx": "6c03e6bee392e5692e0c2da3f093e81951466186",
  "components/stock_locales/control/TarjetaConteo.jsx": "9d0afc2a6cad69601854151590bc26c994fa087d",
  "components/stock_locales/control/useControlStock.js": "26241ac27a83410de6ba888e9a28b16faa5604c8",
  "components/stock_locales/TarjetaStockMovil.jsx": "b4e36ecc47f29393646e5a13499f4fc7e1917579",
  // Lo que se copió de Recibir transferencia tampoco se modifica.
  "components/transferencias/RecepcionEscritorio.jsx": "4d7b0850d5b1b20a323feb9d66faad6f67c19ba4",
  "components/transferencias/FiltroEstadoCompacto.jsx": "29b57984b99a0e583f6c6eb1d597b520f818e5de",
});

test("los archivos de la vista del celular, y lo copiado de Recibir transferencia, no cambiaron", () => {
  for (const [ruta, huella] of Object.entries(HUELLAS_DEL_CELULAR)) {
    const ahora = execFileSync("git", ["hash-object", ruta], { encoding: "utf8" }).trim();
    assert.equal(ahora, huella, `${ruta} cambió: la vista de escritorio no puede tocar el celular`);
  }
});

// ── LAS CUENTAS ────────────────────────────────────────────────────────────

test("la previa de un recuento es la que guarda el servidor: contra el stock vivo, más lo ya ajustado", () => {
  const coca = real.listaAntesDelRecuento.items[0];
  const guardado = real.recuentoIgualDeLaCoca.item.conteo;
  const previa = previaDelConteo({ item: coca, escrito: guardado.total });
  assert.deepEqual(previa, { sistema: guardado.sistema, contado: guardado.total, diferencia: guardado.diferencia });
});

test("la previa sin nada escrito: el conteo guardado, o solo el sistema", () => {
  const coca = real.listaAntesDelRecuento.items[0];
  assert.deepEqual(previaDelConteo({ item: coca }), { sistema: coca.conteo.sistema, contado: coca.conteo.total, diferencia: coca.conteo.diferencia });
  const aceite = real.listaAntesDeEstaBien.items[0];
  assert.deepEqual(previaDelConteo({ item: aceite }), { sistema: aceite.stock, contado: null, diferencia: null });
  assert.equal(textoDeLaPrevia(previaDelConteo({ item: aceite }), "UNIDAD"), null);
});

test("'9 de 12 · faltan 3 un', y el tono de la diferencia", () => {
  const p = previaDelConteo({ item: { stock: 12, conteo: null }, escrito: 9 });
  assert.deepEqual(textoDeLaPrevia(p, "UNIDAD"), { texto: "9 de 12 · faltan 3 un", tono: "danger" });
  assert.deepEqual(textoDeLaPrevia(previaDelConteo({ item: { stock: 12, conteo: null }, escrito: 12 }), "UNIDAD"), {
    texto: "12 de 12 · coincide",
    tono: "success",
  });
});

test("la plata de la diferencia da lo mismo que el informe, fila por fila", () => {
  const filas = real.diferenciasAbierto.filas.filter((f) => f.costoUnitario != null);
  assert.ok(filas.length >= 3);
  for (const f of filas) assert.equal(importeDeLaDiferencia(f.diferencia, f.costoUnitario), f.importe, f.nombre);
  assert.equal(importeDeLaDiferencia(-3, null), null, "sin costo no vale cero");
});

test("el faltante hasta ahora sale del informe, y sin costos.ver no hay", () => {
  assert.equal(faltanteDelInforme(real.diferenciasAbierto), real.diferenciasAbierto.totales.faltante);
  assert.equal(faltanteDelInforme(real.diferenciasAbierto), 1950);
  assert.equal(faltanteDelInforme(real.diferenciasSinPlata), null);
  assert.equal(faltanteDelInforme(null), null);
});

test("anterior y siguiente, sobre la lista que se ve", () => {
  const l = [{ id: 1 }, { id: 2 }, { id: 3 }];
  assert.equal(vecinoEnLaLista(l, l[1], -1), l[0]);
  assert.equal(vecinoEnLaLista(l, l[1], 1), l[2]);
  assert.equal(vecinoEnLaLista(l, l[2], 1), null);
  assert.equal(vecinoEnLaLista(l, { id: 9 }, 1), l[0]);
});

// ── CUÁNDO SE VE ───────────────────────────────────────────────────────────

test("se ve desde 1024 px, el corte de Recibir transferencia, y solo con el control abierto en su lista", () => {
  assert.equal(CONSULTA_ESCRITORIO, "(min-width: 1024px)");
  assert.match(fuente("components/transferencias/WorkspaceRecepcion.jsx"), /"hidden lg:block"/, "Recibir transferencia pasa a escritorio en lg");
  const pagina = fuente("app/modulos/stock_locales/control/page.jsx");
  assert.match(pagina, /useEsEscritorio\(\)/, "con el corte por defecto, que es lg");
  assert.match(pagina, /esEscritorio && vaEnEscritorio\(c\)/);
  const abierto = { cargando: false, estado: real.abierto, vista: VISTA_CONTROL.INICIO };
  assert.equal(vaEnEscritorio(abierto), true);
  assert.equal(vaEnEscritorio({ ...abierto, vista: VISTA_CONTROL.TERMINAR }), false, "terminar es la del celular");
  assert.equal(vaEnEscritorio({ ...abierto, vista: VISTA_CONTROL.MAXIMOS }), false, "los máximos, la del celular");
  assert.equal(vaEnEscritorio({ ...abierto, estado: { ...real.abierto, control: null } }), false, "sin control, la del celular");
});

// ── LO QUE DIBUJA ──────────────────────────────────────────────────────────

const coca = real.listaAntesDelRecuento.items[0];
const aceite = real.listaAntesDeEstaBien.items[0];
const c = {
  cargando: false,
  error: null,
  vista: VISTA_CONTROL.INICIO,
  estado: real.abierto,
  ocupado: false,
  aviso: null,
  chip: FILTRO_CONTROL.SIN_CONTAR,
  page: 1,
  items: [aceite, coca],
  totalPages: 1,
  totalItems: 2,
  cargandoLista: false,
  errorLista: "",
  contadores: real.listaAntesDelRecuento.resumenControl,
  fijado: null,
  foco: 0,
  focoId: null,
  texto: "",
  categoria: null,
  borradores: {},
  sinAceptar: 0,
  revision: null,
  buscadorRef: { current: null },
  anotarBorrador: nada,
  setChip: nada,
  setPage: nada,
  setTexto: nada,
  setCategoria: nada,
  escanear: nada,
  escanearDesdeLaCantidad: nada,
  guardarTotal: async () => true,
  irATerminar: nada,
  verDiferencias: nada,
  irAMaximos: nada,
};
const html = (gestionar = true) =>
  renderToStaticMarkup(
    React.createElement(AppRouterContext.Provider, { value: {} }, React.createElement(ControlStockEscritorio, { c, puedeGestionar: gestionar }))
  );

test("la barra: título, chip, local y desde cuándo, avance, y las tres acciones", () => {
  const t = texto(html());
  assert.match(t, /Control de stock Abierto/);
  assert.match(t, /Mini el 7 · abierto desde \S+ \d{2}\/\d{2} \d{2}:\d{2}/);
  const n = c.contadores;
  assert.match(t, new RegExp(`${n.contados} / ${n.total} contados`));
  assert.ok(t.includes("← Volver"));
  assert.ok(t.includes(TEXTO_TERMINAR_CONTROL));
  assert.ok(!texto(html(false)).includes(TEXTO_TERMINAR_CONTROL), "sin gestionar, como en el celular, no hay Terminar");
});

test("'Terminar control' no cambia de rótulo nunca: el botón no se mueve", () => {
  const f = fuente("components/stock_locales/control/ControlStockEscritorio.jsx");
  assert.match(f, /\{TEXTO_TERMINAR_CONTROL\}/);
  assert.doesNotMatch(f, /Terminando/);
  assert.match(f, /onClick=\{c\.irATerminar\}/, "hace lo mismo que el celular: la vista de terminar");
});

test("los seis filtros en fila con su número, el buscador sin cámara y la categoría", () => {
  const t = texto(html());
  for (const r of ["Sin contar", "Con diferencia", "Contados", "Todos", "En negativo", "Stock alto"]) assert.ok(t.includes(r), r);
  assert.ok(t.includes(`Todas · ${c.contadores.total}`));
  const f = fuente("components/stock_locales/control/ControlStockEscritorio.jsx");
  assert.doesNotMatch(f, /Escanear|SunmiEscanerCodigoBarra/, "sin botón de escanear ni cámara");
  assert.match(f, /<FiltroEstadoCompacto/, "el mismo segmentado de Recibir transferencia");
});

test("la tabla: columnas, acciones según el estado y todas las filas del mismo alto", () => {
  const h = html();
  const t = texto(h);
  for (const col of ["Producto", "Stock sistema", "Contado", "Diferencia"]) assert.ok(t.includes(col), col);
  assert.ok(t.includes("Contar") && t.includes("✓ Está bien"), "sin contar: Contar y Está bien");
  assert.ok(t.includes("✓ Contado") && t.includes("Corregir"), "contado: la marca y Corregir");
  assert.ok(t.includes(`${coca.conteo.contadoPor} ·`), "debajo de lo contado, quién");
  const filas = h.split("<tbody")[1].split("</tbody>")[0].split("<tr").slice(1);
  assert.equal(filas.length, 2);
  const renglones = filas.map((f) => (f.match(/class="block/g) || []).length);
  assert.deepEqual(renglones, [8, 8], "dos renglones en cada una de las cuatro celdas de datos, contada o no");
});

test("el panel: el producto, el stock del sistema, la cantidad y Aceptar; nada guarda solo", () => {
  const t = texto(html());
  assert.match(t, new RegExp(`${aceite.nombre} .*Sin contar`));
  assert.ok(t.includes("Stock del sistema"));
  assert.ok(t.includes("✓ Aceptar"));
  assert.ok(t.includes(`Siguiente: ${coca.nombre} ›`));
  const f = fuente("components/stock_locales/control/ControlStockEscritorio.jsx");
  assert.doesNotMatch(f, /onBlur/, "salir del campo no guarda");
  const guardados = f.match(/c\.guardarTotal\(/g) || [];
  assert.equal(guardados.length, 2, "solo Aceptar y Está bien");
});
