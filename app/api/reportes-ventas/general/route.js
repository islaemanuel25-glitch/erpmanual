import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { localDelReporte } from "@/lib/reportes-ventas/alcanceDelReporte";
// Qué ventas entran y cómo se suman vive en una pieza compartida: la consume
// también la integración con Azul Chat, y los dos tienen que dar lo mismo.
import {
  whereVentasDelPeriodo,
  SELECT_RESUMEN_VENTA,
  resumirVentas,
  desglosarPorMedio,
} from "@/lib/reportes-ventas/resumenVentas";
import {
  rentabilidadPorProducto,
  listasDeProductos,
  ORDEN_PRODUCTOS,
} from "@/lib/reportes-ventas/rentabilidadProductos";
import { filtrosDeFranjaYOperario } from "@/lib/reportes-ventas/franjaHoraria";
import { totalesPorOperarioYTurno } from "@/lib/reportes-ventas/porOperario";
import {
  fichasAConsultar,
  cadenasDesdeElLibro,
  explicarPerdidas,
} from "@/lib/reportes-ventas/porQuePerdio";

export async function GET(req) {
  try {
    const session = getUsuarioSession(req);
    if (!session) {
      return NextResponse.json(
        { ok: false, error: "No autenticado" },
        { status: 401 }
      );
    }

    const perm = checkPerm(session, "reportes.ver");
    if (!perm.ok) {
      return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });
    }

    const { searchParams } = req.nextUrl;
    const fechaDesde = searchParams.get("fechaDesde");
    const fechaHasta = searchParams.get("fechaHasta");
    const localIdParam = searchParams.get("localId");
    const formaPagoParam = searchParams.get("formaPago");

    if (!fechaDesde || !fechaHasta) {
      return NextResponse.json(
        { ok: false, error: "Fechas requeridas" },
        { status: 400 }
      );
    }

    // El período (en hora Argentina) y la condición comercial los pone
    // `whereVentasDelPeriodo`; acá solo se decide el local.
    const where = {};

    // Scope estricto por UBICACIÓN: la regla vive en `alcanceDelReporte.js`,
    // compartida con la ruta de ventas por medio de pago.
    const alcance = await localDelReporte(req, session, localIdParam);
    if (!alcance.ok) {
      return NextResponse.json(alcance.cuerpo, { status: alcance.status });
    }
    where.localId = alcance.localId;

    // Obtener ventas con detalles
    // ── FILTROS OPCIONALES DEL MCP: FRANJA HORARIA Y OPERARIO ─────────────
    //
    // Sin `horaDesde`, `horaHasta`, `operadorId` ni `desglose`, esta ruta
    // contesta exactamente lo mismo que antes: la pantalla no los manda.
    const filtrosExtra = filtrosDeFranjaYOperario(searchParams, { fechaDesde, fechaHasta });
    if (!filtrosExtra.ok) {
      return NextResponse.json({ ok: false, error: filtrosExtra.error }, { status: 400 });
    }
    const conDesglosePorOperario = searchParams.get("desglose") === "operario";
    const wherePeriodo = whereVentasDelPeriodo({
      fechaDesde,
      fechaHasta,
      localId: where.localId,
      formaPago: formaPagoParam,
    });

    const ventas = await prisma.venta.findMany({
      where: filtrosExtra.condiciones ? { ...wherePeriodo, AND: [...(wherePeriodo.AND ?? []), ...filtrosExtra.condiciones] } : wherePeriodo,
      select: {
        ...SELECT_RESUMEN_VENTA,
        ...(conDesglosePorOperario ? { operadorId: true, turnoId: true } : {}),
        // Lo que la venta guarda entera y se reparte entre sus productos:
        // `rentabilidadProductos.js` explica por qué y cómo.
        recargoPagoImporte: true,
        corregida: true,
        // Lo que explica una pérdida: `porQuePerdio.js` dice qué lee de cada uno.
        fecha: true,
        recargoPagoMedio: true,
        // Si alguna se le vendió a un cliente con nombre: decide si la
        // pantalla ofrece la vista "Por cliente".
        clienteId: true,
        detalles: {
          select: {
            nombre: true,
            cantidad: true,
            precio: true,
            subtotal: true,
            precioCosto: true,
            ganancia: true,
            esServicio: true,
            productoBaseId: true,
            precioNormal: true,
            ofertaId: true,
            ofertaNombre: true,
          },
        },
      },
    });

    // Resumen general y desglose por medio: la pieza compartida.
    const {
      cantidadVentas,
      totalBruto,
      totalDescuentos,
      totalComisiones,
      totalNeto,
      totalCostos,
      gananciaNeta,
      estadoFinanciero,
    } = resumirVentas(ventas);

    // Productos: la ganancia real de cada uno (con su parte del descuento, del
    // recargo y de la comisión) y las tres listas del selector del celular.
    // `topProductos` es la de más vendidos, la que muestra la computadora.
    // A los que dejaron pérdida se les agrega qué pasó y por qué. El Libro de
    // Costos se consulta solo si hay líneas vendidas por debajo del costo, y
    // solo por esas fichas (el índice `productoBaseId, instante, version`).
    const productos = rentabilidadPorProducto(ventas);
    const fichas = fichasAConsultar(ventas, productos);
    const cadenas =
      fichas.length > 0
        ? cadenasDesdeElLibro(
            await prisma.costoBaseVersion.findMany({
              where: { productoBaseId: { in: fichas } },
              select: { productoBaseId: true, version: true, tipo: true, instante: true, dia: true, precioCosto: true },
            }),
          )
        : new Map();
    const perdidas = explicarPerdidas(ventas, productos, cadenas);
    const productosPorOrden = listasDeProductos(
      productos.map((p) => (perdidas.has(p.nombre) ? { ...p, perdida: perdidas.get(p.nombre) } : p)),
    );
    const topProductos = productosPorOrden[ORDEN_PRODUCTOS.VENDIDOS];

    let desglosePorOperario = null;
    if (conDesglosePorOperario) {
      const idsOperador = [...new Set(ventas.map((v) => v.operadorId).filter(Boolean))];
      const idsTurno = [...new Set(ventas.map((v) => v.turnoId).filter(Boolean))];
      const turnos = idsTurno.length
        ? await prisma.turno.findMany({
            where: { id: { in: idsTurno } },
            select: { id: true, apertura: true, cierre: true, operadorId: true, turnoOperativo: { select: { nombre: true } } },
          })
        : [];
      for (const t of turnos) if (t.operadorId) idsOperador.push(t.operadorId);
      const operadores = idsOperador.length
        ? await prisma.operadorLocal.findMany({ where: { id: { in: [...new Set(idsOperador)] } }, select: { id: true, nombre: true } })
        : [];
      desglosePorOperario = totalesPorOperarioYTurno(ventas, {
        operadores: new Map(operadores.map((o) => [o.id, o.nombre])),
        turnos: new Map(turnos.map((t) => [t.id, t])),
      });
    }

    return NextResponse.json({
      ok: true,
      resumen: {
        cantidadVentas,
        totalBruto: totalBruto.toFixed(2),
        totalDescuentos: totalDescuentos.toFixed(2),
        totalComisiones: totalComisiones.toFixed(2),
        totalNeto: totalNeto.toFixed(2),
        totalCostos: totalCostos.toFixed(2),
        gananciaNeta: gananciaNeta.toFixed(2),
        // `totalComisiones` son las CONOCIDAS —el total real es mayor— y el neto
        // y la ganancia están sobreestimados. El desglose por medio arrastra lo
        // mismo, porque sus tenders traen el cero estructural.
        estadoFinanciero,
      },
      desglosePago: desglosarPorMedio(ventas),
      // La vista "Por cliente" solo sirve si hay al menos una venta a un
      // cliente que no sea consumidor final (2026-12-03): con todo a
      // consumidor final es un solo grupo con todos los tickets.
      hayClientes: ventas.some((v) => v.clienteId != null),
      topProductos,
      productosPorOrden,
      // Cuántos productos distintos se vendieron (2026-12-10): las listas son
      // un top de MAX_POR_LISTA y el chat tiene que poder decirlo.
      productosDistintos: productos.length,
      ...(desglosePorOperario ?? {}),
    });
  } catch (error) {
    console.error("Error generando reporte:", error);
    return NextResponse.json(
      { ok: false, error: "Error interno" },
      { status: 500 }
    );
  }
}
