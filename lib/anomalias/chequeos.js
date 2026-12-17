// lib/anomalias/chequeos.js
//
// LOS DETECTORES DE ANOMALÍAS COMO CHEQUEOS DE ejecutar_chequeos_salud
// (2026-12-17).
//
// Un chequeo por detector, con el nombre de su tipo, corrido por el MISMO motor
// (`ejecutarChequeos`): su transacción de solo lectura, su tope, sus filtros.
// Cuenta las anomalías PENDIENTES de los últimos `diasPorDefecto` días con los
// umbrales por defecto; las resueltas van aparte, en `resueltas`. El detalle
// con otros umbrales, otro período o las resueltas es consultar_anomalias_operativas.
//
// No importa `chequeosDeSalud.js` (él importa a éste): los nombres de los
// filtros llegan por parámetro.

import { DETECTORES } from "./detectores.js";
import { UMBRALES } from "./umbrales.js";
import { ESTADO_ANOMALIA, GRAVEDADES, sinInternos } from "./anomalia.js";
import { contextoDeAnomalias, hoyParaAnomalias, periodoDeAnomalias } from "./contexto.js";

/** Las anomalías se miran por toda la empresa: más que el tope de un chequeo común. */
export const TOPE_CHEQUEO_ANOMALIAS_MS = 60_000;

/** Las ubicaciones, como las piden los detectores. */
export async function ubicacionesPorId(db, ids) {
  const locales = await db.local.findMany({ where: { id: { in: ids } }, select: { id: true, nombre: true, es_deposito: true }, orderBy: { id: "asc" } });
  return locales.map((l) => ({ id: l.id, nombre: l.nombre, esDeposito: l.es_deposito === true }));
}

/**
 * @param {{ PRODUCTO:string, UBICACION:string, DESDE:string, HASTA:string }} FILTRO
 * @returns {Array} chequeos con la forma de `CHEQUEOS`
 */
export function chequeosDeAnomalias(FILTRO) {
  return DETECTORES.filter((d) => !d.chequeo).map((d) => ({
    nombre: d.tipo,
    descripcion: `Anomalía de ${d.familia}: ${d.descripcion} Cuenta las pendientes de los últimos ${UMBRALES.diasPorDefecto} días con los umbrales por defecto; el detalle completo es consultar_anomalias_operativas.`,
    resuelve: d.resuelve,
    filtros: [FILTRO.PRODUCTO, FILTRO.UBICACION, FILTRO.DESDE, FILTRO.HASTA],
    conProductos: true,
    campoFecha: "fecha",
    topeMs: TOPE_CHEQUEO_ANOMALIAS_MS,
    correr: async (tx, { localIds }) => {
      const hoy = await hoyParaAnomalias(tx);
      const { desde, hasta } = periodoDeAnomalias({ hoy, umbrales: UMBRALES });
      const ctx = contextoDeAnomalias(tx, { ubicaciones: await ubicacionesPorId(tx, localIds), desde, hasta, hoy, umbrales: UMBRALES });
      const todas = await d.detectar(ctx);
      return {
        registros: todas.filter((a) => a.estado === ESTADO_ANOMALIA.PENDIENTE).map(sinInternos),
        resueltas: todas.filter((a) => a.estado === ESTADO_ANOMALIA.RESUELTA).length,
        periodo: { desde, hasta },
      };
    },
    // `resueltas` es de todo el período, sin los filtros del detalle.
    resumir: (registros, { resueltas = 0, periodo = null } = {}) => ({
      periodo,
      porGravedad: Object.fromEntries(GRAVEDADES.map((g) => [g, registros.filter((r) => r.gravedad === g).length])),
      comprobadas: registros.filter((r) => r.comprobada).length,
      resueltas,
    }),
  }));
}
