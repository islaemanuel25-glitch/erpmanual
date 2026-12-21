// AUDITORÍA 2026-12-18 · LAS SOSPECHAS, REPRODUCIDAS (2026-12-20).
//
//   DATABASE_URL=… npm run test:db -- aud6Sospechas
//
// Cada sospecha del informe (`docs/incidents/auditoria-2026-12-18.md`) termina
// CONFIRMADA o DESCARTADA con una prueba. Las que se confirman quedan como
// `todo` con su id —afirman lo correcto y hoy dan rojo—; las descartadas, en
// verde, afirmando lo que el sistema ya hace bien. Esta tanda no arregla nada.
//
// Todo pasa por las rutas reales, con sesiones firmadas como las del login, y
// las carreras se fuerzan mirando `pg_locks`, nunca con un tiempo fijo: otra
// sesión retiene lo que la escritura necesita, la escritura queda parada en un
// punto conocido, se hace lo otro y recién ahí se suelta.
//
// Lo que está acá:
//   · S-02 → AUD-56: el costo del renglón de venta lo ponía el cliente
//     (corregido el 2026-12-21; la prueba quedó firme).
//   · S-04 → AUD-57 y AUD-58: crear un pedido a proveedor o un pedido al
//     depósito dos veces crea dos. Solicitar el mismo dos veces, no; dos
//     borradores del mismo par a la vez, sí.
//   · S-06: una transacción larga de costos y precios no frena al POS.
//   · S-07: los puntos de una venta anulada no se acreditan después (descartada);
//     un canje que confirma mientras se anula (AUD-60 y AUD-61).
//   · S-08 → AUD-59: el candado de anular la venta N es el del local N.
// S-01, S-03, S-05 y S-09 tienen su prueba en otros archivos (ver el informe).

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const prisma = await crearClientePrisma({ nivel: ESCRITURA });
const { test, after } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { montarLocalPos, abrirCaja, vender, otroOperador, retenerFila, pedido, leer, sesionDe } = await import("./lib/aud2Fixture.mjs");
const { crearProductoVendible } = await import("./fixturePos.mjs");
const { esperarEnFila, esperarEnCandadoDelLocal, retenerFilaDeStock } = await import("./carreraForzada.mjs");
const rutaCrearVenta = await import("../../app/api/pos-ventas/crear/route.js");
const rutaAnular = await import("../../app/api/pos-ventas/venta/[id]/anular/route.js");
const rutaCrearPedido = await import("../../app/api/compras-proveedor/crear/route.js");
const rutaCrearPos = await import("../../app/api/pos-transferencias/crear/route.js");
const rutaSolicitar = await import("../../app/api/pos-transferencias/solicitar/route.js");
const { acreditarPuntosPendientes } = await import("../../lib/pos-ventas/puntosPendientes.js");

after(() => prisma.$disconnect());

// Lo que no es `todo` tiene que llegar rojo a la corrida (corridaDeBase.test.mjs);
// lo que es `todo` no, porque hoy falla a propósito.
const firme = (nombre, fn) =>
  test(nombre, async () => {
    try {
      await fn();
    } catch (e) {
      process.exitCode = 1;
      throw e;
    }
  });
const pendiente = (nombre, todo, fn) => test(nombre, { todo }, fn);
function requerir(que, cond, detalle = "") {
  if (cond) return;
  process.exitCode = 1;
  throw new Error(`no se pudo armar el caso: ${que}${detalle ? ` (${detalle})` : ""}`);
}

/** Si la promesa termina antes de `ms`, true; si sigue esperando, false. */
const terminaAntesDe = (promesa, ms) =>
  Promise.race([promesa.then(() => true, () => true), new Promise((r) => setTimeout(() => r(false), ms))]);

