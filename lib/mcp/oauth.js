// lib/mcp/oauth.js
//
// LAS REGLAS DEL OAUTH DEL MCP QUE NO NECESITAN BASE.
//
// Puro: solo `node:crypto`. Las decisiones que se pueden probar sin Postgres
// —PKCE, la `redirect_uri`, el registro, el alcance, la audiencia— viven acá, y
// `oauthServidor.js` las usa contra la base. Así cada regla tiene un candado que
// la ejerce de verdad y no un fixture.
//
// Lo que se decidió y no se discute (OAuth 2.1):
//   · PKCE con S256 OBLIGATORIO. `plain` no se acepta y la falta tampoco.
//   · `redirect_uri` EXACTA: la registrada, carácter por carácter.
//   · Tokens opacos, aleatorios de 256 bits, guardados como SHA-256.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { ALCANCE_ESCRITURA, ALCANCE_LECTURA, ELECCION_DE_ALCANCE, mcpEscrituraHabilitada } from "@/lib/mcp/config";

/** SHA-256 en hexadecimal. Lo que se guarda de cada token, código y secreto. */
export function hashear(valor) {
  return createHash("sha256").update(String(valor), "utf8").digest("hex");
}

/** Un valor aleatorio de 256 bits en base64url: token, código o secreto. */
export function generarSecreto() {
  return randomBytes(32).toString("base64url");
}

/** Compara dos textos sin filtrar por el tiempo cuánto coinciden. */
export function igualesSeguro(a, b) {
  const x = Buffer.from(String(a ?? ""), "utf8");
  const y = Buffer.from(String(b ?? ""), "utf8");
  if (x.length !== y.length) return false;
  return timingSafeEqual(x, y);
}

// RFC 7636 §4.1: entre 43 y 128 caracteres "unreserved".
const VERIFICADOR = /^[A-Za-z0-9\-._~]{43,128}$/;
// El desafío S256 es un SHA-256 en base64url sin relleno: siempre 43.
const DESAFIO_S256 = /^[A-Za-z0-9\-_]{43}$/;

/** ¿El `code_challenge` tiene la forma de un S256? */
export function desafioPkceValido(desafio, metodo) {
  return metodo === "S256" && DESAFIO_S256.test(String(desafio ?? ""));
}

/** ¿El `code_verifier` corresponde al desafío guardado? */
export function verificarPkce(verificador, desafio) {
  if (!VERIFICADOR.test(String(verificador ?? ""))) return false;
  const calculado = createHash("sha256").update(verificador, "ascii").digest("base64url");
  return igualesSeguro(calculado, desafio);
}

const HOSTS_LOCALES = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * ¿Se puede registrar esta `redirect_uri`? HTTPS, o HTTP solo hacia la propia
 * máquina —es lo que usan las herramientas de prueba de MCP—. Sin fragmento.
 */
export function redirectUriRegistrable(uri) {
  let u;
  try {
    u = new URL(String(uri));
  } catch {
    return false;
  }
  if (u.hash) return false;
  if (u.protocol === "https:") return true;
  return u.protocol === "http:" && HOSTS_LOCALES.has(u.hostname);
}

/** ¿La `redirect_uri` pedida es EXACTAMENTE una de las registradas? */
export function redirectUriRegistrada(registradas, uri) {
  return Array.isArray(registradas) && typeof uri === "string" && registradas.includes(uri);
}

export const METODOS_DE_AUTENTICACION = Object.freeze(["none", "client_secret_post", "client_secret_basic"]);
const TIPOS_DE_CONCESION = new Set(["authorization_code", "refresh_token"]);

/**
 * Valida el pedido de registro dinámico (RFC 7591).
 *
 * @returns {{ ok:true, datos:{ nombre, redirectUris, metodoAutenticacion, grantTypes } }}
 *        | {{ ok:false, error:string, descripcion:string }}
 */
