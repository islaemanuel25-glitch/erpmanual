// lib/diagnostico/empresa.js
//
// DE QUÉ EMPRESA ES UN USUARIO, PARA LOS REGISTROS DE DIAGNÓSTICO (2026-12-08).
//
// La empresa del ERP es el `Grupo`: sus locales (GrupoLocal) y sus depósitos
// (GrupoDeposito). El usuario no la guarda: guarda su ubicación, y la empresa
// sale de ella, igual que en `getGrupoIdDeLocal` de `lib/grupos.js`. Ésta
// recibe el cliente porque los registros y los candados no usan el global.
//
// 2026-12-09: un administrador SIN ubicación —el de la cuenta principal— no
// tenía empresa y el diagnóstico le contestaba que no se sabía cuál, pidiendo
// un dato que ninguna herramienta aceptaba. Ahora `resolverEmpresa` decide.

/** La empresa de una ubicación, o null si no está en ninguna. */
export async function empresaDeLaUbicacion(db, localId) {
  if (!Number.isInteger(localId)) return null;
  const local = await db.grupoLocal.findFirst({ where: { localId }, select: { grupoId: true } });
  if (local) return local.grupoId;
  const deposito = await db.grupoDeposito.findFirst({ where: { localId }, select: { grupoId: true } });
  return deposito?.grupoId ?? null;
}

/**
 * TODAS las empresas de una ubicación. Un local está en una sola (GrupoLocal
 * tiene `localId` único), pero un depósito puede abastecer a varias.
 */
export async function empresasDeLaUbicacion(db, localId) {
  if (!Number.isInteger(localId)) return [];
  const [locales, depositos] = await Promise.all([
    db.grupoLocal.findMany({ where: { localId }, select: { grupoId: true } }),
    db.grupoDeposito.findMany({ where: { localId }, select: { grupoId: true } }),
  ]);
  return [...new Set([...locales, ...depositos].map((f) => f.grupoId))].sort((a, b) => a - b);
}

/**
 * Las empresas a las que llega un usuario, con la misma regla del ERP:
 *   · con ubicación, la de su ubicación (y nada más: un administrador con
 *     local no ve otra empresa por el diagnóstico);
 *   · administrador SIN ubicación, todas las que tienen alguna ubicación —es
 *     el que en la pantalla elige cualquier local (`contexto-activo/set`), y el
 *     MCP nunca tiene grupo activo que lo acote—;
 *   · cualquier otro, ninguna.
 */
export async function empresasDelUsuario(db, { localId = null, esAdmin = false } = {}) {
  if (Number.isInteger(localId)) return empresasDeLaUbicacion(db, localId);
  if (!esAdmin) return [];
  const [locales, depositos] = await Promise.all([
    db.grupoLocal.findMany({ distinct: ["grupoId"], select: { grupoId: true } }),
    db.grupoDeposito.findMany({ distinct: ["grupoId"], select: { grupoId: true } }),
  ]);
  return [...new Set([...locales, ...depositos].map((f) => f.grupoId))].sort((a, b) => a - b);
}

/** Por qué no se pudo elegir la empresa. */
export const MOTIVO_SIN_EMPRESA = Object.freeze({
  /** Pidió un local que no es de ninguna empresa a la que llega (o que no existe). */
  AJENA: "AJENA",
  /** Llega a varias y no dijo cuál (o el local que dio está en varias). */
  ELEGIR: "ELEGIR",
  /** No llega a ninguna. */
  NINGUNA: "NINGUNA",
});

/**
 * La empresa con la que trabaja el diagnóstico, en este orden:
 *   (a) un `localIdPedido` elige la empresa de ese local, si es una a la que
 *       el usuario llega; si no, AJENA, sin distinguir "de otra empresa" de "no
 *       existe" (no se revela nada de la otra);
 *   (b) sin él, si llega a UNA sola, ésa;
 *   (c) si llega a varias, ELEGIR; si a ninguna, NINGUNA.
 * El local solo elige la empresa: lo que se lee después es de toda ella.
 * @returns {Promise<{ grupoId:number } | { motivo:string }>}
 */
export async function resolverEmpresa(db, { localId = null, esAdmin = false, localIdPedido = null } = {}) {
  const alcance = await empresasDelUsuario(db, { localId, esAdmin });
  if (localIdPedido !== null && localIdPedido !== undefined) {
    const delLocal = (await empresasDeLaUbicacion(db, localIdPedido)).filter((g) => alcance.includes(g));
    if (delLocal.length === 1) return { grupoId: delLocal[0] };
    return { motivo: delLocal.length === 0 ? MOTIVO_SIN_EMPRESA.AJENA : MOTIVO_SIN_EMPRESA.ELEGIR };
  }
  if (alcance.length === 1) return { grupoId: alcance[0] };
  return { motivo: alcance.length === 0 ? MOTIVO_SIN_EMPRESA.NINGUNA : MOTIVO_SIN_EMPRESA.ELEGIR };
}

/** La empresa de un usuario por su ubicación, o null si no se sabe. */
export async function empresaDelUsuario(db, usuarioId) {
  const id = Number(usuarioId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const u = await db.usuario.findUnique({ where: { id }, select: { localId: true } });
  return empresaDeLaUbicacion(db, u?.localId ?? null);
}
