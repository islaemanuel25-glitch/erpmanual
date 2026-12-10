// lib/turnosYCierres/auditoriaDeCaja.test.mjs
//
// LA AUDITORÍA DE UNA CAJA NO ES UNA SEGUNDA CUENTA, Y EL ORIGEN NO SE INVENTA.
//
// `armarAuditoriaDeCaja` junta lo que ya calcularon otros —`resumenDeCaja`,
// `movimientosDeLaCaja`, `arqueosDeCaja`, `formatoDeVerificacion` y el rastro que
// deja la anulación— en una línea de tiempo con autor. Estos candados afirman
// que las diferencias son las del resumen (las de Turnos y cierres y del
// arqueo), que un retiro con arqueo no aparece dos veces, que lo que la
// Bitácora no anotó dice "sin dato", que lo que cambió después del cierre se
// marca aparte y que una verificación de varias cajas no se reparte ni se suma
// dos veces.
//
// Las cajas, ventas y movimientos son los de `filasReales.fixture.json` (la
// salida del lector contra la base). Los cortes, arqueos, correcciones y
// verificaciones tienen la forma de los `select` de auditoriaDeCajaServer.js y
// de `formatoDeVerificacion`; la corrida contra Postgres
// (scripts/mcp/probarMcpContraBase.mjs) los ejercía con filas escritas por las
// rutas de la app, y se borró el 2026-12-10 porque no corría en `test:db` ni
// en CI.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { movimientosDeLaCaja, resumenDeCaja, ENTIDAD_EN_LA_BITACORA } from "@/lib/turnosYCierres/lecturaTurnosYCierres.js";
import {
  ORIGEN_SIN_DATO,
  TIPO_CORRECCION_AUDITORIA,
  TIPO_EVENTO_AUDITORIA as E,
  armarAuditoriaDeCaja,
  efectoEnElEsperado,
  relevoDelCorte,
  resumenDeAuditorias,
} from "@/lib/turnosYCierres/auditoriaDeCaja.js";

const F = JSON.parse(readFileSync("lib/turnosYCierres/filasReales.fixture.json", "utf8"));
const cajaDe = (id) => F.cajas.find((c) => c.id === id);
const ventasDe = (id) => F.ventas.filter((v) => v.turnoId === id);
const movsDe = (id) => F.movimientos.filter((m) => m.turnoId === id);

// La caja 1 del fixture: abrió 03:06, retiró 100.000 con arqueo a las 06:11
// (movimiento 1), entregó 102.000,01 al cerrar (movimiento 2) a las 11:02.
const arqueo = (cambios) => ({
  id: 1, tipo: "PARCIAL", fechaHora: "2026-10-12T06:11:00.000Z", efectivoEsperado: "170000", efectivoContado: "170000",
  diferencia: "0", efectivoRetirado: "100000", cajaMovimientoRetiroId: 1,
  usuario: { nombre: "Mariangel" }, operador: null, realizadoPor: { nombre: "Mariangel" },
  usuarioNombre: "Mariangel", operadorNombre: null, realizadoPorNombre: "Mariangel", ...cambios,
});
const ARQUEOS_1 = [
  arqueo(),
  arqueo({ id: 2, tipo: "FINAL", fechaHora: "2026-10-12T11:02:00.000Z", efectivoEsperado: "122000", efectivoContado: "122000.01", diferencia: "0.01", efectivoRetirado: null, cajaMovimientoRetiroId: null }),
];

// Una corrección con la forma de SELECT_CORRECCION.
const correccion = (cambios) => ({
  id: 1, ventaId: 1, tipo: "ANULACION", motivo: "Ticket duplicado", usuarioId: 3, operadorId: null,
  turnoIdOriginal: 1, turnoIdCorreccion: 1, turnoCerrado: true,
  totalAnterior: "150000", totalNuevo: "0", diferencia: "-150000",
  snapshotAntes: {}, snapshotDespues: {},
  impactoCaja: {
    contabaEnArqueo: true, deltaEsperado: -150000, deltaEfectivo: -150000, medios: [],
    cierreDelTurnoOriginal: {
      turnoId: 1, esperadoAntes: 122000, esperadoDespues: -28000, contado: 122000.01, diferenciaAntes: 0.01, diferenciaDespues: 150000.01,
      // Las filas con la forma de `ajusteDelCierrePorAnulacion`.
      filas: [
        { entidad: "Turno", id: 1, antes: { montoEsperadoEfectivo: 122000, diferenciaEfectivo: 0.01 }, despues: { montoEsperadoEfectivo: -28000, diferenciaEfectivo: 150000.01 } },
        { entidad: "ArqueoCaja", id: 2, antes: { efectivoEsperado: 122000, diferencia: 0.01 }, despues: { efectivoEsperado: -28000, diferencia: 150000.01 } },
      ],
    },
  },
  createdAt: "2026-10-12T15:00:00.000Z",
  ...cambios,
});

