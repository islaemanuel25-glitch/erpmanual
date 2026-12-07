// app/api/productos/catalogo-proveedor/route.js
//
// GET: el catálogo completo de un proveedor en una ubicación, de a páginas, con
// los códigos del proveedor, el SKU propio, los códigos de barras, costo,
// precio, margen y stock de esa ubicación. SOLO LEE.
//
// La usa `listar_productos_proveedor` del MCP (2026-12-07). Las reglas —qué
// productos, cuáles se ven, cómo sale el precio— están en
// `lib/productos/catalogoDelProveedor.js`; acá solo el permiso y el alcance,
// los MISMOS que `/api/productos/listar` y `/api/productos/obtener`: ver
// productos, y la ubicación del usuario o, para un administrador, la elegida.
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { resolveScope } from "@/lib/grupos";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { leerCatalogoDelProveedor, resolverProveedor } from "@/lib/productos/catalogoDelProveedor";

const siONo = (v, porDefecto) => (v === null ? porDefecto : v === "true" || v === "1");

export async function GET(req) {
  try {
    const session = getUsuarioSession(req);
    if (!session) return NextResponse.json({ ok: false, error: "No autenticado" }, { status: 401 });

    const perm = checkPerm(session, "productos.ver");
    if (!perm.ok) return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });

    const { searchParams } = new URL(req.url);
    const qLocal = Number(searchParams.get("localId") || 0) || null;
    const scope = await resolveScope(req, { explicitLocalId: qLocal });
    if (scope.error) {
      return NextResponse.json(
        { ok: false, error: scope.error, ...(scope.needsContexto ? { needsContexto: true } : {}) },
        { status: scope.status }
      );
    }
    const { localId, grupoId } = scope;

    const r = await resolverProveedor(prisma, {
      grupoId,
      proveedorId: Number(searchParams.get("proveedorId") || 0) || null,
      nombre: searchParams.get("proveedor"),
    });
    if (!r.proveedor) {
      return NextResponse.json({ ok: false, error: r.error, ...(r.candidatos ? { candidatos: r.candidatos } : {}) }, { status: r.status });
    }

    const catalogo = await leerCatalogoDelProveedor(prisma, {
      grupoId,
      localId,
      proveedorId: r.proveedor.id,
      incluirSinStock: siONo(searchParams.get("incluirSinStock"), true),
      incluirInactivos: siONo(searchParams.get("incluirInactivos"), false),
      pagina: searchParams.get("pagina"),
      tamanioPagina: searchParams.get("tamanioPagina"),
    });

    return NextResponse.json({ ok: true, proveedor: r.proveedor, localId, ...catalogo });
  } catch (err) {
    console.error("productos/catalogo-proveedor", err);
    return NextResponse.json(
      { ok: false, error: "No se pudo leer el catálogo del proveedor: falló la consulta a la base. Probá de nuevo en un momento." },
      { status: 500 }
    );
  }
}
