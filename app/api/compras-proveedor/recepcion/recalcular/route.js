// POST /api/compras-proveedor/recepcion/recalcular
//
// AL ABRIR UN PEDIDO QUE SE ESTÁ RECIBIENDO, SE RECALCULA CON LO YA LEÍDO.
//
// Mauro #298 (2026-10-26): los dos papeles del pedido ya estaban subidos y
// leídos con las reglas de antes —dos facturas, una "no cierra" y otra "sin
// total", y 10 productos sin vincular—. Tienen que quedar bien sin volver a
// subirlos. Esta ruta hace, sobre lo guardado y SIN llamar a la IA, lo mismo
// que hace la lectura de un papel al terminar:
//
//   1. juntar las hojas de un mismo papel, incluidas las que solo cierran
//      sumadas (`agruparLasHojasDelPapel`);
//   2. volver a correr el macheo sobre los renglones sin producto
//      (`reprocesarMacheo.js`): contra el pedido lo que el pedido explica por
//      nombre y por precio (`vincularContraElPedido`), o, en una recepción
//      nacida de la factura, la siembra;
//   3. acomodar un papel leído corrido una fila, si el pedido dice cómo
//      (`acomodarFilasCorridas`, Mauro #298), y volver a vincular.
//
// Las tres son idempotentes: con nada que hacer, no escriben nada. No mueve
// stock ni escribe costos —eso es de `recibir/[id]`— y no toca un pedido que no
// esté ENVIADO.

import { NextResponse } from "next/server";

import prisma from "@/lib/prisma";
import { resolveLocalAndGrupo } from "@/lib/grupos";
import { checkPerm } from "@/lib/authorize";
import { pedidoDeLaUbicacion } from "@/lib/compras/scope";
import { errorInesperado } from "@/lib/compras-proveedor/comprobante/errorDeRuta";
import { agruparLasHojasDelPapel } from "@/lib/compras-proveedor/comprobante/fusionarHojas";
import { vincularContraElPedido } from "@/lib/compras-proveedor/comprobante/vincularContraElPedido";
import { acomodarFilasCorridas } from "@/lib/compras-proveedor/comprobante/conciliacionDelPedido";
import { completarElMacheo, QUEDA } from "@/lib/compras-proveedor/recepcion/reprocesarMacheo";

export async function POST(req) {
  try {
    const ctx = await resolveLocalAndGrupo(req);
    if (ctx.error) return NextResponse.json({ ok: false, error: ctx.error }, { status: ctx.status });
    const { grupoId, localId, session } = ctx;

    const perm = checkPerm(session, "compras.recibir");
    if (!perm.ok) return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });

    const body = await req.json().catch(() => ({}));
    const pedidoId = Number(body?.pedidoId);
    if (!Number.isFinite(pedidoId) || pedidoId <= 0) {
      return NextResponse.json(
        { ok: false, error: "No se sabe qué pedido recalcular.", queHacer: "Volvé a abrir el pedido." },
        { status: 400 }
      );
    }
    const pedido = await pedidoDeLaUbicacion(prisma, pedidoId, { grupoId, localId }, { estado: true, proveedorId: true });
    if (!pedido) return NextResponse.json({ ok: false, error: "No existe ese pedido." }, { status: 404 });
    if (pedido.estado !== "ENVIADO") return NextResponse.json({ ok: true, fusiones: [], vinculadas: [] });

    const agrupacion = await agruparLasHojasDelPapel(prisma, {
      grupoId,
      pedidoId,
      proveedorId: pedido.proveedorId,
    });
    // El reproceso del macheo, el mismo del MCP (`reprocesarMacheo.js`): en un
    // pedido hecho a mano es `vincularContraElPedido`; en uno nacido de la
    // factura, la siembra para los renglones que quedaron sin producto (Arcor
    // #1085, 2026-12-16). Solo completa: lo resuelto a mano no se toca.
    const reproceso = await completarElMacheo(prisma, { grupoId, localId, pedidoId });
    const vinculadas = reproceso.aplicado
      ? (reproceso.renglones ?? []).filter((r) => r.queda === QUEDA.SE_ASIGNA).map((r) => ({ lineaId: r.lineaId, productoBaseId: r.producto?.productoId ?? null }))
      : [];
    // Y si un papel se leyó corrido una fila y el pedido dice cómo acomodarlo,
    // se acomoda (`filasCorridas.js`, Mauro #298). Después se vuelve a vincular:
    // con los números en su lugar, el precio de cada fila es el suyo.
    const acomodados = await acomodarFilasCorridas(prisma, { grupoId, localId, pedidoId });
    if (acomodados.length) await vincularContraElPedido(prisma, { grupoId, localId, pedidoId });

    return NextResponse.json({ ok: true, fusiones: agrupacion?.fusiones ?? [], vinculadas, acomodados });
  } catch (e) {
    console.error("Error compras-proveedor/recepcion/recalcular:", e);
    return NextResponse.json(
      {
        ok: false,
        error: errorInesperado({
          operacion: "recalcular el pedido con los papeles ya leídos",
          quedo: "Los papeles siguen como estaban: no se perdió nada.",
        }),
      },
      { status: 500 }
    );
  }
}
