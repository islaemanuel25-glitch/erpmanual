// lib/finanzas/salidaDelPago.js
//
// DE DÓNDE Y CUÁNDO SALE LA PLATA DE UN PAGO. Una sola vez para todos los pagos.
//
// La usan `registrarPagoProveedor` y `registrarPagoGasto`. Estaba escrita
// adentro de la primera; se sacó acá cuando llegó la segunda, para que el
// efectivo de un gasto y el de un proveedor salgan del cajón con la MISMA regla
// —el mismo lock del turno, la misma condición de turno operativo, el mismo
// RETIRO— y no con dos parecidas que un día dejen de coincidir.
//
// ── EFECTIVO ────────────────────────────────────────────────────────────
//
// Sale de un turno: tiene que venir, ser de la ubicación de origen y estar
// operando —`WHERE_TURNO_OPERATIVO`, la misma condición que usa el POS para
// vender—, y no estar anulado. Se toma el lock del turno, el mismo que toman el
// retiro y el cierre, y se crea UN `CajaMovimiento` RETIRO. Como es un RETIRO
// común, el efectivo esperado del turno lo descuenta por el camino de siempre y
// una sola vez. Quien llama deja su pago apuntando a él: ese vínculo, con
// UNIQUE, es lo único que dice de qué pago es el retiro. El `motivo` es texto
// para una persona y no decide nada.
//
// ── LOS DEMÁS MEDIOS ────────────────────────────────────────────────────
//
// No tocan la caja: sin turno y sin movimiento. Registran el día del pago —hoy
// o uno anterior, nunca uno futuro— y nada más. Todavía no existen cuentas
// financieras de origen; cuando existan, se eligen acá.
//
// Recibe `tx` y no abre transacción: quien llama decide la unidad, y un rechazo
// de acá, lanzado antes de escribir, no deja nada a medias.

import { WHERE_TURNO_OPERATIVO } from "@/lib/caja/cierreRelevo";
import { bloquearTurno } from "@/lib/caja/cierreRelevoServer";
import { esTipoEgreso } from "@/lib/caja/tipoEgreso";
import { hoyArgentinaISO, inicioDiaArgentina } from "@/lib/fechas/rangoArgentina";
import { calcularEsperadoDeTurno } from "@/lib/caja/arqueoServer";
import { aCentavos } from "@/lib/caja/efectivoEsperado";
import { errorNoAlcanza, superaElEfectivo } from "@/lib/caja/topeDeEfectivo";

import { leerDiaDePago } from "./pagosProveedores";
import { origenDelMovimiento } from "@/lib/caja/origenDelMovimiento";

export const ERROR_FALTA_TURNO = "Un pago en efectivo tiene que salir de un turno abierto.";
export const ERROR_TURNO_NO_OPERATIVO =
  "Ese turno no está abierto en la ubicación de origen. El efectivo sale de un cajón que está operando.";
export const ERROR_TURNO_SIN_EFECTIVO = "Solo un pago en efectivo sale de un turno de caja.";
export const ERROR_TURNO_DE_OTRA_UBICACION =
  "Ese turno es de otra ubicación. El efectivo sale del cajón de la ubicación que debe.";

/** El único medio que sale de un cajón. Los dos enums de pago lo escriben igual. */
export const MEDIO_EFECTIVO = "EFECTIVO";

/**
 * TOMA EL TURNO DE UN MOVIMIENTO EN EFECTIVO: lo bloquea y exige que sea del
 * local y esté operando. Es la única regla de "qué caja puede ser", y la usan
 * los que sacan plata (`resolverSalidaDelPago`) y el que la entra (el cobro de
 * un fiado, `lib/clientes/cobroDeFiadoServer.js`). Los textos los pone quien
 * llama: uno sale de un cajón y el otro entra.
 *
 * @param {object} tx  cliente de transacción
 * @param {{ turnoId:any, localId:number, crearError:Function,
 *   errores:{ falta:string, noOperativo:string, deOtraUbicacion:string } }} args
 * @returns {Promise<{ id:number, montoInicial:any }>}
 */
export async function tomarTurnoOperativo(tx, { turnoId, localId, crearError, errores }) {
  const pedido = Number(turnoId);
  if (!Number.isInteger(pedido) || pedido <= 0) throw crearError(errores.falta, 400);

  // El lock del turno es el mismo que toman el retiro y el cierre: un corte que
  // se está tomando en este instante no puede quedarse sin ver este movimiento,
  // ni este movimiento caer después de su frontera.
  await bloquearTurno(tx, pedido);
  // Un turno de OTRA ubicación es la caja de otro: 403, como el origen. Que sea
  // de la ubicación y no esté operando es otra cosa —el cajón existe pero
  // cerró— y sigue siendo 409.
  const delTurno = await tx.turno.findUnique({ where: { id: pedido }, select: { localId: true } });
  if (delTurno && delTurno.localId !== localId) throw crearError(errores.deOtraUbicacion, 403);
  const turno = await tx.turno.findFirst({
    where: { id: pedido, localId, anuladoEn: null, ...WHERE_TURNO_OPERATIVO },
    select: { id: true, montoInicial: true },
  });
  if (!turno) throw crearError(errores.noOperativo, 409);
  return turno;
}

