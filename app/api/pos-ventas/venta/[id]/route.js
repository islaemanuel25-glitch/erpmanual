import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requirePerm } from "@/lib/authorize";
import { SELECT_VENTA_PARA_TICKET, armarVentaParaTicket } from "@/lib/pos-ventas/ventaParaTicket";

export async function GET(req, { params }) {
  try {
    const perm = requirePerm(req, "pos.usar");
    if (!perm.ok)
      return NextResponse.json(
        { ok: false, error: perm.error },
        { status: perm.status }
      );

    const { id } = await params;
    const ventaId = Number(id);
    if (!ventaId || isNaN(ventaId)) {
      return NextResponse.json(
        { ok: false, error: "ID de venta invalido" },
        { status: 400 }
      );
    }

    const venta = await prisma.venta.findUnique({
      where: { id: ventaId },
      select: SELECT_VENTA_PARA_TICKET,
    });

    // Lectura por ID: inexistente O de otro local → 404 (no revelar existencia).
    // Admin ("*") ve cualquier venta; un no-admin solo las de su local de sesión.
    if (!venta || (!perm.session?.esAdmin && venta.localId !== perm.session?.localId)) {
      return NextResponse.json(
        { ok: false, error: "Venta no encontrada" },
        { status: 404 }
      );
    }

    return NextResponse.json({ ok: true, venta: armarVentaParaTicket(venta) });
  } catch (err) {
    console.error("Error en GET /api/pos-ventas/venta/[id]:", err);
    // "Error interno" no le dice nada a nadie. Es la deuda que CLAUDE.md tiene
    // anotada —206 rutas contestan eso, y el día que producción se cayó fue lo
    // único que se vio—. Esta es la ruta de la que cuelga la reimpresión: si un
    // ticket no se puede recuperar, quien lo está buscando necesita saber por
    // qué, no que "hubo un error".
    return NextResponse.json(
      { ok: false, error: `No se pudo leer la venta: ${err.message}` },
      { status: 500 }
    );
  }
}
