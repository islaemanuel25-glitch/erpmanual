// lib/semanaOperativa/semanaOperativaServer.js
//
// LEER Y PROGRAMAR LA SEMANA OPERATIVA, contra la base. Las reglas viven en
// `semanaOperativa.js`, que es puro; acá solo se lee, se bloquea y se escribe.
//
// ── LAS ÚNICAS DOS PUERTAS QUE ESCRIBEN ──────────────────────────────────
//
// `programarSemanaOperativa`, que agrega una vigencia, y
// `cancelarSemanaPendiente`, que borra la que todavía no empezó y deja su
// evidencia en la bitácora. Las llaman la ruta de configuración de la ubicación
// y —solo la primera— el PUT viejo de `/api/transferencias/acuerdos`, que ya no
// tiene pantalla. `AcuerdoDepositoLocal` quedó congelado: nadie lo lee ni lo
// escribe en runtime.
//
// ── EL BLOQUEO ES LA FILA DE LA UBICACIÓN ────────────────────────────────
//
// Dos cambios simultáneos sobre la misma ubicación se serializan con
// `SELECT … FROM "Local" … FOR UPDATE` dentro de la transacción: la fila ya
// existe y es exactamente lo que se cambia. Cuando esto se escribió, además, los
// bloqueos consultivos usaban ids pelados y chocaban entre sí; desde AUD-59
// cada tipo tiene su espacio (`lib/bloqueos/claveDeBloqueo.js`).

import prisma from "@/lib/prisma";
import { hoyArgentinaISO } from "@/lib/fechas/rangoArgentina";
import { diaLegible } from "@/lib/fechas/diaISO";
import { ERROR_SEMANA, ORIGEN_SEMANA, diaDeVigencia, planificarCambio, planificarCancelacion } from "./semanaOperativa.js";
import { nombreDeLaSemana } from "./textos.js";

/** La acción con la que la cancelación queda en `AuditoriaBitacora`. */
export const ACCION_CANCELAR_SEMANA = "semana_operativa.cancelar";
/** La acción con la que un reemplazo de cambio programado queda en la bitácora. */
export const ACCION_REEMPLAZAR_SEMANA = "semana_operativa.reemplazar";

export class ErrorSemanaOperativa extends Error {
  constructor(mensaje, status = 400, codigo = null, extra = {}) {
    super(mensaje);
    this.name = "ErrorSemanaOperativa";
    this.status = status;
    this.codigo = codigo;
    this.extra = extra;
  }
}

const SELECT_VIGENCIA = { id: true, localId: true, diaDeCorte: true, vigenteDesde: true };

/**
 * Las vigencias de VARIAS ubicaciones en una sola consulta.
 *
 * @param {object} db         prisma o la transacción
 * @param {Array<number>} localIds
 * @returns {Promise<Map<number, Array>>} una entrada por cada id pedido; vacía si
 *          la ubicación no tiene semana configurada.
 */
