// CANDADO: "ANULAR RECEPCIÓN" DESDE EL PEDIDO RECIBIDO (2026-12-07).
//
//   node --import ./scripts/alias-loader.mjs --test components/compras-proveedor/anularRecepcionDesdeLaPantalla.test.mjs
//
// La regla de anular vive en el servidor y está probada contra Postgres en
// `scripts/pruebas-db/anularRecepcion.mjs` —que además dibuja con estas mismas
// piezas la vista previa REAL de la ruta y la respuesta REAL de `obtener`, y
// anula con la función de la pantalla—. Acá se afirma lo que DIBUJA la
// pantalla y que no calcula nada.
//
// La vista previa se arma como la arma la ruta: el plan, con `puntos` y
// `avisos` de `vistaDeLaAnulacionParaLaPantalla`, la función que usa el GET.
// El plan tiene la forma de `planDeAnulacionDeRecepcion`.
//
// Todo lo que lee código lo lee SIN COMENTARIOS (regla 5 de CLAUDE.md).

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import PedidoRecibido from "./PedidoRecibido.jsx";
import DetalleGasto from "../finanzas/gastos/DetalleGasto.jsx";
import { VistaHojaDeAnular, ROTULO_QUE_VA_A_PASAR, ROTULO_MOTIVO, confirmarAnulacion } from "../finanzas/pagos/HojaDeAnular.jsx";
import {
  MOTIVO_NO_ANULAR_RECEPCION,
  PERMISOS_ANULAR_RECEPCION,
  TEXTO_COSTO_SALTEADO,
  TEXTO_NO_ANULAR_RECEPCION,
  ofreceAnularRecepcion,
  vistaDeLaAnulacionParaLaPantalla,
} from "@/lib/compras-proveedor/anularRecepcion";
import { estadoDeCuenta } from "@/lib/finanzas/pagosProveedores";

