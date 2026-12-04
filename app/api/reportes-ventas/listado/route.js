import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { whereVentaComercial } from "@/lib/ventas/filtroVentaComercial";
import { condicionDeMedio } from "@/lib/reportes-ventas/resumenVentas";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { getRangoArgentina } from "@/lib/fechas/rangoArgentina";
import { resolveVistaOperativa, getGrupoIdDeLocal } from "@/lib/grupos";
import { getContextoActivo } from "@/lib/contexto";
import { filtrosDeFranjaYOperario } from "@/lib/reportes-ventas/franjaHoraria";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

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
    const pageParam = searchParams.get("page");
    const limitParam = searchParams.get("limit");

    if (!fechaDesde || !fechaHasta) {
      return NextResponse.json(
        { ok: false, error: "Fechas requeridas" },
        { status: 400 }
      );
    }

    const page = Math.max(1, Number(pageParam) || 1);
    const limit = Math.min(
      MAX_LIMIT,
      Math.max(1, Number(limitParam) || DEFAULT_LIMIT)
    );
    const skip = (page - 1) * limit;

    const { fechaInicio, fechaFin } = getRangoArgentina(fechaDesde, fechaHasta);

    const where = {
      fecha: {
        gte: fechaInicio,
        lte: fechaFin,
      },
    };

    // Scope estricto por UBICACIÓN. Nunca queda sin filtro (antes: admin sin
    // localId veía TODOS los grupos).
    //  - No-admin: SIEMPRE su local; localId ajeno por query → 403.
    //  - Admin con qLocal: debe ser un local de SU grupo activo → filtra por él.
    //  - Admin sin qLocal: usa el contexto (vista global explícita = todo el grupo;
    //    contexto de un local = ese local; sin contexto → 409, no ve todo).
    const qLocal = Number(localIdParam) || 0;
    if (!session.esAdmin) {
      const propio = Number(session.localId) || 0;
      if (!propio) {
        return NextResponse.json({ ok: false, error: "Sin alcance autorizado." }, { status: 403 });
      }
      if (qLocal && qLocal !== propio) {
        return NextResponse.json({ ok: false, error: "Local fuera de tu alcance." }, { status: 403 });
      }
      where.localId = propio;
    } else if (qLocal) {
      // Grupo EFECTIVO del admin: su grupo activo (cookie erpazul_grupo_activo) o,
      // si no está seteado, el grupo del LOCAL DEL CONTEXTO ACTIVO (misma fuente de
      // verdad que resolveVistaOperativa, ver lib/grupos.js). Se deriva del CONTEXTO
      // del admin, NO del local solicitado, para que no pueda consultar otro grupo
      // pasando otro localId. El local pedido debe pertenecer a ese grupo efectivo.
      const gLocal = await getGrupoIdDeLocal(qLocal);
      let grupoEfectivo = Number(session.grupoId) || 0;
      if (!grupoEfectivo) {
        const ctx = getContextoActivo(req, session);
        if (ctx?.localId) grupoEfectivo = (await getGrupoIdDeLocal(ctx.localId)) || 0;
      }
      if (!grupoEfectivo || !gLocal || gLocal !== grupoEfectivo) {
        return NextResponse.json({ ok: false, error: "Local fuera de tu grupo activo." }, { status: 403 });
      }
      where.localId = qLocal;
    } else {
      const vista = await resolveVistaOperativa(req);
      if (vista.error) {
        return NextResponse.json(
          { ok: false, error: vista.error, needsContexto: vista.needsContexto },
          { status: vista.status }
        );
      }
      where.localId = vista.modo === "GLOBAL" ? { in: vista.localIds } : vista.localId;
    }

    // El mismo criterio que el resumen y el desglose: una venta es "de este
    // medio" si tiene al menos un pago de ese medio (ver `condicionDeMedio`).
    // Antes se comparaba la columna `formaPago` y una venta mixta no aparecía
    // bajo ninguno de sus medios aunque el resumen la contara (2026-12-02).
    Object.assign(where, condicionDeMedio(formaPagoParam));

    // Filtros opcionales del MCP: franja horaria (hora de Argentina) y
    // operario. Sin ellos no se agrega nada y el listado es el de siempre. Van
    // ANTES del filtro comercial para que el where de las dos consultas siga
    // saliendo de `whereVentaComercial`.
    const filtrosExtra = filtrosDeFranjaYOperario(searchParams, { fechaDesde, fechaHasta });
    if (!filtrosExtra.ok) {
      return NextResponse.json({ ok: false, error: filtrosExtra.error }, { status: 400 });
    }
    if (filtrosExtra.condiciones) where.AND = [...(where.AND ?? []), ...filtrosExtra.condiciones];

    // ── QUÉ SE MUESTRA ACÁ, Y POR QUÉ NO ES LO MISMO QUE QUÉ SUMA ───────────
    //
    // Las ANULADAS se muestran, marcadas: si desaparecieran, quien anuló una por
    // error no tendría dónde encontrarla. Es seguro en esta ruta porque el
    // listado pagina y marca — los totales de dinero los calcula
    // /api/reportes-ventas/general, que sí las excluye.
    //
    // Las INTERNAS NO se muestran, y eso no es un olvido. Durante unas horas del
    // 2026-08-20 hubo acá un `?incluirInternas=1` con un interruptor en la
    // pantalla, puesto para poder llegar al botón de anular una venta interna.
    // Se retiró el mismo día: **una transferencia mal enviada se corrige desde
    // Transferencias**, que es el documento que el local destino recibe y
    // revisa. Ventas no es el camino, así que el listado comercial no tiene por
    // qué mezclar operaciones que no son ventas.
    const whereComercial = whereVentaComercial(where, { incluirAnuladas: true });

    const [total, ventas] = await Promise.all([
      prisma.venta.count({ where: whereComercial }),
      prisma.venta.findMany({
        where: whereComercial,
        orderBy: { fecha: "desc" },
        skip,
        take: limit,
        select: {
          id: true,
          numero: true,
          fecha: true,
          total: true,
          formaPago: true,
          esFiado: true,
          // Corrección de ventas: flags para el badge "Corregida · vN" en la card.
          corregida: true,
          version: true,
          // Para la marca de anulada en la card.
          anuladaEn: true,
          cliente: { select: { id: true, nombre: true } },
          vendedor: { select: { id: true, nombre: true } },
          local: { select: { id: true, nombre: true } },
          // El operario del POS (el del PIN), que no es el usuario del local.
          operador: { select: { id: true, nombre: true } },
          turnoId: true,
          _count: { select: { detalles: true } },
        },
      }),
    ]);

    const items = ventas.map((v) => ({
      id: v.id,
      numero: v.numero,
      fecha: v.fecha,
      total: Number(v.total).toFixed(2),
      formaPago: v.formaPago,
      estado: v.esFiado ? "fiado" : "cobrado",
      cliente: v.cliente
        ? { id: v.cliente.id, nombre: v.cliente.nombre }
        : null,
      vendedor: v.vendedor
        ? { id: v.vendedor.id, nombre: v.vendedor.nombre }
        : null,
      local: v.local ? { id: v.local.id, nombre: v.local.nombre } : null,
      operador: v.operador ? { id: v.operador.id, nombre: v.operador.nombre } : null,
      turnoId: v.turnoId ?? null,
      items: v._count?.detalles ?? 0,
      // Corrección: la card muestra "Corregida · vN" cuando corregida=true.
      corregida: !!v.corregida,
      version: v.version ?? 0,
      // La card la muestra tachada con su cinta. No suma en ningún total.
      anulada: v.anuladaEn != null,
    }));

    return NextResponse.json({
      ok: true,
      ventas: items,
      paginacion: {
        page,
        limit,
        total,
        totalPaginas: Math.max(1, Math.ceil(total / limit)),
      },
    });
  } catch (error) {
    console.error("Error listando ventas:", error);
    return NextResponse.json(
      { ok: false, error: "Error interno" },
      { status: 500 }
    );
  }
}
