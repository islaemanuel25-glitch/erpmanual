// lib/mcp/autorizacion.js
//
// EL PEDIDO DE AUTORIZACIÓN: QUÉ SE VALIDA Y A DÓNDE SE CONTESTA.
//
// Lo usan las dos mitades del paso de autorización —el GET que llega desde el
// chat y el POST de la pantalla de consentimiento— para que las dos validen lo
// mismo. La regla que importa (RFC 6749 §4.1.2.1): si el cliente o la
// `redirect_uri` no valen, NO se redirige a ningún lado, porque redirigir a una
// dirección no registrada es exactamente el ataque que la regla existe para
// impedir. Todo lo demás se contesta en la `redirect_uri`, con `state`.

import { buscarCliente } from "@/lib/mcp/oauthServidor";
import { alcancePedido, desafioPkceValido, recursoPedido, redirectUriRegistrada } from "@/lib/mcp/oauth";
import { emisorOauth, recursoMcp } from "@/lib/mcp/config";

/** Los parámetros del pedido, tomados de un objeto o de un URLSearchParams. */
export function parametrosDeAutorizacion(fuente) {
  const leer = (k) => {
    const v = typeof fuente?.get === "function" ? fuente.get(k) : fuente?.[k];
    return v == null ? null : String(v);
  };
  return {
    response_type: leer("response_type"),
    client_id: leer("client_id"),
    redirect_uri: leer("redirect_uri"),
    code_challenge: leer("code_challenge"),
    code_challenge_method: leer("code_challenge_method"),
    state: leer("state"),
    scope: leer("scope"),
    resource: leer("resource"),
  };
}

/** Los parámetros, de vuelta a query string, para pasarlos al consentimiento. */
export function aQuery(p) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(p)) if (v != null) q.set(k, v);
  return q.toString();
}

/** La dirección de vuelta al cliente, con el resultado y el `state`. */
export function urlDeVuelta(redirectUri, valores, state) {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(valores)) u.searchParams.set(k, v);
  if (state != null) u.searchParams.set("state", state);
  u.searchParams.set("iss", emisorOauth());
  return u.toString();
}

/**
 * Valida el pedido completo.
 * @returns {{ ok:true, cliente, alcance, recurso }}
 *        | {{ ok:false, redirigible:false, error, descripcion }}
 *        | {{ ok:false, redirigible:true, url, error, descripcion }}
 */
export async function validarPedidoDeAutorizacion(db, p) {
  const cliente = await buscarCliente(db, p.client_id);
  if (!cliente) return { ok: false, redirigible: false, error: "invalid_client", descripcion: "El cliente no está registrado." };
  if (!redirectUriRegistrada(cliente.redirectUris, p.redirect_uri)) {
    return { ok: false, redirigible: false, error: "invalid_request", descripcion: "La redirect_uri no es una de las registradas." };
  }
  const devolver = (error, descripcion) => ({
    ok: false,
    redirigible: true,
    error,
    descripcion,
    url: urlDeVuelta(p.redirect_uri, { error, error_description: descripcion }, p.state),
  });
  if (p.response_type !== "code") return devolver("unsupported_response_type", "Solo se admite response_type=code.");
  if (!desafioPkceValido(p.code_challenge, p.code_challenge_method)) {
    return devolver("invalid_request", "PKCE es obligatorio, con code_challenge_method=S256.");
  }
  const alcance = alcancePedido(p.scope);
  if (!alcance.ok) return devolver("invalid_scope", "El alcance pedido no existe.");
  const recurso = recursoPedido(p.resource, recursoMcp());
  if (!recurso.ok) return devolver("invalid_target", "Este servidor solo emite tokens para su MCP.");
  return { ok: true, cliente, alcance: alcance.alcance, recurso: recurso.recurso };
}
