// app/api/stock_locales/limites/lote/route.js
//
// POST: los límites de stock (mínimo y máximo) de varios productos de una
// ubicación, todos juntos o ninguno (2026-12-09). Lo usa
// `configurar_limites_stock` del MCP —y `contar_stock` para los límites que
// vienen con un conteo—.
//
// Sin `aplicar` solo previsualiza: no escribe nada y devuelve la huella del
// estado que se mostró. Con `aplicar` y esa huella (`esperado`) escribe solo si
// el estado sigue siendo exactamente ése. Las reglas, en
// `lib/stock/limitesEnLote.js`: son las del modal de Límites
// (`ajustar` con `modo: "limites"`), producto por producto.
//
// Permiso: el del modal, `stock.editar`, en la ubicación de la sesión o la
// elegida por el administrador (`resolveLocalAndGrupo`).

import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { checkPerm } from "@/lib/authorize";
import { resolveLocalAndGrupo } from "@/lib/grupos";
import { configurarLimitesEnLote } from "@/lib/stock/limitesEnLoteServer";

export async function POST(req) {
  try {
    const scope = await resolveLocalAndGrupo(req);
    if (scope.error) return NextResponse.json({ ok: false, error: scope.error, ...(scope.needsContexto ? { needsContexto: true } : {}) }, { status: scope.status });
    const perm = checkPerm(scope.session, "stock.editar");
    if (!perm.ok) return NextResponse.json({ ok: false, error: `No se cambió nada: ${perm.error}` }, { status: perm.status });

    const body = await req.json().catch(() => ({}));
    const aplicar = body?.aplicar === true;
    const r = await configurarLimitesEnLote(prisma, {
      localId: scope.localId,
      grupoId: scope.grupoId,
      usuarioId: scope.session.id,
      productos: Array.isArray(body?.productos) ? body.productos : null,
      categoriaId: Number(body?.categoriaId || 0) || null,
      texto: typeof body?.texto === "string" && body.texto.trim() ? body.texto.trim() : null,
      minimo: body?.minimo ?? undefined,
      maximo: body?.maximo ?? undefined,
      motivo: typeof body?.motivo === "string" ? body.motivo.trim() : null,
      aplicar,
      esperado: aplicar ? String(body?.esperado ?? "") : null,
    });
    const { status, ...resto } = r;
    return NextResponse.json(resto, { status });
  } catch (err) {
    console.error("stock_locales/limites/lote", err);
    return NextResponse.json(
      { ok: false, error: `No se cambió nada: falló la escritura en la base (${err?.message || err}) y los límites quedaron como estaban.` },
      { status: 500 }
    );
  }
}
