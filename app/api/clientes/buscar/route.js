import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { checkPerm, PERMISOS_LEER_CLIENTES } from "@/lib/authorize";
import { getGrupoIdDeLocal, grupoEfectivoDelAdmin, resolveGrupo, resolveScope } from "@/lib/grupos";
import { INCLUDE_CLIENTE_DEL_POS, alcanceDeClientesDelPos, textoDeClientesDelPos } from "@/lib/clientes/clienteDelPos";

/**
 * El alcance de la búsqueda. Con `localId` explícito —la caja, y las pantallas
 * que corrigen una venta, que mandan el local de ESA venta— es ese local, y
 * tiene que ser del grupo: a un administrador `resolveGrupo` le contestaba el
 * que tuviera activo. Sin él, el de siempre: busca por grupo solo si el
 * administrador no tiene local.
 */
async function alcanceDeLaBusqueda(req) {
  const pedido = Number(req.nextUrl.searchParams.get("localId"));
  if (!Number.isInteger(pedido) || pedido <= 0) return resolveGrupo(req, false);
  const scope = await resolveScope(req, { explicitLocalId: pedido });
  if (scope.error) return scope;
  // El grupo del administrador sale de dónde está parado y no del local que
  // pide: `resolveScope` lo deduce del pedido y daría siempre el mismo.
  const grupoPropio = scope.session.esAdmin ? await grupoEfectivoDelAdmin(req, scope.session) : scope.grupoId;
  if ((await getGrupoIdDeLocal(scope.localId)) !== grupoPropio) {
    return { error: "Local fuera de tu alcance.", status: 403 };
  }
  return scope;
}

export async function GET(req) {
  try {
    const scope = await alcanceDeLaBusqueda(req);
    if (scope.error) {
      return NextResponse.json({ ok: false, error: scope.error }, { status: scope.status });
    }
    // La agenda de clientes NO es pública: hasta acá alcanzaba con estar
    // autenticado y cualquier usuario veía los clientes del grupo entero.
    // Alcanza con UNO de los dos permisos, porque son dos caminos legítimos.
    const permiso = checkPerm(scope.session, PERMISOS_LEER_CLIENTES);
    if (!permiso.ok) {
      return NextResponse.json({ ok: false, error: permiso.error }, { status: permiso.status });
    }

    const { grupoId, localId } = scope;

    const q = req.nextUrl.searchParams.get("q");

    if (!q || q.length < 2) {
      return NextResponse.json({ ok: true, items: [] });
    }

    // Siempre por grupoId; si hay localId, también por local (scope más
    // específico). El alcance y lo que trae cada cliente viven en
    // `lib/clientes/clienteDelPos.js`: la venta en espera le pasa a la caja el
    // cliente con esta misma forma.
    const where = {
      ...alcanceDeClientesDelPos({ grupoId, localId }),
      OR: textoDeClientesDelPos(q),
    };

    const clientes = await prisma.cliente.findMany({
      where,
      take: 20,
      orderBy: { nombre: "asc" },
      include: INCLUDE_CLIENTE_DEL_POS,
    });

    // Cuántos coinciden de verdad (2026-12-10): la lista va cortada en 20 y el
    // chat tiene que poder decir que hay más. "Elegir cliente" no lo lee.
    const total = clientes.length < 20 ? clientes.length : await prisma.cliente.count({ where });
    return NextResponse.json({ ok: true, items: clientes, total });
  } catch (error) {
    console.error("Error buscando clientes:", error);
    return NextResponse.json(
      { ok: false, error: "Error interno" },
      { status: 500 }
    );
  }
}
