// lib/pos-ventas/ventaEnEsperaServidor.js
//
// LA VENTA EN ESPERA DEL POS, DEL LADO DEL SERVIDOR.
//
// Lo que comparten las rutas de `/api/pos-ventas/en-espera`: quién puede tocar
// las ventas en espera de una ubicación (la regla de `buscar-producto`), el
// precio de cada producto (lo pone `buscar-producto` mismo, llamado adentro del
// servidor con la sesión de quien pregunta), el cliente con la forma del POS y
// la huella del reintento.

import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { getGrupoIdDeLocal } from "@/lib/grupos";
import { GET as buscarProducto } from "@/app/api/pos-ventas/buscar-producto/route";
import { VENTANA_DE_REINTENTO_MIN } from "@/lib/pedidos/listaDelChat";
import { INCLUDE_CLIENTE_DEL_POS, alcanceDeClientesDelPos } from "@/lib/clientes/clienteDelPos";
import { cantidadQueElPosCarga, esServicioDeImporte, juntarRenglones, vistaDeLaVentaEnEspera } from "@/lib/pos-ventas/ventaEnEspera";
import { mensajeProductoInactivo } from "@/lib/pos-ventas/productoInactivo";

export { VENTANA_DE_REINTENTO_MIN };

/** Una respuesta de error de estas rutas. */
export const rechazo = (status, error) => NextResponse.json({ ok: false, error }, { status });

/**
 * QUIÉN TOCA LAS VENTAS EN ESPERA DE UNA UBICACIÓN: el que usa su POS. Es la
 * regla de `buscar-producto` —permiso `pos.usar`, y fuera del administrador,
 * solo el local propio—, porque una venta en espera es un carrito de esa caja.
 *
 * @returns {Promise<{ session, localId, grupoId, local } | { respuesta: NextResponse }>}
 */
export async function contextoDelPos(req, localIdPedido) {
  const session = getUsuarioSession(req);
  if (!session) return { respuesta: rechazo(401, "No autenticado") };
  const perm = checkPerm(session, "pos.usar");
  if (!perm.ok) return { respuesta: rechazo(perm.status, perm.error) };
  const localId = Number(localIdPedido || session.localId || 0);
  if (!Number.isInteger(localId) || localId <= 0) return { respuesta: rechazo(400, "Falta la ubicación (localId).") };
  if (!session.esAdmin && localId !== Number(session.localId)) {
    return { respuesta: rechazo(403, "No autorizado para este local") };
  }
  const local = await prisma.local.findUnique({ where: { id: localId }, select: { id: true, nombre: true, activo: true } });
  if (!local) return { respuesta: rechazo(404, "No existe esa ubicación.") };
  const grupoId = await getGrupoIdDeLocal(localId);
  return { session, localId, grupoId, local };
}

/**
 * La huella de una venta en espera: la ubicación, el cliente y lo que lleva,
 * sin importar el orden. La misma lista para la misma ubicación y cliente,
 * dentro de `VENTANA_DE_REINTENTO_MIN`, no crea otra.
 */
export function huellaDeLaVentaEnEspera({ localId, clienteId = null, renglones = [] }) {
  const lista = juntarRenglones(renglones)
    .map((r) => `${r.productoLocalId}:${Number(r.cantidad).toFixed(3)}`)
    .sort()
    .join(",");
  return createHash("sha256")
    .update(`${Number(localId)}|${clienteId ? Number(clienteId) : "-"}|${lista}`)
    .digest("hex");
}

/**
 * LOS PRODUCTOS CON EL PRECIO QUE LES PONE EL POS AHORA, a este cliente en esta
 * ubicación: `buscar-producto` con `ids`, corrido adentro del servidor con la
 * sesión del pedido. Ni una cuenta de precio se hace acá.
 *
 * @returns {Promise<{ productos: Map<number, object> } | { respuesta: NextResponse }>}
 */
export async function productosDelPos(req, { localId, clienteId = null, productoLocalIds = [] }) {
  if (productoLocalIds.length === 0) return { productos: new Map() };
  const url = new URL("/api/pos-ventas/buscar-producto", req.url);
  url.searchParams.set("localId", String(localId));
  url.searchParams.set("ids", [...new Set(productoLocalIds.map(Number))].join(","));
  if (clienteId) url.searchParams.set("clienteId", String(clienteId));
  const res = await buscarProducto(new NextRequest(url, { headers: { cookie: req.headers.get("cookie") ?? "" } }));
  const datos = await res.json().catch(() => null);
  if (res.status !== 200 || !datos?.ok) {
    return { respuesta: rechazo(res.status === 200 ? 500 : res.status, datos?.error || "No se pudieron leer los precios del POS.") };
  }
  return { productos: new Map((datos.items ?? []).map((it) => [Number(it.productoLocalId), it])) };
}

/** Hasta cuántos productos lleva una venta en espera. */
export const MAX_RENGLONES = 100;

/**
 * LO QUE UNA VENTA EN ESPERA PUEDE GUARDAR, con el cliente y los renglones que
 * pidió el chat: el cliente tiene que ser de los que ve el POS de la
 * ubicación, y cada producto tiene que estar en ese POS, no ser un servicio de
 * importe y venir en una cantidad que la caja carga. Es la misma regla para
 * crearla y para editarla: el POS la retoma igual venga de donde venga.
 *
 * @returns {Promise<{ renglones: { productoLocalId, cantidad }[], productos: Map } | { respuesta: NextResponse }>}
 */