// ── El armado ───────────────────────────────────────────────────────────────
const marca = `aud6-${Date.now()}`;
const PERMISOS = ["pos.usar", "ventas.corregir_completa", "compras.crear", "compras.ver", "pedidos.solicitar"];
const f = await montarLocalPos(prisma, { marca, permisos: PERMISOS, stock: 1000 });
const dep = await prisma.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
await prisma.grupoDeposito.create({ data: { grupoId: f.grupo.id, localId: dep.id } });
const cuentaDep = await prisma.usuario.create({
  data: { nombre: `${marca}-deposito`, email: `${marca}-deposito@ci.local`, passwordHash: "x", rolId: f.rol.id, localId: dep.id },
});
const quienDep = { sesion: sesionDe(cuentaDep, dep.id, ["pos_transferencias.enviar"]) };
const proveedor = await prisma.proveedor.create({ data: { nombre: `${marca}-proveedor`, creadoEnLocalId: f.local.id } });
const otro = await crearProductoVendible(prisma, {
  grupoId: f.grupo.id, localId: f.local.id, nombre: `${marca}-otro`, precioVenta: 1000, precioCosto: 600, stock: 1000,
});
const turnoA = await abrirCaja(prisma, f);
const cajeraB = await otroOperador(prisma, f, "b");
const turnoB = await abrirCaja(prisma, f, cajeraB);
await prisma.puntosConfigLocal.create({
  data: { grupoId: f.grupo.id, localId: f.local.id, activo: true, reglasJson: { puntosPorPeso: 0.01 }, redencionJson: { pesoPorPunto: 1 } },
});
let n = 0;
const txn = (que) => `${marca}-${que}-${(n += 1)}`;

const saldo = async (clienteId) => {
  const agg = await prisma.clientePuntoMovimiento.groupBy({ by: ["direccion"], where: { clienteId }, _sum: { puntos: true } });
  return agg.reduce((s, r) => s + (r.direccion === "CREDITO" ? 1 : -1) * Number(r._sum.puntos || 0), 0);
};
const movimientosDePuntos = async (clienteId) =>
  (await prisma.clientePuntoMovimiento.findMany({ where: { clienteId }, select: { direccion: true, tipo: true, puntos: true }, orderBy: { id: "asc" } }))
    .map((m) => `${m.direccion} ${m.tipo} ${m.puntos}`);
const nuevoCliente = (nombre) => prisma.cliente.create({ data: { grupoId: f.grupo.id, localId: f.local.id, nombre: `${marca}-${nombre}` } });
const anular = async (ventaId) => {
  const { version } = await prisma.venta.findUnique({ where: { id: ventaId }, select: { version: true } });
  return rutaAnular.POST(
    pedido(`http://ci/api/pos-ventas/venta/${ventaId}/anular`, { sesion: f.quien.sesion }, { motivo: "se cargó a otro cliente", version }),
    { params: Promise.resolve({ id: String(ventaId) }) },
  ).then(leer);
};
// La acreditación forzada a fallar, como en AUD-42 (`aud4IntegridadVentaInterna.mjs`).
const conPuntosRotos = async (fn) => {
  await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION aud6_falla() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'aud6: falla forzada'; END $$ LANGUAGE plpgsql`);
  await prisma.$executeRawUnsafe(`CREATE TRIGGER aud6_falla BEFORE INSERT ON "ClientePuntoMovimiento" FOR EACH ROW EXECUTE FUNCTION aud6_falla()`);
  try { return await fn(); } finally { await prisma.$executeRawUnsafe(`DROP TRIGGER aud6_falla ON "ClientePuntoMovimiento"`); }
};

// ═══ S-02 · El costo del renglón de venta lo pone el cliente ═══════════════
//
// `lib/combos/ventaConsumo.js` congela en `VentaDetalle.precioCosto` lo que
// manda el cliente si es un número ≥ 0; solo sin él usa el costo de la ficha.
// `pos-ventas/crear` lo pisa para servicios y sueltos, no para el renglón
// común. La ficha del producto cuesta $ 600.

const cobrarConCosto = (precioCosto) =>
  rutaCrearVenta.POST(pedido("http://ci/api/pos-ventas/crear", f.quien, {
    clientTxnId: txn("costo"), localId: f.local.id, turnoId: turnoA, formaPago: "EFECTIVO",
    items: [{
      productoBaseId: f.producto.baseId, nombre: "Producto de prueba", precio: 1000, cantidad: 1,
      ...(precioCosto === undefined ? {} : { precioCosto }), esServicio: false, importeBaseServicio: null, subtotalFijado: null,
    }],
    pagos: [{ medio: "EFECTIVO", monto: 1000 }],
  })).then(leer);
const costoCongelado = async (ventaId) =>
  Number((await prisma.ventaDetalle.findFirst({ where: { ventaId }, select: { precioCosto: true } })).precioCosto);

// Contraprueba (2026-12-20): con el respaldo de la ficha devolviendo 0, la
// primera da rojo.
firme("S-02: sin costo del cliente, la venta congela el de la ficha ($ 600): el servidor lo sabe calcular", async () => {
  const r = await cobrarConCosto(undefined);
  requerir("la venta entra", r.ok === true, `${r.status} ${r.error ?? ""}`);
  assert.equal(await costoCongelado(r.ventaId), 600);
});

// Corregido el 2026-12-21 (arreglo/aud-56): el costo lo pone el servidor con
// `lib/pos-ventas/costoDelRenglon.js`. Los demás casos, en aud56CostoDelRenglon.
firme("AUD-56: un POS que manda costo $ 1 no cambia el costo de la venta", async () => {
  // `null` es lo que manda un carrito que no conoce el costo: Number(null) es 0.
  const r = await cobrarConCosto(1);
  const r0 = await cobrarConCosto(null);
  requerir("las ventas entran", r.ok === true && r0.ok === true, `${r.status} ${r.error ?? ""} / ${r0.status} ${r0.error ?? ""}`);
  const costos = [await costoCongelado(r.ventaId), await costoCongelado(r0.ventaId)];
  console.log(`# AUD-56: el cliente mandó costo 1 y null; la venta congeló ${costos.join(" y ")}`);
  assert.deepEqual(costos, [600, 600]);
});

