// RECIBIR MERCADERÍA MIENTRAS OTRO TOCA LOS MISMOS PRODUCTOS.
//
//   DATABASE_URL=… npm run test:db -- recibirConcurrente
//
// Hasta el 2026-12-27 recibir convertía lo que entraba con los sueltos por
// unidad leídos antes de abrir la transacción: si alguien los cargaba en el
// medio, el stock entraba en la escala vieja. Y tomaba el stock antes que la
// ficha, al revés que anular una recepción: los dos a la vez se trababan.
//
// Por las rutas reales. Cada carrera se fuerza: otra sesión retiene una fila,
// se encolan las dos operaciones mirando `pg_locks`, y recién entonces se suelta.
//
// Contraprueba (2026-12-27): sacando de `recibir` el bloqueo de las fichas y el
// del stock dan rojo «recibir gana» y las dos carreras contra anular (deadlock).
// Con el código de antes (`fdcd7c0b`) da rojo también «los sueltos se cargan
// primero»: 1005 en vez de 1050.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const prisma = await crearClientePrisma({ nivel: ESCRITURA });
const { test, before, after, afterEach } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { montarLocalPos, abrirCaja, vender, retenerFila, pedido, leer, stockDe } = await import("./lib/aud2Fixture.mjs");
const { crearProductoVendible } = await import("./fixturePos.mjs");
const { esperarEnFila, esperarEnTabla } = await import("./carreraForzada.mjs");
const R = {
  recibir: await import("../../app/api/compras-proveedor/recibir/[id]/route.js"),
  anular: await import("../../app/api/compras-proveedor/recepcion/anular/[id]/route.js"),
  editar: await import("../../app/api/productos/editar/[id]/route.js"),
};

after(() => prisma.$disconnect());
afterEach((t) => { if (!t.passed) process.exitCode = 1; });

let f;
let proveedor;
before(async () => {
  f = await montarLocalPos(prisma, { marca: `recibir-conc-${Date.now()}`, permisos: ["*"] });
  proveedor = await prisma.proveedor.create({ data: { nombre: `${f.local.nombre}-prov` } });
});

const params = (id) => ({ params: Promise.resolve({ id: String(id) }) });
let n = 0;

/** Un producto del local, con 100 en stock y costo $600. */
async function producto() {
  const p = await crearProductoVendible(prisma, {
    grupoId: f.grupo.id, localId: f.local.id, nombre: `${f.local.nombre}-p${(n += 1)}`, precioVenta: 1000, precioCosto: 600, stock: 100,
  });
  await prisma.productoBase.update({ where: { id: p.baseId }, data: { creadoEnLocalId: f.local.id } });
  return p;
}

/** Un pedido ENVIADO, un renglón por producto y en ese orden. */
async function pedir(productos, { cantidad = 5, costo = 600 } = {}) {
  const p = await prisma.pedidoProveedor.create({
    data: { grupoId: f.grupo.id, depositoId: f.local.id, creadoEnLocalId: f.local.id, proveedorId: proveedor.id, estado: "ENVIADO" },
  });
  const recibidos = {};
  for (const x of productos) {
    const d = await prisma.pedidoProveedorDetalle.create({
      data: { pedidoId: p.id, productoLocalId: x.productoLocalId, cantidad, unidad: "UNIDAD", precioCosto: costo },
    });
    recibidos[d.id] = cantidad;
  }
  return { id: p.id, recibidos, total: String(cantidad * costo * productos.length) };
}

const recibir = async (p) => leer(await R.recibir.POST(
  pedido(`http://ci/api/compras-proveedor/recibir/${p.id}`, f.quien, {
    recibidos: p.recibidos, pagoAlProveedor: { estado: "PENDIENTE", totalAPagar: p.total, totalConfirmado: true },
  }),
  params(p.id),
));
const anular = async (p) => leer(await R.anular.POST(
  pedido(`http://ci/api/compras-proveedor/recepcion/anular/${p.id}`, f.quien, { motivo: "Se cargó dos veces" }),
  params(p.id),
));
/** La ficha entera, como la manda el formulario, con los sueltos nuevos. */
async function cargarSueltos(x, sueltos) {
  const b = await prisma.productoBase.findUnique({ where: { id: x.baseId } });
  return leer(await R.editar.PUT(
    pedido(`http://ci/api/productos/editar/${x.baseId}`, f.quien, {
      nombre: b.nombre, unidad_medida: b.unidad_medida, precio_venta: Number(b.precio_venta), precio_costo: Number(b.precio_costo),
      redondeo_100: b.redondeo_100, activo: b.activo, sueltos_por_unidad: sueltos,
    }, "PUT"),
    params(x.baseId),
  ));
}
const stock = (x) => stockDe(prisma, f.local.id, x.productoLocalId);
const bien = (r, que) => assert.equal(r.ok, true, `${que}: ${r.status} ${r.error ?? ""}`);

