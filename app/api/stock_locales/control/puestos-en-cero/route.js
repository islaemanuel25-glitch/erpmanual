// app/api/stock_locales/control/puestos-en-cero/route.js
//
// Deshacer la puesta en cero de un control TERMINADO (2026-12-09). Antes no
// había cómo: deshacer un conteo exige el control abierto, y la puesta en cero
// ocurre al cerrarlo. Lo usa deshacer_conteo del MCP con `controlId`.
//
// GET ?controlId=&productos=1,2: los puestos en cero (todos, o esos), con el
// stock de ahora, cómo quedaría y la huella. No escribe.
// POST { controlId, productos?, esperado }: deshace, todo o nada, si el estado
// sigue siendo el de la huella.
//
// Permiso: el de terminar el control, que es quien los puso en cero.

import { NextResponse } from "next/server";
import { PERMISO_GESTIONAR_CONTROL } from "@/lib/stock/control/controlStock";
import {
  autorizarControl,
  deshacerPuestosEnCero,
  leerPuestosEnCero,
  respuestaDeError,
  respuestaDeRechazo,
} from "@/lib/stock/control/controlStockServer";

const listaDeIds = (v) =>
  (Array.isArray(v) ? v : String(v ?? "").split(","))
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0);

export async function GET(req) {
  try {
    const a = await autorizarControl(req, PERMISO_GESTIONAR_CONTROL, { lectura: true, persona: "cuenta" });
    if (!a.ok) return respuestaDeRechazo(a);
    const sp = req.nextUrl.searchParams;
    const r = await leerPuestosEnCero({ localId: a.localId, grupoId: a.grupoId, controlId: Number(sp.get("controlId") || 0), productos: listaDeIds(sp.get("productos")) });
    return NextResponse.json({ ok: true, ...r });
  } catch (e) {
    return respuestaDeError(e, "leer los puestos en cero del control");
  }
}

export async function POST(req) {
  try {
    const a = await autorizarControl(req, PERMISO_GESTIONAR_CONTROL, { persona: "cuenta" });
    if (!a.ok) return respuestaDeRechazo(a);
    const body = await req.json().catch(() => ({}));
    const r = await deshacerPuestosEnCero({
      localId: a.localId,
      grupoId: a.grupoId,
      quien: a.quien,
      controlId: Number(body?.controlId || 0),
      productos: listaDeIds(body?.productos),
      esperado: String(body?.esperado ?? ""),
    });
    return NextResponse.json({ ok: true, ...r });
  } catch (e) {
    return respuestaDeError(e, "deshacer la puesta en cero");
  }
}
