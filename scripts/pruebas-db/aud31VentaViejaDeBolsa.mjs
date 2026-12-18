// AUDITORÍA 2026-12-18 · AUD-31 · LA VENTA VIEJA DE LA BOLSA "POR PIEZA".
//
//   DATABASE_URL=… npm run test:db -- aud31VentaViejaDeBolsa
//
// El arreglo de AUD-31 cambió cuánto descuenta HOY una bolsa vendida en el
// depósito (78 y no 1). Lo que esta prueba defiende es lo que pasa con las
// ventas que ya se hicieron con el cálculo malo: al anularlas o corregirlas
// tienen que devolver lo que se descontó EN SU MOMENTO —lo congelado en
// `VentaDetalle.cantidadStock`—, no lo que el motor calcularía hoy. Si la
// devolución se recalculara, cada bolsa vieja anulada devolvería 78 unidades
// que nunca salieron: el factor aplicado dos veces, ahora para el otro lado.
//
// ── CÓMO SE CONSIGUE UNA VENTA "HECHA CON EL CÁLCULO MALO" SIN ESCRIBIRLA A MANO
//
// El cálculo malo trataba la bolsa como una pieza de fiambre y descontaba la
// cantidad tal cual. Esa misma cuenta la sigue haciendo, con razón, la ruta
// real para una pieza fija de verdad (kilo, compra por unidad, pieza en el
// depósito). Así que la venta vieja se vende POR LA RUTA con la ficha en forma
// de pieza, y recién después la ficha pasa a la forma de la 2210 (bolsa `pack`
// de 78, compra por bulto, con la "pieza de 0,5 kg" cargada). Lo que queda en
// la base —cantidad 2, `cantidadStock` 2, stock −2— es exactamente lo que dejó
// en producción una venta de dos bolsas de Gusanitos, y lo escribió la app.
//
// Las anulaciones y la corrección van por sus rutas reales.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const prisma = await crearClientePrisma({ nivel: ESCRITURA });
const { test, after, afterEach } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { montarLocalPos, abrirCaja, vender, stockDe, pedido, leer } = await import("./lib/aud2Fixture.mjs");

after(() => prisma.$disconnect());
// Ninguna es `todo`: cualquier rojo llega a la corrida (corridaDeBase.test.mjs).
afterEach((t) => { if (!t.passed) process.exitCode = 1; });

const PERMISOS = ["pos.usar", "ventas.corregir_completa"];
const FACTOR = 78;
const STOCK_INICIAL = 1000;
let n = 0;
const clave = (s) => `aud31-${Date.now()}-${s}-${(n += 1)}`;

// La pieza fija de verdad: la que el cálculo viejo y el nuevo cuentan en piezas.
const FICHA_PIEZA = { unidad_medida: "kg", modoCompraProveedor: "UNIDAD", modoVentaDeposito: "PIEZA", pesoEsFijo: true, pesoReferenciaKg: 0.5, factor_pack: FACTOR };
// La 2210 antes de corregirla (`aud31ConsumoDePiezaFueraDeKilo.test.mjs`).
const FICHA_2210 = { unidad_medida: "pack", modoCompraProveedor: "BULTO", modoVentaDeposito: "PIEZA", pesoEsFijo: true, pesoReferenciaKg: 0.5, factor_pack: FACTOR };

async function depositoConBolsa() {
  const f = await montarLocalPos(prisma, { marca: clave("dep"), permisos: PERMISOS, stock: STOCK_INICIAL });
  await prisma.local.update({ where: { id: f.local.id }, data: { es_deposito: true } });
  await prisma.grupoDeposito.create({ data: { grupoId: f.grupo.id, localId: f.local.id } });
  // El flag de la corrección completa se lee en cada pedido.
  process.env.CORRECCION_VENTAS_BETA_USER_IDS = String(f.cuenta.id);
  const turnoId = await abrirCaja(prisma, f);
  return { ...f, turnoId };
}

const ficha = (f, datos) => prisma.productoBase.update({ where: { id: f.producto.baseId }, data: datos });
const stock = (f) => stockDe(prisma, f.local.id, f.producto.productoLocalId);