/**
 * RESUELVE LA SALIDA DEL DINERO de un pago ya validado.
 *
 * @param {object} tx cliente de transacción
 * @param {object} args
 * @param {string} args.medio  el medio del pago; solo "EFECTIVO" toca la caja
 * @param {number|string|null} [args.turnoId]  solo en efectivo
 * @param {string|null} [args.fecha]  "AAAA-MM-DD", solo fuera de efectivo
 * @param {number} args.localOrigenId  la ubicación de la que sale la plata
 * @param {number} args.usuarioId
 * @param {string} args.monto  el importe ya validado, en pesos (`desdeCentavos`)
 * @param {string} args.motivo  el texto del RETIRO, solo para leer
 * @param {string|null} [args.tipoEgreso]  qué se pagó (`TIPO_EGRESO`), para la
 *        ganancia; la caja no lo mira. Sin él el RETIRO queda sin tipo.
 * @param {boolean} [args.hastaElEfectivoDelTurno]  "Pagar" del POS: el importe
 *        no puede superar el efectivo de la caja (409). Finanzas no lo pide.
 * @param {string|null} [args.idempotencyKey]  la clave del intento, para el pago
 *        que no tiene otra fila que el movimiento ("Al depósito" y "Retiro del
 *        dueño"). El que la manda ya buscó el reintento. Los demás pagos la
 *        guardan en su propia tabla y no la mandan.
 * @param {(mensaje:string, status:number) => Error} args.crearError  el error
 *        de quien llama, para que la ruta lo reconozca como suyo
 * @returns {Promise<{ turnoId:number|null, cajaMovimientoId:number|null, fecha:Date }>}
 */
export async function resolverSalidaDelPago(tx, args = {}) {
  const { crearError } = args;
  const turnoPedido = args.turnoId === null || args.turnoId === undefined || args.turnoId === ""
    ? null
    : Number(args.turnoId);

  if (args.medio !== MEDIO_EFECTIVO) {
    if (turnoPedido !== null) throw crearError(ERROR_TURNO_SIN_EFECTIVO, 400);
    const hoy = hoyArgentinaISO();
    const dia = leerDiaDePago(args.fecha, hoy);
    if (dia.error) throw crearError(dia.error, 400);
    // Hoy es el instante; un día anterior es el comienzo de ese día argentino.
    return {
      turnoId: null,
      cajaMovimientoId: null,
      fecha: dia.valor === hoy ? new Date() : inicioDiaArgentina(dia.valor),
    };
  }

  const turno = await tomarTurnoOperativo(tx, {
    turnoId: turnoPedido,
    localId: Number(args.localOrigenId),
    crearError,
    errores: {
      falta: ERROR_FALTA_TURNO,
      noOperativo: ERROR_TURNO_NO_OPERATIVO,
      deOtraUbicacion: ERROR_TURNO_DE_OTRA_UBICACION,
    },
  });

  // ── NO MÁS DE LO QUE HAY (solo "Pagar" del POS lo pide) ──────────────
  //
  // Con el turno ya tomado: lo que se lee acá es lo que hay hasta que esta
  // transacción termine. Es el efectivo del cierre, con su misma función, y va
  // DESPUÉS de la relectura por clave de quien llama: un reintento de un pago
  // que ya entró no se rechaza porque la caja ya no lo tiene.
  if (args.hastaElEfectivoDelTurno === true) {
    const { efectivoEsperado } = await calcularEsperadoDeTurno(turno, tx);
    if (superaElEfectivo({ montoCentavos: aCentavos(args.monto), efectivo: efectivoEsperado })) {
      throw crearError(errorNoAlcanza(efectivoEsperado), 409);
    }
  }

  const movimiento = await tx.cajaMovimiento.create({
    data: {
      turnoId: turno.id,
      usuarioId: args.usuarioId,
      tipo: "RETIRO",
      monto: args.monto,
      motivo: args.motivo,
      tipoEgreso: esTipoEgreso(args.tipoEgreso) ? args.tipoEgreso : null,
      // Finanzas por defecto; "Pagar" del POS marca su pedido (`marcarCanalPos`),
      // y el chat gana siempre.
      origen: origenDelMovimiento(),
      idempotencyKey: args.idempotencyKey ?? null,
    },
    select: { id: true, createdAt: true },
  });
  // La fecha del pago es la del movimiento: la plata salió del cajón AHORA, y
  // un pago en efectivo fechado distinto de su retiro no cerraría con el turno.
  return { turnoId: turno.id, cajaMovimientoId: movimiento.id, fecha: movimiento.createdAt };
}
