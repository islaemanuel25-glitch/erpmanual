// lib/pos-ventas/avisosDeLaAnulacion.test.mjs
//
//   node --import ./scripts/alias-loader.mjs --test lib/pos-ventas/avisosDeLaAnulacion.test.mjs
//
// Los puntos y el aviso de Tesorería al anular una venta (2026-12-05).
//
// Los movimientos tienen la forma de `ClientePuntoMovimiento` tal como los
// escribe el alta de la venta (`pos-ventas/crear`: ACREDITACION CREDITO y
// CANJE DEBITO, correccionId 0) y la corrección completa (AJUSTE / traslado).
// La verificación tiene la forma de `formatoDeVerificacion`. La prueba contra
// la base es `scripts/pruebas-db/anulacionPuntosTesoreria.mjs`.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  CODIGOS_PUNTOS_ANULACION,
  avisoDeTesoreria,
  planDePuntosDeLaAnulacion,
  puntosDeLaVentaPorCliente,
  verificacionVigenteDeLaCaja,
} from "./avisosDeLaAnulacion.js";

const RAIZ = path.resolve(import.meta.dirname, "../..");
const sinComentarios = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

const acred = (clienteId, puntos) => ({ clienteId, direccion: "CREDITO", tipo: "ACREDITACION", puntos });
const canje = (clienteId, puntos) => ({ clienteId, direccion: "DEBITO", tipo: "CANJE", puntos });
const ajuste = (clienteId, direccion, puntos) => ({ clienteId, direccion, tipo: "AJUSTE", puntos });

test("SUMÓ PUNTOS → se descuentan, con un débito AJUSTE y la nota de la anulación", () => {
  const p = planDePuntosDeLaAnulacion({ numero: 77, movimientos: [acred(4, 15)], saldos: { 4: 40 }, nombres: { 4: "Ana" } });
  assert.equal(p.bloqueo, null);
  assert.deepEqual(p.movimientos, [{ clienteId: 4, direccion: "DEBITO", tipo: "AJUSTE", puntos: 15, nota: "Anulación de venta #77" }]);
  assert.deepEqual(p.renglones, ["Puntos de Ana: se le descuentan los 15 puntos que sumó con esta venta. Su saldo pasa de 40 a 25."]);
});

test("PAGÓ CON PUNTOS → se devuelven, con un crédito", () => {
  const p = planDePuntosDeLaAnulacion({ numero: 8, movimientos: [canje(4, 30)], saldos: { 4: 5 }, nombres: { 4: "Ana" } });
  assert.equal(p.bloqueo, null);
  assert.deepEqual(p.movimientos, [{ clienteId: 4, direccion: "CREDITO", tipo: "ACREDITACION", puntos: 30, nota: "Anulación de venta #8" }]);
  assert.match(p.renglones[0], /se le devuelven los 30 puntos que usó para pagarla\. Su saldo pasa de 5 a 35\./);
});

test("SUMÓ Y USÓ → un solo movimiento por el neto, y el renglón dice las dos cosas", () => {
  const p = planDePuntosDeLaAnulacion({ numero: 9, movimientos: [canje(4, 10), acred(4, 3)], saldos: { 4: 20 }, nombres: { 4: "Ana" } });
  assert.deepEqual(p.movimientos.map((m) => [m.direccion, m.puntos]), [["CREDITO", 7]]);
  assert.match(p.renglones[0], /descuentan los 3 puntos.*y se le devuelven los 10 puntos.*de 20 a 27/);
  // Netos iguales: nada que escribir, pero se dice.
  const cero = planDePuntosDeLaAnulacion({ numero: 9, movimientos: [canje(4, 5), acred(4, 5)], saldos: { 4: 20 }, nombres: { 4: "Ana" } });
  assert.deepEqual(cero.movimientos, []);
  assert.match(cero.renglones[0], /Su saldo queda en 20\./);
});

