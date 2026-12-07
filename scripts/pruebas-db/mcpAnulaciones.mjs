// LAS CUATRO HERRAMIENTAS DE ANULAR CON COMPENSACIÓN DEL MCP, CONTRA POSTGRES
// (tanda 7 del relevamiento, 2026-12-05).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/mcpAnulaciones.mjs
//
// ── QUÉ SE PRUEBA ──────────────────────────────────────────────────────────
//
// anular_venta, cancelar_transferencia, deshacer_lista_proveedor y
// deshacer_conteo (`lib/mcp/herramientasAnulacion.js`), corridas por
// `ejecutarHerramienta` —lo mismo que corre el servidor MCP— como usuarios con
// roles de verdad. Por cada una:
//
//   · la previsualización no escribe nada en las tablas del ERP (se cuentan
//     filas y se suman stock y costos) y dice lo mismo que la pantalla (se
//     compara contra el GET que abre el panel, llamado como la pantalla);
//   · confirmar deja la base igual que el botón: contra un gemelo deshecho por
//     la misma ruta llamada como la pantalla, o contra lo que la vista previa
//     de la ruta dice que va a escribir;
//   · si el estado cambia entre los dos pasos, se rechaza y no cambia nada;
//   · una confirmación vencida o reenviada no aplica;
//   · lo prohibido —venta con remito, turno cerrado sin permiso, cierre en
//     preparación, transferencia con recepción cargada, lista cerrada, control
//     terminado, motivo faltante— vuelve sin confirmacionId y sin cambios;
//   · un local no actúa sobre otro;
//   · la Bitácora: las filas que la ruta escribe en su transacción quedan UNA
//     vez, con origen MCP y el motivo una sola vez.
//
// Y la sección 5: el arreglo de cancelar_pedido_deposito, que ofrecía
// confirmar en un local que exige PIN de operario aunque la ruta lo rechazara.
//
// Lo que NO se ve acá: las filas de Bitácora que escribe el flush del
// interceptor en `after()` —"transferencia.cancelar" y los costos de la lista—,
// que fuera de un pedido de Next no corre (lo dice
// `lib/auditoria/origenEnLaBitacora.test.mjs`).
//
// La siembra —grupo, ubicaciones, roles, usuarios, productos, turnos, el
// remito enviado— va directo, como en `bitacoraCompleta.mjs` y
// `frenosDeReversion.mjs`. Cada OPERACIÓN va por su ruta o por su herramienta:
// las ventas por `pos-ventas/crear`, el cierre por `turnos/cerrar`, la lista
// por procesar_lista_precios, los conteos por contar_stock.
//
// NO se corre contra producción: `clientePrisma.mjs` en ESCRITURA exige host
// local y NODE_ENV distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";
import { presentacionDeLaFicha } from "../lib/presentacionDeLaFicha.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
const jwt = (await import("jsonwebtoken")).default;
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-mcp-anulaciones-0123456789abcdef";
const { NextRequest } = await import("next/server");

