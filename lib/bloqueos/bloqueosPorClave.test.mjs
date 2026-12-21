// UN SOLO LUGAR ARMA LAS CLAVES DE LOS BLOQUEOS CONSULTIVOS (AUD-59).
//
//   node --import ./scripts/alias-loader.mjs --test lib/bloqueos/bloqueosPorClave.test.mjs
//
// Un bloqueo consultivo de PostgreSQL es un número, y dos transacciones que
// piden el mismo número se esperan aunque cada una quisiera decir otra cosa. El
// candado de ventas del local era `localId` y el de anular una venta era
// `ventaId`: anular la venta #7 frenaba las ventas del local 7. La cuota de la
// IA usaba 8262026, que choca con la venta o el local 8262026. El par del
// pedido usaba la forma de dos enteros, que choca con los códigos de barras o
// el borrador de transferencia si un depósito tuviera el id de esas constantes.
//
// Desde el arreglo todos piden la clave a `lib/bloqueos/claveDeBloqueo.js`, que
// pone el tipo de bloqueo en los bits altos. Este candado frena dos cosas:
//
//   1. un `pg_advisory` escrito en cualquier otro archivo de la aplicación
//      (código, scripts o migraciones), que es por donde volvería un choque;
//   2. una fábrica que deje de separar los espacios.
//
// Enumerado con `git ls-files --cached --others --exclude-standard`: un archivo
// recién escrito y sin commitear también cuenta (regla 10 de CLAUDE.md).
//
// Contraprueba (2026-12-21): con `SELECT pg_advisory_xact_lock(${ventaId})`
// devuelto a mano a `anular/route.js`, el punto 1 da rojo nombrando la ruta;
// con VENTA y VENTAS_DEL_LOCAL en el mismo número, el punto 2 da rojo.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { ESPACIO_DE_BLOQUEO, claveDeBloqueo, claveEnPgLocks, tomarBloqueo } from "@/lib/bloqueos/claveDeBloqueo";

const FABRICA = "lib/bloqueos/claveDeBloqueo.js";

// Las pruebas de base fuerzan carreras con llaves PROPIAS (70701, la de detener
// un cobro offline) que tienen que ser ajenas a la aplicación. Son números
// chicos: caen en el espacio 0, que la fábrica no le da a nadie, así que no
// pueden chocar con ningún bloqueo real. Cada exención, con su motivo.
const EXENTOS = new Map([
  ["scripts/pruebas-db/carreraForzada.mjs", "`retenerLlaveDePrueba`: retiene una llave de prueba del espacio 0"],
  ["scripts/pruebas-db/aud6Sospechas.mjs", "un disparador de prueba que espera en la llave 70701, del espacio 0"],
  ["scripts/pruebas-db/cobrosOffline.mjs", "un disparador de prueba que espera en CLAVE_DETENER, del espacio 0"],
]);

function archivos() {
  return execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "app", "lib", "components", "scripts", "prisma"],
    { encoding: "utf8" }
  )
    .split("\n")
    .filter((f) => /\.(m?js|cjs|jsx|ts|sql)$/.test(f))
    .filter((f) => !/\.test\.mjs$/.test(f));
}

function sinComentarios(ruta, texto) {
  if (ruta.endsWith(".sql")) return texto.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");
  return texto.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}

test("1 · ningún bloqueo consultivo se arma fuera de la fábrica", () => {
  const lista = archivos();
  assert.ok(lista.length > 1000, `la enumeración trajo ${lista.length} archivos: no está mirando el repo`);
  const afuera = [];
  for (const ruta of lista) {
    if (ruta === FABRICA || EXENTOS.has(ruta)) continue;
    let texto;
    try {
      texto = readFileSync(ruta, "utf8");
    } catch {
      continue; // borrado en el árbol y todavía en el índice
    }
    if (/pg_(try_)?advisory/.test(sinComentarios(ruta, texto))) afuera.push(ruta);
  }
  assert.deepEqual(afuera, [], `bloqueo consultivo armado a mano (va por tomarBloqueo de ${FABRICA}): ${afuera.join(", ")}`);
});

test("1b · cada exención sigue existiendo y sigue necesitándola", () => {
  // Una exención que ya no hace falta es un agujero esperando: la próxima línea
  // que se escriba ahí pasaría sin mirar.
  for (const [ruta, motivo] of EXENTOS) {
    const texto = sinComentarios(ruta, readFileSync(ruta, "utf8"));
    assert.match(texto, /pg_advisory_xact_lock/, `${ruta} ya no necesita la exención (${motivo})`);
  }
});

