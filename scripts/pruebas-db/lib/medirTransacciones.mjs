// scripts/pruebas-db/lib/medirTransacciones.mjs
//
// CUÁNTO TARDA CADA TRANSACCIÓN INTERACTIVA, CONTRA SU PROPIO TOPE (2026-12-09).
//
// Envuelve `$transaction` de los clientes que se le pasen —el de la aplicación,
// `lib/prisma.js`, que es el que usan las rutas, y el de la prueba, que las
// herramientas reciben como `db`— y anota de cada transacción interactiva
// cuánto tardó de punta a punta (con la espera de conexión: es lo que mide
// Prisma contra `maxWait` + `timeout`) y el `timeout` que declaró, o los 5000
// ms de Prisma si no declaró ninguno. La forma de arreglo (`[q1, q2]`) no
// tiene tope de tiempo y no se anota.

/** El tope por defecto de Prisma para una transacción interactiva. */
export const TOPE_POR_DEFECTO_MS = 5_000;

export function medirTransacciones(...clientes) {
  const anotadas = [];
  const originales = [];
  for (const cliente of clientes) {
    const original = cliente.$transaction;
    originales.push([cliente, original]);
    cliente.$transaction = function (arg, opciones) {
      if (typeof arg !== "function") return original.call(this, arg, opciones);
      const tope = Number.isFinite(opciones?.timeout) ? opciones.timeout : TOPE_POR_DEFECTO_MS;
      const inicio = performance.now();
      const anotar = (ok) => anotadas.push({ ms: performance.now() - inicio, tope, ok });
      return original.call(this, arg, opciones).then(
        (r) => {
          anotar(true);
          return r;
        },
        (e) => {
          anotar(false);
          throw e;
        }
      );
    };
  }
  return {
    /** Corre `fn` y devuelve las transacciones que abrió, con la más ajustada primero. */
    async durante(fn) {
      const desde = anotadas.length;
      const resultado = await fn();
      const propias = anotadas.slice(desde).sort((a, b) => b.ms / b.tope - a.ms / a.tope);
      return { resultado, transacciones: propias, peor: propias[0] ?? null };
    },
    restaurar() {
      for (const [cliente, original] of originales) cliente.$transaction = original;
    },
  };
}