const html = (el) => renderToStaticMarkup(el);
const codigo = (ruta) =>
  fs.readFileSync(ruta, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
const boton = (s, texto) => {
  const m = s.match(new RegExp(`<button[^>]*>${texto}</button>`));
  return m ? m[0] : null;
};
const cuantas = (s, t) => s.split(t).length - 1;

// ── LOS DATOS, CON LA FORMA DEL SERVIDOR ────────────────────────────────

const PEDIDO = { id: 245, estado: "RECIBIDO", recepcionAnuladaEn: null, fechaRecibido: "2026-12-05T13:40:00.000Z", proveedor: { nombre: "Arcor" }, detalles: [] };
const ANULACION = { en: "2026-12-07T15:10:00.000Z", porNombre: "Emanuel", motivo: "se cargó dos veces" };

/** El plan de `planDeAnulacionDeRecepcion`: uno negativo y un costo salteado. */
function plan({ conAvisos = true } = {}) {
  return {
    pedido: { id: 245, estado: "RECIBIDO", recepcionAnuladaEn: null, proveedor: "Arcor", factura: "0001-00012345", recibido: "2026-12-05T13:40:00.000Z", ubicacionId: 1, quedaEn: "ANULADO" },
    bloqueo: null,
    stock: [
      { stockLocalId: 1, localId: 1, productoLocalId: 11, producto: "YERBA 1KG", actual: 12, sale: 2, queda: 10, negativo: false },
      { stockLocalId: 2, localId: 1, productoLocalId: 12, producto: "GALLETITAS", actual: 1, sale: 2, queda: conAvisos ? -1 : 3, negativo: conAvisos },
    ],
    costos: {
      items: [{ productoId: 21, nombre: "YERBA 1KG", base: { ahora: { costo: 1050, venta: 2100 }, vuelveA: { costo: 1000, venta: 2000 } }, ubicaciones: [] }],
      salteados: conAvisos ? [{ productoId: 22, nombre: "ACEITE", motivo: "CAMBIO_POSTERIOR", texto: TEXTO_COSTO_SALTEADO.CAMBIO_POSTERIOR }] : [],
    },
    deuda: { cuentaId: 9, total: 4100, pagosVigentes: 0, anulada: false, compraConSaldo: null },
    facturas: [{ id: 31, estado: "CARGADO", tipo: "A", puntoVenta: "0001", numero: "00012345" }],
    divisiones: [],
    efectos: { ventas: [], transferencias: [], otros: [], porProducto: [] },
  };
}
/** La respuesta del GET: `{ ok, anulable, ...plan, renglones, ...vistaDeLaAnulacionParaLaPantalla(plan) }`. */
function previa(opciones) {
  const p = plan(opciones);
  // `renglones` es el detalle para el MCP, distinto de los puntos a propósito:
  // la hoja tiene que mostrar los puntos y no éstos.
  return { ok: true, anulable: true, ...p, renglones: ["DETALLE PARA EL MCP"], ...vistaDeLaAnulacionParaLaPantalla(p) };
}
const conPagos = () => {
  const texto = TEXTO_NO_ANULAR_RECEPCION[MOTIVO_NO_ANULAR_RECEPCION.TIENE_PAGOS](1);
  const p = plan();
  return { ok: true, anulable: false, codigo: MOTIVO_NO_ANULAR_RECEPCION.TIENE_PAGOS, motivoBloqueo: texto, ...p, bloqueo: { codigo: MOTIVO_NO_ANULAR_RECEPCION.TIENE_PAGOS, texto }, renglones: [], ...vistaDeLaAnulacionParaLaPantalla(p) };
};

const recibido = (props = {}) => html(React.createElement(PedidoRecibido, { pedido: PEDIDO, filas: [], sinComprobante: [], conciliacion: null, ...props }));
const hoja = (props) => html(React.createElement(VistaHojaDeAnular, { titulo: "Anular recepción", textoConfirmar: "Anular recepción", onCerrar: () => {}, onConfirmar: () => {}, ...props }));

// ── EL BOTÓN: CON LOS DOS PERMISOS, CONFIRMADA Y NO ANULADA ─────────────

test("el botón aparece con los dos permisos (o admin), confirmada y no anulada; botón de peligro de verdad", () => {
  for (const permisos of [["*"], [...PERMISOS_ANULAR_RECEPCION]]) {
    const s = recibido({ permisos });
    assert.equal(cuantas(s, ">Anular recepción</button>"), 1, JSON.stringify(permisos));
    const b = boton(s, "Anular recepción");
    assert.ok(/sunmi-border-danger/.test(b) && /sunmi-text-danger/.test(b) && /w-full/.test(b), b);
  }
});

test("sin uno de los dos permisos, no confirmada o ya anulada, no hay botón", () => {
  const sin = [
    { permisos: [] },
    { permisos: ["compras.recibir"] },
    { permisos: ["compras.revisar"] },
    { permisos: ["*"], pedido: { ...PEDIDO, estado: "ENVIADO" } },
    { permisos: ["*"], pedido: { ...PEDIDO, estado: "ANULADO", recepcionAnuladaEn: ANULACION.en } },
    { permisos: ["*"], anulacion: ANULACION },
  ];
  for (const props of sin) assert.doesNotMatch(recibido(props), /Anular recepción/, JSON.stringify(props));
  assert.deepEqual(
    sin.map((p) => ofreceAnularRecepcion({ permisos: p.permisos, pedido: p.pedido ?? PEDIDO })),
    [false, false, false, false, false, true],
    "la última la apaga la anulación que manda el servidor, no la regla"
  );
});

test("el botón abre la hoja de anular con la ruta de la recepción", () => {
  const fuente = codigo("components/compras-proveedor/PedidoRecibido.jsx");
  assert.match(fuente, /<HojaDeAnular[\s\S]*?url=\{`\/api\/compras-proveedor\/recepcion\/anular\/\$\{pedido\?\.id\}`\}/);
});

// ── LA HOJA MUESTRA LO QUE DEVUELVE LA VISTA PREVIA ─────────────────────

test("la hoja: 'QUÉ VA A PASAR' con los puntos del servidor tal cual (no los renglones del MCP), motivo y Cerrar", () => {
  const p = previa();
  const s = hoja({ previa: p });
  assert.ok(s.includes(`>${ROTULO_QUE_VA_A_PASAR}<`));
  for (const r of p.puntos) assert.ok(s.includes(`<span>${r}</span>`), r);
  assert.ok(!s.includes("DETALLE PARA EL MCP"), "los renglones del MCP no son los puntos de la hoja");
  assert.ok(s.includes(`aria-label="${ROTULO_MOTIVO}"`) && s.includes(">Cerrar</button>"));
  assert.ok(/sunmi-btn-red/.test(boton(s, "Anular recepción")), "fondo de peligro: peligroRelleno");
});

test("los avisos aparecen solo cuando el servidor los manda, con su tono y un renglón por producto", () => {
  const p = previa();
  const s = hoja({ previa: p });
  assert.equal(p.avisos.length, 2);
  for (const a of p.avisos) {
    assert.ok(s.includes(`>${a.titulo}</p>`), a.titulo);
    for (const t of a.items) assert.ok(s.includes(`<span class="block break-words">${t}</span>`), t);
  }
  assert.ok(s.includes("sunmi-btn-warning-soft"), "negativos, en advertencia");
  const sinAvisos = previa({ conAvisos: false });
  assert.deepEqual(sinAvisos.avisos, []);
  const s2 = hoja({ previa: sinAvisos });
  assert.doesNotMatch(s2, /Quedan en negativo|No se tocan|sunmi-btn-warning-soft/);
});

test("NO RECALCULA: la hoja dibuja los textos que mandó el servidor aunque contradigan los datos de al lado", () => {
  const p = { ...previa(), puntos: ["PUNTO DEL SERVIDOR"], avisos: [{ tono: "warning", titulo: "AVISO DEL SERVIDOR", items: ["RENGLÓN DEL SERVIDOR"] }] };
  const s = hoja({ previa: p });
  assert.ok(s.includes("PUNTO DEL SERVIDOR") && s.includes("AVISO DEL SERVIDOR") && s.includes("RENGLÓN DEL SERVIDOR"));
  // Del stock, los costos y la deuda que vienen al lado no sale nada.
  assert.doesNotMatch(s, /GALLETITAS|YERBA|ACEITE|4\.100|Quedan en negativo/);
  for (const ruta of ["components/finanzas/pagos/HojaDeAnular.jsx", "components/compras-proveedor/PedidoRecibido.jsx"]) {
    assert.doesNotMatch(codigo(ruta), /\.stock\b|\.costos\b|\.deuda\b|\.salteados\b|\.negativo\b|vistaDeLaAnulacionParaLaPantalla/, ruta);
  }
});

test("el botón está apagado sin motivo y prendido con motivo", () => {
  assert.match(boton(hoja({ previa: previa(), motivo: "" }), "Anular recepción"), /disabled=""/);
  assert.match(boton(hoja({ previa: previa(), motivo: "  " }), "Anular recepción"), /disabled=""/);
  assert.doesNotMatch(boton(hoja({ previa: previa(), motivo: "se cargó dos veces" }), "Anular recepción"), /disabled/);
});

test("confirmar es el POST a la MISMA ruta, con el motivo", async () => {
  const llamadas = [];
  const f = async (url, opciones) => {
    llamadas.push({ url, opciones });
    return { ok: true, json: async () => ({ ok: true }) };
  };
  await confirmarAnulacion("/api/compras-proveedor/recepcion/anular/245", "se cargó dos veces", f);
  assert.equal(llamadas[0].url, "/api/compras-proveedor/recepcion/anular/245");
  assert.equal(llamadas[0].opciones.method, "POST");
  assert.deepEqual(JSON.parse(llamadas[0].opciones.body), { motivo: "se cargó dos veces" });
});

test("la hoja devuelve la huella de la vista previa: el servidor la compara con el pedido bloqueado", async () => {
  const llamadas = [];
  const f = async (url, opciones) => {
    llamadas.push(JSON.parse(opciones.body));
    return { ok: true, json: async () => ({ ok: true }) };
  };
  const huella = { pedido: [245, "RECIBIDO", null], stock: [[9, 12, 2]] };
  await confirmarAnulacion("/api/compras-proveedor/recepcion/anular/245", "duplicada", f, { huella });
  assert.deepEqual(llamadas[0], { motivo: "duplicada", huella });
  // Y el componente la toma de la vista previa, no de otro lado.
  const fuente = fs.readFileSync(new URL("../finanzas/pagos/HojaDeAnular.jsx", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  assert.match(fuente, /confirmarAnulacion\(url, motivo, fetch, \{ huella: previa\?\.huella \}\)/);
});

test("con pagos no se ofrece el botón: se muestra el motivo del servidor", () => {
  const p = conPagos();
  const s = hoja({ previa: p, motivo: "x" });
  assert.equal(boton(s, "Anular recepción"), null);
  assert.ok(s.includes(p.motivoBloqueo) && /anulá primero el pago/.test(p.motivoBloqueo));
  assert.doesNotMatch(s, new RegExp(ROTULO_QUE_VA_A_PASAR));
});

// ── DESPUÉS DE ANULAR: "ANULADA" EN EL TONO DE PELIGRO ──────────────────

test("anulada: 'Anulada' en el tono de peligro, quién, cuándo y por qué, y sin botones", () => {
  const cuenta = { id: 9, ...estadoDeCuenta({ total: 4100, pagos: [], anuladaEn: ANULACION.en }), rotuloEstado: "Anulada", anulacion: { en: ANULACION.en, porId: 4, motivo: ANULACION.motivo } };
  const s = recibido({ pedido: { ...PEDIDO, estado: "ANULADO", recepcionAnuladaEn: ANULACION.en }, anulacion: ANULACION, cuentaPorPagar: cuenta, permisos: ["*"] });
  assert.equal(cuantas(s, 'sunmi-badge-danger'), 2, "la recepción y su cuenta, las dos en peligro");
  assert.ok(/sunmi-badge-danger[^"]*"\s*>Anulada<\/span>/.test(s.replace(/\s+/g, " ")), "la etiqueta Anulada, en peligro");
  assert.doesNotMatch(s, /sunmi-badge-success/, "nada en verde");
  assert.ok(s.includes("Anulada por Emanuel el ") && s.includes(" · Motivo: se cargó dos veces"), s);
  assert.doesNotMatch(s, /<button[^>]*>(?!Ver en Finanzas)[^<]*<\/button>/, "sin botones de acción");
});

test("el gasto anulado también en el tono de peligro, no en verde", () => {
  const g = {
    id: 31, concepto: "Internet Fibra", categoria: { id: 1, nombre: "Servicios" }, local: { id: 2, nombre: "Casiano" }, fecha: "2026-12-01", archivos: [],
    ...estadoDeCuenta({ total: 45800, pagos: [] }), pagado: 0, saldo: 0, estado: "PAGADA", sinPago: true, rotuloEstado: "Anulado",
    anulacion: { en: ANULACION.en, porId: 4, motivo: "se cargó dos veces", porNombre: "Emanuel" },
  };
  const s = html(React.createElement(DetalleGasto, { datos: { gasto: g, pagos: [], medios: [] }, onCambio: () => {} })).replace(/\s+/g, " ");
  assert.ok(/sunmi-badge-danger[^"]*"\s*>Anulado<\/span>/.test(s), s.slice(0, 600));
  assert.doesNotMatch(s, /sunmi-badge-success/);
  // Y el vigente sigue en el tono de su estado.
  const v = html(React.createElement(DetalleGasto, { datos: { gasto: { ...g, anulacion: null, sinPago: false }, pagos: [], medios: [] }, onCambio: () => {} }));
  assert.match(v, /sunmi-badge-success/);
});
