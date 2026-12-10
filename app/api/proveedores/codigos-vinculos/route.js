// app/api/proveedores/codigos-vinculos/route.js
//
// GET: los códigos que el motor de macheo tiene vinculados para un proveedor,
// por producto o por código, también los dados de baja, con su forma sin
// prefijo según el motor, quién los dio de alta y si son un surtido. SOLO LEE.
//
// La usa `consultar_codigos_proveedor` del MCP (2026-12-07). Lo que se lee está
// en `lib/proveedores/identidad/correccionDeCodigosServer.js`; el proveedor se
// resuelve como en `listar_productos_proveedor` (`resolverProveedor`). Permiso:
// ver productos, el mismo de `/api/productos/codigos-proveedor/listar`.
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { resolveScope } from "@/lib/grupos";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { resolverProveedor } from "@/lib/productos/catalogoDelProveedor";
import { consultarCodigos } from "@/lib/proveedores/identidad/correccionDeCodigosServer";

export async function GET(req) {
  try {
    const session = getUsuarioSession(req);
    if (!session) return NextResponse.json({ ok: false, error: "No autenticado" }, { status: 401 });

    const perm = checkPerm(session, "productos.ver");
    if (!perm.ok) return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });

    const { searchParams } = new URL(req.url);
    const scope = await resolveScope(req, { explicitLocalId: Number(searchParams.get("localId") || 0) || null });
    if (scope.error) {
      return NextResponse.json({ ok: false, error: scope.error, ...(scope.needsContexto ? { needsContexto: true } : {}) }, { status: scope.status });
    }
    const { grupoId } = scope;

    const productoId = Number(searchParams.get("productoId") || 0) || null;
    const codigo = String(searchParams.get("codigo") ?? "").trim() || null;
    if (!productoId && !codigo) {
      return NextResponse.json(
        { ok: false, error: "Indicá el producto (productoId) o el código. Para el catálogo entero del proveedor, listar_productos_proveedor." },
        { status: 400 }
      );
    }

    const r = await resolverProveedor(prisma, {
      grupoId,
      proveedorId: Number(searchParams.get("proveedorId") || 0) || null,
      nombre: searchParams.get("proveedor"),
    });
    if (!r.proveedor) {
      return NextResponse.json({ ok: false, error: r.error, ...(r.candidatos ? { candidatos: r.candidatos } : {}) }, { status: r.status });
    }

    const c = await consultarCodigos(prisma, { grupoId, proveedorId: r.proveedor.id, productoId, codigo });
    if (c.status !== 200) return NextResponse.json({ ok: false, error: c.error }, { status: c.status });
    return NextResponse.json({ ok: true, proveedor: r.proveedor, vinculos: c.vinculos, recortado: c.recortado, total: c.total, ...(c.quedaronAfuera ? { quedaronAfuera: c.quedaronAfuera, aviso: c.aviso } : {}) });
  } catch (err) {
    console.error("proveedores/codigos-vinculos", err);
    return NextResponse.json(
      { ok: false, error: "No se pudieron leer los códigos del proveedor: falló la consulta a la base. Probá de nuevo en un momento." },
      { status: 500 }
    );
  }
}
