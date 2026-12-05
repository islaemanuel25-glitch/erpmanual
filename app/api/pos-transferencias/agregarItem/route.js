// app/api/pos-transferencias/agregarItem/route.js
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { defaultModoEnvio, elDepositoCuentaPorKilo, esProductoFiambre } from "@/lib/conversiones/stock";
import { esComboBase } from "@/lib/combos/guards";
import { esDepositoDelPedido, mensajeNoEstaEnElCatalogo, productoDelDeposito } from "@/lib/pedidos/depositosDelPedido";
import { ESTADO_PEDIDO, sinCancelados } from "@/lib/pedidos/estados";
import {
  bloquearParDelPedido,
  bloquearFilaDelPedido,
  CANCELADO_EN_EL_MEDIO,
  MENSAJE_CANCELADO_EN_EL_MEDIO,
} from "@/lib/pedidos/bloqueoDelPedido";
import { descartarSiElDepositoEmpezo } from "@/lib/pedidos/loPorAceptar";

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

    const posId = Number(body.posId || 0);
    const productoLocalId = Number(body.productoLocalId || 0);
    const cantidad = Number(body.cantidad || 0);
    const tiposPermitidos = ["manual", "rotura"];
    const tipo = tiposPermitidos.includes(body.tipo) ? body.tipo : "sugerido";

    if (!posId || !productoLocalId || cantidad <= 0) {
      return NextResponse.json(
        {
          ok: false,
          error: "posId, productoLocalId y cantidad válidos requeridos",
        },
        { status: 400 }
      );
    }

    // ================================
    // 1) OBTENER POS (origen + destino)
    // ================================
    const pos = await prisma.posTransferencia.findUnique({
      where: sinCancelados({ id: posId }),
      select: { id: true, estado: true, origenId: true, destinoId: true },
    });

    if (!pos) {
      return NextResponse.json(
        { ok: false, error: "POS inexistente" },
        { status: 404 }
      );
    }

    // Scope: no-admin solo puede operar sobre POS de su local (origen o destino).
    // ESCRITURA sobre recurso ajeno → 403.
    // Los depósitos de la empresa del local también: arman el mismo pedido.
    const esDeposito = await esDepositoDelPedido(prisma, session.localId, pos);
    if (!session.esAdmin && Number(session.localId) !== pos.destinoId && !esDeposito) {
      return NextResponse.json(
        { ok: false, error: "No autorizado para esta transferencia" },
        { status: 403 }
      );
    }
    // Lo agregado lo resolvió quien lo agrega (2026-10-28); el admin sin local,
    // como el origen del pedido.
    const resuelve = esDeposito ? Number(session.localId) : pos.origenId;

    if (pos.estado === "Enviado") {
      return NextResponse.json(
        { ok: false, error: "La POS ya fue enviada" },
        { status: 400 }
      );
    }

    // ================================
    // 2) PRODUCTO DEL ORIGEN
    // ================================
    const productoLocal = await prisma.productoLocal.findFirst({
      where: {
        id: productoLocalId,
        localId: pos.origenId,
      },
      include: {
        base: true,
      },
    });

    if (!productoLocal) {
      return NextResponse.json(
        { ok: false, error: "Producto del origen inexistente" },
        { status: 404 }
      );
    }

    // Los combos no se transfieren: se transfieren sus componentes.
    if (esComboBase(productoLocal.base)) {
      return NextResponse.json(
        { ok: false, error: "Los combos no se transfieren; se transfieren sus componentes." },
        { status: 400 }
      );
    }

    // El catálogo del pedido es el del origen; lo que agrega otro depósito sale
    // de SU stock, así que tiene que estar en su catálogo.
    if (resuelve !== pos.origenId && !(await productoDelDeposito(prisma, resuelve, productoLocal.baseId))) {
      const deposito = await prisma.local.findUnique({ where: { id: resuelve }, select: { nombre: true } });
      return NextResponse.json(
        { ok: false, error: mensajeNoEstaEnElCatalogo(productoLocal.nombre || productoLocal.base.nombre, deposito?.nombre ?? "este depósito") },
        { status: 409 }
      );
    }

    // ================================
    // 3) STOCK DEL ORIGEN (DEPÓSITO)
    // ================================
    const stockOrigen = await prisma.stockLocal.findUnique({
      where: {
        localId_productoId: {
          localId: pos.origenId,
          productoId: productoLocalId,
        },
      },
      select: { cantidad: true },
    });

    const stockActualOrigen = Number(stockOrigen?.cantidad || 0);

    // ================================
    // 4) STOCK DEL DESTINO (LOCAL)
    // ================================
    const stockDestino = await prisma.stockLocal.findUnique({
      where: {
        localId_productoId: {
          localId: pos.destinoId,
          productoId: productoLocal.baseId, // producto base
        },
      },
      select: { cantidad: true },
    });

    const stockActualDestino = Number(stockDestino?.cantidad || 0);

    // ================================
    // 5) DETALLE
    // ================================
    // Inferir unidades desde modo_envio + factorPack
    const factorPack = Number(productoLocal.base.factor_pack || 1);
    const efectivo = productoLocal.base.modo_envio || defaultModoEnvio(productoLocal.base.unidad_medida || "unidad");
    const unidadDefault = efectivo === "SOLO_UNIDAD" ? "UNIDAD" : (factorPack > 1 ? "BULTO" : "UNIDAD");
    const unidadSugerida = body.sugeridoUnidad && (body.sugeridoUnidad === "BULTO" || body.sugeridoUnidad === "UNIDAD")
      ? body.sugeridoUnidad
      : unidadDefault;
    const unidadPreparada = body.unidadPreparada && (body.unidadPreparada === "BULTO" || body.unidadPreparada === "UNIDAD")
      ? body.unidadPreparada
      : unidadSugerida;

    // ── EL MISMO BLOQUEO QUE EL LOCAL ───────────────────────────────────────
    // Lo preparado EMPIEZA un pedido enviado (`depositoEmpezo`). Con el mismo
    // bloqueo del par y la fila que toma `set-cantidad`, el local y esto no se
    // pisan; y la búsqueda de la línea va adentro, junto con la escritura.
    // Ver `lib/pedidos/bloqueoDelPedido.js`.
    const detalle = await prisma.$transaction(async (tx) => {
      await bloquearParDelPedido(tx, pos.origenId, pos.destinoId);
      const fila = await bloquearFilaDelPedido(tx, posId);
      if (fila?.estado === ESTADO_PEDIDO.CANCELADO) return CANCELADO_EN_EL_MEDIO;
      if (!fila || fila.estado === "Enviado" || fila.estado === "Enviando") return null;

      const existente = await tx.posTransferenciaDetalle.findFirst({
        where: {
          posTransferenciaId: posId,
          productoId: productoLocalId,
          pos: sinCancelados(),
        },
      });

      let escrito;
      if (existente) {
        escrito = await tx.posTransferenciaDetalle.update({
          where: { id: existente.id },
          data: {
            preparado: Number(existente.preparado || 0) + cantidad,
            resueltoPorDepositoId: resuelve,
            ...(tipo === "sugerido" ? { sugerido: cantidad, unidadSugerida, unidadPreparada } : { unidadPreparada }),
          },
          include: { resueltoPorDeposito: { select: { nombre: true } } },
        });
      } else {
        escrito = await tx.posTransferenciaDetalle.create({
          data: {
            posTransferenciaId: posId,
            productoId: productoLocalId,
            sugerido: tipo === "sugerido" ? cantidad : 0,
            preparado: cantidad,
            tipo,
            unidadSugerida,
            unidadPreparada,
            resueltoPorDepositoId: resuelve,
          },
          include: { resueltoPorDeposito: { select: { nombre: true } } },
        });
      }
      // Lo preparado empieza el pedido: lo por aceptar ya no se puede aceptar.
      await descartarSiElDepositoEmpezo(tx, fila);
      return escrito;
    });

    if (detalle === CANCELADO_EN_EL_MEDIO) {
      return NextResponse.json({ ok: false, error: MENSAJE_CANCELADO_EN_EL_MEDIO }, { status: 409 });
    }

    if (!detalle) {
      return NextResponse.json(
        { ok: false, error: "La POS ya fue enviada" },
        { status: 400 }
      );
    }

    // ================================
    // 6) DEVOLVER VALORES CORRECTOS
    // ================================
    const item = {
      detalleId: detalle.id,
      productoLocalId,
      baseId: productoLocal.baseId,
      productoNombre: productoLocal.nombre || productoLocal.base.nombre,
      codigoBarra: productoLocal.base.codigo_barra,

      // ✔ ESTE ES EL MODELO FINAL
      stockActual: stockActualOrigen,          // stock del depósito
      cantidadReal: stockActualDestino,        // stock del local destino

      unidadMedida: productoLocal.base.unidad_medida || "unidad",
      factorPack: Number(productoLocal.base.factor_pack || 1),
      // El bulto lo lee la pantalla con la pieza única (tanda 10).
      modoCompraProveedor: productoLocal.base.modoCompraProveedor ?? null,
      precioCosto: Number(
        productoLocal.precio_costo || productoLocal.base.precio_costo || 0
      ),

      sugerido: Number(detalle.sugerido || 0),
      preparado: Number(detalle.preparado || 0),
      tipo: detalle.tipo,
      unidadSugerida: detalle.unidadSugerida,
      unidadPreparada: detalle.unidadPreparada,
      resueltoPorDepositoId: detalle.resueltoPorDepositoId,
      resueltoPorNombre: detalle.resueltoPorDeposito?.nombre ?? null,
      modoEnvio: productoLocal.base.modo_envio || efectivo,
      esFiambre: esProductoFiambre(productoLocal.base),
      modoVentaDeposito: productoLocal.base.modoVentaDeposito || "PESO",
      pesoReferenciaKg: esProductoFiambre(productoLocal.base) ? Number(productoLocal.base.pesoReferenciaKg || 0) : null,
      // Lo mismo que `detalle`: lo agregado por peso también se pesa.
      seCargaEnKilos: elDepositoCuentaPorKilo(productoLocal.base),
    };

    return NextResponse.json({
      ok: true,
      item,
      error: null,
    });
  } catch (err) {
    console.error("Error agregarItem:", err);
    return NextResponse.json(
      { ok: false, error: "Error interno al agregar item" },
      { status: 500 }
    );
  }
}