test("YA LOS GASTÓ → NO frena: descuenta lo que hay, el saldo queda en 0 y lo dice (decisión del 2026-12-06)", () => {
  const p = planDePuntosDeLaAnulacion({ numero: 5, movimientos: [acred(4, 15)], saldos: { 4: 6 }, nombres: { 4: "Ana" } });
  assert.equal(p.bloqueo, null, "una venta mal cargada se anula siempre");
  // El movimiento es lo realmente descontado, y desde el 2026-12-21 (AUD-61)
  // lleva además cuántos faltaron, en su columna y en la nota.
  assert.deepEqual(
    p.movimientos,
    [{ clienteId: 4, direccion: "DEBITO", tipo: "AJUSTE", puntos: 6, puntosNoDescontados: 9, nota: "Anulación de venta #5 — faltaron 9 puntos por descontar (ya usados)" }],
  );
  assert.deepEqual([p.clientes[0].descontado, p.clientes[0].noDescontado, p.clientes[0].saldoDespues], [6, 9, 0]);
  assert.deepEqual(p.renglones, ["El cliente Ana ya usó 9 de los puntos de esta venta: se descuentan 6 y su saldo queda en 0."]);
  // Saldo en cero: no se descuenta nada, pero el débito SE ESCRIBE igual, de 0
  // puntos, para que la falta quede registrada en el movimiento (2026-12-21).
  const cero = planDePuntosDeLaAnulacion({ numero: 5, movimientos: [acred(4, 15)], saldos: { 4: 0 }, nombres: { 4: "Ana" } });
  assert.deepEqual(
    [cero.bloqueo, cero.movimientos, cero.renglones],
    [
      null,
      [{ clienteId: 4, direccion: "DEBITO", tipo: "AJUSTE", puntos: 0, puntosNoDescontados: 15, nota: "Anulación de venta #5 — faltaron 15 puntos por descontar (ya usados)" }],
      ["El cliente Ana ya usó 15 de los puntos de esta venta: se descuentan 0 y su saldo queda en 0."],
    ],
  );
  // Un saldo NEGATIVO de antes (lo que dejó AUD-60) no se hunde más: se descuenta 0.
  const negativo = planDePuntosDeLaAnulacion({ numero: 5, movimientos: [acred(4, 15)], saldos: { 4: -90 }, nombres: { 4: "Ana" } });
  assert.deepEqual([negativo.movimientos[0].puntos, negativo.movimientos[0].puntosNoDescontados], [0, 15]);
  // Justo alcanza: igual que siempre, sin aviso de puntos usados.
  const justo = planDePuntosDeLaAnulacion({ numero: 5, movimientos: [acred(4, 15)], saldos: { 4: 15 }, nombres: { 4: "Ana" } });
  assert.deepEqual([justo.clientes[0].noDescontado, justo.movimientos[0].puntos], [0, 15]);
  assert.match(justo.renglones[0], /^Puntos de Ana: se le descuentan los 15 puntos/);
  // Un crédito (devolver lo canjeado) no tiene tope.
  assert.equal(planDePuntosDeLaAnulacion({ numero: 5, movimientos: [canje(4, 30)], saldos: { 4: 0 } }).movimientos[0].puntos, 30);
});

test("LO VIGENTE DE UNA VENTA: alta y correcciones, sin canjes, por cliente", () => {
  const m = puntosDeLaVentaPorCliente([acred(4, 100), ajuste(4, "DEBITO", 20), ajuste(4, "DEBITO", 20), canje(4, 7), acred(6, 5)]);
  assert.deepEqual(m.get(4), { sumados: 60, usados: 7 });
  assert.deepEqual(m.get(6), { sumados: 5, usados: 0 });
});

