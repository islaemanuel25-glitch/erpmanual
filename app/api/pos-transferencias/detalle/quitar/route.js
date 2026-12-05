// app/api/pos-transferencias/detalle/quitar/route.js
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { defaultModoEnvio } from "@/lib/conversiones/stock";
import { ESTADO_PEDIDO, sinCancelados } from "@/lib/pedidos/estados";
import { DATOS_LINEA_PENDIENTE } from "@/lib/pedidos/revisionDeLinea";
import {
  bloquearParDelPedido,
  bloquearFilaDelPedido,
  CANCELADO_EN_EL_MEDIO,
  MENSAJE_CANCELADO_EN_EL_MEDIO,
} from "@/lib/pedidos/bloqueoDelPedido";

/** Los estados en que el pedido ya salió o está saliendo: sus líneas no se tocan. */
const YA_SALIO = ["Enviado", "Enviando"];
const MENSAJE_YA_SALIO = "No se puede quitar un ítem de un pedido que ya se envió o se está enviando.";

export async function POST(req) {
  try {
    const session = getUsuarioSession(req);

    if (!session) {
      return NextResponse.json(
        { ok: false, error: "No autenticado" },
        { status: 401 }
      );
    }

    const perm = checkPerm(session, "pos_transferencias.enviar");
    if (!perm.ok) {
      return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });
    }

    const body = await req.json();
    const detalleId = Number(body.detalleId || 0);

    if (!detalleId)
      return NextResponse.json(
        { ok: false, error: "detalleId requerido" },
        { status: 400 }
      );

    // La línea de un pedido cancelado da 404, como cuando cancelar la borraba.
    const detalle = await prisma.posTransferenciaDetalle.findUnique({
      where: { id: detalleId, pos: sinCancelados() },
      include: {
        pos: { select: { origenId: true, destinoId: true, estado: true } },
        producto: { include: { base: true } },
      },
    });

    if (!detalle)
      return NextResponse.json(
        { ok: false, error: "Detalle no encontrado" },
        { status: 404 }
      );

    // Scope: no-admin solo puede operar sobre POS de su local (origen o destino).
    // ESCRITURA sobre recurso ajeno → 403.
    if (
      !session.esAdmin &&
      Number(session.localId) !== detalle.pos.origenId &&
      Number(session.localId) !== detalle.pos.destinoId
    ) {
      return NextResponse.json(
        { ok: false, error: "No autorizado para esta transferencia" },
        { status: 403 }
      );
    }

    // Enviando también: el envío ya está despachando estas líneas
    // (relevamiento sobre 76987ee: solo se frenaba Enviado).
    if (YA_SALIO.includes(detalle.pos.estado))
      return NextResponse.json(
        { ok: false, error: MENSAJE_YA_SALIO },
        { status: 400 }
      );

    // Si está Solicitado, solo depósito/admin puede modificar
    if (detalle.pos.estado === "Solicitado") {
      const isAdmin =
        Array.isArray(session.permisos) &&
        session.permisos.includes("*") &&
        !session.localId;

      if (!isAdmin) {
        const userLocal = await prisma.local.findUnique({
          where: { id: Number(session.localId) },
          select: { es_deposito: true },
        });

        if (!userLocal?.es_deposito) {
          return NextResponse.json(
            { ok: false, error: "Solo depósito/admin puede modificar una POS solicitada" },
            { status: 403 }
          );
        }
      }
    }

    // STOCK ORIGEN
    const stockOrigen = await prisma.stockLocal.findUnique({
      where: {
        localId_productoId: {
          localId: detalle.pos.origenId,
          productoId: detalle.productoId,
        },
      },
      select: { cantidad: true },
    });

    const stockActualOrigen = Number(stockOrigen?.cantidad || 0);

    // STOCK DESTINO
    const stockDestino = await prisma.stockLocal.findUnique({
      where: {
        localId_productoId: {
          localId: detalle.pos.destinoId,
          productoId: detalle.producto.baseId,
        },
      },
      select: { cantidad: true },
    });

    const stockActualDestino = Number(stockDestino?.cantidad || 0);

    // Si tiene sugerido > 0, volver a Sugeridos en vez de eliminar.
    const sugeridoActual = Number(detalle.sugerido || 0);

    // ── CON EL MISMO BLOQUEO QUE "VOLVER A PENDIENTE" Y QUE ENVIAR ──────────
    //
    // Antes esto escribía sin bloqueo, y se podía cruzar con `enviar`. Adentro
    // del bloqueo del par y la fila se vuelve a mirar el estado: lo que se
    // envió, se está enviando o se canceló entre la lectura de arriba y acá no
    // se toca.
    const accion = await prisma.$transaction(async (tx) => {
      await bloquearParDelPedido(tx, detalle.pos.origenId, detalle.pos.destinoId);
      const fila = await bloquearFilaDelPedido(tx, detalle.posTransferenciaId);
      if (fila?.estado === ESTADO_PEDIDO.CANCELADO) return CANCELADO_EN_EL_MEDIO;
      if (!fila || YA_SALIO.includes(fila.estado)) return null;
      if (sugeridoActual > 0) {
        // La MISMA limpieza que "Volver a pendiente" (`DATOS_LINEA_PENDIENTE`):
        // sin nada preparado, sin decidir, sin reemplazo y sin depósito que la
        // resolvió. Una línea "devuelta a sugeridos" es una línea pendiente.
        await tx.posTransferenciaDetalle.update({ where: { id: detalleId }, data: DATOS_LINEA_PENDIENTE });
        return "devuelto_a_sugerido";
      }
      await tx.posTransferenciaDetalle.delete({ where: { id: detalleId } });
      return "eliminado";
    });

    if (accion === CANCELADO_EN_EL_MEDIO) {
      return NextResponse.json({ ok: false, error: MENSAJE_CANCELADO_EN_EL_MEDIO }, { status: 409 });
    }
    if (!accion) {
      return NextResponse.json({ ok: false, error: MENSAJE_YA_SALIO }, { status: 400 });
    }

    const item = {
      detalleId,
      productoLocalId: detalle.productoId,
      baseId: detalle.producto.baseId,
      tipo: detalle.tipo,
      sugerido: sugeridoActual,
      preparado: 0,
      productoNombre: detalle.producto.nombre || detalle.producto.base.nombre,
      codigoBarra: detalle.producto.base.codigo_barra,

      stockActual: stockActualOrigen,
      cantidadReal: stockActualDestino,

      precioCosto: Number(
        detalle.producto?.precio_costo || detalle.producto.base.precio_costo
      ),
      unidadMedida: detalle.producto.base.unidad_medida,
      factorPack: Number(detalle.producto.base.factor_pack || 1),
      // El bulto lo lee la pantalla con la pieza única (tanda 10).
      modoCompraProveedor: detalle.producto.base.modoCompraProveedor ?? null,
      modoEnvio: detalle.producto.base.modo_envio || defaultModoEnvio(detalle.producto.base.unidad_medida || "unidad"),
    };

    return NextResponse.json({ ok: true, item, accion, error: null });
  } catch (err) {
    console.error("QUITAR DETALLE POS ERROR:", err);
    return NextResponse.json(
      { ok: false, error: "Error interno al quitar detalle" },
      { status: 500 }
    );
  }
}