// ═══ S-04 · Crear dos veces ════════════════════════════════════════════════

const crearPedido = (cuerpo) =>
  rutaCrearPedido.POST(pedido("http://ci/api/compras-proveedor/crear", { sesion: f.quien.sesion }, cuerpo)).then(leer);

pendiente("AUD-57: el mismo pedido a proveedor enviado dos veces crea UN pedido", "AUD-57: compras-proveedor/crear no tiene clave de idempotencia: el reintento crea otro pedido (y uno nacido de factura nace ENVIADO).", async () => {
  const comun = { proveedorId: proveedor.id, items: [{ productoLocalId: f.producto.productoLocalId, cantidad: 2, unidad: "UNIDAD", precioCosto: 600 }] };
  const a = await crearPedido(comun);
  const b = await crearPedido(comun);
  const fa = await crearPedido({ proveedorId: proveedor.id, nacidoDeFactura: true });
  const fb = await crearPedido({ proveedorId: proveedor.id, nacidoDeFactura: true });
  requerir("las cuatro llamadas contestan", [a, b, fa, fb].every((r) => r.status === 200 || r.status === 409), JSON.stringify([a, b, fa, fb].map((r) => `${r.status} ${r.error ?? ""}`)));
  const pedidos = await prisma.pedidoProveedor.findMany({ where: { proveedorId: proveedor.id }, select: { estado: true, nacidoDeFactura: true } });
  console.log(`# AUD-57: dos envíos de cada uno dejaron ${pedidos.length} pedidos: ${JSON.stringify(pedidos)}`);
  assert.equal(pedidos.filter((p) => !p.nacidoDeFactura).length, 1, "el pedido común");
  assert.equal(pedidos.filter((p) => p.nacidoDeFactura).length, 1, "el nacido de una factura");
});

const crearPos = () => rutaCrearPos.POST(pedido("http://ci/api/pos-transferencias/crear", quienDep, { destinoId: f.local.id })).then(leer);
const posDelPar = () => prisma.posTransferencia.findMany({ where: { origenId: dep.id, destinoId: f.local.id }, select: { id: true, estado: true }, orderBy: { id: "asc" } });

pendiente("AUD-58: crear el pedido al depósito dos veces deja UN borrador", "AUD-58: pos-transferencias/crear crea un borrador vacío por llamada, sin clave ni chequeo de uno abierto.", async () => {
  const antes = (await posDelPar()).length;
  const a = await crearPos();
  const b = await crearPos();
  requerir("las dos contestan", a.status === 200 && b.status === 200, JSON.stringify([a, b].map((r) => `${r.status} ${r.error ?? ""}`)));
  const despues = await posDelPar();
  console.log(`# AUD-58: dos envíos dejaron ${despues.length - antes} borradores`);
  assert.equal(despues.length - antes, 1);
});

