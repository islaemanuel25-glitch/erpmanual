// lib/fechas/horaConDia.js
//
// LA HORA, Y EL DÍA CUANDO NO ES DE HOY: "21:13" o "30/12 21:13".
//
// Una hora sola se lee como de hoy: la venta de ayer a las 21:13 y la caja
// abierta anoche parecían de esta tarde. "Hoy" es el día de Argentina, no el
// del reloj del aparato ni el de UTC.
//
// Va aparte de `formatearFechaHora.js` porque necesita saber qué día es, que lo
// contesta `rangoArgentina.js`.

import { diaMesAR, horaAR } from "@/lib/fechas/formatearFechaHora";
import { fechaArgentinaISO } from "@/lib/fechas/rangoArgentina";

/** ¿Es del día de hoy en Argentina? `ahora`, para los candados. */
export function esDeHoyAR(valor, ahora = new Date()) {
  return horaAR(valor, { vacio: null }) !== null && fechaArgentinaISO(new Date(valor)) === fechaArgentinaISO(ahora);
}

/** "21:13" si es de hoy, "30/12 21:13" si no, "—" si no hay fecha. */
export function horaConDiaAR(valor, ahora = new Date()) {
  const hora = horaAR(valor);
  if (horaAR(valor, { vacio: null }) === null || esDeHoyAR(valor, ahora)) return hora;
  return `${diaMesAR(valor)} ${hora}`;
}
