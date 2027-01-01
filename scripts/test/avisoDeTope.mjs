// scripts/test/avisoDeTope.mjs
//
// CUÁNTO TARDÓ LO MÁS LENTO Y QUÉ SE ESTÁ ACERCANDO A SU TOPE. Puro: lo usan el
// corredor de pruebas de base y los dos de contrapruebas, y lo afirma
// `scripts/test/avisoDeTope.test.mjs`.
//
// El 2027-01-01 las contrapruebas de base se cortaron a los veinte minutos. En
// las corridas anteriores ya andaban por 800, 1000 y 1100 segundos, y nada lo
// dijo. Es un aviso y no un rojo: lento no es roto.

export const PROPORCION_DE_AVISO = 0.6;

/** El tope del job de CI, que el workflow pasa en minutos. Afuera de CI, null. */
export function topeDelJobMs(env) {
  const minutos = Number(env.TOPE_DEL_JOB_MIN);
  return minutos > 0 ? minutos * 60 * 1000 : null;
}

const segundos = (ms) => `${Math.round(ms / 1000)} s`;
const deSuTope = ({ ms, topeMs }) => `${segundos(ms)} de ${segundos(topeMs)} (${Math.round((ms / topeMs) * 100)} %)`;

/**
 * Los renglones del resumen. `mediciones` son `{ que, ms, topeMs }`, una por
 * prueba o caso, y `total` la corrida entera; sin `topeMs` (o null) se dice
 * cuánto tardó y no se compara contra nada.
 */
export function resumenDeTiempos(mediciones, total = null) {
  const lineas = [];
  const decir = (titulo, m) => lineas.push(`${titulo}: ${m.que}, ${m.topeMs ? deSuTope(m) : segundos(m.ms)}`);
  if (mediciones.length) decir("Lo más lento", mediciones.reduce((a, b) => (b.ms > a.ms ? b : a)));
  if (total) decir("En total", total);
  for (const m of [...mediciones, ...(total ? [total] : [])]) {
    if (m.topeMs && m.ms > m.topeMs * PROPORCION_DE_AVISO) {
      lineas.push(`::warning title=Cerca del tope::${m.que}: ${deSuTope(m)}. Si lo alcanza, se corta y no se publica la imagen.`);
    }
  }
  return lineas;
}
