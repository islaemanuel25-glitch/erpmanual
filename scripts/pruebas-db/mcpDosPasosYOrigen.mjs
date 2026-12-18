// DOS PASOS SEPARADOS, ENLACES PÚBLICOS Y ORIGEN EN LA CAJA, CONTRA POSTGRES
// (tanda del MCP, 2026-12-07).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/mcpDosPasosYOrigen.mjs
//
// ── QUÉ SE PRUEBA ──────────────────────────────────────────────────────────
//
// Las herramientas como las PUBLICA el servidor (`herramientasDeLaConexion`),
// corridas por `ejecutarHerramienta`, lo mismo que corre el servidor MCP:
//
//   1. las 19 de dos pasos salen partidas: previsualizar_<nombre> anunciada de
//      solo lectura y sin confirmacionId; <nombre> con confirmacionId
//      obligatorio (`lib/mcp/dosPasos.js`);
//   2. cada ejecución sin confirmacionId: error que manda a previsualizar_<nombre>,
//      y no se escribe nada (todas las tablas del ERP contadas);
//   3. previsualizaciones de verdad: no escriben nada fuera de su confirmación;
//   4. el confirmacionId de una previsualización, en las otras 18 ejecuciones:
//      rechazo y nada escrito; en la suya, aplica, y una sola vez;
//   5. el origen en la caja (`CajaMovimiento.origen`, `VentaCorreccion.origen`):
//      un pago hecho en la pantalla de Finanzas y anulado por el chat dice alta
//      "pantalla" y anulación "chat", también para los de antes de la columna
//      (de la Bitácora, cada uno de SU fila); un retiro (gasto en efectivo), un
//      contramovimiento (anular ese gasto) y un ingreso y un retiro manuales
//      hechos por el chat dicen "chat"; los del POS, "POS"; una venta anulada
//      por el chat, "chat", y por el POS, "POS";
//   6. todos los enlaces que devolvieron las herramientas arrancan con la raíz
//      pública (https://operix.cloud) aunque el pedido llegue por el host
//      interno del contenedor.
//
// La siembra —grupo, ubicaciones, roles, usuarios, el proveedor, la compra—
// va directo, como en `anularGastosYPagos.mjs`. Cada HECHO va por el código de
// la app: la caja se abre y vende por sus rutas, el pago de pantalla por la
// ruta de Finanzas, los movimientos manuales por la ruta del POS.
//
// Lo único que se escribe a mano es el paso 5 "de antes de la columna": se
// vacía `origen` de movimientos que esta misma prueba creó, para ejercer la
// lectura de la Bitácora que usan los movimientos viejos.
//
// NO se corre contra producción: `clientePrisma.mjs` en ESCRITURA exige host
// local y NODE_ENV distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
const jwt = (await import("jsonwebtoken")).default;
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-dos-pasos-y-origen-0123456789abcdef";
const SECRETO = process.env.AUTH_SECRET;
// La raíz pública es la de producción salvo que se configure otra: la prueba
// la quiere sin configurar, que es lo que pasa en el contenedor.
delete process.env.MCP_EMISOR;
const { NextRequest } = await import("next/server");

