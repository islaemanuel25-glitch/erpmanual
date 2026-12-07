// REVERTIR UNA SESIÓN DE PRUEBA DEL MCP, CONTRA POSTGRES (2026-12-06, segunda
// tanda de revertir_prueba_erp).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/mcpRevertirPrueba.mjs
//
// ── QUÉ SE PRUEBA ──────────────────────────────────────────────────────────
//
// revertir_prueba_erp (`lib/mcp/reversionDePrueba.js`), corrida por
// `ejecutarHerramienta` como el servidor MCP, sobre pruebas hechas con las
// herramientas de verdad:
//
//   A · armar_carrito_pos, registrar_gasto en efectivo, contar_stock y
//       cambiar_precio_venta → previsualizar no escribe nada → confirmar
//       devuelve stock, caja, saldo de gastos y precio a lo de antes, y la
//       comprobación lo confirma; lo de fuera de la prueba no se toca.
//   B · lo mismo, con una venta real del producto contado entre la
//       previsualización y la confirmación: la confirmación no ejecuta nada;
//       la nueva previsualización bloquea el conteo con su motivo y el resto
//       se revierte.
//   C · una anulación que falla a mitad (simulada envolviendo la llamada
//       interna): frena, dice qué se revirtió y qué no; la siguiente reversión
//       termina sin repetir lo hecho.
//   D · una prueba ajena no se revierte; sin permiso de administrador tampoco.
//
// La siembra va directo, como en `mcpAnulaciones.mjs`; cada operación va por
// su herramienta o su ruta. NO se corre contra producción: `clientePrisma.mjs`
// en ESCRITURA exige host local y NODE_ENV distinto de production.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-mcp-revertir-0123456789abcdef";
const jwt = (await import("jsonwebtoken")).default;
const { NextRequest } = await import("next/server");

