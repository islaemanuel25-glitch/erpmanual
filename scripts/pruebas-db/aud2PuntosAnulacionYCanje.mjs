// AUDITORÍA 2 · ANULAR UNA VENTA MIENTRAS EL CLIENTE CANJEA SUS PUNTOS EN OTRA CAJA.
//
//   DATABASE_URL=… npm run test:db -- aud2PuntosAnulacionYCanje
//
// La anulación decide cuántos puntos descontar leyendo el saldo del cliente
// (`leerPuntosDeLaAnulacion`, paso 0 de `revertirVenta`) sin bloquear nada del
// cliente: toma el candado de la venta y el turno de la venta. El canje de una
// venta nueva lee el mismo saldo con el candado del LOCAL. Son candados
// distintos, así que no se ordenan entre sí, y cada una descuenta contra un
// saldo que la otra ya gastó. La regla escrita (2026-12-06) es que el saldo no
// baja de 0.
//
// La carrera se fuerza: otra sesión retiene la fila de la venta a anular con
// FOR NO KEY UPDATE —el modo del `venta.updateMany` que marca la anulación—, así
// la anulación queda detenida DESPUÉS de leer el saldo. El canje se cobra en la
// caja de OTRO operador del mismo local (no comparte turno con la anulación),
// confirma, y recién entonces se suelta la venta.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const prisma = await crearClientePrisma({ nivel: ESCRITURA });
const { test, after, afterEach } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { montarLocalPos, abrirCaja, vender, otroOperador, retenerFila, pedido, leer } = await import("./lib/aud2Fixture.mjs");
const { esperarEnFila } = await import("./carreraForzada.mjs");
const rutaAnularVenta = await import("../../app/api/pos-ventas/venta/[id]/anular/route.js");

after(() => prisma.$disconnect());
// No es `todo`: cualquier rojo llega a la corrida (corridaDeBase.test.mjs).
afterEach((t) => { if (!t.passed) process.exitCode = 1; });

const saldo = async (clienteId) => {
  const agg = await prisma.clientePuntoMovimiento.groupBy({ by: ["direccion"], where: { clienteId }, _sum: { puntos: true } });
  return agg.reduce((s, r) => s + (r.direccion === "CREDITO" ? 1 : -1) * Number(r._sum.puntos || 0), 0);
};

// RESULTADO (2026-12-18): defendido. El plan de puntos se arma con el saldo
// viejo, pero `ajustarPuntosCorreccion` vuelve a leer el saldo justo antes de
// escribir y, si no alcanza, rechaza la anulación entera con 409
// (`puntos_insuficientes_para_corregir`). El saldo no queda negativo. La
// anulación sí se rechaza en vez de "descontar hasta 0": quien la reintenta
// después la ve con el saldo nuevo y pasa. Esa relectura tampoco bloquea al
// cliente; la ventana que queda entre leer e insertar es de una sentencia y
// no se pudo forzar con una retención de fila (ver el informe de la auditoría).
test("anular una venta y canjear sus puntos a la vez no deja el saldo de puntos en negativo", async () => {
  const marca = `aud25-${Date.now()}`;
  const f = await montarLocalPos(prisma, { marca, permisos: ["pos.usar", "ventas.corregir_completa"], stock: 1000 });
  await prisma.puntosConfigLocal.create({
    data: { grupoId: f.grupo.id, localId: f.local.id, activo: true, reglasJson: { puntosPorPeso: 0.01 }, redencionJson: { pesoPorPunto: 1 } },
  });
  const cliente = await prisma.cliente.create({ data: { grupoId: f.grupo.id, localId: f.local.id, nombre: `${marca}-cliente` } });
  const turnoA = await abrirCaja(prisma, f);
  const cajeraB = await otroOperador(prisma, f, "b");
  const turnoB = await abrirCaja(prisma, f, cajeraB);

  const x = await vender(f, turnoA, { clientTxnId: `${marca}-x`, cantidad: 10, clienteId: cliente.id });
  assert.equal(x.ok, true, `${x.status} ${x.error ?? ""}`);
  assert.equal(await saldo(cliente.id), 100, "la venta acreditó 100 puntos");
  const version = (await prisma.venta.findUnique({ where: { id: x.ventaId }, select: { version: true } })).version;

  const fila = await retenerFila(prisma, (tx) => tx.$queryRaw`SELECT id FROM "Venta" WHERE id = ${x.ventaId} FOR NO KEY UPDATE`);
  let anulacion;
  try {
    anulacion = rutaAnularVenta.POST(
      pedido(`http://ci/api/pos-ventas/venta/${x.ventaId}/anular`, { sesion: f.quien.sesion }, { motivo: "se cobró a otro cliente", version }),
      { params: Promise.resolve({ id: String(x.ventaId) }) },
    ).then(leer);
    assert.equal(await esperarEnFila(prisma, 1), 1, "la anulación leyó el saldo y espera la venta");
    const canje = await vender(f, turnoB, { clientTxnId: `${marca}-canje`, cantidad: 1, clienteId: cliente.id, quien: cajeraB, puntosCanje: 100, descuentoPorPuntos: 100 });
    assert.equal(canje.ok, true, `el canje entra mientras la anulación espera: ${canje.status} ${canje.error ?? ""}`);
  } finally {
    await fila.soltar();
  }
  const a = await anulacion;
  assert.ok(a.status === 200 || (a.status === 409 && a.code === "puntos_insuficientes_para_corregir"), `${a.status} ${a.code} ${a.error ?? ""}`);

  const movs = await prisma.clientePuntoMovimiento.findMany({ where: { clienteId: cliente.id }, select: { direccion: true, tipo: true, puntos: true }, orderBy: { id: "asc" } });
  assert.ok(await saldo(cliente.id) >= 0, `saldo final ${await saldo(cliente.id)}; movimientos ${JSON.stringify(movs.map((m) => `${m.direccion} ${m.tipo} ${m.puntos}`))}`);
});
