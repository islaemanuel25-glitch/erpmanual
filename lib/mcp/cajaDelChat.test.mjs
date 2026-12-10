// lib/mcp/cajaDelChat.test.mjs
//
// LO QUE `consultar_caja` DEVUELVE ES LO QUE LA RUTA YA TRAE, FILTRADO.
//
// `cajaDelChat.js` no calcula plata: el esperado de cada caja tiene que ser el
// `efectivo.teniaQueHaber` del resumen, y el estado, el de la caja. Los `datos`
// de la ruta se arman acá con el MISMO armado que usa la ruta
// (`armarTurnosYCierres`, `armarMisCajas`) sobre las filas reales del lector
// (`filasReales.fixture.json`), así la forma es la que llega de verdad. Que la
// ruta mande eso lo probaba el arnés contra la base
// (`scripts/mcp/probarMcpContraBase.mjs`, sección de consultar_caja), borrado
// el 2026-12-10 porque no corría en `test:db` ni en CI.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { armarMisCajas, armarTurnosYCierres, movimientosDeLaCaja, resumenDeCaja, TIPO_MOVIMIENTO_CAJA } from "@/lib/turnosYCierres/lecturaTurnosYCierres.js";
import {
  CAJAS_POR_PAGINA,
  ESTADO_DE_CAJA_EN_EL_CHAT,
  cajaParaElChat,
  cajasDeLaRespuesta,
  detalleDeCajaParaElChat,
  listaDeCajasParaElChat,
  paginar,
} from "@/lib/mcp/cajaDelChat.js";

const F = JSON.parse(readFileSync("lib/turnosYCierres/filasReales.fixture.json", "utf8"));
const ORIGEN = "https://erp.prueba";
const datosLocal = () => ({
  ok: true,
  vista: "LOCAL",
  local: { id: F.localId, nombre: "Local" },
  ...armarTurnosYCierres({ localId: F.localId, cajas: F.cajas, ventas: F.ventas, movimientos: F.movimientos, turnosDelLocal: F.turnosDelLocal }),
});

test("C1 · la lista trae cada caja con el esperado del resumen, su estado, su día y el enlace a su detalle", () => {
  const d = listaDeCajasParaElChat(datosLocal(), { origen: ORIGEN });
  assert.equal(d.total, F.cajas.length);
  for (const c of F.cajas) {
    const r = resumenDeCaja({ caja: c, ventas: F.ventas.filter((v) => v.turnoId === c.id), movimientos: F.movimientos.filter((m) => m.turnoId === c.id) });
    const enChat = d.cajas.find((x) => x.turnoId === c.id);
    assert.ok(enChat, `caja ${c.id}`);
    assert.deepEqual(enChat.efectivo, { inicial: r.efectivo.cambioInicial, esperado: r.efectivo.teniaQueHaber, contado: r.efectivo.contado, diferencia: r.diferencia });
    assert.equal(enChat.estado, ESTADO_DE_CAJA_EN_EL_CHAT[r.estado]);
    assert.equal(enChat.link, `${ORIGEN}/modulos/turnos-y-cierres/cajas/${c.id}`);
    assert.match(enChat.dia, /^\d{4}-\d{2}-\d{2}$/);
  }
  assert.equal(d.cajas.find((x) => x.turnoId === 6).estado, "abierta");
  assert.equal(d.cajas.find((x) => x.turnoId === 6).cierre, null);
  assert.equal(d.cajas.find((x) => x.turnoId === 1).estado, "cerrada");
  assert.equal(d.link, `${ORIGEN}/modulos/turnos-y-cierres`);
});