const conUnProducto = async (posId) =>
  prisma.posTransferenciaDetalle.create({ data: { posTransferenciaId: posId, productoId: f.producto.productoLocalId, sugerido: 3 } });
const solicitar = (posId) => rutaSolicitar.POST(pedido("http://ci/api/pos-transferencias/solicitar", f.quien, { posId })).then(leer);

// Contraprueba (2026-12-20): sin el chequeo de estado de `solicitar`, da rojo.
firme("S-04: solicitar el mismo pedido dos veces lo deja solicitado una vez", async () => {
  await prisma.posTransferencia.updateMany({ where: { origenId: dep.id, destinoId: f.local.id }, data: { estado: "Cancelado" } });
  const p = await crearPos();
  requerir("el borrador nace", p.status === 200, `${p.status} ${p.error ?? ""}`);
  const posId = p.pos?.id ?? p.id ?? (await posDelPar()).at(-1).id;
  await conUnProducto(posId);
  const a = await solicitar(posId);
  const b = await solicitar(posId);
  assert.equal(a.status, 200, `${a.status} ${a.error ?? ""}`);
  assert.equal(b.status, 400, "el segundo se rechaza: ya no está en borrador");
  assert.deepEqual((await posDelPar()).filter((x) => x.estado === "Solicitado").map((x) => x.id), [posId]);
});

pendiente("AUD-58: dos borradores del mismo par solicitados a la vez no dejan dos pedidos solicitados", "AUD-58: solicitar busca otro pedido Solicitado del mismo par y recién después escribe, sin candado: dos solicitudes a la vez pasan las dos.", async () => {
  await prisma.posTransferencia.updateMany({ where: { origenId: dep.id, destinoId: f.local.id }, data: { estado: "Cancelado" } });
  const ids = [];
  for (const _ of [1, 2]) {
    const p = await crearPos();
    requerir("el borrador nace", p.status === 200, `${p.status} ${p.error ?? ""}`);
    ids.push(p.pos?.id ?? p.id ?? (await posDelPar()).at(-1).id);
  }
  for (const id of ids) await conUnProducto(id);
  const r = await Promise.all(ids.map(solicitar));
  const solicitados = (await posDelPar()).filter((x) => x.estado === "Solicitado");
  console.log(`# S-04: solicitar los dos a la vez contestó ${r.map((x) => x.status).join(" / ")}; quedaron ${solicitados.length} solicitados`);
  assert.equal(solicitados.length, 1);
});

// ═══ S-06 · Una transacción larga de costos y precios no frena al POS ══════
//
// Las de tope largo (listas de proveedor 300 s, precios masivos 120 s) escriben
// la ficha: ProductoBase y ProductoLocal. La venta las LEE sin bloquear y toma
// con FOR UPDATE solo el stock (`ventaConsumo.js`). Se retiene una transacción
// que escribió costo y precio del producto que se vende y no confirma; la venta
// de ese producto tiene que entrar igual. La contraprueba es en la misma
// prueba: con el STOCK retenido —lo que sí toma el control de stock—, la venta
// queda esperando, así que el sondeo distingue frenar de no frenar.

firme("S-06: con una transacción abierta que cambió costo y precio del producto, la venta del POS entra igual", async () => {
  const pl = f.producto.productoLocalId;
  const ficha = await retenerFila(prisma, async (tx) => {
    await tx.$executeRaw`UPDATE "ProductoBase" SET "precio_costo" = 650, "precio_venta" = 1100 WHERE "id" = ${f.producto.baseId}`;
    await tx.$executeRaw`UPDATE "ProductoLocal" SET "precio_costo" = 650, "precio_venta" = 1100 WHERE "id" = ${pl}`;
  });
  let venta;
  try {
    venta = vender(f, turnoA, { clientTxnId: txn("s06") });
    assert.equal(await terminaAntesDe(venta, 10_000), true, "la venta quedó esperando a la transacción de precios");
  } finally {
    await ficha.soltar();
  }
  assert.equal((await venta).ok, true);

  // Contraprueba: el stock tomado sí la frena.
  const stock = await retenerFilaDeStock(prisma, { localId: f.local.id, productoLocalId: pl });
  let frenada;
  try {
    frenada = vender(f, turnoA, { clientTxnId: txn("s06-contra") });
    assert.equal(await esperarEnFila(prisma, 1), 1, "con el stock retenido, la venta espera");
    assert.equal(await terminaAntesDe(frenada, 1_000), false);
  } finally {
    await stock.soltar();
  }
  assert.equal((await frenada).ok, true);
});

