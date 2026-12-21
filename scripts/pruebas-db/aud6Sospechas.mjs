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
//     borradores del mismo par a la vez, sí. AUD-57 se corrigió el 2026-12-21
//     con la clave del intento (`lib/compras-proveedor/crearPedidoConClave.js`)
//     y sus pruebas quedaron firmes. AUD-58 se corrigió el mismo día: la ruta
//     que creaba borradores sin control se borró, y `solicitar` toma el
//     bloqueo del par; sus pruebas también quedaron firmes.
//   · S-06: una transacción larga de costos y precios no frena al POS.
//   · S-07: los puntos de una venta anulada no se acreditan después (descartada);
//     un canje que confirma mientras se anula (AUD-60 y AUD-61).
//   · S-08 → AUD-59: el candado de anular la venta N era el del local N
//     (corregido el 2026-12-21 con `lib/bloqueos/claveDeBloqueo.js`: cada
//     tipo de bloqueo tiene su espacio; la prueba quedó firme).
// S-01, S-03, S-05 y S-09 tienen su prueba en otros archivos (ver el informe).

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const prisma = await crearClientePrisma({ nivel: ESCRITURA });
const { test, after } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { montarLocalPos, abrirCaja, vender, otroOperador, retenerFila, pedido, leer } = await import("./lib/aud2Fixture.mjs");
const { crearProductoVendible } = await import("./fixturePos.mjs");
const { esperarEnFila, esperarEnCandadoDelLocal, esperarEnBloqueo, esperarEnLlaveDePrueba, retenerBloqueo, retenerLlaveDePrueba, retenerFilaDeStock, terminaOEspera, seguir } = await import("./carreraForzada.mjs");
const { ESPACIO_DE_BLOQUEO } = await import("../../lib/bloqueos/claveDeBloqueo.js");
const rutaCrearVenta = await import("../../app/api/pos-ventas/crear/route.js");
const rutaAnular = await import("../../app/api/pos-ventas/venta/[id]/anular/route.js");
const rutaPuntosCliente = await import("../../app/api/clientes/[id]/puntos/route.js");
const rutaCrearPedido = await import("../../app/api/compras-proveedor/crear/route.js");
const rutaSolicitar = await import("../../app/api/pos-transferencias/solicitar/route.js");
const { acreditarPuntosPendientes } = await import("../../lib/pos-ventas/puntosPendientes.js");

after(() => prisma.$disconnect());

// Una prueba que falla tiene que llegar roja a la corrida (corridaDeBase.test.mjs).
// Ya no queda ninguna `todo`: AUD-59 era la última.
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

// Sin "¿terminó antes de N segundos?" (2026-12-21): eso daba rojo en una
// máquina lenta sin que nada estuviera mal. "Entra" es `terminaOEspera`, que
// mira pg_locks hasta que la operación termine o quede esperando; "sigue
// esperando" se lee con `seguir` después de haber visto la espera en pg_locks.

// ── El armado ───────────────────────────────────────────────────────────────
const marca = `aud6-${Date.now()}`;
const PERMISOS = ["pos.usar", "ventas.corregir_completa", "compras.crear", "compras.ver", "pedidos.solicitar", "pedidos.editar", "clientes.puntos.canjear"];
const f = await montarLocalPos(prisma, { marca, permisos: PERMISOS, stock: 1000 });
const dep = await prisma.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
await prisma.grupoDeposito.create({ data: { grupoId: f.grupo.id, localId: dep.id } });
const cuentaDep = await prisma.usuario.create({
  data: { nombre: `${marca}-deposito`, email: `${marca}-deposito@ci.local`, passwordHash: "x", rolId: f.rol.id, localId: dep.id },
});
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

// Los pedidos de este proveedor creados desde `desde` (un id): cada caso mira
// solo lo suyo.
const ultimoPedido = async () => (await prisma.pedidoProveedor.aggregate({ _max: { id: true } }))._max.id ?? 0;
const pedidosDesde = (desde) =>
  prisma.pedidoProveedor.findMany({ where: { proveedorId: proveedor.id, id: { gt: desde } }, select: { id: true, estado: true, nacidoDeFactura: true }, orderBy: { id: "asc" } });
const comunDelPedido = () => ({ proveedorId: proveedor.id, items: [{ productoLocalId: f.producto.productoLocalId, cantidad: 2, unidad: "UNIDAD", precioCosto: 600 }] });

