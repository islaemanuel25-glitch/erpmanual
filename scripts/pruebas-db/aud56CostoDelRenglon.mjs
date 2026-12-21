// AUD-56 · EL COSTO QUE CONGELA UN RENGLÓN DE VENTA LO PONE EL SERVIDOR, DESDE
// LA FICHA DE LA UBICACIÓN, CONTRA POSTGRES.
//
//   DATABASE_URL=… npm run test:db -- aud56CostoDelRenglon
//
// La regla (Emanuel, 2026-12-21): el costo de cada renglón sale SIEMPRE de la
// ficha del producto en esa ubicación al momento de la venta; el que manda el
// POS no se lee. Si la ficha no tiene costo, el renglón queda SIN COSTO
// (`VentaDetalle.sinCosto`), nunca como un 0 que parece real.
//
// Todo por las rutas reales: `pos-ventas/crear` y `pos-ventas/venta/[id]/corregir`.
// La venta en espera, la cola offline y la venta interna cobran por `crear`; el
// consumo personal arma sus renglones con el mismo `construirLineasComerciales`
// (su prueba de base es consumoPersonal.mjs). La pieza es
// `lib/pos-ventas/costoDelRenglon.js`.
//
// Contrapruebas (2026-12-21, sobre esta misma prueba):
//   · volviendo a leer el costo del cliente en `construirLineasComerciales`,
//     rojo en "costo vacío", "costo distinto" y la bolsa por unidad;
//   · multiplicando dos veces por las unidades que trae el bulto, rojo en la
//     bolsa de 78 por bulto (608.400 en vez de 7.800);
//   · con `costoDelRenglon` devolviendo `sinCosto: false` para la ficha sin
//     costo, rojo en "ficha sin costo" (el detector sigue viéndolo por el 0,
//     que es lo que tiene que pasar con las ventas de antes);
//   · con el detector sin mirar ni la marca ni el 0, rojo en el detector;
//   · con la corrección tomando el costo de hoy para un renglón que ya estaba,
//     rojo en la corrección.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const prisma = await crearClientePrisma({ nivel: ESCRITURA });
const { montarLocalPos, abrirCaja, pedido, leer } = await import("./lib/aud2Fixture.mjs");
const { crearProductoVendible } = await import("./fixturePos.mjs");
const rutaCrear = await import("../../app/api/pos-ventas/crear/route.js");
const rutaCorregir = await import("../../app/api/pos-ventas/venta/[id]/corregir/route.js");
const { consultarAnomalias, olvidarCalculosDeAnomalias } = await import("../../lib/anomalias/consultar.js");
const { ubicacionesPorId } = await import("../../lib/anomalias/chequeos.js");
const { UMBRALES } = await import("../../lib/anomalias/umbrales.js");

after(() => prisma.$disconnect());

// Lo que falla tiene que llegar rojo a la corrida (corridaDeBase.test.mjs).
const firme = (nombre, fn) =>
  test(nombre, async () => {
    try {
      await fn();
    } catch (e) {
      process.exitCode = 1;
      throw e;
    }
  });
function requerir(que, cond, detalle = "") {
  if (cond) return;
  process.exitCode = 1;
  throw new Error(`no se pudo armar el caso: ${que}${detalle ? ` (${detalle})` : ""}`);
}

const PERMISOS = ["pos.usar", "ventas.corregir_completa"];
let n = 0;
const clave = (s) => `aud56-${Date.now()}-${s}-${(n += 1)}`;
const num = (x) => (x === null || x === undefined ? null : Number(x));

// ── El local y el depósito ──────────────────────────────────────────────────
const loc = await montarLocalPos(prisma, { marca: clave("local"), permisos: PERMISOS, stock: 1000 });
const turnoLocal = await abrirCaja(prisma, loc);
const dep = await montarLocalPos(prisma, { marca: clave("dep"), permisos: PERMISOS, stock: 7800 });
await prisma.local.update({ where: { id: dep.local.id }, data: { es_deposito: true } });
await prisma.grupoDeposito.create({ data: { grupoId: dep.grupo.id, localId: dep.local.id } });
const turnoDep = await abrirCaja(prisma, dep);
// La corrección completa se habilita por usuario y se lee en cada pedido.
process.env.CORRECCION_VENTAS_BETA_USER_IDS = String(loc.cuenta.id);

// La bolsa de 78, como la 2210: pack de 78, $ 7.800 el bulto ($ 100 la unidad).
const BOLSA = 7800;
const FICHA_BOLSA = { unidad_medida: "pack", factor_pack: 78, modoVentaDeposito: "PESO", pesoEsFijo: false, pesoReferenciaKg: null, precio_costo: BOLSA, precio_venta: 9000 };
await prisma.productoBase.update({ where: { id: dep.producto.baseId }, data: FICHA_BOLSA });
// La misma ficha en el local: ahí se vende por unidad.
const bolsaLocal = await crearProductoVendible(prisma, { grupoId: loc.grupo.id, localId: loc.local.id, nombre: clave("bolsa"), precioVenta: 9000, precioCosto: BOLSA, stock: 780 });
await prisma.productoBase.update({ where: { id: bolsaLocal.baseId }, data: FICHA_BOLSA });

