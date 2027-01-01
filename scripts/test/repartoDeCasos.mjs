// scripts/test/repartoDeCasos.mjs
//
// CÓMO SE REPARTEN LOS CASOS DE UNA CONTRAPRUEBA ENTRE VARIAS MÁQUINAS. Puro:
// lo usan `scripts/contrapruebas-revision.mjs` y
// `scripts/pruebas-db/contrapruebasRevision.mjs` con `--parte=K/N`, y lo afirma
// `scripts/test/repartoDeCasos.test.mjs`.
//
// El 2027-01-01 las contrapruebas de base, enteras en una máquina, llegaron a
// los veinte minutos de tope y la verificación se cortó. Cada arreglo agrega
// casos, así que subir el tope solo lo posterga: se reparten.
//
// VA SALTEADO Y NO POR TRAMOS: los casos de una misma suite están juntos en la
// lista, y por tramos una máquina se llevaría todos los pesados.

/**
 * Separa `--parte=K/N` del resto de los argumentos. Sin la opción, `parte` es
 * null. Una parte mal escrita o fuera de rango LANZA: correr todo, o nada, en
 * lugar de lo pedido se leería como un verde que no es.
 */
export function leerParte(argumentos) {
  const esParte = (a) => a === "--parte" || a.startsWith("--parte=");
  const pedidas = argumentos.filter(esParte);
  const resto = argumentos.filter((a) => !esParte(a));
  if (pedidas.length === 0) return { parte: null, resto };
  const m = /^--parte=(\d+)\/(\d+)$/.exec(pedidas[0]);
  const k = Number(m?.[1]);
  const n = Number(m?.[2]);
  if (pedidas.length > 1 || !m || n < 1 || k < 1 || k > n) {
    throw new Error(`parte inválida: «${pedidas.join(" ")}». Va --parte=K/N, con K de 1 a N.`);
  }
  return { parte: { k, n }, resto };
}

/** Los casos de una parte: aquellos cuyo lugar en la lista, módulo N, es K-1. */
export function casosDeLaParte(casos, parte) {
  return parte ? casos.filter((_, lugar) => lugar % parte.n === parte.k - 1) : casos;
}