// Una verificación con la forma de `formatoDeVerificacion`.
const verificacion = (cambios) => ({
  id: 7, localId: 2, estado: "VERIFICADA", vigente: true,
  importeDeclarado: 102000.01, importeVerificado: 101000.01, diferencia: -1000, correcta: false,
  verificadaEn: "2026-10-12T20:00:00.000Z", verificadaPorUsuarioId: 9, verificadaPor: { id: 9, nombre: "Tesorera" },
  verificadaPorOperadorId: null, verificadaPorOperador: null, observacion: null,
  anuladaEn: null, anuladaPorUsuarioId: null, anuladaPor: null, motivoAnulacion: null,
  cantidadDeCajas: 1,
  entregas: [{ cajaMovimientoId: 2, clase: "CIERRE", montoDeclarado: 102000.01, turnoId: 1, localId: 2, operadorId: null, instante: "2026-10-12T11:02:00.000Z" }],
  ...cambios,
});

function auditar(id, extra = {}) {
  const caja = cajaDe(id);
  const detalle = resumenDeCaja({ caja, ventas: ventasDe(id), movimientos: movsDe(id) });
  const movimientos = movimientosDeLaCaja({ caja, ventas: ventasDe(id), movimientos: movsDe(id), ...(extra.deMovimientos || {}) });
  return armarAuditoriaDeCaja({ caja, detalle, movimientos, usuarios: new Map([[3, "Mariangel"], [9, "Tesorera"]]), numeros: new Map([[1, 1001]]), ...extra });
}

test("A1 · apertura, retiro, entrega y cierre en orden, con autor; el retiro con arqueo va una sola vez", () => {
  const a = auditar(1, { arqueos: ARQUEOS_1 });
  assert.deepEqual(
    a.lineaDeTiempo.map((e) => e.tipo),
    // El cierre y la entrega son del mismo instante: primero se cuenta, después se entrega.
    [E.APERTURA, E.RETIRO, E.CIERRE, E.ENTREGA_AL_CERRAR]
  );
  const [apertura, retiro, cierre] = a.lineaDeTiempo;
  assert.deepEqual(apertura.autor, { usuario: "Mariangel", operador: null });
  assert.equal(apertura.importe, 20000);
  assert.equal(retiro.movimientoId, 1, "el retiro nombra su movimiento de caja");
  assert.equal(retiro.importe, 100000);
  assert.equal(a.lineaDeTiempo.filter((e) => e.movimientoId === 1).length, 1, "el movimiento del arqueo no se repite");
  assert.deepEqual(cierre.autor, { usuario: "Mariangel", operador: null });
  assert.equal(cierre.diferencia, 0.01);
  for (let i = 1; i < a.lineaDeTiempo.length; i++) {
    assert.ok(new Date(a.lineaDeTiempo[i - 1].instante) <= new Date(a.lineaDeTiempo[i].instante), "ordenada por hora");
  }
  // El cierre guarda su conteo y su entrega milisegundos después de su instante: no son cambios posteriores.
  const caja = { ...cajaDe(1), cierre: "2026-10-12T11:01:59.990Z" };
  const justo = armarAuditoriaDeCaja({
    caja,
    detalle: resumenDeCaja({ caja, ventas: ventasDe(1), movimientos: movsDe(1) }),
    movimientos: movimientosDeLaCaja({ caja, ventas: ventasDe(1), movimientos: movsDe(1) }),
    arqueos: ARQUEOS_1,
  });
  assert.deepEqual(justo.lineaDeTiempo.filter((e) => e.posteriorAlCierre).map((e) => e.tipo), []);
});