/** Un cobro de la pantalla, por la ruta real, con los renglones que se le pasen. */
async function cobrar(f, turnoId, renglones) {
  const total = renglones.reduce((s, r) => s + r.precio * r.cantidad, 0);
  return leer(await rutaCrear.POST(pedido("http://ci/api/pos-ventas/crear", f.quien, {
    clientTxnId: clave("venta"), localId: f.local.id, turnoId, formaPago: "EFECTIVO",
    items: renglones.map((r) => ({
      productoBaseId: r.baseId, nombre: "Producto de prueba", precio: r.precio, cantidad: r.cantidad,
      ...("precioCosto" in r ? { precioCosto: r.precioCosto } : {}),
      modoVentaLinea: r.modo ?? "NORMAL", esServicio: false, importeBaseServicio: null, subtotalFijado: null,
    })),
    pagos: [{ medio: "EFECTIVO", monto: total }],
  })));
}
const renglones = async (ventaId) =>
  (await prisma.ventaDetalle.findMany({ where: { ventaId }, orderBy: { id: "asc" } })).map((d) => ({
    id: d.id, baseId: d.productoBaseId, cantidad: num(d.cantidad), cantidadStock: num(d.cantidadStock),
    precio: num(d.precio), precioCosto: num(d.precioCosto), sinCosto: d.sinCosto, ganancia: num(d.ganancia),
  }));
const unRenglon = async (r) => {
  requerir("la venta entra", r.ok === true, `${r.status} ${r.code ?? ""} ${r.error ?? ""}`);
  return (await renglones(r.ventaId))[0];
};

// ── El POS no decide el costo ───────────────────────────────────────────────

firme("AUD-56: el POS manda el costo vacío y la venta congela el de la ficha ($ 600)", async () => {
  const d = await unRenglon(await cobrar(loc, turnoLocal, [{ baseId: loc.producto.baseId, precio: 1000, cantidad: 2, precioCosto: null }]));
  assert.deepEqual([d.precioCosto, d.sinCosto, d.ganancia], [600, false, 800]);
});

firme("AUD-56: el POS manda un costo distinto y la venta congela el de la ficha igual", async () => {
  const uno = await unRenglon(await cobrar(loc, turnoLocal, [{ baseId: loc.producto.baseId, precio: 1000, cantidad: 1, precioCosto: 1 }]));
  const mucho = await unRenglon(await cobrar(loc, turnoLocal, [{ baseId: loc.producto.baseId, precio: 1000, cantidad: 1, precioCosto: 99999 }]));
  const cero = await unRenglon(await cobrar(loc, turnoLocal, [{ baseId: loc.producto.baseId, precio: 1000, cantidad: 1, precioCosto: 0 }]));
  assert.deepEqual([uno.precioCosto, mucho.precioCosto, cero.precioCosto], [600, 600, 600]);
});

firme("AUD-56: el costo de la ubicación manda sobre el de la ficha del depósito", async () => {
  const pl = await prisma.productoLocal.findFirst({ where: { localId: loc.local.id, baseId: loc.producto.baseId } });
  await prisma.productoLocal.update({ where: { id: pl.id }, data: { precio_costo: 700 } });
  try {
    const d = await unRenglon(await cobrar(loc, turnoLocal, [{ baseId: loc.producto.baseId, precio: 1000, cantidad: 1, precioCosto: 600 }]));
    assert.equal(d.precioCosto, 700);
  } finally {
    await prisma.productoLocal.update({ where: { id: pl.id }, data: { precio_costo: null } });
  }
});

// ── Ficha sin costo: SIN COSTO, no un 0 ─────────────────────────────────────

const sinCostoProd = await crearProductoVendible(prisma, { grupoId: loc.grupo.id, localId: loc.local.id, nombre: clave("sin-costo"), precioVenta: 500, precioCosto: 0, stock: 100 });
let ventaSinCosto = null;

firme("AUD-56: la ficha sin costo deja el renglón SIN COSTO, aunque el POS mande uno", async () => {
  const r = await cobrar(loc, turnoLocal, [{ baseId: sinCostoProd.baseId, precio: 500, cantidad: 1, precioCosto: 350 }]);
  const d = await unRenglon(r);
  ventaSinCosto = r.ventaId;
  assert.deepEqual([d.precioCosto, d.sinCosto], [0, true]);
  // Un renglón con costo no queda marcado.
  const conCosto = await unRenglon(await cobrar(loc, turnoLocal, [{ baseId: loc.producto.baseId, precio: 1000, cantidad: 1 }]));
  assert.equal(conCosto.sinCosto, false);
});

