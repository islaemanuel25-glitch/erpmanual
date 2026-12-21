// UNA SESIÓN DE psql QUE RETIENE ALGO HASTA QUE LA PRUEBA LA SUELTA (2026-12-21).
//
// Lo usan las pruebas de base que necesitan una transacción de OTRA conexión
// con un candado tomado mientras corre un deploy, un precheck o una activación:
// recuperacionLibroStock, recuperacionLibroCostos, libroCostos y
// migracionCajaPorOperador.
//
// Antes cada una tenía su `retener(db, segundos)`: una transacción que dormía
// N segundos, y la prueba esperaba M a ciegas antes de seguir. En una máquina
// lenta la retención podía no haber tomado nada todavía, o haberse soltado ya,
// cuando el deploy llegaba, y eso daba rojo sin defecto. Ahora:
//
//   · la retención dura hasta `soltar()`, que termina su sesión (y con eso se
//     deshace la transacción);
//   · `adentro()` espera, mirando pg_stat_activity, a que la sesión esté
//     durmiendo DENTRO de su transacción, o sea con lo suyo ya tomado; con
//     `segundos`, además, a que la transacción esté abierta hace más que eso.
//
// No hay tope de reloj que decida nada: una guarda de diez minutos avisa que
// la prueba se colgó.

import { spawn, spawnSync } from "node:child_process";

let retenciones = 0;

/** La URL que psql acepta: sin los parámetros de Prisma (`schema`, `connection_limit`…). */
function paraPsql(url, nombre = null) {
  const u = new URL(url);
  u.search = "";
  if (nombre) u.searchParams.set("application_name", nombre);
  return u.toString();
}

function contar(url, q) {
  const r = spawnSync("psql", [paraPsql(url), "-X", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-c", q], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`psql: ${r.stderr}`);
  return Number(r.stdout.trim());
}

/**
 * Abre en `url` una sesión que corre `BEGIN; <cuerpo>;` y se queda adentro.
 * @returns {{ adentro: (segundos?: number) => Promise<void>, soltar: () => Promise<void> }}
 */
export function sesionRetenida(url, cuerpo) {
  retenciones += 1;
  const nombre = `retencion-${process.pid}-${retenciones}`;
  // Diez minutos como guarda: si lo que se prueba esperara detrás de la
  // retención (un tope de espera roto), la prueba termina en rojo y no colgada.
  const h = spawn("psql", [paraPsql(url, nombre), "-X", "-q", "-c", `BEGIN; ${cuerpo}; SELECT pg_sleep(600); ROLLBACK;`], { stdio: "ignore" });
  const terminada = new Promise((resolve) => h.on("close", resolve));
  const donde = `application_name = '${nombre}' AND datname = current_database()`;
  return {
    /** ¿Sigue ahora mismo adentro, con lo suyo tomado? Una lectura, no una espera. */
    sigueAdentro() {
      return contar(url, `SELECT count(*) FROM pg_stat_activity WHERE ${donde} AND wait_event = 'PgSleep'`) > 0;
    },
    async adentro(segundos = 0) {
      const guarda = Date.now() + 600_000;
      while (contar(url, `SELECT count(*) FROM pg_stat_activity WHERE ${donde} AND wait_event = 'PgSleep'
                           AND now() - xact_start > make_interval(secs => ${Number(segundos)})`) === 0) {
        if (Date.now() > guarda) throw new Error(`colgada: la retención ${nombre} no llegó a tomar lo suyo en diez minutos`);
        await new Promise((r) => setTimeout(r, 25));
      }
    },
    async soltar() {
      contar(url, `SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE ${donde}`);
      await terminada;
    },
  };
}
