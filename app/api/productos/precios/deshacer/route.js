// app/api/productos/precios/deshacer/route.js
//
// QUÉ PASARÍA SI SE DESHACE UN CAMBIO DE COSTO O PRECIO (tanda 10 del
// relevamiento, 2026-12-06). Solo lee.
//
// El cambio es una operación del historial (`editor:…` para uno suelto,
// `masivo:<id>` para una Actualización de precios entera, `lista:<id>`,
// `deshacer:…`). El plan es de la ubicación que opera: producto por producto,
// el costo y el precio actuales, a los que vuelven, y los que no se deshacen
// porque alguien los tocó después (`planDelDeshacer`).
//
// La escritura NO está acá. La hace `deshacer_cambio_precio` del MCP por la
// ruta de editar producto, producto por producto, como la pantalla: con el
// margen, el redondeo a 100, la regla de la ubicación y la propiedad del
// costo de esa ruta. Por eso esta ruta pide el permiso de editar productos:
// es el que va a exigir esa escritura.

import { NextResponse } from "next/server";

import prisma from "@/lib/prisma";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { resolveScope } from "@/lib/grupos";
import { getDepositoIdDeGrupo } from "@/lib/visibilidad";
import { FORMA_OPERACION_PEDIDA, planDelDeshacer } from "@/lib/precios/historialDePrecios";

export const ERROR_OPERACION_INVALIDA =
  "Falta el cambio a deshacer: la operación que muestra el historial de precios (por ejemplo masivo:12 o editor:…).";
export const ERROR_OPERACION_NO_ENCONTRADA = "No hay ningún cambio de costo o precio con esa operación en tu empresa.";

export async function GET(req) {
  try {
    const session = getUsuarioSession(req);
    if (!session) return NextResponse.json({ ok: false, error: "No autenticado" }, { status: 401 });
    const perm = checkPerm(session, "productos.editar");
    if (!perm.ok) return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });

    const url = new URL(req.url);
    const operacion = String(url.searchParams.get("operacion") || "").trim();
    if (!FORMA_OPERACION_PEDIDA.test(operacion)) {
      return NextResponse.json({ ok: false, error: ERROR_OPERACION_INVALIDA }, { status: 400 });
    }
    const scope = await resolveScope(req, { explicitLocalId: url.searchParams.get("localId") });
    if (scope.error) {
      return NextResponse.json({ ok: false, error: scope.error, needsContexto: scope.needsContexto }, { status: scope.status });
    }
    const localId = Number(scope.localId);
    if (!Number.isInteger(localId) || localId <= 0) {
      return NextResponse.json({ ok: false, error: "Elegí la ubicación donde se deshace el cambio.", needsContexto: true }, { status: 409 });
    }

    const depositoLocalId = await getDepositoIdDeGrupo(scope.grupoId);
    const plan = await planDelDeshacer(prisma, { operacion, grupoId: scope.grupoId, localId, depositoLocalId });
    if (!plan.encontrada) return NextResponse.json({ ok: false, error: ERROR_OPERACION_NO_ENCONTRADA }, { status: 404 });
    return NextResponse.json({ ok: true, operacion, localId, ...plan });
  } catch (e) {
    console.error("[productos/precios/deshacer]", e);
    return NextResponse.json({ ok: false, error: `No se pudo armar el deshacer: ${e.message}` }, { status: 500 });
  }
}
