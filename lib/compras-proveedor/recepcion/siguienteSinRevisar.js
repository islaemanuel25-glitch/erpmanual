// A QUÉ PRODUCTO SE PASA DESPUÉS DE "REVISADO Y SEGUIR".
//
// El siguiente sin revisar del filtro puesto, contando desde donde se está y
// dando la vuelta; si en el filtro no queda ninguno, el siguiente de toda la
// lista; si no queda ninguno, null: está todo revisado (Emanuel, 2026-12-30).
//
// Módulo puro. `clave` es quien identifica la fila (`claveDeFila`).

/** El que sigue a `actual` en `lista`, dando la vuelta. Nunca el mismo. */
function elQueSigue(lista, actual, { clave, estaRevisada, referencia }) {
  const pendientes = lista.filter((f) => clave(f) !== actual && !estaRevisada(f));
  if (!pendientes.length) return null;
  // Dónde está cada una se mira en la lista ENTERA: la que se acaba de revisar
  // puede no estar más en el filtro, y desde ahí igual hay un "después".
  const lugar = new Map(referencia.map((f, i) => [clave(f), i]));
  const desde = lugar.get(actual) ?? -1;
  return pendientes.find((f) => (lugar.get(clave(f)) ?? -1) > desde) ?? pendientes[0];
}

/**
 * @param filas         todas, en el orden de la pantalla
 * @param visibles      las del filtro puesto
 * @param actual        la clave de la que se acaba de revisar
 * @param clave         (fila) => identificador
 * @param estaRevisada  (fila) => boolean
 */
export function siguienteSinRevisar({ filas = [], visibles = filas, actual, clave, estaRevisada }) {
  const como = { clave, estaRevisada, referencia: filas };
  return elQueSigue(visibles, actual, como) ?? elQueSigue(filas, actual, como);
}
