// LAS CUATRO HERRAMIENTAS DE DESHACER DEL MCP, CONTRA POSTGRES (tanda 5 del
// relevamiento, 2026-12-05).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/mcpDeshacer.mjs
//
// ── QUÉ SE PRUEBA ──────────────────────────────────────────────────────────
//
// descartar_venta_en_espera, anular_pedido_proveedor, cancelar_pedido_deposito
// y borrar_recepcion_preparada (`lib/mcp/herramientasDeshacer.js`), corridas
// por `ejecutarHerramienta` —lo mismo que corre el servidor MCP— como usuarios
// con roles de verdad, no con "*". Por cada una:
//
//   · la previsualización no escribe nada en las tablas del ERP (se cuentan
//     filas; solo nace la confirmación del MCP y el registro de la llamada);
//   · confirmar deja la base IGUAL que el botón de la pantalla, comparado
//     contra un gemelo deshecho por la misma ruta llamada como la pantalla;
//   · si el estado cambia entre los dos pasos, se rechaza y no cambia nada;
//   · una confirmación vencida o reenviada no aplica;
//   · lo que la pantalla no deja (venta editada, pedido con pagos o recibido,
//     pedido ya empezado por el depósito desde el local, comprobante de una
//     compra recibida) se rechaza sin confirmacionId y sin cambios;
//   · un local no actúa sobre otro;
//   · la Bitácora queda UNA vez, con origen MCP y el motivo en la misma fila.
//
// Y la sección 5 (tanda 6, 2026-12-05), el ciclo de vida del surtido al
// deshacer una división, por las tres puertas que usan la misma función —la
// herramienta, el botón (DELETE dividir-renglon) y el borrado de la recepción,
// por el tacho y por borrar_recepcion_preparada—: los vínculos que apagó una
// división sobre un surtido que ya existía vuelven; deshacer un renglón no
// borra el surtido que usa otro; el último lo borra solo si nació con una
// división; borrar no deja surtidos huérfanos ni vínculos de baja; y la
// próxima factura con ese código machea, por la cascada de la conciliación,
// igual que antes de dividir.
//
// Lo que NO se puede ver acá: la fila de la Bitácora de DESCARTAR una venta en
// espera. Esa ruta no escribe la suya en una transacción; la escribe el flush
// del interceptor en `after()`, que fuera de un pedido de Next no corre (lo
// dice `lib/auditoria/origenEnLaBitacora.test.mjs`). Que el motivo vaya en la
// fila del flush lo afirma `lib/auditoria/motivoEnLaFila.test.mjs`.
//
// La siembra —grupo, ubicaciones, roles, usuarios, productos, pedidos,
// comprobantes y sus renglones— va directo, como en `bitacoraCompleta.mjs`.
// Cada OPERACIÓN va por su ruta o por su herramienta: la venta en espera por
// armar_carrito_pos y editar_venta_en_espera, el pedido al depósito por el
// carrito y `solicitar`, la división por dividir_renglon_recepcion.
//
// NO se corre contra producción: `clientePrisma.mjs` en ESCRITURA exige host
// local y NODE_ENV distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-mcp-deshacer-0123456789abcdef";
const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
const { tmpdir } = await import("node:os");
const { join } = await import("node:path");
const { NextRequest } = await import("next/server");