// Contraprueba (2026-12-21): sin la búsqueda de la clave en
// `crearPedidoEnTransaccion` y sin el índice único, el segundo envío de cada
// uno crea otro pedido: 4 en vez de 2.
firme("AUD-57: el mismo pedido a proveedor enviado dos veces crea UN pedido", async () => {
  const desde = await ultimoPedido();
  const comun = { ...comunDelPedido(), idempotencyKey: "aud57-comun" };
  const factura = { proveedorId: proveedor.id, nacidoDeFactura: true, idempotencyKey: "aud57-factura" };
  const a = await crearPedido(comun);
  const b = await crearPedido(comun);
  const fa = await crearPedido(factura);
  const fb = await crearPedido(factura);
  requerir("las cuatro llamadas contestan", [a, b, fa, fb].every((r) => r.status === 200), JSON.stringify([a, b, fa, fb].map((r) => `${r.status} ${r.error ?? ""}`)));
  const pedidos = await pedidosDesde(desde);
  console.log(`# AUD-57: dos envíos de cada uno dejaron ${pedidos.length} pedidos: ${JSON.stringify(pedidos)}`);
  assert.equal(pedidos.filter((p) => !p.nacidoDeFactura).length, 1, "el pedido común");
  assert.equal(pedidos.filter((p) => p.nacidoDeFactura).length, 1, "el nacido de una factura");
  assert.equal(b.item.id, a.item.id, "el reintento devuelve el mismo pedido");
  assert.equal(b.yaCreado, true);
  assert.equal(fb.item.id, fa.item.id);
});

// Contraprueba (2026-12-21): sin el índice único (y su relectura del P2002),
// los dos envíos ven que no hay pedido y entran los dos.
firme("AUD-57: dos envíos A LA VEZ con la misma clave dejan UN pedido nacido de factura listo para recibir", async () => {
  const desde = await ultimoPedido();
  const cuerpo = { proveedorId: proveedor.id, nacidoDeFactura: true, idempotencyKey: "aud57-a-la-vez" };
  const respuestas = await Promise.all([crearPedido(cuerpo), crearPedido(cuerpo), crearPedido(cuerpo)]);
  requerir("las tres contestan", respuestas.every((r) => r.status === 200), JSON.stringify(respuestas.map((r) => `${r.status} ${r.error ?? ""}`)));
  const pedidos = await pedidosDesde(desde);
  console.log(`# AUD-57: tres envíos a la vez dejaron ${JSON.stringify(pedidos)}`);
  assert.deepEqual(pedidos.map((p) => p.estado), ["ENVIADO"], "un solo pedido ENVIADO: no hay un segundo para recibir");
  assert.deepEqual([...new Set(respuestas.map((r) => r.item.id))], [pedidos[0].id], "los tres contestan el mismo pedido");
  const comun = { ...comunDelPedido(), idempotencyKey: "aud57-a-la-vez-comun" };
  const comunes = await Promise.all([crearPedido(comun), crearPedido(comun)]);
  assert.equal(new Set(comunes.map((r) => r.item?.id)).size, 1, JSON.stringify(comunes.map((r) => `${r.status} ${r.error ?? ""}`)));
  assert.equal((await pedidosDesde(desde)).length, 2);
});

firme("AUD-57: el reintento después de la respuesta perdida devuelve el mismo pedido, con sus renglones", async () => {
  const cuerpo = { ...comunDelPedido(), notas: "se perdió la respuesta", idempotencyKey: "aud57-perdida" };
  const primero = await crearPedido(cuerpo); // la pantalla nunca vio esta respuesta
  const desde = await ultimoPedido();
  const reintento = await crearPedido(cuerpo);
  assert.equal(reintento.status, 200, `${reintento.status} ${reintento.error ?? ""}`);
  assert.equal(reintento.item.id, primero.item.id);
  assert.equal(reintento.yaCreado, true);
  assert.equal(reintento.item.detalles.length, 1, "vuelve con lo que devuelve un pedido recién creado");
  assert.equal((await pedidosDesde(desde)).length, 0, "el reintento no creó nada");
});

