// app/api/productos/historial/route.js
//
// EL HISTORIAL COMPLETO DE UN PRODUCTO EN UNA UBICACIÓN (2026-12-08): la ficha
// y sus cambios, compras, códigos del proveedor, ventas, transferencias,
// controles y ajustes, costo y precio, y el stock con su cuadre contra el libro.
// Lo arma `lib/productos/historial/historialDelProductoServer.js`, en una
// transacción de SOLO LECTURA.
//
// Todavía no tiene pantalla: la usa el MCP (`consultar_historial_producto`),
// una vez por cada ubicación que el usuario puede ver, y junta las respuestas.
// El permiso es el de ver un producto, como `/api/productos/historial-precios`;
// la ubicación la decide `resolveScope`: un usuario que no es administrador solo
// mira la suya, y el grupo sale de la ubicación.

import { NextResponse } from "next/server";

import prisma from "@/lib/prisma";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { resolveScope } from "@/lib/grupos";
import { historialDeUbicacion } from "@/lib/productos/historial/historialDelProductoServer";

export async function GET(req) {
  try {
    const session = getUsuarioSession(req);
    if (!session) return NextResponse.json({ ok: false, error: "No autenticado" }, { status: 401 });
    const perm = checkPerm(session, "productos.ver");
    if (!perm.ok) return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });

    const url = new URL(req.url);
    const productoId = Number(url.searchParams.get("productoId") || 0);
    if (!Number.isInteger(productoId) || productoId <= 0) {
      return NextResponse.json({ ok: false, error: "Falta el producto (productoId)." }, { status: 400 });
    }
    const scope = await resolveScope(req, { explicitLocalId: url.searchParams.get("localId") });
    if (scope.error) {
      return NextResponse.json({ ok: false, error: scope.error, needsContexto: scope.needsContexto }, { status: scope.status });
    }
    const localId = Number(scope.localId);
    if (!Number.isInteger(localId) || localId <= 0) {
      return NextResponse.json({ ok: false, error: "Elegí la ubicación para ver el historial.", needsContexto: true }, { status: 409 });
    }

    const historial = await historialDeUbicacion(prisma, { productoBaseId: productoId, grupoId: scope.grupoId, localId });
    // Inexistente o de otra empresa: 404, sin decir cuál de las dos.
    if (!historial) return NextResponse.json({ ok: false, error: "Producto no encontrado" }, { status: 404 });
    return NextResponse.json({ ok: true, ...historial });
  } catch (e) {
    console.error("[productos/historial]", e);
    return NextResponse.json({ ok: false, error: `No se pudo leer el historial del producto: ${e.message}` }, { status: 500 });
  }
}
