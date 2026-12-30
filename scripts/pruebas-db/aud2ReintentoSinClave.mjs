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
// tienen— y afirma una sola fila. Las tres de la auditoría ya la exigen: el
// pago y el ajuste de cuenta corriente (AUD-23), Caja +/− (AUD-24) y el ajuste
// manual de stock (AUD-26).

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const prisma = await crearClientePrisma({ nivel: ESCRITURA });
const { test, after } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { montarLocalPos, abrirCaja, pedido, leer, retenerFila } = await import("./lib/aud2Fixture.mjs");
const { esperarEnTabla, esperarEnFila, retenerTurno, retenerFilaDeStock } = await import("./carreraForzada.mjs");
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

// AUD-23 está CORREGIDO (2026-12-18): la ruta exige la clave y la guarda con
// índice único (clienteId, idempotencyKey). Sus pruebas ya no son `todo`.
async function clienteConCuenta(marca, permisos = ["pos.usar", "clientes.cc.pagar"]) {
  const f = await montarLocalPos(prisma, { marca: `${marca}-${Date.now()}`, permisos });
  const cliente = await prisma.cliente.create({ data: { grupoId: f.grupo.id, localId: f.local.id, nombre: `${marca}-cliente` } });
  const url = (que) => `http://ci/api/clientes/${cliente.id}/cuenta-corriente/${que}?localId=${f.local.id}`;
  return { f, cliente, url };
}

test("AUD-23 · un pago de cuenta corriente reintentado con la misma clave es un solo pago", async () => {
  const { f, cliente, url } = await clienteConCuenta("aud23");
  // Con un medio que no toca la caja: el efectivo lo prueba `cobroDeFiado.mjs`.
  const cuerpo = { monto: 5000, medio: "MERCADOPAGO", nota: "pago en mostrador", idempotencyKey: `aud23-${Date.now()}` };
  const pagar = async () => leer(await rutaPagoCC.POST(pedido(url("pagos"), { sesion: f.quien.sesion }, cuerpo), { params: Promise.resolve({ id: String(cliente.id) }) }));

  const primero = await pagar(); // confirmó; la respuesta "se perdió"
  requerir(primero.ok === true, `el pago entra: ${primero.status} ${primero.error ?? ""}`);
  const reintento = await pagar();
  requerir(reintento.ok === true, `el reintento contesta ok: ${reintento.status} ${reintento.error ?? ""}`);

  const pagos = await prisma.movimientoCuenta.findMany({ where: { clienteId: cliente.id, tipo: "PAGO" }, select: { monto: true } });
  assert.equal(pagos.length, 1, `pagos acreditados: ${pagos.map((p) => Number(p.monto)).join(" + ")}`);
  assert.equal(reintento.yaRegistrado, true, "el reintento dice que devolvió el ya registrado");
  assert.equal(reintento.movimiento.id, primero.movimiento.id, "y es el mismo movimiento");

  // Otro pago —otra clave— es otro pago.
  const otro = await leer(await rutaPagoCC.POST(pedido(url("pagos"), { sesion: f.quien.sesion }, { ...cuerpo, idempotencyKey: `${cuerpo.idempotencyKey}-b` }), { params: Promise.resolve({ id: String(cliente.id) }) }));
  assert.equal(otro.ok, true);
  assert.equal(await prisma.movimientoCuenta.count({ where: { clienteId: cliente.id, tipo: "PAGO" } }), 2);
});

test("AUD-23 · la misma clave con otro monto no acredita nada: 409", async () => {
  const { f, cliente, url } = await clienteConCuenta("aud23m");
  const clave = `aud23m-${Date.now()}`;
  const pagar = async (monto) => leer(await rutaPagoCC.POST(pedido(url("pagos"), { sesion: f.quien.sesion }, { monto, medio: "MERCADOPAGO", idempotencyKey: clave }), { params: Promise.resolve({ id: String(cliente.id) }) }));
  requerir((await pagar(5000)).ok === true, "el primer pago entra");
  const distinto = await pagar(7000);
  assert.equal(distinto.status, 409, JSON.stringify(distinto));
  assert.equal(await prisma.movimientoCuenta.count({ where: { clienteId: cliente.id, tipo: "PAGO" } }), 1);
});

