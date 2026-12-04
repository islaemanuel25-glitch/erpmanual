// lib/mcp/pedidoDelDeposito.js
//
// EL PEDIDO DE UN LOCAL AL DEPÓSITO, COMO LO VE EL CHAT.
//
// Lo arman las dos herramientas del circuito —`consultar_pedidos_deposito`
// (lectura, `herramientas.js`) y `preparar_pedido_deposito` (escritura,
// `herramientasEscritura.js`)— con ESTA función, así lo que el chat lee antes
// de preparar y lo que recibe después de preparar tienen la misma forma.
//
// No decide nada: lee lo que manda `/api/pos-transferencias/detalle` —la ruta
// de la pantalla de preparar— y lo dice con las piezas de esa pantalla:
// qué está decidido (`estaRevisada`), en qué estado (`estadoDePreparacion`,
// `tieneReemplazo`), cómo se dice lo pedido y lo que va (`rotuloDeLoPedido`,
// `rotuloDeLoQueVa`), el texto del estado (`estadoEnTexto`) y el avance
// (`avanceDeLasLineas`, la misma regla de "Enviar al local").
//
// El `productoId` de cada renglón es el `baseId` de la línea: el que
// `preparar_pedido_deposito` acepta como `productoId` del renglón.
//
// Puro.

import { estaRevisada } from "@/lib/pedidos/revisionDeLinea";
import {
  ESTADO_PREPARACION,
  avanceDePreparacion,
  avanceDeLasLineas,
  esAgregada,
  estadoDePreparacion,
  rotuloDeLoPedido,
  rotuloDeLoQueVa,
  sePesa,
  tieneReemplazo,
} from "@/lib/pedidos/preparacionDelPedido";
import { estadoEnTexto } from "@/lib/pedidos/preparacionEscritorio";

/** El estado de un renglón, en una palabra para el chat. */
export const ESTADO_RENGLON = Object.freeze({
  PENDIENTE: "pendiente",
  PREPARADO: "preparado",
  CORREGIDO: "corregido",
  NO_HAY: "no_hay",
  REEMPLAZADO: "reemplazado",
  AGREGADO: "agregado",
});

/** En qué estado está un renglón. Las preguntas son las de la pantalla, en su orden. */
export function estadoDelRenglon(l) {
  if (!estaRevisada(l)) return ESTADO_RENGLON.PENDIENTE;
  if (tieneReemplazo(l)) return ESTADO_RENGLON.REEMPLAZADO;
  if (Number(l.preparado || 0) === 0) return ESTADO_RENGLON.NO_HAY;
  if (esAgregada(l)) return ESTADO_RENGLON.AGREGADO;
  return estadoDePreparacion(l) === ESTADO_PREPARACION.COMPLETO ? ESTADO_RENGLON.PREPARADO : ESTADO_RENGLON.CORREGIDO;
}

/** Un renglón del pedido, con la línea como la manda `/api/pos-transferencias/detalle`. */
export function renglonDelDetalle(l) {
  const estado = estadoDelRenglon(l);
  const decidido = estado !== ESTADO_RENGLON.PENDIENTE;
  return {
    productoId: l.baseId,
    producto: l.productoNombre,
    codigoBarra: l.codigoBarra || null,
    pidio: esAgregada(l) ? null : rotuloDeLoPedido(l),
    seCargaPorPeso: sePesa(l),
    stockEnElDeposito: Number(l.stockActual ?? 0),
    estado,
    quedo: estadoEnTexto(l) ?? "Pendiente",
    ...(decidido ? { va: rotuloDeLoQueVa(l) } : {}),
    ...(estado === ESTADO_RENGLON.REEMPLAZADO ? { vaEnLugar: { productoId: l.reemplazo.baseId, producto: l.reemplazo.productoNombre } } : {}),
    // Qué depósito lo resolvió (frío o mercadería): "Lo preparó …" de la pantalla.
    ...(decidido && l.resueltoPorNombre ? { resueltoPor: l.resueltoPorNombre } : {}),
  };
}

/** En qué etapa está un pedido pendiente, como la entrada del depósito ("Nuevo" / "Preparando · N de M"). */
export const ETAPA = Object.freeze({ NUEVO: "nuevo", EN_PREPARACION: "en preparación", LISTO: "listo para enviar" });

