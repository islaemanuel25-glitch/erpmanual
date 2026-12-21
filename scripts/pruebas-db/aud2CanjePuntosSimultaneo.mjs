// AUDITORÍA 2 · DOS CANJES DE PUNTOS DEL MISMO CLIENTE A LA VEZ.
//
//   DATABASE_URL=… npm run test:db -- aud2CanjePuntosSimultaneo
//
// `POST /api/clientes/[id]/puntos` leía el saldo con un `groupBy`, lo comparaba
// y creaba el DEBITO, sin transacción y sin bloquear nada del cliente: dos
// pedidos que leían el mismo saldo gastaban los mismos puntos.
//
// CORREGIDO el 2026-12-21, con AUD-60 (rama `arreglo/aud-60-61`): lee y
// escribe en una transacción, con la fila del cliente tomada antes de leer
// (`lib/pos-ventas/saldoDePuntos.js`). El segundo lee el saldo con el débito
// del primero y se rechaza. Contraprueba (2026-12-21): sin ese FOR UPDATE, rojo.
//
// La carrera se fuerza: otra sesión retiene la fila del cliente con FOR UPDATE.
// Los dos pedidos se detienen en ella —hoy al tomarla antes de leer el saldo;
// antes del arreglo, al insertar el movimiento, que pide KEY SHARE por la clave
// foránea—. Se espera mirando `pg_locks` a que estén los dos ahí y se suelta.
//
// Hoy ninguna pantalla llama a este POST (la del cliente y el POS solo hacen
// GET; el canje del POS va adentro de `pos-ventas/crear`, con el candado del
// local), pero la ruta está publicada y responde a cualquiera con
// `clientes.puntos.canjear`.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const prisma = await crearClientePrisma({ nivel: ESCRITURA });
const { test, after } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { montarLocalPos, abrirCaja, vender, retenerFila, pedido, leer } = await import("./lib/aud2Fixture.mjs");
const { esperarEnFila } = await import("./carreraForzada.mjs");
const rutaPuntos = await import("../../app/api/clientes/[id]/puntos/route.js");

after(() => prisma.$disconnect());

// Una precondición que no se cumple NO es el defecto: llega roja a la corrida
// aunque el test sea `todo`. Solo las afirmaciones finales son el AUD.
function requerir(cond, msg) {
  if (cond) return;
  process.exitCode = 1;
  throw new Error(`PRECONDICIÓN: ${msg}`);
}

test("AUD-25 · dos canjes simultáneos no gastan dos veces los mismos puntos", async () => {
  const marca = `aud25-${Date.now()}`;
  const f = await montarLocalPos(prisma, { marca, permisos: ["pos.usar", "clientes.puntos.canjear"], stock: 1000 });
  await prisma.puntosConfigLocal.create({
    data: { grupoId: f.grupo.id, localId: f.local.id, activo: true, reglasJson: { puntosPorPeso: 0.01 }, redencionJson: { pesoPorPunto: 1 } },
  });
  const cliente = await prisma.cliente.create({ data: { grupoId: f.grupo.id, localId: f.local.id, nombre: `${marca}-cliente` } });
  // Los puntos salen de una venta real: 10 × $1.000 al 0,01 = 100.
  const turnoId = await abrirCaja(prisma, f);
  const v = await vender(f, turnoId, { clientTxnId: `${marca}-v`, cantidad: 10, clienteId: cliente.id });
  requerir(v.ok === true, `la venta que da los puntos entra: ${v.status} ${v.error ?? ""}`);

  const canjear = () => rutaPuntos.POST(
    pedido(`http://ci/api/clientes/${cliente.id}/puntos?localId=${f.local.id}`, { sesion: f.quien.sesion }, { puntos: 100 }),
    { params: Promise.resolve({ id: String(cliente.id) }) },
  ).then(leer);

  const fila = await retenerFila(prisma, (tx) => tx.$queryRaw`SELECT id FROM "Cliente" WHERE id = ${cliente.id} FOR UPDATE`);
  let dos;
  try {
    dos = [canjear(), canjear()];
    requerir(await esperarEnFila(prisma, 2) === 2, "los dos canjes esperan la fila del cliente");
  } finally {
    await fila.soltar();
  }
  const rs = await Promise.all(dos);
  const agg = await prisma.clientePuntoMovimiento.groupBy({ by: ["direccion"], where: { clienteId: cliente.id }, _sum: { puntos: true } });
  const saldo = agg.reduce((s, r) => s + (r.direccion === "CREDITO" ? 1 : -1) * Number(r._sum.puntos || 0), 0);
  assert.equal(rs.filter((r) => r.ok === true).length, 1, `respuestas: ${JSON.stringify(rs.map((r) => [r.status, r.error ?? r.saldoNuevoEstimado]))}; saldo final ${saldo}`);
  assert.ok(saldo >= 0, `saldo final ${saldo}`);
  // El que perdió lo dice: saldo insuficiente, con lo que hay.
  assert.deepEqual(rs.filter((r) => r.ok !== true).map((r) => [r.status, r.error]), [[400, "Saldo insuficiente. Disponible: 0 puntos"]]);
});
