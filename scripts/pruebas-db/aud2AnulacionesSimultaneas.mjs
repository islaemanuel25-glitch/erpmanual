// AUDITORÍA 2 · DOS ANULACIONES DE LO MISMO A LA VEZ.
//
//   DATABASE_URL=… npm run test:db -- aud2AnulacionesSimultaneas
//
// Ninguna prueba de la carpeta lanzaba dos anulaciones simultáneas: las de
// `anularGastosYPagos`, `mcpAnulaciones` y `anulacionPuntosTesoreria` anulan
// una vez y comprueban que la segunda, DESPUÉS, se frena. Acá las dos están
// adentro a la vez, forzadas: otra sesión retiene el primer candado que toma
// cada anulación, se lanzan las dos, se espera mirando `pg_locks` a que estén
// las dos detenidas ahí, y recién entonces se suelta.
//
// Qué no puede pasar: dos ingresos compensatorios en la caja, el stock devuelto
// dos veces, dos correcciones de anulación.
//
// Los pagos y gastos se siembran con las funciones de dominio —las mismas que
// usa `anularGastosYPagos.mjs`— y se anulan con las funciones que llaman sus
// rutas (`anularPagoProveedor`, `anularGasto`). La venta se vende y se anula
// por las rutas reales.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const prisma = await crearClientePrisma({ nivel: ESCRITURA });
const { test, after, afterEach } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { montarLocalPos, abrirCaja, vender, retenerFila, stockDe, pedido, leer } = await import("./lib/aud2Fixture.mjs");
const { esperarEnFila, esperarEnBloqueo, retenerBloqueo } = await import("./carreraForzada.mjs");
const { ESPACIO_DE_BLOQUEO } = await import("../../lib/bloqueos/claveDeBloqueo.js");
const { crearCuentaPorPagarDesdeCompra, registrarPagoProveedor } = await import("../../lib/finanzas/pagosProveedoresServer.js");
const { crearGasto, registrarPagoGasto } = await import("../../lib/finanzas/gastosServer.js");
const { anularPagoProveedor, anularGasto } = await import("../../lib/finanzas/anulacionDePagosServer.js");
const rutaAnularVenta = await import("../../app/api/pos-ventas/venta/[id]/anular/route.js");

after(() => prisma.$disconnect());
// Ninguna es `todo`: cualquier rojo llega a la corrida (corridaDeBase.test.mjs).
afterEach((t) => { if (!t.passed) process.exitCode = 1; });

const PERMISOS = ["pos.usar", "ventas.corregir_completa", "finanzas.ver", "finanzas.gastos.registrar", "finanzas.pagos_proveedores.registrar"];
let n = 0;
const clave = (s) => `aud2-anul-${Date.now()}-${s}-${(n += 1)}`;

async function finanzasDelLocal() {
  const f = await montarLocalPos(prisma, { marca: clave("loc"), permisos: PERMISOS });
  const turnoId = await abrirCaja(prisma, f);
  // La caja necesita efectivo para que el pago salga: una venta.
  const v = await vender(f, turnoId, { clientTxnId: clave("v"), cantidad: 20 });
  assert.equal(v.ok, true, `${v.status} ${v.error ?? ""}`);
  const sesionDominio = { id: f.cuenta.id, permisos: ["*"], esAdmin: true, localId: f.local.id };
  return { ...f, turnoId, sesionDominio };
}

/** Dos promesas: cuántas cumplieron y los motivos de las que no. */
const repartir = (rs) => ({
  bien: rs.filter((r) => r.status === "fulfilled").length,
  motivos: rs.filter((r) => r.status === "rejected").map((r) => r.reason?.codigo ?? r.reason?.code ?? r.reason?.message),
});

test("dos anulaciones simultáneas del mismo pago a proveedor: un solo ingreso en la caja", async () => {
  const f = await finanzasDelLocal();
  const proveedor = await prisma.proveedor.create({ data: { nombre: clave("prov") } });
  const p = await prisma.pedidoProveedor.create({ data: { grupoId: f.grupo.id, depositoId: f.local.id, creadoEnLocalId: f.local.id, proveedorId: proveedor.id, estado: "ENVIADO" } });
  const { cuenta } = await prisma.$transaction((tx) => crearCuentaPorPagarDesdeCompra(tx, { pedidoProveedorId: p.id, localGastoId: f.local.id, total: 5000, usuarioId: f.cuenta.id }));
  const { pago } = await prisma.$transaction((tx) => registrarPagoProveedor(tx, {
    cuentaId: cuenta.id, monto: 3000, medio: "EFECTIVO", turnoId: f.turnoId, localOrigenId: f.local.id, localOperativoId: f.local.id, usuarioId: f.cuenta.id, idempotencyKey: clave("pp"),
  }));
  const ingresosAntes = await prisma.cajaMovimiento.count({ where: { turnoId: f.turnoId, tipo: "INGRESO" } });

  const candado = await retenerFila(prisma, (tx) => tx.$queryRaw`SELECT id FROM "CuentaPorPagarProveedor" WHERE id = ${cuenta.id} FOR UPDATE`);
  let dos;
  try {
    dos = [0, 1].map(() => prisma.$transaction((tx) => anularPagoProveedor(tx, {
      pagoId: pago.id, localOperativoId: f.local.id, usuarioId: f.cuenta.id, motivo: "cargado dos veces",
    })));
    dos.forEach((x) => x.catch(() => {}));
    assert.equal(await esperarEnFila(prisma, 2), 2, "las dos anulaciones esperan la cuenta");
  } finally {
    await candado.soltar();
  }
  const r = repartir(await Promise.allSettled(dos));
  assert.equal(r.bien, 1, `una sola anula; motivos: ${JSON.stringify(r.motivos)}`);
  assert.equal(await prisma.cajaMovimiento.count({ where: { turnoId: f.turnoId, tipo: "INGRESO" } }) - ingresosAntes, 1, "un solo ingreso compensatorio");
});

