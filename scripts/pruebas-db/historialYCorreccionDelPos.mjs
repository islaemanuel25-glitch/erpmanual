// EL HISTORIAL DEL DÍA DICE LO QUE SE COBRÓ, Y UNA VENTA CORREGIDA NO SE QUEDA
// CON UN CLIENTE DE OTRO LOCAL.
//
//   DATABASE_URL=… npm run test:db -- historialYCorreccionDelPos
//
// Hasta el 2026-12-27 `historial-dia` filtraba por la columna `formaPago` —una
// venta mixta no aparecía bajo ninguno de sus medios— y leía menos campos que
// `venta/[id]`: la mixta se reimprimía como "Efectivo" por todo el importe y la
// que tenía recargo mostraba un subtotal y un total distintos sin decir por qué.
// Y corregir una venta aceptaba cualquier cliente: en una fiada, la deuda pasaba
// a la cuenta de un cliente de otro local.
//
// Todo por las rutas reales. El ticket se compara como HTML, el mismo que va a
// la impresora, armado con lo que contesta cada ruta.
//
// Contraprueba (2026-12-27): con `clienteDeLaCorreccion` contestando siempre que
// sí, las pruebas de clientes que no van dan rojo.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const prisma = await crearClientePrisma({ nivel: ESCRITURA });
const { test, before, after, afterEach } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { montarLocalPos, abrirCaja, otroOperador, stockDe, pedido, leer, sesionDe, SECRETO } = await import("./lib/aud2Fixture.mjs");
const jwt = (await import("jsonwebtoken")).default;
const { crearProductoVendible } = await import("./fixturePos.mjs");
const { ticketDeVenta } = await import("../../lib/pos-ventas/ventaParaTicket.js");
const { armarHtmlTicketTermico } = await import("../../lib/pos-ventas/imprimirTicketTermico.js");
const { construirTicket } = await import("../../components/reportes-ventas/AccionesTicket.jsx");
const R = {
  vender: await import("../../app/api/pos-ventas/crear/route.js"),
  historial: await import("../../app/api/pos-ventas/historial-dia/route.js"),
  venta: await import("../../app/api/pos-ventas/venta/[id]/route.js"),
  detalle: await import("../../app/api/reportes-ventas/detalle/[id]/route.js"),
  corregir: await import("../../app/api/pos-ventas/venta/[id]/corregir/route.js"),
  revisar: await import("../../app/api/pos-ventas/venta/[id]/revisar/route.js"),
  simple: await import("../../app/api/pos-ventas/corregir-simple/[id]/route.js"),
  buscar: await import("../../app/api/clientes/buscar/route.js"),
  ofertaCrear: await import("../../app/api/ofertas/crear/route.js"),
  ofertaPublicar: await import("../../app/api/ofertas/[id]/publicar/route.js"),
  recargos: await import("../../app/api/recargos-pago/route.js"),
};

after(() => prisma.$disconnect());
afterEach((t) => { if (!t.passed) process.exitCode = 1; });

const PRECIO = 1000;
const PERMISOS = ["pos.usar", "ventas.ver", "reportes.ver", "ventas.corregir_simple", "ventas.corregir_completa"];
const params = (id) => ({ params: Promise.resolve({ id: String(id) }) });
let n = 0;
const clave = (s) => `hist-${Date.now()}-${s}-${(n += 1)}`;

let f; // el local de las ventas
let vecino; // otro local del MISMO grupo
let ajeno; // un local de OTRO grupo
let turnoId;
let admin; // sin local fijo, parado en `vecino`
let adminEnElLocal; // el mismo, parado en el local de las ventas
let conOferta;
let servicio;
const cli = {};

