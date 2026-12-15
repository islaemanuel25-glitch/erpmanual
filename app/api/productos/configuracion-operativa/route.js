// app/api/productos/configuracion-operativa/route.js
//
// POST: cambia la configuración operativa de un producto existente —cómo se
// compra, se guarda, se pide, se envía y se vende: los campos de
// `CAMPOS_OPERATIVOS`—, en una transacción.
//
// Sin `aplicar` solo previsualiza: no escribe nada y devuelve la huella del
// estado que se mostró. Con `aplicar` y esa huella (`esperado`), escribe solo
// si el estado sigue siendo exactamente ése. Lo usa
// `cambiar_configuracion_operativa` del MCP (2026-12-15); las reglas están en
// `lib/productos/cambioDeConfiguracion.js` y `configuracionOperativa.js`.
//
// Permisos: editar productos, y ser el dueño de la ficha (el depósito, o el
// local que la creó), que lo decide el plan.
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { resolveScope } from "@/lib/grupos";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { CAMPOS_CAMBIABLES } from "@/lib/productos/cambioDeConfiguracion";
import { cambiarConfiguracion } from "@/lib/productos/cambioDeConfiguracionServer";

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

    const productoId = Number(body?.productoId);
    if (!Number.isInteger(productoId) || productoId <= 0) {
      return NextResponse.json({ ok: false, error: "Falta el producto (productoId)." }, { status: 400 });
    }
    const pedidos = body?.cambios && typeof body.cambios === "object" ? body.cambios : {};
    const cambios = Object.fromEntries(CAMPOS_CAMBIABLES.filter((k) => pedidos[k] !== undefined).map((k) => [k, pedidos[k]]));
    if (!Object.keys(cambios).length) {
      return NextResponse.json({ ok: false, error: `No indicaste ningún campo para cambiar (${CAMPOS_CAMBIABLES.join(", ")}).` }, { status: 400 });
    }

    const aplicar = body?.aplicar === true;
    const { status, ...resto } = await cambiarConfiguracion(prisma, {
      grupoId,
      localId,
      productoId,
      cambios,
      aplicar,
      esperado: aplicar ? String(body?.esperado ?? "") : null,
    });
    return NextResponse.json(resto, { status });
  } catch (err) {
    console.error("productos/configuracion-operativa", err);
    return NextResponse.json(
      { ok: false, error: "No se pudo cambiar la configuración del producto: falló la escritura en la base y no se cambió nada. Probá de nuevo en un momento." },
      { status: 500 }
    );
  }
}
