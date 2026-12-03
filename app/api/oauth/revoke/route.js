// app/api/oauth/revoke/route.js
//
// REVOCACIÓN DE TOKENS (RFC 7009).
//
// Revocar cualquiera de los dos tokens corta la autorización entera: el acceso
// y el refresco que nacieron juntos. Un token desconocido contesta 200 igual,
// como pide el RFC: quien revoca no tiene por qué saber si existía.

import prisma from "@/lib/prisma";
import { mcpHabilitado } from "@/lib/mcp/config";
import { clienteAutenticado, credencialesDelCliente } from "@/lib/mcp/oauth";
import { buscarCliente, revocarToken } from "@/lib/mcp/oauthServidor";
import { errorOauth, jsonAbierto, leerCuerpoOauth, noEncontrado, preflight } from "@/lib/mcp/http";

export const dynamic = "force-dynamic";

export async function POST(req) {
  if (!mcpHabilitado()) return noEncontrado();
  try {
    const cuerpo = await leerCuerpoOauth(req);
    const credenciales = credencialesDelCliente(req.headers.get("authorization"), cuerpo);
    const cliente = await buscarCliente(prisma, credenciales.clientId);
    if (!clienteAutenticado(cliente, credenciales)) {
      return errorOauth("invalid_client", "El cliente no se pudo autenticar.", 401);
    }
    await revocarToken(prisma, { token: cuerpo.token, cliente });
    return jsonAbierto({});
  } catch (e) {
    console.error("[oauth] revocación falló:", e);
    return errorOauth("server_error", "No se pudo revocar el token.", 500);
  }
}

export async function OPTIONS() {
  if (!mcpHabilitado()) return noEncontrado();
  return preflight();
}