test("LA CORRECCIÓN COMPLETA AJUSTA CONTRA LO VIGENTE, no contra el alta", () => {
  const ruta = sinComentarios(fs.readFileSync(path.join(RAIZ, "app/api/pos-ventas/venta/[id]/corregir/route.js"), "utf8"));
  assert.match(ruta, /const puntosOriginal = await puntosVigentesDeLaVenta\(tx, \{ ventaId, clienteId: venta\.clienteId \?\? null \}\);/);
  assert.doesNotMatch(ruta, /tipo: "ACREDITACION", correccionId: 0/, "volvió a leer solo la acreditación del alta");
  const server = sinComentarios(fs.readFileSync(path.join(RAIZ, "lib/pos-ventas/correccionCompletaServer.js"), "utf8"));
  assert.match(server, /puntosDeLaVentaPorCliente\(movimientos\)\.get\(clienteId\)\?\.sumados/);
  // La regla de saldo de la corrección sigue igual: rechaza.
  assert.match(server, /if \(saldo - Math\.abs\(delta\) < 0\) throw errNeg\(\);/);
});

test("LA REVERSA SALE DEL LIBRO ENTERO, no del alta: una corrección que bajó lo sumado cuenta", () => {
  // Alta 100, corrección −20 (AJUSTE DEBITO): la venta le dejó 80.
  const p = planDePuntosDeLaAnulacion({ numero: 1, movimientos: [acred(4, 100), ajuste(4, "DEBITO", 20)], saldos: { 4: 200 } });
  assert.equal(p.movimientos[0].puntos, 80);
  // Traslado A→B: A quedó en cero (no se toca), B tiene los suyos.
  const t = planDePuntosDeLaAnulacion({ numero: 1, movimientos: [acred(4, 50), ajuste(4, "DEBITO", 50), acred(6, 40)], saldos: { 4: 0, 6: 40 } });
  assert.deepEqual(t.movimientos.map((m) => [m.clienteId, m.direccion, m.puntos]), [[6, "DEBITO", 40]]);
  // Traslado con canje del primero: crédito a uno y débito al otro, tipos distintos.
  const dos = planDePuntosDeLaAnulacion({ numero: 1, movimientos: [canje(4, 10), acred(4, 50), ajuste(4, "DEBITO", 50), acred(6, 40)], saldos: { 4: 0, 6: 40 } });
  assert.equal(dos.bloqueo, null);
  assert.deepEqual(dos.movimientos.map((m) => [m.clienteId, m.tipo]), [[4, "ACREDITACION"], [6, "AJUSTE"]]);
});

test("DOS CLIENTES EN EL MISMO SENTIDO → frena: la base no deja dos AJUSTE de la misma corrección", () => {
  const p = planDePuntosDeLaAnulacion({ numero: 1, movimientos: [acred(4, 10), acred(6, 20)], saldos: { 4: 50, 6: 50 } });
  assert.equal(p.bloqueo.codigo, CODIGOS_PUNTOS_ANULACION.VARIOS_CLIENTES);
});

test("SIN MOVIMIENTOS → no hay renglones ni nada que escribir", () => {
  const p = planDePuntosDeLaAnulacion({ numero: 1, movimientos: [] });
  assert.deepEqual([p.renglones, p.movimientos, p.bloqueo], [[], [], null]);
});

// ── TESORERÍA ──────────────────────────────────────────────────────────────

const VERIF = { id: 12, vigente: true, verificadaEn: "2026-12-04T22:15:00.000Z", verificadaPor: { id: 3, nombre: "Marta" }, verificadaPorUsuarioId: 3 };
const CIERRE = { turnoId: 9, efectivoAnulado: 1500, esperadoAntes: 10000, esperadoDespues: 8500, contado: 9800, diferenciaAntes: -200, diferenciaDespues: 1300 };

