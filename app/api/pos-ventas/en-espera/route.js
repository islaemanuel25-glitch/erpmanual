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
import {
  ORIGEN_VENTA_EN_ESPERA,
  cantidadQueElPosCarga,
  esServicioDeImporte,
  juntarRenglones,
} from "@/lib/pos-ventas/ventaEnEspera";
import {
  VENTANA_DE_REINTENTO_MIN,
  clienteDelPos,
  contextoDelPos,
  huellaDeLaVentaEnEspera,
  productosDelPos,
  rechazo,
  ventasEnEsperaDelLocal,
  vistasDeLasVentas,
} from "@/lib/pos-ventas/ventaEnEsperaServidor";

const MAX_RENGLONES = 100;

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

    const pedidos = Array.isArray(body?.renglones) ? body.renglones : [];
    if (pedidos.length === 0) return rechazo(400, "La venta en espera necesita al menos un producto.");
    if (pedidos.length > MAX_RENGLONES) return rechazo(400, `Hasta ${MAX_RENGLONES} productos por venta en espera.`);
    const renglones = juntarRenglones(
      pedidos.map((r) => ({ productoLocalId: Number(r?.productoLocalId), cantidad: Number(r?.cantidad) }))
    );
    if (renglones.some((r) => !Number.isInteger(r.productoLocalId) || r.productoLocalId <= 0)) {
      return rechazo(400, "Cada renglón necesita su producto (productoLocalId).");
    }

    const clienteId = body?.clienteId ? Number(body.clienteId) : null;
    if (clienteId) {
      const cliente = await clienteDelPos({ clienteId, grupoId: ctx.grupoId, localId: ctx.localId });
      if (!cliente) return rechazo(400, "Ese cliente no es de los que ve el POS de esta ubicación.");
    }

    // Cada producto, como lo ve el POS de esta ubicación.
    const p = await productosDelPos(req, { localId: ctx.localId, clienteId, productoLocalIds: renglones.map((r) => r.productoLocalId) });
    if (p.respuesta) return p.respuesta;
    for (const r of renglones) {
      const producto = p.productos.get(r.productoLocalId);
      if (!producto) return rechazo(400, `El producto ${r.productoLocalId} no está en el POS de ${ctx.local.nombre}.`);
      if (esServicioDeImporte(producto)) {
        return rechazo(400, `«${producto.nombre}» se cobra tecleando el importe en la caja: no entra en una venta en espera.`);
      }
      const cantidad = cantidadQueElPosCarga(producto, r.cantidad);
      if (!cantidad.ok) return rechazo(400, `«${producto.nombre}»: ${cantidad.motivo}`);
    }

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
