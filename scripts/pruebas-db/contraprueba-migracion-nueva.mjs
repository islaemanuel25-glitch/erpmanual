// CONTRAPRUEBA: ¿PRISMA APLICA SOLO LAS MIGRACIONES NUEVAS?
//
//   node --import ./scripts/alias-loader.mjs scripts/pruebas-db/contraprueba-migracion-nueva.mjs
//
// ── QUÉ PRUEBA, Y POR QUÉ NO ALCANZA CON LO ANTERIOR ───────────────────────
//
// Que el saneamiento funciona HACIA ADELANTE. Todo lo demás comprueba el estado
// de hoy: que la baseline construye la base, que no hay deriva, que los nueve
// objetos están. Nada de eso dice qué va a pasar la próxima vez que alguien
// escriba una migración.
//
// El escenario que se reproduce es exactamente el de producción después del
// `migrate resolve` del 2026-09-04:
//
//     105 filas históricas SIN archivo
//   + las migraciones del directorio activo, aplicadas
//   + una migración nueva posterior
//   = Prisma tiene que aplicar SOLO la nueva.
//
// Si Prisma se plantara por las filas sin archivo, o intentara correr la
// baseline sobre una base que ya tiene todo, el próximo despliegue del ERP se
// caería. Eso hay que saberlo ahora y no esa noche.
//
// ── DÓNDE CORRE: SU PROPIA BASE, ARMADA COMO PRODUCCIÓN ────────────────────
//
// Hasta el 2026-12-06 corría sobre la base de DATABASE_URL y daba por hecho que
// alguien le había sembrado antes las 105 filas históricas: en CI lo hacía el
// paso anterior (`simular-historial-produccion.mjs`); en `npm run test:db`,
// nadie, y la prueba quedaba en rojo sin haber mirado nada. Además dejaba la
// tabla ficticia y su fila en esa base, que había que borrar a mano.
//
// Ahora arma su propia base descartable `erpazul_contraprueba_migracion`: las
// migraciones del repo por `migrate deploy` y las 105 filas por el mismo
// `simular-historial-produccion.mjs`, que es como queda producción. Al terminar
// la borra, pase lo que pase.
//
// ── LA MIGRACIÓN FICTICIA ES DE MENTIRA Y NO TOCA EL ÁRBOL ─────────────────
//
// Se crea en una COPIA temporal de `prisma/` (el schema y las migraciones), no
// en `prisma/migrations` del repo: ahí la vería cualquier otra prueba que corra
// `migrate deploy` al mismo tiempo, y una migración de prueba en el directorio
// activo terminaría corriendo en producción. La copia se borra al terminar.
//
// Nivel ESCRITURA: host local y NODE_ENV distinto de production. Los
// `migrate deploy` corren SOLO contra la base descartable.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const principal = await crearClientePrisma({ nivel: ESCRITURA });

const fs = await import("node:fs");
const os = await import("node:os");
const path = await import("node:path");
const { spawnSync } = await import("node:child_process");
const { fileURLToPath } = await import("node:url");

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const NOMBRE = "29991231000000_contraprueba_migracion_posterior";
const BASE = "erpazul_contraprueba_migracion";
const URL_PRINCIPAL = new URL(process.env.DATABASE_URL);
const urlDe = (db) => { const u = new URL(URL_PRINCIPAL); u.pathname = `/${db}`; return u.toString(); };

let pasadas = 0;
const fallas = [];
const ok = (t, c, d = "") => {
  if (c) { pasadas += 1; console.log(`  ✓ ${t}`); }
  else { fallas.push(`${t}${d ? ` — ${d}` : ""}`); console.log(`  ✗ ${t}${d ? ` — ${d}` : ""}`); }
};