test("1c · la fábrica toma el bloqueo de transacción, no el de sesión", () => {
  // El de sesión no se suelta si algo explota: una excepción lo deja tomado y
  // todo lo que lo pida espera para siempre.
  const texto = sinComentarios(FABRICA, readFileSync(FABRICA, "utf8"));
  assert.match(texto, /pg_advisory_xact_lock\(/);
  assert.doesNotMatch(texto, /pg_advisory_lock\(|pg_try_advisory/);
});

test("2 · el mismo id en dos espacios da dos claves distintas", () => {
  const espacios = Object.values(ESPACIO_DE_BLOQUEO);
  assert.equal(new Set(espacios).size, espacios.length, "dos tipos de bloqueo comparten número de espacio");
  assert.ok(espacios.every((e) => Number.isInteger(e) && e > 0), "el espacio 0 es de las pruebas");
  for (const id of [1, 7, 8262026, 1852793185]) {
    const claves = espacios.map((e) => claveDeBloqueo(e, id));
    assert.equal(new Set(claves).size, claves.length, `el id ${id} choca entre dos espacios`);
  }
  // El caso de AUD-59, con nombre y apellido.
  assert.notEqual(claveDeBloqueo(ESPACIO_DE_BLOQUEO.VENTA, 7), claveDeBloqueo(ESPACIO_DE_BLOQUEO.VENTAS_DEL_LOCAL, 7));
});

test("2b · el espacio va en los bits altos, también con dos ids o con un texto", () => {
  const espacioDe = (clave) => Number(clave >> 48n);
  assert.equal(espacioDe(claveDeBloqueo(ESPACIO_DE_BLOQUEO.PAR_DEL_PEDIDO, 16_777_215, 16_777_215)), ESPACIO_DE_BLOQUEO.PAR_DEL_PEDIDO);
  assert.equal(espacioDe(claveDeBloqueo(ESPACIO_DE_BLOQUEO.BORRADOR_DE_TRANSFERENCIA, "1:2:3")), ESPACIO_DE_BLOQUEO.BORRADOR_DE_TRANSFERENCIA);
  assert.equal(espacioDe(claveDeBloqueo(ESPACIO_DE_BLOQUEO.CUOTA_DE_IA)), ESPACIO_DE_BLOQUEO.CUOTA_DE_IA);
  // El orden de los ids importa: el par 1→2 no es el 2→1.
  assert.notEqual(claveDeBloqueo(ESPACIO_DE_BLOQUEO.PAR_DEL_PEDIDO, 1, 2), claveDeBloqueo(ESPACIO_DE_BLOQUEO.PAR_DEL_PEDIDO, 2, 1));
  // Y entra en un bigint de PostgreSQL.
  assert.ok(claveDeBloqueo(ESPACIO_DE_BLOQUEO.CUOTA_DE_IA, 2 ** 48 - 1) < 2n ** 63n);
});

test("2c · un id que no entra es un error, no se recorta", () => {
  // Recortarlo haría que dos ids distintos compartan clave.
  assert.throws(() => claveDeBloqueo(ESPACIO_DE_BLOQUEO.VENTA, 2 ** 48), /no entra/);
  assert.throws(() => claveDeBloqueo(ESPACIO_DE_BLOQUEO.PAR_DEL_PEDIDO, 2 ** 24, 1), /no entra/);
  assert.throws(() => claveDeBloqueo(ESPACIO_DE_BLOQUEO.VENTA, -1), /no entra/);
  assert.throws(() => claveDeBloqueo(ESPACIO_DE_BLOQUEO.VENTA, 1.5), /no entra/);
  assert.throws(() => claveDeBloqueo(ESPACIO_DE_BLOQUEO.VENTA, 1, 2, 3, 4), /hasta tres/);
  assert.throws(() => claveDeBloqueo(99, 1), /desconocido/);
  assert.throws(() => claveDeBloqueo(0, 1), /desconocido/);
});

test("3 · tomarBloqueo manda la clave de la fábrica, una sola vez", async () => {
  const enviadas = [];
  const tx = { $executeRaw: (strings, ...valores) => { enviadas.push({ sql: strings.join("?"), valores }); return 0; } };
  await tomarBloqueo(tx, ESPACIO_DE_BLOQUEO.VENTA, 7);
  assert.equal(enviadas.length, 1);
  assert.match(enviadas[0].sql, /pg_advisory_xact_lock\(\?::bigint\)/);
  assert.deepEqual(enviadas[0].valores, [claveDeBloqueo(ESPACIO_DE_BLOQUEO.VENTA, 7)]);
});

test("3b · claveEnPgLocks parte la clave como la muestra PostgreSQL", () => {
  const clave = claveDeBloqueo(ESPACIO_DE_BLOQUEO.VENTA, 7);
  const { classid, objid } = claveEnPgLocks(clave);
  assert.equal((BigInt(classid) << 32n) | BigInt(objid), clave);
  assert.ok(objid >= 0 && objid < 2 ** 32);
});
