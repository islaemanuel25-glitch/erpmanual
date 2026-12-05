import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { defaultModoEnvio, esProductoFiambre } from "@/lib/conversiones/stock";
import { ESTADO_PEDIDO, sinCancelados } from "@/lib/pedidos/estados";
import { DATOS_LINEA_PENDIENTE } from "@/lib/pedidos/revisionDeLinea";
import { descartarSiElDepositoEmpezo } from "@/lib/pedidos/loPorAceptar";
import { INCLUDE_REEMPLAZO, reemplazoDeLinea } from "@/lib/pedidos/reemplazoDeLinea";
import { productoDelCatalogoLocal } from "@/lib/productos/buscarCatalogoLocal";
import { esDepositoDelPedido, mensajeNoEstaEnElCatalogo, productoDelDeposito } from "@/lib/pedidos/depositosDelPedido";
import {
  bloquearParDelPedido,
  bloquearFilaDelPedido,
  CANCELADO_EN_EL_MEDIO,
  MENSAJE_CANCELADO_EN_EL_MEDIO,
} from "@/lib/pedidos/bloqueoDelPedido";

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
    const sugerido =
      body.sugerido !== undefined ? Number(body.sugerido) : undefined;
    const preparado =
      body.preparado !== undefined ? Number(body.preparado) : undefined;
    const unidadSugerida = body.unidadSugerida && (body.unidadSugerida === "BULTO" || body.unidadSugerida === "UNIDAD" || body.unidadSugerida === "PIEZA")
      ? body.unidadSugerida
      : undefined;
    const unidadPreparada = body.unidadPreparada && (body.unidadPreparada === "BULTO" || body.unidadPreparada === "UNIDAD" || body.unidadPreparada === "PIEZA")
      ? body.unidadPreparada
      : undefined;

    if (!detalleId) {
      return NextResponse.json(
        { ok: false, error: "detalleId requerido" },
        { status: 400 }
      );
    }

    // La línea de un pedido cancelado da 404, como cuando cancelar la borraba.
    const detalle = await prisma.posTransferenciaDetalle.findUnique({
      where: { id: detalleId, pos: sinCancelados() },
      include: {
        pos: {
          select: { id: true, estado: true, origenId: true, destinoId: true },
        },
        producto: {
          include: { base: true },
        },
      },
    });

    if (!detalle) {
      return NextResponse.json(
        { ok: false, error: "Detalle no encontrado" },
        { status: 404 }
      );
    }

    // Scope: no-admin solo puede operar sobre POS de su local (origen o destino).
    // ESCRITURA sobre recurso ajeno → 403.
    // Los depósitos de la empresa del local también: arman el mismo pedido.
    if (
      !session.esAdmin &&
      Number(session.localId) !== detalle.pos.destinoId &&
      !(await esDepositoDelPedido(prisma, session.localId, detalle.pos))
    ) {
      return NextResponse.json(
        { ok: false, error: "No autorizado para esta transferencia" },
        { status: 403 }
      );
    }

    if (detalle.pos.estado === "Enviado") {
      return NextResponse.json(
        { ok: false, error: "No se puede editar un detalle de una POS enviada" },
        { status: 400 }
      );
    }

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

    // Determinar si el usuario es depósito/admin o local
    const isAdminUser =
      Array.isArray(session.permisos) &&
      session.permisos.includes("*") &&
      !session.localId;

    let esDeposito = isAdminUser;
    if (!isAdminUser && session.localId) {
      const userLocal = await prisma.local.findUnique({
        where: { id: Number(session.localId) },
        select: { es_deposito: true },
      });
      esDeposito = !!userLocal?.es_deposito;
    }

    const baseProducto = detalle.producto?.base;
    const esFiambre = esProductoFiambre(baseProducto);
    const pesoReferenciaKg = Number(baseProducto?.pesoReferenciaKg || 0);

    const data = {};

    // Local → solo puede modificar sugerido/unidadSugerida
    // Depósito/Admin → solo puede modificar preparado/unidadPreparada
    // Si entra PIEZA: convertir SIEMPRE a kg antes de persistir (stock real en kg)
    if (esDeposito) {
      if (preparado !== undefined) {
        if (isNaN(preparado) || preparado < 0) {
          return NextResponse.json(
            { ok: false, error: "preparado debe ser un número válido" },
            { status: 400 }
          );
        }
        if (unidadPreparada === "PIEZA") {
          if (!esFiambre || pesoReferenciaKg <= 0) {
            return NextResponse.json(
              { ok: false, error: "Este producto no admite cantidad en piezas" },
              { status: 400 }
            );
          }
          // Depósito opera en PIEZAS: guardar la cantidad en piezas tal cual.
          data.preparado = preparado;
          data.unidadPreparada = "UNIDAD";
        } else {
          data.preparado = preparado;
          if (unidadPreparada !== undefined) data.unidadPreparada = unidadPreparada;
        }
      } else if (unidadPreparada !== undefined && unidadPreparada !== "PIEZA") {
        data.unidadPreparada = unidadPreparada;
      }
    } else {
      if (sugerido !== undefined) {
        if (isNaN(sugerido) || sugerido < 0) {
          return NextResponse.json(
            { ok: false, error: "sugerido debe ser un número válido" },
            { status: 400 }
          );
        }
        if (unidadSugerida === "PIEZA") {
          if (!esFiambre || pesoReferenciaKg <= 0) {
            return NextResponse.json(
              { ok: false, error: "Este producto no admite cantidad en piezas" },
              { status: 400 }
            );
          }
          // Depósito opera en PIEZAS: guardar la cantidad en piezas tal cual.
          data.sugerido = sugerido;
          data.unidadSugerida = "UNIDAD";
        } else {
          data.sugerido = sugerido;
          if (unidadSugerida !== undefined) data.unidadSugerida = unidadSugerida;
        }
      } else if (unidadSugerida !== undefined && unidadSugerida !== "PIEZA") {
        data.unidadSugerida = unidadSugerida;
      }
    }

    // Escribir lo preparado es DECIDIR la línea, también en 0: "va 0" deja de
    // ser lo mismo que "todavía no la miré". Ver `lib/pedidos/revisionDeLinea.js`.
    if (data.preparado !== undefined) data.revisadoEn = new Date();

    // "Volver a pendiente" (`pendiente: true`): deshace la decisión del
    // depósito —la marca y la cantidad—, y solo el depósito, igual que escribir
    // lo preparado. Pisa lo de arriba: si vino también un `preparado`, manda
    // volver a pendiente. Con el pedido enviado cae en los rechazos de siempre.
    if (esDeposito && body.pendiente === true) Object.assign(data, DATOS_LINEA_PENDIENTE);

    // ── CAMBIAR POR OTRO (2026-11-03) ────────────────────────────────────────
    // `reemplazoProductoId`: el producto que va EN LUGAR del pedido, con
    // `preparado` y `unidadPreparada` de ESE producto. Tiene que estar en el
    // catálogo del depósito que la resuelve —sale de su stock (`enviar`)—, y si
    // es el mismo producto que se pidió no es un cambio: queda como va lo
    // pedido, igual que "Va completo". Lo pedido (`productoId`) no se toca.
    //
    // Escribir lo preparado SIN `reemplazoProductoId` —va completo, corregir,
    // "No hay"— es decidir sobre lo pedido, así que borra un cambio anterior; y
    // volver a pendiente ya lo borró arriba (`DATOS_LINEA_PENDIENTE`).
    const resuelveLinea = isAdminUser ? detalle.pos.origenId : Number(session.localId);
    let reemplazo = null;
    if (esDeposito && body.pendiente !== true && body.reemplazoProductoId != null) {
      if (data.preparado === undefined || !(data.preparado > 0)) {
        return NextResponse.json(
          { ok: false, error: "Falta la cantidad que va." },
          { status: 400 }
        );
      }
      reemplazo = await productoDelCatalogoLocal(prisma, { localId: resuelveLinea, productoLocalId: body.reemplazoProductoId });
      if (!reemplazo) {
        const deposito = await prisma.local.findUnique({ where: { id: resuelveLinea }, select: { nombre: true } });
        return NextResponse.json(
          { ok: false, error: mensajeNoEstaEnElCatalogo("Ese producto", deposito?.nombre ?? "este depósito") },
          { status: 409 }
        );
      }
      if (reemplazo.baseId === detalle.producto.baseId) reemplazo = null;
    }
    if (esDeposito && body.pendiente !== true && data.preparado !== undefined) data.reemplazoProductoId = reemplazo?.id ?? null;

    // ── QUÉ DEPÓSITO LA RESOLVIÓ (2026-10-28) ────────────────────────────────
    // El que la decide —va completo, corregida, pesada o "No hay"— pasa a ser
    // su dueño, aunque la hubiera resuelto el otro; volver a pendiente la deja
    // sin dueño. El admin sin local resuelve como el origen del pedido. Lo que
    // va más que 0 tiene que estar en el catálogo de ese depósito: sale de su
    // stock (`enviar`).
    if (esDeposito && data.preparado !== undefined) {
      if (data.revisadoEn === null) {
        data.resueltoPorDepositoId = null;
      } else {
        const resuelve = resuelveLinea;
        // Con un reemplazo, lo que sale de su stock es el reemplazo, que ya se
        // buscó en su catálogo: lo pedido puede no estar.
        if (resuelve !== detalle.pos.origenId && data.preparado > 0 && !reemplazo && !(await productoDelDeposito(prisma, resuelve, detalle.producto.baseId))) {
          const deposito = await prisma.local.findUnique({ where: { id: resuelve }, select: { nombre: true } });
          return NextResponse.json(
            { ok: false, error: mensajeNoEstaEnElCatalogo(detalle.producto.nombre || baseProducto?.nombre || "Este producto", deposito?.nombre ?? "este depósito") },
            { status: 409 }
          );
        }
        data.resueltoPorDepositoId = resuelve;
      }
    }

    if (Object.keys(data).length === 0) {
      return NextResponse.json(
        { ok: false, error: "No hay cambios para aplicar" },
        { status: 400 }
      );
    }

    // ── EL MISMO BLOQUEO QUE EL LOCAL ───────────────────────────────────────
    // Escribir lo preparado es lo que EMPIEZA un pedido enviado
    // (`depositoEmpezo`), y desde ahí el local ya no lo puede tocar. Con el
    // mismo bloqueo del par y la fila, un `set-cantidad` del local y esto no se
    // pisan: o la cantidad del local entra antes, o el local recibe el 409.
    // Ver `lib/pedidos/bloqueoDelPedido.js`.
    const updated = await prisma.$transaction(async (tx) => {
      await bloquearParDelPedido(tx, detalle.pos.origenId, detalle.pos.destinoId);
      const fila = await bloquearFilaDelPedido(tx, detalle.pos.id);
      // Cancelado: el local lo canceló entre la lectura de arriba y el bloqueo.
      if (fila?.estado === ESTADO_PEDIDO.CANCELADO) return CANCELADO_EN_EL_MEDIO;
      if (!fila || fila.estado === "Enviado" || fila.estado === "Enviando") return null;
      const actualizado = await tx.posTransferenciaDetalle.update({
        where: { id: detalleId },
        data,
        include: {
          producto: { include: { base: true } },
          pos: { select: { origenId: true } },
          resueltoPorDeposito: { select: { nombre: true } },
          ...INCLUDE_REEMPLAZO,
        },
      });
      // Si con esto el depósito empezó, lo por aceptar ya no se puede aceptar.
      if (esDeposito) await descartarSiElDepositoEmpezo(tx, fila);
      return actualizado;
    });

    if (updated === CANCELADO_EN_EL_MEDIO) {
      return NextResponse.json({ ok: false, error: MENSAJE_CANCELADO_EN_EL_MEDIO }, { status: 409 });
    }

    if (!updated) {
      return NextResponse.json(
        { ok: false, error: "No se puede editar un detalle de una POS enviada" },
        { status: 400 }
      );
    }

    const stockOrigen = await prisma.stockLocal.findUnique({
      where: {
        localId_productoId: {
          localId: updated.pos.origenId,
          productoId: updated.productoId,
        },
      },
      select: { cantidad: true },
    });

    const productoLocal = updated.producto;
    const baseItem = productoLocal?.base;
    const stockActual = Number(stockOrigen?.cantidad || 0);

    const item = {
      detalleId: updated.id,
      productoLocalId: updated.productoId,
      baseId: productoLocal?.baseId,
      tipo: updated.tipo,
      sugerido: Number(updated.sugerido || 0),
      preparado: Number(updated.preparado || 0),
      unidadSugerida: updated.unidadSugerida,
      unidadPreparada: updated.unidadPreparada,
      revisadoEn: updated.revisadoEn,
      resueltoPorDepositoId: updated.resueltoPorDepositoId,
      resueltoPorNombre: updated.resueltoPorDeposito?.nombre ?? null,
      // El producto que va en lugar del pedido, o null (2026-11-03).
      reemplazo: reemplazoDeLinea(updated),
      productoNombre: productoLocal?.nombre || baseItem?.nombre || "",
      codigoBarra: baseItem?.codigo_barra || "",
      stockActual,
      cantidadReal: stockActual,
      precioCosto: Number(
        productoLocal?.precio_costo || baseItem?.precio_costo || 0
      ),
      unidadMedida: baseItem?.unidad_medida || "unidad",
      factorPack: Number(baseItem?.factor_pack || 1),
      // El bulto lo lee la pantalla con la pieza única (tanda 10).
      modoCompraProveedor: baseItem?.modoCompraProveedor ?? null,
      modoEnvio: baseItem?.modo_envio || defaultModoEnvio(baseItem?.unidad_medida || "unidad"),
      esFiambre,
      modoVentaDeposito: baseItem?.modoVentaDeposito || "PESO",
      pesoReferenciaKg: esFiambre ? pesoReferenciaKg : null,
    };

    return NextResponse.json({
      ok: true,
      item,
      error: null,
    });
  } catch (err) {
    console.error("Error editar detalle POS:", err);
    return NextResponse.json(
      { ok: false, error: "Error interno al editar detalle" },
      { status: 500 }
    );
  }
}
// app/api/pos-transferencias/detalle/editar/route.js
