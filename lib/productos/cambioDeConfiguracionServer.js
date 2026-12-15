// lib/productos/cambioDeConfiguracionServer.js
//
// LEER, CAMBIAR Y DESHACER LA CONFIGURACIÓN OPERATIVA DE UN PRODUCTO, CONTRA
// LA BASE (2026-12-15). Lo que se decide está en `cambioDeConfiguracion.js`
// (puro); acá se arma la foto, se escribe en UNA transacción y se anota en la
// Bitácora en esa misma transacción, con el antes y el después de cada campo:
// eso es lo que lee el deshacer.
//
// Previsualizar y aplicar corren el MISMO plan. Al aplicar, adentro de la
// transacción y con la ficha, las ubicaciones y el stock bloqueados
// (`FOR UPDATE`), se vuelve a planificar y se compara la huella: si cambió el
// stock, la ficha o un pendiente, no se aplica nada.
//
// Solo se escribe la ficha (`ProductoBase`), y solo los campos operativos que
// cambian. Ni stock, ni costos, ni precios, ni documentos. Igual se declara
// el origen del Libro de Costos (CAMBIO_CONFIGURACION): el Libro versiona la
// unidad, el factor, el peso y los modos, y la versión nueva tiene que decir
// de dónde salió. Del Libro de Stock no se declara nada: no se mueve stock.

import { registrarEnBitacora } from "@/lib/auditoria/interceptor";
import { declararOrigenDeCosto, ORIGEN_COSTO } from "@/lib/precios/origenDeCosto";
import { getDepositoIdDeGrupo } from "@/lib/visibilidad";
import { foto } from "@/lib/productos/presentacion/cambioDePresentacionServer";
import { COLUMNA_DE_CAMPO, columnasDeLaConfiguracion } from "@/lib/productos/configuracionOperativa";
import {
  AL_DESHACER,
  RESULTADO,
  cambioDeLaBitacora,
  planDeDeshacerConfiguracion,
  planificarCambioDeConfiguracion,
} from "@/lib/productos/cambioDeConfiguracion";

/** La acción de la Bitácora: la misma que escribió la migración de la Mozzarella Paladini. */
export const ACCION_CAMBIAR = "producto.configuracion_operativa";
export const ACCION_DESHACER = "producto.configuracion_operativa.deshacer";
export const ENTIDAD_BITACORA = "Producto";
export const PREFIJO_OPERACION = "configuracion:";
export const operacionDe = (bitacoraId) => `${PREFIJO_OPERACION}${bitacoraId}`;

export const MOTIVO_CAMBIO =
  "La ficha, el stock o algo pendiente del producto cambió desde la previsualización. No se aplicó nada: previsualizá de nuevo.";

const SELECT_CONFIGURACION = {
  id: true,
  nombre: true,
  grupoId: true,
  creadoEnLocalId: true,
  es_combo: true,
  modalidad: true,
  ...Object.fromEntries(Object.values(COLUMNA_DE_CAMPO).map((col) => [col, true])),
};

/** La foto de un producto: su ficha con la configuración, y ubicaciones, stock y pendientes de `foto`. */
async function fotoDelProducto(db, { grupoId, productoId }) {
  const base = await db.productoBase.findFirst({ where: { id: productoId, grupoId }, select: SELECT_CONFIGURACION });
  if (!base) return null;
  const resto = (await foto(db, { grupoId, ids: [productoId] })).get(productoId);
  return { base, ubicaciones: resto?.ubicaciones ?? [], documentos: resto?.documentos ?? {} };
}

/** Bloquea la ficha, las ubicaciones y el stock del producto hasta el final de la transacción. */
async function bloquear(tx, { grupoId, productoId }) {
  const ids = [productoId];
  await tx.$queryRaw`SELECT "id" FROM "ProductoBase" WHERE "grupoId" = ${grupoId} AND "id" = ANY(${ids}::int[]) FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "ProductoLocal" WHERE "baseId" = ANY(${ids}::int[]) ORDER BY "id" FOR UPDATE`;
  await tx.$queryRaw`SELECT s."id" FROM "StockLocal" s JOIN "ProductoLocal" p ON p."id" = s."productoId" WHERE p."baseId" = ANY(${ids}::int[]) ORDER BY s."id" FOR UPDATE OF s`;
}

/** Lo que devuelve un plan para mostrar. */
const vista = (plan) => ({
  productoId: plan.productoId,
  nombre: plan.nombre,
  resultado: plan.resultado,
  texto: plan.texto,
  errores: plan.errores,
  campos: plan.campos,
  ubicaciones: plan.ubicaciones,
  avisos: plan.avisos,
  cambiaDeFamilia: plan.cambiaDeFamilia,
});

