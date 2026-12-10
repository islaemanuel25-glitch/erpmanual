// app/api/pos-transferencias/buscarProductos/route.js
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { buscarCatalogoLocal } from "@/lib/productos/buscarCatalogoLocal";
import { sonDepositosHermanos } from "@/lib/pedidos/depositosDelPedido";

// BUSCAR PRODUCTOS PARA ARMAR UNA TRANSFERENCIA.
//
// ── LA BÚSQUEDA SE MUDÓ AL KIT, LA AUTORIZACIÓN SE QUEDÓ ──────────────────
//
// El universo, el ranking y el mapeo viven ahora en
// `lib/productos/buscarCatalogoLocal.js`, porque la recepción de transferencias
// necesita EXACTAMENTE la misma búsqueda con otra autorización. Copiarla habría
// dejado dos buscadores que se separan el día que uno aprende a excluir algo.
//
// Lo que se queda acá es lo único propio de esta pantalla y lo que NO se puede
// compartir: quién puede buscar y en qué local. Acá el que busca es el ORIGEN y
// tiene que ser su propio local; en recepción es el DESTINO y el catálogo es el
// del origen de esa transferencia.

export async function GET(req) {
  try {
    const session = getUsuarioSession(req);
    if (!session) {
      return NextResponse.json(
        { ok: false, error: "No autenticado" },
        { status: 401 }
      );
    }

    const perm = checkPerm(session, "pos_transferencias.ver");
    if (!perm.ok) {
      return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });
    }

    const { searchParams } = new URL(req.url);

    const q = (searchParams.get("q") || "").trim();
    let origenId = Number(searchParams.get("origenId") || 0);
    const fromVoice = searchParams.get("fromVoice") === "true";

    if (!origenId) origenId = Number(session.localId || 0);

    if (!origenId) {
      return NextResponse.json(
        { ok: false, error: "origenId requerido" },
        { status: 400 }
      );
    }

    // Un depósito busca también en el catálogo de otro depósito de su empresa:
    // es el catálogo del pedido que arman juntos (2026-10-28).
    if (!session.esAdmin && !(await sonDepositosHermanos(prisma, Number(session.localId), origenId))) {
      return NextResponse.json(
        { ok: false, error: "No autorizado para este local" },
        { status: 403 }
      );
    }

    const { items, total, coincidencias, queryInterpretada } = await buscarCatalogoLocal(prisma, {
      localId: origenId,
      q,
      fromVoice,
    });

    // `coincidencias` (2026-12-10): cuántos coincidían antes del corte a los
    // más parecidos, para que el chat diga que hay más. La pantalla no lo lee.
    return NextResponse.json({
      ok: true,
      items,
      total,
      coincidencias,
      ...(fromVoice && q ? { queryInterpretada } : {}),
      error: null,
    });
  } catch (err) {
    console.error("Error buscarProductos:", err);
    return NextResponse.json(
      { ok: false, error: "Error interno al buscar productos" },
      { status: 500 }
    );
  }
}
