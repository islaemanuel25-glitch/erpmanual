// LA TABLA APARTE DEL ORIGEN TIENE UNA SOLA PUERTA (SIN-ORIGEN-30-09).
//
//   node --import ./scripts/alias-loader.mjs --test lib/stock/libro/origenResuelto.test.mjs
//
// "OrigenAnotadoDeStock" guarda el documento de los movimientos que el libro
// escribió SIN_ORIGEN y se pudieron emparejar uno a uno. La lee UNA función,
// `movimientosConOrigenResuelto()`, y por ella pasan el detector de anomalías y
// el Valor del Stock. Si una tercera pantalla la leyera por su cuenta, podría
// resolver distinto —tomar lo anotado aunque el libro declare otra cosa, o no
// tomarlo— y los dos lados dejarían de ver lo mismo sin que nada avise.
//
// Qué afirma:
//   1. Ningún archivo de código nombra la tabla fuera de la lista `PUEDEN`,
//      cada uno con su motivo.
//   2. Las consultas del Valor del Stock que leen el origen la usan.
//   3. El detector no lee el libro directo para sus orígenes.
// La semántica —qué devuelve contra PostgreSQL— la prueba
// `scripts/pruebas-db/sinOrigen3009Anotacion.mjs`.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import * as servidor from "./valorDelStockServer.js";
import { movimientosConOrigenResuelto, TABLA_ORIGEN_ANOTADO } from "./origenResuelto.js";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/** Los que pueden nombrar la tabla, con su motivo. Todo otro es una segunda puerta. */
const PUEDEN = new Map([
  ["lib/stock/libro/origenResuelto.js", "la puerta"],
  ["lib/stock/libro/origenResuelto.test.mjs", "este candado"],
  ["prisma/schema.prisma", "el modelo"],
  ["prisma/migrations/20261220152452_origen_anotado_de_stock/migration.sql", "la crea"],
  ["prisma/migrations/20261220152536_sin_origen_30_09_anotacion/migration.sql", "la llena: es la tanda que anota"],
  ["scripts/deploy/sin-origen-30-09/reposicion.sql", "la reposición: borra las filas de la tanda"],
  ["scripts/pruebas-db/sinOrigen3009Anotacion.mjs", "la prueba de base: cuenta y compara las filas"],
]);

const CODIGO = /\.(m?js|jsx|ts|tsx|sql|prisma)$/;

/** El texto sin comentarios de línea (`//` y `--`) ni de bloque: un comentario que la nombra no la lee. */
export const sinComentarios = (texto) =>
  texto.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1").replace(/--[^\n]*/g, "");

/** ¿El texto lee la tabla? Por su nombre de SQL o por el cliente de Prisma. */
export const leeLaTabla = (texto) => /OrigenAnotadoDeStock|origenAnotadoDeStock/.test(sinComentarios(texto));

function archivosDeCodigo() {
  return execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: RAIZ, encoding: "utf8" })
    .split("\n")
    .filter((f) => CODIGO.test(f) && !f.startsWith("docs/") && fs.existsSync(path.join(RAIZ, f)));
}

test("1. nadie fuera de la lista nombra la tabla aparte", () => {
  const ajenos = archivosDeCodigo().filter((f) => !PUEDEN.has(f) && leeLaTabla(fs.readFileSync(path.join(RAIZ, f), "utf8")));
  assert.deepEqual(ajenos, [], `leen "${TABLA_ORIGEN_ANOTADO}" por su cuenta; tienen que pasar por movimientosConOrigenResuelto()`);
  for (const f of PUEDEN.keys()) assert.ok(fs.existsSync(path.join(RAIZ, f)), `${f} está en la lista y no existe: sacarlo`);
});

test("1·contraprueba: el detector de lectores ve el SQL y el cliente, y no ve un comentario", () => {
  assert.equal(leeLaTabla('await db.$queryRaw`SELECT * FROM "OrigenAnotadoDeStock"`'), true);
  assert.equal(leeLaTabla("await prisma.origenAnotadoDeStock.findMany()"), true);
  assert.equal(leeLaTabla("// la tabla OrigenAnotadoDeStock\nconst x = 1;"), false);
  assert.equal(leeLaTabla("-- OrigenAnotadoDeStock\nSELECT 1;"), false);
  assert.equal(leeLaTabla("const url = 'http://x';\nprisma.origenAnotadoDeStock.count()"), true, "una URL no se come el resto de la línea");
});

