// EL POS NO VENDE INACTIVOS Y EL DIAGNÓSTICO DEL SISTEMA, CONTRA POSTGRES (2026-12-08).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/diagnosticoDelSistema.mjs
//
// ── QUÉ SE PRUEBA ──────────────────────────────────────────────────────────
//
// EL POS, por sus rutas y herramientas de verdad, con un producto que se apaga
// con editar_producto y otro que se apaga al unificarlo:
//
//   · el inactivo no sale en el buscador del POS (texto) ni en el escáner
//     (código), y `ids=` lo marca `inactivo`;
//   · la venta del servidor lo rechaza con 409 y "El producto #X está inactivo";
//   · armar_carrito_pos, editar_venta_en_espera, crear la venta en espera por
//     su ruta y retomarla lo rechazan nombrándolo; la venta queda en espera;
//   · un activo se sigue vendiendo igual;
//   · una venta vieja de un producto que hoy está inactivo se anula;
//   · en la carrera entre una unificación y una venta del duplicado —forzada
//     con el candado de su fila de stock—, la venta no pasa.
//
// EL DIAGNÓSTICO, por `ejecutarHerramienta` (lo que corre el servidor MCP):
//
//   · un error provocado queda registrado y agrupado por huella; también los
//     que entran por la consola y por `onRequestError`;
//   · si el registro falla, la operación responde lo mismo;
//   · lo sensible sale tapado, en el error y en los argumentos de la llamada;
//   · lo de más de 90 días (errores) y 30 (llamadas) se borra, y lo de menos no;
//   · cada llamada del MCP queda con su duración y su resultado;
//   · cada chequeo da 0 en la empresa limpia y detecta su problema sembrado;
//     ninguno escribe; uno que se pasa de su tope se corta sin tirar a los
//     demás, y uno que intente escribir falla por la transacción de solo
//     lectura;
//   · un no administrador queda afuera, y otra empresa no ve nada de ésta.
//
// La siembra (empresas, ubicaciones, usuarios, productos y los problemas de
// los chequeos) va directo, como en las demás pruebas del MCP: cada problema es
// un dato que el chequeo tiene que encontrar, no una acción de la aplicación.
// Las OPERACIONES del POS van por su ruta o su herramienta. NO se corre contra
// producción: `clientePrisma.mjs` en ESCRITURA exige host local.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-diagnostico-del-sistema-0123456789";
const jwt = (await import("jsonwebtoken")).default;
const { NextRequest } = await import("next/server");
const { z } = await import("zod");

