// FECHAS "DE HACE UN RATO" QUE SIEMPRE CAEN HOY EN ARGENTINA (2026-12-07).
//
// ── EL DEFECTO QUE ESTO EVITA ─────────────────────────────────────────────
//
// `cajaPorOperador.mjs` abría cajas "hace 300, 100 y 90 minutos" con
// `Date.now() - min * 60000`. El POS rechaza vender en una caja abierta en
// otro día de calendario argentino (`pos-ventas/crear`, TURNO_DE_OTRO_DIA), así
// que entre las 0:00 y la 1:40 de Argentina esas cajas caían AYER y la prueba
// daba rojo sin que nada estuviera roto. Pasó en el CI sobre cc95219a, que
// corrió a la 1:12.
//
// ── QUÉ HACE ──────────────────────────────────────────────────────────────
//
// Reparte los minutos pedidos entre el comienzo del día argentino y ahora,
// en el mismo orden: "hace 300" sigue siendo más vieja que "hace 100". Con
// tiempo de sobra (a partir de que el día lleva más que el mayor de los
// minutos) da exactamente `ahora - min`, como antes. Cerca de la medianoche
// achica las distancias en proporción, pero nunca sale de hoy.
//
// Es pura: recibe `ahora` y el comienzo del día, así el candado la corre a la
// hora que haga falta (`relojDeHoy.test.mjs`) en vez de esperar a medianoche.

/** El margen mínimo para que las fechas queden en milisegundos distintos. */
export const MARGEN_MINIMO_MS = 1000;

/**
 * @param ahora          el instante de "ahora", en ms
 * @param inicioDeHoy    el comienzo del día argentino de `ahora`, en ms
 * @param mayorMinutos   el más grande de los minutos que se van a pedir
 * @returns `(min) => Date`, con `min` entre 0 y `mayorMinutos`
 */
export function relojDeHoy({ ahora, inicioDeHoy, mayorMinutos }) {
  const margen = ahora - inicioDeHoy;
  if (!(margen >= MARGEN_MINIMO_MS)) {
    throw new Error(`relojDeHoy: el día argentino lleva ${margen} ms; hacen falta al menos ${MARGEN_MINIMO_MS}. Esperá y volvé a pedirlo.`);
  }
  // `margen - 1`: la más vieja queda en el día, no justo en el borde.
  const escala = Math.min(1, (margen - 1) / (mayorMinutos * 60000));
  return (min) => {
    if (!(min >= 0 && min <= mayorMinutos)) throw new Error(`relojDeHoy: ${min} minutos está fuera de 0..${mayorMinutos}.`);
    return new Date(ahora - Math.round(min * 60000 * escala));
  };
}
