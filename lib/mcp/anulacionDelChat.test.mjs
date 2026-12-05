// lib/mcp/anulacionDelChat.test.mjs
//
// Las piezas puras de la previsualización de las herramientas de anular con
// compensación (tanda 7, 2026-12-05), y la regla única de qué renglón vuelve
// al cancelar una transferencia.
//
// Los fixtures salen de lo que devuelven las rutas de verdad: el GET de
// `pos-ventas/venta/[id]/anular` (`impactoEnArqueo` + `cierreDelTurnoOriginal`
// de `ajusteDelCierrePorAnulacion`) y el GET de `proveedores/listas/[id]/
// revertir` (`respuestaDePrevia`). La prueba contra la base —que la
// previsualización dice lo mismo que la pantalla y que confirmar hace lo mismo
// que el botón— es `scripts/pruebas-db/mcpAnulaciones.mjs`.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  cuentaCorrienteDeLaAnulacion,
  diferenciaEnPalabras,
  huellaDeLaAnulacion,
  huellaDeLaCancelacion,
  huellaDeLaReversionDeLista,
  huellaDelBorradoDeConteo,
  puntosDeLaAnulacion,
  renglonesDelPanelDeAnular,
} from "./anulacionDelChat.js";
import { MOTIVO_SALTEO, renglonesDeLaCancelacion } from "../transferencias/renglonesDeLaCancelacion.js";
import { mismaHuella } from "./deshacerDelChat.js";

const RAIZ = path.resolve(import.meta.dirname, "../..");
const leer = (r) => fs.readFileSync(path.join(RAIZ, r), "utf8");
const sinComentarios = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

// ── EL PANEL DE ANULAR ─────────────────────────────────────────────────────

const ABIERTO_EFECTIVO = { anulable: true, turnoOriginalCerrado: false, arqueo: { contabaEnArqueo: true, deltaEsperado: -1500, deltaEfectivo: -1500, medios: [{ medio: "EFECTIVO", monto: 1500 }] }, cierreDelTurnoOriginal: null };
const ABIERTO_TARJETA = { ...ABIERTO_EFECTIVO, arqueo: { contabaEnArqueo: true, deltaEsperado: -1500, deltaEfectivo: 0, medios: [{ medio: "DEBITO", monto: 1500 }] } };
const CON_REMITO = { anulable: false, turnoOriginalCerrado: null, arqueo: { contabaEnArqueo: false, deltaEsperado: 0, deltaEfectivo: 0, medios: [] }, cierreDelTurnoOriginal: null };
const CERRADO = {
  anulable: true,
  turnoOriginalCerrado: true,
  arqueo: ABIERTO_EFECTIVO.arqueo,
  cierreDelTurnoOriginal: { turnoId: 9, efectivoAnulado: 1500, esperadoAntes: 10000, esperadoDespues: 8500, contado: 9800, diferenciaAntes: -200, diferenciaDespues: 1300 },
};

test("los renglones de 'Al anular:' son los del panel, rama por rama", () => {
  const base = [
    "El stock vuelve al local. La venta deja de contar para reportes y estadísticas.",
    "El ticket conserva su número y queda marcado como anulado.",
  ];
  assert.deepEqual(renglonesDelPanelDeAnular(ABIERTO_EFECTIVO), [...base, "El efectivo esperado de la caja BAJA $ 1.500,00."]);
  assert.deepEqual(renglonesDelPanelDeAnular(ABIERTO_TARJETA), [...base, "El efectivo esperado no se mueve: la venta no se cobró en efectivo."]);
  assert.deepEqual(renglonesDelPanelDeAnular(CON_REMITO), [...base, "El arqueo no se mueve: esta venta no contaba para el esperado."]);
  assert.deepEqual(renglonesDelPanelDeAnular(CERRADO), [
    ...base,
    "El turno de esta venta ya está CERRADO. La anulación se refleja en ese cierre, no en la caja de hoy.",
    "Su efectivo esperado BAJA $ 1.500,00: de $ 10.000,00 a $ 8.500,00.",
    "La diferencia de su cierre pasa de faltante $ 200,00 a sobrante $ 1.300,00. Lo que se contó al cerrar no cambia.",
  ]);
  const sinConteo = { ...CERRADO, cierreDelTurnoOriginal: { ...CERRADO.cierreDelTurnoOriginal, contado: null, efectivoAnulado: 0 } };
  assert.deepEqual(renglonesDelPanelDeAnular(sinConteo).slice(3), [
    "Su efectivo esperado no se mueve: la venta no se cobró en efectivo.",
    "Ese turno se cerró sin conteo: no hay diferencia que recalcular.",
  ]);
  assert.equal(diferenciaEnPalabras(0.001), "sin diferencia");
});

