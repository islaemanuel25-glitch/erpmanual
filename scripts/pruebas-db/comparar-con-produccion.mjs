// COMPARA LA BASE CONSTRUIDA POR LAS MIGRACIONES CONTRA EL ESQUEMA VIGENTE DEL
// REPO, Y NO DEJA PASAR NINGUNA DIFERENCIA.
//
//   node --import ./scripts/alias-loader.mjs scripts/pruebas-db/comparar-con-produccion.mjs
//
// ── CONTRA QUÉ COMPARA, Y POR QUÉ CAMBIÓ ───────────────────────────────────
//
// Hasta el 2026-12-06 comparaba contra `docs/deploy/estructura-produccion/`, un
// retrato de producción del 2026-09-04. Sirvió para lo que se tomó —demostrar
// que la baseline reproducía lo que producción tenía en el squash—, pero como
// prueba de todos los días envejeció el primer día: cada migración legítima
// posterior (tablas, columnas, enums nuevos) salía como "diferencia no
// declarada", y en diciembre eran 1.280. Una prueba que siempre está en rojo no
// mira nada. El retrato queda en docs como constancia de aquel squash.
//
// Ahora compara la base que construyeron las migraciones (la de DATABASE_URL)
// contra el esquema que dice el repo HOY, `prisma/schema.prisma`, con
// `prisma migrate diff --from-url … --to-schema-datamodel …`. Es el mismo
// contrato que producción: producción se construye aplicando estas mismas
// migraciones, y lo que la aplicación espera encontrar es este schema. Y no
// envejece: una migración nueva cambia los dos lados a la vez.
//
// El veredicto lo da `revisar-deriva.mjs`, el mismo que usa CI para el paso
// "El schema y las migraciones dicen lo mismo" (allá desde las migraciones con
// una base sombra; acá desde la base ya construida, que además ve lo que la
// migración dejó DE VERDAD en Postgres). Cero sentencias o rojo: no hay
// diferencias toleradas.
//
// Lo que Prisma no modela —índices parciales, CHECK, triggers y funciones— no
// lo ve este diff en ninguno de los dos lados. De eso se ocupa `estructura.mjs`.
//
// Solo lee: `migrate diff` con `--from-url` introspecciona y no escribe.

import { crearClientePrisma, LECTURA } from "../lib/clientePrisma.mjs";

// La fábrica valida la URL (la puso el operador, nivel lectura) antes de que
// nada la use; el cliente no hace falta para el diff.
const prisma = await crearClientePrisma({ nivel: LECTURA });
await prisma.$disconnect();

const fs = await import("node:fs");
const os = await import("node:os");
const path = await import("node:path");
const { spawnSync } = await import("node:child_process");
const { fileURLToPath } = await import("node:url");

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const diff = spawnSync(
  "npx",
  ["prisma", "migrate", "diff", "--from-url", process.env.DATABASE_URL, "--to-schema-datamodel", path.join(RAIZ, "prisma/schema.prisma"), "--script"],
  { cwd: RAIZ, encoding: "utf8" }
);
if (diff.status !== 0) {
  // El stderr de Prisma no trae la URL; el comando sí, y no se imprime.
  console.error(`prisma migrate diff falló (código ${diff.status}):\n${diff.stderr}`);
  process.exit(1);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deriva-"));
const archivo = path.join(dir, "deriva.sql");
fs.writeFileSync(archivo, diff.stdout);
console.log("── lo que migrate diff propone para llevar la base al schema del repo ──");
console.log(diff.stdout.trim());
console.log("─".repeat(72));

const veredicto = spawnSync(process.execPath, [path.join(RAIZ, "scripts/pruebas-db/revisar-deriva.mjs"), archivo], { encoding: "utf8" });
fs.rmSync(dir, { recursive: true, force: true });
process.stdout.write(veredicto.stdout);
process.stderr.write(veredicto.stderr);
process.exit(veredicto.status ?? 1);