export function etapaDelAvance(avance) {
  if (avance.listoParaEnviar) return ETAPA.LISTO;
  return avance.preparados === 0 ? ETAPA.NUEVO : ETAPA.EN_PREPARACION;
}

/** El enlace al pedido:la pantalla de preparar para el depósito, el historial para el local. */
export function enlaceDelPedido(origen, posId, { esLocal = false } = {}) {
  return esLocal ? `${origen}/modulos/pedidos/historial/${posId}` : `${origen}/modulos/pos-transferencias/nueva?posId=${posId}`;
}

/**
 * EL DETALLE DE UN PEDIDO, con `item` de `/api/pos-transferencias/detalle`.
 * Lo devuelven `consultar_pedidos_deposito` con un número de pedido y
 * `preparar_pedido_deposito` al terminar.
 */
export function detalleDelPedido(item, { origen, esLocal = false } = {}) {
  const enc = item.encabezado;
  const lineas = item.detalles ?? [];
  const renglones = lineas.map(renglonDelDetalle);
  const cuantos = (e) => renglones.filter((r) => r.estado === e).length;
  const avance = avanceDeLasLineas(lineas);
  return {
    pedido: enc.id,
    local: enc.destino?.nombre ?? null,
    localId: enc.destinoId,
    deposito: enc.origen?.nombre ?? null,
    depositoId: enc.origenId,
    estado: enc.estado,
    creado: enc.createdAt ?? null,
    renglones,
    totales: {
      renglones: avance.total,
      preparados: avance.preparados,
      completos: cuantos(ESTADO_RENGLON.PREPARADO),
      corregidos: cuantos(ESTADO_RENGLON.CORREGIDO),
      faltantes: cuantos(ESTADO_RENGLON.NO_HAY),
      reemplazos: cuantos(ESTADO_RENGLON.REEMPLAZADO),
      agregados: cuantos(ESTADO_RENGLON.AGREGADO),
      pendientes: avance.sinDefinir,
    },
    porcentajePreparado: avance.porcentaje,
    listoParaEnviar: enc.estado === "Solicitado" && avance.listoParaEnviar,
    link: enlaceDelPedido(origen, enc.id, { esLocal }),
  };
}

/**
 * Un pedido de la lista del depósito (`/api/pos-transferencias/solicitados`):
 * `revisados` se cuenta con el mismo criterio que `estaRevisada`, así que el
 * avance sale de la misma regla que el detalle.
 */
export function pedidoDeLaListaDelDeposito(s, { origen }) {
  const avance = avanceDePreparacion({ total: s.itemCount, sinDefinir: s.itemCount - s.revisados });
  return {
    pedido: s.id,
    local: s.destinoNombre,
    localId: s.destinoId,
    deposito: s.origenNombre,
    estado: "Solicitado",
    preparacion: etapaDelAvance(avance),
    fecha: s.solicitadoAt,
    renglones: avance.total,
    preparados: avance.preparados,
    porcentajePreparado: avance.porcentaje,
    listoParaEnviar: avance.listoParaEnviar,
    link: enlaceDelPedido(origen, s.id),
  };
}

/**
 * Un pedido del historial del local (`/api/pedidos/historial`). El avance solo
 * existe mientras el depósito lo prepara: viene del detalle de ese pedido
 * (`avanceDeLasLineas`), o `null` si no está Solicitado o no se pudo leer.
 */
export function pedidoDeLaListaDelLocal(h, avance, { origen }) {
  return {
    pedido: h.posId,
    estado: h.estado,
    fecha: h.solicitadoAt ?? h.createdAt,
    renglones: h.itemCount,
    ...(avance
      ? {
          preparacion: etapaDelAvance(avance),
          preparados: avance.preparados,
          porcentajePreparado: avance.porcentaje,
          listoParaEnviar: avance.listoParaEnviar,
        }
      : {}),
    ...(h.transferenciaId ? { transferencia: { id: h.transferenciaId, estado: h.transferenciaEstado } } : {}),
    link: enlaceDelPedido(origen, h.posId, { esLocal: true }),
  };
}
