// lib/anomalias/alcanceDelPeriodo.js
//
// LO QUE COMPARTEN LOS DETECTORES DE LA TANDA 2 (compras, transferencias y
// finanzas) para leer el período y las ubicaciones del contexto. Nada nuevo:
// el corte del día argentino es `getRangoArgentina`, el mismo de las
// pantallas.

import { getRangoArgentina } from "@/lib/fechas/rangoArgentina";

const HORA_MS = 3_600_000;

/** La ubicación como la lleva una anomalía. */
export const ubicacionDe = (u) => (u ? { id: u.id, nombre: u.nombre, esDeposito: u.esDeposito === true } : null);

/** Los instantes del período del contexto, en hora argentina, y un piso más atrás (horas). */
export function instantesDelPeriodo(ctx, { margenHoras = 0 } = {}) {
  const { fechaInicio, fechaFin } = getRangoArgentina(ctx.desde, ctx.hasta);
  return { fechaInicio, fechaFin, piso: new Date(fechaInicio.getTime() - margenHoras * HORA_MS) };
}

/** Las ubicaciones del contexto, por id. */
export const ubicacionesDelContexto = (ctx) => new Map(ctx.ubicaciones.map((u) => [u.id, u]));

/** Horas entre dos instantes, en valor absoluto. */
export const horasEntre = (a, b) => Math.abs(new Date(a).getTime() - new Date(b).getTime()) / HORA_MS;

/** ¿El instante cae dentro del período? */
export const enElPeriodo = (instante, { fechaInicio, fechaFin }) => {
  const t = new Date(instante).getTime();
  return t >= fechaInicio.getTime() && t <= fechaFin.getTime();
};
