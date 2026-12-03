// lib/mcp/volverTrasLogin.js
//
// A DÓNDE VOLVER DESPUÉS DEL LOGIN, CUANDO SE LLEGÓ DESDE LA CONEXIÓN DE UN CHAT.
//
// El paso de autorización del MCP manda al login de siempre con
// `?volver=/api/oauth/authorize?...` cuando no hay sesión. El login, al entrar,
// vuelve ahí. Solo ahí: cualquier otro destino se ignora y el login sigue
// yendo a la portada como siempre. Aceptar cualquier dirección convertiría al
// login en una redirección abierta para mandar a la gente a otra página después
// de poner su contraseña.
//
// Puro y sin imports: lo usa la pantalla de login, del lado del navegador.

const DESTINO_PERMITIDO = "/api/oauth/authorize";

/**
 * @param {string} busqueda el `location.search` del login
 * @returns {string|null} la ruta relativa a la que volver, o null
 */
export function destinoTrasLogin(busqueda) {
  let volver;
  try {
    volver = new URLSearchParams(String(busqueda || "")).get("volver");
  } catch {
    return null;
  }
  if (!volver || !volver.startsWith("/") || volver.startsWith("//")) return null;
  let u;
  try {
    u = new URL(volver, "http://erp.invalid");
  } catch {
    return null;
  }
  if (u.origin !== "http://erp.invalid" || u.pathname !== DESTINO_PERMITIDO) return null;
  return `${u.pathname}${u.search}`;
}