const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { ejecutarHerramienta, herramientasDeLaConexion } = await import("../../lib/mcp/servidorMcp.js");
const { HERRAMIENTAS_ESCRITURA } = await import("../../lib/mcp/herramientasEscritura.js");
const { TEXTO_PIN_DEL_OPERARIO } = await import("../../lib/mcp/herramientasDeshacer.js");
const { renglonesDelPanelDeAnular } = await import("../../lib/mcp/anulacionDelChat.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { MOTIVO_CONFIRMACION } = await import("../../lib/mcp/confirmaciones.js");
const { DEFAULT_PERMISOS_SISTEMA, ENCARGADO } = await import("../../lib/rbac/systemRoles.js");
const { firmarTokenOperador, OperadorCookie } = await import("../../lib/operador.js");
const { itemCrearPayload } = await import("../../lib/pos-ventas/payloadVenta.js");
const { normalizarCodigo } = await import("../../lib/proveedores/listas/normalizarCodigo.js");
const { crearProductoVendible, abrirTurnoDePrueba, crearOperadorDeCaja } = await import("./fixturePos.mjs");

const R = {
  vender: await import("../../app/api/pos-ventas/crear/route.js"),
  cerrarTurno: await import("../../app/api/pos-ventas/turnos/cerrar/route.js"),
  cierreIniciar: await import("../../app/api/pos-ventas/cierres/iniciar/route.js"),
  anularVenta: await import("../../app/api/pos-ventas/venta/[id]/anular/route.js"),
  cancelar: await import("../../app/api/transferencias/cancelar/route.js"),
  guardarRecepcion: await import("../../app/api/transferencias/guardar-recepcion/route.js"),
  revertir: await import("../../app/api/proveedores/listas/[id]/revertir/route.js"),
  finalizar: await import("../../app/api/proveedores/listas/[id]/finalizar/route.js"),
  conteos: await import("../../app/api/stock_locales/control/conteos/route.js"),
  terminar: await import("../../app/api/stock_locales/control/terminar/route.js"),
  setCantidad: await import("../../app/api/pedidos/set-cantidad/route.js"),
  solicitar: await import("../../app/api/pos-transferencias/solicitar/route.js"),
};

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

/** Una ruta como la llama la pantalla, con la cookie de sesión del usuario y la Bitácora volcada a mano. */
async function comoPantalla(usuario, handler, metodo, ruta, { cuerpo, params, parametros = {}, contexto = null } = {}) {
  const u = await leerUsuario(c, usuario.id);
  const url = new URL(ruta, ORIGEN);
  for (const [k, v] of Object.entries(parametros)) url.searchParams.set(k, String(v));
  const headers = { cookie: cookiesDelUsuario(u, contexto) };
  if (cuerpo !== undefined) headers["content-type"] = "application/json";
  const req = new NextRequest(url, { method: metodo, headers, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
  let res;
  await conAuditoriaPropia(async () => {
    res = await handler[metodo](req, params ? { params: Promise.resolve(params) } : undefined);
    await flushAuditoria(c, getStore());
  });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}

/** La caja: una ruta del POS con la sesión firmada y la cookie del operario. */
async function comoLaCaja(handler, metodo, ruta, cookie, cuerpo) {
  const req = new NextRequest(new URL(ruta, ORIGEN), { method: metodo, headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(cuerpo ?? {}) });
  let res;
  await conAuditoriaPropia(async () => {
    res = await handler[metodo](req);
    await flushAuditoria(c, getStore());
  });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}

const filas = (accion, entidadId) =>
  c.auditoriaBitacora.findMany({ where: { accion, entidadId: String(entidadId) }, orderBy: { id: "asc" } });
const campos = (fila) => (fila?.cambios ?? []).flatMap((x) => x.campos ?? []);
const motivoDe = (fila) => campos(fila).filter((x) => x.label === "Motivo").map((x) => x.despues);

async function vencerUltima(nombre, usuario) {
  const u = await c.mcpConfirmacion.findFirst({ where: { herramienta: nombre, usuarioId: usuario.id }, orderBy: { id: "desc" } });
  await c.mcpConfirmacion.update({ where: { id: u.id }, data: { venceEn: new Date(Date.now() - 60_000) } });
}

const marca = `ci-anular-${Date.now()}`;
let nClave = 0;
const clave = () => `${marca}-${(nClave += 1)}`;

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const localA = await c.local.create({ data: { nombre: `${marca}-localA`, tipo: "local" } });
  const localB = await c.local.create({ data: { nombre: `${marca}-localB`, tipo: "local" } });
  const localPin = await c.local.create({ data: { nombre: `${marca}-localPin`, tipo: "local" } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  const nuestros = [localA.id, localB.id, localPin.id, dep.id];
  for (const l of [localA, localB, localPin]) await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: l.id } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  for (const l of [localA, localB, localPin, dep]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false } });

  const DEL_LOCAL = [
    ...new Set([
      ...DEFAULT_PERMISOS_SISTEMA[ENCARGADO],
      "pos.usar", "pedidos.editar", "pedidos.solicitar",
      "ventas.corregir_completa", "transferencias.ver", "transferencias.cancelar", "transferencias.recibir",
      "proveedores.listas", "productos.ver", "productos.editar", "stock.control.contar",
    ]),
  ].filter((p) => p !== "ventas.corregir_turno_cerrado");
  const rolLocal = await c.rol.create({ data: { nombre: `${marca}-encargado`, permisos: DEL_LOCAL } });
  const rolAdmin = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const usuario = (n, rolId, localId) =>
    c.usuario.create({ data: { nombre: `${marca}-${n}`, email: `${marca}-${n}@ci.local`, passwordHash: "x", rolId, localId, activo: true } });
  const uA = await usuario("encargado-a", rolLocal.id, localA.id);
  const uB = await usuario("encargado-b", rolLocal.id, localB.id);
  const uP = await usuario("encargado-pin", rolLocal.id, localPin.id);
  const uAdmin = await usuario("admin", rolAdmin.id, localA.id);
  ok("el encargado no tiene el permiso de turno cerrado", !DEL_LOCAL.includes("ventas.corregir_turno_cerrado"));

  // La caja de A: la cuenta del admin con la cookie del operario, como la firma
  // `bitacoraCompleta.mjs`.
  const firmar = (u, localId) =>
    jwt.sign({ id: u.id, nombre: u.nombre, email: u.email, rolId: u.rolId, rolNombre: null, permisos: ["*"], esDuenoLocal: false, localId, esDeposito: false }, process.env.AUTH_SECRET, { expiresIn: "1h" });
  const conPin = (u, op, localId) => `erpazul_sesion=${firmar(u, localId)}; ${OperadorCookie.nombre}=${firmarTokenOperador({ operadorId: op.id, nombre: op.nombre, localId })}`;
  const cajaNueva = async (n) => {
    const op = await crearOperadorDeCaja(c, { localId: localA.id, nombre: `${marca}-op${n}` });
    const turno = await abrirTurnoDePrueba(c, { localId: localA.id, vendedorId: uAdmin.id, operadorId: op.id, montoInicial: 10000 });
    return { op, turno, cookie: conPin(uAdmin, op, localA.id) };
  };

  let nCodigo = 0;
  const producto = async (nombre, locales = [localA, localB, localPin, dep], stock = 100) => {
    nCodigo += 1;
    const base = await c.productoBase.create({
      data: {
        grupoId: grupo.id, creadoEnLocalId: dep.id, nombre: `${nombre} ${marca}`, codigo_barra: `78${Date.now()}`.slice(0, 10) + String(nCodigo).padStart(3, "0"),
        unidad_medida: "unidad", precio_costo: 600, precio_venta: 1000, redondeo_100: false, activo: true,
      },
    });
    const pl = {};
    for (const l of locales) {
      const p = await c.productoLocal.create({ data: { localId: l.id, baseId: base.id, nombre: base.nombre, activo: true, precio_costo: 600, precio_venta: 1000 } });
      await c.stockLocal.create({ data: { localId: l.id, productoId: p.id, cantidad: stock } });
      pl[l.id] = p.id;
    }
    return { baseId: base.id, nombre: base.nombre, codigo: base.codigo_barra, pl };
  };
  const stockDe = async (localId, plId) => {
    const s = await c.stockLocal.findFirst({ where: { localId, productoId: plId } });
    return { cantidad: Number(s?.cantidad ?? 0), enTransito: Number(s?.enTransito ?? 0) };
  };

  /** Lo que una anulación podría tocar, contado y sumado. */
  async function foto() {
    const [anuladas, correcciones, cuentas, puntos, canceladas, stock, costos, costosLocal, conteosVivos, conteos, auditoriaStock, bitacora, turnos, importaciones] = await Promise.all([
      c.venta.count({ where: { anuladaEn: { not: null } } }),
      c.ventaCorreccion.count(),
      c.movimientoCuenta.count(),
      c.clientePuntoMovimiento.count(),
      c.transferencia.count({ where: { estado: "Cancelada" } }),
      c.stockLocal.aggregate({ where: { localId: { in: nuestros } }, _sum: { cantidad: true, enTransito: true } }),
      c.productoBase.aggregate({ where: { grupoId: grupo.id }, _sum: { precio_costo: true, precio_venta: true } }),
      c.productoLocal.aggregate({ where: { localId: { in: nuestros } }, _sum: { precio_costo: true, precio_venta: true } }),
      c.conteoControlStock.count({ where: { borradoEn: null } }),
      c.conteoControlStock.count(),
      c.auditoriaStock.count(),
      c.auditoriaBitacora.count(),
      c.turno.aggregate({ where: { localId: { in: nuestros } }, _sum: { montoEsperadoEfectivo: true, diferenciaEfectivo: true } }),
      c.importacionListaProveedor.findMany({ where: { grupoId: grupo.id }, select: { id: true, estado: true }, orderBy: { id: "asc" } }),
    ]);
    return JSON.parse(JSON.stringify({ anuladas, correcciones, cuentas, puntos, canceladas, stock: stock._sum, costos: costos._sum, costosLocal: costosLocal._sum, conteosVivos, conteos, auditoriaStock, bitacora, turnos: turnos._sum, importaciones }));
  }

  const yerba = await producto("YERBA", [localA, localB, localPin, dep], 1000);
  ok("siembra lista", true);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("1 · anular_venta");
  // ═════════════════════════════════════════════════════════════════════════
  const caja1 = await cajaNueva(1);
  const vender = async (caja, cantidad, extra = {}) => {
    const r = await comoLaCaja(R.vender, "POST", "/api/pos-ventas/crear", caja.cookie, {
      clientTxnId: clave(), localId: localA.id, clienteId: null, turnoId: caja.turno.id, formaPago: "efectivo",
      esFiado: false, descuento: 0, descuentoPorPuntos: 0, puntosCanje: 0,
      items: [itemCrearPayload({ productoBaseId: yerba.baseId, nombre: "Yerba", precio: 1000, cantidad, precioCosto: 600 })],
      ...extra,
    });
    requerir(`vende ${cantidad} de yerba`, r.ok === true, `${r.status} ${r.error ?? ""}`);
    const id = r.ventaId ?? r.venta?.id;
    return c.venta.findUnique({ where: { id }, select: { id: true, numero: true, version: true } });
  };
  const ventaComoEsta = async (id) =>
    JSON.parse(JSON.stringify(await c.venta.findUnique({ where: { id }, select: { anuladaEn: true, motivoAnulacion: true, version: true, total: true } })));
  const previaDeLaPantalla = (u, ventaId) => comoPantalla(u, R.anularVenta, "GET", `/api/pos-ventas/venta/${ventaId}/anular`, { params: { id: String(ventaId) } });

  {
    const v1 = await vender(caja1, 2);
    const gemela = await vender(caja1, 2);
    const antes = await foto();
    const p = await herramienta("anular_venta", uA, { localId: localA.id, venta: v1.numero, motivo: "se cobró dos veces" });
    ok("la previsualización contesta, con confirmacionId", !p.error && p.datos?.previsualizacion === true && typeof p.datos?.confirmacionId === "string", p.texto);
    const pantalla = await previaDeLaPantalla(uA, v1.id);
    igual("dice lo mismo que el panel de la pantalla", p.datos?.alAnular, renglonesDelPanelDeAnular(pantalla));
    ok("con el efectivo que baja del turno", (p.datos?.alAnular ?? []).includes("El efectivo esperado de la caja BAJA $ 2.000,00."), json(p.datos?.alAnular));
    igual("el stock que vuelve y la cuenta corriente", [p.datos?.stockQueVuelve, /No toca ninguna cuenta corriente/.test(p.datos?.cuentaCorriente ?? "")], [[{ producto: "Yerba", cantidad: 2 }], true]);
    igual("y no escribe nada en el ERP", await foto(), antes);

    // Otro local: ni eligiendo A, ni buscando el número desde B.
    const ajeno = await herramienta("anular_venta", uB, { localId: localA.id, venta: v1.numero, motivo: "x" });
    ok("el local B no puede elegir el local A", ajeno.error && /permiso|autoriz|local/i.test(ajeno.texto), ajeno.texto);
    const ajeno2 = await herramienta("anular_venta", uB, { localId: localB.id, venta: v1.numero, motivo: "x" });
    ok("y desde su local no la encuentra", ajeno2.error && /No hay una venta con el ticket/.test(ajeno2.texto), ajeno2.texto);

    // Sin motivo: lo dice y no da confirmacionId.
    const sinMotivo = await herramienta("anular_venta", uA, { localId: localA.id, venta: v1.numero });
    ok("sin motivo: rechazo sin confirmacionId", sinMotivo.error && /Falta el motivo/.test(sinMotivo.texto) && !/confirmacionId":"/.test(sinMotivo.texto), sinMotivo.texto);
    igual("nada cambió", await foto(), antes);

    const stockAntes = await stockDe(localA.id, yerba.pl[localA.id]);
    const r = await herramienta("anular_venta", uA, { localId: localA.id, venta: v1.numero, motivo: "se cobró dos veces", confirmacionId: p.datos.confirmacionId });
    ok("confirmar anula", !r.error && r.datos?.aplicado === true, r.texto);
    const stockMcp = await stockDe(localA.id, yerba.pl[localA.id]);
    igual("el stock vuelve: +2", stockMcp.cantidad - stockAntes.cantidad, 2);

    // El gemelo, con el botón.
    const vg = await c.venta.findUnique({ where: { id: gemela.id }, select: { version: true } });
    const b = await comoPantalla(uA, R.anularVenta, "POST", `/api/pos-ventas/venta/${gemela.id}/anular`, { params: { id: String(gemela.id) }, cuerpo: { motivo: "se cobró dos veces", version: vg.version } });
    igual("el botón anula el gemelo", [b.status, b.ok], [200, true]);
    igual("y el stock vuelve lo mismo", (await stockDe(localA.id, yerba.pl[localA.id])).cantidad - stockMcp.cantidad, 2);
    const a1 = await ventaComoEsta(v1.id);
    const a2 = await ventaComoEsta(gemela.id);
    igual("las dos ventas quedan iguales (motivo, versión, total)", [a1.motivoAnulacion, a1.version, a1.total, a1.anuladaEn != null], [a2.motivoAnulacion, a2.version, a2.total, a2.anuladaEn != null]);
    const corr = async (id) => (await c.ventaCorreccion.findMany({ where: { ventaId: id }, select: { tipo: true, motivo: true, versionAntes: true, versionDespues: true } }));
    igual("con la misma corrección registrada", await corr(v1.id), await corr(gemela.id));

    const fb = await filas("venta.anular", v1.id);
    igual("UNA fila venta.anular, con origen MCP, el usuario y el motivo una vez", [fb.length, fb[0]?.origen, fb[0]?.usuarioId, motivoDe(fb[0])], [1, MCP, uA.id, ["se cobró dos veces"]]);
    const fg = await filas("venta.anular", gemela.id);
    igual("la del botón: una, de pantalla", [fg.length, fg[0]?.origen], [1, null]);

    const otra = await herramienta("anular_venta", uA, { localId: localA.id, venta: v1.numero, motivo: "se cobró dos veces", confirmacionId: p.datos.confirmacionId });
    ok("reenviar el confirmacionId no aplica", otra.error && /ya se usó/.test(otra.texto), otra.texto);
    const yaAnulada = await herramienta("anular_venta", uA, { localId: localA.id, venta: v1.numero, motivo: "otra vez" });
    ok("una ya anulada: rechazo sin confirmacionId", yaAnulada.error && /ya está anulada/.test(yaAnulada.texto), yaAnulada.texto);
  }

  // Vencida.
  {
    const v = await vender(caja1, 1);
    const p = await herramienta("anular_venta", uA, { localId: localA.id, venta: v.numero, motivo: "prueba" });
    requerir("previsualiza", !!p.datos?.confirmacionId, p.texto);
    await vencerUltima("anular_venta", uA);
    const antes = await foto();
    const r = await herramienta("anular_venta", uA, { localId: localA.id, venta: v.numero, motivo: "prueba", confirmacionId: p.datos.confirmacionId });
    ok("una confirmación vencida no aplica", r.error && /venci/i.test(r.texto), r.texto);
    igual("y no cambia nada", await foto(), antes);
  }

  // Cambia entre los dos pasos: el turno se cierra. Y el turno cerrado.
  {
    const v = await vender(caja1, 3);
    const p = await herramienta("anular_venta", uA, { localId: localA.id, venta: v.numero, motivo: "la caja cerró en el medio" });
    requerir("previsualiza con el turno abierto", !!p.datos?.confirmacionId && p.datos?.turnoCerrado === false, p.texto);
    const cierre = await comoLaCaja(R.cerrarTurno, "POST", "/api/pos-ventas/turnos/cerrar", caja1.cookie, { turnoId: caja1.turno.id, montoRealEfectivo: 15000 });
    requerir("el turno se cierra por su ruta", cierre.ok === true, json(cierre));
    const antes = await foto();
    const r = await herramienta("anular_venta", uA, { localId: localA.id, venta: v.numero, motivo: "la caja cerró en el medio", confirmacionId: p.datos.confirmacionId });
    ok("confirmar con el turno ya cerrado se rechaza", r.error && r.texto.includes(MOTIVO_CONFIRMACION.CAMBIO), r.texto);
    igual("sin cambios", await foto(), antes);

    const sinPermiso = await herramienta("anular_venta", uA, { localId: localA.id, venta: v.numero, motivo: "turno cerrado" });
    ok("turno cerrado sin el permiso: rechazo sin confirmacionId", sinPermiso.error && /turno cerrado|ya está cerrado/i.test(sinPermiso.texto) && !/"confirmacionId"/.test(sinPermiso.texto), sinPermiso.texto);
    igual("sin cambios", await foto(), antes);

    const conPermiso = await herramienta("anular_venta", uAdmin, { localId: localA.id, venta: v.numero, motivo: "turno cerrado" });
    ok("con el permiso previsualiza, con el turno cerrado", !conPermiso.error && conPermiso.datos?.turnoCerrado === true && !!conPermiso.datos?.cierreDelTurnoOriginal, conPermiso.texto);
    const pantalla = await previaDeLaPantalla(uAdmin, v.id);
    igual("y dice lo mismo que el panel (el cierre de ESE turno)", conPermiso.datos?.alAnular, renglonesDelPanelDeAnular(pantalla));
    ok("con el esperado que baja de X a Y", (conPermiso.datos?.alAnular ?? []).some((x) => /Su efectivo esperado BAJA \$ 3\.000,00: de/.test(x)), json(conPermiso.datos?.alAnular));
    // Hasta el 2026-12-05 esto afirmaba que la previsualización no decía nada
    // de Tesorería (el hallazgo de la tanda 7). Ahora lo dice cuando la caja
    // está verificada; ésta no lo está, así que no hay aviso. El caso con
    // verificación es `anulacionPuntosTesoreria.mjs`.
    igual("Tesorería: caja sin verificar, sin aviso", [conPermiso.datos?.verificadaPorTesoreria, pantalla.tesoreria, (conPermiso.datos?.alAnular ?? []).some((x) => /Tesorería/.test(x))], [null, null, false]);
    const turnoAntes = await c.turno.findUnique({ where: { id: caja1.turno.id }, select: { montoEsperadoEfectivo: true, diferenciaEfectivo: true } });
    const r2 = await herramienta("anular_venta", uAdmin, { localId: localA.id, venta: v.numero, motivo: "turno cerrado", confirmacionId: conPermiso.datos.confirmacionId });
    ok("confirmar anula", !r2.error && r2.datos?.aplicado === true, r2.texto);
    const turnoDespues = await c.turno.findUnique({ where: { id: caja1.turno.id }, select: { montoEsperadoEfectivo: true, diferenciaEfectivo: true } });
    const c0 = pantalla.cierreDelTurnoOriginal;
    igual("el ajuste va al turno original: el esperado y la diferencia que dijo la previa", [Number(turnoAntes.montoEsperadoEfectivo), Number(turnoDespues.montoEsperadoEfectivo), Number(turnoDespues.diferenciaEfectivo)], [c0.esperadoAntes, c0.esperadoDespues, c0.diferenciaDespues]);
  }

  // Fiada: la cuenta corriente. Con remito: rechazo.
  const caja2 = await cajaNueva(2);
  const cliente = await c.cliente.create({ data: { grupoId: grupo.id, localId: localA.id, nombre: `${marca}-Ana` } });
  let ventaConRemito = null;
  {
    const v = await vender(caja2, 2, { esFiado: true, clienteId: cliente.id, formaPago: "FIADO" });
    const p = await herramienta("anular_venta", uA, { localId: localA.id, venta: v.numero, motivo: "fiado por error" });
    igual("la previsualización dice la cuenta corriente y los puntos", [p.datos?.cuentaCorriente, p.datos?.puntos], [`La deuda de ${cliente.nombre} en cuenta corriente baja $ 2.000,00 (se le acredita la venta).`, ["No toca puntos: la venta no sumó ni usó puntos."]]);
    const cuentas = await c.movimientoCuenta.count({ where: { clienteId: cliente.id } });
    const puntos = await c.clientePuntoMovimiento.count();
    const r = await herramienta("anular_venta", uA, { localId: localA.id, venta: v.numero, motivo: "fiado por error", confirmacionId: p.datos.confirmacionId });
    ok("confirmar anula", !r.error && r.datos?.aplicado === true, r.texto);
    const credito = await c.movimientoCuenta.findMany({ where: { clienteId: cliente.id, ventaId: v.id, direccion: "CREDITO" } });
    igual("la cuenta corriente recibe el crédito por el total", [await c.movimientoCuenta.count({ where: { clienteId: cliente.id } }) - cuentas, credito.map((m) => Number(m.monto))], [1, [2000]]);
    igual("y los puntos no se tocan", await c.clientePuntoMovimiento.count(), puntos);
  }
  {
    ventaConRemito = await vender(caja2, 4);
    const t = await c.transferencia.create({ data: { origenId: localA.id, destinoId: localB.id, estado: "Enviada", creadaPor: uAdmin.id, ventaId: ventaConRemito.id } });
    await c.transferenciaDetalle.create({
      data: { transferenciaId: t.id, productoId: yerba.pl[localB.id], cantidad: 4, unidadEnviada: "UNIDAD", ...(await presentacionDeLaFicha(c, yerba.pl[localB.id])) },
    });
    await c.stockLocal.updateMany({ where: { localId: localA.id, productoId: yerba.pl[localA.id] }, data: { enTransito: { increment: 4 } } });
    ventaConRemito.remito = t.id;
    const antes = await foto();
    const p = await herramienta("anular_venta", uA, { localId: localA.id, venta: ventaConRemito.numero, motivo: "con remito" });
    ok("una venta con remito: rechazo que dice cancelar la transferencia", p.error && new RegExp(`remito #${t.id}`).test(p.texto) && /cancelar_transferencia/.test(p.texto) && !/"confirmacionId"/.test(p.texto), p.texto);
    igual("sin cambios", await foto(), antes);
  }

  // Cierre en preparación.
  {
    const caja3 = await cajaNueva(3);
    const v = await vender(caja3, 1);
    const ini = await comoLaCaja(R.cierreIniciar, "POST", "/api/pos-ventas/cierres/iniciar", caja3.cookie, { turnoId: caja3.turno.id, desgloseCambio: {} });
    if (ini.ok === true) {
      const antes = await foto();
      const p = await herramienta("anular_venta", uA, { localId: localA.id, venta: v.numero, motivo: "en cierre" });
      ok("con el cierre en preparación: rechazo sin confirmacionId", p.error && /corte de cierre/.test(p.texto) && !/"confirmacionId"/.test(p.texto), p.texto);
      igual("sin cambios", await foto(), antes);
    } else {
      ok("el cierre en dos tiempos se inicia por su ruta", false, json(ini));
    }
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("2 · cancelar_transferencia");
  // ═════════════════════════════════════════════════════════════════════════
  // Un remito de B a A con dos renglones: uno vuelve, el otro es de un producto
  // que el origen no tiene. Hasta la tanda 8 (2026-12-07) la ruta lo salteaba en
  // silencio; ahora lo crea en el origen con el alta de la recepción y vuelve.
  // Un producto distinto por remito: así cada cancelación crea su propia fila y
  // la del MCP y la del botón se pueden comparar.
  const faltantes = [];
  const remito = async ({ origen = localB, destino = localA, cantidad = 5, conFaltante = true } = {}) => {
    const t = await c.transferencia.create({ data: { origenId: origen.id, destinoId: destino.id, estado: "Enviada", creadaPor: uAdmin.id } });
    await c.transferenciaDetalle.create({
      data: { transferenciaId: t.id, productoId: yerba.pl[destino.id], cantidad, unidadEnviada: "UNIDAD", ...(await presentacionDeLaFicha(c, yerba.pl[destino.id])) },
    });
    await c.stockLocal.updateMany({ where: { localId: origen.id, productoId: yerba.pl[origen.id] }, data: { cantidad: { decrement: cantidad }, enTransito: { increment: cantidad } } });
    if (conFaltante) {
      const soloEnA = await producto(`SOLO EN A ${faltantes.length + 1}`, [localA]);
      faltantes.push(soloEnA);
      t.soloEnA = soloEnA;
      await c.transferenciaDetalle.create({
        data: { transferenciaId: t.id, productoId: soloEnA.pl[localA.id], cantidad: 3, unidadEnviada: "UNIDAD", ...(await presentacionDeLaFicha(c, soloEnA.pl[localA.id])) },
      });
    }
    return t;
  };
  const enElOrigen = async (soloEnA) => {
    const pl = await c.productoLocal.findUnique({ where: { localId_baseId: { localId: localB.id, baseId: soloEnA.baseId } }, select: { id: true } });
    return pl ? stockDe(localB.id, pl.id) : null;
  };
  const estadoDe = async (id) => (await c.transferencia.findUnique({ where: { id }, select: { estado: true } })).estado;
  {
    const t = await remito();
    const gemelo = await remito();
    const antes = await foto();
    const p = await herramienta("cancelar_transferencia", uA, { transferencia: t.id, motivo: "se cargó en el local equivocado" });
    ok("la previsualización contesta, con confirmacionId", !p.error && typeof p.datos?.confirmacionId === "string", p.texto);
    const pantalla = await comoPantalla(uA, R.cancelar, "GET", "/api/transferencias/cancelar", { parametros: { id: t.id } });
    igual("los efectos son los del panel de la pantalla", p.datos?.efectos, pantalla.efectos);
    igual("dice qué vuelve al origen, el que se crea incluido", p.datos?.vuelvenAlOrigen, [{ producto: yerba.nombre, unidades: 5 }, { producto: t.soloEnA.nombre, unidades: 3 }]);
    igual("el producto que falta en el origen ya no se saltea: se crea", (p.datos?.seCreanEnElOrigen ?? []).map((x) => [x.producto, x.unidades]), [[t.soloEnA.nombre, 3]]);
    igual("no queda ningún renglón salteado", p.datos?.renglonesQueSeSaltean, []);
    ok("avisándolo", /se crean ahí/.test(p.datos?.avisoCreados ?? ""), json(p.datos));
    ok("y la vista previa de la pantalla también lo lista", (pantalla.efectos ?? []).some((e) => e.startsWith(`${t.soloEnA.nombre}: el producto no existe en el origen: se crea`)), json(pantalla.efectos));
    igual("con su renglón aparte", (pantalla.renglonesQueSeCrean ?? []).map((x) => [x.producto, x.unidades, x.crea]), [[t.soloEnA.nombre, 3, "PRODUCTO"]]);
    igual("y no escribe nada en el ERP", await foto(), antes);

    // Un local que no participa no lo ve.
    const ajeno = await herramienta("cancelar_transferencia", uP, { transferencia: t.id, motivo: "x" });
    ok("un local ajeno no lo encuentra (ni le cuenta cómo está)", ajeno.error && /No encontré el remito/.test(ajeno.texto) && !/Enviada/.test(ajeno.texto), ajeno.texto);
    const sinMotivo = await herramienta("cancelar_transferencia", uA, { transferencia: t.id });
    ok("sin motivo: rechazo sin confirmacionId", sinMotivo.error && /Falta el motivo/.test(sinMotivo.texto) && !/"confirmacionId"/.test(sinMotivo.texto), sinMotivo.texto);
    igual("nada cambió", await foto(), antes);

    const origenAntes = await stockDe(localB.id, yerba.pl[localB.id]);
    const r = await herramienta("cancelar_transferencia", uA, { transferencia: t.id, motivo: "se cargó en el local equivocado", confirmacionId: p.datos.confirmacionId });
    ok("confirmar cancela", !r.error && r.datos?.aplicado === true, r.texto);
    const origenMcp = await stockDe(localB.id, yerba.pl[localB.id]);
    igual("el origen recupera 5 y libera el tránsito", [origenMcp.cantidad - origenAntes.cantidad, origenMcp.enTransito - origenAntes.enTransito], [5, -5]);
    const b = await comoPantalla(uA, R.cancelar, "POST", "/api/transferencias/cancelar", { cuerpo: { transferenciaId: gemelo.id, motivo: "se cargó en el local equivocado" } });
    igual("el botón cancela el gemelo", [b.status, b.ok], [200, true]);
    const origenBoton = await stockDe(localB.id, yerba.pl[localB.id]);
    igual("y mueve exactamente lo mismo", [origenBoton.cantidad - origenMcp.cantidad, origenBoton.enTransito - origenMcp.enTransito], [5, -5]);
    const tt = async (id) => c.transferencia.findUnique({ where: { id }, select: { estado: true, motivoCancelacion: true } });
    igual("los dos quedan Cancelada con el mismo motivo", await tt(t.id), await tt(gemelo.id));
    igual("el renglón que faltaba no movió nada en A, el destino", await stockDe(localA.id, t.soloEnA.pl[localA.id]), { cantidad: 100, enTransito: 0 });
    igual("y en B, el origen, se creó y volvieron las 3, por el chat y por el botón", [await enElOrigen(t.soloEnA), await enElOrigen(gemelo.soloEnA)], [{ cantidad: 3, enTransito: 0 }, { cantidad: 3, enTransito: 0 }]);
    const otra = await herramienta("cancelar_transferencia", uA, { transferencia: t.id, motivo: "se cargó en el local equivocado", confirmacionId: p.datos.confirmacionId });
    ok("reenviar el confirmacionId no aplica", otra.error && /ya se usó/.test(otra.texto), otra.texto);
    const yaCancelada = await herramienta("cancelar_transferencia", uA, { transferencia: t.id, motivo: "otra vez" });
    ok("uno ya cancelado: rechazo sin confirmacionId", yaCancelada.error && /Ya está cancelada/.test(yaCancelada.texto), yaCancelada.texto);
  }
  // Cambia entre los dos pasos: el destino carga lo recibido.
  {
    const t = await remito({ conFaltante: false });
    const p = await herramienta("cancelar_transferencia", uA, { transferencia: t.id, motivo: "no llegó" });
    requerir("previsualiza", !!p.datos?.confirmacionId, p.texto);
    const det = await c.transferenciaDetalle.findFirst({ where: { transferenciaId: t.id } });
    const g = await comoPantalla(uA, R.guardarRecepcion, "POST", "/api/transferencias/guardar-recepcion", { cuerpo: { transferenciaId: t.id, items: [{ id: det.id, recibido: 2, motivoPrincipal: "Faltante" }] }, contexto: { localId: localA.id, esDeposito: false } });
    requerir("el destino carga lo recibido por la pantalla", g.ok === true, json(g));
    const antes = await foto();
    const r = await herramienta("cancelar_transferencia", uA, { transferencia: t.id, motivo: "no llegó", confirmacionId: p.datos.confirmacionId });
    ok("confirmar después de cargar la recepción se rechaza", r.error && r.texto.includes(MOTIVO_CONFIRMACION.CAMBIO), r.texto);
    igual("sin cambios", await foto(), antes);
    // Cargar lo recibido por la pantalla pasa el remito a "Recibiendo". Desde la
    // tanda 8 (2026-12-07) Recibiendo se cancela si todo lo guardado es 0; con
    // algo recibido, el rechazo sale por CON_RECEPCION.
    const conRecepcion = await herramienta("cancelar_transferencia", uA, { transferencia: t.id, motivo: "no llegó" });
    ok("con recepción cargada: rechazo sin confirmacionId", conRecepcion.error && /ya tiene cantidades recibidas cargadas/.test(conRecepcion.texto) && !/"confirmacionId"/.test(conRecepcion.texto), conRecepcion.texto);
    // Y a un local ajeno no le cuenta en qué estado está: la ruta mira el
    // estado ANTES que el alcance, así que acá lo diría si la herramienta no
    // mirara el alcance primero.
    const ajeno = await herramienta("cancelar_transferencia", uP, { transferencia: t.id, motivo: "x" });
    ok("un local ajeno no ve el estado de un remito que no es suyo", ajeno.error && /No encontré el remito/.test(ajeno.texto) && !/Recibiendo/.test(ajeno.texto), ajeno.texto);
    igual("y sigue recibiéndose, con lo cargado",[await estadoDe(t.id), Number((await c.transferenciaDetalle.findFirst({ where: { transferenciaId: t.id } })).recibido)], ["Recibiendo", 2]);
  }
  // Lo guardado en 0 no impide cancelar desde el chat (tanda 8, 2026-12-07).
  {
    const t = await remito({ conFaltante: false });
    const det = await c.transferenciaDetalle.findFirst({ where: { transferenciaId: t.id } });
    const g = await comoPantalla(uA, R.guardarRecepcion, "POST", "/api/transferencias/guardar-recepcion", { cuerpo: { transferenciaId: t.id, items: [{ id: det.id, recibido: 0, motivoPrincipal: "Faltante" }] }, contexto: { localId: localA.id, esDeposito: false } });
    requerir("el destino guarda todo en 0 por la pantalla", g.ok === true, json(g));
    const p = await herramienta("cancelar_transferencia", uA, { transferencia: t.id, motivo: "no llegó nada" });
    ok("en Recibiendo con todo en 0 previsualiza con confirmacionId", !p.error && typeof p.datos?.confirmacionId === "string", p.texto);
    const r = await herramienta("cancelar_transferencia", uA, { transferencia: t.id, motivo: "no llegó nada", confirmacionId: p.datos?.confirmacionId });
    ok("y confirmar lo cancela", !r.error && r.datos?.aplicado === true, r.texto);
    igual("queda Cancelada", await estadoDe(t.id), "Cancelada");
  }
  // Vencida.
  {
    const t = await remito({ conFaltante: false });
    const p = await herramienta("cancelar_transferencia", uA, { transferencia: t.id, motivo: "prueba" });
    await vencerUltima("cancelar_transferencia", uA);
    const antes = await foto();
    const r = await herramienta("cancelar_transferencia", uA, { transferencia: t.id, motivo: "prueba", confirmacionId: p.datos.confirmacionId });
    ok("una confirmación vencida no aplica", r.error && /venci/i.test(r.texto), r.texto);
    igual("y no cambia nada", await foto(), antes);
  }
  // El remito de una venta: cancela y anula la venta, como la ruta.
  {
    const t = ventaConRemito.remito;
    const p = await herramienta("cancelar_transferencia", uA, { transferencia: t, motivo: "la venta interna fue un error" });
    igual("la previsualización dice que anula el ticket", [p.datos?.revierteVenta, p.datos?.venta?.ticket], [true, ventaConRemito.numero]);
    const antes = await stockDe(localA.id, yerba.pl[localA.id]);
    const r = await herramienta("cancelar_transferencia", uA, { transferencia: t, motivo: "la venta interna fue un error", confirmacionId: p.datos.confirmacionId });
    ok("confirmar cancela y anula", !r.error && r.datos?.aplicado === true && r.datos?.ventaAnulada?.ticket === ventaConRemito.numero, r.texto);
    const despues = await stockDe(localA.id, yerba.pl[localA.id]);
    igual("el stock vuelve al local que vendió y se libera el tránsito", [despues.cantidad - antes.cantidad, despues.enTransito - antes.enTransito], [4, -4]);
    ok("la venta queda anulada", (await ventaComoEsta(ventaConRemito.id)).anuladaEn != null);
    const fv = await filas("venta.anular", ventaConRemito.id);
    igual("UNA fila venta.anular con origen MCP y el motivo una vez", [fv.length, fv[0]?.origen, motivoDe(fv[0])], [1, MCP, ["la venta interna fue un error"]]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("3 · deshacer_lista_proveedor");
  // ═════════════════════════════════════════════════════════════════════════
  const prov = await c.proveedor.create({
    data: {
      nombre: `${marca}-Distribuidora`, creadoEnLocalId: localA.id,
      listaAumentoEsperadoMinPct: 0, listaAumentoEsperadoMaxPct: 10, listaRecargoPct: 0, listaImpuestoAdicionalPct: 0, listaImpuestosDefinidos: true,
    },
  });
  const deLista = async (clave2, codigo) => {
    const p = await c.productoBase.create({
      data: { grupoId: grupo.id, creadoEnLocalId: localA.id, proveedor_id: prov.id, nombre: `${clave2} ${marca}`, precio_costo: 1000, precio_venta: 1300, margen: 30, unidad_medida: "unidad" },
    });
    await c.productoCodigoProveedor.create({ data: { grupoId: grupo.id, productoBaseId: p.id, proveedorId: prov.id, codigoInterno: normalizarCodigo(codigo), activo: true, origenAlta: "VINCULACION_MANUAL" } });
    await c.productoLocal.create({ data: { localId: localA.id, baseId: p.id, precio_costo: 1000, precio_venta: 1300 } });
    return p;
  };
  const L1 = await deLista("Aceite", "A100");
  const L2 = await deLista("Arroz", "A200");
  const L3 = await deLista("Azucar", "A300");
  const precios = async (p) => {
    const b = await c.productoBase.findUnique({ where: { id: p.id } });
    const l = await c.productoLocal.findFirst({ where: { baseId: p.id, localId: localA.id } });
    return [Number(b.precio_costo), Number(b.precio_venta), Number(l.precio_costo), Number(l.precio_venta)];
  };
  const LISTA = {
    localId: localA.id, proveedor: prov.nombre, fecha: "2026-12-05",
    renglones: [
      { codigoProveedor: "A100", descripcion: "ACEITE", precio: 1050 },
      { codigoProveedor: "A200", descripcion: "ARROZ", precio: 1050 },
      { codigoProveedor: "A300", descripcion: "AZUCAR", precio: 1050 },
    ],
  };
  const pl = await herramienta("procesar_lista_precios", uA, LISTA);
  requerir("procesar_lista_precios previsualiza", !!pl.datos?.confirmacionId, pl.texto);
  const al = await herramienta("procesar_lista_precios", uA, { ...LISTA, confirmacionId: pl.datos.confirmacionId, aprobados: "todos" });
  requerir("y aplica la lista", !al.error && al.datos?.aplicado === true, al.texto);
  const lista = (await c.importacionListaProveedor.findFirst({ where: { grupoId: grupo.id, proveedorId: prov.id }, orderBy: { id: "desc" } })).id;
  const aplicado = await precios(L1);
  ok("la lista subió el costo de los tres", aplicado[0] === 1050 && (await precios(L3))[0] === 1050, json(aplicado));

  // Alguien cambia L3 después: deshacer no lo toca.
  const cc = await herramienta("cambiar_costo", uA, { localId: localA.id, productoId: L3.id, precioCosto: 1200 });
  requerir("alguien cambia el costo de uno después", !cc.error, cc.texto);
  {
    const antes = await foto();
    const p = await herramienta("deshacer_lista_proveedor", uA, { lista, motivo: "la lista era de otro proveedor" });
    ok("la previsualización contesta, con confirmacionId", !p.error && typeof p.datos?.confirmacionId === "string", p.texto);
    const pantalla = await comoPantalla(uA, R.revertir, "GET", `/api/proveedores/listas/${lista}/revertir`, { params: { id: String(lista) }, contexto: { localId: localA.id, esDeposito: false } });
    igual("el resumen es el de la pantalla", p.datos?.resumen, pantalla.resumen);
    igual("vuelven dos, y el tocado después se muestra aparte", [(p.datos?.vuelven ?? []).length, (p.datos?.noSeTocan ?? []).map((x) => x.producto)], [2, [L3.nombre]]);
    igual("y no escribe nada en el ERP", await foto(), antes);

    const ajeno = await herramienta("deshacer_lista_proveedor", uB, { lista });
    ok("otro local no la encuentra", ajeno.error && /no encontrada/i.test(ajeno.texto), ajeno.texto);

    // Cambia entre los dos pasos: alguien toca L2.
    const cc2 = await herramienta("cambiar_costo", uA, { localId: localA.id, productoId: L2.id, precioCosto: 1100 });
    requerir("alguien toca otro en el medio", !cc2.error, cc2.texto);
    const antes2 = await foto();
    const r = await herramienta("deshacer_lista_proveedor", uA, { lista, motivo: "la lista era de otro proveedor", confirmacionId: p.datos.confirmacionId });
    ok("confirmar después del cambio se rechaza", r.error && r.texto.includes(MOTIVO_CONFIRMACION.CAMBIO), r.texto);
    igual("sin cambios", await foto(), antes2);
  }
  {
    const p = await herramienta("deshacer_lista_proveedor", uA, { lista });
    await vencerUltima("deshacer_lista_proveedor", uA);
    const antes = await foto();
    const r = await herramienta("deshacer_lista_proveedor", uA, { lista, confirmacionId: p.datos.confirmacionId });
    ok("una confirmación vencida no aplica", r.error && /venci/i.test(r.texto), r.texto);
    igual("y no cambia nada", await foto(), antes);
  }
  {
    const p = await herramienta("deshacer_lista_proveedor", uA, { lista, motivo: "la lista era de otro proveedor" });
    igual("ahora vuelve uno solo", [p.datos?.resumen?.revierten, (p.datos?.vuelven ?? []).map((x) => [x.producto, x.costoVuelveA])], [1, [[L1.nombre, 1000]]]);
    const L2antes = await precios(L2);
    const L3antes = await precios(L3);
    const r = await herramienta("deshacer_lista_proveedor", uA, { lista, motivo: "la lista era de otro proveedor", confirmacionId: p.datos.confirmacionId });
    ok("confirmar deshace", !r.error && r.datos?.aplicado === true, r.texto);
    igual("el que vuelve queda como antes de la lista (lo que la previa del botón dijo)", (await precios(L1)).slice(0, 2), [p.datos.vuelven[0].costoVuelveA, p.datos.vuelven[0].ventaVuelveA]);
    igual("en el maestro y en el local", await precios(L1), [1000, 1300, 1000, 1300]);
    igual("los tocados después quedan como estaban", [await precios(L2), await precios(L3)], [L2antes, L3antes]);
    const otra = await herramienta("deshacer_lista_proveedor", uA, { lista, confirmacionId: p.datos.confirmacionId });
    ok("reenviar el confirmacionId no aplica", otra.error && /ya se usó/.test(otra.texto), otra.texto);
  }
  {
    const f = await comoPantalla(uA, R.finalizar, "POST", `/api/proveedores/listas/${lista}/finalizar`, { params: { id: String(lista) }, cuerpo: {}, contexto: { localId: localA.id, esDeposito: false } });
    requerir("la lista se cierra por su ruta", f.ok === true, json(f));
    const antes = await foto();
    const p = await herramienta("deshacer_lista_proveedor", uA, { lista });
    ok("una lista cerrada: rechazo sin confirmacionId", p.error && /ya está cerrada/.test(p.texto) && !/"confirmacionId"/.test(p.texto), p.texto);
    igual("sin cambios", await foto(), antes);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("4 · deshacer_conteo");
  // ═════════════════════════════════════════════════════════════════════════
  const K1 = await producto("CONTEO UNO", [localA], 10);
  const K2 = await producto("CONTEO DOS", [localA], 10);
  const K3 = await producto("CONTEO TRES", [localA], 10);
  const contar = async (k, cantidad) => {
    const p = await herramienta("contar_stock", uAdmin, { localId: localA.id, renglones: [{ texto: k.codigo, cantidad }] });
    requerir(`contar_stock previsualiza ${cantidad}`, !!p.datos?.confirmacionId, p.texto);
    const r = await herramienta("contar_stock", uAdmin, { localId: localA.id, renglones: [{ texto: k.codigo, cantidad }], confirmacionId: p.datos.confirmacionId });
    requerir(`y cuenta ${cantidad}`, !r.error && r.datos?.aplicado === true, r.texto);
  };
  await contar(K1, 12);
  await contar(K2, 12);
  igual("el control dejó 12 en los dos", [(await stockDe(localA.id, K1.pl[localA.id])).cantidad, (await stockDe(localA.id, K2.pl[localA.id])).cantidad], [12, 12]);
  // Se vende uno de K1 después de contarlo: deshacer mide contra el stock de ESE momento.
  const caja4 = await cajaNueva(4);
  {
    const r = await comoLaCaja(R.vender, "POST", "/api/pos-ventas/crear", caja4.cookie, {
      clientTxnId: clave(), localId: localA.id, clienteId: null, turnoId: caja4.turno.id, formaPago: "efectivo",
      esFiado: false, descuento: 0, descuentoPorPuntos: 0, puntosCanje: 0,
      items: [itemCrearPayload({ productoBaseId: K1.baseId, nombre: "K1", precio: 1000, cantidad: 1, precioCosto: 600 })],
    });
    requerir("se vende uno de K1", r.ok === true, json(r));
  }
  {
    const antes = await foto();
    const pin = await herramienta("deshacer_conteo", uA, { localId: localA.id, productos: [{ texto: K1.codigo }] });
    ok("un encargado sin PIN: rechazo, como contar_stock", pin.error && /PIN del operario/.test(pin.texto) && !/"confirmacionId"/.test(pin.texto), pin.texto);
    const p = await herramienta("deshacer_conteo", uAdmin, { localId: localA.id, productos: [{ texto: K1.codigo }], motivo: "se contó la góndola equivocada" });
    ok("la previsualización contesta, con confirmacionId", !p.error && typeof p.datos?.confirmacionId === "string", p.texto);
    const fila = (p.datos?.productos ?? [])[0] ?? {};
    igual("muestra lo contado, el ajuste, el stock ahora y cómo queda", [fila.contado, fila.ajusteDelControl, fila.stockAhora, fila.stockQueda], [12, 2, 11, 9]);
    igual("y no escribe nada en el ERP", await foto(), antes);

    const r = await herramienta("deshacer_conteo", uAdmin, { localId: localA.id, productos: [{ texto: K1.codigo }], motivo: "se contó la góndola equivocada", confirmacionId: p.datos.confirmacionId });
    ok("confirmar deshace", !r.error && r.datos?.aplicado === true && r.datos?.deshechos?.[0]?.deshecho === true, r.texto);
    igual("K1 queda en 9: lo vendido sigue descontado", (await stockDe(localA.id, K1.pl[localA.id])).cantidad, 9);
    // El gemelo, con el botón: vaciar el campo y Aceptar.
    const b = await comoPantalla(uAdmin, R.conteos, "PUT", "/api/stock_locales/control/conteos", { cuerpo: { productoLocalId: K2.pl[localA.id], total: null }, contexto: { localId: localA.id, esDeposito: false } });
    igual("el botón deshace el gemelo", [b.status, b.ok], [200, true]);
    igual("K2 vuelve a 10", (await stockDe(localA.id, K2.pl[localA.id])).cantidad, 10);
    const vivos = async (k) => c.conteoControlStock.count({ where: { productoLocalId: k.pl[localA.id], borradoEn: null } });
    const borrados = async (k) => c.auditoriaStock.findMany({ where: { productoLocalId: k.pl[localA.id], accion: "CONTROL_BORRADO" }, select: { cantidadAnterior: true, cantidadNueva: true } });
    igual("los dos sin conteo vigente", [await vivos(K1), await vivos(K2)], [0, 0]);
    igual("y con su auditoría de borrado (la misma cuenta: −2 sobre lo que había)", [(await borrados(K1)).map((x) => Number(x.cantidadAnterior) - Number(x.cantidadNueva)), (await borrados(K2)).map((x) => Number(x.cantidadAnterior) - Number(x.cantidadNueva))], [[2], [2]]);
    const fb = await c.auditoriaBitacora.findMany({ where: { accion: "control_stock.borrar_conteo", origen: MCP, usuarioId: uAdmin.id }, orderBy: { id: "asc" } });
    igual("UNA fila de Bitácora del borrado, con origen MCP y el motivo una vez", [fb.length, motivoDe(fb[0])], [1, ["se contó la góndola equivocada"]]);
    const otra = await herramienta("deshacer_conteo", uAdmin, { localId: localA.id, productos: [{ texto: K1.codigo }], confirmacionId: p.datos.confirmacionId });
    ok("reenviar el confirmacionId no aplica", otra.error && /ya se usó/.test(otra.texto), otra.texto);
    const sinConteo = await herramienta("deshacer_conteo", uAdmin, { localId: localA.id, productos: [{ texto: K1.codigo }] });
    ok("uno sin conteo vuelve pendiente, sin confirmacionId", !sinConteo.error && sinConteo.datos?.productos?.[0]?.estado === "pendiente" && !sinConteo.datos?.confirmacionId, sinConteo.texto);
  }
  // Cambia entre los dos pasos: lo vuelven a contar.
  await contar(K3, 14);
  {
    const p = await herramienta("deshacer_conteo", uAdmin, { localId: localA.id, productos: [{ texto: K3.codigo }] });
    requerir("previsualiza", !!p.datos?.confirmacionId, p.texto);
    await contar(K3, 15);
    const antes = await foto();
    const r = await herramienta("deshacer_conteo", uAdmin, { localId: localA.id, productos: [{ texto: K3.codigo }], confirmacionId: p.datos.confirmacionId });
    ok("confirmar después de un recuento se rechaza", r.error && r.texto.includes(MOTIVO_CONFIRMACION.CAMBIO), r.texto);
    igual("sin cambios", await foto(), antes);
  }
  {
    const p = await herramienta("deshacer_conteo", uAdmin, { localId: localA.id, productos: [{ texto: K3.codigo }] });
    await vencerUltima("deshacer_conteo", uAdmin);
    const antes = await foto();
    const r = await herramienta("deshacer_conteo", uAdmin, { localId: localA.id, productos: [{ texto: K3.codigo }], confirmacionId: p.datos.confirmacionId });
    ok("una confirmación vencida no aplica", r.error && /venci/i.test(r.texto), r.texto);
    igual("y no cambia nada", await foto(), antes);
  }
  // El control termina entre los dos pasos; después, un control terminado no se deshace.
  {
    const p = await herramienta("deshacer_conteo", uAdmin, { localId: localA.id, productos: [{ texto: K3.codigo }] });
    requerir("previsualiza", !!p.datos?.confirmacionId, p.texto);
    const enA = { localId: localA.id, esDeposito: false };
    const lt = await comoPantalla(uAdmin, R.terminar, "GET", "/api/stock_locales/control/terminar", { contexto: enA });
    requerir("la pantalla lee terminar", lt.ok === true, json(lt));
    // Los que la pantalla mostró en "Quedan en 0", como los manda ella.
    const vistos = (lt.aCero ?? []).map((x) => x.productoLocalId);
    const tr = await comoPantalla(uAdmin, R.terminar, "POST", "/api/stock_locales/control/terminar", { cuerpo: { productos: vistos, decision: "COMO_ESTABAN" }, contexto: enA });
    requerir("el control se termina por su ruta", tr.ok === true, json(tr));
    const antes = await foto();
    const r = await herramienta("deshacer_conteo", uAdmin, { localId: localA.id, productos: [{ texto: K3.codigo }], confirmacionId: p.datos.confirmacionId });
    ok("confirmar con el control terminado se rechaza", r.error && r.texto.includes(MOTIVO_CONFIRMACION.CAMBIO), r.texto);
    igual("sin cambios", await foto(), antes);
    const terminado = await herramienta("deshacer_conteo", uAdmin, { localId: localA.id, productos: [{ texto: K3.codigo }] });
    ok("control terminado: rechazo sin confirmacionId", terminado.error && /no hay un control abierto/.test(terminado.texto) && !/"confirmacionId"/.test(terminado.texto), terminado.texto);
    igual("K3 sigue en lo contado", (await stockDe(localA.id, K3.pl[localA.id])).cantidad, 15);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("5 · cancelar_pedido_deposito en un local que exige PIN");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const enPin = { localId: localPin.id, esDeposito: false };
    const sc = await comoPantalla(uP, R.setCantidad, "POST", "/api/pedidos/set-cantidad", { cuerpo: { productoLocalId: yerba.pl[dep.id], cantidad: 3, unidad: "UNIDAD" }, contexto: enPin });
    requerir("carga el pedido", sc.ok === true, json(sc));
    const s = await comoPantalla(uP, R.solicitar, "POST", "/api/pos-transferencias/solicitar", { cuerpo: { posId: sc.posId }, contexto: enPin });
    requerir("lo solicita", s.ok === true, json(s));
    // El local pasa a exigir el PIN del operario (la configuración de la siembra).
    await c.configuracionLocal.update({ where: { localId: localPin.id }, data: { exigirOperador: true } });
    const antes = await c.posTransferencia.findUnique({ where: { id: sc.posId }, select: { estado: true } });
    const p = await herramienta("cancelar_pedido_deposito", uP, { pedido: sc.posId });
    ok("la previsualización dice que hace falta el PIN y no ofrece confirmar", p.error && p.texto.includes(TEXTO_PIN_DEL_OPERARIO) && !/"confirmacionId"/.test(p.texto), p.texto);
    igual("el pedido sigue igual", await c.posTransferencia.findUnique({ where: { id: sc.posId }, select: { estado: true } }), antes);
    // Contraprueba: sin la exigencia, la misma previsualización sí ofrece confirmar.
    await c.configuracionLocal.update({ where: { localId: localPin.id }, data: { exigirOperador: false } });
    const sinPin = await herramienta("cancelar_pedido_deposito", uP, { pedido: sc.posId });
    ok("sin el PIN exigido, ofrece confirmar", !sinPin.error && typeof sinPin.datos?.confirmacionId === "string", sinPin.texto);
  }
} finally {
  // Las ubicaciones de esta prueba (de esta corrida y de las anteriores),
  // apagadas: el MCP recorre las primeras 30 por nombre.
  await c.local.updateMany({ where: { nombre: { startsWith: "ci-anular-" }, activo: true }, data: { activo: false } }).catch(() => {});
  await c.$disconnect();
}

console.log(`\nAfirmaciones que pasaron: ${pasadas}`);
console.log(`${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const x of fallas) console.log(`  ✗ ${x}`);
  process.exit(1);
}
process.exit(0);