before(async () => {
  f = await montarLocalPos(prisma, { marca: clave("loc"), stock: 1000, precioVenta: PRECIO, permisos: PERMISOS });
  ajeno = await montarLocalPos(prisma, { marca: clave("ajeno"), permisos: PERMISOS });
  vecino = await prisma.local.create({ data: { nombre: clave("vecino"), tipo: "local" } });
  await prisma.grupoLocal.create({ data: { grupoId: f.grupo.id, localId: vecino.id } });
  await prisma.configuracionGrupo.create({ data: { grupoId: f.grupo.id, comisionDebito: 7, comisionCredito: 10, comisionMercadopago: 5 } });
  await prisma.puntosConfigLocal.create({
    data: { grupoId: f.grupo.id, localId: f.local.id, activo: true, reglasJson: { puntosPorPeso: 0.01 }, redencionJson: { pesoPorPunto: 10 } },
  });
  process.env.CORRECCION_VENTAS_BETA_USER_IDS = String(f.cuenta.id);
  turnoId = await abrirCaja(prisma, f);

  const cuentaAdmin = await prisma.usuario.create({
    data: { nombre: clave("admin"), email: `${clave("admin")}@ci.local`, passwordHash: "x", rolId: f.rol.id },
  });
  const paradoEn = (local) => ({
    sesion: `${sesionDe(cuentaAdmin, null, ["*"])}; erpazul_contexto_activo=${encodeURIComponent(JSON.stringify({ localId: local.id, esDeposito: false }))}`,
  });
  admin = paradoEn(vecino);

  // La oferta y el recargo, cargados por sus rutas.
  adminEnElLocal = paradoEn(f.local);
  conOferta = await crearProductoVendible(prisma, { grupoId: f.grupo.id, localId: f.local.id, nombre: clave("oferta"), precioVenta: PRECIO, precioCosto: 600 });
  const oferta = await leer(await R.ofertaCrear.POST(pedido("http://ci/api/ofertas/crear", adminEnElLocal, {
    nombre: "Oferta de prueba", condicionPago: "SOLO_EFECTIVO",
    inicioEn: new Date(Date.now() - 3_600_000).toISOString(), finEn: new Date(Date.now() + 86_400_000).toISOString(),
    lineas: [{ productoLocalId: conOferta.productoLocalId, precioOferta: 900 }],
  })));
  assert.equal(oferta.ok, true, oferta.error);
  const publicada = await leer(await R.ofertaPublicar.POST(pedido("http://ci/api/ofertas/x/publicar", adminEnElLocal, {}), params(oferta.ofertaId)));
  assert.equal(publicada.ok, true, publicada.error);
  const recargos = await leer(await R.recargos.PUT(pedido("http://ci/api/recargos-pago", adminEnElLocal, { recargos: { EFECTIVO: 0, DEBITO: 5, CREDITO: 0, MERCADOPAGO: 0 } }, "PUT")));
  assert.equal(recargos.ok, true, recargos.error);

  servicio = await crearProductoVendible(prisma, { grupoId: f.grupo.id, localId: f.local.id, nombre: clave("carga"), precioVenta: 1, precioCosto: 0 });
  await prisma.productoBase.update({ where: { id: servicio.baseId }, data: { modalidad: "IMPORTE_VARIABLE", recargoServicioDefaultPct: 10 } });

  const crear = (nombre, data = {}) => prisma.cliente.create({ data: { grupoId: f.grupo.id, localId: f.local.id, nombre: clave(nombre), ...data } });
  cli.propio = await crear("propio", { documento: "30111222", telefono: "3764000000", direccion: "Calle 1" });
  cli.otroDelLocal = await crear("mismo-local");
  cli.deOtroLocal = await crear("vecino", { localId: vecino.id });
  cli.deOtroGrupo = await crear("ajeno", { grupoId: ajeno.grupo.id, localId: ajeno.local.id });
  cli.inactivo = await crear("inactivo", { activo: false });
  cli.esUnLocal = await crear("es-un-local", { localVinculadoId: vecino.id });
});

async function vender({ producto = f.producto, cantidad = 1, precio = PRECIO, pagos, formaPago, clienteId = null, quien = f.quien, turno = turnoId, item = {} }) {
  const v = await leer(await R.vender.POST(pedido("http://ci/api/pos-ventas/crear", quien, {
    clientTxnId: clave("v"), localId: f.local.id, turnoId: turno, clienteId, formaPago, pagos,
    items: [{ productoBaseId: producto.baseId, nombre: "Producto", precio, cantidad, precioCosto: 600, esServicio: false, importeBaseServicio: null, subtotalFijado: null, ...item }],
  })));
  assert.equal(v.ok, true, `${v.status} ${v.error ?? ""}`);
  return v.ventaId;
}
// Cada una con otra cantidad: dos ventas iguales seguidas las frena la caja.
let unidades = 10;
const fiada = (clienteId) => vender({ cantidad: (unidades += 1), formaPago: "FIADO", pagos: [], clienteId });
const enEfectivo = (clienteId) => vender({ cantidad: (unidades += 1), formaPago: "EFECTIVO", pagos: [{ medio: "EFECTIVO", monto: unidades * PRECIO }], clienteId });

