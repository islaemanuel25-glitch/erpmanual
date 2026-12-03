// app/.well-known/oauth-protected-resource/[[...ruta]]/route.js
//
// METADATOS DEL RECURSO PROTEGIDO (RFC 9728).
//
// Contesta en la raíz y con el camino del recurso detrás
// (`/.well-known/oauth-protected-resource/api/mcp`), que es donde lo busca un
// cliente que sigue el RFC al pie de la letra. Los dos dicen lo mismo.

import { mcpHabilitado } from "@/lib/mcp/config";
import { metadatosDelRecurso } from "@/lib/mcp/metadatos";
import { jsonAbierto, noEncontrado, preflight } from "@/lib/mcp/http";

export const dynamic = "force-dynamic";

export async function GET() {
  if (!mcpHabilitado()) return noEncontrado();
  return jsonAbierto(metadatosDelRecurso());
}

export async function OPTIONS() {
  if (!mcpHabilitado()) return noEncontrado();
  return preflight();
}
