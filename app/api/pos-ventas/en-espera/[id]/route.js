// app/api/pos-ventas/en-espera/[id]/route.js
//
// DESCARTAR UNA VENTA EN ESPERA: se borra, y la fila de la Bitácora dice que
// se descartó (`venta_en_espera.descartar`, lib/auditoria/interceptor.js).

import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { contextoDelPos, rechazo } from "@/lib/pos-ventas/ventaEnEsperaServidor";

export async function DELETE(req, { params }) {
  try {
    const { id } = await params;
    const ventaId = Number(id);
    if (!Number.isInteger(ventaId) || ventaId <= 0) return rechazo(400, "Venta en espera inválida.");
    const ctx = await contextoDelPos(req, req.nextUrl.searchParams.get("localId"));
    if (ctx.respuesta) return ctx.respuesta;
    // `deleteMany` con el local: una venta de otra ubicación no se toca, y si
    // otra caja la retomó o la descartó recién, no hay nada que borrar.
    const { count } = await prisma.ventaEnEspera.deleteMany({ where: { id: ventaId, localId: ctx.localId } });
    if (count === 0) return rechazo(404, "Esa venta en espera ya no está: la retomó otra caja o ya se descartó.");
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[pos-ventas/en-espera DELETE]", err);
    return rechazo(500, "No se pudo descartar la venta en espera.");
  }
}
