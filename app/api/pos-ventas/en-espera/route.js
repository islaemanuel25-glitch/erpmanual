// app/api/pos-ventas/en-espera/route.js
//
// LAS VENTAS EN ESPERA DE UNA UBICACIÓN.
//
// GET  — las de la ubicación, con el total que les pone el POS ahora. Lo pide
//        la caja para el chip "En espera · N" y su hoja.
// POST — crea una. HOY SOLO EL CHAT (la herramienta MCP `armar_carrito_pos`):
//        la caja no tiene botón para poner su carrito en espera, así que esta
//        ruta solo acepta pedidos que corre el MCP. No mueve stock, caja ni
//        cuenta corriente, no genera transferencia y no tiene ticket: guarda
//        productos y cantidades, sin precios.
//
// Lo común —quién puede, los precios, el cliente, la huella— está en
// `lib/pos-ventas/ventaEnEsperaServidor.js`.

import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getStore } from "@/lib/auditoria/contexto";
import { ORIGEN_MCP } from "@/lib/mcp/rutaDelErp";
import { ORIGEN_VENTA_EN_ESPERA } from "@/lib/pos-ventas/ventaEnEspera";
import {
  VENTANA_DE_REINTENTO_MIN,
  contextoDelPos,
  huellaDeLaVentaEnEspera,
  loQueLaVentaPuedeGuardar,
  rechazo,
  ventasEnEsperaDelLocal,
  vistasDeLasVentas,
} from "@/lib/pos-ventas/ventaEnEsperaServidor";

export async function GET(req) {
  try {
    const ctx = await contextoDelPos(req, req.nextUrl.searchParams.get("localId"));
    if (ctx.respuesta) return ctx.respuesta;
    const ventas = await ventasEnEsperaDelLocal(ctx.localId);
    const r = await vistasDeLasVentas(req, ventas, { localId: ctx.localId, local: ctx.local.nombre });
    if (r.respuesta) return r.respuesta;
    return NextResponse.json({ ok: true, local: ctx.local.nombre, cantidad: r.vistas.length, items: r.vistas });
  } catch (err) {
    console.error("[pos-ventas/en-espera GET]", err);
    return rechazo(500, "No se pudieron leer las ventas en espera.");
  }
}

export async function POST(req) {
  try {
    // Solo el chat las crea: el pedido lo corre el MCP (`llamarRuta`), que deja
    // su origen en el contexto de la Bitácora.
    if (getStore()?.origen !== ORIGEN_MCP) {
      return rechazo(403, "Las ventas en espera se crean desde el chat.");
    }
    const body = await req.json().catch(() => null);
    const ctx = await contextoDelPos(req, body?.localId);
    if (ctx.respuesta) return ctx.respuesta;

    const clienteId = body?.clienteId ? Number(body.clienteId) : null;
    const puede = await loQueLaVentaPuedeGuardar(req, ctx, { clienteId, pedidos: Array.isArray(body?.renglones) ? body.renglones : [] });
    if (puede.respuesta) return puede.respuesta;
    const { renglones } = puede;

    // La misma lista hace un rato: es un reintento, no otra venta.
    const huella = huellaDeLaVentaEnEspera({ localId: ctx.localId, clienteId, renglones });
    const desde = new Date(Date.now() - VENTANA_DE_REINTENTO_MIN * 60_000);
    let venta = await prisma.ventaEnEspera.findFirst({
      where: { localId: ctx.localId, huella, creadoEn: { gte: desde } },
      orderBy: { creadoEn: "desc" },
      include: { renglones: { orderBy: { orden: "asc" } } },
    });
    const repetida = Boolean(venta);
    if (!venta) {
      venta = await prisma.ventaEnEspera.create({
        data: {
          localId: ctx.localId,
          clienteId,
          origen: ORIGEN_VENTA_EN_ESPERA.CHAT,
          autorId: Number(ctx.session.id),
          huella,
          renglones: {
            create: renglones.map((r, orden) => ({ productoLocalId: r.productoLocalId, cantidad: r.cantidad, orden })),
          },
        },
        include: { renglones: { orderBy: { orden: "asc" } } },
      });
    }

    const v = await vistasDeLasVentas(req, [venta], { localId: ctx.localId, local: ctx.local.nombre });
    if (v.respuesta) return v.respuesta;
    return NextResponse.json({ ok: true, repetida, venta: v.vistas[0] });
  } catch (err) {
    console.error("[pos-ventas/en-espera POST]", err);
    return rechazo(500, "No se pudo crear la venta en espera.");
  }
}