export function validarRegistro(cuerpo) {
  const c = cuerpo && typeof cuerpo === "object" ? cuerpo : {};
  const rechazo = (descripcion, error = "invalid_client_metadata") => ({ ok: false, error, descripcion });

  const uris = c.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0) return rechazo("Falta redirect_uris.", "invalid_redirect_uri");
  if (uris.length > 10) return rechazo("Demasiadas redirect_uris (máximo 10).", "invalid_redirect_uri");
  for (const u of uris) {
    if (!redirectUriRegistrable(u)) return rechazo(`redirect_uri no permitida: ${String(u).slice(0, 200)}`, "invalid_redirect_uri");
  }

  // El valor por defecto del RFC es client_secret_basic.
  const metodo = c.token_endpoint_auth_method ?? "client_secret_basic";
  if (!METODOS_DE_AUTENTICACION.includes(metodo)) return rechazo(`token_endpoint_auth_method no soportado: ${metodo}`);

  const grantTypes = c.grant_types ?? ["authorization_code"];
  if (!Array.isArray(grantTypes) || grantTypes.some((g) => !TIPOS_DE_CONCESION.has(g))) {
    return rechazo("grant_types solo admite authorization_code y refresh_token.");
  }
  const responseTypes = c.response_types ?? ["code"];
  if (!Array.isArray(responseTypes) || responseTypes.some((r) => r !== "code")) {
    return rechazo("response_types solo admite code.");
  }

  const nombre = String(c.client_name ?? "Cliente MCP").trim().slice(0, 100) || "Cliente MCP";
  return { ok: true, datos: { nombre, redirectUris: [...new Set(uris.map(String))], metodoAutenticacion: metodo, grantTypes } };
}

/** Los nombres que se aceptan al pedir, y el nombre con que se guardan. */
const NOMBRES_DE_ALCANCE = Object.freeze({
  [ALCANCE_LECTURA]: ALCANCE_LECTURA,
  "erp:lectura": ALCANCE_LECTURA,
  [ALCANCE_ESCRITURA]: ALCANCE_ESCRITURA,
  "erp:escritura": ALCANCE_ESCRITURA,
});

/**
 * El alcance pedido, normalizado. Sin alcance → lectura. Uno desconocido no se
 * recorta en silencio: se rechaza.
 *
 * La escritura arrastra la lectura. Con `MCP_ESCRITURA` apagado se concede solo
 * la lectura —OAuth deja conceder menos de lo pedido, y el token dice qué se
 * concedió—: un chat que pide todo lo que alguna vez se publicó no tiene que
 * quedarse sin conectar por eso.
 * @returns {{ ok:true, alcance:string } | { ok:false }}
 */
export function alcancePedido(scope, env = process.env) {
  const pedidos = String(scope ?? "").split(/\s+/).filter(Boolean);
  if (pedidos.length === 0) return { ok: true, alcance: ALCANCE_LECTURA };
  if (pedidos.some((p) => !NOMBRES_DE_ALCANCE[p])) return { ok: false };
  const quiereEscribir = pedidos.some((p) => NOMBRES_DE_ALCANCE[p] === ALCANCE_ESCRITURA);
  return {
    ok: true,
    alcance: quiereEscribir && mcpEscrituraHabilitada(env) ? `${ALCANCE_LECTURA} ${ALCANCE_ESCRITURA}` : ALCANCE_LECTURA,
  };
}

// ── POR QUÉ EL ALCANCE LO DECIDE EL USUARIO Y NO EL CLIENTE (2026-12-04) ──
//
// El alcance de escritura dependía de que el chat lo pidiera. Un chat que no lo
// pide —y varios no lo piden— dejaba al usuario sin poder escribir nunca, por
// más permisos que tuviera en el ERP. Ahora la pantalla muestra siempre las
// opciones y se concede la que elige el usuario, pida lo que pida el cliente.
// Las dos elecciones (`ELECCION_DE_ALCANCE`) viven en `config.js`, que es puro
// y lo lee la pantalla; acá se decide qué se ofrece y qué se concede.
export { ELECCION_DE_ALCANCE };

/**
 * QUÉ OPCIONES VE EL USUARIO, Y CUÁL VIENE MARCADA.
 *
 * "Consultar y editar" solo aparece si el usuario tiene algún permiso de
 * escritura del MCP y la escritura está prendida; en ese caso viene marcada.
 * Si no, ve "Solo consultar" y nada más.
 *
 * @param puedeEscribir  si el usuario tiene algún permiso de escritura del ERP
 * @returns `{ opciones: ["consultar", ...], marcada }`
 */
