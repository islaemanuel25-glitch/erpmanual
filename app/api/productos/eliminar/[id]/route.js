import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { resolveScope } from "@/lib/grupos";
import { getDepositoIdDeGrupo } from "@/lib/visibilidad";
import { alcanceEdicionProducto, mensajeProductoAjeno } from "@/lib/productos/propiedadCosto";
import { declararOrigenDeCosto, ORIGEN_COSTO } from "@/lib/precios/origenDeCosto";
import { declararOrigenDeStock, ORIGEN_STOCK } from "@/lib/stock/libro/libroStock";

const ERROR_TIENE_HISTORIAL = "No se puede eliminar: tiene movimientos/historial";

export async function DELETE(req, context) {
  try {
    const session = getUsuarioSession(req);
    if (!session) {
      return NextResponse.json(
        { ok: false, error: "No autenticado" },
        { status: 401 }
      );
    }

    const perm = checkPerm(session, "productos.eliminar");
    if (!perm.ok) return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });

    const { id } = await context.params;
    const numId = Number(id);

    if (!numId || Number.isNaN(numId)) {
      return NextResponse.json(
        { ok: false, error: "ID inválido o faltante" },
        { status: 400 }
      );
    }

    const scope = await resolveScope(req);
    if (scope.error) {
      return NextResponse.json({ ok: false, error: scope.error, needsContexto: scope.needsContexto }, { status: scope.status });
    }
    const { localId, grupoId } = scope;

    const producto = await prisma.productoBase.findFirst({
      where: { id: numId, grupoId },
      select: { creadoEnLocalId: true },
    });
    if (!producto) {
      return NextResponse.json(
        { ok: false, error: "Producto no encontrado" },
        { status: 404 }
      );
    }

    // Borra la ficha y el stock de TODAS las ubicaciones: lo hace solo el dueño,
    // y el administrador según dónde está parado.
    const alcance = alcanceEdicionProducto(localId, producto.creadoEnLocalId, await getDepositoIdDeGrupo(grupoId));
    if (alcance !== "base") {
      const error = alcance === "override" ? "Este producto es del depósito: se elimina desde el depósito." : mensajeProductoAjeno();
      return NextResponse.json({ ok: false, error }, { status: 403 });
    }

    // Verificar si hay referencias en Transferencias o POS
    const localesProducto = await prisma.productoLocal.findMany({
      where: { baseId: numId },
      select: { id: true },
    });

    const productoLocalIds = localesProducto.map((pl) => pl.id);

    if (productoLocalIds.length > 0) {
      // Verificar TransferenciaDetalle
      const tieneTransferencias = await prisma.transferenciaDetalle.findFirst({
        where: { productoId: { in: productoLocalIds } },
        select: { id: true },
      });

      if (tieneTransferencias) {
        return NextResponse.json(
          { ok: false, error: ERROR_TIENE_HISTORIAL },
          { status: 400 }
        );
      }

      // Verificar PosTransferenciaDetalle
      const tienePOS = await prisma.posTransferenciaDetalle.findFirst({
        where: { productoId: { in: productoLocalIds } },
        select: { id: true },
      });

      if (tienePOS) {
        return NextResponse.json(
          { ok: false, error: ERROR_TIENE_HISTORIAL },
          { status: 400 }
        );
      }
    }

    // Si no hay referencias, proceder con la eliminación (transaccional)
    await prisma.$transaction(async (tx) => {
      // Metadata para el Libro de Costos: no cambia qué se elimina ni en qué orden.
      await declararOrigenDeCosto(tx, { origen: ORIGEN_COSTO.ELIMINACION_PRODUCTO, referencia: numId });
      await declararOrigenDeStock(tx, { origen: ORIGEN_STOCK.ELIMINACION_PRODUCTO, referencia: String(numId) });

      // Eliminar StockLocal de todos los ProductoLocal de este base
      await tx.stockLocal.deleteMany({
        where: { productoId: { in: productoLocalIds } },
      });

      // Eliminar ProductoLocal
      await tx.productoLocal.deleteMany({
        where: { baseId: numId },
      });

      // Eliminar ProductoBase
      await tx.productoBase.delete({
        where: { id: numId },
      });
    });

    return NextResponse.json({ ok: true });

  } catch (error) {
    // Una venta, un pedido a proveedor o un combo: los frena la clave foránea.
    if (error?.code === "P2003") {
      return NextResponse.json({ ok: false, error: ERROR_TIENE_HISTORIAL }, { status: 400 });
    }
    console.error("ERROR productos/eliminar:", error);

    // ✅ Respuesta JSON garantizada
    return NextResponse.json(
      { ok: false, error: "Error interno al eliminar", detalle: String(error) },
      { status: 500 }
    );
  }
}
