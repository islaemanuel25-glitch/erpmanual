// ANULAR UNA RECEPCIÓN DE MERCADERÍA YA CONFIRMADA, CONTRA POSTGRES
// (2026-12-07, última tanda del relevamiento de reversiones).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/anularRecepcion.mjs
//
// ── QUÉ SE PRUEBA ──────────────────────────────────────────────────────────
//
// `anular_recepcion` (`lib/mcp/herramientasAnulacion.js`), corrida por
// `ejecutarHerramienta` como el servidor MCP, sobre la ruta
// `recepcion/anular/[id]` y `lib/compras-proveedor/anularRecepcionServer.js`.
// Cada recepción se CONFIRMA por el handler real de `recibir/[id]`, como la
// pantalla, así lo que se anula es lo que el cierre escribe de verdad (el libro
// de stock, el de costos, la cuenta por pagar, la Bitácora):
//
//   A · confirmar → anular: stock, costos de la ficha y de cada ubicación —la
//       que heredaba de la ficha vuelve a heredar— y deuda vuelven a lo de
//       antes; la factura y la cuenta quedan anuladas, el pedido ANULADO;
//       previsualizar no escribe; reenviar el confirmacionId no aplica; sin el
//       permiso de revisar no se anula; la cuenta anulada no acepta pagos.
//   B · con un pago vigente → rechazo, sin confirmacionId y sin cambios.
//   C · un cambio de costo POSTERIOR en un producto → ese se saltea e informa,
//       el otro vuelve.
//   D · mercadería ya vendida → el stock queda negativo, se avisa, se anula.
//   E · un renglón dividido de la factura → la división se deshace.
//   F · revertir_prueba_erp revierte una recepción confirmada en una prueba.
//   G · el estado cambió, la confirmación venció → no aplica.
//   G2 · el plan cambió entre la vista previa y el POST → la ruta, con el
//       pedido bloqueado, compara la huella aprobada y no anula.
//   H · un local no anula la recepción de otra ubicación.
//
// La siembra va directo, como en `mcpDeshacer.mjs`; cada OPERACIÓN va por su
// ruta o su herramienta. NO se corre contra producción: `clientePrisma.mjs` en
// ESCRITURA exige host local y NODE_ENV distinto de production.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-anular-recepcion-0123456789abcdef";
const jwt = (await import("jsonwebtoken")).default;
const { NextRequest } = await import("next/server");

