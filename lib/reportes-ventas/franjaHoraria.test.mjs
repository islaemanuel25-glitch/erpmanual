// Candados de los filtros nuevos de los reportes de ventas: franja horaria
// (hora de Argentina, de cada día) y operario, y los totales por operario y por
// turno. Lo que corría contra Postgres estaba en scripts/mcp/probarMcpContraBase.mjs,
// borrado el 2026-12-10 porque no corría en `test:db` ni en CI.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { condicionDeFranja, condicionDeOperario, filtrosDeFranjaYOperario, minutosDeHora } from "./franjaHoraria.js";
import { totalesPorOperarioYTurno } from "./porOperario.js";

test("sin horas ni operario no hay condición: las rutas contestan lo de siempre", () => {
  const r = filtrosDeFranjaYOperario(new URLSearchParams(""), { fechaDesde: "2026-12-01", fechaHasta: "2026-12-02" });
  assert.deepEqual(r, { ok: true, condiciones: null });
});

test("la franja es una por día, en hora de Argentina (UTC-3), con el hasta exclusivo", () => {
  const r = condicionDeFranja({ fechaDesde: "2026-12-01", fechaHasta: "2026-12-02", horaDesde: "14:00", horaHasta: "18:00" });
  assert.equal(r.ok, true);
  assert.deepEqual(
    r.condicion.OR.map((c) => [c.fecha.gte.toISOString(), c.fecha.lt.toISOString()]),
    [
      ["2026-12-01T17:00:00.000Z", "2026-12-01T21:00:00.000Z"],
      ["2026-12-02T17:00:00.000Z", "2026-12-02T21:00:00.000Z"],
    ]
  );
  assert.ok(!("lte" in r.condicion.OR[0].fecha), "el hasta no se incluye");
});

test("una franja que cruza la medianoche termina al día siguiente", () => {
  const r = condicionDeFranja({ fechaDesde: "2026-12-01", fechaHasta: "2026-12-01", horaDesde: "22:00", horaHasta: "02:00" });
  assert.deepEqual([r.condicion.OR[0].fecha.gte.toISOString(), r.condicion.OR[0].fecha.lt.toISOString()], ["2026-12-02T01:00:00.000Z", "2026-12-02T05:00:00.000Z"]);
});

test("solo desde o solo hasta completan con el principio o el fin del día", () => {
  const desde = condicionDeFranja({ fechaDesde: "2026-12-01", fechaHasta: "2026-12-01", horaDesde: "20:00" });
  assert.equal(desde.condicion.OR[0].fecha.lt.toISOString(), "2026-12-02T03:00:00.000Z");
  const hasta = condicionDeFranja({ fechaDesde: "2026-12-01", fechaHasta: "2026-12-01", horaHasta: "09:00" });
  assert.equal(hasta.condicion.OR[0].fecha.gte.toISOString(), "2026-12-01T03:00:00.000Z");
});

test("horas mal escritas se rechazan con un mensaje", () => {
  assert.equal(minutosDeHora("25:00"), null);
  assert.equal(minutosDeHora("10:60"), null);
  assert.equal(minutosDeHora("24:00"), 1440);
  assert.equal(condicionDeFranja({ fechaDesde: "2026-12-01", fechaHasta: "2026-12-01", horaDesde: "9" }).ok, false);
  assert.equal(condicionDeFranja({ fechaDesde: "2026-12-01", fechaHasta: "2026-12-01", horaDesde: "10:00", horaHasta: "10:00" }).ok, false);
  assert.equal(condicionDeFranja({ fechaDesde: "2025-01-01", fechaHasta: "2026-12-01", horaDesde: "10:00" }).ok, false, "más de 400 días");
});

test("el operario es el operadorId de la venta", () => {
  assert.deepEqual(condicionDeOperario("7"), { ok: true, condicion: { operadorId: 7 } });
  assert.equal(condicionDeOperario("x").ok, false);
  assert.deepEqual(condicionDeOperario(null), { ok: true, condicion: null });
});

test("los totales por operario y por turno suman el total, con la misma función que el resumen", () => {
  const v = (operadorId, turnoId, neto) => ({ operadorId, turnoId, total: neto, descuento: 0, comisionBancaria: 0, netoRecibido: neto, costoTotal: neto / 2, gananciaNeta: neto / 2, pagos: [] });
  const ventas = [v(1, 10, 100), v(1, 10, 200), v(2, 11, 400), v(null, null, 50)];
  const r = totalesPorOperarioYTurno(ventas, {
    operadores: new Map([[1, "Juan"], [2, "Ana"]]),
    turnos: new Map([[10, { apertura: "2026-12-02T12:00:00Z", operadorId: 1, turnoOperativo: { nombre: "Mañana" } }], [11, { apertura: "2026-12-02T18:00:00Z", operadorId: 2 }]]),
  });
  assert.deepEqual(r.porOperador.map((o) => [o.operador, o.cantidadVentas, o.totalNeto]), [["Ana", 1, "400.00"], ["Juan", 2, "300.00"], ["Sin operario", 1, "50.00"]]);
  assert.equal(r.porOperador.reduce((s, o) => s + Number(o.totalNeto), 0), 750);
  const manana = r.porTurno.find((t) => t.turnoId === 10);
  assert.equal(manana.turnoOperativo, "Mañana");
  assert.equal(manana.operador, "Juan");
});

test("las dos rutas aplican los filtros solo cuando vienen, y el desglose solo con desglose=operario", () => {
  const sinComentarios = (rel) => fs.readFileSync(new URL(`../../${rel}`, import.meta.url), "utf8").replace(/\/\/[^\n]*/g, "");
  const general = sinComentarios("app/api/reportes-ventas/general/route.js");
  const listado = sinComentarios("app/api/reportes-ventas/listado/route.js");
  for (const src of [general, listado]) assert.match(src, /filtrosDeFranjaYOperario\(searchParams/);
  // Sin filtros el where es el de siempre; con filtros se SUMAN al AND, no lo pisan.
  assert.match(general, /filtrosExtra\.condiciones \? \{ \.\.\.wherePeriodo, AND: \[\.\.\.\(wherePeriodo\.AND \?\? \[\]\), \.\.\.filtrosExtra\.condiciones\] \} : wherePeriodo/);
  assert.match(listado, /if \(filtrosExtra\.condiciones\) where\.AND = \[\.\.\.\(where\.AND \?\? \[\]\), \.\.\.filtrosExtra\.condiciones\];/);
  // Y en el listado van antes del filtro comercial, que sigue siendo el where de las dos consultas.
  assert.ok(listado.indexOf("where.AND =") < listado.indexOf("whereVentaComercial(where"), "los filtros entran después del where comercial");
  assert.match(general, /searchParams\.get\("desglose"\) === "operario"/);
});