const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { ejecutarHerramienta, herramientasDeLaConexion } = await import("../../lib/mcp/servidorMcp.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { llamarRuta, pedidoComoElUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { firmarTokenOperador, OperadorCookie } = await import("../../lib/operador.js");
const { itemCrearPayload } = await import("../../lib/pos-ventas/payloadVenta.js");
const { CODIGO_RECHAZO_VENTA } = await import("../../lib/pos-ventas/rechazoVenta.js");
const { abrirTurnoDePrueba, crearOperadorDeCaja } = await import("./fixturePos.mjs");
const { retenerFilaDeStock, esperarEnFila } = await import("./carreraForzada.mjs");
const D = {
  errores: await import("../../lib/diagnostico/registroDeErrores.js"),
  llamadas: await import("../../lib/diagnostico/llamadasMcp.js"),
  chequeos: await import("../../lib/diagnostico/chequeosDeSalud.js"),
  sensible: await import("../../lib/diagnostico/sensible.js"),
};
const { ERROR_SOLO_ADMIN } = await import("../../lib/mcp/herramientasDiagnostico.js");
const instrumentacion = await import("../../instrumentation.js");
const R = {
  vender: await import("../../app/api/pos-ventas/crear/route.js"),
  buscar: await import("../../app/api/pos-ventas/buscar-producto/route.js"),
  enEspera: await import("../../app/api/pos-ventas/en-espera/route.js"),
  retomar: await import("../../app/api/pos-ventas/en-espera/[id]/retomar/route.js"),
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
const DIA_MS = 24 * 60 * 60 * 1000;

const ORIGEN = "http://ci";
const CONEXION = 8102;
const HERRAMIENTA = Object.fromEntries(herramientasDeLaConexion({ puedeEscribir: true }).map((h) => [h.nombre, h]));

/** Corre una herramienta (o una armada para la prueba) como el usuario. */
async function correr(h, usuario, args, db = c) {
  const u = await leerUsuario(c, usuario.id);
  const r = await ejecutarHerramienta(h, args, { usuario: u, clienteId: CONEXION, origen: ORIGEN, db });
  const texto = r.content?.[0]?.text ?? "";
  let datos = null;
  try { datos = JSON.parse(texto); } catch { datos = null; }
  return { error: r.isError === true, texto, datos };
}
/** Por nombre; una de dos pasos sin confirmacionId, por su previsualizar_. */
const herramienta = (nombre, usuario, args) =>
  correr(HERRAMIENTA[!args?.confirmacionId && HERRAMIENTA[`previsualizar_${nombre}`] ? `previsualizar_${nombre}` : nombre], usuario, args);
async function enDos(nombre, usuario, args) {
  const vista = await herramienta(nombre, usuario, args);
  requerir(`${nombre} previsualiza`, !vista.error && !!vista.datos?.confirmacionId, vista.texto);
  const hecho = await herramienta(nombre, usuario, { ...args, confirmacionId: vista.datos.confirmacionId });
  requerir(`${nombre} aplica`, !hecho.error, hecho.texto);
  return hecho;
}

/** Una ruta como la llama la pantalla, con la Bitácora volcada a mano. */
async function comoPantalla(handler, metodo, ruta, { cuerpo, params, cookie }) {
  const headers = { cookie };
  if (cuerpo !== undefined) headers["content-type"] = "application/json";
  const req = new NextRequest(new URL(ruta, ORIGEN), { method: metodo, headers, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
  let res;
  await conAuditoriaPropia(async () => {
    res = await handler[metodo](req, params ? { params: Promise.resolve(params) } : undefined);
    await flushAuditoria(c, getStore());
  });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}

/** Las filas de TODAS las tablas, para afirmar que una lectura no escribió nada. */
async function filasDeTodo({ salvo = [] } = {}) {
  const tablas = await c.$queryRaw`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations' ORDER BY tablename`;
  const r = {};
  for (const { tablename } of tablas) {
    if (salvo.includes(tablename)) continue;
    const [{ n }] = await c.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "${tablename}"`);
    r[tablename] = n;
  }
  return r;
}
const diferencias = (a, b) => Object.keys({ ...a, ...b }).filter((k) => a[k] !== b[k]).map((k) => `${k}: ${a[k]} → ${b[k]}`);

const marca = `ci-diag-0${9_999_999_999_999 - Date.now()}`;
let nClave = 0;
const clave = () => `${marca}-${(nClave += 1)}`;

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
  // Otra empresa, con su depósito y su administrador.
  const grupoOtro = await c.grupo.create({ data: { nombre: `${marca}-otra` } });
  const depOtro = await c.local.create({ data: { nombre: `${marca}-deposito-otra`, es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: grupoOtro.id, localId: depOtro.id } });
  await c.configuracionLocal.create({ data: { localId: depOtro.id, exigirOperador: false } });

  const rolAdmin = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const rolLocal = await c.rol.create({ data: { nombre: `${marca}-local`, permisos: ["productos.ver", "pos.usar"] } });
  const usuario = (n, rolId, localId) =>
    c.usuario.create({ data: { nombre: `${marca}-${n}`, email: `${marca}-${n}@ci.local`, passwordHash: "x", rolId, localId, activo: true } });
  const uDep = await usuario("deposito", rolAdmin.id, dep.id);
  const uLocal = await usuario("local-a", rolLocal.id, localA.id);
  const uOtro = await usuario("otra-empresa", rolAdmin.id, depOtro.id);
  const cajero = await usuario("cajero", rolAdmin.id, localA.id);
  const proveedor = await c.proveedor.create({ data: { nombre: `${marca} Distribuidora`, creadoEnLocalId: dep.id } });

  let nBarra = 0;
  const barra = () => `78${String(Date.now()).slice(-8)}${(nBarra += 1)}`;
  /** Un producto con su fila y su stock en cada ubicación pedida, con precio. */
  async function producto(nombre, { stock = {}, precio = 1500, extra = {} } = {}) {
    const base = await c.productoBase.create({
      data: {
        grupoId: grupo.id, creadoEnLocalId: dep.id, proveedor_id: proveedor.id, nombre: `${nombre} ${marca}`, codigo_barra: barra(),
        unidad_medida: "unidad", precio_costo: 1000, precio_venta: precio, margen: 50, redondeo_100: false, activo: true, ...extra,
      },
    });
    const pl = {};
    for (const [localId, cantidad] of Object.entries(stock)) {
      const fila = await c.productoLocal.create({ data: { localId: Number(localId), baseId: base.id, activo: true, precio_venta: precio } });
      pl[localId] = fila.id;
      await c.stockLocal.create({ data: { localId: Number(localId), productoId: fila.id, cantidad } });
    }
    return { ...base, pl };
  }
  const P = await producto("YERBA PRINCIPAL", { stock: { [dep.id]: 0, [localA.id]: 50 } });
  const DUP = await producto("YERBA DUPLICADA", { stock: { [dep.id]: 0, [localA.id]: 50 } });
  const X = await producto("FIDEOS QUE SE APAGAN", { stock: { [localA.id]: 50 } });
  ok("siembra lista", true);

  // La caja del local A.
  const op = await crearOperadorDeCaja(c, { localId: localA.id, nombre: `${marca}-op` });
  const turno = await abrirTurnoDePrueba(c, { localId: localA.id, vendedorId: cajero.id, operadorId: op.id, montoInicial: 10000 });
  const tokenCaja = jwt.sign({ id: cajero.id, nombre: cajero.nombre, email: cajero.email, rolId: cajero.rolId, rolNombre: null, permisos: ["*"], esDuenoLocal: false, localId: localA.id, esDeposito: false }, process.env.AUTH_SECRET, { expiresIn: "1h" });
  const cookieCaja = `erpazul_sesion=${tokenCaja}; ${OperadorCookie.nombre}=${firmarTokenOperador({ operadorId: op.id, nombre: op.nombre, localId: localA.id })}`;
  const vender = (prod, cantidad = 1) =>
    comoPantalla(R.vender, "POST", "/api/pos-ventas/crear", {
      cookie: cookieCaja,
      cuerpo: {
        clientTxnId: clave(), localId: localA.id, clienteId: null, turnoId: turno.id, formaPago: "efectivo", esFiado: false, descuento: 0, descuentoPorPuntos: 0, puntosCanje: 0,
        items: [itemCrearPayload({ productoBaseId: prod.id, nombre: prod.nombre, precio: 1500, cantidad, precioCosto: 1000 })],
      },
    });
  const buscar = (q) => comoPantalla(R.buscar, "GET", `/api/pos-ventas/buscar-producto?localId=${localA.id}&q=${encodeURIComponent(q)}`, { cookie: cookieCaja });
  const idsDe = (r) => (r.items ?? []).map((i) => i.productoBaseId ?? i.baseId ?? i.id);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("Chequeos: la empresa limpia da cero y nada se escribe");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const antes = await filasDeTodo({ salvo: ["McpLlamada"] });
    const r = await herramienta("ejecutar_chequeos_salud", uDep, {});
    requerir("los chequeos corren", !r.error && r.datos?.ok, r.texto);
    igual("corren los trece", r.datos.chequeos.map((x) => x.nombre), D.chequeos.NOMBRES_DE_CHEQUEOS);
    for (const ch of r.datos.chequeos) {
      ok(`${ch.nombre}: 0 en la base limpia`, ch.cantidad === 0 && [D.chequeos.ESTADO_CHEQUEO.OK, D.chequeos.ESTADO_CHEQUEO.INFORMATIVO].includes(ch.estado), json({ estado: ch.estado, cantidad: ch.cantidad, ejemplos: ch.ejemplos, error: ch.error }));
      ok(`${ch.nombre}: dice qué lo resuelve`, typeof ch.resuelve === "string" && ch.resuelve.length > 10);
    }
    const despues = await filasDeTodo({ salvo: ["McpLlamada"] });
    igual("los chequeos no escribieron nada (solo la llamada del MCP)", diferencias(antes, despues), []);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("POS: antes de apagar nada, todo se vende");
  // ═════════════════════════════════════════════════════════════════════════
  const ventaVieja = await vender(DUP, 2);
  requerir("una venta del que después se unifica", ventaVieja.status === 200 && ventaVieja.ok === true, json(ventaVieja));
  const ventaViejaFila = await c.venta.findFirst({ where: { localId: localA.id }, orderBy: { id: "desc" } });
  // La venta en espera con el que después se apaga, armada por el chat.
  const armada = await herramienta("armar_carrito_pos", cajero, { localId: localA.id, renglones: [{ texto: X.codigo_barra, cantidad: 2 }, { texto: P.codigo_barra, cantidad: 1 }] });
  requerir("armar_carrito_pos crea la venta en espera", !armada.error && Number.isInteger(armada.datos?.ventaEnEspera), armada.texto);
  const espera = armada.datos.ventaEnEspera;

  // ═════════════════════════════════════════════════════════════════════════
  seccion("POS: apagar un producto (editar_producto)");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const r = await herramienta("editar_producto", cajero, { productoId: X.id, activo: false, localId: localA.id });
    requerir("editar_producto lo apaga", !r.error, r.texto);
    // editar_producto apaga la fila de la ubicación; la ficha apagada es el
    // caso del unificado, más abajo. Así quedan probadas las dos formas.
    const fila = await c.productoLocal.findUnique({ where: { id: X.pl[localA.id] }, select: { activo: true } });
    requerir("la fila del local A quedó inactiva", fila.activo === false, json(fila));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("POS: la carrera entre unificar y vender el duplicado");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const argsUnif = { localId: dep.id, principalId: P.id, duplicadoIds: [DUP.id], motivo: "Cargado dos veces" };
    const vista = await herramienta("unificar_productos", uDep, argsUnif);
    requerir("la unificación previsualiza", !vista.error && !!vista.datos?.confirmacionId, vista.texto);
    // La fila de stock del duplicado en el local, retenida: los dos van a esperarla.
    const retenida = await retenerFilaDeStock(c, { localId: localA.id, productoLocalId: DUP.pl[localA.id] });
    let unificacion;
    let venta;
    try {
      unificacion = herramienta("unificar_productos", uDep, { ...argsUnif, confirmacionId: vista.datos.confirmacionId });
      const primero = await esperarEnFila(c, 1, 15_000);
      ok("la unificación espera la fila de stock", primero >= 1, String(primero));
      venta = vender(DUP, 1);
      const segundo = await esperarEnFila(c, 2, 15_000);
      ok("la venta también espera, detrás", segundo >= 2, String(segundo));
    } finally {
      await retenida.soltar();
    }
    const [u, v] = await Promise.all([unificacion, venta]);
    ok("la unificación se aplicó", !u.error, u.texto);
    ok("la venta del duplicado NO pasó: 409 producto inactivo", v.status === 409 && v.code === CODIGO_RECHAZO_VENTA.PRODUCTO_INACTIVO, json(v));
    ok("…y dice cuál", String(v.error).includes(`El producto #${DUP.id} está inactivo`), v.error);
    const ventas = await c.venta.count({ where: { localId: localA.id } });
    igual("quedó una sola venta en el local (la vieja)", ventas, 1);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("POS: un inactivo no se busca, no se escanea ni se vende");
  // ═════════════════════════════════════════════════════════════════════════
  {
    for (const [quien, prod] of [["apagado", X], ["unificado", DUP]]) {
      const porTexto = await buscar(prod.nombre);
      ok(`el ${quien} no sale en el buscador por nombre`, porTexto.status === 200 && !idsDe(porTexto).includes(prod.id), json(porTexto.items?.map((i) => i.nombre)));
      const porCodigo = await buscar(prod.codigo_barra);
      ok(`el ${quien} no sale en el escáner`, porCodigo.status === 200 && !idsDe(porCodigo).includes(prod.id), json(porCodigo.items?.map((i) => i.nombre)));
    }
    const porId = await comoPantalla(R.buscar, "GET", `/api/pos-ventas/buscar-producto?localId=${localA.id}&ids=${X.pl[localA.id]}`, { cookie: cookieCaja });
    ok("por id (la venta en espera) viene marcado inactivo", porId.items?.[0]?.inactivo === true, json(porId.items));
    const activo = await buscar(P.codigo_barra);
    ok("el activo sí sale en el escáner", idsDe(activo).includes(P.id), json(activo.items?.map((i) => i.nombre)));

    const v = await vender(X, 1);
    ok("la venta del servidor lo rechaza: 409", v.status === 409 && v.code === CODIGO_RECHAZO_VENTA.PRODUCTO_INACTIVO, json(v));
    ok("…con «El producto #X está inactivo»", String(v.error).includes(`El producto #${X.id} está inactivo`), v.error);
    const bien = await vender(P, 1);
    ok("un activo se sigue vendiendo igual", bien.status === 200 && bien.ok === true, json(bien));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("POS: la venta en espera con un inactivo");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const porTexto = await herramienta("armar_carrito_pos", cajero, { localId: localA.id, renglones: [{ texto: X.codigo_barra, cantidad: 1 }] });
    ok("armar_carrito_pos por texto: no lo encuentra y no crea nada", !porTexto.error && porTexto.datos?.ventaEnEspera === null && porTexto.datos?.renglones?.[0]?.estado === "pendiente", porTexto.texto);
    const porId = await herramienta("armar_carrito_pos", cajero, { localId: localA.id, renglones: [{ texto: X.codigo_barra, cantidad: 1, productoId: X.id }] });
    ok("armar_carrito_pos con su productoId: dice que está inactivo", porId.datos?.ventaEnEspera === null && String(porId.datos?.renglones?.[0]?.motivo).includes(`El producto #${X.id} está inactivo`), porId.texto);

    const consulta = await herramienta("consultar_venta_en_espera", cajero, { localId: localA.id, venta: espera });
    requerir("se consulta la venta en espera", !consulta.error, consulta.texto);
    const renglonX = consulta.datos.venta.renglones?.find((x) => x.productoId === X.id);
    ok("la consulta lo marca inactivo, con el aviso", renglonX?.inactivo === true && String(renglonX?.aviso).includes("está inactivo"), json(consulta.datos.venta.renglones));
    const version = consulta.datos.venta.version;

    const editar = await herramienta("editar_venta_en_espera", cajero, { localId: localA.id, venta: espera, version, quitarCliente: true });
    ok("editar_venta_en_espera la rechaza nombrándolo", editar.error && editar.texto.includes(`El producto #${X.id} está inactivo`), editar.texto);
    const agregar = await herramienta("editar_venta_en_espera", cajero, { localId: localA.id, venta: espera, version, agregar: [{ texto: DUP.codigo_barra, cantidad: 1, productoId: DUP.id }] });
    ok("agregar el unificado: dice que está inactivo y no cambia nada", agregar.datos?.editada === false && agregar.texto.includes(`El producto #${DUP.id} está inactivo`), agregar.texto);

    // La ruta misma, como la llamaría un cliente del chat viejo que ya tenía el
    // productoLocalId: la defensa no depende del buscador.
    const directa = await llamarRuta(
      R.enEspera.POST,
      pedidoComoElUsuario({ usuario: await leerUsuario(c, cajero.id), origen: ORIGEN, ruta: "/api/pos-ventas/en-espera", metodo: "POST", cuerpo: { localId: localA.id, clienteId: null, renglones: [{ productoLocalId: X.pl[localA.id], cantidad: 1 }] } })
    );
    ok("la ruta de la venta en espera lo rechaza: 400", directa.status === 400 && String(directa.datos?.error).includes(`El producto #${X.id} está inactivo`), json(directa));

    const retomar = await comoPantalla(R.retomar, "POST", `/api/pos-ventas/en-espera/${espera}/retomar`, { cookie: cookieCaja, params: { id: String(espera) }, cuerpo: { localId: localA.id } });
    ok("retomarla en la caja: 409 nombrándolo", retomar.status === 409 && String(retomar.error).includes(`El producto #${X.id} está inactivo`), json(retomar));
    ok("…y la venta sigue en espera", (await c.ventaEnEspera.count({ where: { id: espera } })) === 1);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("POS: la historia no se toca");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const anulada = await enDos("anular_venta", cajero, { localId: localA.id, venta: ventaViejaFila.numero, motivo: "Se cobró mal" });
    ok("la venta vieja del producto hoy unificado se anula", !anulada.error, anulada.texto);
    const fila = await c.venta.findUnique({ where: { id: ventaViejaFila.id } });
    ok("…y queda anulada", fila.anulada === true || fila.estado === "ANULADA" || fila.anuladaEn != null, json({ anulada: fila.anulada, estado: fila.estado }));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("Registro de errores: un error provocado, agrupado y tapado");
  // ═════════════════════════════════════════════════════════════════════════
  const falla = (n) => ({
    nombre: "prueba_diagnostico_falla",
    descripcion: "Una herramienta armada para la prueba que siempre revienta.",
    argumentos: { pin: z.string().optional(), motivo: z.string().optional() },
    ejecutar: () => { throw new TypeError(`No se encontró la fila ${n} (password=secreto${n})`); },
  });
  const anda = { nombre: "prueba_diagnostico_anda", descripcion: "Una herramienta armada para la prueba que siempre anda.", argumentos: {}, ejecutar: async () => ({ status: 200, datos: { ok: true } }) };
  {
    D.errores.reiniciarRegistro();
    const r1 = await correr(falla(17), uDep, { pin: "4321", motivo: "token=abcdef123" });
    const r2 = await correr(falla(9981), uDep, {});
    ok("la herramienta que revienta contesta el error de siempre", r1.error && r1.texto.includes("La operación falló dentro del ERP"), r1.texto);
    const filas = await c.errorDelSistema.findMany({ where: { herramienta: "prueba_diagnostico_falla" }, orderBy: { id: "asc" } });
    igual("quedaron dos filas", filas.length, 2);
    ok("con la misma huella (otro número, el mismo error)", filas.length === 2 && filas[0].huella === filas[1].huella, json(filas.map((f) => f.huella)));
    ok("origen MCP, usuario y empresa", filas.every((f) => f.origen === "MCP" && f.usuarioId === uDep.id && f.grupoId === grupo.id), json(filas.map((f) => [f.origen, f.usuarioId, f.grupoId])));
    ok("el mensaje sale tapado", filas.every((f) => !f.mensaje.includes("secreto") && f.mensaje.includes("***")), json(filas.map((f) => f.mensaje)));
    ok("la pila sale tapada y recortada", filas.every((f) => f.pila && !f.pila.includes("secreto") && f.pila.split("\n").length <= 12));

    const consulta = await herramienta("consultar_errores_sistema", uDep, { herramienta: "prueba_diagnostico_falla" });
    requerir("consultar_errores_sistema contesta", !consulta.error && consulta.datos?.ok, consulta.texto);
    const g = consulta.datos.errores?.[0];
    ok("un solo grupo con cantidad 2", consulta.datos.errores.length === 1 && g.cantidad === 2, json(consulta.datos.errores));
    ok("primera y última vez", g && g.primeraVez <= g.ultimaVez);
    ok("los usuarios afectados", g && json(g.usuariosAfectados) === json([{ id: uDep.id, nombre: uDep.nombre }]), json(g?.usuariosAfectados));
    ok("un ejemplo completo", g?.ejemplo?.tipo === "TypeError" && g.ejemplo.herramienta === "prueba_diagnostico_falla" && g.ejemplo.pila && g.ejemplo.sinEmpresa === false, json(g?.ejemplo));
    const porOrigen = await herramienta("consultar_errores_sistema", uDep, { origen: "POS" });
    ok("el filtro por origen deja afuera los del MCP", !porOrigen.error && !porOrigen.datos.errores.some((x) => x.ejemplo?.herramienta === "prueba_diagnostico_falla"), porOrigen.texto);

    // Si el registro falla, la operación responde lo mismo.
    const caida = new Proxy(c, {
      get(t, p) {
        if (p === "errorDelSistema") return { create: () => Promise.reject(new Error("la tabla no está")) };
        const v = Reflect.get(t, p);
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
    // Si el registro rompiera la herramienta, eso es lo que se compara.
    const conCaida = await correr(falla(3), uDep, {}, caida).catch((e) => ({ error: true, texto: `tiró: ${e?.message ?? e}` }));
    igual("con el registro caído, la respuesta es la misma", { error: conCaida.error, texto: conCaida.texto }, { error: r2.error, texto: r2.texto });
    const sinRegistro = await c.errorDelSistema.count({ where: { herramienta: "prueba_diagnostico_falla" } });
    igual("…y no se guardó", sinRegistro, 2);

    // Lo que entra por la consola (una ruta que atrapa y anota), con la empresa del usuario.
    D.errores.instalarCapturaDeConsola({ db: async () => c });
    await D.errores.conContextoDeDiagnostico({ origen: "PANTALLA", usuarioId: uLocal.id }, async () => {
      console.error("[prueba] lo atrapó una ruta:", new RangeError("fuera de rango en la cookie=zzz999"));
    });
    let deConsola = null;
    for (let i = 0; i < 40 && !deConsola; i += 1) {
      await new Promise((r) => setTimeout(r, 50));
      deConsola = await c.errorDelSistema.findFirst({ where: { tipo: "RangeError", usuarioId: uLocal.id } });
    }
    ok("el error anotado en la consola quedó registrado", deConsola?.origen === "PANTALLA" && deConsola.grupoId === grupo.id, json(deConsola));
    ok("…tapado", deConsola && !deConsola.mensaje.includes("zzz999"), deConsola?.mensaje);

    // Y por `onRequestError` de Next.
    process.env.NEXT_RUNTIME = "nodejs";
    await instrumentacion.onRequestError(new Error("reventó la ruta 55"), { path: "/api/pos-ventas/crear/55?x=1", method: "POST", headers: { referer: `${ORIGEN}/modulos/pos-ventas` } }, { routeType: "route", routePath: "/api/pos-ventas/crear" });
    const deNext = await c.errorDelSistema.findFirst({ where: { mensaje: { contains: "reventó la ruta" } } });
    ok("onRequestError lo registra: origen POS, ruta sin la consulta", deNext?.origen === "POS" && deNext.ruta === "/api/pos-ventas/crear/55" && deNext.metodo === "POST", json(deNext));
    ok("…sin usuario queda sin empresa", deNext?.grupoId === null && deNext?.usuarioId === null, json(deNext));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("Registro de llamadas del MCP");
  // ═════════════════════════════════════════════════════════════════════════
  {
    await correr(anda, uDep, {});
    await herramienta("anular_venta", cajero, { localId: localA.id, venta: 999999, motivo: "x", confirmacionId: "no-existe" });
    await herramienta("consultar_errores_sistema", uLocal, {});
    const llamadas = await c.mcpLlamada.findMany({ where: { usuarioId: { in: [uDep.id, uLocal.id, cajero.id] } }, orderBy: { id: "asc" } });
    ok("todas con duración y resultado", llamadas.length > 5 && llamadas.every((l) => Number.isInteger(l.duracionMs) && l.estado), json(llamadas.slice(-3)));
    ok("todas con la empresa del usuario", llamadas.every((l) => l.grupoId === grupo.id), json([...new Set(llamadas.map((l) => l.grupoId))]));
    const por = (nombre) => llamadas.filter((l) => l.herramienta === nombre).map((l) => l.estado);
    ok("la que anda: BIEN", por("prueba_diagnostico_anda").includes("BIEN"));
    ok("la que revienta: ERROR", por("prueba_diagnostico_falla").includes("ERROR"));
    ok("sin permiso: RECHAZADA_PERMISO", llamadas.some((l) => l.herramienta === "consultar_errores_sistema" && l.usuarioId === uLocal.id && l.estado === "RECHAZADA_PERMISO"));
    ok("con una confirmación que no existe: RECHAZADA_CONFIRMACION", por("anular_venta").includes("RECHAZADA_CONFIRMACION"), json(por("anular_venta")));
    const conPin = llamadas.find((l) => l.herramienta === "prueba_diagnostico_falla" && l.argumentos && Object.keys(l.argumentos).length);
    ok("los argumentos salen tapados", conPin && conPin.argumentos.pin === D.sensible.TAPADO && !json(conPin.argumentos).includes("abcdef123"), json(conPin?.argumentos));

    const r = await herramienta("consultar_llamadas_mcp", uDep, {});
    requerir("consultar_llamadas_mcp contesta", !r.error && r.datos?.ok, r.texto);
    ok("lista las llamadas con duración y resultado", r.datos.llamadas.length > 0 && r.datos.llamadas.every((l) => "duracionMs" in l && l.resultado), json(r.datos.llamadas[0]));
    ok("las más lentas, de mayor a menor", r.datos.masLentas.length > 0 && r.datos.masLentas.every((l, i, a) => i === 0 || a[i - 1].duracionMs >= l.duracionMs), json(r.datos.masLentas.map((l) => l.duracionMs)));
    ok("las que más fallan incluye la que revienta", r.datos.queMasFallan.some((h) => h.herramienta === "prueba_diagnostico_falla"), json(r.datos.queMasFallan));
    const filtrada = await herramienta("consultar_llamadas_mcp", uDep, { resultado: "RECHAZADA_CONFIRMACION" });
    ok("el filtro por resultado", filtrada.datos.llamadas.length > 0 && filtrada.datos.llamadas.every((l) => l.resultado === "RECHAZADA_CONFIRMACION"), json(filtrada.datos.llamadas.map((l) => l.resultado)));
    const porHerramienta = await herramienta("consultar_llamadas_mcp", uDep, { herramienta: "prueba_diagnostico_anda" });
    ok("el filtro por herramienta", porHerramienta.datos.llamadas.length > 0 && porHerramienta.datos.llamadas.every((l) => l.herramienta === "prueba_diagnostico_anda"));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("Se borra lo viejo: 90 días los errores, 30 las llamadas");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const ahora = Date.now();
    const error = (dias) => c.errorDelSistema.create({ data: { creadoEn: new Date(ahora - dias * DIA_MS), origen: "SERVIDOR", mensaje: `${marca} viejo ${dias}`, huella: `${marca}-${dias}`, grupoId: grupo.id } });
    const e91 = await error(91);
    const e89 = await error(89);
    const llamada = (dias) => c.mcpLlamada.create({ data: { creadoEn: new Date(ahora - dias * DIA_MS), usuarioId: uDep.id, herramienta: `${marca}-vieja`, ok: true, estado: "BIEN", grupoId: grupo.id } });
    const l31 = await llamada(31);
    const l29 = await llamada(29);
    // La limpieza automática del registro: al registrar el próximo error.
    D.errores.reiniciarRegistro();
    await D.errores.registrarError(c, new Error("dispara la limpieza"), { usuarioId: uDep.id });
    let quedan91 = 1;
    for (let i = 0; i < 40 && quedan91; i += 1) {
      await new Promise((r) => setTimeout(r, 50));
      quedan91 = await c.errorDelSistema.count({ where: { id: e91.id } });
    }
    ok("el error de 91 días se borró solo", quedan91 === 0);
    ok("el de 89 días quedó", (await c.errorDelSistema.count({ where: { id: e89.id } })) === 1);
    D.llamadas.reiniciarLimpiezaDeLlamadas();
    await correr(anda, uDep, {});
    let quedan31 = 1;
    for (let i = 0; i < 40 && quedan31; i += 1) {
      await new Promise((r) => setTimeout(r, 50));
      quedan31 = await c.mcpLlamada.count({ where: { id: l31.id } });
    }
    ok("la llamada de 31 días se borró sola", quedan31 === 0);
    ok("la de 29 días quedó", (await c.mcpLlamada.count({ where: { id: l29.id } })) === 1);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("Chequeos: cada uno encuentra su problema sembrado");
  // ═════════════════════════════════════════════════════════════════════════
  const viejo = new Date(Date.now() - 10 * DIA_MS);
  const S = {};
  {
    // stock_vs_libro: el stock cambiado con el trigger del libro apagado, como
    // una escritura que se lo saltea.
    const libro = await producto("ARROZ DEL LIBRO", { stock: { [localB.id]: 10 } });
    S.stockLibro = await c.stockLocal.findFirst({ where: { productoId: libro.pl[localB.id] }, select: { id: true } });
    await c.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = replica");
      await tx.$executeRaw`UPDATE "StockLocal" SET "cantidad" = "cantidad" + 7 WHERE "id" = ${S.stockLibro.id}`;
    });
    // inactivos_con_stock: X quedó apagado con 50 en el local A.
    // stock_negativo
    S.negativo = await producto("AZÚCAR NEGATIVA", { stock: { [localB.id]: -3 } });
    // codigo_repetido: el código principal de uno es el secundario de otro.
    S.rep1 = await producto("ACEITE A", { stock: { [localB.id]: 1 } });
    S.rep2 = await producto("ACEITE B", { stock: { [localB.id]: 1 }, extra: { codigo_barra_secundario: S.rep1.codigo_barra } });
    // vinculos_a_inactivos: el vínculo apunta a la FICHA, así que el caso es el
    // unificado (ficha apagada), no X (apagado solo en una ubicación).
    S.vinculo = await c.productoCodigoProveedor.create({ data: { grupoId: grupo.id, productoBaseId: DUP.id, proveedorId: proveedor.id, codigoInterno: `${marca}-F1`, descripcionProveedor: "FIDEOS", origenAlta: "LISTA_PROVEEDOR", activo: true } });
    // sin_precio_con_stock
    S.sinPrecio = await producto("SAL SIN PRECIO", { stock: { [localB.id]: 5 }, precio: 0 });
    // costos_fuera_de_rango: aplicada con +45 % y un rango de 0 a 10, sin elegir.
    const imp = await c.importacionListaProveedor.create({
      data: { grupoId: grupo.id, proveedorId: proveedor.id, usuarioId: uDep.id, localOperativoId: dep.id, archivoNombre: "lista.xlsx", archivoTamano: 1, archivoHash: marca, parser: "ci", parserVersion: "1", recargoPct: 0, umbralVariacionPct: 10 },
    });
    S.fila = await c.importacionListaFila.create({
      data: {
        importacionId: imp.id, filaExcel: 2, hojaNombre: "Hoja1", codigoCrudo: "Y1", codigoNormalizado: "Y1", descripcionProveedor: "YERBA", unidadProveedor: "UN", precioConIva: 1450, recargoPct: 0,
        estado: "LISTO_PARA_ACTUALIZAR", productoBaseId: P.id, aplicada: true, diferenciaPct: 45, aumentoEsperadoMinPct: 0, aumentoEsperadoMaxPct: 10, costoAnterior: 1000, costoAplicado: 1450,
      },
    });
    // compras_anuladas_con_deuda
    S.compraAnulada = await c.pedidoProveedor.create({ data: { grupoId: grupo.id, depositoId: dep.id, creadoEnLocalId: dep.id, proveedorId: proveedor.id, estado: "ANULADO", creadoPorId: uDep.id } });
    S.cuenta = await c.cuentaPorPagarProveedor.create({ data: { grupoId: grupo.id, pedidoProveedorId: S.compraAnulada.id, proveedorId: proveedor.id, localGastoId: dep.id, total: 1500, creadoPorId: uDep.id } });
    // ventas_en_espera_viejas
    S.esperaVieja = await c.ventaEnEspera.create({ data: { localId: localB.id, origen: "CHAT", autorId: uDep.id, huella: `${marca}-vieja`, creadoEn: viejo } });
    // recepciones_preparadas_viejas
    const pedidoAbierto = await c.pedidoProveedor.create({ data: { grupoId: grupo.id, depositoId: dep.id, creadoEnLocalId: dep.id, proveedorId: proveedor.id, estado: "ENVIADO", creadoPorId: uDep.id } });
    S.recepcion = await c.comprobanteProveedor.create({ data: { grupoId: grupo.id, proveedorId: proveedor.id, pedidoId: pedidoAbierto.id, localOperativoId: dep.id, estado: "CARGADO", totalLeido: null, createdAt: viejo } });
    // pedidos_deposito_viejos: del depósito (origen) al local B (destino).
    S.pedidoDeposito = await c.posTransferencia.create({ data: { origenId: dep.id, destinoId: localB.id, usuarioId: uDep.id, estado: "Solicitado", createdAt: viejo } });
    // transferencias_sin_recibir
    S.transferencia = await c.transferencia.create({ data: { origenId: dep.id, destinoId: localB.id, estado: "Enviada", creadaPor: uDep.id } });
    // bitacora_comprobante_nan
    S.nan = await c.auditoriaBitacora.create({ data: { accion: "comprobante.cargar", entidad: "Comprobante", entidadId: "NaN", grupoId: grupo.id, usuarioId: uDep.id } });
  }
  const esperado = {
    stock_vs_libro: (ej) => ej.some((e) => e.stockLocalId === S.stockLibro.id),
    inactivos_con_stock: (ej) => ej.some((e) => e.productoId === X.id && e.localId === localA.id),
    stock_negativo: (ej) => ej.some((e) => e.productoId === S.negativo.id && e.cantidad === -3),
    codigo_repetido: (ej) => ej.some((e) => e.codigo === S.rep1.codigo_barra && json(e.productoIds) === json([S.rep1.id, S.rep2.id])),
    vinculos_a_inactivos: (ej) => ej.some((e) => e.tipo === "vínculo" && e.id === S.vinculo.id),
    sin_precio_con_stock: (ej) => ej.some((e) => e.productoId === S.sinPrecio.id),
    costos_fuera_de_rango: (ej) => ej.some((e) => e.filaId === S.fila.id && e.variacionPct === 45),
    compras_anuladas_con_deuda: (ej) => ej.some((e) => e.cuentaId === S.cuenta.id),
    ventas_en_espera_viejas: (ej) => ej.some((e) => e.ventaEnEspera === S.esperaVieja.id),
    recepciones_preparadas_viejas: (ej) => ej.some((e) => e.comprobanteId === S.recepcion.id),
    pedidos_deposito_viejos: (ej) => ej.some((e) => e.pedido === S.pedidoDeposito.id && e.local === localB.nombre && e.deposito === dep.nombre),
    transferencias_sin_recibir: (ej) => ej.some((e) => e.transferencia === S.transferencia.id),
    bitacora_comprobante_nan: (ej) => ej.some((e) => e.bitacoraId === S.nan.id),
  };
  {
    igual("hay un caso sembrado por cada chequeo", Object.keys(esperado).sort(), [...D.chequeos.NOMBRES_DE_CHEQUEOS].sort());
    const antes = await filasDeTodo({ salvo: ["McpLlamada"] });
    const r = await herramienta("ejecutar_chequeos_salud", uDep, {});
    requerir("los chequeos corren", !r.error && r.datos?.ok, r.texto);
    for (const ch of r.datos.chequeos) {
      const informativo = ch.nombre === "transferencias_sin_recibir";
      ok(`${ch.nombre}: encuentra su caso (${ch.cantidad})`, ch.cantidad > 0 && esperado[ch.nombre](ch.ejemplos ?? []), json({ estado: ch.estado, ejemplos: ch.ejemplos?.slice(0, 3), error: ch.error }));
      ok(`${ch.nombre}: estado ${informativo ? "INFORMATIVO" : "PROBLEMAS"}`, ch.estado === (informativo ? "INFORMATIVO" : "PROBLEMAS"), ch.estado);
    }
    const t = r.datos.chequeos.find((x) => x.nombre === "transferencias_sin_recibir");
    ok("las transferencias van agrupadas por local", t?.porLocal?.some((g) => g.localId === localB.id && g.transferencias === 1), json(t?.porLocal));
    const neg = r.datos.chequeos.find((x) => x.nombre === "stock_negativo");
    ok("el stock negativo va contado por ubicación", neg?.porUbicacion?.some((g) => g.localId === localB.id && g.productos >= 1), json(neg?.porUbicacion));
    const uno = await herramienta("ejecutar_chequeos_salud", uDep, { chequeo: "stock_negativo" });
    ok("uno solo, por nombre", !uno.error && uno.datos.chequeos.length === 1 && uno.datos.chequeos[0].nombre === "stock_negativo", uno.texto);
    const despues = await filasDeTodo({ salvo: ["McpLlamada"] });
    igual("ningún chequeo escribió nada", diferencias(antes, despues), []);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("Chequeos: el tope corta uno sin tirar a los demás, y nadie escribe");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const lento = { nombre: "lento", descripcion: "x", resuelve: "x", correr: async (tx) => { await tx.$queryRaw`SELECT pg_sleep(3)`; return { cantidad: 0 }; } };
    const escribe = { nombre: "escribe", descripcion: "x", resuelve: "x", correr: async (tx) => { await tx.$executeRaw`INSERT INTO "ErrorDelSistema" ("origen", "mensaje", "huella") VALUES ('X', ${marca}, 'x')`; return { cantidad: 0 }; } };
    const despues = D.chequeos.CHEQUEOS.find((x) => x.nombre === "stock_negativo");
    const t0 = Date.now();
    const r = await D.chequeos.ejecutarChequeos(c, { grupoId: grupo.id, chequeos: [lento, escribe, despues], topes: { lento: 300 } });
    const [a, b, s] = r.chequeos;
    ok("el lento se cortó: CORTADO, y lo dice", a.estado === "CORTADO" && /tope de 300 ms/.test(a.error), json(a));
    ok("…sin esperar sus 3 segundos", Date.now() - t0 < 2_800, String(Date.now() - t0));
    ok("el que intenta escribir falla por la transacción de solo lectura", b.estado === "FALLO" && /read-only/i.test(b.error), json(b));
    ok("…y no escribió", (await c.errorDelSistema.count({ where: { mensaje: marca } })) === 0);
    ok("el de después corrió igual", s.estado === "PROBLEMAS" && s.cantidad > 0, json(s));
    igual("el resumen cuenta el cortado y el fallido", { cortados: r.cortados, fallidos: r.fallidos }, { cortados: 1, fallidos: 1 });
    const sinEmpresa = await D.chequeos.ejecutarChequeos(c, {});
    ok("sin empresa no corre ninguno", sinEmpresa.ok === false, json(sinEmpresa));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("Afuera: el que no es administrador y la otra empresa");
  // ═════════════════════════════════════════════════════════════════════════
  {
    for (const nombre of ["consultar_errores_sistema", "consultar_llamadas_mcp", "ejecutar_chequeos_salud"]) {
      const r = await herramienta(nombre, uLocal, {});
      ok(`${nombre}: un no administrador queda afuera`, r.error && r.texto.includes(ERROR_SOLO_ADMIN), r.texto);
    }
    const errores = await herramienta("consultar_errores_sistema", uOtro, {});
    requerir("la otra empresa consulta sus errores", !errores.error, errores.texto);
    ok("no ve los errores de ésta", !errores.datos.errores.some((g) => g.ejemplo?.grupoId === grupo.id || g.ejemplo?.herramienta === "prueba_diagnostico_falla" || g.usuariosAfectados.some((u) => [uDep.id, uLocal.id].includes(u.id))), json(errores.datos.errores.map((g) => g.ejemplo)));
    ok("…y lo que ve sin empresa viene marcado", errores.datos.errores.every((g) => g.ejemplo?.sinEmpresa === true || g.ejemplo?.usuarioId === uOtro.id), json(errores.datos.errores.map((g) => g.ejemplo)));
    const llamadas = await herramienta("consultar_llamadas_mcp", uOtro, {});
    ok("no ve las llamadas de ésta", !llamadas.error && llamadas.datos.llamadas.every((l) => l.usuario.id === uOtro.id), json(llamadas.datos.llamadas.map((l) => l.usuario)));
    const chequeos = await herramienta("ejecutar_chequeos_salud", uOtro, {});
    requerir("la otra empresa corre sus chequeos", !chequeos.error && chequeos.datos.ok, chequeos.texto);
    for (const ch of chequeos.datos.chequeos) ok(`${ch.nombre}: la otra empresa da 0`, ch.cantidad === 0, json(ch.ejemplos?.slice(0, 2)));
  }
} catch (e) {
  fallas.push(`[${seccionActual}] la prueba se cortó: ${e?.stack ?? e}`);
  console.log(`  ✗ la prueba se cortó: ${e?.stack ?? e}`);
} finally {
  await c.$disconnect();
}

// El formato que leen las contrapruebas (`contrapruebasRevision.mjs`):
// "Afirmaciones que pasaron: N" y cada falla como "✗ [sección] texto — detalle".
console.log(`\nAfirmaciones que pasaron: ${pasadas}`);
console.log(`${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const f of fallas) console.log(`  ✗ ${f}`);
  process.exit(1);
}
process.exit(0);