test("sin nadie en el medio: entra lo pedido, sin sueltos y con sueltos", async () => {
  const [sin, con] = [await producto(), await producto()];
  bien(await cargarSueltos(con, 10), "cargar los sueltos");
  assert.equal(await stock(con), 1000);
  bien(await recibir(await pedir([sin, con])), "recibir");
  assert.deepEqual([await stock(sin), await stock(con)], [105, 1050]);
});

test("los sueltos se cargan primero, con el pedido ya leído: lo que entra se convierte con los nuevos", async () => {
  const x = await producto();
  const p = await pedir([x]);
  const fila = await retenerFila(prisma, (tx) => tx.$queryRaw`SELECT id FROM "PedidoProveedor" WHERE id = ${p.id} FOR UPDATE`);
  let recepcion;
  try {
    recepcion = recibir(p);
    assert.equal(await esperarEnFila(prisma, 1, recepcion), 1, "recibir ya leyó el pedido y espera su fila");
    bien(await cargarSueltos(x, 10), "cargar los sueltos");
  } finally {
    await fila.soltar();
  }
  bien(await recepcion, "recibir");
  // 100 unidades × 10, más 5 × 10.
  assert.equal(await stock(x), 1050);
});

test("recibir gana: los sueltos esperan y convierten también lo que entró", async () => {
  const x = await producto();
  const p = await pedir([x]);
  const fila = await retenerFila(prisma, (tx) =>
    tx.$queryRaw`SELECT id FROM "StockLocal" WHERE "localId" = ${f.local.id} AND "productoId" = ${x.productoLocalId} FOR UPDATE`);
  let recepcion;
  let sueltos;
  try {
    recepcion = recibir(p);
    assert.equal(await esperarEnFila(prisma, 1, recepcion), 1, "recibir tiene la ficha y espera el stock");
    sueltos = cargarSueltos(x, 10);
    assert.equal(await esperarEnFila(prisma, 2, sueltos), 2, "cargar los sueltos espera a recibir");
  } finally {
    await fila.soltar();
  }
  const [r, s] = await Promise.all([recepcion, sueltos]);
  bien(r, "recibir");
  bien(s, "cargar los sueltos");
  assert.equal(await stock(x), 1050);
});

for (const [primero, segundo] of [["recibir", "anular"], ["anular", "recibir"]]) {
  test(`${primero} primero, ${segundo} después, con los mismos productos al revés: terminan los dos`, async () => {
    const [a, b] = [await producto(), await producto()];
    // La que se va a anular subió el costo a $650; la nueva lo lleva a $660, así
    // que las dos escriben stock y ficha.
    const vieja = await pedir([a, b], { costo: 650 });
    bien(await recibir(vieja), "la primera recepción");
    const nueva = await pedir([b, a], { costo: 660, cantidad: 7 });
    const correr = { recibir: () => recibir(nueva), anular: () => anular(vieja) };

    const fila = await retenerFila(prisma, (tx) =>
      tx.$queryRaw`SELECT id FROM "StockLocal" WHERE "localId" = ${f.local.id} AND "productoId" = ANY(${[a.productoLocalId, b.productoLocalId]}::int[]) FOR UPDATE`);
    let una;
    let otra;
    try {
      una = correr[primero]();
      assert.equal(await esperarEnFila(prisma, 1, una), 1, `${primero} espera el stock`);
      otra = correr[segundo]();
      assert.equal(await esperarEnFila(prisma, 2, otra), 2, `${segundo} también espera`);
    } finally {
      await fila.soltar();
    }
    const [x, y] = await Promise.all([una, otra]);
    bien(x, primero);
    bien(y, segundo);
    // 100, más 7 de la nueva: los 5 de la anulada entraron y salieron.
    assert.deepEqual([await stock(a), await stock(b)], [107, 107]);
    // El costo de la recepción que vale: la anulada no lo pisa.
    const costos = await prisma.productoBase.findMany({ where: { id: { in: [a.baseId, b.baseId] } }, select: { precio_costo: true } });
    assert.deepEqual(costos.map((c) => Number(c.precio_costo)), [660, 660]);
  });
}

test("recibir a la vez que la caja vende el mismo producto: terminan los dos", async () => {
  const x = await producto();
  const p = await pedir([x], { costo: 660 });
  const turnoId = await abrirCaja(prisma, f);
  const tabla = await retenerFila(prisma, (tx) => tx.$executeRawUnsafe(`LOCK TABLE "VentaDetalle" IN SHARE ROW EXCLUSIVE MODE`));
  let venta;
  let recepcion;
  try {
    venta = vender(f, turnoId, { clientTxnId: `recibir-venta-${Date.now()}`, producto: x });
    assert.equal(await esperarEnTabla(prisma, "VentaDetalle", 1, venta), 1, "la venta tiene el stock tomado");
    recepcion = recibir(p);
    assert.equal(await esperarEnFila(prisma, 1, recepcion), 1, "recibir tiene la ficha y espera el stock");
  } finally {
    await tabla.soltar();
  }
  const [v, r] = await Promise.all([venta, recepcion]);
  bien(v, "vender");
  bien(r, "recibir");
  assert.equal(await stock(x), 104);
});
