// app/api/proveedores/codigos-vinculos/corregir/route.js
//
// POST: corrige los códigos del proveedor que aprendió el motor de macheo —
// agregar, quitar (se da de baja), reemplazar, y las variedades de un surtido—,
// una o varias operaciones por llamada, en una transacción.
//
// Sin `aplicar` solo previsualiza: no escribe nada y devuelve la huella del
// estado que se mostró. Con `aplicar` y esa huella (`esperado`), escribe solo si
// el estado sigue siendo exactamente ése. Lo usa `corregir_codigo_proveedor`
// del MCP (2026-12-07); las reglas están en
// `lib/proveedores/identidad/correccionDeCodigos.js`.
//
// Permiso: editar productos, el mismo de crear, editar y dar de baja un código
// desde Productos (`/api/productos/codigos-proveedor/*`).
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { resolveScope } from "@/lib/grupos";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { resolverProveedor } from "@/lib/productos/catalogoDelProveedor";
import { corregirCodigos } from "@/lib/proveedores/identidad/correccionDeCodigosServer";

/** Cuántas operaciones entran en una llamada. */
const MAX_OPERACIONES = 100;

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

    const operaciones = Array.isArray(body?.operaciones) ? body.operaciones : [];
    if (!operaciones.length || operaciones.length > MAX_OPERACIONES) {
      return NextResponse.json({ ok: false, error: `Mandá entre 1 y ${MAX_OPERACIONES} operaciones.` }, { status: 400 });
    }

    const r = await resolverProveedor(prisma, { grupoId, proveedorId: Number(body?.proveedorId || 0) || null, nombre: body?.proveedor ?? null });
    if (!r.proveedor) {
      return NextResponse.json({ ok: false, error: r.error, ...(r.candidatos ? { candidatos: r.candidatos } : {}) }, { status: r.status });
    }

    const aplicar = body?.aplicar === true;
    const out = await corregirCodigos(prisma, {
      grupoId,
      localId,
      proveedor: r.proveedor,
      usuarioId: session.id,
      operaciones,
      aplicar,
      esperado: aplicar ? String(body?.esperado ?? "") : null,
    });
    const { plan, status, ...resto } = out;
    return NextResponse.json(
      {
        ...resto,
        proveedor: r.proveedor,
        bloqueadas: plan.bloqueadas,
        // Un 409 (el estado cambió) no se puede aplicar aunque el plan nuevo no tenga bloqueos.
        sePuede: status === 200 && plan.bloqueadas === 0 && plan.cambia,
        ...(aplicar ? {} : { huella: plan.huella }),
      },
      { status }
    );
  } catch (err) {
    console.error("proveedores/codigos-vinculos/corregir", err);
    return NextResponse.json(
      { ok: false, error: "No se pudieron corregir los códigos del proveedor: falló la escritura en la base y no se cambió nada. Probá de nuevo en un momento." },
      { status: 500 }
    );
  }
}
