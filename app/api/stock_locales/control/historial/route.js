// app/api/stock_locales/control/historial/route.js
//
// GET ?desde=AAAA-MM-DD&hasta=AAAA-MM-DD&pagina=&tamanioPagina=: los controles
// terminados del local, del más nuevo al más viejo, con quién los abrió y los
// terminó, cuántos productos se contaron y se pusieron en cero, sobrantes,
// faltantes e impacto neto (2026-12-09, para consultar_historial_controles del
// MCP). Las fechas son días de Argentina, `hasta` incluido. Con `controlId`,
// solo ese control (lo usa consultar_control_stock para uno terminado).
//
// Lo ven quien cuenta y quien gestiona, como el informe de diferencias; la
// plata, solo con `costos.ver`.

import { NextResponse } from "next/server";
import { checkPerm } from "@/lib/authorize";
import { PERMISO_CONTAR_CONTROL, PERMISO_GESTIONAR_CONTROL, PERMISO_PLATA_DEL_CONTROL } from "@/lib/stock/control/controlStock";
import { autorizarControl, leerHistorialControles, respuestaDeError, respuestaDeRechazo } from "@/lib/stock/control/controlStockServer";
import { finDiaArgentina, inicioDiaArgentina } from "@/lib/fechas/rangoArgentina";

export async function GET(req) {
  try {
    const a = await autorizarControl(req, [PERMISO_CONTAR_CONTROL, PERMISO_GESTIONAR_CONTROL], { lectura: true, persona: "opcional" });
    if (!a.ok) return respuestaDeRechazo(a);
    const sp = req.nextUrl.searchParams;
    const desde = inicioDiaArgentina(sp.get("desde"));
    const finDelDia = finDiaArgentina(sp.get("hasta"));
    if ((sp.get("desde") && !desde) || (sp.get("hasta") && !finDelDia)) {
      return NextResponse.json({ ok: false, error: "Las fechas van en AAAA-MM-DD." }, { status: 400 });
    }
    // `hasta` incluido: el corte es el primer instante del día siguiente.
    const hasta = finDelDia ? new Date(finDelDia.getTime() + 1) : null;
    const r = await leerHistorialControles({
      localId: a.localId,
      controlId: Number(sp.get("controlId") || 0) || null,
      desde,
      hasta,
      pagina: Number(sp.get("pagina") || 1),
      tamanioPagina: Number(sp.get("tamanioPagina") || 0) || undefined,
      conPlata: checkPerm(a.session, PERMISO_PLATA_DEL_CONTROL).ok,
    });
    return NextResponse.json({ ok: true, ...r });
  } catch (e) {
    return respuestaDeError(e, "leer el historial de controles");
  }
}