// Contraprueba (2026-12-21): con `veredictoDeReintento` devolviendo siempre
// MISMO, la clave repetida con otros renglones devuelve el pedido viejo como
// si fuera éste.
firme("AUD-57: la misma clave con otro contenido se rechaza y no crea nada", async () => {
  const cuerpo = { ...comunDelPedido(), idempotencyKey: "aud57-otro-contenido" };
  const primero = await crearPedido(cuerpo);
  requerir("el primero entra", primero.status === 200, `${primero.status} ${primero.error ?? ""}`);
  const desde = await ultimoPedido();
  const otro = await crearPedido({ ...cuerpo, items: [{ ...cuerpo.items[0], cantidad: 5 }] });
  const otroOrigen = await crearPedido({ proveedorId: proveedor.id, nacidoDeFactura: true, idempotencyKey: "aud57-otro-contenido" });
  for (const r of [otro, otroOrigen]) {
    assert.equal(r.status, 409, `${r.status} ${r.error ?? ""}`);
    assert.equal(r.code, "idempotency_conflicto");
    assert.match(r.error, /Recargá la página/);
  }
  assert.equal((await pedidosDesde(desde)).length, 0);
});

firme("AUD-57: una pantalla vieja que manda sin clave recibe 'Recargá la página' y no crea nada", async () => {
  const desde = await ultimoPedido();
  const sinClave = await crearPedido(comunDelPedido());
  const facturaSinClave = await crearPedido({ proveedorId: proveedor.id, nacidoDeFactura: true });
  for (const r of [sinClave, facturaSinClave]) {
    assert.equal(r.status, 400, `${r.status} ${r.error ?? ""}`);
    assert.equal(r.code, "idempotency_requerida");
    assert.match(r.error, /Recargá la página/);
  }
  assert.equal((await pedidosDesde(desde)).length, 0);
});

// ── AUD-58 · El pedido del local al depósito ────────────────────────────────
//
// Los caminos que lo CREAN son dos y los dos eligen el pedido bajo el bloqueo
// del par depósito→local (`pedidoQueSeArma`): la pantalla de Pedidos
// (`set-cantidad`, que FIJA una cantidad: repetirla no suma) y el chat
// (`armar_pedido_deposito` → `cargar-lista`, cuya clave es la huella de cada
// renglón). La ruta que creaba un borrador vacío por llamada,
// `pos-transferencias/crear`, no la llamaba nadie y se borró.
// `preparar_pedido_deposito` no crea ni envía: escribe lo preparado.
const PAR = { origenId: dep.id, destinoId: f.local.id };
const posDelPar = () => prisma.posTransferencia.findMany({ where: PAR, select: { id: true, estado: true }, orderBy: { id: "asc" } });
const abiertosDelPar = async () => (await posDelPar()).filter((p) => p.estado !== "Cancelado");
const parDeCero = () => prisma.posTransferencia.updateMany({ where: PAR, data: { estado: "Cancelado" } });
const delDeposito = await crearProductoVendible(prisma, {
  grupoId: f.grupo.id, localId: dep.id, nombre: `${marca}-del-deposito`, precioVenta: 1000, precioCosto: 600, stock: 1000,
});
const rutaSetCantidad = await import("../../app/api/pedidos/set-cantidad/route.js");
const rutaCargarLista = await import("../../app/api/pedidos/cargar-lista/route.js");
const fijar = (cantidad) =>
  rutaSetCantidad.POST(pedido("http://ci/api/pedidos/set-cantidad", f.quien, { productoLocalId: delDeposito.productoLocalId, cantidad, unidad: "UNIDAD" })).then(leer);
const cargarLista = (huella, cantidad) =>
  rutaCargarLista.POST(pedido("http://ci/api/pedidos/cargar-lista", f.quien, { renglones: [{ productoLocalId: delDeposito.productoLocalId, cantidad, huella }] })).then(leer);
const pedidoDelProducto = async (posId) =>
  (await prisma.posTransferenciaDetalle.findMany({ where: { posTransferenciaId: posId, productoId: delDeposito.productoLocalId }, select: { sugerido: true } }))
    .reduce((s, l) => s + Number(l.sugerido ?? 0), 0);