test("A1b · el cierre se muestra como se guardó; lo que una anulación posterior le reescribió va aparte", () => {
  // Hoy el arqueo FINAL dice lo que dejó la anulación; la línea de tiempo, lo que se contó en su momento.
  const ajustado = [ARQUEOS_1[0], { ...ARQUEOS_1[1], efectivoEsperado: "-28000", diferencia: "150000.01" }];
  const a = auditar(1, { arqueos: ajustado, correcciones: [correccion()] });
  const cierre = a.lineaDeTiempo.find((e) => e.tipo === E.CIERRE);
  assert.deepEqual([cierre.esperado, cierre.contado, cierre.diferencia], [122000, 122000.01, 0.01]);
  assert.deepEqual(cierre.ajustadoDespues, { esperado: -28000, diferencia: 150000.01, porCorrecciones: [1] });
  assert.equal(auditar(1, { arqueos: ARQUEOS_1 }).lineaDeTiempo.find((e) => e.tipo === E.CIERRE).ajustadoDespues, undefined);
});

test("A2 · el origen solo sale de la Bitácora: el gasto anotado por el chat dice chat, el resto 'sin dato' y nunca 'pantalla' por descarte", () => {
  const a = auditar(2, {
    deMovimientos: {
      datosDeMovimientos: new Map([[3, { autor: "Ana", pagoProveedorId: null, gastoId: 44 }]]),
      bitacora: [{ entidad: ENTIDAD_EN_LA_BITACORA.GASTO, entidadId: "44", origen: "MCP" }],
    },
  });
  const gasto = a.lineaDeTiempo.find((e) => e.movimientoId === 3);
  assert.equal(gasto.tipo, E.GASTO);
  assert.equal(gasto.origen, "chat");
  const resto = a.lineaDeTiempo.filter((e) => e.movimientoId !== 3);
  assert.ok(resto.length >= 3);
  for (const e of resto) assert.equal(e.origen, ORIGEN_SIN_DATO, `${e.tipo} no inventa origen`);
  // Sin fila en la Bitácora, el gasto tampoco tiene origen.
  const sinBitacora = auditar(2);
  assert.equal(sinBitacora.lineaDeTiempo.find((e) => e.movimientoId === 3).origen, ORIGEN_SIN_DATO);
});

test("A3 · correcciones: la anulación después del cierre se marca y va a posteriores con el cierre ajustado; la simple se lista y no cambia números", () => {
  const a = auditar(1, {
    arqueos: ARQUEOS_1,
    correcciones: [
      correccion(),
      correccion({ id: 2, tipo: "SIMPLE", motivo: "Cliente mal cargado", totalNuevo: "150000", diferencia: "0", impactoCaja: null, turnoIdCorreccion: null, createdAt: "2026-10-12T14:00:00.000Z" }),
    ],
  });
  const [simple, anulacion] = a.correcciones;
  assert.equal(anulacion.tipo, TIPO_CORRECCION_AUDITORIA.ANULACION);
  assert.equal(anulacion.venta, 1001);
  assert.deepEqual(anulacion.autor, { usuario: "Mariangel", operador: null });
  assert.equal(anulacion.totalAntes, 150000);
  assert.equal(anulacion.totalDespues, 0);
  assert.equal(anulacion.turnoDeLaVenta, 1);
  assert.equal(anulacion.turnoDondeImpacta, 1);
  assert.equal(anulacion.turnoCerradoAlCorregir, true);
  assert.equal(anulacion.posteriorAlCierre, true);
  assert.equal(anulacion.esperado.delta, -150000);
  assert.equal(anulacion.cierreAjustado.esperadoAntes, 122000);
  assert.equal(anulacion.cierreAjustado.diferenciaDespues, 150000.01);
  assert.equal(anulacion.origen, ORIGEN_SIN_DATO);

  assert.equal(simple.tipo, TIPO_CORRECCION_AUDITORIA.CORRECCION);
  assert.equal(simple.posteriorAlCierre, true);
  assert.equal(simple.esperado.delta, 0);
  assert.equal(a.posterioresAlCierre.length, 1, "la simple no cambió números: no es un cambio posterior");
  assert.equal(a.posterioresAlCierre[0].clase, TIPO_CORRECCION_AUDITORIA.ANULACION);
  assert.equal(a.posterioresAlCierre[0].cierreAjustado.esperadoDespues, -28000);

  // El operador de la fila es el de la VENTA: no se presenta como autor.
  const conOperador = auditar(1, { correcciones: [correccion({ operadorId: 8 })], operadores: new Map([[8, "Mari PIN"]]) }).correcciones[0];
  assert.deepEqual(conOperador.autor, { usuario: "Mariangel", operador: null });
  assert.equal(conOperador.operadorDeLaVenta, "Mari PIN");

  // Antes del cierre, la misma anulación no es posterior.
  const antes = auditar(1, { correcciones: [correccion({ createdAt: "2026-10-12T08:00:00.000Z" })] });
  assert.equal(antes.correcciones[0].posteriorAlCierre, false);
  assert.equal(antes.posterioresAlCierre.length, 0);
});

