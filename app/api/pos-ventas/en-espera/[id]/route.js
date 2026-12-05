// app/api/pos-ventas/en-espera/[id]/route.js
//
// UNA VENTA EN ESPERA.
//
// DELETE — descartarla: se borra, y la fila de la Bitácora dice que se
//          descartó (`venta_en_espera.descartar`, lib/auditoria/interceptor.js).
//          Con la versión que la caja vio (`?version=`): si cambió, no se borra.
// PATCH  — editarla. HOY SOLO EL CHAT (la herramienta MCP
//          `editar_venta_en_espera`), como crearla: la caja no tiene botón
//          para editarla, la retoma y la cambia en su carrito. Recibe la lista
//          ENTERA de cómo queda —cliente y renglones— y la versión que leyó el
//          chat. Conserva el número. No mueve stock, caja ni cuenta corriente y
//          no genera transferencia: guarda productos y cantidades, sin precios.
//
// ── EDITAR Y RETOMAR NO SE PISAN ───────────────────────────────────────────
//
// Las dos escriben solo si la versión sigue siendo la que leyeron. Editar sube
// la versión dentro de una transacción (`updateMany` con la versión: la fila
// queda trabada hasta que termina) y reemplaza los renglones; retomar la borra
// con la versión que leyó (`retomar/route.js`). La que llega segunda no
// encuentra la fila como la leyó y recibe el rechazo: "La venta cambió" si la
// editaron, "Ya no está en espera" si la retomaron o la descartaron.

import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getStore, seedAuditoria } from "@/lib/auditoria/contexto";
import { ORIGEN_MCP } from "@/lib/mcp/rutaDelErp";
import {
  ERROR_EDITADA_AL_RETOMAR,
  ERROR_VENTA_CAMBIO,
  ERROR_YA_NO_ESTA_EN_ESPERA,
  comoLaCuentaElPos,
} from "@/lib/pos-ventas/ventaEnEspera";
import {
  contextoDelPos,
  huellaDeLaVentaEnEspera,
  loQueLaVentaPuedeGuardar,
  rechazo,
  vistasDeLasVentas,
} from "@/lib/pos-ventas/ventaEnEsperaServidor";

