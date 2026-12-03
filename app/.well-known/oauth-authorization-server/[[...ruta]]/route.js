// app/.well-known/oauth-authorization-server/[[...ruta]]/route.js
//
// METADATOS DEL SERVIDOR DE AUTORIZACIÓN (RFC 8414). El ERP es su propio
// servidor de autorización. Contesta también con un camino detrás, por los
// clientes que lo arman a partir del emisor.

import { mcpHabilitado } from "@/lib/mcp/config";
import { metadatosDelServidor } from "@/lib/mcp/metadatos";
import { jsonAbierto, noEncontrado, preflight } from "@/lib/mcp/http";

export const dynamic = "force-dynamic";

export async function GET() {
  if (!mcpHabilitado()) return noEncontrado();
  return jsonAbierto(metadatosDelServidor());
}

export async function OPTIONS() {
  if (!mcpHabilitado()) return noEncontrado();
  return preflight();
}