/** Una venta de `cantidad` bolsas hecha como la hacía el cálculo malo. */
async function ventaVieja(f, cantidad) {
  await ficha(f, FICHA_PIEZA);
  const v = await vender(f, f.turnoId, { clientTxnId: clave("vieja"), cantidad });
  await ficha(f, FICHA_2210);
  assert.equal(v.ok, true, `la venta vieja no se registró: ${v.status} ${v.error ?? ""}`);
  const det = await prisma.ventaDetalle.findFirst({ where: { ventaId: v.ventaId }, select: { cantidad: true, cantidadStock: true } });
  assert.deepEqual([Number(det.cantidad), Number(det.cantidadStock)], [cantidad, cantidad], "la venta vieja congeló 1 por bolsa");
  return v.ventaId;
}

async function anular(f, ventaId) {
  const ruta = await import("../../app/api/pos-ventas/venta/[id]/anular/route.js");
  const { version } = await prisma.venta.findUnique({ where: { id: ventaId }, select: { version: true } });
  return leer(await ruta.POST(
    pedido(`http://ci/api/pos-ventas/venta/${ventaId}/anular`, { sesion: f.quien.sesion }, { motivo: "prueba AUD-31", version }),
    { params: Promise.resolve({ id: String(ventaId) }) },
  ));
}

async function corregir(f, ventaId, cantidad) {
  const ruta = await import("../../app/api/pos-ventas/venta/[id]/corregir/route.js");
  const { version } = await prisma.venta.findUnique({ where: { id: ventaId }, select: { version: true } });
  return leer(await ruta.POST(
    pedido(`http://ci/api/pos-ventas/venta/${ventaId}/corregir`, { sesion: f.quien.sesion }, {
      motivo: "prueba AUD-31", idempotencyKey: clave("corr"), version,
      lineas: [{ productoBaseId: f.producto.baseId, cantidad, precio: 1000 }],
      pagos: [{ medio: "EFECTIVO", monto: 1000 * cantidad }],
    }),
    { params: Promise.resolve({ id: String(ventaId) }) },
  ));
}

test("AUD-31 · hoy una bolsa vendida en el depósito por la ruta descuenta 78", async () => {
  const f = await depositoConBolsa();
  await ficha(f, FICHA_2210);
  const v = await vender(f, f.turnoId, { clientTxnId: clave("hoy"), cantidad: 2 });
  assert.equal(v.ok, true, `${v.status} ${v.error ?? ""}`);
  const det = await prisma.ventaDetalle.findFirst({ where: { ventaId: v.ventaId }, select: { cantidadStock: true } });
  assert.equal(Number(det.cantidadStock), 2 * FACTOR, "se congela el consumo de dos bolsas");
  assert.equal(await stock(f), STOCK_INICIAL - 2 * FACTOR);

  // Y su anulación devuelve lo mismo que se llevó.
  const a = await anular(f, v.ventaId);
  assert.equal(a.status, 200, JSON.stringify([a.status, a.code, a.error]));
  assert.equal(await stock(f), STOCK_INICIAL);
});

test("AUD-31 · anular una venta vieja devuelve lo congelado (1 por bolsa), no 78", async () => {
  const f = await depositoConBolsa();
  const ventaId = await ventaVieja(f, 2);
  assert.equal(await stock(f), STOCK_INICIAL - 2, "la venta vieja se llevó 2");

  const a = await anular(f, ventaId);
  assert.equal(a.status, 200, JSON.stringify([a.status, a.code, a.error]));
  assert.equal(await stock(f), STOCK_INICIAL, "devuelve 2, no 156");
  assert.equal(await prisma.ventaCorreccion.count({ where: { ventaId, tipo: "ANULACION" } }), 1);
});

test("AUD-31 · corregir una venta vieja devuelve lo congelado y descuenta lo nuevo con el cálculo de hoy", async () => {
  const f = await depositoConBolsa();
  const ventaId = await ventaVieja(f, 2);
  assert.equal(await stock(f), STOCK_INICIAL - 2);

  // De dos bolsas a una: vuelven las 2 que salieron y sale 1 bolsa de verdad.
  const c = await corregir(f, ventaId, 1);
  assert.equal(c.status, 200, JSON.stringify([c.status, c.code, c.error]));
  assert.equal(await stock(f), STOCK_INICIAL - 2 + 2 - FACTOR,
    "con la devolución recalculada saldría STOCK_INICIAL + 78: el factor aplicado dos veces");
  const det = await prisma.ventaDetalle.findFirst({ where: { ventaId }, select: { cantidad: true, cantidadStock: true } });
  assert.deepEqual([Number(det.cantidad), Number(det.cantidadStock)], [1, FACTOR], "la línea corregida congela el consumo de hoy");
});