firme("AUD-56: el detector venta_sin_costo ve el renglón SIN COSTO", async () => {
  requerir("hay una venta sin costo", ventaSinCosto !== null);
  olvidarCalculosDeAnomalias();
  const ubicaciones = await ubicacionesPorId(prisma, [loc.local.id]);
  const r = await consultarAnomalias(prisma, { ubicaciones, umbrales: UMBRALES, filtros: { tipo: "venta_sin_costo" }, tamanioPagina: 500 });
  requerir("el detector corre", !r.error, r.error);
  const lista = r.anomalias ?? r.lista ?? [];
  const delProducto = lista.filter((a) => a.tipo === "venta_sin_costo" && Number(a.producto?.productoLocalId ?? a.productoLocalId) === sinCostoProd.productoLocalId);
  assert.equal(delProducto.length, 1, JSON.stringify(Object.keys(r)) + JSON.stringify(lista).slice(0, 600));
});

// ── La bolsa de 78: el factor una sola vez ──────────────────────────────────

firme("AUD-56: la bolsa de 78 vendida por bulto en el depósito congela el bulto ($ 7.800), no 78 veces", async () => {
  const d = await unRenglon(await cobrar(dep, turnoDep, [{ baseId: dep.producto.baseId, precio: 9000, cantidad: 2, precioCosto: 0 }]));
  assert.deepEqual([d.cantidad, d.cantidadStock, d.precioCosto, d.ganancia], [2, 156, BOLSA, 2 * (9000 - BOLSA)]);
});

firme("AUD-56: la bolsa de 78 vendida por unidad en el depósito congela la unidad ($ 100), aunque el POS mande el bulto", async () => {
  const d = await unRenglon(await cobrar(dep, turnoDep, [{ baseId: dep.producto.baseId, precio: 120, cantidad: 3, precioCosto: BOLSA, modo: "UNIDAD_REMANENTE" }]));
  assert.deepEqual([d.cantidad, d.cantidadStock, d.precioCosto, d.ganancia], [3, 3, 100, 60]);
});

firme("AUD-56: la bolsa de 78 vendida por unidad en un local congela la unidad ($ 100)", async () => {
  const d = await unRenglon(await cobrar(loc, turnoLocal, [{ baseId: bolsaLocal.baseId, precio: 120, cantidad: 5, precioCosto: null }]));
  assert.deepEqual([d.cantidad, d.cantidadStock, d.precioCosto, d.ganancia], [5, 5, 100, 100]);
});

// ── La corrección completa ──────────────────────────────────────────────────

firme("AUD-56: corregir una venta conserva el costo congelado del renglón que ya estaba; el agregado toma la ficha de hoy", async () => {
  const r = await cobrar(loc, turnoLocal, [{ baseId: loc.producto.baseId, precio: 1000, cantidad: 1 }]);
  const original = await unRenglon(r);
  requerir("la venta congeló 600", original.precioCosto === 600, JSON.stringify(original));
  // La ficha sube después de la venta.
  await prisma.productoBase.update({ where: { id: loc.producto.baseId }, data: { precio_costo: 900 } });
  await prisma.productoBase.update({ where: { id: bolsaLocal.baseId }, data: { precio_costo: 15600 } });
  try {
    const { version } = await prisma.venta.findUnique({ where: { id: r.ventaId }, select: { version: true } });
    const c = await leer(await rutaCorregir.POST(
      pedido(`http://ci/api/pos-ventas/venta/${r.ventaId}/corregir`, { sesion: loc.quien.sesion }, {
        motivo: "prueba AUD-56", idempotencyKey: clave("corr"), version,
        lineas: [
          // El que ya estaba, con más cantidad y el costo que el editor quiera mandar.
          { origenDetalleId: original.id, productoBaseId: loc.producto.baseId, cantidad: 2, precio: 1000, precioCosto: 1 },
          // Uno nuevo.
          { productoBaseId: bolsaLocal.baseId, cantidad: 1, precio: 250, precioCosto: 1 },
        ],
        pagos: [{ medio: "EFECTIVO", monto: 2250 }],
      }),
      { params: Promise.resolve({ id: String(r.ventaId) }) },
    ));
    requerir("la corrección se aplica", c.status === 200 && c.ok !== false, JSON.stringify([c.status, c.code, c.error]));
    const despues = await renglones(r.ventaId);
    const ya = despues.find((d) => d.baseId === loc.producto.baseId);
    const nuevo = despues.find((d) => d.baseId === bolsaLocal.baseId);
    assert.deepEqual([ya.precioCosto, ya.sinCosto, nuevo.precioCosto, nuevo.sinCosto], [600, false, 200, false]);
  } finally {
    await prisma.productoBase.update({ where: { id: loc.producto.baseId }, data: { precio_costo: 600 } });
    await prisma.productoBase.update({ where: { id: bolsaLocal.baseId }, data: { precio_costo: BOLSA } });
  }
});
