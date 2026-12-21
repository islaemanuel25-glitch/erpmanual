// AUDITORÍA 2 · CAMBIAR LOS SUELTOS POR UNIDAD MIENTRAS LA CAJA VENDE.
//
//   DATABASE_URL=… npm run test:db -- aud2CambioDeEscalaConVenta
//
// `cambiarSueltosPorUnidad` (lib/productos/cambioDeEscala.js) leía el stock de
// todas las ubicaciones SIN bloquearlo, calculaba la cantidad en la escala
// nueva y la escribía como valor absoluto (`cantidad: X`). Una venta que
// descontaba entre esa lectura y esa escritura se perdía: el stock volvía al
// valor de antes de la venta, convertido (AUD-21, corregido el 2026-12-19:
// ahora toma la ficha y las filas de stock antes de leer).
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
// en la nueva (AUD-22, corregido el 2026-12-19: la venta lee la escala después
// de tomar el stock).

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const prisma = await crearClientePrisma({ nivel: ESCRITURA });
const { test, after } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { montarLocalPos, abrirCaja, vender, retenerFila, stockDe, pedido, leer } = await import("./lib/aud2Fixture.mjs");
const rutaAnularVenta = await import("../../app/api/pos-ventas/venta/[id]/anular/route.js");
const { esperarEnFila, esperarEnTabla, esperarEnCualquierCandado } = await import("./carreraForzada.mjs");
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

// AUD-21 está CORREGIDO (2026-12-19): el cambio toma la ficha y las filas de
// stock ANTES de leer. Con la ficha retenida, ahora queda detenido antes de
// leer el stock —no después—, la venta entra y el cambio convierte los 99.
test("AUD-21 · una venta entre la lectura y la escritura del cambio de escala no se pierde", async () => {
  const f = await montarLocalPos(prisma, { marca: `aud21-${Date.now()}`, permisos: ["pos.usar"], stock: 100 });
  const turnoId = await abrirCaja(prisma, f);
  requerir(await stockDe(prisma, f.local.id, f.producto.productoLocalId) === 100, "stock inicial 100");

  const ficha = await retenerFila(prisma, (tx) =>
    tx.$queryRaw`SELECT id FROM "ProductoBase" WHERE id = ${f.producto.baseId} FOR NO KEY UPDATE`);
  let cambio;
  let venta;
  try {
    cambio = prisma.$transaction((tx) => cambiarSueltosPorUnidad(tx, { baseId: f.producto.baseId, nuevo: SUELTOS }));
    // El cambio espera la ficha. Antes del arreglo ya había leído el stock
    // (100); ahora la toma primero y todavía no leyó nada.
    const esperando = await esperarEnFila(prisma, 1, cambio);
    requerir(esperando === 1, "el cambio de escala quedó esperando la ficha");
    // Sin plazo de reloj: si el cambio ya tomó la fila de stock (leyó antes de
    // tomar la ficha), la venta lo espera a él y él a la ficha, y eso se ve en
    // Postgres como un SEGUNDO esperando. Antes se le daban 15 s a la venta, y
    // en una máquina lenta una venta sin espera también puede tardar eso.
    const enCurso = vender(f, turnoId, { clientTxnId: `aud21-${Date.now()}`, cantidad: 1 });
    enCurso.catch(() => {});
    const esperanAhora = await esperarEnCualquierCandado(prisma, 2, enCurso);
    assert.equal(esperanAhora, 1, "la venta entra mientras el cambio espera la ficha: el cambio no tomó el stock antes de leerla");
    venta = await enCurso;
    requerir(venta.ok === true, `la venta entra mientras el cambio espera: ${venta.status} ${venta.error ?? ""}`);
    requerir(await stockDe(prisma, f.local.id, f.producto.productoLocalId) === 99, "la venta descontó 1 en la escala vieja");
  } finally {
    await ficha.soltar();
  }
  const r = await cambio;
  requerir(r.ok === true, `el cambio de escala confirma: ${r.error}`);

  // 99 unidades en la escala vieja son 990 sueltos en la nueva. Antes quedaba
  // 1000: la unidad vendida volvía al stock.
  assert.equal(await stockDe(prisma, f.local.id, f.producto.productoLocalId), 99 * SUELTOS);
});

