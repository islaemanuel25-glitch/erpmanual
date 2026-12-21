// ANULAR UNA VENTA: LOS PUNTOS DEL CLIENTE Y LA CAJA YA VERIFICADA POR
// TESORERÍA, CONTRA POSTGRES (2026-12-05).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/anulacionPuntosTesoreria.mjs
//
// ── QUÉ SE PRUEBA ──────────────────────────────────────────────────────────
//
// Los dos arreglos de la anulación (`lib/pos-ventas/reversionVenta.js` +
// `lib/pos-ventas/avisosDeLaAnulacion.js`), por el botón —la ruta llamada como
// la pantalla— y por anular_venta —`ejecutarHerramienta`, como el servidor MCP—:
//
//   1. Una venta que sumó puntos: se descuentan, en la misma transacción, con
//      la nota "Anulación de venta #N" y en la MISMA fila de Bitácora. El botón
//      y la herramienta dejan lo mismo.
//   2. Una venta pagada con puntos: se devuelven.
//   3. Un cliente que ya gastó los puntos: se anula igual (decisión del
//      2026-12-06), se descuenta lo que hay, el saldo queda en 0, la vista
//      previa lo dice y la Bitácora guarda la diferencia.
//   6. Dos correcciones seguidas de la misma venta ajustan contra lo vigente,
//      y anular después descuenta lo que quedó.
//   4. Una caja verificada por Tesorería: el aviso con fecha, quién, el
//      esperado y la diferencia; la anulación se hace igual y la Bitácora queda
//      marcada.
//   5. Una caja sin verificar (abierta o cerrada): sin aviso.
//
// Siembra directa (grupo, local, rol, usuario, producto, clientes, la
// configuración de puntos); cada OPERACIÓN por su ruta: abrir y cerrar la caja,
// vender, canjear puntos desde la ficha del cliente, verificar en Tesorería.
//
// NO DESMONTA: una verificación no se borra (triggers). Corre en la base de
// desarrollo; `clientePrisma.mjs` en ESCRITURA exige host local.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
const jwt = (await import("jsonwebtoken")).default;
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-anulacion-puntos-0123456789abcdef";
const SECRETO = process.env.AUTH_SECRET;
const { NextRequest } = await import("next/server");

