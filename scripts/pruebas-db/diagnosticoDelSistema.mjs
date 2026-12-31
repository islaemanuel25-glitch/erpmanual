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
// EL DIAGNÓSTICO, por la RUTA del MCP (`/api/mcp`, `tools/call` con un token
// del OAuth del ERP) desde el 2026-12-09, y antes con la validación del
// cliente contra el esquema que publica `tools/list` (`additionalProperties`):
// en producción el `localId` lo rechazó el cliente, no el servidor, que saca
// las claves de más en silencio. Las herramientas armadas para la prueba
// (la que revienta, la que anda) siguen por `ejecutarHerramienta`.
//
//   · la empresa: con UNA sola, el administrador sin ubicación no pide nada;
//     con varias, el error nombra localId, que el esquema publica, y con él
//     anda; un local de otra empresa se rechaza con el mismo texto que uno
//     que no existe; con ubicación, como antes; el no administrador, afuera;
//   · cada chequeo, uno por uno y todos juntos, en la empresa limpia y con su
//     problema sembrado; los trece y las otras dos herramientas, adentro de
//     una transacción de solo lectura que pone la PRUEBA (no el motor);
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
// EL RESUMEN Y EL DETALLE PAGINADO (2026-12-09), por la ruta del MCP:
//
//   · 237 registros de un chequeo, recorridos de a 1, de a 50 y de a 200: los
//     237, sin repetir ni saltear, con sus totales y sus productos únicos en
//     cada página; 201 se rechaza; una página fuera de rango vuelve vacía con
//     los totales;
//   · cada filtro de cada chequeo que lo admite, con un valor que está y uno
//     que no; uno que no admite se rechaza diciendo cuáles sí; una ubicación de
//     otra empresa se rechaza sin datos;
//   · un costo fuera de rango corregido después es histórico, uno que cambió
//     pero sigue afuera y uno que no cambió son vigentes; la auditoría del
//     despliegue da el mismo número;
//   · el resumen de los trece es la suma de sus detalles; nada escribe.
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
const { execFileSync } = await import("node:child_process");
const { fechaArgentinaISO } = await import("../../lib/fechas/rangoArgentina.js");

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
const { clienteSeguido } = await import("./lib/clienteSeguido.mjs");
const D = {
  errores: await import("../../lib/diagnostico/registroDeErrores.js"),
  llamadas: await import("../../lib/diagnostico/llamadasMcp.js"),
  chequeos: await import("../../lib/diagnostico/chequeosDeSalud.js"),
  sensible: await import("../../lib/diagnostico/sensible.js"),
};
// LOS CHEQUEOS DE DATOS, sin los de anomalías (2026-12-17). Los de
// `lib/anomalias` miran la historia del libro de stock y de costos reubicada en
// el tiempo, que esta siembra no arma: su caso sembrado, sus filtros y que
// corren en solo lectura se afirman en `mcpAnomaliasOperativas.mjs`. Acá
// corren igual en cada llamada (los conteos de "corren todos" siguen siendo de
// la lista entera); lo que se restringe es lo que exige un caso sembrado.
const { TIPOS_DE_ANOMALIA } = await import("../../lib/anomalias/detectores.js");
const CHEQUEOS_DE_DATOS = D.chequeos.CHEQUEOS.filter((x) => !TIPOS_DE_ANOMALIA.includes(x.nombre));
const NOMBRES_DE_DATOS = CHEQUEOS_DE_DATOS.map((x) => x.nombre);
const { ERROR_SOLO_ADMIN, ERROR_ELEGIR_EMPRESA, ERROR_EMPRESA_AJENA, ARGUMENTO_EMPRESA, HERRAMIENTAS_DIAGNOSTICO, accesoAlDiagnostico } = await import("../../lib/mcp/herramientasDiagnostico.js");
// Las tres de diagnóstico van por la RUTA del MCP, con un token del OAuth del
// ERP: la validación del esquema (`additionalProperties` incluido) es la que
// hace el SDK al registrar la herramienta, y es la que rechazó el `localId`
// en producción. Llamar a `ejecutarHerramienta` se la saltea (2026-12-09).
process.env.MCP_HABILITADO = "1";
const rutaMcp = await import("../../app/api/mcp/route.js");
const { registrarCliente, emitirTokens } = await import("../../lib/mcp/oauthServidor.js");
const { recursoMcp, ALCANCE_LECTURA } = await import("../../lib/mcp/config.js");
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