export async function loQueLaVentaPuedeGuardar(req, ctx, { clienteId = null, pedidos = [] }) {
  if (pedidos.length === 0) return { respuesta: rechazo(400, "La venta en espera necesita al menos un producto.") };
  if (pedidos.length > MAX_RENGLONES) return { respuesta: rechazo(400, `Hasta ${MAX_RENGLONES} productos por venta en espera.`) };
  const renglones = juntarRenglones(pedidos.map((r) => ({ productoLocalId: Number(r?.productoLocalId), cantidad: Number(r?.cantidad) })));
  if (renglones.some((r) => !Number.isInteger(r.productoLocalId) || r.productoLocalId <= 0)) {
    return { respuesta: rechazo(400, "Cada renglón necesita su producto (productoLocalId).") };
  }
  if (clienteId) {
    const cliente = await clienteDelPos({ clienteId, grupoId: ctx.grupoId, localId: ctx.localId });
    if (!cliente) return { respuesta: rechazo(400, "Ese cliente no es de los que ve el POS de esta ubicación.") };
  }
  // Cada producto, como lo ve el POS de esta ubicación.
  const p = await productosDelPos(req, { localId: ctx.localId, clienteId, productoLocalIds: renglones.map((r) => r.productoLocalId) });
  if (p.respuesta) return p;
  for (const r of renglones) {
    const producto = p.productos.get(r.productoLocalId);
    if (!producto) return { respuesta: rechazo(400, `El producto ${r.productoLocalId} no está en el POS de ${ctx.local.nombre}.`) };
    if (producto.inactivo) return { respuesta: rechazo(400, mensajeProductoInactivo({ productoBaseId: producto.productoBaseId, nombre: producto.nombre })) };
    if (esServicioDeImporte(producto)) {
      return { respuesta: rechazo(400, `«${producto.nombre}» se cobra tecleando el importe en la caja: no entra en una venta en espera.`) };
    }
    const cantidad = cantidadQueElPosCarga(producto, r.cantidad);
    if (!cantidad.ok) return { respuesta: rechazo(400, `«${producto.nombre}»: ${cantidad.motivo}`) };
  }
  return { renglones, productos: p.productos };
}

/** El cliente con la forma que guarda el carrito del POS, si es de los que ve esta ubicación. */
export function clienteDelPos({ clienteId, grupoId, localId }) {
  if (!clienteId) return Promise.resolve(null);
  return prisma.cliente.findFirst({
    where: { id: Number(clienteId), ...alcanceDeClientesDelPos({ grupoId, localId }) },
    include: INCLUDE_CLIENTE_DEL_POS,
  });
}

/** Las ventas en espera de una ubicación, de la más nueva a la más vieja, con sus renglones. */
export function ventasEnEsperaDelLocal(localId) {
  return prisma.ventaEnEspera.findMany({
    where: { localId },
    orderBy: [{ creadoEn: "desc" }, { id: "desc" }],
    include: { renglones: { orderBy: { orden: "asc" } } },
  });
}

/**
 * Cada venta como la ven la hoja del POS y el chat, con los precios de ahora.
 * Los precios dependen del cliente (su lista), así que se piden por cliente.
 *
 * @returns {Promise<{ vistas: object[] } | { respuesta: NextResponse }>}
 */
export async function vistasDeLasVentas(req, ventas, { localId, local }) {
  const porCliente = new Map();
  for (const v of ventas) {
    const k = v.clienteId ?? 0;
    if (!porCliente.has(k)) porCliente.set(k, new Set());
    for (const r of v.renglones) porCliente.get(k).add(r.productoLocalId);
  }
  const precios = new Map();
  for (const [clienteId, ids] of porCliente) {
    const r = await productosDelPos(req, { localId, clienteId: clienteId || null, productoLocalIds: [...ids] });
    if (r.respuesta) return r;
    precios.set(clienteId, r.productos);
  }
  const clienteIds = [...new Set(ventas.map((v) => v.clienteId).filter(Boolean))];
  const autorIds = [...new Set(ventas.map((v) => v.autorId))];
  const [clientes, autores] = await Promise.all([
    clienteIds.length ? prisma.cliente.findMany({ where: { id: { in: clienteIds } }, select: { id: true, nombre: true } }) : [],
    autorIds.length ? prisma.usuario.findMany({ where: { id: { in: autorIds } }, select: { id: true, nombre: true } }) : [],
  ]);
  const cliente = new Map(clientes.map((c) => [c.id, c]));
  const autor = new Map(autores.map((u) => [u.id, u.nombre]));
  return {
    vistas: ventas.map((v) =>
      vistaDeLaVentaEnEspera(v, precios.get(v.clienteId ?? 0), {
        local,
        cliente: v.clienteId ? cliente.get(v.clienteId) ?? { id: v.clienteId, nombre: `Cliente #${v.clienteId}` } : null,
        autor: autor.get(v.autorId) ?? null,
      })
    ),
  };
}
