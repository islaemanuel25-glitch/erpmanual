// PRUEBAS DE BASE DE LOS TRES FRENOS DEL RELEVAMIENTO DE REVERSIONES (76987ee).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/frenosDeReversion.mjs
//
// ── QUÉ SE PRUEBA ──────────────────────────────────────────────────────────
//
//   1. Borrar el comprobante de una compra RECIBIDA se rechaza sin borrar nada;
//      el de una recepción preparada sin recibir se borra como siempre.
//   2. Anular una compra pagada desde el POS se rechaza sin tocar el pedido, sus
//      facturas, la cuenta, el pago ni el retiro de caja; una sin pagos se anula
//      como siempre, con sus facturas.
//   3. Confirmar el remito de una venta ANULADA se rechaza sin mover stock ni
//      reescribir la venta; un remito normal —manual o de una venta viva— se
//      confirma como siempre.
//
// Se ejercen los HANDLERS REALES (`pos-ventas/pagar`, `comprobantes/subir`,
// `recibir/[id]`, `comprobantes/borrar/[id]`, `anular/[id]`,
// `guardar-recepcion`, `revisar-producto`, `confirmar-recepcion`) con sesiones
// firmadas como las del login, y se mira la base después. Los fixtures copian
// los de `pagarDesdeElPos.mjs` y `recepcionTransferencias.mjs`.
//
// NO se corre contra producción: `clientePrisma.mjs` en ESCRITURA exige host
// local y NODE_ENV distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";
import { presentacionDeLaFicha } from "../lib/presentacionDeLaFicha.mjs";

const prisma = await crearClientePrisma({ nivel: ESCRITURA });
const jwt = (await import("jsonwebtoken")).default;
const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
const { tmpdir } = await import("node:os");
const { join } = await import("node:path");

const { firmarTokenOperador, OperadorCookie } = await import("../../lib/operador.js");
const { crearProductoVendible } = await import("./fixturePos.mjs");
const rutaPagar = await import("../../app/api/pos-ventas/pagar/route.js");
const rutaSubir = await import("../../app/api/compras-proveedor/comprobantes/subir/route.js");
const rutaRecibir = await import("../../app/api/compras-proveedor/recibir/[id]/route.js");
const rutaBorrar = await import("../../app/api/compras-proveedor/comprobantes/borrar/[id]/route.js");
const rutaAnular = await import("../../app/api/compras-proveedor/anular/[id]/route.js");
const rutaAnularPago = await import("../../app/api/finanzas/pagos-proveedores/[cuentaId]/pagos/[pagoId]/anular/route.js");
const rutaCuentas = await import("../../app/api/finanzas/pagos-proveedores/route.js");
const rutaGuardar = await import("../../app/api/transferencias/guardar-recepcion/route.js");
const rutaRevisar = await import("../../app/api/transferencias/revisar-producto/route.js");
const rutaConfirmar = await import("../../app/api/transferencias/confirmar-recepcion/route.js");
const { MOTIVO_NO_BORRAR } = await import("../../lib/compras-proveedor/comprobante/borrado.js");
const { NOMBRE_CENTINELA } = await import("../../lib/compras-proveedor/comprobante/almacenImagenes.js");
const { VARIABLE_RUTA } = await import("../../lib/compras-proveedor/comprobante/almacenDisco.js");

// ═══════════════════════════════════════════════════════════════════════════
// ARNÉS
// ═══════════════════════════════════════════════════════════════════════════

let pasadas = 0;
const fallas = [];
let seccionActual = "";
const seccion = (t) => { seccionActual = t; console.log(`\n── ${t} ${"─".repeat(Math.max(0, 62 - t.length))}`); };
function ok(t, c, d = "falló") {
  if (c) { pasadas += 1; console.log(`  ✓ ${t}`); }
  else { fallas.push(`[${seccionActual}] ${t} — ${d}`); console.log(`  ✗ ${t} — ${d}`); }
}
const igual = (t, o, e) => ok(t, JSON.stringify(o) === JSON.stringify(e), `esperado ${JSON.stringify(e)}, obtenido ${JSON.stringify(o)}`);

const SECRETO = process.env.AUTH_SECRET;
const leer = async (r) => { const x = await r; return { status: x.status, ...(await x.json().catch(() => ({}))) }; };
const cookieDe = (quien) =>
  [`erpazul_sesion=${quien.sesion}`, quien.operador ? `${OperadorCookie.nombre}=${quien.operador}` : null].filter(Boolean).join("; ");