// Contraprueba (2026-12-21): sin el bloqueo del par en `set-cantidad`, da rojo.
firme("AUD-58: tres envíos a la vez de la pantalla de Pedidos sobre un par sin pedido dejan UN borrador", async () => {
  await parDeCero();
  const r = await Promise.all([fijar(4), fijar(4), fijar(4)]);
  for (const x of r) assert.equal(x.status, 200, `${x.status} ${x.error ?? ""}`);
  const abiertos = await abiertosDelPar();
  assert.equal(abiertos.length, 1, JSON.stringify(abiertos));
  assert.equal(abiertos[0].estado, "Borrador");
  assert.equal(await pedidoDelProducto(abiertos[0].id), 4);
});

firme("AUD-58: la pantalla de Pedidos reintenta después de perder la respuesta: un borrador, la misma cantidad", async () => {
  await parDeCero();
  const a = await fijar(6);
  const b = await fijar(6); // la respuesta de `a` no llegó: la pantalla manda lo mismo
  assert.equal(a.status, 200, `${a.status} ${a.error ?? ""}`);
  assert.equal(b.status, 200, `${b.status} ${b.error ?? ""}`);
  const abiertos = await abiertosDelPar();
  assert.equal(abiertos.length, 1);
  assert.equal(await pedidoDelProducto(abiertos[0].id), 6);
});

// Contraprueba (2026-12-21): sin el bloqueo del par en `cargar-lista`, da rojo.
firme("AUD-58: dos envíos a la vez del chat con la misma clave dejan UN borrador y suman una vez", async () => {
  await parDeCero();
  const huella = `${marca}-chat-a-la-vez`;
  const r = await Promise.all([cargarLista(huella, 5), cargarLista(huella, 5)]);
  for (const x of r) assert.equal(x.status, 200, `${x.status} ${x.error ?? ""}`);
  const abiertos = await abiertosDelPar();
  assert.equal(abiertos.length, 1, JSON.stringify(abiertos));
  assert.equal(await pedidoDelProducto(abiertos[0].id), 5);
  assert.deepEqual(r.map((x) => x.renglones?.[0]?.repetido === true).sort(), [false, true]);
});

firme("AUD-58: el chat reintenta con la misma clave después de perder la respuesta: el mismo pedido, sin sumar dos veces", async () => {
  await parDeCero();
  const huella = `${marca}-chat-reintento`;
  const a = await cargarLista(huella, 7);
  const b = await cargarLista(huella, 7);
  assert.equal(a.status, 200, `${a.status} ${a.error ?? ""}`);
  assert.equal(b.status, 200, `${b.status} ${b.error ?? ""}`);
  assert.equal(b.renglones?.[0]?.repetido, true);
  assert.equal(b.renglones?.[0]?.posId, a.renglones?.[0]?.posId);
  const abiertos = await abiertosDelPar();
  assert.equal(abiertos.length, 1);
  assert.equal(await pedidoDelProducto(abiertos[0].id), 7);
});

// Dos borradores del mismo par existen de verdad: `pos-transferencias/nueva`
// abre uno por USUARIO (INC-0015), así que dos personas del local —o del
// depósito— tienen cada una el suyo. Se arman con la base, como los arma esa
// ruta, y se los manda por la ruta real.
const borradorDe = async (usuarioId) => {
  const p = await prisma.posTransferencia.create({ data: { ...PAR, usuarioId, estado: "Borrador" } });
  await prisma.posTransferenciaDetalle.create({ data: { posTransferenciaId: p.id, productoId: delDeposito.productoLocalId, sugerido: 3 } });
  return p.id;
};
const solicitar = (posId) => rutaSolicitar.POST(pedido("http://ci/api/pos-transferencias/solicitar", f.quien, { posId })).then(leer);
/** Cuántas sesiones esperan el bloqueo del par (`bloqueoDelPedido.js`). */
const esperandoElPar = (cantidad, tope = 5_000) =>
  esperarEnBloqueo(prisma, ESPACIO_DE_BLOQUEO.PAR_DEL_PEDIDO, [dep.id, f.local.id], cantidad, tope);

// Contraprueba (2026-12-20): sin el chequeo de estado de `solicitar`, da rojo.
firme("S-04: solicitar el mismo pedido dos veces lo deja solicitado una vez", async () => {
  await parDeCero();
  const posId = await borradorDe(f.cuenta.id);
  const a = await solicitar(posId);
  const b = await solicitar(posId);
  assert.equal(a.status, 200, `${a.status} ${a.error ?? ""}`);
  assert.equal(b.status, 400, "el segundo se rechaza: ya no está en borrador");
  assert.deepEqual((await posDelPar()).filter((x) => x.estado === "Solicitado").map((x) => x.id), [posId]);
});

