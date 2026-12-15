// POST /api/compras-proveedor/recepcion/reprocesar-macheo
//
// VOLVER A CORRER EL MOTOR DE MACHEO SOBRE UNA RECEPCIÓN PREPARADA (Arcor
// #1085, 2026-12-16). La regla y lo que toca están en
// `lib/compras-proveedor/recepcion/reprocesarMacheo.js`.
//
// Sin `aplicar` solo previsualiza: no escribe nada y devuelve, por renglón sin
// producto, qué producto se le asignaría y por qué, o por qué queda pendiente,
// con la huella de lo que mostró. Con `aplicar` y esa huella (`esperado`),
// escribe solo si nada cambió entre medio. Lo usa el MCP
// (`reprocesar_macheo_recepcion`); la pantalla corre lo mismo al abrir el
// pedido, por `recepcion/recalcular`.
//
// No toca stock, costos, precios ni deudas, y no confirma la recepción.

import { NextResponse } from "next/server";

import prisma from "@/lib/prisma";
import { resolveLocalAndGrupo } from "@/lib/grupos";
import { checkPerm } from "@/lib/authorize";
import { errorInesperado } from "@/lib/compras-proveedor/comprobante/errorDeRuta";
import { reprocesarMacheo } from "@/lib/compras-proveedor/recepcion/reprocesarMacheo";

export async function POST(req) {
  try {
    const ctx = await resolveLocalAndGrupo(req);
    if (ctx.error) return NextResponse.json({ ok: false, error: ctx.error }, { status: ctx.status });
    const { grupoId, localId, session } = ctx;

    const perm = checkPerm(session, "compras.recibir");
    if (!perm.ok) return NextResponse.json({ ok: false, error: `${perm.error} No se cambió nada.` }, { status: perm.status });

    const body = await req.json().catch(() => ({}));
    const pedidoId = Number(body?.pedidoId);
    if (!Number.isInteger(pedidoId) || pedidoId <= 0) {
      return NextResponse.json({ ok: false, error: "Falta decir qué recepción reprocesar (pedidoId)." }, { status: 400 });
    }
    const aplicar = body?.aplicar === true;
    const { status, ...resto } = await reprocesarMacheo(prisma, {
      grupoId,
      localId,
      pedidoId,
      aplicar,
      esperado: aplicar ? String(body?.esperado ?? "") : null,
    });
    return NextResponse.json(resto, { status });
  } catch (e) {
    console.error("Error compras-proveedor/recepcion/reprocesar-macheo:", e);
    return NextResponse.json(
      {
        ok: false,
        error: errorInesperado({
          operacion: "volver a correr el macheo de la recepción",
          quedo: "La recepción sigue como estaba: no se vinculó ningún renglón.",
        }),
      },
      { status: 500 }
    );
  }
}