const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { ejecutarHerramienta, herramientasDeLaConexion } = await import("../../lib/mcp/servidorMcp.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario, ORIGEN_MCP } = await import("../../lib/mcp/rutaDelErp.js");
const { MOTIVO_CONFIRMACION } = await import("../../lib/mcp/confirmaciones.js");
const { DECISION } = await import("../../lib/mcp/reversionDePrueba.js");
const { firmarTokenOperador, OperadorCookie } = await import("../../lib/operador.js");
const { itemCrearPayload } = await import("../../lib/pos-ventas/payloadVenta.js");
const { abrirTurnoDePrueba, crearOperadorDeCaja } = await import("./fixturePos.mjs");
const { totalDeLasFacturasDelCierre } = await import("../../lib/compras-proveedor/pagoDelCierre.js");
const { DECISION_DE_PRECIO } = await import("../../lib/compras-proveedor/decisionDePrecio.js");
const { PERMISO_REGISTRAR_PAGOS, ERROR_CUENTA_ANULADA } = await import("../../lib/finanzas/pagosProveedores.js");
const { registrarPagoProveedor } = await import("../../lib/finanzas/pagosProveedoresServer.js");
const { MOTIVO_NO_ANULAR_RECEPCION, TEXTO_NO_ANULAR_RECEPCION, ESTADO_PEDIDO_RECEPCION_ANULADA } = await import("../../lib/compras-proveedor/anularRecepcion.js");
const { MOTIVO_SALTEO } = await import("../../lib/precios/historialDePrecios.js");
const { ERROR_RECEPCION_DE_OTRA_UBICACION, CODIGO_PLAN_CAMBIO, ERROR_PLAN_CAMBIO } = await import("../../lib/compras-proveedor/anularRecepcionServer.js");
const { ORIGEN_STOCK } = await import("../../lib/stock/libro/origenesDeStock.js");
const R = {
  recibir: await import("../../app/api/compras-proveedor/recibir/[id]/route.js"),
  conciliacion: await import("../../app/api/compras-proveedor/conciliacion/[pedidoId]/route.js"),
  aceptar: await import("../../app/api/compras-proveedor/comprobantes/aceptar-precio/route.js"),
  vender: await import("../../app/api/pos-ventas/crear/route.js"),
  anularRecepcion: await import("../../app/api/compras-proveedor/recepcion/anular/[id]/route.js"),
  obtener: await import("../../app/api/compras-proveedor/obtener/route.js"),
};
// La pantalla (sección I): las piezas de verdad, dibujando respuestas de verdad.
const React = (await import("react")).default;
const { renderToStaticMarkup } = await import("react-dom/server");
const { VistaHojaDeAnular, leerVistaPrevia, confirmarAnulacion } = await import("../../components/finanzas/pagos/HojaDeAnular.jsx");
const { default: PedidoRecibido } = await import("../../components/compras-proveedor/PedidoRecibido.jsx");

// ═══════════════════════════════════════════════════════════════════════════
// ARNÉS
// ═══════════════════════════════════════════════════════════════════════════

let pasadas = 0;
const fallas = [];
let seccionActual = "";
const seccion = (t) => { seccionActual = t; console.log(`\n── ${t} ${"─".repeat(Math.max(0, 62 - t.length))}`); };
function ok(t, cond, d = "falló") {
  if (cond) { pasadas += 1; console.log(`  ✓ ${t}`); }
  else { fallas.push(`[${seccionActual}] ${t} — ${d}`); console.log(`  ✗ ${t} — ${d}`); }
}
const json = (x) => JSON.stringify(x);
const igual = (t, o, e) => ok(t, json(o) === json(e), `esperado ${json(e)}, obtenido ${json(o)}`);
function requerir(t, cond, d = "") {
  ok(t, cond, d);
  if (!cond) throw new Error(`requisito: ${t} — ${d}`);
}

const ORIGEN = "http://ci";
const CONEXION = 8101;
const HERRAMIENTA = Object.fromEntries(herramientasDeLaConexion({ puedeEscribir: true }).map((h) => [h.nombre, h]));

async function herramienta(nombre, usuario, args) {
  const u = await leerUsuario(c, usuario.id);
  // Como un cliente desde el 2026-12-07 (`lib/mcp/dosPasos.js`): una de dos
  // pasos sin confirmacionId se previsualiza con su previsualizar_<nombre>.
  const publicada = !args?.confirmacionId && HERRAMIENTA[`previsualizar_${nombre}`] ? `previsualizar_${nombre}` : nombre;
  const r = await ejecutarHerramienta(HERRAMIENTA[publicada], args, { usuario: u, clienteId: CONEXION, origen: ORIGEN, db: c });
  const texto = r.content?.[0]?.text ?? "";
  let datos = null;
  try { datos = JSON.parse(texto); } catch { datos = null; }
  return { error: r.isError === true, texto, datos };
}

/** Una ruta como la llama la pantalla, con la Bitácora volcada a mano (en un script no hay `after()`). */
async function comoPantalla(usuario, handler, metodo, ruta, { cuerpo, params, contexto, cookie } = {}) {
  const u = await leerUsuario(c, usuario.id);
  const headers = { cookie: cookie ?? cookiesDelUsuario(u, contexto) };
  if (cuerpo !== undefined) headers["content-type"] = "application/json";
  const req = new NextRequest(new URL(ruta, ORIGEN), { method: metodo, headers, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
  let res;
  await conAuditoriaPropia(async () => {
    res = await handler[metodo](req, params ? { params: Promise.resolve(params) } : undefined);
    await flushAuditoria(c, getStore());
  });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}

/** Vence la última confirmación de una herramienta, como si hubieran pasado los 10 minutos. */
async function vencerUltima(nombre, usuario) {
  const u = await c.mcpConfirmacion.findFirst({ where: { herramienta: nombre, usuarioId: usuario.id }, orderBy: { id: "desc" } });
  await c.mcpConfirmacion.update({ where: { id: u.id }, data: { venceEn: new Date(Date.now() - 60_000) } });
}

const marca = `ci-anular-rec-${Date.now()}`;
const n = (x) => (x === null || x === undefined ? null : Number(x));

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  const localA = await c.local.create({ data: { nombre: `${marca}-localA`, tipo: "local" } });
  const localB = await c.local.create({ data: { nombre: `${marca}-localB`, tipo: "local" } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  for (const l of [localA, localB]) await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: l.id } });
  for (const l of [dep, localA, localB]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false } });

  const rolTodo = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const rolSinRevisar = await c.rol.create({
    data: { nombre: `${marca}-recibe`, permisos: ["compras.ver", "compras.crear", "compras.recibir", PERMISO_REGISTRAR_PAGOS, "productos.ver"] },
  });
  const usuario = (nombre, rolId, localId) =>
    c.usuario.create({ data: { nombre: `${marca}-${nombre}`, email: `${marca}-${nombre}@ci.local`, passwordHash: "x", rolId, localId, activo: true } });
  const uDep = await usuario("deposito", rolTodo.id, dep.id);
  const uA = await usuario("local-a", rolTodo.id, localA.id);
  const uSinRevisar = await usuario("sin-revisar", rolSinRevisar.id, dep.id);
  const enDep = { localId: dep.id, esDeposito: true };
  const enA = { localId: localA.id, esDeposito: false };
  const proveedor = await c.proveedor.create({ data: { nombre: `${marca}-Distribuidora`, creadoEnLocalId: dep.id } });

  let nCodigo = 0;
  /**
   * Un producto del proveedor con margen 100 % en la ficha: en el depósito y en
   * el local A con costo propio y stock; en el local B SIN costo ni precio
   * propios (hereda de la ficha), que es la herencia que la anulación tiene
   * que devolver.
   */
  async function producto(nombre) {
    nCodigo += 1;
    const base = await c.productoBase.create({
      data: {
        grupoId: grupo.id, creadoEnLocalId: dep.id, proveedor_id: proveedor.id, nombre: `${nombre} ${marca}`,
        codigo_barra: `78${Date.now()}`.slice(0, 10) + String(nCodigo).padStart(3, "0"),
        unidad_medida: "unidad", modoCompraProveedor: "BULTO", precio_costo: 1000, precio_venta: 2000, margen: 100, redondeo_100: false, activo: true,
      },
    });
    const pl = {};
    for (const l of [dep, localA]) {
      const p = await c.productoLocal.create({ data: { localId: l.id, baseId: base.id, activo: true, precio_costo: 1000, precio_venta: 2000 } });
      await c.stockLocal.create({ data: { localId: l.id, productoId: p.id, cantidad: 10 } });
      pl[l.id] = p.id;
    }
    pl[localB.id] = (await c.productoLocal.create({ data: { localId: localB.id, baseId: base.id, activo: true, precio_costo: null, precio_venta: null } })).id;
    return { baseId: base.id, codigo: base.codigo_barra, pl };
  }

  /** Un pedido ENVIADO a la ubicación dada, una línea por producto. */
  async function pedido(lineas, { ubicacion = dep } = {}) {
    const p = await c.pedidoProveedor.create({
      data: {
        grupoId: grupo.id, depositoId: dep.id, creadoEnLocalId: ubicacion.id, proveedorId: proveedor.id, estado: "ENVIADO",
        detalles: { create: lineas.map((l) => ({ productoLocalId: l.p.pl[dep.id], cantidad: l.cantidad, unidad: "UNIDAD", precioCosto: l.costo })) },
      },
      include: { detalles: { select: { id: true, cantidad: true }, orderBy: { id: "asc" } } },
    });
    return { id: p.id, ubicacion, detalles: p.detalles, productos: lineas.map((l) => l.p) };
  }

  /** La conciliación real, como la recibe la pantalla. */
  async function grupos(P, quien = uDep) {
    const r = await comoPantalla(quien, R.conciliacion, "GET", `/api/compras-proveedor/conciliacion/${P.id}`, {
      params: { pedidoId: String(P.id) }, contexto: P.ubicacion.id === dep.id ? enDep : enA,
    });
    if (r.status !== 200) throw new Error(`la conciliación contestó ${r.status}: ${r.error}`);
    return r.grupos || [];
  }

  /**
   * Confirma la recepción por el handler real, como `HojaCerrarRecepcion`: el
   * total escrito viaja solo si las facturas no lo traen. Sin pago (la deuda
   * queda pendiente) o con un pago por transferencia.
   */
  async function confirmar(P, { pagada = false, quien = uDep } = {}) {
    const totales = (await grupos(P, quien)).map((g) => g?.comprobante?.totalAPagar ?? null);
    const pideTotal = !totalDeLasFacturasDelCierre(totales).completo;
    const detalles = await c.pedidoProveedorDetalle.findMany({ where: { pedidoId: P.id }, select: { id: true, cantidad: true } });
    const r = await comoPantalla(quien, R.recibir, "POST", `/api/compras-proveedor/recibir/${P.id}`, {
      params: { id: String(P.id) },
      contexto: P.ubicacion.id === dep.id ? enDep : enA,
      cuerpo: {
        recibidos: Object.fromEntries(detalles.map((d) => [d.id, Number(d.cantidad)])),
        pagoAlProveedor: {
          estado: pagada ? "PAGADA" : "PENDIENTE",
          totalAPagar: pideTotal ? "1000" : undefined,
          totalConfirmado: pideTotal ? true : undefined,
          ...(pagada ? { pago: { medio: "TRANSFERENCIA", localOrigenId: P.ubicacion.id } } : {}),
        },
      },
    });
    requerir(`se confirma la recepción #${P.id}`, r.status === 200 && r.ok, `${r.status} ${r.error ?? json(r)}`);
    return r;
  }

  /** Lo que una recepción y su anulación tocan, para comparar antes y después. */
  async function foto(P) {
    const productos = [];
    for (const p of P.productos) {
      const base = await c.productoBase.findUnique({ where: { id: p.baseId }, select: { precio_costo: true, precio_venta: true, margen: true } });
      const pls = await c.productoLocal.findMany({ where: { baseId: p.baseId }, select: { localId: true, precio_costo: true, precio_venta: true, margen: true }, orderBy: { localId: "asc" } });
      const stock = await c.stockLocal.findMany({ where: { producto: { baseId: p.baseId } }, select: { localId: true, cantidad: true }, orderBy: { localId: "asc" } });
      productos.push({
        base: [n(base.precio_costo), n(base.precio_venta), n(base.margen)],
        ubicaciones: pls.map((x) => [x.localId, n(x.precio_costo), n(x.precio_venta), n(x.margen)]),
        stock: stock.map((s) => [s.localId, n(s.cantidad)]),
      });
    }
    return productos;
  }
  async function estadoDe(P) {
    const p = await c.pedidoProveedor.findUnique({ where: { id: P.id }, select: { estado: true, fechaAnulado: true, recepcionAnuladaEn: true, recepcionAnuladaPorId: true, motivoAnulacionRecepcion: true } });
    const cuenta = await c.cuentaPorPagarProveedor.findUnique({ where: { pedidoProveedorId: P.id }, select: { id: true, anuladaEn: true, anuladaPorId: true, motivoAnulacion: true, _count: { select: { pagos: true } } } });
    const facturas = await c.comprobanteProveedor.findMany({ where: { pedidoId: P.id }, select: { estado: true }, orderBy: { id: "asc" } });
    return { pedido: p, cuenta, facturas: facturas.map((f) => f.estado) };
  }
  const anular = (P, quien, extra = {}) => herramienta("anular_recepcion", quien, { localId: P.ubicacion.id, recepcion: P.id, motivo: "Se cargó dos veces", ...extra });

  ok("siembra lista", true);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("A · Confirmar y anular: todo vuelve a lo de antes");
  // ═════════════════════════════════════════════════════════════════════════
  const yerba = await producto("YERBA");
  const azucar = await producto("AZUCAR");
  const PA = await pedido([{ p: yerba, cantidad: 2, costo: 1000 }, { p: azucar, cantidad: 3, costo: 1000 }]);
  // La factura, con el precio aceptado en la hoja de Corregir (la ruta real):
  // 950,41 de neto más 21 % de IVA son 1.150 finales por unidad.
  {
    const comp = await c.comprobanteProveedor.create({ data: { grupoId: grupo.id, proveedorId: proveedor.id, pedidoId: PA.id, localOperativoId: dep.id, estado: "CARGADO", totalLeido: null } });
    for (const [i, det] of PA.detalles.entries()) {
      const cantidad = Number(det.cantidad);
      const subtotal = Math.round(cantidad * 950.41 * 100);
      const l = await c.comprobanteLinea.create({
        data: {
          comprobanteId: comp.id, orden: i + 1, textoCrudo: `${marca} renglón ${i + 1}`, cantidad, netoUnitario: 950.41,
          subtotalImpreso: subtotal / 100, costoFinalRenglon: (subtotal + Math.round(subtotal * 0.21)) / 100, tipoRenglon: "MERCADERIA",
          productoLocalId: PA.productos[i].pl[dep.id], pedidoDetalleId: det.id,
        },
      });
      const r = await comoPantalla(uDep, R.aceptar, "POST", "/api/compras-proveedor/comprobantes/aceptar-precio", {
        contexto: enDep, cuerpo: { lineaId: l.id, pedidoId: PA.id, decision: DECISION_DE_PRECIO.ACEPTA_FACTURA },
      });
      requerir(`se acepta el precio del renglón ${i + 1}`, r.status === 200 && r.ok, `${r.status} ${r.error}`);
    }
  }
  const antesA = await foto(PA);
  await confirmar(PA);
  const duranteA = await foto(PA);
  igual("la recepción subió el costo a 1.150 en la ficha", duranteA.map((p) => p.base[0]), [1150, 1150]);
  igual(
    "y en cada ubicación, también en la que heredaba (local B)",
    duranteA.map((p) => p.ubicaciones.map((u) => u[1])),
    [[1150, 1150, 1150], [1150, 1150, 1150]]
  );
  igual("el stock del depósito subió 2 y 3", duranteA.map((p) => p.stock.find((s) => s[0] === dep.id)[1]), [12, 13]);
  {
    const e = await estadoDe(PA);
    igual("el pedido RECIBIDO, con su cuenta sin pagos y su factura", [e.pedido.estado, e.cuenta?._count.pagos, e.cuenta?.anuladaEn], ["RECIBIDO", 0, null]);
  }

  // Sin el permiso de revisar lo recibido no se anula.
  {
    const r = await anular(PA, uSinRevisar);
    ok("sin el permiso de revisar no se anula", r.error && /permiso/i.test(r.texto) && !r.datos?.confirmacionId, r.texto);
  }

  const movimientosAntes = await c.movimientoStock.count();
  const bitacoraAntes = await c.auditoriaBitacora.count();
  const vistaA = await anular(PA, uDep);
  requerir("previsualiza con confirmacionId", !vistaA.error && typeof vistaA.datos?.confirmacionId === "string", vistaA.texto);
  igual("previsualizar no escribe nada en el ERP", [await foto(PA), await c.movimientoStock.count(), await c.auditoriaBitacora.count()], [duranteA, movimientosAntes, bitacoraAntes]);
  {
    const d = vistaA.datos;
    igual("por producto: lo que sale y el stock que queda", d.stockQueSale.map((s) => [s.sale, s.stockQueQueda]), [[2, 10], [3, 10]]);
    igual(
      "los costos que vuelven: de 1.150 a 1.000, y la venta de 2.300 a 2.000",
      d.costosQueVuelven.map((x) => [x.ahora.costo, x.ahora.venta, x.vuelveA.costo, x.vuelveA.venta]),
      [[1150, 2300, 1000, 2000], [1150, 2300, 1000, 2000]]
    );
    ok(
      "el local B vuelve a heredar de la ficha",
      d.costosQueVuelven.every((x) => x.ubicaciones.some((u) => (u.vuelveAHeredar ?? []).length > 0)),
      json(d.costosQueVuelven)
    );
    igual("nada se saltea", d.seSaltean, []);
    ok("la deuda se anula", d.deuda?.seAnula === true && d.deuda.pagosVigentes === 0, json(d.deuda));
    igual("el pedido queda ANULADO", d.recepcion.quedaEn, ESTADO_PEDIDO_RECEPCION_ANULADA);
    igual("la factura se anula", d.facturasQueSeAnulan.length, 1);
  }
  const hechoA = await anular(PA, uDep, { confirmacionId: vistaA.datos.confirmacionId });
  requerir("confirma", !hechoA.error && hechoA.datos?.aplicado === true, hechoA.texto);
  igual("stock, costos de la ficha y de cada ubicación (con la herencia), como antes", await foto(PA), antesA);
  {
    const e = await estadoDe(PA);
    igual(
      "el pedido ANULADO con fecha, quién y motivo",
      [e.pedido.estado, !!e.pedido.fechaAnulado, !!e.pedido.recepcionAnuladaEn, e.pedido.recepcionAnuladaPorId, e.pedido.motivoAnulacionRecepcion],
      ["ANULADO", true, true, uDep.id, "Se cargó dos veces"]
    );
    igual("la cuenta, anulada (no borrada), con quién y motivo", [!!e.cuenta?.anuladaEn, e.cuenta?.anuladaPorId, e.cuenta?.motivoAnulacion], [true, uDep.id, "Se cargó dos veces"]);
    igual("la factura, anulada", e.facturas, ["ANULADO"]);
    const movs = await c.movimientoStock.findMany({ where: { origen: ORIGEN_STOCK.ANULACION_RECEPCION, origenRef: String(PA.id) }, select: { cantidadAnterior: true, cantidadPosterior: true } });
    igual("el libro de stock anota la anulación, una fila por producto", movs.map((m) => n(m.cantidadAnterior) - n(m.cantidadPosterior)).sort(), [2, 3]);
    const filas = await c.auditoriaBitacora.findMany({ where: { accion: "compra.anular_recepcion", entidadId: String(PA.id) } });
    ok("UNA fila de Bitácora, con origen MCP y el usuario", filas.length === 1 && filas[0].origen === ORIGEN_MCP && filas[0].usuarioId === uDep.id, json(filas));
    let rechazo = null;
    try {
      await c.$transaction((tx) => registrarPagoProveedor(tx, { cuentaId: e.cuenta.id, idempotencyKey: `${marca}-pago`, localOperativoId: dep.id, localOrigenId: dep.id, medio: "TRANSFERENCIA", monto: 100, usuarioId: uDep.id }));
    } catch (err) { rechazo = err; }
    igual("la cuenta anulada no acepta pagos", [rechazo?.message, rechazo?.status], [ERROR_CUENTA_ANULADA, 409]);
  }
  {
    const otra = await anular(PA, uDep, { confirmacionId: vistaA.datos.confirmacionId });
    ok("reenviar el confirmacionId no ejecuta nada", otra.error && otra.texto.includes(MOTIVO_CONFIRMACION.USADA), otra.texto);
    const de = await anular(PA, uDep);
    ok("y una recepción anulada no se vuelve a anular", de.error && de.texto.includes(TEXTO_NO_ANULAR_RECEPCION[MOTIVO_NO_ANULAR_RECEPCION.YA_ANULADA]()) && !de.datos?.confirmacionId, de.texto);
    igual("nada cambió", await foto(PA), antesA);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("B · Con un pago vigente, no se anula");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const fideos = await producto("FIDEOS");
    const PB = await pedido([{ p: fideos, cantidad: 2, costo: 1050 }]);
    await confirmar(PB, { pagada: true });
    const durante = [await foto(PB), await estadoDe(PB)];
    const r = await anular(PB, uDep);
    ok("rechaza: tiene pagos, anulá primero el pago", r.error && r.texto.includes(TEXTO_NO_ANULAR_RECEPCION[MOTIVO_NO_ANULAR_RECEPCION.TIENE_PAGOS](1)), r.texto);
    ok("sin confirmacionId", !r.datos?.confirmacionId, r.texto);
    igual("y sin cambios", [await foto(PB), await estadoDe(PB)], durante);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("C · Un cambio de costo posterior: ese producto se saltea");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const arroz = await producto("ARROZ");
    const aceite = await producto("ACEITE");
    const PC = await pedido([{ p: arroz, cantidad: 2, costo: 1050 }, { p: aceite, cantidad: 2, costo: 1050 }]);
    const antes = await foto(PC);
    await confirmar(PC);
    igual("la recepción escribió 1.050 en los dos", (await foto(PC)).map((p) => p.base[0]), [1050, 1050]);
    const cambio = await herramienta("cambiar_costo", uDep, { productoId: aceite.baseId, precioCosto: 1200, localId: dep.id });
    requerir("después, alguien cambia el costo del aceite", !cambio.error, cambio.texto);
    const conCambio = await foto(PC);
    const vista = await anular(PC, uDep);
    requerir("previsualiza", !vista.error && !!vista.datos?.confirmacionId, vista.texto);
    igual("vuelve el arroz", vista.datos.costosQueVuelven.map((x) => x.productoId), [arroz.baseId]);
    ok(
      "el aceite se saltea, e informa el cambio posterior",
      vista.datos.seSaltean.length === 1 && vista.datos.seSaltean[0].productoId === aceite.baseId && vista.datos.seSaltean[0].motivo === MOTIVO_SALTEO.POSTERIOR && vista.datos.seSaltean[0].cambioPosterior?.despues === 1200,
      json(vista.datos.seSaltean)
    );
    const hecho = await anular(PC, uDep, { confirmacionId: vista.datos.confirmacionId });
    requerir("confirma", !hecho.error && hecho.datos?.aplicado === true, hecho.texto);
    ok("y lo dice al aplicar", hecho.datos.seSaltean.length === 1 && /no volvieron de costo/.test(hecho.datos.mensaje), hecho.texto);
    const f = await foto(PC);
    igual("el arroz, entero como antes", f[0], antes[0]);
    igual("el aceite conserva el costo y los precios del cambio posterior", [f[1].base, f[1].ubicaciones], [conCambio[1].base, conCambio[1].ubicaciones]);
    igual("y su stock sí vuelve", f[1].stock, antes[1].stock);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("D · Mercadería ya vendida: stock negativo, avisado");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const galletitas = await producto("GALLETITAS");
    const PD = await pedido([{ p: galletitas, cantidad: 2, costo: 1000 }], { ubicacion: localA });
    await confirmar(PD, { quien: uA });
    const stockA = async () => n((await c.stockLocal.findFirst({ where: { localId: localA.id, productoId: galletitas.pl[localA.id] } })).cantidad);
    igual("el local A recibió 2 (10 → 12)", await stockA(), 12);
    // La venta, por el POS del local, con su turno.
    const op = await crearOperadorDeCaja(c, { localId: localA.id, nombre: `${marca}-op` });
    const turno = await abrirTurnoDePrueba(c, { localId: localA.id, vendedorId: uA.id, operadorId: op.id, montoInicial: 0 });
    const token = jwt.sign({ id: uA.id, nombre: uA.nombre, email: uA.email, rolId: uA.rolId, rolNombre: null, permisos: ["*"], esDuenoLocal: false, localId: localA.id, esDeposito: false }, process.env.AUTH_SECRET, { expiresIn: "1h" });
    const cookie = `erpazul_sesion=${token}; ${OperadorCookie.nombre}=${firmarTokenOperador({ operadorId: op.id, nombre: op.nombre, localId: localA.id })}`;
    const v = await comoPantalla(uA, R.vender, "POST", "/api/pos-ventas/crear", {
      cookie,
      cuerpo: {
        clientTxnId: `${marca}-venta`, localId: localA.id, clienteId: null, turnoId: turno.id, formaPago: "efectivo", esFiado: false, descuento: 0, descuentoPorPuntos: 0, puntosCanje: 0,
        items: [itemCrearPayload({ productoBaseId: galletitas.baseId, nombre: "Galletitas", precio: 2000, cantidad: 11, precioCosto: 1000 })],
      },
    });
    requerir("se venden 11", v.ok === true, json(v));
    igual("queda 1", await stockA(), 1);
    const vista = await anular(PD, uA);
    requerir("previsualiza, sin bloquear", !vista.error && !!vista.datos?.confirmacionId, vista.texto);
    igual("avisa el stock que queda: −1", vista.datos.stockQueSale.map((s) => [s.sale, s.stockQueQueda, s.negativo]), [[2, -1, true]]);
    ok("y lo nombra como negativo", vista.datos.stockNegativo.length === 1, json(vista.datos.stockNegativo));
    ok("lista la venta como efecto que queda", json(vista.datos.quedanComoEstan).includes("venta") || (vista.datos.quedanComoEstan?.ventas ?? []).length > 0, json(vista.datos.quedanComoEstan));
    const hecho = await anular(PD, uA, { confirmacionId: vista.datos.confirmacionId });
    requerir("se anula igual", !hecho.error && hecho.datos?.aplicado === true, hecho.texto);
    igual("el stock queda en −1", await stockA(), -1);
    ok("y lo dice", /stock negativo/.test(hecho.datos.mensaje), hecho.datos.mensaje);
    igual("la venta no se toca", await c.venta.count({ where: { localId: localA.id, turnoId: turno.id, anuladaEn: null } }), 1);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("E · Un renglón dividido: la división se deshace");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const vodkaRojo = await producto("VODKA ROJO");
    const vodkaAzul = await producto("VODKA AZUL");
    const prep = await herramienta("preparar_recepcion_factura", uDep, {
      proveedorId: proveedor.id, tipo: "B", numero: `${marca}-E`, fecha: "2026-12-07", total: 12000, localId: dep.id,
      renglones: [{ codigoProveedor: `SURT-${marca}`, descripcion: "VODKA SURTIDO", cantidad: 12, enQueViene: "unidad", precioUnitario: 1000, subtotal: 12000 }],
    });
    requerir("se prepara la recepción desde la factura", !prep.error && !!prep.datos?.recepcion?.pedidoId, prep.texto);
    const pedidoId = Number(prep.datos.recepcion.pedidoId);
    const linea = await c.comprobanteLinea.findFirst({ where: { comprobante: { pedidoId } }, orderBy: { id: "asc" } });
    const d = await herramienta("dividir_renglon_recepcion", uDep, { lineaId: linea.id, partes: [{ productoId: vodkaRojo.baseId, cantidad: 6 }, { productoId: vodkaAzul.baseId, cantidad: 6 }], localId: dep.id });
    requerir("se divide el renglón", !d.error, d.texto);
    const PE = { id: pedidoId, ubicacion: dep, productos: [vodkaRojo, vodkaAzul] };
    const lineasAntes = await c.comprobanteLinea.count({ where: { comprobante: { pedidoId } } });
    const antes = await foto(PE);
    await confirmar(PE);
    igual("entraron 6 y 6", (await foto(PE)).map((p) => p.stock.find((s) => s[0] === dep.id)[1]), [16, 16]);
    const vista = await anular(PE, uDep);
    requerir("previsualiza", !vista.error && !!vista.datos?.confirmacionId, vista.texto);
    igual("dice que deshace la división del renglón", vista.datos.divisionesQueSeDeshacen.map((x) => [x.renglon, x.partes]), [[linea.id, 2]]);
    const hecho = await anular(PE, uDep, { confirmacionId: vista.datos.confirmacionId });
    requerir("confirma", !hecho.error && hecho.datos?.aplicado === true, hecho.texto);
    igual("la división se deshizo", hecho.datos.divisionesDeshechas, [linea.id]);
    const original = await c.comprobanteLinea.findUnique({ where: { id: linea.id }, select: { divididoEn: true } });
    igual("el renglón del papel vuelve a estar entero, y las partes no quedan", [original.divididoEn, await c.comprobanteLinea.count({ where: { comprobante: { pedidoId } } }) < lineasAntes], [null, true]);
    igual("el stock vuelve", (await foto(PE)).map((p) => p.stock), antes.map((p) => p.stock));
    igual("la factura, anulada", (await estadoDe(PE)).facturas, ["ANULADO"]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("F · revertir_prueba_erp revierte una recepción confirmada en una prueba");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const cafe = await producto("CAFE");
    const ini = await herramienta("iniciar_prueba_erp", uDep, { motivo: "Prueba de recepción", localId: dep.id });
    requerir("abre la prueba", !ini.error, ini.texto);
    const P = ini.datos.prueba;
    const prep = await herramienta("preparar_recepcion_factura", uDep, {
      proveedorId: proveedor.id, tipo: "B", numero: `${marca}-F`, fecha: "2026-12-07", total: 2100, localId: dep.id, sesionPrueba: P.id,
      renglones: [{ codigoBarra: cafe.codigo, descripcion: "CAFE", cantidad: 2, enQueViene: "unidad", precioUnitario: 1050, subtotal: 2100 }],
    });
    requerir("prepara la recepción en la prueba", !prep.error && !!prep.datos?.recepcion?.pedidoId, prep.texto);
    const PF = { id: Number(prep.datos.recepcion.pedidoId), ubicacion: dep, productos: [cafe] };
    // Preparar no deja filas propias en la Bitácora: por eso la fila
    // "compra.recibir" del cierre de la pantalla no tiene con qué compararse
    // como "posterior de afuera", y no hace falta eximirla.
    const reg = await c.pruebaErpRegistro.findFirst({ where: { pruebaId: P.id, herramienta: "preparar_recepcion_factura" }, select: { bitacoraIds: true } });
    igual("preparar no deja filas de Bitácora en la prueba", reg?.bitacoraIds ?? [], []);
    const antes = await foto(PF);
    // La confirmación es de la pantalla: fuera del MCP, dentro de la prueba.
    await confirmar(PF);
    ok("la recepción movió el stock", (await foto(PF))[0].stock.find((s) => s[0] === dep.id)[1] === 12, json(await foto(PF)));
    const vista = await herramienta("revertir_prueba_erp", uDep, { sesionPrueba: P.id });
    requerir("previsualiza la reversión", !vista.error && !!vista.datos?.confirmacionId, vista.texto);
    const item = vista.datos.items.find((i) => i.herramienta === "preparar_recepcion_factura");
    igual("la recepción se revierte, por anular_recepcion", [item?.decision, item?.comoSeRevierte?.map((x) => x.herramienta)], [DECISION.REVERTIR, ["anular_recepcion"]]);
    const hecho = await herramienta("revertir_prueba_erp", uDep, { sesionPrueba: P.id, confirmacionId: vista.datos.confirmacionId });
    requerir("confirma", !hecho.error && hecho.datos?.ok === true, hecho.texto);
    igual("stock y costos como antes", await foto(PF), antes);
    igual("el pedido queda ANULADO, con su recepción", (await estadoDe(PF)).pedido.estado, "ANULADO");
    igual("la prueba, revertida en total", (await c.pruebaErp.findUnique({ where: { id: P.id } })).reversion, "TOTAL");
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("F2 · Una recepción preparada en DOS llamadas se revierte como una sola");
  // ═════════════════════════════════════════════════════════════════════════
  //
  // El renglón no se reconoce en la primera llamada; elegir su producto es una
  // SEGUNDA llamada a preparar sobre la misma factura (`yaEstaba`). Las dos
  // quedan anotadas en la prueba; la segunda queda cubierta por la primera,
  // que borra la recepción si sigue preparada y la anula si se confirmó.
  for (const confirmada of [false, true]) {
    const te = await producto(confirmada ? "TE CONFIRMADO" : "TE PREPARADO");
    const ini = await herramienta("iniciar_prueba_erp", uDep, { motivo: "Prueba de recepción con un renglón resuelto", localId: dep.id });
    requerir("abre la prueba", !ini.error, ini.texto);
    const P = ini.datos.prueba;
    const FACTURA = {
      proveedorId: proveedor.id, tipo: "B", numero: `${marca}-F2${confirmada ? "C" : "P"}`, fecha: "2026-12-07", total: 2100, localId: dep.id, sesionPrueba: P.id,
      renglones: [{ codigoProveedor: `TE-${marca}-${confirmada ? "C" : "P"}`, descripcion: `TE EN SAQUITOS ${confirmada ? "VERDE" : "NEGRO"}`, cantidad: 2, enQueViene: "unidad", precioUnitario: 1050, subtotal: 2100 }],
    };
    const antes = await foto({ productos: [te] });
    const prep = await herramienta("preparar_recepcion_factura", uDep, FACTURA);
    requerir("prepara, con el renglón pendiente", !prep.error && !!prep.datos?.recepcion?.pedidoId, prep.texto);
    const pendiente = await c.comprobanteLinea.findFirst({ where: { comprobanteId: Number(prep.datos.recepcion.comprobanteId) }, select: { productoLocalId: true } });
    requerir("el renglón quedó sin producto", pendiente && pendiente.productoLocalId == null, json(pendiente));
    const resuelto = await herramienta("preparar_recepcion_factura", uDep, { ...FACTURA, resoluciones: [{ renglon: 1, productoId: te.baseId }] });
    requerir("lo resuelve con una segunda llamada", !resuelto.error && resuelto.datos?.yaEstaba === true, resuelto.texto);
    const PF = { id: Number(prep.datos.recepcion.pedidoId), ubicacion: dep, productos: [te] };
    const regs = await c.pruebaErpRegistro.findMany({ where: { pruebaId: P.id, herramienta: "preparar_recepcion_factura" }, orderBy: { id: "asc" } });
    // Lo que contestó cada llamada vive en su McpLlamada, que es de donde lo lee la reversión.
    const llamadas = await c.mcpLlamada.findMany({ where: { id: { in: regs.map((r) => r.mcpLlamadaId) } }, orderBy: { id: "asc" }, select: { resultado: true } });
    igual(
      "las dos llamadas quedan anotadas, sobre la misma recepción",
      [regs.length, ...llamadas.map((l) => [Number(l.resultado?.recepcion?.pedidoId), l.resultado?.yaEstaba === true])],
      [2, [PF.id, false], [PF.id, true]]
    );
    const detalle = await c.pedidoProveedorDetalle.findFirst({ where: { pedidoId: PF.id, productoLocalId: te.pl[dep.id] }, select: { id: true } });
    ok("la segunda agregó al pedido la línea del producto elegido", !!detalle, json(regs.map((r) => r.filas)));
    if (confirmada) {
      await confirmar(PF);
      ok("la recepción movió el stock", (await foto(PF))[0].stock.find((s) => s[0] === dep.id)[1] === 12, json(await foto(PF)));
    }
    const vista = await herramienta("revertir_prueba_erp", uDep, { sesionPrueba: P.id });
    requerir("previsualiza la reversión", !vista.error && !!vista.datos?.confirmacionId, vista.texto);
    const items = regs.map((r) => vista.datos.items.find((i) => i.registroId === r.id));
    igual(
      `la primera se revierte por ${confirmada ? "anular_recepcion" : "borrar_recepcion_preparada"} y la segunda queda cubierta`,
      items.map((i) => [i?.decision, i?.comoSeRevierte?.map((x) => x.herramienta)]),
      [[DECISION.REVERTIR, [confirmada ? "anular_recepcion" : "borrar_recepcion_preparada"]], [DECISION.CUBIERTA, []]]
    );
    const hecho = await herramienta("revertir_prueba_erp", uDep, { sesionPrueba: P.id, confirmacionId: vista.datos.confirmacionId });
    requerir("confirma", !hecho.error && hecho.datos?.ok === true, hecho.texto);
    igual("stock y costos como antes", await foto(PF), antes);
    const comprobacion = (await c.pruebaErpRegistro.findUnique({ where: { id: regs[0].id } })).reversion?.comprobacion;
    igual("la comprobación no encuentra diferencias", comprobacion?.diferencias ?? null, []);
    ok("la cubierta avisa que el código aprendido queda", items[1]?.permanentes?.some((t) => t.includes("código del proveedor queda vinculado")), json(items[1]));
    if (confirmada) igual("el pedido queda ANULADO, con su recepción", (await estadoDe(PF)).pedido.estado, "ANULADO");
    else igual("la factura preparada se borró", (await estadoDe(PF)).facturas, []);
    igual("la prueba, revertida en total", (await c.pruebaErp.findUnique({ where: { id: P.id } })).reversion, "TOTAL");
  }
  // Preparada ANTES de la prueba y completada dentro: revertirla se llevaría
  // lo que no es de la prueba, así que la segunda llamada queda bloqueada.
  {
    const te = await producto("TE DE AFUERA");
    const FACTURA = {
      proveedorId: proveedor.id, tipo: "B", numero: `${marca}-F2A`, fecha: "2026-12-07", total: 2100, localId: dep.id,
      renglones: [{ codigoProveedor: `TE-${marca}-A`, descripcion: "TE EN SAQUITOS ROJO", cantidad: 2, enQueViene: "unidad", precioUnitario: 1050, subtotal: 2100 }],
    };
    const prep = await herramienta("preparar_recepcion_factura", uDep, FACTURA);
    requerir("prepara fuera de la prueba", !prep.error && !!prep.datos?.recepcion?.pedidoId, prep.texto);
    const ini = await herramienta("iniciar_prueba_erp", uDep, { motivo: "Completa una recepción de antes", localId: dep.id });
    requerir("abre la prueba", !ini.error, ini.texto);
    const P = ini.datos.prueba;
    const resuelto = await herramienta("preparar_recepcion_factura", uDep, { ...FACTURA, sesionPrueba: P.id, resoluciones: [{ renglon: 1, productoId: te.baseId }] });
    requerir("la completa dentro de la prueba", !resuelto.error && resuelto.datos?.yaEstaba === true, resuelto.texto);
    const vista = await herramienta("revertir_prueba_erp", uDep, { sesionPrueba: P.id });
    // Con todo bloqueado la herramienta contesta error, y un error del MCP es
    // solo texto: el motivo tiene que estar ahí.
    ok(
      "queda bloqueada, y el texto dice que la recepción es de antes",
      vista.error && vista.texto.includes("preparar_recepcion_factura") && vista.texto.includes(`La recepción #${prep.datos.recepcion.pedidoId} ya estaba preparada antes de la prueba`),
      vista.texto
    );
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("G·Estado cambiado o confirmación vencida: no aplica");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const harina = await producto("HARINA");
    const PG = await pedido([{ p: harina, cantidad: 2, costo: 1050 }]);
    await confirmar(PG);
    const vista = await anular(PG, uDep);
    requerir("previsualiza", !!vista.datos?.confirmacionId, vista.texto);
    // El stock se mueve entre la previsualización y la confirmación.
    const conteo = await herramienta("contar_stock", uDep, { localId: dep.id, renglones: [{ texto: harina.codigo, cantidad: 20 }] });
    const conteoOk = await herramienta("contar_stock", uDep, { localId: dep.id, renglones: [{ texto: harina.codigo, cantidad: 20 }], confirmacionId: conteo.datos?.confirmacionId });
    requerir("se cuenta el stock en el medio", !conteoOk.error, conteoOk.texto);
    const cambiada = await foto(PG);
    const r = await anular(PG, uDep, { confirmacionId: vista.datos.confirmacionId });
    ok("el estado cambió: no aplica", r.error && r.texto.includes(MOTIVO_CONFIRMACION.CAMBIO), r.texto);
    igual("y no tocó nada", [await foto(PG), (await estadoDe(PG)).pedido.estado], [cambiada, "RECIBIDO"]);
    const vista2 = await anular(PG, uDep);
    requerir("previsualiza de nuevo", !!vista2.datos?.confirmacionId, vista2.texto);
    await vencerUltima("anular_recepcion", uDep);
    const v = await anular(PG, uDep, { confirmacionId: vista2.datos.confirmacionId });
    ok("la confirmación vencida no aplica", v.error && v.texto.includes(MOTIVO_CONFIRMACION.VENCIDA), v.texto);
    igual("y no tocó nada", [await foto(PG), (await estadoDe(PG)).pedido.estado], [cambiada, "RECIBIDO"]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("G2 · El plan cambió entre la vista previa y el botón: la ruta no anula");
  // ═════════════════════════════════════════════════════════════════════════
  //
  // Antes (c2590ed3) la ruta volvía a armar el plan con el pedido bloqueado y
  // lo aplicaba sin compararlo con el aprobado: la hoja de la pantalla no
  // comparaba nada, y el MCP comparaba ANTES del bloqueo. Acá el stock cambia
  // después de la vista previa y el POST lleva la huella de esa vista previa.
  {
    const avena = await producto("AVENA");
    const PG2 = await pedido([{ p: avena, cantidad: 2, costo: 1050 }]);
    await confirmar(PG2);
    const url = `/api/compras-proveedor/recepcion/anular/${PG2.id}`;
    const fetchDep = async (ruta, opciones = {}) => {
      const r = await comoPantalla(uDep, R.anularRecepcion, opciones.method ?? "GET", ruta, {
        params: { id: String(PG2.id) }, contexto: enDep, cuerpo: opciones.body ? JSON.parse(opciones.body) : undefined,
      });
      return { ok: r.status >= 200 && r.status < 300, json: async () => r };
    };
    const previa = await leerVistaPrevia(url, fetchDep);
    requerir("la vista previa trae la huella que se compara", previa.anulable === true && previa.huella && Array.isArray(previa.huella.stock), json(previa.huella));
    const vc = await herramienta("contar_stock", uDep, { localId: dep.id, renglones: [{ texto: avena.codigo, cantidad: 30 }] });
    const cc = await herramienta("contar_stock", uDep, { localId: dep.id, renglones: [{ texto: avena.codigo, cantidad: 30 }], confirmacionId: vc.datos?.confirmacionId });
    requerir("en el medio se cuenta el stock", !cc.error, cc.texto);
    const durante = [await foto(PG2), await estadoDe(PG2)];
    const directo = await comoPantalla(uDep, R.anularRecepcion, "POST", url, { params: { id: String(PG2.id) }, contexto: enDep, cuerpo: { motivo: "duplicada", huella: previa.huella } });
    igual("la ruta rechaza con 409 y el código del plan cambiado", [directo.status, directo.codigo], [409, CODIGO_PLAN_CAMBIO]);
    ok("y lo dice con palabras", directo.error === ERROR_PLAN_CAMBIO, json(directo));
    let rechazo = null;
    try { await confirmarAnulacion(url, "duplicada", fetchDep, { huella: previa.huella }); } catch (e) { rechazo = e.message; }
    igual("la hoja de la pantalla también: no anula y muestra el motivo", rechazo, ERROR_PLAN_CAMBIO);
    igual("y nada cambió", [await foto(PG2), await estadoDe(PG2)], durante);
    const nueva = await leerVistaPrevia(url, fetchDep);
    const hecho = await confirmarAnulacion(url, "duplicada", fetchDep, { huella: nueva.huella });
    igual("con la vista previa nueva, anula", [hecho.ok, hecho.pedido?.estado], [true, ESTADO_PEDIDO_RECEPCION_ANULADA]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("H · Un local no anula en otra ubicación");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const sal = await producto("SAL");
    const PH = await pedido([{ p: sal, cantidad: 2, costo: 1050 }]);
    await confirmar(PH);
    const durante = [await foto(PH), await estadoDe(PH)];
    const r = await herramienta("anular_recepcion", uA, { localId: localA.id, recepcion: PH.id, motivo: "no es mía" });
    ok("el local A no anula la recepción del depósito", r.error && r.texto.includes(ERROR_RECEPCION_DE_OTRA_UBICACION) && !r.datos?.confirmacionId, r.texto);
    igual("y nada cambió", [await foto(PH), await estadoDe(PH)], durante);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("I · La pantalla: la vista previa real, la anulación por la ruta y la recepción anulada");
  // ═════════════════════════════════════════════════════════════════════════
  //
  // El botón "Anular recepción" del pedido recibido: la hoja pide la vista
  // previa con `leerVistaPrevia` y anula con `confirmarAnulacion`, las MISMAS
  // funciones de la pantalla, contra la ruta real; y lo que se dibuja sale de
  // esas respuestas y de la de `obtener`, no de datos escritos a mano.
  {
    const arvejas = await producto("ARVEJAS");
    const lentejas = await producto("LENTEJAS");
    const PI = await pedido([{ p: arvejas, cantidad: 2, costo: 1050 }, { p: lentejas, cantidad: 2, costo: 1050 }]);
    await confirmar(PI);
    // Lo que la hoja tiene que avisar: un costo cambiado después y un stock que
    // ya no alcanza (se contó 1 donde la recepción había dejado 12).
    const cambio = await herramienta("cambiar_costo", uDep, { productoId: lentejas.baseId, precioCosto: 1200, localId: dep.id });
    requerir("después, alguien cambia el costo de las lentejas", !cambio.error, cambio.texto);
    const vistaConteo = await herramienta("contar_stock", uDep, { localId: dep.id, renglones: [{ texto: arvejas.codigo, cantidad: 1 }] });
    const conteo = await herramienta("contar_stock", uDep, { localId: dep.id, renglones: [{ texto: arvejas.codigo, cantidad: 1 }], confirmacionId: vistaConteo.datos?.confirmacionId });
    requerir("y se cuentan las arvejas en 1", !conteo.error, conteo.texto);

    const url = `/api/compras-proveedor/recepcion/anular/${PI.id}`;
    /** El `fetch` de la pantalla, contra los handlers reales de la ruta, como el depósito. */
    const fetchDeLaPantalla = async (ruta, opciones = {}) => {
      const metodo = opciones.method ?? "GET";
      const r = await comoPantalla(uDep, R.anularRecepcion, metodo, ruta, {
        params: { id: String(PI.id) }, contexto: enDep, cuerpo: opciones.body ? JSON.parse(opciones.body) : undefined,
      });
      return { ok: r.status >= 200 && r.status < 300, json: async () => r };
    };
    const obtener = async () => {
      const r = await comoPantalla(uDep, R.obtener, "GET", `/api/compras-proveedor/obtener?id=${PI.id}`, { contexto: enDep });
      requerir("obtener contesta", r.status === 200 && r.ok, json(r));
      return r;
    };
    const dibujarRecibido = (o) =>
      renderToStaticMarkup(React.createElement(PedidoRecibido, {
        pedido: o.item, cuentaPorPagar: o.cuentaPorPagar, anulacion: o.anulacionDeLaRecepcion, permisos: ["*"], filas: [], sinComprobante: [], conciliacion: null,
      })).replace(/\s+/g, " ");

    const antes = await obtener();
    igual("la compra es de un depósito, y obtener lo dice", antes.ubicacionDuena?.es_deposito, true);
    igual("confirmada, sin anulación", antes.anulacionDeLaRecepcion, null);
    ok("y la pantalla ofrece Anular recepción", dibujarRecibido(antes).includes(">Anular recepción</button>"), dibujarRecibido(antes).slice(0, 400));

    const previa = await leerVistaPrevia(url, fetchDeLaPantalla);
    igual("la vista previa real trae puntos y avisos", [previa.anulable, Array.isArray(previa.puntos), previa.avisos?.map((a) => [a.tono, a.titulo])], [
      true, true, [["warning", "Queda en negativo 1 producto"], ["neutral", "No se toca 1 costo"]],
    ]);    ok("los puntos dicen lo que va a pasar, con el importe de la deuda", previa.puntos.some((p) => p.startsWith("Sale del stock")) && previa.puntos.some((p) => /La deuda .* por \$[\d.]+,\d\d se anula\./.test(p)) && previa.puntos.at(-1).includes("queda Anulada. No se borra nada"), json(previa.puntos));
    ok("el aviso de negativos nombra el producto y cómo queda", previa.avisos[0].items.length === 1 && previa.avisos[0].items[0].includes("ARVEJAS") && previa.avisos[0].items[0].includes("queda en -1"), json(previa.avisos[0]));
    ok("el de costos, el producto y el cambio posterior", previa.avisos[1].items.length === 1 && previa.avisos[1].items[0].includes("LENTEJAS") && /volvió a cambiar el costo/.test(previa.avisos[1].items[0]), json(previa.avisos[1]));
    const hoja = renderToStaticMarkup(React.createElement(VistaHojaDeAnular, { titulo: "Anular recepción", textoConfirmar: "Anular recepción", previa, motivo: "", onCerrar: () => {}, onConfirmar: () => {} }));
    ok("la hoja dibuja los puntos y los avisos de la respuesta real", [...previa.puntos, ...previa.avisos.flatMap((a) => [a.titulo, ...a.items])].every((t) => hoja.includes(t)), hoja.slice(0, 600));
    ok("y el botón está apagado sin motivo", /<button[^>]*disabled=""[^>]*>Anular recepción<\/button>/.test(hoja), hoja.slice(-600));

    const hecho = await confirmarAnulacion(url, "se cargó dos veces", fetchDeLaPantalla, { huella: previa.huella });
    igual("la anulación por la ruta, con el motivo de la pantalla", [hecho.ok, hecho.pedido?.estado], [true, ESTADO_PEDIDO_RECEPCION_ANULADA]);
    igual("el motivo quedó escrito", (await estadoDe(PI)).pedido.motivoAnulacionRecepcion, "se cargó dos veces");

    const despues = await obtener();
    igual("obtener trae quién, cuándo y por qué", [despues.anulacionDeLaRecepcion?.porNombre, despues.anulacionDeLaRecepcion?.motivo, !!despues.anulacionDeLaRecepcion?.en], [uDep.nombre, "se cargó dos veces", true]);
    const s = dibujarRecibido(despues);
    ok("la recepción sigue a la vista con 'Anulada' en el tono de peligro", /sunmi-badge-danger[^"]*" ?>Anulada<\/span>/.test(s) && !s.includes("sunmi-badge-success"), s.slice(0, 600));
    ok("con 'Anulada por … · Motivo: …'", s.includes(`Anulada por ${uDep.nombre} el `) && s.includes(" · Motivo: se cargó dos veces"), s.slice(0, 800));
    ok("y sin el botón de anular", !s.includes("Anular recepción"), s.slice(0, 800));

    // Con pagos, la hoja no ofrece el botón: muestra el motivo del servidor.
    const garbanzos = await producto("GARBANZOS");
    const PP = await pedido([{ p: garbanzos, cantidad: 2, costo: 1050 }]);
    await confirmar(PP, { pagada: true });
    const conPagos = await leerVistaPrevia(`/api/compras-proveedor/recepcion/anular/${PP.id}`, async (ruta, opciones = {}) => {
      const r = await comoPantalla(uDep, R.anularRecepcion, opciones.method ?? "GET", ruta, { params: { id: String(PP.id) }, contexto: enDep });
      return { ok: r.status >= 200 && r.status < 300, json: async () => r };
    });
    const hojaConPagos = renderToStaticMarkup(React.createElement(VistaHojaDeAnular, { titulo: "Anular recepción", textoConfirmar: "Anular recepción", previa: conPagos, motivo: "x", onCerrar: () => {}, onConfirmar: () => {} }));
    ok("con pagos: el motivo del servidor y ningún botón de anular", conPagos.anulable === false && hojaConPagos.includes(TEXTO_NO_ANULAR_RECEPCION[MOTIVO_NO_ANULAR_RECEPCION.TIENE_PAGOS](1)) && !/>Anular recepción<\/button>/.test(hojaConPagos), hojaConPagos.slice(0, 600));
  }
} catch (e) {
  fallas.push(`[${seccionActual}] excepción: ${e?.stack ?? e}`);
  console.log(`  ✗ excepción: ${e?.message ?? e}`);
} finally {
  await c.$disconnect();
}

console.log(`\n${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const f of fallas) console.log(`  · ${f}`);
  process.exit(1);
}
