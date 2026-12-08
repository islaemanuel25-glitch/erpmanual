// app/api/productos/unificar/deshacer/route.js
//
// POST: deshace una unificación de productos entera, por su operación de la
// Bitácora (unificacion:N). Sin `aplicar` previsualiza; con `aplicar` y la
// huella, escribe si nada cambió. Lo usa `deshacer_unificacion` del MCP
// (2026-12-08). Permisos: los de unificar.
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { resolveScope } from "@/lib/grupos";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { deshacerUnificacion } from "@/lib/productos/unificacion/unificacionServer";

export async function POST(req) {
  try {
    const session = getUsuarioSession(req);
    if (!session) return NextResponse.json({ ok: false, error: "No autenticado" }, { status: 401 });

    const perm = checkPerm(session, "productos.editar");
    if (!perm.ok) return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });

    const body = await req.json().catch(() => ({}));
    const scope = await resolveScope(req, { explicitLocalId: Number(body?.localId || 0) || null });
    if (scope.error) {
      return NextResponse.json({ ok: false, error: scope.error, ...(scope.needsContexto ? { needsContexto: true } : {}) }, { status: scope.status });
    }
    const { grupoId, localId } = scope;
    if (!body?.operacion) return NextResponse.json({ ok: false, error: "Falta la operación de la unificación (unificacion:N)." }, { status: 400 });

    const aplicar = body?.aplicar === true;
    const { status, ...resto } = await deshacerUnificacion(prisma, {
      grupoId,
      localId,
      usuarioId: session.id,
      operacion: body.operacion,
      aplicar,
      esperado: aplicar ? String(body?.esperado ?? "") : null,
    });
    return NextResponse.json(resto, { status });
  } catch (err) {
    console.error("productos/unificar/deshacer", err);
    return NextResponse.json(
      { ok: false, error: "No se pudo deshacer la unificación: falló la escritura en la base y no se cambió nada. Probá de nuevo en un momento." },
      { status: 500 }
    );
  }
}