const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { ejecutarHerramienta, herramientasDeLaConexion } = await import("../../lib/mcp/servidorMcp.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { ORIGEN_MCP } = await import("../../lib/mcp/rutaDelErp.js");
const { DECISION } = await import("../../lib/mcp/reversionDePrueba.js");
const { firmarTokenOperador, OperadorCookie } = await import("../../lib/operador.js");
const { itemCrearPayload } = await import("../../lib/pos-ventas/payloadVenta.js");
const { calcularEsperadoDeTurno } = await import("../../lib/caja/arqueoServer.js");
const { abrirTurnoDePrueba, crearOperadorDeCaja } = await import("./fixturePos.mjs");
const R = { vender: await import("../../app/api/pos-ventas/crear/route.js") };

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
const CONEXION = 8001;
const HERRAMIENTA = Object.fromEntries(herramientasDeLaConexion({ puedeEscribir: true }).map((h) => [h.nombre, h]));

async function herramienta(nombre, usuario, args, { clienteId = CONEXION, envolverInterna = null } = {}) {
  const u = await leerUsuario(c, usuario.id);
  // Como un cliente desde el 2026-12-07 (`lib/mcp/dosPasos.js`): una de dos
  // pasos sin confirmacionId se previsualiza con su previsualizar_<nombre>.
  const publicada = !args?.confirmacionId && HERRAMIENTA[`previsualizar_${nombre}`] ? `previsualizar_${nombre}` : nombre;
  const r = await ejecutarHerramienta(HERRAMIENTA[publicada], args, { usuario: u, clienteId, origen: ORIGEN, db: c, envolverInterna });
  const texto = r.content?.[0]?.text ?? "";
  let datos = null;
  try { datos = JSON.parse(texto); } catch { datos = null; }
  return { error: r.isError === true, texto, datos };
}

async function comoLaCaja(handler, metodo, ruta, cookie, cuerpo) {
  const req = new NextRequest(new URL(ruta, ORIGEN), { method: metodo, headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(cuerpo ?? {}) });
  let res;
  await conAuditoriaPropia(async () => {
    res = await handler[metodo](req);
    await flushAuditoria(c, getStore());
  });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}

const marca = `ci-revertir-${Date.now()}`;
let nClave = 0;
const clave = () => `${marca}-${(nClave += 1)}`;

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  await c.configuracionLocal.create({ data: { localId: dep.id, exigirOperador: false } });

  const rolAdmin = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const rolSinComodin = await c.rol.create({ data: { nombre: `${marca}-gastos`, permisos: ["finanzas.ver", "finanzas.gastos.registrar", "pos.usar", "stock.control.contar", "productos.ver", "productos.editar"] } });
  const usuario = (n, rolId, localId) =>
    c.usuario.create({ data: { nombre: `${marca}-${n}`, email: `${marca}-${n}@ci.local`, passwordHash: "x", rolId, localId, activo: true } });

  let nCodigo = 0;
  /** Un local con su caja abierta y tres productos con 100 de stock. */
  async function escenario(n) {
    const local = await c.local.create({ data: { nombre: `${marca}-local${n}`, tipo: "local" } });
    await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: local.id } });
    await c.configuracionLocal.create({ data: { localId: local.id, exigirOperador: false } });
    const admin = await usuario(`admin${n}`, rolAdmin.id, local.id);
    const producto = async (nombre) => {
      nCodigo += 1;
      const base = await c.productoBase.create({
        data: {
          grupoId: grupo.id, creadoEnLocalId: dep.id, nombre: `${nombre} ${marca}`, codigo_barra: `77${Date.now()}`.slice(0, 10) + String(nCodigo).padStart(3, "0"),
          unidad_medida: "unidad", precio_costo: 600, precio_venta: 1000, redondeo_100: false, activo: true,
        },
      });
      const p = await c.productoLocal.create({ data: { localId: local.id, baseId: base.id, nombre: base.nombre, activo: true, precio_costo: 600, precio_venta: 1000 } });
      const s = await c.stockLocal.create({ data: { localId: local.id, productoId: p.id, cantidad: 100 } });
      return { baseId: base.id, plId: p.id, stockId: s.id, codigo: base.codigo_barra };
    };
    const op = await crearOperadorDeCaja(c, { localId: local.id, nombre: `${marca}-op${n}` });
    const turno = await abrirTurnoDePrueba(c, { localId: local.id, vendedorId: admin.id, operadorId: op.id, montoInicial: 100000 });
    const token = jwt.sign({ id: admin.id, nombre: admin.nombre, email: admin.email, rolId: admin.rolId, rolNombre: null, permisos: ["*"], esDuenoLocal: false, localId: local.id, esDeposito: false }, process.env.AUTH_SECRET, { expiresIn: "1h" });
    const cookie = `erpazul_sesion=${token}; ${OperadorCookie.nombre}=${firmarTokenOperador({ operadorId: op.id, nombre: op.nombre, localId: local.id })}`;
    return { local, admin, turno, cookie, yerba: await producto("YERBA"), azucar: await producto("AZUCAR"), fideos: await producto("FIDEOS"), otro: await producto("OTRO") };
  }

  const stockDe = async (p) => Number((await c.stockLocal.findUnique({ where: { id: p.stockId } })).cantidad);
  const precioDe = async (p) => Number((await c.productoLocal.findUnique({ where: { id: p.plId } })).precio_venta);
  const esperado = async (E) => Number((await calcularEsperadoDeTurno(await c.turno.findUnique({ where: { id: E.turno.id }, select: { id: true, montoInicial: true } }), c)).efectivoEsperado);
  const saldoDeGastos = async (E) => Number((await c.gasto.aggregate({ where: { localId: E.local.id, anuladoEn: null }, _sum: { total: true } }))._sum.total ?? 0);
  async function foto(E) {
    return {
      stock: [await stockDe(E.yerba), await stockDe(E.azucar), await stockDe(E.fideos), await stockDe(E.otro)],
      precio: [await precioDe(E.yerba), await precioDe(E.otro)],
      caja: await esperado(E),
      saldo: await saldoDeGastos(E),
      enEspera: await c.ventaEnEspera.count({ where: { localId: E.local.id } }),
      gastos: await c.gasto.count({ where: { localId: E.local.id } }),
      anulados: await c.gasto.count({ where: { localId: E.local.id, anuladoEn: { not: null } } }),
      cajaMovimientos: await c.cajaMovimiento.count({ where: { turnoId: E.turno.id } }),
      conteosVivos: await c.conteoControlStock.count({ where: { localId: E.local.id, borradoEn: null } }),
    };
  }
  const vender = async (E, p, cantidad) => {
    const r = await comoLaCaja(R.vender, "POST", "/api/pos-ventas/crear", E.cookie, {
      clientTxnId: clave(), localId: E.local.id, clienteId: null, turnoId: E.turno.id, formaPago: "efectivo",
      esFiado: false, descuento: 0, descuentoPorPuntos: 0, puntosCanje: 0,
      items: [itemCrearPayload({ productoBaseId: p.baseId, nombre: "Producto", precio: 1000, cantidad, precioCosto: 600 })],
    });
    requerir(`una venta real de ${cantidad}`, r.ok === true, json(r));
  };

  /** Las cuatro operaciones de la prueba, adentro de una prueba nueva. */
  async function operarEnPrueba(E, { motivo, conPrecio = true, gastoEnEfectivo = true, conteo = true }) {
    const ini = await herramienta("iniciar_prueba_erp", E.admin, { motivo, localId: E.local.id });
    requerir("abre la prueba", !ini.error, ini.texto);
    const P = ini.datos.prueba;
    const carrito = await herramienta("armar_carrito_pos", E.admin, { localId: E.local.id, renglones: [{ texto: E.yerba.codigo, cantidad: 2 }], sesionPrueba: P.id });
    requerir("armar_carrito_pos", !carrito.error, carrito.texto);
    const GASTO = { localId: E.local.id, gastos: [{ categoria: "Alquiler", importe: 1500, formaPago: gastoEnEfectivo ? "efectivo" : "pendiente", detalle: `Gasto ${marca}` }], sesionPrueba: P.id };
    const pg = await herramienta("registrar_gasto", E.admin, GASTO);
    requerir("registrar_gasto previsualiza", !!pg.datos?.confirmacionId, pg.texto);
    const g = await herramienta("registrar_gasto", E.admin, { ...GASTO, confirmacionId: pg.datos.confirmacionId });
    requerir("registrar_gasto registra", !g.error, g.texto);
    if (conteo) {
      const CONTEO = { localId: E.local.id, renglones: [{ texto: E.azucar.codigo, cantidad: 93 }], sesionPrueba: P.id };
      const pc = await herramienta("contar_stock", E.admin, CONTEO);
      requerir("contar_stock previsualiza", !!pc.datos?.confirmacionId, pc.texto);
      const k = await herramienta("contar_stock", E.admin, { ...CONTEO, confirmacionId: pc.datos.confirmacionId });
      requerir("contar_stock cuenta", !k.error && k.datos?.aplicado === true, k.texto);
    }
    if (conPrecio) {
      const pr = await herramienta("cambiar_precio_venta", E.admin, { productoId: E.yerba.baseId, precioVenta: 1500, localId: E.local.id, sesionPrueba: P.id });
      requerir("cambiar_precio_venta", !pr.error, pr.texto);
    }
    return P;
  }

  const uOtro = await usuario("otro", rolAdmin.id, null);
  const uSinComodin = await usuario("sin-comodin", rolSinComodin.id, null);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("A · Todo se revierte");
  // ═════════════════════════════════════════════════════════════════════════
  const A = await escenario("A");
  // Lo de afuera: un gasto del mismo local, registrado sin prueba.
  {
    const GASTO = { localId: A.local.id, gastos: [{ categoria: "Alquiler", importe: 700, formaPago: "pendiente", detalle: `Afuera ${marca}` }] };
    const p = await herramienta("registrar_gasto", A.admin, GASTO, { clienteId: 9999 });
    await herramienta("registrar_gasto", A.admin, { ...GASTO, confirmacionId: p.datos.confirmacionId }, { clienteId: 9999 });
  }
  const antesA = await foto(A);
  const PA = await operarEnPrueba(A, { motivo: "Prueba A" });
  const durante = await foto(A);
  ok("la prueba cambió stock, caja, saldo, precio y ventas en espera", durante.stock[1] === 93 && durante.precio[0] === 1500 && durante.caja === antesA.caja - 1500 && durante.saldo === antesA.saldo + 1500 && durante.enEspera === antesA.enEspera + 1, json([antesA, durante]));

  {
    const sin = await herramienta("revertir_prueba_erp", uSinComodin, { sesionPrueba: PA.id });
    ok("sin el permiso de administrador no se revierte", sin.error && /Sin permiso/.test(sin.texto), sin.texto);
    const ajena = await herramienta("revertir_prueba_erp", uOtro, { sesionPrueba: PA.id });
    ok("otro administrador no revierte la prueba ajena", ajena.error && /No tenés una prueba/.test(ajena.texto), ajena.texto);
    igual("y nada cambió", await foto(A), durante);
  }

  const vista = await herramienta("revertir_prueba_erp", A.admin, { sesionPrueba: PA.id });
  requerir("previsualiza, con confirmacionId", !vista.error && !!vista.datos?.confirmacionId, vista.texto);
  igual("previsualizar no escribe nada en el ERP", await foto(A), durante);
  const items = vista.datos.items;
  igual(
    "del último al primero: qué pasa con cada operación",
    items.map((i) => [i.herramienta, i.decision]),
    // La previsualización queda anotada con su propio nombre desde el
    // 2026-12-07 (`lib/mcp/dosPasos.js`), y no cambió nada.
    [
      ["cambiar_precio_venta", DECISION.REVERTIR],
      ["contar_stock", DECISION.REVERTIR],
      ["previsualizar_contar_stock", DECISION.SIN_CAMBIOS],
      ["registrar_gasto", DECISION.REVERTIR],
      ["previsualizar_registrar_gasto", DECISION.SIN_CAMBIOS],
      ["armar_carrito_pos", DECISION.REVERTIR],
    ]
  );
  igual(
    "cada una por la anulación de su módulo",
    items.filter((i) => i.decision === DECISION.REVERTIR).map((i) => i.comoSeRevierte.map((x) => x.herramienta)),
    [["deshacer_cambio_precio"], ["deshacer_conteo"], ["anular_gasto"], ["descartar_venta_en_espera"]]
  );
  ok("con el motivo de la reversión", items.filter((i) => i.decision === DECISION.REVERTIR).every((i) => i.comoSeRevierte.every((x) => x.args.motivo === `Reversión de prueba ${PA.id}`)), json(items));
  igual("el resumen", [vista.datos.resumen.seRevierten, vista.datos.resumen.bloqueadas, vista.datos.resumen.sinCambios], [4, 0, 2]);
  ok("y lo que queda aunque se revierta", vista.datos.resumen.queQueda.some((t) => /anulad/.test(t)) && vista.datos.resumen.queQueda.some((t) => /venta en espera queda usado/.test(t)), json(vista.datos.resumen.queQueda));

  const hecho = await herramienta("revertir_prueba_erp", A.admin, { sesionPrueba: PA.id, confirmacionId: vista.datos.confirmacionId });
  requerir("confirma", !hecho.error && hecho.datos?.ok === true, hecho.texto);
  igual("revirtió las cuatro, en orden", hecho.datos.revertidas.map((x) => x.herramienta), ["cambiar_precio_venta", "contar_stock", "registrar_gasto", "armar_carrito_pos"]);
  const despues = await foto(A);
  igual("stock, precio, caja, saldo y ventas en espera, como antes", [despues.stock, despues.precio, despues.caja, despues.saldo, despues.enEspera], [antesA.stock, antesA.precio, antesA.caja, antesA.saldo, antesA.enEspera]);
  igual("el gasto queda, anulado: es lo que no vuelve", [despues.gastos, despues.anulados], [antesA.gastos + 1, antesA.anulados + 1]);
  igual("la comprobación no encontró diferencias sin explicar", hecho.datos.revertidas.map((x) => x.comprobacion.diferencias), [[], [], [], []]);
  ok(
    "y explica lo que el editor deja en la fila del local",
    hecho.datos.revertidas[0].comprobacion.explicadas.some((t) => /precioRevisadoAt .* cuenta como revisarlo/.test(t)) &&
      hecho.datos.revertidas[0].comprobacion.explicadas.some((t) => /nombre .* el de la base/.test(t)),
    json(hecho.datos.revertidas[0].comprobacion)
  );
  ok("y lo confirma fila por fila", hecho.datos.revertidas.every((x) => x.comprobacion.comoAntes.length + x.comprobacion.quedan.length > 0), json(hecho.datos.revertidas.map((x) => x.comprobacion)));
  ok("el stock contado, comprobado contra el libro", hecho.datos.revertidas[1].comprobacion.comoAntes.some((t) => /Stock #\d+: 100, como antes/.test(t)), json(hecho.datos.revertidas[1].comprobacion));
  {
    const p = await c.pruebaErp.findUnique({ where: { id: PA.id } });
    igual("la prueba queda cerrada y revertida en total", [p.estado, p.reversion, !!p.revertidaEn, !!p.cerradaEn], ["CERRADA", "TOTAL", true, true]);
    const b = await c.auditoriaBitacora.findFirst({ where: { accion: "prueba_erp.revertir", entidadId: String(PA.id) } });
    ok("la Bitácora registra la reversión, con origen MCP", b?.origen === ORIGEN_MCP && b?.usuarioId === A.admin.id, json(b));
    const conMotivo = await c.auditoriaBitacora.findMany({ where: { id: { gt: b.id - 50 }, origen: ORIGEN_MCP } });
    ok(
      "y las anulaciones, con el motivo «Reversión de prueba»",
      conMotivo.some((x) => (x.cambios ?? []).some((cc) => (cc.campos ?? []).some((f) => f.despues === `Reversión de prueba ${PA.id}`))),
      "ninguna fila de la Bitácora con ese motivo"
    );
    const regs = await c.pruebaErpRegistro.findMany({ where: { pruebaId: PA.id, revertidoEn: { not: null } } });
    igual("cada registro revertido queda marcado", regs.length, 4);
  }
  {
    const otra = await herramienta("revertir_prueba_erp", A.admin, { sesionPrueba: PA.id, confirmacionId: vista.datos.confirmacionId });
    ok("reenviar el confirmacionId no ejecuta nada", otra.error && /ya se usó/.test(otra.texto), otra.texto);
    const de = await herramienta("revertir_prueba_erp", A.admin, { sesionPrueba: PA.id });
    ok("y no queda nada para revertir", de.error && /no hay nada que se pueda revertir/.test(de.texto), de.texto);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("B · Una venta real posterior bloquea el conteo");
  // ═════════════════════════════════════════════════════════════════════════
  const B = await escenario("B");
  const antesB = await foto(B);
  const PB = await operarEnPrueba(B, { motivo: "Prueba B" });
  const vistaB = await herramienta("revertir_prueba_erp", B.admin, { sesionPrueba: PB.id });
  requerir("previsualiza: las cuatro se revierten", vistaB.datos?.resumen?.seRevierten === 4, vistaB.texto);
  await vender(B, B.azucar, 1);
  const conVenta = await foto(B);
  {
    const r = await herramienta("revertir_prueba_erp", B.admin, { sesionPrueba: PB.id, confirmacionId: vistaB.datos.confirmacionId });
    ok("el estado cambió entre previsualizar y confirmar: no ejecuta", r.error && /cambiaron desde la previsualización/.test(r.texto), r.texto);
    igual("y no tocó nada", await foto(B), conVenta);
    igual("ningún registro quedó revertido", await c.pruebaErpRegistro.count({ where: { pruebaId: PB.id, revertidoEn: { not: null } } }), 0);
  }
  const vistaB2 = await herramienta("revertir_prueba_erp", B.admin, { sesionPrueba: PB.id });
  requerir("previsualiza de nuevo", !!vistaB2.datos?.confirmacionId, vistaB2.texto);
  {
    const conteo = vistaB2.datos.items.find((i) => i.herramienta === "contar_stock" && i.decision !== DECISION.SIN_CAMBIOS);
    igual("el conteo queda bloqueado", conteo?.decision, DECISION.BLOQUEADA);
    ok("con su motivo: la venta posterior", conteo?.motivos?.some((m) => /se movió después, fuera de la prueba/.test(m) && /VENTA/i.test(m)), json(conteo?.motivos));
    igual("el resto se revierte", [vistaB2.datos.resumen.seRevierten, vistaB2.datos.resumen.bloqueadas], [3, 1]);
  }
  const hechoB = await herramienta("revertir_prueba_erp", B.admin, { sesionPrueba: PB.id, confirmacionId: vistaB2.datos.confirmacionId });
  requerir("confirma", !hechoB.error, hechoB.texto);
  igual("revirtió las tres", hechoB.datos.revertidas.map((x) => x.herramienta), ["cambiar_precio_venta", "registrar_gasto", "armar_carrito_pos"]);
  ok("e informa la bloqueada con su motivo", hechoB.datos.bloqueadas.length === 1 && hechoB.datos.bloqueadas[0].herramienta === "contar_stock", json(hechoB.datos.bloqueadas));
  {
    const f = await foto(B);
    igual("el stock contado queda como lo dejó la venta (93 − 1)", f.stock[1], 92);
    igual("precio, saldo y ventas en espera, como antes", [f.precio, f.saldo, f.enEspera], [antesB.precio, antesB.saldo, antesB.enEspera]);
    igual("la caja: como antes, más lo que entró por la venta", f.caja, antesB.caja + 1000);
    igual("el resto del stock, como antes", [f.stock[0], f.stock[2], f.stock[3]], [antesB.stock[0], antesB.stock[2], antesB.stock[3]]);
    const p = await c.pruebaErp.findUnique({ where: { id: PB.id } });
    igual("la prueba queda cerrada y revertida en parte", [p.estado, p.reversion], ["CERRADA", "PARCIAL"]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("C · Una anulación falla a mitad");
  // ═════════════════════════════════════════════════════════════════════════
  const C = await escenario("C");
  const antesC = await foto(C);
  const PC = await operarEnPrueba(C, { motivo: "Prueba C", conPrecio: false, conteo: false, gastoEnEfectivo: false });
  const vistaC = await herramienta("revertir_prueba_erp", C.admin, { sesionPrueba: PC.id });
  requerir("previsualiza: dos se revierten", vistaC.datos?.resumen?.seRevierten === 2, vistaC.texto);
  // Falla el segundo paso de la SEGUNDA anulación (descartar la venta en espera).
  const fallar = async (nombre, args, correr) =>
    nombre === "descartar_venta_en_espera" && args.confirmacionId ? { status: 500, datos: { ok: false, error: "falla simulada" } } : correr();
  const hechoC = await herramienta("revertir_prueba_erp", C.admin, { sesionPrueba: PC.id, confirmacionId: vistaC.datos.confirmacionId }, { envolverInterna: fallar });
  ok("frena y lo dice", hechoC.error && /frenó en armar_carrito_pos .*al correr descartar_venta_en_espera: falla simulada/.test(hechoC.texto), hechoC.texto);
  {
    ok("cuáles se revirtieron y cuáles no", /Se revirtieron 1: registrar_gasto \(#\d+\)\. Sin revertir, y no se intentó seguir: armar_carrito_pos \(#\d+\)\./.test(hechoC.texto), hechoC.texto);
    igual(
      "en la base: el gasto marcado revertido, la venta en espera no",
      (await c.pruebaErpRegistro.findMany({ where: { pruebaId: PC.id, estado: "ANOTADO" }, orderBy: { id: "asc" } }))
        // Sin la previsualización, que no es una operación (no escribió nada).
        .filter((r) => !r.herramienta.startsWith("previsualizar_"))
        .filter((r) => r.herramienta !== "registrar_gasto" || r.reversion || r.revertidoEn)
        .map((r) => [r.herramienta, !!r.revertidoEn]),
      [["armar_carrito_pos", false], ["registrar_gasto", true]]
    );
    const f = await foto(C);
    igual("el gasto quedó anulado y la venta en espera sigue", [f.saldo, f.enEspera], [antesC.saldo, antesC.enEspera + 1]);
    const p = await c.pruebaErp.findUnique({ where: { id: PC.id } });
    igual("la prueba queda cerrada y revertida en parte", [p.estado, p.reversion], ["CERRADA", "PARCIAL"]);
  }
  {
    const v = await herramienta("revertir_prueba_erp", C.admin, { sesionPrueba: PC.id });
    igual("la siguiente reversión no repite lo hecho", v.datos?.items?.filter((i) => i.decision !== DECISION.SIN_CAMBIOS).map((i) => [i.herramienta, i.decision]), [["registrar_gasto", DECISION.YA_REVERTIDA], ["armar_carrito_pos", DECISION.REVERTIR]]);
    const h = await herramienta("revertir_prueba_erp", C.admin, { sesionPrueba: PC.id, confirmacionId: v.datos.confirmacionId });
    ok("y termina", !h.error && h.datos.revertidas.length === 1, h.texto);
    const f = await foto(C);
    igual("todo como antes", [f.saldo, f.enEspera, f.stock], [antesC.saldo, antesC.enEspera, antesC.stock]);
    igual("y la prueba, revertida en total", (await c.pruebaErp.findUnique({ where: { id: PC.id } })).reversion, "TOTAL");
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("D · Nada de fuera de la prueba se toca");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const f = await foto(A);
    igual("el producto que no tocó la prueba, igual", [f.stock[3], f.precio[1]], [antesA.stock[3], antesA.precio[1]]);
    const afuera = await c.gasto.findFirst({ where: { localId: A.local.id, concepto: `Afuera ${marca}` } });
    ok("el gasto de afuera no se anuló", afuera && afuera.anuladoEn === null, json(afuera));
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
