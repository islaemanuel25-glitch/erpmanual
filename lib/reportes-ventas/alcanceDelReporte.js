// lib/reportes-ventas/alcanceDelReporte.js
//
// QUÉ LOCALES PUEDE VER QUIEN PIDE UN REPORTE DE VENTAS.
//
// Se sacó TAL CUAL de `app/api/reportes-ventas/general/route.js` el
// 2026-12-12, cuando la ruta de ventas por medio de pago
// (`app/api/reportes-ventas/medio-pago`) necesitó la misma regla: dos copias
// de un alcance no se rompen el día que se escriben, se rompen el día que una
// se afloja y la otra no.
//
// Scope estricto por UBICACIÓN. Nunca queda sin filtro (antes: admin sin
// localId veía TODOS los grupos).
//  - No-admin: SIEMPRE su local; localId ajeno por query → 403.
//  - Admin con qLocal: debe ser un local de SU grupo activo → filtra por él.
//  - Admin sin qLocal: contexto (vista global explícita = todo el grupo;
//    contexto de un local = ese local; sin contexto → 409).

import { resolveVistaOperativa, getGrupoIdDeLocal } from "@/lib/grupos";
import { getContextoActivo, ContextoActivoCookie } from "@/lib/contexto";
import { GET as opcionesDeUbicacion } from "@/app/api/locales/opciones/route";

const rechazo = (status, error, extra = {}) => ({ ok: false, status, cuerpo: { ok: false, error, ...extra } });

/**
 * Grupo EFECTIVO del admin: su grupo activo (cookie erpazul_grupo_activo) o,
 * si no está seteado, el grupo del LOCAL DEL CONTEXTO ACTIVO (misma fuente de
 * verdad que resolveVistaOperativa, ver lib/grupos.js). Se deriva del CONTEXTO
 * del admin, NO del local solicitado, para que no pueda consultar otro grupo
 * pasando otro localId.
 */
async function grupoEfectivoDelAdmin(req, session) {
  let grupoEfectivo = Number(session.grupoId) || 0;
  if (!grupoEfectivo) {
    const ctx = getContextoActivo(req, session);
    if (ctx?.localId) grupoEfectivo = (await getGrupoIdDeLocal(ctx.localId)) || 0;
  }
  return grupoEfectivo;
}

/**
 * El `localId` del `where` de Venta: un id o `{ in: [...] }`.
 *
 * @returns {Promise<{ ok:true, localId:number|{in:number[]} } | { ok:false, status:number, cuerpo:object }>}
 *   `cuerpo` es el JSON que la ruta contesta, tal como lo contestaba antes.
 */
export async function localDelReporte(req, session, localIdParam) {
  const qLocal = Number(localIdParam) || 0;
  if (!session.esAdmin) {
    const propio = Number(session.localId) || 0;
    if (!propio) return rechazo(403, "Sin alcance autorizado.");
    if (qLocal && qLocal !== propio) return rechazo(403, "Local fuera de tu alcance.");
    return { ok: true, localId: propio };
  }
  if (qLocal) {
    // El local pedido debe pertenecer al grupo efectivo.
    const gLocal = await getGrupoIdDeLocal(qLocal);
    const grupoEfectivo = await grupoEfectivoDelAdmin(req, session);
    if (!grupoEfectivo || !gLocal || gLocal !== grupoEfectivo) return rechazo(403, "Local fuera de tu grupo activo.");
    return { ok: true, localId: qLocal };
  }
  const vista = await resolveVistaOperativa(req);
  if (vista.error) return rechazo(vista.status, vista.error, { needsContexto: vista.needsContexto });
  return { ok: true, localId: vista.modo === "GLOBAL" ? { in: vista.localIds } : vista.localId };
}

/** El mismo pedido, parado en otra ubicación: la cookie de contexto que escribe `contexto-activo/set`. */
function pedidoEnUbicacion(req, u) {
  const otras = (req.headers.get("cookie") || "")
    .split(";")
    .map((c) => c.trim())
    .filter((c) => c && !c.startsWith(`${ContextoActivoCookie.nombre}=`));
  const contexto = `${ContextoActivoCookie.nombre}=${encodeURIComponent(JSON.stringify({ localId: u.id, esDeposito: u.esDeposito === true }))}`;
  const headers = new Headers(req.headers);
  headers.set("cookie", [...otras, contexto].join("; "));
  return new Request(req.url, { headers });
}

/**
 * TODOS los locales que quien pide VE en Reportes de ventas (2026-12-12).
 *
 * Sin criterio propio: las candidatas son las del selector de local
 * (`/api/locales/opciones`, la lista que también recorre el MCP), y cada una
 * entra solo si `localDelReporte` —la regla del reporte— la deja pasar parado
 * en ella, como si el usuario la eligiera en la pantalla. Un administrador sin
 * local fijo ve todas las ubicaciones, de todos los grupos; uno con local fijo
 * o con grupo activo, las de su grupo. Un no administrador, la suya.
 *
 * Antes era el grupo efectivo del administrador, y un administrador global
 * veía solo el grupo de su primera ubicación.
 *
 * @returns {Promise<{ ok:true, localIds:number[] } | { ok:false, status:number, cuerpo:object }>}
 */
export async function todosLosLocalesDelReporte(req, session) {
  if (!session.esAdmin) {
    const propio = await localDelReporte(req, session, null);
    return propio.ok ? { ok: true, localIds: [propio.localId] } : propio;
  }
  const res = await opcionesDeUbicacion(req);
  const opciones = await res.json().catch(() => null);
  if (res.status !== 200 || !opciones?.ok) return rechazo(res.status === 200 ? 500 : res.status, opciones?.error || "No se pudieron leer las ubicaciones.");
  const localIds = [];
  for (const u of opciones.items || []) {
    const a = await localDelReporte(pedidoEnUbicacion(req, u), session, u.id);
    if (a.ok) localIds.push(u.id);
  }
  if (!localIds.length) return rechazo(404, "No hay ubicaciones para consultar.");
  return { ok: true, localIds: localIds.sort((a, b) => a - b) };
}
