// Candados de las reglas del OAuth del MCP que no necesitan base.
// La prueba contra Postgres del circuito completo era scripts/mcp/probarMcpContraBase.mjs,
// borrado el 2026-12-10 porque no corría en `test:db` ni en CI.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  alcancePedido,
  audienciaCorrecta,
  clienteAutenticado,
  credencialesDelCliente,
  desafioPkceValido,
  hashear,
  redirectUriRegistrable,
  redirectUriRegistrada,
  recursoPedido,
  tokenBearer,
  validarRegistro,
  verificarPkce,
  generarSecreto,
} from "./oauth.js";

// El vector del RFC 7636, apéndice B.
const VERIFICADOR_RFC = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const DESAFIO_RFC = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

test("PKCE: el vector del RFC 7636 verifica, y otro verificador no", () => {
  assert.equal(verificarPkce(VERIFICADOR_RFC, DESAFIO_RFC), true);
  assert.equal(verificarPkce(`${VERIFICADOR_RFC.slice(0, -1)}A`, DESAFIO_RFC), false);
  assert.equal(verificarPkce("corto", DESAFIO_RFC), false);
  assert.equal(verificarPkce(undefined, DESAFIO_RFC), false);
});

test("PKCE: solo S256; plain y la falta de método se rechazan", () => {
  assert.equal(desafioPkceValido(DESAFIO_RFC, "S256"), true);
  assert.equal(desafioPkceValido(DESAFIO_RFC, "plain"), false);
  assert.equal(desafioPkceValido(DESAFIO_RFC, null), false);
  assert.equal(desafioPkceValido("abc", "S256"), false);
});

test("redirect_uri: HTTPS o la propia máquina, sin fragmento; y la comparación es exacta", () => {
  assert.equal(redirectUriRegistrable("https://chatgpt.com/connector_platform_oauth_redirect"), true);
  assert.equal(redirectUriRegistrable("http://localhost:6274/oauth/callback"), true);
  assert.equal(redirectUriRegistrable("http://chatgpt.com/cb"), false);
  assert.equal(redirectUriRegistrable("https://x.example/cb#frag"), false);
  assert.equal(redirectUriRegistrable("javascript:alert(1)"), false);
  const registradas = ["https://claude.ai/api/mcp/auth_callback"];
  assert.equal(redirectUriRegistrada(registradas, "https://claude.ai/api/mcp/auth_callback"), true);
  assert.equal(redirectUriRegistrada(registradas, "https://claude.ai/api/mcp/auth_callback/"), false);
  assert.equal(redirectUriRegistrada(registradas, "https://claude.ai/api/mcp/auth_callback?x=1"), false);
});

test("registro: exige redirect_uris válidas y solo admite code, authorization_code y refresh_token", () => {
  assert.equal(validarRegistro({}).ok, false);
  assert.equal(validarRegistro({ redirect_uris: ["http://malo.example/cb"] }).error, "invalid_redirect_uri");
  assert.equal(validarRegistro({ redirect_uris: ["https://a.example/cb"], grant_types: ["client_credentials"] }).ok, false);
  assert.equal(validarRegistro({ redirect_uris: ["https://a.example/cb"], response_types: ["token"] }).ok, false);
  assert.equal(validarRegistro({ redirect_uris: ["https://a.example/cb"], token_endpoint_auth_method: "private_key_jwt" }).ok, false);
  const ok = validarRegistro({ redirect_uris: ["https://a.example/cb"], token_endpoint_auth_method: "none", client_name: "ChatGPT" });
  assert.equal(ok.ok, true);
  assert.equal(ok.datos.metodoAutenticacion, "none");
  // Sin método, el del RFC: client_secret_basic.
  assert.equal(validarRegistro({ redirect_uris: ["https://a.example/cb"] }).datos.metodoAutenticacion, "client_secret_basic");
});