export async function DELETE(req, { params }) {
  try {
    const { id } = await params;
    const ventaId = Number(id);
    if (!Number.isInteger(ventaId) || ventaId <= 0) return rechazo(400, "Venta en espera inválida.");
    const ctx = await contextoDelPos(req, req.nextUrl.searchParams.get("localId"));
    if (ctx.respuesta) return ctx.respuesta;
    // La versión que la caja tiene en la hoja, como retomar y editar: si el
    // chat la editó entre que la caja la vio y tocó "Descartar", lo que se
    // descartaría no es lo que la caja vio (relevamiento sobre 76987ee).
    const version = Number(req.nextUrl.searchParams.get("version"));
    if (!Number.isInteger(version) || version <= 0) return rechazo(400, "Falta la versión de la venta que se leyó.");
    // `deleteMany` con el local y la versión: una venta de otra ubicación no se
    // toca, y si otra caja la retomó o la descartó recién, no hay nada que
    // borrar. El autor queda en la Bitácora (`venta_en_espera.descartar`).
    const { count } = await prisma.ventaEnEspera.deleteMany({ where: { id: ventaId, localId: ctx.localId, version } });
    if (count === 0) {
      const sigue = await prisma.ventaEnEspera.findFirst({ where: { id: ventaId, localId: ctx.localId }, select: { id: true } });
      if (sigue) return rechazo(409, ERROR_EDITADA_AL_RETOMAR);
      return rechazo(404, "Esa venta en espera ya no está: la retomó otra caja o ya se descartó.");
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[pos-ventas/en-espera DELETE]", err);
    return rechazo(500, "No se pudo descartar la venta en espera.");
  }
}

const SIN_CLIENTE = "Sin cliente";

export async function PATCH(req, { params }) {
  try {
    if (getStore()?.origen !== ORIGEN_MCP) return rechazo(403, "Las ventas en espera se editan desde el chat.");
    const { id } = await params;
    const ventaId = Number(id);
    if (!Number.isInteger(ventaId) || ventaId <= 0) return rechazo(400, "Venta en espera inválida.");
    const body = await req.json().catch(() => null);
    const ctx = await contextoDelPos(req, body?.localId);
    if (ctx.respuesta) return ctx.respuesta;
    const version = Number(body?.version);
    if (!Number.isInteger(version) || version <= 0) return rechazo(400, "Falta la versión de la venta que se leyó.");

    const venta = await prisma.ventaEnEspera.findFirst({
      where: { id: ventaId, localId: ctx.localId },
      include: { renglones: { orderBy: { orden: "asc" } } },
    });
    if (!venta) return rechazo(409, ERROR_YA_NO_ESTA_EN_ESPERA);
    if (venta.version !== version) return rechazo(409, ERROR_VENTA_CAMBIO);

    // Sin `clienteId` en el cuerpo, el cliente no cambia; con null, se quita.
    const clienteId = "clienteId" in (body ?? {}) ? (body.clienteId ? Number(body.clienteId) : null) : venta.clienteId;
    const puede = await loQueLaVentaPuedeGuardar(req, ctx, { clienteId, pedidos: Array.isArray(body?.renglones) ? body.renglones : [] });
    if (puede.respuesta) return puede.respuesta;
    const { renglones, productos } = puede;

    // Lo que cambió, para la Bitácora, en criollo.
    const antes = (await vistasDeLasVentas(req, [venta], { localId: ctx.localId, local: ctx.local.nombre })).vistas?.[0];
    const campos = [];
    if ((venta.clienteId ?? null) !== clienteId) {
      const nuevo = clienteId ? await prisma.cliente.findUnique({ where: { id: clienteId }, select: { nombre: true } }) : null;
      campos.push({ label: "Cliente", antes: antes?.cliente?.nombre ?? SIN_CLIENTE, despues: nuevo?.nombre ?? SIN_CLIENTE });
    }
    const previos = new Map((antes?.renglones ?? []).map((r) => [r.productoLocalId, r]));
    const nuevos = new Map(renglones.map((r) => [r.productoLocalId, r]));
    for (const plId of new Set([...previos.keys(), ...nuevos.keys()])) {
      const p = previos.get(plId);
      const n = nuevos.get(plId);
      const textoAntes = p ? p.comoSeTomo ?? `${p.cantidad}` : null;
      const textoDespues = n ? comoLaCuentaElPos(productos.get(plId), n.cantidad) : null;
      if (textoAntes === textoDespues) continue;
      campos.push({ label: productos.get(plId)?.nombre ?? p?.producto ?? `Producto ${plId}`, antes: textoAntes, despues: textoDespues });
    }
    if (campos.length === 0) {
      return rechazo(400, "La edición no cambia nada: la venta en espera ya está así.");
    }

    seedAuditoria({ accionVentaEnEspera: "venta_en_espera.editar", camposVentaEnEspera: campos });
    const editada = await prisma.$transaction(async (tx) => {
      const { count } = await tx.ventaEnEspera.updateMany({
        where: { id: ventaId, localId: ctx.localId, version },
        data: {
          clienteId,
          huella: huellaDeLaVentaEnEspera({ localId: ctx.localId, clienteId, renglones }),
          version: { increment: 1 },
        },
      });
      if (count === 0) return null;
      await tx.ventaEnEsperaRenglon.deleteMany({ where: { ventaEnEsperaId: ventaId } });
      await tx.ventaEnEsperaRenglon.createMany({
        data: renglones.map((r, orden) => ({ ventaEnEsperaId: ventaId, productoLocalId: r.productoLocalId, cantidad: r.cantidad, orden })),
      });
      return tx.ventaEnEspera.findUnique({ where: { id: ventaId }, include: { renglones: { orderBy: { orden: "asc" } } } });
    });
    if (!editada) {
      const sigue = await prisma.ventaEnEspera.findFirst({ where: { id: ventaId, localId: ctx.localId }, select: { id: true } });
      return rechazo(409, sigue ? ERROR_VENTA_CAMBIO : ERROR_YA_NO_ESTA_EN_ESPERA);
    }

    const v = await vistasDeLasVentas(req, [editada], { localId: ctx.localId, local: ctx.local.nombre });
    if (v.respuesta) return v.respuesta;
    return NextResponse.json({ ok: true, venta: v.vistas[0], cambios: campos });
  } catch (err) {
    console.error("[pos-ventas/en-espera PATCH]", err);
    return rechazo(500, "No se pudo editar la venta en espera.");
  }
}