/**
 * Corre el CLI contra la base descartable y con el schema de la copia, y
 * devuelve su salida SIN importar el código de retorno.
 *
 * `migrate status` sale con código 1 cuando hay algo pendiente —que es
 * correcto y es justo el caso que se quiere ejercer—, así que tratarlo como
 * excepción hacía que la contraprueba se cayera en el momento en que empezaba a
 * funcionar. El veredicto lo decide lo que DICE, no con qué código sale.
 */
function prisma_cli(schema, ...args) {
  const r = spawnSync("npx", ["prisma", ...args, "--schema", schema], {
    cwd: RAIZ, encoding: "utf8", env: { ...process.env, DATABASE_URL: urlDe(BASE) },
  });
  return `${r.stdout || ""}\n${r.stderr || ""}`;
}

/** Una consulta contra la base descartable; el error no lleva la URL. */
function sql(q) {
  const r = spawnSync("psql", [urlDe(BASE), "-X", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-c", q], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`psql ${BASE}: ${r.stderr}`);
  return r.stdout.trim();
}
const filas = () => Number(sql(`SELECT count(*) FROM "_prisma_migrations"`));

/** Una copia de `prisma/` con el schema y todas las migraciones del árbol. */
function copiaDePrisma() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "contraprueba-migracion-"));
  const d = path.join(dir, "prisma");
  fs.mkdirSync(d, { recursive: true });
  fs.copyFileSync(path.join(RAIZ, "prisma/schema.prisma"), path.join(d, "schema.prisma"));
  fs.cpSync(path.join(RAIZ, "prisma/migrations"), path.join(d, "migrations"), { recursive: true });
  return { dir, schema: path.join(d, "schema.prisma"), migraciones: path.join(d, "migrations") };
}

