// RELEER EL PEDIDO SIN PISAR LO QUE SE ESTÁ CONTANDO.
//
// Un mapa de la pantalla —cantidades, kilos, costos, por línea del pedido— se
// junta con lo que la base dice ahora, comparando contra lo que decía antes:
//
//   · una línea nueva, o con otro valor en la base, toma el de la base;
//   · una que la base dejó de tener se saca;
//   · las demás quedan como están en la pantalla, que puede tener algo contado
//     y todavía sin guardar.
//
// Módulo puro.

const igual = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * @param {object} enPantalla  lo que se ve
 * @param {object} antes       lo último que había dicho la base
 * @param {object} ahora       lo que dice la base
 */
export function loQueCambioEnLaBase({ enPantalla = {}, antes = {}, ahora = {} }) {
  const salida = { ...enPantalla };
  for (const [id, valor] of Object.entries(ahora)) {
    if (!(id in antes) || !igual(antes[id], valor)) salida[id] = valor;
  }
  for (const id of Object.keys(antes)) {
    if (!(id in ahora)) delete salida[id];
  }
  return salida;
}
