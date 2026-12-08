// app/api/productos/unificar/route.js
//
// POST: unifica uno o varios productos duplicados en uno principal, en una
// transacción: el stock de cada ubicación pasa al principal (sumando unidades),
// los códigos de barras y los vínculos del macheo también, y los duplicados se
// desactivan con la marca en la Bitácora.
//
// Sin `aplicar` solo previsualiza: no escribe nada y devuelve la huella del
// estado que se mostró. Con `aplicar` y esa huella (`esperado`), escribe solo si
// el estado sigue siendo exactamente ése. Lo usa `unificar_productos` del MCP
// (2026-12-08); las reglas están en `lib/productos/unificacion/unificacion.js`.
//
// Permisos: editar productos, y ser el dueño de las fichas (el depósito, o el
// local que las creó), que lo decide el plan.
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { resolveScope } from "@/lib/grupos";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { unificarProductos } from "@/lib/productos/unificacion/unificacionServer";
import { MAX_DUPLICADOS } from "@/lib/productos/unificacion/unificacion";

const entero = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);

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

    const principalId = entero(body?.principalId);
    const duplicadoIds = Array.isArray(body?.duplicadoIds) ? body.duplicadoIds.map(entero) : [];
    if (!principalId) return NextResponse.json({ ok: false, error: "Falta el producto principal (principalId)." }, { status: 400 });
    if (!duplicadoIds.length || duplicadoIds.length > MAX_DUPLICADOS || duplicadoIds.includes(null)) {
      return NextResponse.json({ ok: false, error: `Mandá entre 1 y ${MAX_DUPLICADOS} duplicados (duplicadoIds), por id.` }, { status: 400 });
    }

    const aplicar = body?.aplicar === true;
    const { status, ...resto } = await unificarProductos(prisma, {
      grupoId,
      localId,
      usuarioId: session.id,
      principalId,
      duplicadoIds,
      conservar: body?.conservar && typeof body.conservar === "object" ? body.conservar : {},
      codigosDeBarras: Array.isArray(body?.codigosDeBarras) ? body.codigosDeBarras : null,
      codigosPropios: body?.codigosPropios && typeof body.codigosPropios === "object" ? body.codigosPropios : null,
      motivo: typeof body?.motivo === "string" ? body.motivo.slice(0, 300) : null,
      aplicar,
      esperado: aplicar ? String(body?.esperado ?? "") : null,
    });
    return NextResponse.json(resto, { status });
  } catch (err) {
    console.error("productos/unificar", err);
    return NextResponse.json(
      { ok: false, error: "No se pudo unificar los productos: falló la escritura en la base y no se cambió nada. Probá de nuevo en un momento." },
      { status: 500 }
    );
  }
}
