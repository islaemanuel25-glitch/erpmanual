// CARRERAS FORZADAS CONTRA EL CANDADO REAL DEL LOCAL.
//
// Lo usan las pruebas de base que necesitan que una carrera OCURRA, no que
// ocurra a veces: scripts/pruebas-db/cobroIdempotente.mjs y
// scripts/pruebas-db/cobrosOffline.mjs.
//
// La prueba toma, desde otra sesión, el MISMO candado que toman
// `/api/pos-ventas/crear` y el registro de cobros offline —por la misma función,
// tomarCandadoDelLocal—, lanza los pedidos y espera, mirando `pg_locks` y no con
// un tiempo fijo, a que estén bloqueados ahí. Recién entonces lo suelta.
//
// Desde AUD-59 sirve para cualquier bloqueo de `lib/bloqueos/claveDeBloqueo.js`
// (`retenerBloqueo`, `esperarEnBloqueo`), por la misma fábrica que usa la
// aplicación, y para las llaves propias de una prueba (`retenerLlaveDePrueba`),
// que son números chicos: espacio 0, ajeno a todo bloqueo real.
//
// Todo vuelve a soltarse en un `finally`: una prueba que falla a mitad no deja
// una sesión reteniendo el candado.

import { tomarCandadoDelLocal } from "../../lib/pos-ventas/candadoDelLocal.js";
import { ESPACIO_DE_BLOQUEO, claveDeBloqueo, claveEnPgLocks, tomarBloqueo } from "../../lib/bloqueos/claveDeBloqueo.js";

/** Corre `tomar(tx)` en una transacción propia y la deja abierta hasta `soltar()`. */
async function retener(prisma, tomar) {
  let liberar;
  const liberado = new Promise((r) => { liberar = r; });
  let avisarTomado;
  const tomado = new Promise((r) => { avisarTomado = r; });
  const retencion = prisma.$transaction(async (tx) => {
    await tomar(tx);
    avisarTomado();
    await liberado;
  }, { maxWait: 10_000, timeout: 60_000 });
  await Promise.race([tomado, retencion]);
  return {
    soltar: async () => {
      liberar();
      await retencion;
    },
  };
}

/**
 * Retiene el candado del local en una transacción propia hasta `soltar()`.
 * @returns {Promise<{ soltar: () => Promise<void> }>}
 */
export function retenerCandadoDelLocal(prisma, localId) {
  return retener(prisma, (tx) => tomarCandadoDelLocal(tx, localId));
}

/** Retiene un bloqueo del sistema (`lib/bloqueos/claveDeBloqueo.js`) hasta `soltar()`. */
export function retenerBloqueo(prisma, espacio, ...partes) {
  return retener(prisma, (tx) => tomarBloqueo(tx, espacio, ...partes));
}

/**
 * Retiene una llave PROPIA DE LA PRUEBA, la que un trigger de la prueba pide para
 * detener a una escritura en un punto conocido. Es un número chico, sin espacio:
 * ningún bloqueo del sistema puede dar ese número.
 */
export function retenerLlaveDePrueba(prisma, n) {
  if (!Number.isSafeInteger(Number(n)) || Number(n) <= 0 || Number(n) >= 2 ** 48) {
    throw new Error(`La llave de prueba ${n} no está en el espacio 0: podría chocar con un bloqueo real`);
  }
  return retener(prisma, (tx) => tx.$executeRaw`SELECT pg_advisory_xact_lock(${Number(n)}::bigint)`);
}

/**
 * Retiene con FOR UPDATE la fila de stock de un producto en un local, hasta
 * `soltar()`. `crear` la actualiza DESPUÉS de crear la venta y antes de
 * confirmar: retenerla deja a `crear` detenido con la venta escrita pero sin
 * confirmar, y con el candado del local tomado.
 */
export async function retenerFilaDeStock(prisma, { localId, productoLocalId }) {
  let liberar;
  const liberado = new Promise((r) => { liberar = r; });
  let avisarTomado;
  const tomado = new Promise((r) => { avisarTomado = r; });
  const retencion = prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "StockLocal" WHERE "localId" = ${localId} AND "productoId" = ${productoLocalId} FOR UPDATE`;
    avisarTomado();
    await liberado;
  }, { maxWait: 10_000, timeout: 60_000 });
  await Promise.race([tomado, retencion]);
  return {
    soltar: async () => {
      liberar();
      await retencion;
    },
  };
}

/**
 * Retiene con FOR UPDATE la fila de un cobro offline, hasta `soltar()`. `crear`
 * la lee con FOR UPDATE después de tomar el candado del local y el turno, y
 * ANTES de escribir la venta: retenerla deja a `crear` detenido justo después de
 * haber comprobado que el turno sigue operativo.
 */
export async function retenerCobroOffline(prisma, clientTxnId) {
  let liberar;
  const liberado = new Promise((r) => { liberar = r; });
  let avisarTomado;
  const tomado = new Promise((r) => { avisarTomado = r; });
  const retencion = prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "CobroOffline" WHERE "clientTxnId" = ${clientTxnId} FOR UPDATE`;
    avisarTomado();
    await liberado;
  }, { maxWait: 10_000, timeout: 60_000 });
  await Promise.race([tomado, retencion]);
  return {
    soltar: async () => {
      liberar();
      await retencion;
    },
  };
}

