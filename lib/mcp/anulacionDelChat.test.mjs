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
import { MOTIVO_SALTEO, CREA_EN_EL_ORIGEN, productosEnElOrigen, renglonesDeLaCancelacion, avisosDeLosRenglones } from "../transferencias/renglonesDeLaCancelacion.js";
import { mismaHuella } from "./deshacerDelChat.js";

const RAIZ = path.resolve(import.meta.dirname, "../..");
const leer = (r) => fs.readFileSync(path.join(RAIZ, r), "utf8");
// La de los candados (2026-12-07): la de una línea se comía todo lo que seguía
// a un "https://" adentro de un string, y con él el código de esa línea.
import { sinComentarios } from "../../scripts/test/sinComentarios.mjs";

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
  // Desde el 2026-12-05 la anulación SÍ revierte los puntos, y el texto lo
  // arma el servidor (`avisosDeLaAnulacion.js`): la previsualización lo
  // devuelve tal cual. Antes este candado afirmaba que no los tocaba.
  const renglon = "Puntos de Ana: se le descuentan los 15 puntos que sumó con esta venta. Su saldo pasa de 40 a 25.";
  assert.deepEqual(puntosDeLaAnulacion({ puntos: { renglones: [renglon] } }), [renglon]);
  assert.deepEqual(puntosDeLaAnulacion({ puntos: { renglones: [] } }), ["No toca puntos: la venta no sumó ni usó puntos."]);
  assert.doesNotMatch(sinComentarios(leer("lib/pos-ventas/reversionVenta.js")), /puntosOriginal: null,/, "la anulación volvió a no tocar los puntos");
});

test("los puntos y el aviso de Tesorería van al final de 'Al anular:', como en el panel", () => {
  const conTodo = {
    ...ABIERTO_EFECTIVO,
    puntos: { renglones: ["Puntos de Ana: x."], clientes: [] },
    tesoreria: { verificacionId: 3, aviso: "Esta caja ya fue verificada por Tesorería el …" },
  };
  const r = renglonesDelPanelDeAnular(conTodo);
  assert.deepEqual(r.slice(-2), ["Puntos de Ana: x.", "Esta caja ya fue verificada por Tesorería el …"]);
  // El panel los dibuja desde el MISMO campo del preview, sin armarlos.
  const panel = sinComentarios(leer("components/reportes-ventas/PanelAnularVenta.jsx"));
  assert.match(panel, /preview\.puntos\?\.renglones/);
  assert.match(panel, /preview\.tesoreria\?\.aviso/);
});

