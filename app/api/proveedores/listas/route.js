// GET /api/proveedores/listas
//
// Historial de importaciones del grupo activo. Paginado EN LA BASE: no se traen
// todas para contarlas en memoria.

import { NextResponse } from "next/server";

import prisma from "@/lib/prisma";
import { resolveScope } from "@/lib/grupos";
import { requirePerm } from "@/lib/authorize";
import { getDepositoIdDeGrupo, importacionDeProveedorPropioWhere } from "@/lib/visibilidad";
import { alcanzarLoYaVinculadoPorNombre } from "@/lib/proveedores/listas/loYaVinculadoPorNombre";
import { esImportacionAbierta, paginacion } from "@/lib/proveedores/listas/persistencia";
import { asegurarPuedenSer, filasSinProductoWhere, porConfirmarWhere } from "@/lib/proveedores/listas/puedenSer";
import { alcanceDeLaListaWhere, idsVinculadosPorProveedor } from "@/lib/proveedores/listas/cargaErp";
import { filtroDeLaCola } from "@/lib/proveedores/listas/panelDecision";
import { whereDelGrupo, GRUPO_PRODUCTO } from "@/lib/proveedores/listas/gruposProducto";
import { ESTADOS_A_MEDIAS } from "@/lib/proveedores/listas/persistencia";

