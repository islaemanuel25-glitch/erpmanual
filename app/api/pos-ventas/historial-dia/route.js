import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { whereVentaComercial } from "@/lib/ventas/filtroVentaComercial";
import { resolveLocalAndGrupo } from "@/lib/grupos";
import { requirePerm } from "@/lib/authorize";
import { getRangoArgentina, hoyArgentinaISO } from "@/lib/fechas/rangoArgentina";
import { identidadParaMirar } from "@/lib/caja/identidadCajaServer";
import { condicionDeOperario } from "@/lib/reportes-ventas/franjaHoraria";
import { condicionDeMedio } from "@/lib/reportes-ventas/resumenVentas";
import { SELECT_VENTA_PARA_TICKET, armarVentaParaTicket } from "@/lib/pos-ventas/ventaParaTicket";

export async function GET(req) {
  try {
    const perm = requirePerm(req, "pos.usar");
    if (!perm.ok)
      return NextResponse.json(
        { ok: false, error: perm.error },
        { status: perm.status }
      );

    const scope = await resolveLocalAndGrupo(req);
    if (scope.error) {
      return NextResponse.json(
        { ok: false, error: scope.error },
        { status: scope.status }
      );
    }

    const { localId, session } = scope;
    const params = req.nextUrl.searchParams;

    // Filtros
    const numero = params.get("numero");
    const formaPago = params.get("formaPago");
    const soloConTurno = params.get("soloConTurno") === "true";

    // Scope: solo sus ventas si no tiene turnos.ver_todos ni es admin.
    //
    // "Sus" ventas son las del OPERADOR del PIN cuando lo hay: con una cuenta
    // compartida por el mostrador, "las de mi cuenta" eran las de todos los
    // operadores. Sin operador, las de la cuenta, como siempre.
    const puedeVerTodos =
      session.esAdmin || session.permisos.includes("turnos.ver_todos");
    let deQuien = {};
    if (!puedeVerTodos) {
      const { operadorId } = await identidadParaMirar(req, session, { localId });
      deQuien = operadorId != null ? { operadorId } : { vendedorId: session.id };
    } else {
      // Un cajero elegido en el selector: el operador, o la cuenta con las
      // ventas que hizo sin operador (las otras ya son de cada operador).
      const operario = condicionDeOperario(params.get("operadorId"));
      if (!operario.ok) {
        return NextResponse.json({ ok: false, error: operario.error }, { status: 400 });
      }
      const vendedorId = Number(params.get("vendedorId"));
      if (operario.condicion) deQuien = operario.condicion;
      else if (vendedorId) deQuien = { vendedorId, operadorId: null };
    }

    // Ventas del día en hora Argentina. El contenedor corre en UTC; con
    // new Date().setHours(0,...) la ventana era el día UTC y de noche (después
    // de las ~21:00 ART) se vaciaba. getRangoArgentina da el día ART correcto.
    const fechaHoy = hoyArgentinaISO();
    const { fechaInicio, fechaFin } = getRangoArgentina(fechaHoy, fechaHoy);

    const where = {
      localId,
      fecha: { gte: fechaInicio, lte: fechaFin },
      ...deQuien,
    };

    if (numero) {
      where.numero = Number(numero);
    }

    // Por los pagos y no por la columna: una venta con dos medios guarda
    // "mixto" y tiene que aparecer en cada uno. La regla de Reportes de ventas.
    if (formaPago && formaPago !== "TODAS") {
      Object.assign(where, condicionDeMedio(formaPago));
    }

    if (soloConTurno) {
      where.turnoId = { not: null };
    }

    const limit = params.get("limit") ? Number(params.get("limit")) : undefined;

    const ventas = await prisma.venta.findMany({
      where: whereVentaComercial(where),
      orderBy: { fecha: "desc" },
      ...(limit && { take: limit }),
      // La misma forma que `venta/[id]`, más el turno, el operador y el
      // email del vendedor.
      select: {
        ...SELECT_VENTA_PARA_TICKET,
        operador: { select: { id: true, nombre: true } },
        turnoId: true,
        turno: {
          select: {
            id: true,
            apertura: true,
            cierre: true,
          },
        },
      },
    });

    const items = ventas.map((v) => {
      const venta = armarVentaParaTicket(v);
      return {
        ...venta,
        vendedor: venta.vendedor ? { ...venta.vendedor, email: v.vendedor.email } : null,
        operador: v.operador,
        turnoId: v.turnoId,
        turno: v.turno,
      };
    });

    return NextResponse.json({ ok: true, items });
  } catch (error) {
    console.error("Error historial dia:", error);
    return NextResponse.json(
      { ok: false, error: "Error interno" },
      { status: 500 }
    );
  }
}
