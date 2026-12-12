// app/api/reportes-ventas/medio-pago/route.js
//
// VENTAS POR MEDIO DE PAGO, FRANJA, PERÍODO Y LOCAL. Solo lectura.
//
// La usa la herramienta del MCP `analizar_ventas_por_medio_pago`, como
// `consultar_ventas` usa `/api/reportes-ventas/general`: mismo permiso
// (`reportes.ver`) y la MISMA regla de locales (`alcanceDelReporte.js`). El
// cálculo está en `lib/reportes-ventas/ventasPorMedioPago.js`.
//
//   localId=N        un local, con la regla del reporte general;
//   alcance=todos    las ubicaciones que quien pide ve en Reportes de ventas
//                    (`todosLosLocalesDelReporte`): un administrador global,
//                    todas; un no administrador, la suya. Manda sobre localId;
//   sin localId      la regla del reporte general (el local del contexto).

import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { localDelReporte, todosLosLocalesDelReporte } from "@/lib/reportes-ventas/alcanceDelReporte";
import { analizarVentasPorMedioPago, leerParametros } from "@/lib/reportes-ventas/ventasPorMedioPago";

export async function GET(req) {
  try {
    const session = getUsuarioSession(req);
    if (!session) return NextResponse.json({ ok: false, error: "No autenticado" }, { status: 401 });
    const perm = checkPerm(session, "reportes.ver");
    if (!perm.ok) return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });

    const { searchParams } = req.nextUrl;
    const leidos = leerParametros(Object.fromEntries(searchParams.entries()));
    if (!leidos.ok) return NextResponse.json({ ok: false, error: leidos.error }, { status: 400 });

    let localIds;
    if (searchParams.get("alcance") === "todos") {
      const r = await todosLosLocalesDelReporte(req, session);
      if (!r.ok) return NextResponse.json(r.cuerpo, { status: r.status });
      localIds = r.localIds;
    } else {
      const r = await localDelReporte(req, session, searchParams.get("localId"));
      if (!r.ok) return NextResponse.json(r.cuerpo, { status: r.status });
      localIds = typeof r.localId === "object" ? r.localId.in : [r.localId];
    }

    return NextResponse.json(await analizarVentasPorMedioPago(prisma, { localIds, parametros: leidos.parametros }));
  } catch (error) {
    console.error("Error en ventas por medio de pago:", error);
    return NextResponse.json(
      { ok: false, error: "No se pudo calcular el análisis por medio de pago: falló la consulta a la base." },
      { status: 500 }
    );
  }
}
