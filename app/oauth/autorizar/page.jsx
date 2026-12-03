// app/oauth/autorizar/page.jsx
//
// La pantalla de consentimiento del MCP. Con MCP_HABILITADO apagado no existe
// (404). Los parámetros del pedido se leen acá, del lado del servidor, y viajan
// a la pantalla tal cual: ella no los valida, los reenvía a la ruta que sí.

import { notFound } from "next/navigation";
import { mcpHabilitado } from "@/lib/mcp/config";
import { parametrosDeAutorizacion } from "@/lib/mcp/autorizacion";
import ConsentimientoMcp from "@/components/mcp/ConsentimientoMcp";

export const dynamic = "force-dynamic";

export default async function AutorizarMcpPage({ searchParams }) {
  if (!mcpHabilitado()) notFound();
  const parametros = parametrosDeAutorizacion(await searchParams);
  return <ConsentimientoMcp parametros={parametros} />;
}
