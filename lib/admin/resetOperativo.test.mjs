// CANDADOS DEL RESET OPERATIVO: NADA DE AFUERA DEL PLAN LO PUEDE FRENAR SIN
// QUE EL RESET LO SEPA (issue #102).
//
//   node --import ./scripts/alias-loader.mjs --test lib/admin/resetOperativo.test.mjs
//
// El reset borra las tablas de `PLAN_RESET` en una transacción. Si una tabla de
// afuera del plan las referencia con ON DELETE RESTRICT (o NO ACTION, que para
// esto es lo mismo), basta una fila suya para que PostgreSQL rechace el borrado
// y el reset conteste 500. Eso fue el #102: CuentaPorPagarProveedor apuntando a
// PedidoProveedor, y —relevado al arreglarlo— CajaMovimiento y ConsumoPersonal
// apuntando a Turno.
//
// Este candado arma el grafo de claves foráneas desde las MIGRACIONES —lo que
// PostgreSQL termina teniendo, no lo que dice el schema— y exige que cada clave
// de ese tipo sobre algo que el reset borra —el plan más lo que cae por
// CASCADE desde él— esté en `BLOQUEOS_DEL_RESET`, que el reset chequea antes de
// empezar. Una clave nueva así lo pone rojo nombrándola.
//
// Que el chequeo efectivamente frene el reset por la ruta real, con un 409 y
// sin respaldo escrito, lo prueba `scripts/pruebas-db/resetOperativo.mjs`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { sinComentarios } from "../../scripts/test/sinComentarios.mjs";
import { BLOQUEOS_DEL_RESET, PLAN_RESET, contarBloqueosDelReset, mensajeDeBloqueoDelReset } from "./resetOperativo.js";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const sinComentariosSql = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");

/** Las migraciones, en el orden en que Prisma las aplica. */
function migraciones() {
  return execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "prisma/migrations"], {
    cwd: RAIZ,
    encoding: "utf8",
  })
    .split("\n")
    .filter((r) => r.endsWith("/migration.sql"))
    .sort();
}

const ACCION = { RESTRICT: "RESTRICT", CASCADE: "CASCADE", "SET NULL": "SET NULL", "SET DEFAULT": "SET DEFAULT", "NO ACTION": "NO ACTION" };

/**
 * Las claves foráneas vivas al final de todas las migraciones, por nombre:
 * `{ nombre: { hija, padre, alBorrar } }`. La tabla hija es la del último
 * `ALTER TABLE` o `CREATE TABLE` antes de la cláusula.
 */
export function clavesForaneas(textos) {
  const claves = new Map();
  const re =
    /(ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?"([^"]+)")|(CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"([^"]+)")|(DROP\s+CONSTRAINT\s+(?:IF\s+EXISTS\s+)?"([^"]+)")|(CONSTRAINT\s+"([^"]+)"\s+FOREIGN\s+KEY\s*\([^)]*\)\s*REFERENCES\s+"([^"]+)"\s*\([^)]*\)((?:\s+ON\s+(?:DELETE|UPDATE)\s+(?:SET\s+NULL|SET\s+DEFAULT|NO\s+ACTION|RESTRICT|CASCADE))*))/gi;
  for (const texto of textos) {
    let tabla = null;
    for (const m of sinComentariosSql(texto).matchAll(re)) {
      if (m[1]) tabla = m[2];
      else if (m[3]) tabla = m[4];
      else if (m[5]) claves.delete(m[6]);
      else {
        const del = /ON\s+DELETE\s+(SET\s+NULL|SET\s+DEFAULT|NO\s+ACTION|RESTRICT|CASCADE)/i.exec(m[10] || "");
        const alBorrar = del ? ACCION[del[1].toUpperCase().replace(/\s+/g, " ")] : "NO ACTION";
        claves.set(m[8], { hija: tabla, padre: m[9], alBorrar });
      }
    }
  }
  return claves;
}

const claves = clavesForaneas(migraciones().map((r) => readFileSync(path.join(RAIZ, r), "utf8")));

const fuenteRuta = sinComentarios(readFileSync(path.join(RAIZ, "app/api/admin/reset-operativo/route.js"), "utf8"));