test("alcance: sin pedir, lectura; uno desconocido se rechaza en vez de recortarse", () => {
  const prendida = { MCP_ESCRITURA: "1" };
  assert.deepEqual(alcancePedido("", prendida), { ok: true, alcance: "erp.lectura" });
  assert.deepEqual(alcancePedido("erp.lectura", prendida), { ok: true, alcance: "erp.lectura" });
  assert.equal(alcancePedido("erp.lectura erp.borrar", prendida).ok, false);
  assert.equal(alcancePedido("erp.todo", prendida).ok, false);
});

test("alcance: la escritura arrastra la lectura, acepta los dos puntos, y apagada se concede solo lectura", () => {
  const prendida = { MCP_ESCRITURA: "1" };
  const apagada = {};
  assert.deepEqual(alcancePedido("erp.escritura", prendida), { ok: true, alcance: "erp.lectura erp.escritura" });
  assert.deepEqual(alcancePedido("erp:escritura erp:lectura", prendida), { ok: true, alcance: "erp.lectura erp.escritura" });
  assert.deepEqual(alcancePedido("erp:lectura", prendida), { ok: true, alcance: "erp.lectura" });
  assert.deepEqual(alcancePedido("erp.lectura erp.escritura", apagada), { ok: true, alcance: "erp.lectura" });
  assert.deepEqual(alcancePedido("erp.lectura erp.escritura", { MCP_ESCRITURA: "si" }), { ok: true, alcance: "erp.lectura" });
});

test("recurso y audiencia: solo el del MCP", () => {
  const r = "https://operix.cloud/api/mcp";
  assert.deepEqual(recursoPedido(undefined, r), { ok: true, recurso: r });
  assert.deepEqual(recursoPedido(`${r}/`, r), { ok: true, recurso: r });
  assert.equal(recursoPedido("https://otro.example/api/mcp", r).ok, false);
  assert.equal(audienciaCorrecta({ recurso: r }, r), true);
  assert.equal(audienciaCorrecta({ recurso: "https://otro.example/api/mcp" }, r), false);
});

test("el cliente se autentica como se registró: público sin secreto, confidencial con el suyo y por su vía", () => {
  const publico = { clientId: "c1", metodoAutenticacion: "none", secretoHash: null };
  assert.equal(clienteAutenticado(publico, credencialesDelCliente(null, { client_id: "c1" })), true);
  assert.equal(clienteAutenticado(publico, credencialesDelCliente(null, { client_id: "c1", client_secret: "x" })), false);

  const secreto = generarSecreto();
  const post = { clientId: "c2", metodoAutenticacion: "client_secret_post", secretoHash: hashear(secreto) };
  assert.equal(clienteAutenticado(post, credencialesDelCliente(null, { client_id: "c2", client_secret: secreto })), true);
  assert.equal(clienteAutenticado(post, credencialesDelCliente(null, { client_id: "c2", client_secret: "otro" })), false);
  assert.equal(clienteAutenticado(post, credencialesDelCliente(null, { client_id: "c2" })), false);

  const basic = { clientId: "c3", metodoAutenticacion: "client_secret_basic", secretoHash: hashear(secreto) };
  const cabecera = `Basic ${Buffer.from(`c3:${secreto}`).toString("base64")}`;
  assert.equal(clienteAutenticado(basic, credencialesDelCliente(cabecera, {})), true);
  assert.equal(clienteAutenticado(basic, credencialesDelCliente(null, { client_id: "c3", client_secret: secreto })), false);
});

test("tokens: aleatorios de 256 bits, guardados como SHA-256, y el Bearer se lee de la cabecera", () => {
  const a = generarSecreto();
  assert.equal(Buffer.from(a, "base64url").length, 32);
  assert.notEqual(a, generarSecreto());
  assert.match(hashear(a), /^[0-9a-f]{64}$/);
  assert.equal(tokenBearer(`Bearer ${a}`), a);
  assert.equal(tokenBearer(`bearer ${a}`), a);
  assert.equal(tokenBearer(`Basic ${a}`), null);
  assert.equal(tokenBearer(null), null);
});
