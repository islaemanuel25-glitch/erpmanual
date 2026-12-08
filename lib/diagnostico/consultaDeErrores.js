// lib/diagnostico/consultaDeErrores.js
//
// LOS ERRORES DEL SERVIDOR, AGRUPADOS POR HUELLA (2026-12-08).
//
// Lo que lee `consultar_errores_sistema`. El mismo error repetido cien veces
// es UNA línea con su cantidad, cuándo pasó la primera y la última vez, a
// quiénes les pasó y un ejemplo completo (el más reciente). Solo lectura.

/** Hasta cuántos grupos devuelve. */
export const MAX_GRUPOS = 50;

/**
 * Las condiciones de la consulta, con los filtros que vinieron. Los de la
 * empresa del administrador, y los que no tienen empresa (un pedido sin
 * sesión, el arranque): ésos no son de nadie y se marcan `sinEmpresa`.
 * Sin empresa no se ve nada de nadie.
 */
export function filtroDeErrores({ grupoId, desde, hasta, ruta = null, herramienta = null, origen = null }) {
  if (!Number.isInteger(grupoId)) throw new Error("consultarErrores necesita la empresa del usuario");
  return {
    OR: [{ grupoId }, { grupoId: null }],
    creadoEn: { gte: desde, lte: hasta },
    ...(ruta ? { ruta: { contains: String(ruta) } } : {}),
    ...(herramienta ? { herramienta: String(herramienta) } : {}),
    ...(origen ? { origen: String(origen) } : {}),
  };
}

export async function consultarErrores(db, { grupoId, desde, hasta, ruta = null, herramienta = null, origen = null, limite = 20 }) {
  const where = filtroDeErrores({ grupoId, desde, hasta, ruta, herramienta, origen });
  const tope = Math.min(Math.max(1, Number(limite) || 20), MAX_GRUPOS);
  const [total, grupos] = await Promise.all([
    db.errorDelSistema.count({ where }),
    db.errorDelSistema.groupBy({
      by: ["huella"],
      where,
      _count: { _all: true },
      _min: { creadoEn: true },
      _max: { creadoEn: true, id: true },
    }),
  ]);
  const ordenados = grupos.sort((a, b) => b._count._all - a._count._all || b._max.creadoEn - a._max.creadoEn).slice(0, tope);
  const ejemplos = ordenados.length
    ? await db.errorDelSistema.findMany({ where: { id: { in: ordenados.map((g) => g._max.id) } } })
    : [];
  const ejemploPorHuella = new Map(ejemplos.map((e) => [e.huella, e]));
  // A quiénes les pasó: los usuarios distintos de cada grupo, en el período.
  const afectados = ordenados.length
    ? await db.errorDelSistema.findMany({
        where: { ...where, huella: { in: ordenados.map((g) => g.huella) }, usuarioId: { not: null } },
        distinct: ["huella", "usuarioId"],
        select: { huella: true, usuarioId: true },
      })
    : [];
  const ids = [...new Set(afectados.map((a) => a.usuarioId))];
  const nombres = new Map((ids.length ? await db.usuario.findMany({ where: { id: { in: ids } }, select: { id: true, nombre: true } }) : []).map((u) => [u.id, u.nombre]));
  return {
    total,
    grupos: grupos.length,
    mostrados: ordenados.length,
    errores: ordenados.map((g) => {
      const e = ejemploPorHuella.get(g.huella);
      return {
        huella: g.huella,
        cantidad: g._count._all,
        primeraVez: g._min.creadoEn.toISOString(),
        ultimaVez: g._max.creadoEn.toISOString(),
        usuariosAfectados: afectados.filter((a) => a.huella === g.huella).map((a) => ({ id: a.usuarioId, nombre: nombres.get(a.usuarioId) ?? null })),
        ejemplo: e
          ? {
              id: e.id,
              cuando: e.creadoEn.toISOString(),
              origen: e.origen,
              ruta: e.ruta,
              herramienta: e.herramienta,
              metodo: e.metodo,
              usuarioId: e.usuarioId,
              sinEmpresa: e.grupoId === null,
              operacionId: e.operacionId,
              tipo: e.tipo,
              mensaje: e.mensaje,
              pila: e.pila,
            }
          : null,
      };
    }),
  };
}
