// lib/precios/filaDelDeposito.js
//
// LO QUE HAY QUE LEER DEL DEPÓSITO PARA SABER LA REGLA DE UN LOCAL QUE LO SIGUE.
//
// El % del depósito está en la ficha, que quien muestra un producto ya tiene. El
// recargo fijo por unidad no: vive en la fila del depósito. Sin leerla, un local
// que lo sigue se mostraría con el % de la ficha.
//
// La regla en sí la contesta `reglaQueVale` (`reglaDeLaUbicacion.js`).

import { getDepositoIdDeGrupo } from "../visibilidad.js";
import { localPropietarioDelCosto } from "../productos/propiedadCosto.js";
import { SELECT_FICHA_PARA_UBICACION, SELECT_REGLA, filaNuevaDeUbicacion } from "./reglaDeLaUbicacion.js";

/** Los productos del depósito: los que él creó y los que no tienen creador. */
export const productoDelDepositoWhere = (depositoLocalId) => ({
  OR: [{ creadoEnLocalId: null }, { creadoEnLocalId: Number(depositoLocalId) }],
});

/**
 * Las filas del depósito que van por recargo fijo, por producto. Las que no están
 * van por %, que es el de la ficha.
 *
 * @param db  cliente Prisma o transacción.
 * @param {number} p.grupoId
 * @param {number|null} [p.depositoLocalId]  si ya se sabe, se ahorra la consulta.
 * @param {number[]|null} [p.baseIds]  limitarlo a estos productos.
 * @returns {Promise<Map<number, object>>} baseId → fila (`SELECT_REGLA`).
 */
export async function recargosDelDeposito(db, { grupoId, depositoLocalId, baseIds = null }) {
  const deposito = depositoLocalId === undefined ? await getDepositoIdDeGrupo(grupoId, db) : depositoLocalId;
  if (!deposito || baseIds?.length === 0) return new Map();
  const filas = await db.productoLocal.findMany({
    where: {
      localId: Number(deposito),
      reglaPrecio: "RECARGO_FIJO_UNIDAD",
      ...(baseIds ? { baseId: { in: baseIds } } : {}),
      base: { grupoId, ...productoDelDepositoWhere(deposito) },
    },
    select: { baseId: true, ...SELECT_REGLA },
  });
  return new Map(filas.map((f) => [f.baseId, f]));
}

/**
 * Las filas nuevas de varios productos en varias ubicaciones, listas para
 * insertar. Lee la del dueño de cada uno, que da el precio de quien lo sigue; qué
 * lleva cada fila lo decide `filaNuevaDeUbicacion`.
 *
 * @param db  cliente Prisma o transacción.
 * @param {number[]} p.localIds
 * @param {object[]} p.fichas  con `SELECT_FICHA_PARA_UBICACION` y, si no viene
 *        `activo`, el de cada ficha.
 * @param {number|null} p.depositoLocalId  el depósito del grupo.
 */
export async function filasNuevasDeUbicaciones(db, { localIds, fichas, depositoLocalId, activo }) {
  const duenoDe = (f) => localPropietarioDelCosto(f.creadoEnLocalId, depositoLocalId);
  const duenos = [...new Set(fichas.map(duenoDe).filter((id) => id != null))];
  const filas = duenos.length
    ? await db.productoLocal.findMany({
        where: { localId: { in: duenos }, baseId: { in: fichas.map((f) => f.id) } },
        select: { localId: true, baseId: true, precio_venta: true },
      })
    : [];
  const porUbicacion = new Map(filas.map((f) => [`${f.localId}:${f.baseId}`, f]));
  return localIds.flatMap((localId) =>
    fichas.map((ficha) => {
      const duenoLocalId = duenoDe(ficha);
      return filaNuevaDeUbicacion({
        ficha,
        localId,
        duenoLocalId,
        duena: porUbicacion.get(`${duenoLocalId}:${ficha.id}`) ?? null,
        activo: activo ?? ficha.activo,
      });
    })
  );
}

/** Las de estos productos en UNA ubicación, activas, leyendo sus fichas. */
export async function filasNuevasEnElLocal(db, { localId, baseIds }) {
  const fichas = await db.productoBase.findMany({
    where: { id: { in: baseIds } },
    select: { ...SELECT_FICHA_PARA_UBICACION, grupoId: true },
  });
  const depositoLocalId = await getDepositoIdDeGrupo(fichas[0]?.grupoId, db);
  return filasNuevasDeUbicaciones(db, { localIds: [Number(localId)], fichas, depositoLocalId, activo: true });
}
