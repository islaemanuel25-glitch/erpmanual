// ANULAR GASTOS Y PAGOS A PROVEEDOR, CONTRA POSTGRES (tanda 9 del
// relevamiento, 2026-12-06).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/anularGastosYPagos.mjs
//
// ── QUÉ SE PRUEBA ──────────────────────────────────────────────────────────
//
// Las dos herramientas MCP —anular_pago_proveedor y anular_gasto
// (`lib/mcp/herramientasAnulacion.js`)— corridas por `ejecutarHerramienta`, lo
// mismo que corre el servidor MCP, como usuarios con roles de verdad, y por
// debajo las tres rutas de `app/api/finanzas/**/anular`:
//
//   1. anular un pago a proveedor con la caja abierta: la deuda vuelve, el
//      ingreso compensa el retiro en ESA caja (el esperado vuelve a lo de antes
//      del pago), la fila sigue existiendo marcada con quién, cuándo y motivo;
//      la compra, que estaba frenada por el pago, ahora se puede anular;
//   2. con la caja cerrada: sin el permiso de turno cerrado, rechazo sin
//      confirmacionId; con él, el ingreso va al turno ORIGINAL y su cierre se
//      ajusta (esperado y diferencia; lo contado no se toca);
//   3. anular un gasto con dos pagos: los dos quedan anulados, cada uno con su
//      ingreso; anular solo un pago de otro gasto lo devuelve a Pendientes;
//   4. una caja verificada por Tesorería: el aviso con los números, y se anula;
//   5. lo que deja de contar: el saldo de la cuenta, Pendientes, el resumen
//      financiero (consultar_resumen_financiero), consultar_caja y la auditoría
//      (consultar_auditoria_caja);
//   y en cada una: la previsualización no escribe nada, un estado cambiado, una
//   confirmación vencida o reenviada no aplican, un local no anula en otro, y
//   la Bitácora queda con UNA fila, con origen MCP.
//
// La siembra —grupo, ubicaciones, roles, usuarios, el proveedor, la compra—
// va directo, como en `mcpAnulaciones.mjs`. Cada HECHO va por el código de la
// app: las cajas se abren, venden y cierran por sus rutas; los pagos y los
// gastos por `registrarPagoProveedor`, `crearGasto` y `registrarPagoGasto`; la
// verificación por la ruta de Tesorería; la compra se anula por su ruta.
//
// NO DESMONTA: una verificación de Tesorería no se borra (triggers). Las
// ubicaciones de la prueba se apagan al final, como en `mcpAnulaciones.mjs`.
//
// NO se corre contra producción: `clientePrisma.mjs` en ESCRITURA exige host
// local y NODE_ENV distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
const jwt = (await import("jsonwebtoken")).default;
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-anular-gastos-pagos-0123456789abcdef";
const SECRETO = process.env.AUTH_SECRET;
const { NextRequest } = await import("next/server");

const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { ejecutarHerramienta, herramientasDeLaConexion } = await import("../../lib/mcp/servidorMcp.js");
const { HERRAMIENTAS } = await import("../../lib/mcp/herramientas.js");
const { HERRAMIENTAS_ESCRITURA } = await import("../../lib/mcp/herramientasEscritura.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { MOTIVO_CONFIRMACION } = await import("../../lib/mcp/confirmaciones.js");
const { firmarTokenOperador, OperadorCookie } = await import("../../lib/operador.js");
const { itemCrearPayload } = await import("../../lib/pos-ventas/payloadVenta.js");
const { DENOMINACIONES } = await import("../../lib/caja/conteoBilletes.js");
const { calcularEsperadoDeTurno } = await import("../../lib/caja/arqueoServer.js");
const { crearCuentaPorPagarDesdeCompra, registrarPagoProveedor } = await import("../../lib/finanzas/pagosProveedoresServer.js");
const { crearGasto, registrarPagoGasto } = await import("../../lib/finanzas/gastosServer.js");
const { crearProductoVendible } = await import("./fixturePos.mjs");
const { turnoOperativoDeSesion } = await import("./fixtureTurnoOperativo.mjs");

const R = {
  abrir: await import("../../app/api/pos-ventas/turnos/abrir/route.js"),
  vender: await import("../../app/api/pos-ventas/crear/route.js"),
  cierreIniciar: await import("../../app/api/pos-ventas/cierres/iniciar/route.js"),
  cierreConfirmar: await import("../../app/api/pos-ventas/cierres/[token]/confirmar/route.js"),
  verificar: await import("../../app/api/finanzas/tesoreria/verificaciones/route.js"),
  cuenta: await import("../../app/api/finanzas/pagos-proveedores/[cuentaId]/route.js"),
  gastos: await import("../../app/api/finanzas/gastos/route.js"),
  gasto: await import("../../app/api/finanzas/gastos/[gastoId]/route.js"),
  anularCompra: await import("../../app/api/compras-proveedor/anular/[id]/route.js"),
  anularPago: await import("../../app/api/finanzas/pagos-proveedores/[cuentaId]/pagos/[pagoId]/anular/route.js"),
  anularGasto: await import("../../app/api/finanzas/gastos/[gastoId]/anular/route.js"),
  anularPagoGasto: await import("../../app/api/finanzas/gastos/[gastoId]/pagos/[pagoId]/anular/route.js"),
};
// Lo que la hoja de la pantalla hace con la vista previa: se ejerce sobre la
// respuesta REAL de la ruta, no sobre un fixture escrito a mano.
const { avisosDeTesoreria, puntosDeLaPrevia } = await import("../../components/finanzas/pagos/HojaDeAnular.jsx");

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
const leer = async (r) => ({ status: r.status, ...(await r.json().catch(() => ({}))) });
const pedido = (url, cookie, cuerpo) => {
  const req = new Request(url, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(cuerpo ?? {}) });
  Object.defineProperty(req, "nextUrl", { value: new URL(url), configurable: true });
  return req;
};
const conToken = (t) => ({ params: Promise.resolve({ token: t }) });