test("la huella de anular cambia si cambian los puntos o la verificación de Tesorería", () => {
  const conPuntos = { ...CERRADO, puntos: { clientes: [{ clienteId: 4, neto: 15, saldoAntes: 40 }] }, tesoreria: null };
  const h = huellaDeLaAnulacion(5, 3, conPuntos);
  assert.ok(!mismaHuella(h, huellaDeLaAnulacion(5, 3, { ...conPuntos, puntos: { clientes: [{ clienteId: 4, neto: 15, saldoAntes: 10 }] } })), "el cliente gastó puntos");
  assert.ok(!mismaHuella(h, huellaDeLaAnulacion(5, 3, { ...conPuntos, tesoreria: { verificacionId: 8 } })), "Tesorería verificó en el medio");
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

// Hasta la tanda 8 (2026-12-07) el producto que faltaba en el origen se
// salteaba (FALTA_EN_EL_ORIGEN) y su mercadería no volvía a ningún lado. Ahora
// NO se saltea: se marca qué falta —el producto entero o solo su fila de stock—
// y la cancelación lo crea con el alta de la recepción. Lo que se sigue
// salteando es lo que no tiene qué devolver.
test("renglonesDeLaCancelacion saltea sin cantidad y la cantidad ilegible, y marca lo que falta en el origen para crearlo", async () => {
  // Lo que devuelve la base, con la forma del `include` de `productosDelLocalPorBase`.
  const pedidas = [];
  const db = {
    productoLocal: {
      findMany: async ({ where }) => {
        pedidas.push(where);
        return [{ id: 500, baseId: 100, stock: [{ id: 1 }] }, { id: 700, baseId: 300, stock: [] }];
      },
    },
  };
  const linea = (id, baseId, extra) => ({ id, cantidad: 2, recibido: null, unidadEnviada: "UNIDAD", sueltosPorUnidadCongelado: null, producto: { base: { id: baseId, nombre: `P${baseId}`, factor_pack: 1 } }, ...extra });
  const t = {
    origenId: 1,
    detalle: [linea(1, 100), linea(2, 100, { cantidad: 0 }), linea(3, 200), linea(4, 300)],
  };
  const r = renglonesDeLaCancelacion(t, await productosEnElOrigen(db, t));
  assert.deepEqual(pedidas, [{ localId: 1, baseId: { in: [100, 200, 300] } }], "una sola lectura, del origen, para todos los renglones");
  assert.deepEqual(
    r.map((x) => [x.detalleId, x.saltea, x.creaEnElOrigen, x.productoOrigenId]),
    [
      [1, null, null, 500],
      [2, MOTIVO_SALTEO.SIN_CANTIDAD, null, null],
      [3, null, CREA_EN_EL_ORIGEN.PRODUCTO, null],
      [4, null, CREA_EN_EL_ORIGEN.STOCK, 700],
    ]
  );
  assert.equal(r[0].unidades, 2);
  assert.equal(r[2].unidades, 2, "el que falta en el origen vuelve con sus unidades");
  assert.ok(!("FALTA_EN_EL_ORIGEN" in MOTIVO_SALTEO), "volvió el salteo del producto que falta en el origen");
  // Y la vista previa los nombra: el que se crea, sí; el sin cantidad, no.
  const avisos = avisosDeLosRenglones(r);
  assert.equal(avisos.length, 2);
  assert.match(avisos[0], /^P200: el producto no existe en el origen: se crea/);
  assert.match(avisos[1], /^P300: el producto no tiene fila de stock en el origen: se crea/);
});

test("la cancelación decide con renglonesDeLaCancelacion, no con un bucle propio, y crea con el alta de la recepción", () => {
  const motor = sinComentarios(leer("lib/transferencias/cancelarRemito.js"));
  assert.match(motor, /const enElOrigen = await productosEnElOrigen\(tx, t\);\s*const renglones = renglonesDeLaCancelacion\(t, enElOrigen\);[\s\S]*?for \(const r of renglones\) \{\s*if \(r\.saltea\) continue;/);
  assert.match(motor, /if \(r\.creaEnElOrigen\) \{[\s\S]*?asegurarProductoEnElLocal\(tx, \{ localId: t\.origenId, producto: r\.producto, conStock: true, existentes: enElOrigen, nuevas \}\)/);
  for (const archivo of ["lib/transferencias/cancelarRemito.js", "app/api/transferencias/cancelar/route.js"]) {
    const src = sinComentarios(leer(archivo));
    assert.doesNotMatch(src, /fisicasEnviadasDe/, `${archivo} volvió a calcular las físicas por su cuenta`);
    assert.doesNotMatch(src, /productoLocal\.(findUnique|create)/, `${archivo} volvió a resolver o crear el producto del origen por su cuenta`);
  }
  // La vista previa de la pantalla lista los renglones con la misma pieza.
  assert.match(sinComentarios(leer("app/api/transferencias/cancelar/route.js")), /resumenDeLaCancelacion\(t, avisosDeLosRenglones\(renglones\)\)/);
  // Y la herramienta lee la misma pieza.
  assert.match(sinComentarios(leer("lib/mcp/herramientasAnulacion.js")), /renglonesDeLaCancelacion\(t, await productosEnElOrigen\(ctx\.db, t\)\)/);
});