test("2. las consultas del Valor del Stock que leen el origen lo leen resuelto", () => {
  const puerta = movimientosConOrigenResuelto().sql;
  const consultas = {
    // La lectura única del motor (AUD-51): de ella salen los efectos por origen.
    "sqlMovimientosDeCategoria(todos)": servidor.sqlMovimientosDeCategoria({ localId: 1, desde: "2026-09-28", hasta: "2026-09-30", todos: true }).sql,
    sqlMovimientosDeCategoria: servidor.sqlMovimientosDeCategoria({ localId: 1, desde: "2026-09-28", hasta: "2026-09-30", origenes: ["VENTA"] }).sql,
    sqlMovimientosDeLasPartes: servidor.sqlMovimientosDeLasPartes({ localId: 1, partes: [{ productoLocalId: 1, dia: "2026-09-30", origen: "VENTA" }] }).sql,
    sqlOrigenesPresentes: servidor.sqlOrigenesPresentes({ localId: 1, desde: "2026-09-28", hasta: "2026-09-30" }).sql,
  };
  for (const [nombre, sql] of Object.entries(consultas)) {
    assert.ok(sql.includes(puerta), `${nombre} lee el origen del libro crudo`);
    assert.doesNotMatch(sql.replace(puerta, ""), /"MovimientoStock"/, `${nombre} lee además el libro por fuera de la puerta`);
  }
});

test("2·contraprueba: una consulta que lee el libro crudo no pasa", () => {
  const puerta = movimientosConOrigenResuelto().sql;
  const cruda = 'SELECT DISTINCT m."origen" FROM "MovimientoStock" m';
  assert.equal(cruda.includes(puerta), false);
});

test("3. el detector toma los movimientos de la lectura del Valor del Stock, no del libro", () => {
  // AUD-51: los movimientos del detector son las filas que leyó el motor, con
  // el origen ya resuelto; contexto.js no consulta el libro por su cuenta.
  const fuente = sinComentarios(fs.readFileSync(path.join(RAIZ, "lib/anomalias/contexto.js"), "utf8"));
  assert.doesNotMatch(fuente, /"MovimientoStock"/, "contexto.js lee el libro directo: el origen saldría sin resolver");
  assert.doesNotMatch(fuente, /\$queryRaw/, "contexto.js volvió a leer el período por su cuenta");
  assert.match(fuente, /v\[LIBRO_DEL_PERIODO\]/);
  const motor = sinComentarios(fs.readFileSync(path.join(RAIZ, "lib/stock/libro/valorDelStockServer.js"), "utf8"));
  assert.match(motor, /sqlMovimientosDeCategoria\(\{ localId: l, desde: a, hasta: z, todos: true \}\)/, "el motor no lee el período con la consulta del origen resuelto");
  assert.match(motor, /\[LIBRO_DEL_PERIODO\]: movidos/);
});

test("4. lo anotado solo cuenta si el libro dice SIN_ORIGEN", () => {
  const q = movimientosConOrigenResuelto();
  assert.match(q.text, /CASE WHEN l\."origen" = \$1 AND a\."movimientoId" IS NOT NULL THEN a\."origen" ELSE l\."origen" END AS "origen"/);
  assert.match(q.text, /CASE WHEN l\."origen" = \$2 AND a\."movimientoId" IS NOT NULL THEN a\."origenRef" ELSE l\."origenRef" END AS "origenRef"/);
  assert.deepEqual(q.values, ["SIN_ORIGEN", "SIN_ORIGEN"]);
  assert.match(q.sql, /LEFT JOIN "OrigenAnotadoDeStock" a ON a\."movimientoId" = l\."id"/, "un LEFT JOIN: el que no está anotado no se pierde");
});