/** Las tablas que la transacción borra, en el orden en que las borra. */
const ordenDeLaTransaccion = [...fuenteRuta.matchAll(/\btx\.(\w+)\.deleteMany\(/g)].map((m) => m[1][0].toUpperCase() + m[1].slice(1));

/**
 * En qué paso de la transacción desaparece cada tabla: el de su `deleteMany`,
 * o el de la primera madre que la arrastra por CASCADE. Las claves de todo
 * esto: lo que el reset borra.
 */
function pasoDeCadaTabla() {
  const paso = new Map(ordenDeLaTransaccion.map((t, i) => [t, i]));
  let cambio = true;
  while (cambio) {
    cambio = false;
    for (const { hija, padre, alBorrar } of claves.values()) {
      if (alBorrar !== "CASCADE" || !paso.has(padre)) continue;
      const p = paso.get(padre);
      if (!paso.has(hija) || paso.get(hija) > p) {
        paso.set(hija, p);
        cambio = true;
      }
    }
  }
  return paso;
}

const restringe = (k) => k.alBorrar === "RESTRICT" || k.alBorrar === "NO ACTION";

function loQueBorraElReset() {
  return new Set(pasoDeCadaTabla().keys());
}

test("el plan son exactamente las tablas que la transacción borra", () => {
  assert.ok(ordenDeLaTransaccion.length >= 20, `solo ${ordenDeLaTransaccion.length} deleteMany en la ruta`);
  assert.deepEqual([...new Set(ordenDeLaTransaccion)].sort(), [...PLAN_RESET].sort());
});

test("adentro del plan, toda clave RESTRICT tiene la hija borrada en un paso anterior al de la madre", () => {
  const paso = pasoDeCadaTabla();
  for (const [nombre, k] of claves) {
    if (!restringe(k) || !paso.has(k.padre) || !paso.has(k.hija)) continue;
    assert.ok(
      paso.get(k.hija) < paso.get(k.padre),
      `${k.hija} → ${k.padre} (${nombre}): la hija se borra en el paso ${paso.get(k.hija)} y la madre en el ${paso.get(k.padre)}. ` +
        "En la misma sentencia, una fila de la madre puede salir antes que la hija que la referencia, y PostgreSQL lo rechaza."
    );
  }
});

test("el lector de migraciones encuentra las claves que el #102 tenía, con su acción", () => {
  // Contraprueba del lector: si dejara de ver claves, el candado de abajo
  // quedaría verde sin mirar nada.
  assert.ok(claves.size > 200, `solo ${claves.size} claves`);
  assert.deepEqual(claves.get("CuentaPorPagarProveedor_pedidoProveedorId_fkey"), {
    hija: "CuentaPorPagarProveedor",
    padre: "PedidoProveedor",
    alBorrar: "RESTRICT",
  });
  assert.deepEqual(claves.get("PedidoProveedorDetalle_pedidoId_fkey"), {
    hija: "PedidoProveedorDetalle",
    padre: "PedidoProveedor",
    alBorrar: "CASCADE",
  });
  // Una que se borró y se volvió a crear con otra acción: vale la última.
  assert.equal(claves.get("OfertaLinea_productoLocalId_fkey")?.alBorrar, "CASCADE");
  // Sin ON DELETE escrito, PostgreSQL usa NO ACTION.
  const sinAccion = clavesForaneas([
    'ALTER TABLE "A" ADD CONSTRAINT "A_b_fkey" FOREIGN KEY ("bId") REFERENCES "B"("id");',
  ]);
  assert.equal(sinAccion.get("A_b_fkey").alBorrar, "NO ACTION");
});

test("toda clave RESTRICT o NO ACTION de afuera sobre lo que el reset borra es un bloqueo conocido", () => {
  const borra = loQueBorraElReset();
  const encontradas = [...claves.entries()]
    .filter(([, k]) => restringe(k) && borra.has(k.padre) && !borra.has(k.hija))
    .map(([nombre, k]) => `${k.hija} → ${k.padre} (${nombre})`)
    .sort();
  const conocidas = BLOQUEOS_DEL_RESET.map((b) => `${b.tabla} → ${b.restringe}`);
  for (const e of encontradas) {
    assert.ok(
      conocidas.some((c) => e.startsWith(`${c} `)),
      `${e}: con una sola fila hace fallar el reset. Decidir si su tabla entra a PLAN_RESET o a BLOQUEOS_DEL_RESET.`
    );
  }
  // Y al revés: un bloqueo que ya no bloquea nada se saca de la lista.
  for (const c of conocidas) assert.ok(encontradas.some((e) => e.startsWith(`${c} `)), `${c} ya no es una clave que bloquee`);
});

test("los bloqueos solo informan los que tienen filas, con cantidad y texto", async () => {
  const cantidades = { cuentaPorPagarProveedor: 2, cajaMovimiento: 0, consumoPersonal: 1 };
  const db = Object.fromEntries(Object.entries(cantidades).map(([m, n]) => [m, { count: async () => n }]));
  const bloqueos = await contarBloqueosDelReset(db);
  assert.deepEqual(
    bloqueos.map((b) => [b.tabla, b.cantidad]),
    [
      ["CuentaPorPagarProveedor", 2],
      ["ConsumoPersonal", 1],
    ]
  );
  const mensaje = mensajeDeBloqueoDelReset(bloqueos);
  assert.match(mensaje, /no se borró nada/);
  assert.match(mensaje, /2 cuentas por pagar/);
  assert.match(mensaje, /1 consumo del personal/);
  assert.doesNotMatch(mensaje, /caja en los turnos/);
  assert.deepEqual(await contarBloqueosDelReset({ cuentaPorPagarProveedor: db.cajaMovimiento, cajaMovimiento: db.cajaMovimiento, consumoPersonal: db.cajaMovimiento }), []);
});

test("la ruta chequea los bloqueos antes del respaldo y contesta 409", () => {
  const fuente = fuenteRuta;
  const chequeo = fuente.indexOf("contarBloqueosDelReset(prisma)");
  const respaldo = fuente.indexOf("fs.writeFile(");
  assert.ok(chequeo > 0, "la ruta no cuenta los bloqueos");
  assert.ok(chequeo < respaldo, "los bloqueos se cuentan después de escribir el respaldo");
  assert.match(fuente.slice(chequeo, respaldo), /status:\s*409/);
  assert.doesNotMatch(fuente, /const PLAN_RESET\s*=/, "el plan se define una sola vez, en lib/admin/resetOperativo.js");
});
