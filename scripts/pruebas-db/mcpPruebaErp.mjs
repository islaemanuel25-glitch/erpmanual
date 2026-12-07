// LA SESIÓN DE PRUEBA DEL MCP, CONTRA POSTGRES (2026-12-06, primera tanda de
// revertir_prueba_erp).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/mcpPruebaErp.mjs
//
// ── QUÉ SE PRUEBA ──────────────────────────────────────────────────────────
//
// iniciar_prueba_erp, consultar_prueba_erp y cerrar_prueba_erp
// (`lib/mcp/herramientasPrueba.js`), y la anotación de cada escritura
// (`lib/mcp/pruebaErp.js`, `lib/auditoria/pruebaEnCurso.js`), corridas por
// `ejecutarHerramienta` —lo mismo que corre el servidor MCP—:
//
//   · iniciar devuelve una prueba identificable y abierta;
//   · tres herramientas distintas adentro —armar_carrito_pos, registrar_gasto
//     y contar_stock, las dos últimas en sus dos pasos— quedan listadas en
//     consultar_prueba_erp con lo que tocaron: la venta en espera y el gasto
//     creados, el stock contado con su cantidad ANTERIOR, la Bitácora de la
//     operación y el movimiento del libro de stock que escribió el trigger;
//   · una escritura sin prueba, una desde otra conexión sin sesionPrueba, una
//     de otro usuario y una desde la pantalla NO se anotan;
//   · con la prueba cerrada no se anota nada nuevo, y una escritura que la
//     nombra se rechaza sin hacerse;
//   · un usuario no abre dos; sin el permiso de administrador no se abre;
//   · el flush de la Bitácora (la que se escribe después del pedido) también
//     deja su id en el registro.
//
// La siembra —grupo, ubicaciones, roles, usuarios, productos— va directo, como
// en `mcpAnulaciones.mjs`; cada operación va por su herramienta o su ruta.
//
// NO se corre contra producción: `clientePrisma.mjs` en ESCRITURA exige host
// local y NODE_ENV distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-mcp-prueba-erp-0123456789abcdef";
const { NextRequest } = await import("next/server");