export async function GET(req) {
  try {
    const acceso = requirePerm(req, "proveedores.listas");
    if (!acceso.ok) {
      return NextResponse.json({ ok: false, error: acceso.error }, { status: acceso.status });
    }

    const scope = await resolveScope(req);
    if (scope.error) {
      return NextResponse.json(
        { ok: false, error: scope.error, needsContexto: scope.needsContexto },
        { status: scope.status }
      );
    }
    const { grupoId } = scope;

    const url = new URL(req.url);
    const { page, pageSize, skip, take } = paginacion({
      page: url.searchParams.get("page"),
      pageSize: url.searchParams.get("pageSize"),
    });

    // El grupo NO sale de un parámetro: sale del alcance resuelto. Un id de
    // grupo por query no cambiaría nada.
    //
    // Y sin el comodín, solo las listas de los proveedores del local. Va en un
    // `AND` y no suelto: el buscador de abajo escribe `where.proveedor` y lo
    // pisaría.
    const where = { grupoId, AND: [importacionDeProveedorPropioWhere(scope.localId, acceso.session.esAdmin)] };
    const proveedorId = Number(url.searchParams.get("proveedorId"));
    if (Number.isInteger(proveedorId) && proveedorId > 0) where.proveedorId = proveedorId;

    // ── EL BUSCADOR DE PROVEEDOR ─────────────────────────────────────────
    //
    // Filtra EN LA BASE. Filtrar en el navegador buscaría solo dentro de los 20
    // de la página, así que escribir el nombre de un proveedor que está en la
    // página 3 no daría nada y parecería que no existe.
    const buscar = String(url.searchParams.get("buscar") ?? "").trim();
    if (buscar) where.proveedor = { nombre: { contains: buscar, mode: "insensitive" } };

    // ── LOS CUATRO FILTROS DE LA PANTALLA ────────────────────────────────
    //
    // "A medias" no es un estado sino TRES —lo que todavía se puede trabajar— y
    // por eso el filtro vive acá y no es un `estado=` a secas: si la pantalla
    // armara la lista de estados, agregar un estado nuevo obligaría a acordarse
    // de tocarla, y mientras tanto esas importaciones desaparecerían del filtro
    // sin que nadie se entere.
    const estado = url.searchParams.get("estado");
    const filtro = url.searchParams.get("filtro");
    if (estado) where.estado = estado;
    else if (filtro === "A_MEDIAS") where.estado = { in: ESTADOS_A_MEDIAS };
    else if (filtro === "TERMINADAS") where.estado = "TERMINADA";
    else if (filtro === "CANCELADAS") where.estado = "CANCELADA";
    else if (url.searchParams.get("incluirCanceladas") !== "1") {
      where.estado = { not: "CANCELADA" };
    }

    // Los contadores de los chips van sobre TODO y no sobre la página: un chip
    // que dice "A medias 2" contando los 20 que se trajeron miente en cuanto hay
    // una tercera en la página siguiente.
    const dondeSinEstado = { ...where };
    delete dondeSinEstado.estado;

    const [total, items, aMedias, terminadas, canceladas] = await Promise.all([
      prisma.importacionListaProveedor.count({ where }),
      prisma.importacionListaProveedor.findMany({
        where,
        // Más nueva primero: el historial se mira para ver la última.
        orderBy: { createdAt: "desc" },
        skip,
        take,
        select: {
          id: true,
          estado: true,
          archivoNombre: true,
          archivoTamano: true,
          createdAt: true,
          conciliadaEn: true,
          aplicadaEn: true,
          // Dónde se subió: los números de la tapa son sobre lo que ve esa ubicación.
          localOperativoId: true,
          // Si el paquete 2 ya se calculó (`asegurarPuedenSer`).
          puedenSerCalculadoEn: true,
          parser: true,
          parserVersion: true,
          recargoPct: true,
          umbralVariacionPct: true,
          totalFilas: true,
          listoParaActualizar: true,
          sinCambios: true,
          noMacheadas: true,
          codigoDuplicado: true,
          factorDudoso: true,
          excluidas: true,
          bloqueadas: true,
          errores: true,
          sugerenciasCodigoBarras: true,
          variacionAlta: true,
          faltantes: true,
          proveedor: { select: { id: true, nombre: true } },
          usuario: { select: { id: true, nombre: true } },
        },
      }),
      prisma.importacionListaProveedor.count({ where: { ...dondeSinEstado, estado: { in: ESTADOS_A_MEDIAS } } }),
      prisma.importacionListaProveedor.count({ where: { ...dondeSinEstado, estado: "TERMINADA" } }),
      prisma.importacionListaProveedor.count({ where: { ...dondeSinEstado, estado: "CANCELADA" } }),
    ]);

    // LOS MISMOS NÚMEROS QUE LA PANTALLA DE ADENTRO, Y EN PRODUCTOS.
    //
    // `listoParaActualizar` es un contador de FILAS congelado en la cabecera, y
    // aplicar no cambia el estado de la fila —marca `aplicada`—, así que las ya
    // aplicadas seguían contando: decía 287 cuando adentro quedaban 6. Dos
    // números distintos para la misma pregunta, y el de la tapa era el que se
    // veía primero.
    //
    // Se cuenta con `whereDelGrupo`, el mismo predicado que arma los grupos del
    // catálogo, así que la tapa y el detalle no pueden separarse: si cambia la
    // regla, cambian los dos.
    const depositoLocalId = await getDepositoIdDeGrupo(grupoId);
    // Una sola consulta para todos los proveedores de la página.
    const vinculadosDe = await idsVinculadosPorProveedor(prisma, {
      grupoId,
      proveedorIds: items.map((i) => i.proveedor.id),
    });
    const conteos = await Promise.all(
      items.map(async (i) => {
        const universoWhere = alcanceDeLaListaWhere({
          grupoId,
          localId: i.localOperativoId,
          proveedorId: i.proveedor.id,
          vinculados: vinculadosDe.get(i.proveedor.id),
        });
        const base = { universoWhere, importacionId: i.id, proveedorId: i.proveedor?.id, filtroCola: filtroDeLaCola() };
        const [listos, actualizados] = await Promise.all([
          prisma.productoBase.count({ where: whereDelGrupo(GRUPO_PRODUCTO.LISTO_PARA_APLICAR, base) }),
          prisma.productoBase.count({ where: whereDelGrupo(GRUPO_PRODUCTO.ACTUALIZADO, base) }),
        ]);
        // ── LOS DOS PAQUETES, PARA LOS DOS BOTONES (2026-10-24) ──────────
        // Solo de una abierta: una cerrada se mira, no se trabaja. El 1 son
        // los del universo sin lo sumado a esta lista; el 2, lo por confirmar
        // (`porConfirmarWhere`, el mismo `where` de la pantalla) más lo
        // confirmado. Una lista de antes que nunca lo calculó, lo calcula acá.
        if (!esImportacionAbierta(i.estado)) return { id: i.id, listos, actualizados, paquetes: null };
        // Lo ya vinculado por nombre que la lista no vio al conciliarse
        // (`loYaVinculadoPorNombre.js`): antes de contar, así el número del
        // botón es el que la pantalla de adentro va a mostrar.
        await alcanzarLoYaVinculadoPorNombre(prisma, { importacionId: i.id, grupoId, depositoLocalId });
        await asegurarPuedenSer(prisma, { ...i, grupoId });
        // El 3 (2026-11-04): los renglones sin producto, con el `where` de su
        // pantalla (`filasSinProductoWhere`).
        const [tusProductos, porConfirmar, confirmados, sinProducto] = await Promise.all([
          // Solo los que la lista TRAE (Emanuel, 2026-11-05): son las tarjetas
          // de adentro (`tusProductosDeLaLista`). Los que no vienen se cuentan
          // allá, aparte, y no son trabajo.
          prisma.productoBase.count({
            where: {
              AND: [
                universoWhere,
                { sumadoEnListas: { none: { importacionId: i.id } } },
                { filasImportacionLista: { some: { importacionId: i.id } } },
              ],
            },
          }),
          prisma.productoQuePuedeSerDeLaLista.count({
            where: porConfirmarWhere({ importacionId: i.id, proveedorId: i.proveedor?.id }),
          }),
          prisma.productoSumadoALaLista.count({ where: { importacionId: i.id } }),
          prisma.importacionListaFila.count({
            where: filasSinProductoWhere({ importacionId: i.id, proveedorId: i.proveedor?.id }),
          }),
        ]);
        return {
          id: i.id,
          listos,
          actualizados,
          paquetes: { tusProductos, puedenSer: porConfirmar + confirmados, sinProducto },
        };
      })
    );
    const porImportacion = new Map(conteos.map((c) => [c.id, c]));

    return NextResponse.json({
      ok: true,
      items: items.map((i) => ({
        ...i,
        recargoPct: Number(i.recargoPct),
        umbralVariacionPct: Number(i.umbralVariacionPct),
        productosListos: porImportacion.get(i.id)?.listos ?? 0,
        productosActualizados: porImportacion.get(i.id)?.actualizados ?? 0,
        // `{ tusProductos, puedenSer, sinProducto }` de una abierta; null de una cerrada.
        paquetes: porImportacion.get(i.id)?.paquetes ?? null,
      })),
      conteo: { aMedias, terminadas, canceladas, todas: aMedias + terminadas + canceladas },
      paginacion: { page, pageSize, total, paginas: Math.ceil(total / pageSize) },
    });
  } catch (error) {
    console.error("Error listando importaciones de listas:", error);
    return NextResponse.json(
      { ok: false, error: "No se pudo cargar el historial de listas. Probá de nuevo." },
      { status: 500 }
    );
  }
}