test("A4 · cuánto movió el esperado: anulación por su rastro, completa por los pagos de las fotos, y null cuando no se puede saber", () => {
  assert.equal(efectoEnElEsperado(correccion()).delta, -150000);
  assert.equal(efectoEnElEsperado(correccion({ impactoCaja: { contabaEnArqueo: false, deltaEfectivo: 0 } })).delta, 0);
  assert.equal(efectoEnElEsperado(correccion({ impactoCaja: null })).delta, null);
  const completa = (antes, despues) =>
    efectoEnElEsperado(correccion({ tipo: "COMPLETA", impactoCaja: null, snapshotAntes: { pagos: antes }, snapshotDespues: { pagos: despues } })).delta;
  assert.equal(completa([{ medio: "EFECTIVO", monto: 150000 }], [{ medio: "EFECTIVO", monto: 100000 }]), -50000);
  assert.equal(completa([{ medio: "EFECTIVO", monto: 1000 }], [{ medio: "DEBITO", monto: 1000 }]), -1000);
  assert.equal(completa([{ medio: "DEBITO", monto: 1000 }], [{ medio: "CREDITO", monto: 1200 }]), 0);
  assert.equal(efectoEnElEsperado(correccion({ tipo: "COMPLETA", impactoCaja: null, snapshotAntes: {}, snapshotDespues: {} })).delta, null);
  assert.equal(efectoEnElEsperado(correccion({ tipo: "RECEPCION_TRANSFERENCIA", impactoCaja: { signo: 0, monto: 0 } })).delta, 0);
  assert.equal(efectoEnElEsperado(correccion({ tipo: "SIMPLE", impactoCaja: null })).delta, 0);
});

test("A5 · diferencias: las de resumenDeCaja, y Tesorería con su diferencia del conteo entero, sin repartir", () => {
  for (const c of F.cajas) {
    const resumen = resumenDeCaja({ caja: c, ventas: ventasDe(c.id), movimientos: movsDe(c.id) });
    const d = auditar(c.id).diferencias;
    assert.equal(d.esperado, resumen.efectivo.teniaQueHaber, `caja ${c.id}`);
    assert.equal(d.contado, resumen.efectivo.contado, `caja ${c.id}`);
    assert.equal(d.diferencia, resumen.diferencia, `caja ${c.id}`);
    assert.equal(d.tesoreria, null, "sin permiso de Tesorería no hay sección, ni vacía");
  }
  const con = auditar(1, { verificaciones: [verificacion()] });
  assert.equal(con.tesoreriaVisible, true);
  assert.equal(con.diferencias.tesoreria[0].diferencia, -1000);
  assert.equal(con.diferencias.tesoreria[0].diferenciaEsDeEstaCaja, true);
  assert.equal(con.diferencias.conDiferencia, true);
  const ev = con.lineaDeTiempo.find((e) => e.tipo === E.VERIFICACION_TESORERIA);
  assert.deepEqual(ev.autor, { usuario: "Tesorera", operador: null });
  assert.equal(ev.contado, 101000.01);
  assert.equal(ev.diferencia, -1000);
  assert.equal(ev.posteriorAlCierre, true);

  const deDos = auditar(1, {
    verificaciones: [verificacion({ cantidadDeCajas: 2, importeDeclarado: 163000.01, entregas: [...verificacion().entregas, { cajaMovimientoId: 6, clase: "CIERRE", montoDeclarado: 61000, turnoId: 2, localId: 2, operadorId: null, instante: "2026-10-12T19:00:00.000Z" }] })],
  });
  assert.equal(deDos.diferencias.tesoreria[0].declaradoDeEstaCaja, 102000.01);
  assert.equal(deDos.diferencias.tesoreria[0].diferenciaEsDeEstaCaja, false);

  // Una anulada deja sus dos eventos y no cuenta para la diferencia.
  const anulada = auditar(1, { verificaciones: [verificacion({ vigente: false, anuladaEn: "2026-10-12T21:00:00.000Z", anuladaPor: { id: 9, nombre: "Tesorera" }, motivoAnulacion: "Mal contada" })] });
  assert.deepEqual(anulada.lineaDeTiempo.filter((e) => e.verificacionId === 7).map((e) => e.tipo), [E.VERIFICACION_TESORERIA, E.VERIFICACION_ANULADA]);
  assert.deepEqual(anulada.diferencias.tesoreria, []);
});

