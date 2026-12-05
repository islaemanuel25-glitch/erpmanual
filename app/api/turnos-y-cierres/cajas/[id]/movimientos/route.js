// app/api/turnos-y-cierres/cajas/[id]/movimientos/route.js
//
// LOS MOVIMIENTOS DE UNA CAJA, renglón por renglón y con el signo con que entra
// cada uno al efectivo esperado. Solo lee.
//
// La caja se resuelve con `cajaDelModulo`, el mismo permiso y el mismo alcance
// que el detalle de Turnos y cierres: quien no ve la caja en la pantalla no la
// ve acá. Los renglones salen de los MISMOS hechos del detalle
// (`leerMovimientosDeLaCaja`), así el esperado es el del arqueo y no otra
// cuenta. Lo usa `consultar_caja` del MCP; ninguna pantalla lo pide.

import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { cajaDelModulo } from "@/lib/turnosYCierres/cajaDelModuloServer";
import { leerMovimientosDeLaCaja } from "@/lib/turnosYCierres/lecturaTurnosYCierresServer";

export async function GET(req, { params }) {
  try {
    const acceso = await cajaDelModulo(req, prisma, (await params)?.id);
    if (!acceso.ok) {
      return NextResponse.json(
        { ok: false, error: acceso.error, ...(acceso.needsContexto ? { needsContexto: true } : {}) },
        { status: acceso.status }
      );
    }
    const { leida, localId } = acceso;
    const movimientos = await leerMovimientosDeLaCaja(prisma, leida);
    return NextResponse.json({
      ok: true,
      local: { id: localId, nombre: leida.caja.local?.nombre || "—" },
      caja: {
        ...leida.detalle,
        fechaOperativa: leida.caja.fechaOperativa,
      },
      ...movimientos,
    });
  } catch (e) {
    console.error("[turnos-y-cierres/cajas/movimientos]", e);
    return NextResponse.json({ ok: false, error: `No se pudieron leer los movimientos de la caja: ${e.message}` }, { status: 500 });
  }
}
