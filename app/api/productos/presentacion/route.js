// app/api/productos/presentacion/route.js
//
// POST: cambia la presentación de uno o varios productos existentes —el factor
// del pack y, si corresponde, la unidad de medida—, en una transacción.
//
// Sin `aplicar` solo previsualiza: no escribe nada y devuelve la huella del
// estado que se mostró. Con `aplicar` y esa huella (`esperado`), escribe solo si
// el estado sigue siendo exactamente ése. Lo usa `cambiar_presentacion` del MCP
// (2026-12-08); las reglas están en
// `lib/productos/presentacion/cambioDePresentacion.js`.
//
// Permisos: editar productos, y editar el costo, que en el ERP no es un permiso
// aparte sino ser el dueño de la ficha (`puedeEditarCosto`, la misma regla que
// `puedeEditarBaseProducto`): el depósito, o el local que la creó. Lo de otra
// ubicación sale bloqueado en el plan.
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { resolveScope } from "@/lib/grupos";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { cambiarPresentacion } from "@/lib/productos/presentacion/cambioDePresentacionServer";

/** Cuántos productos entran en una llamada. */
const MAX_PRODUCTOS = 100;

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

    const productos = Array.isArray(body?.productos) ? body.productos : [];
    if (!productos.length || productos.length > MAX_PRODUCTOS) {
      return NextResponse.json({ ok: false, error: `Mandá entre 1 y ${MAX_PRODUCTOS} productos.` }, { status: 400 });
    }

    const aplicar = body?.aplicar === true;
    const out = await cambiarPresentacion(prisma, {
      grupoId,
      localId,
      usuarioId: session.id,
      operaciones: productos,
      aplicar,
      esperado: aplicar ? String(body?.esperado ?? "") : null,
    });
    const { plan, status, ...resto } = out;
    return NextResponse.json(
      {
        ...resto,
        bloqueadas: plan.bloqueadas,
        // Un 409 (el estado cambió) no se puede aplicar aunque el plan nuevo no tenga bloqueos.
        sePuede: status === 200 && plan.bloqueadas === 0 && plan.cambia,
        ...(aplicar ? {} : { huella: plan.huella }),
      },
      { status }
    );
  } catch (err) {
    console.error("productos/presentacion", err);
    return NextResponse.json(
      { ok: false, error: "No se pudo cambiar la presentación: falló la escritura en la base y no se cambió nada. Probá de nuevo en un momento." },
      { status: 500 }
    );
  }
}
