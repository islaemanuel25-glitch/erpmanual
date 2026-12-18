// AUD-54: UNA ESCRITURA AUDITADA ADENTRO DE UNA TRANSACCIÓN PIDE UNA SEGUNDA
// CONEXIÓN DEL POOL (2026-12-18).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- aud5PoolEnTransaccion
//
// El interceptor de la Bitácora (`lib/auditoria/interceptor.js`,
// `auditarParaBitacora`) lee la fila ANTES de cada update / upsert / delete de
// un modelo auditado con el cliente BASE (`delegate.findFirst`), no con el `tx`
// de la transacción. Esa lectura sale por OTRA conexión del mismo pool
// mientras la transacción retiene la suya. Con el pool lleno de transacciones
// que hacen eso, cada una espera una conexión que solo puede soltar otra que
// también está esperando: la lectura vence a los `pool_timeout` segundos, el
// `catch {}` se la traga —la Bitácora pierde el "antes"— y la transacción
// siguió corriendo el reloj de su propio `timeout`.
//
// Se reproduce con el cliente de la aplicación (`lib/prisma.js`) sobre un pool
// chico —2 conexiones, `pool_timeout` de 3 s— y dos transacciones a la vez.
// En producción el pool es de 17 (lib/mcp/config.js, incidente del
// 2026-12-10): hacen falta 17 a la vez, que es lo que pasó ese día.
//
// No depende de la CPU: lo que se mide es la espera del pool, en segundos.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
const { test, after } = await import("node:test");
const assert = (await import("node:assert/strict")).default;

const POOL = 2;
const ESPERA_POOL_S = 3;
const url = new URL(process.env.DATABASE_URL);
url.searchParams.set("connection_limit", String(POOL));
url.searchParams.set("pool_timeout", String(ESPERA_POOL_S));
// El cliente de la aplicación lee DATABASE_URL al construirse.
process.env.DATABASE_URL = url.toString();
const { default: prisma } = await import("../../lib/prisma.js");
const { conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { medirTransacciones } = await import("./lib/medirTransacciones.mjs");

const marca = `aud5pool-${Date.now()}`;
const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
const bases = [];
for (let i = 0; i < POOL; i += 1) {
  bases.push(await c.productoBase.create({ data: { grupoId: grupo.id, nombre: `${marca} ${i}`, unidad_medida: "unidad", precio_costo: 100, precio_venta: 200, activo: true } }));
}

const medir = medirTransacciones(prisma);
/** Una transacción interactiva con UNA escritura auditada, como la de una ruta. */
const unaTransaccion = (b, n) =>
  conAuditoriaPropia(() =>
    prisma.$transaction(async (tx) => {
      await tx.productoBase.update({ where: { id: b.id }, data: { descripcion: `${marca} ${n}` } });
    }, { timeout: 20_000, maxWait: 20_000 })
  );

// Sola: el pool tiene la conexión de sobra.
const sola = await medir.durante(() => unaTransaccion(bases[0], "sola"));
// Tantas a la vez como conexiones tiene el pool.
const juntas = await medir.durante(() => Promise.all(bases.map((b, i) => unaTransaccion(b, `juntas-${i}`))));
medir.restaurar();

const msSola = sola.transacciones[0]?.ms ?? null;
const msJuntas = juntas.transacciones.map((t) => t.ms);
console.log(`Pool de ${POOL} conexiones, pool_timeout ${ESPERA_POOL_S} s.`);
console.log(`Una transacción sola con una escritura auditada: ${Math.round(msSola)} ms.`);
console.log(`${POOL} a la vez: ${msJuntas.map((m) => `${Math.round(m)} ms`).join(", ")}.`);

test("contraprueba: sola, la transacción no espera al pool", () => {
  try {
    assert.ok(msSola !== null && msSola < 1_000, `sola tardó ${Math.round(msSola)} ms`);
  } catch (e) {
    process.exitCode = 1;
    throw e;
  }
});

test(`AUD-54: ${POOL} transacciones con una escritura auditada, en un pool de ${POOL}, no esperan al pool`, {
  todo: "AUD-54: el interceptor lee el 'antes' con el cliente base, fuera de la transacción: con el pool lleno cada escritura auditada espera pool_timeout y la Bitácora pierde el antes.",
}, () => {
  assert.ok(msJuntas.every((m) => m < 1_000), `tardaron ${msJuntas.map((m) => Math.round(m)).join(" y ")} ms`);
});

after(async () => {
  await prisma.$disconnect();
  await c.$disconnect();
});