function pedido(url, quien, { metodo = "POST", cuerpo, form } = {}) {
  const headers = { cookie: cookieDe(quien) };
  if (!form) headers["content-type"] = "application/json";
  const req = new Request(url, {
    method: metodo,
    headers,
    body: metodo === "GET" ? undefined : form ?? JSON.stringify(cuerpo ?? {}),
  });
  Object.defineProperty(req, "nextUrl", { value: new URL(url), configurable: true });
  return req;
}
const BASE = "http://ci/api";
const conId = (id) => ({ params: Promise.resolve({ id: String(id) }) });

const marca = `ci-frenos-${Date.now()}`;
const creado = { grupos: [], locales: [], usuarios: [], roles: [], operadorIds: [], proveedorId: null, almacen: null, ventas: [] };

// ═══════════════════════════════════════════════════════════════════════════
// FIXTURES DE COMPRAS (copiados de pagarDesdeElPos.mjs)
// ═══════════════════════════════════════════════════════════════════════════

async function montarCompras() {
  const PERMISOS_COMPRAS = ["compras.ver", "compras.crear", "compras.recibir"];
  const rolCajero = await prisma.rol.create({ data: { nombre: `${marca}-cajero`, permisos: ["pos.usar"] } });
  const rolCompras = await prisma.rol.create({ data: { nombre: `${marca}-compras`, permisos: PERMISOS_COMPRAS } });
  creado.roles.push(rolCajero.id, rolCompras.id);
  const grupo = await prisma.grupo.create({ data: { nombre: `${marca}-grupo-compras` } });
  creado.grupos.push(grupo.id);
  const deposito = await prisma.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  const local = await prisma.local.create({ data: { nombre: `${marca}-local`, tipo: "local" } });
  creado.locales.push(deposito.id, local.id);
  await prisma.grupoDeposito.create({ data: { grupoId: grupo.id, localId: deposito.id } });
  await prisma.grupoLocal.create({ data: { grupoId: grupo.id, localId: local.id } });

  const usuario = async (nombre, rol, permisos) => {
    const u = await prisma.usuario.create({
      data: { nombre: `${marca}-${nombre}`, email: `${marca}-${nombre}@ci.local`, passwordHash: "x", rolId: rol.id, localId: local.id },
    });
    creado.usuarios.push(u.id);
    return { u, sesion: jwt.sign({ id: u.id, nombre: u.nombre, email: u.email, localId: local.id, permisos }, SECRETO, { expiresIn: "1h" }) };
  };
  const cajero = await usuario("cajero", rolCajero, ["pos.usar"]);
  const compras = await usuario("compras", rolCompras, PERMISOS_COMPRAS);
  // Finanzas: anula el pago y mira la deuda (sección 2c).
  const PERMISOS_FINANZAS = ["finanzas.ver", "finanzas.pagos_proveedores.registrar"];
  const rolFinanzas = await prisma.rol.create({ data: { nombre: `${marca}-finanzas`, permisos: PERMISOS_FINANZAS } });
  creado.roles.push(rolFinanzas.id);
  const finanzas = await usuario("finanzas", rolFinanzas, PERMISOS_FINANZAS);

  const op = await prisma.operadorLocal.create({ data: { nombre: `${marca}-Brenda`, pinHash: "x", localId: local.id } });
  creado.operadorIds.push(op.id);
  const turno = await prisma.turno.create({
    data: { localId: local.id, vendedorId: cajero.u.id, operadorId: op.id, montoInicial: 150000, apertura: new Date() },
  });
  const proveedor = await prisma.proveedor.create({ data: { nombre: `${marca}-Panaderia`, creadoEnLocalId: local.id } });
  creado.proveedorId = proveedor.id;
  const base = await prisma.productoBase.create({
    data: { grupoId: grupo.id, nombre: `${marca}-pan`, precio_costo: 100, precio_venta: 150, unidad_medida: "unidad", modoCompraProveedor: "UNIDAD" },
  });
  const pl = await prisma.productoLocal.create({ data: { localId: local.id, baseId: base.id, precio_costo: 100, precio_venta: 150 } });

  creado.almacen = await mkdtemp(join(tmpdir(), "ci-frenos-comprobantes-"));
  await writeFile(join(creado.almacen, NOMBRE_CENTINELA), "");
  process.env[VARIABLE_RUTA] = creado.almacen;

  const quienCaja = { sesion: cajero.sesion, operador: firmarTokenOperador({ operadorId: op.id, nombre: op.nombre, localId: local.id }) };
  const quienCompras = { sesion: compras.sesion };
  const quienFinanzas = { sesion: finanzas.sesion };
  return { grupo, deposito, local, turno, proveedor, pl, quienCaja, quienCompras, quienFinanzas };
}

