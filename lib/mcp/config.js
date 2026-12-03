// lib/mcp/config.js
//
// LA CONFIGURACIÓN DEL SERVIDOR MCP, LEÍDA DEL AMBIENTE Y DEFINIDA UNA VEZ.
//
// Puro, sin imports de servidor: lo leen las rutas, la pantalla de
// consentimiento y los candados.
//
// ── EL INTERRUPTOR ─────────────────────────────────────────────────────────
//
// `MCP_HABILITADO` apagado —que es lo que pasa si no está— hace que TODAS las
// rutas nuevas contesten 404: el MCP, el OAuth, los `.well-known` y la pantalla
// de consentimiento. Solo "1" o "true" lo prenden; cualquier otra cosa, no.
//
// ── POR QUÉ HAY DIRECCIONES CON VALOR POR DEFECTO ──────────────────────────
//
// El emisor y el recurso son públicos —son la URL del ERP—, no secretos. Van con
// el valor de producción por defecto y se pueden pisar por variable de entorno
// para probar en otra máquina. Ningún secreto vive acá: los tokens son
// aleatorios y se guardan hasheados, así que no hace falta ninguna clave.

const PRODUCCION = "https://operix.cloud";

/** ¿Está prendido el MCP? Apagado por defecto. */
export function mcpHabilitado(env = process.env) {
  const v = String(env.MCP_HABILITADO ?? "").trim().toLowerCase();
  return v === "1" || v === "true";
}

const sinBarraFinal = (s) => String(s).replace(/\/+$/, "");

/** El emisor OAuth: la raíz del ERP. */
export function emisorOauth(env = process.env) {
  return sinBarraFinal(env.MCP_EMISOR || PRODUCCION);
}

/** El recurso protegido, que es también la audiencia de los tokens. */
export function recursoMcp(env = process.env) {
  return sinBarraFinal(env.MCP_RECURSO || `${emisorOauth(env)}/api/mcp`);
}

/** Los vencimientos, en segundos. Fijados por la decisión de la tanda. */
export const VIGENCIA = Object.freeze({
  CODIGO: 60,
  ACCESO: 60 * 60,
  REFRESCO: 60 * 60 * 24 * 30,
});

/**
 * Los alcances. En esta tanda hay uno solo, de lectura; la escritura entra en la
 * siguiente con su propio alcance, así una conexión vieja no la gana sola.
 */
export const ALCANCE_LECTURA = "erp.lectura";
export const ALCANCES_SOPORTADOS = Object.freeze([ALCANCE_LECTURA]);

/** Las direcciones de los endpoints, derivadas del emisor. */
export function endpointsOauth(env = process.env) {
  const e = emisorOauth(env);
  return {
    authorization_endpoint: `${e}/api/oauth/authorize`,
    token_endpoint: `${e}/api/oauth/token`,
    registration_endpoint: `${e}/api/oauth/register`,
    revocation_endpoint: `${e}/api/oauth/revoke`,
  };
}
