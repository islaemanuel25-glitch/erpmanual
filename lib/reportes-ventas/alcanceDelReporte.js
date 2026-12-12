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

import { resolveVistaOperativa, getGrupoIdDeLocal, getLocalIdsDeGrupo } from "@/lib/grupos";
import { getContextoActivo } from "@/lib/contexto";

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

/**
 * TODOS los locales, solo para un administrador: los de su grupo efectivo, que
 * es lo mismo que la vista global de `resolveVistaOperativa`
 * (`getLocalIdsDeGrupo`). Un no administrador recibe el mismo 403 que con un
 * local ajeno.
 *
 * @returns {Promise<{ ok:true, localIds:number[] } | { ok:false, status:number, cuerpo:object }>}
 */
export async function todosLosLocalesDelReporte(req, session) {
  if (!session.esAdmin) return rechazo(403, "Local fuera de tu alcance.");
  const grupoEfectivo = await grupoEfectivoDelAdmin(req, session);
  if (!grupoEfectivo) return rechazo(409, "Seleccioná un local para saber de qué grupo son todos.", { needsContexto: true });
  const localIds = await getLocalIdsDeGrupo(grupoEfectivo);
  if (!localIds.length) return rechazo(404, "El grupo no tiene locales.");
  return { ok: true, localIds };
}