// ── POR LA RUTA DEL MCP ────────────────────────────────────────────────────
const DIAGNOSTICO = new Set(HERRAMIENTAS_DIAGNOSTICO.map((h) => h.nombre));
let clienteOauth = null;
const tokens = new Map();
async function tokenDe(usuario) {
  if (!clienteOauth) clienteOauth = (await registrarCliente(c, { nombre: `ci-diagnostico-${Date.now()}`, redirectUris: ["https://ci.invalid/cb"], metodoAutenticacion: "none" })).cliente;
  if (!tokens.has(usuario.id)) tokens.set(usuario.id, (await emitirTokens(c, { clienteId: clienteOauth.id, usuarioId: usuario.id, recurso: recursoMcp(), alcance: ALCANCE_LECTURA })).access_token);
  return tokens.get(usuario.id);
}
/** Un pedido JSON-RPC a /api/mcp como lo manda un cliente, con el token del usuario. */
async function alMcp(usuario, method, params = {}) {
  const res = await rutaMcp.POST(
    new NextRequest(recursoMcp(), {
      method: "POST",
      headers: { authorization: `Bearer ${await tokenDe(usuario)}`, accept: "application/json, text/event-stream", "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    })
  );
  return { status: res.status, cuerpo: await res.json().catch(() => null) };
}
/**
 * LO QUE RECHAZÓ EN PRODUCCIÓN: el cliente del chat valida los argumentos contra
 * el `inputSchema` que publica `tools/list`, con `additionalProperties: false`
 * —una clave que no está en `properties` no sale—. El servidor no rechaza
 * (zod saca las claves de más en silencio), así que lo que hay que reproducir
 * es esa validación, contra el esquema PUBLICADO y no contra el zod. Devuelve
 * el motivo, o null si pasa. Recorre los objetos anidados.
 */
function rechazoDelCliente(esquema, valor, donde = "arguments") {
  if (!esquema || valor === null || typeof valor !== "object") return null;
  if (Array.isArray(valor)) {
    for (const [i, v] of valor.entries()) {
      const r = rechazoDelCliente(esquema.items, v, `${donde}[${i}]`);
      if (r) return r;
    }
    return null;
  }
  if (esquema.type === "object" || esquema.properties) {
    for (const [k, v] of Object.entries(valor)) {
      if (!esquema.properties || !(k in esquema.properties)) return `${donde}: additionalProperties — "${k}" no está en el esquema`;
      const r = rechazoDelCliente(esquema.properties[k], v, `${donde}.${k}`);
      if (r) return r;
    }
  }
  return null;
}
const esquemasPublicados = new Map();
async function esquemaPublicado(usuario, nombre) {
  if (!esquemasPublicados.has(nombre)) {
    const lista = await alMcp(usuario, "tools/list");
    for (const t of lista.cuerpo?.result?.tools ?? []) esquemasPublicados.set(t.name, t.inputSchema);
  }
  return esquemasPublicados.get(nombre);
}

/**
 * `tools/call` de verdad, después de la validación del cliente contra el
 * esquema publicado. `esquema` es true si lo rechazó una de las dos
 * validaciones de argumentos (antes de correr la herramienta), que es lo que
 * pasó en producción.
 */
async function porElMcp(nombre, usuario, args) {
  const publicado = await esquemaPublicado(usuario, nombre);
  if (!publicado) return { error: true, esquema: true, texto: `${nombre} no está en tools/list`, datos: null };
  const delCliente = rechazoDelCliente(publicado, args ?? {});
  if (delCliente) return { error: true, esquema: true, texto: delCliente, datos: null };
  const { status, cuerpo } = await alMcp(usuario, "tools/call", { name: nombre, arguments: args ?? {} });
  if (status !== 200 || cuerpo?.error) return { error: true, esquema: true, texto: cuerpo?.error?.message ?? `HTTP ${status}`, datos: null };
  const r = cuerpo.result;
  const texto = r?.content?.[0]?.text ?? "";
  let datos = null;
  try { datos = JSON.parse(texto); } catch { datos = null; }
  return { error: r?.isError === true, esquema: r?.isError === true && /validation|invalid|Unrecognized|additional/i.test(texto), texto, datos };
}

/** Por nombre; una de dos pasos sin confirmacionId, por su previsualizar_. Las de diagnóstico, por la ruta del MCP. */
const herramienta = (nombre, usuario, args) =>
  DIAGNOSTICO.has(nombre)
    ? porElMcp(nombre, usuario, args)
    : correr(HERRAMIENTA[!args?.confirmacionId && HERRAMIENTA[`previsualizar_${nombre}`] ? `previsualizar_${nombre}` : nombre], usuario, args);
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
  seccion("La empresa con UNA sola empresa: el administrador sin ubicación no pide nada");
  // ═════════════════════════════════════════════════════════════════════════
  // Antes de sembrar las empresas de la prueba, la base es la plantilla de
  // test:db (migraciones + seed): una sola empresa, "Grupo Base". Es el caso
  // de producción: la cuenta principal, administrador y sin ubicación.
  const rolPrincipal = await c.rol.create({ data: { nombre: `${marca}-principal`, permisos: ["*"] } });
  const uPrincipal = await c.usuario.create({ data: { nombre: `${marca}-principal`, email: `${marca}-principal@ci.local`, passwordHash: "x", rolId: rolPrincipal.id, localId: null, activo: true } });
  const empresasConUbicacion = async () => [...new Set([...(await c.grupoLocal.findMany({ select: { grupoId: true } })), ...(await c.grupoDeposito.findMany({ select: { grupoId: true } }))].map((f) => f.grupoId))];
  // La plantilla de test:db trae la del seed; la de las contrapruebas, solo
  // las migraciones y ninguna: entonces se arma una, con su local.
  if ((await empresasConUbicacion()).length === 0) {
    const g = await c.grupo.create({ data: { nombre: `${marca}-unica` } });
    const l = await c.local.create({ data: { nombre: `${marca}-local-unico`, tipo: "local" } });
    await c.grupoLocal.create({ data: { grupoId: g.id, localId: l.id } });
  }
  const empresasAlEmpezar = await empresasConUbicacion();
  const grupoBase = { id: empresasAlEmpezar[0] };
  {
    ok("la base arranca con una sola empresa con ubicaciones (la de test:db, o la que se armó)", empresasAlEmpezar.length === 1, json(empresasAlEmpezar));
    // tools/list: el esquema publicado de las tres tiene localId y no acepta otra cosa.
    const lista = await alMcp(uPrincipal, "tools/list");
    for (const nombre of DIAGNOSTICO) {
      const t = lista.cuerpo?.result?.tools?.find((x) => x.name === nombre);
      ok(`${nombre}: el esquema publicado tiene ${ARGUMENTO_EMPRESA}`, !!t?.inputSchema?.properties?.[ARGUMENTO_EMPRESA], json(t?.inputSchema?.properties && Object.keys(t.inputSchema.properties)));
      // Contraprueba del arnés: con el esquema de antes (sin localId), la
      // llamada de producción —`{ localId: 1 }`— se rechaza como se rechazó.
      const { [ARGUMENTO_EMPRESA]: _fuera, ...propiedadesDeAntes } = t?.inputSchema?.properties ?? {};
      ok(`${nombre}: con el esquema de antes, { localId: 1 } se rechaza como en producción`, /additionalProperties/.test(rechazoDelCliente({ ...t?.inputSchema, properties: propiedadesDeAntes }, { [ARGUMENTO_EMPRESA]: 1 }) ?? ""));
      const sinNada = await porElMcp(nombre, uPrincipal, {});
      ok(`${nombre}: administrador sin ubicación y sin localId, con una empresa → anda`, !sinNada.error && sinNada.datos?.ok === true, sinNada.texto);
      const conBasura = await porElMcp(nombre, uPrincipal, { grupoId: grupoBase.id });
      ok(`${nombre}: un argumento que el esquema no tiene lo rechaza la validación (la prueba pasa por ella)`, conBasura.error && conBasura.esquema, conBasura.texto);
    }
    const r = await porElMcp("ejecutar_chequeos_salud", uPrincipal, {});
    ok("…y corre los trece chequeos", r.datos?.chequeos?.length === D.chequeos.NOMBRES_DE_CHEQUEOS.length, r.texto.slice(0, 300));
    const suyas = await c.mcpLlamada.findMany({ where: { usuarioId: uPrincipal.id }, select: { grupoId: true, herramienta: true } });
    ok("sus llamadas quedan con esa empresa (antes quedaban sin ninguna y no las veía)", suyas.length > 0 && suyas.every((l) => l.grupoId === grupoBase.id), json(suyas));
  }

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
  // Los tokens del MCP de cada uno, ya emitidos: así las cuentas de filas de
  // "no escribió nada" no ven el token que se emite en la primera llamada.
  for (const u of [uDep, uLocal, uOtro, cajero, uPrincipal]) await tokenDe(u);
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
    ok("sin chequeo es el resumen", r.datos.modo === "resumen", r.datos.modo);
    for (const ch of r.datos.chequeos) {
      ok(`${ch.nombre}: 0 en la base limpia`, ch.totalRegistros === 0 && [D.chequeos.ESTADO_CHEQUEO.OK, D.chequeos.ESTADO_CHEQUEO.INFORMATIVO].includes(ch.estado), json({ estado: ch.estado, totalRegistros: ch.totalRegistros, error: ch.error }));
      ok(`${ch.nombre}: dice qué lo resuelve`, typeof ch.resuelve === "string" && ch.resuelve.length > 10);
      ok(`${ch.nombre}: el resumen dice cómo pedir el detalle`, ch.verDetalle === `pasá chequeo: ${ch.nombre} para ver el detalle` && !("registros" in ch), json(ch));
    }
    for (const nombre of D.chequeos.NOMBRES_DE_CHEQUEOS) {
      const uno = await herramienta("ejecutar_chequeos_salud", uDep, { chequeo: nombre });
      const d = uno.datos;
      ok(`${nombre}, solo: 0 en la base limpia`, !uno.error && d.modo === "detalle" && d.nombre === nombre && d.totalRegistros === 0 && d.totalPaginas === 0 && d.registros.length === 0, uno.texto.slice(0, 300));
    }
    const despues = await filasDeTodo({ salvo: ["McpLlamada"] });
    igual("los chequeos no escribieron nada (solo la llamada del MCP)", diferencias(antes, despues), []);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("La empresa con varias: localId la elige, un local ajeno se rechaza");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const NOMBRES_AJENOS = [grupoOtro.nombre, depOtro.nombre, String(grupoOtro.id)];
    const noDiceNadaDeLaOtra = (texto) => !NOMBRES_AJENOS.some((n) => texto.includes(n));
    for (const nombre of DIAGNOSTICO) {
      // Ahora hay tres empresas: el administrador sin ubicación tiene que elegir.
      const sin = await porElMcp(nombre, uPrincipal, {});
      ok(`${nombre}: varias empresas y sin localId → el error nombra ${ARGUMENTO_EMPRESA}`, sin.error && !sin.esquema && sin.texto.includes(ERROR_ELEGIR_EMPRESA) && sin.texto.includes(ARGUMENTO_EMPRESA), sin.texto);
      // Y lo que pide, el esquema lo acepta: con eso anda.
      const con = await porElMcp(nombre, uPrincipal, { [ARGUMENTO_EMPRESA]: localA.id });
      ok(`${nombre}: con el localId que pide el error → anda`, !con.error && con.datos?.ok === true, con.texto);
      // El administrador con ubicación: su local, sin pedir nada, como antes.
      const propio = await porElMcp(nombre, uDep, {});
      ok(`${nombre}: con ubicación y sin localId → la de su ubicación, como antes`, !propio.error && propio.datos?.ok === true, propio.texto);
      const propioLocal = await porElMcp(nombre, uDep, { [ARGUMENTO_EMPRESA]: localB.id });
      ok(`${nombre}: con un localId de su empresa → anda`, !propioLocal.error && propioLocal.datos?.ok === true, propioLocal.texto);
      // Un local de OTRA empresa: rechazado, y sin decir nada de ella.
      const ajeno = await porElMcp(nombre, uDep, { [ARGUMENTO_EMPRESA]: depOtro.id });
      ok(`${nombre}: con un localId de otra empresa → rechazado`, ajeno.error && !ajeno.esquema && ajeno.texto.includes(ERROR_EMPRESA_AJENA) && ajeno.datos === null, ajeno.texto);
      ok(`${nombre}: …sin decir nada de la otra empresa`, noDiceNadaDeLaOtra(ajeno.texto), ajeno.texto);
      const inexistente = await porElMcp(nombre, uDep, { [ARGUMENTO_EMPRESA]: 2_000_000_000 });
      igual(`${nombre}: …y con el mismo texto que un local que no existe`, inexistente.texto, ajeno.texto);
      // El que no es administrador sigue afuera, con localId o sin él.
      for (const args of [{}, { [ARGUMENTO_EMPRESA]: localA.id }]) {
        const fuera = await porElMcp(nombre, uLocal, args);
        ok(`${nombre}: un no administrador queda afuera ${json(args)}`, fuera.error && fuera.texto.includes(ERROR_SOLO_ADMIN), fuera.texto);
      }
    }
    // El local solo elige la empresa: los chequeos son de toda ella.
    const desdeA = await porElMcp("ejecutar_chequeos_salud", uPrincipal, { [ARGUMENTO_EMPRESA]: localA.id });
    const desdeDep = await porElMcp("ejecutar_chequeos_salud", uDep, {});
    igual("los chequeos con localId de un local dan lo mismo que con la ubicación del depósito (toda la empresa)", desdeA.datos?.chequeos?.map((x) => [x.nombre, x.totalRegistros]), desdeDep.datos?.chequeos?.map((x) => [x.nombre, x.totalRegistros]));
    // La llamada del administrador sin ubicación queda con la empresa que eligió.
    const ultima = await c.mcpLlamada.findFirst({ where: { usuarioId: uPrincipal.id, herramienta: "ejecutar_chequeos_salud" }, orderBy: { id: "desc" } });
    ok("la llamada con localId queda registrada con esa empresa", ultima?.grupoId === grupo.id, json(ultima));
    // Y la del que tiene que elegir, sin empresa: no la ve nadie por empresa.
    const sinElegir = await c.mcpLlamada.findFirst({ where: { usuarioId: uPrincipal.id, ok: false }, orderBy: { id: "desc" } });
    ok("la que no pudo elegir queda sin empresa", sinElegir && sinElegir.grupoId === null, json(sinElegir));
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
      const primero = await esperarEnFila(c, 1, unificacion);
      ok("la unificación espera la fila de stock", primero >= 1, String(primero));
      venta = vender(DUP, 1);
      const segundo = await esperarEnFila(c, 2, venta);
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
    const deLaConsola = clienteSeguido(c);
    D.errores.instalarCapturaDeConsola({ db: deLaConsola.cliente });
    await D.errores.conContextoDeDiagnostico({ origen: "PANTALLA", usuarioId: uLocal.id }, async () => {
      console.error("[prueba] lo atrapó una ruta:", new RangeError("fuera de rango en la cookie=zzz999"));
    });
    // La captura arma el contexto del pedido y recién después pide el cliente:
    // se espera a que lo pida y a que termine lo que le pidió.
    ok("la captura pidió el cliente para registrar", await deLaConsola.hastaQueLoPidan());
    await deLaConsola.quieto();
    const deConsola = await c.errorDelSistema.findFirst({ where: { tipo: "RangeError", usuarioId: uLocal.id } });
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
    // La limpieza sale sin que nadie la espere: se espera a que termine todo lo
    // que se le pidió al cliente.
    D.errores.reiniciarRegistro();
    const deLaLimpieza = clienteSeguido(c);
    await D.errores.registrarError(deLaLimpieza.db, new Error("dispara la limpieza"), { usuarioId: uDep.id });
    await deLaLimpieza.quieto();
    const quedan91 = await c.errorDelSistema.count({ where: { id: e91.id } });
    ok("el error de 91 días se borró solo", quedan91 === 0);
    ok("el de 89 días quedó", (await c.errorDelSistema.count({ where: { id: e89.id } })) === 1);
    D.llamadas.reiniciarLimpiezaDeLlamadas();
    const deLasLlamadas = clienteSeguido(c);
    await correr(anda, uDep, {}, deLasLlamadas.db);
    await deLasLlamadas.quieto();
    const quedan31 = await c.mcpLlamada.count({ where: { id: l31.id } });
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
    // vinculos_que_no_se_usan: el producto es exclusivo de un local que no es de
    // la empresa, así que ninguna de sus ubicaciones lo ve. Y al lado, uno
    // exclusivo del local B: lo recibe ese local, así que no es un caso.
    const localSuelto = await c.local.create({ data: { nombre: `${marca}-suelto`, tipo: "local" } });
    const vincular = (p, codigo) =>
      c.productoCodigoProveedor.create({ data: { grupoId: grupo.id, productoBaseId: p.id, proveedorId: proveedor.id, codigoInterno: `${marca}-${codigo}`, origenAlta: "VINCULACION_MANUAL", activo: true } });
    S.vinculoSinUso = await vincular(await producto("VINAGRE DE NADIE", { extra: { creadoEnLocalId: localSuelto.id } }), "V1");
    S.vinculoDelLocal = await vincular(await producto("VINAGRE DEL LOCAL B", { extra: { creadoEnLocalId: localB.id } }), "V2");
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
    S.compraAnulada = await c.pedidoProveedor.create({ data: { grupoId: grupo.id, depositoId: dep.id, creadoEnLocalId: dep.id, proveedorId: proveedor.id, estado: "ANULADO", fechaAnulado: viejo, creadoPorId: uDep.id } });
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
    S.nan = await c.auditoriaBitacora.create({ data: { accion: "comprobante.cargar", entidad: "Comprobante", entidadId: "NaN", grupoId: grupo.id, localId: dep.id, usuarioId: uDep.id } });
    // renglones_con_kilos_sin_papel (2026-12-15): el caso real son RENGLONES,
    // no fichas. Un pedido abierto con renglones de productos por kilo:
    //   · la barra (por pieza, con peso) pedida en 12,5 y sin papel: aparece;
    //   · un kg comprado por bulto de 6 en 14,13, con un papel que no imprime
    //     kilos: aparece;
    //   · la mozzarella como la 3749 (kg por bulto, sin peso ni factor) con el
    //     mismo papel: no —se recibe en kilos, y 14,13 no pueden ser bultos
    //     (2026-12-31)—;
    //   · la misma barra en 14,13 con un papel que imprime los kilos: no;
    //   · los chisitos (kg, comprados y enviados por bulto) en 3 bultos: no —la
    //     ficha no se mira, y 3 es entero—.
    const porKilo = (nombre, extra) =>
      producto(nombre, { stock: { [dep.id]: 0 }, extra: { unidad_medida: "kg", factor_pack: null, modoVentaDeposito: "PESO", modo_pedido: "UNIDAD", ...extra } });
    S.kiloBarra = await porKilo("BARRA POR PIEZA", { modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 4.4 });
    S.kiloBulto = await porKilo("QUESO POR BULTO", { modoCompraProveedor: "BULTO", pesoReferenciaKg: null, factor_pack: 6 });
    S.kiloSuelto = await porKilo("MOZZARELLA SIN PESO", { modoCompraProveedor: "BULTO", pesoReferenciaKg: null });
    S.kiloConPapel = await porKilo("CREMOSO CON PAPEL", { modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 4.5 });
    S.chisitos = await porKilo("CHISITOS 400 G", { modoCompraProveedor: "BULTO", modo_envio: "SOLO_BULTO", pesoReferenciaKg: 0.4 });
    S.pedidoKilos = await c.pedidoProveedor.create({ data: { grupoId: grupo.id, depositoId: dep.id, creadoEnLocalId: dep.id, proveedorId: proveedor.id, estado: "ENVIADO", creadoPorId: uDep.id } });
    const renglon = (p, cantidad) =>
      c.pedidoProveedorDetalle.create({ data: { pedidoId: S.pedidoKilos.id, productoLocalId: p.pl[dep.id], cantidad, unidad: "UNIDAD" } });
    S.renglonBarra = await renglon(S.kiloBarra, 12.5);
    S.renglonBulto = await renglon(S.kiloBulto, 14.13);
    S.renglonSuelto = await renglon(S.kiloSuelto, 14.13);
    S.renglonConPapel = await renglon(S.kiloConPapel, 14.13);
    S.renglonChisitos = await renglon(S.chisitos, 3);
    const papel = await c.comprobanteProveedor.create({ data: { grupoId: grupo.id, proveedorId: proveedor.id, pedidoId: S.pedidoKilos.id, localOperativoId: dep.id, estado: "CARGADO", totalLeido: null } });
    const linea = (orden, r, pesoKg) =>
      c.comprobanteLinea.create({
        data: { comprobanteId: papel.id, orden, textoCrudo: `renglón ${orden}`, cantidad: r.cantidad, netoUnitario: 8600, subtotalImpreso: 121518, pesoKg, productoLocalId: r.productoLocalId, pedidoDetalleId: r.id },
      });
    await linea(1, S.renglonBulto, null);
    await linea(2, S.renglonConPapel, 14.13);
    await linea(3, S.renglonSuelto, null);
  }
  const esperado = {
    stock_vs_libro: (ej) => ej.some((e) => e.stockLocalId === S.stockLibro.id),
    inactivos_con_stock: (ej) => ej.some((e) => e.productoId === X.id && e.ubicacionId === localA.id),
    stock_negativo: (ej) => ej.some((e) => e.productoId === S.negativo.id && e.cantidad === -3),
    codigo_repetido: (ej) => ej.some((e) => e.codigo === S.rep1.codigo_barra && json(e.productoIds) === json([S.rep1.id, S.rep2.id])),
    vinculos_a_inactivos: (ej) => ej.some((e) => e.tipo === "vínculo" && e.id === S.vinculo.id),
    vinculos_que_no_se_usan: (ej) => json(ej.map((e) => e.id)) === json([S.vinculoSinUso.id]),
    sin_precio_con_stock: (ej) => ej.some((e) => e.productoId === S.sinPrecio.id),
    costos_fuera_de_rango: (ej) => ej.some((e) => e.filaId === S.fila.id && e.variacionPct === 45),
    compras_anuladas_con_deuda: (ej) => ej.some((e) => e.cuentaId === S.cuenta.id),
    ventas_en_espera_viejas: (ej) => ej.some((e) => e.ventaEnEspera === S.esperaVieja.id),
    recepciones_preparadas_viejas: (ej) => ej.some((e) => e.comprobanteId === S.recepcion.id),
    pedidos_deposito_viejos: (ej) => ej.some((e) => e.pedido === S.pedidoDeposito.id && e.local === localB.nombre && e.deposito === dep.nombre),
    transferencias_sin_recibir: (ej) => ej.some((e) => e.transferencia === S.transferencia.id),
    bitacora_comprobante_nan: (ej) => ej.some((e) => e.bitacoraId === S.nan.id),
    // Los dos renglones con coma sin kilos en el papel, cada uno con lo suyo,
    // y ni los que tienen papel con kilos ni los chisitos. Ningún registro es
    // de una ficha.
    renglones_con_kilos_sin_papel: (ej) =>
      ej.some((e) => e.detalleId === S.renglonBarra.id && e.productoId === S.kiloBarra.id && e.cantidad === 12.5 && e.conPapel === false && /12\.5 × 4\.4/.test(e.loArregla)) &&
      ej.some((e) => e.detalleId === S.renglonBulto.id && e.conPapel === true && /bultos enteros/.test(e.loArregla)) &&
      !ej.some((e) => [S.renglonConPapel.id, S.renglonSuelto.id].includes(e.detalleId) || e.productoId === S.chisitos.id) &&
      ej.every((e) => e.detalleId != null && e.tipo === undefined),
  };
  {
    igual("hay un caso sembrado por cada chequeo de datos", Object.keys(esperado).sort(), [...NOMBRES_DE_DATOS].sort());
    const antes = await filasDeTodo({ salvo: ["McpLlamada"] });
    const r = await herramienta("ejecutar_chequeos_salud", uDep, {});
    requerir("los chequeos corren", !r.error && r.datos?.ok, r.texto);
    for (const ch of r.datos.chequeos.filter((x) => NOMBRES_DE_DATOS.includes(x.nombre))) {
      const informativo = ch.nombre === "transferencias_sin_recibir";
      ok(`${ch.nombre}: encuentra su caso (${ch.totalRegistros})`, ch.totalRegistros > 0, json({ estado: ch.estado, error: ch.error }));
      ok(`${ch.nombre}: estado ${informativo ? "INFORMATIVO" : "PROBLEMAS"}`, ch.estado === (informativo ? "INFORMATIVO" : "PROBLEMAS"), ch.estado);
    }
    const t = r.datos.chequeos.find((x) => x.nombre === "transferencias_sin_recibir");
    ok("las transferencias van agrupadas por local", t?.porLocal?.some((g) => g.ubicacionId === localB.id && g.transferencias === 1), json(t?.porLocal));
    const neg = r.datos.chequeos.find((x) => x.nombre === "stock_negativo");
    ok("el stock negativo va contado por ubicación", neg?.porUbicacion?.some((g) => g.ubicacionId === localB.id && g.productos >= 1), json(neg?.porUbicacion));
    const uno = await herramienta("ejecutar_chequeos_salud", uDep, { chequeo: "stock_negativo" });
    ok("uno solo, por nombre", !uno.error && uno.datos.modo === "detalle" && uno.datos.nombre === "stock_negativo", uno.texto);
    // Uno por uno, por la ruta del MCP, y elegido por el administrador sin
    // ubicación con un localId de la empresa: cada uno encuentra lo suyo.
    for (const nombre of NOMBRES_DE_DATOS) {
      const solo = await herramienta("ejecutar_chequeos_salud", uPrincipal, { chequeo: nombre, [ARGUMENTO_EMPRESA]: localB.id });
      const d = solo.datos;
      ok(`${nombre}, solo: encuentra su caso`, !solo.error && d.nombre === nombre && d.totalRegistros > 0 && esperado[nombre](d.registros ?? []), solo.texto.slice(0, 300));
    }
    // Y desde la otra empresa, el mismo chequeo con un local de ésta: rechazado.
    const cruzado = await herramienta("ejecutar_chequeos_salud", uOtro, { chequeo: "stock_negativo", [ARGUMENTO_EMPRESA]: localB.id });
    ok("el administrador de la otra empresa no corre los chequeos de ésta con un local de ella", cruzado.error && cruzado.texto.includes(ERROR_EMPRESA_AJENA) && !cruzado.texto.includes(marca), cruzado.texto);
    const despues = await filasDeTodo({ salvo: ["McpLlamada"] });
    igual("ningún chequeo escribió nada", diferencias(antes, despues), []);
  }

  const chequeo = (usuario, args) => porElMcp("ejecutar_chequeos_salud", usuario, args);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("Costos fuera de rango: vigente o histórico, según el costo de hoy");
  // ═════════════════════════════════════════════════════════════════════════
  // Una lista en el local A que escribió +45 % sobre un rango de 0 a 10 en
  // cuatro productos. Después, uno se corrigió a +5 % (dentro del rango), otro
  // cambió a +30 % (sigue afuera) y otro quedó igual. El cuarto lo eligió una
  // persona sabiendo: va aparte. La fila sembrada arriba (S.fila) quedó en el
  // costo de antes de la lista: histórica.
  {
    const imp2 = await c.importacionListaProveedor.create({
      data: { grupoId: grupo.id, proveedorId: proveedor.id, usuarioId: uDep.id, localOperativoId: localA.id, archivoNombre: "lista2.xlsx", archivoTamano: 1, archivoHash: `${marca}-2`, parser: "ci", parserVersion: "1", recargoPct: 0, umbralVariacionPct: 10 },
    });
    let nFila = 10;
    const filaAplicada = (prod, extra = {}) =>
      c.importacionListaFila.create({
        data: {
          importacionId: imp2.id, filaExcel: (nFila += 1), hojaNombre: "Hoja1", codigoCrudo: `Z${nFila}`, codigoNormalizado: `Z${nFila}`, descripcionProveedor: prod.nombre, unidadProveedor: "UN", precioConIva: 1450, recargoPct: 0,
          estado: "LISTO_PARA_ACTUALIZAR", productoBaseId: prod.id, aplicada: true, aplicadaEn: viejo, diferenciaPct: 45, aumentoEsperadoMinPct: 0, aumentoEsperadoMaxPct: 10, costoAnterior: 1000, costoAplicado: 1450, ...extra,
        },
      });
    S.corregido = await producto("CAFÉ CORREGIDO");
    S.cambiado = await producto("CAFÉ CAMBIADO");
    S.igual = await producto("CAFÉ IGUAL");
    S.elegido = await producto("CAFÉ ELEGIDO");
    // Lo que escribió la lista.
    for (const p of [S.corregido, S.cambiado, S.igual, S.elegido]) await c.productoBase.update({ where: { id: p.id }, data: { precio_costo: 1450 } });
    S.filaCorregida = await filaAplicada(S.corregido);
    S.filaCambiada = await filaAplicada(S.cambiado);
    S.filaIgual = await filaAplicada(S.igual);
    S.filaElegida = await filaAplicada(S.elegido, { fueraDeRangoAceptadaEn: viejo });
    // Y lo que pasó después.
    const corregidoEn = new Date();
    await c.productoBase.update({ where: { id: S.corregido.id }, data: { precio_costo: 1050 } });
    await c.productoBase.update({ where: { id: S.cambiado.id }, data: { precio_costo: 1300 } });

    const antes = await filasDeTodo({ salvo: ["McpLlamada"] });
    const r = await chequeo(uDep, { chequeo: "costos_fuera_de_rango", tamanioPagina: 200 });
    requerir("el detalle de costos corre", !r.error && r.datos?.modo === "detalle", r.texto);
    const por = new Map(r.datos.registros.map((x) => [x.filaId, x]));
    const cor = por.get(S.filaCorregida.id);
    const cam = por.get(S.filaCambiada.id);
    const igu = por.get(S.filaIgual.id);
    ok("el corregido después queda histórico", cor?.estado === "histórico" && cor.costoActual === 1050, json(cor));
    ok("…con la fecha de su última actualización", !!cor?.costoActualDesde && new Date(cor.costoActualDesde).getTime() >= corregidoEn.getTime() - 1000, json(cor));
    ok("el que cambió pero sigue fuera del rango queda vigente", cam?.estado === "vigente" && cam.costoActual === 1300, json(cam));
    ok("el que no cambió queda vigente", igu?.estado === "vigente" && igu.costoActual === 1450, json(igu));
    ok("el que volvió al costo de antes de la lista queda histórico", por.get(S.fila.id)?.estado === "histórico", json(por.get(S.fila.id)));
    ok("cada registro trae producto, ubicación, proveedor, costo escrito y su fecha, y el costo de hoy", igu && igu.productoId === S.igual.id && igu.ubicacionId === localA.id && igu.ubicacion === localA.nombre && igu.proveedorId === proveedor.id && igu.proveedor === proveedor.nombre && igu.costoAplicado === 1450 && igu.aplicadaEn === viejo.toISOString() && igu.costoActualDesde, json(igu));
    ok("el elegido a mano no está entre los registros", !por.has(S.filaElegida.id), json([...por.keys()]));
    igual("los totales separan vigentes e históricos, y cuentan aparte el elegido a mano", { total: r.datos.totalRegistros, vigentes: r.datos.vigentes, historicos: r.datos.historicos, elegidasAMano: r.datos.elegidasAMano, productosUnicos: r.datos.productosUnicos }, { total: 4, vigentes: 2, historicos: 2, elegidasAMano: 1, productosUnicos: 4 });
    const vig = await chequeo(uDep, { chequeo: "costos_fuera_de_rango", estado: "vigente" });
    igual("filtrado por estado vigente: el que cambió y el que no", vig.datos?.registros?.map((x) => x.filaId).sort(), [S.filaCambiada.id, S.filaIgual.id].sort());
    const his = await chequeo(uDep, { chequeo: "costos_fuera_de_rango", estado: "histórico" });
    igual("filtrado por estado histórico: el corregido y el que volvió", his.datos?.registros?.map((x) => x.filaId).sort(), [S.filaCorregida.id, S.fila.id].sort());
    const res = (await chequeo(uDep, {})).datos?.chequeos?.find((x) => x.nombre === "costos_fuera_de_rango");
    igual("el resumen separa vigentes e históricos", { total: res?.totalRegistros, vigentes: res?.vigentes, historicos: res?.historicos, elegidasAMano: res?.elegidasAMano }, { total: 4, vigentes: 2, historicos: 2, elegidasAMano: 1 });

    // La auditoría del despliegue, de verdad y en un proceso aparte: el mismo
    // número. Antes titulaba con los elegidos a mano adentro (254 contra 162).
    // El alias-loader marca `__ERPAZUL_ALIAS_LOADER__` para no registrarse dos
    // veces en el MISMO proceso; heredada, el hijo no lo registraría y "@/…"
    // no resolvería.
    const salida = execFileSync(process.execPath, ["--import", "./scripts/alias-loader.mjs", "scripts/auditoria/costos-aplicados-fuera-de-rango.mjs", "--json", "--grupo", String(grupo.id)], { cwd: process.cwd(), env: { ...process.env, __ERPAZUL_ALIAS_LOADER__: "" }, encoding: "utf8" });
    const auditoria = JSON.parse(salida.slice(salida.indexOf("{")));
    igual("la auditoría del despliegue da el mismo número que el chequeo", { sinElegir: auditoria.resumen?.sinElegir, vigentes: auditoria.resumen?.vigentes, historicos: auditoria.resumen?.historicos, elegidos: auditoria.resumen?.elegidosAMano, productos: auditoria.resumen?.productos }, { sinElegir: 4, vigentes: 2, historicos: 2, elegidos: 1, productos: 4 });
    igual("…y lo dice por empresa", auditoria.porEmpresa?.map((e) => [e.grupoId, e.sinElegir]), [[grupo.id, 4]]);
    igual("…sin escribir nada", diferencias(antes, await filasDeTodo({ salvo: ["McpLlamada"] })), []);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("Chequeos: cada filtro, en cada chequeo que lo admite");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const antes = await filasDeTodo({ salvo: ["McpLlamada"] });
    const productosDe = (x) => (Array.isArray(x.productoIds) ? x.productoIds : x.productoId != null ? [x.productoId] : []);
    const manana = fechaArgentinaISO(new Date(Date.now() + DIA_MS));
    const ubicacionesDeLaEmpresa = [dep.id, localA.id, localB.id];
    // Los filtros de los chequeos de anomalías, con sus casos, en mcpAnomaliasOperativas.mjs.
    for (const ch of CHEQUEOS_DE_DATOS) {
      const todo = await chequeo(uDep, { chequeo: ch.nombre, tamanioPagina: 200 });
      requerir(`${ch.nombre}: el detalle corre`, !todo.error && todo.datos?.modo === "detalle", todo.texto);
      const regs = todo.datos.registros;
      const admitidos = D.chequeos.FILTROS_POR_CHEQUEO[ch.nombre];
      igual(`${ch.nombre}: dice qué filtros admite`, todo.datos.filtros, admitidos);
      const probar = async (filtro, valor, cumple, etiqueta) => {
        const r = await chequeo(uDep, { chequeo: ch.nombre, tamanioPagina: 200, [filtro]: valor });
        const esperados = regs.filter(cumple);
        ok(`${ch.nombre}: ${filtro} ${etiqueta} (${esperados.length} de ${regs.length})`, !r.error && r.datos.totalRegistros === esperados.length && json(r.datos.registros) === json(esperados) && json(r.datos.filtrosAplicados) === json({ [filtro]: valor }), r.error ? r.texto : json({ total: r.datos.totalRegistros, esperados: esperados.length }));
        return esperados.length;
      };
      const fecha = (x) => x[ch.campoFecha] ?? null;
      for (const f of admitidos) {
        let conCaso = 0;
        if (f === "productoId") {
          const v = regs.map(productosDe).find((ps) => ps.length)?.[0];
          if (v) conCaso = await probar(f, v, (x) => productosDe(x).includes(v), "con uno que está");
          await probar(f, 2_000_000_000, () => false, "con uno que no está → 0");
        } else if (f === "ubicacionId") {
          const v = regs.find((x) => x.ubicacionId != null)?.ubicacionId;
          if (v) conCaso = await probar(f, v, (x) => x.ubicacionId === v, "con una que está");
          const sinNada = ubicacionesDeLaEmpresa.find((u) => !regs.some((x) => x.ubicacionId === u));
          if (sinNada) await probar(f, sinNada, () => false, "con una de la empresa sin casos → 0");
        } else if (f === "proveedorId") {
          const v = regs.find((x) => x.proveedorId != null)?.proveedorId;
          if (v) conCaso = await probar(f, v, (x) => x.proveedorId === v, "con uno que está");
          await probar(f, 2_000_000_000, () => false, "con uno que no está → 0");
        } else if (f === "desde" || f === "hasta") {
          const conFecha = regs.find((x) => fecha(x));
          if (conFecha) {
            const dia = fechaArgentinaISO(new Date(fecha(conFecha)));
            conCaso = await probar(f, dia, (x) => fecha(x) && (f === "desde" ? fechaArgentinaISO(new Date(fecha(x))) >= dia : fechaArgentinaISO(new Date(fecha(x))) <= dia), `con el día de un caso (${dia})`);
          }
          await probar(f, f === "desde" ? manana : "2000-01-01", () => false, f === "desde" ? "desde mañana → 0" : "hasta el 2000 → 0");
        } else if (f === "estado") {
          for (const v of D.chequeos.ESTADOS_DE_REGISTRO) conCaso += await probar(f, v, (x) => x.estado === v, `= ${v}`);
        }
        ok(`${ch.nombre}: ${f} se probó con al menos un caso que lo cumple`, conCaso > 0, "la siembra no tiene un caso para este filtro");
      }
      // Uno que no admite: rechazado, diciendo cuáles sí.
      const noAdmitido = D.chequeos.NOMBRES_DE_FILTROS.find((f) => !admitidos.includes(f));
      if (noAdmitido) {
        const valor = noAdmitido === "desde" || noAdmitido === "hasta" ? "2026-01-01" : noAdmitido === "estado" ? "vigente" : noAdmitido === "ubicacionId" ? localA.id : 1;
        const r = await chequeo(uDep, { chequeo: ch.nombre, [noAdmitido]: valor });
        ok(`${ch.nombre}: ${noAdmitido}, que no admite, se rechaza diciendo cuáles sí`, r.error && !r.esquema && r.datos === null && r.texto.includes(`no admite ${noAdmitido}`) && admitidos.every((a) => r.texto.includes(a)), r.texto);
      }
    }
    // Una ubicación de otra empresa: rechazada, sin datos y sin nombrarla.
    const ajena = await chequeo(uDep, { chequeo: "stock_negativo", ubicacionId: depOtro.id });
    ok("con una ubicacionId de otra empresa → rechazado", ajena.error && !ajena.esquema && ajena.datos === null && ajena.texto.includes("no es de esta empresa"), ajena.texto);
    ok("…sin decir nada de la otra empresa", ![grupoOtro.nombre, depOtro.nombre].some((n) => ajena.texto.includes(n)), ajena.texto);
    const ajenaCostos = await chequeo(uDep, { chequeo: "costos_fuera_de_rango", ubicacionId: depOtro.id });
    ok("…también en costos_fuera_de_rango", ajenaCostos.error && ajenaCostos.datos === null && ajenaCostos.texto.includes("no es de esta empresa"), ajenaCostos.texto);
    // Filtros y página sin chequeo: son del detalle.
    for (const args of [{ productoId: P.id }, { pagina: 2 }, { tamanioPagina: 10 }]) {
      const r = await chequeo(uDep, args);
      ok(`sin chequeo, ${json(args)} se rechaza: es del detalle`, r.error && r.datos === null && r.texto.includes("chequeo"), r.texto);
    }
    // El que no es administrador sigue afuera, pida lo que pida.
    const fuera = await chequeo(uLocal, { chequeo: "stock_negativo", pagina: 1, tamanioPagina: 10, ubicacionId: localA.id });
    ok("un no administrador queda afuera también pidiendo el detalle", fuera.error && fuera.texto.includes(ERROR_SOLO_ADMIN), fuera.texto);
    igual("los filtros no escribieron nada", diferencias(antes, await filasDeTodo({ salvo: ["McpLlamada"] })), []);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("Chequeos: el resumen de los trece es la suma de sus detalles");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const resumen = await chequeo(uDep, {});
    requerir("el resumen corre", !resumen.error && resumen.datos?.modo === "resumen", resumen.texto);
    for (const ch of resumen.datos.chequeos) {
      // De a 2, para que haya varias páginas.
      const registros = [];
      let pagina = 1;
      let paginas = 1;
      while (pagina <= paginas) {
        const d = await chequeo(uDep, { chequeo: ch.nombre, pagina, tamanioPagina: 2 });
        if (d.error) break;
        registros.push(...d.datos.registros);
        paginas = d.datos.totalPaginas;
        pagina += 1;
      }
      const definicion = D.chequeos.CHEQUEOS.find((x) => x.nombre === ch.nombre);
      const unicos = definicion.conProductos ? new Set(registros.flatMap((x) => (Array.isArray(x.productoIds) ? x.productoIds : x.productoId != null ? [x.productoId] : []))).size : null;
      const deLosDetalles = { total: registros.length, productosUnicos: unicos, ...(definicion.conEstado ? { vigentes: registros.filter((x) => x.estado === "vigente").length, historicos: registros.filter((x) => x.estado === "histórico").length } : {}) };
      const delResumen = { total: ch.totalRegistros, productosUnicos: ch.productosUnicos, ...(definicion.conEstado ? { vigentes: ch.vigentes, historicos: ch.historicos } : {}) };
      igual(`${ch.nombre}: el resumen coincide con la suma de su detalle`, delResumen, deLosDetalles);
    }
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("Chequeos: 237 registros, recorridos de a 1, 50 y 200, sin repetir ni saltear");
  // ═════════════════════════════════════════════════════════════════════════
  // Una empresa aparte, para que el número sea exacto: 120 productos con stock
  // negativo, 117 en los dos locales y 3 en uno solo. 237 registros de
  // stock_negativo, 120 productos únicos. Todos en -1, así que el orden lo
  // decide el desempate por id.
  {
    const grupoPag = await c.grupo.create({ data: { nombre: `${marca}-paginas` } });
    const pag1 = await c.local.create({ data: { nombre: `${marca}-pag-1`, tipo: "local" } });
    const pag2 = await c.local.create({ data: { nombre: `${marca}-pag-2`, tipo: "local" } });
    for (const l of [pag1, pag2]) await c.grupoLocal.create({ data: { grupoId: grupoPag.id, localId: l.id } });
    const uPag = await usuario("paginas", rolAdmin.id, pag1.id);
    await tokenDe(uPag);
    const sembrados = [];
    const bases = [];
    for (let i = 0; i < 120; i += 1) {
      const b = await c.productoBase.create({ data: { grupoId: grupoPag.id, creadoEnLocalId: pag1.id, nombre: `PAGINA ${i} ${marca}`, codigo_barra: barra(), unidad_medida: "unidad", precio_costo: 100, precio_venta: 150, activo: true } });
      bases.push(b);
      for (const l of i < 117 ? [pag1, pag2] : [pag1]) {
        const pl = await c.productoLocal.create({ data: { localId: l.id, baseId: b.id, activo: true, precio_venta: 150 } });
        sembrados.push((await c.stockLocal.create({ data: { localId: l.id, productoId: pl.id, cantidad: -1 } })).id);
      }
    }
    requerir("sembrados 237 registros", sembrados.length === 237, String(sembrados.length));
    const antes = await filasDeTodo({ salvo: ["McpLlamada"] });
    const recorrer = async (tamanioPagina) => {
      const vistos = [];
      const malas = [];
      let pagina = 1;
      let paginas = 1;
      while (pagina <= paginas) {
        const r = await chequeo(uPag, { chequeo: "stock_negativo", pagina, tamanioPagina });
        if (r.error) {
          malas.push(r.texto);
          break;
        }
        const d = r.datos;
        const largoEsperado = pagina < Math.ceil(237 / tamanioPagina) ? tamanioPagina : 237 - (pagina - 1) * tamanioPagina;
        if (d.totalRegistros !== 237 || d.totalPaginas !== Math.ceil(237 / tamanioPagina) || d.productosUnicos !== 120 || d.pagina !== pagina || d.tamanioPagina !== tamanioPagina || d.registros.length !== largoEsperado) {
          malas.push(json({ pagina, totalRegistros: d.totalRegistros, totalPaginas: d.totalPaginas, productosUnicos: d.productosUnicos, largo: d.registros.length }));
        }
        vistos.push(...d.registros.map((x) => x.stockLocalId));
        paginas = d.totalPaginas;
        pagina += 1;
      }
      return { vistos, malas };
    };
    for (const tam of [1, 50, 200]) {
      const { vistos, malas } = await recorrer(tam);
      ok(`de a ${tam}: cada página trae sus totales (237 registros, 120 productos) y su largo`, malas.length === 0, malas.slice(0, 3).join(" | "));
      ok(`recorrer las páginas de a ${tam} da 237 sin repetir ni saltear`, vistos.length === 237 && new Set(vistos).size === 237 && json([...vistos].sort((a, b) => a - b)) === json([...sembrados].sort((a, b) => a - b)), json({ vistos: vistos.length, distintos: new Set(vistos).size }));
    }
    const porDefecto = await chequeo(uPag, { chequeo: "stock_negativo" });
    ok("sin tamanioPagina, de a 50 y la página 1", !porDefecto.error && porDefecto.datos.tamanioPagina === 50 && porDefecto.datos.pagina === 1 && porDefecto.datos.registros.length === 50, porDefecto.texto.slice(0, 200));
    const r201 = await chequeo(uPag, { chequeo: "stock_negativo", tamanioPagina: 201 });
    ok("tamanioPagina 201 se rechaza", r201.error && r201.esquema && r201.datos === null, r201.texto);
    const r0 = await chequeo(uPag, { chequeo: "stock_negativo", pagina: 0 });
    ok("pagina 0 se rechaza", r0.error && r0.datos === null, r0.texto);
    const fuera = await chequeo(uPag, { chequeo: "stock_negativo", pagina: 99, tamanioPagina: 50 });
    ok("una página fuera de rango vuelve vacía, con los totales y sin error", !fuera.error && fuera.datos.registros.length === 0 && fuera.datos.totalRegistros === 237 && fuera.datos.totalPaginas === 5 && fuera.datos.productosUnicos === 120 && fuera.datos.pagina === 99, fuera.texto.slice(0, 300));
    const enUno = await chequeo(uPag, { chequeo: "stock_negativo", ubicacionId: pag2.id, tamanioPagina: 200 });
    igual("filtrado por un local: 117 registros de 117 productos", { total: enUno.datos?.totalRegistros, unicos: enUno.datos?.productosUnicos, paginas: enUno.datos?.totalPaginas }, { total: 117, unicos: 117, paginas: 1 });
    const unProducto = await chequeo(uPag, { chequeo: "stock_negativo", productoId: bases[0].id });
    igual("filtrado por un producto: sus 2 registros, 1 producto único", { total: unProducto.datos?.totalRegistros, unicos: unProducto.datos?.productosUnicos }, { total: 2, unicos: 1 });
    const resumen = await chequeo(uPag, {});
    const neg = resumen.datos?.chequeos?.find((x) => x.nombre === "stock_negativo");
    igual("el resumen dice 237 registros y 120 productos únicos", { total: neg?.totalRegistros, unicos: neg?.productosUnicos, ver: neg?.verDetalle }, { total: 237, unicos: 120, ver: "pasá chequeo: stock_negativo para ver el detalle" });
    igual("recorrer las páginas no escribió nada", diferencias(antes, await filasDeTodo({ salvo: ["McpLlamada"] })), []);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("Nadie escribe: cada chequeo y las otras dos, adentro de una transacción de solo lectura");
  // ═════════════════════════════════════════════════════════════════════════
  // Afuera de `ejecutarChequeos` —que ya pone su transacción de solo lectura—:
  // acá la pone la prueba, así que si un chequeo o una herramienta escribiera,
  // Postgres lo frenaría aunque alguien sacara esa línea del motor.
  {
    const enSoloLectura = (fn) =>
      c.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
        return fn(tx);
      }, { timeout: 60_000 });
    const contra = await enSoloLectura((tx) => tx.$executeRaw`INSERT INTO "ErrorDelSistema" ("origen", "mensaje", "huella") VALUES ('X', ${marca}, 'ro')`).then(() => null, (e) => e);
    ok("contraprueba: en esta transacción, escribir falla", /read-only/i.test(contra?.message ?? ""), contra?.message ?? "escribió");
    const localIds = await D.chequeos.localesDeLaEmpresa(c, grupo.id);
    for (const ch of D.chequeos.CHEQUEOS) {
      const r = await enSoloLectura((tx) => ch.correr(tx, { ahora: new Date(), grupoId: grupo.id, localIds })).then((x) => ({ x }), (e) => ({ e }));
      // Los de anomalías corren en solo lectura igual; su caso está en mcpAnomaliasOperativas.mjs.
      const conCaso = NOMBRES_DE_DATOS.includes(ch.nombre);
      ok(`${ch.nombre}: corre entero en solo lectura${conCaso ? " y encuentra su caso" : ""}`, !r.e && Array.isArray(r.x?.registros) && (!conCaso || r.x.registros.length > 0), r.e?.message ?? json(r.x?.registros?.length));
    }
    const u = await leerUsuario(c, uDep.id);
    const principal = await leerUsuario(c, uPrincipal.id);
    for (const nombre of ["consultar_errores_sistema", "consultar_llamadas_mcp"]) {
      const h = HERRAMIENTA[nombre];
      const r = await enSoloLectura((tx) => h.ejecutar({}, null, { usuario: u, db: tx, clienteId: CONEXION })).then((x) => ({ x }), (e) => ({ e }));
      ok(`${nombre}: corre entera en solo lectura (la empresa incluida)`, !r.e && r.x?.status === 200 && r.x.datos?.ok === true, r.e?.message ?? json(r.x));
      const p = await enSoloLectura((tx) => h.ejecutar({ [ARGUMENTO_EMPRESA]: localA.id }, null, { usuario: principal, db: tx, clienteId: CONEXION })).then((x) => ({ x }), (e) => ({ e }));
      ok(`${nombre}: …y eligiendo la empresa con localId`, !p.e && p.x?.status === 200, p.e?.message ?? json(p.x));
    }
    const hc = HERRAMIENTA.ejecutar_chequeos_salud;
    // Ésta abre una transacción por chequeo, así que no corre adentro de otra:
    // se prueba lo suyo —el acceso y la empresa— en solo lectura, y los
    // chequeos uno por uno arriba.
    const acc = await enSoloLectura((tx) => accesoAlDiagnostico({ usuario: principal, db: tx }, { [ARGUMENTO_EMPRESA]: localA.id })).then((x) => ({ x }), (e) => ({ e }));
    ok("ejecutar_chequeos_salud: elegir la empresa no escribe", !acc.e && acc.x?.grupoId === grupo.id, acc.e?.message ?? json(acc.x));
    // Y la herramienta entera, con su transacción de solo lectura por chequeo:
    // ninguna fila cambió salvo la de la llamada.
    const antes = await filasDeTodo({ salvo: ["McpLlamada"] });
    const todo = await hc.ejecutar({ [ARGUMENTO_EMPRESA]: localA.id }, null, { usuario: principal, db: c });
    ok("ejecutar_chequeos_salud entera: corre", todo.status === 200 && todo.datos?.chequeos?.length === D.chequeos.NOMBRES_DE_CHEQUEOS.length, json(todo.datos?.error));
    igual("…y no cambió ninguna fila", diferencias(antes, await filasDeTodo({ salvo: ["McpLlamada"] })), []);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("Chequeos: el tope corta uno sin tirar a los demás, y nadie escribe");
  // ═════════════════════════════════════════════════════════════════════════
  {
    let durmioEntero = false;
    const lento = { nombre: "lento", descripcion: "x", resuelve: "x", correr: async (tx) => { await tx.$queryRaw`SELECT 1 AS "n" FROM pg_sleep(3)`; durmioEntero = true; return { registros: [] }; } };
    const escribe = { nombre: "escribe", descripcion: "x", resuelve: "x", correr: async (tx) => { await tx.$executeRaw`INSERT INTO "ErrorDelSistema" ("origen", "mensaje", "huella") VALUES ('X', ${marca}, 'x')`; return { registros: [] }; } };
    const despues = D.chequeos.CHEQUEOS.find((x) => x.nombre === "stock_negativo");
    const r = await D.chequeos.ejecutarChequeos(c, { grupoId: grupo.id, chequeos: [lento, escribe, despues], topes: { lento: 300 } });
    const [a, b, s] = r.chequeos;
    // Sin cronómetro: antes se miraba que la corrida tardara menos de 2,8 s.
    // Ahora el chequeo lento anota si su pg_sleep de 3 s terminó entero. Si el
    // tope lo corta en la base, la consulta tira y nunca termina; si no hay
    // tope, o la app corta de su lado y deja la consulta andando, el sueño
    // termina (Prisma espera la consulta para deshacer la transacción).
    ok("el lento se cortó: CORTADO, y lo dice", a.estado === "CORTADO" && /tope de 300 ms/.test(a.error), json(a));
    ok("…sin esperar sus 3 segundos", durmioEntero === false, "el pg_sleep terminó entero: nadie lo cortó en la base");
    ok("el que intenta escribir falla por la transacción de solo lectura", b.estado === "FALLO" && /read-only/i.test(b.error), json(b));
    ok("…y no escribió", (await c.errorDelSistema.count({ where: { mensaje: marca } })) === 0);
    ok("el de después corrió igual", s.estado === "PROBLEMAS" && s.totalRegistros > 0, json(s));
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
    for (const ch of chequeos.datos.chequeos) ok(`${ch.nombre}: la otra empresa da 0`, ch.totalRegistros === 0, json(ch));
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