test("AUD-21 · una venta que llega con el stock ya leído por el cambio espera, no se cuela", async () => {
  const f = await montarLocalPos(prisma, { marca: `aud21b-${Date.now()}`, permisos: ["pos.usar"], stock: 100 });
  const turnoId = await abrirCaja(prisma, f);

  // El hueco: el cambio ya leyó el stock y está escribiendo la ficha, cuyo
  // trigger anota la `ReinterpretacionDeStock`. Retener esa tabla lo deja
  // detenido ahí, entre la lectura y la escritura del stock.
  const tabla = await retenerFila(prisma, (tx) => tx.$executeRawUnsafe(`LOCK TABLE "ReinterpretacionDeStock" IN SHARE ROW EXCLUSIVE MODE`));
  let cambio;
  let venta;
  try {
    cambio = prisma.$transaction((tx) => cambiarSueltosPorUnidad(tx, { baseId: f.producto.baseId, nuevo: SUELTOS }));
    requerir(await esperarEnTabla(prisma, "ReinterpretacionDeStock", 1, cambio) === 1, "el cambio quedó detenido después de leer el stock");
    venta = vender(f, turnoId, { clientTxnId: `aud21b-${Date.now()}`, cantidad: 1 });
    venta.catch(() => {});
    // La venta no puede descontar: la fila de stock la tiene el cambio.
    assert.equal(await esperarEnFila(prisma, 1, venta), 1, "la venta espera la fila de stock que tomó el cambio");
    assert.equal(await stockDe(prisma, f.local.id, f.producto.productoLocalId), 100, "y no descontó nada todavía");
  } finally {
    await tabla.soltar();
  }
  const r = await cambio;
  requerir(r.ok === true, `el cambio de escala confirma: ${r.error}`);
  const v = await venta;
  requerir(v.ok === true, `la venta entra después del cambio: ${v.status} ${v.error ?? ""}`);
  // La venta no se perdió y descontó una unidad en la escala nueva (10 sueltos,
  // no 1: eso era AUD-22, corregido): 1000 convertidos menos 10.
  assert.equal(await stockDe(prisma, f.local.id, f.producto.productoLocalId), 100 * SUELTOS - SUELTOS, "la venta descontó sobre el stock convertido");
});

test("AUD-21 · cambiar la escala de una ficha sin ubicaciones no se cae", async () => {
  const f = await montarLocalPos(prisma, { marca: `aud21c-${Date.now()}`, permisos: ["pos.usar"], stock: 100 });
  const base = await prisma.productoBase.create({
    data: { grupoId: f.grupo.id, nombre: "aud21c-sin-ubicaciones", unidad_medida: "unidad", precio_costo: 600, precio_venta: 1000, redondeo_100: false, activo: true },
  });
  const r = await prisma.$transaction((tx) => cambiarSueltosPorUnidad(tx, { baseId: base.id, nuevo: SUELTOS }));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal((await prisma.productoBase.findUnique({ where: { id: base.id } })).sueltos_por_unidad, SUELTOS);
});