test("AUD-23 · un pago sin clave se rechaza, no se registra", async () => {
  const { f, cliente, url } = await clienteConCuenta("aud23s");
  const r = await leer(await rutaPagoCC.POST(pedido(url("pagos"), { sesion: f.quien.sesion }, { monto: 5000, medio: "MERCADOPAGO" }), { params: Promise.resolve({ id: String(cliente.id) }) }));
  assert.equal(r.status, 400, JSON.stringify(r));
  assert.equal(await prisma.movimientoCuenta.count({ where: { clienteId: cliente.id } }), 0);
});

test("AUD-23 · dos envíos simultáneos con la misma clave: un solo pago, y los dos contestan ese", async () => {
  const { f, cliente, url } = await clienteConCuenta("aud23c");
  const cuerpo = { monto: 5000, medio: "MERCADOPAGO", idempotencyKey: `aud23c-${Date.now()}` };
  const pagar = async () => leer(await rutaPagoCC.POST(pedido(url("pagos"), { sesion: f.quien.sesion }, cuerpo), { params: Promise.resolve({ id: String(cliente.id) }) }));

  // La carrera se FUERZA: con la tabla retenida, las dos lecturas de "¿ya está
  // registrado?" pasan y no encuentran nada, y los dos INSERT quedan parados.
  // Al soltar, uno entra y el otro choca con el índice único.
  const candado = await retenerFila(prisma, (tx) => tx.$executeRawUnsafe(`LOCK TABLE "MovimientoCuenta" IN SHARE ROW EXCLUSIVE MODE`));
  let dos;
  try {
    dos = [pagar(), pagar()];
    dos.forEach((p) => p.catch(() => {}));
    requerir(await esperarEnTabla(prisma, "MovimientoCuenta", 2) === 2, "los dos INSERT esperan la tabla: la carrera quedó forzada");
  } finally {
    await candado.soltar();
  }
  const [a, b] = await Promise.all(dos);
  assert.deepEqual([a.ok, b.ok], [true, true], JSON.stringify([a, b]));
  assert.equal(await prisma.movimientoCuenta.count({ where: { clienteId: cliente.id, tipo: "PAGO" } }), 1, "un solo pago acreditado");
  assert.equal(a.movimiento.id, b.movimiento.id, "los dos contestan el mismo movimiento");
});

// AUD-23 (ajustes) está CORREGIDO (2026-12-18, rama arreglo/aud-23-ajustes):
// el ajuste tenía el mismo agujero que el pago y ahora usa la misma decisión
// (`lib/clientes/idempotenciaCuentaCorriente.js`) y el mismo índice.
const rutaAjusteCC = await import("../../app/api/clientes/[id]/cuenta-corriente/ajustes/route.js");
const PERMISOS_AJUSTE = ["pos.usar", "clientes.cc.pagar", "clientes.cc.ajustar"];
const ajustarCon = (f, cliente, url) => async (cuerpo) =>
  leer(await rutaAjusteCC.POST(pedido(url("ajustes"), { sesion: f.quien.sesion }, cuerpo), { params: Promise.resolve({ id: String(cliente.id) }) }));

test("AUD-23 · un ajuste de cuenta corriente reintentado con la misma clave es un solo ajuste", async () => {
  const { f, cliente, url } = await clienteConCuenta("aud23a", PERMISOS_AJUSTE);
  const ajustar = ajustarCon(f, cliente, url);
  const cuerpo = { monto: 1500, direccion: "CREDITO", nota: "bonificación", idempotencyKey: `aud23a-${Date.now()}` };

  const primero = await ajustar(cuerpo);
  requerir(primero.ok === true, `el ajuste entra: ${primero.status} ${primero.error ?? ""}`);
  const reintento = await ajustar(cuerpo);
  requerir(reintento.ok === true, `el reintento contesta ok: ${reintento.status} ${reintento.error ?? ""}`);

  assert.equal(await prisma.movimientoCuenta.count({ where: { clienteId: cliente.id, tipo: "AJUSTE" } }), 1, "un solo ajuste");
  assert.equal(reintento.yaRegistrado, true, "el reintento dice que devolvió el ya registrado");
  assert.equal(reintento.movimiento.id, primero.movimiento.id, "y es el mismo movimiento");

  // Otro ajuste —otra clave— es otro ajuste.
  const otro = await ajustar({ ...cuerpo, idempotencyKey: `${cuerpo.idempotencyKey}-b` });
  assert.equal(otro.ok, true);
  assert.equal(await prisma.movimientoCuenta.count({ where: { clienteId: cliente.id, tipo: "AJUSTE" } }), 2);
});

