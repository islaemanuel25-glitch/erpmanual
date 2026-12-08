// app/api/productos/presentacion/deshacer/route.js
//
// POST: deshace un cambio de presentación entero, por su operación de la
// Bitácora (`presentacion:N`). Cada producto vuelve a su factor, su unidad, su
// costo y su precio SOLO si su ficha sigue como la dejó el cambio; cada
// ubicación, si su costo y su precio siguen igual; el stock que el cambio
// ajustó vuelve restando exactamente ese ajuste. Lo que cambió después no se
// toca y se informa.
//
// Sin `aplicar` solo previsualiza y devuelve la huella; con `aplicar` y esa
// huella (`esperado`), escribe en una transacción. Lo usa
// `deshacer_cambio_presentacion` del MCP (2026-12-08). Permisos: los del cambio.
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { resolveScope } from "@/lib/grupos";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { deshacerCambioDePresentacion } from "@/lib/productos/presentacion/cambioDePresentacionServer";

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
    if (!body?.operacion) return NextResponse.json({ ok: false, error: "Falta la operación del cambio (presentacion:N)." }, { status: 400 });

    const aplicar = body?.aplicar === true;
    const { status, ...resto } = await deshacerCambioDePresentacion(prisma, {
      grupoId,
      localId,
      usuarioId: session.id,
      operacion: body.operacion,
      aplicar,
      esperado: aplicar ? String(body?.esperado ?? "") : null,
    });
    return NextResponse.json(resto, { status });
  } catch (err) {
    console.error("productos/presentacion/deshacer", err);
    return NextResponse.json(
      { ok: false, error: "No se pudo deshacer el cambio de presentación: falló la escritura en la base y no se cambió nada. Probá de nuevo en un momento." },
      { status: 500 }
    );
  }
}
