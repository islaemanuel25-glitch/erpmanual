// app/api/turnos-y-cierres/cajas/[id]/auditoria/route.js
//
// LA AUDITORÍA DE UNA CAJA: quién hizo qué sobre ella y qué se cambió —la línea
// de tiempo, las correcciones y anulaciones de sus ventas, lo que cambió después
// del cierre y sus diferencias—. Solo lee: no escribe nada, ni en la Bitácora.
//
// La caja se resuelve con `cajaDelModulo`, el mismo permiso y el mismo alcance
// que el detalle de Turnos y cierres: quien no ve la caja en la pantalla no la
// ve acá, y un local no ve la caja de otro. La verificación de Tesorería pide
// además el permiso de leer Tesorería (`tesoreria.ver`): sin él, esa parte no se
// lee y la respuesta lo dice (`tesoreriaVisible: false`), en vez de mostrarla
// vacía como si no hubiera verificaciones. Lo usa `consultar_auditoria_caja`
// del MCP; ninguna pantalla lo pide.

import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { checkPerm } from "@/lib/authorize";
import { PERMISO_VER_TESORERIA } from "@/lib/tesoreria/permisos";
import { cajaDelModulo } from "@/lib/turnosYCierres/cajaDelModuloServer";
import { leerAuditoriaDeCaja } from "@/lib/turnosYCierres/auditoriaDeCajaServer";

export async function GET(req, { params }) {
  try {
    const acceso = await cajaDelModulo(req, prisma, (await params)?.id);
    if (!acceso.ok) {
      return NextResponse.json(
        { ok: false, error: acceso.error, ...(acceso.needsContexto ? { needsContexto: true } : {}) },
        { status: acceso.status }
      );
    }
    const { leida, localId, session } = acceso;
    const verTesoreria = checkPerm(session, PERMISO_VER_TESORERIA).ok;
    const auditoria = await leerAuditoriaDeCaja(prisma, leida, { verTesoreria });
    return NextResponse.json({
      ok: true,
      local: { id: localId, nombre: leida.caja.local?.nombre || "—" },
      ...auditoria,
      caja: { ...auditoria.caja, fechaOperativa: leida.caja.fechaOperativa },
    });
  } catch (e) {
    console.error("[turnos-y-cierres/cajas/auditoria]", e);
    return NextResponse.json({ ok: false, error: `No se pudo leer la auditoría de la caja: ${e.message}` }, { status: 500 });
  }
}
