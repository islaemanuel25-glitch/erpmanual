// AUDITORÍA 2 · CAMBIAR LOS SUELTOS POR UNIDAD MIENTRAS LA CAJA VENDE.
//
//   DATABASE_URL=… npm run test:db -- aud2CambioDeEscalaConVenta
//
// `cambiarSueltosPorUnidad` (lib/productos/cambioDeEscala.js) lee el stock de
// todas las ubicaciones SIN bloquearlo, calcula la cantidad en la escala nueva
// y la escribe como valor absoluto (`cantidad: X`). Una venta que descuenta
// entre esa lectura y esa escritura se pierde: el stock vuelve al valor de
// antes de la venta, convertido.
//
// La carrera se fuerza, no se espera: otra sesión toma la ficha del producto
// con FOR NO KEY UPDATE —el mismo modo que pide el `productoBase.update` del
// cambio—, así que el cambio queda detenido DESPUÉS de leer el stock. La venta
// no choca con esa retención (el detalle de la venta solo pide KEY SHARE sobre
// la ficha), entra entera por la ruta real del POS y confirma. Recién entonces
// se suelta la ficha.
//
// Y la inversa: la venta leyó la ficha con la escala vieja, el cambio confirma
// primero, y la venta descuenta en la escala vieja sobre un stock que ya está
// en la nueva.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const prisma = await crearClientePrisma({ nivel: ESCRITURA });
const { test, after } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { montarLocalPos, abrirCaja, vender, retenerFila, stockDe } = await import("./lib/aud2Fixture.mjs");
const { esperarEnFila } = await import("./carreraForzada.mjs");
const { cambiarSueltosPorUnidad } = await import("../../lib/productos/cambioDeEscala.js");

after(() => prisma.$disconnect());

// Una precondición que no se cumple NO es el defecto: llega roja a la corrida
// aunque el test sea `todo`. Solo la última afirmación de cada uno es el AUD.
function requerir(cond, msg) {
  if (cond) return;
  process.exitCode = 1;
  throw new Error(`PRECONDICIÓN: ${msg}`);
}

const SUELTOS = 10;

test("AUD-21 · una venta entre la lectura y la escritura del cambio de escala no se pierde", {
  todo: "AUD-21: cambiarSueltosPorUnidad lee StockLocal sin FOR UPDATE y escribe cantidad absoluta: pisa la venta que confirmó en el medio",
}, async () => {
  const f = await montarLocalPos(prisma, { marca: `aud21-${Date.now()}`, permisos: ["pos.usar"], stock: 100 });
  const turnoId = await abrirCaja(prisma, f);
  requerir(await stockDe(prisma, f.local.id, f.producto.productoLocalId) === 100, "stock inicial 100");

  const ficha = await retenerFila(prisma, (tx) =>
    tx.$queryRaw`SELECT id FROM "ProductoBase" WHERE id = ${f.producto.baseId} FOR NO KEY UPDATE`);
  let cambio;
  let venta;
  try {
    cambio = prisma.$transaction((tx) => cambiarSueltosPorUnidad(tx, { baseId: f.producto.baseId, nuevo: SUELTOS }));
    // El cambio ya leyó el stock (100) y espera la ficha.
    const esperando = await esperarEnFila(prisma, 1);
    requerir(esperando === 1, "el cambio de escala quedó esperando la ficha");
    venta = await vender(f, turnoId, { clientTxnId: `aud21-${Date.now()}`, cantidad: 1 });
    requerir(venta.ok === true, `la venta entra mientras el cambio espera: ${venta.status} ${venta.error ?? ""}`);
    requerir(await stockDe(prisma, f.local.id, f.producto.productoLocalId) === 99, "la venta descontó 1 en la escala vieja");
  } finally {
    await ficha.soltar();
  }
  const r = await cambio;
  requerir(r.ok === true, `el cambio de escala confirma: ${r.error}`);

  // 99 unidades en la escala vieja son 990 sueltos en la nueva. Hoy queda 1000:
  // la unidad vendida volvió al stock.
  assert.equal(await stockDe(prisma, f.local.id, f.producto.productoLocalId), 99 * SUELTOS);
});

test("AUD-22 · una venta que leyó la escala vieja no descuenta en esa escala sobre el stock ya convertido", {
  todo: "AUD-22: la venta lee sueltos_por_unidad antes de su transacción y descuenta con ese factor sobre un stock que el cambio de escala ya convirtió",
}, async () => {
  const f = await montarLocalPos(prisma, { marca: `aud22-${Date.now()}`, permisos: ["pos.usar"], stock: 100 });
  const turnoId = await abrirCaja(prisma, f);

  // La fila de stock retenida: el cambio de escala llega primero a esperarla
  // (ya escribió la ficha, sin confirmar) y la venta llega segunda, habiendo
  // leído la ficha con la escala vieja.
  const fila = await retenerFila(prisma, (tx) =>
    tx.$queryRaw`SELECT id FROM "StockLocal" WHERE "localId" = ${f.local.id} AND "productoId" = ${f.producto.productoLocalId} FOR UPDATE`);
  let cambio;
  let venta;
  try {
    cambio = prisma.$transaction((tx) => cambiarSueltosPorUnidad(tx, { baseId: f.producto.baseId, nuevo: SUELTOS }));
    requerir(await esperarEnFila(prisma, 1) === 1, "el cambio espera la fila de stock");
    venta = vender(f, turnoId, { clientTxnId: `aud22-${Date.now()}`, cantidad: 1 });
    requerir(await esperarEnFila(prisma, 2) === 2, "la venta también espera la fila de stock");
  } finally {
    await fila.soltar();
  }
  const r = await cambio;
  requerir(r.ok === true, `el cambio de escala confirma: ${r.error}`);
  const v = await venta;
  // Hoy la venta entra (es lo que reproduce el defecto). Si algún día se
  // rechaza, el test deja de reproducir nada y tiene que avisarlo, no pasar.
  requerir(v.ok === true, `la venta entra después del cambio: ${v.status} ${v.error ?? ""}`);
  const detalle = await prisma.ventaDetalle.findFirst({ where: { ventaId: v.ventaId }, select: { cantidadStock: true, sueltosPorUnidadCongelado: true } });
  assert.equal(await stockDe(prisma, f.local.id, f.producto.productoLocalId), 100 * SUELTOS - SUELTOS,
    `stock final; detalle de la venta: ${JSON.stringify(detalle)}`);
});