test("CAJA VERIFICADA Y CERRADA → el aviso con fecha, quién, el esperado y la diferencia", () => {
  const a = avisoDeTesoreria({ verificacion: VERIF, cierre: CIERRE });
  assert.equal(
    a.aviso,
    "Esta caja ya fue verificada por Tesorería el 04/12/2026 19:15 por Marta. Al anular, el esperado pasa de $ 10.000,00 a $ 8.500,00 y la diferencia de la verificación de faltante $ 200,00 a sobrante $ 1.300,00."
  );
  assert.equal(a.verificacionId, 12);
  assert.match(avisoDeTesoreria({ verificacion: VERIF, cierre: { ...CIERRE, contado: null } }).aviso, /no tiene conteo/);
  // Con la caja abierta (se verificó una recaudación): cuánto baja.
  assert.match(avisoDeTesoreria({ verificacion: VERIF, arqueo: { contabaEnArqueo: true, deltaEfectivo: -1500 } }).aviso, /baja \$ 1\.500,00\.$/);
});

test("CAJA NO VERIFICADA → sin aviso; una verificación ANULADA no cuenta", () => {
  assert.equal(avisoDeTesoreria({ verificacion: null, cierre: CIERRE }), null);
  assert.equal(verificacionVigenteDeLaCaja([{ ...VERIF, vigente: false }]), null);
  assert.equal(verificacionVigenteDeLaCaja([{ ...VERIF, id: 1 }, { ...VERIF, id: 2, vigente: false }]).id, 1);
});

// ── EL CABLEADO ────────────────────────────────────────────────────────────

test("el motor escribe los puntos con ajustarPuntosCorreccion y la marca de Tesorería en LA MISMA fila de Bitácora", () => {
  const s = sinComentarios(fs.readFileSync(path.join(RAIZ, "lib/pos-ventas/reversionVenta.js"), "utf8"));
  const motor = s.slice(s.indexOf("export async function revertirVenta"));
  assert.match(motor, /leerPuntosDeLaAnulacion\(tx/, "el motor no lee el plan de puntos adentro de la transacción");
  assert.match(motor, /if \(planPuntos\.bloqueo\)/, "el motor no frena lo que no se puede escribir (varios clientes)");
  assert.match(motor, /label: `Puntos sin descontar de \$\{c\.nombre\} \(ya usados\)`/, "la Bitácora no guarda la diferencia");
  assert.match(motor, /for \(const m of planPuntos\.movimientos\)[\s\S]*?ajustarPuntosCorreccion\(tx/, "los puntos no pasan por la pieza de la corrección");
  assert.equal((motor.match(/registrarEnBitacora\(/g) || []).length, 1, "la anulación escribe UNA fila de Bitácora");
  // La marca de Tesorería la arma una pieza compartida con la anulación de
  // pagos (tanda 9): el motor la pide, y la pieza dice el rótulo y el formato.
  assert.match(motor, /tesoreria \? \[campoDeTesoreriaEnBitacora\(tesoreria\)\]/);
  const aviso = sinComentarios(fs.readFileSync(path.join(RAIZ, "lib/pos-ventas/avisosDeLaAnulacion.js"), "utf8"));
  assert.match(aviso, /label: "Caja verificada por Tesorería"/);
  assert.match(aviso, /despues: `Sí: verificación #\$\{tesoreria\.verificacionId\} del \$\{fechaHoraAR\(tesoreria\.verificadaEn\)\} por \$\{tesoreria\.verificadaPor\}`/);
  assert.match(motor, /label: `Puntos de \$\{c\.nombre\}`/);
  // Tesorería avisa, NO frena: ningún throw mira la verificación.
  assert.doesNotMatch(motor, /if \(tesoreria\)[^\n]*throw|if \(verificacion\)[^\n]*throw/);
});

test("el GET de la ruta usa las mismas lecturas que el motor y devuelve puntos y tesorería", () => {
  const r = sinComentarios(fs.readFileSync(path.join(RAIZ, "app/api/pos-ventas/venta/[id]/anular/route.js"), "utf8"));
  assert.match(r, /leerPuntosDeLaAnulacion\(prisma/);
  assert.match(r, /leerVerificacionDeLaCaja\(prisma/);
  assert.match(r, /const anulable = veredicto\.puede && !frenanPuntos;/);
  assert.match(r, /puntos: \{ renglones: planPuntos\.renglones/);
  assert.match(r, /tesoreria,/);
});
