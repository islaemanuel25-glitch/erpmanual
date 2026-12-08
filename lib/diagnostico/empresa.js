// lib/diagnostico/empresa.js
//
// DE QUÉ EMPRESA ES UN USUARIO, PARA LOS REGISTROS DE DIAGNÓSTICO (2026-12-08).
//
// La empresa del ERP es el `Grupo`: sus locales (GrupoLocal) y sus depósitos
// (GrupoDeposito). El usuario no la guarda: guarda su ubicación, y la empresa
// sale de ella, igual que en `getGrupoIdDeLocal` de `lib/grupos.js`. Ésta
// recibe el cliente porque los registros y los candados no usan el global.

/** La empresa de una ubicación, o null si no está en ninguna. */
export async function empresaDeLaUbicacion(db, localId) {
  if (!Number.isInteger(localId)) return null;
  const local = await db.grupoLocal.findFirst({ where: { localId }, select: { grupoId: true } });
  if (local) return local.grupoId;
  const deposito = await db.grupoDeposito.findFirst({ where: { localId }, select: { grupoId: true } });
  return deposito?.grupoId ?? null;
}

/** La empresa de un usuario por su ubicación, o null si no se sabe. */
export async function empresaDelUsuario(db, usuarioId) {
  const id = Number(usuarioId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const u = await db.usuario.findUnique({ where: { id }, select: { localId: true } });
  return empresaDeLaUbicacion(db, u?.localId ?? null);
}