async function historial(quien = f.quien, filtro = "") {
  const r = await leer(await R.historial.GET(pedido(`http://ci/api/pos-ventas/historial-dia${filtro}`, quien, null, "GET")));
  assert.equal(r.ok, true, `${r.status} ${r.error ?? ""}`);
  return r.items;
}
const cuantas = async (id, filtro) => (await historial(f.quien, filtro)).filter((v) => v.id === id).length;

// ── EL HISTORIAL ───────────────────────────────────────────────────────────

test("una venta con efectivo y Mercado Pago aparece con los dos filtros, no con Débito, y una sola vez sin filtro", async () => {
  const id = await vender({ cantidad: 3, formaPago: "mixto", pagos: [{ medio: "EFECTIVO", monto: 1200 }, { medio: "MERCADOPAGO", monto: 1800 }] });
  const dos = await historial();
  assert.equal(dos.filter((v) => v.id === id).length, 1, "sin filtro");
  assert.deepEqual(
    [await cuantas(id, "?formaPago=TODAS"), await cuantas(id, "?formaPago=efectivo"), await cuantas(id, "?formaPago=mercadopago"), await cuantas(id, "?formaPago=debito"), await cuantas(id, "?formaPago=fiado")],
    [1, 1, 1, 0, 0],
  );
});

test("Fiado trae las fiadas y nada más", async () => {
  const f1 = await fiada(cli.propio.id);
  const e1 = await enEfectivo(null);
  assert.deepEqual([await cuantas(f1, "?formaPago=fiado"), await cuantas(e1, "?formaPago=fiado"), await cuantas(f1, "?formaPago=efectivo")], [1, 0, 0]);
});

const VENTAS = {
  mixta: [
    () => vender({ cantidad: 5, formaPago: "mixto", pagos: [{ medio: "EFECTIVO", monto: 1200 }, { medio: "MERCADOPAGO", monto: 3800 }] }),
    /Pagos:[\s\S]*Efectivo:<\/span><span>\$1\.200,00[\s\S]*Mercado ?Pago:<\/span><span>\$3\.800,00/i,
  ],
  "con recargo": [
    () => vender({ cantidad: 2, formaPago: "debito", pagos: [{ medio: "DEBITO", monto: 2100 }] }),
    /Recargo D[ée]bito 5 %:<\/span><span>\+\$100,00/,
  ],
  "fiada con cliente": [() => fiada(cli.propio.id), /30111222[\s\S]*3764000000[\s\S]*Calle 1/],
  "con oferta": [
    () => vender({ producto: conOferta, cantidad: 2, formaPago: "efectivo", pagos: [{ medio: "EFECTIVO", monto: 1800 }] }),
    /Ahorro por ofertas:<\/span><span>-\$200,00/,
  ],
  "con servicio": [
    () => vender({ producto: servicio, precio: 1100, formaPago: "efectivo", pagos: [{ medio: "EFECTIVO", monto: 1100 }], item: { esServicio: true, importeBaseServicio: 1000 } }),
    /Carga solicitada:<\/span><span>\$1\.000,00[\s\S]*Recargo 10%:<\/span><span>\$100,00/,
  ],
};

for (const [nombre, [crear, loQueDice]] of Object.entries(VENTAS)) {
  test(`venta ${nombre}: historial y venta/[id] dicen lo mismo, y el ticket es igual al de Reportes`, async () => {
    const id = await crear();
    const item = (await historial()).find((v) => v.id === id);
    const una = await leer(await R.venta.GET(pedido(`http://ci/api/pos-ventas/venta/${id}`, f.quien, null, "GET"), params(id)));
    assert.equal(una.ok, true, una.error);

    // Lo que el historial suma: el turno, el operador y el email del vendedor.
    const { turnoId: t, turno, operador, vendedor: { email, ...vendedor }, ...comercial } = item;
    assert.deepEqual([t, turno.id, email], [turnoId, turnoId, f.cuenta.email]);
    assert.deepEqual(operador, { id: f.op.id, nombre: f.op.nombre });
    assert.deepEqual({ ...comercial, vendedor }, una.venta);

    const reporte = await leer(await R.detalle.GET(pedido(`http://ci/api/reportes-ventas/detalle/${id}`, f.quien, null, "GET"), params(id)));
    assert.equal(reporte.ok, true, reporte.error);
    const delHistorial = armarHtmlTicketTermico(ticketDeVenta(item), 58, { copia: true });
    assert.equal(delHistorial, armarHtmlTicketTermico(construirTicket(reporte.venta), 58, { copia: true }));
    assert.match(delHistorial, loQueDice);
  });
}

