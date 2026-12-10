// scripts/mcp/probarMcpContraBase.mjs
//
// LA PRUEBA DEL MCP CONTRA POSTGRES: OAuth, permisos, aislamiento, igualdad con
// la API del ERP y el interruptor.
//
// No es un candado de la suite —la suite es de funciones puras y no tiene base—:
// se corre a mano contra una base DESCARTABLE, nunca contra producción:
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al \
//     node --import ./scripts/alias-loader.mjs --test scripts/mcp/probarMcpContraBase.mjs
//
// El cliente sale de la fábrica en nivel ESCRITURA (host local y NODE_ENV que no
// sea production): siembra empresas, locales, roles, usuarios y productos de
// prueba. Lo que se ejerce son las RUTAS REALES —login, OAuth, MCP y las del
// ERP— llamadas como handlers, sin red.
//
// Lo que esta base no tiene, y por eso queda sin ejercer con datos: ventas,
// pedidos a proveedor y transferencias. Esas herramientas se comparan contra su
// ruta igual, pero sobre listas vacías.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const db = await crearClientePrisma({ nivel: ESCRITURA });

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";

process.env.MCP_HABILITADO = "1";
process.env.MCP_ESCRITURA = "1";
// La firma de la sesión. Si el operador no puso una, se usa una de esta corrida:
// la base es descartable y la clave no sale de este proceso.
process.env.AUTH_SECRET ||= randomBytes(32).toString("hex");

const ORIGEN = "https://operix.cloud";
const { NextRequest } = await import("next/server");
const bcrypt = (await import("bcrypt")).default;

const rutas = {
  login: await import("@/app/api/login/route.js"),
  mcp: await import("@/app/api/mcp/route.js"),
  registrar: await import("@/app/api/oauth/register/route.js"),
  autorizar: await import("@/app/api/oauth/authorize/route.js"),
  token: await import("@/app/api/oauth/token/route.js"),
  revocar: await import("@/app/api/oauth/revoke/route.js"),
  recurso: await import("@/app/.well-known/oauth-protected-resource/[[...ruta]]/route.js"),
  servidor: await import("@/app/.well-known/oauth-authorization-server/[[...ruta]]/route.js"),
  localesOpciones: await import("@/app/api/locales/opciones/route.js"),
  buscarProducto: await import("@/app/api/pos-ventas/buscar-producto/route.js"),
  productoObtener: await import("@/app/api/productos/obtener/route.js"),
  stockListar: await import("@/app/api/stock_locales/listar/route.js"),
  ventasGeneral: await import("@/app/api/reportes-ventas/general/route.js"),
  ventasListado: await import("@/app/api/reportes-ventas/listado/route.js"),
  comprasListar: await import("@/app/api/compras-proveedor/listar/route.js"),
  transferenciasListar: await import("@/app/api/transferencias/listar/route.js"),
  tablero: await import("@/app/api/finanzas/tablero/route.js"),
  bitacora: await import("@/app/api/auditoria/listar/route.js"),
  productoCrear: await import("@/app/api/productos/crear/route.js"),
  productoEditar: await import("@/app/api/productos/editar/[id]/route.js"),
};
const ficha = await import("@/lib/productos/formularioDeProducto.js");
const { crearCodigo, emitirTokens, buscarCliente } = await import("@/lib/mcp/oauthServidor.js");
const { acotar } = await import("@/lib/mcp/resultado.js");
const prismaApp = (await import("@/lib/prisma.js")).default;

after(async () => {
  await db.$disconnect();
  await prismaApp.$disconnect();
});

// ── SIEMBRA ────────────────────────────────────────────────────────────────

const SUFIJO = randomBytes(3).toString("hex");
const CLAVE = "clave-de-prueba";

async function sembrar() {
  const grupoA = await db.grupo.findUniqueOrThrow({ where: { nombre: "Grupo Base" } });
  // Las ubicaciones que sembraron las corridas anteriores, apagadas: el
  // selector va por nombre y el MCP recorre las primeras 30 (`MAX_UBICACIONES`).
  // Con 30 "Depósito Frío <sufijo>" acumulados, "Local 1" quedó en el puesto
  // 31 y las dos pruebas "sin local" dieron rojo sin que el ERP cambiara
  // (2026-12-04).
  for (const prefijo of [
    "Depósito Frío", "Local espera", "Local espera vacío", "Local de la venta interna", "Local control", "Depósito control",
    "Local gasto", "Local gasto otro", "Depósito gasto",
    "Local pago", "Local pago otro", "Depósito pago",
    "Local lista",
  ]) {
    await apagarLocalesDeCorridasViejas(prefijo);
  }
  const dep = await db.local.findFirstOrThrow({ where: { nombre: "Depósito Central" } });
  const a1 = await db.local.findFirstOrThrow({ where: { nombre: "Local 1" } });
  const a2 = await db.local.findFirstOrThrow({ where: { nombre: "Local 2" } });
  // El seed deja el depósito como local del grupo; el ERP lo busca en
  // GrupoDeposito. Se lo pone donde el ERP lo busca.
  await db.grupoLocal.deleteMany({ where: { localId: dep.id } });
  if (!(await db.grupoDeposito.findFirst({ where: { localId: dep.id } }))) {
    await db.grupoDeposito.create({ data: { grupoId: grupoA.id, localId: dep.id } });
  }

  const grupoB = await db.grupo.create({ data: { nombre: `Empresa B ${SUFIJO}` } });
  const b1 = await db.local.create({ data: { nombre: `Local B ${SUFIJO}`, tipo: "local", activo: true } });
  await db.grupoLocal.create({ data: { grupoId: grupoB.id, localId: b1.id } });

  const rolConsulta = await db.rol.create({
    data: {
      nombre: `MCP consulta ${SUFIJO}`,
      permisos: ["productos.ver", "stock.ver", "reportes.ver", "compras.ver", "transferencias.ver", "finanzas.ver", "pos.usar"],
    },
  });
  const rolSoloPos = await db.rol.create({ data: { nombre: `MCP solo POS ${SUFIJO}`, permisos: ["pos.usar"] } });
  const passwordHash = await bcrypt.hash(CLAVE, 4);
  const usuario = (nombre, rolId, localId) =>
    db.usuario.create({ data: { nombre, email: `${nombre}.${SUFIJO}@prueba.invalid`, passwordHash, rolId, localId, activo: true } });
  const uA1 = await usuario("encargado-a1", rolConsulta.id, a1.id);
  const uB1 = await usuario("encargado-b1", rolConsulta.id, b1.id);
  const uSoloPos = await usuario("cajero-a1", rolSoloPos.id, a1.id);
  const uDep = await usuario("encargado-deposito", rolConsulta.id, dep.id);
  const rolAdmin = await db.rol.findUniqueOrThrow({ where: { nombre: "Admin" } });
  const uAdmin = await usuario("admin", rolAdmin.id, null);
  // Sin NINGÚN permiso de escritura del MCP. Hasta el 2026-12-04 servía el
  // encargado, pero `pos.usar` es el permiso de `armar_carrito_pos`.
  const rolLectura = await db.rol.create({ data: { nombre: `MCP solo lectura ${SUFIJO}`, permisos: ["productos.ver", "stock.ver", "reportes.ver"] } });
  const uLecturaA1 = await usuario("lectura-a1", rolLectura.id, a1.id);

  const producto = async ({ grupoId, creadoEnLocalId, nombre, codigo, en }) => {
    const base = await db.productoBase.create({
      data: { grupoId, creadoEnLocalId, nombre, codigo_barra: codigo, precio_costo: 100, precio_venta: 150, unidad_medida: "unidad" },
    });
    for (const [localId, cantidad] of en) {
      const pl = await db.productoLocal.create({ data: { localId, baseId: base.id, precio_costo: 100, precio_venta: 150 } });
      await db.stockLocal.create({ data: { localId, productoId: pl.id, cantidad } });
    }
    return base;
  };
  const pDep = await producto({
    grupoId: grupoA.id, creadoEnLocalId: dep.id, nombre: `Yerba MCP ${SUFIJO}`, codigo: `779${SUFIJO}01`,
    en: [[dep.id, 40], [a1.id, 7], [a2.id, 3]],
  });
  const pA1 = await producto({
    grupoId: grupoA.id, creadoEnLocalId: a1.id, nombre: `Galletita MCP ${SUFIJO}`, codigo: `779${SUFIJO}02`,
    en: [[a1.id, 5]],
  });
  const pB = await producto({
    grupoId: grupoB.id, creadoEnLocalId: b1.id, nombre: `Fideo MCP ${SUFIJO}`, codigo: `779${SUFIJO}03`,
    en: [[b1.id, 9]],
  });
  // ── PARA LA ESCRITURA ──────────────────────────────────────────────────
  const rolEditor = await db.rol.create({
    data: {
      nombre: `MCP editor ${SUFIJO}`,
      permisos: ["productos.ver", "productos.crear", "productos.editar", "compras.ver", "compras.crear", "reportes.ver", "pos.usar"],
    },
  });
  const uEditorA1 = await usuario("editor-a1", rolEditor.id, a1.id);
  const uEditorDep = await usuario("editor-deposito", rolEditor.id, dep.id);
  const prov = await db.proveedor.create({ data: { nombre: `Proveedor MCP ${SUFIJO}`, creadoEnLocalId: dep.id } });
  // Productos del depósito, de este proveedor y con margen: los "gemelos" se
  // cambian uno por el MCP y otro como la pantalla, y se comparan.
  const delProveedor = async (nombre, codigo, extra = {}) => {
    const base = await db.productoBase.create({
      data: {
        grupoId: grupoA.id, creadoEnLocalId: dep.id, nombre, codigo_barra: codigo, precio_costo: 100, precio_venta: 150,
        margen: 50, redondeo_100: false, unidad_medida: "unidad", proveedor_id: prov.id, ...extra,
      },
    });
    for (const localId of [dep.id, a1.id, a2.id]) {
      const pl = await db.productoLocal.create({ data: { localId, baseId: base.id, precio_costo: 100, precio_venta: 150 } });
      await db.stockLocal.create({ data: { localId, productoId: pl.id, cantidad: 10 } });
    }
    return base;
  };
  const gemeloMcp = await delProveedor(`Gemelo chat ${SUFIJO}`, `780${SUFIJO}01`);
  const gemeloPantalla = await delProveedor(`Gemelo pantalla ${SUFIJO}`, `780${SUFIJO}02`);
  const masivo1 = await delProveedor(`Masivo uno ${SUFIJO}`, `780${SUFIJO}03`);
  const masivo2 = await delProveedor(`Masivo dos ${SUFIJO}`, `780${SUFIJO}04`);
  // Para el pedido: uno con código interno del proveedor y otro cuyo código de
  // barras termina en "4321", que NO tiene que machear por terminación.
  const conCodigo = await delProveedor(`Aceite chat ${SUFIJO}`, `781${SUFIJO}01`);
  await db.productoCodigoProveedor.create({
    data: { grupoId: grupoA.id, productoBaseId: conCodigo.id, proveedorId: prov.id, codigoInterno: `PRV${SUFIJO}`, descripcionProveedor: "ACEITE 900" },
  });
  // Con el sufijo entero: con dos caracteres había 256 códigos posibles y, con
  // las corridas que se juntan en erpazul_al, la siembra chocaba contra una
  // vieja (P2002 sobre codigo_barra, 2 de 12 corridas el 2026-12-04).
  const conBarras = await delProveedor(`Arroz chat ${SUFIJO}`, `779${SUFIJO}4321`);

  // ── PARA LAS VENTAS: dos operarios, una caja y tres ventas en a1 ─────────
  // Antes, las ventas que sembraron las corridas anteriores: todas caen el
  // mismo día en a1, y el MCP recorta cada lista a MAX_ELEMENTOS (50). Pasadas
  // 25 corridas, `porOperador` —ordenado por neto— dejaba afuera a Juan, que
  // vende menos que Ana, y las dos pruebas de ventas daban rojo sin que nada
  // del ERP hubiera cambiado (72 operarios del arnés el 2026-12-04). Se borran
  // solo las de operarios del arnés: nombre con sufijo de seis hex y pin "x".
  // Los pagos se van en cascada; operarios y turnos quedan, sin ventas no
  // aparecen en ningún resumen.
  const viejos = (await db.operadorLocal.findMany({ where: { localId: a1.id, pinHash: "x" }, select: { id: true, nombre: true } }))
    .filter((o) => /^(Juan|Ana) [0-9a-f]{6}$/.test(o.nombre))
    .map((o) => o.id);
  if (viejos.length) await db.venta.deleteMany({ where: { localId: a1.id, operadorId: { in: viejos } } });
  const op1 = await db.operadorLocal.create({ data: { nombre: `Juan ${SUFIJO}`, pinHash: "x", localId: a1.id } });
  const op2 = await db.operadorLocal.create({ data: { nombre: `Ana ${SUFIJO}`, pinHash: "x", localId: a1.id } });
  const turno = await db.turno.create({ data: { localId: a1.id, vendedorId: uA1.id, operadorId: op1.id, montoInicial: 0, apertura: new Date("2026-12-02T12:00:00Z") } });
  const numeroBase = 900000 + randomBytes(2).readUInt16BE(0) * 10;
  // Con la forma que deja el POS en una venta en efectivo: neto igual al total,
  // costo y ganancia calculados, y su pago. Sin eso el resumen suma ceros.
  const venta = (n, fechaUtc, operadorId, total) =>
    db.venta.create({
      data: {
        localId: a1.id, vendedorId: uA1.id, numero: numeroBase + n, subtotal: total, total, formaPago: "efectivo",
        fecha: new Date(fechaUtc), operadorId, turnoId: turno.id,
        netoRecibido: total, costoTotal: total * 0.6, gananciaBruta: total * 0.4, gananciaNeta: total * 0.4,
        pagos: { create: [{ medio: "EFECTIVO", monto: total, comision: 0, neto: total }] },
      },
    });
  // 10:00, 15:00 y 16:30 hora de Argentina (UTC-3).
  await venta(1, "2026-12-02T13:00:00Z", op1.id, 1000);
  await venta(2, "2026-12-02T18:00:00Z", op1.id, 2000);
  await venta(3, "2026-12-02T19:30:00Z", op2.id, 4000);

  return {
    dep, a1, a2, b1, uA1, uB1, uSoloPos, uDep, uAdmin, uLecturaA1, pDep, pA1, pB,
    uEditorA1, uEditorDep, prov, gemeloMcp, gemeloPantalla, masivo1, masivo2, conCodigo, conBarras, op1, op2, turno,
  };
}

const F = await sembrar();

// ── AYUDANTES ──────────────────────────────────────────────────────────────

// Cada pedido sale de una IP distinta, salvo que la prueba fije una: el límite
// de pedidos del OAuth es por IP, y esta prueba registra decenas de clientes.
const ipAlAzar = () => `10.${randomBytes(1)[0]}.${randomBytes(1)[0]}.${randomBytes(1)[0]}`;
const pedido = (ruta, { metodo = "GET", headers = {}, cuerpo, form } = {}) => {
  const h = { "x-forwarded-for": ipAlAzar(), ...headers };
  let body;
  if (form) {
    h["content-type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(form).toString();
  } else if (cuerpo !== undefined) {
    h["content-type"] = "application/json";
    body = JSON.stringify(cuerpo);
  }
  return new NextRequest(`${ORIGEN}${ruta}`, { method: metodo, headers: h, body });
};
const json = async (res) => {
  try {
    return await res.json();
  } catch {
    return null;
  }
};

/** Entra con email y contraseña por la ruta de login real; devuelve la cookie. */
async function entrar(usuario) {
  const res = await rutas.login.POST(pedido("/api/login", { metodo: "POST", cuerpo: { email: usuario.email, password: CLAVE } }));
  assert.equal(res.status, 200, `login de ${usuario.email}`);
  const valor = res.cookies.get("erpazul_sesion")?.value;
  assert.ok(valor, "el login devolvió la cookie de sesión");
  return `erpazul_sesion=${encodeURIComponent(valor)}`;
}

const pkce = () => {
  const verificador = randomBytes(32).toString("base64url");
  return { verificador, desafio: createHash("sha256").update(verificador).digest("base64url") };
};

const REDIRECT = "https://chatgpt.com/connector_platform_oauth_redirect";

async function registrarCliente(extra = {}) {
  const res = await rutas.registrar.POST(
    pedido("/api/oauth/register", {
      metodo: "POST",
      cuerpo: { client_name: "ChatGPT", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], ...extra },
    })
  );
  assert.equal(res.status, 201);
  return json(res);
}

/** Pide un código como lo haría la pantalla de consentimiento al tocar Autorizar. */
async function pedirCodigo(cookie, cliente, desafio, extra = {}) {
  const res = await rutas.autorizar.POST(
    pedido("/api/oauth/authorize", {
      metodo: "POST",
      headers: { cookie },
      cuerpo: {
        response_type: "code", client_id: cliente.client_id, redirect_uri: REDIRECT, code_challenge: desafio,
        code_challenge_method: "S256", state: "xyz", decision: "autorizar", ...extra,
      },
    })
  );
  const datos = await json(res);
  assert.equal(res.status, 200, JSON.stringify(datos));
  const u = new URL(datos.redirigir);
  assert.equal(u.searchParams.get("state"), "xyz");
  return u.searchParams.get("code");
}

const canjear = (cliente, form) =>
  rutas.token.POST(pedido("/api/oauth/token", { metodo: "POST", form: { client_id: cliente.client_id, ...form } }));

/** El circuito completo para un usuario: login, autorización y canje. */
async function conectar(usuario, { escritura = false } = {}) {
  const cliente = await registrarCliente();
  const cookie = await entrar(usuario);
  const { verificador, desafio } = pkce();
  // Desde c72f974 el alcance lo elige el usuario en la pantalla de
  // consentimiento ("Consultar y editar"), no el `scope` que pide el chat.
  const code = await pedirCodigo(cookie, cliente, desafio, escritura ? { alcance: "editar" } : {});
  const res = await canjear(cliente, { grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: verificador });
  assert.equal(res.status, 200);
  return { cliente, cookie, tokens: await json(res) };
}

async function mcp(token, method, params = {}) {
  const res = await rutas.mcp.POST(
    pedido("/api/mcp", {
      metodo: "POST",
      headers: { authorization: `Bearer ${token}`, accept: "application/json, text/event-stream" },
      cuerpo: { jsonrpc: "2.0", id: 1, method, params },
    })
  );
  return { status: res.status, cuerpo: await json(res), res };
}
async function herramienta(token, name, args = {}) {
  const r = await mcp(token, "tools/call", { name, arguments: args });
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
  return r.cuerpo.result;
}
/**
 * Una de dos pasos, como la llama un cliente desde el 2026-12-07
 * (`lib/mcp/dosPasos.js`): sin confirmacionId, su previsualizar_<nombre>; con
 * él, la que aplica.
 */
const dosPasos = (token, nombre, args = {}) => herramienta(token, args.confirmacionId ? nombre : `previsualizar_${nombre}`, args);
const datosDe = (resultado) => {
  assert.ok(!resultado.isError, `la herramienta devolvió error: ${resultado.content?.[0]?.text}`);
  return JSON.parse(resultado.content[0].text);
};
/** La misma ruta, llamada como la pantalla: con la cookie del login real. */
async function directo(handler, ruta, cookie, contextoLocalId = null) {
  const cookies = [cookie];
  if (contextoLocalId) {
    const l = await db.local.findUnique({ where: { id: contextoLocalId } });
    cookies.push(`erpazul_contexto_activo=${encodeURIComponent(JSON.stringify({ localId: l.id, esDeposito: l.es_deposito === true }))}`);
  }
  const res = await handler(pedido(ruta, { headers: { cookie: cookies.join("; ") } }));
  return { status: res.status, datos: await json(res) };
}

/**
 * Apaga los locales que sembraron corridas anteriores con este prefijo (nombre
 * seguido del sufijo de seis hex). La base es compartida entre corridas y el
 * selector de ubicaciones solo lista los activos.
 */
async function apagarLocalesDeCorridasViejas(prefijo) {
  const viejos = (await db.local.findMany({ where: { nombre: { startsWith: `${prefijo} ` }, activo: true }, select: { id: true, nombre: true } }))
    .filter((l) => new RegExp(`^${prefijo} [0-9a-f]{6}$`).test(l.nombre))
    .map((l) => l.id);
  if (viejos.length) await db.local.updateMany({ where: { id: { in: viejos } }, data: { activo: false } });
}

// ── LAS CONEXIONES ─────────────────────────────────────────────────────────

const cA1 = await conectar(F.uA1);
const cB1 = await conectar(F.uB1);
const cSoloPos = await conectar(F.uSoloPos);
const cDep = await conectar(F.uDep);
const cAdmin = await conectar(F.uAdmin);
// Las de escritura: autorizadas con erp:escritura.
const eAdmin = await conectar(F.uAdmin, { escritura: true });
const eA1 = await conectar(F.uLecturaA1, { escritura: true });
const eEditorA1 = await conectar(F.uEditorA1, { escritura: true });
const eEditorDep = await conectar(F.uEditorDep, { escritura: true });

// ── OAUTH ──────────────────────────────────────────────────────────────────

test("descubrimiento: los dos .well-known publican el recurso, el emisor y S256", async () => {
  const r = await json(await rutas.recurso.GET());
  assert.equal(r.resource, `${ORIGEN}/api/mcp`);
  assert.deepEqual(r.authorization_servers, [ORIGEN]);
  const s = await json(await rutas.servidor.GET());
  assert.equal(s.issuer, ORIGEN);
  assert.deepEqual(s.code_challenge_methods_supported, ["S256"]);
  assert.equal(s.registration_endpoint, `${ORIGEN}/api/oauth/register`);
});

test("sin token, el MCP contesta 401 y dice dónde está el OAuth", async () => {
  const res = await rutas.mcp.POST(pedido("/api/mcp", { metodo: "POST", cuerpo: { jsonrpc: "2.0", id: 1, method: "tools/list" } }));
  assert.equal(res.status, 401);
  assert.match(res.headers.get("www-authenticate"), /resource_metadata="https:\/\/operix\.cloud\/\.well-known\/oauth-protected-resource\/api\/mcp"/);
});

test("autorizar sin sesión manda al login de siempre, que vuelve a la autorización", async () => {
  const cliente = await registrarCliente();
  const { desafio } = pkce();
  const q = new URLSearchParams({ response_type: "code", client_id: cliente.client_id, redirect_uri: REDIRECT, code_challenge: desafio, code_challenge_method: "S256", state: "s1" });
  const res = await rutas.autorizar.GET(pedido(`/api/oauth/authorize?${q}`));
  assert.equal(res.status, 302);
  const destino = res.headers.get("location");
  assert.ok(destino.startsWith("/login?volver="), destino);
  assert.ok(decodeURIComponent(destino.split("volver=")[1]).startsWith("/api/oauth/authorize?"));

  const conSesion = await rutas.autorizar.GET(pedido(`/api/oauth/authorize?${q}`, { headers: { cookie: cA1.cookie } }));
  assert.equal(conSesion.status, 302);
  assert.ok(conSesion.headers.get("location").startsWith("/oauth/autorizar?"));
});

test("una redirect_uri no registrada no se redirige: se rechaza ahí mismo", async () => {
  const cliente = await registrarCliente();
  const { desafio } = pkce();
  const q = new URLSearchParams({ response_type: "code", client_id: cliente.client_id, redirect_uri: "https://malo.example/cb", code_challenge: desafio, code_challenge_method: "S256" });
  const res = await rutas.autorizar.GET(pedido(`/api/oauth/authorize?${q}`, { headers: { cookie: cA1.cookie } }));
  assert.equal(res.status, 400);
  assert.equal(res.headers.get("location"), null);
});

test("sin PKCE S256 la autorización vuelve al cliente con invalid_request", async () => {
  const cliente = await registrarCliente();
  const q = new URLSearchParams({ response_type: "code", client_id: cliente.client_id, redirect_uri: REDIRECT, code_challenge: "x".repeat(43), code_challenge_method: "plain", state: "s2" });
  const res = await rutas.autorizar.GET(pedido(`/api/oauth/authorize?${q}`, { headers: { cookie: cA1.cookie } }));
  assert.equal(res.status, 302);
  const u = new URL(res.headers.get("location"));
  assert.equal(u.searchParams.get("error"), "invalid_request");
  assert.equal(u.searchParams.get("state"), "s2");
});

test("pedir un token para otro recurso se rechaza en la autorización", async () => {
  const cliente = await registrarCliente();
  const { desafio } = pkce();
  const q = new URLSearchParams({ response_type: "code", client_id: cliente.client_id, redirect_uri: REDIRECT, code_challenge: desafio, code_challenge_method: "S256", resource: "https://otro.example/api" });
  const res = await rutas.autorizar.GET(pedido(`/api/oauth/authorize?${q}`, { headers: { cookie: cA1.cookie } }));
  assert.equal(new URL(res.headers.get("location")).searchParams.get("error"), "invalid_target");
});

test("PKCE correcto da tokens; el código no sirve una segunda vez", async () => {
  const cliente = await registrarCliente();
  const { verificador, desafio } = pkce();
  const code = await pedirCodigo(cA1.cookie, cliente, desafio);
  const ok = await canjear(cliente, { grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: verificador });
  assert.equal(ok.status, 200);
  const t = await json(ok);
  assert.equal(t.token_type, "Bearer");
  assert.equal(t.expires_in, 3600);
  assert.ok(t.refresh_token);

  const otra = await canjear(cliente, { grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: verificador });
  assert.equal(otra.status, 400);
  assert.equal((await json(otra)).error, "invalid_grant");
});

test("PKCE incorrecto se rechaza, y el código queda quemado aunque después llegue el bueno", async () => {
  const cliente = await registrarCliente();
  const { verificador, desafio } = pkce();
  const code = await pedirCodigo(cA1.cookie, cliente, desafio);
  const malo = await canjear(cliente, { grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: pkce().verificador });
  assert.equal((await json(malo)).error, "invalid_grant");
  const bueno = await canjear(cliente, { grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: verificador });
  assert.equal((await json(bueno)).error, "invalid_grant");
});

test("un código vencido (más de 60 s) se rechaza", async () => {
  const cliente = await registrarCliente();
  const fila = await buscarCliente(db, cliente.client_id);
  const { verificador, desafio } = pkce();
  const code = await crearCodigo(db, {
    cliente: fila, usuarioId: F.uA1.id, redirectUri: REDIRECT, desafio, recurso: `${ORIGEN}/api/mcp`, alcance: "erp.lectura",
    ahora: new Date(Date.now() - 61_000),
  });
  const res = await canjear(cliente, { grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: verificador });
  const d = await json(res);
  assert.equal(d.error, "invalid_grant");
  assert.match(d.error_description, /venció/);
});

test("una redirect_uri distinta en el canje se rechaza", async () => {
  const cliente = await registrarCliente({ redirect_uris: [REDIRECT, "https://claude.ai/api/mcp/auth_callback"] });
  const { verificador, desafio } = pkce();
  const code = await pedirCodigo(cA1.cookie, cliente, desafio);
  const res = await canjear(cliente, { grant_type: "authorization_code", code, redirect_uri: "https://claude.ai/api/mcp/auth_callback", code_verifier: verificador });
  assert.equal((await json(res)).error, "invalid_grant");
});

test("un cliente confidencial con secreto equivocado no se autentica", async () => {
  const cliente = await registrarCliente({ token_endpoint_auth_method: "client_secret_post" });
  assert.ok(cliente.client_secret);
  const res = await canjear(cliente, { grant_type: "refresh_token", refresh_token: "x", client_secret: "equivocado" });
  assert.equal(res.status, 401);
  assert.equal((await json(res)).error, "invalid_client");
});

test("un token vencido no entra al MCP", async () => {
  const fila = await buscarCliente(db, cA1.cliente.client_id);
  const viejo = await emitirTokens(db, {
    clienteId: fila.id, usuarioId: F.uA1.id, recurso: `${ORIGEN}/api/mcp`, alcance: "erp.lectura",
    ahora: new Date(Date.now() - 2 * 3600_000),
  });
  const r = await mcp(viejo.access_token, "tools/list");
  assert.equal(r.status, 401);
  assert.match(r.cuerpo.error_description, /venció/);
});

test("un token emitido para otro recurso no entra al MCP (audiencia)", async () => {
  const fila = await buscarCliente(db, cA1.cliente.client_id);
  const ajeno = await emitirTokens(db, { clienteId: fila.id, usuarioId: F.uA1.id, recurso: "https://otro.example/api/mcp", alcance: "erp.lectura" });
  const r = await mcp(ajeno.access_token, "tools/list");
  assert.equal(r.status, 401);
  assert.match(r.cuerpo.error_description, /otro recurso/);
});

test("el refresco rota: el nuevo anda, el viejo presentado otra vez revoca toda la familia", async () => {
  const c = await conectar(F.uA1);
  const r1 = await canjear(c.cliente, { grant_type: "refresh_token", refresh_token: c.tokens.refresh_token });
  assert.equal(r1.status, 200);
  const nuevos = await json(r1);
  assert.notEqual(nuevos.refresh_token, c.tokens.refresh_token);
  assert.equal((await mcp(nuevos.access_token, "tools/list")).status, 200);

  const reuso = await canjear(c.cliente, { grant_type: "refresh_token", refresh_token: c.tokens.refresh_token });
  assert.equal((await json(reuso)).error, "invalid_grant");
  assert.equal((await mcp(nuevos.access_token, "tools/list")).status, 401, "la familia quedó revocada");
  const r2 = await canjear(c.cliente, { grant_type: "refresh_token", refresh_token: nuevos.refresh_token });
  assert.equal((await json(r2)).error, "invalid_grant");
});

test("un token revocado no entra al MCP, y revocar el refresco corta también el acceso", async () => {
  const c = await conectar(F.uA1);
  assert.equal((await mcp(c.tokens.access_token, "tools/list")).status, 200);
  const res = await rutas.revocar.POST(pedido("/api/oauth/revoke", { metodo: "POST", form: { client_id: c.cliente.client_id, token: c.tokens.refresh_token } }));
  assert.equal(res.status, 200);
  assert.equal((await mcp(c.tokens.access_token, "tools/list")).status, 401);
});

test("desactivar al usuario le corta el MCP", async () => {
  const u = await db.usuario.create({
    data: { nombre: "temporal", email: `temporal.${SUFIJO}@prueba.invalid`, passwordHash: await bcrypt.hash(CLAVE, 4), rolId: F.uA1.rolId, localId: F.a1.id, activo: true },
  });
  const c = await conectar(u);
  assert.equal((await mcp(c.tokens.access_token, "tools/list")).status, 200);
  await db.usuario.update({ where: { id: u.id }, data: { activo: false } });
  assert.equal((await mcp(c.tokens.access_token, "tools/list")).status, 401);
});

// ── MCP ────────────────────────────────────────────────────────────────────

test("tools/list con un token de lectura: las veintiuna herramientas, todas marcadas de solo lectura", async () => {
  const r = await mcp(cA1.tokens.access_token, "tools/list");
  const nombres = r.cuerpo.result.tools.map((t) => t.name).sort();
  // listar_productos_proveedor y consultar_codigos_proveedor entraron el 2026-12-07;
  // consultar_historial_producto, el 2026-12-08; y las tres de diagnóstico, el
  // mismo día: se listan para todos y rechazan adentro al que no es administrador.
  assert.deepEqual(nombres, [
    "buscar_productos", "consultar_auditoria_caja", "consultar_bitacora", "consultar_caja", "consultar_codigos_proveedor", "consultar_compras", "consultar_errores_sistema", "consultar_historial_precios", "consultar_historial_producto", "consultar_llamadas_mcp", "consultar_pedidos_deposito", "consultar_resumen_financiero", "consultar_stock",
    "consultar_transferencias", "consultar_venta_en_espera", "consultar_ventas", "ejecutar_chequeos_salud", "listar_productos_proveedor", "listar_ubicaciones", "listar_ventas_en_espera", "ver_producto",
  ]);
  for (const t of r.cuerpo.result.tools) assert.equal(t.annotations.readOnlyHint, true, t.name);
});

test("initialize anda sin sesión del servidor (sin estado)", async () => {
  const r = await mcp(cA1.tokens.access_token, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "prueba", version: "1" } });
  assert.equal(r.status, 200);
  assert.equal(r.cuerpo.result.serverInfo.name, "erp-azul");
  assert.equal(r.res.headers.get("mcp-session-id"), null);
});

// ── PERMISOS ───────────────────────────────────────────────────────────────

test("permisos: sin stock.ver no ve el stock y la herramienta dice qué falta", async () => {
  const r = await herramienta(cSoloPos.tokens.access_token, "consultar_stock");
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /Sin permiso.*stock\.ver/);
});

test("permisos: con el permiso lo ve; sin auditoria.ver no ve la bitácora", async () => {
  datosDe(await herramienta(cA1.tokens.access_token, "consultar_stock"));
  const b = await herramienta(cA1.tokens.access_token, "consultar_bitacora");
  assert.equal(b.isError, true);
  assert.match(b.content[0].text, /auditoria\.ver/);
});

test("permisos: el usuario '*' ve todo, bitácora incluida", async () => {
  datosDe(await herramienta(cAdmin.tokens.access_token, "consultar_bitacora"));
  datosDe(await herramienta(cAdmin.tokens.access_token, "consultar_stock", { localId: F.a1.id }));
  datosDe(await herramienta(cAdmin.tokens.access_token, "consultar_stock", { localId: F.b1.id }));
});

// ── AISLAMIENTO ────────────────────────────────────────────────────────────

test("aislamiento: un usuario de un local no puede pedir otro local, ni de su empresa ni de otra", async () => {
  for (const localId of [F.a2.id, F.b1.id, F.dep.id]) {
    const r = await herramienta(cA1.tokens.access_token, "consultar_stock", { localId });
    assert.equal(r.isError, true, `local ${localId}`);
  }
});

test("aislamiento: la empresa B no encuentra ni abre los productos de la empresa A", async () => {
  const busca = datosDe(await herramienta(cB1.tokens.access_token, "buscar_productos", { texto: `Yerba MCP ${SUFIJO}` }));
  assert.equal(busca.items.length, 0);
  const ficha = await herramienta(cB1.tokens.access_token, "ver_producto", { productoId: F.pDep.id });
  assert.equal(ficha.isError, true);
});

test("depósito y local: lo del depósito se ve en el local; lo del local no se ve en el depósito ni en otro local", async () => {
  const enA1 = datosDe(await herramienta(cA1.tokens.access_token, "buscar_productos", { texto: `MCP ${SUFIJO}` }));
  const nombresA1 = enA1.items.map((i) => i.nombre).sort();
  assert.deepEqual(nombresA1, [`Galletita MCP ${SUFIJO}`, `Yerba MCP ${SUFIJO}`]);

  const enDep = datosDe(await herramienta(cDep.tokens.access_token, "buscar_productos", { texto: `MCP ${SUFIJO}` }));
  assert.deepEqual(enDep.items.map((i) => i.nombre), [`Yerba MCP ${SUFIJO}`]);
  const enA2 = datosDe(await herramienta(cAdmin.tokens.access_token, "buscar_productos", { texto: `MCP ${SUFIJO}`, localId: F.a2.id }));
  assert.deepEqual(enA2.items.map((i) => i.nombre), [`Yerba MCP ${SUFIJO}`]);
  // El encargado del depósito no abre por id el producto de un local. (El
  // administrador sí: en el ERP, "*" abre cualquier ficha de su grupo.)
  const fichaDep = await herramienta(cDep.tokens.access_token, "ver_producto", { productoId: F.pA1.id });
  assert.equal(fichaDep.isError, true);
  datosDe(await herramienta(cDep.tokens.access_token, "ver_producto", { productoId: F.pDep.id }));
});

// ── IGUAL QUE LA PANTALLA ──────────────────────────────────────────────────

const igualQueLaRuta = (resultado, directa) => {
  assert.equal(directa.status, 200, JSON.stringify(directa.datos));
  assert.deepEqual(datosDe(resultado), acotar(directa.datos).datos);
};

test("cada herramienta devuelve lo mismo que su ruta, para el encargado del local", async () => {
  const t = cA1.tokens.access_token;
  const c = cA1.cookie;
  igualQueLaRuta(await herramienta(t, "listar_ubicaciones"), await directo(rutas.localesOpciones.GET, "/api/locales/opciones", c));
  // Buscar y ver producto CON su local son la ruta tal cual; sin local
  // recorren las ubicaciones y se prueban aparte.
  const a1 = F.a1.id;
  igualQueLaRuta(
    await herramienta(t, "buscar_productos", { texto: `MCP ${SUFIJO}`, localId: a1 }),
    await directo(rutas.buscarProducto.GET, `/api/pos-ventas/buscar-producto?q=${encodeURIComponent(`MCP ${SUFIJO}`)}&localId=${a1}`, c, a1)
  );
  igualQueLaRuta(
    await herramienta(t, "ver_producto", { productoId: F.pDep.id, localId: a1 }),
    await directo(rutas.productoObtener.GET, `/api/productos/obtener?id=${F.pDep.id}&localId=${a1}`, c, a1)
  );
  igualQueLaRuta(await herramienta(t, "consultar_stock", { texto: "MCP" }), await directo(rutas.stockListar.GET, "/api/stock_locales/listar?q=MCP", c));

  // El resumen se pide con el desglose por operario: es la misma ruta con un
  // parámetro opcional, y sin él contesta lo de siempre.
  const v = datosDe(await herramienta(t, "consultar_ventas", { desde: "2026-12-01", hasta: "2026-12-03" }));
  const g = await directo(rutas.ventasGeneral.GET, "/api/reportes-ventas/general?fechaDesde=2026-12-01&fechaHasta=2026-12-03&desglose=operario", c);
  const l = await directo(rutas.ventasListado.GET, "/api/reportes-ventas/listado?fechaDesde=2026-12-01&fechaHasta=2026-12-03", c);
  assert.deepEqual(v.totales, acotar(g.datos).datos);
  assert.deepEqual(v.listado, acotar(l.datos).datos);

  igualQueLaRuta(await herramienta(t, "consultar_compras"), await directo(rutas.comprasListar.GET, "/api/compras-proveedor/listar", c));
  igualQueLaRuta(await herramienta(t, "consultar_transferencias"), await directo(rutas.transferenciasListar.GET, "/api/transferencias/listar", c));
  igualQueLaRuta(
    await herramienta(t, "consultar_resumen_financiero", { periodo: "MES" }),
    await directo(rutas.tablero.GET, "/api/finanzas/tablero?unidad=MES", c)
  );
});

test("cada herramienta devuelve lo mismo que su ruta, para el administrador eligiendo el depósito", async () => {
  const t = cAdmin.tokens.access_token;
  const c = cAdmin.cookie;
  const dep = F.dep.id;
  igualQueLaRuta(
    await herramienta(t, "consultar_stock", { localId: dep }),
    await directo(rutas.stockListar.GET, `/api/stock_locales/listar?localId=${dep}`, c, dep)
  );
  igualQueLaRuta(
    await herramienta(t, "ver_producto", { productoId: F.pDep.id, localId: dep }),
    await directo(rutas.productoObtener.GET, `/api/productos/obtener?id=${F.pDep.id}&localId=${dep}`, c, dep)
  );
  igualQueLaRuta(
    await herramienta(t, "consultar_resumen_financiero", { periodo: "SEMANA", localId: dep }),
    await directo(rutas.tablero.GET, `/api/finanzas/tablero?unidad=SEMANA&localId=${dep}`, c, dep)
  );
  igualQueLaRuta(await herramienta(t, "consultar_bitacora", { tamanioPagina: 10 }), await directo(rutas.bitacora.GET, "/api/auditoria/listar?pageSize=10", c));
});

test("sin local, el administrador recibe el pedido de indicarlo, no un error mudo", async () => {
  const r = await herramienta(cAdmin.tokens.access_token, "consultar_compras");
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /localId|listar_ubicaciones/);
});

test("cada llamada queda registrada con usuario, herramienta y resultado", async () => {
  const filas = await db.mcpLlamada.findMany({ where: { usuarioId: F.uSoloPos.id, herramienta: "consultar_stock" } });
  assert.ok(filas.length >= 1);
  assert.equal(filas[0].ok, false);
  assert.match(filas[0].error, /stock\.ver/);
});

/** Cuántas filas tiene cada tabla del ERP. Las `Mcp%` son del propio MCP (el registro de cada llamada). */
async function filasDelErp() {
  const tablas = await db.$queryRawUnsafe(
    `SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename NOT LIKE 'Mcp%' AND tablename <> '_prisma_migrations'`
  );
  const out = {};
  for (const { tablename } of tablas) {
    const [{ n }] = await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "${tablename}"`);
    out[tablename] = n;
  }
  return out;
}

test("las herramientas no escriben en las tablas del ERP", async () => {
  const contar = filasDelErp;
  const t = cAdmin.tokens.access_token;
  // Una pasada antes de contar: el listado de stock del depósito crea, la
  // primera vez que se abre, las filas en cero que le falten (como la pantalla).
  await herramienta(t, "consultar_stock", { localId: F.dep.id });
  const antes = await contar();
  for (const [nombre, args] of [
    ["listar_ubicaciones", {}],
    ["buscar_productos", { texto: "MCP", localId: F.a1.id }],
    ["ver_producto", { productoId: F.pDep.id, localId: F.a1.id }],
    ["consultar_stock", { localId: F.dep.id }],
    ["consultar_ventas", { desde: "2026-12-01", hasta: "2026-12-03", localId: F.a1.id }],
    ["consultar_compras", { localId: F.a1.id }],
    ["consultar_transferencias", { localId: F.dep.id }],
    ["consultar_resumen_financiero", { localId: F.a1.id }],
    ["consultar_bitacora", {}],
  ]) {
    await herramienta(t, nombre, args);
  }
  assert.deepEqual(await contar(), antes);
});

// ── LECTURA SIN LOCAL ──────────────────────────────────────────────────────

test("ver_producto sin local: el administrador recibe el costo y el precio de cada ubicación", async () => {
  await db.productoLocal.updateMany({ where: { baseId: F.pDep.id, localId: F.a2.id }, data: { precio_venta: 175 } });
  const d = datosDe(await herramienta(cAdmin.tokens.access_token, "ver_producto", { productoId: F.pDep.id }));
  assert.equal(d.producto.nombre, `Yerba MCP ${SUFIJO}`);
  const porLocal = Object.fromEntries(d.ubicaciones.map((u) => [u.localId, u]));
  for (const id of [F.dep.id, F.a1.id, F.a2.id]) assert.ok(porLocal[id], `falta la ubicación ${id}`);
  assert.equal(Number(porLocal[F.a2.id].precioVenta), 175);
  assert.equal(Number(porLocal[F.a1.id].precioVenta), 150);
  // Cada ubicación dice lo mismo que la ruta llamada en ese local.
  const directa = await directo(rutas.productoObtener.GET, `/api/productos/obtener?id=${F.pDep.id}&localId=${F.a2.id}`, cAdmin.cookie, F.a2.id);
  assert.equal(porLocal[F.a2.id].precioVenta, directa.datos.item.precioVenta);
  assert.ok(!d.ubicaciones.some((u) => u.localId === F.b1.id), "no aparece la otra empresa");
});

test("buscar_productos sin local: junta por producto el precio y el stock de cada ubicación", async () => {
  const d = datosDe(await herramienta(cAdmin.tokens.access_token, "buscar_productos", { texto: `Yerba MCP ${SUFIJO}` }));
  assert.equal(d.items.length, 1);
  const ubic = Object.fromEntries(d.items[0].ubicaciones.map((u) => [u.localId, u]));
  assert.equal(Number(ubic[F.dep.id].stock), 40);
  assert.equal(Number(ubic[F.a1.id].stock), 7);
  assert.equal(Number(ubic[F.a2.id].stock), 3);
  assert.ok(ubic[F.a1.id].precioCosto !== undefined);
});

// ── VENTAS: OPERARIO, HORARIO Y TOTALES ────────────────────────────────────

// ── LA BASE ES COMPARTIDA ENTRE CORRIDAS, Y EL LISTADO VIENE PAGINADO ──────
//
// Cada corrida siembra tres ventas más el mismo día en el mismo local. El
// listado trae 25 por página y ordena por fecha, así que después de unas cuantas
// corridas las de ésta quedaban fuera de la primera página y la prueba fallaba
// por lo que habían dejado las anteriores. El listado se pide filtrado por cada
// operario de esta corrida —que son nuevos en cada una—, y los totales, que no
// se paginan, se leen solo para esos operarios.
async function ventasDeLaCorrida(t, filtros = {}) {
  const ventas = [];
  for (const op of [F.op1, F.op2]) {
    const d = datosDe(await herramienta(t, "consultar_ventas", { desde: "2026-12-02", hasta: "2026-12-02", ...filtros, operadorId: op.id }));
    ventas.push(...d.listado.ventas);
  }
  return ventas;
}

test("ventas: cada venta trae su operario, y el resumen totaliza por operario y por turno", async () => {
  const d = datosDe(await herramienta(cA1.tokens.access_token, "consultar_ventas", { desde: "2026-12-02", hasta: "2026-12-02" }));
  const nuestras = await ventasDeLaCorrida(cA1.tokens.access_token);
  assert.equal(nuestras.length, 3);
  assert.ok(nuestras.every((v) => [F.op1.id, F.op2.id].includes(v.operador?.id)));
  assert.ok(nuestras.every((v) => v.turnoId === F.turno.id));
  const juan = d.totales.porOperador.find((o) => o.operadorId === F.op1.id);
  const ana = d.totales.porOperador.find((o) => o.operadorId === F.op2.id);
  assert.equal(juan.operador, `Juan ${SUFIJO}`);
  assert.equal(juan.cantidadVentas, 2);
  assert.equal(Number(juan.totalNeto), 3000);
  assert.equal(ana.cantidadVentas, 1);
  assert.equal(Number(ana.totalNeto), 4000);
  const turno = d.totales.porTurno.find((t) => t.turnoId === F.turno.id);
  assert.equal(turno.cantidadVentas, 3);
  assert.equal(turno.operador, `Juan ${SUFIJO}`);
});

test("ventas: la franja horaria es de cada día en hora de Argentina, y el hasta no se incluye", async () => {
  const t = cA1.tokens.access_token;
  // La base es compartida entre corridas: se cuentan solo las ventas de los
  // operarios de ésta.
  const nuestras = (d) =>
    Object.fromEntries(d.totales.porOperador.filter((o) => [F.op1.id, F.op2.id].includes(o.operadorId)).map((o) => [o.operadorId, o.cantidadVentas]));
  const tarde = datosDe(await herramienta(t, "consultar_ventas", { desde: "2026-12-02", hasta: "2026-12-02", horaDesde: "14:00", horaHasta: "18:00" }));
  assert.deepEqual(nuestras(tarde), { [F.op1.id]: 1, [F.op2.id]: 1 });
  const totalesTarde = (await ventasDeLaCorrida(t, { horaDesde: "14:00", horaHasta: "18:00" })).map((v) => Number(v.total));
  assert.deepEqual(totalesTarde.sort((a, b) => a - b), [2000, 4000]);
  const hastaLas15 = datosDe(await herramienta(t, "consultar_ventas", { desde: "2026-12-02", hasta: "2026-12-02", horaDesde: "10:00", horaHasta: "15:00" }));
  assert.deepEqual(nuestras(hastaLas15), { [F.op1.id]: 1 }, "la de las 15:00 en punto no entra en 10–15");
  const deNoche = datosDe(await herramienta(t, "consultar_ventas", { desde: "2026-12-02", hasta: "2026-12-02", horaDesde: "16:00", horaHasta: "02:00" }));
  assert.deepEqual(nuestras(deNoche), { [F.op2.id]: 1 });
  const mala = await herramienta(t, "consultar_ventas", { desde: "2026-12-02", hasta: "2026-12-02", horaDesde: "25:00" });
  assert.equal(mala.isError, true);
});

test("ventas: filtro por operario", async () => {
  const d = datosDe(await herramienta(cA1.tokens.access_token, "consultar_ventas", { desde: "2026-12-02", hasta: "2026-12-02", operadorId: F.op1.id }));
  assert.equal(d.totales.resumen.cantidadVentas, 2);
  assert.ok(d.listado.ventas.every((v) => v.operador?.id === F.op1.id));
  assert.deepEqual(d.totales.porOperador.map((o) => o.operadorId), [F.op1.id]);
});

test("ventas: sin los parámetros nuevos, las rutas contestan lo mismo que antes", async () => {
  const sin = await directo(rutas.ventasGeneral.GET, "/api/reportes-ventas/general?fechaDesde=2026-12-02&fechaHasta=2026-12-02", cA1.cookie);
  assert.equal(sin.status, 200);
  assert.equal(sin.datos.porOperador, undefined);
  assert.equal(sin.datos.porTurno, undefined);
});

// ── ESCRITURA: QUIÉN PUEDE ─────────────────────────────────────────────────

const DE_ESCRITURA = [
  "actualizar_costos_masivo", "actualizar_precios_masivo", "cambiar_costo", "cambiar_precio_venta",
  "crear_pedido_proveedor", "crear_producto", "editar_producto", "preparar_recepcion_factura",
  "dividir_renglon_recepcion", "deshacer_division_renglon", "armar_pedido_deposito", "preparar_pedido_deposito",
  "armar_carrito_pos", "editar_venta_en_espera", "contar_stock", "registrar_gasto", "registrar_pago_proveedor",
  "procesar_lista_precios",
  "descartar_venta_en_espera", "anular_pedido_proveedor", "cancelar_pedido_deposito", "borrar_recepcion_preparada",
  "anular_venta", "cancelar_transferencia", "deshacer_lista_proveedor", "deshacer_conteo",
  "anular_gasto", "anular_pago_proveedor", "anular_recepcion",
  "deshacer_cambio_precio",
  "corregir_codigo_proveedor", "deshacer_correccion_codigo",
  "cambiar_presentacion", "deshacer_cambio_presentacion",
  "unificar_productos", "deshacer_unificacion",
];

test("tools/list con un token de escritura: las quince de lectura y las veintinueve de escritura, que no son de solo lectura", async () => {
  const r = await mcp(eAdmin.tokens.access_token, "tools/list");
  const tools = r.cuerpo.result.tools;
  // Veintiséis de escritura: contar_stock, registrar_gasto, registrar_pago_proveedor y procesar_lista_precios entraron el 2026-12-05,
  // y las cuatro de deshacer (tanda 5 del relevamiento) el mismo día; se prueban de punta a punta en scripts/pruebas-db/mcpDeshacer.mjs.
  // Y las cuatro de anular con compensación (tanda 7), en scripts/pruebas-db/mcpAnulaciones.mjs.
  // Catorce de lectura: consultar_caja y consultar_auditoria_caja entraron el 2026-12-05.
  // Y anular_gasto y anular_pago_proveedor (tanda 9, 2026-12-06): veintiocho de escritura.
  // Y deshacer_cambio_precio y consultar_historial_precios (tanda 10, 2026-12-06), en
  // scripts/pruebas-db/historialDePrecios.mjs: quince de lectura y veintinueve de escritura.
  // Y las tres de la sesión de prueba (iniciar, consultar y cerrar_prueba_erp,
  // 2026-12-06), en scripts/pruebas-db/mcpPruebaErp.mjs: cuarenta y siete.
  // Y revertir_prueba_erp (el mismo día), en scripts/pruebas-db/mcpRevertirPrueba.mjs:
  // cuarenta y ocho. Y anular_recepcion (2026-12-07), en
  // scripts/pruebas-db/anularRecepcion.mjs: cuarenta y nueve.
  // Y desde el 2026-12-07 cada una de dos pasos se publica con su
  // previsualizar_<nombre>, de solo lectura (`lib/mcp/dosPasos.js`): diecinueve
  // más, sesenta y ocho. Y listar_productos_proveedor (2026-12-07), de lectura:
  // sesenta y nueve. Y los códigos del proveedor (2026-12-07):
  // consultar_codigos_proveedor, de lectura, y corregir_codigo_proveedor y
  // deshacer_correccion_codigo, de dos pasos, con sus dos previsualizaciones:
  // setenta y cuatro. Y cambiar_presentacion y deshacer_cambio_presentacion
  // (2026-12-08), de dos pasos, en scripts/pruebas-db/mcpCambiarPresentacion.mjs:
  // setenta y ocho. Y unificar_productos y deshacer_unificacion (2026-12-08), de
  // dos pasos, en scripts/pruebas-db/mcpUnificarProductos.mjs: cuatro más.
  // Y las tres de diagnóstico (2026-12-08), de lectura: tres más.
  assert.equal(tools.length, 60 + 25);
  for (const nombre of DE_ESCRITURA) {
    const t = tools.find((x) => x.name === nombre);
    assert.ok(t, nombre);
    assert.equal(t.annotations.readOnlyHint, false, nombre);
  }
  const previsualizaciones = tools.filter((x) => x.name.startsWith("previsualizar_"));
  assert.equal(previsualizaciones.length, 25);
  for (const p of previsualizaciones) {
    assert.equal(p.annotations.readOnlyHint, true, p.name);
    assert.equal(p.annotations.destructiveHint, false, p.name);
    assert.equal(p.inputSchema.properties.confirmacionId, undefined, `${p.name} no recibe confirmacionId`);
    const aplica = tools.find((x) => x.name === p.name.slice("previsualizar_".length));
    assert.ok(aplica, p.name);
    assert.ok(aplica.inputSchema.required?.includes("confirmacionId"), `${aplica.name} exige el confirmacionId`);
  }
  assert.equal(tools.find((x) => x.name === "cambiar_costo").annotations.destructiveHint, true);
  assert.equal(tools.find((x) => x.name === "crear_producto").annotations.destructiveHint, false);
  // Las de deshacer se declaran destructivas: el cliente pide confirmación.
  for (const nombre of ["descartar_venta_en_espera", "anular_pedido_proveedor", "cancelar_pedido_deposito", "borrar_recepcion_preparada", "anular_venta", "cancelar_transferencia", "deshacer_lista_proveedor", "deshacer_conteo", "anular_gasto", "anular_pago_proveedor", "deshacer_cambio_precio", "anular_recepcion"]) {
    assert.equal(tools.find((x) => x.name === nombre).annotations.destructiveHint, true, nombre);
  }
});

test("un token de lectura no puede escribir: las herramientas no existen para él", async () => {
  const r = await mcp(cAdmin.tokens.access_token, "tools/call", { name: "cambiar_costo", arguments: { productoId: F.gemeloMcp.id, precioCosto: 1, localId: F.dep.id } });
  assert.ok(r.cuerpo.result?.isError || r.cuerpo.error, JSON.stringify(r.cuerpo));
  const base = await db.productoBase.findUnique({ where: { id: F.gemeloMcp.id } });
  assert.equal(Number(base.precio_costo), 100);
});

test("sin el permiso del ERP, elegir 'editar' en la pantalla concede solo lectura y no puede escribir", async () => {
  // Desde c72f974 el alcance lo decide la ruta de autorización: a quien no
  // tiene ningún permiso de escritura del MCP no le concede escritura.
  assert.doesNotMatch(eA1.tokens.scope, /escritura/);
  const r = await herramienta(eA1.tokens.access_token, "cambiar_costo", { productoId: F.pA1.id, precioCosto: 1 });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /not found|no existe/i);
  const base = await db.productoBase.findUnique({ where: { id: F.pA1.id } });
  assert.equal(Number(base.precio_costo), 100);
});

test("aislamiento en la escritura: ni otra empresa, ni un local ajeno, ni el costo del depósito desde un local", async () => {
  const t = eEditorA1.tokens.access_token;
  const otraEmpresa = await herramienta(t, "cambiar_precio_venta", { productoId: F.pB.id, precioVenta: 1 });
  assert.equal(otraEmpresa.isError, true);
  const localAjeno = await herramienta(t, "cambiar_precio_venta", { productoId: F.pDep.id, precioVenta: 1, localId: F.a2.id });
  assert.equal(localAjeno.isError, true);
  const costoDelDeposito = await herramienta(t, "cambiar_costo", { productoId: F.pDep.id, precioCosto: 1 });
  assert.equal(costoDelDeposito.isError, true);
  assert.match(costoDelDeposito.content[0].text, /depósito/);
  assert.equal(Number((await db.productoBase.findUnique({ where: { id: F.pB.id } })).precio_venta), 150);
  assert.equal(Number((await db.productoBase.findUnique({ where: { id: F.pDep.id } })).precio_costo), 100);
  const pl = await db.productoLocal.findFirst({ where: { baseId: F.pDep.id, localId: F.a2.id } });
  assert.notEqual(Number(pl.precio_venta), 1);
});

// ── ESCRITURA: IGUAL QUE LA PANTALLA ───────────────────────────────────────

/** La ficha de un producto en la base, sin lo que lo identifica, para comparar dos. */
async function estadoDe(baseId) {
  const base = await db.productoBase.findUnique({ where: { id: baseId } });
  const locales = await db.productoLocal.findMany({ where: { baseId }, orderBy: { localId: "asc" } });
  const limpiar = (fila) => {
    const out = {};
    for (const [k, v] of Object.entries(fila)) {
      if (["id", "baseId", "nombre", "codigo_barra", "createdAt", "updatedAt"].includes(k) || v instanceof Date) continue;
      out[k] = v === null || v === undefined ? null : String(v);
    }
    return out;
  };
  return { base: limpiar(base), locales: locales.map(limpiar) };
}

/** Lo que hace la pantalla de editar: obtener, cambiar en el formulario, guardar. */
async function comoLaPantalla(cookie, localId, baseId, cambiar) {
  const leido = await directo(rutas.productoObtener.GET, `/api/productos/obtener?id=${baseId}&localId=${localId}`, cookie, localId);
  assert.equal(leido.status, 200);
  const form = cambiar(ficha.fichaDelFormulario(leido.datos.item));
  const cuerpo = ficha.pedidoDeGuardado(form, { puedeEditarCosto: leido.datos.puedeEditarCosto !== false });
  const l = await db.local.findUnique({ where: { id: localId } });
  const ctx = `erpazul_contexto_activo=${encodeURIComponent(JSON.stringify({ localId, esDeposito: l.es_deposito === true }))}`;
  const res = await rutas.productoEditar.PUT(
    pedido(`/api/productos/editar/${baseId}?localId=${localId}`, { metodo: "PUT", headers: { cookie: `${cookie}; ${ctx}` }, cuerpo }),
    { params: Promise.resolve({ id: String(baseId) }) }
  );
  assert.equal(res.status, 200, JSON.stringify(await json(res.clone())));
}

test("cambiar_costo deja la base igual que la pantalla de editar, en el producto y en cada ubicación", async () => {
  const r = datosDe(await herramienta(eAdmin.tokens.access_token, "cambiar_costo", { productoId: F.gemeloMcp.id, precioCosto: 200, localId: F.dep.id }));
  assert.deepEqual(r.cambios.find((c) => c.campo === "precioCosto"), { campo: "precioCosto", antes: 100, despues: 200 });
  await comoLaPantalla(eAdmin.cookie, F.dep.id, F.gemeloPantalla.id, (f) => ficha.fichaConCosto(f, 200));
  const mcpEstado = await estadoDe(F.gemeloMcp.id);
  assert.equal(mcpEstado.base.precio_costo, "200");
  assert.equal(mcpEstado.base.precio_venta, "300", "con margen 50 la venta se recalcula");
  assert.deepEqual(mcpEstado, await estadoDe(F.gemeloPantalla.id));
});

test("cambiar_precio_venta deja la base igual que la pantalla, y recalcula el margen", async () => {
  const r = datosDe(await herramienta(eAdmin.tokens.access_token, "cambiar_precio_venta", { productoId: F.gemeloMcp.id, precioVenta: 360, localId: F.dep.id }));
  assert.equal(r.cambios.find((c) => c.campo === "precioVenta").despues, 360);
  await comoLaPantalla(eAdmin.cookie, F.dep.id, F.gemeloPantalla.id, (f) => ficha.fichaConVenta(f, 360));
  const mcpEstado = await estadoDe(F.gemeloMcp.id);
  assert.equal(mcpEstado.base.margen, "80");
  assert.deepEqual(mcpEstado, await estadoDe(F.gemeloPantalla.id));
});

test("cambiar_precio_venta por ubicación: el local cambia su precio, no el general", async () => {
  datosDe(await herramienta(eEditorA1.tokens.access_token, "cambiar_precio_venta", { productoId: F.gemeloMcp.id, precioVenta: 410 }));
  await comoLaPantalla(eEditorA1.cookie, F.a1.id, F.gemeloPantalla.id, (f) => ficha.fichaConVenta(f, 410));
  const mcpEstado = await estadoDe(F.gemeloMcp.id);
  assert.equal(mcpEstado.base.precio_venta, "360", "el general no cambió");
  const enA1 = (await db.productoLocal.findFirst({ where: { baseId: F.gemeloMcp.id, localId: F.a1.id } })).precio_venta;
  assert.equal(Number(enA1), 410);
  assert.deepEqual(mcpEstado, await estadoDe(F.gemeloPantalla.id));
});

test("editar_producto cambia solo lo pedido, igual que la pantalla", async () => {
  const r = datosDe(await herramienta(eAdmin.tokens.access_token, "editar_producto", { productoId: F.gemeloMcp.id, sku: `SKU${SUFIJO}A`, localId: F.dep.id }));
  assert.deepEqual(r.cambios.map((c) => c.campo), ["sku"]);
  await comoLaPantalla(eAdmin.cookie, F.dep.id, F.gemeloPantalla.id, (f) => ({ ...f, sku: `SKU${SUFIJO}A` }));
  const a = await estadoDe(F.gemeloMcp.id);
  const b = await estadoDe(F.gemeloPantalla.id);
  assert.equal(a.base.sku, `SKU${SUFIJO}A`);
  // El SKU puede tener que ser único: se compara todo lo demás.
  delete a.base.sku;
  delete b.base.sku;
  assert.deepEqual(a, b);
});

test("crear_producto: el tope de 16 caracteres del código de barras, y el alta igual que la de la pantalla", async () => {
  const t = eAdmin.tokens.access_token;
  const largo = await herramienta(t, "crear_producto", { nombre: `Largo ${SUFIJO}`, codigoBarra: "12345678901234567", precioCosto: 100, margen: 30, localId: F.dep.id });
  assert.equal(largo.isError, true);
  assert.match(largo.content[0].text, /16/);

  const r = datosDe(await herramienta(t, "crear_producto", {
    nombre: `Alta chat ${SUFIJO}`, codigoBarra: `782${SUFIJO}01`, precioCosto: 100, margen: 30, redondearA100: false, proveedorId: F.prov.id, localId: F.dep.id,
  }));
  const idMcp = r.producto.id ?? r.producto.baseId;
  // La pantalla: el formulario de alta con los mismos datos, por la ruta de
  // crear, con la casilla de redondeo destildada.
  const form = ficha.fichaConMargen(
    ficha.fichaConCosto(
      { ...ficha.fichaDelFormulario({ nombre: `Alta pantalla ${SUFIJO}`, codigo_barra: `782${SUFIJO}02`, proveedor_id: F.prov.id, unidad_medida: "unidad" }), redondeo_100: false },
      100
    ),
    30
  );
  const ctx = `erpazul_contexto_activo=${encodeURIComponent(JSON.stringify({ localId: F.dep.id, esDeposito: true }))}`;
  const res = await rutas.productoCrear.POST(
    pedido(`/api/productos/crear?localId=${F.dep.id}`, { metodo: "POST", headers: { cookie: `${eAdmin.cookie}; ${ctx}` }, cuerpo: ficha.pedidoDeGuardado(form) })
  );
  const creado = await json(res);
  assert.equal(res.status, 200, JSON.stringify(creado));
  const a = await estadoDe(idMcp);
  const b = await estadoDe(creado.item.id);
  assert.equal(a.base.precio_venta, "130");
  assert.deepEqual(a, b);
});

// ── ESCRITURA EN DOS PASOS ─────────────────────────────────────────────────

const masivo = (token, extra = {}) =>
  dosPasos(token, "actualizar_costos_masivo", { proveedorId: F.prov.id, costos: [{ productoId: F.masivo1.id, precioCosto: 120 }, { productoId: F.masivo2.id, precioCosto: 130 }], localId: F.dep.id, ...extra });

test("dos pasos: sin id solo previsualiza, antes → después, y no escribe nada", async () => {
  const p = datosDe(await masivo(eAdmin.tokens.access_token));
  assert.equal(p.aplicado, false);
  assert.ok(p.confirmacionId);
  const uno = p.cambios.find((c) => c.productoBaseId === F.masivo1.id);
  assert.equal(uno.costoAnterior, 100);
  assert.equal(uno.costoNuevo, 120);
  assert.equal(uno.ventaNueva, 180, "la venta se recalcula con el margen");
  assert.equal(p.cambios.length, 2, "solo lo que cambia");
  assert.equal(Number((await db.productoBase.findUnique({ where: { id: F.masivo1.id } })).precio_costo), 100);
});

test("dos pasos: aplicar con un id vencido se rechaza", async () => {
  const p = datosDe(await masivo(eAdmin.tokens.access_token));
  const { hashear } = await import("@/lib/mcp/oauth.js");
  await db.mcpConfirmacion.update({ where: { idHash: hashear(p.confirmacionId) }, data: { venceEn: new Date(Date.now() - 1000) } });
  const r = await masivo(eAdmin.tokens.access_token, { confirmacionId: p.confirmacionId });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /venció/);
  assert.equal(Number((await db.productoBase.findUnique({ where: { id: F.masivo1.id } })).precio_costo), 100);
});

test("dos pasos: si los datos cambiaron desde la previsualización, se rechaza", async () => {
  const p = datosDe(await masivo(eAdmin.tokens.access_token));
  await db.productoBase.update({ where: { id: F.masivo2.id }, data: { precio_venta: 151 } });
  const r = await masivo(eAdmin.tokens.access_token, { confirmacionId: p.confirmacionId });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /cambiaron/);
  assert.equal(Number((await db.productoBase.findUnique({ where: { id: F.masivo1.id } })).precio_costo), 100);
  await db.productoBase.update({ where: { id: F.masivo2.id }, data: { precio_venta: 150 } });
});

test("dos pasos: con otros argumentos, de otro usuario o usado dos veces, se rechaza", async () => {
  const p = datosDe(await masivo(eAdmin.tokens.access_token));
  const otros = await masivo(eAdmin.tokens.access_token, { confirmacionId: p.confirmacionId, precioVenta: "mantener" });
  assert.equal(otros.isError, true);

  const p2 = datosDe(await masivo(eAdmin.tokens.access_token));
  const ajeno = await masivo(eEditorDep.tokens.access_token, { confirmacionId: p2.confirmacionId });
  assert.equal(ajeno.isError, true);

  const filasOpAntes = await db.auditoriaBitacora.count({ where: { accion: "precios.aplicar_masivo" } });
  const ok = datosDe(await masivo(eAdmin.tokens.access_token, { confirmacionId: p2.confirmacionId }));
  assert.equal(ok.aplicado, true);
  // La Bitácora (tanda 3): UNA fila de la operación, por el MCP, con cada
  // producto antes y después.
  assert.equal(await db.auditoriaBitacora.count({ where: { accion: "precios.aplicar_masivo" } }), filasOpAntes + 1);
  const op = await db.auditoriaBitacora.findFirst({ where: { accion: "precios.aplicar_masivo" }, orderBy: { id: "desc" } });
  assert.equal(op.origen, "MCP");
  const porProducto = op.cambios[0].campos.filter((x) => /^Producto /.test(x.label));
  assert.equal(porProducto.length, 2);
  assert.ok(porProducto.every((x) => /^costo 100 /.test(x.antes) && /^costo 1[23]0 /.test(x.despues)), JSON.stringify(porProducto));
  assert.equal(Number((await db.productoBase.findUnique({ where: { id: F.masivo1.id } })).precio_costo), 120);
  assert.equal(Number((await db.productoBase.findUnique({ where: { id: F.masivo1.id } })).precio_venta), 180);
  const otraVez = await masivo(eAdmin.tokens.access_token, { confirmacionId: p2.confirmacionId });
  assert.equal(otraVez.isError, true);
  assert.match(otraVez.content[0].text, /ya se usó/);
});

test("precios masivos por margen: previsualiza y aplica en dos pasos", async () => {
  await db.productoBase.updateMany({ where: { id: { in: [F.masivo1.id, F.masivo2.id] } }, data: { precio_costo: 100, precio_venta: 100 } });
  const args = { margen: { porcentaje: 40 }, proveedorId: F.prov.id, localId: F.dep.id };
  const p = datosDe(await herramienta(eAdmin.tokens.access_token, "previsualizar_actualizar_precios_masivo", args));
  const ids = p.cambios.map((c) => c.productoBaseId).sort((a, b) => a - b);
  assert.deepEqual(ids, [F.masivo1.id, F.masivo2.id].sort((a, b) => a - b), "solo los que se venden al costo");
  const r = datosDe(await herramienta(eAdmin.tokens.access_token, "actualizar_precios_masivo", { ...args, confirmacionId: p.confirmacionId }));
  assert.equal(r.aplicado, true);
  assert.equal(Number((await db.productoBase.findUnique({ where: { id: F.masivo2.id } })).precio_venta), 140);
});

// ── PEDIDO A PROVEEDOR ─────────────────────────────────────────────────────

test("crear_pedido_proveedor: machea por código, deja pendiente lo que no machea y no machea un código de barras por terminación", async () => {
  const t = eAdmin.tokens.access_token;
  const renglones = [
    { codigo: `PRV${SUFIJO}`, descripcion: "ACEITE 900", cantidad: 3, unidad: "unidad", precio: 100 },
    { codigo: "4321", descripcion: "ARROZ LARGO FINO", cantidad: 2, unidad: "unidad", precio: 100 },
    { descripcion: "PRODUCTO QUE NO EXISTE XYZ", cantidad: 1, unidad: "unidad", precio: 50 },
  ];
  const pendientes = datosDe(await herramienta(t, "crear_pedido_proveedor", { proveedorId: F.prov.id, renglones, localId: F.dep.id }));
  assert.equal(pendientes.creado, false);
  assert.deepEqual(pendientes.pendientes.map((p) => p.renglon), [2, 3], "el de código machea; los otros dos quedan pendientes");
  const arroz = pendientes.pendientes.find((p) => p.renglon === 2);
  assert.equal(arroz.productoPropuesto, null, "un código de barras no se vincula por su terminación");
  assert.ok(Array.isArray(arroz.candidatos));
  assert.equal(await db.pedidoProveedor.count({ where: { proveedorId: F.prov.id } }), 0, "con pendientes no se crea nada");

  // La persona elige el arroz entre los candidatos y deja afuera el tercero.
  renglones[1] = { ...renglones[1], productoId: F.conBarras.id };
  renglones[2] = { ...renglones[2], excluir: true };
  const creado = datosDe(await herramienta(t, "crear_pedido_proveedor", { proveedorId: F.prov.id, renglones, localId: F.dep.id }));
  assert.equal(creado.creado, true);
  assert.ok(creado.pedidoId);
  assert.match(creado.link, new RegExp(`/modulos/compras-proveedor/nueva\\?pedidoId=${creado.pedidoId}$`));
  const pedidoDb = await db.pedidoProveedor.findUnique({ where: { id: creado.pedidoId }, include: { detalles: true } });
  assert.equal(pedidoDb.detalles.length, 2);
  assert.deepEqual(creado.renglones.map((r) => r.productoId).sort(), [F.conCodigo.id, F.conBarras.id].sort());
});

test("las escrituras quedan en el registro de llamadas con sus argumentos y su resultado", async () => {
  const filas = await db.mcpLlamada.findMany({ where: { usuarioId: F.uAdmin.id, herramienta: "cambiar_costo" }, orderBy: { id: "desc" } });
  assert.ok(filas.length >= 1);
  const f = filas.find((x) => x.ok);
  assert.equal(f.argumentos.precioCosto, 200);
  assert.ok(f.resultado?.cambios, "el resultado quedó guardado");
});

// ── LA RECEPCIÓN DE UNA FACTURA (preparar_recepcion_factura) ───────────────
//
// El #910 (2026-12-04): seis renglones de la factura de Mauro, con las fichas
// de producción —pack, factor y costo—. El chat los cargó como pedido y el
// total dio $31.708.400 contra $7.473.200 del papel. Acá entran como factura y
// tienen que cerrar contra el papel, renglón por renglón.

const M910 = await (async () => {
  const grupoA = await db.grupo.findUniqueOrThrow({ where: { nombre: "Grupo Base" } });
  const prov = await db.proveedor.create({ data: { nombre: `Mauro MCP ${SUFIJO}`, creadoEnLocalId: F.dep.id } });
  const fichas = [
    { clave: "dover", nombre: `Dover Rojo ${SUFIJO}`, factor: 10, costo: 8800, codigo: `MD${SUFIJO}1` },
    { clave: "ocb", nombre: `OCB Negro ${SUFIJO}`, factor: 25, costo: 17400, codigo: `MD${SUFIJO}2` },
    { clave: "zeus", nombre: `Papel Cellulosa Zeus ${SUFIJO}`, factor: 25, costo: 12500, codigo: `MD${SUFIJO}3` },
    { clave: "milenio", nombre: `Milenio uva ${SUFIJO}`, factor: 10, costo: 18300, codigo: `MD${SUFIJO}4` },
    { clave: "chester", nombre: `Chester 20 comun ${SUFIJO}`, factor: 10, costo: 49980, codigo: `MD${SUFIJO}5` },
    // Sin código del proveedor: queda pendiente y se resuelve en la segunda llamada.
    { clave: "pacha", nombre: `Tabaco Pacha Mama ${SUFIJO}`, factor: 5, costo: 29500, codigo: null },
  ];
  const productos = {};
  for (const f of fichas) {
    const base = await db.productoBase.create({
      data: {
        grupoId: grupoA.id, creadoEnLocalId: F.dep.id, nombre: f.nombre, precio_costo: f.costo, precio_venta: f.costo * 1.5,
        unidad_medida: "pack", factor_pack: f.factor, modoCompraProveedor: "BULTO", proveedor_id: prov.id,
      },
    });
    const pl = await db.productoLocal.create({ data: { localId: F.dep.id, baseId: base.id, precio_costo: f.costo, precio_venta: f.costo * 1.5 } });
    await db.stockLocal.create({ data: { localId: F.dep.id, productoId: pl.id, cantidad: 4 } });
    if (f.codigo) {
      await db.productoCodigoProveedor.create({
        data: { grupoId: grupoA.id, productoBaseId: base.id, proveedorId: prov.id, codigoInterno: f.codigo, descripcionProveedor: f.nombre.toUpperCase() },
      });
    }
    productos[f.clave] = { ...f, baseId: base.id, plId: pl.id };
  }
  return { prov, productos };
})();

/** La factura del #910 como la estructura el chat: lo impreso, sin cuentas. */
const factura910 = (extra = {}) => {
  const p = M910.productos;
  const renglones = [
    { codigoProveedor: p.dover.codigo, descripcion: "DOVER ROJO X10", cantidad: 50, enQueViene: "bulto", unidadesPorBulto: 10, precioUnitario: 8700, subtotal: 435000 },
    { codigoProveedor: p.ocb.codigo, descripcion: "OCB NEGRO X25", cantidad: 5, enQueViene: "bulto", precioUnitario: 17400, subtotal: 87000 },
    { codigoProveedor: p.zeus.codigo, descripcion: "PAPEL CELLULOSA ZEUS", cantidad: 3, precioUnitario: 11500, subtotal: 34500 },
    { codigoProveedor: p.milenio.codigo, descripcion: "MILENIO UVA", cantidad: 25, precioUnitario: 18000, subtotal: 450000 },
    { codigoProveedor: p.chester.codigo, descripcion: "CHESTER 20 COMUN", cantidad: 50, enQueViene: "unidad", precioUnitario: 4650, subtotal: 232500 },
    { descripcion: "TABACO PM 30G", cantidad: 30, precioUnitario: 6250, subtotal: 187500 },
  ];
  return {
    proveedorId: M910.prov.id, tipo: "B", numero: `0003-${String(randomBytes(3).readUIntBE(0, 3)).padStart(8, "0").slice(-8)}`,
    fecha: "2026-12-03", total: 1426500, renglones, localId: F.dep.id, ...extra,
  };
};

/** Lo que una recepción PREPARADA no puede tocar. */
async function loQueNoSeTocaAlPreparar() {
  const ids = Object.values(M910.productos);
  const n = async (tabla) => (await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "${tabla}"`))[0].n;
  return {
    stock: (await db.stockLocal.findMany({ where: { productoId: { in: ids.map((p) => p.plId) } }, orderBy: { id: "asc" } })).map((s) => Number(s.cantidad)),
    costosBase: (await db.productoBase.findMany({ where: { id: { in: ids.map((p) => p.baseId) } }, orderBy: { id: "asc" } })).map((b) => Number(b.precio_costo)),
    costosLocal: (await db.productoLocal.findMany({ where: { id: { in: ids.map((p) => p.plId) } }, orderBy: { id: "asc" } })).map((b) => Number(b.precio_costo)),
    movimientosStock: await n("MovimientoStock"),
    cuentasPorPagar: await n("CuentaPorPagarProveedor"),
    pagos: await n("PagoProveedor"),
    caja: await n("CajaMovimiento"),
    llamadasALaIa: await n("LlamadaLector"),
  };
}

/**
 * Las llamadas que sale a hacer el servidor mientras corre `fn` y hasta
 * `esperaMs` después: la consulta a la IA de los renglones dudosos sale sin
 * que nadie la espere (`void razonarRenglonesDudosos`), así que la trampa
 * queda puesta un rato. Con `hasta`, deja de esperar en cuanto aparece una que
 * cumple.
 */
async function llamadasDeRed(fn, { esperaMs = 4000, hasta = null } = {}) {
  const original = globalThis.fetch;
  // La puerta de la IA lanza en las pruebas si nadie inyectó un doble
  // (`IA_PROHIBIR_RED`, que pone el alias-loader): con ella puesta, una llamada
  // a Gemini se corta ANTES del fetch y esta trampa no la vería. Se saca solo
  // mientras la trampa está puesta, que es la que contesta: nada sale a la red.
  const prohibida = process.env.IA_PROHIBIR_RED;
  delete process.env.IA_PROHIBIR_RED;
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(String(url?.url ?? url));
    return new Response(JSON.stringify({ error: { message: "sin red en la prueba" } }), { status: 500 });
  };
  try {
    const resultado = await fn();
    const fin = Date.now() + esperaMs;
    while (Date.now() < fin && !(hasta && urls.some(hasta))) await new Promise((ok) => setTimeout(ok, 50));
    return { resultado, urls };
  } finally {
    globalThis.fetch = original;
    if (prohibida !== undefined) process.env.IA_PROHIBIR_RED = prohibida;
  }
}

const recibirRuta = await import("@/app/api/compras-proveedor/recibir/[id]/route.js");
/** El cierre más chico que acepta la recepción: el pago queda pendiente. */
const CIERRE_SIN_PAGO = { pagoAlProveedor: { estado: "PENDIENTE" } };
let preparada910 = null;
// La misma factura para todas: el reintento tiene que ser el mismo papel.
const datos910 = factura910();

test("preparar_recepcion_factura: el #910 cierra contra el papel, renglón por renglón, sin tocar stock, costos, deudas ni plata, y sin llamar a Gemini", async () => {
  const antes = await loQueNoSeTocaAlPreparar();
  const claveAntes = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = "clave-de-prueba";
  let r;
  try {
    const { resultado, urls } = await llamadasDeRed(() => herramienta(eAdmin.tokens.access_token, "preparar_recepcion_factura", datos910));
    r = datosDe(resultado);
    assert.deepEqual(urls, [], "los datos del MCP no salen a ningún lado: ni a Gemini ni a nada");
  } finally {
    if (claveAntes === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = claveAntes;
  }
  preparada910 = r;
  assert.equal(r.preparada, true);
  // Con número: se usa el del papel, como siempre, y la recepción es nueva.
  assert.equal(r.numero, datos910.numero);
  assert.equal(r.usoNumeroDelPapel, true);
  assert.equal(r.recepcionNueva, true);
  assert.match(r.link, new RegExp(`/modulos/compras-proveedor/${r.recepcion.pedidoId}$`));
  assert.equal(r.totales.papel, 1426500);
  assert.equal(r.totales.calculado, 1426500);

  const fila = (n) => r.renglones.find((x) => x.renglon === n);
  const esperado = [
    // renglón, producto, unidades, bultos, costo por bulto, costo por unidad
    [1, "dover", 500, 50, 8700, 870],
    [2, "ocb", 125, 5, 17400, 696],
    [3, "zeus", 75, 3, 11500, 460],
    [4, "milenio", 250, 25, 18000, 1800],
    [5, "chester", 50, 5, 46500, 4650],
  ];
  for (const [n, clave, unidades, bultos, porBulto, porUnidad] of esperado) {
    const x = fila(n);
    assert.equal(x.producto?.productoId, M910.productos[clave].baseId, `renglón ${n}: el producto, por código del proveedor`);
    assert.equal(x.cantidadEnUnidades, unidades, `renglón ${n}: unidades`);
    assert.equal(x.cantidadEnBultos, bultos, `renglón ${n}: bultos`);
    assert.equal(x.costoPorBulto, porBulto, `renglón ${n}: costo por bulto`);
    assert.equal(x.costoPorUnidad, porUnidad, `renglón ${n}: costo por unidad`);
    assert.equal(x.factor.unidadesPorBultoDeLaFicha, M910.productos[clave].factor);
  }
  // El que no tiene código ni nombre parecido llega marcado, sin bloquear.
  assert.equal(fila(6).producto, null);
  assert.deepEqual(r.pendientes.map((p) => p.renglon), [6]);
  assert.ok(r.pendientes[0].motivos.includes("SIN_PRODUCTO"));
  // Lo que se va a recibir, a su costo, da la factura: 50×8.700 + 5×17.400 +
  // 3×11.500 + 25×18.000 + 5×46.500 = 1.239.000, más los $187.500 del pendiente.
  const recibido = esperado.reduce((a, [n]) => a + fila(n).cantidadEnBultos * fila(n).costoPorBulto, 0);
  assert.equal(recibido + 187500, 1426500, "el total cierra contra la factura, no ×10 ni ×25 como el #910");

  // Nada de efectos antes de confirmar.
  assert.deepEqual(await loQueNoSeTocaAlPreparar(), antes);
  const pedidoDb = await db.pedidoProveedor.findUnique({ where: { id: r.recepcion.pedidoId } });
  assert.equal(pedidoDb.estado, "ENVIADO");
  assert.equal(pedidoDb.nacidoDeFactura, true);
  const comprobante = await db.comprobanteProveedor.findUnique({ where: { id: r.recepcion.comprobanteId } });
  assert.equal(comprobante.modeloLectura, "mcp");
  assert.equal(comprobante.estado, "CARGADO");
  assert.equal(comprobante.confirmadoEn, null);
});

test("preparar_recepcion_factura: la carga desde el ERP sigue consultando a la IA, y la prueba de red lo ve", async () => {
  // La contracara del candado de arriba, con la misma trampa: el mismo
  // procesamiento con `conIa: true` —lo que hace la ruta de leer— sale a
  // Gemini por el renglón dudoso. Si la trampa no viera esta llamada, el
  // "ninguna llamada" de arriba no probaría nada.
  const { procesarLoGuardado } = await import("@/lib/compras-proveedor/comprobante/guardarLaLectura.js");
  const comprobante = await db.comprobanteProveedor.findUnique({ where: { id: preparada910.recepcion.comprobanteId } });
  const grupo = await db.grupo.findUniqueOrThrow({ where: { nombre: "Grupo Base" } });
  const claveAntes = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = "clave-de-prueba";
  try {
    const { urls } = await llamadasDeRed(
      () => procesarLoGuardado(prismaApp, { comprobante, grupoId: grupo.id, localId: F.dep.id, conIa: true }),
      { esperaMs: 15000, hasta: (u) => u.includes("generativelanguage") }
    );
    assert.ok(urls.some((u) => u.includes("generativelanguage")), `la carga desde el ERP no consultó a Gemini: ${urls.join(", ")}`);
  } finally {
    if (claveAntes === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = claveAntes;
  }
});

test("preparar_recepcion_factura: confirmar con un renglón sin producto se rechaza y no mueve nada", async () => {
  const antes = await loQueNoSeTocaAlPreparar();
  const cookie = await entrar(F.uAdmin);
  const contexto = `erpazul_contexto_activo=${encodeURIComponent(JSON.stringify({ localId: F.dep.id, esDeposito: true }))}`;
  const pedidoId = preparada910.recepcion.pedidoId;
  const res = await recibirRuta.POST(
    pedido(`/api/compras-proveedor/recibir/${pedidoId}`, { metodo: "POST", headers: { cookie: `${cookie}; ${contexto}` }, cuerpo: CIERRE_SIN_PAGO }),
    { params: Promise.resolve({ id: String(pedidoId) }) }
  );
  const datos = await json(res);
  assert.equal(res.status, 409, JSON.stringify(datos));
  assert.deepEqual(datos.renglonesSinProducto.map((x) => x.orden), [6]);
  assert.deepEqual(await loQueNoSeTocaAlPreparar(), antes);
  assert.equal((await db.pedidoProveedor.findUnique({ where: { id: pedidoId } })).estado, "ENVIADO");
});

test("preparar_recepcion_factura: el reintento devuelve la misma recepción, y la segunda llamada resuelve el pendiente y lo guarda en el motor de macheo", async () => {
  const conPv = datos910;
  const pedidosAntes = await db.pedidoProveedor.count({ where: { proveedorId: M910.prov.id } });
  const papelesAntes = await db.comprobanteProveedor.count({ where: { proveedorId: M910.prov.id } });

  const otra = datosDe(await herramienta(eAdmin.tokens.access_token, "preparar_recepcion_factura", conPv));
  assert.equal(otra.yaEstaba, true);
  assert.equal(otra.recepcionNueva, false);
  assert.equal(otra.numero, datos910.numero);
  assert.equal(otra.recepcion.pedidoId, preparada910.recepcion.pedidoId);
  assert.equal(await db.pedidoProveedor.count({ where: { proveedorId: M910.prov.id } }), pedidosAntes, "el reintento no crea otro pedido");
  assert.equal(await db.comprobanteProveedor.count({ where: { proveedorId: M910.prov.id } }), papelesAntes, "ni otro papel");

  const resuelta = datosDe(
    await herramienta(eAdmin.tokens.access_token, "preparar_recepcion_factura", { ...conPv, resoluciones: [{ renglon: 6, productoId: M910.productos.pacha.baseId }] })
  );
  const pacha = resuelta.renglones.find((x) => x.renglon === 6);
  assert.equal(pacha.producto?.productoId, M910.productos.pacha.baseId);
  assert.equal(pacha.cantidadEnUnidades, 30, "30 unidades sueltas a $6.250: el precio dice unidad");
  assert.equal(pacha.cantidadEnBultos, 6);
  assert.equal(pacha.costoPorBulto, 31250);
  assert.equal(resuelta.pendientes.filter((p) => p.motivos.includes("SIN_PRODUCTO")).length, 0);
  assert.equal(await db.pedidoProveedor.count({ where: { proveedorId: M910.prov.id } }), pedidosAntes);
  // El vínculo queda en el motor único, para la próxima factura y las listas.
  const vinculo = await db.productoCodigoProveedor.findFirst({ where: { proveedorId: M910.prov.id, productoBaseId: M910.productos.pacha.baseId } });
  assert.ok(vinculo, "el vínculo elegido no quedó guardado en el motor de macheo");
});

test("preparar_recepcion_factura: una factura que no cierra no prepara nada y dice dónde", async () => {
  const pedidosAntes = await db.pedidoProveedor.count({ where: { proveedorId: M910.prov.id } });
  const papelesAntes = await db.comprobanteProveedor.count({ where: { proveedorId: M910.prov.id } });
  // El error del #910 llevado a la factura: el importe del renglón leído diez
  // veces más grande. La cantidad por el precio no da ese importe, y eso es lo
  // que se señala para releer.
  const mal = factura910();
  mal.renglones[0] = { ...mal.renglones[0], subtotal: 4350000 };
  const r = await herramienta(eAdmin.tokens.access_token, "preparar_recepcion_factura", mal);
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /no cierra por 3915000/);
  assert.match(r.content[0].text, /el renglón 1,/);
  assert.equal(await db.pedidoProveedor.count({ where: { proveedorId: M910.prov.id } }), pedidosAntes, "no se creó ningún pedido");
  assert.equal(await db.comprobanteProveedor.count({ where: { proveedorId: M910.prov.id } }), papelesAntes, "ni ningún papel");
});

test("preparar_recepcion_factura: con todo resuelto, se confirma por el camino de siempre y recién ahí entra el stock", async () => {
  const cookie = await entrar(F.uAdmin);
  const contexto = `erpazul_contexto_activo=${encodeURIComponent(JSON.stringify({ localId: F.dep.id, esDeposito: true }))}`;
  const pedidoId = preparada910.recepcion.pedidoId;
  const stockAntes = (await loQueNoSeTocaAlPreparar()).stock;
  // Lo contado, como lo manda la pantalla: lo que dice cada línea del pedido.
  const detalles = await db.pedidoProveedorDetalle.findMany({ where: { pedidoId } });
  const recibidos = Object.fromEntries(detalles.map((d) => [d.id, Number(d.cantidad)]));
  const res = await recibirRuta.POST(
    pedido(`/api/compras-proveedor/recibir/${pedidoId}`, { metodo: "POST", headers: { cookie: `${cookie}; ${contexto}` }, cuerpo: { ...CIERRE_SIN_PAGO, recibidos } }),
    { params: Promise.resolve({ id: String(pedidoId) }) }
  );
  const datos = await json(res);
  assert.equal(res.status, 200, JSON.stringify(datos));
  // El stock cuenta unidades: 500, 125, 75, 250, 50 y 30 sobre los 4 que
  // había, que es lo que trae la factura. Ni el factor aplicado dos veces
  // (5.000 Dover) ni las unidades tomadas por bultos (50 bultos de Chester).
  assert.deepEqual(
    (await loQueNoSeTocaAlPreparar()).stock,
    stockAntes.map((s, i) => s + [500, 125, 75, 250, 50, 30][i]),
    "confirmar mete en el stock lo de la factura"
  );
});

test("preparar_recepcion_factura: confirmada la recepción, reintentar la misma factura se rechaza", async () => {
  const pedidoDb = await db.pedidoProveedor.findUnique({ where: { id: preparada910.recepcion.pedidoId } });
  assert.equal(pedidoDb.estado, "RECIBIDO", "la prueba de arriba tenía que confirmar la recepción");
  const r = await herramienta(eAdmin.tokens.access_token, "preparar_recepcion_factura", datos910);
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /ya se confirmó/);
});

// ── UN PAPEL SIN NÚMERO ────────────────────────────────────────────────────
//
// Presupuestos, remitos internos, compras informales. El número queda null
// —nunca uno inventado— y el duplicado se controla por la huella del papel.

/** El #910 sin número, el 5 de diciembre. Sin `numero`: la clave no viaja. */
const sinNumero = (extra = {}) => {
  const { numero: _sinNumero, ...resto } = factura910({ fecha: "2026-12-05" });
  return { ...resto, ...extra };
};
/** El mismo papel otra vez: renglones al revés, con otros espacios y mayúsculas. */
const mismoPapelDesordenado = (d) => ({
  ...d,
  tipo: ` ${d.tipo.toLowerCase()} `,
  renglones: [...d.renglones].reverse().map((r) => ({ ...r, descripcion: `  ${r.descripcion.toLowerCase().replace(/ /g, "   ")} ` })),
});
const papelesDe910 = () => db.comprobanteProveedor.count({ where: { proveedorId: M910.prov.id } });
const pedidosDe910 = () => db.pedidoProveedor.count({ where: { proveedorId: M910.prov.id } });
let sinNumeroPreparada = null;

test("sin número: queda null, nunca un número inventado, se ve como su pedido y no toca stock, costos ni deudas", async () => {
  const antes = await loQueNoSeTocaAlPreparar();
  const r = datosDe(await herramienta(eAdmin.tokens.access_token, "preparar_recepcion_factura", sinNumero()));
  sinNumeroPreparada = r;
  assert.equal(r.preparada, true);
  assert.equal(r.recepcionNueva, true);
  assert.equal(r.numero, null);
  assert.equal(r.usoNumeroDelPapel, false);
  assert.equal(r.identificadorInterno, `Pedido #${r.recepcion.pedidoId}`);
  assert.match(r.mensaje, new RegExp(`Sin número en el papel: queda sin número y se identifica como Pedido #${r.recepcion.pedidoId}\\.`));
  assert.doesNotMatch(JSON.stringify(r), /\d{4}-\d{8}/, "ningún número de comprobante en la respuesta");
  assert.equal(r.totales.papel, 1426500);

  const c = await db.comprobanteProveedor.findUnique({ where: { id: r.recepcion.comprobanteId } });
  assert.equal(c.numero, null, "el número queda vacío en la base");
  assert.equal(c.puntoVenta, null);
  assert.match(c.huella, /^[0-9a-f]{64}$/, "la huella se guarda con la recepción");
  assert.equal(c.estado, "CARGADO");
  assert.deepEqual(await loQueNoSeTocaAlPreparar(), antes);
});

test("sin número: el mismo papel reintentado, desordenado y con otros espacios y mayúsculas, devuelve la misma recepción", async () => {
  const [papeles, pedidos] = [await papelesDe910(), await pedidosDe910()];
  const r = datosDe(await herramienta(eAdmin.tokens.access_token, "preparar_recepcion_factura", mismoPapelDesordenado(sinNumero())));
  assert.equal(r.yaEstaba, true);
  assert.equal(r.recepcionNueva, false);
  assert.equal(r.numero, null);
  assert.equal(r.recepcion.pedidoId, sinNumeroPreparada.recepcion.pedidoId);
  assert.match(r.mensaje, /^Era una recepción que ya estaba preparada/);
  assert.equal(await papelesDe910(), papeles, "no se creó otro papel");
  assert.equal(await pedidosDe910(), pedidos, "ni otro pedido");
});

test("sin número: dos compras distintas del mismo proveedor el mismo día entran las dos", async () => {
  const papeles = await papelesDe910();
  // Otra compra: 40 Chester en vez de 50.
  const otra = sinNumero();
  otra.renglones[4] = { ...otra.renglones[4], cantidad: 40, subtotal: 186000 };
  otra.total = 1426500 - 46500;
  const r = datosDe(await herramienta(eAdmin.tokens.access_token, "preparar_recepcion_factura", otra));
  assert.equal(r.recepcionNueva, true);
  assert.notEqual(r.recepcion.pedidoId, sinNumeroPreparada.recepcion.pedidoId);
  assert.equal(await papelesDe910(), papeles + 1);
});

test("sin número: el mismo contenido con esOtraCompra entra como recepción nueva", async () => {
  const papeles = await papelesDe910();
  const r = datosDe(await herramienta(eAdmin.tokens.access_token, "preparar_recepcion_factura", sinNumero({ esOtraCompra: true })));
  assert.equal(r.recepcionNueva, true);
  assert.equal(r.numero, null);
  assert.notEqual(r.recepcion.pedidoId, sinNumeroPreparada.recepcion.pedidoId);
  assert.equal(await papelesDe910(), papeles + 1);
  const [a, b] = await db.comprobanteProveedor.findMany({ where: { id: { in: [sinNumeroPreparada.recepcion.comprobanteId, r.recepcion.comprobanteId] } } });
  assert.equal(a.huella, b.huella, "la misma huella, dos compras");
});

test("sin número: confirmada la recepción, el mismo papel se rechaza como duplicado", async () => {
  // Un papel propio para esta prueba: 20 OCB en vez de 5.
  const papel = sinNumero();
  papel.renglones[1] = { ...papel.renglones[1], cantidad: 20, subtotal: 348000 };
  papel.total = 1426500 + 261000;
  let r = datosDe(await herramienta(eAdmin.tokens.access_token, "preparar_recepcion_factura", papel));
  assert.equal(r.recepcionNueva, true);
  const sinProducto = r.pendientes.filter((p) => p.motivos.includes("SIN_PRODUCTO"));
  if (sinProducto.length) {
    r = datosDe(
      await herramienta(eAdmin.tokens.access_token, "preparar_recepcion_factura", {
        ...papel,
        resoluciones: sinProducto.map((p) => ({ renglon: p.renglon, productoId: M910.productos.pacha.baseId })),
      })
    );
  }
  const pedidoId = r.recepcion.pedidoId;
  const cookie = await entrar(F.uAdmin);
  const contexto = `erpazul_contexto_activo=${encodeURIComponent(JSON.stringify({ localId: F.dep.id, esDeposito: true }))}`;
  const detalles = await db.pedidoProveedorDetalle.findMany({ where: { pedidoId } });
  const recibidos = Object.fromEntries(detalles.map((d) => [d.id, Number(d.cantidad)]));
  const res = await recibirRuta.POST(
    pedido(`/api/compras-proveedor/recibir/${pedidoId}`, { metodo: "POST", headers: { cookie: `${cookie}; ${contexto}` }, cuerpo: { ...CIERRE_SIN_PAGO, recibidos } }),
    { params: Promise.resolve({ id: String(pedidoId) }) }
  );
  assert.equal(res.status, 200, JSON.stringify(await json(res.clone())));
  assert.equal((await db.pedidoProveedor.findUnique({ where: { id: pedidoId } })).estado, "RECIBIDO");

  const papeles = await papelesDe910();
  const otraVez = await herramienta(eAdmin.tokens.access_token, "preparar_recepcion_factura", mismoPapelDesordenado(papel));
  assert.equal(otraVez.isError, true);
  assert.match(otraVez.content[0].text, /sin número/);
  assert.match(otraVez.content[0].text, /ya se confirmó/);
  assert.equal(await papelesDe910(), papeles, "no se preparó otra");
});

// ── UN NÚMERO QUE NO ES FISCAL ─────────────────────────────────────────────
//
// Presupuestos y remitos traen su propio número ("N° 456"): se usa tal cual y
// con él se controla el duplicado (proveedor + tipo + número normalizado).

const conNumeroPropio = (numero, extra = {}) => ({ ...sinNumero({ fecha: "2026-12-06" }), numero, ...extra });
let numeroPropio = null;

test("número no fiscal: 'N° 456' se acepta y se guarda tal cual, sin huella", async () => {
  const r = datosDe(await herramienta(eAdmin.tokens.access_token, "preparar_recepcion_factura", conNumeroPropio("  N° 456 ")));
  numeroPropio = r;
  assert.equal(r.preparada, true);
  assert.equal(r.recepcionNueva, true);
  assert.equal(r.numero, "N° 456", "tal cual, recortando solo los bordes");
  assert.equal(r.usoNumeroDelPapel, true);
  assert.match(r.mensaje, /Con el número del papel N° 456\./);
  const c = await db.comprobanteProveedor.findUnique({ where: { id: r.recepcion.comprobanteId } });
  assert.equal(c.numero, "N° 456");
  assert.equal(c.puntoVenta, null, "no se inventa un punto de venta");
  assert.equal(c.tipo, "B");
  assert.equal(c.huella, null, "con número no hay huella");
});

test("número no fiscal: '456' del mismo proveedor y tipo es el mismo papel y no duplica", async () => {
  const [papeles, pedidos] = [await papelesDe910(), await pedidosDe910()];
  // Otro contenido a propósito: lo que lo reconoce es el número, no la huella.
  const otraVez = conNumeroPropio("456");
  otraVez.renglones = [...otraVez.renglones].reverse();
  const r = datosDe(await herramienta(eAdmin.tokens.access_token, "preparar_recepcion_factura", otraVez));
  assert.equal(r.yaEstaba, true);
  assert.equal(r.recepcionNueva, false);
  assert.equal(r.recepcion.pedidoId, numeroPropio.recepcion.pedidoId);
  assert.equal(await papelesDe910(), papeles, "no se creó otro papel");
  assert.equal(await pedidosDe910(), pedidos, "ni otro pedido");
});

test("número no fiscal: el mismo número de otro proveedor es otro papel", async () => {
  const otroProveedor = await db.proveedor.create({ data: { nombre: `Otro proveedor ${SUFIJO}`, creadoEnLocalId: F.dep.id } });
  const r = datosDe(
    await herramienta(eAdmin.tokens.access_token, "preparar_recepcion_factura", conNumeroPropio("N° 456", { proveedorId: otroProveedor.id }))
  );
  assert.equal(r.recepcionNueva, true);
  assert.equal(r.numero, "N° 456");
  assert.notEqual(r.recepcion.pedidoId, numeroPropio.recepcion.pedidoId);
  assert.equal(await db.comprobanteProveedor.count({ where: { proveedorId: otroProveedor.id } }), 1);
});

// ── DIVIDIR UN RENGLÓN: EL #915 ────────────────────────────────────────────
//
// Recepción #915 Colombres: el papel dice 84 "Skyy saborizados" a $8.600
// ($722.400) y llegaron 36 Raspberry, 36 Cosmic y 12 Jungle. El código del
// proveedor estaba vinculado solo a Raspberry: es el vínculo que la división
// tiene que convertir en surtido.

const M915 = await (async () => {
  const grupo = await db.grupo.findUniqueOrThrow({ where: { nombre: "Grupo Base" } });
  const prov = await db.proveedor.create({ data: { nombre: `Colombres MCP ${SUFIJO}`, creadoEnLocalId: F.dep.id } });
  const fichas = [
    { clave: "raspberry", nombre: `Skyy Raspberry ${SUFIJO}`, factor: 12, costo: 103200 },
    // A $7.500 la unidad: el papel la trae un 14,7 % más cara y se marca.
    { clave: "cosmic", nombre: `Skyy Cosmic ${SUFIJO}`, factor: 12, costo: 90000 },
    { clave: "jungle", nombre: `Skyy Jungle ${SUFIJO}`, factor: 12, costo: 103200 },
  ];
  const productos = {};
  for (const f of fichas) {
    const base = await db.productoBase.create({
      data: {
        grupoId: grupo.id, creadoEnLocalId: F.dep.id, nombre: f.nombre, precio_costo: f.costo, precio_venta: f.costo * 1.5,
        unidad_medida: "pack", factor_pack: f.factor, modoCompraProveedor: "BULTO", proveedor_id: prov.id,
      },
    });
    const pl = await db.productoLocal.create({ data: { localId: F.dep.id, baseId: base.id, precio_costo: f.costo, precio_venta: f.costo * 1.5 } });
    await db.stockLocal.create({ data: { localId: F.dep.id, productoId: pl.id, cantidad: 2 } });
    productos[f.clave] = { ...f, baseId: base.id, plId: pl.id };
  }
  const codigo = `SKY${SUFIJO}`;
  const vinculo = await db.productoCodigoProveedor.create({
    data: { grupoId: grupo.id, productoBaseId: productos.raspberry.baseId, proveedorId: prov.id, codigoInterno: codigo, descripcionProveedor: "SKYY SABORIZADOS" },
  });
  return { grupo, prov, productos, codigo, vinculoId: vinculo.id };
})();

const factura915 = () => ({
  proveedorId: M915.prov.id, tipo: "B", numero: `0009-${String(randomBytes(3).readUIntBE(0, 3)).padStart(8, "0").slice(-8)}`,
  fecha: "2026-12-04", total: 722400, localId: F.dep.id,
  renglones: [{ codigoProveedor: M915.codigo, descripcion: "SKYY SABORIZADOS", cantidad: 84, enQueViene: "unidad", precioUnitario: 8600, subtotal: 722400 }],
});
const SKYY = () => [
  { productoId: M915.productos.raspberry.baseId, cantidad: 36 },
  { productoId: M915.productos.cosmic.baseId, cantidad: 36 },
  { productoId: M915.productos.jungle.baseId, cantidad: 12 },
];

/** Lo que dividir no puede tocar: stock, costos, deudas, plata y movimientos. */
async function loQueNoSeTocaAlDividir() {
  const ps = Object.values(M915.productos);
  const n = async (tabla) => (await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "${tabla}"`))[0].n;
  return {
    stock: (await db.stockLocal.findMany({ where: { productoId: { in: ps.map((p) => p.plId) } }, orderBy: { id: "asc" } })).map((s) => Number(s.cantidad)),
    costosBase: (await db.productoBase.findMany({ where: { id: { in: ps.map((p) => p.baseId) } }, orderBy: { id: "asc" } })).map((b) => Number(b.precio_costo)),
    costosLocal: (await db.productoLocal.findMany({ where: { id: { in: ps.map((p) => p.plId) } }, orderBy: { id: "asc" } })).map((b) => Number(b.precio_costo)),
    movimientosStock: await n("MovimientoStock"),
    cuentasPorPagar: await n("CuentaPorPagarProveedor"),
    pagos: await n("PagoProveedor"),
    caja: await n("CajaMovimiento"),
  };
}

/** Cómo está la recepción por dentro: los renglones, las líneas del pedido, los vínculos y el surtido. */
async function estadoDeLaRecepcion(r) {
  const sinFechas = ({ id: _i, createdAt: _c, updatedAt: _u, pedidoId: _p, ...resto }) =>
    JSON.parse(JSON.stringify(resto));
  return {
    renglones: (await db.comprobanteLinea.findMany({ where: { comprobanteId: r.recepcion.comprobanteId }, orderBy: { id: "asc" } })).map((l) =>
      JSON.parse(JSON.stringify(l))
    ),
    detalles: (await db.pedidoProveedorDetalle.findMany({ where: { pedidoId: r.recepcion.pedidoId }, orderBy: { productoLocalId: "asc" } })).map(sinFechas),
    vinculos: (await db.productoCodigoProveedor.findMany({ where: { proveedorId: M915.prov.id }, orderBy: { id: "asc" } })).map((v) => [v.id, v.activo]),
    surtidos: await db.codigoProveedorSurtido.count({ where: { proveedorId: M915.prov.id } }),
  };
}

const dividirRuta = await import("@/app/api/compras-proveedor/comprobantes/dividir-renglon/route.js");
const { dividirRenglon } = await import("@/lib/compras-proveedor/recepcion/dividirRenglon.js");
// El mismo papel para el reintento.
const datos915 = factura915();
let r915 = null;
let renglon915 = null;
let antesDeDividir = null;
let divididaPorMcp = null;
let siguiente915 = null;

test("#915: preparada la factura, el renglón entra entero, atado a Raspberry por el vínculo exclusivo", async () => {
  r915 = datosDe(await herramienta(eAdmin.tokens.access_token, "preparar_recepcion_factura", datos915));
  assert.equal(r915.preparada, true);
  assert.equal(r915.renglones.length, 1);
  renglon915 = r915.renglones[0];
  assert.equal(renglon915.producto?.productoId, M915.productos.raspberry.baseId);
  assert.equal(renglon915.cantidadEnUnidades, 84);
  assert.equal(renglon915.subtotalDelPapel, 722400);
  assert.ok(renglon915.lineaId > 0);
  antesDeDividir = await estadoDeLaRecepcion(r915);
});

test("#915: cantidades que no suman: se rechaza diciendo por cuánto, y no cambia nada", async () => {
  const antes = await loQueNoSeTocaAlDividir();
  const partes = SKYY();
  partes[2] = { ...partes[2], cantidad: 10 };
  const r = await herramienta(eAdmin.tokens.access_token, "dividir_renglon_recepcion", { lineaId: renglon915.lineaId, partes, localId: F.dep.id });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /faltan 2/);
  assert.match(r.content[0].text, /No se cambió nada/);
  assert.deepEqual(await estadoDeLaRecepcion(r915), antesDeDividir);
  assert.deepEqual(await loQueNoSeTocaAlDividir(), antes);
});

test("#915: importes que no suman: se rechaza diciendo por cuánto, y no cambia nada", async () => {
  const antes = await loQueNoSeTocaAlDividir();
  const [a, b, c] = SKYY();
  const partes = [{ ...a, importe: 309600 }, { ...b, importe: 309600 }, { ...c, importe: 100000 }];
  const r = await herramienta(eAdmin.tokens.access_token, "dividir_renglon_recepcion", { lineaId: renglon915.lineaId, partes, localId: F.dep.id });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /faltan \$3\.200,00/);
  assert.deepEqual(await estadoDeLaRecepcion(r915), antesDeDividir);
  assert.deepEqual(await loQueNoSeTocaAlDividir(), antes);
});

/** La ruta de dividir, como la llama la hoja de la pantalla. */
async function dividirPorLaPantalla(cuerpo, metodo = "POST") {
  const cookie = await entrar(F.uAdmin);
  const contexto = `erpazul_contexto_activo=${encodeURIComponent(JSON.stringify({ localId: F.dep.id, esDeposito: true }))}`;
  const res = await dividirRuta[metodo](
    pedido("/api/compras-proveedor/comprobantes/dividir-renglon", { metodo, headers: { cookie: `${cookie}; ${contexto}` }, cuerpo })
  );
  return { status: res.status, datos: await json(res) };
}

const conciliacionRuta = await import("@/app/api/compras-proveedor/conciliacion/[pedidoId]/route.js");

/** Las filas de Recibir mercadería, como las manda la ruta que lee la pantalla. */
async function filasDeLaPantalla(pedidoId) {
  const cookie = await entrar(F.uAdmin);
  const contexto = `erpazul_contexto_activo=${encodeURIComponent(JSON.stringify({ localId: F.dep.id, esDeposito: true }))}`;
  const res = await conciliacionRuta.GET(
    pedido(`/api/compras-proveedor/conciliacion/${pedidoId}`, { headers: { cookie: `${cookie}; ${contexto}` } }),
    { params: Promise.resolve({ pedidoId: String(pedidoId) }) }
  );
  const d = await json(res);
  assert.equal(res.status, 200, JSON.stringify(d));
  return (d.grupos ?? []).flatMap((g) => g.filas ?? []);
}

// ── EL FIXTURE DE LA PANTALLA SALE DE ACÁ, NO SE ESCRIBE A MANO ────────────
//
// Los candados de la hoja y de la lista (`components/compras-proveedor/
// dividirRenglon915.test.mjs`) montan la pantalla con lo que contestan el motor
// y la ruta de la conciliación en esta corrida. Se juntan acá y, con
// `REGENERAR_FIXTURE_915=1`, se escriben en `dividirSkyy915.fixture.json`.
const FIXTURE_915 = {};

test("#915: la vista previa de la hoja no escribe nada y dice si cierra, con el texto del control", async () => {
  const antes = await loQueNoSeTocaAlDividir();
  FIXTURE_915.filaDelRenglon = (await filasDeLaPantalla(r915.recepcion.pedidoId)).find((f) => f.lineaId === renglon915.lineaId);
  assert.ok(FIXTURE_915.filaDelRenglon?.correccionDelPapel, "el renglón sin dividir, con su papel sin confirmar");
  // Lo que pide la hoja al abrir sobre ese renglón: el producto que tenía, sin unidades todavía.
  FIXTURE_915.vistaAlAbrir = (
    await dividirPorLaPantalla({ soloVer: true, lineaId: renglon915.lineaId, partes: [{ productoId: M915.productos.raspberry.baseId, cantidad: 0 }] })
  ).datos;
  assert.equal(FIXTURE_915.vistaAlAbrir.renglonDelPapel.cantidadEnUnidades, 84);
  assert.equal(FIXTURE_915.vistaAlAbrir.renglonDelPapel.precioPorUnidad, 8600);
  const cierra = await dividirPorLaPantalla({ soloVer: true, lineaId: renglon915.lineaId, partes: SKYY() });
  FIXTURE_915.vistaQueCierra = cierra.datos;
  assert.equal(cierra.status, 200, JSON.stringify(cierra.datos));
  const d = cierra.datos;
  assert.equal(d.simulacion, true);
  assert.equal(d.sePuedeGuardar, true);
  assert.equal(d.suma.cierra, true);
  assert.deepEqual(d.suma.control, {
    unidades: { cierra: true, texto: "84 de 84" },
    importe: { cierra: true, texto: "$722.400,00 de $722.400,00" },
  });
  assert.deepEqual(d.partes.map((x) => x.importe), [309600, 309600, 103200]);
  assert.deepEqual(d.partes.map((x) => x.cantidadEnBultos), [3, 3, 1]);
  assert.equal(d.filas.length, 3, "una fila de la pantalla por parte");
  assert.deepEqual(d.filas.map((f) => f.divididaDeId), [renglon915.lineaId, renglon915.lineaId, renglon915.lineaId]);
  assert.deepEqual(d.filas.map((f) => f.productoBaseId), SKYY().map((p) => p.productoId), "en el orden en que se pidieron");

  const partes = SKYY();
  partes[2] = { ...partes[2], cantidad: 10 };
  const noCierra = await dividirPorLaPantalla({ soloVer: true, lineaId: renglon915.lineaId, partes });
  FIXTURE_915.vistaQueNoCierra = noCierra.datos;
  assert.equal(noCierra.status, 200, JSON.stringify(noCierra.datos));
  assert.equal(noCierra.datos.sePuedeGuardar, false);
  assert.match(noCierra.datos.porque, /faltan 2/);
  assert.deepEqual(noCierra.datos.suma.control, {
    unidades: { cierra: false, texto: "Faltan 2 (82 de 84)" },
    importe: { cierra: false, texto: "Faltan $17.200,00" },
  });
  assert.deepEqual(noCierra.datos.partes.map((x) => x.importe), [309600, 309600, 86000], "sin repartir el redondeo");
  assert.equal(noCierra.datos.filas.length, 3, "las partes se ven aunque no cierre");

  assert.deepEqual(await estadoDeLaRecepcion(r915), antesDeDividir, "la vista previa no escribió nada");
  assert.deepEqual(await loQueNoSeTocaAlDividir(), antes);
});

test("#915: 84 a $8.600 → 36 + 36 + 12, cada parte con su factor, $309.600 + $309.600 + $103.200 = $722.400, y el papel sigue cerrando", async () => {
  const antes = await loQueNoSeTocaAlDividir();
  const d = datosDe(
    await herramienta(eAdmin.tokens.access_token, "dividir_renglon_recepcion", { lineaId: renglon915.lineaId, partes: SKYY(), localId: F.dep.id })
  );
  divididaPorMcp = d;
  assert.equal(d.ok, true);
  assert.equal(d.reemplazoUnaDivision, false);
  // La Bitácora (tanda 3): una fila "dividir", por el MCP, con el alta del surtido.
  const fila = await db.auditoriaBitacora.findFirst({
    where: { accion: "comprobante.dividir_renglon", entidadId: String(r915.recepcion.comprobanteId) },
    orderBy: { id: "desc" },
  });
  assert.equal(fila?.origen, "MCP");
  assert.equal(fila.cambios[0].partesCreadas.length, 3);
  assert.ok(fila.cambios[0].surtido?.alta?.candidatos?.length === 3, JSON.stringify(fila.cambios[0].surtido));
  assert.match(d.link, new RegExp(`/modulos/compras-proveedor/${r915.recepcion.pedidoId}$`));
  const p = M915.productos;
  const parte = (base) => d.partes.find((x) => x.producto?.productoId === base);
  const esperado = [
    // producto, unidades, bultos, factor, costo por unidad, por bulto, importe
    [p.raspberry, 36, 3, 12, 8600, 103200, 309600],
    [p.cosmic, 36, 3, 12, 8600, 103200, 309600],
    [p.jungle, 12, 1, 12, 8600, 103200, 103200],
  ];
  assert.equal(d.partes.length, 3);
  for (const [prod, unidades, bultos, factor, porUnidad, porBulto, importe] of esperado) {
    const x = parte(prod.baseId);
    assert.ok(x, prod.nombre);
    assert.equal(x.cantidadEnUnidades, unidades, `${prod.nombre}: unidades`);
    assert.equal(x.cantidadEnBultos, bultos, `${prod.nombre}: bultos, con SU factor`);
    assert.equal(x.factor, factor, `${prod.nombre}: factor`);
    assert.equal(x.costoPorUnidad, porUnidad, `${prod.nombre}: costo por unidad`);
    assert.equal(x.costoPorBulto, porBulto, `${prod.nombre}: costo por bulto`);
    assert.equal(x.importe, importe, `${prod.nombre}: importe`);
  }
  // La decisión de precio de siempre: Cosmic viene un 14,7 % más cara que en el ERP.
  assert.ok(parte(p.cosmic.baseId).diferenciaContraElErpPct > 10, JSON.stringify(parte(p.cosmic.baseId)));
  assert.equal(parte(p.raspberry.baseId).diferenciaContraElErpPct, 0);
  assert.deepEqual(d.suma, {
    unidades: 84, importe: 722400, contraElRenglon: { unidades: 0, importe: 0 }, cierra: true,
    control: { unidades: { cierra: true, texto: "84 de 84" }, importe: { cierra: true, texto: "$722.400,00 de $722.400,00" } },
  });
  assert.equal(d.renglonDelPapel.descripcion, "SKYY SABORIZADOS");
  assert.equal(d.renglonDelPapel.codigoProveedor, M915.codigo);

  // El renglón del papel se queda, marcado como dividido, y las partes lo nombran.
  const lineas = await db.comprobanteLinea.findMany({ where: { comprobanteId: r915.recepcion.comprobanteId }, orderBy: { id: "asc" } });
  const original = lineas.find((l) => l.id === renglon915.lineaId);
  assert.ok(original.divididoEn, "el original queda marcado como dividido");
  assert.equal(Number(original.subtotalImpreso), 722400);
  const partes = lineas.filter((l) => l.divididaDeId === original.id);
  assert.equal(partes.length, 3);
  for (const l of partes) {
    assert.equal(l.renglonOriginal.descripcion, "SKYY SABORIZADOS");
    assert.equal(l.renglonOriginal.codigoProveedor, M915.codigo);
    assert.equal(l.renglonOriginal.cantidad, 84);
    assert.equal(l.renglonOriginal.subtotal, 722400);
  }
  // El comprobante sigue cerrando contra el papel: lo vigente suma el total.
  const c = await db.comprobanteProveedor.findUnique({ where: { id: r915.recepcion.comprobanteId } });
  assert.equal(c.estado, "CARGADO");
  assert.equal(Number(c.totalLeido), 722400);
  assert.equal(partes.reduce((s, l) => s + Number(l.subtotalImpreso), 0), Number(c.totalLeido));
  // El reintento de la misma factura ve las partes, no el renglón entero.
  const otraVez = datosDe(await herramienta(eAdmin.tokens.access_token, "preparar_recepcion_factura", datos915));
  assert.equal(otraVez.yaEstaba, true);
  assert.deepEqual(otraVez.renglones.map((x) => x.parteDe?.lineaId), [original.id, original.id, original.id]);
  assert.equal(otraVez.renglones.reduce((s, x) => s + x.subtotalDelPapel, 0), 722400);
  assert.equal(otraVez.pendientes.filter((x) => x.motivos.includes("SIN_PRODUCTO")).length, 0);

  // Una línea del pedido por parte, y ningún efecto antes de confirmar.
  const detalles = await db.pedidoProveedorDetalle.findMany({ where: { pedidoId: r915.recepcion.pedidoId } });
  assert.deepEqual(detalles.map((x) => x.productoLocalId).sort(), [p.raspberry.plId, p.cosmic.plId, p.jungle.plId].sort());
  assert.deepEqual(await loQueNoSeTocaAlDividir(), antes);
  assert.equal((await db.pedidoProveedor.findUnique({ where: { id: r915.recepcion.pedidoId } })).estado, "ENVIADO");

  // El código queda como surtido, y el vínculo exclusivo con Raspberry se da de baja.
  const surtido = await db.codigoProveedorSurtido.findFirst({ where: { proveedorId: M915.prov.id } });
  assert.deepEqual([...surtido.candidatos].sort(), [p.raspberry.baseId, p.cosmic.baseId, p.jungle.baseId].sort());
  assert.equal((await db.productoCodigoProveedor.findUnique({ where: { id: M915.vinculoId } })).activo, false);
});

test("#915: lo que mostró la vista previa es lo que muestra la recepción con la división guardada", async () => {
  const { renglonesDeLaTarjeta } = await import("@/lib/compras-proveedor/tarjetaDeRecepcion.js");
  const { cargarConciliacion } = await import("@/lib/compras-proveedor/comprobante/conciliacionDelPedido.js");
  const vista = (await dividirPorLaPantalla({ soloVer: true, lineaId: renglon915.lineaId, partes: SKYY() })).datos;
  const guardada = await cargarConciliacion(prismaApp, { grupoId: M915.grupo.id, localId: F.dep.id, pedidoId: r915.recepcion.pedidoId });
  const filas = guardada.grupos
    .flatMap((g) => g.filas)
    .filter((f) => f.divididaDeId === renglon915.lineaId)
    .sort((a, b) => a.lineaId - b.lineaId);
  assert.equal(filas.length, 3);
  // La tarjeta de cada parte, dibujada de la vista previa y de lo guardado.
  const tarjeta = (f) => {
    const r = renglonesDeLaTarjeta({ ...f, variacionNormalPct: guardada.variacionNormalPct });
    return { producto: f.productoBaseId, cantidad: r.cantidad, papel: r.papel, erp: r.erp, total: r.total };
  };
  assert.deepEqual(vista.filas.map(tarjeta), filas.map(tarjeta));
  // Y la de ANTES de guardar por primera vez: ahí las partes nuevas todavía no
  // tenían línea del pedido, y la hoja decía "3 u" sin precio del ERP mientras
  // la recepción guardada decía "3 PACK x12" y "−14,7 %".
  assert.deepEqual(FIXTURE_915.vistaQueCierra.filas.map(tarjeta), filas.map(tarjeta), "la vista previa del primer guardado");
  FIXTURE_915.filasDivididas = (await filasDeLaPantalla(r915.recepcion.pedidoId)).filter((f) => f.divididaDeId === renglon915.lineaId);
  assert.equal(FIXTURE_915.filasDivididas.length, 3);
});

test("#915: el MCP y el motor dan lo mismo", async () => {
  // La misma división pedida otra vez, ahora por el motor. Desde 2026-12-07 no
  // se reescribe —era el doble toque que duplicaba partes—: devuelve la que
  // está, con los MISMOS ids, y lo demás tiene que ser igual a lo del MCP.
  const idsAntes = (await db.comprobanteLinea.findMany({ where: { divididaDeId: renglon915.lineaId }, orderBy: { id: "asc" } })).map((l) => l.id);
  const delMotor = await dividirRenglon(prismaApp, { grupoId: M915.grupo.id, localId: F.dep.id, lineaId: renglon915.lineaId, partes: SKYY() });
  assert.equal(delMotor.ok, true, delMotor.porque);
  assert.equal(delMotor.yaEstabaDividido, true);
  assert.equal(delMotor.reemplazoUnaDivision, false);
  const idsDespues = (await db.comprobanteLinea.findMany({ where: { divididaDeId: renglon915.lineaId }, orderBy: { id: "asc" } })).map((l) => l.id);
  assert.deepEqual(idsDespues, idsAntes, "no se escribieron partes nuevas");
  const comparable = (x) => ({ ...x, yaEstabaDividido: null, link: undefined, mensaje: undefined });
  const { link: _link, mensaje: _mensaje, ...delMcp } = divididaPorMcp;
  assert.deepEqual(JSON.parse(JSON.stringify(comparable(delMotor))), JSON.parse(JSON.stringify(comparable(delMcp))));
});

test("#915: modificar la división la reemplaza, queda en la Bitácora con origen MCP, y deshacerla devuelve el renglón como estaba", async () => {
  const { conAuditoriaPropia, getStore } = await import("@/lib/auditoria/contexto.js");
  const { flushAuditoria } = await import("@/lib/auditoria/interceptor.js");
  const p = M915.productos;
  const cookie = await entrar(F.uAdmin);
  const contexto = `erpazul_contexto_activo=${encodeURIComponent(JSON.stringify({ localId: F.dep.id, esDeposito: true }))}`;
  // Por el comprobante, que es como agrupa la Bitácora las líneas: hasta el
  // 2026-12-04 quedaban todas como "Comprobante #NaN".
  const filasAntes = await db.auditoriaBitacora.count({ where: { origen: "MCP", entidad: "Comprobante", entidadId: String(r915.recepcion.comprobanteId) } });
  // Desde la tanda 3 (2026-12-05) la división escribe su fila en la misma
  // transacción: una sola, con las partes que se fueron y las que entraron.
  const idAntes = (await db.auditoriaBitacora.aggregate({ _max: { id: true } }))._max.id ?? 0;
  const filasNuevas = () =>
    db.auditoriaBitacora.findMany({ where: { id: { gt: idAntes }, entidad: "Comprobante", entidadId: String(r915.recepcion.comprobanteId) }, orderBy: { id: "asc" } });
  // Por la ruta, como la corre el MCP, volcando la Bitácora a mano: `after()`
  // no corre fuera de Next.
  let res;
  await conAuditoriaPropia(
    async () => {
      res = await dividirRuta.POST(
        pedido("/api/compras-proveedor/comprobantes/dividir-renglon", {
          metodo: "POST",
          headers: { cookie: `${cookie}; ${contexto}` },
          cuerpo: { lineaId: renglon915.lineaId, partes: [{ productoId: p.raspberry.baseId, cantidad: 42 }, { productoId: p.cosmic.baseId, cantidad: 42 }] },
        })
      );
      await flushAuditoria(db, getStore());
    },
    { origen: "MCP" }
  );
  const d = await json(res);
  assert.equal(res.status, 200, JSON.stringify(d));
  assert.equal(d.reemplazoUnaDivision, true);
  assert.deepEqual(d.partes.map((x) => x.cantidadEnUnidades), [42, 42]);
  assert.deepEqual(d.partes.map((x) => x.importe), [361200, 361200]);
  const vigentes = await db.comprobanteLinea.count({ where: { divididaDeId: renglon915.lineaId } });
  assert.equal(vigentes, 2, "la división anterior se fue entera");
  assert.ok(
    (await db.auditoriaBitacora.count({ where: { origen: "MCP", entidad: "Comprobante", entidadId: String(r915.recepcion.comprobanteId) } })) > filasAntes,
    "la división no quedó en la Bitácora con origen MCP"
  );
  {
    const nuevas = await filasNuevas();
    assert.deepEqual(nuevas.map((f) => [f.accion, f.origen]), [["comprobante.modificar_division", "MCP"]], "una sola fila: el update del renglón no se repite");
    const campos = nuevas[0].cambios.flatMap((x) => x.campos);
    assert.equal(campos.filter((x) => /^Parte #/.test(x.label) && x.despues).length, 2, "las dos partes nuevas");
    assert.ok(campos.filter((x) => /^Parte #/.test(x.label) && x.antes && !x.despues).length >= 2, "y las de la división que reemplazó");
    assert.equal(nuevas[0].cambios[0].renglonId, renglon915.lineaId);
    assert.equal(nuevas[0].cambios[0].partesCreadas.length, 2);
  }

  const antes = await loQueNoSeTocaAlDividir();
  const deshecha = datosDe(await herramienta(eAdmin.tokens.access_token, "deshacer_division_renglon", { lineaId: renglon915.lineaId, localId: F.dep.id }));
  assert.equal(deshecha.ok, true);
  assert.equal(deshecha.partesBorradas, 2);
  const ahora = await estadoDeLaRecepcion(r915);
  // El renglón, columna por columna, como antes de dividir; su línea del
  // pedido se rearma (otro id, el mismo contenido); el vínculo vuelve y el surtido se va.
  const sinMarcas = (l) => ({ ...l, updatedAt: undefined, pedidoDetalleId: l.pedidoDetalleId != null });
  assert.deepEqual(ahora.renglones.map(sinMarcas), antesDeDividir.renglones.map(sinMarcas));
  assert.deepEqual(ahora.detalles, antesDeDividir.detalles);
  assert.deepEqual(ahora.vinculos, antesDeDividir.vinculos);
  assert.equal(ahora.surtidos, 0);
  assert.deepEqual(await loQueNoSeTocaAlDividir(), antes);
  // Deshacer deja su fila, por el MCP, con la baja del surtido.
  const deshacer = (await filasNuevas()).filter((f) => f.accion === "comprobante.deshacer_division");
  assert.deepEqual(deshacer.map((f) => f.origen), ["MCP"]);
  const surtido = deshacer[0].cambios.flatMap((x) => x.campos).find((x) => /^Surtido /.test(x.label));
  assert.ok(surtido && surtido.antes && surtido.despues === null, JSON.stringify(deshacer[0].cambios));
  assert.ok(deshacer[0].cambios[0].surtido?.baja?.id > 0, "con lo que hace falta para reponerlo");

  // Deshacer lo que no está dividido se rechaza, y no deja fila.
  const otra = await herramienta(eAdmin.tokens.access_token, "deshacer_division_renglon", { lineaId: renglon915.lineaId, localId: F.dep.id });
  assert.equal(otra.isError, true);
  assert.match(otra.content[0].text, /no está dividido/);
  assert.equal((await filasNuevas()).filter((f) => f.accion === "comprobante.deshacer_division").length, 1);
});

test("#915: el código queda como surtido y la factura siguiente no lo ata a ninguna variedad", async () => {
  const d = datosDe(
    await herramienta(eAdmin.tokens.access_token, "dividir_renglon_recepcion", { lineaId: renglon915.lineaId, partes: SKYY(), localId: F.dep.id })
  );
  assert.equal(d.suma.cierra, true);
  const p = M915.productos;
  const siguiente = datosDe(await herramienta(eAdmin.tokens.access_token, "preparar_recepcion_factura", factura915()));
  assert.equal(siguiente.recepcionNueva, true);
  const fila = siguiente.renglones[0];
  assert.equal(fila.producto, null, "el surtido no se ata a Raspberry por el vínculo viejo");
  assert.equal(fila.surtido, true);
  const pendiente = siguiente.pendientes.find((x) => x.renglon === 1);
  assert.ok(pendiente.motivos.includes("DIVIDIR_SURTIDO"), JSON.stringify(pendiente));
  assert.equal(pendiente.hayQueDividir, true);
  assert.deepEqual(pendiente.candidatos.map((c) => c.productoId).sort(), [p.raspberry.baseId, p.cosmic.baseId, p.jungle.baseId].sort());
  assert.match(siguiente.mensaje, /dividir_renglon_recepcion/);
  assert.equal((await db.productoCodigoProveedor.findUnique({ where: { id: M915.vinculoId } })).activo, false);
  // La línea del pedido de un surtido no existe hasta dividirlo.
  assert.equal(await db.pedidoProveedorDetalle.count({ where: { pedidoId: siguiente.recepcion.pedidoId } }), 0);
  siguiente915 = siguiente;
});

test("#915: la recepción con el surtido sin dividir no se confirma, y lo dice", async () => {
  assert.ok(siguiente915, "corre después de la factura siguiente");
  const cookie = await entrar(F.uAdmin);
  const contexto = `erpazul_contexto_activo=${encodeURIComponent(JSON.stringify({ localId: F.dep.id, esDeposito: true }))}`;
  const pedidoId = siguiente915.recepcion.pedidoId;
  const res = await recibirRuta.POST(
    pedido(`/api/compras-proveedor/recibir/${pedidoId}`, { metodo: "POST", headers: { cookie: `${cookie}; ${contexto}` }, cuerpo: { ...CIERRE_SIN_PAGO, recibidos: {} } }),
    { params: Promise.resolve({ id: String(pedidoId) }) }
  );
  const cuerpo = await json(res);
  assert.equal(res.status, 409, JSON.stringify(cuerpo));
  assert.deepEqual(cuerpo.surtidosSinDividir.map((r) => r.descripcion), ["SKYY SABORIZADOS"]);
  assert.match(cuerpo.error, /Dividir renglón/);
  assert.equal((await db.pedidoProveedor.findUnique({ where: { id: pedidoId } })).estado, "ENVIADO", "no se recibió");
  const [filaSurtido] = await filasDeLaPantalla(pedidoId);
  assert.equal(filaSurtido.surtido, true, "la fila de la pantalla sabe que es un surtido");
  assert.equal(filaSurtido.candidatos.length, 3);
  FIXTURE_915.filaSurtido = filaSurtido;
});

test("#915: confirmar por el camino de siempre mete una entrada de stock por parte", async () => {
  const cookie = await entrar(F.uAdmin);
  const contexto = `erpazul_contexto_activo=${encodeURIComponent(JSON.stringify({ localId: F.dep.id, esDeposito: true }))}`;
  const pedidoId = r915.recepcion.pedidoId;
  const p = M915.productos;
  const antes = await loQueNoSeTocaAlDividir();
  const movimientosAntes = await db.movimientoStock.count({ where: { productoLocalId: { in: [p.raspberry.plId, p.cosmic.plId, p.jungle.plId] } } });
  const detalles = await db.pedidoProveedorDetalle.findMany({ where: { pedidoId } });
  const recibidos = Object.fromEntries(detalles.map((x) => [x.id, Number(x.cantidad)]));
  const res = await recibirRuta.POST(
    pedido(`/api/compras-proveedor/recibir/${pedidoId}`, { metodo: "POST", headers: { cookie: `${cookie}; ${contexto}` }, cuerpo: { ...CIERRE_SIN_PAGO, recibidos } }),
    { params: Promise.resolve({ id: String(pedidoId) }) }
  );
  assert.equal(res.status, 200, JSON.stringify(await json(res.clone())));
  const despues = await loQueNoSeTocaAlDividir();
  // Orden por id de StockLocal: Raspberry, Cosmic, Jungle.
  assert.deepEqual(despues.stock, antes.stock.map((s, i) => s + [36, 36, 12][i]), "cada variedad entra con sus unidades");
  const movimientos = await db.movimientoStock.findMany({
    where: { productoLocalId: { in: [p.raspberry.plId, p.cosmic.plId, p.jungle.plId] } },
    orderBy: { id: "asc" },
    skip: movimientosAntes,
  });
  assert.deepEqual(movimientos.map((m) => m.productoLocalId).sort(), [p.raspberry.plId, p.cosmic.plId, p.jungle.plId].sort(), "un movimiento por parte");
});

test("#915: confirmada la recepción, no se puede dividir ni deshacer, y no cambia nada", async () => {
  assert.equal((await db.pedidoProveedor.findUnique({ where: { id: r915.recepcion.pedidoId } })).estado, "RECIBIDO");
  const antes = await estadoDeLaRecepcion(r915);
  const dividir = await herramienta(eAdmin.tokens.access_token, "dividir_renglon_recepcion", { lineaId: renglon915.lineaId, partes: SKYY(), localId: F.dep.id });
  assert.equal(dividir.isError, true);
  assert.match(dividir.content[0].text, /ya se confirmó/);
  const deshacer = await herramienta(eAdmin.tokens.access_token, "deshacer_division_renglon", { lineaId: renglon915.lineaId, localId: F.dep.id });
  assert.equal(deshacer.isError, true);
  assert.match(deshacer.content[0].text, /ya se confirmó/);
  assert.deepEqual(await estadoDeLaRecepcion(r915), antes);
  FIXTURE_915.filasConfirmadas = (await filasDeLaPantalla(r915.recepcion.pedidoId)).filter((f) => f.divididaDeId != null);
  // Confirmar no le pone `confirmadoEn` al comprobante: lo que deja la
  // recepción sin acciones es que la pantalla dibuja `PedidoRecibido` con un
  // pedido RECIBIDO, no la lista. El candado de la pantalla lo mira con estas filas.
  assert.equal(FIXTURE_915.filasConfirmadas.length, 3);
});

test("#915: el fixture de la pantalla es lo que contestaron el motor y la conciliación", async () => {
  for (const clave of ["filaDelRenglon", "vistaAlAbrir", "vistaQueCierra", "vistaQueNoCierra", "filasDivididas", "filaSurtido", "filasConfirmadas"]) {
    assert.ok(FIXTURE_915[clave], `falta ${clave}: corrió solo una parte del #915`);
  }
  if (process.env.REGENERAR_FIXTURE_915 !== "1") return;
  const { writeFileSync } = await import("node:fs");
  const destino = new URL("../../components/compras-proveedor/dividirSkyy915.fixture.json", import.meta.url);
  writeFileSync(
    destino,
    `${JSON.stringify(
      {
        _origen:
          "Recepción #915 (84 SKYY SABORIZADOS a $8.600 → 36 Raspberry, 36 Cosmic, 12 Jungle, cajas x12), " +
          "armada por scripts/mcp/probarMcpContraBase.mjs contra la base de desarrollo y escrita con REGENERAR_FIXTURE_915=1: " +
          "lo que contestan la ruta de dividir (soloVer) y la de la conciliación. No se edita a mano.",
        ...FIXTURE_915,
      },
      null,
      1
    )}\n`
  );
});

// ── SEGURIDAD DEL OAUTH ────────────────────────────────────────────────────

test("el registro tiene límite de pedidos por IP", async () => {
  const ip = "192.0.2.77";
  const registrar = () =>
    rutas.registrar.POST(pedido("/api/oauth/register", { metodo: "POST", headers: { "x-forwarded-for": ip }, cuerpo: { client_name: "x", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" } }));
  const estados = [];
  for (let i = 0; i < 11; i++) estados.push((await registrar()).status);
  assert.deepEqual(estados.slice(0, 10), Array(10).fill(201));
  assert.equal(estados[10], 429);
});

test("la limpieza borra lo vencido hace más de un día y deja lo vigente", async () => {
  const { limpiarVencidos } = await import("@/lib/mcp/limpieza.js");
  const fila = await buscarCliente(db, cA1.cliente.client_id);
  const viejo = await emitirTokens(db, { clienteId: fila.id, usuarioId: F.uA1.id, recurso: `${ORIGEN}/api/mcp`, alcance: "erp.lectura", ahora: new Date(Date.now() - 40 * 86_400_000) });
  const { hashear } = await import("@/lib/mcp/oauth.js");
  assert.ok(await db.mcpTokenOauth.findUnique({ where: { tokenHash: hashear(viejo.refresh_token) } }));
  await limpiarVencidos(db);
  assert.equal(await db.mcpTokenOauth.findUnique({ where: { tokenHash: hashear(viejo.refresh_token) } }), null);
  assert.equal((await mcp(cA1.tokens.access_token, "tools/list")).status, 200, "lo vigente sigue andando");
});

// ── EL INTERRUPTOR DE ESCRITURA ────────────────────────────────────────────

test("con MCP_ESCRITURA apagado, las herramientas de escritura no aparecen ni se pueden llamar", async () => {
  process.env.MCP_ESCRITURA = "0";
  try {
    const r = await mcp(eAdmin.tokens.access_token, "tools/list");
    const nombres = r.cuerpo.result.tools.map((t) => t.name);
    // Las quince de lectura (con listar y consultar las ventas en espera, consultar_caja y consultar_auditoria_caja, 2026-12-05,
    // y consultar_historial_precios, 2026-12-06). Diecisiete con listar_productos_proveedor
    // y consultar_codigos_proveedor (2026-12-07): este conteo había quedado en 15 al entrar la primera.
    // Dieciocho con consultar_historial_producto (2026-12-08).
    // Veintiuna con las tres de diagnóstico (2026-12-08).
    assert.equal(nombres.length, 21);
    for (const n of DE_ESCRITURA) assert.ok(!nombres.includes(n), n);
    const llamada = await mcp(eAdmin.tokens.access_token, "tools/call", { name: "cambiar_costo", arguments: { productoId: F.gemeloMcp.id, precioCosto: 1, localId: F.dep.id } });
    assert.ok(llamada.cuerpo.result?.isError || llamada.cuerpo.error);
    assert.notEqual(Number((await db.productoBase.findUnique({ where: { id: F.gemeloMcp.id } })).precio_costo), 1);
  } finally {
    process.env.MCP_ESCRITURA = "1";
  }
});

// ── EL INTERRUPTOR ─────────────────────────────────────────────────────────

test("con MCP_HABILITADO apagado, todas las rutas nuevas contestan 404", async () => {
  process.env.MCP_HABILITADO = "0";
  try {
    const t = cA1.tokens.access_token;
    const auth = { authorization: `Bearer ${t}` };
    const respuestas = [
      await rutas.mcp.POST(pedido("/api/mcp", { metodo: "POST", headers: auth, cuerpo: { jsonrpc: "2.0", id: 1, method: "tools/list" } })),
      await rutas.mcp.GET(pedido("/api/mcp", { headers: auth })),
      await rutas.mcp.DELETE(pedido("/api/mcp", { metodo: "DELETE", headers: auth })),
      await rutas.mcp.OPTIONS(pedido("/api/mcp", { metodo: "OPTIONS" })),
      await rutas.registrar.POST(pedido("/api/oauth/register", { metodo: "POST", cuerpo: { redirect_uris: [REDIRECT] } })),
      await rutas.autorizar.GET(pedido("/api/oauth/authorize?client_id=x")),
      await rutas.autorizar.POST(pedido("/api/oauth/authorize", { metodo: "POST", cuerpo: {} })),
      await rutas.token.POST(pedido("/api/oauth/token", { metodo: "POST", form: {} })),
      await rutas.revocar.POST(pedido("/api/oauth/revoke", { metodo: "POST", form: {} })),
      await rutas.recurso.GET(),
      await rutas.servidor.GET(),
    ];
    assert.deepEqual(respuestas.map((r) => r.status), respuestas.map(() => 404));
  } finally {
    process.env.MCP_HABILITADO = "1";
  }
});

// ── EL PEDIDO DEL LOCAL AL DEPÓSITO, DESDE UNA LISTA DEL CHAT ─────────────
//
// `armar_pedido_deposito`. Cada caso usa SU local, recién creado: el pedido es
// uno por par depósito→local, y los casos no se pueden pisar entre sí. Lo que
// hace el depósito —ver los pedidos enviados, empezar a preparar uno— y lo que
// hace el local en la pantalla —enviar, aceptar lo sumado, descartarlo— se
// ejerce con SUS rutas, no escribiendo en la base.

const rutasPedido = {
  carrito: await import("@/app/api/pedidos/carrito/route.js"),
  cargarLista: await import("@/app/api/pedidos/cargar-lista/route.js"),
  sumarAlEnviado: await import("@/app/api/pedidos/sumar-al-enviado/route.js"),
  solicitar: await import("@/app/api/pos-transferencias/solicitar/route.js"),
  depositoEditar: await import("@/app/api/pos-transferencias/detalle/editar/route.js"),
  depositoDetalle: await import("@/app/api/pos-transferencias/detalle/route.js"),
  depositoSolicitados: await import("@/app/api/pos-transferencias/solicitados/route.js"),
};
const { cambiosPorAceptar, juntarPorProducto } = await import("@/lib/pedidos/lineasDelPedido.js");
const { huellasDeLaLista } = await import("@/lib/pedidos/listaDelChat.js");

async function sembrarPedidos() {
  const grupoA = await db.grupo.findUniqueOrThrow({ where: { nombre: "Grupo Base" } });
  const local = async (n) => {
    const l = await db.local.create({ data: { nombre: `Local pedido ${n} ${SUFIJO}`, tipo: "local", activo: true } });
    await db.grupoLocal.create({ data: { grupoId: grupoA.id, localId: l.id } });
    return l;
  };
  // Del depósito: es lo que el local le puede pedir (`/api/pedidos/catalogo`).
  const paraPedir = async (nombre, codigo, extra = {}) => {
    const base = await db.productoBase.create({
      data: { grupoId: grupoA.id, creadoEnLocalId: F.dep.id, nombre, codigo_barra: codigo, precio_costo: 100, precio_venta: 150, unidad_medida: "unidad", ...extra },
    });
    const pl = await db.productoLocal.create({ data: { localId: F.dep.id, baseId: base.id, precio_costo: 100, precio_venta: 150 } });
    await db.stockLocal.create({ data: { localId: F.dep.id, productoId: pl.id, cantidad: 100 } });
    return { ...base, plId: pl.id };
  };
  // El sufijo adelante: "<sufijo> 9 de oro" es ambiguo SOLO entre los tres de
  // esta corrida, no con los de las corridas anteriores que quedan en la base.
  // Prefijo 786: el 782 es de los códigos de crear_producto, más arriba.
  const clasica = await paraPedir(`${SUFIJO} 9 de oro clasica`, `786${SUFIJO}01`);
  const agridulce = await paraPedir(`${SUFIJO} 9 de oro agridulce`, `786${SUFIJO}02`);
  const azucarada = await paraPedir(`${SUFIJO} 9 de oro azucarada`, `786${SUFIJO}03`);
  // Sale por bulto: la pantalla lo cuenta en PACK x10.
  const gaseosa = await paraPedir(`${SUFIJO} Gaseosa pack`, `786${SUFIJO}04`, { unidad_medida: "pack", factor_pack: 10, modo_envio: "SOLO_BULTO" });

  const lugares = {};
  for (const n of ["claro", "ambiguo", "repetido", "enviado", "preparando", "propio", "bitacora", "descartar"]) lugares[n] = await local(n);
  const rol = await db.rol.create({ data: { nombre: `MCP pedidos ${SUFIJO}`, permisos: ["pedidos.ver", "pedidos.editar", "pos.usar"] } });
  const uPedidor = await db.usuario.create({
    data: { nombre: "pedidor", email: `pedidor.${SUFIJO}@prueba.invalid`, passwordHash: await bcrypt.hash(CLAVE, 4), rolId: rol.id, localId: lugares.propio.id, activo: true },
  });
  return { clasica, agridulce, azucarada, gaseosa, uPedidor, ...lugares };
}

const P = await sembrarPedidos();
const ePedidor = await conectar(P.uPedidor, { escritura: true });
const cookieAdmin = await entrar(F.uAdmin);

const armar = (token, args) => herramienta(token, "armar_pedido_deposito", args);
const tAdm = eAdmin.tokens.access_token;
/** El pedido vivo del local al depósito, con sus líneas y lo que espera aceptarse. */
const pedidoDe = (local) =>
  db.posTransferencia.findFirst({
    where: { origenId: F.dep.id, destinoId: local.id, estado: { not: "Cancelado" } },
    orderBy: { id: "desc" },
    include: { detalles: true, porAceptar: true },
  });
/** productoLocalId → [cantidad, unidad]: lo que el depósito ve del pedido. */
const lineasDe = (pos) => Object.fromEntries(pos.detalles.map((d) => [d.productoId, [Number(d.sugerido), d.unidadSugerida]]));
const porAceptarDe = (pos) => Object.fromEntries(pos.porAceptar.map((p) => [p.productoId, [Number(p.agregar), p.unidad]]));
/** Una ruta del ERP como la llama la pantalla, con la sesión del administrador y el local elegido. */
async function comoLaPantallaEn(handler, ruta, localId, { metodo = "GET", cuerpo } = {}) {
  const l = await db.local.findUnique({ where: { id: localId } });
  const cookie = `${cookieAdmin}; erpazul_contexto_activo=${encodeURIComponent(JSON.stringify({ localId: l.id, esDeposito: l.es_deposito === true }))}`;
  const res = await handler(pedido(ruta, { metodo, headers: { cookie }, cuerpo }));
  return { status: res.status, datos: await json(res) };
}
const enviarComoLaPantalla = (local, posId) =>
  comoLaPantallaEn(rutasPedido.solicitar.POST, "/api/pos-transferencias/solicitar", local.id, { metodo: "POST", cuerpo: { posId } });
const loQueVeElDeposito = async (posId) =>
  (await comoLaPantallaEn(rutasPedido.depositoDetalle.GET, `/api/pos-transferencias/detalle?posId=${posId}`, F.dep.id)).datos.item.detalles;

const CLARA = () => [
  { texto: `${SUFIJO} 9 de oro clasica`, cantidad: 5 },
  // Por código de barras, como el buscador de la pantalla.
  { texto: P.gaseosa.codigo_barra, cantidad: 2 },
];
let primeraClara = null;

test("pedido al depósito: una lista clara queda EN ARMADO, sin enviar, y el depósito no ve nada", async () => {
  const r = datosDe(await armar(tAdm, { localId: P.claro.id, renglones: CLARA() }));
  primeraClara = r;
  assert.equal(r.estado, "en armado, esperando que lo aceptes");
  assert.equal(r.pendientes, 0);
  assert.match(r.link, /\/modulos\/pedidos$/);
  // La cantidad, en la presentación del − / + de la pantalla, y dicha.
  assert.deepEqual(r.renglones.map((x) => [x.estado, x.producto.productoId, x.comoSeTomo]), [
    ["cargado", P.clasica.id, "5 UNIDAD"],
    ["cargado", P.gaseosa.id, "2 PACK x10"],
  ]);
  const pos = await pedidoDe(P.claro);
  assert.equal(pos.id, r.pedido);
  assert.equal(pos.estado, "Borrador", "el chat envió el pedido");
  assert.deepEqual(lineasDe(pos), { [P.clasica.plId]: [5, "UNIDAD"], [P.gaseosa.plId]: [2, "BULTO"] });
  // El depósito: entre sus pedidos no está.
  const sol = await comoLaPantallaEn(rutasPedido.depositoSolicitados.GET, "/api/pos-transferencias/solicitados", F.dep.id);
  assert.equal(sol.status, 200);
  assert.ok(!sol.datos.items.some((i) => i.id === pos.id || i.destinoId === P.claro.id), "el depósito ve el pedido del chat sin aceptar");
  // La pantalla de Pedidos lo trae como cualquier producto cargado.
  const carrito = await comoLaPantallaEn(rutasPedido.carrito.GET, "/api/pedidos/carrito", P.claro.id);
  assert.equal(carrito.datos.posId, pos.id);
  assert.deepEqual(carrito.datos.items.map((i) => i.productoLocalId).sort(), [P.clasica.plId, P.gaseosa.plId].sort());
});

test("pedido al depósito: la misma lista reenviada no vuelve a sumar y devuelve lo mismo", async () => {
  assert.ok(primeraClara, "falta la primera carga");
  const r = datosDe(await armar(tAdm, { localId: P.claro.id, renglones: CLARA() }));
  assert.equal(r.pedido, primeraClara.pedido);
  assert.deepEqual(r.renglones.map((x) => x.estado), ["ya cargado", "ya cargado"]);
  const sinEstado = (rs) => rs.map(({ estado, nota, ...x }) => x);
  assert.deepEqual(sinEstado(r.renglones), sinEstado(primeraClara.renglones), "el reintento no contesta lo mismo");
  assert.deepEqual(lineasDe(await pedidoDe(P.claro)), { [P.clasica.plId]: [5, "UNIDAD"], [P.gaseosa.plId]: [2, "BULTO"] });
});

test("pedido al depósito: un nombre ambiguo vuelve pendiente con los candidatos, los demás se cargan, y la segunda llamada lo resuelve", async () => {
  const lista = [
    { texto: `${SUFIJO} 9 de oro`, cantidad: 3 },
    { texto: `${SUFIJO} 9 de oro clasica`, cantidad: 1 },
  ];
  const r1 = datosDe(await armar(tAdm, { localId: P.ambiguo.id, renglones: lista }));
  assert.equal(r1.pendientes, 1);
  assert.equal(r1.renglones[0].estado, "pendiente");
  assert.deepEqual(r1.renglones[0].candidatos.map((c) => c.productoId).sort(), [P.clasica.id, P.agridulce.id, P.azucarada.id].sort());
  assert.equal(r1.renglones[1].estado, "cargado");
  assert.match(r1.mensaje, /faltan 1 por resolver/);
  assert.deepEqual(lineasDe(await pedidoDe(P.ambiguo)), { [P.clasica.plId]: [1, "UNIDAD"] }, "el pendiente se cargó igual");

  // Un producto que no es candidato de ese texto no se carga.
  const ajeno = datosDe(await armar(tAdm, { localId: P.ambiguo.id, renglones: [{ ...lista[0], productoId: P.gaseosa.id }, lista[1]] }));
  assert.equal(ajeno.renglones[0].estado, "pendiente");

  // La segunda llamada, con el que eligió el usuario: se carga, y el ya cargado no se repite.
  const r2 = datosDe(await armar(tAdm, { localId: P.ambiguo.id, renglones: [{ ...lista[0], productoId: P.agridulce.id }, lista[1]] }));
  assert.equal(r2.pendientes, 0);
  assert.deepEqual(r2.renglones.map((x) => [x.estado, x.comoSeTomo]), [["cargado", "3 UNIDAD"], ["ya cargado", "1 UNIDAD"]]);
  assert.deepEqual(lineasDe(await pedidoDe(P.ambiguo)), { [P.clasica.plId]: [1, "UNIDAD"], [P.agridulce.plId]: [3, "UNIDAD"] });

  // Excluido: no se carga y lo dice.
  const r3 = datosDe(await armar(tAdm, { localId: P.ambiguo.id, renglones: [{ texto: `${SUFIJO} 9 de oro`, cantidad: 7, excluir: true }] }));
  assert.deepEqual(r3.renglones.map((x) => x.estado), ["excluido"]);
});

test("pedido al depósito: un producto que ya estaba suma la cantidad, no repite el producto, y lo dice", async () => {
  datosDe(await armar(tAdm, { localId: P.repetido.id, renglones: [{ texto: `${SUFIJO} 9 de oro clasica`, cantidad: 2 }] }));
  const r = datosDe(await armar(tAdm, { localId: P.repetido.id, renglones: [{ texto: `${SUFIJO} 9 de oro clasica`, cantidad: 3 }] }));
  assert.equal(r.renglones[0].sumadoAUnoExistente, true);
  assert.equal(r.renglones[0].yaEstabaEnElPedido, "2 UNIDAD");
  assert.equal(r.renglones[0].quedaEnElPedido, "5 UNIDAD");
  // El mismo producto dos veces en una lista (por nombre y por código): una línea.
  datosDe(
    await armar(tAdm, {
      localId: P.repetido.id,
      renglones: [{ texto: `${SUFIJO} 9 de oro clasica`, cantidad: 1 }, { texto: P.clasica.codigo_barra, cantidad: 1 }],
    })
  );
  const pos = await pedidoDe(P.repetido);
  assert.equal(pos.detalles.length, 1, "el producto quedó dos veces en el pedido");
  assert.deepEqual(lineasDe(pos), { [P.clasica.plId]: [7, "UNIDAD"] });
});

test("pedido al depósito: con el pedido ENVIADO sin preparar, lo sumado queda por aceptar, el depósito no lo ve, y aceptarlo en la pantalla lo suma", async () => {
  const primera = datosDe(await armar(tAdm, { localId: P.enviado.id, renglones: [{ texto: `${SUFIJO} 9 de oro clasica`, cantidad: 2 }] }));
  const envio = await enviarComoLaPantalla(P.enviado, primera.pedido);
  assert.equal(envio.status, 200, JSON.stringify(envio.datos));

  const r = datosDe(
    await armar(tAdm, {
      localId: P.enviado.id,
      renglones: [{ texto: `${SUFIJO} 9 de oro clasica`, cantidad: 3 }, { texto: P.gaseosa.codigo_barra, cantidad: 1 }],
    })
  );
  assert.equal(r.estado, "sumado al pedido enviado, esperando que lo aceptes");
  assert.equal(r.pedido, primera.pedido, "abrió otro pedido al lado del enviado");
  assert.equal(r.renglones[0].quedaEnElPedido, "5 UNIDAD");
  let pos = await pedidoDe(P.enviado);
  assert.equal(pos.estado, "Solicitado");
  assert.deepEqual(lineasDe(pos), { [P.clasica.plId]: [2, "UNIDAD"] }, "lo sumado entró al pedido sin aceptar");
  assert.deepEqual(porAceptarDe(pos), { [P.clasica.plId]: [3, "UNIDAD"], [P.gaseosa.plId]: [1, "BULTO"] });
  assert.equal((await loQueVeElDeposito(pos.id)).length, 1, "el depósito ve lo que el local no aceptó");

  // La pantalla: el carrito lo trae por aceptar, y "Agregar al pedido" lo acepta.
  const carrito = (await comoLaPantallaEn(rutasPedido.carrito.GET, "/api/pedidos/carrito", P.enviado.id)).datos;
  assert.equal(carrito.pendiente.porAceptar.length, 2);
  const enPantalla = Object.fromEntries(juntarPorProducto(carrito.pendiente.items, (i) => i.productoLocalId).map((i) => [i.productoLocalId, i.cantidad]));
  const cambios = cambiosPorAceptar(enPantalla, carrito.pendiente.porAceptar);
  const acepta = await comoLaPantallaEn(rutasPedido.sumarAlEnviado.POST, "/api/pedidos/sumar-al-enviado", P.enviado.id, {
    metodo: "POST",
    cuerpo: { posId: pos.id, cambios: Object.entries(cambios).map(([id, c]) => ({ productoLocalId: Number(id), ...c })) },
  });
  assert.equal(acepta.status, 200, JSON.stringify(acepta.datos));
  pos = await pedidoDe(P.enviado);
  assert.deepEqual(lineasDe(pos), { [P.clasica.plId]: [5, "UNIDAD"], [P.gaseosa.plId]: [1, "BULTO"] });
  assert.equal(pos.porAceptar.length, 0, "lo aceptado sigue esperando");
  assert.equal((await loQueVeElDeposito(pos.id)).length, 2);
});

test("pedido al depósito: descartar en la pantalla lo que el chat dejó por aceptar no toca el pedido", async () => {
  const primera = datosDe(await armar(tAdm, { localId: P.descartar.id, renglones: [{ texto: `${SUFIJO} 9 de oro clasica`, cantidad: 2 }] }));
  assert.equal((await enviarComoLaPantalla(P.descartar, primera.pedido)).status, 200);
  datosDe(await armar(tAdm, { localId: P.descartar.id, renglones: [{ texto: `${SUFIJO} 9 de oro azucarada`, cantidad: 4 }] }));
  assert.equal((await pedidoDe(P.descartar)).porAceptar.length, 1);
  const d = await comoLaPantallaEn(rutasPedido.sumarAlEnviado.DELETE, "/api/pedidos/sumar-al-enviado", P.descartar.id, {
    metodo: "DELETE",
    cuerpo: { posId: primera.pedido },
  });
  assert.equal(d.status, 200, JSON.stringify(d.datos));
  const pos = await pedidoDe(P.descartar);
  assert.equal(pos.porAceptar.length, 0);
  assert.deepEqual(lineasDe(pos), { [P.clasica.plId]: [2, "UNIDAD"] });
});

test("pedido al depósito: con el pedido EN PREPARACIÓN, rechaza, lo dice y no toca nada", async () => {
  const primera = datosDe(await armar(tAdm, { localId: P.preparando.id, renglones: [{ texto: `${SUFIJO} 9 de oro clasica`, cantidad: 2 }] }));
  assert.equal((await enviarComoLaPantalla(P.preparando, primera.pedido)).status, 200);
  // El depósito empieza: prepara la línea con su ruta.
  const linea = (await pedidoDe(P.preparando)).detalles[0];
  const prepara = await comoLaPantallaEn(rutasPedido.depositoEditar.POST, "/api/pos-transferencias/detalle/editar", F.dep.id, {
    metodo: "POST",
    cuerpo: { detalleId: linea.id, preparado: 2 },
  });
  assert.equal(prepara.status, 200, JSON.stringify(prepara.datos));
  const huellasAntes = await db.pedidoRenglonDelChat.count({ where: { localId: P.preparando.id } });

  const r = await armar(tAdm, { localId: P.preparando.id, renglones: [{ texto: `${SUFIJO} 9 de oro agridulce`, cantidad: 1 }] });
  assert.equal(r.isError, true, "cargó sobre un pedido en preparación");
  assert.match(r.content[0].text, /preparando/i);
  const pos = await pedidoDe(P.preparando);
  assert.equal(pos.detalles.length, 1);
  assert.equal(pos.porAceptar.length, 0);
  assert.equal(await db.pedidoRenglonDelChat.count({ where: { localId: P.preparando.id } }), huellasAntes);
});

test("pedido al depósito: un usuario de un local arma el de su local y no el de otro; el administrador tiene que decir el local; el depósito no pide", async () => {
  const t = ePedidor.tokens.access_token;
  const ajeno = await armar(t, { localId: P.claro.id, renglones: [{ texto: `${SUFIJO} 9 de oro azucarada`, cantidad: 1 }] });
  assert.equal(ajeno.isError, true, "armó el pedido de otro local");
  assert.ok(!(await pedidoDe(P.claro)).detalles.some((d) => d.productoId === P.azucarada.plId));

  const propio = datosDe(await armar(t, { renglones: [{ texto: `${SUFIJO} 9 de oro azucarada`, cantidad: 1 }] }));
  assert.equal(propio.estado, "en armado, esperando que lo aceptes");
  assert.deepEqual(lineasDe(await pedidoDe(P.propio)), { [P.azucarada.plId]: [1, "UNIDAD"] });

  const sinLocal = await armar(tAdm, { renglones: [{ texto: `${SUFIJO} 9 de oro azucarada`, cantidad: 1 }] });
  assert.equal(sinLocal.isError, true);
  assert.match(sinLocal.content[0].text, /localId/);
  const deposito = await armar(tAdm, { localId: F.dep.id, renglones: [{ texto: `${SUFIJO} 9 de oro azucarada`, cantidad: 1 }] });
  assert.equal(deposito.isError, true);
  assert.match(deposito.content[0].text, /depósito/);
});

test("pedido al depósito: una cantidad que la pantalla no carga (con decimales) vuelve pendiente", async () => {
  const r = datosDe(await armar(tAdm, { localId: P.ambiguo.id, renglones: [{ texto: `${SUFIJO} 9 de oro azucarada`, cantidad: 1.5 }] }));
  assert.equal(r.renglones[0].estado, "pendiente");
  assert.match(r.renglones[0].motivo, /enteras/);
});

test("pedido al depósito: lo que carga queda en la Bitácora con origen MCP, las líneas y lo por aceptar", async () => {
  const { conAuditoriaPropia, getStore } = await import("@/lib/auditoria/contexto.js");
  const { flushAuditoria } = await import("@/lib/auditoria/interceptor.js");
  const cargar = async (renglones) => {
    let res;
    await conAuditoriaPropia(
      async () => {
        res = await comoLaPantallaEn(rutasPedido.cargarLista.POST, "/api/pedidos/cargar-lista", P.bitacora.id, { metodo: "POST", cuerpo: { renglones } });
        await flushAuditoria(db, getStore());
      },
      { origen: "MCP" }
    );
    return res;
  };
  const [h1, h2] = huellasDeLaLista(P.bitacora.id, [{ texto: "uno", cantidad: 2 }, { texto: "dos", cantidad: 1 }]);
  const borrador = await cargar([{ productoLocalId: P.clasica.plId, cantidad: 2, huella: h1 }]);
  assert.equal(borrador.status, 200, JSON.stringify(borrador.datos));
  const posId = borrador.datos.posId;
  const filas = () => db.auditoriaBitacora.count({ where: { origen: "MCP", entidadId: String(posId) } });
  assert.ok((await filas()) > 0, "la línea cargada no quedó en la Bitácora con origen MCP");
  assert.equal((await enviarComoLaPantalla(P.bitacora, posId)).status, 200);
  const antes = await filas();
  const porAceptar = await cargar([{ productoLocalId: P.agridulce.plId, cantidad: 1, huella: h2 }]);
  assert.equal(porAceptar.datos.porAceptar, true);
  assert.ok((await filas()) > antes, "lo por aceptar no quedó en la Bitácora con origen MCP");
});

// ── PREPARAR EL PEDIDO DE UN LOCAL EN EL DEPÓSITO, DESDE EL CHAT ──────────
//
// `preparar_pedido_deposito`. Cada caso arma SU pedido con la herramienta del
// local y lo envía con la ruta de la pantalla; el depósito lo prepara por el
// chat y se mira la base. Lo que hace la pantalla del depósito se ejerce con
// SUS rutas y SUS funciones (`vaCompleto`, `cuerpoDeVa`, `NO_HAY`,
// `cuerpoDelCambio`). El segundo depósito de la empresa (frío) se da de alta
// adentro de la primera prueba, cuando ya corrieron las de arriba: así no le
// cambia el depósito a ningún pedido anterior.

const rutasPreparar = {
  enviar: await import("@/app/api/pos-transferencias/enviar/route.js"),
  buscar: await import("@/app/api/pos-transferencias/buscarProductos/route.js"),
};
const revision = await import("@/lib/pedidos/revisionDeLinea.js");
const escritorio = await import("@/lib/pedidos/preparacionEscritorio.js");
const cambio = await import("@/lib/pedidos/cambiarPorOtro.js");

const preparar = (token, args) => herramienta(token, "preparar_pedido_deposito", args);
/** Lo que sigue de la siembra de esta sección; lo llena la primera prueba. */
const S = {};

async function sembrarPreparar() {
  const grupoA = await db.grupo.findUniqueOrThrow({ where: { nombre: "Grupo Base" } });
  const frio = await db.local.create({ data: { nombre: `Depósito Frío ${SUFIJO}`, tipo: "deposito", es_deposito: true, activo: true } });
  await db.grupoDeposito.create({ data: { grupoId: grupoA.id, localId: frio.id } });
  const producto = async (nombre, codigo, extra = {}, { enFrio = false } = {}) => {
    const base = await db.productoBase.create({
      data: { grupoId: grupoA.id, creadoEnLocalId: F.dep.id, nombre, codigo_barra: codigo, precio_costo: 100, precio_venta: 150, unidad_medida: "unidad", ...extra },
    });
    const pl = await db.productoLocal.create({ data: { localId: F.dep.id, baseId: base.id, precio_costo: 100, precio_venta: 150 } });
    await db.stockLocal.create({ data: { localId: F.dep.id, productoId: pl.id, cantidad: 100 } });
    let plFrio = null;
    if (enFrio) {
      plFrio = (await db.productoLocal.create({ data: { localId: frio.id, baseId: base.id, precio_costo: 100, precio_venta: 150 } })).id;
      await db.stockLocal.create({ data: { localId: frio.id, productoId: plFrio, cantidad: 50 } });
    }
    return { ...base, plId: pl.id, plFrio };
  };
  // Prefijo 787: el 786 es del pedido del local, más arriba.
  const p = {
    arroz: await producto(`${SUFIJO} Arroz prep`, `787${SUFIJO}01`),
    fideo: await producto(`${SUFIJO} Fideo prep`, `787${SUFIJO}02`),
    gaseosa: await producto(`${SUFIJO} Gaseosa prep`, `787${SUFIJO}03`, { unidad_medida: "pack", factor_pack: 10, modo_envio: "SOLO_BULTO" }),
    verde: await producto(`${SUFIJO} Poett verde`, `787${SUFIJO}04`),
    rosa: await producto(`${SUFIJO} Poett rosa`, `787${SUFIJO}05`),
    lavanda: await producto(`${SUFIJO} Poett lavanda`, `787${SUFIJO}06`),
    // A granel: se pide en kilos y el depósito lo pesa. Está también en el frío.
    queso: await producto(`${SUFIJO} Queso cremoso`, `787${SUFIJO}07`, { unidad_medida: "kg" }, { enFrio: true }),
    // Por pieza con peso de referencia: se pide contando piezas y se pesa.
    salame: await producto(`${SUFIJO} Salame pieza`, `787${SUFIJO}08`, { unidad_medida: "kg", modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 0.5 }),
  };
  const rol = await db.rol.create({ data: { nombre: `MCP preparar ${SUFIJO}`, permisos: ["pos_transferencias.ver", "pos_transferencias.enviar", "pos.usar"] } });
  const usuario = async (nombre, localId) =>
    db.usuario.create({ data: { nombre, email: `${nombre}.${SUFIJO}@prueba.invalid`, passwordHash: await bcrypt.hash(CLAVE, 4), rolId: rol.id, localId, activo: true } });
  const uCentral = await usuario("prepara-central", F.dep.id);
  const uFrio = await usuario("prepara-frio", frio.id);
  return { frio, p, uCentral, uFrio };
}

/** Un local nuevo de la empresa con su pedido ENVIADO al depósito, armado y enviado como en la pantalla del local. */
async function pedidoEnviado(nombre, renglones) {
  const grupoA = await db.grupo.findUniqueOrThrow({ where: { nombre: "Grupo Base" } });
  const local = await db.local.create({ data: { nombre: `Local ${nombre} ${SUFIJO}`, tipo: "local", activo: true } });
  await db.grupoLocal.create({ data: { grupoId: grupoA.id, localId: local.id } });
  const r = datosDe(await armar(tAdm, { localId: local.id, renglones: renglones.map(([prod, cantidad]) => ({ texto: prod.codigo_barra, cantidad })) }));
  assert.equal(r.pendientes, 0, JSON.stringify(r.renglones));
  const envio = await enviarComoLaPantalla(local, r.pedido);
  assert.equal(envio.status, 200, JSON.stringify(envio.datos));
  const pos = await db.posTransferencia.findUnique({ where: { id: r.pedido } });
  assert.equal(pos.origenId, F.dep.id, "el pedido salió para otro depósito");
  assert.equal(pos.estado, "Solicitado");
  return { local, posId: r.pedido };
}

/** Las líneas del pedido como las guarda la base, por producto pedido. */
async function lineasPreparadas(posId) {
  const ds = await db.posTransferenciaDetalle.findMany({ where: { posTransferenciaId: posId }, include: { producto: true }, orderBy: { id: "asc" } });
  return Object.fromEntries(
    ds.map((d) => [
      d.producto.baseId,
      {
        preparado: Number(d.preparado),
        unidadPreparada: d.unidadPreparada,
        revisado: d.revisadoEn != null,
        revisadoEn: d.revisadoEn?.toISOString() ?? null,
        reemplazoProductoId: d.reemplazoProductoId,
        resueltoPorDepositoId: d.resueltoPorDepositoId,
      },
    ])
  );
}
/** El stock de los dos depósitos, por productoLocal. */
const stockDeLosDepositos = async () =>
  Object.fromEntries((await db.stockLocal.findMany({ where: { localId: { in: [F.dep.id, S.frio.id] } } })).map((s) => [`${s.localId}:${s.productoId}`, Number(s.cantidad)]));
/** Una ruta del depósito como la llama su pantalla, con la cookie del login real. */
async function comoElDeposito(cookie, handler, ruta, { metodo = "GET", cuerpo } = {}) {
  const res = await handler(pedido(ruta, { metodo, headers: { cookie }, cuerpo }));
  return { status: res.status, datos: await json(res) };
}

test("preparar en el depósito: va completo, no hay y corregir en la presentación del renglón; no envía y no mueve stock", async () => {
  Object.assign(S, await sembrarPreparar());
  S.eCentral = await conectar(S.uCentral, { escritura: true });
  S.eFrio = await conectar(S.uFrio, { escritura: true });
  // Quien solo prepara en el depósito puede elegir "editar" al conectar el chat.
  assert.match(S.eCentral.tokens.scope, /escritura/);
  const { p } = S;
  S.uno = await pedidoEnviado("prep uno", [[p.arroz, 3], [p.fideo, 2], [p.gaseosa, 2], [p.verde, 1], [p.queso, 2], [p.salame, 2]]);
  S.renglonesUno = [
    { texto: `${SUFIJO} Arroz prep`, accion: "va_completo" },
    { texto: "fideo", accion: "no_hay" },
    { texto: p.gaseosa.codigo_barra, accion: "corregir", cantidad: 1 },
  ];
  const stockAntes = await stockDeLosDepositos();

  const r = datosDe(await preparar(S.eCentral.tokens.access_token, { pedido: S.uno.posId, renglones: S.renglonesUno }));
  assert.equal(r.detalle.pedido, S.uno.posId);
  assert.equal(r.detalle.local, S.uno.local.nombre);
  assert.deepEqual(r.acciones.map((x) => [x.estado, x.renglon.productoId, x.renglon.pidio, x.renglon.quedo, x.renglon.va ?? null]), [
    ["hecho", p.arroz.id, "3 UNIDAD", "✓ Va completo", "3 UNIDAD"],
    ["hecho", p.fideo.id, "2 UNIDAD", "No hay", "0 UNIDAD"],
    // Pedido en packs, corregido en packs: lo dice como la pantalla.
    ["hecho", p.gaseosa.id, "2 PACK x10", "✓ Corregido · va 1", "1 PACK x10"],
  ]);
  assert.equal(r.detalle.totales.pendientes, 3);
  assert.equal(r.detalle.listoParaEnviar, false);
  assert.deepEqual(r.detalle.renglones.filter((x) => x.estado === "pendiente").map((x) => x.productoId).sort(), [p.verde.id, p.queso.id, p.salame.id].sort());
  assert.match(r.detalle.link, new RegExp(`/modulos/pos-transferencias/nueva\\?posId=${S.uno.posId}$`));

  const l = await lineasPreparadas(S.uno.posId);
  assert.deepEqual([l[p.arroz.id].preparado, l[p.arroz.id].unidadPreparada, l[p.arroz.id].revisado], [3, "UNIDAD", true]);
  assert.deepEqual([l[p.fideo.id].preparado, l[p.fideo.id].revisado], [0, true]);
  assert.deepEqual([l[p.gaseosa.id].preparado, l[p.gaseosa.id].unidadPreparada], [1, "BULTO"]);
  assert.equal(l[p.verde.id].revisado, false);
  assert.equal(l[p.arroz.id].resueltoPorDepositoId, F.dep.id);

  assert.equal((await db.posTransferencia.findUnique({ where: { id: S.uno.posId } })).estado, "Solicitado", "el chat envió el pedido");
  assert.deepEqual(await stockDeLosDepositos(), stockAntes, "preparar movió stock");
});

test("preparar en el depósito: marcar lo mismo dos veces no cambia nada", async () => {
  assert.ok(S.uno, "falta la primera prueba");
  const antes = await lineasPreparadas(S.uno.posId);
  const r = datosDe(await preparar(S.eCentral.tokens.access_token, { pedido: S.uno.posId, renglones: S.renglonesUno }));
  assert.deepEqual(r.acciones.map((x) => x.estado), ["ya estaba así", "ya estaba así", "ya estaba así"]);
  assert.deepEqual(r.acciones.map((x) => x.renglon.quedo), ["✓ Va completo", "No hay", "✓ Corregido · va 1"]);
  assert.deepEqual(await lineasPreparadas(S.uno.posId), antes, "el reintento reescribió renglones");
});

test("preparar en el depósito: un texto que da varios renglones vuelve con los candidatos y no toca nada", async () => {
  const antes = await lineasPreparadas(S.uno.posId);
  const r = datosDe(await preparar(S.eCentral.tokens.access_token, { pedido: S.uno.posId, renglones: [{ texto: "prep", accion: "va_completo" }] }));
  assert.equal(r.acciones[0].estado, "pendiente");
  assert.match(r.acciones[0].motivo, /3 renglones/);
  assert.deepEqual(r.acciones[0].candidatos.map((c) => c.productoId).sort(), [S.p.arroz.id, S.p.fideo.id, S.p.gaseosa.id].sort());
  // Lo que no está en el pedido no es un renglón.
  const fuera = datosDe(await preparar(S.eCentral.tokens.access_token, { pedido: S.uno.posId, renglones: [{ texto: `${SUFIJO} Poett rosa`, accion: "no_hay" }] }));
  assert.equal(fuera.acciones[0].estado, "pendiente");
  assert.deepEqual(fuera.acciones[0].candidatos, []);
  // Un productoId que no aparece buscando ese texto, tampoco.
  const ajeno = datosDe(await preparar(S.eCentral.tokens.access_token, { pedido: S.uno.posId, renglones: [{ texto: "fideo", productoId: S.p.arroz.id, accion: "no_hay" }] }));
  assert.equal(ajeno.acciones[0].estado, "pendiente");
  assert.deepEqual(await lineasPreparadas(S.uno.posId), antes);
});

test("preparar en el depósito: lo que se pesa se corrige por peso, y pedido en piezas no tiene va completo", async () => {
  const { p } = S;
  const t = S.eCentral.tokens.access_token;
  const sinPeso = datosDe(await preparar(t, { pedido: S.uno.posId, renglones: [{ texto: "queso", accion: "corregir", cantidad: 2 }] }));
  assert.equal(sinPeso.acciones[0].estado, "pendiente");
  assert.match(sinPeso.acciones[0].motivo, /peso/);
  const enPiezas = datosDe(await preparar(t, { pedido: S.uno.posId, renglones: [{ texto: "salame", accion: "va_completo" }] }));
  assert.equal(enPiezas.acciones[0].estado, "pendiente");
  assert.match(enPiezas.acciones[0].motivo, /se pesa/);
  const decimales = datosDe(await preparar(t, { pedido: S.uno.posId, renglones: [{ texto: "arroz", accion: "corregir", cantidad: 1.5 }] }));
  assert.equal(decimales.acciones[0].estado, "pendiente");
  assert.equal((await lineasPreparadas(S.uno.posId))[p.queso.id].revisado, false);

  const r = datosDe(
    await preparar(t, {
      pedido: S.uno.posId,
      renglones: [
        { texto: "queso", accion: "corregir", peso: 1.853 },
        { texto: "salame", accion: "corregir", peso: 0.98 },
      ],
    })
  );
  assert.deepEqual(r.acciones.map((x) => [x.estado, x.renglon.pidio, x.renglon.va]), [
    ["hecho", "2,000 KG", "1,853 KG"],
    ["hecho", "2 u", "0,980 KG"],
  ]);
  const l = await lineasPreparadas(S.uno.posId);
  assert.deepEqual([l[p.queso.id].preparado, l[p.queso.id].unidadPreparada], [1.853, "UNIDAD"]);
  assert.deepEqual([l[p.salame.id].preparado, l[p.salame.id].unidadPreparada], [0.98, "UNIDAD"]);
  assert.equal(r.detalle.totales.pendientes, 1);
});

test("preparar en el depósito: reemplazar por otro producto (el caso Poett), con la regla de candidatos de la hoja, y desmarcar", async () => {
  const { p } = S;
  const t = S.eCentral.tokens.access_token;
  const verde = { pedido: S.uno.posId };
  // Por nombre: la hoja lo muestra para elegir, aunque sea uno. No escribe.
  const r1 = datosDe(await preparar(t, { ...verde, renglones: [{ texto: "poett", accion: "reemplazar", reemplazo: { texto: `${SUFIJO} poett rosa` } }] }));
  assert.equal(r1.acciones[0].estado, "pendiente");
  assert.deepEqual(r1.acciones[0].candidatos.map((c) => c.productoId), [p.rosa.id]);
  assert.equal((await lineasPreparadas(S.uno.posId))[p.verde.id].revisado, false);

  // Confirmado por el usuario: va el rosa, con lo pedido.
  const r2 = datosDe(await preparar(t, { ...verde, renglones: [{ texto: "poett", accion: "reemplazar", reemplazo: { texto: `${SUFIJO} poett rosa`, productoId: p.rosa.id } }] }));
  assert.equal(r2.acciones[0].estado, "hecho");
  assert.equal(r2.acciones[0].renglon.quedo, "✓ Reemplazo");
  assert.deepEqual(r2.acciones[0].renglon.vaEnLugar, { productoId: p.rosa.id, producto: p.rosa.nombre });
  assert.equal(r2.acciones[0].renglon.va, "1 UNIDAD");
  let l = (await lineasPreparadas(S.uno.posId))[p.verde.id];
  assert.deepEqual([l.reemplazoProductoId, l.preparado, l.unidadPreparada], [p.rosa.plId, 1, "UNIDAD"]);
  // Marcar lo mismo otra vez no reescribe.
  const otraVez = datosDe(await preparar(t, { ...verde, renglones: [{ texto: "poett", accion: "reemplazar", reemplazo: { texto: `${SUFIJO} poett rosa`, productoId: p.rosa.id } }] }));
  assert.equal(otraVez.acciones[0].estado, "ya estaba así");
  assert.equal((await lineasPreparadas(S.uno.posId))[p.verde.id].revisadoEn, l.revisadoEn);

  // Por código exacto: ese producto, sin preguntar, con otra cantidad.
  const r3 = datosDe(await preparar(t, { ...verde, renglones: [{ productoId: p.verde.id, accion: "reemplazar", cantidad: 2, reemplazo: { texto: p.lavanda.codigo_barra } }] }));
  assert.equal(r3.acciones[0].estado, "hecho");
  l = (await lineasPreparadas(S.uno.posId))[p.verde.id];
  assert.deepEqual([l.reemplazoProductoId, l.preparado], [p.lavanda.plId, 2]);
  // Un código que no es de nada: lo dice y no sigue.
  const nada = datosDe(await preparar(t, { ...verde, renglones: [{ productoId: p.verde.id, accion: "reemplazar", reemplazo: { texto: "7799999999999" } }] }));
  assert.equal(nada.acciones[0].estado, "pendiente");

  // Desmarcar: el reemplazo se deshace y el renglón vuelve a pendiente.
  const r4 = datosDe(await preparar(t, { ...verde, renglones: [{ productoId: p.verde.id, accion: "desmarcar" }] }));
  assert.deepEqual([r4.acciones[0].estado, r4.acciones[0].renglon.quedo], ["hecho", "Pendiente"]);
  l = (await lineasPreparadas(S.uno.posId))[p.verde.id];
  assert.deepEqual([l.revisado, l.reemplazoProductoId, l.preparado], [false, null, 0]);
  const yaPendiente = datosDe(await preparar(t, { ...verde, renglones: [{ productoId: p.verde.id, accion: "desmarcar" }] }));
  assert.equal(yaPendiente.acciones[0].estado, "ya estaba así");

  // "Reemplazar" por el mismo que pidieron es va completo, como en la hoja.
  const mismo = datosDe(await preparar(t, { ...verde, renglones: [{ productoId: p.verde.id, accion: "reemplazar", reemplazo: { texto: p.verde.codigo_barra } }] }));
  assert.deepEqual([mismo.acciones[0].estado, mismo.acciones[0].renglon.quedo], ["hecho", "✓ Va completo"]);
  assert.equal((await lineasPreparadas(S.uno.posId))[p.verde.id].reemplazoProductoId, null);
  // Con eso no queda nada sin definir.
  assert.equal(mismo.detalle.totales.pendientes, 0);
  assert.equal(mismo.detalle.listoParaEnviar, true);
  assert.equal((await db.posTransferencia.findUnique({ where: { id: S.uno.posId } })).estado, "Solicitado");
});

test("preparar en el depósito: dos depósitos arman el mismo pedido, queda listo cuando no queda nada sin definir, y el stock se mueve recién al enviar en la pantalla", async () => {
  const { p } = S;
  const dos = await pedidoEnviado("prep dos", [[p.arroz, 1], [p.queso, 2]]);
  const stockAntes = await stockDeLosDepositos();

  const central = datosDe(await preparar(S.eCentral.tokens.access_token, { localQuePidio: dos.local.id, renglones: [{ texto: "arroz", accion: "va_completo" }] }));
  assert.equal(central.detalle.pedido, dos.posId, "no tomó el pedido pendiente del local");
  assert.deepEqual([central.detalle.totales.pendientes, central.detalle.listoParaEnviar], [1, false]);

  // El frío encuentra el mismo pedido por el local y resuelve lo suyo.
  const frio = datosDe(await preparar(S.eFrio.tokens.access_token, { localQuePidio: dos.local.id, renglones: [{ texto: "queso", accion: "corregir", peso: 2.1 }] }));
  assert.equal(frio.detalle.pedido, dos.posId);
  assert.equal(frio.acciones[0].renglon.resueltoPor, S.frio.nombre);
  // Cada renglón dice qué depósito lo resolvió, el frío o el de mercadería.
  assert.deepEqual(Object.fromEntries(frio.detalle.renglones.map((x) => [x.productoId, x.resueltoPor])), { [p.arroz.id]: F.dep.nombre, [p.queso.id]: S.frio.nombre });
  assert.deepEqual([frio.detalle.totales.pendientes, frio.detalle.listoParaEnviar, frio.detalle.porcentajePreparado], [0, true, 100]);
  const l = await lineasPreparadas(dos.posId);
  assert.equal(l[p.arroz.id].resueltoPorDepositoId, F.dep.id);
  assert.equal(l[p.queso.id].resueltoPorDepositoId, S.frio.id);

  // Listo no es enviado: nada salió ni se movió.
  assert.equal((await db.posTransferencia.findUnique({ where: { id: dos.posId } })).estado, "Solicitado");
  assert.deepEqual(await stockDeLosDepositos(), stockAntes);

  // "Enviar al local", por la ruta de la pantalla: recién ahí sale de cada depósito.
  const cookie = await entrar(S.uCentral);
  const envio = await comoElDeposito(cookie, rutasPreparar.enviar.POST, "/api/pos-transferencias/enviar", { metodo: "POST", cuerpo: { posId: dos.posId } });
  assert.equal(envio.status, 200, JSON.stringify(envio.datos));
  const despues = await stockDeLosDepositos();
  assert.equal(despues[`${F.dep.id}:${p.arroz.plId}`], stockAntes[`${F.dep.id}:${p.arroz.plId}`] - 1);
  assert.equal(despues[`${S.frio.id}:${p.queso.plFrio}`], Number((stockAntes[`${S.frio.id}:${p.queso.plFrio}`] - 2.1).toFixed(3)));

  // Enviado, ya no se prepara.
  const tarde = await preparar(S.eCentral.tokens.access_token, { pedido: dos.posId, renglones: [{ texto: "arroz", accion: "no_hay" }] });
  assert.equal(tarde.isError, true);
  // Y el local ya no tiene pedido pendiente.
  const ninguno = await preparar(S.eCentral.tokens.access_token, { localQuePidio: dos.local.id, renglones: [{ texto: "arroz", accion: "no_hay" }] });
  assert.equal(ninguno.isError, true);
  assert.match(ninguno.content[0].text, /pendientes/);
});

test("preparar en el depósito: el MCP deja el pedido igual que la pantalla", async () => {
  const { p } = S;
  const lista = [[p.arroz, 3], [p.fideo, 2], [p.gaseosa, 2], [p.verde, 1], [p.queso, 2]];
  const enPantalla = await pedidoEnviado("prep pantalla", lista);
  const enChat = await pedidoEnviado("prep chat", lista);

  // La pantalla: lee el pedido con su ruta y guarda con los cuerpos de sus botones.
  const cookie = await entrar(S.uCentral);
  const det = await comoElDeposito(cookie, rutasPedido.depositoDetalle.GET, `/api/pos-transferencias/detalle?posId=${enPantalla.posId}`);
  const de = (prod) => det.datos.item.detalles.find((x) => x.baseId === prod.id);
  const busca = await comoElDeposito(cookie, rutasPreparar.buscar.GET, `/api/pos-transferencias/buscarProductos?q=${p.rosa.codigo_barra}&origenId=${F.dep.id}`);
  const rosa = busca.datos.items.find((x) => x.baseId === p.rosa.id);
  const inicial = cambio.cantidadInicial(de(p.verde), rosa);
  const cuerpos = [
    [de(p.arroz), revision.vaCompleto(de(p.arroz))],
    [de(p.fideo), revision.NO_HAY],
    [de(p.gaseosa), escritorio.cuerpoDeVa(de(p.gaseosa), "1")],
    [de(p.verde), cambio.cuerpoDelCambio(rosa, inicial, inicial.valor)],
    [de(p.queso), escritorio.cuerpoDeVa(de(p.queso), "1,25")],
  ];
  for (const [linea, cuerpo] of cuerpos) {
    const g = await comoElDeposito(cookie, rutasPedido.depositoEditar.POST, "/api/pos-transferencias/detalle/editar", { metodo: "POST", cuerpo: { detalleId: linea.detalleId, ...cuerpo } });
    assert.equal(g.status, 200, JSON.stringify(g.datos));
  }

  // El chat, con lo mismo dicho en palabras.
  const r = datosDe(
    await preparar(S.eCentral.tokens.access_token, {
      pedido: enChat.posId,
      renglones: [
        { texto: "arroz", accion: "va_completo" },
        { texto: "fideo", accion: "no_hay" },
        { texto: "gaseosa", accion: "corregir", cantidad: 1 },
        { texto: "poett", accion: "reemplazar", reemplazo: { texto: p.rosa.codigo_barra } },
        { texto: "queso", accion: "corregir", peso: 1.25 },
      ],
    })
  );
  assert.deepEqual(r.acciones.map((x) => x.estado), ["hecho", "hecho", "hecho", "hecho", "hecho"]);

  const sinFecha = (ls) => Object.fromEntries(Object.entries(ls).map(([k, { revisadoEn, ...v }]) => [k, v]));
  assert.deepEqual(sinFecha(await lineasPreparadas(enChat.posId)), sinFecha(await lineasPreparadas(enPantalla.posId)));
  // Y la pantalla lo cuenta igual: lo que lee del pedido coincide.
  const leer = async (posId) => (await comoElDeposito(cookie, rutasPedido.depositoDetalle.GET, `/api/pos-transferencias/detalle?posId=${posId}`)).datos.item.detalles;
  const comoLoVe = (ds) => ds.map((d) => [d.baseId, escritorio.estadoEnTexto(d), d.reemplazo?.baseId ?? null]).sort((a, b) => a[0] - b[0]);
  assert.deepEqual(comoLoVe(await leer(enChat.posId)), comoLoVe(await leer(enPantalla.posId)));
});

test("preparar en el depósito: sin el permiso de preparar no corre, y un local no prepara", async () => {
  const antes = await lineasPreparadas(S.uno.posId);
  // El usuario de un local, con el permiso de su pedido pero no el de preparar.
  const r = await preparar(ePedidor.tokens.access_token, { pedido: S.uno.posId, renglones: [{ texto: "arroz", accion: "no_hay" }] });
  assert.equal(r.isError, true);
  assert.deepEqual(await lineasPreparadas(S.uno.posId), antes);
});

test("preparar en el depósito: lo que guarda queda en la Bitácora con origen MCP", async () => {
  const { conAuditoriaPropia, getStore } = await import("@/lib/auditoria/contexto.js");
  const { flushAuditoria } = await import("@/lib/auditoria/interceptor.js");
  const tres = await pedidoEnviado("prep bitacora", [[S.p.arroz, 1]]);
  const linea = (await db.posTransferenciaDetalle.findFirst({ where: { posTransferenciaId: tres.posId } }));
  const cookie = await entrar(S.uCentral);
  const filas = () => db.auditoriaBitacora.count({ where: { origen: "MCP", entidadId: String(tres.posId) } });
  const antes = await filas();
  // La ruta que llama la herramienta, corrida como la corre el MCP (`llamarRuta`), volcando la Bitácora a mano: `after()` no corre fuera de Next.
  let res;
  await conAuditoriaPropia(
    async () => {
      res = await comoElDeposito(cookie, rutasPedido.depositoEditar.POST, "/api/pos-transferencias/detalle/editar", { metodo: "POST", cuerpo: { detalleId: linea.id, ...revision.NO_HAY } });
      await flushAuditoria(db, getStore());
    },
    { origen: "MCP" }
  );
  assert.equal(res.status, 200, JSON.stringify(res.datos));
  assert.ok((await filas()) > antes, "lo preparado no quedó en la Bitácora con origen MCP");
});

// ── CONSULTAR LOS PEDIDOS DEL DEPÓSITO, DESDE EL CHAT ─────────────────────
//
// `consultar_pedidos_deposito`, solo lectura. Usa los depósitos, productos y
// usuarios de la sección de arriba. El circuito es el de la orden:
// consultar → preparar con el `productoId` del renglón → consultar, y lo que
// devuelven las dos herramientas tiene que ser lo mismo.

const consultarPedidos = (token, args = {}) => herramienta(token, "consultar_pedidos_deposito", args);
/** Lo que sigue de esta sección; lo llena la primera prueba. */
const Q = {};

test("consultar pedidos: detalle con un renglón en cada estado, el productoId sirve en preparar, y preparar devuelve lo mismo que consultar", async () => {
  assert.ok(S.uCentral, "falta la sección de preparar");
  const { p } = S;
  // De solo lectura: sin elegir "editar" al conectar.
  Q.lCentral = await conectar(S.uCentral);
  const t = Q.lCentral.tokens.access_token;
  Q.cuatro = await pedidoEnviado("consulta estados", [[p.arroz, 3], [p.fideo, 2], [p.queso, 2], [p.verde, 1], [p.gaseosa, 2]]);

  const c0 = datosDe(await consultarPedidos(t, { pedido: Q.cuatro.posId })).detalle;
  assert.deepEqual([c0.pedido, c0.local, c0.estado, c0.porcentajePreparado, c0.listoParaEnviar], [Q.cuatro.posId, Q.cuatro.local.nombre, "Solicitado", 0, false]);
  assert.ok(c0.renglones.every((x) => x.estado === "pendiente" && x.quedo === "Pendiente"));
  const id = (prod) => c0.renglones.find((x) => x.producto === prod.nombre).productoId;
  assert.deepEqual(c0.renglones.find((x) => x.productoId === p.gaseosa.id).pidio, "2 PACK x10");
  assert.equal(c0.renglones.find((x) => x.productoId === p.queso.id).seCargaPorPeso, true);
  assert.match(c0.link, new RegExp(`/modulos/pos-transferencias/nueva\\?posId=${Q.cuatro.posId}$`));

  // El productoId de la consulta, tal cual, en preparar.
  const r = datosDe(
    await preparar(S.eCentral.tokens.access_token, {
      pedido: Q.cuatro.posId,
      renglones: [
        { productoId: id(p.arroz), accion: "va_completo" },
        { productoId: id(p.fideo), accion: "no_hay" },
        { productoId: id(p.queso), accion: "corregir", peso: 1.9 },
        { productoId: id(p.verde), accion: "reemplazar", reemplazo: { texto: p.rosa.codigo_barra } },
      ],
    })
  );
  assert.deepEqual(r.acciones.map((x) => x.estado), ["hecho", "hecho", "hecho", "hecho"]);

  const c1 = datosDe(await consultarPedidos(t, { pedido: Q.cuatro.posId })).detalle;
  // La misma forma y los mismos valores, porcentaje y "listo" incluidos.
  assert.deepEqual(c1, r.detalle);
  const estados = Object.fromEntries(c1.renglones.map((x) => [x.productoId, x.estado]));
  assert.deepEqual(estados, {
    [p.arroz.id]: "preparado",
    [p.fideo.id]: "no_hay",
    [p.queso.id]: "corregido",
    [p.verde.id]: "reemplazado",
    [p.gaseosa.id]: "pendiente",
  });
  const queso = c1.renglones.find((x) => x.productoId === p.queso.id);
  assert.deepEqual([queso.pidio, queso.va, queso.resueltoPor], ["2,000 KG", "1,900 KG", F.dep.nombre]);
  const verde = c1.renglones.find((x) => x.productoId === p.verde.id);
  assert.deepEqual([verde.vaEnLugar, verde.va], [{ productoId: p.rosa.id, producto: p.rosa.nombre }, "1 UNIDAD"]);
  assert.equal(c1.renglones.find((x) => x.productoId === p.gaseosa.id).resueltoPor, undefined);
  assert.deepEqual(c1.totales, { renglones: 5, preparados: 4, completos: 1, corregidos: 1, faltantes: 1, reemplazos: 1, agregados: 0, pendientes: 1 });
  assert.deepEqual([c1.porcentajePreparado, c1.listoParaEnviar], [80, false]);

  // El stock de cada renglón es el que ve la pantalla del depósito.
  const cookie = await entrar(S.uCentral);
  const det = await comoElDeposito(cookie, rutasPedido.depositoDetalle.GET, `/api/pos-transferencias/detalle?posId=${Q.cuatro.posId}`);
  assert.deepEqual(
    Object.fromEntries(c1.renglones.map((x) => [x.productoId, x.stockEnElDeposito])),
    Object.fromEntries(det.datos.item.detalles.map((d) => [d.baseId, Number(d.stockActual)]))
  );
  const enLaBase = await db.stockLocal.findFirst({ where: { localId: F.dep.id, productoId: p.arroz.plId } });
  assert.equal(c1.renglones.find((x) => x.productoId === p.arroz.id).stockEnElDeposito, Number(enLaBase.cantidad));

  // El último renglón: queda listo, y la consulta lo dice igual que preparar.
  const fin = datosDe(await preparar(S.eCentral.tokens.access_token, { pedido: Q.cuatro.posId, renglones: [{ productoId: id(p.gaseosa), accion: "va_completo" }] }));
  const c2 = datosDe(await consultarPedidos(t, { pedido: Q.cuatro.posId })).detalle;
  assert.deepEqual(c2, fin.detalle);
  assert.deepEqual([c2.totales.pendientes, c2.porcentajePreparado, c2.listoParaEnviar], [0, 100, true]);
});

test("consultar pedidos: la lista del depósito, de los más nuevos a los más viejos, con y sin filtros", async () => {
  assert.ok(Q.cuatro, "falta la primera prueba");
  const { p } = S;
  const t = Q.lCentral.tokens.access_token;
  Q.mitad = await pedidoEnviado("consulta mitad", [[p.arroz, 1], [p.fideo, 1]]);
  datosDe(await preparar(S.eCentral.tokens.access_token, { pedido: Q.mitad.posId, renglones: [{ texto: "arroz", accion: "va_completo" }] }));
  Q.nuevo = await pedidoEnviado("consulta nuevo", [[p.arroz, 1]]);

  const todos = datosDe(await consultarPedidos(t));
  const nums = todos.pedidos.map((x) => x.pedido);
  // Los tres son los más nuevos: están en la primera página.
  for (const n of [Q.cuatro.posId, Q.mitad.posId, Q.nuevo.posId]) assert.ok(nums.includes(n), `falta el pedido ${n}`);
  assert.equal(todos.total, await db.posTransferencia.count({ where: { estado: "Solicitado", origenId: F.dep.id } }));
  // La base guarda los pedidos de las corridas anteriores: hay más de una página.
  assert.deepEqual([todos.pagina, todos.totalPaginas, todos.pedidos.length], [1, Math.ceil(todos.total / 20), Math.min(20, todos.total)]);
  assert.ok(todos.pedidos.every((x) => x.estado === "Solicitado"), "la lista por defecto trae algo que no está pendiente");
  const segunda = datosDe(await consultarPedidos(t, { pagina: 2 }));
  const fechas = [...todos.pedidos, ...segunda.pedidos].map((x) => new Date(x.fecha).getTime());
  assert.deepEqual(fechas, [...fechas].sort((a, b) => b - a), "no viene de los más nuevos a los más viejos");
  assert.ok(!segunda.pedidos.some((x) => nums.includes(x.pedido)), "un pedido sale en dos páginas");
  // Lo que no se envió todavía no está (el pedido "prep dos" ya se envió al local).
  const de = (n) => todos.pedidos.find((x) => x.pedido === n);
  assert.deepEqual(
    [Q.nuevo.posId, Q.mitad.posId, Q.cuatro.posId].map((n) => [de(n).preparacion, de(n).renglones, de(n).preparados, de(n).porcentajePreparado, de(n).listoParaEnviar]),
    [
      ["nuevo", 1, 0, 0, false],
      ["en preparación", 2, 1, 50, false],
      ["listo para enviar", 5, 5, 100, true],
    ]
  );
  assert.equal(de(Q.cuatro.posId).local, Q.cuatro.local.nombre);
  assert.match(de(Q.cuatro.posId).link, new RegExp(`/modulos/pos-transferencias/nueva\\?posId=${Q.cuatro.posId}$`));
  // El porcentaje y "listo" de la lista son los del detalle (la misma regla).
  for (const n of [Q.nuevo.posId, Q.mitad.posId, Q.cuatro.posId]) {
    const d = datosDe(await consultarPedidos(t, { pedido: n })).detalle;
    assert.deepEqual([de(n).porcentajePreparado, de(n).listoParaEnviar, de(n).preparados], [d.porcentajePreparado, d.listoParaEnviar, d.totales.preparados], `pedido ${n}`);
  }

  const delLocal = datosDe(await consultarPedidos(t, { localQuePidio: Q.mitad.local.id }));
  assert.deepEqual(delLocal.pedidos.map((x) => x.pedido), [Q.mitad.posId]);
  const porEtapa = async (estado) => datosDe(await consultarPedidos(t, { estado }));
  const [nuevos, enPrep, listos] = [await porEtapa("nuevo"), await porEtapa("en_preparacion"), await porEtapa("listo_para_enviar")];
  const n = (r) => r.pedidos.map((x) => x.pedido);
  assert.ok(n(nuevos).includes(Q.nuevo.posId) && !n(nuevos).includes(Q.mitad.posId) && !n(nuevos).includes(Q.cuatro.posId));
  assert.ok(n(enPrep).includes(Q.mitad.posId) && !n(enPrep).includes(Q.nuevo.posId) && !n(enPrep).includes(Q.cuatro.posId));
  assert.ok(n(listos).includes(Q.cuatro.posId) && n(listos).includes(S.uno.posId) && !n(listos).includes(Q.mitad.posId));
  assert.ok(nuevos.pedidos.every((x) => x.preparacion === "nuevo") && listos.pedidos.every((x) => x.listoParaEnviar));
  // Las tres etapas son todos los pendientes, sin que sobre ni falte ninguno.
  assert.equal(nuevos.total + enPrep.total + listos.total, todos.total);
  // Los ya enviados no son de esta lista: dice dónde están.
  const enviados = await consultarPedidos(t, { estado: "enviado" });
  assert.equal(enviados.isError, true);
  assert.match(enviados.content[0].text, /consultar_transferencias/);
  // Una página que no existe viene vacía, con el total.
  const lejos = datosDe(await consultarPedidos(t, { pagina: 99 }));
  assert.deepEqual([lejos.pedidos.length, lejos.total], [0, todos.total]);
});

test("consultar pedidos: un local ve los suyos con su avance, y no ve los de otro local", async () => {
  assert.ok(Q.mitad, "falta la prueba de la lista");
  const rol = await db.rol.create({ data: { nombre: `MCP consulta local ${SUFIJO}`, permisos: ["pedidos.ver", "pos_transferencias.ver", "pos.usar"] } });
  const u = await db.usuario.create({
    data: { nombre: "consulta-local", email: `consulta-local.${SUFIJO}@prueba.invalid`, passwordHash: await bcrypt.hash(CLAVE, 4), rolId: rol.id, localId: Q.mitad.local.id, activo: true },
  });
  Q.lLocal = await conectar(u);
  const t = Q.lLocal.tokens.access_token;

  const suyos = datosDe(await consultarPedidos(t));
  assert.deepEqual(suyos.pedidos.map((x) => x.pedido), [Q.mitad.posId]);
  const mio = suyos.pedidos[0];
  assert.deepEqual([mio.estado, mio.preparacion, mio.preparados, mio.porcentajePreparado, mio.listoParaEnviar], ["Solicitado", "en preparación", 1, 50, false]);
  assert.match(mio.link, new RegExp(`/modulos/pedidos/historial/${Q.mitad.posId}$`));
  // El mismo avance que ve el depósito.
  const delDeposito = datosDe(await consultarPedidos(Q.lCentral.tokens.access_token, { localQuePidio: Q.mitad.local.id })).pedidos[0];
  assert.deepEqual([mio.porcentajePreparado, mio.listoParaEnviar], [delDeposito.porcentajePreparado, delDeposito.listoParaEnviar]);
  assert.deepEqual(datosDe(await consultarPedidos(t, { estado: "todos" })).pedidos.map((x) => x.pedido), [Q.mitad.posId]);
  assert.deepEqual(datosDe(await consultarPedidos(t, { estado: "enviado" })).pedidos, []);

  const det = datosDe(await consultarPedidos(t, { pedido: Q.mitad.posId })).detalle;
  assert.deepEqual([det.pedido, det.porcentajePreparado, det.totales.pendientes], [Q.mitad.posId, 50, 1]);
  assert.match(det.link, new RegExp(`/modulos/pedidos/historial/${Q.mitad.posId}$`));

  // Lo de otro local, ni en la lista ni en el detalle.
  const otro = await consultarPedidos(t, { localQuePidio: Q.cuatro.local.id });
  assert.equal(otro.isError, true);
  assert.match(otro.content[0].text, /sus propios pedidos/);
  const ajeno = await consultarPedidos(t, { pedido: Q.cuatro.posId });
  assert.equal(ajeno.isError, true);
  assert.ok(!ajeno.content[0].text.includes(Q.cuatro.local.nombre), "el error deja ver el pedido ajeno");
});

test("consultar pedidos: la consulta no escribe nada en la base, ni en la Bitácora", async () => {
  assert.ok(Q.lLocal, "falta la prueba del local");
  const antes = await filasDelErp();
  const tc = Q.lCentral.tokens.access_token;
  const tl = Q.lLocal.tokens.access_token;
  for (const [t, args] of [
    [tc, {}],
    [tc, { estado: "nuevo" }],
    [tc, { estado: "en_preparacion" }],
    [tc, { estado: "listo_para_enviar" }],
    [tc, { localQuePidio: Q.mitad.local.id }],
    [tc, { pedido: Q.cuatro.posId }],
    [tc, { pedido: Q.nuevo.posId }],
    [tc, { estado: "enviado" }],
    [tl, {}],
    [tl, { estado: "todos" }],
    [tl, { pedido: Q.mitad.posId }],
    [tl, { pedido: Q.cuatro.posId }],
    [S.eFrio.tokens.access_token, { pedido: Q.cuatro.posId }],
  ]) {
    await consultarPedidos(t, args);
  }
  assert.deepEqual(await filasDelErp(), antes);
});

// ── LA VENTA EN ESPERA (armar_carrito_pos) ────────────────────────────────
//
// Con ubicaciones propias de esta corrida: el chip cuenta las ventas en espera
// de la ubicación y el buscador del POS encuentra los productos por nombre;
// sobre "Local 1", las dos cosas dependerían de cuántas corridas hubo antes.

const rutasEspera = {
  lista: await import("@/app/api/pos-ventas/en-espera/route.js"),
  una: await import("@/app/api/pos-ventas/en-espera/[id]/route.js"),
  retomar: await import("@/app/api/pos-ventas/en-espera/[id]/retomar/route.js"),
  crearVenta: await import("@/app/api/pos-ventas/crear/route.js"),
};
const { carritoDeLaVentaEnEspera, ERROR_YA_RETOMADA } = await import("@/lib/pos-ventas/ventaEnEspera.js");
const { itemsCrearPayload } = await import("@/lib/pos-ventas/payloadVenta.js");
const { sumarSubtotales } = await import("@/lib/pos-ventas/lineaPorImporte.js");
const { crearProductoVendible, abrirTurnoDePrueba, crearOperadorDeCaja } = await import("../pruebas-db/fixturePos.mjs");
const { firmarTokenOperador, OperadorCookie } = await import("@/lib/operador.js");

const V = {};

async function sembrarEspera() {
  const grupoA = await db.grupo.findUniqueOrThrow({ where: { nombre: "Grupo Base" } });
  const nuevoLocal = async (nombre) => {
    const l = await db.local.create({ data: { nombre: `${nombre} ${SUFIJO}`, tipo: "local", activo: true } });
    await db.grupoLocal.create({ data: { grupoId: grupoA.id, localId: l.id } });
    return l;
  };
  V.local = await nuevoLocal("Local espera");
  V.otro = await nuevoLocal("Local espera vacío");
  V.destino = await nuevoLocal("Local de la venta interna");

  const rolCaja = await db.rol.create({ data: { nombre: `MCP caja ${SUFIJO}`, permisos: ["pos.usar"] } });
  const rolCajaDep = await db.rol.create({
    data: { nombre: `MCP caja depósito ${SUFIJO}`, permisos: ["pos.usar", "transferencias.crear", "transferencias.ver"] },
  });
  const hash = await bcrypt.hash(CLAVE, 4);
  const usuario = (nombre, rolId, localId) =>
    db.usuario.create({ data: { nombre, email: `${nombre}.${SUFIJO}@prueba.invalid`, passwordHash: hash, rolId, localId, activo: true } });
  V.uCaja = await usuario("caja-espera", rolCaja.id, V.local.id);
  V.uOtra = await usuario("caja-espera-vacio", rolCaja.id, V.otro.id);
  V.uDep = await usuario("caja-espera-deposito", rolCajaDep.id, F.dep.id);

  let n = 0;
  const producto = async (localId, nombre, precioVenta, base = {}) => {
    const p = await crearProductoVendible(db, { grupoId: grupoA.id, localId, nombre: `${nombre} ${SUFIJO}`, precioVenta, stock: 100 });
    const codigo = `785${SUFIJO}${String((n += 1)).padStart(2, "0")}`;
    await db.productoBase.update({ where: { id: p.baseId }, data: { codigo_barra: codigo, ...base } });
    return { ...p, nombre: `${nombre} ${SUFIJO}`, codigo };
  };
  // En un local, el pack se vende por unidad: $1000 el pack de 10 es $100 la unidad.
  V.gaseosa = await producto(V.local.id, "Gaseosa espera", 1000, { unidad_medida: "pack", factor_pack: 10 });
  V.galleta = await producto(V.local.id, "Galleta espera", 150);
  V.queso = await producto(V.local.id, "Queso espera", 8000, { unidad_medida: "kg" });
  V.alfajorNegro = await producto(V.local.id, "Alfajor espera negro", 200);
  V.alfajorBlanco = await producto(V.local.id, "Alfajor espera blanco", 200);
  V.harina = await producto(F.dep.id, "Harina espera", 500);

  const cliente = (nombre, localId, extra = {}) =>
    db.cliente.create({ data: { grupoId: grupoA.id, localId, nombre: `${nombre} ${SUFIJO}`, activo: true, ...extra } });
  V.ramirez = await cliente("Ramírez espera", V.local.id);
  V.perezJuan = await cliente("Pérez espera Juan", V.local.id);
  V.perezAna = await cliente("Pérez espera Ana", V.local.id);
  // El cliente que representa a un local propio: venderle desde el depósito genera la transferencia.
  V.interno = await cliente("Cliente interno espera", F.dep.id, { localVinculadoId: V.destino.id });

  V.opCaja = await crearOperadorDeCaja(db, { localId: V.local.id, nombre: `Caja espera ${SUFIJO}` });
  V.turnoCaja = await abrirTurnoDePrueba(db, { localId: V.local.id, vendedorId: V.uCaja.id, operadorId: V.opCaja.id });
  V.opDep = await crearOperadorDeCaja(db, { localId: F.dep.id, nombre: `Depósito espera ${SUFIJO}` });
  V.turnoDep = await abrirTurnoDePrueba(db, { localId: F.dep.id, vendedorId: V.uDep.id, operadorId: V.opDep.id });

  V.eCaja = await conectar(V.uCaja, { escritura: true });
  V.eDep = await conectar(V.uDep, { escritura: true });
  V.cCaja = await entrar(V.uCaja);
  V.cOtra = await entrar(V.uOtra);
  V.cDep = await entrar(V.uDep);
}

const armarCarrito = (t, args) => herramienta(t, "armar_carrito_pos", args);
/** Una ruta del POS como la llama la caja: con la cookie del login real. */
async function comoLaCaja(handler, ruta, cookie, { metodo = "GET", cuerpo, params } = {}) {
  const res = await handler(pedido(ruta, { metodo, headers: { cookie }, cuerpo }), params ? { params: Promise.resolve(params) } : undefined);
  return { status: res.status, datos: await json(res) };
}
const enEspera = (cookie, localId) => comoLaCaja(rutasEspera.lista.GET, `/api/pos-ventas/en-espera?localId=${localId}`, cookie);
const retomar = (cookie, id, localId) =>
  comoLaCaja(rutasEspera.retomar.POST, `/api/pos-ventas/en-espera/${id}/retomar`, cookie, { metodo: "POST", cuerpo: { localId }, params: { id: String(id) } });
/** Con la versión que la hoja de la caja muestra (2026-12-05). */
const descartar = (cookie, id, localId, version) =>
  comoLaCaja(rutasEspera.una.DELETE, `/api/pos-ventas/en-espera/${id}?localId=${localId}&version=${version}`, cookie, { metodo: "DELETE", params: { id: String(id) } });
/** Cobrar el carrito en efectivo, como el botón de cobrar del POS: su turno y su operador. */
function cobrar(cookie, { localId, turno, operador, clienteId = null, carrito }) {
  const opCookie = `${OperadorCookie.nombre}=${firmarTokenOperador({ operadorId: operador.id, nombre: operador.nombre, localId })}`;
  const total = sumarSubtotales(carrito);
  return comoLaCaja(rutasEspera.crearVenta.POST, "/api/pos-ventas/crear", `${cookie}; ${opCookie}`, {
    metodo: "POST",
    cuerpo: {
      clientTxnId: `espera-${SUFIJO}-${randomBytes(4).toString("hex")}`,
      localId, turnoId: turno.id, clienteId, formaPago: "EFECTIVO",
      items: itemsCrearPayload(carrito), pagos: [{ medio: "EFECTIVO", monto: total }],
    },
  });
}
const stockDe = async (productos, localId) =>
  Promise.all(productos.map(async (p) => Number((await db.stockLocal.findFirst({ where: { localId, productoId: p.productoLocalId } })).cantidad)));
const ventasEnEsperaDe = (localId) => db.ventaEnEspera.count({ where: { localId } });

const LISTA_DEL_CHAT = () => [
  { texto: V.gaseosa.nombre, cantidad: 3 },
  { texto: V.galleta.nombre, cantidad: 2 },
  { texto: V.queso.nombre, cantidad: 0.25 },
  // El mismo producto otra vez, por código de barras: se suma.
  { texto: V.gaseosa.codigo, cantidad: 2 },
];

test("venta en espera: el chat la deja en la ubicación con los precios del POS (local por unidad, peso en kilos, el repetido suma) sin mover stock, caja ni cuenta corriente", async () => {
  await sembrarEspera();
  const antes = await filasDelErp();
  const stockAntes = await stockDe([V.gaseosa, V.galleta, V.queso], V.local.id);

  const r = datosDe(await armarCarrito(V.eCaja.tokens.access_token, { localId: V.local.id, cliente: V.ramirez.nombre, renglones: LISTA_DEL_CHAT() }));
  assert.ok(r.ventaEnEspera, JSON.stringify(r));
  assert.equal(r.ubicacion, V.local.nombre);
  assert.deepEqual(r.cliente, { clienteId: V.ramirez.id, nombre: V.ramirez.nombre });
  assert.equal(r.comoRetomarla, `Abrí el POS de ${V.local.nombre} y tocá En espera.`);
  assert.deepEqual(
    r.renglones.map((x) => [x.producto.productoId, x.cantidad, x.comoSeTomo, x.precio, x.subtotal]),
    [
      [V.gaseosa.baseId, 5, "5 UNIDAD", 100, 500],
      [V.galleta.baseId, 2, "2 UNIDAD", 150, 300],
      [V.queso.baseId, 0.25, "0,250 KG", 8000, 2000],
    ]
  );
  assert.equal(r.total, 2800);
  assert.deepEqual([r.pendientes, r.lista.map((x) => x.estado)], [0, ["cargado", "cargado", "cargado", "cargado"]]);
  assert.equal(r.nota, undefined);

  // Lo que quedó en la base: productos y cantidades, sin precios.
  const fila = await db.ventaEnEspera.findUnique({ where: { id: r.ventaEnEspera }, include: { renglones: { orderBy: { orden: "asc" } } } });
  assert.deepEqual(
    [fila.localId, fila.clienteId, fila.origen, fila.autorId, fila.renglones.map((x) => [x.productoLocalId, Number(x.cantidad)])],
    [V.local.id, V.ramirez.id, "CHAT", V.uCaja.id, [[V.gaseosa.productoLocalId, 5], [V.galleta.productoLocalId, 2], [V.queso.productoLocalId, 0.25]]]
  );

  // Ninguna otra tabla cambió de tamaño (caja, cuenta corriente, ventas,
  // movimientos de stock, transferencias), y el stock quedó igual.
  const despues = await filasDelErp();
  const cambiaron = Object.keys(despues).filter((t) => despues[t] !== antes[t]);
  assert.deepEqual(cambiaron.sort(), ["VentaEnEspera", "VentaEnEsperaRenglon"]);
  assert.deepEqual([despues.VentaEnEspera - antes.VentaEnEspera, despues.VentaEnEsperaRenglon - antes.VentaEnEsperaRenglon], [1, 3]);
  assert.deepEqual(await stockDe([V.gaseosa, V.galleta, V.queso], V.local.id), stockAntes);
  V.primera = r;
});

test("venta en espera: reintentar la misma lista para la misma ubicación y cliente no crea otra", async () => {
  assert.ok(V.primera, "falta la prueba anterior");
  const antes = await ventasEnEsperaDe(V.local.id);
  const r = datosDe(await armarCarrito(V.eCaja.tokens.access_token, { localId: V.local.id, cliente: V.ramirez.nombre, renglones: LISTA_DEL_CHAT() }));
  assert.equal(r.ventaEnEspera, V.primera.ventaEnEspera);
  assert.match(r.nota, /no se creó otra/);
  assert.equal(await ventasEnEsperaDe(V.local.id), antes);
  // Otro cliente no es la misma venta.
  const sinCliente = datosDe(await armarCarrito(V.eCaja.tokens.access_token, { localId: V.local.id, renglones: LISTA_DEL_CHAT() }));
  assert.notEqual(sinCliente.ventaEnEspera, V.primera.ventaEnEspera);
  assert.equal(sinCliente.cliente, null);
  assert.equal(await ventasEnEsperaDe(V.local.id), antes + 1);
  V.sinCliente = sinCliente;
});

test("venta en espera: lo que lee el chip — la ubicación con ventas en espera las lista con su total; la que no tiene, ninguna", async () => {
  assert.ok(V.sinCliente, "falta la prueba anterior");
  const con = await enEspera(V.cCaja, V.local.id);
  assert.equal(con.status, 200, JSON.stringify(con.datos));
  assert.deepEqual([con.datos.cantidad, con.datos.local], [2, V.local.nombre]);
  const primera = con.datos.items.find((x) => x.id === V.primera.ventaEnEspera);
  assert.deepEqual(
    [primera.cliente, primera.etiqueta, primera.autor, primera.productos, primera.total],
    [{ id: V.ramirez.id, nombre: V.ramirez.nombre }, "Desde el chat", V.uCaja.nombre, 3, 2800]
  );
  assert.deepEqual(primera.renglones.map((x) => x.comoSeTomo), ["5 UNIDAD", "2 UNIDAD", "0,250 KG"]);
  const sin = await enEspera(V.cOtra, V.otro.id);
  assert.equal(sin.status, 200, JSON.stringify(sin.datos));
  assert.deepEqual([sin.datos.cantidad, sin.datos.items], [0, []]);
  // Una caja de otro local no ve las de este.
  const ajena = await enEspera(V.cOtra, V.local.id);
  assert.equal(ajena.status, 403);
});

test("venta en espera: producto ambiguo y cliente ambiguo vuelven con candidatos y no crean nada; con lo que elige el usuario, se crea", async () => {
  const t = V.eCaja.tokens.access_token;
  const antes = await ventasEnEsperaDe(V.local.id);
  // Solo los de esta corrida: la ubicación es nueva.
  const prod = datosDe(await armarCarrito(t, { localId: V.local.id, renglones: [{ texto: "Alfajor espera", cantidad: 2 }, { texto: V.galleta.nombre, cantidad: 1 }] }));
  assert.equal(prod.ventaEnEspera, null);
  assert.deepEqual(prod.renglones.map((x) => x.estado), ["pendiente", "listo"]);
  assert.deepEqual(prod.renglones[0].candidatos.map((x) => x.productoId).sort(), [V.alfajorNegro.baseId, V.alfajorBlanco.baseId].sort());
  assert.equal(prod.pendientes, 1);

  const cli = datosDe(await armarCarrito(t, { localId: V.local.id, cliente: "Pérez espera", renglones: [{ texto: V.galleta.nombre, cantidad: 1 }] }));
  assert.equal(cli.ventaEnEspera, null);
  assert.deepEqual(cli.clientePendiente.candidatos.map((x) => x.clienteId).sort(), [V.perezJuan.id, V.perezAna.id].sort());
  assert.equal(await ventasEnEsperaDe(V.local.id), antes);

  // Un producto que no existe también vuelve pendiente, sin candidatos.
  const nada = datosDe(await armarCarrito(t, { localId: V.local.id, renglones: [{ texto: `inexistente ${SUFIJO}`, cantidad: 1 }] }));
  assert.deepEqual([nada.ventaEnEspera, nada.renglones[0].estado, nada.renglones[0].candidatos], [null, "pendiente", []]);
  // Una cantidad que el POS no carga (media unidad) también.
  const media = datosDe(await armarCarrito(t, { localId: V.local.id, renglones: [{ texto: V.galleta.nombre, cantidad: 1.5 }] }));
  assert.deepEqual([media.ventaEnEspera, media.renglones[0].estado], [null, "pendiente"]);
  assert.equal(await ventasEnEsperaDe(V.local.id), antes);

  const elegida = datosDe(
    await armarCarrito(t, {
      localId: V.local.id,
      clienteId: V.perezAna.id,
      renglones: [{ texto: "Alfajor espera", cantidad: 2, productoId: V.alfajorBlanco.baseId }, { texto: V.galleta.nombre, cantidad: 1 }],
    })
  );
  assert.ok(elegida.ventaEnEspera, JSON.stringify(elegida));
  assert.deepEqual(elegida.renglones.map((x) => [x.producto.productoId, x.cantidad, x.subtotal]), [[V.alfajorBlanco.baseId, 2, 400], [V.galleta.baseId, 1, 150]]);
  assert.equal(elegida.cliente.clienteId, V.perezAna.id);
  assert.equal(await ventasEnEsperaDe(V.local.id), antes + 1);
  V.dePerez = elegida;
});

test("venta en espera: retomarla pasa los renglones al carrito con los precios de AHORA y la borra; cobrarla es una venta de siempre", async () => {
  assert.ok(V.primera, "falta la primera prueba");
  // El precio cambió desde que el chat la dejó: manda el de ahora.
  await db.productoBase.update({ where: { id: V.galleta.baseId }, data: { precio_venta: 180 } });
  const r = await retomar(V.cCaja, V.primera.ventaEnEspera, V.local.id);
  assert.equal(r.status, 200, JSON.stringify(r.datos));
  const carrito = carritoDeLaVentaEnEspera(r.datos.renglones);
  assert.deepEqual(
    carrito.map((x) => [x.productoBaseId, x.cantidad, x.precio]),
    [[V.gaseosa.baseId, 5, 100], [V.galleta.baseId, 2, 180], [V.queso.baseId, 0.25, 8000]]
  );
  // El precio es el que da el buscador del POS en este momento.
  const b = await directo(rutas.buscarProducto.GET, `/api/pos-ventas/buscar-producto?q=${encodeURIComponent(V.galleta.codigo)}`, V.cCaja);
  assert.equal(b.datos.items[0].precioVenta, 180);
  assert.equal(r.datos.cliente.id, V.ramirez.id);
  assert.equal(await db.ventaEnEspera.findUnique({ where: { id: V.primera.ventaEnEspera } }), null);
  assert.equal(await db.ventaEnEsperaRenglon.count({ where: { ventaEnEsperaId: V.primera.ventaEnEspera } }), 0);

  // Cobrarla: la ruta de siempre, con el carrito tal cual quedó.
  const stockAntes = await stockDe([V.galleta], V.local.id);
  const ventasAntes = await db.venta.count({ where: { localId: V.local.id } });
  const c = await cobrar(V.cCaja, { localId: V.local.id, turno: V.turnoCaja, operador: V.opCaja, clienteId: r.datos.cliente.id, carrito });
  assert.equal(c.status, 200, JSON.stringify(c.datos));
  assert.equal(await db.venta.count({ where: { localId: V.local.id } }), ventasAntes + 1);
  const venta = await db.venta.findFirst({ where: { localId: V.local.id }, orderBy: { id: "desc" }, include: { detalles: true } });
  assert.deepEqual([venta.clienteId, Number(venta.total), venta.detalles.length], [V.ramirez.id, 2860, 3]);
  assert.deepEqual(await stockDe([V.galleta], V.local.id), [stockAntes[0] - 2]);
  assert.equal(await db.transferencia.count({ where: { ventaId: venta.id } }), 0);
});

test("venta en espera: dos cajas no retoman la misma — una la lleva, la otra recibe 'Ya la retomó otra caja.'", async () => {
  assert.ok(V.dePerez, "falta la prueba de los candidatos");
  const id = V.dePerez.ventaEnEspera;
  const r = await Promise.all([retomar(V.cCaja, id, V.local.id), retomar(V.cCaja, id, V.local.id)]);
  assert.deepEqual(r.map((x) => x.status).sort(), [200, 409], JSON.stringify(r.map((x) => x.datos)));
  assert.equal(r.find((x) => x.status === 409).datos.error, ERROR_YA_RETOMADA);
  assert.equal(r.find((x) => x.status === 200).datos.renglones.length, 2);
  // Y una tercera, después, tampoco.
  const tarde = await retomar(V.cCaja, id, V.local.id);
  assert.deepEqual([tarde.status, tarde.datos.error], [409, ERROR_YA_RETOMADA]);
});

test("venta en espera: solo la crea el chat (origen MCP) y queda en la Bitácora; descartarla la borra y también queda", async () => {
  const { conAuditoriaPropia, getStore } = await import("@/lib/auditoria/contexto.js");
  const { flushAuditoria } = await import("@/lib/auditoria/interceptor.js");
  const cuerpo = { localId: V.local.id, clienteId: null, renglones: [{ productoLocalId: V.galleta.productoLocalId, cantidad: 4 }] };
  const crear = () => comoLaCaja(rutasEspera.lista.POST, "/api/pos-ventas/en-espera", V.cCaja, { metodo: "POST", cuerpo });

  // Desde la pantalla (sin origen MCP) no se crea.
  const antes = await ventasEnEsperaDe(V.local.id);
  const pantalla = await crear();
  assert.equal(pantalla.status, 403);
  assert.equal(await ventasEnEsperaDe(V.local.id), antes);

  // Como la corre el MCP, volcando la Bitácora a mano: `after()` no corre fuera de Next.
  let creada;
  await conAuditoriaPropia(
    async () => {
      creada = await crear();
      await flushAuditoria(db, getStore());
    },
    { origen: "MCP" }
  );
  assert.equal(creada.status, 200, JSON.stringify(creada.datos));
  const id = creada.datos.venta.id;
  const bitacora = (accion) => db.auditoriaBitacora.findFirst({ where: { accion, entidadId: String(id) } });
  const alta = await bitacora("venta_en_espera.crear");
  assert.ok(alta, "la creación no quedó en la Bitácora");
  assert.deepEqual([alta.origen, alta.usuarioId], ["MCP", V.uCaja.id]);

  // Descartar, desde la pantalla de la caja.
  let d;
  await conAuditoriaPropia(async () => {
    d = await descartar(V.cCaja, id, V.local.id, creada.datos.venta.version);
    await flushAuditoria(db, getStore());
  });
  assert.equal(d.status, 200, JSON.stringify(d.datos));
  assert.equal(await db.ventaEnEspera.findUnique({ where: { id } }), null);
  const baja = await bitacora("venta_en_espera.descartar");
  assert.ok(baja, "el descarte no quedó en la Bitácora");
  assert.equal(baja.usuarioId, V.uCaja.id);
  // Descartarla otra vez: ya no está, y se dice.
  const otraVez = await descartar(V.cCaja, id, V.local.id, creada.datos.venta.version);
  assert.equal(otraVez.status, 404);
  // Una caja de otro local no descarta las de este.
  const ajena = await descartar(V.cOtra, V.sinCliente.ventaEnEspera, V.local.id, 1);
  assert.equal(ajena.status, 403);
  assert.ok(await db.ventaEnEspera.findUnique({ where: { id: V.sinCliente.ventaEnEspera } }));
});

test("venta en espera: no traba eliminar un producto; la hoja dice que falta y retomarla carga el resto", async () => {
  const grupoA = await db.grupo.findUniqueOrThrow({ where: { nombre: "Grupo Base" } });
  const chicle = await crearProductoVendible(db, { grupoId: grupoA.id, localId: V.local.id, nombre: `Chicle espera ${SUFIJO}`, precioVenta: 50, stock: 0 });
  await db.stockLocal.deleteMany({ where: { productoId: chicle.productoLocalId } });
  const r = datosDe(
    await armarCarrito(V.eCaja.tokens.access_token, {
      localId: V.local.id,
      renglones: [{ texto: `Chicle espera ${SUFIJO}`, cantidad: 3 }, { texto: V.alfajorNegro.nombre, cantidad: 1 }],
    })
  );
  assert.ok(r.ventaEnEspera, JSON.stringify(r));

  // Eliminarlo, como la pantalla de productos.
  const eliminarRuta = await import("@/app/api/productos/eliminar/[id]/route.js");
  const e = await comoLaCaja(eliminarRuta.DELETE, `/api/productos/eliminar/${chicle.baseId}`, cAdmin.cookie, { metodo: "DELETE", params: { id: String(chicle.baseId) } });
  assert.equal(e.status, 200, JSON.stringify(e.datos));
  assert.equal(await db.productoBase.findUnique({ where: { id: chicle.baseId } }), null);

  const hoja = (await enEspera(V.cCaja, V.local.id)).datos.items.find((x) => x.id === r.ventaEnEspera);
  assert.deepEqual(
    hoja.renglones.map((x) => [x.productoLocalId, x.falta ?? false, x.subtotal]),
    [[chicle.productoLocalId, true, null], [V.alfajorNegro.productoLocalId, false, 200]]
  );
  assert.equal(hoja.total, 200);
  const ret = await retomar(V.cCaja, r.ventaEnEspera, V.local.id);
  assert.equal(ret.status, 200, JSON.stringify(ret.datos));
  assert.deepEqual(carritoDeLaVentaEnEspera(ret.datos.renglones).map((x) => [x.productoBaseId, x.cantidad]), [[V.alfajorNegro.baseId, 1]]);
});

test("venta en espera: en el depósito, a un cliente con local vinculado — retomada y cobrada genera la transferencia de siempre", async () => {
  const r = datosDe(await armarCarrito(V.eDep.tokens.access_token, { localId: F.dep.id, cliente: V.interno.nombre, renglones: [{ texto: V.harina.nombre, cantidad: 4 }] }));
  assert.ok(r.ventaEnEspera, JSON.stringify(r));
  assert.deepEqual(r.renglones.map((x) => [x.cantidad, x.comoSeTomo, x.subtotal]), [[4, "4 UNIDAD", 2000]]);
  const ret = await retomar(V.cDep, r.ventaEnEspera, F.dep.id);
  assert.equal(ret.status, 200, JSON.stringify(ret.datos));
  assert.equal(ret.datos.cliente.localVinculado.id, V.destino.id);
  const carrito = carritoDeLaVentaEnEspera(ret.datos.renglones);
  const c = await cobrar(V.cDep, { localId: F.dep.id, turno: V.turnoDep, operador: V.opDep, clienteId: ret.datos.cliente.id, carrito });
  assert.equal(c.status, 200, JSON.stringify(c.datos));
  const venta = await db.venta.findFirst({ where: { localId: F.dep.id, clienteId: V.interno.id }, orderBy: { id: "desc" } });
  assert.ok(venta, "no se creó la venta");
  const transferencia = await db.transferencia.findFirst({ where: { ventaId: venta.id } });
  assert.ok(transferencia, "la venta no generó su transferencia");
  assert.deepEqual([transferencia.origenId, transferencia.destinoId], [F.dep.id, V.destino.id]);
});

// ── LISTAR, CONSULTAR Y EDITAR UNA VENTA EN ESPERA DESDE EL CHAT ──────────
//
// Sobre las ubicaciones de la sección anterior. Cada prueba arma sus propias
// ventas con armar_carrito_pos, así ninguna depende de cómo dejó otra la lista.

const { ERROR_VENTA_CAMBIO, ERROR_YA_NO_ESTA_EN_ESPERA, ERROR_EDITADA_AL_RETOMAR } = await import("@/lib/pos-ventas/ventaEnEspera.js");
const listarEspera = (t, localId) => herramienta(t, "listar_ventas_en_espera", { localId });
const consultarEspera = (t, localId, venta) => herramienta(t, "consultar_venta_en_espera", { localId, venta });
const editarEspera = (t, args) => herramienta(t, "editar_venta_en_espera", args);
/** Una venta nueva en la ubicación de la caja, con lo que se pida. */
async function ventaNueva(renglones, extra = {}) {
  const r = datosDe(await armarCarrito(V.eCaja.tokens.access_token, { localId: V.local.id, renglones, ...extra }));
  assert.ok(r.ventaEnEspera, JSON.stringify(r));
  return datosDe(await consultarEspera(V.eCaja.tokens.access_token, V.local.id, r.ventaEnEspera)).venta;
}
const filaDeLaVenta = (id) => db.ventaEnEspera.findUnique({ where: { id }, include: { renglones: { orderBy: { orden: "asc" } } } });
const comoQuedo = (v) => v.renglones.map((x) => [x.productoId, x.cantidad, x.comoSeTomo, x.subtotal]);

test("ventas en espera desde el chat: listar y consultar dicen lo mismo que la hoja del POS, con número, cliente, versión y renglones", async () => {
  const t = V.eCaja.tokens.access_token;
  const v = await ventaNueva([{ texto: V.galleta.nombre, cantidad: 3 }, { texto: V.queso.nombre, cantidad: 0.5 }], { cliente: V.ramirez.nombre });
  const lista = datosDe(await listarEspera(t, V.local.id));
  const hoja = (await enEspera(V.cCaja, V.local.id)).datos;
  assert.equal(lista.cantidad, hoja.cantidad);
  assert.deepEqual(lista.ventas.map((x) => [x.numero, x.total, x.productos]), hoja.items.map((x) => [x.id, x.total, x.productos]));
  const enLista = lista.ventas.find((x) => x.numero === v.numero);
  assert.deepEqual(
    [enLista.cliente, enLista.origen, enLista.autor, enLista.productos, enLista.version],
    [{ clienteId: V.ramirez.id, nombre: V.ramirez.nombre }, "Desde el chat", V.uCaja.nombre, 2, 1]
  );
  assert.match(enLista.hora, /^\d{2}:\d{2}$/);
  // El detalle: el rótulo del POS, el precio y el subtotal de ahora, el total.
  assert.deepEqual(comoQuedo(v), [[V.galleta.baseId, 3, "3 UNIDAD", 540], [V.queso.baseId, 0.5, "0,500 KG", 4000]]);
  assert.deepEqual([v.total, v.version, v.ubicacion], [4540, 1, V.local.nombre]);
  // Sin cliente se dice; y un número que no está en espera, también, con las que sí.
  const sin = await ventaNueva([{ texto: V.alfajorNegro.nombre, cantidad: 1 }]);
  assert.equal(sin.cliente, "sin cliente");
  const nada = await consultarEspera(t, V.local.id, 999999999);
  assert.equal(nada.isError, true);
  assert.match(nada.content[0].text, new RegExp(`ya no está en espera[\\s\\S]*#${v.numero}`));
  // Otra caja no lee las de esta ubicación.
  const ajena = await listarEspera(t, V.otro.id);
  assert.equal(ajena.isError, true);
  V.ed = { conCliente: v, sinCliente: sin };
});

test("editar venta en espera: asignar, cambiar y quitar el cliente; el número se conserva y la versión sube", async () => {
  const t = V.eCaja.tokens.access_token;
  const v = V.ed.sinCliente;
  const asignada = datosDe(await editarEspera(t, { localId: V.local.id, venta: v.numero, version: 1, cliente: V.ramirez.nombre }));
  assert.equal(asignada.editada, true, JSON.stringify(asignada));
  assert.deepEqual([asignada.venta.numero, asignada.venta.version, asignada.venta.cliente.clienteId], [v.numero, 2, V.ramirez.id]);
  assert.deepEqual(asignada.cambios, [{ label: "Cliente", antes: "Sin cliente", despues: V.ramirez.nombre }]);
  const cambiada = datosDe(await editarEspera(t, { localId: V.local.id, venta: v.numero, version: 2, clienteId: V.perezAna.id }));
  assert.deepEqual([cambiada.venta.numero, cambiada.venta.version, cambiada.venta.cliente.clienteId], [v.numero, 3, V.perezAna.id]);
  const quitada = datosDe(await editarEspera(t, { localId: V.local.id, venta: v.numero, version: 3, quitarCliente: true }));
  assert.deepEqual([quitada.venta.numero, quitada.venta.version, quitada.venta.cliente], [v.numero, 4, "sin cliente"]);
  const fila = await filaDeLaVenta(v.numero);
  assert.deepEqual([fila.clienteId, fila.version, fila.renglones.length], [null, 4, 1]);
});

test("editar venta en espera: un cliente ambiguo vuelve con candidatos y no cambia nada", async () => {
  const t = V.eCaja.tokens.access_token;
  const v = V.ed.conCliente;
  const antes = await filaDeLaVenta(v.numero);
  const r = datosDe(
    await editarEspera(t, { localId: V.local.id, venta: v.numero, version: v.version, cliente: "Pérez espera", agregar: [{ texto: V.alfajorNegro.nombre, cantidad: 1 }] })
  );
  assert.equal(r.editada, false);
  assert.deepEqual(r.clientePendiente.candidatos.map((x) => x.clienteId).sort(), [V.perezJuan.id, V.perezAna.id].sort());
  assert.deepEqual(await filaDeLaVenta(v.numero), antes);
  // Un producto ambiguo, igual.
  const p = datosDe(await editarEspera(t, { localId: V.local.id, venta: v.numero, version: v.version, agregar: [{ texto: "Alfajor espera", cantidad: 1 }] }));
  assert.equal(p.editada, false);
  assert.deepEqual(p.renglonesPendientes[0].candidatos.map((x) => x.productoId).sort(), [V.alfajorNegro.baseId, V.alfajorBlanco.baseId].sort());
  assert.deepEqual(await filaDeLaVenta(v.numero), antes);
  // Y sin número: vuelve con las de la ubicación, sin tocar nada.
  const sinNumero = datosDe(await editarEspera(t, { localId: V.local.id, version: 1, quitarCliente: true }));
  assert.ok(sinNumero.ventaPendiente.candidatas.some((x) => x.numero === v.numero));
  assert.deepEqual(await filaDeLaVenta(v.numero), antes);
});

test("editar venta en espera: agregar, quitar y cambiar cantidades (local por unidad, por peso) sin mover stock, caja ni transferencias; la hoja lo muestra y retomarla lo conserva", async () => {
  const t = V.eCaja.tokens.access_token;
  const v = await ventaNueva(
    [{ texto: V.galleta.nombre, cantidad: 2 }, { texto: V.queso.nombre, cantidad: 0.25 }, { texto: V.alfajorNegro.nombre, cantidad: 1 }],
    { cliente: V.ramirez.nombre }
  );
  const antes = await filasDelErp();
  const stockAntes = await stockDe([V.galleta, V.queso, V.alfajorNegro, V.gaseosa], V.local.id);
  const r = datosDe(
    await editarEspera(t, {
      localId: V.local.id,
      venta: v.numero,
      version: v.version,
      quitar: [{ productoId: V.alfajorNegro.baseId }],
      cambiar: [{ texto: V.queso.nombre, cantidad: 1.5 }, { productoId: V.galleta.baseId, cantidad: 5 }],
      // La gaseosa es un pack de 10 que el local vende por unidad; repetida, suma.
      agregar: [{ texto: V.gaseosa.nombre, cantidad: 4 }, { texto: V.gaseosa.codigo, cantidad: 2 }],
    })
  );
  assert.equal(r.editada, true, JSON.stringify(r));
  assert.deepEqual([r.venta.numero, r.venta.version], [v.numero, 2]);
  assert.deepEqual(comoQuedo(r.venta), [
    [V.galleta.baseId, 5, "5 UNIDAD", 900],
    [V.queso.baseId, 1.5, "1,500 KG", 12000],
    [V.gaseosa.baseId, 6, "6 UNIDAD", 600],
  ]);
  assert.equal(r.venta.total, 13500);
  // La Bitácora lo cuenta en criollo (lo que devolvió la ruta, que es lo que se siembra).
  assert.deepEqual(r.cambios.map((c) => [c.label, c.antes, c.despues]), [
    [V.galleta.nombre, "2 UNIDAD", "5 UNIDAD"],
    [V.queso.nombre, "0,250 KG", "1,500 KG"],
    [V.alfajorNegro.nombre, "1 UNIDAD", null],
    [V.gaseosa.nombre, null, "6 UNIDAD"],
  ]);
  // Solo cambiaron los renglones: ninguna venta, caja, movimiento ni transferencia.
  const despues = await filasDelErp();
  const cambiaron = Object.keys(despues).filter((k) => despues[k] !== antes[k]);
  assert.ok(cambiaron.every((k) => k === "VentaEnEsperaRenglon"), cambiaron.join(", "));
  assert.deepEqual(await stockDe([V.galleta, V.queso, V.alfajorNegro, V.gaseosa], V.local.id), stockAntes);
  // La hoja del POS la muestra editada, con el mismo número.
  const hoja = (await enEspera(V.cCaja, V.local.id)).datos.items.find((x) => x.id === v.numero);
  assert.deepEqual([hoja.renglones.map((x) => [x.productoId, x.cantidad]), hoja.total, hoja.cliente.id], [[[V.galleta.baseId, 5], [V.queso.baseId, 1.5], [V.gaseosa.baseId, 6]], 13500, V.ramirez.id]);
  // Retomarla en una caja de la ubicación conserva lo editado y el cliente.
  const ret = await retomar(V.cCaja, v.numero, V.local.id);
  assert.equal(ret.status, 200, JSON.stringify(ret.datos));
  assert.deepEqual(carritoDeLaVentaEnEspera(ret.datos.renglones).map((x) => [x.productoBaseId, x.cantidad]), [[V.galleta.baseId, 5], [V.queso.baseId, 1.5], [V.gaseosa.baseId, 6]]);
  assert.equal(ret.datos.cliente.id, V.ramirez.id);
  V.ed.retomada = v;
});

test("editar venta en espera: en el depósito, la cantidad va en la presentación del POS (pack)", async () => {
  const grupoA = await db.grupo.findUniqueOrThrow({ where: { nombre: "Grupo Base" } });
  const nombre = `Aceite espera pack ${SUFIJO}`;
  const p = await crearProductoVendible(db, { grupoId: grupoA.id, localId: F.dep.id, nombre, precioVenta: 1000, stock: 100 });
  await db.productoBase.update({ where: { id: p.baseId }, data: { unidad_medida: "pack", factor_pack: 10, modo_envio: "SOLO_BULTO" } });
  const t = V.eDep.tokens.access_token;
  const r = datosDe(await armarCarrito(t, { localId: F.dep.id, renglones: [{ texto: V.harina.nombre, cantidad: 1 }] }));
  const v = datosDe(await consultarEspera(t, F.dep.id, r.ventaEnEspera)).venta;
  const e = datosDe(await editarEspera(t, { localId: F.dep.id, venta: v.numero, version: v.version, agregar: [{ texto: nombre, cantidad: 2 }] }));
  assert.equal(e.editada, true, JSON.stringify(e));
  assert.deepEqual(comoQuedo(e.venta).find((x) => x[0] === p.baseId), [p.baseId, 2, "2 PACK x10", 2000]);
  const c = datosDe(await editarEspera(t, { localId: F.dep.id, venta: v.numero, version: 2, cambiar: [{ texto: nombre, cantidad: 3 }] }));
  assert.deepEqual(comoQuedo(c.venta).find((x) => x[0] === p.baseId), [p.baseId, 3, "3 PACK x10", 3000]);
  // Media unidad de lo que el POS carga entero: se rechaza y no cambia nada.
  const antes = await filaDeLaVenta(v.numero);
  const media = await editarEspera(t, { localId: F.dep.id, venta: v.numero, version: 3, cambiar: [{ texto: nombre, cantidad: 1.5 }] });
  assert.equal(media.isError, true);
  assert.match(media.content[0].text, /enteras/);
  assert.deepEqual(await filaDeLaVenta(v.numero), antes);
});

test("editar venta en espera: con una versión vieja se rechaza sin cambiar nada; sobre una retomada, descartada o cobrada, también", async () => {
  const t = V.eCaja.tokens.access_token;
  const v = await ventaNueva([{ texto: V.galleta.nombre, cantidad: 1 }]);
  datosDe(await editarEspera(t, { localId: V.local.id, venta: v.numero, version: 1, cambiar: [{ productoId: V.galleta.baseId, cantidad: 2 }] }));
  const antes = await filaDeLaVenta(v.numero);
  const vieja = await editarEspera(t, { localId: V.local.id, venta: v.numero, version: 1, cambiar: [{ productoId: V.galleta.baseId, cantidad: 7 }] });
  assert.equal(vieja.isError, true);
  assert.equal(vieja.content[0].text, ERROR_VENTA_CAMBIO);
  assert.deepEqual(await filaDeLaVenta(v.numero), antes);
  // La ruta también lo frena aunque el chat no lo mire (la versión vieja directo al PATCH).
  const { conAuditoriaPropia } = await import("@/lib/auditoria/contexto.js");
  let directa;
  await conAuditoriaPropia(
    async () => {
      directa = await comoLaCaja(rutasEspera.una.PATCH, `/api/pos-ventas/en-espera/${v.numero}`, V.cCaja, {
        metodo: "PATCH",
        cuerpo: { localId: V.local.id, version: 1, renglones: [{ productoLocalId: V.galleta.productoLocalId, cantidad: 9 }] },
        params: { id: String(v.numero) },
      });
    },
    { origen: "MCP" }
  );
  assert.deepEqual([directa.status, directa.datos.error], [409, ERROR_VENTA_CAMBIO]);
  assert.deepEqual(await filaDeLaVenta(v.numero), antes);
  // Desde la pantalla (sin origen MCP), editar no se puede.
  const pantalla = await comoLaCaja(rutasEspera.una.PATCH, `/api/pos-ventas/en-espera/${v.numero}`, V.cCaja, {
    metodo: "PATCH",
    cuerpo: { localId: V.local.id, version: 2, renglones: [{ productoLocalId: V.galleta.productoLocalId, cantidad: 9 }] },
    params: { id: String(v.numero) },
  });
  assert.equal(pantalla.status, 403);

  // Descartada.
  assert.equal((await descartar(V.cCaja, v.numero, V.local.id, 2)).status, 200);
  const sobreDescartada = await editarEspera(t, { localId: V.local.id, venta: v.numero, version: 2, quitarCliente: true });
  assert.equal(sobreDescartada.isError, true);
  assert.match(sobreDescartada.content[0].text, /ya no está en espera/);
  // Retomada (y cobrada): la de la prueba anterior.
  const retomadaId = V.ed.retomada.numero;
  const sobreRetomada = await editarEspera(t, { localId: V.local.id, venta: retomadaId, version: 2, quitarCliente: true });
  assert.match(sobreRetomada.content[0].text, /ya no está en espera/);
  const otra = await ventaNueva([{ texto: V.alfajorBlanco.nombre, cantidad: 2 }]);
  const ret = await retomar(V.cCaja, otra.numero, V.local.id);
  const cobro = await cobrar(V.cCaja, { localId: V.local.id, turno: V.turnoCaja, operador: V.opCaja, carrito: carritoDeLaVentaEnEspera(ret.datos.renglones) });
  assert.equal(cobro.status, 200, JSON.stringify(cobro.datos));
  const sobreCobrada = await editarEspera(t, { localId: V.local.id, venta: otra.numero, version: 1, quitarCliente: true });
  assert.equal(sobreCobrada.isError, true);
  assert.match(sobreCobrada.content[0].text, /ya no está en espera/);
  assert.equal(await filaDeLaVenta(otra.numero), null);
});

// RETOMAR Y EDITAR A LA VEZ. Lanzadas juntas, la caja gana siempre (medido: 6
// de 6; el chat tiene más camino antes de escribir), así que una carrera suelta
// dejaría sin ejercer el caso que importa. Los dos órdenes se fuerzan acá, con
// el cliente de Prisma de la app intervenido en el punto exacto, y la base hace
// el resto: el bloqueo de la fila y la condición de la versión son de Postgres.
// El orden "retomó primero, después edita" es el de "sobre una retomada", arriba.
const prismaDeLaApp = (await import("@/lib/prisma.js")).default;
const esperarMs = (ms) => new Promise((r) => setTimeout(r, ms));

test("retomar y editar a la vez: el chat edita entre la lectura y el borrado de la caja — la caja recibe el rechazo y no se lleva la vieja", async () => {
  const v = await ventaNueva([{ texto: V.galleta.nombre, cantidad: 1 }]);
  const delegado = prismaDeLaApp.ventaEnEspera;
  const borrar = delegado.deleteMany;
  let edicion = null;
  delegado.deleteMany = async (args) => {
    delegado.deleteMany = borrar;
    // La caja ya leyó la venta (versión 1) y va a borrarla: justo ahí la edita el chat.
    edicion = await editarEspera(V.eCaja.tokens.access_token, { localId: V.local.id, venta: v.numero, version: 1, cambiar: [{ productoId: V.galleta.baseId, cantidad: 4 }] });
    return borrar.call(delegado, args);
  };
  let r;
  try {
    r = await retomar(V.cCaja, v.numero, V.local.id);
  } finally {
    delegado.deleteMany = borrar;
  }
  assert.equal(datosDe(edicion).editada, true);
  assert.deepEqual([r.status, r.datos.error], [409, ERROR_EDITADA_AL_RETOMAR]);
  const fila = await filaDeLaVenta(v.numero);
  assert.deepEqual([fila.version, fila.renglones.map((x) => Number(x.cantidad))], [2, [4]]);
  // Al volver a abrirla, la caja se lleva la editada.
  const otraVez = await retomar(V.cCaja, v.numero, V.local.id);
  assert.equal(otraVez.status, 200);
  assert.deepEqual(carritoDeLaVentaEnEspera(otraVez.datos.renglones).map((x) => x.cantidad), [4]);
});

test("retomar y editar a la vez: la caja retoma mientras la edición está escribiendo — espera el bloqueo, y recibe el rechazo", async () => {
  const v = await ventaNueva([{ texto: V.galleta.nombre, cantidad: 1 }]);
  const delegado = prismaDeLaApp.ventaEnEspera;
  const borrar = delegado.deleteMany;
  const transaccion = prismaDeLaApp.$transaction;
  let llegoAlBorrado;
  const llego = new Promise((ok) => (llegoAlBorrado = ok));
  let retomando = null;
  prismaDeLaApp.$transaction = (fn, opciones) =>
    transaccion.call(
      prismaDeLaApp,
      async (tx) => {
        const hecho = await fn(tx);
        // La edición ya subió la versión y cambió los renglones, sin confirmar:
        // la fila está trabada. Ahora llega la caja.
        delegado.deleteMany = async (args) => {
          delegado.deleteMany = borrar;
          llegoAlBorrado();
          return borrar.call(delegado, args);
        };
        retomando = retomar(V.cCaja, v.numero, V.local.id);
        await llego;
        await esperarMs(300); // el borrado de la caja queda esperando el bloqueo
        return hecho;
      },
      opciones
    );
  let e;
  try {
    e = await editarEspera(V.eCaja.tokens.access_token, { localId: V.local.id, venta: v.numero, version: 1, cambiar: [{ productoId: V.galleta.baseId, cantidad: 6 }] });
  } finally {
    prismaDeLaApp.$transaction = transaccion;
    delegado.deleteMany = borrar;
  }
  const r = await retomando;
  assert.equal(datosDe(e).editada, true);
  assert.deepEqual([r.status, r.datos.error], [409, ERROR_EDITADA_AL_RETOMAR]);
  const fila = await filaDeLaVenta(v.numero);
  assert.deepEqual([fila.version, fila.renglones.map((x) => Number(x.cantidad))], [2, [6]]);
});

test("retomar y editar a la vez: la caja borra mientras el chat lee — la edición recibe el rechazo y no revive la venta", async () => {
  const v = await ventaNueva([{ texto: V.galleta.nombre, cantidad: 1 }]);
  const transaccion = prismaDeLaApp.$transaction;
  let r = null;
  // La caja la retoma entre que el chat la leyó y su escritura.
  prismaDeLaApp.$transaction = async (fn, opciones) => {
    prismaDeLaApp.$transaction = transaccion;
    r = await retomar(V.cCaja, v.numero, V.local.id);
    return transaccion.call(prismaDeLaApp, fn, opciones);
  };
  let e;
  try {
    e = await editarEspera(V.eCaja.tokens.access_token, { localId: V.local.id, venta: v.numero, version: 1, cambiar: [{ productoId: V.galleta.baseId, cantidad: 9 }] });
  } finally {
    prismaDeLaApp.$transaction = transaccion;
  }
  assert.equal(r.status, 200);
  assert.deepEqual(carritoDeLaVentaEnEspera(r.datos.renglones).map((x) => x.cantidad), [1]);
  assert.equal(e.isError, true);
  assert.equal(e.content[0].text, ERROR_YA_NO_ESTA_EN_ESPERA);
  assert.equal(await filaDeLaVenta(v.numero), null);
  assert.equal(await db.ventaEnEsperaRenglon.count({ where: { ventaEnEsperaId: v.numero } }), 0);
});

test("editar venta en espera: queda en la Bitácora con origen MCP y lo que cambió, en criollo", async () => {
  const { conAuditoriaPropia, getStore } = await import("@/lib/auditoria/contexto.js");
  const { flushAuditoria } = await import("@/lib/auditoria/interceptor.js");
  const v = await ventaNueva([{ texto: V.galleta.nombre, cantidad: 1 }]);
  let e;
  await conAuditoriaPropia(
    async () => {
      e = await comoLaCaja(rutasEspera.una.PATCH, `/api/pos-ventas/en-espera/${v.numero}`, V.cCaja, {
        metodo: "PATCH",
        cuerpo: { localId: V.local.id, version: 1, clienteId: V.ramirez.id, renglones: [{ productoLocalId: V.galleta.productoLocalId, cantidad: 3 }] },
        params: { id: String(v.numero) },
      });
      await flushAuditoria(db, getStore());
    },
    { origen: "MCP" }
  );
  assert.equal(e.status, 200, JSON.stringify(e.datos));
  const fila = await db.auditoriaBitacora.findFirst({ where: { accion: "venta_en_espera.editar", entidadId: String(v.numero) } });
  assert.ok(fila, "la edición no quedó en la Bitácora");
  assert.deepEqual([fila.origen, fila.usuarioId, fila.entidad], ["MCP", V.uCaja.id, "Venta en espera"]);
  assert.deepEqual(fila.cambios[0].campos, [
    { label: "Cliente", antes: "Sin cliente", despues: V.ramirez.nombre },
    { label: V.galleta.nombre, antes: "1 UNIDAD", despues: "3 UNIDAD" },
  ]);
});

test("armar_carrito_pos: la misma lista para dos clientes distintos son dos ventas; para el mismo cliente, una", async () => {
  const t = V.eCaja.tokens.access_token;
  const lista = [{ texto: V.alfajorBlanco.nombre, cantidad: 3 }];
  const a = datosDe(await armarCarrito(t, { localId: V.local.id, clienteId: V.perezJuan.id, renglones: lista }));
  const b = datosDe(await armarCarrito(t, { localId: V.local.id, clienteId: V.perezAna.id, renglones: lista }));
  assert.ok(a.ventaEnEspera && b.ventaEnEspera);
  assert.notEqual(a.ventaEnEspera, b.ventaEnEspera);
  const otraVez = datosDe(await armarCarrito(t, { localId: V.local.id, clienteId: V.perezJuan.id, renglones: lista }));
  assert.equal(otraVez.ventaEnEspera, a.ventaEnEspera);
  assert.match(otraVez.nota, /no se creó otra/);
});

// ── CONTAR STOCK EN EL CONTROL DE STOCK (contar_stock) ────────────────────
//
// Con un local y un depósito propios de esta corrida: hay un solo control
// abierto por ubicación, y sobre "Local 1" lo dejarían abierto las corridas
// anteriores. Quien cuenta es el DUEÑO de cada uno (la pantalla pide el PIN del
// operario; sin PIN pueden el admin o el dueño en su local).

const rutasControl = {
  estado: await import("@/app/api/stock_locales/control/route.js"),
  conteos: await import("@/app/api/stock_locales/control/conteos/route.js"),
  listar: await import("@/app/api/stock_locales/listar/route.js"),
  buscarPos: await import("@/app/api/pos-ventas/buscar-producto/route.js"),
};
const { RUTA_CONTROL_STOCK, ACCION_AUDITORIA_CONTROL } = await import("@/lib/stock/control/controlStock.js");

const K = {};

async function sembrarControl() {
  const grupoA = await db.grupo.findUniqueOrThrow({ where: { nombre: "Grupo Base" } });
  K.local = await db.local.create({ data: { nombre: `Local control ${SUFIJO}`, tipo: "local", activo: true } });
  await db.grupoLocal.create({ data: { grupoId: grupoA.id, localId: K.local.id } });
  K.dep = await db.local.create({ data: { nombre: `Depósito control ${SUFIJO}`, tipo: "deposito", es_deposito: true, activo: true } });
  await db.grupoDeposito.create({ data: { grupoId: grupoA.id, localId: K.dep.id } });

  const rolDueno = await db.rol.findUniqueOrThrow({ where: { nombre: "DUEÑO_LOCAL" } });
  const rolEncargado = await db.rol.findUniqueOrThrow({ where: { nombre: "ENCARGADO" } });
  const hash = await bcrypt.hash(CLAVE, 4);
  const usuario = (nombre, rolId, localId) =>
    db.usuario.create({ data: { nombre, email: `${nombre}.${SUFIJO}@prueba.invalid`, passwordHash: hash, rolId, localId, activo: true } });
  K.uDueno = await usuario("dueno-control", rolDueno.id, K.local.id);
  K.uDuenoDep = await usuario("dueno-control-deposito", rolDueno.id, K.dep.id);
  K.uEncargado = await usuario("encargado-control", rolEncargado.id, K.local.id);

  let n = 0;
  const producto = async (localId, nombre, stock, base = {}) => {
    const p = await crearProductoVendible(db, { grupoId: grupoA.id, localId, nombre: `${nombre} ${SUFIJO}`, precioVenta: 1000, stock });
    const codigo = `786${SUFIJO}${String((n += 1)).padStart(2, "0")}`;
    await db.productoBase.update({ where: { id: p.baseId }, data: { codigo_barra: codigo, creadoEnLocalId: localId, ...base } });
    return { ...p, nombre: `${nombre} ${SUFIJO}`, codigo };
  };
  K.galleta = await producto(K.local.id, "Galleta control", 10);
  K.queso = await producto(K.local.id, "Queso control", 2.5, { unidad_medida: "kg" });
  K.gaseosa = await producto(K.local.id, "Gaseosa control", 20);
  K.alfajorNegro = await producto(K.local.id, "Alfajor control negro", 6);
  K.alfajorBlanco = await producto(K.local.id, "Alfajor control blanco", 6);
  K.gemeloChat = await producto(K.local.id, "Gemelo control chat", 10);
  K.gemeloPantalla = await producto(K.local.id, "Gemelo control pantalla", 10);
  K.agua = await producto(K.dep.id, "Agua control", 40, { unidad_medida: "pack", factor_pack: 6 });
  K.harina = await producto(K.dep.id, "Harina control", 15);

  K.op = await crearOperadorDeCaja(db, { localId: K.local.id, nombre: `Caja control ${SUFIJO}` });
  K.turno = await abrirTurnoDePrueba(db, { localId: K.local.id, vendedorId: K.uDueno.id, operadorId: K.op.id });

  K.eDueno = await conectar(K.uDueno, { escritura: true });
  K.eDuenoDep = await conectar(K.uDuenoDep, { escritura: true });
  K.eEncargado = await conectar(K.uEncargado, { escritura: true });
  K.cDueno = await entrar(K.uDueno);
}

const contar = (t, args) => dosPasos(t, "contar_stock", args);
const stockK = async (p, localId) => Number((await db.stockLocal.findFirst({ where: { localId, productoId: p.productoLocalId } })).cantidad);
const controlDe = (localId) => db.controlStock.findFirst({ where: { localId, estado: "ABIERTO" } });
const conteosVigentesDe = (p) => db.conteoControlStock.findMany({ where: { productoLocalId: p.productoLocalId, borradoEn: null } });

test("contar_stock: sin control abierto previsualiza sin escribir nada — stock del sistema, contado y diferencia (local en unidades, por peso en kilos)", async () => {
  await sembrarControl();
  assert.equal(await controlDe(K.local.id), null);
  const antes = await filasDelErp();
  const p = datosDe(
    await contar(K.eDueno.tokens.access_token, {
      localId: K.local.id,
      renglones: [
        { texto: K.galleta.nombre, cantidad: 12 },
        { texto: K.queso.nombre, kg: 2 },
      ],
    })
  );
  // Ninguna tabla del ERP cambió (la confirmación vive en McpConfirmacion).
  assert.deepEqual(await filasDelErp(), antes);
  assert.equal(await controlDe(K.local.id), null);
  assert.deepEqual([await stockK(K.galleta, K.local.id), await stockK(K.queso, K.local.id)], [10, 2.5]);

  assert.equal(p.previsualizacion, true);
  assert.equal(p.controlAbierto, null);
  assert.match(p.mensaje, /no hay un control abierto: al confirmar se abre uno/);
  assert.ok(p.confirmacionId);
  assert.deepEqual(
    p.renglones.map((r) => [r.estado, r.producto.productoId, r.stockSistemaAhora, r.contado, r.diferencia, r.diferenciaTexto]),
    [
      ["listo", K.galleta.baseId, 10, 12, 2, "sobran 2 un"],
      ["listo", K.queso.baseId, 2.5, 2, -0.5, "faltan 0,5 kg"],
    ]
  );
  K.primera = p;
});

test("contar_stock: confirmar abre el control como 'Empezar control', acepta cada conteo y corrige el stock; reenviar el mismo id no aplica de nuevo", async () => {
  const t = K.eDueno.tokens.access_token;
  const args = { localId: K.local.id, renglones: [{ texto: K.galleta.nombre, cantidad: 12 }, { texto: K.queso.nombre, kg: 2 }] };
  const r = datosDe(await contar(t, { ...args, confirmacionId: K.primera.confirmacionId }));
  assert.equal(r.abrioControl, true);
  const control = await controlDe(K.local.id);
  assert.ok(control, "no se abrió el control");
  assert.equal(control.abiertoPorUsuarioId, K.uDueno.id);
  assert.equal(r.controlId, control.id);
  assert.deepEqual(
    r.contados.map((c) => [c.aceptado, c.producto.productoId, c.stockSistemaAntes, c.contado, c.stockAhora, c.diferencia]),
    [
      [true, K.galleta.baseId, 10, 12, 12, 2],
      [true, K.queso.baseId, 2.5, 2, 2, -0.5],
    ]
  );
  assert.deepEqual([await stockK(K.galleta, K.local.id), await stockK(K.queso, K.local.id)], [12, 2]);
  assert.equal(r.contadosEnElControl, 2);
  assert.equal(r.link, `${ORIGEN}${RUTA_CONTROL_STOCK}`);
  assert.match(r.mensaje, /terminarlo lo hace el usuario en la pantalla/);
  // La fila del conteo es la de la pantalla: quién, contra qué stock, en qué control.
  const [fila] = await conteosVigentesDe(K.galleta);
  assert.deepEqual(
    [fila.controlId, Number(fila.cantidad), Number(fila.sistemaAntes), Number(fila.sistemaAlContar), fila.fijo, fila.usuarioId, fila.operadorId],
    [control.id, 12, 10, 10, true, K.uDueno.id, null]
  );

  // Reenviar la misma confirmación no aplica de nuevo: el stock no se mueve.
  const antes = await filasDelErp();
  const otraVez = await contar(t, { ...args, confirmacionId: K.primera.confirmacionId });
  assert.equal(otraVez.isError, true);
  assert.match(otraVez.content[0].text, /ya se usó/);
  assert.deepEqual(await filasDelErp(), antes);
  assert.equal(await stockK(K.galleta, K.local.id), 12);
});

test("contar_stock: la diferencia se mide contra el stock AL CONTAR — una venta entre la apertura y el conteo no aparece como faltante", async () => {
  const t = K.eDueno.tokens.access_token;
  assert.ok(await controlDe(K.local.id), "el control de la prueba anterior sigue abierto");
  // Una venta de 3 en la caja, con el control ya abierto.
  const b = await comoLaCaja(rutasControl.buscarPos.GET, `/api/pos-ventas/buscar-producto?q=${encodeURIComponent(K.gaseosa.codigo)}`, K.cDueno);
  assert.equal(b.status, 200, JSON.stringify(b.datos));
  const carrito = carritoDeLaVentaEnEspera([{ producto: b.datos.items[0], cantidad: 3 }]);
  const v = await cobrar(K.cDueno, { localId: K.local.id, turno: K.turno, operador: K.op, carrito });
  assert.equal(v.status, 200, JSON.stringify(v.datos));
  assert.equal(await stockK(K.gaseosa, K.local.id), 17);

  // Se cuentan 17: lo vendido ya bajó el stock vivo, no hay faltante.
  const args = { localId: K.local.id, renglones: [{ texto: K.gaseosa.nombre, cantidad: 17 }] };
  const p = datosDe(await contar(t, args));
  assert.deepEqual([p.renglones[0].stockSistemaAhora, p.renglones[0].diferencia, p.renglones[0].diferenciaTexto], [17, 0, "igual"]);
  const r = datosDe(await contar(t, { ...args, confirmacionId: p.confirmacionId }));
  assert.equal(r.abrioControl, false);
  assert.deepEqual([r.contados[0].stockSistemaAntes, r.contados[0].diferencia, r.contados[0].stockAhora], [17, 0, 17]);
  const [fila] = await conteosVigentesDe(K.gaseosa);
  assert.deepEqual([Number(fila.sistemaAlContar), Number(fila.cantidad)], [17, 17]);
});

test("contar_stock: un producto ya contado dice 'ya contado' y confirmar lo REEMPLAZA, como volver a contarlo en la pantalla", async () => {
  const t = K.eDueno.tokens.access_token;
  const args = { localId: K.local.id, renglones: [{ texto: K.galleta.nombre, cantidad: 11 }] };
  const p = datosDe(await contar(t, args));
  assert.deepEqual([p.renglones[0].yaContado, p.renglones[0].yaContadoTexto, p.renglones[0].stockSistemaAhora, p.renglones[0].diferencia], [12, "ya contado: 12 un", 12, -1]);
  assert.equal(p.controlAbierto.contados, 3);
  const r = datosDe(await contar(t, { ...args, confirmacionId: p.confirmacionId }));
  assert.deepEqual([r.contados[0].contado, r.contados[0].stockAhora, r.contados[0].reemplazoA], [11, 11, 12]);
  // Un solo total vigente; el anterior queda como historia.
  const vigentes = await conteosVigentesDe(K.galleta);
  assert.deepEqual(vigentes.map((c) => [Number(c.cantidad), c.fijo]), [[11, false]]);
  assert.equal(await db.conteoControlStock.count({ where: { productoLocalId: K.galleta.productoLocalId } }), 2);
  const ajustes = await db.auditoriaStock.findMany({ where: { productoLocalId: K.galleta.productoLocalId }, orderBy: { id: "asc" }, select: { accion: true } });
  assert.deepEqual(ajustes.map((a) => a.accion), [ACCION_AUDITORIA_CONTROL.CONTEO, ACCION_AUDITORIA_CONTROL.RECUENTO]);
  assert.equal(r.contadosEnElControl, 3);
  assert.equal(await stockK(K.galleta, K.local.id), 11);
});

test("contar_stock: un código de barras es SOLO ese producto; un nombre ambiguo vuelve con candidatos y se confirma solo lo resuelto", async () => {
  const t = K.eDueno.tokens.access_token;
  // El buscador de la pantalla, tal cual: el código da uno solo.
  const lista = await directo(rutasControl.listar.GET, `/api/stock_locales/listar?control=todos&q=${K.alfajorNegro.codigo}`, K.cDueno);
  assert.deepEqual(lista.datos.items.map((i) => i.id), [K.alfajorNegro.productoLocalId]);

  const args = {
    localId: K.local.id,
    renglones: [
      { texto: K.alfajorNegro.codigo, cantidad: 5 },
      { texto: "Alfajor control", cantidad: 4 },
      { texto: K.agua.nombre, cantidad: 1 },
      { texto: K.gaseosa.nombre, bultos: 2 },
    ],
  };
  const p = datosDe(await contar(t, args));
  assert.deepEqual(p.renglones.map((r) => r.estado), ["listo", "pendiente", "pendiente", "pendiente"]);
  assert.equal(p.renglones[0].producto.productoId, K.alfajorNegro.baseId);
  assert.deepEqual(p.renglones[1].candidatos.map((c) => c.productoId).sort(), [K.alfajorBlanco.baseId, K.alfajorNegro.baseId].sort());
  // Un producto de otra ubicación no se encuentra acá; en un local no hay bultos.
  assert.match(p.renglones[2].motivo, /No encontré/);
  assert.match(p.renglones[3].motivo, /se cuenta en unidades: mandá 'cantidad'/);
  assert.deepEqual([p.paraContar, p.pendientes], [1, 3]);

  // Confirmar con los MISMOS renglones cuenta solo el resuelto.
  const r = datosDe(await contar(t, { ...args, confirmacionId: p.confirmacionId }));
  assert.deepEqual(r.contados.map((c) => [c.producto.productoId, c.stockAhora]), [[K.alfajorNegro.baseId, 5]]);
  assert.equal(await stockK(K.alfajorBlanco, K.local.id), 6);

  // El usuario elige: con el productoId, ése; el otro, excluido.
  const elegido = {
    localId: K.local.id,
    renglones: [
      { texto: "Alfajor control", cantidad: 4, productoId: K.alfajorBlanco.baseId },
      { texto: K.agua.nombre, excluir: true },
    ],
  };
  const p2 = datosDe(await contar(t, elegido));
  assert.deepEqual(p2.renglones.map((x) => x.estado), ["listo", "excluido"]);
  // Otros renglones con ese id: no aplica (los datos cambiaron).
  const cambiado = await contar(t, { ...elegido, renglones: [{ ...elegido.renglones[0], cantidad: 3 }, elegido.renglones[1]], confirmacionId: p2.confirmacionId });
  assert.equal(cambiado.isError, true);
  assert.match(cambiado.content[0].text, /cambiaron/);
  assert.equal(await stockK(K.alfajorBlanco, K.local.id), 6);
});

test("contar_stock: en el depósito un pack se cuenta en bultos + sueltas (una cantidad suelta vuelve pendiente), y lo demás en una cantidad", async () => {
  const t = K.eDuenoDep.tokens.access_token;
  assert.equal(await controlDe(K.dep.id), null);
  const mal = datosDe(await contar(t, { localId: K.dep.id, renglones: [{ texto: K.agua.nombre, cantidad: 32 }] }));
  assert.equal(mal.renglones[0].estado, "pendiente");
  assert.match(mal.renglones[0].motivo, /bultos \(de 6\) y sueltas/);
  assert.equal(mal.confirmacionId, undefined);

  const args = { localId: K.dep.id, renglones: [{ texto: K.agua.nombre, bultos: 5, sueltas: 2 }, { texto: K.harina.nombre, cantidad: 14 }] };
  const p = datosDe(await contar(t, args));
  assert.deepEqual(
    p.renglones.map((r) => [r.contado, r.contadoTexto, r.stockSistemaAhora, r.diferencia]),
    [
      [32, "32 un (5 bultos y 2 sueltas)", 40, -8],
      [14, "14 un", 15, -1],
    ]
  );
  const r = datosDe(await contar(t, { ...args, confirmacionId: p.confirmacionId }));
  assert.equal(r.abrioControl, true);
  assert.deepEqual([await stockK(K.agua, K.dep.id), await stockK(K.harina, K.dep.id)], [32, 14]);
  assert.equal(r.contados[0].stockAhoraTexto, "32 un (5 bultos y 2 sueltas)");
  assert.deepEqual(r.contados[0].stockAhoraPartes, { bultos: 5, sueltas: 2 });
});

test("contar_stock: el resultado es el mismo que aceptar en la pantalla (gemelos: uno por el chat, otro por la ruta de la tarjeta)", async () => {
  const t = K.eDueno.tokens.access_token;
  const args = { localId: K.local.id, renglones: [{ texto: K.gemeloChat.nombre, cantidad: 7 }] };
  const p = datosDe(await contar(t, args));
  datosDe(await contar(t, { ...args, confirmacionId: p.confirmacionId }));
  const pantalla = await comoLaCaja(rutasControl.conteos.PUT, "/api/stock_locales/control/conteos", K.cDueno, {
    metodo: "PUT",
    cuerpo: { productoLocalId: K.gemeloPantalla.productoLocalId, total: 7 },
  });
  assert.equal(pantalla.status, 200, JSON.stringify(pantalla.datos));
  const foto = async (p) => {
    const [c] = await conteosVigentesDe(p);
    const a = await db.auditoriaStock.findMany({ where: { productoLocalId: p.productoLocalId }, select: { accion: true, cantidadAnterior: true, cantidadNueva: true, motivo: true, userId: true, controlStockId: true } });
    return {
      stock: await stockK(p, K.local.id),
      conteo: [c.controlId, Number(c.cantidad), Number(c.sistemaAntes), Number(c.sistemaAlContar), c.fijo, c.usuarioId, c.operadorId, c.contadoPor],
      ajustes: a.map((x) => ({ ...x, cantidadAnterior: Number(x.cantidadAnterior), cantidadNueva: Number(x.cantidadNueva) })),
    };
  };
  assert.deepEqual(await foto(K.gemeloChat), await foto(K.gemeloPantalla));
  assert.equal((await foto(K.gemeloChat)).stock, 7);
});

test("contar_stock: una confirmación vencida no aplica", async () => {
  const t = K.eDueno.tokens.access_token;
  const args = { localId: K.local.id, renglones: [{ texto: K.gaseosa.nombre, cantidad: 1 }] };
  const p = datosDe(await contar(t, args));
  const { hashear } = await import("@/lib/mcp/oauth.js");
  await db.mcpConfirmacion.update({ where: { idHash: hashear(p.confirmacionId) }, data: { venceEn: new Date(Date.now() - 1000) } });
  const r = await contar(t, { ...args, confirmacionId: p.confirmacionId });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /venció/);
  assert.equal(await stockK(K.gaseosa, K.local.id), 17);
});

test("contar_stock: sin PIN cuenta solo quien puede trabajar sin operario — un encargado recibe por qué y no se escribe nada", async () => {
  const antes = await filasDelErp();
  const r = await contar(K.eEncargado.tokens.access_token, { localId: K.local.id, renglones: [{ texto: K.galleta.nombre, cantidad: 1 }] });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /quién cuenta/);
  assert.deepEqual(await filasDelErp(), antes);
  // Y un dueño no cuenta en un local que no es el suyo.
  const ajeno = await contar(K.eDuenoDep.tokens.access_token, { localId: K.local.id, renglones: [{ texto: K.galleta.nombre, cantidad: 1 }] });
  assert.equal(ajeno.isError, true);
});

test("contar_stock: el conteo queda en la Bitácora con origen MCP, en criollo (producto, stock al contar → contado, diferencia)", async () => {
  const { conAuditoriaPropia, getStore } = await import("@/lib/auditoria/contexto.js");
  const { flushAuditoria } = await import("@/lib/auditoria/interceptor.js");
  // La ruta como la corre el MCP, volcando la Bitácora a mano: `after()` no corre fuera de Next.
  let g;
  await conAuditoriaPropia(
    async () => {
      g = await comoLaCaja(rutasControl.conteos.PUT, "/api/stock_locales/control/conteos", K.cDueno, {
        metodo: "PUT",
        cuerpo: { productoLocalId: K.alfajorBlanco.productoLocalId, total: 4 },
      });
      await flushAuditoria(db, getStore());
    },
    { origen: "MCP" }
  );
  assert.equal(g.status, 200, JSON.stringify(g.datos));
  const control = await controlDe(K.local.id);
  const fila = await db.auditoriaBitacora.findFirst({ where: { entidad: "Control de stock", entidadId: String(control.id) }, orderBy: { id: "desc" } });
  assert.ok(fila, "el conteo no quedó en la Bitácora");
  assert.deepEqual([fila.origen, fila.usuarioId, fila.accion, fila.localId], ["MCP", K.uDueno.id, "control_stock.contar", K.local.id]);
  assert.deepEqual(fila.cambios[0].campos, [
    { label: "Producto", antes: null, despues: K.alfajorBlanco.nombre },
    { label: "Stock", antes: "6", despues: "4" },
    { label: "Diferencia", antes: null, despues: "-2" },
  ]);
});

// ── REGISTRAR GASTOS EN FINANZAS (registrar_gasto) ────────────────────────
//
// Un local con su caja abierta, otro local y un depósito, todos de esta
// corrida, y un rol con los dos permisos que pide "Nuevo gasto"
// (`finanzas.ver` y `finanzas.gastos.registrar`): ningún rol del seed los
// tiene. Cada usuario opera SU ubicación, como en la pantalla.

const rutasGastos = {
  lista: await import("@/app/api/finanzas/gastos/route.js"),
};
const { cuerpoDelNuevoGasto: cuerpoDeLaPantalla, PAGO_AL_CREAR } = await import("@/lib/finanzas/nuevoGasto.js");
const { calcularEsperadoDeTurno } = await import("@/lib/caja/arqueoServer.js");
const { hoyArgentinaISO } = await import("@/lib/fechas/rangoArgentina.js");

const G = {};

async function sembrarGastos() {
  const grupoA = await db.grupo.findUniqueOrThrow({ where: { nombre: "Grupo Base" } });
  const local = async (nombre, extra = {}) => db.local.create({ data: { nombre: `${nombre} ${SUFIJO}`, tipo: "local", activo: true, ...extra } });
  G.local = await local("Local gasto");
  G.otro = await local("Local gasto otro");
  G.dep = await local("Depósito gasto", { tipo: "deposito", es_deposito: true });
  await db.grupoLocal.createMany({ data: [G.local, G.otro].map((l) => ({ grupoId: grupoA.id, localId: l.id })) });
  await db.grupoDeposito.create({ data: { grupoId: grupoA.id, localId: G.dep.id } });

  const rol = await db.rol.create({ data: { nombre: `MCP gastos ${SUFIJO}`, permisos: ["finanzas.ver", "finanzas.gastos.registrar"] } });
  const hash = await bcrypt.hash(CLAVE, 4);
  const usuario = (nombre, localId) =>
    db.usuario.create({ data: { nombre, email: `${nombre}.${SUFIJO}@prueba.invalid`, passwordHash: hash, rolId: rol.id, localId, activo: true } });
  G.uLocal = await usuario("gastos-local", G.local.id);
  G.uOtro = await usuario("gastos-otro", G.otro.id);
  G.uDep = await usuario("gastos-deposito", G.dep.id);

  G.op = await crearOperadorDeCaja(db, { localId: G.local.id, nombre: `Caja gasto ${SUFIJO}` });
  G.turno = await abrirTurnoDePrueba(db, { localId: G.local.id, vendedorId: G.uLocal.id, operadorId: G.op.id });

  G.eLocal = await conectar(G.uLocal, { escritura: true });
  G.eOtro = await conectar(G.uOtro, { escritura: true });
  G.eDep = await conectar(G.uDep, { escritura: true });
  G.cLocal = await entrar(G.uLocal);
  G.categorias = await db.categoriaGasto.findMany({ select: { id: true, nombre: true } });
  G.cat = (nombre) => G.categorias.find((c) => c.nombre === nombre).id;
}

const registrarGasto = (t, args) => dosPasos(t, "registrar_gasto", args);
const esperadoDeLaCaja = async () => (await calcularEsperadoDeTurno(await db.turno.findUnique({ where: { id: G.turno.id }, select: { id: true, montoInicial: true } }), db)).efectivoEsperado;
const gastosDe = (localId) => db.gasto.count({ where: { localId } });

/** Un gasto como queda en la base: la fila, su pago y el retiro de la caja. Sin ids ni horas. */
async function fotoDelGasto(id) {
  const g = await db.gasto.findUnique({ where: { id }, include: { pagos: { include: { cajaMovimiento: true } } } });
  return {
    gasto: [g.grupoId, g.localId, g.categoriaId, g.concepto, Number(g.total), g.fecha.toISOString().slice(0, 10), g.beneficiario, g.comprobanteNumero, g.vencimiento, g.creadoPorId],
    pagos: g.pagos.map((p) => ({
      pago: [Number(p.monto), p.medio, p.localOrigenId, p.usuarioId, p.turnoId],
      retiro: p.cajaMovimiento ? [p.cajaMovimiento.turnoId, p.cajaMovimiento.usuarioId, p.cajaMovimiento.tipo, Number(p.cajaMovimiento.monto), p.cajaMovimiento.tipoEgreso] : null,
    })),
  };
}

const DOS_GASTOS = () => ({
  localId: G.local.id,
  gastos: [
    { categoria: "servicios", importe: 1200, formaPago: "efectivo", detalle: "Luz de noviembre", comprobante: "B-0001-123" },
    { categoria: "Alquiler", importe: 50000, formaPago: "pendiente" },
  ],
});

test("registrar_gasto: previsualizar no escribe nada — categoría, importe, forma de pago, de qué caja sale y cómo queda su efectivo esperado", async () => {
  await sembrarGastos();
  const ahora = await esperadoDeLaCaja();
  const antes = await filasDelErp();
  const p = datosDe(await registrarGasto(G.eLocal.tokens.access_token, DOS_GASTOS()));
  assert.deepEqual(await filasDelErp(), antes, "la previsualización escribió en el ERP");

  assert.equal(p.previsualizacion, true);
  assert.equal(p.ubicacion, G.local.nombre);
  assert.ok(p.confirmacionId);
  assert.deepEqual([p.paraRegistrar, p.pendientes], [2, 0]);
  assert.deepEqual(
    p.gastos.map((g) => [g.estado, g.categoria.categoriaId, g.importe, g.formaPago, g.fecha, g.detalle]),
    [
      ["listo", G.cat("Servicios"), 1200, "efectivo", hoyArgentinaISO(), "Luz de noviembre"],
      ["listo", G.cat("Alquiler"), 50000, "pendiente", hoyArgentinaISO(), "Alquiler"],
    ]
  );
  assert.match(p.gastos[0].dondeImpacta, new RegExp(`Caja #${G.turno.id}`));
  assert.match(p.gastos[1].dondeImpacta, /Queda pendiente/);
  // El efectivo esperado con el cálculo del arqueo, antes y después de este registro.
  assert.deepEqual(p.efectivoDeLasCajas.map((c) => [c.turnoId, c.efectivoEsperadoAhora, c.saleEnEsteRegistro, c.efectivoEsperadoDespues]), [
    [G.turno.id, ahora, 1200, ahora - 1200],
  ]);
  G.primera = p;
});

test("registrar_gasto: confirmar registra por la ruta de la pantalla — la misma fila, el mismo pago y el mismo retiro de la caja que 'Nuevo gasto'; reenviar no registra dos veces", async () => {
  const t = G.eLocal.tokens.access_token;
  // Otros datos con ese id: no registra.
  const otro = DOS_GASTOS();
  otro.gastos[0].importe = 1300;
  const cambiado = await registrarGasto(t, { ...otro, confirmacionId: G.primera.confirmacionId });
  assert.equal(cambiado.isError, true);
  assert.match(cambiado.content[0].text, /cambiaron/);
  assert.equal(await gastosDe(G.local.id), 0);

  // Con otros datos la confirmación ya se consumió: se previsualiza de nuevo.
  const p = datosDe(await registrarGasto(t, DOS_GASTOS()));
  const r = datosDe(await registrarGasto(t, { ...DOS_GASTOS(), confirmacionId: p.confirmacionId }));
  assert.equal(r.aplicado, true);
  assert.deepEqual(r.gastos.map((g) => [g.registrado, g.categoria, g.importe]), [
    [true, "Servicios", 1200],
    [true, "Alquiler", 50000],
  ]);
  assert.ok(r.gastos.every((g) => Number.isInteger(g.numero) && g.link === `${ORIGEN}/modulos/finanzas/gastos/${g.numero}`));
  assert.equal(r.link, `${ORIGEN}/modulos/finanzas/gastos`);
  assert.match(r.gastos[0].impacto, new RegExp(`Caja #${G.turno.id}`));
  assert.equal(r.gastos[0].comprobante, "B-0001-123");
  // La caja quedó como dijo la previsualización.
  assert.equal(await esperadoDeLaCaja(), p.efectivoDeLasCajas[0].efectivoEsperadoDespues);

  // El gemelo: el mismo gasto cargado en "Nuevo gasto", con su cuerpo y su cookie.
  const form = {
    categoriaId: String(G.cat("Servicios")), concepto: "Luz de noviembre", total: 1200, fecha: hoyArgentinaISO(), beneficiario: "",
    comprobante: "B-0001-123", vencimiento: "", pago: PAGO_AL_CREAR.AHORA, monto: 1200, medio: "EFECTIVO", turnoId: String(G.turno.id), fechaPago: hoyArgentinaISO(),
  };
  const pantalla = await comoLaCaja(rutasGastos.lista.POST, "/api/finanzas/gastos", G.cLocal, { metodo: "POST", cuerpo: cuerpoDeLaPantalla(form, `pantalla-${SUFIJO}`) });
  assert.equal(pantalla.status, 200, JSON.stringify(pantalla.datos));
  assert.deepEqual(await fotoDelGasto(r.gastos[0].numero), await fotoDelGasto(pantalla.datos.gasto.id));
  const foto = await fotoDelGasto(r.gastos[0].numero);
  assert.deepEqual(foto.pagos.map((x) => x.retiro?.slice(0, 4)), [[G.turno.id, G.uLocal.id, "RETIRO", 1200]]);
  assert.deepEqual((await fotoDelGasto(r.gastos[1].numero)).pagos, [], "el pendiente no tiene pago");

  // Reenviar la misma confirmación no registra otra vez.
  const antes = await filasDelErp();
  const otraVez = await registrarGasto(t, { ...DOS_GASTOS(), confirmacionId: p.confirmacionId });
  assert.equal(otraVez.isError, true);
  assert.match(otraVez.content[0].text, /ya se usó/);
  assert.deepEqual(await filasDelErp(), antes);
});

test("registrar_gasto: el depósito no registra en un local, un local no registra en otro, ni un local en el depósito — sin escribir nada", async () => {
  const antes = await filasDelErp();
  const args = (localId) => ({ localId, gastos: [{ categoria: "servicios", importe: 100, formaPago: "transferencia" }] });
  for (const [quien, localId] of [
    [G.eDep, G.local.id],
    [G.eOtro, G.local.id],
    [G.eLocal, G.dep.id],
    [G.eLocal, G.otro.id],
  ]) {
    const r = await registrarGasto(quien.tokens.access_token, args(localId));
    assert.equal(r.isError, true, `registró en ${localId}`);
    // La regla de la pantalla: quien no es administrador opera solo su ubicación
    // (`/api/contexto-activo/set`). El chequeo de `ubicacionOperada` de la
    // herramienta es la segunda capa, por si se la llamara sin elegir el local.
    assert.match(r.content[0].text, /No podés elegir un local distinto al asignado/);
  }
  assert.deepEqual(await filasDelErp(), antes);
  assert.equal(await gastosDe(G.local.id), 3);
});

test("registrar_gasto: una categoría ambigua o que no existe vuelve con candidatas y no crea ninguna", async () => {
  const t = G.eLocal.tokens.access_token;
  const antes = await filasDelErp();
  const p = datosDe(
    await registrarGasto(t, {
      localId: G.local.id,
      gastos: [
        { categoria: "s", importe: 100, formaPago: "transferencia" },
        { categoria: "luz", importe: 100, formaPago: "transferencia" },
      ],
    })
  );
  assert.deepEqual(await filasDelErp(), antes, "se creó algo (¿una categoría?)");
  assert.equal(p.confirmacionId, undefined);
  assert.deepEqual(p.gastos.map((g) => g.estado), ["pendiente", "pendiente"]);
  assert.match(p.gastos[0].motivo, /coincide con/);
  assert.ok(p.gastos[0].candidatos.length > 1);
  assert.match(p.gastos[1].motivo, /No se crean categorías/);
  const ids = new Set(G.categorias.map((c) => c.id));
  assert.ok(p.gastos[1].candidatos.every((c) => ids.has(c.categoriaId)), "una candidata que no es de Gastos");
  assert.ok(!p.gastos[1].candidatos.some((c) => /sueldo|consumo del personal/i.test(c.nombre)), "las que la pantalla no ofrece");
});

test("registrar_gasto: si falta un dato obligatorio no se registra y dice cuál", async () => {
  const t = G.eLocal.tokens.access_token;
  const antes = await filasDelErp();
  const p = datosDe(
    await registrarGasto(t, {
      localId: G.local.id,
      gastos: [
        { categoria: "servicios", importe: 500 },
        { categoria: "servicios", formaPago: "transferencia" },
      ],
    })
  );
  assert.equal(p.confirmacionId, undefined);
  assert.match(p.gastos[0].motivo, /forma de pago/);
  assert.match(p.gastos[1].motivo, /importe/);
  assert.match(p.mensaje, /No se registró nada/);
  assert.deepEqual(await filasDelErp(), antes);
});

test("registrar_gasto: varios gastos con uno incompleto — se confirman solo los completos", async () => {
  const t = G.eLocal.tokens.access_token;
  const args = {
    localId: G.local.id,
    gastos: [
      { categoria: "impuestos", importe: 3000, formaPago: "transferencia", fecha: "2026-12-01" },
      { categoria: "luz", importe: 100, formaPago: "otro" },
      { categoria: "mantenimiento", importe: 800, formaPago: "mercado_pago" },
    ],
  };
  const p = datosDe(await registrarGasto(t, args));
  assert.deepEqual([p.paraRegistrar, p.pendientes], [2, 1]);
  assert.deepEqual(p.gastos.map((g) => g.estado), ["listo", "pendiente", "listo"]);
  assert.equal(p.efectivoDeLasCajas, undefined, "nada sale en efectivo");
  const antes = await gastosDe(G.local.id);
  const r = datosDe(await registrarGasto(t, { ...args, confirmacionId: p.confirmacionId }));
  assert.deepEqual(r.gastos.map((g) => [g.registrado, g.categoria, g.importe]), [
    [true, "Impuestos", 3000],
    [true, "Mantenimiento", 800],
  ]);
  assert.equal(r.pendientes, 1);
  assert.equal(await gastosDe(G.local.id), antes + 2);
  const f = await fotoDelGasto(r.gastos[0].numero);
  assert.equal(f.gasto[5], "2026-12-01");
  assert.deepEqual(f.pagos, [{ pago: [3000, "TRANSFERENCIA", G.local.id, G.uLocal.id, null], retiro: null }]);
});

test("registrar_gasto: una confirmación vencida no registra", async () => {
  const t = G.eLocal.tokens.access_token;
  const args = { localId: G.local.id, gastos: [{ categoria: "otros", importe: 50, formaPago: "pendiente" }] };
  const p = datosDe(await registrarGasto(t, args));
  const { hashear } = await import("@/lib/mcp/oauth.js");
  await db.mcpConfirmacion.update({ where: { idHash: hashear(p.confirmacionId) }, data: { venceEn: new Date(Date.now() - 1000) } });
  const antes = await filasDelErp();
  const r = await registrarGasto(t, { ...args, confirmacionId: p.confirmacionId });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /venció/);
  assert.deepEqual(await filasDelErp(), antes);
});

test("registrar_gasto: el gasto queda en la Bitácora con origen MCP, en criollo (categoría, concepto, importe, fecha, pago y caja)", async () => {
  const { conAuditoriaPropia, getStore } = await import("@/lib/auditoria/contexto.js");
  const { flushAuditoria } = await import("@/lib/auditoria/interceptor.js");
  const form = {
    categoriaId: String(G.cat("Insumos y limpieza")), concepto: "Lavandina", total: 700, fecha: "2026-12-02", beneficiario: "",
    comprobante: "", vencimiento: "", pago: PAGO_AL_CREAR.AHORA, monto: 700, medio: "EFECTIVO", turnoId: String(G.turno.id), fechaPago: "2026-12-02",
  };
  let g;
  await conAuditoriaPropia(
    async () => {
      g = await comoLaCaja(rutasGastos.lista.POST, "/api/finanzas/gastos", G.cLocal, { metodo: "POST", cuerpo: cuerpoDeLaPantalla(form, `bitacora-${SUFIJO}`) });
      await flushAuditoria(db, getStore());
    },
    { origen: "MCP" }
  );
  assert.equal(g.status, 200, JSON.stringify(g.datos));
  const id = g.datos.gasto.id;
  const fila = await db.auditoriaBitacora.findFirst({ where: { entidad: "Gasto", entidadId: String(id) }, orderBy: { id: "desc" } });
  assert.ok(fila, "el gasto no quedó en la Bitácora");
  assert.deepEqual([fila.origen, fila.usuarioId, fila.accion], ["MCP", G.uLocal.id, "gasto.crear"]);
  assert.deepEqual(fila.cambios[0].campos, [
    { label: "Categoría", antes: null, despues: "Insumos y limpieza" },
    { label: "Concepto", antes: null, despues: "Lavandina" },
    { label: "Importe", antes: null, despues: "700" },
    { label: "Fecha", antes: null, despues: "2026-12-02" },
    { label: "Pago", antes: null, despues: `700 · efectivo · Caja #${G.turno.id}` },
  ]);
});

// ── REGISTRAR PAGOS A PROVEEDORES (registrar_pago_proveedor) ──────────────
//
// Un local con su caja abierta, otro local y un depósito, de esta corrida. La
// deuda nace como en el ERP: una compra RECIBIDA y su cuenta por
// `crearCuentaPorPagarDesdeCompra`, la puerta que usa el cierre de la
// recepción (el mismo armado que `scripts/pruebas-db/finanzas.mjs`). El rol
// tiene los dos permisos de "Registrar pago": ningún rol del seed los tiene.

const rutasPagos = {
  pagar: await import("@/app/api/finanzas/pagos-proveedores/[cuentaId]/pagos/route.js"),
};
const { crearCuentaPorPagarDesdeCompra } = await import("@/lib/finanzas/pagosProveedoresServer.js");
const { cuerpoDelPagoProveedor, estadoDeCuenta, ERROR_MONTO_MAYOR_AL_SALDO } = await import("@/lib/finanzas/pagosProveedores.js");

// En su propio bloque: `P` ya es de la sección de pedidos, y acá es otra cosa.
{
const P = {};

async function sembrarPagos() {
  const grupoA = await db.grupo.findUniqueOrThrow({ where: { nombre: "Grupo Base" } });
  const local = async (nombre, extra = {}) => db.local.create({ data: { nombre: `${nombre} ${SUFIJO}`, tipo: "local", activo: true, ...extra } });
  P.local = await local("Local pago");
  P.otro = await local("Local pago otro");
  P.dep = await local("Depósito pago", { tipo: "deposito", es_deposito: true });
  await db.grupoLocal.createMany({ data: [P.local, P.otro].map((l) => ({ grupoId: grupoA.id, localId: l.id })) });
  await db.grupoDeposito.create({ data: { grupoId: grupoA.id, localId: P.dep.id } });

  const rol = await db.rol.create({ data: { nombre: `MCP pagos ${SUFIJO}`, permisos: ["finanzas.ver", "finanzas.pagos_proveedores.registrar"] } });
  const hash = await bcrypt.hash(CLAVE, 4);
  const usuario = (nombre, localId) =>
    db.usuario.create({ data: { nombre, email: `${nombre}.${SUFIJO}@prueba.invalid`, passwordHash: hash, rolId: rol.id, localId, activo: true } });
  P.uLocal = await usuario("pagos-local", P.local.id);
  P.uOtro = await usuario("pagos-otro", P.otro.id);
  P.uDep = await usuario("pagos-deposito", P.dep.id);

  const proveedor = (nombre) => db.proveedor.create({ data: { nombre: `${nombre} ${SUFIJO}` } });
  P.bebidas = await proveedor("Acme pago Bebidas");
  P.lacteos = await proveedor("Acme pago Lácteos");
  P.limpieza = await proveedor("Limpieza pago");

  const deuda = async (prov, localGastoId, total, { vence = null, factura = null } = {}) => {
    const pedido = await db.pedidoProveedor.create({
      data: { grupoId: grupoA.id, depositoId: P.dep.id, proveedorId: prov.id, estado: "RECIBIDO", nroFactura: factura },
    });
    const { cuenta } = await db.$transaction((tx) =>
      crearCuentaPorPagarDesdeCompra(tx, { pedidoProveedorId: pedido.id, localGastoId, total, vencimientoProveedor: vence, usuarioId: P.uLocal.id })
    );
    return cuenta;
  };
  // Bebidas en el local: vencida, por vencer y sin vencimiento (el orden de Pendientes).
  P.c1 = await deuda(P.bebidas, P.local.id, 10000, { vence: "2026-11-01", factura: "0001-00000101" });
  P.c2 = await deuda(P.bebidas, P.local.id, 5000, { vence: "2026-12-31", factura: "0001-00000102" });
  P.c3 = await deuda(P.bebidas, P.local.id, 3000, { factura: "0001-00000103" });
  P.c4 = await deuda(P.lacteos, P.local.id, 2000, { factura: "0002-00000201" });
  // Gemelas: una la paga el chat, la otra "Registrar pago" de la pantalla.
  P.c5 = await deuda(P.limpieza, P.local.id, 8000, { factura: "0003-00000301" });
  P.c6 = await deuda(P.limpieza, P.local.id, 8000, { factura: "0003-00000302" });
  // La misma empresa le vende al otro local: esa deuda es del otro.
  P.c7 = await deuda(P.bebidas, P.otro.id, 4000, { factura: "0001-00000701" });

  P.op = await crearOperadorDeCaja(db, { localId: P.local.id, nombre: `Caja pago ${SUFIJO}` });
  P.turno = await abrirTurnoDePrueba(db, { localId: P.local.id, vendedorId: P.uLocal.id, operadorId: P.op.id });

  P.eLocal = await conectar(P.uLocal, { escritura: true });
  P.eOtro = await conectar(P.uOtro, { escritura: true });
  P.eDep = await conectar(P.uDep, { escritura: true });
  P.cLocal = await entrar(P.uLocal);
}

const registrarPago = (t, args) => dosPasos(t, "registrar_pago_proveedor", args);
const esperadoDeLaCajaP = async () => (await calcularEsperadoDeTurno(await db.turno.findUnique({ where: { id: P.turno.id }, select: { id: true, montoInicial: true } }), db)).efectivoEsperado;
const saldoDe = async (c) => estadoDeCuenta(await db.cuentaPorPagarProveedor.findUnique({ where: { id: c.id }, select: { total: true, pagos: { select: { monto: true } } } })).saldo;
const pagarEnLaPantalla = (c, form, clave) =>
  comoLaCaja(rutasPagos.pagar.POST, `/api/finanzas/pagos-proveedores/${c.id}/pagos`, P.cLocal, { metodo: "POST", cuerpo: cuerpoDelPagoProveedor(form, clave), params: { cuentaId: String(c.id) } });

/** Los pagos de una cuenta como quedan en la base, con su retiro de caja. Sin ids, horas ni el texto del retiro. */
async function fotoDeLosPagos(c) {
  const pagos = await db.pagoProveedor.findMany({ where: { cuentaId: c.id }, orderBy: { id: "asc" }, include: { cajaMovimiento: true } });
  return {
    saldo: await saldoDe(c),
    pagos: pagos.map((p) => ({
      pago: [Number(p.monto), p.medio, p.localOrigenId, p.usuarioId, p.turnoId, p.nota],
      retiro: p.cajaMovimiento ? [p.cajaMovimiento.turnoId, p.cajaMovimiento.usuarioId, p.cajaMovimiento.tipo, Number(p.cajaMovimiento.monto), p.cajaMovimiento.tipoEgreso] : null,
    })),
  };
}

const DOS_PAGOS = () => ({
  localId: P.local.id,
  pagos: [
    { proveedor: `Acme pago Bebidas ${SUFIJO}`, importe: 12000, formaPago: "transferencia" },
    { proveedor: "limpieza pago", importe: 3000, formaPago: "efectivo", comprobantes: ["3-302"], detalle: "op 55" },
  ],
});

test("registrar_pago_proveedor: previsualizar no escribe nada — a qué cuentas se imputa (orden de Pendientes), cómo queda el saldo con el proveedor y la caja", async () => {
  await sembrarPagos();
  const ahora = await esperadoDeLaCajaP();
  const antes = await filasDelErp();
  const p = datosDe(await registrarPago(P.eLocal.tokens.access_token, DOS_PAGOS()));
  assert.deepEqual(await filasDelErp(), antes, "la previsualización escribió en el ERP");

  assert.equal(p.previsualizacion, true);
  assert.equal(p.ubicacion, P.local.nombre);
  assert.ok(p.confirmacionId);
  assert.deepEqual([p.paraRegistrar, p.pendientes], [2, 0]);
  const [beb, lim] = p.pagos;
  assert.deepEqual([beb.estado, beb.proveedor.proveedorId, beb.fecha, beb.formaPago], ["listo", P.bebidas.id, hoyArgentinaISO(), "transferencia"]);
  // La vencida primero, después la que vence; la sin vencimiento no se toca.
  assert.deepEqual(beb.imputaciones.map((i) => [i.cuentaId, i.saldo, i.paga, i.saldoQueda, i.quedaPagada]), [
    [P.c1.id, 10000, 10000, 0, true],
    [P.c2.id, 5000, 2000, 3000, false],
  ]);
  assert.deepEqual(beb.saldoConElProveedor, { antes: 18000, despues: 6000 });
  assert.match(beb.dondeImpacta, /transferencia: no toca ninguna caja/);
  assert.deepEqual(lim.imputaciones.map((i) => [i.cuentaId, i.paga, i.saldoQueda]), [[P.c6.id, 3000, 5000]]);
  assert.deepEqual(lim.saldoConElProveedor, { antes: 16000, despues: 13000 });
  assert.match(lim.dondeImpacta, new RegExp(`Caja #${P.turno.id}`));
  assert.deepEqual(p.efectivoDeLasCajas.map((c) => [c.turnoId, c.efectivoEsperadoAhora, c.saleEnEsteRegistro, c.efectivoEsperadoDespues]), [
    [P.turno.id, ahora, 3000, ahora - 3000],
  ]);
  // La deuda de Bebidas con el otro local no entra en el saldo de éste.
  assert.ok(!beb.imputaciones.some((i) => i.cuentaId === P.c7.id));
  P.primera = p;
});

test("registrar_pago_proveedor: confirmar registra por la ruta de la pantalla — mismas filas, misma imputación y el mismo retiro de caja que 'Registrar pago'; reenviar no registra dos veces", async () => {
  const t = P.eLocal.tokens.access_token;
  const otro = DOS_PAGOS();
  otro.pagos[0].importe = 12500;
  const cambiado = await registrarPago(t, { ...otro, confirmacionId: P.primera.confirmacionId });
  assert.equal(cambiado.isError, true);
  assert.match(cambiado.content[0].text, /cambiaron/);
  assert.equal(await db.pagoProveedor.count({ where: { cuentaId: { in: [P.c1.id, P.c2.id, P.c6.id] } } }), 0);

  const p = datosDe(await registrarPago(t, DOS_PAGOS()));
  const r = datosDe(await registrarPago(t, { ...DOS_PAGOS(), confirmacionId: p.confirmacionId }));
  assert.equal(r.aplicado, true);
  assert.equal(r.link, `${ORIGEN}/modulos/finanzas/pagos-proveedores`);
  const [beb, lim] = r.pagos;
  assert.equal(beb.registrado, true);
  assert.deepEqual(beb.imputaciones.map((i) => [i.cuentaId, i.pagado, i.saldoQueda, i.estado]), [
    [P.c1.id, 10000, 0, "Pagada"],
    [P.c2.id, 2000, 3000, "Parcial"],
  ]);
  assert.ok(beb.imputaciones.every((i) => Number.isInteger(i.numero) && i.link === `${ORIGEN}/modulos/finanzas/pagos-proveedores/${i.cuentaId}`));
  assert.equal(beb.saldoConElProveedor, 6000);
  assert.equal(lim.saldoConElProveedor, 13000);
  assert.match(lim.impacto, new RegExp(`Caja #${P.turno.id}`));
  assert.deepEqual([await saldoDe(P.c1), await saldoDe(P.c2), await saldoDe(P.c3), await saldoDe(P.c7)], [0, 3000, 3000, 4000]);
  assert.equal(await esperadoDeLaCajaP(), p.efectivoDeLasCajas[0].efectivoEsperadoDespues);

  // El gemelo: la otra cuenta de Limpieza, pagada en "Registrar pago" con lo mismo.
  const pantalla = await pagarEnLaPantalla(P.c5, { monto: "3000", medio: "EFECTIVO", turnoId: String(P.turno.id), fecha: hoyArgentinaISO(), nota: "op 55" }, `pantalla-${SUFIJO}`);
  assert.equal(pantalla.status, 200, JSON.stringify(pantalla.datos));
  assert.deepEqual(await fotoDeLosPagos(P.c6), await fotoDeLosPagos(P.c5));
  assert.deepEqual((await fotoDeLosPagos(P.c6)).pagos, [
    { pago: [3000, "EFECTIVO", P.local.id, P.uLocal.id, P.turno.id, "op 55"], retiro: [P.turno.id, P.uLocal.id, "RETIRO", 3000, "PROVEEDOR"] },
  ]);
  assert.deepEqual((await fotoDeLosPagos(P.c1)).pagos, [{ pago: [10000, "TRANSFERENCIA", P.local.id, P.uLocal.id, null, null], retiro: null }]);

  const antes = await filasDelErp();
  const otraVez = await registrarPago(t, { ...DOS_PAGOS(), confirmacionId: p.confirmacionId });
  assert.equal(otraVez.isError, true);
  assert.match(otraVez.content[0].text, /ya se usó/);
  assert.deepEqual(await filasDelErp(), antes);
});

test("registrar_pago_proveedor: pago parcial, e imputación a los comprobantes indicados aunque haya otros antes en la lista", async () => {
  const t = P.eLocal.tokens.access_token;
  const args = {
    localId: P.local.id,
    pagos: [
      { proveedor: "lácteos", importe: 500, formaPago: "otro", fecha: "2026-12-01" },
      { proveedor: `Acme pago Bebidas ${SUFIJO}`, importe: 1000, formaPago: "mercado_pago", comprobantes: ["103"] },
    ],
  };
  const p = datosDe(await registrarPago(t, args));
  assert.deepEqual(p.pagos.map((x) => x.imputaciones.map((i) => [i.cuentaId, i.paga, i.saldoQueda])), [[[P.c4.id, 500, 1500]], [[P.c3.id, 1000, 2000]]]);
  const r = datosDe(await registrarPago(t, { ...args, confirmacionId: p.confirmacionId }));
  assert.ok(r.pagos.every((x) => x.registrado));
  // La de la factura 103, no la 102 que la pantalla lista antes.
  assert.deepEqual([await saldoDe(P.c4), await saldoDe(P.c3), await saldoDe(P.c2)], [1500, 2000, 3000]);
  const [pago] = await db.pagoProveedor.findMany({ where: { cuentaId: P.c4.id } });
  assert.deepEqual([pago.medio, pago.fecha.toISOString().slice(0, 10)], ["OTRO", "2026-12-01"]);
});

test("registrar_pago_proveedor: un importe mayor a la deuda se rechaza como en la pantalla, y no se registra nada", async () => {
  const antes = await filasDelErp();
  const p = datosDe(await registrarPago(P.eLocal.tokens.access_token, { localId: P.local.id, pagos: [{ proveedor: "lácteos", importe: 1500.01, formaPago: "transferencia" }] }));
  assert.equal(p.confirmacionId, undefined);
  assert.equal(p.pagos[0].estado, "pendiente");
  assert.ok(p.pagos[0].motivo.startsWith(ERROR_MONTO_MAYOR_AL_SALDO), p.pagos[0].motivo);
  assert.match(p.pagos[0].motivo, /\(1500\).*saldo a favor/);
  assert.deepEqual(await filasDelErp(), antes);
  // La pantalla, con lo mismo sobre esa cuenta: el mismo rechazo, y tampoco escribe.
  const pantalla = await pagarEnLaPantalla(P.c4, { monto: "1500,01", medio: "TRANSFERENCIA", turnoId: "", fecha: hoyArgentinaISO(), nota: "" }, `pantalla-de-mas-${SUFIJO}`);
  assert.equal(pantalla.status, 400);
  assert.equal(pantalla.datos.error, ERROR_MONTO_MAYOR_AL_SALDO);
  assert.deepEqual(await filasDelErp(), antes);
});

test("registrar_pago_proveedor: un local no paga en otro ni en el depósito, y el depósito ve las deudas de los locales pero no las paga — sin escribir nada", async () => {
  const antes = await filasDelErp();
  const pago = (localId) => ({ localId, pagos: [{ proveedor: `Acme pago Bebidas ${SUFIJO}`, importe: 100, formaPago: "transferencia" }] });
  for (const [quien, localId] of [
    [P.eLocal, P.otro.id],
    [P.eLocal, P.dep.id],
    [P.eOtro, P.local.id],
    [P.eDep, P.local.id],
  ]) {
    const r = await registrarPago(quien.tokens.access_token, pago(localId));
    assert.equal(r.isError, true, `pagó en ${localId}`);
    assert.match(r.content[0].text, /No podés elegir un local distinto al asignado/);
  }
  // En su propia ubicación, el depósito no encuentra la deuda de los locales.
  const dep = datosDe(await registrarPago(P.eDep.tokens.access_token, pago(P.dep.id)));
  assert.match(dep.pagos[0].motivo, /No hay un proveedor .* con cuentas en Depósito pago/);
  // Y el otro local paga SU cuenta de Bebidas, no la de éste.
  const otro = datosDe(await registrarPago(P.eOtro.tokens.access_token, pago(P.otro.id)));
  assert.deepEqual(otro.pagos[0].imputaciones.map((i) => i.cuentaId), [P.c7.id]);
  assert.deepEqual(await filasDelErp(), antes);
});

test("registrar_pago_proveedor: un proveedor ambiguo vuelve con candidatos y no se elige ninguno", async () => {
  const antes = await filasDelErp();
  const p = datosDe(await registrarPago(P.eLocal.tokens.access_token, { localId: P.local.id, pagos: [{ proveedor: "acme pago", importe: 100, formaPago: "transferencia" }] }));
  assert.equal(p.confirmacionId, undefined);
  assert.match(p.pagos[0].motivo, /coincide con 2 proveedores/);
  assert.deepEqual(p.pagos[0].candidatos.map((c) => c.proveedorId).sort(), [P.bebidas.id, P.lacteos.id].sort());
  assert.deepEqual(await filasDelErp(), antes);
});

test("registrar_pago_proveedor: si falta un dato o es ambiguo (dos cajas abiertas para efectivo) no se registra y dice cuál; se confirman solo los completos", async () => {
  const t = P.eLocal.tokens.access_token;
  const op2 = await crearOperadorDeCaja(db, { localId: P.local.id, nombre: `Caja pago 2 ${SUFIJO}` });
  const turno2 = await abrirTurnoDePrueba(db, { localId: P.local.id, vendedorId: P.uLocal.id, operadorId: op2.id });
  const args = {
    localId: P.local.id,
    pagos: [
      { proveedor: "lácteos", importe: 100 },
      { proveedor: "lácteos", formaPago: "otro" },
      { proveedor: "lácteos", importe: 100, formaPago: "efectivo" },
      { proveedor: "lácteos", importe: 200, formaPago: "transferencia" },
    ],
  };
  const p = datosDe(await registrarPago(t, args));
  assert.deepEqual(p.pagos.map((x) => x.estado), ["pendiente", "pendiente", "pendiente", "listo"]);
  assert.match(p.pagos[0].motivo, /forma de pago/);
  assert.match(p.pagos[1].motivo, /importe/);
  assert.match(p.pagos[2].motivo, /2 cajas abiertas/);
  assert.deepEqual(p.pagos[2].candidatos.map((c) => c.turnoId).sort(), [P.turno.id, turno2.id].sort());
  const r = datosDe(await registrarPago(t, { ...args, confirmacionId: p.confirmacionId }));
  assert.equal(r.pagos.length, 1);
  assert.equal(r.pendientes, 3);
  assert.equal(await saldoDe(P.c4), 1300);
  assert.equal(await db.pagoProveedor.count({ where: { cuentaId: P.c4.id, medio: "EFECTIVO" } }), 0);
  await db.turno.update({ where: { id: turno2.id }, data: { cierre: new Date() } });
});

test("registrar_pago_proveedor: una confirmación vencida no registra", async () => {
  const t = P.eLocal.tokens.access_token;
  const args = { localId: P.local.id, pagos: [{ proveedor: "lácteos", importe: 50, formaPago: "otro" }] };
  const p = datosDe(await registrarPago(t, args));
  const { hashear } = await import("@/lib/mcp/oauth.js");
  await db.mcpConfirmacion.update({ where: { idHash: hashear(p.confirmacionId) }, data: { venceEn: new Date(Date.now() - 1000) } });
  const antes = await filasDelErp();
  const r = await registrarPago(t, { ...args, confirmacionId: p.confirmacionId });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /venció/);
  assert.deepEqual(await filasDelErp(), antes);
});

test("registrar_pago_proveedor: el pago queda en la Bitácora con origen MCP, en criollo (proveedor, compra y factura, importe, medio y caja)", async () => {
  const { conAuditoriaPropia, getStore } = await import("@/lib/auditoria/contexto.js");
  const { flushAuditoria } = await import("@/lib/auditoria/interceptor.js");
  let g;
  await conAuditoriaPropia(
    async () => {
      g = await pagarEnLaPantalla(P.c5, { monto: "250", medio: "EFECTIVO", turnoId: String(P.turno.id), fecha: null, nota: "op 77" }, `bitacora-${SUFIJO}`);
      await flushAuditoria(db, getStore());
    },
    { origen: "MCP" }
  );
  assert.equal(g.status, 200, JSON.stringify(g.datos));
  const fila = await db.auditoriaBitacora.findFirst({ where: { entidad: "Pago a proveedor", entidadId: String(g.datos.pago.id) }, orderBy: { id: "desc" } });
  assert.ok(fila, "el pago no quedó en la Bitácora");
  assert.deepEqual([fila.origen, fila.usuarioId, fila.accion], ["MCP", P.uLocal.id, "pago_proveedor.registrar"]);
  assert.deepEqual(fila.cambios[0].campos, [
    { label: "Proveedor", antes: null, despues: P.limpieza.nombre },
    { label: "Compra", antes: null, despues: `#${P.c5.pedidoProveedorId} · factura 0003-00000301` },
    { label: "Importe", antes: null, despues: "250" },
    { label: "Medio", antes: null, despues: `efectivo · Caja #${P.turno.id}` },
    { label: "Nota", antes: null, despues: "op 77" },
  ]);
});
}

// ── PROCESAR UNA LISTA DE PRECIOS DE PROVEEDOR (procesar_lista_precios) ────
//
// Un local de esta corrida, dueño de su proveedor y de sus productos: es quien
// puede importarle listas (`proveedorEditableWhere`) y escribir esos costos
// (`puedeEditarCosto`). No se usa el depósito del seed porque el ERP lo busca
// con `getDepositoIdDeGrupo`, que en Grupo Base tiene los de corridas viejas.
//
// Los vínculos y el surtido se siembran con la forma de la base
// (`ProductoCodigoProveedor`, `CodigoProveedorSurtido` con el código
// normalizado); los códigos de barras van con dígitos al azar, para que una
// corrida no choque con la anterior.

const rutasListas = {
  importar: await import("@/app/api/proveedores/listas/importar/route.js"),
  confirmarLectura: await import("@/app/api/proveedores/listas/lectura/confirmar/route.js"),
  seleccion: await import("@/app/api/proveedores/listas/[id]/seleccion/route.js"),
  aplicar: await import("@/app/api/proveedores/listas/[id]/aplicar/route.js"),
  pasarAControlar: await import("@/app/api/proveedores/listas/[id]/pasar-a-controlar/route.js"),
  pasarAActualizar: await import("@/app/api/proveedores/listas/[id]/pasar-a-actualizar/route.js"),
  columnaDePrecio: await import("@/app/api/proveedores/listas/[id]/columna-de-precio/route.js"),
  releerPropuestas: await import("@/app/api/proveedores/listas/[id]/releer-propuestas/route.js"),
  vincular: await import("@/app/api/proveedores/listas/[id]/filas/[filaId]/vincular/route.js"),
  otraFila: await import("@/app/api/proveedores/listas/[id]/filas/[filaId]/otra-fila/route.js"),
  enLaLista: await import("@/app/api/proveedores/listas/[id]/productos/[productoBaseId]/en-la-lista/route.js"),
  lecturaRecordada: await import("@/app/api/proveedores/listas/[id]/productos/[productoBaseId]/lectura-recordada/route.js"),
};
const { normalizarCodigo } = await import("@/lib/proveedores/listas/normalizarCodigo.js");
const { ventaParaModo, MODO_PRECIO_VENTA_DEFAULT } = await import("@/lib/proveedores/listas/aplicacion.js");

// En su propio bloque, como las secciones de arriba.
{
const L = {};
const digitos = (n) => Array.from(randomBytes(n), (b) => b % 10).join("");

async function sembrarListas() {
  const grupoA = await db.grupo.findUniqueOrThrow({ where: { nombre: "Grupo Base" } });
  L.grupoId = grupoA.id;
  L.local = await db.local.create({ data: { nombre: `Local lista ${SUFIJO}`, tipo: "local", activo: true } });
  await db.grupoLocal.create({ data: { grupoId: grupoA.id, localId: L.local.id } });
  // `productos.editar`: el caso de releer propuestas cambia la unidad de una
  // variedad desde la pantalla de editar (más abajo).
  const rol = await db.rol.create({ data: { nombre: `MCP listas ${SUFIJO}`, permisos: ["proveedores.listas", "productos.ver", "productos.editar"] } });
  L.uLocal = await db.usuario.create({
    data: { nombre: "listas-local", email: `listas-local.${SUFIJO}@prueba.invalid`, passwordHash: await bcrypt.hash(CLAVE, 4), rolId: rol.id, localId: L.local.id, activo: true },
  });
  // La variación normal del proveedor: de 0 a 10 %. Sin recargo ni impuestos
  // adicionales, y con la pregunta de impuestos contestada (sin eso el módulo
  // no concilia).
  L.prov = await db.proveedor.create({
    data: {
      nombre: `Distribuidora lista ${SUFIJO}`, creadoEnLocalId: L.local.id,
      listaAumentoEsperadoMinPct: 0, listaAumentoEsperadoMaxPct: 10, listaRecargoPct: 0, listaImpuestoAdicionalPct: 0, listaImpuestosDefinidos: true,
    },
  });
  const producto = async (clave, { codigoBarra = null, vinculo = null, enElLocal = false } = {}) => {
    const p = await db.productoBase.create({
      data: {
        grupoId: grupoA.id, creadoEnLocalId: L.local.id, proveedor_id: L.prov.id, nombre: `${clave} ${SUFIJO}`,
        codigo_barra: codigoBarra, precio_costo: 1000, precio_venta: 1300, margen: 30, unidad_medida: "unidad",
      },
    });
    if (vinculo) {
      await db.productoCodigoProveedor.create({
        data: { grupoId: grupoA.id, productoBaseId: p.id, proveedorId: L.prov.id, codigoInterno: normalizarCodigo(vinculo), activo: true, origenAlta: "VINCULACION_MANUAL" },
      });
    }
    // Una ficha del local que viene arrastrando el maestro: el módulo le pisa
    // el costo y le recalcula la venta.
    if (enElLocal) await db.productoLocal.create({ data: { localId: L.local.id, baseId: p.id, precio_costo: 1000, precio_venta: 1300 } });
    return p;
  };
  L.A = await producto("Aceite girasol lista", { vinculo: "A100", enElLocal: true });
  // Gemela de A: la aplica el módulo, para comparar.
  L.A2 = await producto("Aceite oliva lista", { vinculo: "A101", enElLocal: true });
  // Código interno de Arcor: el papel trae la terminación.
  L.B = await producto("Caramelo ositos lista", { vinculo: "1001999" });
  // Un código con forma de código de barras guardado como vínculo: solo entero.
  L.codigoC = `28${digitos(11)}`;
  L.C = await producto("Cerveza lata lista", { vinculo: L.codigoC });
  // Por el código de barras del producto, exacto.
  L.barraD = `779${digitos(10)}`;
  L.D = await producto("Detergente limón lista", { codigoBarra: L.barraD });
  L.barraOtra = L.barraD.slice(0, -1) + String((Number(L.barraD.at(-1)) + 1) % 10);
  // Un surtido: dos variedades. El renglón lleva el nombre de una de ellas,
  // que es lo que tentaría al motor a atarlo por nombre.
  L.S1 = await producto("Chicle surtido menta lista");
  // Con su ficha del local, como un producto dado de alta ahí: el caso de
  // releer la edita desde la pantalla, que la exige.
  L.S2 = await producto("Chicle surtido frutilla lista", { enElLocal: true });
  await db.codigoProveedorSurtido.create({ data: { grupoId: grupoA.id, proveedorId: L.prov.id, codigoInterno: normalizarCodigo("SKY1"), candidatos: [L.S1.id, L.S2.id] } });
  // El vínculo que deja "Aplicar" cuando una lista vieja aplicó ese código a la
  // menta (`vinculoAPersistirAlAplicar`): es por donde la carga por archivo lo
  // ataba a la variedad antes del 2026-12-05.
  await db.productoCodigoProveedor.create({
    data: { grupoId: grupoA.id, productoBaseId: L.S1.id, proveedorId: L.prov.id, codigoInterno: normalizarCodigo("SKY1"), activo: true, origenAlta: "APLICACION_AUTOMATICA" },
  });
  L.F = await producto("Fideo moño lista", { vinculo: "F100" });
  L.G = await producto("Galleta agua lista", { vinculo: "G100" });
  // Sin vínculo ni código de barras: pendiente hasta que el usuario lo resuelva.
  L.H = await producto("Harina leudante lista");
  L.todos = [L.A, L.A2, L.B, L.C, L.D, L.S1, L.S2, L.F, L.G, L.H];

  L.eLocal = await conectar(L.uLocal, { escritura: true });
  L.cLocal = await entrar(L.uLocal);
}

const procesar = (args) => dosPasos(L.eLocal.tokens.access_token, "procesar_lista_precios", args);

/** Los renglones del papel, en este orden (el renglón es la posición desde 1). */
const RENGLONES = () => [
  { codigoProveedor: "A100", descripcion: "ACEITE GIRASOL 900", precio: 1050 }, // 1: +5 %, para aprobar
  { codigoProveedor: "A101", descripcion: "ACEITE OLIVA 500", precio: 1050 }, // 2: la gemela
  { codigoProveedor: "1999", descripcion: "OSITOS MOGUL", precio: 1020 }, // 3: por terminación
  { codigoProveedor: L.codigoC.slice(-6), descripcion: "LATA X24 RARA", precio: 1000 }, // 4: terminación de un código de barras → pendiente
  { codigoProveedor: "D200", codigoBarra: L.barraD, descripcion: "DETERG LIM 750", precio: 1030 }, // 5: por barras exacto
  { codigoProveedor: "D201", codigoBarra: L.barraOtra, descripcion: "DETERG POMELO 750", precio: 1000 }, // 6: barras con un dígito distinto → pendiente
  { codigoProveedor: "SKY1", descripcion: `Chicle surtido menta lista ${SUFIJO}`, precio: 1040 }, // 7: surtido, dentro de la variación normal: atado a una variedad, "Aplicar" le escribiría el costo
  { codigoProveedor: "F100", descripcion: "FIDEO MOÑO 500", precio: 1300 }, // 8: +30 %, fuera de la variación normal
  { codigoProveedor: "G100", descripcion: "GALLETA AGUA", precio: 1000 }, // 9: igual
  { codigoProveedor: "H500", descripcion: "HARINA 0000 LEUD X1", precio: 1000 }, // 10: pendiente
];
const LISTA = () => ({ localId: L.local.id, proveedor: `distribuidora lista ${SUFIJO}`, fecha: "2026-12-05", renglones: RENGLONES() });

/** Los costos, las ventas y los vínculos del caso, como quedan en la base. */
async function preciosDelCaso() {
  const ids = L.todos.map((p) => p.id);
  const bases = await db.productoBase.findMany({ where: { id: { in: ids } }, orderBy: { id: "asc" }, select: { id: true, precio_costo: true, precio_venta: true } });
  const locales = await db.productoLocal.findMany({ where: { baseId: { in: ids } }, orderBy: { id: "asc" }, select: { id: true, precio_costo: true, precio_venta: true } });
  const vinculos = await db.productoCodigoProveedor.findMany({ where: { proveedorId: L.prov.id }, orderBy: { id: "asc" }, select: { productoBaseId: true, codigoInterno: true, activo: true } });
  const num = (v) => (v === null ? null : Number(v));
  return {
    bases: bases.map((b) => [b.id, num(b.precio_costo), num(b.precio_venta)]),
    locales: locales.map((l) => [l.id, num(l.precio_costo), num(l.precio_venta)]),
    vinculos,
  };
}
const renglon = (r, n) => r.renglones.find((x) => x.renglon === n);

/** Las filas de una importación como las guardó el motor, por código del papel. */
async function filasDeLaImportacion(importacionId) {
  const filas = await db.importacionListaFila.findMany({ where: { importacionId }, orderBy: { filaExcel: "asc" } });
  return Object.fromEntries(
    filas.map((f) => [f.codigoCrudo, [f.estado, f.productoBaseId, f.tipoCoincidencia, f.costoMaestroPropuesto === null ? null : Number(f.costoMaestroPropuesto), f.costoAnterior === null ? null : Number(f.costoAnterior)]])
  );
}

test("procesar_lista_precios: la previsualización no cambia ningún costo ni precio, no llama a ninguna IA, y dice por renglón el producto, el costo de hoy y el de lista, la diferencia con su color y la variación normal", async () => {
  await sembrarListas();
  const antes = await preciosDelCaso();
  const filasAntes = await filasDelErp();
  // Cualquier salida a la red durante la previsualización —una IA, un lector
  // externo— se cuenta y falla.
  const fetchOriginal = globalThis.fetch;
  const salidas = [];
  globalThis.fetch = async (url) => {
    salidas.push(String(url));
    throw new Error(`salida a la red en la previsualización: ${url}`);
  };
  let r;
  try {
    r = datosDe(await procesar(LISTA()));
  } finally {
    globalThis.fetch = fetchOriginal;
  }
  assert.deepEqual(salidas, [], "la previsualización salió a la red");
  assert.equal(r.aplicado, false);
  assert.ok(r.confirmacionId, JSON.stringify(r).slice(0, 800));
  L.importacionId = Number(r.link.split("/").at(-1));

  // Ni un costo ni una venta ni un vínculo.
  assert.deepEqual(await preciosDelCaso(), antes, "la previsualización cambió un costo, una venta o un vínculo");
  // Lo único que crece es el borrador de la lista en el módulo.
  const despues = await filasDelErp();
  const cambiadas = Object.keys(despues).filter((t) => despues[t] !== filasAntes[t]);
  assert.ok(cambiadas.length > 0 && cambiadas.every((t) => t.startsWith("ImportacionLista")), `cambiaron: ${cambiadas.join(", ")}`);

  // Renglón 1: A, para aprobar, +5 %, rojo, dentro de la variación normal.
  const a = renglon(r, 1);
  assert.equal(a.estado, "para_aprobar", JSON.stringify(a));
  assert.equal(a.producto.productoId, L.A.id);
  assert.deepEqual([a.costoActual.unidad, a.costoDeLista.unidad, a.diferenciaPct, a.color], [1000, 1050, 5, "rojo"]);
  assert.deepEqual(a.variacionNormal, { minPct: 0, maxPct: 10, dentro: true, veredicto: a.variacionNormal.veredicto });
  assert.ok(a.ventaQueQuedaria.unidad > 1300, "la venta que quedaría se recalcula por margen");
  // Renglón 3: por la terminación de un código interno.
  assert.equal(renglon(r, 3).producto?.productoId, L.B.id, JSON.stringify(renglon(r, 3)));
  // Renglón 4: la terminación de un código con forma de código de barras no vincula.
  assert.equal(renglon(r, 4).estado, "pendiente", JSON.stringify(renglon(r, 4)));
  assert.ok(!renglon(r, 4).producto);
  // Renglones 5 y 6: el código de barras exacto vincula; con un dígito distinto, no.
  assert.equal(renglon(r, 5).producto?.productoId, L.D.id, JSON.stringify(renglon(r, 5)));
  assert.equal(renglon(r, 6).estado, "pendiente", JSON.stringify(renglon(r, 6)));
  // Renglón 7: el surtido queda como renglón sin vincular, sin atarse a una variedad.
  assert.equal(renglon(r, 7).estado, "surtido", JSON.stringify(renglon(r, 7)));
  assert.ok(!renglon(r, 7).producto);
  const filas = await db.importacionListaFila.findMany({ where: { importacionId: L.importacionId }, select: { productoBaseId: true, sugerenciaProductoBaseId: true } });
  assert.ok(filas.every((f) => ![L.S1.id, L.S2.id].includes(f.productoBaseId)), "una fila quedó atada a una variedad del surtido");
  // Renglón 8: fuera de la variación normal → se revisa en el módulo, no se aprueba.
  const f = renglon(r, 8);
  assert.equal(f.estado, "revisar_en_el_modulo", JSON.stringify(f));
  assert.deepEqual([f.diferenciaPct, f.color, f.variacionNormal.dentro], [30, "rojo", false]);
  // Renglón 9: igual. Renglón 10: pendiente, con candidatos para que elija el usuario.
  assert.deepEqual([renglon(r, 9).estado, renglon(r, 9).color], ["queda_igual", "gris"]);
  assert.equal(renglon(r, 10).estado, "pendiente");
  assert.ok(Array.isArray(renglon(r, 10).candidatos));

  assert.deepEqual(r.variacionNormal, { minPct: 0, maxPct: 10 });
  assert.equal(r.resumen.pendientes, 3);
  assert.equal(r.resumen.surtidos, 1);
  assert.equal(r.resumen.quedanIgual, 1);
  assert.equal(r.resumen.fueraDeLaVariacionNormal, 1);
  assert.equal(r.resumen.bajan, 0);
  assert.equal(r.resumen.suben, r.renglones.filter((x) => x.color === "rojo").length);
  assert.ok(r.resumen.paraAprobar >= 3, JSON.stringify(r.resumen));
});

test("procesar_lista_precios: la carga desde el ERP (subir el archivo en 'Importar lista') concilia igual que la lista del chat, surtido incluido", async () => {
  // El mismo papel en un CSV, con el renglón del surtido.
  const csv = ["Codigo,Codigo de barras,Descripcion,Precio", ...RENGLONES().map((x) => [x.codigoProveedor, x.codigoBarra ?? "", x.descripcion, x.precio].join(","))].join("\n");
  const subir = async () => {
    const form = new FormData();
    form.set("archivo", new File([csv], `lista-${SUFIJO}.csv`, { type: "text/csv" }));
    form.set("proveedorId", String(L.prov.id));
    const res = await rutasListas.importar.POST(new NextRequest(`${ORIGEN}/api/proveedores/listas/importar`, { method: "POST", headers: { cookie: L.cLocal, "x-forwarded-for": ipAlAzar() }, body: form }));
    return { status: res.status, datos: await json(res) };
  };
  // Primera lista del proveedor: el ERP pregunta qué columna es cada cosa, y la persona confirma.
  const primera = await subir();
  assert.equal(primera.status, 409, JSON.stringify(primera.datos).slice(0, 500));
  assert.equal(primera.datos.codigo, "FALTA_CONFIRMAR_COLUMNAS");
  const confirmada = await comoLaCaja(rutasListas.confirmarLectura.POST, "/api/proveedores/listas/lectura/confirmar", L.cLocal, {
    metodo: "POST",
    cuerpo: {
      proveedorId: L.prov.id, titulos: primera.datos.titulos, huella: primera.datos.huella,
      mapeo: { codigo: 0, codigoBarra: 1, descripcion: 2, cantidad: null, descuento: null, precios: [3] },
      columnaPrecioElegida: 3, precioLoEligioUnaPersona: true,
    },
  });
  assert.equal(confirmada.status, 200, JSON.stringify(confirmada.datos));
  const subida = await subir();
  assert.equal(subida.status, 200, JSON.stringify(subida.datos).slice(0, 500));
  L.importacionArchivo = subida.datos.importacionId;
  const delArchivo = await filasDeLaImportacion(L.importacionArchivo);
  const delChat = await filasDeLaImportacion(L.importacionId);
  assert.equal(Object.keys(delArchivo).length, 10);
  assert.deepEqual(delArchivo, delChat);
  // El surtido, en los dos: sin vincular, sin producto ni sugerencia, con motivo SURTIDO.
  for (const importacionId of [L.importacionArchivo, L.importacionId]) {
    const s = await db.importacionListaFila.findFirst({ where: { importacionId, codigoCrudo: "SKY1" } });
    assert.deepEqual([s.estado, s.motivo, s.productoBaseId, s.sugerenciaProductoBaseId, s.seleccionada], ["NO_MACHEADO", "SURTIDO", null, null, false], `importación ${importacionId}`);
  }
});

test("procesar_lista_precios: un pendiente resuelto por el usuario guarda el vínculo en el macheo único; un surtido no se vincula", async () => {
  const args = { ...LISTA(), resoluciones: [{ renglon: 10, productoId: L.H.id }, { renglon: 7, productoId: L.S1.id }] };
  const r = datosDe(await procesar(args));
  assert.equal(Number(r.link.split("/").at(-1)), L.importacionId, "la misma lista se procesó dos veces");
  assert.deepEqual(r.vinculadas.map((v) => [v.renglon, v.productoId]), [[10, L.H.id]]);
  assert.deepEqual(r.resolucionesRechazadas.map((x) => x.renglon), [7]);
  assert.match(r.resolucionesRechazadas[0].motivo, /surtido/);
  assert.equal(renglon(r, 10).producto?.productoId, L.H.id, JSON.stringify(renglon(r, 10)));
  const vinculo = await db.productoCodigoProveedor.findFirst({ where: { proveedorId: L.prov.id, codigoInterno: normalizarCodigo("H500"), activo: true } });
  assert.equal(vinculo?.productoBaseId, L.H.id, "el vínculo no quedó guardado");
  // Fuera del vínculo viejo SKY1 → S1 que se sembró, ninguno nuevo a una variedad.
  const vinculosDelSurtido = await db.productoCodigoProveedor.findMany({ where: { proveedorId: L.prov.id, productoBaseId: { in: [L.S1.id, L.S2.id] } }, select: { productoBaseId: true, codigoInterno: true, origenAlta: true } });
  assert.deepEqual(vinculosDelSurtido, [{ productoBaseId: L.S1.id, codigoInterno: normalizarCodigo("SKY1"), origenAlta: "APLICACION_AUTOMATICA" }], "se vinculó una variedad del surtido");
  // Y no cambió ningún costo.
  assert.deepEqual((await db.productoBase.findUnique({ where: { id: L.H.id } })).precio_costo.toString(), "1000");
});

test("procesar_lista_precios: aplicar escribe solo lo aprobado, por la ruta de 'Aplicar', con la venta recalculada igual que el módulo; reenviar no aplica dos veces", async () => {
  const p = datosDe(await procesar(LISTA()));
  assert.ok(p.confirmacionId);
  const antes = await preciosDelCaso();
  const r = datosDe(await procesar({ ...LISTA(), confirmacionId: p.confirmacionId, aprobados: [L.A.id] }));
  assert.equal(r.aplicado, true, JSON.stringify(r).slice(0, 800));
  assert.deepEqual(r.aplicados.map((x) => [x.producto.productoId, x.aplicado]), [[L.A.id, true]]);
  const a = r.aplicados[0];
  assert.deepEqual([a.costoAntes.unidad, a.costoDespues.unidad, a.ventaAntes.unidad], [1000, 1050, 1300]);
  const esperada = ventaParaModo({ modo: MODO_PRECIO_VENTA_DEFAULT, costo: 1050, margenConfigurado: 30, redondeo100: true }).precioFinal;
  assert.equal(a.ventaDespues.unidad, esperada);
  assert.deepEqual([a.enLaUbicacion.costoDespues.unidad, a.enLaUbicacion.ventaDespues.unidad], [1050, esperada]);

  // Solo cambió A (maestro y ficha del local).
  const despues = await preciosDelCaso();
  const cambiaron = despues.bases.filter((b, i) => JSON.stringify(b) !== JSON.stringify(antes.bases[i])).map((b) => b[0]);
  assert.deepEqual(cambiaron, [L.A.id]);
  assert.equal(despues.locales.filter((l, i) => JSON.stringify(l) !== JSON.stringify(antes.locales[i])).length, 1);

  // Reenviar el mismo id no aplica dos veces.
  const otra = await procesar({ ...LISTA(), confirmacionId: p.confirmacionId, aprobados: [L.A.id] });
  assert.equal(otra.isError, true);
  assert.match(otra.content[0].text, /ya se usó/);
  assert.deepEqual(await preciosDelCaso(), despues);

  // La gemela, aplicada en el módulo como lo hace la pantalla: queda igual que A.
  // Con el contexto de auditoría que pone el MCP (`llamarRuta`, origen MCP) y
  // vaciado a mano: la Bitácora se escribe en el `after()` de Next, que fuera de
  // un pedido no corre. Es el mismo armado de las secciones de arriba.
  const { conAuditoriaPropia, getStore } = await import("@/lib/auditoria/contexto.js");
  const { flushAuditoria } = await import("@/lib/auditoria/interceptor.js");
  const filaA2 = await db.importacionListaFila.findFirst({ where: { importacionId: L.importacionId, productoBaseId: L.A2.id } });
  const sel = await comoLaCaja(rutasListas.seleccion.POST, `/api/proveedores/listas/${L.importacionId}/seleccion`, L.cLocal, { metodo: "POST", cuerpo: { accion: "MARCAR", ids: [filaA2.id] }, params: { id: String(L.importacionId) } });
  assert.equal(sel.status, 200, JSON.stringify(sel.datos));
  let apl;
  await conAuditoriaPropia(
    async () => {
      apl = await comoLaCaja(rutasListas.aplicar.POST, `/api/proveedores/listas/${L.importacionId}/aplicar`, L.cLocal, { metodo: "POST", cuerpo: { modoPrecioVenta: MODO_PRECIO_VENTA_DEFAULT }, params: { id: String(L.importacionId) } });
      await flushAuditoria(db, getStore());
    },
    { origen: "MCP" }
  );
  assert.equal(apl.status, 200, JSON.stringify(apl.datos).slice(0, 500));
  assert.deepEqual(apl.datos.detalle.map((d) => [d.filaId, d.resultado]), [[filaA2.id, "APLICADA"]], "el módulo aplicó algo más que lo tildado");
  const precios = async (p) => {
    const b = await db.productoBase.findUnique({ where: { id: p.id } });
    const l = await db.productoLocal.findFirst({ where: { baseId: p.id, localId: L.local.id } });
    return [Number(b.precio_costo), Number(b.precio_venta), Number(l.precio_costo), Number(l.precio_venta)];
  };
  assert.deepEqual(await precios(L.A), await precios(L.A2));
  assert.deepEqual(await precios(L.A), [1050, esperada, 1050, esperada]);

  // Y el costo aplicado queda en la Bitácora con origen MCP, a nombre del usuario.
  const bitacora = await db.auditoriaBitacora.findFirst({ where: { origen: "MCP", entidadId: String(L.A2.id), usuarioId: L.uLocal.id }, orderBy: { id: "desc" } });
  assert.ok(bitacora, "el costo aplicado no quedó en la Bitácora con origen MCP");
  assert.deepEqual(bitacora.cambios[0].campos.find((c) => c.label === "Precio de costo"), { label: "Precio de costo", antes: "1.000", despues: "1.050" });
});

test("procesar_lista_precios: una confirmación vencida no aplica, y un productoId que no se puede aprobar (fuera de la variación normal) no aplica nada", async () => {
  const p = datosDe(await procesar(LISTA()));
  const { hashear } = await import("@/lib/mcp/oauth.js");
  await db.mcpConfirmacion.update({ where: { idHash: hashear(p.confirmacionId) }, data: { venceEn: new Date(Date.now() - 1000) } });
  const antes = await preciosDelCaso();
  const vencida = await procesar({ ...LISTA(), confirmacionId: p.confirmacionId, aprobados: "todos" });
  assert.equal(vencida.isError, true);
  assert.match(vencida.content[0].text, /venció/);
  assert.deepEqual(await preciosDelCaso(), antes);

  const q = datosDe(await procesar(LISTA()));
  const fuera = await procesar({ ...LISTA(), confirmacionId: q.confirmacionId, aprobados: [L.B.id, L.F.id] });
  assert.equal(fuera.isError, true);
  assert.match(fuera.content[0].text, new RegExp(`${L.F.id}`));
  assert.deepEqual(await preciosDelCaso(), antes, "se aplicó algo con un productoId que no se podía aprobar");
});

test("procesar_lista_precios: el vínculo resuelto se usa en la lista siguiente del proveedor", async () => {
  const r = datosDe(await procesar({ localId: L.local.id, proveedorId: L.prov.id, fecha: "2026-12-12", renglones: [{ codigoProveedor: "H500", descripcion: "HARINA 0000 LEUD X1", precio: 1040 }] }));
  assert.notEqual(Number(r.link.split("/").at(-1)), L.importacionId, "es otra lista");
  assert.equal(r.renglones[0].producto?.productoId, L.H.id, JSON.stringify(r.renglones[0]));
  assert.equal(r.renglones[0].estado, "para_aprobar");
});

test("procesar_lista_precios: aplicar la lista subida por archivo, con lo que el módulo deja tildado, no cambia el costo de ninguna variedad del surtido y aplica los códigos que no son surtido", async () => {
  const costo = async (p) => Number((await db.productoBase.findUnique({ where: { id: p.id } })).precio_costo);
  const variedadesAntes = [await costo(L.S1), await costo(L.S2)];
  const apl = await comoLaCaja(rutasListas.aplicar.POST, `/api/proveedores/listas/${L.importacionArchivo}/aplicar`, L.cLocal, {
    metodo: "POST", cuerpo: { modoPrecioVenta: MODO_PRECIO_VENTA_DEFAULT }, params: { id: String(L.importacionArchivo) },
  });
  assert.equal(apl.status, 200, JSON.stringify(apl.datos).slice(0, 500));
  assert.deepEqual([await costo(L.S1), await costo(L.S2)], variedadesAntes, "el surtido cambió el costo de una variedad");
  const surtido = await db.importacionListaFila.findFirst({ where: { importacionId: L.importacionArchivo, codigoCrudo: "SKY1" } });
  assert.ok(!apl.datos.detalle.some((d) => d.filaId === surtido.id), "Aplicar tocó el renglón del surtido");
  // Lo que no es surtido aplica como siempre: B por terminación y D por código de barras.
  assert.deepEqual([await costo(L.B), await costo(L.D)], [1020, 1030]);
});

// ── VOLVER A CONCILIAR UNA LISTA YA CARGADA, CON UN SURTIDO ────────────────
//
// Las acciones que vuelven a pasar la lista por el motor —pasar a controlar, a
// actualizar, cambiar la columna de precio, releer propuestas— y las que atan a
// mano un renglón. El papel trae dos columnas de precio iguales (para poder
// cambiar de columna sin cambiar ningún número) y la galleta a 1040, para que un
// código que no es surtido tenga algo que aplicar.

const RECONCILIAR = {};
const costoDe = async (p) => Number((await db.productoBase.findUnique({ where: { id: p.id } })).precio_costo);
/** Las filas que no son del surtido, como las guardó el motor. */
const noSurtidas = async (importacionId) => {
  const { SKY1, ...resto } = await filasDeLaImportacion(importacionId);
  return resto;
};
async function elSurtidoSigueSinVincular(importacionId, paso) {
  const s = await db.importacionListaFila.findFirst({ where: { importacionId, codigoCrudo: "SKY1" } });
  assert.deepEqual([s.estado, s.motivo, s.productoBaseId, s.sugerenciaProductoBaseId, s.seleccionada], ["NO_MACHEADO", "SURTIDO", null, null, false], paso);
  const atadas = await db.importacionListaFila.count({ where: { importacionId, OR: [{ productoBaseId: { in: [L.S1.id, L.S2.id] } }, { sugerenciaProductoBaseId: { in: [L.S1.id, L.S2.id] } }] } });
  assert.equal(atadas, 0, `${paso}: una fila quedó atada a una variedad del surtido`);
}
const accion = (ruta, nombre, cuerpo = {}) =>
  comoLaCaja(ruta.POST, `/api/proveedores/listas/${RECONCILIAR.id}/${nombre}`, L.cLocal, { metodo: "POST", cuerpo, params: { id: String(RECONCILIAR.id) } });

test("volver a conciliar: la lista con el surtido se sube con dos columnas de precio, y el surtido queda sin vincular", async () => {
  const renglones = RENGLONES().map((x) => (x.codigoProveedor === "G100" ? { ...x, precio: 1040 } : x));
  const csv = ["Codigo,Codigo de barras,Descripcion,Precio,Precio lista", ...renglones.map((x) => [x.codigoProveedor, x.codigoBarra ?? "", x.descripcion, x.precio, x.precio].join(","))].join("\n");
  const subir = async () => {
    const form = new FormData();
    form.set("archivo", new File([csv], `lista-dos-columnas-${SUFIJO}.csv`, { type: "text/csv" }));
    form.set("proveedorId", String(L.prov.id));
    const res = await rutasListas.importar.POST(new NextRequest(`${ORIGEN}/api/proveedores/listas/importar`, { method: "POST", headers: { cookie: L.cLocal, "x-forwarded-for": ipAlAzar() }, body: form }));
    return { status: res.status, datos: await json(res) };
  };
  const primera = await subir();
  assert.equal(primera.datos.codigo, "FALTA_CONFIRMAR_COLUMNAS", JSON.stringify(primera.datos).slice(0, 500));
  const confirmada = await comoLaCaja(rutasListas.confirmarLectura.POST, "/api/proveedores/listas/lectura/confirmar", L.cLocal, {
    metodo: "POST",
    cuerpo: {
      proveedorId: L.prov.id, titulos: primera.datos.titulos, huella: primera.datos.huella,
      mapeo: { codigo: 0, codigoBarra: 1, descripcion: 2, cantidad: null, descuento: null, precios: [3, 4] },
      columnaPrecioElegida: 3, precioLoEligioUnaPersona: true,
    },
  });
  assert.equal(confirmada.status, 200, JSON.stringify(confirmada.datos));
  const subida = await subir();
  assert.equal(subida.status, 200, JSON.stringify(subida.datos).slice(0, 500));
  RECONCILIAR.id = subida.datos.importacionId;
  RECONCILIAR.base = await noSurtidas(RECONCILIAR.id);
  assert.equal(Object.keys(RECONCILIAR.base).length, 9);
  assert.equal(RECONCILIAR.base.G100[0], "LISTO_PARA_ACTUALIZAR", JSON.stringify(RECONCILIAR.base.G100));
  await elSurtidoSigueSinVincular(RECONCILIAR.id, "al subir");
  RECONCILIAR.variedades = [await costoDe(L.S1), await costoDe(L.S2)];
});

test("volver a conciliar: pasar a controlar y volver a actualizar no atan el surtido; lo demás queda vinculado igual y vuelve idéntico", async () => {
  const control = await accion(rutasListas.pasarAControlar, "pasar-a-controlar");
  assert.equal(control.status, 200, JSON.stringify(control.datos).slice(0, 500));
  await elSurtidoSigueSinVincular(RECONCILIAR.id, "pasar a controlar");
  // Controlando cambia el veredicto, no a qué producto está atada cada fila.
  const vinculadas = (filas) => Object.fromEntries(Object.entries(filas).map(([k, v]) => [k, [v[1], v[2]]]));
  assert.deepEqual(vinculadas(await noSurtidas(RECONCILIAR.id)), vinculadas(RECONCILIAR.base));

  const actualizar = await accion(rutasListas.pasarAActualizar, "pasar-a-actualizar", { minPct: 0, maxPct: 10 });
  assert.equal(actualizar.status, 200, JSON.stringify(actualizar.datos).slice(0, 500));
  await elSurtidoSigueSinVincular(RECONCILIAR.id, "pasar a actualizar");
  assert.deepEqual(await noSurtidas(RECONCILIAR.id), RECONCILIAR.base);
});

test("volver a conciliar: cambiar la columna de precio y releer propuestas no atan el surtido; lo demás queda idéntico", async () => {
  const columna = await accion(rutasListas.columnaDePrecio, "columna-de-precio", { columna: 4 });
  assert.equal(columna.status, 200, JSON.stringify(columna.datos).slice(0, 500));
  await elSurtidoSigueSinVincular(RECONCILIAR.id, "cambiar la columna de precio");
  assert.deepEqual(await noSurtidas(RECONCILIAR.id), RECONCILIAR.base);

  const releer = await accion(rutasListas.releerPropuestas, "releer-propuestas");
  assert.equal(releer.status, 200, JSON.stringify(releer.datos).slice(0, 500));
  await elSurtidoSigueSinVincular(RECONCILIAR.id, "releer propuestas");
  assert.deepEqual(await noSurtidas(RECONCILIAR.id), RECONCILIAR.base);
});

test("volver a conciliar: atar a mano el renglón del surtido a una variedad se rechaza por las tres puertas, con el motivo del surtido, y no guarda ningún código", async () => {
  const sky = await db.importacionListaFila.findFirst({ where: { importacionId: RECONCILIAR.id, codigoCrudo: "SKY1" } });
  const aceite = await db.importacionListaFila.findFirst({ where: { importacionId: RECONCILIAR.id, codigoCrudo: "A100" } });
  const vinculosAntes = await db.productoCodigoProveedor.findMany({ where: { proveedorId: L.prov.id }, orderBy: { id: "asc" } });
  const MOTIVO = "Es un surtido del proveedor: no se ata a ninguna variedad ni cambia el costo de ninguna.";
  const intentos = {
    vincular: await comoLaCaja(rutasListas.vincular.POST, `/api/proveedores/listas/${RECONCILIAR.id}/filas/${sky.id}/vincular`, L.cLocal, {
      metodo: "POST", cuerpo: { productoBaseId: L.S1.id }, params: { id: String(RECONCILIAR.id), filaId: String(sky.id) },
    }),
    "otra-fila": await comoLaCaja(rutasListas.otraFila.POST, `/api/proveedores/listas/${RECONCILIAR.id}/filas/${aceite.id}/otra-fila`, L.cLocal, {
      metodo: "POST", cuerpo: { filaElegidaId: sky.id }, params: { id: String(RECONCILIAR.id), filaId: String(aceite.id) },
    }),
    "en-la-lista": await comoLaCaja(rutasListas.enLaLista.POST, `/api/proveedores/listas/${RECONCILIAR.id}/productos/${L.S2.id}/en-la-lista`, L.cLocal, {
      metodo: "POST", cuerpo: { filaElegidaId: sky.id }, params: { id: String(RECONCILIAR.id), productoBaseId: String(L.S2.id) },
    }),
  };
  // Las tres juntas: si una puerta se abre, el diff dice cuál.
  assert.deepEqual(
    Object.fromEntries(Object.entries(intentos).map(([puerta, r]) => [puerta, [r.status, r.datos.codigo, r.datos.error]])),
    Object.fromEntries(Object.keys(intentos).map((puerta) => [puerta, [409, "SURTIDO", MOTIVO]]))
  );
  assert.deepEqual(await db.productoCodigoProveedor.findMany({ where: { proveedorId: L.prov.id }, orderBy: { id: "asc" } }), vinculosAntes, "un rechazo guardó o desactivó un código");
  await elSurtidoSigueSinVincular(RECONCILIAR.id, "vínculo a mano");
  assert.deepEqual(await noSurtidas(RECONCILIAR.id), RECONCILIAR.base);
});

test("volver a conciliar: aplicar la lista no cambia el costo de ninguna variedad del surtido, y lo que no es surtido aplica como antes", async () => {
  const apl = await accion(rutasListas.aplicar, "aplicar", { modoPrecioVenta: MODO_PRECIO_VENTA_DEFAULT });
  assert.equal(apl.status, 200, JSON.stringify(apl.datos).slice(0, 500));
  assert.deepEqual([await costoDe(L.S1), await costoDe(L.S2)], RECONCILIAR.variedades, "el surtido cambió el costo de una variedad");
  const sky = await db.importacionListaFila.findFirst({ where: { importacionId: RECONCILIAR.id, codigoCrudo: "SKY1" } });
  assert.ok(!apl.datos.detalle.some((d) => d.filaId === sky.id), "Aplicar tocó el renglón del surtido");
  assert.equal(await costoDe(L.G), 1040, "la galleta, que no es surtido, no se aplicó");
});

// ── RELEER PROPUESTAS, SOBRE UN RENGLÓN QUE YA ESTABA ATADO ─────────────────
//
// Releer solo vuelve a conciliar las filas tildadas cuya propuesta quedó vieja
// (PROPUESTA_DIFERENTE). Un surtido conocido nunca queda tildado, así que el
// caso real es otro: la lista se subió cuando el código todavía no era surtido
// —quedó atado a una variedad por el vínculo que dejó un "Aplicar" viejo— y
// después pasó a serlo (lo anota la recepción al dividir un renglón; acá se
// siembra ese dato del caso, como el surtido de arriba). La propuesta queda
// vieja con dos acciones de la pantalla: los kilos de la pieza recordados y la
// variedad pasada a kilo (1040 / 0,96 = 1083,33, dentro de la variación normal).

test("releer propuestas: un renglón atado a una variedad antes de que su código fuera surtido se desata al releer, y la variedad no cambia de costo al aplicar", async () => {
  await db.productoCodigoProveedor.create({
    data: { grupoId: L.grupoId, productoBaseId: L.S2.id, proveedorId: L.prov.id, codigoInterno: normalizarCodigo("SKY2"), activo: true, origenAlta: "APLICACION_AUTOMATICA" },
  });
  const csv = ["Codigo,Codigo de barras,Descripcion,Precio,Precio lista", `SKY2,,CHICLE SURTIDO X12 ${SUFIJO},1040,1040`, "G100,,GALLETA AGUA,1040,1040"].join("\n");
  const form = new FormData();
  form.set("archivo", new File([csv], `lista-sky2-${SUFIJO}.csv`, { type: "text/csv" }));
  form.set("proveedorId", String(L.prov.id));
  const res = await rutasListas.importar.POST(new NextRequest(`${ORIGEN}/api/proveedores/listas/importar`, { method: "POST", headers: { cookie: L.cLocal, "x-forwarded-for": ipAlAzar() }, body: form }));
  const subida = await json(res);
  assert.equal(res.status, 200, JSON.stringify(subida).slice(0, 500));
  const id = subida.importacionId;
  const sky2 = () => db.importacionListaFila.findFirst({ where: { importacionId: id, codigoCrudo: "SKY2" } });
  const atada = await sky2();
  assert.deepEqual([atada.productoBaseId, atada.estado, atada.seleccionada], [L.S2.id, "LISTO_PARA_ACTUALIZAR", true], "el caso no se armó: el renglón no quedó atado a la variedad");

  await db.codigoProveedorSurtido.create({ data: { grupoId: L.grupoId, proveedorId: L.prov.id, codigoInterno: normalizarCodigo("SKY2"), candidatos: [L.S1.id, L.S2.id] } });
  const kilos = await comoLaCaja(rutasListas.lecturaRecordada.POST, `/api/proveedores/listas/${id}/productos/${L.S2.id}/lectura-recordada`, L.cLocal, {
    metodo: "POST", cuerpo: { kilos: 0.96 }, params: { id: String(id), productoBaseId: String(L.S2.id) },
  });
  assert.equal(kilos.status, 200, JSON.stringify(kilos.datos));
  await comoLaPantalla(L.cLocal, L.local.id, L.S2.id, (f) => ({ ...f, unidad_medida: "kg", factor_pack: "" }));
  const costoVariedad = await costoDe(L.S2);
  assert.equal(costoVariedad, 1000, "editar la unidad cambió el costo");

  const releer = await comoLaCaja(rutasListas.releerPropuestas.POST, `/api/proveedores/listas/${id}/releer-propuestas`, L.cLocal, { metodo: "POST", params: { id: String(id) } });
  assert.equal(releer.status, 200, JSON.stringify(releer.datos));
  assert.equal(releer.datos.releidas, 1, `releer no tomó el renglón: ${JSON.stringify(releer.datos)}`);
  const desatada = await sky2();
  assert.deepEqual([desatada.estado, desatada.motivo, desatada.productoBaseId, desatada.sugerenciaProductoBaseId, desatada.seleccionada], ["NO_MACHEADO", "SURTIDO", null, null, false]);

  const apl = await comoLaCaja(rutasListas.aplicar.POST, `/api/proveedores/listas/${id}/aplicar`, L.cLocal, { metodo: "POST", cuerpo: { modoPrecioVenta: MODO_PRECIO_VENTA_DEFAULT }, params: { id: String(id) } });
  assert.ok(!(apl.datos.detalle ?? []).some((d) => d.filaId === desatada.id), `Aplicar tocó el renglón del surtido: ${JSON.stringify(apl.datos).slice(0, 300)}`);
  assert.deepEqual([await costoDe(L.S1), await costoDe(L.S2)], [RECONCILIAR.variedades[0], costoVariedad], "el surtido cambió el costo de una variedad");
});
}

// ── CONSULTAR CAJAS, CIERRES Y MOVIMIENTOS (consultar_caja) ───────────────
//
// Un local con dos cajas de esta corrida, un depósito con la suya y otro local.
// Todo lo que pasa en las cajas es una acción de la app, por su ruta: vender
// (/pos-ventas/crear), anular una venta, un ingreso y un retiro de caja, un
// gasto y un pago a proveedor en efectivo desde Finanzas, y el cierre con su
// conteo. El gasto corre como lo corre el chat (la ruta de la pantalla con
// origen MCP, que es lo que hace `llamarRuta`) y el pago como la pantalla; la
// Bitácora se vuelca a mano porque acá no hay `after()` de Next, igual que en
// las secciones de gastos y pagos.
//
// Caja 1 (abierta, cambio 1.000): efectivo 500, Mercado Pago 300, efectivo 400
// anulada, ingreso 200, retiro 100, gasto 300, pago a proveedor 250 → esperado
// 1.050. Caja 2 (cambio 500): efectivo 700 → esperado 1.200; cierra dejando 500
// de cambio y entregando 600 → contado 1.100, falta 100. Depósito (cambio 0):
// efectivo 250 y una interna en efectivo de 600 → esperado 250.

const rutasCaja = {
  crear: await import("@/app/api/pos-ventas/crear/route.js"),
  anular: await import("@/app/api/pos-ventas/venta/[id]/anular/route.js"),
  mover: await import("@/app/api/pos-ventas/caja-movimientos/crear/route.js"),
  cierreIniciar: await import("@/app/api/pos-ventas/cierres/iniciar/route.js"),
  cierreConfirmar: await import("@/app/api/pos-ventas/cierres/[token]/confirmar/route.js"),
  detalle: await import("@/app/api/turnos-y-cierres/cajas/[id]/route.js"),
  lista: await import("@/app/api/turnos-y-cierres/route.js"),
};
const { DENOMINACIONES } = await import("@/lib/caja/conteoBilletes.js");
const { TIPO_MOVIMIENTO_CAJA: TMC } = await import("@/lib/turnosYCierres/lecturaTurnosYCierres.js");

{
const K = {};

/** Un desglose de billetes que suma exactamente `monto` (múltiplo de 100), como en tesoreriaLectura.mjs. */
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

const conOperador = (cookie, op, localId) => `${cookie}; ${OperadorCookie.nombre}=${firmarTokenOperador({ operadorId: op.id, nombre: op.nombre, localId })}`;

/** Una venta del POS: el producto de $50 la unidad, las unidades que dan el total. */
async function venderK({ cookie, op, localId, turno, producto, formaPago, total, clienteId = null }) {
  const r = await comoLaCaja(rutasCaja.crear.POST, "/api/pos-ventas/crear", conOperador(cookie, op, localId), {
    metodo: "POST",
    cuerpo: {
      clientTxnId: `caja-${SUFIJO}-${randomBytes(4).toString("hex")}`, localId, clienteId, turnoId: turno.id, formaPago,
      esFiado: false, descuento: 0, descuentoPorPuntos: 0, puntosCanje: 0,
      items: itemsCrearPayload([{ productoBaseId: producto.baseId, nombre: producto.nombre, precio: 50, cantidad: total / 50, precioCosto: 30 }]),
    },
  });
  assert.equal(r.status, 200, `venta ${formaPago} ${total}: ${JSON.stringify(r.datos)}`);
  return db.venta.findFirst({ where: { turnoId: turno.id }, orderBy: { id: "desc" } });
}

async function sembrarCaja() {
  const grupoA = await db.grupo.findUniqueOrThrow({ where: { nombre: "Grupo Base" } });
  const local = async (nombre, extra = {}) => db.local.create({ data: { nombre: `${nombre} ${SUFIJO}`, tipo: "local", activo: true, ...extra } });
  K.local = await local("Local caja");
  K.otro = await local("Local caja otro");
  K.destino = await local("Local caja destino");
  K.dep = await local("Depósito caja", { tipo: "deposito", es_deposito: true });
  await db.grupoLocal.createMany({ data: [K.local, K.otro, K.destino].map((l) => ({ grupoId: grupoA.id, localId: l.id })) });
  await db.grupoDeposito.create({ data: { grupoId: grupoA.id, localId: K.dep.id } });

  // Quien ve el local entero (`turnos.ver_todos`) y opera la caja; los permisos
  // de las acciones de Finanzas y de anular, para armar el caso por sus rutas.
  const rol = await db.rol.create({
    data: {
      nombre: `MCP consultar caja ${SUFIJO}`,
      permisos: ["pos.usar", "posventas.turnos.ver", "turnos.ver_todos", "ventas.corregir_completa", "finanzas.ver", "finanzas.gastos.registrar", "finanzas.pagos_proveedores.registrar", "transferencias.crear", "transferencias.ver"],
    },
  });
  const hash = await bcrypt.hash(CLAVE, 4);
  const usuario = (nombre, localId) =>
    db.usuario.create({ data: { nombre, email: `${nombre}.${SUFIJO}@prueba.invalid`, passwordHash: hash, rolId: rol.id, localId, activo: true } });
  K.uLocal = await usuario("caja-local", K.local.id);
  K.uOtro = await usuario("caja-otro", K.otro.id);
  K.uDep = await usuario("caja-deposito", K.dep.id);

  K.prod = await crearProductoVendible(db, { grupoId: grupoA.id, localId: K.local.id, nombre: `Galleta caja ${SUFIJO}`, precioVenta: 50, precioCosto: 30, stock: 1000 });
  K.prod.nombre = `Galleta caja ${SUFIJO}`;
  K.prodDep = await crearProductoVendible(db, { grupoId: grupoA.id, localId: K.dep.id, nombre: `Harina caja ${SUFIJO}`, precioVenta: 50, precioCosto: 30, stock: 1000 });
  K.prodDep.nombre = `Harina caja ${SUFIJO}`;
  K.interno = await db.cliente.create({ data: { grupoId: grupoA.id, localId: K.dep.id, nombre: `Cliente interno caja ${SUFIJO}`, activo: true, localVinculadoId: K.destino.id } });

  K.op1 = await crearOperadorDeCaja(db, { localId: K.local.id, nombre: `Caja uno ${SUFIJO}` });
  K.op2 = await crearOperadorDeCaja(db, { localId: K.local.id, nombre: `Caja dos ${SUFIJO}` });
  K.opDep = await crearOperadorDeCaja(db, { localId: K.dep.id, nombre: `Caja depósito ${SUFIJO}` });
  K.caja1 = await abrirTurnoDePrueba(db, { localId: K.local.id, vendedorId: K.uLocal.id, operadorId: K.op1.id, montoInicial: 1000 });
  K.caja2 = await abrirTurnoDePrueba(db, { localId: K.local.id, vendedorId: K.uLocal.id, operadorId: K.op2.id, montoInicial: 500 });
  K.cajaDep = await abrirTurnoDePrueba(db, { localId: K.dep.id, vendedorId: K.uDep.id, operadorId: K.opDep.id, montoInicial: 0 });

  K.cLocal = await entrar(K.uLocal);
  K.cDep = await entrar(K.uDep);
  K.tLocal = (await conectar(K.uLocal)).tokens.access_token;
  K.tOtro = (await conectar(K.uOtro)).tokens.access_token;
  K.tDep = (await conectar(K.uDep)).tokens.access_token;

  // ── Caja 1 ──
  const enCaja1 = { cookie: K.cLocal, op: K.op1, localId: K.local.id, turno: K.caja1, producto: K.prod };
  await venderK({ ...enCaja1, formaPago: "EFECTIVO", total: 500 });
  await venderK({ ...enCaja1, formaPago: "MERCADOPAGO", total: 300 });
  K.anulada = await venderK({ ...enCaja1, formaPago: "EFECTIVO", total: 400 });
  K.esperadoConLaAnulada = (await calcularEsperadoDeTurno(K.caja1, db)).efectivoEsperado;
  const anul = await comoLaCaja(rutasCaja.anular.POST, `/api/pos-ventas/venta/${K.anulada.id}/anular`, conOperador(K.cLocal, K.op1, K.local.id), {
    metodo: "POST", cuerpo: { motivo: "El cliente devolvió todo en el momento", version: K.anulada.version }, params: { id: String(K.anulada.id) },
  });
  assert.equal(anul.status, 200, `anular: ${JSON.stringify(anul.datos)}`);
  for (const [tipo, monto] of [["INGRESO", 200], ["RETIRO", 100]]) {
    const r = await comoLaCaja(rutasCaja.mover.POST, "/api/pos-ventas/caja-movimientos/crear", conOperador(K.cLocal, K.op1, K.local.id), {
      metodo: "POST", cuerpo: { turnoId: K.caja1.id, tipo, monto, motivo: `${tipo === "INGRESO" ? "Cambio del dueño" : "Para el flete"}` },
    });
    assert.equal(r.status, 200, `${tipo}: ${JSON.stringify(r.datos)}`);
  }
  const { conAuditoriaPropia, getStore } = await import("@/lib/auditoria/contexto.js");
  const { flushAuditoria } = await import("@/lib/auditoria/interceptor.js");
  const categoria = await db.categoriaGasto.findFirstOrThrow({ where: { nombre: "Insumos y limpieza" } });
  let gasto;
  await conAuditoriaPropia(
    async () => {
      gasto = await comoLaCaja(rutasGastos.lista.POST, "/api/finanzas/gastos", K.cLocal, {
        metodo: "POST",
        cuerpo: cuerpoDeLaPantalla({
          categoriaId: String(categoria.id), concepto: "Lavandina caja", total: 300, fecha: hoyArgentinaISO(), beneficiario: "", comprobante: "", vencimiento: "",
          pago: PAGO_AL_CREAR.AHORA, monto: 300, medio: "EFECTIVO", turnoId: String(K.caja1.id), fechaPago: hoyArgentinaISO(),
        }, `caja-gasto-${SUFIJO}`),
      });
      await flushAuditoria(db, getStore());
    },
    { origen: "MCP" }
  );
  assert.equal(gasto.status, 200, `gasto: ${JSON.stringify(gasto.datos)}`);
  K.gastoId = gasto.datos.gasto.id;
  K.proveedor = await db.proveedor.create({ data: { nombre: `Proveedor caja ${SUFIJO}` } });
  const pedidoCompra = await db.pedidoProveedor.create({ data: { grupoId: grupoA.id, depositoId: K.dep.id, proveedorId: K.proveedor.id, estado: "RECIBIDO", nroFactura: "0009-00000001" } });
  const { cuenta } = await db.$transaction((tx) =>
    crearCuentaPorPagarDesdeCompra(tx, { pedidoProveedorId: pedidoCompra.id, localGastoId: K.local.id, total: 5000, vencimientoProveedor: null, usuarioId: K.uLocal.id })
  );
  let pago;
  await conAuditoriaPropia(
    async () => {
      pago = await comoLaCaja(rutasPagos.pagar.POST, `/api/finanzas/pagos-proveedores/${cuenta.id}/pagos`, K.cLocal, {
        metodo: "POST", cuerpo: cuerpoDelPagoProveedor({ monto: "250", medio: "EFECTIVO", turnoId: String(K.caja1.id), fecha: null, nota: "" }, `caja-pago-${SUFIJO}`), params: { cuentaId: String(cuenta.id) },
      });
      await flushAuditoria(db, getStore());
    },
    {}
  );
  assert.equal(pago.status, 200, `pago: ${JSON.stringify(pago.datos)}`);

  // ── Caja 2: vende y cierra con faltante ──
  await venderK({ cookie: K.cLocal, op: K.op2, localId: K.local.id, turno: K.caja2, producto: K.prod, formaPago: "EFECTIVO", total: 700 });
  const quien2 = conOperador(K.cLocal, K.op2, K.local.id);
  const ini = await comoLaCaja(rutasCaja.cierreIniciar.POST, "/api/pos-ventas/cierres/iniciar", quien2, { metodo: "POST", cuerpo: { turnoId: K.caja2.id, desgloseCambio: desgloseDe(500) } });
  assert.equal(ini.status, 200, `iniciar cierre: ${JSON.stringify(ini.datos)}`);
  const token = ini.datos.cierre.token;
  const fin = await comoLaCaja(rutasCaja.cierreConfirmar.POST, `/api/pos-ventas/cierres/${token}/confirmar`, quien2, { metodo: "POST", cuerpo: { desgloseRetiroContado: desgloseDe(600) }, params: { token } });
  assert.equal(fin.status, 200, `confirmar cierre: ${JSON.stringify(fin.datos)}`);

  // ── Depósito: una venta común y una interna, las dos en efectivo ──
  const enDep = { cookie: K.cDep, op: K.opDep, localId: K.dep.id, turno: K.cajaDep, producto: K.prodDep };
  await venderK({ ...enDep, formaPago: "EFECTIVO", total: 250 });
  K.interna = await venderK({ ...enDep, formaPago: "EFECTIVO", total: 600, clienteId: K.interno.id });
  assert.ok(await db.transferencia.findFirst({ where: { ventaId: K.interna.id } }), "el caso no se armó: la venta al cliente interno no generó su transferencia");
}

const consultarCaja = (t, args) => herramienta(t, "consultar_caja", args);
const cajaEn = (d, turnoId) => d.cajas.find((c) => c.turnoId === turnoId);
const deTipo = (d, tipo) => d.movimientos.filter((m) => m.tipo === tipo);

test("consultar_caja: la lista de hoy trae la caja abierta y la cerrada, con el esperado del arqueo y el del cierre, el contado y la diferencia", async () => {
  await sembrarCaja();
  const d = datosDe(await consultarCaja(K.tLocal, { localId: K.local.id }));
  assert.deepEqual(d.cajas.map((c) => c.turnoId).sort(), [K.caja1.id, K.caja2.id].sort());
  assert.equal(d.link, `${ORIGEN}/modulos/turnos-y-cierres`);

  const c1 = cajaEn(d, K.caja1.id);
  assert.equal(c1.estado, "abierta");
  assert.equal(c1.cierre, null);
  assert.deepEqual([c1.caja, c1.operadorId, c1.apertura.quien], [K.op1.nombre, K.op1.id, K.op1.nombre]);
  // El esperado es el del arqueo, calculado ahora por su función: la anulada ya no cuenta.
  const arqueo = await calcularEsperadoDeTurno(K.caja1, db);
  assert.deepEqual(c1.efectivo, { inicial: 1000, esperado: arqueo.efectivoEsperado, contado: null, diferencia: null });
  assert.equal(c1.efectivo.esperado, 1050);
  // Antes de anular: cambio 1.000 + efectivo 500 + la de 400 = 1.900.
  assert.equal(K.esperadoConLaAnulada, 1900, "el caso no se armó: antes de anular, la venta de 400 contaba");
  assert.deepEqual(c1.formasDePago.map((m) => [m.medio, m.importe]), [["Efectivo", 500], ["Mercado Pago", 300]]);
  assert.equal(c1.link, `${ORIGEN}/modulos/turnos-y-cierres/cajas/${K.caja1.id}`);

  const c2 = cajaEn(d, K.caja2.id);
  const turno2 = await db.turno.findUnique({ where: { id: K.caja2.id } });
  assert.equal(c2.estado, "cerrada");
  assert.ok(c2.cierre?.instante, "la cerrada no trae cuándo cerró");
  assert.deepEqual(c2.efectivo, { inicial: 500, esperado: Number(turno2.montoEsperadoEfectivo), contado: Number(turno2.montoRealEfectivo), diferencia: Number(turno2.diferenciaEfectivo) });
  assert.deepEqual(c2.efectivo, { inicial: 500, esperado: 1200, contado: 1100, diferencia: -100 });
  assert.equal(c2.cierre.cuentaQueConfirmo, turno2.cerradoPorId ? K.uLocal.nombre : null);

  // Lo mismo que la pantalla: el detalle de Turnos y cierres dice el mismo esperado.
  const pantalla = await directo((req) => rutasCaja.detalle.GET(req, { params: Promise.resolve({ id: String(K.caja1.id) }) }), `/api/turnos-y-cierres/cajas/${K.caja1.id}`, K.cLocal, K.local.id);
  assert.equal(pantalla.status, 200, JSON.stringify(pantalla.datos));
  assert.equal(pantalla.datos.caja.efectivo.teniaQueHaber, c1.efectivo.esperado);
});

test("consultar_caja: con turnoId, los movimientos con su signo suman el esperado; gasto, pago a proveedor y retiro restan; la anulada no cuenta", async () => {
  const d = datosDe(await consultarCaja(K.tLocal, { localId: K.local.id, turnoId: K.caja1.id }));
  assert.equal(d.cuadra, true);
  assert.equal(d.esperado.efectivoEsperado, 1050);
  assert.equal(d.caja.efectivo.esperado, 1050);
  assert.equal(d.link, `${ORIGEN}/modulos/turnos-y-cierres/cajas/${K.caja1.id}`);
  const fila = (m) => [m.tipo, m.importe, m.signo];
  assert.deepEqual(fila(deTipo(d, TMC.CAMBIO_INICIAL)[0]), [TMC.CAMBIO_INICIAL, 1000, 1]);
  assert.deepEqual(deTipo(d, TMC.VENTAS).map((m) => [m.medio, m.cantidad, m.importe, m.signo]), [["EFECTIVO", 1, 500, 1], ["MERCADOPAGO", 1, 300, 0]]);
  assert.deepEqual(deTipo(d, TMC.INGRESO).map(fila), [[TMC.INGRESO, 200, 1]]);
  assert.deepEqual(deTipo(d, TMC.RETIRO).map(fila), [[TMC.RETIRO, 100, -1]]);
  assert.deepEqual(deTipo(d, TMC.GASTO).map(fila), [[TMC.GASTO, 300, -1]]);
  assert.deepEqual(deTipo(d, TMC.PAGO_PROVEEDOR).map(fila), [[TMC.PAGO_PROVEEDOR, 250, -1]]);
  assert.deepEqual(deTipo(d, TMC.VENTA_ANULADA).map((m) => [m.id, m.importe, m.signo, m.autor]), [[K.anulada.id, 400, 0, K.uLocal.nombre]]);
  // Hora, autor y concepto en cada movimiento de la caja; el origen, donde la Bitácora lo anotó.
  for (const m of [...deTipo(d, TMC.INGRESO), ...deTipo(d, TMC.RETIRO), ...deTipo(d, TMC.GASTO), ...deTipo(d, TMC.PAGO_PROVEEDOR)]) {
    assert.ok(m.instante && m.concepto, JSON.stringify(m));
    assert.equal(m.autor, K.uLocal.nombre, JSON.stringify(m));
  }
  assert.equal(deTipo(d, TMC.GASTO)[0].concepto, "Gasto · Lavandina caja");
  assert.equal(deTipo(d, TMC.GASTO)[0].origen, "chat");
  assert.equal(deTipo(d, TMC.PAGO_PROVEEDOR)[0].concepto, `Pago a proveedor · ${K.proveedor.nombre}`);
  assert.equal(deTipo(d, TMC.PAGO_PROVEEDOR)[0].origen, "pantalla");
  // El ingreso y el retiro manuales los hizo la ruta del POS: desde el
  // 2026-12-07 el movimiento guarda su origen (`CajaMovimiento.origen`).
  assert.equal(deTipo(d, TMC.RETIRO)[0].origen, "POS");
  assert.equal(deTipo(d, TMC.INGRESO)[0].origen, "POS");
  // La venta anulada desde el POS: el origen que guardó su corrección.
  assert.equal(deTipo(d, TMC.VENTA_ANULADA)[0].origen, "POS");

  // La cerrada: la entrega del cierre aparece, sin entrar al esperado; el esperado es el que guardó el cierre.
  const d2 = datosDe(await consultarCaja(K.tLocal, { localId: K.local.id, turnoId: K.caja2.id }));
  assert.equal(d2.cuadra, true);
  assert.equal(d2.esperado.efectivoEsperado, Number((await db.turno.findUnique({ where: { id: K.caja2.id } })).montoEsperadoEfectivo));
  assert.deepEqual(deTipo(d2, TMC.ENTREGA_AL_CERRAR).map((m) => [m.importe, m.signo]), [[600, 0]]);
});

test("consultar_caja: en el depósito, la venta interna con transferencia aparece y no entra al esperado", async () => {
  const d = datosDe(await consultarCaja(K.tDep, { localId: K.dep.id, turnoId: K.cajaDep.id }));
  assert.equal(d.esperado.efectivoEsperado, 250);
  assert.equal(d.esperado.efectivoEsperado, (await calcularEsperadoDeTurno(K.cajaDep, db)).efectivoEsperado);
  assert.equal(d.cuadra, true);
  assert.deepEqual(deTipo(d, TMC.VENTA_INTERNA).map((m) => [m.id, m.importe, m.signo, m.autor]), [[K.interna.id, 600, 0, K.opDep.nombre]]);
  assert.deepEqual(deTipo(d, TMC.VENTAS).map((m) => [m.medio, m.cantidad, m.importe]), [["EFECTIVO", 1, 250]]);
});

test("consultar_caja: los filtros — fechas, turno, operador, turno operativo y tipo de movimiento", async () => {
  const hoy = hoyArgentinaISO();
  const conFechas = datosDe(await consultarCaja(K.tLocal, { localId: K.local.id, desde: hoy, hasta: hoy }));
  assert.equal(conFechas.total, 2);
  const ayer = new Date(Date.now() - 86400000).toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
  assert.equal(datosDe(await consultarCaja(K.tLocal, { localId: K.local.id, desde: ayer, hasta: ayer })).total, 0);
  assert.deepEqual(datosDe(await consultarCaja(K.tLocal, { localId: K.local.id, operadorId: K.op2.id })).cajas.map((c) => c.turnoId), [K.caja2.id]);
  // Estas cajas no tienen turno operativo: un filtro por uno las deja afuera.
  assert.equal(datosDe(await consultarCaja(K.tLocal, { localId: K.local.id, turnoOperativoId: 999999 })).total, 0);
  const soloGastos = datosDe(await consultarCaja(K.tLocal, { localId: K.local.id, turnoId: K.caja1.id, tipo: TMC.GASTO }));
  assert.deepEqual(soloGastos.movimientos.map((m) => [m.tipo, m.importe]), [[TMC.GASTO, 300]]);
  assert.equal(soloGastos.total, 1);
  const sinTurno = await consultarCaja(K.tLocal, { localId: K.local.id, tipo: TMC.GASTO });
  assert.equal(sinTurno.isError, true);
  assert.match(sinTurno.content[0].text, /turnoId/);
});

test("consultar_caja: un local no ve las cajas de otro, ni por la lista ni por el número de caja", async () => {
  const lista = await consultarCaja(K.tOtro, { localId: K.local.id });
  assert.equal(lista.isError, true, JSON.stringify(lista).slice(0, 300));
  const propia = datosDe(await consultarCaja(K.tOtro, { localId: K.otro.id }));
  assert.equal(propia.total, 0);
  const ajena = await consultarCaja(K.tOtro, { localId: K.otro.id, turnoId: K.caja1.id });
  assert.equal(ajena.isError, true);
  assert.match(ajena.content[0].text, new RegExp(`No existe la caja #${K.caja1.id} en este local`));
  // Y el depósito no ve la caja del local con su propio número.
  assert.equal((await consultarCaja(K.tDep, { localId: K.dep.id, turnoId: K.caja1.id })).isError, true);
});

test("consultar_caja: no escribe nada — las tablas del ERP tienen las mismas filas antes y después", async () => {
  const antes = await filasDelErp();
  for (const args of [
    { localId: K.local.id },
    { localId: K.local.id, turnoId: K.caja1.id },
    { localId: K.local.id, turnoId: K.caja2.id, tipo: TMC.ENTREGA_AL_CERRAR },
    { localId: K.local.id, operadorId: K.op1.id },
  ]) {
    datosDe(await consultarCaja(K.tLocal, args));
  }
  datosDe(await consultarCaja(K.tDep, { localId: K.dep.id, turnoId: K.cajaDep.id }));
  assert.deepEqual(await filasDelErp(), antes);
});

// ── AUDITORÍA DE CAJA (consultar_auditoria_caja) ──────────────────────────
//
// Un local propio con dos operadores, y todo por las rutas de la app: el
// operador 1 abre la caja A (cambio 1.000), vende 500 y 300 en efectivo, hace un
// retiro con arqueo (deja 1.000 de cambio, entrega 800: sin diferencia) y corta
// el cierre dejando 500 de cambio. Con la caja A cortada, el operador 2 abre la
// caja B: ése es el relevo. El 1 confirma el cierre entregando 400 —esperado
// 1.000, contado 900: falta 100—. Tesorería verifica esa entrega y cuenta 300
// (diferencia −100). Con la caja ya cerrada se anula la venta de 500 (el cierre
// guardado se ajusta: esperado 1.000 → 500, diferencia −100 → +400) y se hace una
// corrección simple de la de 300. Los cambios después del cierre son ésos.

const rutasAuditoria = {
  abrir: await import("@/app/api/pos-ventas/turnos/abrir/route.js"),
  retiroIniciar: await import("@/app/api/pos-ventas/retiros/iniciar/route.js"),
  retiroConfirmar: await import("@/app/api/pos-ventas/retiros/[token]/confirmar/route.js"),
  verificar: await import("@/app/api/finanzas/tesoreria/verificaciones/route.js"),
  corregirSimple: await import("@/app/api/pos-ventas/corregir-simple/[id]/route.js"),
};
const { turnoOperativoDePrueba } = await import("../pruebas-db/fixtureTurnoOperativo.mjs");
const { TIPO_EVENTO_AUDITORIA: TEA, ORIGEN_SIN_DATO } = await import("@/lib/turnosYCierres/auditoriaDeCaja.js");

const Q = {};
const auditoriaCaja = (t, args) => herramienta(t, "consultar_auditoria_caja", args);

async function sembrarAuditoria() {
  const grupoA = await db.grupo.findUniqueOrThrow({ where: { nombre: "Grupo Base" } });
  Q.local = await db.local.create({ data: { nombre: `Local auditoría ${SUFIJO}`, tipo: "local", activo: true } });
  Q.otro = await db.local.create({ data: { nombre: `Local auditoría otro ${SUFIJO}`, tipo: "local", activo: true } });
  await db.grupoLocal.createMany({ data: [Q.local, Q.otro].map((l) => ({ grupoId: grupoA.id, localId: l.id })) });
  const permisos = ["pos.usar", "posventas.turnos.ver", "turnos.ver_todos", "ventas.corregir_completa", "ventas.corregir_turno_cerrado", "ventas.corregir_simple", "finanzas.ver"];
  const rol = await db.rol.create({ data: { nombre: `MCP auditoría caja ${SUFIJO}`, permisos: [...permisos, "tesoreria.ver", "tesoreria.verificar_efectivo"] } });
  const rolSinTesoreria = await db.rol.create({ data: { nombre: `MCP auditoría caja sin tesorería ${SUFIJO}`, permisos } });
  const hash = await bcrypt.hash(CLAVE, 4);
  const usuario = (nombre, localId, rolId = rol.id) =>
    db.usuario.create({ data: { nombre, email: `${nombre}.${SUFIJO}@prueba.invalid`, passwordHash: hash, rolId, localId, activo: true } });
  Q.u = await usuario("auditoria-local", Q.local.id);
  Q.uOtro = await usuario("auditoria-otro", Q.otro.id);
  Q.uSinTes = await usuario("auditoria-sin-tesoreria", Q.local.id, rolSinTesoreria.id);
  Q.prod = await crearProductoVendible(db, { grupoId: grupoA.id, localId: Q.local.id, nombre: `Alfajor auditoría ${SUFIJO}`, precioVenta: 50, precioCosto: 30, stock: 1000 });
  Q.prod.nombre = `Alfajor auditoría ${SUFIJO}`;
  Q.op1 = await crearOperadorDeCaja(db, { localId: Q.local.id, nombre: `Auditoría uno ${SUFIJO}` });
  Q.op2 = await crearOperadorDeCaja(db, { localId: Q.local.id, nombre: `Auditoría dos ${SUFIJO}` });
  Q.c = await entrar(Q.u);
  Q.t = (await conectar(Q.u)).tokens.access_token;
  Q.tOtro = (await conectar(Q.uOtro)).tokens.access_token;
  Q.tSinTes = (await conectar(Q.uSinTes)).tokens.access_token;
  const turnoOperativoId = await turnoOperativoDePrueba(db, Q.local.id);
  const quien1 = conOperador(Q.c, Q.op1, Q.local.id);
  const quien2 = conOperador(Q.c, Q.op2, Q.local.id);

  const abrir = async (quien, montoInicial) => {
    const r = await comoLaCaja(rutasAuditoria.abrir.POST, "/api/pos-ventas/turnos/abrir", quien, { metodo: "POST", cuerpo: { montoInicial, turnoOperativoId } });
    assert.equal(r.status, 200, `abrir: ${JSON.stringify(r.datos)}`);
    return db.turno.findUniqueOrThrow({ where: { id: r.datos.turno.id } });
  };
  Q.cajaA = await abrir(quien1, 1000);
  const enA = { cookie: Q.c, op: Q.op1, localId: Q.local.id, turno: Q.cajaA, producto: Q.prod };
  Q.v500 = await venderK({ ...enA, formaPago: "EFECTIVO", total: 500 });
  Q.v300 = await venderK({ ...enA, formaPago: "EFECTIVO", total: 300 });

  const ini = await comoLaCaja(rutasAuditoria.retiroIniciar.POST, "/api/pos-ventas/retiros/iniciar", quien1, { metodo: "POST", cuerpo: { turnoId: Q.cajaA.id, desgloseCambio: desgloseDe(1000) } });
  assert.equal(ini.status, 200, `iniciar retiro: ${JSON.stringify(ini.datos)}`);
  const tokRetiro = ini.datos.retiro?.token ?? ini.datos.preparacion?.token ?? ini.datos.token;
  const ret = await comoLaCaja(rutasAuditoria.retiroConfirmar.POST, `/api/pos-ventas/retiros/${tokRetiro}/confirmar`, quien1, { metodo: "POST", cuerpo: { desgloseRetiroContado: desgloseDe(800) }, params: { token: tokRetiro } });
  assert.equal(ret.status, 200, `confirmar retiro: ${JSON.stringify(ret.datos)}`);

  const corte = await comoLaCaja(rutasCaja.cierreIniciar.POST, "/api/pos-ventas/cierres/iniciar", quien1, { metodo: "POST", cuerpo: { turnoId: Q.cajaA.id, desgloseCambio: desgloseDe(500) } });
  assert.equal(corte.status, 200, `corte: ${JSON.stringify(corte.datos)}`);
  Q.cajaB = await abrir(quien2, 400);
  const token = corte.datos.cierre.token;
  const fin = await comoLaCaja(rutasCaja.cierreConfirmar.POST, `/api/pos-ventas/cierres/${token}/confirmar`, quien1, { metodo: "POST", cuerpo: { desgloseRetiroContado: desgloseDe(400) }, params: { token } });
  assert.equal(fin.status, 200, `confirmar cierre: ${JSON.stringify(fin.datos)}`);
  Q.cerradaA = await db.turno.findUniqueOrThrow({ where: { id: Q.cajaA.id } });
  assert.equal(Number(Q.cerradaA.diferenciaEfectivo), -100, "el caso no se armó: el cierre tenía que faltar 100");

  const ver = await comoLaCaja(rutasAuditoria.verificar.POST, "/api/finanzas/tesoreria/verificaciones", Q.c, {
    metodo: "POST", cuerpo: { cajaMovimientoIds: [Q.cerradaA.retiroCierreMovimientoId], importeVerificado: 300, idempotencyKey: `aud-ver-${SUFIJO}`, observacion: "Faltan 100" },
  });
  assert.equal(ver.status, 201, `verificar: ${JSON.stringify(ver.datos)}`);

  const v500 = await db.venta.findUniqueOrThrow({ where: { id: Q.v500.id } });
  const anul = await comoLaCaja(rutasCaja.anular.POST, `/api/pos-ventas/venta/${v500.id}/anular`, quien2, {
    metodo: "POST", cuerpo: { motivo: "Se cobró dos veces", version: v500.version }, params: { id: String(v500.id) },
  });
  assert.equal(anul.status, 200, `anular con el turno cerrado: ${JSON.stringify(anul.datos)}`);
  const v300 = await db.venta.findUniqueOrThrow({ where: { id: Q.v300.id } });
  const simple = await comoLaCaja(rutasAuditoria.corregirSimple.POST, `/api/pos-ventas/corregir-simple/${v300.id}`, Q.c, {
    metodo: "POST", cuerpo: { motivo: "Faltaba la observación", version: v300.version, observaciones: "Pagó con billetes chicos" }, params: { id: String(v300.id) },
  });
  assert.equal(simple.status, 200, `corrección simple: ${JSON.stringify(simple.datos)}`);
}

const eventosDe = (d, cajaId) => d.lineaDeTiempo.filter((e) => e.cajaId === cajaId);

test("consultar_auditoria_caja: apertura, retiro, corte con relevo, cierre y verificación de Tesorería en orden y con autor", async () => {
  await sembrarAuditoria();
  const d = datosDe(await auditoriaCaja(Q.t, { localId: Q.local.id, turnoId: Q.cajaA.id }));
  assert.equal(d.link, `${ORIGEN}/modulos/turnos-y-cierres/cajas/${Q.cajaA.id}`);
  const tl = eventosDe(d, Q.cajaA.id);
  assert.deepEqual(
    tl.map((e) => e.tipo),
    [TEA.APERTURA, TEA.RETIRO, TEA.CORTE, TEA.CIERRE, TEA.ENTREGA_AL_CERRAR, TEA.VERIFICACION_TESORERIA]
  );
  const [apertura, retiro, corte, cierre, , verif] = tl;
  assert.deepEqual(apertura.autor, { usuario: Q.u.nombre, operador: Q.op1.nombre });
  assert.equal(apertura.importe, 1000);
  assert.equal(retiro.importe, 800);
  assert.deepEqual(retiro.autor, { usuario: Q.u.nombre, operador: Q.op1.nombre });
  assert.equal(tl.filter((e) => e.movimientoId === retiro.movimientoId).length, 1, "el retiro del arqueo va una sola vez");
  assert.deepEqual(corte.autor, { usuario: Q.u.nombre, operador: Q.op1.nombre });
  assert.equal(corte.relevadoPor?.cajaId, Q.cajaB.id, "el corte nombra la caja que lo relevó");
  // Como se guardaron; la anulación posterior les reescribió el esperado, y eso va aparte.
  const anulacion = await db.ventaCorreccion.findFirstOrThrow({ where: { ventaId: Q.v500.id, tipo: "ANULACION" } });
  assert.equal(corte.esperado, 1000);
  assert.deepEqual(corte.ajustadoDespues, { esperado: 500, porCorrecciones: [anulacion.id] });
  assert.equal(Number((await db.cierrePreparacion.findFirstOrThrow({ where: { turnoId: Q.cajaA.id } })).efectivoEsperadoCorte), 500, "el caso no se armó: la anulación no ajustó el corte");
  assert.deepEqual([cierre.esperado, cierre.contado, cierre.diferencia], [1000, 900, -100]);
  assert.deepEqual(cierre.ajustadoDespues, { esperado: 500, diferencia: 400, porCorrecciones: [anulacion.id] });
  assert.deepEqual(verif.autor, { usuario: Q.u.nombre, operador: null });
  assert.deepEqual([verif.importe, verif.contado, verif.diferencia], [400, 300, -100]);
  for (let i = 1; i < tl.length; i++) assert.ok(new Date(tl[i - 1].instante) <= new Date(tl[i].instante), "en orden");

  const b = datosDe(await auditoriaCaja(Q.t, { localId: Q.local.id, turnoId: Q.cajaB.id }));
  assert.equal(b.lineaDeTiempo[0].tipo, TEA.RELEVO);
  assert.equal(b.lineaDeTiempo[0].relevaA.cajaId, Q.cajaA.id);
  assert.deepEqual(b.lineaDeTiempo[0].autor, { usuario: Q.u.nombre, operador: Q.op2.nombre });
});

test("consultar_auditoria_caja: la anulación y la corrección con el turno cerrado, su impacto en la caja de la venta y los cambios después del cierre", async () => {
  const d = datosDe(await auditoriaCaja(Q.t, { localId: Q.local.id, turnoId: Q.cajaA.id }));
  const anul = d.correcciones.find((c) => c.tipo === "anulacion");
  const simple = d.correcciones.find((c) => c.tipo === "correccion");
  assert.equal(anul.ventaId, Q.v500.id);
  assert.equal(anul.venta, Q.v500.numero);
  assert.equal(anul.motivo, "Se cobró dos veces");
  // Anuló el operador 2, pero la fila guarda el operador de la venta: el autor no lo inventa.
  assert.deepEqual(anul.autor, { usuario: Q.u.nombre, operador: null });
  assert.equal(anul.operadorDeLaVenta, Q.op1.nombre);
  assert.deepEqual([anul.totalAntes, anul.totalDespues], [500, 0]);
  assert.deepEqual([anul.turnoDeLaVenta, anul.turnoDondeImpacta, anul.turnoCerradoAlCorregir], [Q.cajaA.id, Q.cajaA.id, true]);
  assert.equal(anul.esperado.delta, -500);
  assert.deepEqual(
    [anul.cierreAjustado.esperadoAntes, anul.cierreAjustado.esperadoDespues, anul.cierreAjustado.diferenciaAntes, anul.cierreAjustado.diferenciaDespues],
    [1000, 500, -100, 400]
  );
  assert.equal(anul.posteriorAlCierre, true);
  assert.equal(simple.ventaId, Q.v300.id);
  assert.equal(simple.motivo, "Faltaba la observación");
  assert.equal(simple.turnoCerradoAlCorregir, true);
  assert.equal(simple.posteriorAlCierre, true);
  assert.equal(simple.esperado.delta, 0);
  assert.deepEqual([simple.totalAntes, simple.totalDespues], [300, 300]);
  // Lo que cambió números después del cierre: la anulación; la simple no.
  assert.deepEqual(d.posterioresAlCierre.map((p) => p.clase), ["anulacion"]);
  assert.deepEqual(d.resumen, {
    cajas: 1, correcciones: 1, anulaciones: 1, cambiosPosterioresAlCierre: 1, cajasConDiferencia: 1,
    sumaDiferenciasAlCierre: 400, sumaDiferenciasTesoreria: -100,
  });
});

test("consultar_auditoria_caja: las diferencias son las de consultar_caja, las del arqueo y las del cierre guardado", async () => {
  const d = datosDe(await auditoriaCaja(Q.t, { localId: Q.local.id, turnoId: Q.cajaA.id }));
  const dif = d.diferencias[0];
  const caja = datosDe(await consultarCaja(Q.t, { localId: Q.local.id, turnoId: Q.cajaA.id })).caja;
  assert.deepEqual([dif.esperado, dif.contado, dif.diferencia], [caja.efectivo.esperado, caja.efectivo.contado, caja.efectivo.diferencia]);
  // Cerrada: el arqueo FINAL y el turno guardaron los mismos números (ya ajustados por la anulación).
  const turno = await db.turno.findUniqueOrThrow({ where: { id: Q.cajaA.id } });
  const final = await db.arqueoCaja.findFirstOrThrow({ where: { turnoId: Q.cajaA.id, tipo: "FINAL" } });
  assert.deepEqual([dif.esperado, dif.contado, dif.diferencia], [Number(turno.montoEsperadoEfectivo), Number(turno.montoRealEfectivo), Number(turno.diferenciaEfectivo)]);
  assert.deepEqual([dif.esperado, dif.contado, dif.diferencia], [Number(final.efectivoEsperado), Number(final.efectivoContado), Number(final.diferencia)]);
  assert.deepEqual([dif.esperado, dif.contado, dif.diferencia], [500, 900, 400]);
  assert.equal(dif.coincideConGuardada, true);
  assert.deepEqual(dif.tesoreria.map((v) => [v.declaradoDeEstaCaja, v.verificado, v.diferencia, v.diferenciaEsDeEstaCaja]), [[400, 300, -100, true]]);
  assert.equal(dif.conDiferencia, true);
  // Abierta: el esperado es el que calcula el arqueo ahora.
  const b = datosDe(await auditoriaCaja(Q.t, { localId: Q.local.id, turnoId: Q.cajaB.id })).diferencias[0];
  assert.equal(b.esperado, (await calcularEsperadoDeTurno(Q.cajaB, db)).efectivoEsperado);
  assert.equal(b.esperado, datosDe(await consultarCaja(Q.t, { localId: Q.local.id, turnoId: Q.cajaB.id })).caja.efectivo.esperado);
  assert.deepEqual([b.esperado, b.contado, b.diferencia, b.conDiferencia], [400, null, null, false]);
});

test("consultar_auditoria_caja: el origen es el que guardó el movimiento — gasto del chat, pago de pantalla, lo del POS 'POS', y lo que no es movimiento 'sin dato'", async () => {
  // Desde el 2026-12-07 cada movimiento guarda por dónde entró. Lo que hizo una
  // ruta del POS (el retiro y la entrega del cierre, la anulación) dice "POS";
  // la apertura, el corte, el cierre y la verificación no son movimientos de
  // caja y siguen sin dato.
  const a = datosDe(await auditoriaCaja(Q.t, { localId: Q.local.id, turnoId: Q.cajaA.id }));
  const DEL_POS = new Set([TEA.RETIRO, TEA.ENTREGA_AL_CERRAR]);
  for (const e of a.lineaDeTiempo) assert.equal(e.origen, DEL_POS.has(e.tipo) ? "POS" : ORIGEN_SIN_DATO, e.tipo);
  // Las dos correcciones las hizo el POS (la anulación y la simple), y desde el
  // 2026-12-07 la corrección guarda su origen (`VentaCorreccion.origen`).
  assert.deepEqual(
    a.correcciones.map((c) => [c.tipoEnElErp, c.origen]).sort(),
    [["ANULACION", "POS"], ["SIMPLE", "POS"]]
  );
  const k = datosDe(await auditoriaCaja(K.tLocal, { localId: K.local.id, turnoId: K.caja1.id }));
  const origen = (tipo) => k.lineaDeTiempo.filter((e) => e.tipo === tipo).map((e) => e.origen);
  assert.deepEqual(origen(TEA.GASTO), ["chat"]);
  assert.deepEqual(origen(TEA.PAGO_PROVEEDOR), ["pantalla"]);
  assert.deepEqual(origen(TEA.INGRESO), ["POS"]);
  assert.deepEqual(origen(TEA.RETIRO), ["POS"]);
  assert.deepEqual(origen(TEA.APERTURA), [ORIGEN_SIN_DATO]);
});

test("consultar_auditoria_caja: los filtros — rango, operador, tipo de evento, solo con diferencia y solo posteriores al cierre, y la página", async () => {
  const hoy = hoyArgentinaISO();
  const todo = datosDe(await auditoriaCaja(Q.t, { localId: Q.local.id, desde: hoy, hasta: hoy }));
  assert.deepEqual(todo.diferencias.map((x) => x.cajaId).sort(), [Q.cajaA.id, Q.cajaB.id].sort());
  assert.equal(todo.link, `${ORIGEN}/modulos/turnos-y-cierres`);
  assert.deepEqual([todo.pagina, todo.totalPaginas, todo.totalEventos], [1, 1, todo.lineaDeTiempo.length]);
  const ayer = new Date(Date.now() - 86400000).toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
  assert.equal(datosDe(await auditoriaCaja(Q.t, { localId: Q.local.id, desde: ayer, hasta: ayer })).diferencias.length, 0);
  assert.deepEqual(datosDe(await auditoriaCaja(Q.t, { localId: Q.local.id, operadorId: Q.op2.id })).diferencias.map((x) => x.cajaId), [Q.cajaB.id]);
  const conDif = datosDe(await auditoriaCaja(Q.t, { localId: Q.local.id, soloConDiferencia: true }));
  assert.deepEqual(conDif.diferencias.map((x) => x.cajaId), [Q.cajaA.id]);
  const post = datosDe(await auditoriaCaja(Q.t, { localId: Q.local.id, soloPosterioresAlCierre: true }));
  assert.deepEqual(post.diferencias.map((x) => x.cajaId), [Q.cajaA.id]);
  assert.deepEqual(post.lineaDeTiempo.map((e) => e.tipo), [TEA.VERIFICACION_TESORERIA]);
  assert.deepEqual(post.correcciones.map((c) => c.tipo).sort(), ["anulacion", "correccion"]);
  const retiros = datosDe(await auditoriaCaja(Q.t, { localId: Q.local.id, tipoEvento: TEA.RETIRO }));
  assert.deepEqual(retiros.lineaDeTiempo.map((e) => [e.tipo, e.cajaId]), [[TEA.RETIRO, Q.cajaA.id]]);
  assert.equal(retiros.correcciones.length, 0);
  const anul = datosDe(await auditoriaCaja(Q.t, { localId: Q.local.id, tipoEvento: "anulacion" }));
  assert.deepEqual([anul.lineaDeTiempo.length, anul.correcciones.length], [0, 1]);
  assert.equal(datosDe(await auditoriaCaja(Q.t, { localId: Q.local.id, pagina: 2 })).lineaDeTiempo.length, 0);
});

test("consultar_auditoria_caja: un local no ve las cajas de otro; sin permiso de Tesorería, la verificación no se muestra y lo dice", async () => {
  const ajena = await auditoriaCaja(Q.tOtro, { localId: Q.otro.id, turnoId: Q.cajaA.id });
  assert.equal(ajena.isError, true);
  assert.match(ajena.content[0].text, new RegExp(`No existe la caja #${Q.cajaA.id} en este local`));
  assert.equal((await auditoriaCaja(Q.tOtro, { localId: Q.local.id })).isError, true, "no puede elegir el local ajeno");
  assert.equal(datosDe(await auditoriaCaja(Q.tOtro, { localId: Q.otro.id })).diferencias.length, 0);
  const sin = datosDe(await auditoriaCaja(Q.tSinTes, { localId: Q.local.id, turnoId: Q.cajaA.id }));
  assert.equal(sin.tesoreriaVisible, false);
  assert.equal(sin.diferencias[0].tesoreria, null);
  assert.equal(sin.lineaDeTiempo.filter((e) => e.tipo === TEA.VERIFICACION_TESORERIA).length, 0);
  assert.equal(sin.resumen.sumaDiferenciasTesoreria, null);
  assert.match(sin.nota, /tesoreria\.ver/);
});

test("consultar_auditoria_caja: no escribe nada — las tablas del ERP tienen las mismas filas antes y después", async () => {
  const antes = await filasDelErp();
  for (const args of [
    { localId: Q.local.id },
    { localId: Q.local.id, turnoId: Q.cajaA.id },
    { localId: Q.local.id, turnoId: Q.cajaB.id, tipoEvento: TEA.RELEVO },
    { localId: Q.local.id, soloConDiferencia: true, soloPosterioresAlCierre: true },
  ]) {
    datosDe(await auditoriaCaja(Q.t, args));
  }
  datosDe(await auditoriaCaja(Q.tSinTes, { localId: Q.local.id, turnoId: Q.cajaA.id }));
  assert.deepEqual(await filasDelErp(), antes);
});
}
