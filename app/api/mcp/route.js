// app/api/mcp/route.js
//
// EL SERVIDOR MCP DEL ERP: https://operix.cloud/api/mcp
//
// Transporte Streamable HTTP, SIN ESTADO y con respuestas JSON: cada POST trae
// su token, se arma un servidor atado a ese usuario, contesta y se descarta.
// No hay stream de eventos del servidor, así que GET y DELETE contestan 405,
// que es lo que el protocolo prevé para un servidor sin sesiones.
//
// No usa la cookie de sesión: se autentica con el token Bearer del OAuth del
// ERP (`lib/mcp/oauthServidor.js`). El permiso lo pide CADA herramienta, con la
// misma ruta y el mismo chequeo que la pantalla equivalente.
//
// Con MCP_HABILITADO apagado contesta 404, como si no existiera.

import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import prisma from "@/lib/prisma";
import {
  ALCANCE_ESCRITURA,
  ALCANCE_LECTURA,
  mcpEscrituraHabilitada,
  mcpHabilitado,
  recursoMcp,
  tieneAlcance,
} from "@/lib/mcp/config";
import { tokenBearer } from "@/lib/mcp/oauth";
import { validarAcceso } from "@/lib/mcp/oauthServidor";
import { crearServidorMcp } from "@/lib/mcp/servidorMcp";
import { CABECERAS_CORS, jsonAbierto, noAutorizado, noEncontrado, preflight } from "@/lib/mcp/http";
import { conMarcaDePruebas } from "@/lib/mcp/marcaPruebas";

export const dynamic = "force-dynamic";

/** El usuario del token, o la respuesta de rechazo. */
async function autenticar(req) {
  const acceso = await validarAcceso(prisma, { token: tokenBearer(req.headers.get("authorization")), recurso: recursoMcp() });
  if (!acceso.ok) return { rechazo: noAutorizado(acceso.motivo) };
  if (!tieneAlcance(acceso.token.alcance, ALCANCE_LECTURA)) {
    return { rechazo: jsonAbierto({ error: "insufficient_scope", error_description: "El token no tiene el alcance de lectura." }, 403) };
  }
  return { acceso };
}

export async function POST(req) {
  if (!mcpHabilitado()) return noEncontrado();
  try {
    const { rechazo, acceso } = await autenticar(req);
    if (rechazo) return rechazo;

    const servidor = crearServidorMcp({
      // Escribe solo con el interruptor prendido Y un token autorizado para
      // escribir. Las conexiones de antes de la escritura quedan en lectura.
      puedeEscribir: mcpEscrituraHabilitada() && tieneAlcance(acceso.token.alcance, ALCANCE_ESCRITURA),
      usuario: acceso.usuario,
      clienteId: acceso.token.clienteId,
      // Solo para correr las rutas del ERP adentro de este proceso. Los
      // ENLACES que devuelven las herramientas NO salen de acá: adentro del
      // contenedor este host es el interno (https://49de2beb6774:3000). Salen
      // de `raizPublicaDelErp()` (lib/mcp/config.js), en un solo lugar.
      origen: new URL(req.url).origin,
      db: prisma,
    });
    const transporte = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await servidor.connect(transporte);
    const res = await transporte.handleRequest(req);
    const headers = new Headers(res.headers);
    for (const [k, v] of Object.entries(CABECERAS_CORS)) headers.set(k, v);
    // En el ERP de pruebas, todo lo que lee el chat empieza con la marca
    // (`lib/mcp/marcaPruebas.js`). En producción sale tal cual.
    return await conMarcaDePruebas(new Response(res.body, { status: res.status, headers }));
  } catch (e) {
    console.error("[mcp] POST /api/mcp falló:", e);
    return conMarcaDePruebas(
      jsonAbierto(
        { jsonrpc: "2.0", error: { code: -32603, message: "El servidor MCP del ERP falló al atender el pedido." }, id: null },
        500
      )
    );
  }
}

const sinStream = () =>
  conMarcaDePruebas(
    jsonAbierto(
      { jsonrpc: "2.0", error: { code: -32000, message: "Este servidor MCP no tiene sesiones: usá POST." }, id: null },
      405,
      { Allow: "POST, OPTIONS" }
    )
  );

export async function GET(req) {
  if (!mcpHabilitado()) return noEncontrado();
  const { rechazo } = await autenticar(req);
  return rechazo ?? sinStream();
}

export async function DELETE(req) {
  if (!mcpHabilitado()) return noEncontrado();
  const { rechazo } = await autenticar(req);
  return rechazo ?? sinStream();
}

export async function OPTIONS() {
  if (!mcpHabilitado()) return noEncontrado();
  return preflight();
}