const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { ejecutarHerramienta, herramientasDeLaConexion } = await import("../../lib/mcp/servidorMcp.js");
const { HERRAMIENTAS_ESCRITURA } = await import("../../lib/mcp/herramientasEscritura.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { MOTIVO_CONFIRMACION } = await import("../../lib/mcp/confirmaciones.js");
const { DEFAULT_PERMISOS_SISTEMA, ENCARGADO } = await import("../../lib/rbac/systemRoles.js");
const { NOMBRE_CENTINELA } = await import("../../lib/compras-proveedor/comprobante/almacenImagenes.js");
const { VARIABLE_RUTA } = await import("../../lib/compras-proveedor/comprobante/almacenDisco.js");

const R = {
  descartar: await import("../../app/api/pos-ventas/en-espera/[id]/route.js"),
  anular: await import("../../app/api/compras-proveedor/anular/[id]/route.js"),
  subir: await import("../../app/api/compras-proveedor/comprobantes/subir/route.js"),
  borrar: await import("../../app/api/compras-proveedor/comprobantes/borrar/[id]/route.js"),
  setCantidad: await import("../../app/api/pedidos/set-cantidad/route.js"),
  solicitar: await import("../../app/api/pos-transferencias/solicitar/route.js"),
  cancelar: await import("../../app/api/pos-transferencias/cancelar/route.js"),
  editarLinea: await import("../../app/api/pos-transferencias/detalle/editar/route.js"),
  dividir: await import("../../app/api/compras-proveedor/comprobantes/dividir-renglon/route.js"),
};
const { cargarContexto, buscarProductoDeLaLinea } = await import("../../lib/compras-proveedor/comprobante/analisisDeComprobante.js");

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
const MCP = "MCP";
// Las herramientas como las publica el servidor (desde el 2026-12-07, las de
// dos pasos separadas en previsualizar_<nombre> y <nombre>: `lib/mcp/dosPasos.js`).
const HERRAMIENTA = Object.fromEntries(herramientasDeLaConexion({ puedeEscribir: true }).map((h) => [h.nombre, h]));
/** Como un cliente: una de dos pasos sin confirmacionId se previsualiza con su previsualizar_<nombre>. */
const publicada = (nombre, args) => (!args?.confirmacionId && HERRAMIENTA[`previsualizar_${nombre}`] ? `previsualizar_${nombre}` : nombre);

/** Corre una herramienta como el usuario, igual que el servidor MCP. */
async function herramienta(nombre, usuario, args) {
  const u = await leerUsuario(c, usuario.id);
  const r = await ejecutarHerramienta(HERRAMIENTA[publicada(nombre, args)], args, { usuario: u, clienteId: null, origen: ORIGEN, db: c });
  const texto = r.content?.[0]?.text ?? "";
  let datos = null;
  try { datos = JSON.parse(texto); } catch { datos = null; }
  return { error: r.isError === true, texto, datos };
}

/**
 * Una ruta como la llama la pantalla: la cookie de sesión del usuario (la
 * misma que firma el login), sin origen MCP, y la Bitácora volcada a mano —en
 * un script no hay `after()`—.
 */
async function comoPantalla(usuario, handler, metodo, ruta, { cuerpo, form, params, parametros = {}, contexto = null } = {}) {
  const u = await leerUsuario(c, usuario.id);
  const url = new URL(ruta, ORIGEN);
  for (const [k, v] of Object.entries(parametros)) url.searchParams.set(k, String(v));
  const headers = { cookie: cookiesDelUsuario(u, contexto) };
  if (cuerpo !== undefined) headers["content-type"] = "application/json";
  const req = new NextRequest(url, { method: metodo, headers, body: form ?? (cuerpo === undefined ? undefined : JSON.stringify(cuerpo)) });
  let res;
  await conAuditoriaPropia(async () => {
    res = await handler[metodo](req, params ? { params: Promise.resolve(params) } : undefined);
    await flushAuditoria(c, getStore());
  });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}

/** Las filas de una acción sobre una entidad. */
const filas = (accion, entidadId) =>
  c.auditoriaBitacora.findMany({ where: { accion, entidadId: String(entidadId) }, orderBy: { id: "asc" } });
const campos = (fila) => (fila?.cambios ?? []).flatMap((x) => x.campos ?? []);
const motivoDe = (fila) => campos(fila).filter((x) => x.label === "Motivo").map((x) => x.despues);

/**
 * Lo que una herramienta de deshacer podría tocar, contado. Afuera quedan solo
 * `McpConfirmacion` y `McpLlamada`, que la previsualización escribe a propósito.
 */
async function conteo() {
  const [espera, renglonesEspera, pedidos, anulados, detallesProv, comprobantes, lineas, transf, cancelados, detallesPos, porAceptar, bitacora, surtidos, vinculosActivos, pagos] = await Promise.all([
    c.ventaEnEspera.count(),
    c.ventaEnEsperaRenglon.count(),
    c.pedidoProveedor.count(),
    c.pedidoProveedor.count({ where: { estado: "ANULADO" } }),
    c.pedidoProveedorDetalle.count(),
    c.comprobanteProveedor.count(),
    c.comprobanteLinea.count(),
    c.posTransferencia.count(),
    c.posTransferencia.count({ where: { estado: "Cancelado" } }),
    c.posTransferenciaDetalle.count(),
    c.posTransferenciaPorAceptar.count(),
    c.auditoriaBitacora.count(),
    c.codigoProveedorSurtido.count(),
    c.productoCodigoProveedor.count({ where: { activo: true } }),
    c.pagoProveedor.count(),
  ]);
  return { espera, renglonesEspera, pedidos, anulados, detallesProv, comprobantes, lineas, transf, cancelados, detallesPos, porAceptar, bitacora, surtidos, vinculosActivos, pagos };
}

/** Vence la última confirmación de una herramienta, como si hubieran pasado los 10 minutos. */
async function vencerUltima(nombre, usuario) {
  const u = await c.mcpConfirmacion.findFirst({ where: { herramienta: nombre, usuarioId: usuario.id }, orderBy: { id: "desc" } });
  await c.mcpConfirmacion.update({ where: { id: u.id }, data: { venceEn: new Date(Date.now() - 60_000) } });
}

const marca = `ci-deshacer-${Date.now()}`;
let almacen = null;

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const localA = await c.local.create({ data: { nombre: `${marca}-localA`, tipo: "local" } });
  const localB = await c.local.create({ data: { nombre: `${marca}-localB`, tipo: "local" } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  for (const l of [localA, localB]) await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: l.id } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  // Sin PIN de operario: el MCP no tiene, y la ruta de cancelar lo pide donde
  // el local lo exige (la regla es de la ruta, no de la herramienta).
  for (const l of [localA, localB, dep]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false } });

  const DEL_LOCAL = [...new Set([...DEFAULT_PERMISOS_SISTEMA[ENCARGADO], "pos.usar", "pedidos.editar", "pedidos.solicitar", "compras.ver", "compras.crear", "compras.recibir"])];
  const rolLocal = await c.rol.create({ data: { nombre: `${marca}-encargado`, permisos: DEL_LOCAL } });
  const rolDep = await c.rol.create({
    data: { nombre: `${marca}-deposito`, permisos: [...new Set([...DEL_LOCAL, "pos_transferencias.ver", "pos_transferencias.enviar", "transferencias.ver"])] },
  });
  const rolSoloVer = await c.rol.create({ data: { nombre: `${marca}-solo-ver`, permisos: ["compras.ver", "transferencias.ver"] } });
  const usuario = (n, rolId, localId) =>
    c.usuario.create({ data: { nombre: `${marca}-${n}`, email: `${marca}-${n}@ci.local`, passwordHash: "x", rolId, localId, activo: true } });
  const uA = await usuario("encargado-a", rolLocal.id, localA.id);
  const uB = await usuario("encargado-b", rolLocal.id, localB.id);
  const uDep = await usuario("deposito", rolDep.id, dep.id);
  const uVer = await usuario("solo-ver", rolSoloVer.id, localA.id);
  const enDep = { localId: dep.id, esDeposito: true };

  let nCodigo = 0;
  const producto = async (nombre) => {
    nCodigo += 1;
    const base = await c.productoBase.create({
      data: {
        grupoId: grupo.id, creadoEnLocalId: dep.id, nombre: `${nombre} ${marca}`, codigo_barra: `77${Date.now()}`.slice(0, 11) + String(nCodigo).padStart(3, "0"),
        unidad_medida: "unidad", precio_costo: 600, precio_venta: 1000, redondeo_100: false, activo: true,
      },
    });
    const locales = {};
    for (const l of [dep, localA, localB]) {
      const pl = await c.productoLocal.create({ data: { localId: l.id, baseId: base.id, activo: true, precio_costo: 600, precio_venta: 1000 } });
      await c.stockLocal.create({ data: { localId: l.id, productoId: pl.id, cantidad: 1000 } });
      locales[l.id] = pl.id;
    }
    return { baseId: base.id, codigo: base.codigo_barra, locales };
  };
  const yerba = await producto("YERBA");
  const azucar = await producto("AZUCAR");
  const vodkaRojo = await producto("VODKA ROJO");
  const vodkaAzul = await producto("VODKA AZUL");
  const ginRojo = await producto("GIN ROJO");
  const ginAzul = await producto("GIN AZUL");
  const proveedor = await c.proveedor.create({ data: { nombre: `${marca}-Distribuidora`, creadoEnLocalId: dep.id } });
  ok("siembra lista", true);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("1 · descartar_venta_en_espera");
  // ═════════════════════════════════════════════════════════════════════════
  const ventaEnEspera = async (cantidad, mas = []) => {
    const r = await herramienta("armar_carrito_pos", uA, { localId: localA.id, renglones: [{ texto: yerba.codigo, cantidad }, ...mas] });
    requerir("armar_carrito_pos crea la venta en espera", !r.error && r.datos?.ventaEnEspera > 0, r.texto);
    return r.datos.ventaEnEspera;
  };
  {
    const v = await ventaEnEspera(2);
    const antes = await conteo();
    const p = await herramienta("descartar_venta_en_espera", uA, { localId: localA.id, venta: v, motivo: "la clienta se arrepintió" });
    ok("la previsualización contesta, con confirmacionId", !p.error && p.datos?.previsualizacion === true && typeof p.datos?.confirmacionId === "string", p.texto);
    igual("muestra la venta y que no mueve nada", [p.datos?.seDescarta?.numero, /no había movido nada/.test(p.datos?.noSeToca ?? "")], [v, true]);
    igual("y no escribe nada en el ERP", await conteo(), antes);

    // Otro local no la ve: ni eligiendo el local A, ni por número desde el B.
    const ajeno = await herramienta("descartar_venta_en_espera", uB, { localId: localA.id, venta: v });
    ok("el local B no puede elegir el local A", ajeno.error && /permiso|autoriz|local/i.test(ajeno.texto), ajeno.texto);
    const ajeno2 = await herramienta("descartar_venta_en_espera", uB, { localId: localB.id, venta: v });
    ok("y desde su local no la encuentra", ajeno2.error && /ya no est/i.test(ajeno2.texto), ajeno2.texto);
    igual("nada cambió", await conteo(), antes);

    // Cambia entre los dos pasos: la editan desde el chat.
    const ed = await herramienta("editar_venta_en_espera", uA, { localId: localA.id, venta: v, version: 1, agregar: [{ texto: azucar.codigo, cantidad: 1 }] });
    requerir("la venta se edita en el medio", !ed.error, ed.texto);
    const conEdicion = await conteo();
    const cambio = await herramienta("descartar_venta_en_espera", uA, { localId: localA.id, venta: v, motivo: "la clienta se arrepintió", confirmacionId: p.datos.confirmacionId });
    ok("confirmar después de la edición se rechaza", cambio.error && cambio.texto.startsWith(MOTIVO_CONFIRMACION.CAMBIO), cambio.texto);
    igual("y la venta sigue", [await c.ventaEnEspera.count({ where: { id: v } }), await conteo()], [1, conEdicion]);
    const otraVez = await herramienta("descartar_venta_en_espera", uA, { localId: localA.id, venta: v, motivo: "la clienta se arrepintió", confirmacionId: p.datos.confirmacionId });
    ok("ese id ya no sirve", otraVez.error && otraVez.texto === MOTIVO_CONFIRMACION.USADA, otraVez.texto);

    // Vencida.
    const p2 = await herramienta("descartar_venta_en_espera", uA, { localId: localA.id, venta: v });
    await vencerUltima("descartar_venta_en_espera", uA);
    const vencida = await herramienta("descartar_venta_en_espera", uA, { localId: localA.id, venta: v, confirmacionId: p2.datos?.confirmacionId });
    ok("una confirmación vencida no aplica", vencida.error && vencida.texto === MOTIVO_CONFIRMACION.VENCIDA, vencida.texto);
    igual("y la venta sigue", await c.ventaEnEspera.count({ where: { id: v } }), 1);

    // Con otros argumentos que los previsualizados.
    const p3 = await herramienta("descartar_venta_en_espera", uA, { localId: localA.id, venta: v });
    const otros = await herramienta("descartar_venta_en_espera", uA, { localId: localA.id, venta: v, motivo: "otro", confirmacionId: p3.datos?.confirmacionId });
    ok("con otros argumentos no aplica", otros.error && otros.texto === MOTIVO_CONFIRMACION.CAMBIO, otros.texto);

    // La buena.
    const p4 = await herramienta("descartar_venta_en_espera", uA, { localId: localA.id, venta: v });
    const antesDeAplicar = await conteo();
    const a = await herramienta("descartar_venta_en_espera", uA, { localId: localA.id, venta: v, confirmacionId: p4.datos?.confirmacionId });
    ok("confirmar descarta", !a.error && a.datos?.aplicado === true, a.texto);
    const despuesMcp = await conteo();

    // El gemelo, por el botón "Descartar": con dos renglones, como la del MCP
    // después de la edición.
    const g = await ventaEnEspera(5, [{ texto: azucar.codigo, cantidad: 1 }]);
    const gv = await c.ventaEnEspera.findUnique({ where: { id: g } });
    const antesGemelo = await conteo();
    const d = await comoPantalla(uA, R.descartar, "DELETE", `/api/pos-ventas/en-espera/${g}`, { params: { id: String(g) }, parametros: { localId: localA.id, version: gv.version } });
    requerir("el botón descarta el gemelo", d.ok === true, json(d));
    const despuesPantalla = await conteo();
    const delta = (x, y) => Object.fromEntries(Object.keys(x).filter((k) => k !== "bitacora").map((k) => [k, y[k] - x[k]]));
    igual("el MCP deja la base igual que el botón (la venta y sus renglones, nada más)", delta(antesDeAplicar, despuesMcp), delta(antesGemelo, despuesPantalla));
    igual("la venta del MCP ya no está", await c.ventaEnEspera.count({ where: { id: v } }), 0);
    igual("el botón deja UNA fila venta_en_espera.descartar, de pantalla", (await filas("venta_en_espera.descartar", g)).map((f) => f.origen), [null]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("2 · anular_pedido_proveedor");
  // ═════════════════════════════════════════════════════════════════════════
  almacen = await mkdtemp(join(tmpdir(), "ci-deshacer-comprobantes-"));
  await writeFile(join(almacen, NOMBRE_CENTINELA), "");
  process.env[VARIABLE_RUTA] = almacen;
  let nFoto = 0;
  const subirFoto = async (pedidoId, quien = uDep) => {
    const form = new FormData();
    form.append("proveedorId", String(proveedor.id));
    form.append("pedidoId", String(pedidoId));
    nFoto += 1;
    form.append("archivos", new File([Buffer.from([0xff, 0xd8, 0xff, 0xe0, nFoto, 11, (Date.now() + nFoto) % 255])], `remito-${nFoto}.jpg`, { type: "image/jpeg" }));
    const r = await comoPantalla(quien, R.subir, "POST", "/api/compras-proveedor/comprobantes/subir", { form, contexto: enDep });
    requerir("sube la foto del comprobante", r.ok === true, json(r));
    return (await c.comprobanteProveedor.findFirst({ where: { pedidoId }, orderBy: { id: "desc" }, select: { id: true } })).id;
  };
  const pedidoProveedor = async (estado, { creadoEn = dep.id, extra = {} } = {}) => {
    const p = await c.pedidoProveedor.create({
      data: { grupoId: grupo.id, depositoId: dep.id, creadoEnLocalId: creadoEn, proveedorId: proveedor.id, estado, ...extra },
      select: { id: true },
    });
    await c.pedidoProveedorDetalle.create({ data: { pedidoId: p.id, productoLocalId: yerba.locales[dep.id], cantidad: 6, unidad: "UNIDAD", precioCosto: 250 } });
    return p.id;
  };
  /** Lo que anular toca de un pedido: estado, líneas y facturas. */
  const fotoDelPedido = async (id) => {
    const p = await c.pedidoProveedor.findUnique({ where: { id }, select: { estado: true, fechaAnulado: true, _count: { select: { detalles: true } } } });
    const fs = await c.comprobanteProveedor.findMany({ where: { pedidoId: id }, select: { estado: true, _count: { select: { lineas: true, archivos: true } } } });
    return { estado: p.estado, anuladoConFecha: p.fechaAnulado != null, detalles: p._count.detalles, facturas: fs };
  };
  const pagar = async (pedidoId) => {
    const cuenta = await c.cuentaPorPagarProveedor.create({
      data: { grupoId: grupo.id, pedidoProveedorId: pedidoId, proveedorId: proveedor.id, localGastoId: dep.id, total: 1500, creadoPorId: uDep.id },
    });
    await c.pagoProveedor.create({
      data: { cuentaId: cuenta.id, monto: 500, medio: "TRANSFERENCIA", localOrigenId: dep.id, usuarioId: uDep.id, idempotencyKey: `${marca}-pago-${pedidoId}` },
    });
  };
  {
    // El caso del #910: un borrador del depósito, anulado desde el depósito.
    const p = await pedidoProveedor("BORRADOR");
    await subirFoto(p);
    const antes = await conteo();
    const fotoAntes = await fotoDelPedido(p);
    const pv = await herramienta("anular_pedido_proveedor", uDep, { pedido: p, localId: dep.id, motivo: "Mauro lo cargó dos veces" });
    ok("previsualiza con confirmacionId", !pv.error && typeof pv.datos?.confirmacionId === "string", pv.texto);
    igual("dice qué se anula: el pedido, su factura, sin pagos", [pv.datos?.pedido?.numero, pv.datos?.pedido?.estado, pv.datos?.facturasQueSeAnulan?.length, pv.datos?.pedido?.pagosRegistrados], [p, "BORRADOR", 1, 0]);
    igual("y no escribe nada", await conteo(), antes);

    const ajeno = await herramienta("anular_pedido_proveedor", uB, { pedido: p });
    ok("el local B no lo ve (otro local no actúa)", ajeno.error, ajeno.texto);
    const sinPermiso = await herramienta("anular_pedido_proveedor", uVer, { pedido: p });
    ok("sin compras.crear no corre", sinPermiso.error && /permiso/i.test(sinPermiso.texto), sinPermiso.texto);
    igual("nada cambió", await fotoDelPedido(p), fotoAntes);

    // Cambia entre los pasos: le suman una línea.
    await c.pedidoProveedorDetalle.create({ data: { pedidoId: p, productoLocalId: azucar.locales[dep.id], cantidad: 2, unidad: "UNIDAD", precioCosto: 300 } });
    const cambio = await herramienta("anular_pedido_proveedor", uDep, { pedido: p, localId: dep.id, motivo: "Mauro lo cargó dos veces", confirmacionId: pv.datos.confirmacionId });
    ok("con una línea nueva en el medio, se rechaza", cambio.error && cambio.texto.startsWith(MOTIVO_CONFIRMACION.CAMBIO), cambio.texto);
    igual("y el pedido sigue BORRADOR", (await fotoDelPedido(p)).estado, "BORRADOR");

    // Vencida y reenviada.
    const pv2 = await herramienta("anular_pedido_proveedor", uDep, { pedido: p, localId: dep.id, motivo: "Mauro lo cargó dos veces" });
    await vencerUltima("anular_pedido_proveedor", uDep);
    const vencida = await herramienta("anular_pedido_proveedor", uDep, { pedido: p, localId: dep.id, motivo: "Mauro lo cargó dos veces", confirmacionId: pv2.datos?.confirmacionId });
    ok("vencida no aplica", vencida.error && vencida.texto === MOTIVO_CONFIRMACION.VENCIDA, vencida.texto);

    // Aparece un pago entre los pasos: el freno de b30c4df.
    const pv3 = await herramienta("anular_pedido_proveedor", uDep, { pedido: p, localId: dep.id, motivo: "Mauro lo cargó dos veces" });
    const otro = await pedidoProveedor("ENVIADO");
    await pagar(otro);
    const conPago = await herramienta("anular_pedido_proveedor", uDep, { pedido: otro, localId: dep.id });
    ok("uno con pagos se rechaza ya en la previsualización, sin id", conPago.error && /pago registrado/.test(conPago.texto), conPago.texto);
    igual("y queda ENVIADO", (await fotoDelPedido(otro)).estado, "ENVIADO");
    const recibido = await pedidoProveedor("RECIBIDO");
    const rec = await herramienta("anular_pedido_proveedor", uDep, { pedido: recibido, localId: dep.id });
    ok("uno recibido se rechaza sin id", rec.error && /RECIBIDO/.test(rec.texto), rec.texto);
    await pagar(p);
    const pagadoEnElMedio = await herramienta("anular_pedido_proveedor", uDep, { pedido: p, localId: dep.id, motivo: "Mauro lo cargó dos veces", confirmacionId: pv3.datos?.confirmacionId });
    ok("si aparece un pago entre los pasos, se rechaza", pagadoEnElMedio.error && /pago registrado/.test(pagadoEnElMedio.texto), pagadoEnElMedio.texto);
    igual("y no se anuló", (await fotoDelPedido(p)).estado, "BORRADOR");

    // La buena, sobre uno limpio, y su gemelo por el botón.
    const limpio = await pedidoProveedor("BORRADOR");
    await subirFoto(limpio);
    const gemelo = await pedidoProveedor("BORRADOR");
    await subirFoto(gemelo);
    const pv4 = await herramienta("anular_pedido_proveedor", uDep, { pedido: limpio, localId: dep.id, motivo: "Mauro lo cargó dos veces" });
    const a = await herramienta("anular_pedido_proveedor", uDep, { pedido: limpio, localId: dep.id, motivo: "Mauro lo cargó dos veces", confirmacionId: pv4.datos?.confirmacionId });
    ok("confirmar anula, con su factura", !a.error && a.datos?.aplicado === true && a.datos?.facturasAnuladas === 1, a.texto);
    const r = await comoPantalla(uDep, R.anular, "POST", `/api/compras-proveedor/anular/${gemelo}`, { params: { id: String(gemelo) }, cuerpo: {}, contexto: enDep });
    requerir("el botón anula el gemelo", r.ok === true, json(r));
    igual("el MCP deja el pedido igual que el botón", await fotoDelPedido(limpio), await fotoDelPedido(gemelo));
    const reenviada = await herramienta("anular_pedido_proveedor", uDep, { pedido: limpio, localId: dep.id, motivo: "Mauro lo cargó dos veces", confirmacionId: pv4.datos?.confirmacionId });
    ok("reenviar el mismo id no aplica de nuevo", reenviada.error && reenviada.texto === MOTIVO_CONFIRMACION.USADA, reenviada.texto);

    const fm = await filas("pedido.anular", limpio);
    igual("UNA fila pedido.anular, con origen MCP, el usuario y el motivo", [fm.length, fm[0]?.origen, fm[0]?.usuarioId, motivoDe(fm[0])], [1, MCP, uDep.id, ["Mauro lo cargó dos veces"]]);
    const fp = await filas("pedido.anular", gemelo);
    igual("la del botón: una, de pantalla y sin motivo", [fp.length, fp[0]?.origen, motivoDe(fp[0])], [1, null, []]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("3 · cancelar_pedido_deposito");
  // ═════════════════════════════════════════════════════════════════════════
  const pedidoAlDeposito = async (lineas, quien = uA, local = localA) => {
    let posId = null;
    for (const [plId, cantidad] of lineas) {
      const r = await comoPantalla(quien, R.setCantidad, "POST", "/api/pedidos/set-cantidad", { cuerpo: { productoLocalId: plId, cantidad, unidad: "UNIDAD" }, contexto: { localId: local.id, esDeposito: false } });
      requerir("carga una línea del pedido", r.ok === true, json(r));
      posId = r.posId;
    }
    const s = await comoPantalla(quien, R.solicitar, "POST", "/api/pos-transferencias/solicitar", { cuerpo: { posId }, contexto: { localId: local.id, esDeposito: false } });
    requerir("solicita el pedido", s.ok === true, json(s));
    return posId;
  };
  const prepararUna = async (posId) => {
    const linea = await c.posTransferenciaDetalle.findFirst({ where: { posTransferenciaId: posId }, orderBy: { id: "asc" } });
    const e = await comoPantalla(uDep, R.editarLinea, "POST", "/api/pos-transferencias/detalle/editar", { cuerpo: { detalleId: linea.id, preparado: 1, unidadPreparada: "UNIDAD" }, contexto: enDep });
    requerir("el depósito prepara una línea", e.ok === true, json(e));
  };
  const fotoDelPos = async (id) => {
    const p = await c.posTransferencia.findUnique({ where: { id }, select: { estado: true, canceladoAt: true, canceladoPorUserId: true, _count: { select: { detalles: true, porAceptar: true } } } });
    return { estado: p.estado, cancelado: p.canceladoAt != null, porQuien: p.canceladoPorUserId, detalles: p._count.detalles, porAceptar: p._count.porAceptar };
  };
  {
    const pos = await pedidoAlDeposito([[yerba.locales[dep.id], 3], [azucar.locales[dep.id], 5]]);
    // Lo que el chat suma a un pedido ya solicitado queda por aceptar.
    await c.posTransferenciaPorAceptar.create({ data: { posTransferenciaId: pos, productoId: vodkaRojo.locales[dep.id], agregar: 2, unidad: "UNIDAD", usuarioId: uA.id } });
    const antes = await conteo();
    const pv = await herramienta("cancelar_pedido_deposito", uA, { pedido: pos, localId: localA.id, motivo: "lo pidió repetido" });
    ok("previsualiza con confirmacionId", !pv.error && typeof pv.datos?.confirmacionId === "string", pv.texto);
    igual("muestra los dos productos y lo por aceptar que se descarta", [pv.datos?.pedido?.productos?.length, pv.datos?.porAceptarQueSeDescarta?.length], [2, 1]);
    igual("y no escribe nada", await conteo(), antes);
    const sinNumero = await herramienta("cancelar_pedido_deposito", uA, { localId: localA.id });
    ok("sin número vuelve con los candidatos", !sinNumero.error && sinNumero.datos?.pedidoPendiente?.candidatos?.some((x) => x.pedido === pos), sinNumero.texto);

    const ajeno = await herramienta("cancelar_pedido_deposito", uB, { pedido: pos, localId: localB.id });
    ok("el local B no lo encuentra", ajeno.error && /no se encontr/.test(ajeno.texto), ajeno.texto);
    const ajeno2 = await herramienta("cancelar_pedido_deposito", uB, { pedido: pos, localId: localA.id });
    ok("ni puede elegir el local A", ajeno2.error, ajeno2.texto);
    igual("nada cambió", await conteo(), antes);

    // El depósito lo empieza entre los dos pasos.
    await prepararUna(pos);
    const empezado = await herramienta("cancelar_pedido_deposito", uA, { pedido: pos, localId: localA.id, motivo: "lo pidió repetido", confirmacionId: pv.datos.confirmacionId });
    ok("si el depósito lo empezó en el medio, el local no lo cancela", empezado.error && empezado.texto.startsWith(MOTIVO_CONFIRMACION.CAMBIO) && /ya está preparando/.test(empezado.texto), empezado.texto);
    ok("y el texto no pide elegir un local", !/Hace falta indicar el local/.test(empezado.texto), empezado.texto);
    // Lo por aceptar lo descartó el ERP al empezar el depósito
    // (`descartarSiElDepositoEmpezo`), no la herramienta.
    igual("el pedido sigue Solicitado, con sus líneas", await fotoDelPos(pos), { estado: "Solicitado", cancelado: false, porQuien: null, detalles: 2, porAceptar: 0 });
    const otraVez = await herramienta("cancelar_pedido_deposito", uA, { pedido: pos, localId: localA.id });
    ok("previsualizar de nuevo desde el local: rechazo sin id", otraVez.error && /ya está preparando/.test(otraVez.texto), otraVez.texto);

    // Desde el depósito sí, aunque esté empezado: la regla de la ruta.
    const pvDep = await herramienta("cancelar_pedido_deposito", uDep, { pedido: pos, localId: dep.id });
    ok("el depósito lo previsualiza aunque esté empezado", !pvDep.error && pvDep.datos?.pedido?.empezadoPorElDeposito === true, pvDep.texto);
    // Vencida.
    await vencerUltima("cancelar_pedido_deposito", uDep);
    const vencida = await herramienta("cancelar_pedido_deposito", uDep, { pedido: pos, localId: dep.id, confirmacionId: pvDep.datos?.confirmacionId });
    ok("vencida no aplica", vencida.error && vencida.texto === MOTIVO_CONFIRMACION.VENCIDA, vencida.texto);
    const pvDep2 = await herramienta("cancelar_pedido_deposito", uDep, { pedido: pos, localId: dep.id, motivo: "sin stock" });
    const aDep = await herramienta("cancelar_pedido_deposito", uDep, { pedido: pos, localId: dep.id, motivo: "sin stock", confirmacionId: pvDep2.datos?.confirmacionId });
    ok("el depósito lo cancela", !aDep.error && aDep.datos?.aplicado === true, aDep.texto);
    igual("cancelado por el depósito, con sus líneas y sin lo por aceptar", await fotoDelPos(pos), { estado: "Cancelado", cancelado: true, porQuien: uDep.id, detalles: 2, porAceptar: 0 });
    const fd = await filas("pos_transferencia.cancelar", pos);
    igual("UNA fila, origen MCP y el motivo", [fd.length, fd[0]?.origen, motivoDe(fd[0])], [1, MCP, ["sin stock"]]);
    const reenviada = await herramienta("cancelar_pedido_deposito", uDep, { pedido: pos, localId: dep.id, motivo: "sin stock", confirmacionId: pvDep2.datos?.confirmacionId });
    ok("reenviar el mismo id dice que ya se usó", reenviada.error && reenviada.texto === MOTIVO_CONFIRMACION.USADA, reenviada.texto);
    igual("y no deja otra fila", (await filas("pos_transferencia.cancelar", pos)).length, 1);

    // El local, sobre uno sin empezar y con algo por aceptar, contra su
    // gemelo por el botón.
    const mcp = await pedidoAlDeposito([[yerba.locales[dep.id], 4]]);
    const gemelo = await pedidoAlDeposito([[ginRojo.locales[dep.id], 4]], uB, localB);
    await c.posTransferenciaPorAceptar.create({ data: { posTransferenciaId: mcp, productoId: vodkaRojo.locales[dep.id], agregar: 2, unidad: "UNIDAD", usuarioId: uA.id } });
    await c.posTransferenciaPorAceptar.create({ data: { posTransferenciaId: gemelo, productoId: vodkaRojo.locales[dep.id], agregar: 2, unidad: "UNIDAD", usuarioId: uB.id } });
    const pvA = await herramienta("cancelar_pedido_deposito", uA, { pedido: mcp, localId: localA.id });
    igual("la previsualización dice que lo por aceptar se descarta", pvA.datos?.porAceptarQueSeDescarta?.length, 1);
    const aA = await herramienta("cancelar_pedido_deposito", uA, { pedido: mcp, localId: localA.id, confirmacionId: pvA.datos?.confirmacionId });
    ok("el local cancela el suyo sin empezar", !aA.error && aA.datos?.aplicado === true, aA.texto);
    igual("y lo por aceptar se fue, como en la ruta", (await fotoDelPos(mcp)).porAceptar, 0);
    const g = await comoPantalla(uB, R.cancelar, "POST", "/api/pos-transferencias/cancelar", { cuerpo: { posId: gemelo }, contexto: { localId: localB.id, esDeposito: false } });
    requerir("el botón cancela el gemelo", g.ok === true, json(g));
    const fM = await fotoDelPos(mcp);
    const fG = await fotoDelPos(gemelo);
    igual("el MCP deja el pedido igual que el botón", { ...fM, porQuien: fM.porQuien === uA.id }, { ...fG, porQuien: fG.porQuien === uB.id });
    const fl = await filas("pos_transferencia.cancelar", mcp);
    igual("sin motivo: UNA fila MCP sin campo Motivo", [fl.length, fl[0]?.origen, motivoDe(fl[0])], [1, MCP, []]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("4 · borrar_recepcion_preparada");
  // ═════════════════════════════════════════════════════════════════════════
  /** Una recepción preparada desde la factura, con un renglón surtido del proveedor. */
  const recepcionConSurtido = async (codigo, [rojo, azul]) => {
    const p = await pedidoProveedor("ENVIADO", { extra: { nacidoDeFactura: true } });
    await c.pedidoProveedorDetalle.deleteMany({ where: { pedidoId: p } });
    const comprobanteId = await subirFoto(p);
    // El renglón del papel, como lo deja el lector: un código que el proveedor
    // usa para dos variedades.
    const linea = await c.comprobanteLinea.create({
      data: { comprobanteId, orden: 1, textoCrudo: `${codigo} SURTIDO X 12`, codigoProveedor: codigo, cantidad: 12, netoUnitario: 1000, subtotalImpreso: 12000 },
    });
    // Un vínculo de código que la división va a dar de baja.
    const vinculo = await c.productoCodigoProveedor.create({ data: { grupoId: grupo.id, productoBaseId: rojo.baseId, proveedorId: proveedor.id, codigoInterno: codigo, descripcionProveedor: "SURTIDO" } });
    const d = await herramienta("dividir_renglon_recepcion", uDep, { lineaId: linea.id, partes: [{ productoId: rojo.baseId, cantidad: 6 }, { productoId: azul.baseId, cantidad: 6 }], localId: dep.id });
    requerir("se divide el renglón", !d.error, d.texto);
    const surtido = await c.codigoProveedorSurtido.findFirst({ where: { creadoPorLineaId: linea.id } });
    requerir("la división anotó el surtido", surtido != null, "sin surtido");
    return { pedidoId: p, comprobanteId, lineaId: linea.id, surtidoId: surtido.id, vinculoId: vinculo.id };
  };
  const fotoDelComprobante = async ({ pedidoId, comprobanteId, lineaId, surtidoId, vinculoId }) => {
    const s = await c.codigoProveedorSurtido.findUnique({ where: { id: surtidoId } });
    const vinculos = await c.productoCodigoProveedor.findMany({ where: { id: vinculoId }, select: { activo: true } });
    return {
      comprobante: await c.comprobanteProveedor.count({ where: { id: comprobanteId } }),
      lineas: await c.comprobanteLinea.count({ where: { comprobanteId } }),
      lineaDelPapel: await c.comprobanteLinea.count({ where: { id: lineaId } }),
      pedido: (await c.pedidoProveedor.findUnique({ where: { id: pedidoId }, select: { estado: true } })).estado,
      detallesDelPedido: await c.pedidoProveedorDetalle.count({ where: { pedidoId } }),
      surtidoSigue: s != null,
      surtidoApuntaA: s ? (s.creadoPorLineaId === lineaId ? "el renglón" : "otro") : null,
      vinculosDeBaja: vinculos.filter((v) => !v.activo).length,
    };
  };
  {
    const r = await recepcionConSurtido(`SV${nCodigo}`, [vodkaRojo, vodkaAzul]);
    const antes = await conteo();
    const fotoAntes = await fotoDelComprobante(r);
    const pv = await herramienta("borrar_recepcion_preparada", uDep, { recepcion: r.pedidoId, localId: dep.id, motivo: "foto equivocada" });
    ok("previsualiza con confirmacionId", !pv.error && typeof pv.datos?.confirmacionId === "string", pv.texto);
    // Desde la tanda 6: borrar deshace la división antes, y la previsualización lo dice.
    const deshace = pv.datos?.divisionesQueSeDeshacen ?? "";
    ok("dice qué división se deshace antes de borrar", /se deshace la división de 1 renglón/.test(deshace) && /en 2 partes/.test(deshace), deshace);
    ok("y qué le pasa al surtido y al vínculo", /se borra, porque nació con la división/.test(deshace) && /vuelve a estar activo el vínculo/.test(deshace), deshace);
    ok("ya no avisa de ningún huérfano", !/huérfano/.test(pv.texto), pv.texto);
    ok("el aviso va también en el mensaje", pv.datos?.mensaje?.includes(deshace), pv.datos?.mensaje);
    igual("y no escribe nada", await conteo(), antes);
    console.log(`    aviso: ${deshace}`);

    const ajeno = await herramienta("borrar_recepcion_preparada", uB, { recepcion: r.pedidoId, localId: localB.id });
    ok("el local B no ve la recepción", ajeno.error, ajeno.texto);
    igual("nada cambió", await fotoDelComprobante(r), fotoAntes);

    // Cambia entre los pasos: alguien deshace la división (la ruta de siempre).
    const deshacer = await herramienta("deshacer_division_renglon", uDep, { lineaId: r.lineaId, localId: dep.id });
    requerir("se deshace la división en el medio", !deshacer.error, deshacer.texto);
    const conCambio = await conteo();
    const cambio = await herramienta("borrar_recepcion_preparada", uDep, { recepcion: r.pedidoId, localId: dep.id, motivo: "foto equivocada", confirmacionId: pv.datos.confirmacionId });
    ok("con la división deshecha en el medio, se rechaza", cambio.error && cambio.texto.startsWith(MOTIVO_CONFIRMACION.CAMBIO), cambio.texto);
    igual("y no se borró nada", await conteo(), conCambio);

    // Vencida.
    const pv2 = await herramienta("borrar_recepcion_preparada", uDep, { recepcion: r.pedidoId, localId: dep.id });
    ok("sin la división, ya no dice que deshace nada", !pv2.error && pv2.datos?.divisionesQueSeDeshacen === undefined, pv2.texto);
    await vencerUltima("borrar_recepcion_preparada", uDep);
    const vencida = await herramienta("borrar_recepcion_preparada", uDep, { recepcion: r.pedidoId, localId: dep.id, confirmacionId: pv2.datos?.confirmacionId });
    ok("vencida no aplica", vencida.error && vencida.texto === MOTIVO_CONFIRMACION.VENCIDA, vencida.texto);

    // De una compra RECIBIDA: el freno de b30c4df.
    const recibida = await pedidoProveedor("ENVIADO");
    const cRecibida = await subirFoto(recibida);
    await c.pedidoProveedor.update({ where: { id: recibida }, data: { estado: "RECIBIDO" } });
    const antesRec = await conteo();
    const rec = await herramienta("borrar_recepcion_preparada", uDep, { recepcion: recibida, localId: dep.id });
    ok("el comprobante de una compra recibida se rechaza sin id", rec.error && !/confirmacionId/.test(rec.texto), rec.texto);
    igual("y sigue ahí", [await c.comprobanteProveedor.count({ where: { id: cRecibida } }), await conteo()], [1, antesRec]);
    // Se recibe entre los dos pasos.
    const otra = await pedidoProveedor("ENVIADO");
    const cOtra = await subirFoto(otra);
    const pv3 = await herramienta("borrar_recepcion_preparada", uDep, { recepcion: otra, localId: dep.id });
    await c.pedidoProveedor.update({ where: { id: otra }, data: { estado: "RECIBIDO" } });
    const recibidaEnElMedio = await herramienta("borrar_recepcion_preparada", uDep, { recepcion: otra, localId: dep.id, confirmacionId: pv3.datos?.confirmacionId });
    ok("si se recibe entre los pasos, se rechaza", recibidaEnElMedio.error && recibidaEnElMedio.texto.startsWith(MOTIVO_CONFIRMACION.CAMBIO), recibidaEnElMedio.texto);
    igual("y el comprobante sigue", await c.comprobanteProveedor.count({ where: { id: cOtra } }), 1);

    // Dos comprobantes: candidatos, y no toca nada.
    const dos = await pedidoProveedor("ENVIADO");
    await subirFoto(dos);
    await subirFoto(dos);
    const antesDos = await conteo();
    const amb = await herramienta("borrar_recepcion_preparada", uDep, { recepcion: dos, localId: dep.id });
    igual("con dos comprobantes vuelve con los dos candidatos, sin id", [amb.error, amb.datos?.comprobantePendiente?.candidatos?.length, amb.datos?.confirmacionId], [false, 2, undefined]);
    igual("y no toca nada", await conteo(), antesDos);

    // La buena, con división y surtido, contra su gemelo por el tacho.
    const m = await recepcionConSurtido(`SM${nCodigo}`, [vodkaRojo, vodkaAzul]);
    const g = await recepcionConSurtido(`SG${nCodigo}`, [ginRojo, ginAzul]);
    const pv4 = await herramienta("borrar_recepcion_preparada", uDep, { recepcion: m.pedidoId, localId: dep.id, motivo: "foto equivocada" });
    const a = await herramienta("borrar_recepcion_preparada", uDep, { recepcion: m.pedidoId, localId: dep.id, motivo: "foto equivocada", confirmacionId: pv4.datos?.confirmacionId });
    ok("confirmar borra, y dice que antes deshizo la división", !a.error && a.datos?.aplicado === true && a.datos?.divisionesDeshechas === 1 && /Antes se deshizo la división de 1 renglón/.test(a.datos?.mensaje ?? ""), a.texto);
    const t = await comoPantalla(uDep, R.borrar, "DELETE", `/api/compras-proveedor/comprobantes/borrar/${g.comprobanteId}`, { params: { id: String(g.comprobanteId) }, contexto: enDep });
    requerir("el tacho borra el gemelo", t.ok === true, json(t));
    igual("el tacho también deshizo la división, y cuenta los productos del papel", [t.divisionesDeshechas, t.lineas, /Antes se deshizo la división de 1 renglón/.test(t.queHacer ?? "")], [1, 1, true]);
    const fM = await fotoDelComprobante(m);
    igual("el MCP deja la base igual que el tacho", fM, await fotoDelComprobante(g));
    igual("lo que la previsualización dijo: el comprobante y sus renglones se van, el surtido que nació con la división también, y el vínculo vuelve a estar activo",
      [fM.comprobante, fM.lineas, fM.lineaDelPapel, fM.surtidoSigue, fM.vinculosDeBaja], [0, 0, 0, false, 0]);
    const fb = await filas("comprobante.borrar", m.comprobanteId);
    igual("UNA fila comprobante.borrar, origen MCP y el motivo", [fb.length, fb[0]?.origen, motivoDe(fb[0])], [1, MCP, ["foto equivocada"]]);
    const fdd = await filas("comprobante.deshacer_division", m.comprobanteId);
    igual("y UNA de deshacer la división, MCP, sin repetir el motivo, con el surtido y el vínculo",
      [fdd.length, fdd[0]?.origen, motivoDe(fdd[0]), campos(fdd[0]).some((x) => x.label.startsWith("Surtido ") && x.despues === null), campos(fdd[0]).some((x) => x.label === `Vínculo de código #${m.vinculoId}` && x.despues === "Activo")],
      [1, MCP, [], true, true]);
    igual("el producto del papel, una sola vez en la fila del borrado (sin las partes)", campos(fb[0]).filter((x) => x.label.startsWith("Producto ")).length, 1);
    const reenviada = await herramienta("borrar_recepcion_preparada", uDep, { recepcion: m.pedidoId, localId: dep.id, motivo: "foto equivocada", confirmacionId: pv4.datos?.confirmacionId });
    ok("reenviar el mismo id dice que ya se usó", reenviada.error && reenviada.texto === MOTIVO_CONFIRMACION.USADA, reenviada.texto);
    igual("y no deja otra fila", (await filas("comprobante.borrar", m.comprobanteId)).length, 1);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("5 · el ciclo de vida del surtido al deshacer (tanda 6)");
  // ═════════════════════════════════════════════════════════════════════════
  //
  // Una sola función deshace (`deshacerLaDivision`): la usan la herramienta
  // deshacer_division_renglon, el DELETE de dividir-renglon (el botón) y el
  // borrado de la recepción (el tacho y borrar_recepcion_preparada).
  {
    /** Un renglón del papel con este código, en una recepción nueva o en un comprobante dado. */
    const renglon = async (codigo, { comprobanteId = null, orden = 1 } = {}) => {
      let pedidoId = null;
      if (comprobanteId == null) {
        pedidoId = await pedidoProveedor("ENVIADO", { extra: { nacidoDeFactura: true } });
        await c.pedidoProveedorDetalle.deleteMany({ where: { pedidoId } });
        comprobanteId = await subirFoto(pedidoId);
      } else {
        pedidoId = (await c.comprobanteProveedor.findUnique({ where: { id: comprobanteId }, select: { pedidoId: true } })).pedidoId;
      }
      const l = await c.comprobanteLinea.create({
        data: { comprobanteId, orden, textoCrudo: `${codigo} SURTIDO X 12`, codigoProveedor: codigo, cantidad: 12, netoUnitario: 1000, subtotalImpreso: 12000 },
      });
      return { pedidoId, comprobanteId, lineaId: l.id };
    };
    const vinculo = (codigo, prod, activo = true) =>
      c.productoCodigoProveedor.create({ data: { grupoId: grupo.id, productoBaseId: prod.baseId, proveedorId: proveedor.id, codigoInterno: codigo, descripcionProveedor: "SURTIDO", activo } });
    const dividir = async (lineaId, [a, b]) => {
      const d = await herramienta("dividir_renglon_recepcion", uDep, { lineaId, partes: [{ productoId: a.baseId, cantidad: 6 }, { productoId: b.baseId, cantidad: 6 }], localId: dep.id });
      requerir(`se divide el renglón ${lineaId}`, !d.error, d.texto);
    };
    const deshacerConLaHerramienta = async (lineaId) => {
      const r = await herramienta("deshacer_division_renglon", uDep, { lineaId, localId: dep.id });
      requerir(`la herramienta deshace el renglón ${lineaId}`, !r.error, r.texto);
      return r;
    };
    const deshacerConElBoton = async (lineaId) => {
      const r = await comoPantalla(uDep, R.dividir, "DELETE", "/api/compras-proveedor/comprobantes/dividir-renglon", { cuerpo: { lineaId }, contexto: enDep });
      requerir(`el botón deshace el renglón ${lineaId}`, r.ok === true, json(r));
      return r;
    };
    const surtidoDe = (codigo) => c.codigoProveedorSurtido.findFirst({ where: { proveedorId: proveedor.id, codigoInterno: codigo } });
    const activo = async (id) => (await c.productoCodigoProveedor.findUnique({ where: { id }, select: { activo: true } })).activo;
    /** El renglón y sus partes, como está. */
    const fotoDelRenglon = async (lineaId) => {
      const l = await c.comprobanteLinea.findUnique({ where: { id: lineaId }, select: { divididoEn: true } });
      const partes = await c.comprobanteLinea.findMany({ where: { divididaDeId: lineaId }, select: { id: true, productoLocalId: true, cantidad: true }, orderBy: { id: "asc" } });
      return { dividido: l?.divididoEn != null, partes: partes.map((p) => [p.id, p.productoLocalId, String(p.cantidad)]) };
    };
    /** Cómo machea hoy la próxima factura con este código: la cascada de vínculo de la conciliación. */
    const machea = async (codigo) => {
      const contexto = await cargarContexto(c, { grupoId: grupo.id, localId: dep.id, proveedorId: proveedor.id });
      const r = buscarProductoDeLaLinea({ linea: { codigoProveedor: codigo, descripcion: `${codigo} SURTIDO X 12` }, contexto });
      return { origen: r.origen, productos: (r.candidatos ?? []).map((x) => Number(x.productoBaseId)).sort((a, b) => a - b) };
    };

    // Un vínculo de código solo machea con un producto del proveedor
    // (`productoDelProveedorWhere`): sin esto la cascada no ve ninguno y
    // "machea como antes" compararía nada contra nada.
    await c.productoBase.updateMany({ where: { id: { in: [vodkaRojo, vodkaAzul, ginRojo, ginAzul].map((p) => p.baseId) } }, data: { proveedor_id: proveedor.id } });

    // ── A · el código YA ERA surtido antes de dividir ─────────────────────
    const cA = `PA${nCodigo++}`;
    const vA = await vinculo(cA, vodkaRojo); // aprendido después del surtido: lo apaga la división
    // Uno por código (es único): los que la división no toca son de otros códigos,
    // uno dado de baja a mano y uno activo.
    const vAMano = await vinculo(`${cA}M`, ginRojo, false);
    const vOtro = await vinculo(`${cA}X`, ginAzul);
    const previo = await c.codigoProveedorSurtido.create({
      data: { grupoId: grupo.id, proveedorId: proveedor.id, codigoInterno: cA, candidatos: [vodkaRojo.baseId, vodkaAzul.baseId], creadoPorLineaId: null, vinculosDesactivados: [] },
    });
    const macheaAntesA = await machea(cA);
    const rA = await renglon(cA);
    await dividir(rA.lineaId, [vodkaRojo, vodkaAzul]);
    igual("A · dividir sobre un surtido existente apaga el vínculo y LO ANOTA", [await activo(vA.id), (await surtidoDe(cA))?.vinculosDesactivados], [false, [vA.id]]);
    const dA = await deshacerConLaHerramienta(rA.lineaId);
    const sA = await surtidoDe(cA);
    igual("A · al deshacer el vínculo apagado vuelve; el surtido queda (existía antes), sin vínculos anotados",
      [await activo(vA.id), sA?.id, sA?.creadoPorLineaId, sA?.vinculosDesactivados], [true, previo.id, null, []]);
    igual("A · los vínculos que la división no tocó quedan como estaban", [await activo(vAMano.id), await activo(vOtro.id)], [false, true]);
    igual("A · la herramienta lo cuenta", [dA.datos?.surtido?.borrado, dA.datos?.surtido?.vinculosReactivados], [false, [vA.id]]);
    const fA = (await filas("comprobante.deshacer_division", rA.comprobanteId)).at(-1);
    ok("A · la Bitácora registra el vínculo reactivado y que el surtido existía antes",
      campos(fA).some((x) => x.label === `Vínculo de código #${vA.id}` && x.antes === "De baja" && x.despues === "Activo") &&
        campos(fA).some((x) => x.label === `Surtido ${cA}` && /existía antes de dividir/.test(x.despues ?? "")),
      json(campos(fA)));
    igual("A · la siguiente factura con ese código machea como antes de dividir", await machea(cA), macheaAntesA);

    // ── B · dos renglones de dos recepciones comparten el surtido ─────────
    const cB = `PB${nCodigo++}`;
    const vB = await vinculo(cB, ginRojo);
    const macheaAntesB = await machea(cB);
    const b1 = await renglon(cB);
    const b2 = await renglon(cB);
    await dividir(b1.lineaId, [ginRojo, ginAzul]);
    await dividir(b2.lineaId, [ginRojo, ginAzul]);
    const sB = await surtidoDe(cB);
    igual("B · antes de dividir machea por el código, al gin rojo; dividido, como surtido",
      [macheaAntesB.productos, macheaAntesB.origen !== "SURTIDO", (await machea(cB)).origen], [[ginRojo.baseId], true, "SURTIDO"]);
    igual("B · el surtido nació con la primera división y anota el vínculo", [sB?.creadoPorLineaId, sB?.vinculosDesactivados, await activo(vB.id)], [b1.lineaId, [vB.id], false]);
    const fotoB2 = await fotoDelRenglon(b2.lineaId);
    const dB1 = await deshacerConElBoton(b1.lineaId);
    igual("B · deshacer uno con el botón NO borra el surtido que usa el otro, ni reactiva el vínculo",
      [(await surtidoDe(cB))?.id, (await surtidoDe(cB))?.vinculosDesactivados, await activo(vB.id), dB1.surtido?.sigueUsandolo], [sB.id, [vB.id], false, [b2.lineaId]]);
    igual("B · el otro renglón no cambia", await fotoDelRenglon(b2.lineaId), fotoB2);
    igual("B · y el deshecho quedó sin partes", await fotoDelRenglon(b1.lineaId), { dividido: false, partes: [] });
    const fB1 = (await filas("comprobante.deshacer_division", b1.comprobanteId)).at(-1);
    ok("B · la Bitácora dice que el surtido sigue porque lo usa el otro renglón", campos(fB1).some((x) => x.label === `Surtido ${cB}` && x.despues?.includes(`lo sigue usando el renglón ${b2.lineaId}`)), json(campos(fB1)));
    await deshacerConLaHerramienta(b2.lineaId);
    igual("B · deshacer el último borra el surtido que nació con la división y reactiva el vínculo", [await surtidoDe(cB), await activo(vB.id)], [null, true]);
    const fB2 = (await filas("comprobante.deshacer_division", b2.comprobanteId)).at(-1);
    ok("B · y la Bitácora registra la baja del surtido y el vínculo reactivado",
      campos(fB2).some((x) => x.label === `Surtido ${cB}` && x.despues === null) && campos(fB2).some((x) => x.label === `Vínculo de código #${vB.id}` && x.despues === "Activo"),
      json(campos(fB2)));
    igual("B · la siguiente factura con ese código machea como antes de dividir", await machea(cB), macheaAntesB);

    // ── C · borrar recepciones con renglones divididos ────────────────────
    // X e Y comparten el surtido; Z tiene dos renglones con el mismo código.
    const cC = `PC${nCodigo++}`;
    const vC = await vinculo(cC, vodkaAzul);
    const macheaAntesC = await machea(cC);
    const x = await renglon(cC);
    const y = await renglon(cC);
    await dividir(x.lineaId, [vodkaRojo, vodkaAzul]);
    await dividir(y.lineaId, [vodkaRojo, vodkaAzul]);
    const sC = await surtidoDe(cC);
    const fotoY = await fotoDelRenglon(y.lineaId);

    // X por el tacho de la pantalla: su división se deshace; el surtido lo sigue usando Y.
    const tX = await comoPantalla(uDep, R.borrar, "DELETE", `/api/compras-proveedor/comprobantes/borrar/${x.comprobanteId}`, { params: { id: String(x.comprobanteId) }, contexto: enDep });
    requerir("C · el tacho borra X", tX.ok === true, json(tX));
    igual("C · borrar X por la pantalla deshace su división; el surtido y el vínculo siguen porque Y lo usa",
      [tX.divisionesDeshechas, await c.comprobanteLinea.count({ where: { comprobanteId: x.comprobanteId } }), (await surtidoDe(cC))?.id, await activo(vC.id)], [1, 0, sC.id, false]);
    igual("C · Y no cambia", await fotoDelRenglon(y.lineaId), fotoY);
    igual("C · la Bitácora: UNA fila de borrar y UNA de deshacer para X", [(await filas("comprobante.borrar", x.comprobanteId)).length, (await filas("comprobante.deshacer_division", x.comprobanteId)).length], [1, 1]);

    // Y por borrar_recepcion_preparada: ya nadie usa el surtido.
    const pvY = await herramienta("borrar_recepcion_preparada", uDep, { recepcion: y.pedidoId, localId: dep.id, motivo: "se cargó dos veces" });
    ok("C · la previsualización de Y dice que el surtido se borra y el vínculo vuelve",
      /se borra, porque nació con la división/.test(pvY.datos?.divisionesQueSeDeshacen ?? "") && /vuelve a estar activo/.test(pvY.datos?.divisionesQueSeDeshacen ?? ""), pvY.texto);
    const aY = await herramienta("borrar_recepcion_preparada", uDep, { recepcion: y.pedidoId, localId: dep.id, motivo: "se cargó dos veces", confirmacionId: pvY.datos?.confirmacionId });
    ok("C · borrar_recepcion_preparada borra Y", !aY.error && aY.datos?.divisionesDeshechas === 1, aY.texto);
    igual("C · sin surtido huérfano y sin vínculos de baja", [await surtidoDe(cC), await activo(vC.id)], [null, true]);
    const fbY = await filas("comprobante.borrar", y.comprobanteId);
    const fdY = await filas("comprobante.deshacer_division", y.comprobanteId);
    igual("C · Bitácora de Y: una de borrar con el motivo, una de deshacer sin repetirlo", [fbY.length, motivoDe(fbY[0]), fdY.length, motivoDe(fdY[0]), fdY[0]?.origen], [1, ["se cargó dos veces"], 1, [], MCP]);
    igual("C · la siguiente factura con ese código machea como antes de dividir", await machea(cC), macheaAntesC);

    // Z: dos renglones con el mismo código en el MISMO comprobante.
    const cZ = `PZ${nCodigo++}`;
    const vZ = await vinculo(cZ, ginAzul);
    const macheaAntesZ = await machea(cZ);
    const z1 = await renglon(cZ);
    const z2 = await renglon(cZ, { comprobanteId: z1.comprobanteId, orden: 2 });
    await dividir(z1.lineaId, [ginRojo, ginAzul]);
    await dividir(z2.lineaId, [ginRojo, ginAzul]);
    const pvZ = await herramienta("borrar_recepcion_preparada", uDep, { recepcion: z1.pedidoId, localId: dep.id });
    ok("C · con dos renglones del mismo comprobante, la previsualización cuenta los dos y dice que el surtido se borra",
      /se deshacen las divisiones de 2 renglones/.test(pvZ.datos?.divisionesQueSeDeshacen ?? "") && /se borra, porque nació con la división/.test(pvZ.datos?.divisionesQueSeDeshacen ?? ""), pvZ.texto);
    const aZ = await herramienta("borrar_recepcion_preparada", uDep, { recepcion: z1.pedidoId, localId: dep.id, confirmacionId: pvZ.datos?.confirmacionId });
    ok("C · y lo borra", !aZ.error && aZ.datos?.divisionesDeshechas === 2, aZ.texto);
    igual("C · sin surtido huérfano y sin vínculos de baja", [await surtidoDe(cZ), await activo(vZ.id), (await filas("comprobante.deshacer_division", z1.comprobanteId)).length], [null, true, 2]);
    igual("C · la siguiente factura con ese código machea como antes de dividir", await machea(cZ), macheaAntesZ);

    // Ningún surtido del proveedor apunta a un renglón que ya no existe.
    const nacidos = await c.codigoProveedorSurtido.findMany({ where: { proveedorId: proveedor.id, creadoPorLineaId: { not: null } }, select: { codigoInterno: true, creadoPorLineaId: true } });
    const vivos = new Set((await c.comprobanteLinea.findMany({ where: { id: { in: nacidos.map((s) => s.creadoPorLineaId) } }, select: { id: true } })).map((l) => l.id));
    igual("ningún surtido huérfano en todo el proveedor", nacidos.filter((s) => !vivos.has(s.creadoPorLineaId)).map((s) => s.codigoInterno), []);
  }
} catch (e) {
  fallas.push(`[excepción] ${e.stack || e.message}`);
  console.error(e);
} finally {
  if (almacen) await rm(almacen, { recursive: true, force: true }).catch(() => {});
  // Las ubicaciones de esta prueba (de esta corrida y de las anteriores),
  // apagadas: el MCP recorre las primeras 30 por nombre, y las "ci-…" que
  // quedan activas tapan "Local 1" en las pruebas sin local de
  // `scripts/mcp/probarMcpContraBase.mjs`.
  await c.local.updateMany({ where: { nombre: { startsWith: "ci-deshacer-" }, activo: true }, data: { activo: false } }).catch(() => {});
  await c.$disconnect();
}

console.log(`\nAfirmaciones que pasaron: ${pasadas}`);
console.log(`${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const x of fallas) console.log(`  ✗ ${x}`);
  process.exit(1);
}
process.exit(0);