test("C2 · los filtros de la lista: por día, por turno operativo y por operador", () => {
  const todas = cajasDeLaRespuesta(datosLocal());
  const unDia = todas[0].dia;
  assert.ok(listaDeCajasParaElChat(datosLocal(), { desde: unDia, hasta: unDia }).cajas.every((c) => c.dia === unDia));
  assert.equal(listaDeCajasParaElChat(datosLocal(), { desde: "2099-01-01", hasta: "2099-01-01" }).total, 0);
  const deUnTurno = listaDeCajasParaElChat(datosLocal(), { turnoOperativoId: 3 });
  assert.deepEqual(deUnTurno.cajas.map((c) => c.turnoId).sort(), F.cajas.filter((c) => c.turnoOperativoId === 3).map((c) => c.id).sort());
  // El fixture es de cajas de cuenta (sin operador): con un operadorId no queda ninguna.
  assert.equal(listaDeCajasParaElChat(datosLocal(), { operadorId: 99 }).total, 0);
  const conOperador = { ...datosLocal(), grupos: datosLocal().grupos.map((g) => ({ ...g, cajas: g.cajas.map((c) => ({ ...c, operadorId: c.id === 2 ? 99 : null })) })) };
  assert.deepEqual(listaDeCajasParaElChat(conOperador, { operadorId: 99 }).cajas.map((c) => c.turnoId), [2]);
});

test("C3 · un cajero recibe sus cajas de hoy y las anteriores, y entran todas a la lista", () => {
  const mis = armarMisCajas({ cajas: F.cajas, ventas: F.ventas, movimientos: F.movimientos, hoy: "2026-10-12" });
  const datos = { ok: true, vista: "MIS_CAJAS", local: { id: F.localId, nombre: "Local" }, ...mis };
  assert.equal(cajasDeLaRespuesta(datos).length, mis.hoy.length + mis.anteriores.length);
  assert.ok(cajasDeLaRespuesta(datos).length > 0);
});

test("C4 · la paginación de la lista y del detalle", () => {
  const lista = Array.from({ length: CAJAS_POR_PAGINA + 3 }, (_, i) => i);
  assert.deepEqual(paginar(lista, 2, CAJAS_POR_PAGINA), { items: [20, 21, 22], total: 23, pagina: 2, totalPaginas: 2 });
  assert.deepEqual(paginar([], 1, CAJAS_POR_PAGINA), { items: [], total: 0, pagina: 1, totalPaginas: 1 });
});

test("C5 · el detalle filtra por tipo, y cada renglón conserva su signo; la caja lleva el mismo esperado", () => {
  const caja = F.cajas.find((c) => c.id === 1);
  const ventas = F.ventas.filter((v) => v.turnoId === 1);
  const movimientos = F.movimientos.filter((m) => m.turnoId === 1);
  const datos = {
    ok: true,
    local: { id: F.localId, nombre: "Local" },
    caja: { ...resumenDeCaja({ caja, ventas, movimientos }), fechaOperativa: caja.fechaOperativa },
    ...movimientosDeLaCaja({ caja, ventas, movimientos }),
  };
  const todo = detalleDeCajaParaElChat(datos, { origen: ORIGEN });
  assert.equal(todo.total, datos.movimientos.length);
  assert.equal(todo.caja.efectivo.esperado, todo.esperado.efectivoEsperado);
  assert.equal(todo.caja.dia, "2026-10-12");
  assert.equal(todo.cuadra, true);
  const retiros = detalleDeCajaParaElChat(datos, { tipo: TIPO_MOVIMIENTO_CAJA.RETIRO });
  assert.deepEqual(retiros.movimientos.map((m) => [m.tipo, m.signo]), [[TIPO_MOVIMIENTO_CAJA.RETIRO, -1]]);
  assert.equal(detalleDeCajaParaElChat(datos, { tipo: TIPO_MOVIMIENTO_CAJA.GASTO }).total, 0);
});

test("C6 · cajaParaElChat no inventa: sin cierre, el cierre va en null; sin conteo, contado y diferencia en null", () => {
  const abierta = datosLocal().grupos.flatMap((g) => g.cajas).find((c) => c.id === 6);
  const c = cajaParaElChat(abierta, { origen: ORIGEN });
  assert.equal(c.cierre, null);
  assert.equal(c.efectivo.contado, null);
  assert.equal(c.efectivo.diferencia, null);
});
