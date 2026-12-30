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

// ── UNA RELECTURA QUE SALIÓ ANTES DE UN GUARDADO TRAE LO DE ANTES ─────────
//
// Corregir el papel relee el pedido sin esperar, y enseguida se guarda lo
// contado: la relectura vuelve con lo viejo y se leía como un cambio de la
// base. Dos cosas lo arreglan: lo que la pantalla guardó queda anotado como lo
// último que dijo la base (`loGuardado`), y a una relectura no se le cree lo
// que se guardó después de que salió (`relojDeGuardados`, `sinLoViejo`).

/**
 * Lo que un guardado deja en la base, por mapa de la pantalla. Null es "sin
 * dato". La cantidad y los kilos vacíos no van: la base vuelve a dar lo pedido.
 */
export function loGuardado(datos = {}) {
  const numero = (v) => (v == null || v === "" ? null : Number(v));
  const salida = {};
  if (numero(datos.cantidadRecibida) !== null) salida.recibidos = Number(datos.cantidadRecibida);
  if (numero(datos.kgRecibidos) !== null) salida.kgRecibidos = Number(datos.kgRecibidos);
  if ("unidadesSueltas" in datos) salida.sueltas = numero(datos.unidadesSueltas);
  if ("unidadesFisicas" in datos) salida.fisicas = numero(datos.unidadesFisicas);
  if ("motivoPrincipal" in datos) {
    salida.motivos = datos.motivoPrincipal ? { principal: datos.motivoPrincipal, detalle: datos.motivoDetalle ?? "" } : null;
  }
  return salida;
}

/** Los mapas de la base con eso anotado en la línea `id`. No cambia los que recibe. */
export function anotarEnLaBase(base, id, guardado) {
  const salida = { ...base };
  for (const [mapa, valor] of Object.entries(guardado)) {
    salida[mapa] = { ...salida[mapa], [id]: valor };
    if (valor === null) delete salida[mapa][id];
  }
  return salida;
}

/** Qué se guardó y cuándo, por mapa y línea, en el orden en que pasó. */
export function relojDeGuardados() {
  let hora = 0;
  const guardados = {};
  return {
    /** Sale una relectura: con qué comparar cuando vuelva. */
    salir: () => ++hora,
    /** Empieza a guardar. Devuelve con qué avisar que terminó, y si quedó guardado. */
    guardar(id, mapas) {
      const suyos = mapas.map((mapa) => {
        guardados[mapa] ??= {};
        return (guardados[mapa][id] ??= { enCurso: 0, termino: 0 });
      });
      for (const g of suyos) g.enCurso += 1;
      return (quedo) => {
        hora += 1;
        for (const g of suyos) {
          g.enCurso -= 1;
          if (quedo) g.termino = hora;
        }
      };
    },
    /** Las líneas de ese mapa que se guardaron, o se están guardando, después. */
    despuesDe: (mapa, salida) =>
      Object.keys(guardados[mapa] ?? {}).filter((id) => {
        const g = guardados[mapa][id];
        return g.enCurso > 0 || g.termino > salida;
      }),
  };
}

/** Lo que trajo la relectura, con las líneas `guardadas` como estaban anotadas. */
export function sinLoViejo({ antes = {}, ahora = {}, guardadas = [] }) {
  const salida = { ...ahora };
  for (const id of guardadas) {
    if (id in antes) salida[id] = antes[id];
    else delete salida[id];
  }
  return salida;
}