/** Corre una herramienta como el usuario, igual que el servidor MCP. */
async function herramienta(nombre, usuario, args) {
  const u = await leerUsuario(c, usuario.id);
  const r = await ejecutarHerramienta(HERRAMIENTA[publicada(nombre, args)], args, { usuario: u, clienteId: null, origen: ORIGEN, db: c });
  const texto = r.content?.[0]?.text ?? "";
  let datos = null;
  try { datos = JSON.parse(texto); } catch { datos = null; }
  return { error: r.isError === true, texto, datos };
}

/** Una ruta como la llama la pantalla, con la cookie de sesión del usuario y la Bitácora volcada. */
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

function desgloseDe(monto) {
  const d = {};
  let resto = monto;
  for (const { valor } of DENOMINACIONES) {
    const k = Math.floor(resto / valor);
    if (k > 0) { d[valor] = k; resto -= k * valor; }
  }
  if (resto !== 0) throw new Error(`desgloseDe: ${monto} no es múltiplo de 100`);
  return d;
}

async function vencerUltima(nombre, usuario) {
  const u = await c.mcpConfirmacion.findFirst({ where: { herramienta: nombre, usuarioId: usuario.id }, orderBy: { id: "desc" } });
  await c.mcpConfirmacion.update({ where: { id: u.id }, data: { venceEn: new Date(Date.now() - 60_000) } });
}

const filasBitacora = (accion, entidadId) =>
  c.auditoriaBitacora.findMany({ where: { accion, entidadId: String(entidadId) }, orderBy: { id: "asc" } });
const campos = (fila) => (fila?.cambios ?? []).flatMap((x) => x.campos ?? []);
const motivoDe = (fila) => campos(fila).filter((x) => x.label === "Motivo").map((x) => x.despues);
const sinConfirmacion = (r) => !/"confirmacionId"\s*:\s*"/.test(r.texto);

