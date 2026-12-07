// Candado de `relojDeHoy.mjs`: las fechas "de hace un rato" de las pruebas de
// base caen HOY en Argentina a cualquier hora, en el orden pedido.
//
// Se corre a horas elegidas, sin esperar a la medianoche: 0:00:05, 0:30, 1:12
// (la hora a la que el CI dio rojo sobre cc95219a), 1:39 y 15:00. El día lo
// decide `fechaArgentinaISO`, el mismo que usa el POS para rechazar una caja de
// otro día.

import { test } from "node:test";
import assert from "node:assert/strict";

import { MARGEN_MINIMO_MS, relojDeHoy } from "./relojDeHoy.mjs";
import { fechaArgentinaISO, inicioDiaArgentina } from "../../../lib/fechas/rangoArgentina.js";

const DIA = "2026-12-07";
const INICIO = inicioDiaArgentina(DIA).getTime();
const a = (hora) => new Date(`${DIA}T${hora}-03:00`).getTime();
// Los minutos de la sección 13 de `cajaPorOperador.mjs`.
const MINUTOS = [300, 200, 100, 90];

for (const hora of ["00:00:05", "00:30:00", "01:12:00", "01:39:59", "15:00:00"]) {
  test(`a las ${hora} de Argentina: todas caen hoy, en orden, y antes de ahora`, () => {
    const ahora = a(hora);
    const hace = relojDeHoy({ ahora, inicioDeHoy: INICIO, mayorMinutos: 300 });
    const fechas = MINUTOS.map(hace);
    assert.deepEqual(fechas.map((f) => fechaArgentinaISO(f)), MINUTOS.map(() => DIA));
    for (let i = 1; i < fechas.length; i++) assert.ok(fechas[i - 1] < fechas[i], `${MINUTOS[i - 1]} no quedó antes que ${MINUTOS[i]}`);
    assert.ok(fechas.every((f) => f.getTime() < ahora));
  });
}

test("con tiempo de sobra en el día da exactamente ahora menos los minutos, como antes", () => {
  const ahora = a("15:00:00");
  const hace = relojDeHoy({ ahora, inicioDeHoy: INICIO, mayorMinutos: 300 });
  assert.deepEqual(MINUTOS.map((m) => ahora - hace(m).getTime()), MINUTOS.map((m) => m * 60000));
});

test("lo que la resta de antes hacía: a la 1:12 la caja de hace 100 minutos caía AYER", () => {
  // El defecto, medido: la contraprueba de que el candado de arriba mira algo.
  assert.equal(fechaArgentinaISO(new Date(a("01:12:00") - 100 * 60000)), "2026-12-06");
});

test("en el primer segundo del día no inventa: pide esperar", () => {
  assert.throws(() => relojDeHoy({ ahora: INICIO + MARGEN_MINIMO_MS - 1, inicioDeHoy: INICIO, mayorMinutos: 300 }), /Esperá/);
  assert.throws(() => relojDeHoy({ ahora: a("15:00:00"), inicioDeHoy: INICIO, mayorMinutos: 300 })(301), /fuera de/);
});