test("AUD-23 · un ajuste con la misma clave y otro monto u otra dirección no ajusta nada: 409", async () => {
  const { f, cliente, url } = await clienteConCuenta("aud23am", PERMISOS_AJUSTE);
  const ajustar = ajustarCon(f, cliente, url);
  const clave = `aud23am-${Date.now()}`;
  requerir((await ajustar({ monto: 1500, direccion: "CREDITO", idempotencyKey: clave })).ok === true, "el primer ajuste entra");
  const otroMonto = await ajustar({ monto: 2500, direccion: "CREDITO", idempotencyKey: clave });
  const otraDireccion = await ajustar({ monto: 1500, direccion: "DEBITO", idempotencyKey: clave });
  assert.deepEqual([otroMonto.status, otraDireccion.status], [409, 409], JSON.stringify([otroMonto, otraDireccion]));
  assert.equal(await prisma.movimientoCuenta.count({ where: { clienteId: cliente.id } }), 1);
});

test("AUD-23 · la clave de un pago no sirve para un ajuste: 409, no devuelve el pago", async () => {
  const { f, cliente, url } = await clienteConCuenta("aud23ap", PERMISOS_AJUSTE);
  const clave = `aud23ap-${Date.now()}`;
  const pago = await leer(await rutaPagoCC.POST(pedido(url("pagos"), { sesion: f.quien.sesion }, { monto: 1500, medio: "MERCADOPAGO", idempotencyKey: clave }), { params: Promise.resolve({ id: String(cliente.id) }) }));
  requerir(pago.ok === true, "el pago entra");
  const ajuste = await ajustarCon(f, cliente, url)({ monto: 1500, direccion: "CREDITO", idempotencyKey: clave });
  assert.equal(ajuste.status, 409, JSON.stringify(ajuste));
  assert.equal(await prisma.movimientoCuenta.count({ where: { clienteId: cliente.id } }), 1);
});

test("AUD-23 · un ajuste sin clave se rechaza, no se registra", async () => {
  const { f, cliente, url } = await clienteConCuenta("aud23as", PERMISOS_AJUSTE);
  const r = await ajustarCon(f, cliente, url)({ monto: 1500, direccion: "DEBITO" });
  assert.equal(r.status, 400, JSON.stringify(r));
  assert.equal(await prisma.movimientoCuenta.count({ where: { clienteId: cliente.id } }), 0);
});

test("AUD-23 · dos ajustes simultáneos con la misma clave: uno solo, y los dos contestan ése", async () => {
  const { f, cliente, url } = await clienteConCuenta("aud23ac", PERMISOS_AJUSTE);
  const ajustar = ajustarCon(f, cliente, url);
  const cuerpo = { monto: 1500, direccion: "DEBITO", idempotencyKey: `aud23ac-${Date.now()}` };

  // La misma carrera forzada que la del pago.
  const candado = await retenerFila(prisma, (tx) => tx.$executeRawUnsafe(`LOCK TABLE "MovimientoCuenta" IN SHARE ROW EXCLUSIVE MODE`));
  let dos;
  try {
    dos = [ajustar(cuerpo), ajustar(cuerpo)];
    dos.forEach((p) => p.catch(() => {}));
    requerir(await esperarEnTabla(prisma, "MovimientoCuenta", 2) === 2, "los dos INSERT esperan la tabla: la carrera quedó forzada");
  } finally {
    await candado.soltar();
  }
  const [a, b] = await Promise.all(dos);
  assert.deepEqual([a.ok, b.ok], [true, true], JSON.stringify([a, b]));
  assert.equal(await prisma.movimientoCuenta.count({ where: { clienteId: cliente.id, tipo: "AJUSTE" } }), 1, "un solo ajuste");
  assert.equal(a.movimiento.id, b.movimiento.id, "los dos contestan el mismo movimiento");
});

// AUD-24 está CORREGIDO (2026-12-18): la ruta exige la clave y la guarda con
// índice único (turnoId, idempotencyKey). Sus pruebas ya no son `todo`.
async function cajaParaMover(marca) {
  const f = await montarLocalPos(prisma, { marca: `${marca}-${Date.now()}`, permisos: ["pos.usar"] });
  const turnoId = await abrirCaja(prisma, f);
  const mover = async (cuerpo) => leer(await rutaCajaMov.POST(pedido("http://ci/api/pos-ventas/caja-movimientos/crear", f.quien, { turnoId, ...cuerpo })));
  return { f, turnoId, mover };
}

