// app/api/productos/historial-precios/route.js
//
// EL HISTORIAL DE COSTO Y PRECIO DE VENTA DE UN PRODUCTO EN UNA UBICACIÓN
// (tanda 10 del relevamiento, 2026-12-06).
//
// Lee el libro de costos y la historia del precio de venta
// (`lib/precios/historialDePrecios.js`): cada cambio con su antes, su
// después, quién, cuándo, por dónde entró y la operación que lo agrupa —la que
// se le pasa a `deshacer_cambio_precio`—. Lo general (la ficha) y lo de la
// ubicación que opera; lo de otros locales, no.
//
// Todavía no tiene pantalla: la usa el MCP (`consultar_historial_precios`).
// El permiso es el de ver un producto, como `/api/productos/obtener`.

import { NextResponse } from "next/server";

import prisma from "@/lib/prisma";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { resolveScope } from "@/lib/grupos";
import { historialDelProducto } from "@/lib/precios/historialDePrecios";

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
      return NextResponse.json({ ok: false, error: "Elegí la ubicación para ver su historial.", needsContexto: true }, { status: 409 });
    }

    const historial = await historialDelProducto(prisma, { productoBaseId: productoId, grupoId: scope.grupoId, localId });
    // Inexistente o de otro grupo: 404, sin decir cuál de las dos.
    if (!historial) return NextResponse.json({ ok: false, error: "Producto no encontrado" }, { status: 404 });
    return NextResponse.json({ ok: true, ...historial });
  } catch (e) {
    console.error("[productos/historial-precios]", e);
    return NextResponse.json({ ok: false, error: `No se pudo leer el historial de precios: ${e.message}` }, { status: 500 });
  }
}
