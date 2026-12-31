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
import { FILTRO_CONTROL, VISTA_CONTROL, casillerosDe, sigueEnElChip } from "@/lib/stock/control/controlStock.js";
import {
  MODO_PANEL,
  TEXTO_TERMINAR_CONTROL,
  diferenciaAlContar,
  faltanteDelInforme,
  importeDeLaDiferencia,
  lecturaDelPanel,
  stockDeLaFila,
  textoRevisionAlDia,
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
  // Lo que se copió de Recibir transferencia tampoco se modifica. La del filtro
  // cambió a propósito el 2026-12-31: el número del elegido no se leía.
  "components/transferencias/RecepcionEscritorio.jsx": "4d7b0850d5b1b20a323feb9d66faad6f67c19ba4",
  "components/transferencias/FiltroEstadoCompacto.jsx": "3537369a837df4de20741af5ca20db8eb68f8fc3",
});

test("los archivos de la vista del celular, y lo copiado de Recibir transferencia, no cambiaron", () => {
  for (const [ruta, huella] of Object.entries(HUELLAS_DEL_CELULAR)) {
    const ahora = execFileSync("git", ["hash-object", ruta], { encoding: "utf8" }).trim();
    assert.equal(ahora, huella, `${ruta} cambió: la vista de escritorio no puede tocar el celular`);
  }
});

// ── LAS CUENTAS ────────────────────────────────────────────────────────────

// ── LAS DOS DIFERENCIAS (2026-12-14) ───────────────────────────────────────
//
// Los dos casos de Mini El 7 que se contradecían, con los valores guardados en
// producción (leídos con `consultar_control_stock`, vista contados): la 361
// LATA X24 se contó 24 con 24 en el sistema y después entraron 14 (hoy 38); el
// 3D 43gr se contó 4 con 0 en el sistema y hoy hay 4. La FORMA del ítem es la
// de la lista real del fixture (`listaAntesDelRecuento`); solo cambian los
// valores, que son los del dato guardado.
const forma = real.listaAntesDelRecuento.items[0];
const lata = {
  ...forma,
  id: 361,
  nombre: "361 LATA X24",
  codigoBarra: null,
  stock: 38,
  conteo: { total: 24, contadoPor: "Emanuel", en: "2026-12-13T14:00:00.000Z", sistema: 24, diferencia: 0 },
};
const tresD = {
  ...forma,
  id: 43,
  nombre: "3D 43gr",
  stock: 4,
  conteo: { total: 4, contadoPor: "Emanuel", en: "2026-12-13T14:05:00.000Z", sistema: 0, diferencia: 4 },
};
const unidadDe = (item) => casillerosDe(item, false).unidadFisica;

test("la forma de los casos es la del endpoint: `sistema + diferencia = total`, como lo guarda el servidor", () => {
  for (const i of [forma, ...real.listaConDiferencia.items, lata, tresD]) {
    assert.equal(Number(i.conteo.sistema) + Number(i.conteo.diferencia), Number(i.conteo.total), i.nombre);
  }
  // Y el filtro del servidor es el mismo predicado que el del cliente: todo lo
  // que contestó "Con diferencia" tiene diferencia al contar distinta de cero.
  for (const i of real.listaConDiferencia.items) assert.equal(sigueEnElChip(i, FILTRO_CONTROL.CON_DIFERENCIA), true, i.nombre);
});

