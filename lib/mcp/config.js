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

/**
 * LA RAÍZ DE LOS ENLACES QUE DEVUELVE EL MCP: la pública del ERP, la misma del
 * emisor OAuth (operix.cloud). Nunca el host del pedido: adentro del contenedor
 * es su nombre interno (https://49de2beb6774:3000/), que no abre en ningún
 * teléfono. Un solo lugar: `correrHerramienta` la pasa a cada herramienta como
 * `ctx.raizPublica`, y ninguna arma un enlace con otra cosa
 * (`lib/mcp/enlacesPublicos.test.mjs`).
 */
export function raizPublicaDelErp(env = process.env) {
  return emisorOauth(env);
}

/** El recurso protegido, que es también la audiencia de los tokens. */
export function recursoMcp(env = process.env) {
  return sinBarraFinal(env.MCP_RECURSO || `${emisorOauth(env)}/api/mcp`);
}

/**
 * ¿Están prendidas las herramientas que escriben? Apagado por defecto, con la
 * misma regla que `MCP_HABILITADO`. Apagado, no se listan, no se pueden llamar
 * y el alcance de escritura no se ofrece ni se concede.
 */
export function mcpEscrituraHabilitada(env = process.env) {
  const v = String(env.MCP_ESCRITURA ?? "").trim().toLowerCase();
  return v === "1" || v === "true";
}

/** Los vencimientos, en segundos. Fijados por la decisión de la tanda. */
export const VIGENCIA = Object.freeze({
  CODIGO: 60,
  ACCESO: 60 * 60,
  REFRESCO: 60 * 60 * 24 * 30,
  // Lo que vale el id de una previsualización de un cambio masivo.
  CONFIRMACION: 10 * 60,
});

/**
 * Los alcances.
 *
 * ── POR QUÉ SE ESCRIBEN CON PUNTO Y NO CON DOS PUNTOS ──────────────────────
 *
 * Las conexiones de la primera tanda ya tienen tokens con `erp.lectura`. Si el
 * nombre cambiara, esos tokens dejarían de valer y habría que reconectar todo
 * para nada. Se acepta también `erp:lectura` y `erp:escritura` al pedirlos
 * (`alcancePedido`), pero lo que se guarda y se publica es con punto.
 *
 * La escritura INCLUYE la lectura: quien autorizó cambiar precios no tiene que
 * autorizar aparte consultarlos. Una conexión vieja, de lectura, no gana la
 * escritura sola: el refresco conserva el alcance con que se autorizó.
 */
export const ALCANCE_LECTURA = "erp.lectura";
export const ALCANCE_ESCRITURA = "erp.escritura";

/**
 * LO QUE ELIGE EL USUARIO EN LA PANTALLA DE CONSENTIMIENTO (2026-12-04): solo
 * consultar, o consultar y editar. Qué se ofrece y qué se concede lo decide
 * `oauth.js` (`opcionesDeAlcance`, `alcanceOtorgado`); vive acá porque la
 * pantalla, que corre en el navegador, también lo lee.
 */
export const ELECCION_DE_ALCANCE = Object.freeze({
  CONSULTAR: "consultar",
  EDITAR: "editar",
});

/** Los alcances que hoy se ofrecen: la escritura solo con su interruptor. */
export function alcancesSoportados(env = process.env) {
  return mcpEscrituraHabilitada(env) ? [ALCANCE_LECTURA, ALCANCE_ESCRITURA] : [ALCANCE_LECTURA];
}

/** ¿Un alcance guardado (separado por espacios) incluye este? */
export function tieneAlcance(alcanceGuardado, alcance) {
  return String(alcanceGuardado ?? "").split(/\s+/).includes(alcance);
}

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