/**
 * Retiene con FOR UPDATE —el mismo lock de `bloquearTurno`— la fila de un
 * turno, hasta `soltar()`. Pone en fila, en el orden en que llegan, a todos los
 * que toman el turno: corte, cierre, retiro, Caja +/−. El primero que llegó es
 * el primero que lo obtiene al soltar.
 */
export async function retenerTurno(prisma, turnoId) {
  let liberar;
  const liberado = new Promise((r) => { liberar = r; });
  let avisarTomado;
  const tomado = new Promise((r) => { avisarTomado = r; });
  const retencion = prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Turno" WHERE id = ${turnoId} FOR UPDATE`;
    avisarTomado();
    await liberado;
  }, { maxWait: 10_000, timeout: 60_000 });
  await Promise.race([tomado, retencion]);
  return {
    soltar: async () => {
      liberar();
      await retencion;
    },
  };
}

/**
 * Retiene con FOR UPDATE la fila de un usuario, hasta `soltar()`. Insertar un
 * CajaMovimiento toma FOR KEY SHARE sobre su `usuarioId` por la clave foránea:
 * retenerla deja a Caja +/− detenido DESPUÉS de haber tomado y releído el
 * turno, y antes de confirmar.
 */
export async function retenerUsuario(prisma, usuarioId) {
  let liberar;
  const liberado = new Promise((r) => { liberar = r; });
  let avisarTomado;
  const tomado = new Promise((r) => { avisarTomado = r; });
  const retencion = prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Usuario" WHERE id = ${usuarioId} FOR UPDATE`;
    avisarTomado();
    await liberado;
  }, { maxWait: 10_000, timeout: 60_000 });
  await Promise.race([tomado, retencion]);
  return {
    soltar: async () => {
      liberar();
      await retencion;
    },
  };
}

async function esperar(contar, cantidad, tope) {
  const limite = Date.now() + tope;
  let n = await contar();
  while (n < cantidad && Date.now() < limite) {
    await new Promise((r) => setTimeout(r, 25));
    n = await contar();
  }
  return n;
}

/** Cuántas sesiones esperan el bloqueo consultivo de clave `clave` (un bigint). */
function esperarEnClave(prisma, clave, cantidad, tope) {
  const { classid, objid } = claveEnPgLocks(clave);
  const contar = async () => Number((await prisma.$queryRaw`
    SELECT count(*)::int AS n
      FROM pg_locks
     WHERE locktype = 'advisory'
       AND NOT granted
       AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
       AND classid::bigint = ${classid}
       AND objid::bigint = ${objid}
       AND objsubid = 1`)[0].n);
  return esperar(contar, cantidad, tope);
}

/** Cuántas sesiones esperan el candado del local. Espera hasta `cantidad` o el tope. */
export function esperarEnCandadoDelLocal(prisma, localId, cantidad, tope = 30_000) {
  return esperarEnClave(prisma, claveDeBloqueo(ESPACIO_DE_BLOQUEO.VENTAS_DEL_LOCAL, localId), cantidad, tope);
}

/** Cuántas sesiones esperan un bloqueo del sistema. Espera hasta `cantidad` o el tope. */
export function esperarEnBloqueo(prisma, espacio, partes, cantidad, tope = 30_000) {
  return esperarEnClave(prisma, claveDeBloqueo(espacio, ...partes), cantidad, tope);
}

/** Cuántas sesiones esperan una llave propia de la prueba (`retenerLlaveDePrueba`). */
export function esperarEnLlaveDePrueba(prisma, n, cantidad, tope = 30_000) {
  return esperarEnClave(prisma, BigInt(n), cantidad, tope);
}

/**
 * Cuántas sesiones DE ESTA BASE esperan un candado de fila. Espera hasta
 * `cantidad` o el tope.
 *
 * El candado de `transactionid` no lleva base en `pg_locks` (su `database` es
 * NULL), así que filtrar por esa columna no filtraba nada: contaba las esperas
 * de todo el servidor. Mientras las suites corrían de a una daba igual; con las
 * contrapruebas en paralelo, cada una en su base, la espera de OTRO caso se
 * contaba como la propia y "la segunda queda esperando" salía verde con el
 * candado roto (TV-1 y VA-1, 2026-12-06). La base se lee de la sesión que
 * espera, en `pg_stat_activity`.
 */
/**
 * Cuántas sesiones esperan un candado de TABLA sobre `tabla` (un `LOCK TABLE`
 * retenido). Sirve para forzar la carrera de dos INSERT que chocan en un índice
 * único: las lecturas pasan, las dos escrituras quedan paradas acá.
 */
export function esperarEnTabla(prisma, tabla, cantidad, tope = 30_000) {
  const contar = async () => Number((await prisma.$queryRaw`
    SELECT count(*)::int AS n
      FROM pg_locks l
      JOIN pg_stat_activity a ON a.pid = l.pid
     WHERE l.locktype = 'relation'
       AND l.relation = to_regclass(${`"${tabla}"`})
       AND NOT l.granted
       AND a.datname = current_database()`)[0].n);
  return esperar(contar, cantidad, tope);
}

export function esperarEnFila(prisma, cantidad, tope = 30_000) {
  const contar = async () => Number((await prisma.$queryRaw`
    SELECT count(*)::int AS n
      FROM pg_locks l
      JOIN pg_stat_activity a ON a.pid = l.pid
     WHERE l.locktype IN ('transactionid', 'tuple')
       AND NOT l.granted
       AND a.datname = current_database()`)[0].n);
  return esperar(contar, cantidad, tope);
}
