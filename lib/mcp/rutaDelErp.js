// lib/mcp/rutaDelErp.js
//
// CORRER UNA RUTA DEL ERP COMO EL USUARIO DUEÑO DEL TOKEN.
//
// ── POR QUÉ ASÍ Y NO REESCRIBIENDO LAS CONSULTAS ───────────────────────────
//
// Cada herramienta del MCP contesta lo mismo que una pantalla del ERP. La forma
// de que eso sea verdad por construcción —y no por haberlo copiado bien— es que
// la herramienta llame a LA MISMA ruta que llama la pantalla, adentro del
// servidor, sin red: el mismo chequeo de permiso (`checkPerm`, `requirePerm`),
// la misma resolución de local y grupo (`resolveLocalAndGrupo`, `resolveScope`,
// `resolveVistaOperativa`), las mismas reglas de visibilidad y el mismo cálculo.
// Ninguna regla de negocio se escribe dos veces y ningún módulo se toca.
//
// ── QUÉ SESIÓN VE LA RUTA ──────────────────────────────────────────────────
//
// La de la cuenta, armada con `payloadDeSesion` sobre el usuario LEÍDO RECIÉN
// de la base —el mismo payload que firma el login y que el proxy renueva—, así
// que los permisos son los de hoy y no los del día que se conectó el chat.
// Nunca hay operador por PIN, y nunca hay grupo activo: el grupo sale del local,
// que es del usuario. El token firmado vive solo en memoria, dentro de este
// pedido, y no sale del servidor.
//
// El LOCAL es la cookie de contexto que escribe la ruta `contexto-activo/set`,
// que es la que decide qué ubicaciones puede elegir cada usuario: un no
// administrador solo la suya. Se le pregunta a ella (`elegirUbicacion`) y no a
// una copia de su regla.

import { NextRequest } from "next/server";
import { SesionCookie, firmarTokenDeSesion } from "@/lib/auth";
import { ContextoActivoCookie } from "@/lib/contexto";
import { payloadDeSesion } from "@/lib/sesionCuenta";
import { esAdminPorPermisos } from "@/lib/rbac/permisosSesion";
import { conAuditoriaPropia } from "@/lib/auditoria/contexto";
import { POST as elegirContexto } from "@/app/api/contexto-activo/set/route";

/** Lo que dice la columna `origen` de la Bitácora para lo que hizo el MCP. */
export const ORIGEN_MCP = "MCP";

/**
 * La sesión que ve una ruta, sin pasar por una ruta: para contestar "sin
 * permiso" ANTES de correr una herramienta de escritura. Mismo payload y mismo
 * cálculo de administrador que `getUsuarioSession`; sin operador por PIN, que
 * el MCP nunca tiene. La ruta lo vuelve a revisar igual.
 */
export function sesionDelUsuario(usuario) {
  const payload = payloadDeSesion(usuario);
  return { ...payload, esAdmin: esAdminPorPermisos(payload.permisos) };
}

/** La cabecera `cookie` de la sesión del usuario, con el local si lo hay. */
export function cookiesDelUsuario(usuario, contexto = null) {
  const token = firmarTokenDeSesion(payloadDeSesion(usuario));
  const partes = [`${SesionCookie.nombre}=${encodeURIComponent(token)}`];
  if (contexto) partes.push(`${ContextoActivoCookie.nombre}=${encodeURIComponent(JSON.stringify(contexto))}`);
  return partes.join("; ");
}

/** Un pedido a una ruta del ERP, hecho como el usuario. */
export function pedidoComoElUsuario({ usuario, origen, ruta, parametros = {}, contexto = null, metodo = "GET", cuerpo }) {
  const url = new URL(ruta, origen);
  for (const [k, v] of Object.entries(parametros)) {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  }
  const headers = { cookie: cookiesDelUsuario(usuario, contexto) };
  if (cuerpo !== undefined) headers["content-type"] = "application/json";
  return new NextRequest(url, {
    method: metodo,
    headers,
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  });
}

/**
 * Corre el handler de una ruta y devuelve su estado y su JSON.
 *
 * Cada ruta corre con su propio contexto de auditoría (`conAuditoriaPropia`):
 * la ruta lo siembra con el usuario al pedir la sesión —`getUsuarioSession`—, y
 * la Bitácora la escribe con ESE autor al terminar el pedido del MCP. Es lo que
 * hace que un cambio hecho desde el chat quede a nombre de quien autorizó, como
 * si lo hubiera hecho desde la pantalla.
 */
export async function llamarRuta(handler, pedido, params, { motivo = null, operacionDePrecio = null, prueba = null, operacionId = null, operacionPendiente = null } = {}) {
  // Y con el origen MCP: la fila de la Bitácora dice que entró por el chat.
  // Con el motivo que dio el usuario, si la herramienta lo pasa. Y con la
  // operación de un deshacer de precios (`deshacer_cambio_precio`), que el
  // editor de producto declara a la historia del precio en vez de una propia.
  // Y con la captura de la sesión de prueba en curso, si la hay
  // (`lib/mcp/pruebaErp.js`): lo que esta ruta escriba queda anotado en ella.
  const res = await conAuditoriaPropia(() => handler(pedido, params ? { params: Promise.resolve(params) } : undefined), {
    origen: ORIGEN_MCP,
    motivo,
    operacionDePrecio,
    prueba,
    // La fila de la Bitácora de la herramienta que agrupa varias rutas.
    operacionId,
    // O la misma fila sin escribir, para que la escriba la ruta adentro de
    // su transacción (`escribirOperacionPendiente`).
    operacionPendiente,
  });
  let datos = null;
  try {
    datos = await res.json();
  } catch {
    datos = null;
  }
  return { status: res.status, datos };
}

/**
 * Elige el local con el que va a correr la consulta, con la regla del ERP.
 * @returns {{ ok:true, contexto:{localId, esDeposito}, nombre } | { ok:false, status, error }}
 */
export async function elegirUbicacion({ usuario, origen, localId }) {
  const pedido = pedidoComoElUsuario({
    usuario,
    origen,
    ruta: "/api/contexto-activo/set",
    metodo: "POST",
    cuerpo: { localId: Number(localId) },
  });
  const { status, datos } = await llamarRuta(elegirContexto, pedido);
  if (status !== 200 || !datos?.ok) {
    return { ok: false, status, error: datos?.error || "No se pudo elegir el local." };
  }
  return { ok: true, contexto: { localId: datos.localId, esDeposito: datos.esDeposito === true }, nombre: datos.nombre };
}
