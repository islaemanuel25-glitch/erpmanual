import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { checkPerm, PERMISOS_LEER_CLIENTES } from "@/lib/authorize";
import { resolveGrupo } from "@/lib/grupos";
import { INCLUDE_CLIENTE_DEL_POS, alcanceDeClientesDelPos, textoDeClientesDelPos } from "@/lib/clientes/clienteDelPos";

export async function GET(req) {
  try {
    // localId opcional: permite buscar por grupoId solo (admin sin local)
    const scope = await resolveGrupo(req, false);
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
