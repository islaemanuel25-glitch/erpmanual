// lib/clientes/idempotenciaCuentaCorriente.js
//
// El reintento de un movimiento de cuenta corriente cargado a mano —el pago y
// el ajuste— con la misma clave devuelve el ya registrado en vez de escribir
// otro. Lo usan las dos rutas de `clientes/[id]/cuenta-corriente/`: el pago
// desde AUD-23 y el ajuste desde su arreglo, que tenía el mismo agujero. Una
// sola forma de decidir qué es un reintento, para que las dos no difieran.
//
// La clave vive en `MovimientoCuenta.idempotencyKey`, con el índice único
// `(clienteId, idempotencyKey)` de la migración
// `20261218150000_idempotencia_pago_cuenta_corriente`.

import { NextResponse } from "next/server";
import { REINTENTO, veredictoDeReintento } from "@/lib/caja/retiroDinero";

/** El movimiento como lo contestan las dos rutas. */
export function movimientoDeRespuesta(m) {
  return {
    id: m.id,
    tipo: m.tipo,
    direccion: m.direccion,
    monto: Number(m.monto),
    nota: m.nota,
    createdAt: m.createdAt.toISOString(),
  };
}

/**
 * El movimiento ya registrado con esta clave, como respuesta, o null si no hay.
 *
 * Si la clave ya se usó con OTRO tipo, otra dirección, otro monto u otro medio,
 * no es un reintento sino otro movimiento con una clave repetida: 409, sin
 * escribir, para que la pantalla recargue la cuenta en vez de moverla dos veces.
 *
 * @param {object} db  cliente de Prisma
 * @param {{ clienteId: number, idempotencyKey: string, tipo: string, direccion: string, monto: number, medio?: string|null, que: string }} args
 *   `que` es el nombre para el mensaje: "pago", "ajuste". El ajuste no tiene medio.
 */
export async function movimientoYaRegistrado(db, { clienteId, idempotencyKey, tipo, direccion, monto, medio = null, que }) {
  const previo = await db.movimientoCuenta.findUnique({
    where: { clienteId_idempotencyKey: { clienteId, idempotencyKey } },
  });
  const veredicto = veredictoDeReintento(previo, { tipo, direccion, monto, medio });
  if (veredicto === REINTENTO.NUEVO) return null;
  if (veredicto === REINTENTO.CONFLICTO) {
    return NextResponse.json(
      { ok: false, error: `Ese ${que} ya se registró con otros datos. Recargá la cuenta corriente.`, code: "idempotency_conflicto" },
      { status: 409 }
    );
  }
  return NextResponse.json({ ok: true, yaRegistrado: true, movimiento: movimientoDeRespuesta(previo) });
}
