// CANDADO: ANULAR UN GASTO, UN PAGO DE GASTO O UN PAGO A PROVEEDOR DESDE LA
// PANTALLA (2026-12-06).
//
//   node --import ./scripts/alias-loader.mjs --test components/finanzas/pagos/anularDesdeLaPantalla.test.mjs
//
// La regla de anular vive en el servidor y está probada contra Postgres en
// `scripts/pruebas-db/anularGastosYPagos.mjs` —que además pasa la vista previa
// REAL de la ruta por `avisosDeTesoreria` y `puntosDeLaPrevia`, y anula por las
// rutas como lo hace la pantalla—. Acá se afirma lo que DIBUJA la pantalla,
// renderizando las piezas de verdad, y que no calcula nada.
//
// Las formas de los datos son las del servidor: la previa es la respuesta de
// `respuestaDePrevia` (lib/finanzas/rutaDeAnulacion.js) sobre `armarPlan`, y un
// pago anulado es `serializarPagoGasto` / `serializarPago` con
// `conNombreDeQuienAnulo`. El aviso de Tesorería tiene el texto que arma
// `avisoDeTesoreria`.
//
// Todo lo que lee código lo lee SIN COMENTARIOS (regla 5 de CLAUDE.md).

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import DetalleGasto from "../gastos/DetalleGasto.jsx";
import DetalleCuentaPorPagar, { RenglonDePago, resumenDelPago, textoDeLaAnulacion } from "./DetalleCuentaPorPagar.jsx";
import {
  ROTULO_MOTIVO,
  ROTULO_QUE_VA_A_PASAR,
  VistaHojaDeAnular,
  avisosDeTesoreria,
  confirmarAnulacion,
  hayMotivo,
  leerVistaPrevia,
  puntosDeLaPrevia,
} from "./HojaDeAnular.jsx";
import { estadoDeCuenta } from "@/lib/finanzas/pagosProveedores";