test("A6 · el relevo: la primera caja de otro operador que abre durante el corte", () => {
  const corte = { turnoId: 1, corteEn: "2026-10-12T10:00:00.000Z", confirmadoEn: "2026-10-12T10:30:00.000Z", cerradoSinConteoEn: null, canceladoEn: null };
  const aperturas = [
    { id: 1, apertura: "2026-10-12T10:05:00.000Z", operadorNombre: "Mismo", vendedorNombre: null },
    { id: 5, apertura: "2026-10-12T10:40:00.000Z", operadorNombre: "Tarde", vendedorNombre: null },
    { id: 4, apertura: "2026-10-12T10:10:00.000Z", operadorNombre: "Lucía", vendedorNombre: null },
  ];
  assert.deepEqual(relevoDelCorte(corte, aperturas), { cajaId: 4, caja: "Lucía", instante: "2026-10-12T10:10:00.000Z" });
  assert.equal(relevoDelCorte({ ...corte, confirmadoEn: "2026-10-12T10:08:00.000Z" }, aperturas), null);
  assert.equal(relevoDelCorte({ ...corte, confirmadoEn: null }, aperturas.slice(1, 2)).cajaId, 5, "un corte sin terminar no tiene fin");

  const a = auditar(1, {
    cortes: [{ id: 3, turnoId: 1, iniciadoPorUsuarioId: 3, iniciadoPorOperadorId: 8, corteEn: corte.corteEn, efectivoEsperadoCorte: "122000", confirmadoEn: corte.confirmadoEn, canceladoEn: null, cerradoSinConteoEn: null, forzadoPorUsuarioId: null }],
    aperturasDelLocal: aperturas,
    operadores: new Map([[8, "Mari PIN"]]),
  });
  const ev = a.lineaDeTiempo.find((e) => e.tipo === E.CORTE);
  assert.deepEqual(ev.autor, { usuario: "Mariangel", operador: "Mari PIN" });
  assert.equal(ev.relevadoPor.cajaId, 4);
  const abre = auditar(2, { relevaA: { cajaId: 1, caja: "Mariangel" } });
  assert.equal(abre.lineaDeTiempo[0].tipo, E.RELEVO);
  assert.equal(abre.lineaDeTiempo[0].relevaA.cajaId, 1);
});

test("A7 · el resumen cuenta correcciones, anulaciones y posteriores, y suma una verificación compartida una sola vez", () => {
  const compartida = verificacion({ cantidadDeCajas: 2, entregas: [...verificacion().entregas, { cajaMovimientoId: 6, clase: "CIERRE", montoDeclarado: 61000, turnoId: 2, localId: 2, operadorId: null, instante: "2026-10-12T19:00:00.000Z" }] });
  const uno = auditar(1, { arqueos: ARQUEOS_1, verificaciones: [compartida], correcciones: [correccion(), correccion({ id: 2, tipo: "SIMPLE", diferencia: "0", impactoCaja: null })] });
  const dos = auditar(2, { verificaciones: [compartida] });
  const r = resumenDeAuditorias([uno, dos]);
  assert.equal(r.cajas, 2);
  assert.equal(r.correcciones, 1);
  assert.equal(r.anulaciones, 1);
  assert.equal(r.cambiosPosterioresAlCierre, 1);
  assert.equal(r.sumaDiferenciasTesoreria, -1000, "la verificación de las dos cajas se suma una vez");
  const esperado = [uno, dos].reduce((s, a) => s + Math.round((a.diferencias.diferencia ?? 0) * 100), 0) / 100;
  assert.equal(r.sumaDiferenciasAlCierre, esperado);
  assert.equal(r.cajasConDiferencia, [uno, dos].filter((a) => a.diferencias.conDiferencia).length);
  assert.equal(resumenDeAuditorias([auditar(1)]).sumaDiferenciasTesoreria, null, "sin Tesorería visible, la suma no se conoce");
});