// ═══ S-07 · Puntos ═════════════════════════════════════════════════════════
//
// La sospecha (a): la acreditación posterior a la venta no miraba `anuladaEn`.
// Desde AUD-42 hay tres capas: la anulación acredita el pendiente ANTES de
// revertir (y lo revierte), el barrido de pendientes salta las anuladas y la
// acreditación relee la venta con FOR UPDATE y sale si está anulada.
// Contraprueba (2026-12-20): con las tres apagadas, esta prueba da rojo; con
// una sola apagada sigue verde, porque las otras dos alcanzan. Una segunda
// prueba, con la anulación y el reintento a la vez, se sacó: daba verde aun
// con las tres apagadas (en ese orden la anulación revierte lo acreditado), así
// que no defendía nada propio.

firme("S-07: una venta con los puntos pendientes que se anula no se los acredita después", async () => {
  const cliente = await nuevoCliente("pendiente-anulada");
  const v = await conPuntosRotos(() => vender(f, turnoA, { clientTxnId: txn("s07a"), cantidad: 10, clienteId: cliente.id }));
  requerir("la venta entra con los puntos pendientes", v.ok === true && (await saldo(cliente.id)) === 0, `${v.status} ${v.error ?? ""}`);
  const a = await anular(v.ventaId);
  assert.equal(a.status, 200, `${a.status} ${a.code ?? ""} ${a.error ?? ""}`);
  await acreditarPuntosPendientes({ ventaId: v.ventaId });
  await acreditarPuntosPendientes({ clienteId: cliente.id });
  assert.equal(await saldo(cliente.id), 0, JSON.stringify(await movimientosDePuntos(cliente.id)));
});

// La venta de 10 × $ 1.000 suma 100 puntos; el canje se cobra en la caja de
// OTRA cajera, con OTRO producto (no espera ni el turno ni el stock de la
// anulación) y gasta los 100.
const ventaConPuntos = async (nombre) => {
  const cliente = await nuevoCliente(nombre);
  const v = await vender(f, turnoA, { clientTxnId: txn(nombre), cantidad: 10, clienteId: cliente.id });
  requerir("la venta suma 100 puntos", v.ok === true && (await saldo(cliente.id)) === 100, `${v.status} ${v.error ?? ""}`);
  // El candado de anular es el de la venta; el del canje, el del local. Si
  // coinciden (S-08) el canje esperaría a la anulación y no habría carrera.
  requerir("la venta no tiene el número del local", v.ventaId !== f.local.id, `venta ${v.ventaId}`);
  return { cliente, v };
};
const canjear = (cliente) =>
  vender(f, turnoB, { clientTxnId: txn("canje"), cantidad: 1, clienteId: cliente.id, quien: cajeraB, producto: otro, puntosCanje: 100, descuentoPorPuntos: 100 });