test("cada texto del panel de la pantalla está en la previsualización (si el panel cambia, esto se pone rojo)", () => {
  const panel = leer("components/reportes-ventas/PanelAnularVenta.jsx");
  const mio = sinComentarios(leer("lib/mcp/anulacionDelChat.js"));
  for (const frase of [
    "El stock vuelve al local. La venta deja de contar para reportes y estadísticas.",
    "El ticket conserva su número y queda marcado como anulado.",
    "El turno de esta venta ya está CERRADO. La anulación se refleja en ese cierre, no en la caja de hoy.",
    "El arqueo no se mueve: esta venta no contaba para el esperado.",
    "Ese turno se cerró sin conteo: no hay diferencia que recalcular.",
    "Lo que se contó al cerrar no cambia.",
  ]) {
    assert.ok(panel.includes(frase), `el panel ya no dice: ${frase}`);
    assert.ok(mio.includes(frase), `la previsualización no dice: ${frase}`);
  }
});

test("cuenta corriente y puntos dicen lo que hace la ruta", () => {
  const cliente = { nombre: "Ana" };
  assert.match(cuentaCorrienteDeLaAnulacion({ esFiado: true, cliente, total: 2000 }), /Ana.*baja \$ 2\.000,00/);
  assert.match(cuentaCorrienteDeLaAnulacion({ esFiado: false, cliente, total: 2000 }), /No toca/);
  assert.match(cuentaCorrienteDeLaAnulacion({ esFiado: true, cliente: null, total: 2000 }), /No toca/);
  // La anulación pasa `puntosOriginal: null`: no emite movimientos de puntos.
  assert.match(puntosDeLaAnulacion({ cliente }, 15), /15 punto\(s\).*NO se descuentan/);
  assert.match(puntosDeLaAnulacion({ cliente }, 0), /no le sumó puntos/);
  assert.match(puntosDeLaAnulacion({ cliente: null }, 15), /sin cliente|no tiene cliente/);
  assert.match(sinComentarios(leer("lib/pos-ventas/reversionVenta.js")), /puntosOriginal: null,/, "la anulación dejó de pasar puntosOriginal null: revisá puntosDeLaAnulacion");
});

// ── LAS HUELLAS ────────────────────────────────────────────────────────────

test("la huella de anular cambia si cambia la versión, el turno o el cierre; no por el orden de las claves", () => {
  const h = huellaDeLaAnulacion(5, 3, CERRADO);
  assert.ok(mismaHuella(h, huellaDeLaAnulacion(5, 3, JSON.parse(JSON.stringify(CERRADO)))));
  assert.ok(!mismaHuella(h, huellaDeLaAnulacion(5, 4, CERRADO)), "otra versión");
  assert.ok(!mismaHuella(h, huellaDeLaAnulacion(5, 3, { ...CERRADO, turnoOriginalCerrado: false, cierreDelTurnoOriginal: null })), "el turno se abrió/cerró");
  assert.ok(!mismaHuella(h, huellaDeLaAnulacion(5, 3, { ...CERRADO, cierreDelTurnoOriginal: { ...CERRADO.cierreDelTurnoOriginal, contado: 9900 } })), "el cierre cambió");
});

test("la huella de cancelar cambia si se carga un recibido, cambia el estado o un renglón pasa a saltearse", () => {
  const t = { id: 7, estado: "Enviada", detalle: [{ id: 1, recibido: null }, { id: 2, recibido: null }] };
  const r = [{ detalleId: 1, unidades: 6, saltea: null }, { detalleId: 2, unidades: null, saltea: MOTIVO_SALTEO.FALTA_EN_EL_ORIGEN }];
  const h = huellaDeLaCancelacion({ venta: null }, t, r);
  assert.ok(mismaHuella(h, huellaDeLaCancelacion({ venta: null }, t, r)));
  assert.ok(!mismaHuella(h, huellaDeLaCancelacion({ venta: null }, { ...t, detalle: [{ id: 1, recibido: 2 }, t.detalle[1]] }, r)));
  assert.ok(!mismaHuella(h, huellaDeLaCancelacion({ venta: null }, { ...t, estado: "Recibida" }, r)));
  assert.ok(!mismaHuella(h, huellaDeLaCancelacion({ venta: null }, t, [r[0], { ...r[1], saltea: null, unidades: 3 }])));
});