test("un contado cuyo stock cambió después: tabla, panel y filtro dicen la MISMA diferencia, la de al contar", () => {
  for (const [item, esperada, conDiferencia] of [
    [lata, "0 un", false],
    [tresD, "4 un", true],
  ]) {
    const u = unidadDe(item);
    const tabla = diferenciaAlContar(item.conteo, u);
    const panel = lecturaDelPanel({ item, escrito: item.conteo.total, editando: false, unidadFisica: u });
    assert.equal(tabla.texto, esperada, `${item.nombre}: la columna`);
    assert.equal(panel.modo, MODO_PANEL.LECTURA, `${item.nombre}: sin tocar, el panel lee`);
    assert.deepEqual(panel.renglones[2], { rotulo: "Diferencia", valor: esperada, tono: tabla.tono }, `${item.nombre}: el panel`);
    assert.equal(panel.diferencia, tabla.valor, `${item.nombre}: la plata sale de la misma`);
    assert.equal(sigueEnElChip(item, FILTRO_CONTROL.CON_DIFERENCIA), conDiferencia, `${item.nombre}: el filtro`);
    assert.equal(tabla.valor !== 0, conDiferencia, `${item.nombre}: el filtro y la columna, de acuerdo`);
  }
  const l = lecturaDelPanel({ item: lata, editando: false, unidadFisica: unidadDe(lata) });
  assert.deepEqual(
    l.renglones.map((r) => [r.rotulo, r.valor]),
    [
      ["Stock al contar", "24 un"],
      ["Contado", "24 un"],
      ["Diferencia", "0 un"],
    ]
  );
  assert.equal(importeDeLaDiferencia(l.diferencia, 1075), 0, "la LATA no tiene plata de diferencia: no es −$15.050");
  // La columna STOCK SISTEMA dice a qué stock se refiere.
  assert.deepEqual(stockDeLaFila(lata, unidadDe(lata)), { valor: 24, texto: "24 un", nota: "al contar · actual 38" });
  assert.deepEqual(stockDeLaFila(tresD, unidadDe(tresD)), { valor: 0, texto: "0 un", nota: "al contar · actual 4" });
  const aceite = real.listaAntesDeEstaBien.items[0];
  assert.equal(stockDeLaFila(aceite, unidadDe(aceite)).nota, "actual");
});

test("al corregir: lo escrito contra el STOCK ACTUAL, rotulado — 39 contra 38 sobra 1, y la plata sigue esa cuenta", () => {
  const u = unidadDe(lata);
  const p = lecturaDelPanel({ item: lata, escrito: 39, editando: true, unidadFisica: u });
  assert.equal(p.modo, MODO_PANEL.EDITANDO);
  assert.equal(p.diferencia, 1);
  assert.deepEqual(
    p.renglones.map((r) => [r.rotulo, r.valor]),
    [
      ["Stock actual", "38 un"],
      ["Ingresado", "39 un"],
      ["Contra stock actual 38", "sobra 1 un"],
    ]
  );
  assert.equal(importeDeLaDiferencia(p.diferencia, 1075), 1075);
  // Contar uno nuevo es la misma cuenta; y con 24 escritos sobre la LATA, la
  // diferencia es contra 38, no contra el 24 de al contar.
  assert.equal(lecturaDelPanel({ item: lata, escrito: 24, editando: true, unidadFisica: u }).renglones[2].valor, "faltan 14 un");
  const aceite = real.listaAntesDeEstaBien.items[0];
  const nuevo = lecturaDelPanel({ item: aceite, escrito: Number(aceite.stock) + 2, editando: true, unidadFisica: unidadDe(aceite) });
  assert.equal(nuevo.renglones[2].valor, "sobran 2 un");
  // Sin tocar, uno sin contar no inventa diferencia.
  assert.deepEqual(lecturaDelPanel({ item: aceite, unidadFisica: unidadDe(aceite) }).diferencia, null);
});