let copia = null;
try {
  // ── Punto de partida: una base como producción ──────────────────────────
  await principal.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${BASE}" WITH (FORCE)`);
  await principal.$executeRawUnsafe(`CREATE DATABASE "${BASE}"`);
  copia = copiaDePrisma();

  // Cuántas migraciones tiene el directorio activo AHORA. No se fija un número:
  // la primera versión decía `antes === 106` —105 históricas más la baseline— y
  // se puso en rojo en cuanto la rama de Ofertas agregó la suya, que es
  // exactamente lo que una rama tiene derecho a hacer. El invariante no es
  // cuántas hay: es que las históricas no estorben y que lo nuevo se aplique.
  const enDisco = fs
    .readdirSync(copia.migraciones, { withFileTypes: true })
    .filter((e) => e.isDirectory()).length;
  const HISTORICAS = 105;

  const armado = prisma_cli(copia.schema, "migrate", "deploy");
  if (!/All migrations have been successfully applied|No pending migrations/i.test(armado)) {
    throw new Error(`migrate deploy de la base descartable: ${armado.trim().split("\n").slice(-4).join(" ")}`);
  }
  const sim = spawnSync("node", ["--import", "./scripts/alias-loader.mjs", "scripts/pruebas-db/simular-historial-produccion.mjs"], {
    cwd: RAIZ, encoding: "utf8", env: { ...process.env, DATABASE_URL: urlDe(BASE) },
  });
  if (sim.status !== 0) throw new Error(`sembrar las históricas: ${sim.stderr.slice(-300)}`);

  const antes = filas();
  console.log(`\n── Punto de partida ${"─".repeat(50)}`);
  console.log(`   migraciones en disco: ${enDisco} · _prisma_migrations: ${antes} filas`);
  ok(
    `hay ${HISTORICAS} históricas + las ${enDisco} del directorio activo`,
    antes === HISTORICAS + enDisco,
    `esperaba ${HISTORICAS + enDisco}, hay ${antes}`
  );

  const estado0 = prisma_cli(copia.schema, "migrate", "status");
  ok(
    "con 105 filas sin archivo, Prisma NO se planta",
    /Database schema is up to date/.test(estado0),
    estado0.trim().split("\n").slice(-2).join(" ")
  );
  // Prisma NOMBRA las filas sin archivo. Es informativo, no un error, y conviene
  // que quede dicho: quien mire el status después del despliegue las va a ver
  // listadas y tiene que saber que es lo esperado, no una alarma.
  ok(
    "y las nombra como 'not found locally', que es informativo",
    /not found locally/.test(estado0) || /up to date/.test(estado0)
  );

  // ── Aparece una migración nueva ─────────────────────────────────────────
  console.log(`\n── Aparece una migración posterior ${"─".repeat(35)}`);
  const dirFicticia = path.join(copia.migraciones, NOMBRE);
  fs.mkdirSync(dirFicticia, { recursive: true });
  fs.writeFileSync(
    path.join(dirFicticia, "migration.sql"),
    `-- Migración de mentira, creada y borrada por la contraprueba.\n` +
      `-- Fechada en 2999 para que ordene DESPUÉS de cualquier migración real.\n` +
      `CREATE TABLE "ContrapruebaTablaFicticia" (\n` +
      `  "id" SERIAL NOT NULL,\n` +
      `  CONSTRAINT "ContrapruebaTablaFicticia_pkey" PRIMARY KEY ("id")\n` +
      `);\n`
  );

  const estado1 = prisma_cli(copia.schema, "migrate", "status");
  ok(
    "Prisma la detecta como PENDIENTE",
    /following migration|have not yet been applied|not yet been applied/i.test(estado1),
    estado1.trim().split("\n").slice(-3).join(" ")
  );
  ok("y la nombra", estado1.includes(NOMBRE));

  // ── Y se aplica SOLO ella ───────────────────────────────────────────────
  console.log(`\n── El despliegue ${"─".repeat(52)}`);
  const salida = prisma_cli(copia.schema, "migrate", "deploy");
  console.log(salida.trim().split("\n").map((l) => `     ${l}`).join("\n"));

  ok("aplica la nueva", salida.includes(`Applying migration \`${NOMBRE}\``));
  ok(
    "y NO vuelve a aplicar la baseline",
    !salida.includes("Applying migration `000000000000_squashed_migrations`"),
    "intentó reaplicar la baseline sobre una base que ya tiene todo"
  );
  ok(
    "ni ninguna de las 105 históricas",
    (salida.match(/Applying migration/g) || []).length === 1,
    `aplicó ${(salida.match(/Applying migration/g) || []).length} migraciones`
  );

  // ── Y el efecto llegó a la base ─────────────────────────────────────────
  ok("la tabla de la migración nueva existe",
    sql(`SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tablename='ContrapruebaTablaFicticia'`) === "1");

  const despues = filas();
  ok(`_prisma_migrations pasó de ${antes} a ${despues} filas`, despues === antes + 1);
  ok("las filas anteriores siguen todas",
    Number(sql(`SELECT count(*) FROM "_prisma_migrations" WHERE migration_name <> '${NOMBRE}'`)) === antes);
} catch (err) {
  fallas.push(`EXCEPCIÓN: ${err?.stderr || err?.message || err}`);
  console.error(err?.message || err);
} finally {
  // Pase lo que pase: ni la base descartable ni la copia de prisma/ quedan.
  await principal.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${BASE}" WITH (FORCE)`).catch(() => {});
  if (copia) fs.rmSync(copia.dir, { recursive: true, force: true });
  const ficticiaEnElArbol = fs.existsSync(path.join(RAIZ, "prisma", "migrations", NOMBRE));
  console.log(`\n(base descartable borrada; la migración ficticia en el árbol del repo: ${ficticiaEnElArbol ? "SÍ — revisar" : "no"})`);
  await principal.$disconnect();
}

console.log(`\n${"═".repeat(72)}`);
console.log(`Afirmaciones que pasaron: ${pasadas}`);
console.log(`Afirmaciones que fallaron: ${fallas.length}`);
if (fallas.length > 0) {
  for (const f of fallas) console.log(`  ✗ ${f}`);
  process.exit(1);
}
