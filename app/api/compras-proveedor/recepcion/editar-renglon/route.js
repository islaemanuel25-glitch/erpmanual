// /api/compras-proveedor/recepcion/editar-renglon
//
// EDITAR EN QUÉ FACTURA EL PROVEEDOR UNO O VARIOS RENGLONES DE UNA RECEPCIÓN
// PREPARADA, Y DESHACERLO (DAB #1104, 2026-12-16). La regla y lo que toca
// están en `lib/compras-proveedor/recepcion/edicionDeRenglon.js`.
//
//   POST   { pedidoId, renglones: [{ lineaId, factura, bultosPorCaja?, cantidad?, costo?, costoEs? }] }
//   DELETE { pedidoId, lineaIds? }
//
// Sin `aplicar` solo previsualizan: no escriben nada y devuelven, por renglón,
// el antes y el después con la huella de lo que mostraron. Con `aplicar` y esa
// huella (`esperado`), escriben solo si nada cambió entre medio. Lo usa el MCP
// (`editar_renglon_recepcion` y `deshacer_edicion_renglon_recepcion`).
//
// No tocan stock, costos, precios, deudas ni la ficha del producto, y no
// confirman la recepción.

import { NextResponse } from "next/server";

import prisma from "@/lib/prisma";
import { resolveLocalAndGrupo } from "@/lib/grupos";
import { checkPerm } from "@/lib/authorize";
import { errorInesperado } from "@/lib/compras-proveedor/comprobante/errorDeRuta";
import { deshacerEdicion, editarRenglones } from "@/lib/compras-proveedor/recepcion/edicionDeRenglon";

async function contexto(req) {
  const ctx = await resolveLocalAndGrupo(req);
  if (ctx.error) return { respuesta: NextResponse.json({ ok: false, error: ctx.error }, { status: ctx.status }) };
  const perm = checkPerm(ctx.session, "compras.recibir");
  if (!perm.ok) return { respuesta: NextResponse.json({ ok: false, error: `${perm.error} No se cambió nada.` }, { status: perm.status }) };
  const body = await req.json().catch(() => ({}));
  const pedidoId = Number(body?.pedidoId);
  if (!Number.isInteger(pedidoId) || pedidoId <= 0) {
    return { respuesta: NextResponse.json({ ok: false, error: "Falta decir qué recepción (pedidoId)." }, { status: 400 }) };
  }
  const aplicar = body?.aplicar === true;
  return { ...ctx, body, pedidoId, aplicar, esperado: aplicar ? String(body?.esperado ?? "") : null };
}

const fallo = (operacion) =>
  NextResponse.json(
    { ok: false, error: errorInesperado({ operacion, quedo: "Los renglones siguen como estaban: no se cambió nada." }) },
    { status: 500 }
  );

export async function POST(req) {
  try {
    const c = await contexto(req);
    if (c.respuesta) return c.respuesta;
    const { status, ...resto } = await editarRenglones(prisma, {
      grupoId: c.grupoId,
      localId: c.localId,
      pedidoId: c.pedidoId,
      renglones: Array.isArray(c.body?.renglones) ? c.body.renglones : [],
      usuarioId: Number.isFinite(Number(c.session?.id)) ? Number(c.session.id) : null,
      aplicar: c.aplicar,
      esperado: c.esperado,
    });
    return NextResponse.json(resto, { status });
  } catch (e) {
    console.error("Error compras-proveedor/recepcion/editar-renglon POST:", e);
    return fallo("editar los renglones de la recepción");
  }
}

export async function DELETE(req) {
  try {
    const c = await contexto(req);
    if (c.respuesta) return c.respuesta;
    const { status, ...resto } = await deshacerEdicion(prisma, {
      grupoId: c.grupoId,
      localId: c.localId,
      pedidoId: c.pedidoId,
      lineaIds: Array.isArray(c.body?.lineaIds) ? c.body.lineaIds : null,
      aplicar: c.aplicar,
      esperado: c.esperado,
    });
    return NextResponse.json(resto, { status });
  } catch (e) {
    console.error("Error compras-proveedor/recepcion/editar-renglon DELETE:", e);
    return fallo("deshacer la edición de los renglones");
  }
}