test("un cajero sin permiso de ver todo ve solo lo suyo, también filtrando por medio; el administrador ve las dos", async () => {
  const otro = await otroOperador(prisma, f, "segundo");
  const turnoOtro = await abrirCaja(prisma, f, otro);
  const mia = await enEfectivo(null);
  const suya = await vender({ formaPago: "efectivo", pagos: [{ medio: "EFECTIVO", monto: PRECIO }], quien: otro, turno: turnoOtro });
  for (const filtro of ["", "?formaPago=efectivo"]) {
    const ids = async (quien) => (await historial(quien, filtro)).map((v) => v.id).filter((id) => id === mia || id === suya);
    assert.deepEqual(await ids(f.quien), [mia], `el primero, filtro "${filtro}"`);
    assert.deepEqual(await ids(otro), [suya], `el segundo, filtro "${filtro}"`);
  }
  assert.equal((await historial(adminEnElLocal)).filter((v) => v.id === mia || v.id === suya).length, 2);
});

// ── LOS CAJEROS DEL SELECTOR ───────────────────────────────────────────────

test("dos operadores en la misma cuenta y una venta sin operador: cada opción trae solo lo suyo, y nadie ve lo ajeno pidiéndolo", async () => {
  const g = await montarLocalPos(prisma, { marca: clave("cajeros"), stock: 1000, precioVenta: PRECIO, permisos: PERMISOS });
  const segundo = await otroOperador(prisma, g, "segundo");
  const segundoId = (await prisma.operadorLocal.findFirst({ where: { nombre: `${g.local.nombre}-segundo` } })).id;
  // La misma cuenta, como dueño del local y sin PIN: vende sin operador.
  const conSesion = (permisos, extra = {}) => ({
    sesion: jwt.sign({ id: g.cuenta.id, nombre: g.cuenta.nombre, email: g.cuenta.email, localId: g.local.id, permisos, ...extra }, SECRETO(), { expiresIn: "1h" }),
  });
  const dueno = conSesion(PERMISOS, { esDuenoLocal: true });
  const veTodo = conSesion([...PERMISOS, "turnos.ver_todos"]);

  const ventaDe = async (quien) => {
    const turno = await abrirCaja(prisma, g, quien);
    const v = await leer(await R.vender.POST(pedido("http://ci/api/pos-ventas/crear", quien, {
      clientTxnId: clave("v"), localId: g.local.id, turnoId: turno, clienteId: null, formaPago: "EFECTIVO", pagos: [{ medio: "EFECTIVO", monto: PRECIO }],
      items: [{ productoBaseId: g.producto.baseId, nombre: "Producto", precio: PRECIO, cantidad: 1, precioCosto: 600, esServicio: false, importeBaseServicio: null, subtotalFijado: null }],
    })));
    assert.equal(v.ok, true, `${v.status} ${v.error ?? ""}`);
    return v.ventaId;
  };
  const delPrimero = await ventaDe(g.quien);
  const delSegundo = await ventaDe(segundo);
  const deLaCuenta = await ventaDe(dueno);
  const enBase = await prisma.venta.findMany({ where: { localId: g.local.id }, orderBy: { id: "asc" }, select: { vendedorId: true, operadorId: true } });
  assert.deepEqual(enBase, [g.op.id, segundoId, null].map((operadorId) => ({ vendedorId: g.cuenta.id, operadorId })));

  const ids = async (quien, filtro) => (await historial(quien, filtro)).map((v) => v.id).sort((a, b) => a - b);
  assert.deepEqual(await ids(veTodo, ""), [delPrimero, delSegundo, deLaCuenta]);
  assert.deepEqual(await ids(veTodo, `?operadorId=${g.op.id}`), [delPrimero]);
  assert.deepEqual(await ids(veTodo, `?operadorId=${segundoId}`), [delSegundo]);
  assert.deepEqual(await ids(veTodo, `?vendedorId=${g.cuenta.id}`), [deLaCuenta]);
  assert.deepEqual(await ids(veTodo, `?operadorId=${segundoId}&formaPago=mercadopago`), []);

  // Sin permiso de ver todo, los dos filtros se ignoran.
  for (const filtro of ["", `?operadorId=${segundoId}`, `?vendedorId=${g.cuenta.id}`, "?operadorId=x"]) {
    assert.deepEqual(await ids(g.quien, filtro), [delPrimero], `filtro "${filtro}"`);
  }
  const malo = await leer(await R.historial.GET(pedido("http://ci/api/pos-ventas/historial-dia?operadorId=x", veTodo, null, "GET")));
  assert.equal(malo.status, 400);
});

