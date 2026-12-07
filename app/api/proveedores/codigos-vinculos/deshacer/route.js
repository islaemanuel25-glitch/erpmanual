// app/api/proveedores/codigos-vinculos/deshacer/route.js
//
// POST: deshace una corrección de códigos del proveedor entera, por su
// operación de la Bitácora (`codigos:N`). Cada vínculo vuelve a como estaba
// SOLO si sigue como lo dejó la corrección: si después alguien lo tocó —otra
// corrección, o el motor lo aprendió en una factura o una lista—, no se toca y
// se informa.
//
// Sin `aplicar` solo previsualiza y devuelve la huella; con `aplicar` y esa
// huella (`esperado`), escribe en una transacción. Lo usa
// `deshacer_correccion_codigo` del MCP (2026-12-07). Permiso: editar productos,
// el de la corrección.
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { resolveScope } from "@/lib/grupos";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { deshacerCorreccion } from "@/lib/proveedores/identidad/correccionDeCodigosServer";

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
    if (!body?.operacion) return NextResponse.json({ ok: false, error: "Falta la operación de la corrección (codigos:N)." }, { status: 400 });

    const aplicar = body?.aplicar === true;
    const { status, ...resto } = await deshacerCorreccion(prisma, {
      grupoId,
      localId,
      operacion: body.operacion,
      aplicar,
      esperado: aplicar ? String(body?.esperado ?? "") : null,
    });
    return NextResponse.json(resto, { status });
  } catch (err) {
    console.error("proveedores/codigos-vinculos/deshacer", err);
    return NextResponse.json(
      { ok: false, error: "No se pudo deshacer la corrección de códigos: falló la escritura en la base y no se cambió nada. Probá de nuevo en un momento." },
      { status: 500 }
    );
  }
}