test("AUD-24 · un Caja +/− reintentado con la misma clave es un solo movimiento", async () => {
  const { turnoId, mover } = await cajaParaMover("aud24");
  const cuerpo = { tipo: "RETIRO", monto: 3000, motivo: "Pago al fletero", idempotencyKey: `aud24-${Date.now()}` };

  const primero = await mover(cuerpo);
  requerir(primero.ok === true, `el retiro entra: ${primero.status} ${primero.error ?? ""}`);
  const reintento = await mover(cuerpo);
  requerir(reintento.ok === true, `el reintento contesta ok: ${reintento.status} ${reintento.error ?? ""}`);

  const movs = await prisma.cajaMovimiento.findMany({ where: { turnoId, tipo: "RETIRO" }, select: { monto: true } });
  assert.equal(movs.length, 1, `retiros en la caja: ${movs.map((m) => Number(m.monto)).join(" + ")}`);
  assert.equal(reintento.yaRegistrado, true, "el reintento dice que devolvió el ya registrado");
  assert.equal(reintento.item.id, primero.item.id, "y es el mismo movimiento");
  // Un solo renglón en la Bitácora: el reintento no vuelve a auditar.
  const renglones = await prisma.auditoriaBitacora.count({ where: { accion: "caja.retiro_manual", entidadId: String(turnoId) } });
  assert.equal(renglones, 1, "un solo renglón de Bitácora");

  // Otro movimiento —otra clave— es otro movimiento, con los mismos datos.
  const otro = await mover({ ...cuerpo, idempotencyKey: `aud24-otro-${Date.now()}` });
  assert.equal(otro.ok, true, JSON.stringify(otro));
  assert.notEqual(otro.item.id, primero.item.id);
  assert.equal(await prisma.cajaMovimiento.count({ where: { turnoId, tipo: "RETIRO" } }), 2);
});

test("AUD-24 · la misma clave con otro monto u otro tipo es 409 y no escribe", async () => {
  const { turnoId, mover } = await cajaParaMover("aud24c");
  const clave = `aud24c-${Date.now()}`;
  const primero = await mover({ tipo: "INGRESO", monto: 2000, motivo: "cambio", idempotencyKey: clave });
  requerir(primero.ok === true, `el ingreso entra: ${primero.status} ${primero.error ?? ""}`);

  const otroMonto = await mover({ tipo: "INGRESO", monto: 2500, motivo: "cambio", idempotencyKey: clave });
  const otroTipo = await mover({ tipo: "RETIRO", monto: 2000, motivo: "cambio", idempotencyKey: clave });
  assert.deepEqual([otroMonto.status, otroTipo.status], [409, 409], JSON.stringify([otroMonto, otroTipo]));
  assert.equal(await prisma.cajaMovimiento.count({ where: { turnoId } }), 1);
});

test("AUD-24 · un Caja +/− sin clave se rechaza, no se registra", async () => {
  const { turnoId, mover } = await cajaParaMover("aud24s");
  const r = await mover({ tipo: "RETIRO", monto: 1000, motivo: "sin clave" });
  assert.equal(r.status, 400, JSON.stringify(r));
  assert.equal(r.code, "idempotency_requerida");
  assert.equal(await prisma.cajaMovimiento.count({ where: { turnoId } }), 0);
});

test("AUD-24 · dos envíos simultáneos con la misma clave: uno solo, y los dos contestan ése", async () => {
  const { turnoId, mover } = await cajaParaMover("aud24r");
  const cuerpo = { tipo: "RETIRO", monto: 1800, motivo: "Pago al fletero", idempotencyKey: `aud24r-${Date.now()}` };

  // Los dos envíos se forman en el turno tomado —el mismo FOR UPDATE de
  // `bloquearTurno`— y salen uno detrás del otro al soltarlo.
  const candado = await retenerTurno(prisma, turnoId);
  let dos;
  try {
    dos = [mover(cuerpo), mover(cuerpo)];
    dos.forEach((p) => p.catch(() => {}));
    requerir(await esperarEnFila(prisma, 2) === 2, "los dos envíos esperan el turno: la carrera quedó forzada");
  } finally {
    await candado.soltar();
  }
  const [a, b] = await Promise.all(dos);
  assert.deepEqual([a.ok, b.ok], [true, true], JSON.stringify([a, b]));
  assert.equal(await prisma.cajaMovimiento.count({ where: { turnoId, tipo: "RETIRO" } }), 1, "un solo retiro");
  assert.equal(a.item.id, b.item.id, "los dos contestan el mismo movimiento");
});