// La carrera se fuerza: otra sesión retiene el bloqueo del par, las dos
// solicitudes quedan esperándolo (lo que se mira en `pg_locks`), y recién ahí
// se suelta. Sin el bloqueo en `solicitar` ninguna espera y pasan las dos.
// Contraprueba (2026-12-21): sin `bloquearParDelPedido` en `solicitar`, da rojo.
firme("AUD-58: dos borradores del mismo par solicitados a la vez dejan UN pedido solicitado y el otro se rechaza con un aviso claro", async () => {
  await parDeCero();
  const ids = [await borradorDe(f.cuenta.id), await borradorDe(cuentaDep.id)];
  const par = await retenerBloqueo(prisma, ESPACIO_DE_BLOQUEO.PAR_DEL_PEDIDO, dep.id, f.local.id);
  let respuestas;
  let esperando;
  try {
    respuestas = Promise.all(ids.map(solicitar));
    esperando = await esperandoElPar(2);
  } finally {
    await par.soltar();
  }
  const r = await respuestas;
  const solicitados = (await posDelPar()).filter((x) => x.estado === "Solicitado");
  console.log(`# AUD-58: ${esperando} esperaron el par; contestaron ${r.map((x) => x.status).join(" / ")}; quedaron ${solicitados.length} solicitados`);
  assert.equal(esperando, 2, "las dos solicitudes esperan el bloqueo del par");
  assert.equal(solicitados.length, 1);
  assert.deepEqual(r.map((x) => x.status).sort(), [200, 409]);
  const rechazo = r.find((x) => x.status === 409);
  assert.match(rechazo.error, new RegExp(`Ya hay un pedido enviado de este local al depósito \\(pedido #${solicitados[0].id}\\)\\. Este no se envió`));
  const otro = ids.find((id) => id !== solicitados[0].id);
  assert.equal((await posDelPar()).find((x) => x.id === otro).estado, "Borrador", "el rechazado queda como estaba");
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
    assert.equal(await terminaOEspera(prisma, venta), "termino", "la venta quedó esperando a la transacción de precios");
  } finally {
    await ficha.soltar();
  }
  assert.equal((await venta).ok, true);

  // Contraprueba: el stock tomado sí la frena.
  const stock = await retenerFilaDeStock(prisma, { localId: f.local.id, productoLocalId: pl });
  let frenada;
  try {
    frenada = vender(f, turnoA, { clientTxnId: txn("s06-contra") });
    const sigue = seguir(frenada);
    assert.equal(await esperarEnFila(prisma, 1, frenada), 1, "con el stock retenido, la venta espera");
    assert.equal(sigue.terminada, false);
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
const canjear = (cliente, puntos = 100) =>
  vender(f, turnoB, { clientTxnId: txn("canje"), cantidad: 1, clienteId: cliente.id, quien: cajeraB, producto: otro, puntosCanje: puntos, descuentoPorPuntos: puntos });
// Lo que suma la venta del canje (10 × $ 1.000 menos nada: la regla del local
// la decide `puntosQueGanaLaVenta`); se lee de la venta, no se supone.
const ganaLaVenta = async (ventaId) =>
  Number((await prisma.venta.findUnique({ where: { id: ventaId }, select: { puntosAcreditables: true } })).puntosAcreditables ?? 0);
// El canje suelto, desde la ficha del cliente: no es una venta, no suma.
const canjearEnLaFicha = (cliente, puntos) =>
  rutaPuntosCliente.POST(
    pedido(`http://ci/api/clientes/${cliente.id}/puntos?localId=${f.local.id}`, f.quien, { puntos }),
    { params: Promise.resolve({ id: String(cliente.id) }) },
  ).then(leer);
// El débito que dejó la anulación de una venta para ese cliente.
const debitoDeLaAnulacion = (ventaId, clienteId) =>
  prisma.clientePuntoMovimiento.findFirst({
    where: { ventaId, clienteId, direccion: "DEBITO", correccionId: { gt: 0 } },
    select: { puntos: true, puntosNoDescontados: true, nota: true },
  });

// La anulación, detenida al escribir su movimiento de puntos: con los clientes
// ya tomados (paso 1c) y antes de confirmar. El disparador solo existe acá.
const conLaAnulacionDetenidaEnLosPuntos = async (fn) => {
  await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION aud6_espera() RETURNS trigger AS $$ BEGIN IF NEW."nota" LIKE 'Anulación de venta%' THEN PERFORM pg_advisory_xact_lock(70701); END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
  await prisma.$executeRawUnsafe(`CREATE TRIGGER aud6_espera BEFORE INSERT ON "ClientePuntoMovimiento" FOR EACH ROW EXECUTE FUNCTION aud6_espera()`);
  try {
    const traba = await retenerLlaveDePrueba(prisma, 70701);
    return await fn(traba);
  } finally {
    await prisma.$executeRawUnsafe(`DROP TRIGGER aud6_espera ON "ClientePuntoMovimiento"`);
  }
};

// ── AUD-60 / AUD-61, corregidos el 2026-12-21 ───────────────────────────────
//
// La regla (Emanuel): el saldo nunca queda negativo y una anulación nunca se
// rechaza por los puntos; lo que no se pudo descontar queda en el débito de la
// anulación (`puntosNoDescontados`). Canje, anulación y corrección toman la
// fila del cliente como ÚLTIMO candado (`lib/pos-ventas/saldoDePuntos.js`).
//
// Contraprueba (2026-12-21): sin el FOR UPDATE de `saldoDePuntosConElClienteTomado`,
// las dos de AUD-60 dan rojo (el canje no espera a la anulación); sin la
// relectura del paso 1c de `revertirVenta`, AUD-61 da rojo (409
// puntos_insuficientes_para_corregir). "Ya canjeados" no es una carrera: lo
// que defiende es el débito de 0 con la falta escrita, y su contraprueba es
// la del plan (`lib/pos-ventas/avisosDeLaAnulacion.test.mjs`, saldo en cero).

firme("AUD-60: canje y anulación a la vez → el canje espera a la anulación, el saldo no queda negativo y la anulación confirma", async () => {
  const { cliente, v } = await ventaConPuntos("s07b");
  let anulacion;
  let canje;
  await conLaAnulacionDetenidaEnLosPuntos(async (traba) => {
    try {
      anulacion = anular(v.ventaId);
      requerir("la anulación tomó al cliente y espera al escribir los puntos", (await esperarEnLlaveDePrueba(prisma, 70701, 1)) === 1);
      canje = canjear(cliente);
      const sigue = seguir(canje);
      assert.equal(await esperarEnFila(prisma, 1, canje), 1, "el canje espera la fila del cliente");
      assert.equal(sigue.terminada, false, "el canje no entra con la anulación a medio escribir");
    } finally {
      await traba.soltar();
    }
  });
  const a = await anulacion;
  const c = await canje;
  const s = await saldo(cliente.id);
  const movs = JSON.stringify(await movimientosDePuntos(cliente.id));
  assert.equal(a.status, 200, `${a.status} ${a.code ?? ""} ${a.error ?? ""}`);
  assert.equal(c.ok, false, `el canje leyó el saldo de después de la anulación: ${c.status} ${movs}`);
  assert.equal(c.status, 409, c.error ?? "");
  assert.equal(s, 0, movs);
  assert.deepEqual(await debitoDeLaAnulacion(v.ventaId, cliente.id), { puntos: 100, puntosNoDescontados: null, nota: `Anulación de venta #${v.numero}` });
});

firme("AUD-60: canje DESPUÉS de la anulación → solo puede canjear lo que quedó", async () => {
  const { cliente, v } = await ventaConPuntos("s07d");
  // Otro ticket (5 × $ 2.000, los mismos 100 puntos): uno igual al primero lo
  // frena, con razón, `frenarVentaDuplicadaReciente`.
  const v2 = await vender(f, turnoA, { clientTxnId: txn("s07d-2"), cantidad: 5, precio: 2000, clienteId: cliente.id });
  requerir("dos ventas, 200 puntos", v2.ok === true && (await saldo(cliente.id)) === 200, `${v2.status}`);
  let anulacion;
  let canje;
  await conLaAnulacionDetenidaEnLosPuntos(async (traba) => {
    try {
      anulacion = anular(v.ventaId);
      requerir("la anulación espera al escribir los puntos", (await esperarEnLlaveDePrueba(prisma, 70701, 1)) === 1);
      // Antes de que la anulación confirme el cliente tiene 200: el canje de
      // 200 pasa la validación de afuera y espera adentro.
      canje = canjear(cliente, 200);
      assert.equal(await esperarEnFila(prisma, 1), 1, "el canje espera la fila del cliente");
    } finally {
      await traba.soltar();
    }
  });
  assert.equal((await anulacion).status, 200);
  const c = await canje;
  assert.equal(c.status, 409, `quedaban 100 y canjeó 200: ${c.status} ${c.error ?? ""}`);
  assert.equal(await saldo(cliente.id), 100);
  const c2 = await canjear(cliente, 100);
  assert.equal(c2.ok, true, `${c2.status} ${c2.error ?? ""}`);
  assert.equal(await saldo(cliente.id), await ganaLaVenta(c2.ventaId), "canjeó todo lo que quedaba; le queda lo que sumó esa venta");
  assert.equal((await canjear(cliente, 100)).status, 400, "no hay más para canjear");
});

firme("AUD-61: anular con un canje que entró en el medio descuenta hasta 0 en vez de rechazarse, y deja escrito cuánto faltó", async () => {
  const { cliente, v } = await ventaConPuntos("s07c");
  // La anulación se detiene al tomar el stock que devuelve (paso 1b): después
  // de leer el saldo y antes de tomar al cliente. El canje no la espera (otra
  // caja, otro producto) y se gasta los 100.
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
  requerir("el canje entró mientras la anulación esperaba", canje.ok === true, `${canje.status} ${canje.error ?? ""}`);
  assert.equal(a.status, 200, `${a.status} ${a.code ?? ""} ${a.error ?? ""}`);
  assert.equal(s, 0, JSON.stringify(await movimientosDePuntos(cliente.id)));
  // Al anular le quedaban solo los que sumó la venta del canje: se descuentan
  // ésos y el resto de los 100 queda escrito como no descontado.
  const g = await ganaLaVenta(canje.ventaId);
  assert.deepEqual(await debitoDeLaAnulacion(v.ventaId, cliente.id), {
    puntos: g,
    puntosNoDescontados: 100 - g,
    nota: `Anulación de venta #${v.numero} — faltaron ${100 - g} puntos por descontar (ya usados)`,
  });
});

firme("ANULACIÓN CON LOS PUNTOS YA CANJEADOS → saldo en 0, la anulación confirma y la diferencia queda registrada", async () => {
  // Todos canjeados, sin carrera: el saldo ya está en 0 al anular. Se canjean
  // desde la ficha del cliente, que no es una venta y no suma puntos.
  const { cliente, v } = await ventaConPuntos("s07e");
  const c = await canjearEnLaFicha(cliente, 100);
  requerir("canjeó los 100 en la ficha", c.ok === true && (await saldo(cliente.id)) === 0, `${c.status} ${c.error ?? ""}`);
  const a = await anular(v.ventaId);
  assert.equal(a.status, 200, `${a.status} ${a.code ?? ""} ${a.error ?? ""}`);
  assert.equal(await saldo(cliente.id), 0, JSON.stringify(await movimientosDePuntos(cliente.id)));
  // El débito se escribe aunque sea de 0: es donde queda que faltaron los 100.
  assert.deepEqual(await debitoDeLaAnulacion(v.ventaId, cliente.id), {
    puntos: 0,
    puntosNoDescontados: 100,
    nota: `Anulación de venta #${v.numero} — faltaron 100 puntos por descontar (ya usados)`,
  });
  // Y la ficha ya no deja canjear nada.
  assert.equal((await canjearEnLaFicha(cliente, 1)).status, 400);
});

firme("ANULACIÓN CON PARTE CANJEADA → descuenta lo que hay, nunca más", async () => {
  const { cliente, v } = await ventaConPuntos("s07f");
  const c = await canjear(cliente, 30);
  requerir("canjeó 30", c.ok === true, `${c.status}`);
  const hay = await saldo(cliente.id);
  const a = await anular(v.ventaId);
  assert.equal(a.status, 200, `${a.status} ${a.code ?? ""}`);
  const d = await debitoDeLaAnulacion(v.ventaId, cliente.id);
  assert.equal(d.puntos, Math.min(100, hay));
  assert.equal(d.puntosNoDescontados ?? 0, 100 - Math.min(100, hay));
  assert.equal(await saldo(cliente.id), hay - Math.min(100, hay));
});

firme("CANJE Y ANULACIÓN LANZADOS JUNTOS, sin detener a ninguno → la anulación confirma y el saldo no baja de 0", async () => {
  const { cliente, v } = await ventaConPuntos("s07g");
  const [a, c] = await Promise.all([anular(v.ventaId), canjear(cliente)]);
  const s = await saldo(cliente.id);
  const movs = JSON.stringify(await movimientosDePuntos(cliente.id));
  assert.equal(a.status, 200, `${a.status} ${a.code ?? ""} ${a.error ?? ""}`);
  assert.ok(s >= 0, `saldo ${s}: ${movs}`);
  const d = await debitoDeLaAnulacion(v.ventaId, cliente.id);
  if (c.ok) {
    // Ganó el canje: la anulación descontó lo que quedaba y anotó el resto.
    const g = await ganaLaVenta(c.ventaId);
    assert.deepEqual([d.puntos, d.puntosNoDescontados, s], [g, 100 - g, 0], movs);
  } else {
    // Ganó la anulación: el canje vio el saldo en 0. Dónde lo vio depende de
    // cuándo confirmó la anulación, y eso lo decide la máquina: antes de la
    // consulta previa de la ruta (400) o entre esa consulta y la de adentro de
    // la transacción, con el cliente tomado (409). Las dos son el mismo rechazo;
    // con la máquina cargada la primera salió en la vuelta 8 de 50
    // (2026-12-21). Lo que no puede pasar es otro rechazo.
    const rechazo = [c.status, c.error];
    assert.ok(
      (rechazo[0] === 400 && rechazo[1] === "Saldo de puntos insuficiente.") ||
        (rechazo[0] === 409 && rechazo[1] === "Saldo de puntos insuficiente durante la transacción"),
      `${c.status} ${c.error ?? ""}`,
    );
    assert.deepEqual([d.puntos, d.puntosNoDescontados, s], [100, null, 0], movs);
  }
});

// ═══ S-08 · El candado de anular la venta N era el del local N ═════════════
//
// `anular` y `corregir` tomaban `pg_advisory_xact_lock(ventaId)` y el POS
// `pg_advisory_xact_lock(localId)`: la MISMA llave cuando el número de venta y
// el del local coincidían. Desde el arreglo cada uno tiene su espacio
// (`lib/bloqueos/claveDeBloqueo.js`). Se retiene el candado de la venta con el
// número del local, por la misma función que usa `anular/route.js`, y la venta
// del local tiene que entrar. La contraprueba va en la misma prueba: con el
// candado DEL LOCAL retenido, la venta sí espera, así que el sondeo distingue.
// Contraprueba (2026-12-21): con VENTA y VENTAS_DEL_LOCAL en el mismo número de
// espacio, da rojo.

firme("AUD-59: anular la venta cuyo número es el del local no frena las ventas de ese local", async () => {
  const ventaId = f.local.id;
  const traba = await retenerBloqueo(prisma, ESPACIO_DE_BLOQUEO.VENTA, ventaId);
  let venta;
  let entro;
  try {
    venta = vender(f, turnoA, { clientTxnId: txn("s08") });
    entro = (await terminaOEspera(prisma, venta)) === "termino";
    console.log(`# AUD-59: con el candado de "anular la venta #${ventaId}" tomado, la venta del local ${f.local.id} ${entro ? "entró" : "quedó esperando"}`);
  } finally {
    await traba.soltar();
  }
  assert.equal((await venta).ok, true);
  assert.equal(entro, true, "la venta esperó al candado de la anulación");

  const local = await retenerBloqueo(prisma, ESPACIO_DE_BLOQUEO.VENTAS_DEL_LOCAL, f.local.id);
  let frenada;
  try {
    frenada = vender(f, turnoA, { clientTxnId: txn("s08-contra") });
    const sigue = seguir(frenada);
    assert.equal(await esperarEnCandadoDelLocal(prisma, f.local.id, 1, frenada), 1, "con el candado del local tomado, la venta espera");
    assert.equal(sigue.terminada, false);
  } finally {
    await local.soltar();
  }
  assert.equal((await frenada).ok, true);
});