// ── EL CLIENTE DE UNA VENTA QUE SE CORRIGE ─────────────────────────────────

const versionDe = async (id) => (await prisma.venta.findUnique({ where: { id }, select: { version: true } })).version;
const llamar = async (ruta, id, cuerpo) => leer(await R[ruta].POST(pedido(`http://ci/api/${ruta}/${id}`, f.quien, cuerpo), params(id)));
const cantidadDe = async (id) => Number((await prisma.ventaDetalle.findFirst({ where: { ventaId: id } })).cantidad);
const cuerpoDe = async (id, clienteId, { fiado, cantidad: otra }) => {
  const cantidad = otra ?? (await cantidadDe(id));
  return {
    motivo: "cliente mal cargado", idempotencyKey: clave("corr"), version: await versionDe(id),
    cliente: clienteId == null ? null : { id: clienteId },
    lineas: [{ productoBaseId: f.producto.baseId, cantidad, precio: PRECIO }],
    pagos: [{ medio: fiado ? "FIADO" : "EFECTIVO", monto: cantidad * PRECIO }],
  };
};
/** Todo lo que una corrección puede mover. */
const foto = async (id) => JSON.parse(JSON.stringify({
  venta: await prisma.venta.findUnique({ where: { id }, include: { detalles: { orderBy: { id: "asc" } }, pagos: { orderBy: { id: "asc" } } } }),
  correcciones: await prisma.ventaCorreccion.count({ where: { ventaId: id } }),
  cuentas: await prisma.movimientoCuenta.findMany({ orderBy: { id: "asc" } }),
  puntos: await prisma.clientePuntoMovimiento.findMany({ orderBy: { id: "asc" } }),
  stock: await stockDe(prisma, f.local.id, f.producto.productoLocalId),
}));
const deuda = async (clienteId) =>
  (await prisma.movimientoCuenta.findMany({ where: { clienteId } })).reduce((s, m) => s + (m.direccion === "DEBITO" ? 1 : -1) * Number(m.monto), 0);

const NO_VAN = {
  "de otro local": () => cli.deOtroLocal.id,
  "de otro grupo": () => cli.deOtroGrupo.id,
  inactivo: () => cli.inactivo.id,
  inexistente: () => 99_999_999,
  "que representa a un local propio": () => cli.esUnLocal.id,
};

for (const [nombre, idDe] of Object.entries(NO_VAN)) {
  test(`un cliente ${nombre}: revisar avisa y no deja confirmar, y las dos correcciones se rechazan sin mover nada`, async () => {
    for (const fiado of [true, false]) {
      const id = fiado ? await fiada(cli.propio.id) : await enEfectivo(cli.propio.id);
      const antes = await foto(id);

      const rev = await llamar("revisar", id, await cuerpoDe(id, idDe(), { fiado }));
      const aviso = rev.advertencias?.find((a) => a.tipo === "cliente_invalido");
      assert.deepEqual([rev.status, rev.puedeConfirmar, !!aviso], [200, false, true], JSON.stringify(rev));

      const c = await llamar("corregir", id, await cuerpoDe(id, idDe(), { fiado }));
      assert.deepEqual([c.status, c.code, c.error], [400, "cliente_invalido", aviso.detalle], JSON.stringify(c));
      assert.match(c.error, /local/);

      // La simple no cambia el cliente de una fiada (ya lo rechazaba antes).
      const s = await llamar("simple", id, { motivo: "cliente mal cargado", version: await versionDe(id), clienteId: idDe() });
      if (fiado) assert.deepEqual([s.status, s.code], [409, "requiere_correccion_completa"], JSON.stringify(s));
      else assert.deepEqual([s.status, s.code, s.error], [400, "cliente_invalido", aviso.detalle], JSON.stringify(s));

      assert.deepEqual(await foto(id), antes, "se movió algo");
    }
  });
}

