// app/api/finanzas/gastos/[gastoId]/pagos/[pagoId]/anular/route.js
//
// ANULAR UN PAGO DE UN GASTO, sin anular el gasto (tanda 9, 2026-12-06). El
// pago se marca, deja de contar en el saldo del gasto —que vuelve a deber— y,
// si salió de una caja, se compensa con un ingreso en el turno donde pasó.
//
// GET: la vista previa, sin escribir. POST { motivo }: anula. Mismo plan que
// anular el gasto entero (`previaAnulacionGasto` con `pagoId`).

import prisma from "@/lib/prisma";
import { PERMISO_REGISTRAR_GASTOS, gastoEnAlcance } from "@/lib/finanzas/gastos";
import { anularGasto, previaAnulacionGasto } from "@/lib/finanzas/anulacionDePagosServer";
import {
  contextoDeAnulacion,
  ejecutarAnulacion,
  errorDePrevia,
  motivoDelCuerpo,
  respuestaDePrevia,
} from "@/lib/finanzas/rutaDeAnulacion";

const QUE = "el pago del gasto";

async function leerParams(params) {
  const { gastoId, pagoId } = await params;
  return { gastoId: Number(gastoId), pagoId: Number(pagoId) };
}

export async function GET(req, { params }) {
  try {
    const ctx = await contextoDeAnulacion(req, { permisoEscribir: PERMISO_REGISTRAR_GASTOS });
    if (ctx.error) return ctx.error;
    const { gastoId, pagoId } = await leerParams(params);
    const previa = await previaAnulacionGasto(prisma, {
      gastoId,
      pagoId,
      localOperativoId: ctx.localOperativoId,
      puedeTurnoCerrado: ctx.puedeTurnoCerrado,
      enAlcance: (g) => gastoEnAlcance(g, ctx.alcance),
    });
    return respuestaDePrevia(previa);
  } catch (err) {
    return errorDePrevia(err, { que: QUE });
  }
}

export async function POST(req, { params }) {
  const ctx = await contextoDeAnulacion(req, { permisoEscribir: PERMISO_REGISTRAR_GASTOS });
  if (ctx.error) return ctx.error;
  const { gastoId, pagoId } = await leerParams(params);
  const motivo = await motivoDelCuerpo(req);
  return ejecutarAnulacion(
    (tx) =>
      anularGasto(tx, {
        gastoId,
        pagoId,
        localOperativoId: ctx.localOperativoId,
        puedeTurnoCerrado: ctx.puedeTurnoCerrado,
        usuarioId: Number(ctx.session.id),
        motivo,
        enAlcance: (g) => gastoEnAlcance(g, ctx.alcance),
      }),
    { que: QUE }
  );
}