const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { ejecutarHerramienta, herramientasDeLaConexion, anotacionesDe } = await import("../../lib/mcp/servidorMcp.js");
const { PREFIJO_PREVISUALIZAR } = await import("../../lib/mcp/dosPasos.js");
const { raizPublicaDelErp } = await import("../../lib/mcp/config.js");
const { herramientaDeLaConfirmacion } = await import("../../lib/mcp/confirmaciones.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { firmarTokenOperador, OperadorCookie } = await import("../../lib/operador.js");
const { itemCrearPayload } = await import("../../lib/pos-ventas/payloadVenta.js");
const { crearCuentaPorPagarDesdeCompra } = await import("../../lib/finanzas/pagosProveedoresServer.js");
const { crearProductoVendible } = await import("./fixturePos.mjs");
const { turnoOperativoDeSesion } = await import("./fixtureTurnoOperativo.mjs");

const R = {
  abrir: await import("../../app/api/pos-ventas/turnos/abrir/route.js"),
  vender: await import("../../app/api/pos-ventas/crear/route.js"),
  mover: await import("../../app/api/pos-ventas/caja-movimientos/crear/route.js"),
  anularVenta: await import("../../app/api/pos-ventas/venta/[id]/anular/route.js"),
  pagar: await import("../../app/api/finanzas/pagos-proveedores/[cuentaId]/pagos/route.js"),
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

// El host del pedido es el nombre INTERNO del contenedor, como en producción
// detrás del proxy: ningún enlace puede salir con él.
const ORIGEN = "https://49de2beb6774:3000";
const RAIZ = "https://operix.cloud";
const PUBLICADAS = herramientasDeLaConexion({ puedeEscribir: true });
const HERRAMIENTA = Object.fromEntries(PUBLICADAS.map((h) => [h.nombre, h]));
const leer = async (r) => ({ status: r.status, ...(await r.json().catch(() => ({}))) });
const pedido = (url, cookie, cuerpo) => {
  const req = new Request(url, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(cuerpo ?? {}) });
  Object.defineProperty(req, "nextUrl", { value: new URL(url), configurable: true });
  return req;
};

// Todos los textos que devolvieron las herramientas, para mirar sus enlaces al final.
const respuestas = [];

/** Corre una herramienta PUBLICADA, por su nombre exacto, como el usuario. */
async function herramienta(nombre, usuario, args) {
  const h = HERRAMIENTA[nombre];
  if (!h) throw new Error(`no se publica ${nombre}`);
  const u = await leerUsuario(c, usuario.id);
  const r = await ejecutarHerramienta(h, args, { usuario: u, clienteId: null, origen: ORIGEN, db: c });
  const texto = r.content?.[0]?.text ?? "";
  respuestas.push({ nombre, texto });
  let datos = null;
  try { datos = JSON.parse(texto); } catch { datos = null; }
  return { error: r.isError === true, texto, datos };
}

/** Previsualiza y, con su confirmacionId, aplica: el circuito de un cliente. */
async function dosPasos(nombre, usuario, args) {
  const p = await herramienta(`${PREFIJO_PREVISUALIZAR}${nombre}`, usuario, args);
  requerir(`${PREFIJO_PREVISUALIZAR}${nombre} devuelve un confirmacionId`, !p.error && typeof p.datos?.confirmacionId === "string", p.texto);
  const r = await herramienta(nombre, usuario, { ...args, confirmacionId: p.datos.confirmacionId });
  requerir(`${nombre} aplica con el confirmacionId de su previsualización`, !r.error, r.texto);
  return r;
}

/** Una ruta como la llama la pantalla, con la cookie del usuario y la Bitácora volcada. */
async function comoPantalla(usuario, handler, metodo, ruta, { cuerpo, params, contexto = null } = {}) {
  const u = await leerUsuario(c, usuario.id);
  const url = new URL(ruta, "http://ci");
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

/** Una ruta del POS, con su cookie de caja; `comoChat` la corre como la corre el MCP. */
async function comoPos(handler, url, cookie, cuerpo, { params, comoChat = false } = {}) {
  let res;
  await conAuditoriaPropia(
    async () => {
      res = await handler.POST(pedido(url, cookie, cuerpo), params ? { params: Promise.resolve(params) } : undefined);
      await flushAuditoria(c, getStore());
    },
    comoChat ? { origen: "MCP" } : {}
  );
  return leer(res);
}

/** Cuántas filas tiene cada tabla del ERP (las del MCP aparte). */
async function filasDelErp() {
  const tablas = await c.$queryRawUnsafe(
    `SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename NOT LIKE 'Mcp%' AND tablename <> '_prisma_migrations'`
  );
  const out = {};
  for (const { tablename } of tablas) {
    const [{ n }] = await c.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "${tablename}"`);
    out[tablename] = n;
  }
  return out;
}
const diferencias = (a, b) => Object.keys({ ...a, ...b }).filter((k) => a[k] !== b[k]).map((k) => `${k}: ${a[k]} → ${b[k]}`);
const confirmaciones = () => c.mcpConfirmacion.count();

const marca = `ci-dos-pasos-${Date.now()}`;
let n = 0;
const clave = (s = "") => `${marca}-${s}${(n += 1)}`;

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  igual("la raíz de los enlaces, sin configurar, es la pública", raizPublicaDelErp(), RAIZ);
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const localA = await c.local.create({ data: { nombre: `${marca}-localA`, tipo: "local" } });
  await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: localA.id } });
  await c.configuracionLocal.create({ data: { localId: localA.id, exigirOperador: false } });
  const rolAdmin = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const uAdmin = await c.usuario.create({
    data: { nombre: `${marca}-admin`, email: `${marca}-admin@ci.local`, passwordHash: "x", rolId: rolAdmin.id, localId: localA.id, activo: true },
  });
  const enA = { localId: localA.id, esDeposito: false };
  const sesionAdmin = jwt.sign(
    { id: uAdmin.id, nombre: uAdmin.nombre, email: uAdmin.email, rolId: rolAdmin.id, rolNombre: null, permisos: ["*"], esDuenoLocal: false, localId: localA.id, esDeposito: false },
    SECRETO,
    { expiresIn: "1h" }
  );
  const producto = await crearProductoVendible(c, { grupoId: grupo.id, localId: localA.id, nombre: `${marca}-p`, precioVenta: 1000, precioCosto: 600, stock: 100000 });
  const proveedor = await c.proveedor.create({ data: { nombre: `${marca}-Distribuidora` } });
  const categoria = await c.categoriaGasto.findFirst({ where: { activo: true, nombre: { notIn: ["Sueldos", "Consumo del personal"] } }, orderBy: { id: "asc" } });
  requerir("hay una categoría de gasto común", !!categoria);

  const op = await c.operadorLocal.create({ data: { nombre: `${marca}-op`, pinHash: "x", localId: localA.id } });
  const cookieCaja = `erpazul_sesion=${sesionAdmin}; ${OperadorCookie.nombre}=${firmarTokenOperador({ operadorId: op.id, nombre: op.nombre, localId: localA.id })}`;
  const abierta = await leer(await R.abrir.POST(pedido(`${ORIGEN}/api/pos-ventas/turnos/abrir`, cookieCaja, { montoInicial: 1000, turnoOperativoId: await turnoOperativoDeSesion(c, sesionAdmin) })));
  requerir("abre la caja", abierta.ok === true, `${abierta.status} ${abierta.error ?? ""}`);
  const turnoId = abierta.turno.id;
  async function vender(unidades) {
    const r = await leer(await R.vender.POST(pedido(`${ORIGEN}/api/pos-ventas/crear`, cookieCaja, {
      clientTxnId: clave("v"), localId: localA.id, clienteId: null, turnoId, formaPago: "EFECTIVO",
      esFiado: false, descuento: 0, descuentoPorPuntos: 0, puntosCanje: 0,
      items: [itemCrearPayload({ productoBaseId: producto.baseId, nombre: "P", precio: 1000, cantidad: unidades, precioCosto: 600 })],
    })));
    requerir(`vende ${unidades} u. en efectivo`, r.ok === true, `${r.status} ${r.error ?? ""}`);
    return c.venta.findFirstOrThrow({ where: { turnoId }, orderBy: { id: "desc" } });
  }
  async function compra(total) {
    const p = await c.pedidoProveedor.create({ data: { grupoId: grupo.id, depositoId: localA.id, creadoEnLocalId: localA.id, proveedorId: proveedor.id, estado: "ENVIADO" } });
    const { cuenta } = await c.$transaction((tx) => crearCuentaPorPagarDesdeCompra(tx, { pedidoProveedorId: p.id, localGastoId: localA.id, total, usuarioId: uAdmin.id }));
    return { pedidoId: p.id, cuentaId: cuenta.id };
  }
  await vender(20);
  const ventaParaElChat = await vender(1);
  const ventaParaElPos = await vender(2);
  const compra1 = await compra(5000);
  const compra2 = await compra(4000);
  const cajaDelChat = async () => {
    const r = await herramienta("consultar_caja", uAdmin, { localId: localA.id, turnoId });
    requerir("consultar_caja contesta", !r.error, r.texto);
    return r.datos;
  };
  const auditoria = async () => {
    const r = await herramienta("consultar_auditoria_caja", uAdmin, { localId: localA.id, turnoId });
    requerir("consultar_auditoria_caja contesta", !r.error, r.texto);
    return r.datos;
  };
  const GASTO = { localId: localA.id, gastos: [{ categoria: categoria.nombre, importe: 1200, formaPago: "efectivo", detalle: `Luz ${marca}` }] };
  const PAGO = { localId: localA.id, pagos: [{ proveedor: proveedor.nombre, importe: 1000, formaPago: "efectivo" }] };
  ok("siembra lista", true);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("1 · Las de dos pasos salen partidas en dos herramientas");
  // ═════════════════════════════════════════════════════════════════════════
  const previas = PUBLICADAS.filter((h) => h.nombre.startsWith(PREFIJO_PREVISUALIZAR));
  const EJECUCIONES = previas.map((h) => h.previsualizaPara);
  igual(
    // 21: corregir_codigo_proveedor y deshacer_correccion_codigo (2026-12-07).
    // 23: cambiar_presentacion y deshacer_cambio_presentacion (2026-12-08).
    // 25: unificar_productos y deshacer_unificacion (2026-12-08).
    // 28: configurar_limites_stock, deshacer_limites_stock y
    // finalizar_control_stock (2026-12-09).
    // 31: editar_pedido_proveedor, cambiar_estado_pedido_proveedor y
    // confirmar_recepcion (2026-12-10).
    // 33: cambiar_configuracion_operativa y
    // deshacer_cambio_configuracion_operativa (2026-12-15), cada una con su
    // previsualizar_ (lo comprueba el recorrido de `previas` de abajo).
    // 34: reprocesar_macheo_recepcion (2026-12-16).
    // 36: editar_renglon_recepcion y deshacer_edicion_renglon_recepcion
    // (2026-12-16, DAB #1104).
    "son 36, las de la orden, las de los códigos del proveedor, las de la presentación, las de unificar, las de stock, las de compras, las de la configuración operativa, la del reproceso del macheo y las de editar renglones",
    [...EJECUCIONES].sort(),
    [
      "actualizar_costos_masivo", "actualizar_precios_masivo", "anular_gasto", "anular_pago_proveedor", "anular_pedido_proveedor",
      "anular_recepcion", "anular_venta", "borrar_recepcion_preparada", "cambiar_configuracion_operativa", "cambiar_estado_pedido_proveedor", "cambiar_presentacion", "cancelar_pedido_deposito", "cancelar_transferencia",
      "configurar_limites_stock", "confirmar_recepcion",
      "contar_stock", "corregir_codigo_proveedor", "descartar_venta_en_espera", "deshacer_cambio_configuracion_operativa", "deshacer_cambio_precio", "deshacer_cambio_presentacion", "deshacer_conteo",
      "deshacer_correccion_codigo", "deshacer_edicion_renglon_recepcion", "deshacer_limites_stock", "deshacer_lista_proveedor", "deshacer_unificacion",
      "editar_pedido_proveedor", "editar_renglon_recepcion", "finalizar_control_stock", "procesar_lista_precios", "registrar_gasto", "registrar_pago_proveedor", "reprocesar_macheo_recepcion", "revertir_prueba_erp", "unificar_productos",
    ]
  );
  for (const p of previas) {
    const e = HERRAMIENTA[p.previsualizaPara];
    const a = anotacionesDe(p);
    ok(`${p.nombre}: de solo lectura y no destructiva`, a.readOnlyHint === true && a.destructiveHint === false, json(a));
    ok(`${p.nombre}: no pide confirmacionId`, !("confirmacionId" in (p.argumentos ?? {})), Object.keys(p.argumentos ?? {}).join(","));
    ok(`${p.nombre}: su descripción explica el circuito`, /PASO 1 DE 2/.test(p.descripcion) && p.descripcion.includes(e.nombre), p.descripcion.slice(0, 120));
    ok(`${e.nombre}: se publica, escribe y exige confirmacionId`, !!e && anotacionesDe(e).readOnlyHint === false && e.argumentos?.confirmacionId?.isOptional?.() === false);
    ok(`${e.nombre}: su descripción manda a previsualizar primero`, /PASO 2 DE 2/.test(e.descripcion) && e.descripcion.includes(p.nombre), e.descripcion.slice(0, 120));
    ok(`${p.nombre}: sesionPrueba sigue en las dos`, "sesionPrueba" in (p.argumentos ?? {}) === "sesionPrueba" in (e.argumentos ?? {}));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("2 · La ejecución sin confirmacionId no corre");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const antes = await filasDelErp();
    for (const nombre of EJECUCIONES) {
      const r = await herramienta(nombre, uAdmin, { localId: localA.id, motivo: "x" });
      ok(`${nombre} sin confirmacionId: error que manda a previsualizar_${nombre}`, r.error && r.texto.includes(`previsualizá primero con previsualizar_${nombre}`), r.texto.slice(0, 200));
    }
    igual("y no se escribió ninguna fila del ERP", diferencias(antes, await filasDelErp()), []);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("3 · Previsualizar no escribe nada");
  // ═════════════════════════════════════════════════════════════════════════
  // Además de éstas, cada previsualización tiene su "no escribe nada" en la
  // prueba de su herramienta, que corre por la publicada: mcpDeshacer,
  // mcpAnulaciones, anularGastosYPagos, historialDePrecios, anularRecepcion,
  // mcpRevertirPrueba, mcpStock* (contar) y bitacoraCompleta (masivas).
  const previa = {};
  for (const [nombre, args] of [
    ["registrar_gasto", GASTO],
    ["registrar_pago_proveedor", PAGO],
    ["anular_venta", { localId: localA.id, venta: ventaParaElChat.numero, motivo: "se cobró dos veces" }],
  ]) {
    const antes = await filasDelErp();
    const conf = await confirmaciones();
    const p = await herramienta(`previsualizar_${nombre}`, uAdmin, args);
    ok(`previsualizar_${nombre} contesta con confirmacionId`, !p.error && typeof p.datos?.confirmacionId === "string", p.texto.slice(0, 300));
    ok(`previsualizar_${nombre} dice el siguiente paso`, String(p.datos?.siguientePaso ?? "").includes(nombre), json(p.datos?.siguientePaso));
    igual(`previsualizar_${nombre} no escribe ninguna fila del ERP`, diferencias(antes, await filasDelErp()), []);
    igual(`previsualizar_${nombre} guarda solo su confirmación`, (await confirmaciones()) - conf, 1);
    previa[nombre] = { args, id: p.datos?.confirmacionId };
  }
  igual(
    "la confirmación queda atada a la herramienta de ejecución",
    await herramientaDeLaConfirmacion(c, { id: previa.registrar_gasto.id, usuarioId: uAdmin.id, clienteId: null }),
    "registrar_gasto"
  );

  // ═════════════════════════════════════════════════════════════════════════
  seccion("4 · Un confirmacionId solo sirve para su herramienta");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const antes = await filasDelErp();
    for (const nombre of EJECUCIONES.filter((x) => x !== "registrar_gasto")) {
      const r = await herramienta(nombre, uAdmin, { localId: localA.id, motivo: "x", confirmacionId: previa.registrar_gasto.id });
      ok(`${nombre} con el id de previsualizar_registrar_gasto: rechazo`, r.error && r.texto.includes("solo sirve para registrar_gasto") && r.texto.includes(`previsualizar_${nombre}`), r.texto.slice(0, 200));
    }
    igual("y no se escribió ninguna fila del ERP", diferencias(antes, await filasDelErp()), []);
  }
  const movsAntesDelGasto = await c.cajaMovimiento.count({ where: { turnoId } });
  const gastoDelChat = await herramienta("registrar_gasto", uAdmin, { ...GASTO, confirmacionId: previa.registrar_gasto.id });
  ok("registrar_gasto con el id de SU previsualización aplica, igual que hoy", !gastoDelChat.error && gastoDelChat.datos?.aplicado === true && gastoDelChat.datos?.gastos?.filter((g) => g.registrado).length === 1, gastoDelChat.texto.slice(0, 300));
  igual("y sacó un movimiento de la caja", (await c.cajaMovimiento.count({ where: { turnoId } })) - movsAntesDelGasto, 1);
  {
    const otraVez = await herramienta("registrar_gasto", uAdmin, { ...GASTO, confirmacionId: previa.registrar_gasto.id });
    ok("el mismo id, otra vez: no registra (de un solo uso)", otraVez.error, otraVez.texto.slice(0, 200));
    igual("sigue habiendo un solo movimiento nuevo", (await c.cajaMovimiento.count({ where: { turnoId } })) - movsAntesDelGasto, 1);
  }
  const pagoDelChat = await herramienta("registrar_pago_proveedor", uAdmin, { ...PAGO, confirmacionId: previa.registrar_pago_proveedor.id });
  ok("registrar_pago_proveedor con el id de su previsualización aplica", !pagoDelChat.error, pagoDelChat.texto.slice(0, 300));
  const ventaDelChat = await herramienta("anular_venta", uAdmin, { ...previa.anular_venta.args, confirmacionId: previa.anular_venta.id });
  ok("anular_venta con el id de su previsualización aplica", !ventaDelChat.error, ventaDelChat.texto.slice(0, 300));

  // ═════════════════════════════════════════════════════════════════════════
  seccion("5 · El origen, guardado en el movimiento");
  // ═════════════════════════════════════════════════════════════════════════
  const ORIGEN_DE = async (where) => (await c.cajaMovimiento.findMany({ where: { turnoId, ...where }, orderBy: { id: "asc" }, select: { tipo: true, origen: true } })).map((m) => [m.tipo, m.origen]);
  const gastoChat = await c.gasto.findFirstOrThrow({ where: { localId: localA.id, concepto: { contains: marca } }, orderBy: { id: "desc" } });
  igual("el retiro del gasto en efectivo del chat guarda MCP", await ORIGEN_DE({ pagoGasto: { gastoId: gastoChat.id } }), [["RETIRO", "MCP"]]);

  // Un pago a proveedor hecho en la pantalla de Finanzas, anulado por el chat.
  const pagoPantalla = await comoPantalla(uAdmin, R.pagar, "POST", `/api/finanzas/pagos-proveedores/${compra1.cuentaId}/pagos`, {
    cuerpo: { monto: 3000, medio: "EFECTIVO", turnoId, idempotencyKey: clave("pp") },
    params: { cuentaId: String(compra1.cuentaId) },
    contexto: enA,
  });
  requerir("la pantalla de Finanzas registra el pago", pagoPantalla.status === 200 || pagoPantalla.status === 201, json(pagoPantalla));
  const pagoP = await c.pagoProveedor.findFirstOrThrow({ where: { cuentaId: compra1.cuentaId }, orderBy: { id: "desc" } });
  igual("su retiro guarda PANTALLA", await ORIGEN_DE({ pagoProveedor: { id: pagoP.id } }), [["RETIRO", "PANTALLA"]]);
  await dosPasos("anular_pago_proveedor", uAdmin, { localId: localA.id, pago: pagoP.id, motivo: "se cargó a la compra equivocada" });
  igual("el ingreso que compensa la anulación del chat guarda MCP", await ORIGEN_DE({ anulacionDePagoProveedor: { id: pagoP.id } }), [["INGRESO", "MCP"]]);

  // El contramovimiento del chat: anular el gasto que hizo el chat.
  await dosPasos("anular_gasto", uAdmin, { localId: localA.id, gasto: gastoChat.id, motivo: "estaba duplicado" });
  igual("el ingreso que compensa anular el gasto guarda MCP", await ORIGEN_DE({ anulacionDePagoGasto: { gastoId: gastoChat.id } }), [["INGRESO", "MCP"]]);

  // Ingreso y retiro manuales: el MCP no tiene herramienta para ellos; la ruta
  // del POS, corrida como la corre el chat, guarda MCP; desde el POS, POS.
  for (const [tipo, monto, comoChat, esperado] of [["INGRESO", 200, true, "MCP"], ["RETIRO", 100, true, "MCP"], ["INGRESO", 300, false, "POS"], ["RETIRO", 400, false, "POS"]]) {
    const r = await comoPos(R.mover, `${ORIGEN}/api/pos-ventas/caja-movimientos/crear`, cookieCaja, { turnoId, tipo, monto, motivo: `${tipo} ${monto}`, idempotencyKey: `caja-${crypto.randomUUID()}` }, { comoChat });
    requerir(`${tipo} ${monto} por la ruta del POS`, r.ok === true, json(r));
    const m = await c.cajaMovimiento.findFirstOrThrow({ where: { turnoId, tipo, monto }, orderBy: { id: "desc" } });
    igual(`${tipo} manual ${comoChat ? "del chat" : "del POS"} guarda ${esperado}`, m.origen, esperado);
  }

  // La venta anulada por el chat ya está; otra, por la ruta del POS.
  {
    const r = await comoPos(R.anularVenta, `${ORIGEN}/api/pos-ventas/venta/${ventaParaElPos.id}/anular`, cookieCaja,
      { motivo: "el cliente devolvió todo", version: ventaParaElPos.version }, { params: { id: String(ventaParaElPos.id) } });
    requerir("el POS anula su venta", r.ok === true, json(r));
    const origenes = await c.ventaCorreccion.findMany({ where: { ventaId: { in: [ventaParaElChat.id, ventaParaElPos.id] }, tipo: "ANULACION" }, orderBy: { ventaId: "asc" }, select: { ventaId: true, origen: true } });
    igual("la corrección de cada anulación guarda su origen", origenes.map((o) => o.origen), ["MCP", "POS"]);
  }

  // Lo que muestran consultar_caja y consultar_auditoria_caja.
  {
    const d = await cajaDelChat();
    const de = (tipo, importe) => (d.movimientos ?? []).filter((m) => m.tipo === tipo && (importe == null || m.importe === importe)).map((m) => m.origen);
    igual("consultar_caja: el pago de pantalla anulado por el chat — alta pantalla, anulación chat", de("pago_anulado", 3000).sort(), ["chat", "pantalla"]);
    igual("consultar_caja: el gasto del chat y su anulación, los dos chat", de("pago_anulado", 1200), ["chat", "chat"]);
    igual("consultar_caja: ingresos manuales — chat y POS", de("ingreso").sort(), ["POS", "chat"]);
    igual("consultar_caja: retiros manuales — chat y POS", de("retiro").sort(), ["POS", "chat"]);
    igual("consultar_caja: el pago a proveedor del chat", de("pago_proveedor", 1000), ["chat"]);
    const anuladas = Object.fromEntries((d.movimientos ?? []).filter((m) => m.tipo === "venta_anulada").map((m) => [m.id, m.origen]));
    igual("consultar_caja: ventas anuladas — por el chat y por el POS", [anuladas[ventaParaElChat.id], anuladas[ventaParaElPos.id]], ["chat", "POS"]);

    const a = await auditoria();
    const ev = (tipo, importe) => (a.lineaDeTiempo ?? []).filter((e) => e.tipo === tipo && (importe == null || e.importe === importe)).map((e) => e.origen);
    igual("consultar_auditoria_caja: el pago de pantalla anulado por el chat — alta pantalla, anulación chat", ev("pago_anulado", 3000).sort(), ["chat", "pantalla"]);
    igual("consultar_auditoria_caja: ingresos manuales — chat y POS", ev("ingreso").sort(), ["POS", "chat"]);
    igual("consultar_auditoria_caja: retiros manuales — chat y POS", ev("retiro").sort(), ["POS", "chat"]);
    const anul = Object.fromEntries((a.correcciones ?? []).filter((x) => x.tipoEnElErp === "ANULACION").map((x) => [x.ventaId, x.origen]));
    igual("consultar_auditoria_caja: las anulaciones de venta — chat y POS", [anul[ventaParaElChat.id], anul[ventaParaElPos.id]], ["chat", "POS"]);
  }

  // Los de antes de la columna: el origen sale de la Bitácora, el del alta de
  // SU fila y el de la anulación de la suya. Antes salía de cualquier fila, y
  // el pago de pantalla anulado por el chat figuraba entero como del chat.
  {
    await c.cajaMovimiento.updateMany({ where: { OR: [{ pagoProveedor: { id: pagoP.id } }, { anulacionDePagoProveedor: { id: pagoP.id } }] }, data: { origen: null } });
    await c.ventaCorreccion.updateMany({ where: { ventaId: ventaParaElChat.id, tipo: "ANULACION" }, data: { origen: null } });
    const d = await cajaDelChat();
    const de = (tipo, importe) => (d.movimientos ?? []).filter((m) => m.tipo === tipo && m.importe === importe);
    const pa = de("pago_anulado", 3000);
    igual("sin origen guardado: el retiro del pago sale pantalla (de la fila del alta)", pa.filter((m) => m.signo < 0).map((m) => m.origen), ["pantalla"]);
    igual("sin origen guardado: el ingreso de la anulación sale chat (de su fila)", pa.filter((m) => m.signo > 0).map((m) => m.origen), ["chat"]);
    const vieja = (d.movimientos ?? []).find((m) => m.tipo === "venta_anulada" && m.id === ventaParaElChat.id);
    igual("sin origen guardado: la venta anulada por el chat sale chat (de su fila)", vieja?.origen, "chat");
    const a = await auditoria();
    igual("y lo mismo en consultar_auditoria_caja", (a.lineaDeTiempo ?? []).filter((e) => e.tipo === "pago_anulado" && e.importe === 3000).map((e) => e.origen).sort(), ["chat", "pantalla"]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("6 · Los enlaces, con la raíz pública");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const enlaces = respuestas.flatMap((r) => (r.texto.match(/https?:\/\/[^\s"'<>)\\]+/g) ?? []).map((u) => [r.nombre, u]));
    const conEnlace = [...new Set(enlaces.map(([nombre]) => nombre))].sort();
    ok("hubo enlaces para mirar", enlaces.length >= 5, `${enlaces.length} en ${conEnlace.join(", ")}`);
    console.log(`    (${enlaces.length} enlaces de: ${conEnlace.join(", ")})`);
    igual("todos arrancan con https://operix.cloud/", enlaces.filter(([, u]) => !u.startsWith(`${RAIZ}/`)), []);
    igual("ninguno con el host del pedido", enlaces.filter(([, u]) => u.includes("49de2beb6774")), []);
    // Y cada campo `link`, también los que no arrancan con http (uno relativo
    // es el síntoma de una raíz que llegó vacía).
    const links = respuestas.flatMap((r) => [...r.texto.matchAll(/"link"\s*:\s*"([^"]*)"/g)].map((m) => [r.nombre, m[1]]));
    ok("hubo campos link", links.length >= 5, String(links.length));
    igual("todos los campos link arrancan con https://operix.cloud/", links.filter(([, u]) => !u.startsWith(`${RAIZ}/`)), []);
  }
} catch (e) {
  fallas.push(`[${seccionActual}] excepción: ${e?.stack ?? e}`);
  console.log(`  ✗ excepción: ${e?.stack ?? e}`);
} finally {
  await c.local.updateMany({ where: { nombre: { startsWith: "ci-dos-pasos-" }, activo: true }, data: { activo: false } }).catch(() => {});
}

console.log(`\n${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const f of fallas) console.log(`  · ${f}`);
  await c.$disconnect();
  process.exit(1);
}
await c.$disconnect();
process.exit(0);
