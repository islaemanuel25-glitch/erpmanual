// scripts/pruebas-db/lib/libroEnElTiempo.mjs
//
// UN LIBRO DE STOCK CON DÍAS DISTINTOS, EN UNA BASE DESCARTABLE. Lo comparten las
// pruebas de base del Stock Diario: la del motor (`stockDiario.mjs`) y la de la
// API (`stockDiarioApi.mjs`).
//
// El libro estampa el reloj del momento, así que una prueba que corre en un
// minuto escribe todo en el mismo día. Las escrituras se hacen DE VERDAD sobre
// StockLocal —el trigger decide el tipo, los saldos, la identidad congelada y la
// cadena— y después, en la base descartable, se REUBICAN en el tiempo: se
// reescribe `instante` y `dia` de cada movimiento con el momento del guion,
// calculando el día con `libro_stock_dia`, la misma función que usa el trigger.
//
// Solo para bases descartables: escribe el libro, que en cualquier otra base es
// inmutable. No construye ningún cliente: cada prueba trae el suyo, de la fábrica.

import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const DIR_MIGRACIONES = path.join(RAIZ, "prisma", "migrations");

export const MIGRACION_LIBRO = "20260927120000_libro_stock";

export const MIGRACIONES = fs
  .readdirSync(DIR_MIGRACIONES, { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => e.name)
  .sort();

// La tabla con que Prisma registra lo aplicado, con su forma de siempre.
const SQL_TABLA_MIGRACIONES = `CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
  "id" VARCHAR(36) PRIMARY KEY NOT NULL,
  "checksum" VARCHAR(64) NOT NULL,
  "finished_at" TIMESTAMPTZ,
  "migration_name" VARCHAR(255) NOT NULL,
  "logs" TEXT,
  "rolled_back_at" TIMESTAMPTZ,
  "started_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "applied_steps_count" INTEGER NOT NULL DEFAULT 0
)`;

/**
 * Aplica los migration.sql del repo en orden, cada uno en su transacción, y lo
 * anota en `_prisma_migrations` en esa misma transacción, como Prisma.
 *
 * Anotarlo no es decoración: hay migraciones que LEEN esa tabla. La de
 * 20261103120000 (precios del 30/10) toma de ahí cuándo terminó
 * 20261030230000 y, con filas reales en juego y sin ese dato, falla cerrada.
 * Producción la tiene; una base de prueba sembrada antes de aplicar, sin
 * esto, no, y la prueba se caía en una migración que en producción anda.
 *
 * Todas van en UNA sesión de psql, cada una entre su BEGIN y su COMMIT: con
 * un proceso por migración eran 125 arranques de psql y su conexión, y una
 * suite pasaba la mayor parte de su tiempo en eso. Si una falla, psql se
 * planta ahí (ON_ERROR_STOP) y su mensaje nombra el archivo, que lleva el
 * nombre de la migración.
 *
 * Un error no lleva la URL (trae la contraseña): solo lo que dijo psql.
 */
export function aplicarMigraciones(url, { hasta = null, solo = null } = {}) {
  const lista = solo ?? MIGRACIONES.filter((m) => hasta === null || m < hasta);
  if (lista.length === 0) return 0;
  const guion = [`${SQL_TABLA_MIGRACIONES};`];
  for (const m of lista) {
    const archivo = path.join(DIR_MIGRACIONES, m, "migration.sql");
    const texto = fs.readFileSync(archivo);
    const checksum = createHash("sha256").update(texto).digest("hex");
    // Un `CREATE INDEX CONCURRENTLY` no se admite dentro de BEGIN/COMMIT, y
    // Prisma tampoco lo envuelve: va solo en su archivo y se aplica así, sin
    // transacción (desde `20261220041946_venta_local_fecha_indice`, AUD-52).
    const sinTransaccion = /\bCONCURRENTLY\b/i.test(String(texto).replace(/--[^\n]*/g, ""));
    guion.push(
      ...(sinTransaccion ? [] : ["BEGIN;"]),
      `\\i '${archivo}'`,
      `INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, applied_steps_count)
        VALUES ('${randomUUID()}', '${checksum}', clock_timestamp(), '${m}', 1);`,
      ...(sinTransaccion ? [] : ["COMMIT;"])
    );
  }
  try {
    execFileSync("psql", [url, "-X", "-q", "-v", "ON_ERROR_STOP=1"], {
      input: `${guion.join("\n")}\n`,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch (e) {
    throw new Error(`aplicar migraciones: ${String(e.stderr ?? "").trim() || "psql falló"}`);
  }
  return lista.length;
}

/** Las migraciones del libro en adelante: se aplican DESPUÉS de sembrar, así el punto cero tiene filas. */
export const aplicarLibroEnAdelante = (url) => aplicarMigraciones(url, { solo: MIGRACIONES.filter((m) => m >= MIGRACION_LIBRO) });

/**
 * Un local sembrado en una base que está en el esquema de ANTES. Devuelve su id.
 *
 * Con el cliente no se puede, ni con `select`: Prisma manda en el INSERT toda
 * columna con valor por defecto, y una agregada después —`noConfirmaRecepcion`,
 * 2026-12-18— no existe todavía en esa base. Por eso va el INSERT crudo, con
 * las tres columnas que existen desde el principio.
 */
export async function localEnEsquemaViejo(cliente, nombre, { esDeposito = false } = {}) {
  const [fila] = await cliente.$queryRaw`INSERT INTO "Local" ("nombre", "es_deposito", "updatedAt") VALUES (${nombre}, ${esDeposito}, now()) RETURNING "id"`;
  return fila.id;
}

// Un momento del guion en hora ARGENTINA, pasado a UTC por PostgreSQL con la zona
// explícita: Node no convierte ninguna hora en estas pruebas.
export const AR = (texto) => `(timestamp '${texto}' AT TIME ZONE 'America/Argentina/Cordoba') AT TIME ZONE 'UTC'`;

/** La primera fila de una consulta. */
export async function uno(c, sql) {
  const filas = await c.$queryRawUnsafe(sql);
  return filas[0];
}

/**
 * El guion: cada paso escribe de verdad y anota qué ids del libro produjo y en
 * qué momento argentino tienen que quedar. `reubicar` los mueve al final.
 */
export function guion(c) {
  const pasos = [];
  const maximo = async () => {
    const [r] = await c.$queryRaw`
      SELECT coalesce((SELECT max("id") FROM "MovimientoStock"), 0)::int AS "m",
             coalesce((SELECT max("id") FROM "ReinterpretacionDeStock"), 0)::int AS "r"`;
    return r;
  };
  return {
    /** El punto cero: todo lo que el libro ya tiene al empezar el guion. */
    async puntoCero(momento) {
      pasos.push({ momento, antes: { m: 0, r: 0 }, despues: await maximo() });
    },
    async paso(momento, fn) {
      const antes = await maximo();
      await fn();
      const despues = await maximo();
      pasos.push({ momento, antes, despues });
      return despues.m - antes.m;
    },
    async reubicar() {
      await c.$executeRawUnsafe(`ALTER TABLE "MovimientoStock" DISABLE TRIGGER "MovimientoStock_inmutable"`);
      await c.$executeRawUnsafe(`ALTER TABLE "ReinterpretacionDeStock" DISABLE TRIGGER "ReinterpretacionDeStock_inmutable"`);
      for (const p of pasos) {
        const t = AR(p.momento);
        await c.$executeRawUnsafe(
          `UPDATE "MovimientoStock" SET "instante" = (${t})::timestamp(3), "dia" = "libro_stock_dia"((${t})::timestamp(3)) WHERE "id" > ${p.antes.m} AND "id" <= ${p.despues.m}`
        );
        await c.$executeRawUnsafe(
          `UPDATE "ReinterpretacionDeStock" SET "instante" = (${t})::timestamp(3), "dia" = "libro_stock_dia"((${t})::timestamp(3)) WHERE "id" > ${p.antes.r} AND "id" <= ${p.despues.r}`
        );
      }
      await c.$executeRawUnsafe(`ALTER TABLE "MovimientoStock" ENABLE TRIGGER "MovimientoStock_inmutable"`);
      await c.$executeRawUnsafe(`ALTER TABLE "ReinterpretacionDeStock" ENABLE TRIGGER "ReinterpretacionDeStock_inmutable"`);
    },
  };
}