let nClave = 0;
const clave = () => `ci-frenos-${Date.now()}-${(nClave += 1)}`;
let nFoto = 0;

async function pagarProveedorDesdeElPos(f, monto) {
  const r = await leer(rutaPagar.POST(pedido(`${BASE}/pos-ventas/pagar`, f.quienCaja, {
    cuerpo: { turnoId: f.turno.id, tipo: "PROVEEDOR", monto, proveedorId: f.proveedor.id, idempotencyKey: clave() },
  })));
  if (!r.ok) throw new Error(`pagar desde el POS: ${r.status} ${r.error}`);
  return r.pedidoProveedorId;
}

async function subirFoto(f, pedidoId) {
  const form = new FormData();
  form.append("proveedorId", String(f.proveedor.id));
  form.append("pedidoId", String(pedidoId));
  nFoto += 1;
  form.append("archivos", new File([Buffer.from([0xff, 0xd8, 0xff, 0xe0, nFoto, 7, (Date.now() + nFoto) % 255])], `remito-${nFoto}.jpg`, { type: "image/jpeg" }));
  const r = await leer(rutaSubir.POST(pedido(`${BASE}/compras-proveedor/comprobantes/subir`, f.quienCompras, { form })));
  if (!r.ok) throw new Error(`subir la foto: ${r.status} ${r.error}`);
  const c = await prisma.comprobanteProveedor.findFirst({ where: { pedidoId }, orderBy: { id: "desc" }, select: { id: true } });
  return c.id;
}

const borrar = (f, comprobanteId) =>
  leer(rutaBorrar.DELETE(pedido(`${BASE}/compras-proveedor/comprobantes/borrar/${comprobanteId}`, f.quienCompras, { metodo: "DELETE" }), conId(comprobanteId)));
const anular = (f, pedidoId) =>
  leer(rutaAnular.POST(pedido(`${BASE}/compras-proveedor/anular/${pedidoId}`, f.quienCompras, { cuerpo: {} }), conId(pedidoId)));

/** Todo lo que anular o borrar podría tocar de una compra, para comparar antes y después. */
async function fotoDeLaCompra(pedidoId) {
  const p = await prisma.pedidoProveedor.findUnique({
    where: { id: pedidoId },
    select: {
      estado: true, fechaAnulado: true,
      cuentaPorPagar: { select: { id: true, total: true, pagos: { select: { id: true, monto: true, cajaMovimientoId: true } } } },
    },
  });
  const comprobantes = await prisma.comprobanteProveedor.findMany({
    where: { pedidoId }, orderBy: { id: "asc" },
    select: { id: true, estado: true, _count: { select: { lineas: true, archivos: true } } },
  });
  const movs = p?.cuentaPorPagar?.pagos.map((x) => x.cajaMovimientoId).filter(Boolean) ?? [];
  const movimientos = await prisma.cajaMovimiento.findMany({ where: { id: { in: movs } }, select: { id: true, tipo: true, monto: true } });
  return JSON.parse(JSON.stringify({ p, comprobantes, movimientos }));
}

