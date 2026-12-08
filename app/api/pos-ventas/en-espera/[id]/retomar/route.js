// app/api/pos-ventas/en-espera/[id]/retomar/route.js
//
// RETOMAR UNA VENTA EN ESPERA EN UNA CAJA.
//
// Devuelve lo que la caja necesita para cargarla en su carrito —cada producto
// como lo devuelve `buscar-producto` HOY (precio, lista del cliente, oferta) y
// el cliente con la forma que guarda el POS— y la borra. Desde ahí es un
// carrito más: se cobra por el camino de siempre (`pos-ventas/crear`), y si el
// cliente representa a un local propio, cobrarla genera la transferencia de
// siempre.
//
// DOS CAJAS NO RETOMAN LA MISMA: el borrado es `deleteMany` y lo que decide es
// cuántas filas borró. La segunda borra cero y recibe "Ya la retomó otra caja."
// Y el borrado lleva la versión leída: si el chat la editó entre la lectura y
// el borrado (`PATCH` en `../route.js`), la caja no se lleva la vieja.
// Los precios se leen ANTES de borrar: si eso falla, la venta sigue esperando.

import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { seedAuditoria } from "@/lib/auditoria/contexto";
import { ERROR_EDITADA_AL_RETOMAR, ERROR_YA_RETOMADA } from "@/lib/pos-ventas/ventaEnEspera";
import { clienteDelPos, contextoDelPos, productosDelPos, rechazo, vistasDeLasVentas } from "@/lib/pos-ventas/ventaEnEsperaServidor";
import { mensajeProductoInactivo } from "@/lib/pos-ventas/productoInactivo";

export async function POST(req, { params }) {
  try {
    const { id } = await params;
    const ventaId = Number(id);
    if (!Number.isInteger(ventaId) || ventaId <= 0) return rechazo(400, "Venta en espera inválida.");
    const body = await req.json().catch(() => null);
    const ctx = await contextoDelPos(req, body?.localId);
    if (ctx.respuesta) return ctx.respuesta;

    const venta = await prisma.ventaEnEspera.findFirst({
      where: { id: ventaId, localId: ctx.localId },
      include: { renglones: { orderBy: { orden: "asc" } } },
    });
    if (!venta) return rechazo(409, ERROR_YA_RETOMADA);

    const p = await productosDelPos(req, {
      localId: ctx.localId,
      clienteId: venta.clienteId,
      productoLocalIds: venta.renglones.map((r) => r.productoLocalId),
    });
    if (p.respuesta) return p.respuesta;
    // Un producto que se apagó después de armarla no se carga a la caja: se
    // rechaza nombrándolo, y la venta sigue en espera para sacarlo o
    // descartarla. Cargarla sin él sería venderle al cliente otra cosa.
    const inactivos = venta.renglones.map((r) => p.productos.get(r.productoLocalId)).filter((pr) => pr?.inactivo);
    if (inactivos.length) {
      const nombres = inactivos.map((pr) => mensajeProductoInactivo({ productoBaseId: pr.productoBaseId, nombre: pr.nombre })).join(" ");
      return rechazo(409, `${nombres} Sacalo de la venta en espera o descartala.`);
    }
    const cliente = await clienteDelPos({ clienteId: venta.clienteId, grupoId: ctx.grupoId, localId: ctx.localId });
    const v = await vistasDeLasVentas(req, [venta], { localId: ctx.localId, local: ctx.local.nombre });
    if (v.respuesta) return v.respuesta;

    // La Bitácora: es un borrado, pero no un descarte.
    seedAuditoria({ accionVentaEnEspera: "venta_en_espera.retomar" });
    // Con la versión que se leyó: si el chat la editó mientras tanto, lo que
    // esta caja tiene en la mano ya no es la venta, y no se la lleva.
    const { count } = await prisma.ventaEnEspera.deleteMany({ where: { id: ventaId, localId: ctx.localId, version: venta.version } });
    if (count === 0) {
      const editada = await prisma.ventaEnEspera.findFirst({ where: { id: ventaId, localId: ctx.localId }, select: { id: true } });
      return rechazo(409, editada ? ERROR_EDITADA_AL_RETOMAR : ERROR_YA_RETOMADA);
    }

    return NextResponse.json({
      ok: true,
      venta: v.vistas[0],
      cliente,
      renglones: venta.renglones
        .filter((r) => p.productos.has(r.productoLocalId))
        .map((r) => ({ producto: p.productos.get(r.productoLocalId), cantidad: Number(r.cantidad) })),
    });
  } catch (err) {
    console.error("[pos-ventas/en-espera retomar]", err);
    return rechazo(500, "No se pudo retomar la venta en espera.");
  }
}