test("la huella de la lista es el resumen que compara la ruta más cada producto mostrado", () => {
  const previa = {
    importacionId: 4,
    resumen: { revierten: 2, ventasQueSeTocan: 1, omitidos: 1, sinCambios: 0 },
    items: [{ productoBaseId: 10, costoActual: 120, costoDestino: 100, ventaActual: 200, ventaDestino: 180, ubicaciones: 0 }],
    omitidos: [{ productoBaseId: 11, motivo: "TOCADO_DESPUES" }],
  };
  const h = huellaDeLaReversionDeLista(previa);
  assert.ok(mismaHuella(h, huellaDeLaReversionDeLista(JSON.parse(JSON.stringify(previa)))));
  assert.ok(!mismaHuella(h, huellaDeLaReversionDeLista({ ...previa, items: [{ ...previa.items[0], costoActual: 130 }] })), "alguien tocó el costo");
  assert.ok(!mismaHuella(h, huellaDeLaReversionDeLista({ ...previa, resumen: { ...previa.resumen, omitidos: 2 } })));
});

test("la huella del conteo mira el conteo y su ajuste, NO el stock vivo (una venta en el medio no cambia qué se deshace)", () => {
  const p = { controlId: 3, productoLocalId: 8, contadoTotal: 12, contadoEn: "2026-12-05T10:00:00.000Z", ajusteNeto: 2, stockActual: 12, stockDespues: 10 };
  const h = huellaDelBorradoDeConteo([p]);
  assert.ok(mismaHuella(h, huellaDelBorradoDeConteo([{ ...p, stockActual: 11, stockDespues: 9 }])), "vendieron uno");
  assert.ok(!mismaHuella(h, huellaDelBorradoDeConteo([{ ...p, contadoTotal: 13, contadoEn: "2026-12-05T10:05:00.000Z", ajusteNeto: 3 }])), "lo volvieron a contar");
});

// ── LA REGLA ÚNICA DE LOS RENGLONES DE LA CANCELACIÓN ──────────────────────

test("renglonesDeLaCancelacion saltea sin cantidad, la cantidad ilegible y el producto que falta en el origen", async () => {
  const productosDelOrigen = new Map([[100, { id: 500 }]]);
  const db = { productoLocal: { findUnique: async ({ where }) => productosDelOrigen.get(where.localId_baseId.baseId) ?? null } };
  const linea = (id, baseId, extra) => ({ id, cantidad: 2, recibido: null, unidadEnviada: "UNIDAD", sueltosPorUnidadCongelado: null, producto: { base: { id: baseId, nombre: `P${baseId}`, factor_pack: 1 } }, ...extra });
  const r = await renglonesDeLaCancelacion(db, {
    origenId: 1,
    detalle: [linea(1, 100), linea(2, 100, { cantidad: 0 }), linea(3, 200)],
  });
  assert.deepEqual(
    r.map((x) => [x.detalleId, x.saltea, x.productoOrigenId]),
    [
      [1, null, 500],
      [2, MOTIVO_SALTEO.SIN_CANTIDAD, null],
      [3, MOTIVO_SALTEO.FALTA_EN_EL_ORIGEN, null],
    ]
  );
  assert.equal(r[0].unidades, 2);
});

test("la ruta de cancelar decide con renglonesDeLaCancelacion, no con un bucle propio", () => {
  const ruta = sinComentarios(leer("app/api/transferencias/cancelar/route.js"));
  assert.match(ruta, /for \(const r of await renglonesDeLaCancelacion\(tx, t\)\) \{\s*if \(r\.saltea\) continue;/);
  assert.doesNotMatch(ruta, /fisicasEnviadasDe/, "la ruta volvió a calcular las físicas por su cuenta");
  assert.doesNotMatch(ruta, /productoLocal\.findUnique/, "la ruta volvió a resolver el producto del origen por su cuenta");
  // Y la herramienta lee la misma pieza.
  assert.match(sinComentarios(leer("lib/mcp/herramientasAnulacion.js")), /renglonesDeLaCancelacion\(ctx\.db, t\)/);
});
