// app/api/pedidos/carrito/route.js
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { resolveLocalAndGrupo } from "@/lib/grupos";
import { itemDelPedido, BASE_CON_CATEGORIA } from "@/lib/pedidos/itemDelPedido";
import { sinCancelados } from "@/lib/pedidos/estados";
import { depositoEmpezo } from "@/lib/pedidos/bloqueoDelPedido";

export async function GET(req) {
  try {
    // Auth + localId + grupoId (soporta admin con contexto activo)
    const scope = await resolveLocalAndGrupo(req);
    if (scope.error) {
      return NextResponse.json(
        { ok: false, error: scope.error, needsContexto: scope.needsContexto || false },
        { status: scope.status }
      );
    }

    const { localId, grupoId, session } = scope;

    // Permisos
    const permisos = Array.isArray(session.permisos) ? session.permisos : [];
    if (!permisos.includes("*") && !permisos.includes("pedidos.ver")) {
      return NextResponse.json(
        { ok: false, error: "Sin permiso para ver pedidos" },
        { status: 403 }
      );
    }

    // Solo locales (no depósito) pueden usar Pedidos
    const localUser = await prisma.local.findUnique({
      where: { id: localId },
      select: { es_deposito: true },
    });

    if (localUser?.es_deposito) {
      return NextResponse.json(
        { ok: false, error: "Solo locales pueden usar Pedidos" },
        { status: 403 }
      );
    }

    const grupoDeposito = await prisma.grupoDeposito.findFirst({
      where: { grupoId },
      select: { localId: true },
    });

    if (!grupoDeposito) {
      return NextResponse.json(
        { ok: false, error: "No se encontró un depósito para el grupo" },
        { status: 400 }
      );
    }

    const depositoId = grupoDeposito.localId;

    // Buscar POS borrador activa para este par (depósito->local)
    // Sin filtrar por usuarioId: todos los usuarios del local comparten el mismo borrador.
    const pos = await prisma.posTransferencia.findFirst({
      where: sinCancelados({
        origenId: depositoId,
        destinoId: localId,
        estado: { in: ["Borrador", "Preparando"] },
      }),
      orderBy: { createdAt: "desc" },
      include: {
        detalles: {
          include: {
            producto: {
              include: BASE_CON_CATEGORIA,
            },
          },
        },
      },
    });

    // Verificar si hay un pedido "Solicitado" pendiente para este par
    const posPendiente = await prisma.posTransferencia.findFirst({
      where: sinCancelados({
        origenId: depositoId,
        destinoId: localId,
        estado: "Solicitado",
      }),
      orderBy: { solicitadoAt: "desc" },
      include: {
        detalles: {
          include: {
            producto: {
              include: BASE_CON_CATEGORIA,
            },
          },
        },
      },
    });

    const empezoElPendiente = posPendiente ? await depositoEmpezo(prisma, posPendiente) : false;
    // Lo que el chat sumó a este pedido y el local todavía no aceptó
    // (`PosTransferenciaPorAceptar`). La pantalla lo trae como cambios sin
    // confirmar de "Sumar productos" (`cambiosPorAceptar`). Empezado ya no se
    // puede aceptar: no viaja.
    const porAceptar =
      posPendiente && !empezoElPendiente
        ? (
            await prisma.posTransferenciaPorAceptar.findMany({
              where: { posTransferenciaId: posPendiente.id },
              orderBy: { id: "asc" },
              include: { producto: { include: BASE_CON_CATEGORIA } },
            })
          ).map((p) => ({
            // La ficha del producto, la misma de una línea (`itemDelPedido`):
            // la computadora la muestra en "Lo que pedí".
            ...itemDelPedido({ id: null, productoId: p.productoId, sugerido: 0, preparado: 0, unidadSugerida: p.unidad, producto: p.producto }),
            agregar: Number(p.agregar),
            unidad: p.unidad,
          }))
        : [];

    const pendiente = posPendiente
      ? {
          posId: posPendiente.id,
          estado: posPendiente.estado,
          solicitadoAt: posPendiente.solicitadoAt,
          createdAt: posPendiente.createdAt,
          // Mientras el depósito no lo empezó, el local le sigue sumando
          // productos (`set-cantidad` escribe en este pedido). Desde que lo
          // empezó, la pantalla lo muestra apagado. El criterio es UNO y vive
          // en `lib/pedidos/bloqueoDelPedido.js`.
          depositoEmpezo: empezoElPendiente,
          porAceptar,
          // El mismo renglón que el borrador: para que la tarjeta del pedido
          // enviado sea la misma tarjeta viva del borrador.
          items: posPendiente.detalles.map(itemDelPedido),
          itemCount: posPendiente.detalles.length,
        }
      : null;

    if (!pos) {
      return NextResponse.json({
        ok: true,
        posId: null,
        items: [],
        itemCount: 0,
        pendiente,
      });
    }

    const items = pos.detalles.map(itemDelPedido);

    return NextResponse.json({
      ok: true,
      posId: pos.id,
      estado: pos.estado,
      items,
      itemCount: items.length,
      pendiente,
    });
  } catch (err) {
    console.error("Error pedidos/carrito:", err);
    return NextResponse.json(
      { ok: false, error: "Error interno" },
      { status: 500 }
    );
  }
}
