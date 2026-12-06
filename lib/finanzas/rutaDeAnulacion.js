// lib/finanzas/rutaDeAnulacion.js
//
// LO QUE COMPARTEN LAS TRES RUTAS DE ANULAR (tanda 9, 2026-12-06): un pago a
// proveedor, un gasto entero y un pago de un gasto. GET es la vista previa
// —qué se anula, cómo queda el saldo, qué ingreso se registra en qué turno, el
// aviso de Tesorería—, sin escribir nada; POST anula. Las dos pasan por el
// MISMO plan (`anulacionDePagosServer.js`).
//
// Permisos: ver Finanzas y el de escribir del módulo (Gastos o Pagos a
// proveedores); el de turno cerrado (`ventas.corregir_turno_cerrado`) se
// pregunta acá y decide adentro, en el plan, solo si la caja del pago está
// cerrada. Ver lo que no está en el alcance es "no encontrado".

import { NextResponse } from "next/server";

import prisma from "@/lib/prisma";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { OPCIONES_TX } from "@/lib/caja/cierreRelevoServer";
import { PERMISO_VER_FINANZAS } from "@/lib/finanzas/pagosProveedores";
import { alcanceDePagos } from "@/lib/finanzas/pagosProveedoresServer";
import { PERMISO_TURNO_CERRADO } from "@/lib/finanzas/anulacionDePagos";

const j = (body, status = 200) => NextResponse.json(body, { status });

/**
 * La sesión, los permisos y el alcance, o la respuesta de error.
 * @returns {Promise<{error: Response} | {session, alcance, puedeTurnoCerrado:boolean, localOperativoId:number|null}>}
 */
export async function contextoDeAnulacion(req, { permisoEscribir }) {
  const session = getUsuarioSession(req);
  if (!session) return { error: j({ ok: false, error: "No autenticado" }, 401) };
  for (const p of [PERMISO_VER_FINANZAS, permisoEscribir]) {
    const perm = checkPerm(session, p);
    if (!perm.ok) return { error: j({ ok: false, error: perm.error }, perm.status) };
  }
  const alcance = await alcanceDePagos(req, session, { permisoEscribir });
  if (alcance.error) {
    return { error: j({ ok: false, error: alcance.error, needsContexto: alcance.needsContexto }, alcance.status) };
  }
  return {
    session,
    alcance,
    puedeTurnoCerrado: checkPerm(session, PERMISO_TURNO_CERRADO).ok,
    // La ubicación que OPERA la sesión: la de la deuda o el gasto, o no anula.
    localOperativoId: alcance.vista?.localId ?? null,
  };
}

/** La respuesta de la vista previa, igual para las tres. */
export function respuestaDePrevia(previa) {
  const { plan, ...resto } = previa;
  return j({ ok: true, ...resto, ...plan });
}

/** El POST: la anulación en su transacción, con los rechazos en palabras. */
export async function ejecutarAnulacion(fn, { que }) {
  try {
    const r = await prisma.$transaction(fn, OPCIONES_TX);
    const { plan, ...resto } = r;
    return j({ ok: true, ...resto, ...plan });
  } catch (err) {
    if (err?.status && err?.code) return j({ ok: false, error: err.message, code: err.code }, err.status);
    console.error(`ERROR anulando ${que}:`, err);
    return j({ ok: false, error: `No se pudo anular ${que}: ${err.message}`, code: "ANULAR_FALLO" }, 500);
  }
}

/** Un rechazo de la vista previa (no encontrado), o el 500 con palabras. */
export function errorDePrevia(err, { que }) {
  if (err?.status && err?.code) return j({ ok: false, error: err.message, code: err.code }, err.status);
  console.error(`ERROR en la vista previa de anular ${que}:`, err);
  return j({ ok: false, error: `No se pudo evaluar la anulación ${que}: ${err.message}` }, 500);
}

/** El motivo del cuerpo del POST. */
export async function motivoDelCuerpo(req) {
  const body = await req.json().catch(() => ({}));
  return body?.motivo;
}