/** LA ÚNICA ESCRITURA, para cambiar y para deshacer: los campos que cambian, y su fila de la Bitácora. */
async function escribir(tx, { plan, accion, grupoId, localId, extra = {} }) {
  const data = columnasDeLaConfiguracion(Object.fromEntries(plan.campos.map((c) => [c.campo, c.despues])));
  await declararOrigenDeCosto(tx, { origen: ORIGEN_COSTO.CAMBIO_CONFIGURACION, referencia: plan.productoId });
  await tx.productoBase.update({ where: { id: plan.productoId }, data });
  return registrarEnBitacora(tx, {
    accion,
    entidad: ENTIDAD_BITACORA,
    entidadId: plan.productoId,
    entidadNombre: plan.nombre,
    localId,
    grupoId,
    cambios: [{ entidad: ENTIDAD_BITACORA, productoId: plan.productoId, nombre: plan.nombre, campos: plan.campos, ...extra }],
    absorbe: ["ProductoBase"],
  });
}

/**
 * Previsualiza (`aplicar` false) o aplica un cambio de configuración.
 *
 * @returns `{ status, ok, ...vista, sePuede }`; al previsualizar, la huella; al
 *          aplicar, la operación de la Bitácora (`configuracion:N`).
 */
export async function cambiarConfiguracion(db, { grupoId, localId = null, productoId, cambios = {}, aplicar = false, esperado = null }) {
  const id = Number(productoId);
  const planificar = async (dbx) => {
    const depositoLocalId = await getDepositoIdDeGrupo(grupoId, dbx);
    const producto = await fotoDelProducto(dbx, { grupoId, productoId: id });
    return planificarCambioDeConfiguracion({ productoId: id, cambios, producto, operandoEnLocalId: localId, depositoLocalId });
  };
  if (!aplicar) {
    const plan = await planificar(db);
    return { status: 200, ok: true, sePuede: plan.resultado === RESULTADO.CAMBIA, huella: plan.huella, ...vista(plan) };
  }
  return db.$transaction(
    async (tx) => {
      await bloquear(tx, { grupoId, productoId: id });
      const plan = await planificar(tx);
      if (plan.resultado !== RESULTADO.CAMBIA || plan.huella !== esperado) {
        return { status: 409, ok: false, error: MOTIVO_CAMBIO, sePuede: false, ...vista(plan) };
      }
      const fila = await escribir(tx, { plan, accion: ACCION_CAMBIAR, grupoId, localId });
      return { status: 200, ok: true, aplicado: true, operacion: operacionDe(fila.id), ...vista(plan) };
    },
    { timeout: 30000 }
  );
}

/** El id de la fila de la Bitácora de una operación: "configuracion:12" o 12. */
export function idDeOperacion(operacion) {
  const m = /^(?:configuracion:)?(\d+)$/.exec(String(operacion ?? "").trim());
  return m ? Number(m[1]) : null;
}

async function planDelDeshacer(db, { grupoId, localId, operacion }) {
  const id = idDeOperacion(operacion);
  const fila = id ? await db.auditoriaBitacora.findFirst({ where: { id, grupoId, accion: ACCION_CAMBIAR } }) : null;
  const cambio = fila ? cambioDeLaBitacora(fila) : null;
  if (!cambio) {
    return { error: `No hay ningún cambio de configuración ${operacion} en tu empresa. La operación es la que devolvió cambiar_configuracion_operativa (configuracion:N).` };
  }
  const depositoLocalId = await getDepositoIdDeGrupo(grupoId, db);
  const producto = await fotoDelProducto(db, { grupoId, productoId: cambio.productoId });
  const plan = planDeDeshacerConfiguracion({ cambio, producto, operandoEnLocalId: localId, depositoLocalId });
  return { fila, cambio, plan };
}

/** Previsualiza o aplica el deshacer de un cambio de configuración. */
export async function deshacerCambioDeConfiguracion(db, { grupoId, localId = null, operacion, aplicar = false, esperado = null }) {
  if (!aplicar) {
    const d = await planDelDeshacer(db, { grupoId, localId, operacion });
    if (d.error) return { status: 404, ok: false, error: d.error };
    return {
      status: 200,
      ok: true,
      operacion: operacionDe(d.fila.id),
      decision: d.plan.decision,
      sePuede: d.plan.decision === AL_DESHACER.VUELVE,
      huella: d.plan.huella,
      ...vista(d.plan),
    };
  }
  return db.$transaction(
    async (tx) => {
      const id = idDeOperacion(operacion);
      const original = id ? await tx.auditoriaBitacora.findFirst({ where: { id, grupoId, accion: ACCION_CAMBIAR } }) : null;
      const cambio = original ? cambioDeLaBitacora(original) : null;
      if (cambio) await bloquear(tx, { grupoId, productoId: cambio.productoId });
      const d = await planDelDeshacer(tx, { grupoId, localId, operacion });
      if (d.error) return { status: 404, ok: false, error: d.error };
      if (d.plan.decision !== AL_DESHACER.VUELVE || d.plan.huella !== esperado) {
        return { status: 409, ok: false, error: MOTIVO_CAMBIO, decision: d.plan.decision, ...vista(d.plan) };
      }
      const fila = await escribir(tx, { plan: d.plan, accion: ACCION_DESHACER, grupoId, localId, extra: { deshace: operacionDe(d.fila.id) } });
      return { status: 200, ok: true, aplicado: true, operacion: operacionDe(fila.id), deshace: operacionDe(d.fila.id), ...vista(d.plan) };
    },
    { timeout: 30000 }
  );
}