export async function vigenciasDeUbicaciones(db, localIds = []) {
  const ids = [...new Set((localIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  const porLocal = new Map(ids.map((id) => [id, []]));
  if (ids.length === 0) return porLocal;
  const filas = await (db || prisma).semanaOperativaVigencia.findMany({
    where: { localId: { in: ids } },
    select: SELECT_VIGENCIA,
  });
  for (const f of filas) porLocal.get(f.localId)?.push(f);
  return porLocal;
}

/**
 * BLOQUEA LA UBICACIÓN Y LEE SUS VIGENCIAS, adentro de la transacción. Lo usan
 * las dos puertas que escriben, así que dos pedidos simultáneos sobre la misma
 * ubicación —programar y cancelar incluidos— se esperan en el mismo lugar.
 */
async function bloquearUbicacion(tx, localId, hoy) {
  const id = Number(localId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new ErrorSemanaOperativa("Falta la ubicación a la que corresponde la semana.", 400);
  }

  const bloqueada = await tx.$queryRaw`SELECT id, nombre FROM "Local" WHERE id = ${id} FOR UPDATE`;
  if (!bloqueada.length) throw new ErrorSemanaOperativa("Esa ubicación no existe.", 404);

  // "Hoy" se decide ACÁ, adentro de la transacción y después del bloqueo: un
  // pedido de las 23:59 que se confirma a las 00:00 se evalúa contra el día en
  // que se escribe, no contra el día en que salió del navegador.
  const dia = hoy || hoyArgentinaISO();

  const filas = await tx.semanaOperativaVigencia.findMany({
    where: { localId: id },
    select: SELECT_VIGENCIA,
  });
  return { id, nombre: bloqueada[0].nombre ?? null, dia, filas };
}

/**
 * PROGRAMA UN CAMBIO DE SEMANA —o carga la primera— para UNA ubicación.
 *
 * Tiene que correr adentro de una transacción. El alcance (que la ubicación sea
 * de quien la pide) lo resuelve el llamador antes de entrar: acá se decide la
 * regla del calendario, no quién puede.
 *
 * @param {object} tx
 * @param {object} args
 * @param {number}  args.localId
 * @param {number}  args.diaDeCorte
 * @param {number|null} args.usuarioId
 * @param {number|null} [args.grupoId]            el grupo activo, para la evidencia de un reemplazo
 * @param {string|null} [args.desde]              día ISO; por defecto la próxima semana
 * @param {boolean} [args.reemplazarPendiente]
 * @param {string}  [args.hoy]                    solo para los candados
 */
export async function programarSemanaOperativa(
  tx,
  { localId, diaDeCorte, usuarioId = null, grupoId = null, desde = null, reemplazarPendiente = false, hoy } = {}
) {
  const { id, nombre, dia, filas } = await bloquearUbicacion(tx, localId, hoy);
  const plan = planificarCambio({
    vigencias: filas,
    diaDeCorte,
    desde,
    hoy: dia,
    reemplazarPendiente,
  });
  if (!plan.ok) {
    throw new ErrorSemanaOperativa(plan.mensaje, plan.status, plan.codigo, {
      proximaFrontera: plan.proximaFrontera ?? null,
    });
  }

  // Solo se borra lo que TODAVÍA NO EMPEZÓ. Una vigencia que ya rige es historia.
  const pendientes = filas.filter((f) => {
    const d = diaDeVigencia(f.vigenteDesde);
    return d !== null && d > dia;
  });
  const reemplaza = Boolean(plan.reemplaza && pendientes.length > 0);
  if (reemplaza) {
    // Las mismas dos barreras que la cancelación: la ubicación y "todavía no
    // empezó" repetidas en el WHERE. Si no se borra EXACTAMENTE lo leído, se
    // aborta: la evidencia de abajo tiene que describir lo que se borró de verdad.
    const borradas = await tx.semanaOperativaVigencia.deleteMany({
      where: {
        id: { in: pendientes.map((f) => f.id) },
        localId: id,
        vigenteDesde: { gt: new Date(`${dia}T00:00:00.000Z`) },
      },
    });
    if (borradas.count !== pendientes.length) {
      const { mensaje, status, codigo } = ERROR_SEMANA.PENDIENTE_MOVIDO;
      throw new ErrorSemanaOperativa(mensaje, status, codigo);
    }
  }

  const creada = await tx.semanaOperativaVigencia.create({
    data: {
      localId: id,
      diaDeCorte: Number(diaDeCorte),
      vigenteDesde: plan.desde ? new Date(`${plan.desde}T00:00:00.000Z`) : null,
      origen: ORIGEN_SEMANA.MANUAL,
      creadoPorId: usuarioId ?? null,
    },
    select: SELECT_VIGENCIA,
  });

  // LA EVIDENCIA DEL REEMPLAZO, en la misma transacción: una fila por vigencia
  // reemplazada, con la vieja y la nueva. Si algo de acá en adelante falla, el
  // rollback se lleva el borrado, la creada y la evidencia juntos.
  const evidencia = [];
  if (reemplaza) {
    for (const vieja of pendientes) {
      const fila = await tx.auditoriaBitacora.create({
        data: evidenciaDelReemplazo({ vieja, nueva: creada, localId: id, nombre, usuarioId, grupoId }),
        select: { id: true },
      });
      evidencia.push(fila.id);
    }
  }

  return {
    accion: plan.accion,
    desde: plan.desde,
    reemplazo: reemplaza,
    transicion: plan.transicion,
    vigencia: creada,
    evidencia,
  };
}

/** Una vigencia como dato crudo de la evidencia: el día como ISO, sin hora. */
const vigenciaCruda = (v, localId) => ({
  id: v.id,
  localId,
  diaDeCorte: v.diaDeCorte,
  vigenteDesde: diaDeVigencia(v.vigenteDesde),
});

/**
 * La fila de `AuditoriaBitacora` de un reemplazo: la forma de la cancelación
 * —`campos` legibles para la pantalla de Auditoría, más el dato crudo—, con el
 * antes y el después.
 */
function evidenciaDelReemplazo({ vieja, nueva, localId, nombre, usuarioId, grupoId }) {
  const antes = vigenciaCruda(vieja, localId);
  const despues = vigenciaCruda(nueva, localId);
  return {
    usuarioId: usuarioId ?? null,
    operadorId: null,
    localId,
    grupoId: grupoId ?? null,
    accion: ACCION_REEMPLAZAR_SEMANA,
    entidad: "SemanaOperativa",
    entidadId: String(vieja.id),
    entidadNombre: `Semana de ${nombre ?? `la ubicación ${localId}`}`,
    cambios: [
      {
        entidad: "Semana operativa",
        nombre: nombre ?? null,
        id: String(vieja.id),
        campos: [
          {
            campo: "diaDeCorte",
            label: "Semana",
            antes: nombreDeLaSemana(antes.diaDeCorte),
            despues: nombreDeLaSemana(despues.diaDeCorte),
          },
          {
            campo: "vigenteDesde",
            label: "Rige desde",
            antes: diaLegible(antes.vigenteDesde),
            despues: diaLegible(despues.vigenteDesde),
          },
        ],
        reemplazada: antes,
        nueva: despues,
      },
    ],
  };
}

/**
 * CANCELA EL CAMBIO PROGRAMADO de UNA ubicación: borra la vigencia que todavía
 * no empezó y nada más.
 *
 * Tiene que correr adentro de una transacción, y el alcance —que la ubicación sea
 * la de quien pide— lo resuelve el llamador, igual que en la programación.
 *
 * DOS barreras contra tocar la historia, a propósito:
 *
 *   1. `planificarCancelacion` solo elige vigencias con fecha posterior a hoy.
 *   2. El `deleteMany` repite la condición en el WHERE (`vigenteDesde > hoy`):
 *      si la regla pura se rompiera, la base igual no borraría una vigencia que
 *      ya empezó. Es la que prueba la contraprueba de base.
 *
 * Sin pendiente, `ErrorSemanaOperativa` con SIN_PENDIENTE (409).
 *
 * ── LA EVIDENCIA VA EN LA BITÁCORA, EN LA MISMA TRANSACCIÓN ──────────────
 *
 * La vigencia cancelada se BORRA —si quedara marcada, cada lector de vigencias
 * tendría que saber saltearla—, así que lo que prueba que existió y quién la
 * canceló es una fila de `AuditoriaBitacora` por vigencia borrada. Se escribe con
 * `tx`, como la corrección de ventas, y no con el interceptor, que escribe
 * después y a mejor esfuerzo: un borrado sin su evidencia no puede confirmarse.
 * Si el `deleteMany` no borró exactamente lo leído, se aborta todo: la
 * evidencia nunca describe un borrado que no ocurrió.
 *
 * @param {object} tx
 * @param {object} args
 * @param {number}      args.localId
 * @param {number|null} [args.usuarioId]   quién cancela
 * @param {number|null} [args.grupoId]     el grupo activo del pedido
 * @param {string}      [args.hoy]         solo para los candados
 * @returns {Promise<{cancelado:Array<{diaDeCorte:number, desde:string}>, evidencia:Array<number>}>}
 */
export async function cancelarSemanaPendiente(tx, { localId, usuarioId = null, grupoId = null, hoy } = {}) {
  const { id, nombre, dia, filas } = await bloquearUbicacion(tx, localId, hoy);
  const plan = planificarCancelacion({ vigencias: filas, hoy: dia });
  if (!plan.ok) throw new ErrorSemanaOperativa(plan.mensaje, plan.status, plan.codigo);

  const aBorrar = filas.filter((f) => {
    const d = diaDeVigencia(f.vigenteDesde);
    return d !== null && d > dia;
  });
  const borradas = await tx.semanaOperativaVigencia.deleteMany({
    where: {
      id: { in: aBorrar.map((f) => f.id) },
      localId: id,
      vigenteDesde: { gt: new Date(`${dia}T00:00:00.000Z`) },
    },
  });
  if (borradas.count !== aBorrar.length) {
    const { mensaje, status, codigo } = ERROR_SEMANA.SIN_PENDIENTE;
    throw new ErrorSemanaOperativa(mensaje, status, codigo);
  }

  const evidencia = [];
  for (const v of aBorrar) {
    const desde = diaDeVigencia(v.vigenteDesde);
    const fila = await tx.auditoriaBitacora.create({
      data: {
        usuarioId: usuarioId ?? null,
        operadorId: null,
        localId: id,
        grupoId: grupoId ?? null,
        accion: ACCION_CANCELAR_SEMANA,
        entidad: "SemanaOperativa",
        entidadId: String(v.id),
        entidadNombre: `Semana de ${nombre ?? `la ubicación ${id}`}`,
        cambios: [
          {
            entidad: "Semana operativa",
            nombre: nombre ?? null,
            id: String(v.id),
            campos: [
              { campo: "diaDeCorte", label: "Semana", antes: nombreDeLaSemana(v.diaDeCorte), despues: null },
              { campo: "vigenteDesde", label: "Iba a regir desde", antes: diaLegible(desde), despues: null },
            ],
            vigencia: { id: v.id, localId: id, diaDeCorte: v.diaDeCorte, vigenteDesde: desde },
          },
        ],
      },
      select: { id: true },
    });
    evidencia.push(fila.id);
  }
  return { cancelado: plan.cancela, evidencia };
}
