// lib/anomalias/anomalia.js
//
// LA FORMA DE UNA ANOMALÍA, IGUAL PARA TODOS LOS DETECTORES (2026-12-17).
//
// Un detector no arma el objeto a mano: llama a `anomalia(...)`, que pone el id
// estable, la gravedad que sale del impacto y los nombres de campo que lee el
// motor de chequeos (`productoId`, `ubicacionId`, `fecha`). Así la tanda 2
// —compras, transferencias, finanzas— suma detectores sin tocar la forma.
//
// ── EL ID ES UNA HUELLA, NO UN CONTADOR ─────────────────────────────────────
//
// tipo + ubicación + producto + origen (el movimiento, la venta, la versión de
// costo o de precio, la receta). Nada de la llamada entra en la huella —ni el
// período, ni los umbrales, ni la hora—, así que la misma anomalía devuelve
// siempre el mismo id, en esta herramienta y en ejecutar_chequeos_salud. No se
// guarda en ningún lado: se recalcula.
//
// ── PENDIENTE O RESUELTA, SIN ESCRIBIR NADA ─────────────────────────────────
//
// Cada detector vuelve a mirar la condición HOY: si sigue, pendiente; si ya no
// se cumple, resuelta. No hay tabla de anomalías ni marca de "vista".

import { createHash } from "node:crypto";

export const GRAVEDAD = Object.freeze({ CRITICA: "crítica", ALTA: "alta", MEDIA: "media", BAJA: "baja" });
export const GRAVEDADES = Object.freeze([GRAVEDAD.CRITICA, GRAVEDAD.ALTA, GRAVEDAD.MEDIA, GRAVEDAD.BAJA]);

export const ESTADO_ANOMALIA = Object.freeze({ PENDIENTE: "pendiente", RESUELTA: "resuelta" });

/** Qué tan segura es: un error comprobado o algo para revisar. */
export const CERTEZA = Object.freeze({ COMPROBADA: "error comprobado", REVISAR: "posible anomalía, revisar" });

/**
 * EVENTO: algo que pasó en un momento (un movimiento, una venta, un cambio de
 * costo); el período lo filtra. ESTADO: cómo están las cosas hoy (stock sobre
 * el máximo, sin costo, una receta); se mira hoy y el período no lo filtra.
 */
export const CLASE = Object.freeze({ EVENTO: "evento", ESTADO: "estado" });

/** Las familias. La tanda 2 agrega COMPRAS, TRANSFERENCIAS y FINANZAS. */
export const FAMILIA = Object.freeze({ STOCK: "stock", COSTOS: "costos" });

export const USUARIO_SIN_DATO_LIBRO = Object.freeze({
  sinDato: true,
  motivo: "El libro de stock no guarda quién hizo cada movimiento: el usuario se ve en la operación de origen (la venta, la recepción, la transferencia, el conteo).",
});

/** El id estable: la huella de tipo + ubicación + producto + origen. */
export function idDeAnomalia({ tipo, ubicacionId, productoId, origen }) {
  const h = createHash("sha256").update(JSON.stringify([tipo, ubicacionId ?? null, productoId ?? null, origen])).digest("hex");
  return `an_${h.slice(0, 20)}`;
}

/** La gravedad por el impacto en pesos (valor absoluto), con un piso opcional. */
export function gravedadPorImpacto(impacto, umbrales, piso = GRAVEDAD.BAJA) {
  const a = Math.abs(Number(impacto) || 0);
  const g = a >= umbrales.impactoCritico ? GRAVEDAD.CRITICA : a >= umbrales.impactoAlto ? GRAVEDAD.ALTA : a >= umbrales.impactoMedio ? GRAVEDAD.MEDIA : GRAVEDAD.BAJA;
  return GRAVEDADES.indexOf(g) <= GRAVEDADES.indexOf(piso) ? g : piso;
}

export const redondearPesos = (n) => (n === null || n === undefined || !Number.isFinite(Number(n)) ? null : Math.round(Number(n) * 100) / 100);

/**
 * UNA ANOMALÍA. `origen.clave` es lo que entra en la huella: tiene que nombrar
 * el registro de origen sin nada de la llamada (por ejemplo `mov:123`,
 * `venta-detalle:45`, `costo-base:9876`, `receta:3257`).
 *
 * @param {object} a
 * @param {object} umbrales  los de la llamada: deciden la gravedad si no viene.
 */
export function anomalia(a, umbrales) {
  const comprobada = a.comprobada === true;
  const impacto = redondearPesos(a.impacto);
  const gravedad = a.gravedad ?? gravedadPorImpacto(impacto, umbrales, a.gravedadMinima ?? GRAVEDAD.BAJA);
  return {
    id: idDeAnomalia({ tipo: a.tipo, ubicacionId: a.ubicacion?.id ?? null, productoId: a.producto?.id ?? null, origen: a.origen.clave }),
    tipo: a.tipo,
    familia: a.familia,
    clase: a.clase,
    gravedad,
    comprobada,
    certeza: comprobada ? CERTEZA.COMPROBADA : CERTEZA.REVISAR,
    estado: a.estado,
    // Los tres que lee el motor de chequeos para filtrar.
    ubicacionId: a.ubicacion?.id ?? null,
    productoId: a.producto?.id ?? null,
    fecha: a.fecha ?? null,
    ubicacion: a.ubicacion ?? null,
    producto: a.producto ?? null,
    usuario: a.usuario ?? { sinDato: true, motivo: "El registro de origen no guarda quién lo hizo." },
    valorEsperado: a.esperado ?? null,
    valorRegistrado: a.registrado ?? null,
    impactoEconomico: impacto === null ? { sinDato: true, motivo: a.impactoSinDato ?? "No hay costo para estimarlo." } : impacto,
    ...(a.notaImpacto ? { notaImpacto: a.notaImpacto } : {}),
    evidencia: a.evidencia ?? {},
    origen: a.origen,
    explicacion: a.explicacion,
    correccionSugerida: a.correccion,
    // Para ordenar: el impacto absoluto. Se saca antes de responder.
    _orden: Math.abs(impacto ?? 0),
  };
}

/** Sin los campos internos: lo que se responde. */
export const sinInternos = ({ _orden, ...a }) => a;