test("la revisión dice qué compara y nombra el filtro 'Con diferencia' con su número", () => {
  const t = textoRevisionAlDia(6, 4);
  assert.match(t, /stock actual es lo contado más lo que entró y salió después/);
  assert.match(t, /"Con diferencia" \(4\)/);
  assert.doesNotMatch(textoRevisionAlDia(6, 0), /Con diferencia/, "sin diferencias al contar no las nombra");
  assert.doesNotMatch(t, /coincide con lo contado/, "la frase del celular, que contradecía al filtro, no está");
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
  // El producto reserva dos renglones para el nombre —uno invisible de dos
  // líneas en la misma celda— más el de la categoría; las otras tres celdas de
  // datos, dos renglones sin partir. Contada o no, la misma estructura.
  const renglones = filas.map((f) => (f.match(/class="block/g) || []).length);
  assert.deepEqual(renglones, [7, 7], "un renglón debajo del nombre y dos en cada una de las otras tres celdas");
  for (const f of filas) {
    assert.match(f, /data-nombre-producto=""[^>]*>\s*<span aria-hidden="true" class="invisible col-start-1 row-start-1">[^<]*<br\/>/, "la reserva de dos renglones");
    assert.match(f, /class="col-start-1 row-start-1 break-words">/, "el nombre se parte, no se corta");
  }
  const f = fuente("components/stock_locales/control/ControlStockEscritorio.jsx");
  assert.doesNotMatch(f.match(/function CeldaProducto[\s\S]*?\n}/)[0], /truncate[^"]*font-semibold|font-semibold[^"]*truncate/, "el nombre sin puntos suspensivos");
});

test("un contado con el stock cambiado después, dibujado: la fila y el panel dicen 0, el actual va aparte", () => {
  const revisados = Array.from({ length: 6 }, (_, k) => ({ productoLocalId: k + 1, nombre: `p${k}`, corregir: false }));
  const cContados = {
    ...c,
    chip: FILTRO_CONTROL.CONTADOS,
    items: [lata, tresD],
    contadores: { ...c.contadores, contados: 6, conDiferencia: 4 },
    revision: { productos: revisados },
  };
  const dibujar = (cc) =>
    renderToStaticMarkup(
      React.createElement(AppRouterContext.Provider, { value: {} }, React.createElement(ControlStockEscritorio, { c: cc, puedeGestionar: true }))
    );
  const h = dibujar(cContados);
  const filaLata = h.split("<tbody")[1].split("<tr")[1];
  assert.match(texto(filaLata), /361 LATA X24 .*24 un al contar · actual 38 24 un .* 0 un/);
  assert.match(filaLata, /data-diferencia-al-contar="" [^>]*>0 un</);
  const panel = texto(h.split("data-panel-conteo")[1]);
  assert.match(panel, /Stock actual 38 un/);
  assert.match(panel, /Stock al contar 24 un Contado 24 un Diferencia 0 un/);
  assert.doesNotMatch(panel, /faltan 14/, "sin tocar no compara contra el actual");
  const t = texto(h);
  assert.match(t, /REVISIÓN DE LO CONTADO Revisé 6 contados: el stock actual es lo contado más lo que entró y salió después\. .*"Con diferencia" \(4\)/);
  // El 3D 43gr elegido: la misma diferencia en la fila y en el panel.
  const h3 = dibujar({ ...cContados, items: [tresD, lata] });
  assert.match(h3.split("<tbody")[1].split("<tr")[1], /data-diferencia-al-contar="" [^>]*>4 un</);
  assert.match(texto(h3.split("data-panel-conteo")[1]), /Stock al contar 0 un Contado 4 un Diferencia 4 un/);
  // Corrigiendo la LATA con 39 escrito sin aceptar: contra el stock actual.
  const valor = Object.keys(casillerosDe(lata, false).modo === "desglose" ? { bultos: 1 } : { valor: 1 })[0];
  const h39 = dibujar({ ...cContados, borradores: { [lata.id]: { valores: { [valor]: "39" } } } });
  assert.match(texto(h39.split("data-panel-conteo")[1]), /Stock actual 38 un Ingresado 39 un Contra stock actual 38 sobra 1 un/);
  assert.match(h39.split("<tbody")[1].split("<tr")[1], /data-diferencia-al-contar="" [^>]*>0 un</, "la tabla no cambia mientras se escribe");
});

test("el panel: el producto, el stock actual, la cantidad y Aceptar; nada guarda solo", () => {
  const t = texto(html());
  assert.match(t, new RegExp(`${aceite.nombre} .*Sin contar`));
  assert.ok(t.includes("Stock actual"));
  assert.ok(!t.includes("Stock del sistema"), "el panel dice a qué stock se refiere");
  assert.ok(t.includes("✓ Aceptar"));
  assert.ok(t.includes(`Siguiente: ${coca.nombre} ›`));
  const f = fuente("components/stock_locales/control/ControlStockEscritorio.jsx");
  assert.doesNotMatch(f, /onBlur/, "salir del campo no guarda");
  const guardados = f.match(/c\.guardarTotal\(/g) || [];
  assert.equal(guardados.length, 2, "solo Aceptar y Está bien");
});