pendiente("AUD-60: un canje que confirma después de que la anulación revisó el saldo no lo deja negativo", "AUD-60: ajustarPuntosCorreccion revisa el saldo sin bloquear al cliente; un canje que confirma entre esa revisión y el fin de la anulación deja el saldo en negativo.", async () => {
  const { cliente, v } = await ventaConPuntos("s07b");
  // La anulación se detiene al escribir su movimiento de puntos: después de
  // revisar el saldo y antes de confirmar. El disparador solo existe acá.
  await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION aud6_espera() RETURNS trigger AS $$ BEGIN IF NEW."nota" LIKE 'Anulación de venta%' THEN PERFORM pg_advisory_xact_lock(70701); END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
  await prisma.$executeRawUnsafe(`CREATE TRIGGER aud6_espera BEFORE INSERT ON "ClientePuntoMovimiento" FOR EACH ROW EXECUTE FUNCTION aud6_espera()`);
  let anulacion;
  let canje;
  try {
    const traba = await retenerFila(prisma, (tx) => tx.$executeRaw`SELECT pg_advisory_xact_lock(70701)`);
    try {
      anulacion = anular(v.ventaId);
      requerir("la anulación revisó el saldo y espera al escribir los puntos", (await esperarEnCandadoDelLocal(prisma, 70701, 1)) === 1);
      canje = await canjear(cliente);
    } finally {
      await traba.soltar();
    }
  } finally {
    await prisma.$executeRawUnsafe(`DROP TRIGGER aud6_espera ON "ClientePuntoMovimiento"`);
  }
  const a = await anulacion;
  const s = await saldo(cliente.id);
  console.log(`# AUD-60: canje ${canje.status}; anulación ${a.status} ${a.code ?? ""}; saldo final ${s}; ${JSON.stringify(await movimientosDePuntos(cliente.id))}`);
  requerir("el canje entró mientras la anulación esperaba", canje.ok === true, `${canje.status} ${canje.error ?? ""}`);
  assert.ok(s >= 0, `saldo final ${s}`);
});

pendiente("AUD-61: anular con un canje simultáneo descuenta hasta 0 en vez de rechazarse", "AUD-61: la anulación decide los puntos con el saldo leído al empezar; si un canje lo gastó antes de escribir, ajustarPuntosCorreccion rechaza con 409 puntos_insuficientes_para_corregir, contra la regla del 2026-12-06 (anular siempre, descontando hasta 0).", async () => {
  const { cliente, v } = await ventaConPuntos("s07c");
  // La anulación se detiene al tomar el stock que devuelve (paso 1b): después
  // de leer el saldo y antes de revisarlo otra vez para escribir los puntos.
  const stock = await retenerFilaDeStock(prisma, { localId: f.local.id, productoLocalId: f.producto.productoLocalId });
  let anulacion;
  let canje;
  try {
    anulacion = anular(v.ventaId);
    requerir("la anulación leyó el saldo y espera el stock", (await esperarEnFila(prisma, 1)) === 1);
    canje = await canjear(cliente);
  } finally {
    await stock.soltar();
  }
  const a = await anulacion;
  const s = await saldo(cliente.id);
  console.log(`# AUD-61: canje ${canje.status}; anulación ${a.status} ${a.code ?? ""}; saldo final ${s}`);
  requerir("el canje entró mientras la anulación esperaba", canje.ok === true, `${canje.status} ${canje.error ?? ""}`);
  assert.equal(a.status, 200, `${a.status} ${a.code ?? ""}`);
  assert.equal(s, 0);
});

// ═══ S-08 · El candado de anular la venta N es el del local N ══════════════
//
// `anular` y `corregir` toman `pg_advisory_xact_lock(ventaId)`; el POS toma
// `pg_advisory_xact_lock(localId)` (`candadoDelLocal.js`). Es la MISMA llave
// cuando el número de venta y el del local coinciden. Se retiene la llave con
// la sentencia de `anular/route.js` y el número del local como número de venta.

pendiente("AUD-59: anular la venta cuyo número es el del local no frena las ventas de ese local", "AUD-59: el candado por venta de anular/corregir y el candado del local comparten espacio de llaves: anular la venta #N frena todas las ventas del local N mientras dura.", async () => {
  const ventaId = f.local.id;
  const traba = await retenerFila(prisma, (tx) => tx.$executeRaw`SELECT pg_advisory_xact_lock(${ventaId})`);
  let venta;
  let entro;
  try {
    venta = vender(f, turnoA, { clientTxnId: txn("s08") });
    entro = await terminaAntesDe(venta, 5_000);
    console.log(`# AUD-59: con la llave de "anular la venta #${ventaId}" tomada, la venta del local ${f.local.id} ${entro ? "entró" : `quedó esperando (${await esperarEnCandadoDelLocal(prisma, f.local.id, 1, 1_000)} en el candado del local)`}`);
  } finally {
    await traba.soltar();
  }
  assert.equal((await venta).ok, true);
  assert.equal(entro, true, "la venta esperó al candado de la anulación");
});
