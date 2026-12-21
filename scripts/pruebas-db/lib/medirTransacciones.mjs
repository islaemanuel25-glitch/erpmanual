// scripts/pruebas-db/lib/medirTransacciones.mjs
//
// EL TRABAJO DE CADA TRANSACCIÓN INTERACTIVA, CONTRA SU PROPIO TOPE (2026-12-09,
// contado en vez de cronometrado desde el 2026-12-21).
//
// Envuelve `$transaction` de los clientes que se le pasen —el de la aplicación,
// `lib/prisma.js`, que es el que usan las rutas, y el de la prueba, que las
// herramientas reciben como `db`— y anota de cada transacción interactiva el
// `timeout` que declaró (o los 5000 ms de Prisma si no declaró ninguno) y el
// trabajo que hizo, contado:
//   · sentencias y filas que le pidió a Postgres (`contadorDeConsultas`);
//   · llamadas a funciones de la app en memoria (`contadorDeLlamadas`), que es
//     donde estaba lo lento de corregir códigos: CPU, no consultas.
// También anota cuánto tardó, pero eso se informa y no se juzga: en CI, con las
// pruebas en paralelo, la misma transacción sana tarda el doble.
//
// Las cuentas son de la transacción si no hay otra abierta al mismo tiempo: el
// contador de llamadas se reinicia al abrir cada una. Si dos se solapan, se
// anota `solapada` y quien juzga lo tiene que exigir. La forma de arreglo
// (`[q1, q2]`) no tiene tope de tiempo y no se anota.

/** El tope por defecto de Prisma para una transacción interactiva. */
export const TOPE_POR_DEFECTO_MS = 5_000;

export function medirTransacciones({ clientes, consultas, llamadas, carpetas }) {
  const anotadas = [];
  const originales = [];
  const abiertas = new Set();
  for (const cliente of clientes) {
    const original = cliente.$transaction;
    originales.push([cliente, original]);
    cliente.$transaction = function (arg, opciones) {
      if (typeof arg !== "function") return original.call(this, arg, opciones);
      const tope = Number.isFinite(opciones?.timeout) ? opciones.timeout : TOPE_POR_DEFECTO_MS;
      const anotacion = { tope, ok: null, solapada: abiertas.size > 0 };
      for (const otra of abiertas) otra.solapada = true;
      abiertas.add(anotacion);
      return (async () => {
        await llamadas.contarEnLaApp(carpetas);
        const antes = consultas.contar();
        const inicio = performance.now();
        const anotar = async (ok) => {
          anotacion.ms = performance.now() - inicio;
          anotacion.llamadas = await llamadas.contarEnLaApp(carpetas);
          const despues = consultas.contar();
          // La consulta de las filas leídas es de la medición: no se cuenta.
          anotacion.sentencias = despues.sentencias - antes.sentencias - (anotacion.leidas === undefined ? 0 : 1);
          anotacion.filas = despues.filas - antes.filas - (anotacion.leidas === undefined ? 0 : 1);
          anotacion.ok = ok;
          abiertas.delete(anotacion);
          anotadas.push(anotacion);
        };
        // Al final de la transacción, en su misma conexión: las filas que
        // Postgres leyó y escribió adentro de ELLA. Son contadores de la
        // transacción en curso, no estadísticas compartidas.
        // También cuando la transacción termina tirando un error a propósito,
        // como la previsualización de confirmar_recepcion, que ensaya el cierre
        // y lo deshace: ahí la transacción sigue viva y se puede preguntar. Si
        // el error fue de Postgres, la transacción ya está abortada, la
        // pregunta falla y esa transacción queda sin las filas del servidor.
        const leerFilasDelServidor = async (tx) => {
          const [x] = await tx.$queryRaw`
            SELECT coalesce(sum(seq_tup_read + coalesce(idx_tup_fetch, 0)), 0)::bigint AS "leidas",
                   coalesce(sum(n_tup_ins + n_tup_upd + n_tup_del), 0)::bigint AS "escritas"
              FROM pg_stat_xact_user_tables`;
          anotacion.leidas = Number(x.leidas);
          anotacion.escritas = Number(x.escritas);
        };
        const contando = async (tx) => {
          let r;
          try {
            r = await arg(tx);
          } catch (e) {
            await leerFilasDelServidor(tx).catch(() => {});
            throw e;
          }
          await leerFilasDelServidor(tx);
          return r;
        };
        try {
          const r = await original.call(this, contando, opciones);
          await anotar(true);
          return r;
        } catch (e) {
          await anotar(false);
          throw e;
        }
      })();
    };
  }
  return {
    /** Corre `fn` y devuelve las transacciones que abrió. */
    async durante(fn) {
      const desde = anotadas.length;
      const resultado = await fn();
      return { resultado, transacciones: anotadas.slice(desde) };
    },
    restaurar() {
      for (const [cliente, original] of originales) cliente.$transaction = original;
    },
  };
}
