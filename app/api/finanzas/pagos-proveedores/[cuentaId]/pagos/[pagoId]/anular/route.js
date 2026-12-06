// app/api/finanzas/pagos-proveedores/[cuentaId]/pagos/[pagoId]/anular/route.js
//
// ANULAR UN PAGO A PROVEEDOR (tanda 9, 2026-12-06). El pago no se borra: se
// marca con quién, cuándo y por qué, deja de contar en el saldo de la cuenta
// —la deuda vuelve— y, si salió de una caja, se registra un ingreso que
// compensa el retiro en el turno donde pasó el pago (con el cierre ajustado si
// ese turno ya está cerrado). La compra NO se anula: con el pago anulado, se
// puede anular aparte.
//
// GET: la vista previa, sin escribir. POST { motivo }: anula. La regla vive en
// `lib/finanzas/anulacionDePagosServer.js`; acá, permisos y alcance. Lo usa la
// herramienta MCP `anular_pago_proveedor`; el botón de la pantalla todavía no
// existe (se diseña primero en Figma).

import prisma from "@/lib/prisma";
import { PERMISO_REGISTRAR_PAGOS } from "@/lib/finanzas/pagosProveedores";
import { cuentaEnAlcance } from "@/lib/finanzas/pagosProveedoresServer";
import { anularPagoProveedor, previaAnulacionPagoProveedor } from "@/lib/finanzas/anulacionDePagosServer";
import {
  contextoDeAnulacion,
  ejecutarAnulacion,
  errorDePrevia,
  motivoDelCuerpo,
  respuestaDePrevia,
} from "@/lib/finanzas/rutaDeAnulacion";

const QUE = "el pago";

async function leerParams(params) {
  const { cuentaId, pagoId } = await params;
  return { cuentaId: Number(cuentaId), pagoId: Number(pagoId) };
}

export async function GET(req, { params }) {
  try {
    const ctx = await contextoDeAnulacion(req, { permisoEscribir: PERMISO_REGISTRAR_PAGOS });
    if (ctx.error) return ctx.error;
    const { cuentaId, pagoId } = await leerParams(params);
    const previa = await previaAnulacionPagoProveedor(prisma, {
      pagoId,
      localOperativoId: ctx.localOperativoId,
      puedeTurnoCerrado: ctx.puedeTurnoCerrado,
      // El pago tiene que ser de ESTA cuenta, y la cuenta del alcance de VER.
      enAlcance: (c) => c.id === cuentaId && cuentaEnAlcance(c, ctx.alcance),
    });
    return respuestaDePrevia(previa);
  } catch (err) {
    return errorDePrevia(err, { que: QUE });
  }
}

export async function POST(req, { params }) {
  const ctx = await contextoDeAnulacion(req, { permisoEscribir: PERMISO_REGISTRAR_PAGOS });
  if (ctx.error) return ctx.error;
  const { cuentaId, pagoId } = await leerParams(params);
  const motivo = await motivoDelCuerpo(req);
  return ejecutarAnulacion(
    (tx) =>
      anularPagoProveedor(tx, {
        pagoId,
        localOperativoId: ctx.localOperativoId,
        puedeTurnoCerrado: ctx.puedeTurnoCerrado,
        usuarioId: Number(ctx.session.id),
        motivo,
        enAlcance: (c) => c.id === cuentaId && cuentaEnAlcance(c, ctx.alcance),
      }),
    { que: QUE }
  );
}
