// lib/clientes/cobroDeFiadoServer.js
//
// COBRAR UN FIADO: baja la deuda del cliente y, si fue en efectivo, la plata
// entra al cajón.
//
// Hasta el 2026-12-30 solo se escribía la deuda (`MovimientoCuenta`). El
// efectivo entraba al cajón de verdad y el sistema no lo sabía: al cierre
// parecía que sobraba.
//
// Un cobro en efectivo es UN hecho con dos lados y se escribe en UNA
// transacción: el INGRESO en el turno y el cobro apuntándolo por
// `cajaMovimientoId`. Si uno de los dos no entra, no entra ninguno. El turno se
// toma con la misma regla que un pago (`tomarTurnoOperativo`). Los demás medios
// no tocan la caja.

import { MEDIO_EFECTIVO, tomarTurnoOperativo } from "@/lib/finanzas/salidaDelPago";
import { origenDelMovimiento } from "@/lib/caja/origenDelMovimiento";

export const ERRORES_DE_TURNO = Object.freeze({
  falta: "Un cobro en efectivo tiene que entrar a una caja abierta. Abrí la caja o cobralo con otro medio.",
  noOperativo: "Esa caja no está abierta en este local. El efectivo entra a un cajón que está operando.",
  deOtraUbicacion: "Esa caja es de otro local. El efectivo entra al cajón del local que cobra.",
});

/** Un rechazo que la ruta contesta tal cual, con su estado HTTP. */
export class ErrorDeCobro extends Error {
  constructor(mensaje, status) {
    super(mensaje);
    this.status = status;
  }
}

/**
 * Escribe el cobro ya validado. Un choque de `(clienteId, idempotencyKey)` tira
 * abajo la transacción entera, ingreso incluido: quien llama devuelve el previo.
 *
 * @param {object} db  cliente Prisma
 * @param {{ grupoId:number, localId:number, cliente:{id:number, nombre:string},
 *   monto:number, medio:string, turnoId:any, nota:string|null, usuarioId:number,
 *   idempotencyKey:string }} args
 */
export async function registrarCobroDeFiado(db, { grupoId, localId, cliente, monto, medio, turnoId, nota, usuarioId, idempotencyKey }) {
  return db.$transaction(async (tx) => {
    let cajaMovimientoId = null;
    if (medio === MEDIO_EFECTIVO) {
      const turno = await tomarTurnoOperativo(tx, {
        turnoId,
        localId,
        crearError: (mensaje, status) => new ErrorDeCobro(mensaje, status),
        errores: ERRORES_DE_TURNO,
      });
      const ingreso = await tx.cajaMovimiento.create({
        data: {
          turnoId: turno.id,
          usuarioId,
          tipo: "INGRESO",
          monto,
          // Solo para leer: de qué cobro es lo dice el vínculo.
          motivo: `Cobro de cuenta corriente: ${cliente.nombre}`,
          origen: origenDelMovimiento(),
        },
        select: { id: true },
      });
      cajaMovimientoId = ingreso.id;
    }
    return tx.movimientoCuenta.create({
      data: {
        grupoId,
        localId,
        clienteId: cliente.id,
        tipo: "PAGO",
        direccion: "CREDITO",
        monto,
        medio,
        cajaMovimientoId,
        nota,
        userId: usuarioId,
        idempotencyKey,
      },
    });
  });
}
