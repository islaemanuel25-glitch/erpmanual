// UNA VENTA ANULADA NO SE CORRIGE.
//
//   DATABASE_URL=… npm run test:db -- corregirVentaAnulada
//
// Hasta el 2026-12-26 `estadoTurnoCorreccion` no miraba `anuladaEn`: con la caja
// todavía abierta, una venta anulada se podía corregir, y la corrección volvía a
// devolver el stock y la deuda que la anulación ya había devuelto.
//
// Todo por las rutas reales: vender, anular, revisar, corregir, la corrección
// simple y el detalle. Las carreras se fuerzan: otra sesión retiene el candado
// de la venta, se encolan las dos operaciones en el orden pedido mirando
// `pg_locks`, y recién entonces se suelta.
//
// Contraprueba (2026-12-26): con `bloqueoPorVentaAnulada` devolviendo siempre
// null, las pruebas de fiado y de efectivo dan rojo.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const prisma = await crearClientePrisma({ nivel: ESCRITURA });
const { test, before, after, afterEach } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { montarLocalPos, abrirCaja, vender, stockDe, pedido, leer } = await import("./lib/aud2Fixture.mjs");
const { esperarEnBloqueo, retenerBloqueo } = await import("./carreraForzada.mjs");
const { ESPACIO_DE_BLOQUEO } = await import("../../lib/bloqueos/claveDeBloqueo.js");
const R = {
  anular: await import("../../app/api/pos-ventas/venta/[id]/anular/route.js"),
  corregir: await import("../../app/api/pos-ventas/venta/[id]/corregir/route.js"),
  revisar: await import("../../app/api/pos-ventas/venta/[id]/revisar/route.js"),
  editar: await import("../../app/api/pos-ventas/venta/[id]/editar/route.js"),
  simple: await import("../../app/api/pos-ventas/corregir-simple/[id]/route.js"),
  detalle: await import("../../app/api/reportes-ventas/detalle/[id]/route.js"),
};

after(() => prisma.$disconnect());
afterEach((t) => { if (!t.passed) process.exitCode = 1; });

const MOTIVO = "Esta venta está anulada y no se puede corregir";
const CODIGO = "venta_anulada_no_corregible";
const PRECIO = 5000;
let f;
let turnoId;
let n = 0;
const clave = (s) => `corr-anul-${Date.now()}-${s}-${(n += 1)}`;

before(async () => {
  f = await montarLocalPos(prisma, {
    marca: clave("loc"), stock: 1000, precioVenta: PRECIO,
    permisos: ["pos.usar", "ventas.ver", "reportes.ver", "ventas.corregir_simple", "ventas.corregir_completa"],
  });
  process.env.CORRECCION_VENTAS_BETA_USER_IDS = String(f.cuenta.id);
  turnoId = await abrirCaja(prisma, f);
});

const llamar = async (ruta, metodo, ventaId, cuerpo) =>
  leer(await R[ruta][metodo](
    pedido(`http://ci/api/${ruta}/${ventaId}`, f.quien, cuerpo, metodo),
    { params: Promise.resolve({ id: String(ventaId) }) },
  ));

const versionDe = async (ventaId) => (await prisma.venta.findUnique({ where: { id: ventaId }, select: { version: true } })).version;
const stock = () => stockDe(prisma, f.local.id, f.producto.productoLocalId);
const deuda = async (clienteId) => {
  const filas = await prisma.movimientoCuenta.findMany({ where: { clienteId }, select: { direccion: true, monto: true } });
  return filas.reduce((s, m) => s + (m.direccion === "DEBITO" ? 1 : -1) * Number(m.monto), 0);
};