// AUD-22 está CORREGIDO (2026-12-19): la venta toma las filas de stock que va
// a tocar y RECIÉN DESPUÉS lee la escala, adentro de su transacción
// (`bloquearStockDeLosProductos`, lib/combos/ventaConsumo.js). Antes la leía
// afuera, esperaba al cambio con el N viejo y descontaba 1 sobre 1000: 999.
test("AUD-22 · una venta que esperó al cambio de escala descuenta en la escala nueva", async () => {
  const f = await montarLocalPos(prisma, { marca: `aud22-${Date.now()}`, permisos: ["pos.usar"], stock: 100 });
  const turnoId = await abrirCaja(prisma, f);

  // La fila de stock retenida: el cambio de escala llega primero a esperarla
  // (ya tiene la ficha, todavía no leyó nada) y la venta llega segunda. Antes
  // del arreglo la venta ya traía leída la escala vieja; ahora la lee recién
  // cuando consigue la fila, con el cambio ya confirmado.
  const fila = await retenerFila(prisma, (tx) =>
    tx.$queryRaw`SELECT id FROM "StockLocal" WHERE "localId" = ${f.local.id} AND "productoId" = ${f.producto.productoLocalId} FOR UPDATE`);
  let cambio;
  let venta;
  try {
    cambio = prisma.$transaction((tx) => cambiarSueltosPorUnidad(tx, { baseId: f.producto.baseId, nuevo: SUELTOS }));
    requerir(await esperarEnFila(prisma, 1, cambio) === 1, "el cambio espera la fila de stock");
    venta = vender(f, turnoId, { clientTxnId: `aud22-${Date.now()}`, cantidad: 1 });
    requerir(await esperarEnFila(prisma, 2, venta) === 2, "la venta también espera la fila de stock");
  } finally {
    await fila.soltar();
  }
  const r = await cambio;
  requerir(r.ok === true, `el cambio de escala confirma: ${r.error}`);
  const v = await venta;
  // La venta entra: el arreglo no la rechaza, la hace descontar bien. Si algún
  // día se rechaza, el test deja de probar el camino y tiene que avisarlo.
  requerir(v.ok === true, `la venta entra después del cambio: ${v.status} ${v.error ?? ""}`);
  const detalle = await prisma.ventaDetalle.findFirst({ where: { ventaId: v.ventaId }, select: { cantidadStock: true, sueltosPorUnidadCongelado: true } });
  assert.equal(await stockDe(prisma, f.local.id, f.producto.productoLocalId), 100 * SUELTOS - SUELTOS,
    `stock final; detalle de la venta: ${JSON.stringify(detalle)}`);
  // Y congela la escala con que descontó: anularla devuelve 10 sueltos, no 100.
  assert.deepEqual({ ...detalle, cantidadStock: Number(detalle.cantidadStock) }, { cantidadStock: SUELTOS, sueltosPorUnidadCongelado: SUELTOS });
});

// AUD-22b, corregido el 2026-12-19: lo mismo del lado de la DEVOLUCIÓN. La
// anulación convierte lo que la venta consumió al N de hoy, y ese N lo leía con
// la venta, antes de tomar el stock. Si esperaba a un cambio de escala,
// devolvía en la escala vieja sobre el stock ya convertido: 990 + 1 = 991 en
// vez de 990 + 10 = 1000. Ahora `revertirVenta` toma el stock con
// `bloquearStockDeLosProductos` y recién después lee el N.
test("AUD-22b · una anulación que esperó al cambio de escala devuelve en la escala nueva", async () => {
  const f = await montarLocalPos(prisma, { marca: `aud22c-${Date.now()}`, permisos: ["pos.usar", "ventas.corregir_completa"], stock: 100 });
  const turnoId = await abrirCaja(prisma, f);
  const v = await vender(f, turnoId, { clientTxnId: `aud22c-${Date.now()}`, cantidad: 1 });
  requerir(v.ok === true, `la venta entra: ${v.status} ${v.error ?? ""}`);
  requerir(await stockDe(prisma, f.local.id, f.producto.productoLocalId) === 99, "la venta descontó 1 en la escala de hoy (sin sueltos)");
  const { version } = await prisma.venta.findUnique({ where: { id: v.ventaId }, select: { version: true } });

  // La fila de stock retenida: el cambio llega primero a esperarla, con la
  // ficha ya tomada; la anulación llega segunda.
  const fila = await retenerFila(prisma, (tx) =>
    tx.$queryRaw`SELECT id FROM "StockLocal" WHERE "localId" = ${f.local.id} AND "productoId" = ${f.producto.productoLocalId} FOR UPDATE`);
  let cambio;
  let anulacion;
  try {
    cambio = prisma.$transaction((tx) => cambiarSueltosPorUnidad(tx, { baseId: f.producto.baseId, nuevo: SUELTOS }));
    cambio.catch(() => {});
    requerir(await esperarEnFila(prisma, 1, cambio) === 1, "el cambio espera la fila de stock");
    anulacion = (async () => leer(await rutaAnularVenta.POST(
      pedido(`http://ci/api/pos-ventas/venta/${v.ventaId}/anular`, { sesion: f.quien.sesion }, { motivo: "ticket duplicado", version }),
      { params: Promise.resolve({ id: String(v.ventaId) }) },
    )))();
    anulacion.catch(() => {});
    requerir(await esperarEnFila(prisma, 2, anulacion) === 2, "la anulación también espera la fila de stock");
  } finally {
    await fila.soltar();
  }
  const r = await cambio;
  requerir(r.ok === true, `el cambio de escala confirma: ${r.error}`);
  const a = await anulacion;
  requerir(a.ok === true, `la anulación confirma: ${a.status} ${a.error ?? ""}`);
  // 99 unidades convertidas son 990; la unidad vendida vuelve como 10 sueltos.
  assert.equal(await stockDe(prisma, f.local.id, f.producto.productoLocalId), 100 * SUELTOS);
});