// AUD-26 está CORREGIDO (2026-12-19): el modo ajuste exige la clave y la guarda
// en `AuditoriaStock` con índice único (localId, idempotencyKey). Sus pruebas
// ya no son `todo`.
const { MOTIVO_DIFERENCIA } = await import("../../lib/stock/motivosDeDiferencia.js");
const rutaAjuste = await import("../../app/api/stock_locales/ajustar/route.js");

async function stockParaAjustar(marca) {
  const f = await montarLocalPos(prisma, { marca: `${marca}-${Date.now()}`, permisos: ["stock.editar"], stock: 50 });
  // El cuerpo es el de `ajusteStockTrazable.mjs`, sección A, más la clave.
  const base = { modo: "ajuste", localId: f.local.id, productoLocalId: f.producto.productoLocalId };
  const ajustar = async (cuerpo) => leer(await rutaAjuste.POST(pedido("http://ci/api/stock_locales/ajustar", { sesion: f.quien.sesion }, { ...base, ...cuerpo })));
  const stock = async (productoLocalId = f.producto.productoLocalId) =>
    Number((await prisma.stockLocal.findFirst({ where: { localId: f.local.id, productoId: productoLocalId } }))?.cantidad ?? NaN);
  const auditorias = (productoLocalId = f.producto.productoLocalId) =>
    prisma.auditoriaStock.count({ where: { localId: f.local.id, productoLocalId } });
  return { f, ajustar, stock, auditorias };
}
const RESTAR_12 = { tipo: "restar", cantidad: 12, motivoPrincipal: MOTIVO_DIFERENCIA.PRODUCTO_DANADO, motivo: "cajón roto" };

test("AUD-26 · un ajuste de stock \"restar\" reintentado con la misma clave resta una sola vez", async () => {
  const { ajustar, stock, auditorias } = await stockParaAjustar("aud26");
  const cuerpo = { ...RESTAR_12, idempotencyKey: `aud26-${Date.now()}` };

  const primero = await ajustar(cuerpo);
  requerir(primero.ok === true, `el ajuste entra: ${primero.status} ${primero.error ?? ""}`);
  const reintento = await ajustar(cuerpo);
  requerir(reintento.ok === true, `el reintento contesta ok: ${reintento.status} ${reintento.error ?? ""}`);

  assert.equal(await stock(), 38, "50 − 12 una sola vez");
  assert.equal(reintento.yaRegistrado, true, "el reintento dice que devolvió el ya registrado");
  assert.equal(reintento.item.cantidad, 38, "y contesta el stock que quedó");
  assert.equal(await auditorias(), 1, "una sola fila de auditoría");

  // Otro ajuste —otra clave— es otro ajuste, con los mismos datos.
  const otro = await ajustar({ ...RESTAR_12, idempotencyKey: `aud26-otro-${Date.now()}` });
  assert.equal(otro.ok, true, JSON.stringify(otro));
  assert.equal(await stock(), 26);
});

test("AUD-26 · un \"fijar\" reintentado contesta lo hecho, no un rechazo por falta de diferencia", async () => {
  const { ajustar, stock, auditorias } = await stockParaAjustar("aud26f");
  // Tras el primero el stock ya es 40: el segundo, calculado de nuevo, no
  // tendría diferencia y su causa "Faltante" se rechazaría. Es el mismo
  // intento: tiene que contestar el ajuste ya hecho.
  const cuerpo = { tipo: "fijar", cantidad: 40, motivoPrincipal: MOTIVO_DIFERENCIA.FALTANTE, motivo: "conteo", idempotencyKey: `aud26f-${Date.now()}` };
  requerir((await ajustar(cuerpo)).ok === true, "el ajuste entra");
  const reintento = await ajustar(cuerpo);
  assert.equal(reintento.ok, true, JSON.stringify(reintento));
  assert.equal(reintento.yaRegistrado, true);
  assert.equal(await stock(), 40);
  assert.equal(await auditorias(), 1);
});