test("dos anulaciones simultáneas del mismo gasto, y la de su pago a la vez: un solo ingreso", async () => {
  const f = await finanzasDelLocal();
  const categoria = await prisma.categoriaGasto.findFirst({ where: { activo: true, nombre: { notIn: ["Sueldos", "Consumo del personal"] } }, orderBy: { id: "asc" } });
  assert.ok(categoria, "hay una categoría de gasto común (la siembra el seed)");
  const { gasto } = await prisma.$transaction((tx) => crearGasto(tx, {
    session: f.sesionDominio, idempotencyKey: clave("g"), localId: f.local.id, localOperativoId: f.local.id, grupoId: f.grupo.id,
    categoriaId: categoria.id, concepto: "Luz", total: 4000, fecha: new Date().toISOString().slice(0, 10),
  }));
  const { pago } = await prisma.$transaction((tx) => registrarPagoGasto(tx, {
    session: f.sesionDominio, gastoId: gasto.id, monto: 4000, medio: "EFECTIVO", turnoId: f.turnoId, localOrigenId: f.local.id, localOperativoId: f.local.id, idempotencyKey: clave("pg"),
  }));
  const ingresosAntes = await prisma.cajaMovimiento.count({ where: { turnoId: f.turnoId, tipo: "INGRESO" } });

  const candado = await retenerFila(prisma, (tx) => tx.$queryRaw`SELECT id FROM "Gasto" WHERE id = ${gasto.id} FOR UPDATE`);
  let tres;
  try {
    const base = { gastoId: gasto.id, localOperativoId: f.local.id, usuarioId: f.cuenta.id, motivo: "era de otro local" };
    tres = [
      prisma.$transaction((tx) => anularGasto(tx, base)),
      prisma.$transaction((tx) => anularGasto(tx, base)),
      prisma.$transaction((tx) => anularGasto(tx, { ...base, pagoId: pago.id })),
    ];
    tres.forEach((x) => x.catch(() => {}));
    assert.equal(await esperarEnFila(prisma, 3), 3, "las tres esperan el gasto");
  } finally {
    await candado.soltar();
  }
  // Depende de quién llega primero, y los dos órdenes son válidos: si gana el
  // gasto entero, las otras dos se rechazan; si gana la del pago, después UNA
  // de las del gasto entero lo anula (ya sin pagos vigentes) y la otra se
  // rechaza. En los dos casos: un solo ingreso, el pago anulado una vez y el
  // gasto anulado.
  const r = repartir(await Promise.allSettled(tres));
  assert.ok(r.bien === 1 || r.bien === 2, `aplicaron ${r.bien}; motivos: ${JSON.stringify(r.motivos)}`);
  assert.equal(await prisma.cajaMovimiento.count({ where: { turnoId: f.turnoId, tipo: "INGRESO" } }) - ingresosAntes, 1, "un solo ingreso compensatorio");
  assert.equal(await prisma.pagoGasto.count({ where: { id: pago.id, anuladoEn: { not: null } } }), 1);
  assert.equal(await prisma.gasto.count({ where: { id: gasto.id, anuladoEn: { not: null } } }), 1, "el gasto quedó anulado");
});

test("dos anulaciones simultáneas de la misma venta por la ruta: el stock vuelve una vez", async () => {
  const f = await montarLocalPos(prisma, { marca: clave("venta"), permisos: PERMISOS, stock: 100 });
  const turnoId = await abrirCaja(prisma, f);
  const v = await vender(f, turnoId, { clientTxnId: clave("v"), cantidad: 3 });
  assert.equal(v.ok, true, `${v.status} ${v.error ?? ""}`);
  assert.equal(await stockDe(prisma, f.local.id, f.producto.productoLocalId), 97);
  const venta = await prisma.venta.findUnique({ where: { id: v.ventaId }, select: { version: true } });

  const anular = async () => leer(await rutaAnularVenta.POST(
    pedido(`http://ci/api/pos-ventas/venta/${v.ventaId}/anular`, { sesion: f.quien.sesion }, { motivo: "ticket duplicado", version: venta.version }),
    { params: Promise.resolve({ id: String(v.ventaId) }) },
  ));
  // El primer candado de la anulación es el de la venta, en su propio espacio
  // de claves (`lib/bloqueos/claveDeBloqueo.js`, AUD-59): se retiene con la
  // misma función que la toma.
  const candado = await retenerBloqueo(prisma, ESPACIO_DE_BLOQUEO.VENTA, v.ventaId);
  let dos;
  try {
    dos = [anular(), anular()];
    assert.equal(await esperarEnBloqueo(prisma, ESPACIO_DE_BLOQUEO.VENTA, [v.ventaId], 2), 2, "las dos anulaciones esperan el candado de la venta");
  } finally {
    await candado.soltar();
  }
  const rs = await Promise.all(dos);
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409], JSON.stringify(rs.map((r) => [r.status, r.code, r.error])));
  assert.equal(await stockDe(prisma, f.local.id, f.producto.productoLocalId), 100, "el stock vuelve una sola vez");
  assert.equal(await prisma.ventaCorreccion.count({ where: { ventaId: v.ventaId, tipo: "ANULACION" } }), 1);
});
