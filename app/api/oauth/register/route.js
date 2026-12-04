// app/api/oauth/register/route.js
//
// REGISTRO DINÁMICO DE CLIENTES (RFC 7591).
//
// ChatGPT y Claude lo usan solos al conectar el ERP: cada conexión registra su
// cliente con sus `redirect_uri`. El registro no da acceso a nada: para tener un
// token, un usuario del ERP tiene que entrar con su contraseña y autorizar.

import prisma from "@/lib/prisma";
import { mcpHabilitado } from "@/lib/mcp/config";
import { validarRegistro } from "@/lib/mcp/oauth";
import { registrarCliente } from "@/lib/mcp/oauthServidor";
import { errorOauth, jsonAbierto, noEncontrado, preflight } from "@/lib/mcp/http";
import { frenarSiExcede } from "@/lib/mcp/limites";
import { limpiarSiToca } from "@/lib/mcp/limpieza";

export const dynamic = "force-dynamic";

export async function POST(req) {
  if (!mcpHabilitado()) return noEncontrado();
  const frenado = frenarSiExcede(req, "registro");
  if (frenado) return frenado;
  limpiarSiToca(prisma);
  try {
    let cuerpo;
    try {
      cuerpo = await req.json();
    } catch {
      return errorOauth("invalid_client_metadata", "El cuerpo tiene que ser JSON.");
    }
    const v = validarRegistro(cuerpo);
    if (!v.ok) return errorOauth(v.error, v.descripcion);

    const { cliente, secreto } = await registrarCliente(prisma, v.datos);
    return jsonAbierto(
      {
        client_id: cliente.clientId,
        ...(secreto ? { client_secret: secreto, client_secret_expires_at: 0 } : {}),
        client_id_issued_at: Math.floor(cliente.creadoEn.getTime() / 1000),
        client_name: cliente.nombre,
        redirect_uris: cliente.redirectUris,
        token_endpoint_auth_method: cliente.metodoAutenticacion,
        grant_types: v.datos.grantTypes,
        response_types: ["code"],
      },
      201
    );
  } catch (e) {
    console.error("[oauth] registro falló:", e);
    return errorOauth("server_error", "No se pudo registrar el cliente.", 500);
  }
}

export async function OPTIONS() {
  if (!mcpHabilitado()) return noEncontrado();
  return preflight();
}
