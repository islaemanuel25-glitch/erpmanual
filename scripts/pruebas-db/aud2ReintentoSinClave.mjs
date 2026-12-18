// AUDITORÍA 2 · LA RESPUESTA PERDIDA EN LAS ESCRITURAS DE PLATA SIN CLAVE.
//
//   DATABASE_URL=… npm run test:db -- aud2ReintentoSinClave
//
// El servidor escribió y confirmó, y la respuesta no llegó (wifi del local, el
// celular que se bloqueó, el proxy que cortó por tiempo). La pantalla muestra
// "Error de conexión", vuelve a habilitar el botón y la persona toca otra vez
// con los mismos datos. Las rutas de cobro del POS, de pagos a proveedor y de
// gastos resuelven eso con una clave de idempotencia (`clientTxnId` o
// `idempotencyKey`). Estas dos no tienen ninguna: el segundo toque es una
// segunda escritura.
//
// Cada caso manda la MISMA clave dos veces —como la mandan las rutas que sí la
// tienen— y afirma una sola fila. Hoy la ruta ignora la clave.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const prisma = await crearClientePrisma({ nivel: ESCRITURA });
const { test, after } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { montarLocalPos, abrirCaja, pedido, leer } = await import("./lib/aud2Fixture.mjs");
const rutaPagoCC = await import("../../app/api/clientes/[id]/cuenta-corriente/pagos/route.js");
const rutaCajaMov = await import("../../app/api/pos-ventas/caja-movimientos/crear/route.js");

after(() => prisma.$disconnect());

// Una precondición que no se cumple NO es el defecto: llega roja a la corrida
// aunque el test sea `todo`. Solo la última afirmación de cada uno es el AUD.
function requerir(cond, msg) {
  if (cond) return;
  process.exitCode = 1;
  throw new Error(`PRECONDICIÓN: ${msg}`);
}

test("AUD-23 · un pago de cuenta corriente reintentado con la misma clave es un solo pago", {
  todo: "AUD-23: POST clientes/[id]/cuenta-corriente/pagos no tiene clave de idempotencia: un reintento tras la respuesta perdida acredita el pago dos veces",
}, async () => {
  const f = await montarLocalPos(prisma, { marca: `aud23-${Date.now()}`, permisos: ["pos.usar", "clientes.cc.pagar"] });
  const cliente = await prisma.cliente.create({ data: { grupoId: f.grupo.id, localId: f.local.id, nombre: "aud23-cliente" } });
  const url = `http://ci/api/clientes/${cliente.id}/cuenta-corriente/pagos?localId=${f.local.id}`;
  const cuerpo = { monto: 5000, nota: "pago en mostrador", idempotencyKey: `aud23-${Date.now()}` };
  const pagar = async () => leer(await rutaPagoCC.POST(pedido(url, { sesion: f.quien.sesion }, cuerpo), { params: Promise.resolve({ id: String(cliente.id) }) }));

  const primero = await pagar(); // confirmó; la respuesta "se perdió"
  requerir(primero.ok === true, `el pago entra: ${primero.status} ${primero.error ?? ""}`);
  const reintento = await pagar();
  requerir(reintento.ok === true, `el reintento contesta ok: ${reintento.status} ${reintento.error ?? ""}`);

  const pagos = await prisma.movimientoCuenta.findMany({ where: { clienteId: cliente.id, tipo: "PAGO" }, select: { monto: true } });
  assert.equal(pagos.length, 1, `pagos acreditados: ${pagos.map((p) => Number(p.monto)).join(" + ")}`);
});

test("AUD-24 · un Caja +/− reintentado con la misma clave es un solo movimiento", {
  todo: "AUD-24: POST pos-ventas/caja-movimientos/crear no tiene clave de idempotencia: un reintento tras la respuesta perdida mueve la caja dos veces",
}, async () => {
  const f = await montarLocalPos(prisma, { marca: `aud24-${Date.now()}`, permisos: ["pos.usar"] });
  const turnoId = await abrirCaja(prisma, f);
  const cuerpo = { turnoId, tipo: "RETIRO", monto: 3000, motivo: "Pago al fletero", idempotencyKey: `aud24-${Date.now()}` };
  const mover = async () => leer(await rutaCajaMov.POST(pedido("http://ci/api/pos-ventas/caja-movimientos/crear", f.quien, cuerpo)));

  const primero = await mover();
  requerir(primero.ok === true, `el retiro entra: ${primero.status} ${primero.error ?? ""}`);
  const reintento = await mover();
  requerir(reintento.ok === true, `el reintento contesta ok: ${reintento.status} ${reintento.error ?? ""}`);

  const movs = await prisma.cajaMovimiento.findMany({ where: { turnoId, tipo: "RETIRO" }, select: { monto: true } });
  assert.equal(movs.length, 1, `retiros en la caja: ${movs.map((m) => Number(m.monto)).join(" + ")}`);
});

test("AUD-26 · un ajuste de stock \"restar\" reintentado con la misma clave resta una sola vez", {
  todo: "AUD-26: POST stock_locales/ajustar no tiene clave de idempotencia: un reintento de un ajuste relativo (sumar/restar) lo aplica dos veces",
}, async () => {
  const f = await montarLocalPos(prisma, { marca: `aud26-${Date.now()}`, permisos: ["stock.editar"], stock: 50 });
  const { MOTIVO_DIFERENCIA } = await import("../../lib/stock/motivosDeDiferencia.js");
  const rutaAjuste = await import("../../app/api/stock_locales/ajustar/route.js");
  // El cuerpo es el de `ajusteStockTrazable.mjs`, sección A, más la clave.
  const cuerpo = {
    modo: "ajuste", localId: f.local.id, productoLocalId: f.producto.productoLocalId,
    tipo: "restar", cantidad: 12, motivoPrincipal: MOTIVO_DIFERENCIA.PRODUCTO_DANADO, motivo: "cajón roto", idempotencyKey: `aud26-${Date.now()}`,
  };
  const ajustar = async () => leer(await rutaAjuste.POST(pedido("http://ci/api/stock_locales/ajustar", { sesion: f.quien.sesion }, cuerpo)));

  const primero = await ajustar();
  requerir(primero.ok === true, `el ajuste entra: ${primero.status} ${primero.error ?? ""}`);
  const reintento = await ajustar();
  requerir(reintento.ok === true, `el reintento contesta ok: ${reintento.status} ${reintento.error ?? ""}`);

  const stock = Number((await prisma.stockLocal.findFirst({ where: { localId: f.local.id, productoId: f.producto.productoLocalId } })).cantidad);
  assert.equal(stock, 38, "50 − 12 una sola vez");
});