async function casosCompras(f) {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("2a · Anular una compra pagada desde el POS: se rechaza sin cambios");
  // ═════════════════════════════════════════════════════════════════════════
  const pagado = await pagarProveedorDesdeElPos(f, "2500");
  await subirFoto(f, pagado);
  const antes = await fotoDeLaCompra(pagado);
  igual("la compra nace ENVIADA con UN pago apuntando a un retiro", [antes.p.estado, antes.p.cuentaPorPagar.pagos.length, antes.movimientos.length], ["ENVIADO", 1, 1]);
  const r = await anular(f, pagado);
  igual("anular contesta 409", [r.status, r.ok], [409, false]);
  ok("y dice que tiene pagos y que se anula primero el pago", /pago registrado/.test(r.error || "") && /Anulá primero el pago/.test(r.error || ""), r.error);
  igual("no cambió nada: pedido, facturas, cuenta, pago y retiro", await fotoDeLaCompra(pagado), antes);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("2b · Anular una sin pagos: igual que hoy, con sus facturas");
  // ═════════════════════════════════════════════════════════════════════════
  const sinPagos = await prisma.pedidoProveedor.create({
    data: { grupoId: f.grupo.id, depositoId: f.deposito.id, creadoEnLocalId: f.local.id, proveedorId: f.proveedor.id, estado: "ENVIADO" },
    select: { id: true },
  });
  await subirFoto(f, sinPagos.id);
  const r2 = await anular(f, sinPagos.id);
  igual("anular contesta ok", [r2.status, r2.ok, r2.comprobantesAnulados], [200, true, 1]);
  const despues2 = await fotoDeLaCompra(sinPagos.id);
  igual("el pedido queda ANULADO con fecha", [despues2.p.estado, Boolean(despues2.p.fechaAnulado)], ["ANULADO", true]);
  igual("y su factura también", despues2.comprobantes.map((c) => c.estado), ["ANULADO"]);
  const r3 = await anular(f, sinPagos.id);
  igual("un ANULADO no se anula de nuevo (la regla de siempre, 400)", r3.status, 400);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("2c · Pagar del POS, anular el pago y anular el pedido: la cuenta queda anulada");
  // ═════════════════════════════════════════════════════════════════════════
  // LA DEUDA FANTASMA DE LA AUDITORÍA SOBRE 10530898: `anular/[id]` pasaba el
  // pedido a Anulado y dejaba su cuenta por pagar vigente. Con el pago ya
  // anulado, esa cuenta volvía a deber el total: una deuda de una compra que
  // no existe, en Pendientes de Finanzas.
  {
    const pedidoId = await pagarProveedorDesdeElPos(f, "1800");
    const cuenta = await prisma.cuentaPorPagarProveedor.findUnique({ where: { pedidoProveedorId: pedidoId }, select: { id: true, pagos: { select: { id: true } } } });
    igual("la compra nace con su cuenta y UN pago", cuenta.pagos.length, 1);
    const pagoId = cuenta.pagos[0].id;
    const rp = await leer(rutaAnularPago.POST(
      pedido(`${BASE}/finanzas/pagos-proveedores/${cuenta.id}/pagos/${pagoId}/anular`, f.quienFinanzas, { cuerpo: { motivo: "se cargó de más" } }),
      { params: Promise.resolve({ cuentaId: String(cuenta.id), pagoId: String(pagoId) }) }
    ));
    igual("Finanzas anula el pago", [rp.status, rp.ok], [200, true]);
    const pendientes = async () => {
      const r = await leer(rutaCuentas.GET(pedido(`${BASE}/finanzas/pagos-proveedores?estado=PENDIENTES`, f.quienFinanzas, { metodo: "GET" })));
      if (!r.ok) throw new Error(`pendientes: ${r.status} ${r.error}`);
      return r.cuentas.filter((c) => c.id === cuenta.id).map((c) => c.saldo);
    };
    igual("con el pago anulado, la cuenta vuelve a deber el total (está en Pendientes)", await pendientes(), [1800]);
    const ra = await anular(f, pedidoId);
    igual("anular el pedido contesta ok y dice que anuló la cuenta", [ra.status, ra.ok, ra.cuentaAnulada], [200, true, cuenta.id]);
    const despues = await prisma.cuentaPorPagarProveedor.findUnique({ where: { id: cuenta.id }, select: { anuladaEn: true, anuladaPorId: true, motivoAnulacion: true } });
    ok("la cuenta queda anulada, con quién y por qué", despues.anuladaEn != null && despues.anuladaPorId != null && /pedido/.test(despues.motivoAnulacion ?? ""), JSON.stringify(despues));
    igual("y la deuda ya no la cuenta: fuera de Pendientes", await pendientes(), []);
    const todas = await leer(rutaCuentas.GET(pedido(`${BASE}/finanzas/pagos-proveedores?estado=TODAS`, f.quienFinanzas, { metodo: "GET" })));
    const vista = todas.cuentas.find((c) => c.id === cuenta.id);
    igual("en Todas sigue a la vista, anulada y con saldo cero", [Boolean(vista?.anulacion), vista?.saldo], [true, 0]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("1a · Borrar el comprobante de una compra RECIBIDA: se rechaza sin borrar");
  // ═════════════════════════════════════════════════════════════════════════
  // La compra pagada de 2a se recibe por la ruta real, como en pagarDesdeElPos §9.
  const det = await prisma.pedidoProveedorDetalle.create({
    data: { pedidoId: pagado, productoLocalId: f.pl.id, cantidad: 10, unidad: "UNIDAD", precioCosto: 250 },
  });
  const rec = await leer(rutaRecibir.POST(pedido(`${BASE}/compras-proveedor/recibir/${pagado}`, f.quienCompras, {
    cuerpo: {
      costosExcluidos: [det.id], recibidos: { [det.id]: 10 },
      pagoAlProveedor: { estado: "PAGADA", totalAPagar: "2500", totalConfirmado: true, pago: { medio: "EFECTIVO", turnoId: f.turno.id } },
    },
  }), conId(pagado)));
  igual("la compra se recibe", [rec.status, rec.ok], [200, true]);
  const recibida = await fotoDeLaCompra(pagado);
  igual("queda RECIBIDA, con su factura viva", [recibida.p.estado, recibida.comprobantes.length], ["RECIBIDO", 1]);
  const comprobanteRecibido = recibida.comprobantes[0].id;
  const b = await borrar(f, comprobanteRecibido);
  igual("borrar contesta 409", [b.status, b.ok], [409, false]);
  igual("con el motivo de compra recibida", b.error, MOTIVO_NO_BORRAR.PEDIDO_RECIBIDO);
  igual("el comprobante sigue, con sus líneas y su foto", await fotoDeLaCompra(pagado), recibida);

  // Y anular la recibida sigue frenando por su estado, como siempre.
  const rRec = await anular(f, pagado);
  igual("anular la RECIBIDA sigue en 400 por estado", rRec.status, 400);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("1b · Borrar uno preparado sin recibir: se borra como hoy");
  // ═════════════════════════════════════════════════════════════════════════
  const preparada = await prisma.pedidoProveedor.create({
    data: { grupoId: f.grupo.id, depositoId: f.deposito.id, creadoEnLocalId: f.local.id, proveedorId: f.proveedor.id, estado: "ENVIADO", nacidoDeFactura: true },
    select: { id: true },
  });
  const comprobantePreparado = await subirFoto(f, preparada.id);
  const b2 = await borrar(f, comprobantePreparado);
  igual("borrar contesta ok", [b2.status, b2.ok, b2.fotos], [200, true, 1]);
  igual("la fila ya no está", await prisma.comprobanteProveedor.count({ where: { id: comprobantePreparado } }), 0);
  igual("ni sus archivos", await prisma.comprobanteArchivo.count({ where: { comprobanteId: comprobantePreparado } }), 0);
  igual("el pedido no se tocó", (await prisma.pedidoProveedor.findUnique({ where: { id: preparada.id }, select: { estado: true } })).estado, "ENVIADO");
  const b3 = await borrar(f, comprobantePreparado);
  igual("otra vez: 404, ya no existe", b3.status, 404);
}

// ═══════════════════════════════════════════════════════════════════════════
// FIXTURES DE TRANSFERENCIAS (copiados de recepcionTransferencias.mjs)
// ═══════════════════════════════════════════════════════════════════════════

async function montarTransferencias() {
  const rol = await prisma.rol.create({ data: { nombre: `${marca}-rol-transf`, permisos: ["*"] } });
  creado.roles.push(rol.id);
  const grupo = await prisma.grupo.create({ data: { nombre: `${marca}-grupo-transf` } });
  creado.grupos.push(grupo.id);
  await prisma.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const origen = await prisma.local.create({ data: { nombre: `${marca}-origen`, es_deposito: true } });
  const destino = await prisma.local.create({ data: { nombre: `${marca}-destino` } });
  creado.locales.push(origen.id, destino.id);
  await prisma.grupoLocal.create({ data: { grupoId: grupo.id, localId: origen.id } });
  await prisma.grupoLocal.create({ data: { grupoId: grupo.id, localId: destino.id } });
  const usuario = await prisma.usuario.create({
    data: { nombre: "CI", email: `${marca}-transf@l`, passwordHash: "x", rolId: rol.id, localId: destino.id },
  });
  creado.usuarios.push(usuario.id);
  const sesion = jwt.sign(
    { id: usuario.id, nombre: "CI", email: usuario.email, localId: destino.id, grupoId: grupo.id, permisos: ["transferencias.recibir", "transferencias.ver"] },
    SECRETO, { expiresIn: "1h" }
  );
  return { grupo, origen, destino, usuario, quien: { sesion } };
}

async function casosTransferencias(f) {
  let n = 0;
  let numeroVenta = 800000 + (Date.now() % 100000);
  const armarProducto = (nombre) =>
    crearProductoVendible(prisma, { grupoId: f.grupo.id, localId: f.origen.id, nombre: `${marca}-${nombre}-${n++}`, stock: 100 });

  /** Un remito ENVIADO; con `venta`, nacido de esa venta (`ventaId`). */
  const armarTransferencia = async (p, cantidad, { ventaId = null } = {}) => {
    const t = await prisma.transferencia.create({
      data: { origenId: f.origen.id, destinoId: f.destino.id, estado: "Enviada", creadaPor: f.usuario.id, ventaId },
    });
    await prisma.transferenciaDetalle.create({
      data: {
        transferenciaId: t.id, productoId: p.productoLocalId, cantidad, unidadEnviada: "UNIDAD",
        ...(await presentacionDeLaFicha(prisma, p.productoLocalId)),
      },
    });
    await prisma.stockLocal.update({
      where: { localId_productoId: { localId: f.origen.id, productoId: p.productoLocalId } },
      data: { cantidad: { decrement: cantidad }, enTransito: { increment: cantidad } },
    });
    return t;
  };
  /** Una venta interna del origen con una línea, como la que origina un remito. */
  const armarVenta = async (p, cantidad, { anulada }) => {
    const total = 1000 * cantidad;
    const v = await prisma.venta.create({
      data: {
        localId: f.origen.id, vendedorId: f.usuario.id, numero: (numeroVenta += 1), subtotal: total, total, formaPago: "efectivo",
        netoRecibido: total,
        anuladaEn: anulada ? new Date() : null, anuladaPorId: anulada ? f.usuario.id : null, motivoAnulacion: anulada ? "prueba de freno" : null,
        // `cantidadStock` es el consumo físico que el POS congela en cada línea;
        // sin él la corrección económica frena (LINEA_SIN_CONSUMO_FISICO).
        detalles: { create: [{ productoBaseId: p.baseId, nombre: "linea", precio: 1000, cantidad, cantidadStock: cantidad, subtotal: total }] },
      },
    });
    creado.ventas.push(v.id);
    return v;
  };
  const stock = async (localId, baseId) => {
    const pl = await prisma.productoLocal.findUnique({ where: { localId_baseId: { localId, baseId } } });
    if (!pl) return { cantidad: 0, enTransito: 0 };
    const s = await prisma.stockLocal.findUnique({ where: { localId_productoId: { localId, productoId: pl.id } } });
    return { cantidad: Number(s?.cantidad || 0), enTransito: Number(s?.enTransito || 0) };
  };
  const ventaComoEsta = async (ventaId) =>
    JSON.parse(JSON.stringify(await prisma.venta.findUnique({
      where: { id: ventaId },
      select: { total: true, version: true, anuladaEn: true, detalles: { select: { id: true, cantidad: true, subtotal: true }, orderBy: { id: "asc" } } },
    })));
  /** Recepción completa por la pantalla: guardar con lo recibido y revisar la línea. */
  const recibirTodo = async (t, recibido, motivoPrincipal = null) => {
    const det = await prisma.transferenciaDetalle.findFirst({ where: { transferenciaId: t.id } });
    const g = await leer(rutaGuardar.POST(pedido(`${BASE}/transferencias/guardar-recepcion`, f.quien, {
      cuerpo: { transferenciaId: t.id, items: [{ id: det.id, recibido, motivoPrincipal }] },
    })));
    const rv = await leer(rutaRevisar.POST(pedido(`${BASE}/transferencias/revisar-producto`, f.quien, {
      cuerpo: { transferenciaId: t.id, detalleId: det.id, recibido, motivoPrincipal },
    })));
    return { g, rv };
  };
  const confirmar = (t) =>
    leer(rutaConfirmar.POST(pedido(`${BASE}/transferencias/confirmar-recepcion`, f.quien, { cuerpo: { transferenciaId: t.id } })));

  // ═════════════════════════════════════════════════════════════════════════
  seccion("3a · Confirmar el remito de una venta ANULADA: se rechaza sin cambios");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const p = await armarProducto("anulada");
    const v = await armarVenta(p, 10, { anulada: true });
    const t = await armarTransferencia(p, 10, { ventaId: v.id });
    // CON FALTANTE A PROPÓSITO: sin diferencia la corrección no reescribe la
    // venta, y la afirmación de abajo seguiría verde sin el freno (medido con
    // la mutación).
    const { g, rv } = await recibirTodo(t, 8, "Faltante");
    igual("la recepción se guarda y se revisa (no escribe la venta)", [g.ok, rv.ok], [true, true]);
    const origenAntes = await stock(f.origen.id, p.baseId);
    const destinoAntes = await stock(f.destino.id, p.baseId);
    const ventaAntes = await ventaComoEsta(v.id);
    const estadoAntes = (await prisma.transferencia.findUnique({ where: { id: t.id }, select: { estado: true } })).estado;
    const c = await confirmar(t);
    igual("confirmar contesta 409 VENTA_ANULADA", [c.status, c.ok, c.codigo], [409, false, "VENTA_ANULADA"]);
    ok("diciendo que el ticket ya está anulado", /ya está anulado/.test(c.error || ""), c.error);
    igual("el stock del origen no se movió", await stock(f.origen.id, p.baseId), origenAntes);
    igual("el del destino tampoco", await stock(f.destino.id, p.baseId), destinoAntes);
    igual("la venta no se reescribió", await ventaComoEsta(v.id), ventaAntes);
    igual("el remito quedó como estaba, no Recibida", (await prisma.transferencia.findUnique({ where: { id: t.id }, select: { estado: true } })).estado, estadoAntes);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("3b · Confirmar uno normal: igual que hoy");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const p = await armarProducto("manual");
    const t = await armarTransferencia(p, 10);
    await recibirTodo(t, 10);
    const c = await confirmar(t);
    igual("un remito manual se confirma", [c.status, c.ok], [200, true]);
    igual("el origen queda en 90 sin tránsito", await stock(f.origen.id, p.baseId), { cantidad: 90, enTransito: 0 });
    igual("el destino suma 10", (await stock(f.destino.id, p.baseId)).cantidad, 10);
    igual("queda Recibida", (await prisma.transferencia.findUnique({ where: { id: t.id }, select: { estado: true } })).estado, "Recibida");
  }
  {
    const p = await armarProducto("venta-viva");
    const v = await armarVenta(p, 10, { anulada: false });
    const t = await armarTransferencia(p, 10, { ventaId: v.id });
    await recibirTodo(t, 10);
    const ventaAntes = await ventaComoEsta(v.id);
    const c = await confirmar(t);
    igual("el remito de una venta viva se confirma", [c.status, c.ok, c.codigo ?? null], [200, true, null]);
    igual("el destino suma 10", (await stock(f.destino.id, p.baseId)).cantidad, 10);
    igual("sin diferencia, la venta queda igual", await ventaComoEsta(v.id), ventaAntes);
  }
}

// ═══════════════════════════════════════════════════════════════════════════

async function desmontar() {
  // Base descartable: se borra lo que se puede. El libro de stock y el de costos
  // no dejan borrar sus movimientos, así que productos y stock quedan.
  const grupos = creado.grupos;
  const pedidos = (await prisma.pedidoProveedor.findMany({ where: { grupoId: { in: grupos } }, select: { id: true } })).map((p) => p.id);
  await prisma.comprobanteProveedor.deleteMany({ where: { grupoId: { in: grupos } } }).catch(() => {});
  await prisma.pagoProveedor.deleteMany({ where: { cuenta: { grupoId: { in: grupos } } } }).catch(() => {});
  await prisma.cuentaPorPagarProveedor.deleteMany({ where: { grupoId: { in: grupos } } }).catch(() => {});
  await prisma.pedidoProveedorDetalle.deleteMany({ where: { pedidoId: { in: pedidos } } }).catch(() => {});
  await prisma.pedidoProveedor.deleteMany({ where: { id: { in: pedidos } } }).catch(() => {});
  if (creado.almacen) await rm(creado.almacen, { recursive: true, force: true });
}

try {
  await casosCompras(await montarCompras());
  await casosTransferencias(await montarTransferencias());
} catch (e) {
  fallas.push(`[excepción] ${e.stack || e.message}`);
  console.error(e);
} finally {
  await desmontar().catch((e) => console.error("desmontar:", e.message));
  await prisma.$disconnect();
}

console.log(`\nAfirmaciones que pasaron: ${pasadas}`);
console.log(`${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const x of fallas) console.log(`  ✗ ${x}`);
  process.exit(1);
}
