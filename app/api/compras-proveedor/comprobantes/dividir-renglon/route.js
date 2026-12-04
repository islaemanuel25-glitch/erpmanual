// app/api/compras-proveedor/comprobantes/dividir-renglon/route.js
//
// POST   divide un renglón de una recepción no confirmada en varias variedades.
//        Con `soloVer: true` no escribe: dice cómo quedaría (la hoja de la pantalla).
// DELETE deshace la división: el renglón del papel vuelve a ser el que cuenta.
//
// La ruta no decide nada: el motor es `dividirRenglon.js`, el único. Lo usa la
// herramienta `dividir_renglon_recepcion` del MCP y lo va a usar la pantalla.
// Un rechazo del motor no cambió nada, y se contesta con su frase.

import { NextResponse } from "next/server";

import prisma from "@/lib/prisma";
import { resolveLocalAndGrupo } from "@/lib/grupos";
import { checkPerm } from "@/lib/authorize";
import { errorInesperado } from "@/lib/compras-proveedor/comprobante/errorDeRuta";
import { deshacerDivision, dividirRenglon, simularDivision } from "@/lib/compras-proveedor/recepcion/dividirRenglon";

const contestar = (r) =>
  r.ok
    ? NextResponse.json(r)
    : NextResponse.json({ ok: false, error: r.porque, queHacer: r.porque, ...r }, { status: r.status ?? 409 });

async function contexto(req) {
  const ctx = await resolveLocalAndGrupo(req);
  if (ctx.error) return { rechazo: NextResponse.json({ ok: false, error: ctx.error }, { status: ctx.status }) };
  const perm = checkPerm(ctx.session, "compras.recibir");
  if (!perm.ok) return { rechazo: NextResponse.json({ ok: false, error: perm.error }, { status: perm.status }) };
  return { grupoId: ctx.grupoId, localId: ctx.localId };
}

export async function POST(req) {
  try {
    const ctx = await contexto(req);
    if (ctx.rechazo) return ctx.rechazo;
    const body = await req.json().catch(() => ({}));
    const pedido = { grupoId: ctx.grupoId, localId: ctx.localId, lineaId: body?.lineaId, partes: body?.partes };
    // `soloVer`: la vista previa de la hoja "Dividir renglón". No escribe nada.
    return contestar(body?.soloVer === true ? await simularDivision(prisma, pedido) : await dividirRenglon(prisma, pedido));
  } catch (e) {
    console.error("comprobantes/dividir-renglon POST:", e);
    return NextResponse.json(
      { ok: false, error: errorInesperado({ operacion: "dividir el renglón", quedo: "Fijate en la recepción si quedó dividido antes de volver a intentar." }) },
      { status: 500 }
    );
  }
}

export async function DELETE(req) {
  try {
    const ctx = await contexto(req);
    if (ctx.rechazo) return ctx.rechazo;
    const body = await req.json().catch(() => ({}));
    const lineaId = body?.lineaId ?? new URL(req.url).searchParams.get("lineaId");
    return contestar(await deshacerDivision(prisma, { grupoId: ctx.grupoId, localId: ctx.localId, lineaId }));
  } catch (e) {
    console.error("comprobantes/dividir-renglon DELETE:", e);
    return NextResponse.json(
      { ok: false, error: errorInesperado({ operacion: "deshacer la división del renglón", quedo: "Fijate en la recepción si la división sigue antes de volver a intentar." }) },
      { status: 500 }
    );
  }
}