test("AUD-26 · la misma clave con otro tipo u otra causa es 409 y no toca el stock", async () => {
  const { ajustar, stock, auditorias } = await stockParaAjustar("aud26c");
  const clave = `aud26c-${Date.now()}`;
  requerir((await ajustar({ ...RESTAR_12, idempotencyKey: clave })).ok === true, "el ajuste entra");

  const otroTipo = await ajustar({ ...RESTAR_12, tipo: "sumar", motivoPrincipal: MOTIVO_DIFERENCIA.SOBRANTE, idempotencyKey: clave });
  const otraCausa = await ajustar({ ...RESTAR_12, motivoPrincipal: MOTIVO_DIFERENCIA.FALTANTE, idempotencyKey: clave });
  assert.deepEqual([otroTipo.status, otraCausa.status], [409, 409], JSON.stringify([otroTipo, otraCausa]));
  assert.equal(await stock(), 38);
  assert.equal(await auditorias(), 1);
});

test("AUD-26 · un ajuste sin clave se rechaza diciendo \"Recargá la página\", y no toca el stock", async () => {
  const { ajustar, stock, auditorias } = await stockParaAjustar("aud26s");
  const r = await ajustar(RESTAR_12);
  assert.equal(r.status, 400, JSON.stringify(r));
  assert.equal(r.code, "idempotency_requerida");
  assert.match(r.error, /Recargá la página/);
  assert.equal(await stock(), 50);
  assert.equal(await auditorias(), 0);
});

test("AUD-26 · dos envíos simultáneos con la misma clave: un solo ajuste, y los dos contestan ése", async () => {
  const { f, ajustar, stock, auditorias } = await stockParaAjustar("aud26r");
  const cuerpo = { ...RESTAR_12, idempotencyKey: `aud26r-${Date.now()}` };

  // Los dos envíos se forman en la fila de stock tomada —el mismo FOR UPDATE
  // de `bloquearFila`— y salen uno detrás del otro al soltarla.
  const candado = await retenerFilaDeStock(prisma, { localId: f.local.id, productoLocalId: f.producto.productoLocalId });
  let dos;
  try {
    dos = [ajustar(cuerpo), ajustar(cuerpo)];
    dos.forEach((p) => p.catch(() => {}));
    requerir(await esperarEnFila(prisma, 2) === 2, "los dos envíos esperan la fila: la carrera quedó forzada");
  } finally {
    await candado.soltar();
  }
  const [a, b] = await Promise.all(dos);
  assert.deepEqual([a.ok, b.ok], [true, true], JSON.stringify([a, b]));
  assert.equal(await stock(), 38, "50 − 12 una sola vez");
  assert.equal(await auditorias(), 1);
});

test("AUD-26 · el primer ajuste de un producto sin fila de stock, enviado dos veces a la vez: uno solo", async () => {
  const { f, ajustar, stock, auditorias } = await stockParaAjustar("aud26n");
  // Un producto del local que todavía no tiene fila de stock: no hay fila que
  // bloquear, así que los dos envíos llegan juntos a escribir la auditoría.
  const base = await prisma.productoBase.create({
    data: { grupoId: f.grupo.id, nombre: "aud26n-sin-fila", unidad_medida: "unidad", precio_costo: 600, precio_venta: 1000, redondeo_100: false, activo: true },
  });
  const pl = await prisma.productoLocal.create({ data: { localId: f.local.id, baseId: base.id, nombre: "aud26n-sin-fila", activo: true } });
  const cuerpo = { productoLocalId: pl.id, tipo: "sumar", cantidad: 7, motivoPrincipal: MOTIVO_DIFERENCIA.SOBRANTE, motivo: "apareció", idempotencyKey: `aud26n-${Date.now()}` };

  const candado = await retenerFila(prisma, (tx) => tx.$executeRawUnsafe(`LOCK TABLE "AuditoriaStock" IN SHARE ROW EXCLUSIVE MODE`));
  let dos;
  try {
    dos = [ajustar(cuerpo), ajustar(cuerpo)];
    dos.forEach((p) => p.catch(() => {}));
    requerir(await esperarEnTabla(prisma, "AuditoriaStock", 2) === 2, "los dos INSERT esperan la tabla: la carrera quedó forzada");
  } finally {
    await candado.soltar();
  }
  const [a, b] = await Promise.all(dos);
  assert.deepEqual([a.ok, b.ok], [true, true], JSON.stringify([a, b]));
  assert.equal(await stock(pl.id), 7, "0 + 7 una sola vez");
  assert.equal(await auditorias(pl.id), 1);
});
