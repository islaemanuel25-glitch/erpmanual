// app/api/pos-transferencias/solicitar/route.js
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getUsuarioSession } from "@/lib/auth";
import { requireOperadorSegunConfig } from "@/lib/operador";
import { sinCancelados } from "@/lib/pedidos/estados";
import { bloquearParDelPedido, bloquearFilaDelPedido } from "@/lib/pedidos/bloqueoDelPedido";

export async function POST(req) {
  try {
    const session = getUsuarioSession(req);
    if (!session) {
      return NextResponse.json(
        { ok: false, error: "No autenticado" },
        { status: 401 }
      );
    }

    // Local autorizado = el de la sesión (identidad del JWT, no del body). El
    // scope de propiedad del POS (origen/destino) se valida más abajo. Para
    // DUEÑO_LOCAL el bypass de operario solo aplica en su propio local.
    const gateOp = await requireOperadorSegunConfig(req, session, { localId: session.localId });
    if (!gateOp.ok) {
      return NextResponse.json(
        { ok: false, error: gateOp.error, needsOperador: true },
        { status: gateOp.status }
      );
    }

    // Si es local (no admin/depósito), exigir pedidos.solicitar
    const permisos = Array.isArray(session.permisos) ? session.permisos : [];
    const esAdmin = permisos.includes("*") && !session.localId;

    if (!esAdmin && session.localId) {
      const localSol = await prisma.local.findUnique({
        where: { id: Number(session.localId) },
        select: { es_deposito: true },
      });

      if (!localSol?.es_deposito && !permisos.includes("pedidos.solicitar")) {
        return NextResponse.json(
          { ok: false, error: "Sin permiso para solicitar pedidos" },
          { status: 403 }
        );
      }
    }

    const body = await req.json();
    const posId = Number(body.posId || 0);

    if (!posId) {
      return NextResponse.json(
        { ok: false, error: "posId requerido" },
        { status: 400 }
      );
    }

    const pos = await prisma.posTransferencia.findUnique({
      where: sinCancelados({ id: posId }),
      include: { _count: { select: { detalles: true } } },
    });

    if (!pos) {
      return NextResponse.json(
        { ok: false, error: "POS no encontrada" },
        { status: 404 }
      );
    }

    // Scope: no-admin solo puede solicitar POS de su local (origen o destino).
    // ESCRITURA sobre recurso ajeno → 403.
    if (
      !esAdmin &&
      Number(session.localId) !== pos.origenId &&
      Number(session.localId) !== pos.destinoId
    ) {
      return NextResponse.json(
        { ok: false, error: "No autorizado para esta transferencia" },
        { status: 403 }
      );
    }

    if (!["Borrador", "Preparando"].includes(pos.estado)) {
      return NextResponse.json(
        { ok: false, error: `No se puede solicitar una POS en estado "${pos.estado}"` },
        { status: 400 }
      );
    }

    if (pos._count.detalles === 0) {
      return NextResponse.json(
        { ok: false, error: "Agregá al menos un producto antes de solicitar" },
        { status: 400 }
      );
    }

    // ── UN SOLO PEDIDO SOLICITADO POR PAR, BAJO EL BLOQUEO DEL PAR (AUD-58) ──
    //
    // La regla es la de siempre: un local tiene a lo sumo un pedido Solicitado
    // con su depósito (el que el local sigue sumando hasta que el depósito lo
    // empieza, `pedidoQueSeArma`). Un pedido cancelado no cuenta: el local
    // puede volver a pedir (Tanda 9A).
    //
    // Antes se miraba con un `findFirst` y se escribía después, sin bloqueo:
    // dos borradores del mismo par —`nueva` abre uno por usuario— solicitados
    // a la vez pasaban los dos la mirada y quedaban DOS Solicitado, que el
    // depósito podía preparar dos veces. Ahora se toma el bloqueo del par —el
    // mismo, y en el mismo orden, que `set-cantidad`, `cargar-lista` y las
    // rutas del depósito (`lib/pedidos/bloqueoDelPedido.js`)— y la fila se
    // relee: el segundo espera al primero, ve su Solicitado y se rechaza
    // diciendo cuál es el pedido que ya salió.
    const resultado = await prisma.$transaction(async (tx) => {
      await bloquearParDelPedido(tx, pos.origenId, pos.destinoId);
      const fila = await bloquearFilaDelPedido(tx, posId);
      if (!fila || !["Borrador", "Preparando"].includes(fila.estado)) {
        return { rechazo: `No se puede solicitar una POS en estado "${fila?.estado ?? pos.estado}"`, status: 400 };
      }
      const existente = await tx.posTransferencia.findFirst({
        where: sinCancelados({
          estado: "Solicitado",
          origenId: pos.origenId,
          destinoId: pos.destinoId,
          id: { not: posId },
        }),
        select: { id: true },
      });
      if (existente) {
        return {
          rechazo: `Ya hay un pedido enviado de este local al depósito (pedido #${existente.id}). Este no se envió: sumale los productos a ese pedido, o esperá a que el depósito lo procese.`,
          status: 409,
        };
      }
      const updated = await tx.posTransferencia.update({
        where: { id: posId },
        data: {
          estado: "Solicitado",
          origenManual: true,
          solicitadoAt: new Date(),
          solicitadoPorUserId: session.id,
        },
      });
      return { updated };
    });

    if (resultado.rechazo) {
      return NextResponse.json({ ok: false, error: resultado.rechazo }, { status: resultado.status });
    }
    const { updated } = resultado;

    return NextResponse.json({
      ok: true,
      item: {
        id: updated.id,
        estado: updated.estado,
        origenId: updated.origenId,
        destinoId: updated.destinoId,
        origenManual: updated.origenManual,
        solicitadoAt: updated.solicitadoAt,
      },
    });
  } catch (err) {
    console.error("Error solicitar POS:", err);
    return NextResponse.json(
      { ok: false, error: "Error interno al solicitar pedido" },
      { status: 500 }
    );
  }
}
