// lib/mcp/marcaPruebas.js
//
// EL MCP DEL ERP DE PRUEBAS SE PRESENTA COMO TAL EN CADA RESPUESTA.
//
// El de pruebas (https://pruebas.operix.cloud/api/mcp) y el real tienen las
// mismas herramientas, los mismos usuarios y datos que se parecen como dos
// gotas de agua. Si el chat los confunde, le dice al usuario que cambió un
// precio que no cambió —o, peor, cree estar probando cuando está en el real—.
// Por eso con `ENTORNO=pruebas` las instrucciones del servidor y TODAS las
// respuestas empiezan con `MARCA_ENTORNO_PRUEBAS`.
//
// ── POR QUÉ SE MARCA EL CUERPO JSON-RPC Y NO CADA HERRAMIENTA ─────────────
//
// Marcar en `resultadoDeHerramienta` dejaba afuera lo que el SDK contesta solo
// —un argumento que no valida, una herramienta que no existe— y los errores
// que arma la ruta. El cuerpo JSON-RPC es por donde pasa todo, así que se marca
// ahí, en un solo lugar: lo que no pase por acá no llega al chat.
//
// En producción no toca nada: sin `ENTORNO=pruebas` la respuesta sale tal cual,
// sin leerla.

import { MARCA_ENTORNO_PRUEBAS, esEntornoPruebas } from "@/lib/config/entorno";

/** El texto con la marca adelante, una sola vez. */
export function conMarca(texto) {
  const t = String(texto ?? "");
  return t.startsWith(MARCA_ENTORNO_PRUEBAS) ? t : `${MARCA_ENTORNO_PRUEBAS}\n\n${t}`;
}

function marcarResultado(result) {
  if (!result || typeof result !== "object") return result;
  const r = { ...result };
  // `initialize`: las instrucciones y el nombre con que el chat muestra el servidor.
  if (typeof r.instructions === "string") r.instructions = conMarca(r.instructions);
  if (r.serverInfo && typeof r.serverInfo === "object") {
    r.serverInfo = { ...r.serverInfo, title: "ERP Azul PRUEBAS" };
  }
  // `tools/call`: el primer contenido es el que empieza la respuesta.
  if (Array.isArray(r.content)) {
    const [primero, ...resto] = r.content;
    r.content =
      primero?.type === "text"
        ? [{ ...primero, text: conMarca(primero.text) }, ...resto]
        : [{ type: "text", text: MARCA_ENTORNO_PRUEBAS }, ...r.content];
  }
  return r;
}

function marcarMensaje(m) {
  if (!m || typeof m !== "object") return m;
  const out = { ...m };
  if ("result" in out) out.result = marcarResultado(out.result);
  if (out.error && typeof out.error === "object") out.error = { ...out.error, message: conMarca(out.error.message) };
  return out;
}

/** Un cuerpo JSON-RPC —un mensaje o un lote— con la marca en todo lo que el chat lee. */
export function marcarCuerpoJsonRpc(cuerpo) {
  return Array.isArray(cuerpo) ? cuerpo.map(marcarMensaje) : marcarMensaje(cuerpo);
}

/**
 * La respuesta HTTP del MCP, marcada si es el ERP de pruebas. Fuera de pruebas
 * devuelve la MISMA respuesta, sin leerla. Si el cuerpo no es JSON lo deja
 * como vino: no inventa una marca sobre algo que no sabe leer.
 */
export async function conMarcaDePruebas(res, env = process.env) {
  if (!esEntornoPruebas(env)) return res;
  if (!String(res.headers.get("content-type") || "").includes("application/json")) return res;
  const texto = await res.text();
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  let cuerpo;
  try {
    cuerpo = JSON.parse(texto);
  } catch {
    return new Response(texto, { status: res.status, headers });
  }
  return new Response(JSON.stringify(marcarCuerpoJsonRpc(cuerpo)), { status: res.status, headers });
}