const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { ejecutarHerramienta, herramientasDeLaConexion } = await import("../../lib/mcp/servidorMcp.js");
const { HERRAMIENTAS_ESCRITURA } = await import("../../lib/mcp/herramientasEscritura.js");
const { renglonesDelPanelDeAnular } = await import("../../lib/mcp/anulacionDelChat.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { firmarTokenOperador, OperadorCookie } = await import("../../lib/operador.js");
const { itemCrearPayload } = await import("../../lib/pos-ventas/payloadVenta.js");
const { DENOMINACIONES } = await import("../../lib/caja/conteoBilletes.js");
const { fechaHoraAR } = await import("../../lib/fechas/formatearFechaHora.js");
const { CODIGOS_PUNTOS_ANULACION } = await import("../../lib/pos-ventas/avisosDeLaAnulacion.js");
const { crearProductoVendible } = await import("./fixturePos.mjs");
const { turnoOperativoDeSesion } = await import("./fixtureTurnoOperativo.mjs");

const R = {
  abrir: await import("../../app/api/pos-ventas/turnos/abrir/route.js"),
  vender: await import("../../app/api/pos-ventas/crear/route.js"),
  cierreIniciar: await import("../../app/api/pos-ventas/cierres/iniciar/route.js"),
  cierreConfirmar: await import("../../app/api/pos-ventas/cierres/[token]/confirmar/route.js"),
  anular: await import("../../app/api/pos-ventas/venta/[id]/anular/route.js"),
  canjear: await import("../../app/api/clientes/[id]/puntos/route.js"),
  verificar: await import("../../app/api/finanzas/tesoreria/verificaciones/route.js"),
  corregir: await import("../../app/api/pos-ventas/venta/[id]/corregir/route.js"),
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

async function herramienta(nombre, usuario, args) {
  const u = await leerUsuario(c, usuario.id);
  const r = await ejecutarHerramienta(HERRAMIENTA[publicada(nombre, args)], args, { usuario: u, clienteId: null, origen: ORIGEN, db: c });
  const texto = r.content?.[0]?.text ?? "";
  let datos = null;
  try { datos = JSON.parse(texto); } catch { datos = null; }
  return { error: r.isError === true, texto, datos };
}

/** La ruta de anular como la llama el panel, con la cookie de sesión del usuario. */
async function comoPantalla(usuario, metodo, ventaId, cuerpo) {
  const u = await leerUsuario(c, usuario.id);
  const headers = { cookie: cookiesDelUsuario(u, null) };
  if (cuerpo !== undefined) headers["content-type"] = "application/json";
  const req = new NextRequest(new URL(`/api/pos-ventas/venta/${ventaId}/anular`, ORIGEN), { method: metodo, headers, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
  let res;
  await conAuditoriaPropia(async () => {
    res = await R.anular[metodo](req, { params: Promise.resolve({ id: String(ventaId) }) });
    await flushAuditoria(c, getStore());
  });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}

function desgloseDe(monto) {
  const d = {};
  let resto = monto;
  for (const { valor } of DENOMINACIONES) {
    const n = Math.floor(resto / valor);
    if (n > 0) { d[valor] = n; resto -= n * valor; }
  }
  if (resto !== 0) throw new Error(`desgloseDe: ${monto} no es múltiplo de 100`);
  return d;
}

const marca = `ci-anul-pts-${Date.now()}`;
let n = 0;
const clave = (s = "") => `${marca}-${s}${(n += 1)}`;

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  const local = await c.local.create({ data: { nombre: `${marca}-local`, tipo: "local" } });
  await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: local.id } });
  await c.configuracionLocal.create({ data: { localId: local.id, exigirOperador: false, allowNegativeStock: false } });
  const PERMISOS = [
    "pos.usar", "ventas.ver", "ventas.corregir_completa", "ventas.corregir_turno_cerrado",
    "clientes.puntos.canjear", "tesoreria.ver", "tesoreria.verificar_efectivo",
  ];
  const rol = await c.rol.create({ data: { nombre: `${marca}-rol`, permisos: PERMISOS } });
  const uA = await c.usuario.create({ data: { nombre: `${marca}-Marta`, email: `${marca}@ci.local`, passwordHash: "x", rolId: rol.id, localId: local.id, activo: true } });
  const sesion = jwt.sign({ id: uA.id, nombre: uA.nombre, email: uA.email, localId: local.id, permisos: PERMISOS }, SECRETO, { expiresIn: "1h" });
  const producto = await crearProductoVendible(c, { grupoId: grupo.id, localId: local.id, nombre: `${marca}-p`, precioVenta: 1000, precioCosto: 600, stock: 100000 });
  // 1 punto cada $100; cada punto vale $10 al canjear.
  await c.puntosConfigLocal.create({ data: { grupoId: grupo.id, localId: local.id, activo: true, reglasJson: { puntosPorPeso: 0.01 }, redencionJson: { pesoPorPunto: 10 } } });
  const cliente = (nombre) => c.cliente.create({ data: { grupoId: grupo.id, localId: local.id, nombre: `${marca}-${nombre}` } });
  const [ana, beto, carla, dani, eva, fede, gabi] = [
    await cliente("Ana"), await cliente("Beto"), await cliente("Carla"), await cliente("Dani"),
    await cliente("Eva"), await cliente("Fede"), await cliente("Gabi"),
  ];
  // La corrección completa está en beta por usuario.
  process.env.CORRECCION_VENTAS_BETA_USER_IDS = String(uA.id);

  const saldo = async (clienteId) => {
    const agg = await c.clientePuntoMovimiento.groupBy({ by: ["direccion"], where: { clienteId, localId: local.id, grupoId: grupo.id }, _sum: { puntos: true } });
    let s = 0;
    for (const r of agg) s += (r.direccion === "CREDITO" ? 1 : -1) * Number(r._sum.puntos || 0);
    return s;
  };
  const movsDeLaAnulacion = async (ventaId) =>
    (await c.clientePuntoMovimiento.findMany({ where: { ventaId, correccionId: { gt: 0 } }, orderBy: { id: "asc" }, select: { clienteId: true, direccion: true, tipo: true, puntos: true, puntosNoDescontados: true, nota: true } }));
  const filasBitacora = (ventaId) => c.auditoriaBitacora.findMany({ where: { accion: "venta.anular", entidadId: String(ventaId) }, orderBy: { id: "asc" } });
  const campos = (fila) => (fila?.cambios ?? []).flatMap((x) => x.campos ?? []);
  const sinCliente = (s) => s.replaceAll(`${marca}-`, "");

  async function cajaNueva() {
    const op = await c.operadorLocal.create({ data: { nombre: `${marca}-op${(n += 1)}`, pinHash: "x", localId: local.id } });
    const cookie = `erpazul_sesion=${sesion}; ${OperadorCookie.nombre}=${firmarTokenOperador({ operadorId: op.id, nombre: op.nombre, localId: local.id })}`;
    const r = await leer(await R.abrir.POST(pedido(`${ORIGEN}/api/pos-ventas/turnos/abrir`, cookie, { montoInicial: 1000, turnoOperativoId: await turnoOperativoDeSesion(c, sesion) })));
    requerir("abre la caja", r.ok === true, `${r.status} ${r.error ?? ""}`);
    return { cookie, turnoId: r.turno.id };
  }
  async function vender(caja, { unidades, clienteId = null, puntosCanje = 0 }) {
    const r = await leer(await R.vender.POST(pedido(`${ORIGEN}/api/pos-ventas/crear`, caja.cookie, {
      clientTxnId: clave("v"), localId: local.id, clienteId, turnoId: caja.turnoId, formaPago: "EFECTIVO",
      esFiado: false, descuento: 0, descuentoPorPuntos: puntosCanje * 10, puntosCanje,
      items: [itemCrearPayload({ productoBaseId: producto.baseId, nombre: "P", precio: 1000, cantidad: unidades, precioCosto: 600 })],
    })));
    requerir(`vende ${unidades} u.${clienteId ? " a un cliente" : ""}${puntosCanje ? ` canjeando ${puntosCanje} puntos` : ""}`, r.ok === true, `${r.status} ${r.error ?? ""}`);
    return c.venta.findUnique({ where: { id: r.ventaId ?? r.venta?.id }, select: { id: true, numero: true, version: true, total: true } });
  }
  async function cerrar(caja, cambio, retiro) {
    const ini = await leer(await R.cierreIniciar.POST(pedido(`${ORIGEN}/api/pos-ventas/cierres/iniciar`, caja.cookie, { turnoId: caja.turnoId, desgloseCambio: desgloseDe(cambio) })));
    requerir("inicia el cierre", ini.ok === true, `${ini.status} ${ini.error ?? ""}`);
    const fin = await leer(await R.cierreConfirmar.POST(pedido(`${ORIGEN}/api/pos-ventas/cierres/${ini.cierre.token}/confirmar`, caja.cookie, { desgloseRetiroContado: desgloseDe(retiro) }), conToken(ini.cierre.token)));
    requerir("confirma el cierre", fin.ok === true, `${fin.status} ${fin.error ?? ""}`);
  }
  /** Lo que una anulación podría tocar. */
  async function foto() {
    const [anuladas, correcciones, puntos, bitacora, stock, turnos] = await Promise.all([
      c.venta.count({ where: { localId: local.id, anuladaEn: { not: null } } }),
      c.ventaCorreccion.count({ where: { localId: local.id } }),
      c.clientePuntoMovimiento.count({ where: { localId: local.id } }),
      c.auditoriaBitacora.count({ where: { localId: local.id } }),
      c.stockLocal.aggregate({ where: { localId: local.id }, _sum: { cantidad: true } }),
      c.turno.aggregate({ where: { localId: local.id }, _sum: { montoEsperadoEfectivo: true, diferenciaEfectivo: true } }),
    ]);
    return JSON.parse(JSON.stringify({ anuladas, correcciones, puntos, bitacora, stock: stock._sum, turnos: turnos._sum }));
  }
  /** La previsualización de anular_venta y el GET del panel: tienen que decir lo mismo. */
  async function previas(venta, motivo = "prueba") {
    const p = await herramienta("anular_venta", uA, { localId: local.id, venta: venta.numero, motivo });
    const g = await comoPantalla(uA, "GET", venta.id);
    return { p, g };
  }

  const caja = await cajaNueva();
  ok("siembra lista", true);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("1 · una venta que sumó puntos: se descuentan (botón y anular_venta)");
  // ═════════════════════════════════════════════════════════════════════════
  {
    // Dos ventas gemelas de $5.000 a dos clientes: 50 puntos cada una.
    const vAna = await vender(caja, { unidades: 5, clienteId: ana.id });
    const vBeto = await vender(caja, { unidades: 5, clienteId: beto.id });
    igual("cada una sumó 50 puntos", [await saldo(ana.id), await saldo(beto.id)], [50, 50]);

    const antes = await foto();
    const { p, g } = await previas(vBeto, "cobrada dos veces");
    ok("la previsualización da confirmacionId", typeof p.datos?.confirmacionId === "string", p.texto);
    const esperado = `Puntos de Beto: se le descuentan los 50 puntos que sumó con esta venta. Su saldo pasa de 50 a 0.`;
    igual("el GET del panel trae el renglón de los puntos", (g.puntos?.renglones ?? []).map(sinCliente), [esperado]);
    igual("anular_venta dice exactamente lo mismo que el panel", p.datos?.alAnular, renglonesDelPanelDeAnular(g));
    igual("y el campo puntos es ese renglón", (p.datos?.puntos ?? []).map(sinCliente), [esperado]);
    igual("sin aviso de Tesorería: la caja está abierta y sin verificar", [g.tesoreria, p.datos?.verificadaPorTesoreria], [null, null]);
    igual("previsualizar no escribe nada", await foto(), antes);

    // Ana por el botón; Beto por la herramienta.
    const b = await comoPantalla(uA, "POST", vAna.id, { motivo: "cobrada dos veces", version: vAna.version });
    igual("el botón anula", [b.status, b.ok, b.movimientosPuntos], [200, true, 1]);
    const r = await herramienta("anular_venta", uA, { localId: local.id, venta: vBeto.numero, motivo: "cobrada dos veces", confirmacionId: p.datos.confirmacionId });
    ok("anular_venta anula", !r.error && r.datos?.aplicado === true, r.texto);
    igual("los dos clientes quedan en 0", [await saldo(ana.id), await saldo(beto.id)], [0, 0]);
    const mA = await movsDeLaAnulacion(vAna.id);
    const mB = await movsDeLaAnulacion(vBeto.id);
    igual("el botón deja UN débito AJUSTE de 50 con su nota", mA.map((m) => [m.direccion, m.tipo, m.puntos, m.nota]), [["DEBITO", "AJUSTE", 50, `Anulación de venta #${vAna.numero}`]]);
    igual("y anular_venta deja lo mismo", mB.map((m) => [m.direccion, m.tipo, m.puntos]), mA.map((m) => [m.direccion, m.tipo, m.puntos]));
    const corrDe = async (id) => (await c.ventaCorreccion.findFirst({ where: { ventaId: id, tipo: "ANULACION" }, select: { id: true, impactoCaja: true } }));
    const cA = await corrDe(vAna.id);
    const movA = await c.clientePuntoMovimiento.findFirst({ where: { ventaId: vAna.id, correccionId: { gt: 0 } } });
    igual("el movimiento es de la corrección de la anulación (misma transacción)", movA.correccionId, cA.id);
    const fA = await filasBitacora(vAna.id);
    const fB = await filasBitacora(vBeto.id);
    igual("UNA fila de Bitácora por anulación", [fA.length, fB.length], [1, 1]);
    const ptsDe = (f) => campos(f).filter((x) => /^Puntos de /.test(x.label)).map((x) => [sinCliente(x.label), x.antes, x.despues]);
    igual("con los puntos adentro de esa fila", ptsDe(fA[0]), [["Puntos de Ana", "50", "0"]]);
    igual("igual por anular_venta (origen MCP)", [ptsDe(fB[0]), fB[0].origen], [[["Puntos de Beto", "50", "0"]], "MCP"]);
    ok("sin marca de Tesorería", !campos(fA[0]).some((x) => x.label === "Caja verificada por Tesorería"));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("2 · una venta pagada con puntos: se devuelven");
  // ═════════════════════════════════════════════════════════════════════════
  {
    await vender(caja, { unidades: 10, clienteId: carla.id }); // +100
    const v = await vender(caja, { unidades: 2, clienteId: carla.id, puntosCanje: 40 }); // −40 y +20
    igual("Carla quedó en 80 (100 − 40 + 20)", await saldo(carla.id), 80);
    const { p, g } = await previas(v, "pagó con puntos");
    const esperado = "Puntos de Carla: se le descuentan los 20 puntos que sumó con esta venta y se le devuelven los 40 puntos que usó para pagarla. Su saldo pasa de 80 a 100.";
    igual("la vista previa lo dice", (g.puntos?.renglones ?? []).map(sinCliente), [esperado]);
    igual("anular_venta igual", p.datos?.alAnular, renglonesDelPanelDeAnular(g));
    const r = await herramienta("anular_venta", uA, { localId: local.id, venta: v.numero, motivo: "pagó con puntos", confirmacionId: p.datos.confirmacionId });
    ok("anula", !r.error && r.datos?.aplicado === true, r.texto);
    igual("los 40 usados vuelven y los 20 sumados se van: 100", await saldo(carla.id), 100);
    igual("con UN crédito por el neto: 40 usados − 20 sumados = 20", (await movsDeLaAnulacion(v.id)).map((m) => [m.direccion, m.puntos, m.nota]), [["CREDITO", 20, `Anulación de venta #${v.numero}`]]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("3 · el cliente ya gastó los puntos: se anula igual, saldo 0");
  // ═════════════════════════════════════════════════════════════════════════
  {
    // Decisión del 2026-12-06: no frena. Dani por el botón, Eva por anular_venta.
    const canjear = async (cl, puntos) => {
      const r = await leer(await R.canjear.POST(pedido(`${ORIGEN}/api/clientes/${cl.id}/puntos`, `erpazul_sesion=${sesion}`, { puntos }), { params: Promise.resolve({ id: String(cl.id) }) }));
      requerir(`canjea ${puntos} desde su ficha`, r.ok === true, `${r.status} ${r.error ?? ""}`);
    };
    const vDani = await vender(caja, { unidades: 5, clienteId: dani.id }); // +50
    const vEva = await vender(caja, { unidades: 5, clienteId: eva.id }); // +50
    await canjear(dani, 45);
    await canjear(eva, 45);
    igual("a los dos les quedan 5", [await saldo(dani.id), await saldo(eva.id)], [5, 5]);

    const { p, g } = await previas(vEva, "mal cargada");
    igual("el panel la ofrece igual", [g.anulable, g.motivoBloqueo], [true, null]);
    igual("con el aviso y los números", (g.puntos?.renglones ?? []).map(sinCliente), ["El cliente Eva ya usó 45 de los puntos de esta venta: se descuentan 5 y su saldo queda en 0."]);
    igual("anular_venta dice exactamente lo mismo que el panel", p.datos?.alAnular, renglonesDelPanelDeAnular(g));
    ok("y da confirmacionId", typeof p.datos?.confirmacionId === "string", p.texto);

    const b = await comoPantalla(uA, "POST", vDani.id, { motivo: "mal cargada", version: vDani.version });
    igual("el botón anula", [b.status, b.ok], [200, true]);
    const r = await herramienta("anular_venta", uA, { localId: local.id, venta: vEva.numero, motivo: "mal cargada", confirmacionId: p.datos.confirmacionId });
    ok("anular_venta anula", !r.error && r.datos?.aplicado === true, r.texto);
    igual("los dos quedan en 0, nunca negativo", [await saldo(dani.id), await saldo(eva.id)], [0, 0]);
    const mD = await movsDeLaAnulacion(vDani.id);
    const mE = await movsDeLaAnulacion(vEva.id);
    // Y, desde el 2026-12-21 (AUD-61), cuántos faltaron: en su columna y en la nota.
    igual(
      "el movimiento registra lo realmente descontado: 5, y los 45 que faltaron",
      mD.map((m) => [m.direccion, m.tipo, m.puntos, m.puntosNoDescontados, m.nota]),
      [["DEBITO", "AJUSTE", 5, 45, `Anulación de venta #${vDani.numero} — faltaron 45 puntos por descontar (ya usados)`]],
    );
    igual("anular_venta deja lo mismo", mE.map((m) => [m.direccion, m.tipo, m.puntos]), mD.map((m) => [m.direccion, m.tipo, m.puntos]));
    const ptsDe = (f) => campos(f).filter((x) => /^Puntos /.test(x.label)).map((x) => [sinCliente(x.label), x.antes, x.despues]);
    const fD = await filasBitacora(vDani.id);
    const fE = await filasBitacora(vEva.id);
    igual("UNA fila de Bitácora cada una", [fD.length, fE.length], [1, 1]);
    igual("con el saldo y la diferencia sin descontar", ptsDe(fD[0]), [["Puntos de Dani", "5", "0"], ["Puntos sin descontar de Dani (ya usados)", null, "45"]]);
    igual("igual por anular_venta", ptsDe(fE[0]), [["Puntos de Eva", "5", "0"], ["Puntos sin descontar de Eva (ya usados)", null, "45"]]);
    const corr = await c.ventaCorreccion.findFirst({ where: { ventaId: vDani.id, tipo: "ANULACION" }, select: { impactoCaja: true } });
    igual("y la corrección guarda lo descontado y lo que no", (corr.impactoCaja?.puntos ?? []).map((x) => [x.descontado, x.noDescontado, x.saldoDespues]), [[5, 45, 0]]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("4 · caja verificada por Tesorería: aviso, y se anula igual");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const k = await cajaNueva();
    const v1 = await vender(k, { unidades: 3 });
    const v2 = await vender(k, { unidades: 3 });
    await cerrar(k, 1000, 6000); // fondo 1.000 + ventas 6.000: contó justo
    const t = await c.turno.findUnique({ where: { id: k.turnoId }, select: { retiroCierreMovimientoId: true, montoEsperadoEfectivo: true, montoRealEfectivo: true, diferenciaEfectivo: true } });
    requerir("la caja cerró con su entrega", t.retiroCierreMovimientoId != null, json(t));
    const ver = await leer(await R.verificar.POST(pedido(`${ORIGEN}/api/finanzas/tesoreria/verificaciones`, `erpazul_sesion=${sesion}`, { cajaMovimientoIds: [t.retiroCierreMovimientoId], importeVerificado: 6000, idempotencyKey: clave("verif") })));
    requerir("Tesorería la verifica", ver.ok === true, `${ver.status} ${ver.error ?? ""} ${ver.codigo ?? ""}`);
    const vf = await c.verificacionEfectivo.findFirst({ where: { localId: local.id, vigente: true }, orderBy: { id: "desc" } });

    const esperadoAntes = Number(t.montoEsperadoEfectivo);
    const contado = Number(t.montoRealEfectivo);
    const plata = (x) => `$ ${x.toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const palabras = (d) => (Math.round(d * 100) === 0 ? "sin diferencia" : `${d < 0 ? "faltante" : "sobrante"} ${plata(Math.abs(d))}`);
    const aviso = (eAntes) =>
      `Esta caja ya fue verificada por Tesorería el ${fechaHoraAR(vf.verificadaEn)} por ${uA.nombre}. Al anular, el esperado pasa de ${plata(eAntes)} a ${plata(eAntes - 3000)} y la diferencia de la verificación de ${palabras(contado - eAntes)} a ${palabras(contado - (eAntes - 3000))}.`;
    igual("la caja esperaba 7.000 y contó 7.000", [esperadoAntes, contado], [7000, 7000]);

    const antes = await foto();
    const { p, g } = await previas(v1, "duplicada");
    igual("el GET del panel trae el aviso con los números", g.tesoreria?.aviso, aviso(7000));
    ok("dice 'de $ 7.000,00 a $ 4.000,00' y 'de sin diferencia a sobrante $ 3.000,00'", /de \$ 7\.000,00 a \$ 4\.000,00 y la diferencia de la verificación de sin diferencia a sobrante \$ 3\.000,00/.test(g.tesoreria?.aviso ?? ""), g.tesoreria?.aviso);
    igual("el panel la sigue ofreciendo: avisa, no frena", g.anulable, true);
    igual("anular_venta dice lo mismo que el panel", p.datos?.alAnular, renglonesDelPanelDeAnular(g));
    igual("y devuelve el aviso aparte", p.datos?.verificadaPorTesoreria, aviso(7000));
    igual("previsualizar no escribe", await foto(), antes);

    const r = await herramienta("anular_venta", uA, { localId: local.id, venta: v1.numero, motivo: "duplicada", confirmacionId: p.datos.confirmacionId });
    ok("anular_venta anula igual", !r.error && r.datos?.aplicado === true && r.datos?.cajaVerificadaPorTesoreria === true, r.texto);
    const t1 = await c.turno.findUnique({ where: { id: k.turnoId }, select: { montoEsperadoEfectivo: true, diferenciaEfectivo: true } });
    igual("el cierre quedó como dijo el aviso: esperado 4.000, sobrante 3.000", [Number(t1.montoEsperadoEfectivo), Number(t1.diferenciaEfectivo)], [4000, 3000]);
    const marcaDe = (f) => campos(f).filter((x) => x.label === "Caja verificada por Tesorería").map((x) => x.despues);
    const f1 = await filasBitacora(v1.id);
    igual("UNA fila de Bitácora, marcada con la verificación", [f1.length, marcaDe(f1[0])], [1, [`Sí: verificación #${vf.id} del ${fechaHoraAR(vf.verificadaEn)} por ${uA.nombre}`]]);
    const corr = await c.ventaCorreccion.findFirst({ where: { ventaId: v1.id, tipo: "ANULACION" }, select: { impactoCaja: true } });
    igual("y la corrección guarda qué verificación tocó", corr.impactoCaja?.verificadaPorTesoreria?.verificacionId, vf.id);
    igual("la verificación de Tesorería no se toca", (await c.verificacionEfectivo.findUnique({ where: { id: vf.id }, select: { vigente: true, diferencia: true } })), { vigente: true, diferencia: vf.diferencia });

    // La segunda, por el botón: el aviso ya parte del esperado nuevo.
    const g2 = await comoPantalla(uA, "GET", v2.id);
    igual("la siguiente vista previa parte de 4.000", g2.tesoreria?.aviso, aviso(4000));
    const vv2 = await c.venta.findUnique({ where: { id: v2.id }, select: { version: true } });
    const b = await comoPantalla(uA, "POST", v2.id, { motivo: "duplicada", version: vv2.version });
    igual("el botón también anula", [b.status, b.ok], [200, true]);
    const f2 = await filasBitacora(v2.id);
    igual("con la misma marca", marcaDe(f2[0]), [`Sí: verificación #${vf.id} del ${fechaHoraAR(vf.verificadaEn)} por ${uA.nombre}`]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("5 · caja sin verificar: sin aviso");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const v = await vender(caja, { unidades: 1 });
    const g = await comoPantalla(uA, "GET", v.id);
    igual("caja abierta sin verificar: tesoreria null", [g.anulable, g.tesoreria], [true, null]);
    ok("y ningún renglón habla de Tesorería", !renglonesDelPanelDeAnular(g).some((x) => /Tesorería/.test(x)), json(renglonesDelPanelDeAnular(g)));
    const k2 = await cajaNueva();
    const v2 = await vender(k2, { unidades: 2 });
    await cerrar(k2, 1000, 2000);
    const g2 = await comoPantalla(uA, "GET", v2.id);
    igual("caja cerrada sin verificar: con el ajuste del cierre, sin aviso", [g2.anulable, g2.cierreDelTurnoOriginal != null, g2.tesoreria], [true, true, null]);
    const b = await comoPantalla(uA, "POST", v2.id, { motivo: "sin verificar", version: v2.version });
    igual("se anula", [b.status, b.ok], [200, true]);
    ok("sin marca en la Bitácora", !campos((await filasBitacora(v2.id))[0]).some((x) => x.label === "Caja verificada por Tesorería"));
  }

  const corregir = async (v, cl, unidades) => {
    const { version } = await c.venta.findUnique({ where: { id: v.id }, select: { version: true } });
    const r = await leer(await R.corregir.POST(
      pedido(`${ORIGEN}/api/pos-ventas/venta/${v.id}/corregir`, caja.cookie, {
        motivo: `llevó ${unidades}`, idempotencyKey: clave("corr"), version, clienteId: cl.id,
        lineas: [{ productoBaseId: producto.baseId, cantidad: unidades, precio: 1000 }],
        pagos: [{ medio: "EFECTIVO", monto: unidades * 1000 }],
      }),
      { params: Promise.resolve({ id: String(v.id) }) }
    ));
    requerir(`corrige a ${unidades} u.`, r.ok === true, `${r.status} ${r.error ?? ""} ${r.code ?? ""}`);
  };
  const vigentes = async (v, cl) => {
    const movs = await c.clientePuntoMovimiento.findMany({ where: { ventaId: v.id, clienteId: cl.id, tipo: { not: "CANJE" } }, select: { direccion: true, puntos: true } });
    return movs.reduce((s, m) => s + (m.direccion === "CREDITO" ? m.puntos : -m.puntos), 0);
  };

  // ═════════════════════════════════════════════════════════════════════════
  seccion("6 · dos correcciones seguidas, y anular después");
  // ═════════════════════════════════════════════════════════════════════════
  {
    // Fede (anula anular_venta) y Gabi (anula el botón): 10 u. → 8 → 6.
    const vF = await vender(caja, { unidades: 10, clienteId: fede.id });
    const vG = await vender(caja, { unidades: 10, clienteId: gabi.id });
    igual("sumaron 100 cada uno", [await saldo(fede.id), await saldo(gabi.id)], [100, 100]);
    await corregir(vF, fede, 8);
    igual("primera corrección: 80", [await saldo(fede.id), await vigentes(vF, fede)], [80, 80]);
    await corregir(vF, fede, 6);
    // Antes la segunda ajustaba contra las 100 del alta: −40 y saldo 40.
    igual("segunda corrección: 60, contra lo vigente y no contra el alta", [await saldo(fede.id), await vigentes(vF, fede)], [60, 60]);
    const ajustes = await c.clientePuntoMovimiento.findMany({ where: { ventaId: vF.id, tipo: "AJUSTE" }, orderBy: { id: "asc" }, select: { direccion: true, puntos: true } });
    igual("dos ajustes de −20", ajustes.map((m) => [m.direccion, m.puntos]), [["DEBITO", 20], ["DEBITO", 20]]);
    // Subir también va contra lo vigente: 6 → 9 suma 30.
    await corregir(vG, gabi, 8);
    await corregir(vG, gabi, 6);
    await corregir(vG, gabi, 9);
    igual("Gabi: 100 → 80 → 60 → 90", [await saldo(gabi.id), await vigentes(vG, gabi)], [90, 90]);

    const { p, g } = await previas(vF, "anular corregida");
    igual("la vista previa descuenta lo vigente", (g.puntos?.renglones ?? []).map(sinCliente), ["Puntos de Fede: se le descuentan los 60 puntos que sumó con esta venta. Su saldo pasa de 60 a 0."]);
    igual("anular_venta igual que el panel", p.datos?.alAnular, renglonesDelPanelDeAnular(g));
    const r = await herramienta("anular_venta", uA, { localId: local.id, venta: vF.numero, motivo: "anular corregida", confirmacionId: p.datos.confirmacionId });
    ok("anular_venta anula la corregida", !r.error && r.datos?.aplicado === true, r.texto);
    const vGv = await c.venta.findUnique({ where: { id: vG.id }, select: { version: true } });
    const b = await comoPantalla(uA, "POST", vG.id, { motivo: "anular corregida", version: vGv.version });
    igual("el botón anula la otra", [b.status, b.ok], [200, true]);
    igual("los dos quedan en 0 y la venta no deja puntos vigentes", [await saldo(fede.id), await vigentes(vF, fede), await saldo(gabi.id), await vigentes(vG, gabi)], [0, 0, 0, 0]);
    igual("cada anulación, un débito por lo vigente", [(await movsDeLaAnulacion(vF.id)).at(-1)?.puntos, (await movsDeLaAnulacion(vG.id)).at(-1)?.puntos], [60, 90]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("7 · AUD-42: con los puntos del alta pendientes, anular y corregir no los pierden");
  // ═════════════════════════════════════════════════════════════════════════
  {
    // La acreditación falla a propósito: la base rechaza el movimiento de
    // puntos mientras se cobra. La venta entra y sus puntos quedan pendientes.
    const conPuntosRotos = async (fn) => {
      await c.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION aud42_falla() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'aud42: falla forzada'; END $$ LANGUAGE plpgsql`);
      await c.$executeRawUnsafe(`CREATE TRIGGER aud42_falla BEFORE INSERT ON "ClientePuntoMovimiento" FOR EACH ROW EXECUTE FUNCTION aud42_falla()`);
      try { return await fn(); } finally { await c.$executeRawUnsafe(`DROP TRIGGER aud42_falla ON "ClientePuntoMovimiento"`); }
    };
    const alta = async (v) => (await c.clientePuntoMovimiento.findMany({ where: { ventaId: v.id, tipo: "ACREDITACION", correccionId: 0 }, select: { puntos: true } })).map((m) => m.puntos);
    const [hugo, ines] = [await cliente("Hugo"), await cliente("Ines")];
    const vH = await conPuntosRotos(() => vender(caja, { unidades: 5, clienteId: hugo.id }));
    const vI = await conPuntosRotos(() => vender(caja, { unidades: 10, clienteId: ines.id }));
    const congelados = await c.venta.findMany({ where: { id: { in: [vH.id, vI.id] } }, orderBy: { id: "asc" }, select: { puntosAcreditables: true } });
    requerir("las dos se cobraron con sus puntos pendientes: congelados 50 y 100, nada acreditado",
      JSON.stringify([congelados.map((x) => x.puntosAcreditables), await alta(vH), await alta(vI)]) === JSON.stringify([[50, 100], [], []]),
      JSON.stringify([congelados, await alta(vH), await alta(vI)]));

    // Anular la de Hugo con el botón: la acreditación pendiente se escribe y se descuenta.
    const b = await comoPantalla(uA, "POST", vH.id, { motivo: "con puntos pendientes", version: vH.version });
    igual("se anula", [b.status, b.ok], [200, true]);
    igual("la anulación vio los 50 pendientes: alta de 50, débito de 50, saldo 0",
      [await alta(vH), (await movsDeLaAnulacion(vH.id)).map((m) => [m.direccion, m.puntos]), await saldo(hugo.id)],
      [[50], [["DEBITO", 50]], 0]);

    // Corregir la de Inés a 6 u.: ajusta contra los 100 que ganó, no contra cero.
    await corregir(vI, ines, 6);
    igual("la corrección ve los 100 pendientes: queda en 60", [await alta(vI), await saldo(ines.id), await vigentes(vI, ines)], [[100], 60, 60]);

    // Y lo que ya se resolvió no se acredita otra vez: la venta siguiente barre el local.
    await vender(caja, { unidades: 1 });
    igual("el barrido de la venta siguiente no vuelve a acreditar", [await alta(vH), await alta(vI), await saldo(hugo.id), await saldo(ines.id)], [[50], [100], 0, 60]);
  }
} catch (e) {
  fallas.push(`[${seccionActual}] excepción: ${e.message}`);
  console.error(e);
} finally {
  await c.$disconnect();
}

console.log(`\n${pasadas} afirmaciones en verde, ${fallas.length} en rojo.`);
if (fallas.length) {
  for (const f of fallas) console.log(`  ✗ ${f}`);
  process.exit(1);
}