const marca = `ci-anular-gp-${Date.now()}`;
let n = 0;
const clave = (s = "") => `${marca}-${s}${(n += 1)}`;

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const localA = await c.local.create({ data: { nombre: `${marca}-localA`, tipo: "local" } });
  const localB = await c.local.create({ data: { nombre: `${marca}-localB`, tipo: "local" } });
  for (const l of [localA, localB]) {
    await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: l.id } });
    await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false } });
  }
  const DEL_ENCARGADO = [
    "finanzas.ver", "finanzas.gastos.registrar", "finanzas.pagos_proveedores.registrar",
    "compras.crear", "compras.ver", "pos.usar",
  ];
  const rolEnc = await c.rol.create({ data: { nombre: `${marca}-encargado`, permisos: DEL_ENCARGADO } });
  const rolAdmin = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const usuario = (nombre, rolId, localId) =>
    c.usuario.create({ data: { nombre: `${marca}-${nombre}`, email: `${marca}-${nombre}@ci.local`, passwordHash: "x", rolId, localId, activo: true } });
  const uA = await usuario("encargado-a", rolEnc.id, localA.id);
  const uB = await usuario("encargado-b", rolEnc.id, localB.id);
  const uAdmin = await usuario("admin", rolAdmin.id, localA.id);
  ok("el encargado no tiene el permiso de turno cerrado", !DEL_ENCARGADO.includes("ventas.corregir_turno_cerrado"));
  const enA = { localId: localA.id, esDeposito: false };

  const sesionAdmin = jwt.sign(
    { id: uAdmin.id, nombre: uAdmin.nombre, email: uAdmin.email, rolId: rolAdmin.id, rolNombre: null, permisos: ["*"], esDuenoLocal: false, localId: localA.id, esDeposito: false },
    SECRETO,
    { expiresIn: "1h" }
  );
  // La sesión que el dominio de Gastos recibe de su ruta: el admin, con el
  // comodín resuelto como lo resuelve `getUsuarioSession`.
  const sesionDominio = { id: uAdmin.id, permisos: ["*"], esAdmin: true, localId: localA.id };
  const producto = await crearProductoVendible(c, { grupoId: grupo.id, localId: localA.id, nombre: `${marca}-p`, precioVenta: 1000, precioCosto: 600, stock: 100000 });
  const proveedor = await c.proveedor.create({ data: { nombre: `${marca}-Distribuidora` } });
  const categoria = await c.categoriaGasto.findFirst({ where: { activo: true, nombre: { notIn: ["Sueldos", "Consumo del personal"] } }, orderBy: { id: "asc" } });
  requerir("hay una categoría de gasto común", !!categoria);

  async function cajaNueva() {
    const op = await c.operadorLocal.create({ data: { nombre: `${marca}-op${(n += 1)}`, pinHash: "x", localId: localA.id } });
    const cookie = `erpazul_sesion=${sesionAdmin}; ${OperadorCookie.nombre}=${firmarTokenOperador({ operadorId: op.id, nombre: op.nombre, localId: localA.id })}`;
    const r = await leer(await R.abrir.POST(pedido(`${ORIGEN}/api/pos-ventas/turnos/abrir`, cookie, { montoInicial: 1000, turnoOperativoId: await turnoOperativoDeSesion(c, sesionAdmin) })));
    requerir("abre la caja", r.ok === true, `${r.status} ${r.error ?? ""}`);
    return { cookie, turnoId: r.turno.id };
  }
  async function vender(caja, unidades) {
    const r = await leer(await R.vender.POST(pedido(`${ORIGEN}/api/pos-ventas/crear`, caja.cookie, {
      clientTxnId: clave("v"), localId: localA.id, clienteId: null, turnoId: caja.turnoId, formaPago: "EFECTIVO",
      esFiado: false, descuento: 0, descuentoPorPuntos: 0, puntosCanje: 0,
      items: [itemCrearPayload({ productoBaseId: producto.baseId, nombre: "P", precio: 1000, cantidad: unidades, precioCosto: 600 })],
    })));
    requerir(`vende ${unidades} u. en efectivo`, r.ok === true, `${r.status} ${r.error ?? ""}`);
  }
  async function cerrar(caja, cambio, retiro) {
    const ini = await leer(await R.cierreIniciar.POST(pedido(`${ORIGEN}/api/pos-ventas/cierres/iniciar`, caja.cookie, { turnoId: caja.turnoId, desgloseCambio: desgloseDe(cambio) })));
    requerir("inicia el cierre", ini.ok === true, `${ini.status} ${ini.error ?? ""}`);
    const fin = await leer(await R.cierreConfirmar.POST(pedido(`${ORIGEN}/api/pos-ventas/cierres/${ini.cierre.token}/confirmar`, caja.cookie, { desgloseRetiroContado: desgloseDe(retiro) }), conToken(ini.cierre.token)));
    requerir("confirma el cierre", fin.ok === true, `${fin.status} ${fin.error ?? ""}`);
  }
  const esperadoDe = async (turnoId) => {
    const t = await c.turno.findUnique({ where: { id: turnoId } });
    const e = await calcularEsperadoDeTurno(t, c);
    return Number(typeof e === "object" ? e.esperado ?? e.efectivoEsperado ?? e.total : e);
  };

  /** Una compra enviada de A con su cuenta por pagar. */
  async function compra(total) {
    const p = await c.pedidoProveedor.create({ data: { grupoId: grupo.id, depositoId: localA.id, creadoEnLocalId: localA.id, proveedorId: proveedor.id, estado: "ENVIADO" } });
    const { cuenta } = await c.$transaction((tx) => crearCuentaPorPagarDesdeCompra(tx, { pedidoProveedorId: p.id, localGastoId: localA.id, total, usuarioId: uAdmin.id }));
    return { pedidoId: p.id, cuentaId: cuenta.id };
  }
  async function pagarProveedor(cuentaId, monto, turnoId) {
    const r = await c.$transaction((tx) =>
      registrarPagoProveedor(tx, { cuentaId, monto, medio: "EFECTIVO", turnoId, localOrigenId: localA.id, localOperativoId: localA.id, usuarioId: uAdmin.id, idempotencyKey: clave("pp") })
    );
    return r.pago.id;
  }
  async function gastoNuevo(total, pagoInicial = null, concepto = "Luz") {
    const r = await c.$transaction((tx) =>
      crearGasto(tx, {
        session: sesionDominio, idempotencyKey: clave("g"), localId: localA.id, localOperativoId: localA.id, grupoId: grupo.id,
        categoriaId: categoria.id, concepto: `${concepto} ${marca}`, total, fecha: new Date().toISOString().slice(0, 10),
        ...(pagoInicial ? { pagoInicial: { ...pagoInicial, medio: "EFECTIVO", localOrigenId: localA.id } } : {}),
      })
    );
    return { gastoId: r.gasto.id, pagoId: r.pago?.id ?? null };
  }
  async function pagarGasto(gastoId, monto, turnoId) {
    const r = await c.$transaction((tx) =>
      registrarPagoGasto(tx, { session: sesionDominio, gastoId, monto, medio: "EFECTIVO", turnoId, localOrigenId: localA.id, localOperativoId: localA.id, idempotencyKey: clave("pg") })
    );
    return r.pago.id;
  }

  const saldoCuenta = async (cuentaId) => {
    const r = await comoPantalla(uAdmin, R.cuenta, "GET", `/api/finanzas/pagos-proveedores/${cuentaId}`, { params: { cuentaId: String(cuentaId) }, contexto: enA });
    return Number(r.cuenta?.saldo);
  };
  const pendientes = async () => {
    const r = await comoPantalla(uAdmin, R.gastos, "GET", "/api/finanzas/gastos", { parametros: { estado: "PENDIENTES", pageSize: 100 }, contexto: enA });
    requerir("la lista de Pendientes contesta", r.ok === true, json(r));
    return (r.gastos ?? []).map((g) => g.id).sort((a, b) => a - b);
  };
  // El resumen, sin `actividad`: ése es el diario de lo que pasó en la caja, y
  // ahí el retiro y el ingreso que lo compensa SÍ figuran, porque los dos
  // pasaron (se afirma aparte). Los números —ventas, gastos, ganancia— no.
  const resumenCompleto = async () => {
    const r = await herramienta("consultar_resumen_financiero", uAdmin, { localId: localA.id });
    requerir("consultar_resumen_financiero contesta", !r.error, r.texto);
    return r.datos;
  };
  const resumen = async () => {
    const { actividad, ...numeros } = await resumenCompleto();
    return numeros;
  };
  const motivosDeLaActividad = async () =>
    (await resumenCompleto()).actividad.flatMap((d) => d.hechos).map((h) => h.subtitulo);
  const cajaDelChat = async (turnoId) => {
    const r = await herramienta("consultar_caja", uAdmin, { localId: localA.id, turnoId });
    requerir("consultar_caja contesta", !r.error, r.texto);
    return r.datos;
  };
  const auditoria = async (turnoId) => {
    const r = await herramienta("consultar_auditoria_caja", uAdmin, { localId: localA.id, turnoId });
    requerir("consultar_auditoria_caja contesta", !r.error, r.texto);
    return r.datos;
  };
  const tiposDeLaCaja = (d) => (d?.movimientos ?? []).map((m) => m.tipo);
  const eventosDeLaAuditoria = (d) => JSON.stringify(d).match(/"(?:evento|tipo)":"pago_anulado"/g)?.length ?? 0;

  /** Lo que una anulación podría tocar, contado y sumado. */
  async function foto() {
    const [movs, pp, pg, gastos, turnos, bitacora, cuentas, pedidos] = await Promise.all([
      c.cajaMovimiento.aggregate({ where: { turno: { localId: localA.id } }, _count: true, _sum: { monto: true } }),
      c.pagoProveedor.count({ where: { cuenta: { localGastoId: localA.id }, anuladoEn: { not: null } } }),
      c.pagoGasto.count({ where: { gasto: { localId: localA.id }, anuladoEn: { not: null } } }),
      c.gasto.count({ where: { localId: localA.id, anuladoEn: { not: null } } }),
      c.turno.aggregate({ where: { localId: localA.id }, _sum: { montoEsperadoEfectivo: true, diferenciaEfectivo: true, montoRealEfectivo: true } }),
      c.auditoriaBitacora.count(),
      c.cuentaPorPagarProveedor.findMany({ where: { localGastoId: localA.id }, select: { id: true, total: true, _count: { select: { pagos: true } } }, orderBy: { id: "asc" } }),
      c.pedidoProveedor.findMany({ where: { grupoId: grupo.id }, select: { id: true, estado: true }, orderBy: { id: "asc" } }),
    ]);
    return JSON.parse(JSON.stringify({ movs, pp, pg, gastos, turnos: turnos._sum, bitacora, cuentas, pedidos }));
  }
  ok("siembra lista", true);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("1 · anular_pago_proveedor con la caja abierta");
  // ═════════════════════════════════════════════════════════════════════════
  const K1 = await cajaNueva();
  await vender(K1, 5);
  const C1 = await compra(5000);
  const resumenAntes = await resumen();
  const esperadoAntesDelPago = await esperadoDe(K1.turnoId);
  const pago1 = await pagarProveedor(C1.cuentaId, 3000, K1.turnoId);
  igual("con el pago, la deuda es 2.000 y el esperado bajó 3.000", [await saldoCuenta(C1.cuentaId), await esperadoDe(K1.turnoId)], [2000, esperadoAntesDelPago - 3000]);
  ok("consultar_caja muestra el pago a proveedor", tiposDeLaCaja(await cajaDelChat(K1.turnoId)).includes("pago_proveedor"), json(tiposDeLaCaja(await cajaDelChat(K1.turnoId))));
  {
    const frenada = await comoPantalla(uA, R.anularCompra, "POST", `/api/compras-proveedor/anular/${C1.pedidoId}`, { params: { id: String(C1.pedidoId) }, contexto: enA });
    igual("la compra con el pago vigente no se anula (el freno de b30c4df)", frenada.status, 409);
  }

  const antes = await foto();
  const p = await herramienta("anular_pago_proveedor", uA, { localId: localA.id, compra: C1.pedidoId, motivo: "se cargó a la compra equivocada" });
  ok("la previsualización contesta con confirmacionId", !p.error && p.datos?.previsualizacion === true && typeof p.datos?.confirmacionId === "string", p.texto);
  igual("dice la deuda antes y después, y el ingreso en la caja abierta", [p.datos?.saldoAntes, p.datos?.saldoDespues, p.datos?.caja], [2000, 5000, [{ turnoId: K1.turnoId, cerrada: false, ingreso: 3000, cierre: null }]]);
  ok("con los renglones en palabras", (p.datos?.alAnular ?? []).length > 0, json(p.datos?.alAnular));
  igual("sin aviso de Tesorería", p.datos?.verificadaPorTesoreria, []);
  igual("y no escribe nada", await foto(), antes);
  {
    const pantalla = await comoPantalla(uA, R.anularPago, "GET", `/api/finanzas/pagos-proveedores/${C1.cuentaId}/pagos/${pago1}/anular`, { params: { cuentaId: String(C1.cuentaId), pagoId: String(pago1) }, contexto: enA });
    igual("la ruta dice los mismos renglones que la herramienta", pantalla.renglones, p.datos?.alAnular);
  }

  // Un local no anula en otro.
  {
    const ajeno = await herramienta("anular_pago_proveedor", uB, { localId: localA.id, pago: pago1, motivo: "x" });
    ok("el local B no puede elegir el local A", ajeno.error && sinConfirmacion(ajeno), ajeno.texto);
    const ajeno2 = await herramienta("anular_pago_proveedor", uB, { localId: localB.id, pago: pago1, motivo: "x" });
    ok("y desde su local no lo encuentra", ajeno2.error && /No hay un pago a proveedor/.test(ajeno2.texto), ajeno2.texto);
    const sinMotivo = await herramienta("anular_pago_proveedor", uA, { localId: localA.id, pago: pago1 });
    ok("sin motivo: rechazo sin confirmacionId", sinMotivo.error && /Falta el motivo/.test(sinMotivo.texto) && sinConfirmacion(sinMotivo), sinMotivo.texto);
    igual("nada cambió", await foto(), antes);
  }

  const r1 = await herramienta("anular_pago_proveedor", uA, { localId: localA.id, compra: C1.pedidoId, motivo: "se cargó a la compra equivocada", confirmacionId: p.datos.confirmacionId });
  ok("confirmar anula", !r1.error && r1.datos?.aplicado === true, r1.texto);
  {
    const fila = await c.pagoProveedor.findUnique({ where: { id: pago1 }, select: { anuladoEn: true, anuladoPorId: true, motivoAnulacion: true, movimientoAnulacionId: true, monto: true } });
    ok("la fila del pago sigue existiendo, marcada con quién, cuándo y motivo", fila && fila.anuladoEn != null && fila.anuladoPorId === uA.id && fila.motivoAnulacion === "se cargó a la compra equivocada", json(fila));
    const mov = await c.cajaMovimiento.findUnique({ where: { id: fila.movimientoAnulacionId } });
    igual("el ingreso que compensa: mismo importe, en la caja del pago, con la referencia", [mov?.tipo, Number(mov?.monto), mov?.turnoId, /Anulación del pago #\d+ a proveedor/.test(mov?.motivo ?? "")], ["INGRESO", 3000, K1.turnoId, true]);
    igual("la deuda vuelve a 5.000", await saldoCuenta(C1.cuentaId), 5000);
    igual("el esperado de la caja vuelve a lo de antes del pago", await esperadoDe(K1.turnoId), esperadoAntesDelPago);
    const detalle = await comoPantalla(uAdmin, R.cuenta, "GET", `/api/finanzas/pagos-proveedores/${C1.cuentaId}`, { params: { cuentaId: String(C1.cuentaId) }, contexto: enA });
    igual("el detalle separa los vigentes de los anulados", [detalle.pagos?.length, detalle.pagosAnulados?.map((x) => x.id)], [0, [pago1]]);
    const tipos = tiposDeLaCaja(await cajaDelChat(K1.turnoId));
    igual("consultar_caja: el retiro y el ingreso se ven como pago anulado, y el pago a proveedor ya no", [tipos.filter((t) => t === "pago_anulado").length, tipos.includes("pago_proveedor")], [2, false]);
    ok("la auditoría de la caja muestra el pago anulado", eventosDeLaAuditoria(await auditoria(K1.turnoId)) >= 1, json(await auditoria(K1.turnoId)).slice(0, 400));
    igual("el resumen financiero vuelve a ser el de antes del pago", await resumen(), resumenAntes);
    ok("y su diario de caja muestra el ingreso que compensa, con la referencia al pago", (await motivosDeLaActividad()).some((s) => new RegExp(`Anulación del pago #${pago1} a proveedor`).test(s)));
    const fb = await filasBitacora("pago_proveedor.anular", pago1);
    igual("UNA fila pago_proveedor.anular, con origen MCP, el usuario y el motivo una vez", [fb.length, fb[0]?.origen, fb[0]?.usuarioId, motivoDe(fb[0])], [1, MCP, uA.id, ["se cargó a la compra equivocada"]]);
  }
  {
    const otra = await herramienta("anular_pago_proveedor", uA, { localId: localA.id, pago: pago1, motivo: "x", confirmacionId: p.datos.confirmacionId });
    ok("reenviar el confirmacionId no aplica", otra.error && /ya se usó/.test(otra.texto), otra.texto);
    const ya = await herramienta("anular_pago_proveedor", uA, { localId: localA.id, pago: pago1, motivo: "otra vez" });
    ok("uno ya anulado: rechazo sin confirmacionId", ya.error && /ya está anulado/.test(ya.texto) && sinConfirmacion(ya), ya.texto);
    const libre = await comoPantalla(uA, R.anularCompra, "POST", `/api/compras-proveedor/anular/${C1.pedidoId}`, { params: { id: String(C1.pedidoId) }, contexto: enA });
    igual("con el pago anulado, la compra se puede anular", [libre.status, libre.ok], [200, true]);
  }

  // Una compra con dos pagos: candidatos, sin elegir.
  {
    const C2 = await compra(4000);
    await pagarProveedor(C2.cuentaId, 1000, K1.turnoId);
    await pagarProveedor(C2.cuentaId, 1000, K1.turnoId);
    const r = await herramienta("anular_pago_proveedor", uA, { localId: localA.id, compra: C2.pedidoId, motivo: "x" });
    ok("dos pagos vigentes: vuelve con los dos candidatos y sin confirmacionId", !r.error && r.datos?.ambiguo === true && r.datos?.candidatos?.length === 2 && sinConfirmacion(r), r.texto);
    // Estado cambiado entre los dos pasos: entra otro pago a la cuenta.
    const [pa] = await c.pagoProveedor.findMany({ where: { cuentaId: C2.cuentaId }, orderBy: { id: "asc" }, select: { id: true } });
    const pr = await herramienta("anular_pago_proveedor", uA, { localId: localA.id, pago: pa.id, motivo: "cambia en el medio" });
    requerir("previsualiza", !!pr.datos?.confirmacionId, pr.texto);
    await pagarProveedor(C2.cuentaId, 500, K1.turnoId);
    const f0 = await foto();
    const rr = await herramienta("anular_pago_proveedor", uA, { localId: localA.id, pago: pa.id, motivo: "cambia en el medio", confirmacionId: pr.datos.confirmacionId });
    ok("con la cuenta cambiada en el medio no aplica", rr.error && rr.texto.includes(MOTIVO_CONFIRMACION.CAMBIO), rr.texto);
    igual("sin cambios", await foto(), f0);
    // Vencida.
    const pv = await herramienta("anular_pago_proveedor", uA, { localId: localA.id, pago: pa.id, motivo: "vence" });
    requerir("previsualiza", !!pv.datos?.confirmacionId, pv.texto);
    await vencerUltima("anular_pago_proveedor", uA);
    const f1 = await foto();
    const rv = await herramienta("anular_pago_proveedor", uA, { localId: localA.id, pago: pa.id, motivo: "vence", confirmacionId: pv.datos.confirmacionId });
    ok("una confirmación vencida no aplica", rv.error && /venci/i.test(rv.texto), rv.texto);
    igual("y no cambia nada", await foto(), f1);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("2 · con la caja cerrada: el ajuste va al turno original");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const K2 = await cajaNueva();
    await vender(K2, 5); // cajón 1.000 + 5.000
    const C3 = await compra(4000);
    const pago3 = await pagarProveedor(C3.cuentaId, 4000, K2.turnoId); // cajón 2.000
    await cerrar(K2, 1000, 1000); // contó justo
    const t0 = await c.turno.findUnique({ where: { id: K2.turnoId }, select: { cierre: true, montoEsperadoEfectivo: true, montoRealEfectivo: true, diferenciaEfectivo: true } });
    requerir("la caja quedó cerrada, sin diferencia", t0.cierre != null && Number(t0.diferenciaEfectivo) === 0, json(t0));

    const f0 = await foto();
    const sinPermiso = await herramienta("anular_pago_proveedor", uA, { localId: localA.id, pago: pago3, motivo: "turno cerrado" });
    ok("sin el permiso de turno cerrado: rechazo sin confirmacionId", sinPermiso.error && /cerrad/i.test(sinPermiso.texto) && sinConfirmacion(sinPermiso), sinPermiso.texto);
    igual("sin cambios", await foto(), f0);

    const pc = await herramienta("anular_pago_proveedor", uAdmin, { localId: localA.id, pago: pago3, motivo: "turno cerrado" });
    ok("con el permiso previsualiza, con la caja cerrada", !pc.error && pc.datos?.caja?.[0]?.cerrada === true && !!pc.datos?.caja?.[0]?.cierre, pc.texto);
    igual("y no escribe nada", await foto(), f0);
    const rc = await herramienta("anular_pago_proveedor", uAdmin, { localId: localA.id, pago: pago3, motivo: "turno cerrado", confirmacionId: pc.datos.confirmacionId });
    ok("confirmar anula", !rc.error && rc.datos?.aplicado === true, rc.texto);
    const t1 = await c.turno.findUnique({ where: { id: K2.turnoId }, select: { montoEsperadoEfectivo: true, montoRealEfectivo: true, diferenciaEfectivo: true } });
    igual("el esperado del cierre original sube 4.000, la diferencia baja 4.000, lo contado no se toca",
      [Number(t1.montoEsperadoEfectivo) - Number(t0.montoEsperadoEfectivo), Number(t1.diferenciaEfectivo), Number(t1.montoRealEfectivo)],
      [4000, -4000, Number(t0.montoRealEfectivo)]);
    const cierre = pc.datos.caja[0].cierre;
    igual("lo que dijo la previsualización", [cierre.esperadoAntes, cierre.esperadoDespues, cierre.diferenciaDespues], [Number(t0.montoEsperadoEfectivo), Number(t1.montoEsperadoEfectivo), Number(t1.diferenciaEfectivo)]);
    const mov = await c.cajaMovimiento.findFirst({ where: { anulacionDePagoProveedor: { id: pago3 } } });
    igual("el ingreso quedó en el turno original", [mov?.tipo, Number(mov?.monto), mov?.turnoId], ["INGRESO", 4000, K2.turnoId]);
    const prep = await c.cierrePreparacion.findFirst({ where: { turnoId: K2.turnoId, estado: "CONFIRMADO" }, select: { efectivoEsperadoCorte: true } });
    igual("el corte confirmado se ajusta igual", Number(prep?.efectivoEsperadoCorte), Number(t1.montoEsperadoEfectivo));
    const arqueo = await c.arqueoCaja.findFirst({ where: { turnoId: K2.turnoId, tipo: "FINAL" }, orderBy: { id: "desc" } });
    if (arqueo) ok("y el arqueo final también", JSON.stringify(arqueo).includes(String(Number(t1.montoEsperadoEfectivo))), json(arqueo));
    const fb = await filasBitacora("pago_proveedor.anular", pago3);
    igual("UNA fila de Bitácora, de MCP", [fb.length, fb[0]?.origen], [1, MCP]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("3 · anular_gasto: el gasto y sus pagos");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const K3 = await cajaNueva();
    await vender(K3, 10);
    const pendientesAntes = await pendientes();
    const resumenAntesDelGasto = await resumen();
    const esperadoAntes = await esperadoDe(K3.turnoId);
    const G1 = await gastoNuevo(6000, { monto: 2000, turnoId: K3.turnoId });
    const pagoG1b = await pagarGasto(G1.gastoId, 1500, K3.turnoId);
    igual("el gasto debe 2.500 y figura en Pendientes", (await pendientes()).includes(G1.gastoId), true);

    const f0 = await foto();
    const pg = await herramienta("anular_gasto", uA, { localId: localA.id, gasto: G1.gastoId, motivo: "se cargó dos veces" });
    ok("la previsualización contesta con confirmacionId", !pg.error && typeof pg.datos?.confirmacionId === "string", pg.texto);
    igual("anula los dos pagos, y el ingreso suma los dos en su caja", [pg.datos?.pagos?.map((x) => x.id), pg.datos?.caja?.map((x) => [x.turnoId, x.ingreso, x.cerrada])], [[G1.pagoId, pagoG1b], [[K3.turnoId, 3500, false]]]);
    igual("y no escribe nada", await foto(), f0);

    const ajeno = await herramienta("anular_gasto", uB, { localId: localB.id, gasto: G1.gastoId, motivo: "x" });
    ok("desde el local B no existe", ajeno.error && /No hay un gasto/.test(ajeno.texto), ajeno.texto);
    const ajeno2 = await herramienta("anular_gasto", uB, { localId: localA.id, gasto: G1.gastoId, motivo: "x" });
    ok("ni eligiendo el local A", ajeno2.error && sinConfirmacion(ajeno2), ajeno2.texto);

    const rg = await herramienta("anular_gasto", uA, { localId: localA.id, gasto: G1.gastoId, motivo: "se cargó dos veces", confirmacionId: pg.datos.confirmacionId });
    ok("confirmar anula", !rg.error && rg.datos?.aplicado === true, rg.texto);
    const g = await c.gasto.findUnique({ where: { id: G1.gastoId }, select: { anuladoEn: true, anuladoPorId: true, motivoAnulacion: true, pagos: { select: { id: true, anuladoEn: true, movimientoAnulacionId: true } } } });
    ok("el gasto sigue existiendo, marcado", g.anuladoEn != null && g.anuladoPorId === uA.id && g.motivoAnulacion === "se cargó dos veces", json(g));
    ok("sus dos pagos también, cada uno con su ingreso", g.pagos.length === 2 && g.pagos.every((x) => x.anuladoEn && x.movimientoAnulacionId), json(g.pagos));
    const ingresos = await c.cajaMovimiento.findMany({ where: { id: { in: g.pagos.map((x) => x.movimientoAnulacionId) } }, select: { tipo: true, monto: true, turnoId: true }, orderBy: { id: "asc" } });
    igual("los ingresos: uno por pago, en la caja de cada pago", ingresos.map((m) => [m.tipo, Number(m.monto), m.turnoId]), [["INGRESO", 2000, K3.turnoId], ["INGRESO", 1500, K3.turnoId]]);
    igual("el esperado vuelve a lo de antes del gasto", await esperadoDe(K3.turnoId), esperadoAntes);
    igual("Pendientes vuelve a lo de antes", await pendientes(), pendientesAntes);
    igual("el resumen financiero vuelve a lo de antes del gasto", await resumen(), resumenAntesDelGasto);
    const tipos = tiposDeLaCaja(await cajaDelChat(K3.turnoId));
    igual("consultar_caja: cuatro movimientos de pago anulado y ningún gasto", [tipos.filter((t) => t === "pago_anulado").length, tipos.filter((t) => t === "gasto").length], [4, 0]);
    ok("la auditoría muestra los pagos anulados", eventosDeLaAuditoria(await auditoria(K3.turnoId)) >= 2);
    const detalle = await comoPantalla(uAdmin, R.gasto, "GET", `/api/finanzas/gastos/${G1.gastoId}`, { params: { gastoId: String(G1.gastoId) }, contexto: enA });
    igual("el detalle: anulado, sin pagos vigentes, con los anulados aparte", [detalle.gasto?.anulacion?.motivo, detalle.pagos?.length, detalle.pagosAnulados?.length], ["se cargó dos veces", 0, 2]);
    igual("y dice QUIÉN anuló, con nombre, el gasto y cada pago", [detalle.gasto?.anulacion?.porNombre, ...(detalle.pagosAnulados ?? []).map((x) => x.anulacion?.porNombre)], [uA.nombre, uA.nombre, uA.nombre]);
    const fb = await filasBitacora("gasto.anular", G1.gastoId);
    igual("UNA fila gasto.anular, de MCP, con el motivo una vez", [fb.length, fb[0]?.origen, motivoDe(fb[0])], [1, MCP, ["se cargó dos veces"]]);
    const otra = await herramienta("anular_gasto", uA, { localId: localA.id, gasto: G1.gastoId, motivo: "x", confirmacionId: pg.datos.confirmacionId });
    ok("reenviar no aplica", otra.error && /ya se usó/.test(otra.texto), otra.texto);
    const ya = await herramienta("anular_gasto", uA, { localId: localA.id, gasto: G1.gastoId, motivo: "otra" });
    ok("ya anulado: rechazo sin confirmacionId", ya.error && sinConfirmacion(ya), ya.texto);

    // Solo un pago: el gasto vuelve a deber.
    const G2 = await gastoNuevo(1000, { monto: 1000, turnoId: K3.turnoId }, "Agua");
    ok("pagado entero, no figura en Pendientes", !(await pendientes()).includes(G2.gastoId));
    const pp = await herramienta("anular_gasto", uA, { localId: localA.id, gasto: G2.gastoId, pago: G2.pagoId, motivo: "se pagó por otro lado" });
    igual("previsualiza el saldo que vuelve", [pp.datos?.saldoAntes, pp.datos?.saldoDespues], [0, 1000]);
    const rp = await herramienta("anular_gasto", uA, { localId: localA.id, gasto: G2.gastoId, pago: G2.pagoId, motivo: "se pagó por otro lado", confirmacionId: pp.datos?.confirmacionId });
    ok("confirmar anula el pago", !rp.error && rp.datos?.aplicado === true, rp.texto);
    const g2 = await c.gasto.findUnique({ where: { id: G2.gastoId }, select: { anuladoEn: true } });
    igual("el gasto NO se anula y vuelve a Pendientes", [g2.anuladoEn, (await pendientes()).includes(G2.gastoId)], [null, true]);
    igual("UNA fila gasto.anular_pago", (await filasBitacora("gasto.anular_pago", G2.gastoId)).length, 1);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("4 · caja verificada por Tesorería: aviso, y se anula igual");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const K4 = await cajaNueva();
    await vender(K4, 3); // cajón 4.000
    const C4 = await compra(1000);
    const pago4 = await pagarProveedor(C4.cuentaId, 1000, K4.turnoId); // cajón 3.000
    await cerrar(K4, 1000, 2000);
    const t = await c.turno.findUnique({ where: { id: K4.turnoId }, select: { retiroCierreMovimientoId: true } });
    requerir("la caja cerró con su entrega", t.retiroCierreMovimientoId != null, json(t));
    const ver = await leer(await R.verificar.POST(pedido(`${ORIGEN}/api/finanzas/tesoreria/verificaciones`, `erpazul_sesion=${sesionAdmin}`, { cajaMovimientoIds: [t.retiroCierreMovimientoId], importeVerificado: 2000, idempotencyKey: clave("verif") })));
    requerir("Tesorería la verifica", ver.ok === true, `${ver.status} ${ver.error ?? ""} ${ver.codigo ?? ""}`);
    const vf = await c.verificacionEfectivo.findFirst({ where: { localId: localA.id, vigente: true }, orderBy: { id: "desc" } });

    const pv = await herramienta("anular_pago_proveedor", uAdmin, { localId: localA.id, pago: pago4, motivo: "verificada" });
    ok("previsualiza y da confirmacionId: no bloquea", !pv.error && typeof pv.datos?.confirmacionId === "string", pv.texto);
    ok("con el aviso de Tesorería y los números", pv.datos?.verificadaPorTesoreria?.length === 1 && /verificada por Tesorería/.test(pv.datos.verificadaPorTesoreria[0]) && /\$ 1\.000,00|\$ 3\.000,00|\$ 4\.000,00/.test(pv.datos.verificadaPorTesoreria[0]), json(pv.datos?.verificadaPorTesoreria));
    {
      // La hoja de la pantalla, sobre la vista previa REAL de la ruta: el aviso
      // sale aparte, idéntico al del chat, y no queda repetido en los puntos.
      const previa = await comoPantalla(uAdmin, R.anularPago, "GET", `/api/finanzas/pagos-proveedores/${C4.cuentaId}/pagos/${pago4}/anular`, { params: { cuentaId: String(C4.cuentaId), pagoId: String(pago4) }, contexto: enA });
      igual("la hoja: el aviso de Tesorería es el que manda el servidor", avisosDeTesoreria(previa), pv.datos.verificadaPorTesoreria);
      const puntos = puntosDeLaPrevia(previa);
      ok("y los puntos son los renglones del servidor sin el aviso", puntos.length === previa.renglones.length - 1 && !puntos.includes(pv.datos.verificadaPorTesoreria[0]) && puntos.every((r) => previa.renglones.includes(r)), json(puntos));
    }
    const rv = await herramienta("anular_pago_proveedor", uAdmin, { localId: localA.id, pago: pago4, motivo: "verificada", confirmacionId: pv.datos.confirmacionId });
    ok("confirmar anula", !rv.error && rv.datos?.aplicado === true && rv.datos?.cajaVerificadaPorTesoreria === true, rv.texto);
    const fb = await filasBitacora("pago_proveedor.anular", pago4);
    ok("la fila de Bitácora lleva la marca de Tesorería", fb.length === 1 && campos(fb[0]).some((x) => x.label === "Caja verificada por Tesorería" && new RegExp(`#${vf.id}`).test(x.despues ?? "")), json(campos(fb[0])));
    igual("la verificación no se toca", await c.verificacionEfectivo.findUnique({ where: { id: vf.id }, select: { vigente: true, diferencia: true } }), { vigente: true, diferencia: vf.diferencia });
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("5 · la pantalla: las mismas rutas, con el motivo, y el detalle dice quién");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const K5 = await cajaNueva();
    await vender(K5, 3);
    const C5 = await compra(800);
    const pago5 = await pagarProveedor(C5.cuentaId, 800, K5.turnoId);
    const rutaPago = `/api/finanzas/pagos-proveedores/${C5.cuentaId}/pagos/${pago5}/anular`;
    const params = { cuentaId: String(C5.cuentaId), pagoId: String(pago5) };

    const f0 = await foto();
    const sinMotivo = await comoPantalla(uA, R.anularPago, "POST", rutaPago, { cuerpo: { motivo: "   " }, params, contexto: enA });
    ok("sin motivo, la ruta rechaza", sinMotivo.status >= 400 && sinMotivo.ok === false, json(sinMotivo));
    igual("y no escribe nada", await foto(), f0);

    const hecho = await comoPantalla(uA, R.anularPago, "POST", rutaPago, { cuerpo: { motivo: "pagado dos veces" }, params, contexto: enA });
    ok("con motivo, la pantalla anula", hecho.status === 200 && hecho.ok === true && hecho.aplicado === true, json(hecho));
    const fb = await filasBitacora("pago_proveedor.anular", pago5);
    igual("UNA fila de Bitácora, de la pantalla (sin origen MCP), con el motivo", [fb.length, fb[0]?.origen ?? null, motivoDe(fb[0])], [1, null, ["pagado dos veces"]]);
    const det = await comoPantalla(uA, R.cuenta, "GET", `/api/finanzas/pagos-proveedores/${C5.cuentaId}`, { params: { cuentaId: String(C5.cuentaId) }, contexto: enA });
    const anulado = det.pagosAnulados?.[0];
    igual("el detalle: el pago sigue, anulado, con quién y por qué", [det.pagos?.length, det.pagosAnulados?.length, anulado?.id, anulado?.anulacion?.porNombre, anulado?.anulacion?.motivo], [0, 1, pago5, uA.nombre, "pagado dos veces"]);
    igual("y la deuda volvió", det.cuenta?.saldo, 800);

    // Un pago de un gasto, desde la pantalla: su ruta.
    const G5 = await gastoNuevo(500, { monto: 500, turnoId: K5.turnoId }, "Gas");
    const pg = await comoPantalla(uA, R.anularPagoGasto, "POST", `/api/finanzas/gastos/${G5.gastoId}/pagos/${G5.pagoId}/anular`, { cuerpo: { motivo: "era de otro mes" }, params: { gastoId: String(G5.gastoId), pagoId: String(G5.pagoId) }, contexto: enA });
    ok("un pago de gasto, desde la pantalla", pg.status === 200 && pg.aplicado === true, json(pg));
    const dg = await comoPantalla(uA, R.gasto, "GET", `/api/finanzas/gastos/${G5.gastoId}`, { params: { gastoId: String(G5.gastoId) }, contexto: enA });
    igual("el gasto sigue vigente, debe de nuevo, y el pago anulado dice quién", [dg.gasto?.anulacion, dg.gasto?.saldo, dg.pagosAnulados?.[0]?.anulacion?.porNombre], [null, 500, uA.nombre]);

    // El gasto entero, desde la pantalla.
    const ge = await comoPantalla(uA, R.anularGasto, "POST", `/api/finanzas/gastos/${G5.gastoId}/anular`, { cuerpo: { motivo: "no correspondía" }, params: { gastoId: String(G5.gastoId) }, contexto: enA });
    ok("el gasto entero, desde la pantalla", ge.status === 200 && ge.aplicado === true, json(ge));
    const dg2 = await comoPantalla(uA, R.gasto, "GET", `/api/finanzas/gastos/${G5.gastoId}`, { params: { gastoId: String(G5.gastoId) }, contexto: enA });
    igual("el gasto anulado dice quién y por qué, y ya no se puede pagar", [dg2.gasto?.anulacion?.porNombre, dg2.gasto?.anulacion?.motivo, dg2.puedePagar], [uA.nombre, "no correspondía", false]);
  }
} finally {
  await c.local.updateMany({ where: { nombre: { startsWith: "ci-anular-gp-" }, activo: true }, data: { activo: false } }).catch(() => {});
  await c.$disconnect();
}

console.log(`\nAfirmaciones que pasaron: ${pasadas}`);
console.log(`${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const x of fallas) console.log(`  ✗ ${x}`);
  process.exit(1);
}
process.exit(0);