export function opcionesDeAlcance({ puedeEscribir = false, env = process.env } = {}) {
  const conEditar = puedeEscribir === true && mcpEscrituraHabilitada(env);
  return conEditar
    ? { opciones: [ELECCION_DE_ALCANCE.CONSULTAR, ELECCION_DE_ALCANCE.EDITAR], marcada: ELECCION_DE_ALCANCE.EDITAR }
    : { opciones: [ELECCION_DE_ALCANCE.CONSULTAR], marcada: ELECCION_DE_ALCANCE.CONSULTAR };
}

/**
 * EL ALCANCE QUE SE CONCEDE: el que eligió el usuario, si puede tenerlo.
 *
 * Elegir "editar" sin poder —sin permiso de escritura, o con la escritura
 * apagada— concede lectura: la pantalla no es de fiar, la ruta vuelve a
 * decidir. Cualquier otra elección, o ninguna, también es lectura.
 */
export function alcanceOtorgado({ eleccion, puedeEscribir = false, env = process.env } = {}) {
  const { opciones } = opcionesDeAlcance({ puedeEscribir, env });
  return eleccion === ELECCION_DE_ALCANCE.EDITAR && opciones.includes(ELECCION_DE_ALCANCE.EDITAR)
    ? `${ALCANCE_LECTURA} ${ALCANCE_ESCRITURA}`
    : ALCANCE_LECTURA;
}

const normalizarRecurso = (r) => String(r ?? "").replace(/\/+$/, "");

/**
 * El recurso (RFC 8707) para el que se pide el token. Sin indicarlo, el del MCP.
 * Cualquier otro se rechaza: este servidor no emite tokens para nadie más.
 * @returns {{ ok:true, recurso:string } | { ok:false }}
 */
export function recursoPedido(resource, recursoDelMcp) {
  if (resource == null || resource === "") return { ok: true, recurso: recursoDelMcp };
  return normalizarRecurso(resource) === normalizarRecurso(recursoDelMcp) ? { ok: true, recurso: recursoDelMcp } : { ok: false };
}

/** ¿Este token fue emitido para este recurso? La audiencia. */
export function audienciaCorrecta(token, recursoDelMcp) {
  return normalizarRecurso(token?.recurso) === normalizarRecurso(recursoDelMcp);
}

/**
 * Las credenciales del cliente en el pedido al token: Basic o en el cuerpo.
 * @returns {{ clientId:string|null, secreto:string|null, via:"basic"|"post"|"none" }}
 */
export function credencialesDelCliente(autorizacion, cuerpo) {
  const h = String(autorizacion ?? "");
  if (/^basic\s+/i.test(h)) {
    try {
      const plano = Buffer.from(h.replace(/^basic\s+/i, ""), "base64").toString("utf8");
      const i = plano.indexOf(":");
      if (i > 0) {
        return {
          clientId: decodeURIComponent(plano.slice(0, i)),
          secreto: decodeURIComponent(plano.slice(i + 1)),
          via: "basic",
        };
      }
    } catch {
      // cabecera mal formada: se sigue con el cuerpo
    }
  }
  const clientId = cuerpo?.client_id ? String(cuerpo.client_id) : null;
  const secreto = cuerpo?.client_secret ? String(cuerpo.client_secret) : null;
  return { clientId, secreto, via: secreto ? "post" : "none" };
}

/**
 * ¿El cliente se autenticó como se registró? Un cliente público (`none`) no
 * manda secreto; uno confidencial tiene que mandarlo por la vía registrada.
 */
export function clienteAutenticado(cliente, credenciales) {
  if (!cliente || credenciales.clientId !== cliente.clientId) return false;
  if (cliente.metodoAutenticacion === "none") return credenciales.via === "none";
  const viaEsperada = cliente.metodoAutenticacion === "client_secret_basic" ? "basic" : "post";
  if (credenciales.via !== viaEsperada || !credenciales.secreto || !cliente.secretoHash) return false;
  return igualesSeguro(hashear(credenciales.secreto), cliente.secretoHash);
}

/** El token Bearer de la cabecera, o null. */
export function tokenBearer(autorizacion) {
  const m = String(autorizacion ?? "").match(/^Bearer\s+([A-Za-z0-9\-._~+/]+=*)\s*$/i);
  return m ? m[1] : null;
}

/** Una fecha `segundos` después de `ahora`. */
export const venceA = (ahora, segundos) => new Date(ahora.getTime() + segundos * 1000);