const html = (el) => renderToStaticMarkup(el);
const codigo = (ruta) =>
  fs.readFileSync(ruta, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");

// ── LOS DATOS, CON LA FORMA DEL SERVIDOR ────────────────────────────────

const ANULACION = { en: "2026-12-06T17:32:00.000Z", porId: 4, motivo: "se cargó dos veces", movimientoAnulacionId: 901, porNombre: "Emanuel" };
const pago = (id, extra = {}) => ({
  id,
  monto: 20000,
  fecha: "2026-12-05T13:42:00.000Z",
  medio: "EFECTIVO",
  rotuloMedio: "Efectivo",
  origen: { id: 2, nombre: "Casiano Casas" },
  usuario: { id: 1, nombre: "Lucía" },
  turnoId: 633,
  cajaMovimientoId: 800 + id,
  nota: null,
  anulacion: null,
  ...extra,
});
const gasto = (extra = {}) => ({
  id: 31,
  anulacion: null,
  concepto: "Internet Fibra",
  categoria: { id: 1, nombre: "Servicios", activa: true },
  local: { id: 2, nombre: "Casiano Casas" },
  fecha: "2026-12-01",
  archivos: [],
  ...estadoDeCuenta({ total: 45800, pagos: [{ monto: 20000 }] }),
  sinPago: false,
  ...extra,
});
const cuenta = {
  id: 12,
  proveedor: { nombre: "Arcor" },
  pedidoProveedorId: 245,
  localGasto: { id: 2, nombre: "Casiano Casas" },
  ...estadoDeCuenta({ total: 100000, pagos: [{ monto: 20000 }] }),
  rotuloEstado: "Parcial",
  vencimientoProveedor: null,
  fechaPrevistaPago: null,
};

const detalleGasto = (datos) => html(React.createElement(DetalleGasto, { datos: { gasto: gasto(), pagos: [], medios: [], ...datos }, onCambio: () => {} }));
const detalleCuenta = (datos) => html(React.createElement(DetalleCuentaPorPagar, { datos: { cuenta, pagos: [], medios: [], ...datos }, onCambio: () => {} }));
const cuenta_ = (s, t) => s.split(t).length - 1;

const AVISO = "Esta caja ya fue verificada por Tesorería el 05/12/2026 21:10 por Ana. Al anular, el esperado pasa de $ 3.000,00 a $ 23.000,00 y la diferencia de la verificación de sin diferencia a faltante $ 20.000,00.";
/** La vista previa como la devuelve la ruta: `{ ok, anulable, codigo, motivoBloqueo, ...plan, pago, cuenta }`. */
function previa({ tesoreria = false, anulable = true } = {}) {
  const renglones = [
    "Se anula el pago #7 de $ 20.000,00. No se borra: queda marcado como anulado.",
    "La deuda con Arcor pasa de $ 80.000,00 a $ 100.000,00.",
    "Vuelven $ 20.000,00 a la caja del turno #633, que ya cerró: el ingreso va en ese turno.",
  ];
  const caja = {
    turnoId: 633,
    turnoCerrado: true,
    monto: 20000,
    pagoIds: [7],
    cierre: null,
    filas: [],
    tesoreria: tesoreria ? { verificacionId: 55, verificadaEn: "2026-12-05T21:10:00.000Z", verificadaPor: "Ana", aviso: AVISO } : null,
    renglones: [renglones[2]],
  };
  if (!anulable) {
    return {
      ok: true, anulable: false, codigo: "SIN_PERMISO_TURNO_CERRADO",
      motivoBloqueo: "El pago salió de una caja ya cerrada: hace falta el permiso de corregir un turno cerrado.",
      tipo: "PROVEEDOR", gastoEntero: false, pagos: [], saldoAntes: 80000, saldoDespues: 100000, cajas: [], renglones: [],
    };
  }
  return {
    ok: true, anulable: true, codigo: "OK", motivoBloqueo: null,
    tipo: "PROVEEDOR", gastoEntero: false,
    pagos: [{ id: 7, monto: 20000, medio: "EFECTIVO", fecha: "2026-12-05T13:42:00.000Z", turnoId: 633, salioDeUnaCaja: true }],
    // Números que NO aparecen en los renglones: si la pantalla los formateara,
    // se vería (ver "no recalcula").
    saldoAntes: 80000.01,
    saldoDespues: 99999.99,
    cajas: [caja],
    renglones: tesoreria ? [...renglones, AVISO] : renglones,
    pago: { id: 7, monto: 20000, medio: "EFECTIVO", fecha: "2026-12-05T13:42:00.000Z", turnoId: 633, anuladoEn: null },
    cuenta: { id: 12, compra: 245, proveedor: "Arcor", localId: 2, total: 100000 },
  };
}
const hoja = (props) =>
  html(React.createElement(VistaHojaDeAnular, { titulo: "Anular pago", textoConfirmar: "Anular pago", resumen: "Efectivo · $20.000,00 · 05/12/2026 10:42 · turno #633", onCerrar: () => {}, onConfirmar: () => {}, ...props }));
/** El `<button>` cuyo texto es `texto`, con sus atributos. */
const boton = (s, texto) => {
  const m = s.match(new RegExp(`<button[^>]*>${texto}</button>`));
  return m ? m[0] : null;
};

// ── LOS BOTONES: SOLO CON PERMISO Y EN LO NO ANULADO ────────────────────

test("gasto: con puedePagar, 'Anular gasto' y un 'Anular este pago' por pago VIGENTE; el anulado no lo tiene", () => {
  const s = detalleGasto({ puedeEscribir: true, puedePagar: true, pagos: [pago(7), pago(8)], pagosAnulados: [pago(9, { anulacion: ANULACION })] });
  assert.equal(cuenta_(s, ">Anular gasto</button>"), 1);
  assert.equal(cuenta_(s, ">Anular este pago</button>"), 2, "uno por cada vigente, ninguno para el anulado");
  // Botones de verdad, de peligro del tema: contorno y texto, sin fondo propio.
  const b = boton(s, "Anular gasto");
  assert.ok(b && /sunmi-border-danger/.test(b) && /sunmi-text-danger/.test(b) && /w-full/.test(b), b);
});

test("gasto: sin el permiso (o sin operar la ubicación) no hay ningún botón de anular", () => {
  for (const extra of [{ puedeEscribir: true, puedePagar: false }, { puedeEscribir: false, puedePagar: false }]) {
    const s = detalleGasto({ ...extra, pagos: [pago(7)] });
    assert.doesNotMatch(s, /Anular gasto|Anular este pago/, JSON.stringify(extra));
  }
});

test("gasto anulado: marcado con quién, cuándo y por qué, sus pagos anulados a la vista, y sin botones", () => {
  // Así lo manda el servidor: `puedePagar` en false (`puedePagarElGasto`) y `sinPago`.
  const g = gasto({ anulacion: ANULACION, sinPago: true, rotuloEstado: "Anulado", pagado: 0, saldo: 0, estado: "PAGADA" });
  const s = detalleGasto({ gasto: g, puedeEscribir: true, puedePagar: false, pagosAnulados: [pago(7, { anulacion: ANULACION })] });
  assert.ok(s.includes(textoDeLaAnulacion(ANULACION)), s);
  assert.ok(s.includes(">PAGOS<") && s.includes("Efectivo · ANULADO"), "los pagos anulados de un gasto anulado se siguen viendo");
  assert.doesNotMatch(s, /Anular gasto|Anular este pago|Registrar pago/);
  // Aunque el servidor dijera puedePagar, un gasto anulado no ofrece anular.
  assert.doesNotMatch(detalleGasto({ gasto: g, puedePagar: true, pagosAnulados: [pago(7, { anulacion: ANULACION })] }), /Anular gasto|Anular este pago/);
});

test("pagos a proveedores: 'Anular este pago' por pago vigente con puedePagar, nada sin él, nada en el anulado", () => {
  const s = detalleCuenta({ puedeEscribir: true, puedePagar: true, pagos: [pago(7)], pagosAnulados: [pago(9, { anulacion: ANULACION })] });
  assert.equal(cuenta_(s, ">Anular este pago</button>"), 1);
  assert.ok(s.includes("Efectivo · ANULADO") && s.includes(textoDeLaAnulacion(ANULACION)));
  // Una cuenta saldada también se anula: el botón no depende del saldo.
  assert.equal(cuenta_(detalleCuenta({ puedePagar: true, cuenta: { ...cuenta, estado: "PAGADA" }, pagos: [pago(7)] }), ">Anular este pago</button>"), 1);
  assert.doesNotMatch(detalleCuenta({ puedeEscribir: true, puedePagar: false, pagos: [pago(7)] }), /Anular este pago/);
});

// ── LA HOJA MUESTRA LO QUE DEVUELVE EL SERVIDOR ─────────────────────────

test("la hoja: título, resumen, 'QUÉ VA A PASAR' con los renglones del servidor tal cual, motivo y botón", () => {
  const p = previa();
  const s = hoja({ previa: p });
  for (const r of p.renglones) assert.ok(s.includes(`<span>${r}</span>`), r);
  assert.ok(s.includes(`>${ROTULO_QUE_VA_A_PASAR}<`));
  assert.ok(s.includes("Efectivo · $20.000,00 · 05/12/2026 10:42 · turno #633"));
  assert.ok(s.includes(`>${ROTULO_MOTIVO}<`) && s.includes(`aria-label="${ROTULO_MOTIVO}"`));
  assert.ok(s.includes(">Cerrar</button>"), "Cerrar a la derecha del título, el del kit");
  const b = boton(s, "Anular pago");
  assert.ok(b && /sunmi-btn-red/.test(b) && /w-full/.test(b), `fondo de peligro del tema, a lo ancho: ${b}`);
});

test("NO RECALCULA: los números de la previa que no vienen redactados no aparecen; la pieza no importa reglas ni formatos de dinero", () => {
  const s = hoja({ previa: previa() });
  assert.ok(!s.includes("99.999,99") && !s.includes("80.000,01"), "saldoAntes / saldoDespues no se formatean en la pantalla");
  const fuente = codigo("components/finanzas/pagos/HojaDeAnular.jsx");
  assert.doesNotMatch(fuente, /formatearMoneda|estadoDeCuenta|anulacionDePagos|saldoAntes|saldoDespues|\.monto\b/);
});

test("el botón está apagado sin motivo (o con solo espacios) y prendido con motivo", () => {
  assert.match(boton(hoja({ previa: previa(), motivo: "" }), "Anular pago"), /disabled=""/);
  assert.match(boton(hoja({ previa: previa(), motivo: "   " }), "Anular pago"), /disabled=""/);
  assert.doesNotMatch(boton(hoja({ previa: previa(), motivo: "error de carga" }), "Anular pago"), /disabled/);
  assert.deepEqual(["", "  ", "x"].map(hayMotivo), [false, false, true]);
});

test("el aviso de Tesorería aparece solo cuando el servidor lo manda, aparte y sin repetirse en los puntos", () => {
  const sin = hoja({ previa: previa() });
  assert.doesNotMatch(sin, /Tesorería/);
  const con = hoja({ previa: previa({ tesoreria: true }) });
  assert.equal(cuenta_(con, AVISO), 1, "una sola vez");
  assert.ok(con.includes("sunmi-btn-warning-soft"), "en tono de advertencia, con la pieza de aviso");
  assert.ok(!con.includes(`<span>${AVISO}</span>`), "no queda entre los puntos");
  assert.deepEqual(avisosDeTesoreria(previa({ tesoreria: true })), [AVISO]);
  assert.deepEqual(puntosDeLaPrevia(previa({ tesoreria: true })), previa().renglones);
});

test("si la vista previa dice que no se puede, no se ofrece el botón ni el motivo, y se dice por qué", () => {
  const p = previa({ anulable: false });
  const s = hoja({ previa: p, motivo: "algo" });
  assert.equal(boton(s, "Anular pago"), null);
  assert.ok(!s.includes(ROTULO_MOTIVO) && !s.includes(ROTULO_QUE_VA_A_PASAR));
  assert.ok(s.includes(p.motivoBloqueo) && s.includes("sunmi-btn-danger-soft"));
  // Mientras carga, tampoco: el botón nace de una previa que dijo que sí.
  assert.equal(boton(hoja({ previa: null, cargando: true }), "Anular pago"), null);
});

// ── CONFIRMAR LLAMA A LA RUTA CON EL MOTIVO ─────────────────────────────

test("la vista previa es un GET a la ruta; confirmar es el POST a la MISMA ruta con el motivo", async () => {
  const llamadas = [];
  const f = async (url, op) => {
    llamadas.push({ url, ...op });
    return { ok: true, json: async () => ({ ok: true, aplicado: op.method === "POST" }) };
  };
  const url = "/api/finanzas/pagos-proveedores/12/pagos/7/anular";
  await leerVistaPrevia(url, f);
  const r = await confirmarAnulacion(url, "pagado dos veces", f);
  assert.equal(r.aplicado, true);
  assert.deepEqual(llamadas.map((l) => [l.url, l.method ?? "GET", l.body ?? null, l.credentials]), [
    [url, "GET", null, "include"],
    [url, "POST", JSON.stringify({ motivo: "pagado dos veces" }), "include"],
  ]);
  // Un rechazo del servidor llega con sus palabras.
  const no = async () => ({ ok: false, json: async () => ({ ok: false, error: "Ya está anulado." }) });
  await assert.rejects(confirmarAnulacion(url, "x", no), /Ya está anulado\./);
});

test("cada botón abre la hoja apuntada a SU ruta: gasto, pago de gasto y pago a proveedor", () => {
  const g = codigo("components/finanzas/gastos/DetalleGasto.jsx");
  assert.match(g, /`\/api\/finanzas\/gastos\/\$\{gasto\.id\}\/anular`/);
  assert.match(g, /`\/api\/finanzas\/gastos\/\$\{gasto\.id\}\/pagos\/\$\{p\.id\}\/anular`/);
  const c = codigo("components/finanzas/pagos/DetalleCuentaPorPagar.jsx");
  assert.match(c, /`\/api\/finanzas\/pagos-proveedores\/\$\{cuenta\.id\}\/pagos\/\$\{anulando\.id\}\/anular`/);
  // Y al anular, la pantalla recarga lo del servidor (Pagado, Saldo, estado).
  for (const f of [g, c]) assert.match(f, /onAnulado=\{\(\) => \{\s*setAnulando\(null\);\s*onCambio\?\.\(\);/);
});

// ── DESPUÉS DE ANULAR ───────────────────────────────────────────────────

test("el pago anulado sigue en la lista: '· ANULADO' junto al medio y 'Anulado por … el … · Motivo: …'", () => {
  const s = html(React.createElement(RenglonDePago, { pago: pago(7, { anulacion: ANULACION }) }));
  assert.ok(s.includes(">Efectivo · ANULADO<"), s);
  assert.ok(s.includes(">Anulado por Emanuel el 06/12/2026 14:32 · Motivo: se cargó dos veces<"), s);
  // El vigente no dice nada de eso.
  assert.doesNotMatch(html(React.createElement(RenglonDePago, { pago: pago(7) })), /ANULADO|Anulado por/);
  assert.equal(resumenDelPago(pago(7)), "Efectivo · $20.000,00 · 05/12/2026 10:42 · turno #633");
});

test("el texto falso de DetalleGasto ya no está", () => {
  const crudo = fs.readFileSync("components/finanzas/gastos/DetalleGasto.jsx", "utf8");
  assert.ok(!crudo.includes("No hay editar, eliminar ni anular"), "decía que la API no tenía anular");
});
