// app/api/compras-proveedor/listar/route.js
import { NextResponse } from "next/server";

import { estimadoAlPedir, preciosDeAntesDeAceptar } from "@/lib/compras-proveedor/estimadoAlPedir";
import prisma from "@/lib/prisma";
import { resolveLocalAndGrupo } from "@/lib/grupos";
import { checkPerm } from "@/lib/authorize";
import { getRangoArgentina } from "@/lib/fechas/rangoArgentina";
import { esPagoParcial } from "@/lib/compras-proveedor/saldoAlRecibir";
import { estadoDeCuenta } from "@/lib/finanzas/pagosProveedores";

export async function GET(req) {
  try {
    const ctx = await resolveLocalAndGrupo(req);
    if (ctx.error) {
      return NextResponse.json(
        { ok: false, error: ctx.error },
        { status: ctx.status }
      );
    }

    const { grupoId, localId, session } = ctx;

    const perm = checkPerm(session, "compras.ver");
    if (!perm.ok) return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });

    const url = new URL(req.url);

    const proveedorId = Number(url.searchParams.get("proveedorId") || 0) || undefined;
    const estado = url.searchParams.get("estado") || undefined;
    // Soporte opcional de grupo de estados (CSV). Si viene, tiene prioridad sobre
    // `estado` simple. Mantiene compatibilidad con el filtro de estado único.
    const estadosCsv = url.searchParams.get("estados") || "";
    const estadosArr = estadosCsv
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const fechaDesde = url.searchParams.get("fechaDesde") || "";
    const fechaHasta = url.searchParams.get("fechaHasta") || "";
    const page = Math.max(1, Number(url.searchParams.get("page") || 1));
    const pageSize = Math.min(50, Math.max(1, Number(url.searchParams.get("pageSize") || 20)));

    // Aislamiento por ubicación: solo pedidos DUEÑOS de la ubicación activa.
    // (backfill: pedidos viejos → creadoEnLocalId = depositoId).
    const where = { grupoId, creadoEnLocalId: localId };
    if (proveedorId) where.proveedorId = proveedorId;
    if (estadosArr.length) {
      where.estado = { in: estadosArr };
    } else if (estado) {
      where.estado = estado;
    }

    // Filtro por rango de fecha de creación (AR). Solo aplica si vienen ambos.
    if (fechaDesde && fechaHasta) {
      const { fechaInicio, fechaFin } = getRangoArgentina(fechaDesde, fechaHasta);
      where.createdAt = { gte: fechaInicio, lte: fechaFin };
    }

    const [items, total] = await Promise.all([
      prisma.pedidoProveedor.findMany({
        where,
        include: {
          proveedor: { select: { id: true, nombre: true } },
          deposito: { select: { id: true, nombre: true } },
          _count: { select: { detalles: true } },
          // "Pago parcial": se recibió confirmando deuda y la cuenta todavía
          // tiene saldo (`esPagoParcial`).
          compraConSaldo: { select: { id: true } },
          cuentaPorPagar: { select: { total: true, anuladaEn: true, pagos: { where: { anuladoEn: null }, select: { monto: true } } } },
          // ── LAS LÍNEAS, SOLO PARA SUMAR EL ESTIMADO ──────────────────────
          //
          // El listado de "Recibir mercadería" muestra cuánta plata está por
          // entrar, y ese número no existía en ninguna columna: `totalFactura`
          // y `totalReal` se llenan al recibir y al facturar, o sea DESPUÉS.
          // Lo único que se sabe al mandar el pedido es lo que se calculó al
          // pedirlo, que es la suma de cantidad × costo de cada línea.
          //
          // Se traen los dos campos y se suma en `estimadoAlPedir` en vez de
          // pedir un `aggregate` aparte por pedido: son dos números por línea y
          // el listado ya trae como mucho una página de pedidos.
          // Los datos del PRODUCTO van porque la plata de una línea
          // NO es siempre cantidad × costo: `subtotalLinea` —la fórmula
          // económica única del módulo— valoriza el fiambre por KILO, que es
          // piezas × peso por pieza × costo por kilo. Sin estos campos esta
          // ruta no puede ni preguntar, y por eso multiplicaba en crudo.
          detalles: {
            select: {
              id: true,
              cantidad: true,
              precioCosto: true,
              createdAt: true,
              producto: {
                select: {
                  base: {
                    select: {
                      modoCompraProveedor: true,
                      unidad_medida: true,
                      factor_pack: true,
                      pesoReferenciaKg: true,
                      pesoPromedioKg: true,
                    },
                  },
                },
              },
            },
          },
        },
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.pedidoProveedor.count({ where }),
    ]);

    // ── LO QUE FACTURÓ EL PAPEL, EN UNA CONSULTA APARTE ──────────────────
    //
    // `PedidoProveedor` NO tiene relación de Prisma hacia sus comprobantes:
    // `ComprobanteProveedor.pedidoId` es un escalar pelado. Pedirlos con
    // `include` compila igual y revienta contra Postgres — pasó acá mismo, y es
    // el mismo incidente del 2026-08-12 con `productoLocal`.
    //
    // Se agrupa por pedido en una sola consulta sobre los que están en pantalla.
    const totalesPorPedido = new Map();
    if (items.length) {
      const porPedido = await prisma.comprobanteProveedor.groupBy({
        by: ["pedidoId"],
        where: {
          grupoId,
          pedidoId: { in: items.map((p) => p.id) },
          estado: { not: "ANULADO" },
          leidoEn: { not: null },
        },
        _sum: { totalLeido: true },
      });
      for (const f of porPedido) {
        const total = Number(f._sum.totalLeido) || 0;
        if (total > 0) totalesPorPedido.set(f.pedidoId, total);
      }
    }

    const deAntesDeAceptar = await preciosDeAntesDeAceptar(prisma, items.map((p) => p.id));

    const mapped = items.map((p) => ({
      id: p.id,
      estado: p.estado,
      notas: p.notas,
      proveedorNombre: p.proveedor.nombre,
      proveedorId: p.proveedor.id,
      depositoNombre: p.deposito.nombre,
      depositoId: p.deposito.id,
      cantItems: p._count.detalles,
      // ESTIMADO AL PEDIR, el mismo número que el detalle.
      totalEstimado: estimadoAlPedir(p, deAntesDeAceptar),
      // ── LO QUE FACTURÓ EL PAPEL, CUANDO HAY PAPEL ─────────────────────
      //
      // `null` mientras no haya ninguno leído, y ahí manda el estimado. Un
      // papel sin total impreso —un remito— deja esto en null también: no hay
      // número que mostrar y el estimado sigue siendo lo mejor que se tiene.
      // `null` mientras no haya ningún papel leído, y ahí manda el estimado. Un
      // papel sin total impreso —un remito— también queda en null: no hay
      // número que mostrar y el estimado sigue siendo lo mejor que se tiene.
      totalFacturado: totalesPorPedido.get(p.id) ?? null,
      pagoParcial: esPagoParcial({
        compraConSaldo: p.compraConSaldo,
        cuenta: p.cuentaPorPagar ? estadoDeCuenta({ total: p.cuentaPorPagar.total, pagos: p.cuentaPorPagar.pagos, anuladaEn: p.cuentaPorPagar.anuladaEn }) : null,
      }),
      fechaConfirmado: p.fechaConfirmado,
      fechaEnviado: p.fechaEnviado,
      fechaRecibido: p.fechaRecibido,
      createdAt: p.createdAt,
    }));

    return NextResponse.json({ ok: true, items: mapped, total });
  } catch (err) {
    console.error("Error compras-proveedor/listar:", err);
    return NextResponse.json(
      { ok: false, error: "Error interno" },
      { status: 500 }
    );
  }
}