test("un cliente del mismo local entra: en la fiada la deuda pasa a su cuenta, y la simple lo cambia", async () => {
  const destino = await prisma.cliente.create({ data: { grupoId: f.grupo.id, localId: f.local.id, nombre: clave("destino") } });
  const id = await fiada(cli.propio.id);
  const deudaAntes = await deuda(cli.propio.id);
  const importe = (await cantidadDe(id)) * PRECIO;
  const rev = await llamar("revisar", id, await cuerpoDe(id, destino.id, { fiado: true }));
  assert.deepEqual([rev.status, rev.puedeConfirmar], [200, true], JSON.stringify(rev));
  const c = await llamar("corregir", id, await cuerpoDe(id, destino.id, { fiado: true }));
  assert.equal(c.status, 200, JSON.stringify(c));
  assert.deepEqual([await deuda(cli.propio.id), await deuda(destino.id)], [deudaAntes - importe, importe]);

  const e = await enEfectivo(cli.propio.id);
  const s = await llamar("simple", e, { motivo: "era otro", version: await versionDe(e), clienteId: cli.otroDelLocal.id });
  assert.equal(s.status, 200, JSON.stringify(s));
  assert.equal((await prisma.venta.findUnique({ where: { id: e } })).clienteId, cli.otroDelLocal.id);
});

test("sin cambiar el cliente se corrige aunque hoy esté inactivo, y quitarlo sigue permitido", async () => {
  const viejo = await prisma.cliente.create({ data: { grupoId: f.grupo.id, localId: f.local.id, nombre: clave("viejo") } });
  const id = await fiada(viejo.id);
  const e = await enEfectivo(viejo.id);
  await prisma.cliente.update({ where: { id: viejo.id }, data: { activo: false } });

  const rev = await llamar("revisar", id, await cuerpoDe(id, viejo.id, { fiado: true, cantidad: 4 }));
  assert.deepEqual([rev.status, rev.puedeConfirmar], [200, true], JSON.stringify(rev));
  const c = await llamar("corregir", id, await cuerpoDe(id, viejo.id, { fiado: true, cantidad: 4 }));
  assert.equal(c.status, 200, JSON.stringify(c));
  assert.equal(await deuda(viejo.id), 4 * PRECIO);

  const nota = await llamar("simple", e, { motivo: "nota", version: await versionDe(e), clienteId: viejo.id, observaciones: "la retira la hija" });
  assert.equal(nota.status, 200, JSON.stringify(nota));
  const sinCliente = await llamar("simple", e, { motivo: "no era de nadie", version: await versionDe(e), clienteId: null });
  assert.equal(sinCliente.status, 200, JSON.stringify(sinCliente));
  assert.equal((await prisma.venta.findUnique({ where: { id: e } })).clienteId, null);
});

// ── BUSCAR EL CLIENTE CON EL LOCAL DE LA VENTA ─────────────────────────────

const buscar = async (quien, localId) => {
  const r = await leer(await R.buscar.GET(pedido(`http://ci/api/clientes/buscar?q=hist-${localId ? `&localId=${localId}` : ""}`, quien, null, "GET")));
  return { status: r.status, locales: [...new Set((r.items ?? []).map((c) => c.localId))], cantidad: r.items?.length ?? 0 };
};

test("el administrador parado en otro local busca con el local de la venta y ve los clientes de ese local", async () => {
  const r = await buscar(admin, f.local.id);
  assert.deepEqual([r.status, r.locales], [200, [f.local.id]], JSON.stringify(r));
  assert.ok(r.cantidad > 1);
  assert.deepEqual((await buscar(admin, vecino.id)).locales, [vecino.id]);
});

test("un usuario común busca en su local; pedir otro, 403; y un local de otro grupo se rechaza hasta para el administrador", async () => {
  assert.deepEqual((await buscar(f.quien, f.local.id)).locales, [f.local.id]);
  assert.deepEqual(await buscar(f.quien, null), await buscar(f.quien, f.local.id), "sin local, lo mismo que siempre");
  assert.deepEqual(await buscar(f.quien, vecino.id), { status: 403, locales: [], cantidad: 0 });
  assert.deepEqual(await buscar(admin, ajeno.local.id), { status: 403, locales: [], cantidad: 0 });
});
