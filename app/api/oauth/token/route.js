// app/api/oauth/token/route.js
//
// EL ENDPOINT DE TOKENS: canje del código (con PKCE) y rotación del refresco.
//
// Acceso 1 hora, refresco 30 días, y cada refresco se usa una vez: el que se
// presenta se marca usado y nace un par nuevo. Ver `lib/mcp/oauthServidor.js`.

import prisma from "@/lib/prisma";
import { mcpHabilitado, recursoMcp } from "@/lib/mcp/config";
import { clienteAutenticado, credencialesDelCliente, recursoPedido } from "@/lib/mcp/oauth";
import { buscarCliente, canjearCodigo, emitirTokens, leerUsuario, refrescar, usuarioVigente } from "@/lib/mcp/oauthServidor";
import { errorOauth, jsonAbierto, leerCuerpoOauth, noEncontrado, preflight } from "@/lib/mcp/http";
import { frenarSiExcede } from "@/lib/mcp/limites";
import { limpiarSiToca } from "@/lib/mcp/limpieza";

export const dynamic = "force-dynamic";

export async function POST(req) {
  if (!mcpHabilitado()) return noEncontrado();
  const frenado = frenarSiExcede(req, "token");
  if (frenado) return frenado;
  limpiarSiToca(prisma);
  try {
    const cuerpo = await leerCuerpoOauth(req);
    const credenciales = credencialesDelCliente(req.headers.get("authorization"), cuerpo);
    const cliente = await buscarCliente(prisma, credenciales.clientId);
    if (!clienteAutenticado(cliente, credenciales)) {
      return errorOauth("invalid_client", "El cliente no se pudo autenticar.", 401);
    }

    const recurso = recursoPedido(cuerpo.resource, recursoMcp());
    if (!recurso.ok) return errorOauth("invalid_target", "Este servidor solo emite tokens para su MCP.");
    const recursoIndicado = cuerpo.resource ? recurso.recurso : null;

    if (cuerpo.grant_type === "authorization_code") {
      const canje = await canjearCodigo(prisma, {
        codigo: cuerpo.code,
        cliente,
        redirectUri: cuerpo.redirect_uri,
        verificador: cuerpo.code_verifier,
        recurso: recursoIndicado,
      });
      if (!canje.ok) return errorOauth(canje.error, canje.descripcion);

      const ahora = new Date();
      const usuario = await leerUsuario(prisma, canje.usuarioId);
      if (!usuarioVigente(usuario, ahora)) return errorOauth("invalid_grant", "El usuario ya no tiene acceso.");

      const tokens = await emitirTokens(prisma, {
        clienteId: cliente.id,
        usuarioId: canje.usuarioId,
        recurso: canje.recurso,
        alcance: canje.alcance,
        concedidoEn: ahora,
        ahora,
      });
      return jsonAbierto(tokens);
    }

    if (cuerpo.grant_type === "refresh_token") {
      const r = await refrescar(prisma, { refresco: cuerpo.refresh_token, cliente, recurso: recursoIndicado });
      if (!r.ok) return errorOauth(r.error, r.descripcion);
      return jsonAbierto(r.tokens);
    }

    return errorOauth("unsupported_grant_type", "Solo se admiten authorization_code y refresh_token.");
  } catch (e) {
    console.error("[oauth] token falló:", e);
    return errorOauth("server_error", "No se pudo emitir el token.", 500);
  }
}

export async function OPTIONS() {
  if (!mcpHabilitado()) return noEncontrado();
  return preflight();
}