// Sin abrazo mortal, con las dos operaciones al mismo tiempo y cruzadas en el
// peor momento: la venta ya tiene la fila de stock y el cambio ya tiene la
// ficha. Es el cruce que cerraría un ciclo si la venta, con el stock en la
// mano, pidiera la ficha en un modo que choque con el del cambio. No se espera
// a que la suerte lo produzca —largándolas juntas casi nunca se cruzan ahí—:
// se fuerza. Otra sesión retiene las inserciones en `VentaDetalle`, así que la
// venta queda detenida DESPUÉS de tomar y descontar el stock; recién entonces
// arranca el cambio, toma la ficha y se pone a esperar la fila. Al soltar, la
// venta termina —sus detalles solo piden KEY SHARE sobre la ficha— y el cambio
// convierte lo que quedó. Un abrazo mortal lo corta PostgreSQL abortando a una
// (40P01), y el `ok` de cada una lo atrapa; el plazo, una espera eterna.
test("AUD-22 · venta y cambio de escala cruzados: ninguno aborta", async () => {
  const f = await montarLocalPos(prisma, { marca: `aud22b-${Date.now()}`, permisos: ["pos.usar"], stock: 100 });
  const turnoId = await abrirCaja(prisma, f);

  const tabla = await retenerFila(prisma, (tx) => tx.$executeRawUnsafe(`LOCK TABLE "VentaDetalle" IN SHARE ROW EXCLUSIVE MODE`));
  let venta;
  let cambio;
  try {
    venta = vender(f, turnoId, { clientTxnId: `aud22b-${Date.now()}`, cantidad: 1 });
    venta.catch(() => {});
    requerir(await esperarEnTabla(prisma, "VentaDetalle", 1, venta) === 1, "la venta quedó detenida con el stock tomado");
    cambio = prisma.$transaction((tx) => cambiarSueltosPorUnidad(tx, { baseId: f.producto.baseId, nuevo: SUELTOS }));
    cambio.catch(() => {});
    requerir(await esperarEnFila(prisma, 1, cambio) === 1, "el cambio tomó la ficha y espera la fila que tiene la venta");
  } finally {
    await tabla.soltar();
  }
  // Sin plazo de reloj: un abrazo mortal entre dos sesiones lo corta Postgres
  // (40P01) y cae en el `ok`. Antes había además una carrera de 20 s, que en
  // una máquina lenta daba rojo sin abrazo; una espera eterna la ataja el tope
  // de la corrida, que avisa que se colgó.
  const [v, r] = await Promise.all([venta, cambio]).catch((e) => [{ ok: false, error: e.message }, { ok: false, error: e.message }]);
  assert.equal(v.ok, true, `la venta confirma: ${v.status ?? ""} ${v.error ?? ""}`);
  assert.equal(r.ok, true, `el cambio de escala confirma: ${r.error}`);
  // La venta descontó 1 de 100 en la escala vieja; el cambio convirtió los 99.
  assert.equal(await stockDe(prisma, f.local.id, f.producto.productoLocalId), 99 * SUELTOS);
});