const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia, seedAuditoria } = await import("../../lib/auditoria/contexto.js");
const { ejecutarHerramienta, herramientasDeLaConexion } = await import("../../lib/mcp/servidorMcp.js");
const { HERRAMIENTAS_ESCRITURA } = await import("../../lib/mcp/herramientasEscritura.js");
const { HERRAMIENTAS_PRUEBA } = await import("../../lib/mcp/herramientasPrueba.js");
const { abrirRegistro, cerrarRegistro } = await import("../../lib/mcp/pruebaErp.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario, ORIGEN_MCP } = await import("../../lib/mcp/rutaDelErp.js");

const R = {
  descartar: await import("../../app/api/pos-ventas/en-espera/[id]/route.js"),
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

/** Corre una herramienta como el usuario, igual que el servidor MCP, desde la conexión `clienteId`. */
async function herramienta(nombre, usuario, args, { clienteId = null } = {}) {
  const u = await leerUsuario(c, usuario.id);
  const r = await ejecutarHerramienta(HERRAMIENTA[publicada(nombre, args)], args, { usuario: u, clienteId, origen: ORIGEN, db: c });
  const texto = r.content?.[0]?.text ?? "";
  let datos = null;
  try { datos = JSON.parse(texto); } catch { datos = null; }
  return { error: r.isError === true, texto, datos };
}

/** Una ruta como la llama la pantalla, con la Bitácora volcada a mano —en un script no hay `after()`—. */
async function comoPantalla(usuario, handler, metodo, ruta, { params, parametros = {}, contexto = null } = {}) {
  const u = await leerUsuario(c, usuario.id);
  const url = new URL(ruta, ORIGEN);
  for (const [k, v] of Object.entries(parametros)) url.searchParams.set(k, String(v));
  const req = new NextRequest(url, { method: metodo, headers: { cookie: cookiesDelUsuario(u, contexto) } });
  let res;
  await conAuditoriaPropia(async () => {
    res = await handler[metodo](req, params ? { params: Promise.resolve(params) } : undefined);
    await flushAuditoria(c, getStore());
  });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}

const registrosDe = (pruebaId) => c.pruebaErpRegistro.count({ where: { pruebaId } });
const filaDe = (registro, tabla, id) => (registro?.filas ?? []).find((f) => f.tabla === tabla && String(f.id) === String(id));

const marca = `ci-prueba-${Date.now()}`;
const CONEXION = 7001;
const OTRA_CONEXION = 7002;

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const localA = await c.local.create({ data: { nombre: `${marca}-localA`, tipo: "local" } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: localA.id } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  for (const l of [localA, dep]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false } });

  const rolAdmin = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  // Todo lo que piden las tres herramientas, sin el comodín del Admin.
  const rolSinComodin = await c.rol.create({
    data: { nombre: `${marca}-gastos`, permisos: ["finanzas.ver", "finanzas.gastos.registrar", "pos.usar", "stock.control.contar", "productos.ver"] },
  });
  const usuario = (n, rolId, localId) =>
    c.usuario.create({ data: { nombre: `${marca}-${n}`, email: `${marca}-${n}@ci.local`, passwordHash: "x", rolId, localId, activo: true } });
  const uAdmin = await usuario("admin", rolAdmin.id, localA.id);
  const uOtro = await usuario("admin-otro", rolAdmin.id, localA.id);
  const uSinComodin = await usuario("sin-comodin", rolSinComodin.id, localA.id);

  let nCodigo = 0;
  const producto = async (nombre, stock = 100) => {
    nCodigo += 1;
    const base = await c.productoBase.create({
      data: {
        grupoId: grupo.id, creadoEnLocalId: dep.id, nombre: `${nombre} ${marca}`, codigo_barra: `79${Date.now()}`.slice(0, 10) + String(nCodigo).padStart(3, "0"),
        unidad_medida: "unidad", precio_costo: 600, precio_venta: 1000, redondeo_100: false, activo: true,
      },
    });
    const p = await c.productoLocal.create({ data: { localId: localA.id, baseId: base.id, nombre: base.nombre, activo: true, precio_costo: 600, precio_venta: 1000 } });
    const s = await c.stockLocal.create({ data: { localId: localA.id, productoId: p.id, cantidad: stock } });
    return { baseId: base.id, plId: p.id, stockId: s.id, codigo: base.codigo_barra };
  };
  const yerba = await producto("YERBA PRUEBA");
  const azucar = await producto("AZUCAR PRUEBA");
  const fideos = await producto("FIDEOS PRUEBA");

  // ═════════════════════════════════════════════════════════════════════════
  seccion("1 · iniciar_prueba_erp");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const sin = await herramienta("iniciar_prueba_erp", uSinComodin, { motivo: "probar sin permiso" }, { clienteId: CONEXION });
    ok("sin el permiso de administrador no se abre", sin.error && /Sin permiso/.test(sin.texto), sin.texto);
    igual("y no nace ninguna prueba", await c.pruebaErp.count({ where: { usuarioId: uSinComodin.id } }), 0);
  }

  // Una escritura ANTES de abrir: no tiene dónde anotarse.
  const antesDeAbrir = await herramienta("armar_carrito_pos", uAdmin, { localId: localA.id, renglones: [{ texto: fideos.codigo, cantidad: 1 }] }, { clienteId: CONEXION });
  requerir("una venta en espera antes de abrir la prueba", !antesDeAbrir.error && antesDeAbrir.datos?.ventaEnEspera > 0, antesDeAbrir.texto);

  const ini = await herramienta("iniciar_prueba_erp", uAdmin, { motivo: "Probar caja, gastos y conteo", localId: localA.id }, { clienteId: CONEXION });
  requerir("abre la prueba", !ini.error && ini.datos?.prueba?.id > 0, ini.texto);
  const P = ini.datos.prueba;
  igual("identificable: usuario, conexión, ubicación, motivo y estado", [P.usuarioId, P.conexion, P.localId, P.motivo, P.estado], [uAdmin.id, CONEXION, localA.id, "Probar caja, gastos y conteo", "ABIERTA"]);
  ok("con su fecha de inicio", !Number.isNaN(Date.parse(P.iniciadaEn)) && P.cerradaEn === null, json(P));
  {
    const b = await c.auditoriaBitacora.findFirst({ where: { accion: "prueba_erp.iniciar", entidadId: String(P.id) } });
    ok("la Bitácora la registra con origen MCP y a nombre del usuario", b?.origen === ORIGEN_MCP && b?.usuarioId === uAdmin.id, json(b));
  }
  {
    const dos = await herramienta("iniciar_prueba_erp", uAdmin, { motivo: "otra más" }, { clienteId: OTRA_CONEXION });
    ok("un usuario no abre dos", dos.error && /Ya tenés abierta la prueba/.test(dos.texto), dos.texto);
    igual("sigue habiendo una sola abierta", await c.pruebaErp.count({ where: { usuarioId: uAdmin.id, estado: "ABIERTA" } }), 1);
  }
  igual("la escritura de antes de abrir no se anotó", await registrosDe(P.id), 0);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("2 · Tres herramientas adentro de la prueba");
  // ═════════════════════════════════════════════════════════════════════════
  const carrito = await herramienta("armar_carrito_pos", uAdmin, { localId: localA.id, renglones: [{ texto: yerba.codigo, cantidad: 2 }], sesionPrueba: P.id }, { clienteId: CONEXION });
  requerir("armar_carrito_pos crea la venta en espera", !carrito.error && carrito.datos?.ventaEnEspera > 0, carrito.texto);

  const GASTO = { localId: localA.id, gastos: [{ categoria: "Alquiler", importe: 50000, formaPago: "pendiente", detalle: `Alquiler ${marca}` }] };
  const pg = await herramienta("registrar_gasto", uAdmin, { ...GASTO, sesionPrueba: P.id }, { clienteId: CONEXION });
  requerir("registrar_gasto previsualiza", !!pg.datos?.confirmacionId, pg.texto);
  const gasto = await herramienta("registrar_gasto", uAdmin, { ...GASTO, confirmacionId: pg.datos.confirmacionId, sesionPrueba: P.id }, { clienteId: CONEXION });
  requerir("y registra", !gasto.error, gasto.texto);
  const gastoFila = await c.gasto.findFirst({ where: { localId: localA.id, concepto: `Alquiler ${marca}` } });
  requerir("el gasto está en la base", !!gastoFila, "no hay gasto");

  // contar_stock sin sesionPrueba: desde la misma conexión, se anota igual.
  const CONTEO = { localId: localA.id, renglones: [{ texto: azucar.codigo, cantidad: 93 }] };
  const pc = await herramienta("contar_stock", uAdmin, CONTEO, { clienteId: CONEXION });
  requerir("contar_stock previsualiza", !!pc.datos?.confirmacionId, pc.texto);
  const conteo = await herramienta("contar_stock", uAdmin, { ...CONTEO, confirmacionId: pc.datos.confirmacionId }, { clienteId: CONEXION });
  requerir("y cuenta", !conteo.error && conteo.datos?.aplicado === true, conteo.texto);
  igual("el stock quedó en 93", Number((await c.stockLocal.findUnique({ where: { id: azucar.stockId } })).cantidad), 93);

  const consulta = await herramienta("consultar_prueba_erp", uAdmin, { sesionPrueba: P.id }, { clienteId: CONEXION });
  requerir("consultar_prueba_erp contesta", !consulta.error && consulta.datos?.ok, consulta.texto);
  const regs = consulta.datos.registros;
  igual(
    "lista las cinco llamadas, en orden (las dos previsualizaciones también)",
    regs.map((r) => [r.herramienta, r.estado, r.ok]),
    [
      // Desde el 2026-12-07 la previsualización es su propia herramienta.
      ["armar_carrito_pos", "ANOTADO", true],
      ["previsualizar_registrar_gasto", "ANOTADO", true],
      ["registrar_gasto", "ANOTADO", true],
      ["previsualizar_contar_stock", "ANOTADO", true],
      ["contar_stock", "ANOTADO", true],
    ]
  );
  {
    const [rCarrito, rPrevGasto, rGasto, rPrevConteo, rConteo] = regs;
    ok("cada llamada trae sus argumentos y su resultado", regs.every((r) => r.argumentos && r.resultado), json(regs.map((r) => [r.argumentos, r.resultado])));
    ok("los argumentos son los que mandó el chat", rGasto.argumentos?.gastos?.[0]?.importe === 50000 && rCarrito.argumentos?.renglones?.[0]?.cantidad === 2, json([rGasto.argumentos, rCarrito.argumentos]));

    const venta = filaDe(rCarrito, "VentaEnEspera", carrito.datos.ventaEnEspera);
    ok("armar_carrito_pos: la venta en espera, creada (sin estado anterior)", venta?.tipo === "creado" && venta.antes === null, json(rCarrito.filas));

    igual("las previsualizaciones no tocaron ninguna fila", [rPrevGasto.filas.length, rPrevConteo.filas.length, rPrevGasto.sinCambios, rPrevConteo.sinCambios], [0, 0, true, true]);

    const g = filaDe(rGasto, "Gasto", gastoFila.id);
    ok("registrar_gasto: el gasto, creado", g?.tipo === "creado" && g.antes === null, json(rGasto.filas));
    // La Bitácora del gasto, del carrito y del conteo la escribe el flush, en
    // `after()`, que en un script no corre: su id lo prueba la sección 4. La
    // que se escribe ADENTRO de la transacción se prueba abajo, con
    // deshacer_conteo, que la escribe así (`controlStockServer.js`).

    const s = filaDe(rConteo, "StockLocal", azucar.stockId);
    const mov = rConteo.libro?.MovimientoStock ?? [];
    ok("contar_stock: el movimiento del libro de stock que escribió el trigger", mov.length === 1, json(rConteo.libro));
    const m = mov.length ? await c.movimientoStock.findUnique({ where: { id: Number(mov[0]) } }) : null;
    igual("con la cantidad anterior y la posterior", [Number(m?.cantidadAnterior), Number(m?.cantidadPosterior), m?.localId], [100, 93, localA.id]);
    ok("y si el stock pasó por Prisma, su fila con el estado anterior", !s || (s.tipo === "editado" && Number(s.antes?.cantidad) === 100), json(s));
    ok("y la transacción donde escribió", rConteo.transacciones?.length >= 1 || (await c.pruebaErpRegistro.findUnique({ where: { id: rConteo.registroId } })).transacciones.length >= 1, json(rConteo));
    ok("cada registro apunta a su McpLlamada", (await c.pruebaErpRegistro.findMany({ where: { pruebaId: P.id } })).every((r) => r.mcpLlamadaId > 0));
  }
  {
    // La Bitácora escrita en la transacción de la ruta (`registrarEnBitacora`).
    const DESHACER = { localId: localA.id, productos: [{ texto: azucar.codigo }], motivo: "se contó la góndola equivocada", sesionPrueba: P.id };
    const pd = await herramienta("deshacer_conteo", uAdmin, DESHACER, { clienteId: CONEXION });
    requerir("deshacer_conteo previsualiza", !!pd.datos?.confirmacionId, pd.texto);
    const d = await herramienta("deshacer_conteo", uAdmin, { ...DESHACER, confirmacionId: pd.datos.confirmacionId }, { clienteId: CONEXION });
    requerir("y deshace", !d.error, d.texto);
    const r = (await herramienta("consultar_prueba_erp", uAdmin, { sesionPrueba: P.id }, { clienteId: CONEXION })).datos.registros.at(-1);
    igual("queda anotado", [r.herramienta, r.estado, r.ok], ["deshacer_conteo", "ANOTADO", true]);
    // `operacionId` solo lo tiene una fila que cuelga de otra (un masivo): en
    // una operación suelta, la fila ES la operación, y se trae con su id.
    ok("con la fila de la Bitácora de la operación, con origen MCP", r.bitacora.some((b) => b.accion === "control_stock.borrar_conteo" && b.origen === ORIGEN_MCP && "operacionId" in b), json(r.bitacora));
    const mov = r.libro?.MovimientoStock ?? [];
    const m = mov.length ? await c.movimientoStock.findUnique({ where: { id: Number(mov.at(-1)) } }) : null;
    igual("y el movimiento del libro que devolvió el stock", [Number(m?.cantidadAnterior), Number(m?.cantidadPosterior)], [93, 100]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("3 · Lo que NO se anota");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const antes = await registrosDe(P.id);
    const otraConexion = await herramienta("armar_carrito_pos", uAdmin, { localId: localA.id, renglones: [{ texto: fideos.codigo, cantidad: 3 }] }, { clienteId: OTRA_CONEXION });
    requerir("desde otra conexión, sin sesionPrueba, escribe", !otraConexion.error, otraConexion.texto);
    igual("y no se anota", await registrosDe(P.id), antes);

    const ajena = await herramienta("armar_carrito_pos", uOtro, { localId: localA.id, renglones: [{ texto: fideos.codigo, cantidad: 4 }] }, { clienteId: CONEXION });
    requerir("otro usuario escribe, desde la misma conexión", !ajena.error, ajena.texto);
    igual("y no se anota en la prueba ajena", await registrosDe(P.id), antes);

    const robada = await herramienta("armar_carrito_pos", uOtro, { localId: localA.id, renglones: [{ texto: fideos.codigo, cantidad: 5 }], sesionPrueba: P.id }, { clienteId: CONEXION });
    ok("otro usuario que nombra la prueba ajena: rechazo", robada.error && /No tenés una prueba/.test(robada.texto), robada.texto);
    igual("sin anotar", await registrosDe(P.id), antes);
    igual("y sin escribir", await c.ventaEnEspera.count({ where: { localId: localA.id } }), 4);

    const gv = await c.ventaEnEspera.findUnique({ where: { id: antesDeAbrir.datos.ventaEnEspera } });
    const d = await comoPantalla(uAdmin, R.descartar, "DELETE", `/api/pos-ventas/en-espera/${gv.id}`, { params: { id: String(gv.id) }, parametros: { localId: localA.id, version: gv.version } });
    requerir("el mismo usuario descarta desde la pantalla", d.ok === true, json(d));
    igual("y no se anota", await registrosDe(P.id), antes);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("4 · El flush de la Bitácora también se anota");
  // ═════════════════════════════════════════════════════════════════════════
  {
    // Descartar escribe su Bitácora en el flush (`after()`), no en la
    // transacción: se corre la ruta con la captura de la prueba y se vuelca a
    // mano, como haría Next al terminar el pedido.
    const prueba = await c.pruebaErp.findUnique({ where: { id: P.id } });
    const captura = await abrirRegistro(c, prueba, "flush_de_prueba");
    const gv = await c.ventaEnEspera.findUnique({ where: { id: carrito.datos.ventaEnEspera } });
    const u = await leerUsuario(c, uAdmin.id);
    const url = new URL(`/api/pos-ventas/en-espera/${gv.id}`, ORIGEN);
    url.searchParams.set("localId", String(localA.id));
    url.searchParams.set("version", String(gv.version));
    const req = new NextRequest(url, { method: "DELETE", headers: { cookie: cookiesDelUsuario(u) } });
    let res;
    await conAuditoriaPropia(
      async () => {
        res = await R.descartar.DELETE(req, { params: Promise.resolve({ id: String(gv.id) }) });
        await flushAuditoria(c, getStore());
      },
      { origen: ORIGEN_MCP, prueba: captura }
    );
    requerir("la ruta descarta", res.status === 200, String(res.status));
    await cerrarRegistro(c, captura, { ok: true });
    const r = await c.pruebaErpRegistro.findUnique({ where: { id: captura.registroId } });
    const b = r.bitacoraIds.length ? await c.auditoriaBitacora.findMany({ where: { id: { in: r.bitacoraIds } } }) : [];
    ok("el id de la fila del flush quedó en el registro", b.some((x) => x.origen === ORIGEN_MCP && x.entidadId === String(gv.id)), json(b));
    const f = (r.filas ?? []).find((x) => x.tabla === "VentaEnEspera" && String(x.id) === String(gv.id));
    ok("con la venta en espera tocada y su estado anterior", f && f.antes && f.antes.id === gv.id, json(r.filas));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("5 · cerrar_prueba_erp");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const sin = await herramienta("cerrar_prueba_erp", uSinComodin, { sesionPrueba: P.id }, { clienteId: CONEXION });
    ok("sin el permiso de administrador no se cierra", sin.error && /Sin permiso/.test(sin.texto), sin.texto);
    const ajena = await herramienta("cerrar_prueba_erp", uOtro, { sesionPrueba: P.id }, { clienteId: CONEXION });
    ok("otro administrador no cierra la prueba ajena", ajena.error && /No tenés una prueba/.test(ajena.texto), ajena.texto);

    const cerrar = await herramienta("cerrar_prueba_erp", uAdmin, { sesionPrueba: P.id }, { clienteId: CONEXION });
    requerir("la cierra", !cerrar.error && cerrar.datos?.prueba?.estado === "CERRADA", cerrar.texto);
    ok("con fecha de cierre y diciendo que no revirtió", !!cerrar.datos.prueba.cerradaEn && /NO se revirtió/.test(cerrar.datos.mensaje), json(cerrar.datos));
    igual("lo hecho sigue en el ERP: el gasto no se borró", await c.gasto.count({ where: { localId: localA.id, concepto: { startsWith: "Alquiler ci-prueba-" } } }), 1);
    const b = await c.auditoriaBitacora.findFirst({ where: { accion: "prueba_erp.cerrar", entidadId: String(P.id) } });
    ok("la Bitácora registra el cierre con origen MCP", b?.origen === ORIGEN_MCP && b?.usuarioId === uAdmin.id, json(b));

    const antes = await registrosDe(P.id);
    const misma = await herramienta("armar_carrito_pos", uAdmin, { localId: localA.id, renglones: [{ texto: fideos.codigo, cantidad: 6 }] }, { clienteId: CONEXION });
    requerir("desde la misma conexión, ya cerrada, escribe", !misma.error, misma.texto);
    igual("pero no se anota", await registrosDe(P.id), antes);

    const enVentas = await c.ventaEnEspera.count({ where: { localId: localA.id } });
    const nombrada = await herramienta("armar_carrito_pos", uAdmin, { localId: localA.id, renglones: [{ texto: fideos.codigo, cantidad: 7 }], sesionPrueba: P.id }, { clienteId: CONEXION });
    ok("nombrándola: rechazo, la prueba está cerrada", nombrada.error && /está cerrada/.test(nombrada.texto), nombrada.texto);
    igual("sin anotar ni escribir", [await registrosDe(P.id), await c.ventaEnEspera.count({ where: { localId: localA.id } })], [antes, enVentas]);

    const otraVez = await herramienta("cerrar_prueba_erp", uAdmin, { sesionPrueba: P.id }, { clienteId: CONEXION });
    ok("cerrarla de nuevo: ya estaba cerrada", otraVez.error && /ya estaba cerrada/.test(otraVez.texto), otraVez.texto);

    const nueva = await herramienta("iniciar_prueba_erp", uAdmin, { motivo: "segunda prueba" }, { clienteId: CONEXION });
    ok("cerrada la primera, puede abrir otra", !nueva.error && nueva.datos?.prueba?.id > P.id, nueva.texto);
    const ultima = await herramienta("consultar_prueba_erp", uAdmin, {}, { clienteId: CONEXION });
    ok("consultar sin id muestra la abierta", ultima.datos?.prueba?.id === nueva.datos?.prueba?.id && ultima.datos.registros.length === 0, ultima.texto);
    const primera = await herramienta("consultar_prueba_erp", uOtro, { sesionPrueba: P.id }, { clienteId: CONEXION });
    ok("otro usuario no ve la prueba ajena", primera.error && /No tenés una prueba/.test(primera.texto), primera.texto);
    await herramienta("cerrar_prueba_erp", uAdmin, {}, { clienteId: CONEXION });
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
