// UN PEDIDO ANULADO NO VUELVE A CONFIRMADO NI A ENVIADO.
//
//   DATABASE_URL=… npm run test:db -- pedidoAnuladoMientrasSeEnvia
//
// Hasta el 2026-12-27 `confirmar` y `marcar-enviado` leían el estado y después
// escribían sin condición: una anulación que entraba en el medio quedaba pisada.
//
// Por las rutas reales. La carrera se fuerza: otra sesión retiene la fila del
// pedido, se encolan la anulación y la otra operación en ese orden mirando
// `pg_locks`, y recién entonces se suelta.
//
// Contraprueba (2026-12-27): sacando `estado: desde` del `where` de
// `cambiarEstadoDelPedido`, las dos carreras dan rojo.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const prisma = await crearClientePrisma({ nivel: ESCRITURA });
const { test, before, after, afterEach } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { montarLocalPos, retenerFila, pedido, leer } = await import("./lib/aud2Fixture.mjs");
const { esperarEnFila } = await import("./carreraForzada.mjs");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const R = {
  anular: await import("../../app/api/compras-proveedor/anular/[id]/route.js"),
  confirmar: await import("../../app/api/compras-proveedor/confirmar/[id]/route.js"),
  "marcar-enviado": await import("../../app/api/compras-proveedor/marcar-enviado/[id]/route.js"),
};

after(() => prisma.$disconnect());
afterEach((t) => { if (!t.passed) process.exitCode = 1; });

let f;
let proveedor;
before(async () => {
  f = await montarLocalPos(prisma, { marca: `ped-anul-${Date.now()}`, permisos: ["compras.crear", "compras.ver"] });
  proveedor = await prisma.proveedor.create({ data: { nombre: `${f.local.nombre}-prov` } });
});

const crearPedido = (estado) => prisma.pedidoProveedor.create({
  data: { grupoId: f.grupo.id, depositoId: f.local.id, creadoEnLocalId: f.local.id, proveedorId: proveedor.id, estado },
});

/** La ruta como la llama la pantalla, con la Bitácora escrita al terminar. */
const llamar = (ruta, pedidoId) => conAuditoriaPropia(async () => {
  const r = await R[ruta].POST(
    pedido(`http://ci/api/compras-proveedor/${ruta}/${pedidoId}`, f.quien, {}),
    { params: Promise.resolve({ id: String(pedidoId) }) },
  );
  await flushAuditoria(prisma, getStore());
  return leer(r);
});

const estadoDe = async (id) => (await prisma.pedidoProveedor.findUnique({ where: { id } })).estado;
const notificaciones = (id) => prisma.notificacion.count({ where: { entidadTipo: "COMPRA_PROVEEDOR", entidadId: id } });
const bitacora = async (id) =>
  (await prisma.auditoriaBitacora.findMany({ where: { grupoId: f.grupo.id }, orderBy: { id: "asc" } }))
    .filter((b) => b.entidadId === String(id) || JSON.stringify(b.cambios ?? []).includes(`"id":"${id}"`))
    .map((b) => b.accion);

for (const [ruta, desde] of [["marcar-enviado", "CONFIRMADO"], ["confirmar", "BORRADOR"]]) {
  test(`anular mientras se llama a ${ruta}: queda ANULADO, la otra contesta 409 y no avisa ni anota`, async () => {
    const { id } = await crearPedido(desde);
    const fila = await retenerFila(prisma, (tx) => tx.$queryRaw`SELECT id FROM "PedidoProveedor" WHERE id = ${id} FOR UPDATE`);
    let anulacion;
    let otra;
    try {
      anulacion = llamar("anular", id);
      assert.equal(await esperarEnFila(prisma, 1, anulacion), 1, "la anulación espera el pedido");
      otra = llamar(ruta, id);
      assert.equal(await esperarEnFila(prisma, 2, otra), 2, `${ruta} ya leyó el estado y espera el pedido`);
    } finally {
      await fila.soltar();
    }
    const [a, o] = await Promise.all([anulacion, otra]);
    assert.equal(a.status, 200, `${a.status} ${a.error ?? ""}`);
    assert.deepEqual([o.status, o.ok, o.estado], [409, false, "ANULADO"], JSON.stringify(o));
    assert.match(o.error, /ANULADO/);

    const p = await prisma.pedidoProveedor.findUnique({ where: { id } });
    assert.deepEqual([p.estado, p.fechaEnviado, p.fechaConfirmado], ["ANULADO", null, null]);
    assert.equal(await notificaciones(id), 0, "no hay notificación de envío");
    assert.deepEqual(await bitacora(id), ["pedido.anular"], "la Bitácora tiene solo la anulación");
  });
}

test("sin nadie en el medio: confirma, marca enviado, avisa una vez y deja las dos filas en la Bitácora", async () => {
  const { id } = await crearPedido("BORRADOR");
  const c = await llamar("confirmar", id);
  assert.deepEqual([c.status, c.ok, c.item?.estado], [200, true, "CONFIRMADO"], JSON.stringify(c));
  assert.ok(c.item.fechaConfirmado);
  const e = await llamar("marcar-enviado", id);
  assert.deepEqual([e.status, e.ok, e.item?.estado], [200, true, "ENVIADO"], JSON.stringify(e));
  assert.ok(e.item.fechaEnviado);
  assert.equal(await estadoDe(id), "ENVIADO");
  assert.equal(await notificaciones(id), 1);
  assert.equal((await bitacora(id)).length, 2, JSON.stringify(await bitacora(id)));
});
