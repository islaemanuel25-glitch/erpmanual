// QUÉ RENGLONES MARCADOS «NO VINO» PUEDEN ESTAR FACTURADOS.
//
// «No vino» puede ser un renglón que el lector inventó o un producto facturado
// que no llegó, y lo dice la cuenta del papel (`lecturaGuardada.js`). Lo
// preguntan la lectura guardada y la ganancia (`gananciaDelDeposito.js`).
//
// Módulo puro.

/** Con cuántos «No vino» se prueba cada combinación; con más, todos o ninguno. */
const MAXIMO_A_COMBINAR = 8;

/** Las combinaciones a probar: primero todos, después de a menos. */
export function loFacturadoQueNoVino(noVinieron) {
  if (noVinieron.length > MAXIMO_A_COMBINAR) return [noVinieron];
  const grupos = [];
  for (let n = 1; n < 2 ** noVinieron.length; n++) grupos.push(noVinieron.filter((_, i) => n & (1 << i)));
  return grupos.sort((a, b) => b.length - a.length);
}