/** Vende 10 unidades por $50.000 y deja a mano lo que se mira después. */
async function venta10({ fiado }) {
  const cliente = await prisma.cliente.create({ data: { grupoId: f.grupo.id, localId: f.local.id, nombre: clave("cli") } });
  const antes = await stock();
  const v = await vender(f, turnoId, {
    clientTxnId: clave("v"), cantidad: 10, precio: PRECIO, clienteId: cliente.id, formaPago: fiado ? "FIADO" : "EFECTIVO",
  });
  assert.equal(v.ok, true, `${v.status} ${v.error ?? ""}`);
  assert.deepEqual([await stock(), await deuda(cliente.id)], [antes - 10, fiado ? 50_000 : 0], "la venta movió stock y deuda");
  return { id: v.ventaId, clienteId: cliente.id, antes, fiado };
}

const cuerpoDeCorreccion = async (v, cantidad, version) => ({
  motivo: `eran ${cantidad}`, idempotencyKey: clave("corr"), version: version ?? (await versionDe(v.id)), clienteId: v.clienteId,
  lineas: [{ productoBaseId: f.producto.baseId, cantidad, precio: PRECIO }],
  pagos: v.fiado ? [{ medio: "FIADO", monto: cantidad * PRECIO }] : [{ medio: "EFECTIVO", monto: cantidad * PRECIO }],
});
const anular = async (v, version) =>
  llamar("anular", "POST", v.id, { motivo: "se cargó mal", version: version ?? (await versionDe(v.id)) });
const rechazada = (r) => assert.deepEqual([r.status, r.code, r.error], [409, CODIGO, MOTIVO], JSON.stringify(r));

for (const fiado of [true, false]) {
  const nombre = fiado ? "fiado" : "efectivo";
  test(`${nombre} de 10 por $50.000, anulado: ni revisar ni corregir a 4, y stock y deuda no se mueven`, async () => {
    const v = await venta10({ fiado });
    const a = await anular(v);
    assert.equal(a.status, 200, `${a.status} ${a.error ?? ""}`);
    assert.deepEqual([await stock(), await deuda(v.clienteId)], [v.antes, 0], "la anulación devolvió todo");

    // Con la versión de AHORA, la que manda la pantalla recién abierta.
    rechazada(await llamar("corregir", "POST", v.id, await cuerpoDeCorreccion(v, 4)));
    rechazada(await llamar("revisar", "POST", v.id, await cuerpoDeCorreccion(v, 4)));
    rechazada(await llamar("simple", "POST", v.id, { motivo: "nota", version: await versionDe(v.id), observaciones: "x" }));

    assert.deepEqual([await stock(), await deuda(v.clienteId)], [v.antes, 0], "se movió el stock o la deuda");
    assert.equal(await prisma.ventaCorreccion.count({ where: { ventaId: v.id } }), 1, "solo quedó el registro de la anulación");
  });
}

test("el detalle y el editor de una venta anulada no ofrecen corregir; antes de anular, sí", async () => {
  const v = await venta10({ fiado: true });
  const sana = (await llamar("detalle", "GET", v.id)).venta.correccion;
  assert.deepEqual(
    [sana.puedeCorregirCompleta, sana.puedeCorregirSimple, sana.motivoCompletaDeshabilitada, sana.turnoAbierto],
    [true, true, null, true],
  );
  assert.equal((await anular(v)).status, 200);
  const anulada = (await llamar("detalle", "GET", v.id)).venta.correccion;
  // El turno se sigue informando abierto: lo está. Lo que no se puede es corregir.
  assert.deepEqual(
    [anulada.puedeCorregirCompleta, anulada.puedeCorregirSimple, anulada.motivoCompletaDeshabilitada, anulada.turnoAbierto],
    [false, false, CODIGO, true],
  );
  const editor = (await llamar("editar", "GET", v.id)).correccion;
  assert.deepEqual([editor.puedeCorregirCompleta, editor.motivoBloqueo, editor.mensajeBloqueo], [false, CODIGO, MOTIVO]);
});

