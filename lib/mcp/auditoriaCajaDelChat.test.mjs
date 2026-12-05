// lib/mcp/auditoriaCajaDelChat.test.mjs
//
// LOS FILTROS Y LA PÁGINA DE `consultar_auditoria_caja`. La herramienta junta
// las auditorías de la ruta (una por caja) sin rehacer cuentas: estos candados
// afirman que cada filtro deja lo que dice —operador, tipo de evento, solo con
// diferencia, solo posteriores al cierre—, que la línea de tiempo se pagina y
// que el link va a la caja o a la lista. Las auditorías se arman con
// `armarAuditoriaDeCaja` sobre las cajas de `filasReales.fixture.json`, la forma
// que manda la ruta.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { movimientosDeLaCaja, resumenDeCaja } from "@/lib/turnosYCierres/lecturaTurnosYCierres.js";
import { TIPO_EVENTO_AUDITORIA as E, armarAuditoriaDeCaja } from "@/lib/turnosYCierres/auditoriaDeCaja.js";
import { RUTA_TURNOS_Y_CIERRES, urlDeCaja } from "@/lib/turnosYCierres/pantallaTurnosYCierres.js";
import { EVENTOS_POR_PAGINA, auditoriaParaElChat, errorDemasiadasCajas, MAX_CAJAS_AUDITADAS } from "@/lib/mcp/auditoriaCajaDelChat.js";

const F = JSON.parse(readFileSync("lib/turnosYCierres/filasReales.fixture.json", "utf8"));

function auditoria(id, { caja: cambios = {}, ...extra } = {}) {
  const caja = { ...F.cajas.find((c) => c.id === id), ...cambios };
  const ventas = F.ventas.filter((v) => v.turnoId === id);
  const movimientos = F.movimientos.filter((m) => m.turnoId === id);
  return armarAuditoriaDeCaja({
    caja,
    detalle: resumenDeCaja({ caja, ventas, movimientos }),
    movimientos: movimientosDeLaCaja({ caja, ventas, movimientos }),
    ...extra,
  });
}

const anulacionPosterior = {
  id: 1, ventaId: 1, tipo: "ANULACION", motivo: "Duplicada", usuarioId: null, operadorId: null,
  turnoIdOriginal: 1, turnoIdCorreccion: 1, turnoCerrado: true, totalAnterior: "150000", totalNuevo: "0", diferencia: "-150000",
  snapshotAntes: {}, snapshotDespues: {}, impactoCaja: { contabaEnArqueo: true, deltaEfectivo: -150000 },
  createdAt: "2026-10-12T15:00:00.000Z",
};

test("CA1 · sin filtros: todas las cajas, la línea de tiempo en orden y el link a la lista", () => {
  const todas = F.cajas.map((c) => auditoria(c.id));
  const r = auditoriaParaElChat(todas, { desde: "2026-10-12", hasta: "2026-10-12", origen: "https://erp" });
  assert.equal(r.resumen.cajas, F.cajas.length);
  assert.equal(r.diferencias.length, F.cajas.length);
  assert.equal(r.totalEventos, todas.reduce((s, a) => s + a.lineaDeTiempo.length, 0));
  for (let i = 1; i < r.lineaDeTiempo.length; i++) assert.ok(new Date(r.lineaDeTiempo[i - 1].instante) <= new Date(r.lineaDeTiempo[i].instante));
  assert.equal(r.link, `https://erp${RUTA_TURNOS_Y_CIERRES}`);
  assert.equal(r.tesoreriaVisible, false);
  assert.match(r.nota, /tesoreria\.ver/);
  const una = auditoriaParaElChat([auditoria(1)], { turnoId: 1, origen: "https://erp" });
  assert.equal(una.link, `https://erp${urlDeCaja(1)}`);
});

test("CA2 · filtros de caja: operador, solo con diferencia y solo posteriores al cierre", () => {
  const todas = [auditoria(1, { correcciones: [anulacionPosterior] }), auditoria(2, { caja: { operadorId: 77 } }), auditoria(3)];
  assert.deepEqual(auditoriaParaElChat(todas, { operadorId: 77 }).diferencias.map((d) => d.cajaId), [2]);
  const conDif = todas.filter((a) => a.diferencias.conDiferencia).map((a) => a.caja.id);
  assert.ok(conDif.length > 0 && conDif.length < todas.length, "el fixture tiene cajas con y sin diferencia");
  assert.deepEqual(auditoriaParaElChat(todas, { soloConDiferencia: true }).diferencias.map((d) => d.cajaId), conDif);
  const post = auditoriaParaElChat(todas, { soloPosterioresAlCierre: true });
  assert.deepEqual(post.diferencias.map((d) => d.cajaId), [1]);
  assert.equal(post.posterioresAlCierre.length, 1);
  assert.ok(post.lineaDeTiempo.every((e) => e.posteriorAlCierre), "solo eventos después del cierre");
  assert.ok(post.correcciones.every((c) => c.posteriorAlCierre));
});

test("CA3 · el tipo de evento filtra la línea de tiempo; anulacion y correccion filtran las correcciones", () => {
  const todas = [auditoria(1, { correcciones: [anulacionPosterior] }), auditoria(2)];
  const retiros = auditoriaParaElChat(todas, { tipoEvento: E.ENTREGA_AL_CERRAR });
  assert.ok(retiros.lineaDeTiempo.length >= 2);
  assert.ok(retiros.lineaDeTiempo.every((e) => e.tipo === E.ENTREGA_AL_CERRAR));
  assert.equal(retiros.correcciones.length, 0, "un tipo de evento deja afuera las correcciones");
  const anul = auditoriaParaElChat(todas, { tipoEvento: "anulacion" });
  assert.equal(anul.lineaDeTiempo.length, 0);
  assert.equal(anul.correcciones.length, 1);
  assert.equal(auditoriaParaElChat(todas, { tipoEvento: "correccion" }).correcciones.length, 0);
  assert.equal(anul.resumen.anulaciones, 1, "el resumen es de las cajas, no del tipo pedido");
});

test("CA4 · la línea de tiempo se pagina; demasiadas cajas piden achicar", () => {
  const muchas = Array.from({ length: 30 }, () => auditoria(2));
  const total = muchas.reduce((s, a) => s + a.lineaDeTiempo.length, 0);
  assert.ok(total > EVENTOS_POR_PAGINA);
  const p1 = auditoriaParaElChat(muchas, {});
  const p2 = auditoriaParaElChat(muchas, { pagina: 2 });
  assert.equal(p1.lineaDeTiempo.length, EVENTOS_POR_PAGINA);
  assert.equal(p1.totalPaginas, Math.ceil(total / EVENTOS_POR_PAGINA));
  assert.equal(p2.lineaDeTiempo.length, Math.min(EVENTOS_POR_PAGINA, total - EVENTOS_POR_PAGINA));
  assert.match(errorDemasiadasCajas(MAX_CAJAS_AUDITADAS + 1), /achicá/);
  assert.equal(auditoriaParaElChat([], {}).tesoreriaVisible, null, "sin cajas no se sabe si ve Tesorería");
});
