// lib/mcp/metadatos.js
//
// LO QUE PUBLICAN LOS `.well-known`: cómo se descubre el OAuth del MCP.
//
// Puro. El chat pide primero el recurso protegido (RFC 9728), ahí lee quién es
// el servidor de autorización, y después pide los metadatos de ese servidor
// (RFC 8414) para saber dónde registrarse, autorizar y canjear.

import { alcancesSoportados, emisorOauth, endpointsOauth, recursoMcp } from "@/lib/mcp/config";
import { METODOS_DE_AUTENTICACION } from "@/lib/mcp/oauth";
import { esEntornoPruebas } from "@/lib/config/entorno";

export function metadatosDelRecurso(env = process.env) {
  return {
    resource: recursoMcp(env),
    authorization_servers: [emisorOauth(env)],
    scopes_supported: alcancesSoportados(env),
    bearer_methods_supported: ["header"],
    // El de pruebas se nombra distinto en la pantalla de conectores del chat.
    resource_name: esEntornoPruebas(env) ? "ERP Azul PRUEBAS" : "ERP Azul",
  };
}

export function metadatosDelServidor(env = process.env) {
  return {
    issuer: emisorOauth(env),
    ...endpointsOauth(env),
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: [...METODOS_DE_AUTENTICACION],
    revocation_endpoint_auth_methods_supported: [...METODOS_DE_AUTENTICACION],
    scopes_supported: alcancesSoportados(env),
    authorization_response_iss_parameter_supported: true,
  };
}
