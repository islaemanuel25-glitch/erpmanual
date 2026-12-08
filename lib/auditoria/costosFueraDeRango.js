// lib/auditoria/costosFueraDeRango.js
//
// LA PREGUNTA DESNUDA: ¿ESTE COSTO ESCRITO QUEDÓ FUERA DEL RANGO DEL PROVEEDOR?
//
// Vivía adentro de `scripts/auditoria/costos-aplicados-fuera-de-rango.mjs`, la
// auditoría que corre quien despliega. El chequeo de salud del MCP
// (`lib/diagnostico/chequeosDeSalud.js`) pregunta lo mismo, así que se mudó
// acá tal cual y los dos la importan: un criterio, un lugar.
//
// No es `quedaFueraDelRango` del motor, a propósito: el motor lo decide sobre
// la fila entera —confirmaciones, vínculos, aceptaciones— y esto es la pregunta
// sobre el número que quedó guardado.

const numero = (v) => (v === null || v === undefined ? null : Number(v));

/**
 * ¿Este porcentaje queda fuera del rango? Un cero no está afuera de nada: ése
 * es un costo que no se movió. Sin rango, no se puede estar afuera.
 */
export function fueraDelRango(pct, min, max) {
  if (min === null || max === null || pct === null) return false;
  if (pct === 0) return false;
  return pct < min || pct > max;
}

/**
 * El rango con el que se juzga una fila: el CONGELADO EN LA FILA y, si falta,
 * el de la cabecera. Es el mismo orden que `rangoDeLaFila` en el motor.
 */
export function rangoDeLaFilaAplicada(fila, cabecera) {
  return {
    min: numero(fila.aumentoEsperadoMinPct) ?? numero(cabecera?.aumentoEsperadoMinPct),
    max: numero(fila.aumentoEsperadoMaxPct) ?? numero(cabecera?.aumentoEsperadoMaxPct),
  };
}
