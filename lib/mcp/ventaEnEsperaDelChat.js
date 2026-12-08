// lib/mcp/ventaEnEsperaDelChat.js
//
// LA VENTA EN ESPERA COMO LA VE EL CHAT.
//
// Las herramientas `listar_ventas_en_espera`, `consultar_venta_en_espera` y
// `editar_venta_en_espera` leen lo mismo que la hoja "En espera" del POS
// (`GET /api/pos-ventas/en-espera`, con los precios que el POS les pone ahora)
// y lo traducen acá. Puro: no consulta nada.

import { ERROR_YA_NO_ESTA_EN_ESPERA } from "@/lib/pos-ventas/ventaEnEspera";
import { horaAR } from "@/lib/fechas/formatearFechaHora";

const SIN_CLIENTE = "sin cliente";

/** Una venta en la lista: lo que muestra la tarjeta de la hoja del POS. */
export function ventaDeLaLista(v) {
  return {
    numero: v.id,
    cliente: v.cliente ? { clienteId: v.cliente.id, nombre: v.cliente.nombre } : SIN_CLIENTE,
    origen: v.etiqueta,
    autor: v.autor ?? null,
    hora: horaAR(v.creadoEn),
    creadoEn: v.creadoEn,
    productos: v.productos,
    total: v.total,
    version: v.version,
  };
}

/** Una venta con su detalle: lo que muestra la hoja del POS al tocarla. */
export function ventaEnDetalle(v) {
  return {
    ...ventaDeLaLista(v),
    ubicacion: v.local,
    renglones: v.renglones.map((r) => ({
      productoId: r.productoId ?? null,
      producto: r.producto ?? "Producto que ya no está en esta ubicación",
      cantidad: r.cantidad,
      comoSeTomo: r.comoSeTomo,
      precio: r.precio,
      subtotal: r.subtotal,
      ...(r.falta ? { falta: true } : {}),
      ...(r.inactivo ? { inactivo: true, aviso: r.aviso } : {}),
    })),
  };
}

/**
 * La venta pedida entre las de la ubicación. Sin número, o con uno que no está
 * en espera ahí, vuelve con las que sí están como candidatas.
 *
 * @returns {{ venta: object } | { status: number, datos: object }}
 */
export function ventaPedida(items = [], numero, { local = "esta ubicación" } = {}) {
  const candidatas = items.map(ventaDeLaLista);
  if (!numero) {
    return {
      status: 200,
      datos: {
        ok: true,
        venta: null,
        ventaPendiente: {
          motivo: items.length ? `Falta el número de la venta en espera. En ${local} hay ${items.length}: preguntale al usuario cuál.` : `${local} no tiene ventas en espera.`,
          candidatas,
        },
      },
    };
  }
  const v = items.find((x) => x.id === Number(numero));
  if (v) return { venta: v };
  // Un 404 y no un 409: el texto del error lleva el nombre de la ubicación, y
  // un 409 que nombra un local el MCP lo lee como "falta elegir el local"
  // (`mensajeDeError`). Las que sí están van en el mismo texto, que es lo único
  // que ve el chat de un error.
  const enEspera = candidatas.length
    ? ` Las que siguen en espera ahí: ${candidatas.map((c) => `#${c.numero} (${c.cliente === SIN_CLIENTE ? SIN_CLIENTE : c.cliente.nombre}, ${c.productos} producto(s))`).join(", ")}.`
    : " Ahí no queda ninguna en espera.";
  return { status: 404, datos: { ok: false, error: `#${numero} en ${local}: ${ERROR_YA_NO_ESTA_EN_ESPERA}${enEspera}`, candidatas } };
}