/** Encola las dos en ese orden detrás del candado de la venta y las suelta juntas. */
async function carrera(ventaId, primera, segunda) {
  const candado = await retenerBloqueo(prisma, ESPACIO_DE_BLOQUEO.VENTA, ventaId);
  let p1;
  let p2;
  try {
    p1 = primera();
    assert.equal(await esperarEnBloqueo(prisma, ESPACIO_DE_BLOQUEO.VENTA, [ventaId], 1), 1, "la primera espera la venta");
    p2 = segunda();
    assert.equal(await esperarEnBloqueo(prisma, ESPACIO_DE_BLOQUEO.VENTA, [ventaId], 2), 2, "la segunda espera la venta");
  } finally {
    await candado.soltar();
  }
  return Promise.all([p1, p2]);
}

for (const fiado of [true, false]) {
  const nombre = fiado ? "fiado" : "efectivo";

  test(`anular y corregir a la vez (${nombre}), gana anular: se devuelve una sola vez y la corrección se rechaza`, async () => {
    const v = await venta10({ fiado });
    const version = await versionDe(v.id);
    const cuerpo = await cuerpoDeCorreccion(v, 4, version);
    const [a, c] = await carrera(v.id, () => anular(v, version), () => llamar("corregir", "POST", v.id, cuerpo));
    assert.equal(a.status, 200, `${a.status} ${a.error ?? ""}`);
    rechazada(c);
    assert.deepEqual([await stock(), await deuda(v.clienteId)], [v.antes, 0]);
  });

  test(`anular y corregir a la vez (${nombre}), gana corregir: queda la venta de 4, y anularla después devuelve solo esas 4`, async () => {
    const v = await venta10({ fiado });
    const version = await versionDe(v.id);
    const cuerpo = await cuerpoDeCorreccion(v, 4, version);
    const [c, a] = await carrera(v.id, () => llamar("corregir", "POST", v.id, cuerpo), () => anular(v, version));
    assert.equal(c.status, 200, `${c.status} ${c.code ?? ""} ${c.error ?? ""}`);
    assert.deepEqual([a.status, a.code], [409, "VERSION_DESACTUALIZADA"]);
    assert.deepEqual([await stock(), await deuda(v.clienteId)], [v.antes - 4, fiado ? 20_000 : 0]);

    assert.equal((await anular(v)).status, 200);
    assert.deepEqual([await stock(), await deuda(v.clienteId)], [v.antes, 0]);
  });
}

test("anular y la corrección simple a la vez, gana anular: la simple se rechaza con el mismo motivo", async () => {
  const v = await venta10({ fiado: false });
  const version = await versionDe(v.id);
  const [a, s] = await carrera(
    v.id,
    () => anular(v, version),
    () => llamar("simple", "POST", v.id, { motivo: "nota", version, observaciones: "x" }),
  );
  assert.equal(a.status, 200, `${a.status} ${a.error ?? ""}`);
  rechazada(s);
  assert.equal((await prisma.venta.findUnique({ where: { id: v.id }, select: { observaciones: true } })).observaciones, null);
});

test("una venta sin anular se revisa y se corrige igual que antes, completa y simple", async () => {
  const v = await venta10({ fiado: true });
  const rev = await llamar("revisar", "POST", v.id, await cuerpoDeCorreccion(v, 4));
  assert.deepEqual([rev.status, rev.ok], [200, true], `${rev.code ?? ""} ${rev.error ?? ""}`);
  const c = await llamar("corregir", "POST", v.id, await cuerpoDeCorreccion(v, 4));
  assert.equal(c.status, 200, `${c.status} ${c.code ?? ""} ${c.error ?? ""}`);
  assert.deepEqual([await stock(), await deuda(v.clienteId)], [v.antes - 4, 20_000]);
  const s = await llamar("simple", "POST", v.id, { motivo: "nota", version: await versionDe(v.id), observaciones: "lo retira la hija" });
  assert.equal(s.status, 200, `${s.status} ${s.code ?? ""} ${s.error ?? ""}`);
  assert.deepEqual([await stock(), await deuda(v.clienteId)], [v.antes - 4, 20_000]);
});
