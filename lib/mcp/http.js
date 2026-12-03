// lib/mcp/http.js
//
// LAS RESPUESTAS HTTP COMUNES DEL MCP Y SU OAUTH.
//
// CORS abierto SOLO en los endpoints que se autentican con Bearer o con las
// credenciales del cliente —el MCP, el token, el registro, la revocación y los
// `.well-known`—: ninguno lee cookies, así que permitir cualquier origen no le
// presta la sesión de nadie a otra página. La autorización, que sí usa la
// sesión del navegador, no lleva CORS.

import { NextResponse } from "next/server";
import { emisorOauth, recursoMcp } from "@/lib/mcp/config";

export const CABECERAS_CORS = Object.freeze({
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, Mcp-Protocol-Version, Mcp-Session-Id, Last-Event-ID",
  "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id, Mcp-Protocol-Version",
});

const SIN_CACHE = { "Cache-Control": "no-store", Pragma: "no-cache" };

/** El 404 del interruptor apagado: igual que una ruta que no existe. */
export function noEncontrado() {
  return new NextResponse("Not Found", { status: 404 });
}

/** JSON con CORS y sin caché. */
export function jsonAbierto(cuerpo, status = 200, extra = {}) {
  return NextResponse.json(cuerpo, { status, headers: { ...CABECERAS_CORS, ...SIN_CACHE, ...extra } });
}

/** La respuesta a la consulta previa de CORS. */
export function preflight() {
  return new NextResponse(null, { status: 204, headers: CABECERAS_CORS });
}

/** Un error con la forma del RFC 6749 §5.2. */
export function errorOauth(error, descripcion, status = 400, extra = {}) {
  return jsonAbierto({ error, error_description: descripcion }, status, extra);
}

/** Dónde se describe el recurso protegido (RFC 9728), para el `WWW-Authenticate`. */
export function urlMetadatosDelRecurso(env = process.env) {
  const recurso = new URL(recursoMcp(env));
  return `${emisorOauth(env)}/.well-known/oauth-protected-resource${recurso.pathname === "/" ? "" : recurso.pathname}`;
}

/** El 401 del MCP: le dice al cliente dónde está el servidor de autorización. */
export function noAutorizado(motivo) {
  const desc = String(motivo || "Hace falta un token válido.").replace(/"/g, "'");
  return jsonAbierto({ error: "invalid_token", error_description: desc }, 401, {
    "WWW-Authenticate": `Bearer resource_metadata="${urlMetadatosDelRecurso()}", error="invalid_token", error_description="${desc}"`,
  });
}

/** El cuerpo de un pedido OAuth: form-urlencoded (lo normal) o JSON. */
export async function leerCuerpoOauth(req) {
  const tipo = req.headers.get("content-type") || "";
  try {
    if (tipo.includes("application/json")) {
      const j = await req.json();
      return j && typeof j === "object" ? j : {};
    }
    const texto = await req.text();
    return Object.fromEntries(new URLSearchParams(texto));
  } catch {
    return {};
  }
}
