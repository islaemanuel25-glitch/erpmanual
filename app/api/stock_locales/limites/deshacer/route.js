// app/api/stock_locales/limites/deshacer/route.js
//
// POST { operacion }: deshace un cambio de límites en lote (`limites:N`, la
// operación que devolvió `/api/stock_locales/limites/lote`). Cada producto
// vuelve a los límites que tenía, salvo que alguien los haya cambiado después:
// ése no se toca y la respuesta lo dice (2026-12-09).
//
// Sin `aplicar` solo previsualiza y devuelve la huella; con `aplicar` y esa
// huella (`esperado`), escribe todo o nada. Permiso: `stock.editar`.

import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { checkPerm } from "@/lib/authorize";
import { resolveLocalAndGrupo } from "@/lib/grupos";
import { deshacerLimitesEnLote } from "@/lib/stock/limitesEnLoteServer";

export async function POST(req) {
  try {
    const scope = await resolveLocalAndGrupo(req);
    if (scope.error) return NextResponse.json({ ok: false, error: scope.error, ...(scope.needsContexto ? { needsContexto: true } : {}) }, { status: scope.status });
    const perm = checkPerm(scope.session, "stock.editar");
    if (!perm.ok) return NextResponse.json({ ok: false, error: `No se cambió nada: ${perm.error}` }, { status: perm.status });

    const body = await req.json().catch(() => ({}));
    const aplicar = body?.aplicar === true;
    const r = await deshacerLimitesEnLote(prisma, {
      localId: scope.localId,
      grupoId: scope.grupoId,
      usuarioId: scope.session.id,
      operacion: String(body?.operacion ?? ""),
      motivo: typeof body?.motivo === "string" ? body.motivo.trim() : null,
      aplicar,
      esperado: aplicar ? String(body?.esperado ?? "") : null,
    });
    const { status, ...resto } = r;
    return NextResponse.json(resto, { status });
  } catch (err) {
    console.error("stock_locales/limites/deshacer", err);
    return NextResponse.json(
      { ok: false, error: `No se cambió nada: falló la escritura en la base (${err?.message || err}) y los límites quedaron como estaban.` },
      { status: 500 }
    );
  }
}
