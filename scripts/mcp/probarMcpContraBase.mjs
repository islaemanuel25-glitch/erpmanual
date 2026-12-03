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
};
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
  return { dep, a1, a2, b1, uA1, uB1, uSoloPos, uDep, uAdmin, pDep, pA1, pB };
}

const F = await sembrar();

// ── AYUDANTES ──────────────────────────────────────────────────────────────

const pedido = (ruta, { metodo = "GET", headers = {}, cuerpo, form } = {}) => {
  const h = { ...headers };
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
async function conectar(usuario) {
  const cliente = await registrarCliente();
  const cookie = await entrar(usuario);
  const { verificador, desafio } = pkce();
  const code = await pedirCodigo(cookie, cliente, desafio);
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

// ── LAS CONEXIONES ─────────────────────────────────────────────────────────

const cA1 = await conectar(F.uA1);
const cB1 = await conectar(F.uB1);
const cSoloPos = await conectar(F.uSoloPos);
const cDep = await conectar(F.uDep);
const cAdmin = await conectar(F.uAdmin);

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

test("tools/list: las nueve herramientas, todas marcadas de solo lectura", async () => {
  const r = await mcp(cA1.tokens.access_token, "tools/list");
  const nombres = r.cuerpo.result.tools.map((t) => t.name).sort();
  assert.deepEqual(nombres, [
    "buscar_productos", "consultar_bitacora", "consultar_compras", "consultar_resumen_financiero", "consultar_stock",
    "consultar_transferencias", "consultar_ventas", "listar_ubicaciones", "ver_producto",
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
  igualQueLaRuta(
    await herramienta(t, "buscar_productos", { texto: `MCP ${SUFIJO}` }),
    await directo(rutas.buscarProducto.GET, `/api/pos-ventas/buscar-producto?q=${encodeURIComponent(`MCP ${SUFIJO}`)}`, c)
  );
  igualQueLaRuta(
    await herramienta(t, "ver_producto", { productoId: F.pDep.id }),
    await directo(rutas.productoObtener.GET, `/api/productos/obtener?id=${F.pDep.id}`, c)
  );
  igualQueLaRuta(await herramienta(t, "consultar_stock", { texto: "MCP" }), await directo(rutas.stockListar.GET, "/api/stock_locales/listar?q=MCP", c));

  const v = datosDe(await herramienta(t, "consultar_ventas", { desde: "2026-12-01", hasta: "2026-12-03" }));
  const g = await directo(rutas.ventasGeneral.GET, "/api/reportes-ventas/general?fechaDesde=2026-12-01&fechaHasta=2026-12-03", c);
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

test("las herramientas no escriben en las tablas del ERP", async () => {
  const contar = async () => {
    const tablas = await db.$queryRawUnsafe(
      `SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename NOT LIKE 'Mcp%' AND tablename <> '_prisma_migrations'`
    );
    const out = {};
    for (const { tablename } of tablas) {
      const [{ n }] = await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "${tablename}"`);
      out[tablename] = n;
    }
    return out;
  };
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
