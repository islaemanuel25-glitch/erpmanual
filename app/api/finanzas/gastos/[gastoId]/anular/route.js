// app/api/finanzas/gastos/[gastoId]/anular/route.js
//
// ANULAR UN GASTO ENTERO (tanda 9, 2026-12-06). El gasto no se borra: se marca
// con quién, cuándo y por qué, y deja de sumar en el resumen y de figurar en
// Pendientes. Anula también TODOS sus pagos vigentes, cada uno con su
// compensación de caja si salió de una (en el turno donde pasó el pago, con el
// cierre ajustado si ese turno ya está cerrado).
//
// GET: la vista previa, sin escribir. POST { motivo }: anula. La regla vive en
// `lib/finanzas/anulacionDePagosServer.js`. Lo usa la herramienta MCP
// `anular_gasto`; el botón de la pantalla todavía no existe (Figma primero).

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

const QUE = "el gasto";

export async function GET(req, { params }) {
  try {
    const ctx = await contextoDeAnulacion(req, { permisoEscribir: PERMISO_REGISTRAR_GASTOS });
    if (ctx.error) return ctx.error;
    const { gastoId } = await params;
    const previa = await previaAnulacionGasto(prisma, {
      gastoId: Number(gastoId),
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
  const { gastoId } = await params;
  const motivo = await motivoDelCuerpo(req);
  return ejecutarAnulacion(
    (tx) =>
      anularGasto(tx, {
        gastoId: Number(gastoId),
        localOperativoId: ctx.localOperativoId,
        puedeTurnoCerrado: ctx.puedeTurnoCerrado,
        usuarioId: Number(ctx.session.id),
        motivo,
        enAlcance: (g) => gastoEnAlcance(g, ctx.alcance),
      }),
    { que: QUE }
  );
}
