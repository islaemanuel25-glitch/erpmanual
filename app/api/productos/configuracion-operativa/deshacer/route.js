// app/api/productos/configuracion-operativa/deshacer/route.js
//
// POST: deshace un cambio de configuración operativa, por su operación de la
// Bitácora (`configuracion:N`). Cada campo vuelve a su valor de antes SOLO si
// todos siguen como los dejó el cambio, y si la configuración de antes pasa
// las mismas reglas que un cambio (dueño, compatibilidad, stock y pendientes
// al cambiar entre kilo y unidad).
//
// Sin `aplicar` solo previsualiza y devuelve la huella; con `aplicar` y esa
// huella (`esperado`), escribe en una transacción. Lo usa
// `deshacer_cambio_configuracion_operativa` del MCP (2026-12-15). Permisos:
// los del cambio.
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { resolveScope } from "@/lib/grupos";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { deshacerCambioDeConfiguracion } from "@/lib/productos/cambioDeConfiguracionServer";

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
    if (!body?.operacion) return NextResponse.json({ ok: false, error: "Falta la operación del cambio (configuracion:N)." }, { status: 400 });

    const aplicar = body?.aplicar === true;
    const { status, ...resto } = await deshacerCambioDeConfiguracion(prisma, {
      grupoId,
      localId,
      operacion: body.operacion,
      aplicar,
      esperado: aplicar ? String(body?.esperado ?? "") : null,
    });
    return NextResponse.json(resto, { status });
  } catch (err) {
    console.error("productos/configuracion-operativa/deshacer", err);
    return NextResponse.json(
      { ok: false, error: "No se pudo deshacer el cambio de configuración: falló la escritura en la base y no se cambió nada. Probá de nuevo en un momento." },
      { status: 500 }
    );
  }
}
