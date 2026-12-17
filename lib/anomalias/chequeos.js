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
import { diasDelPeriodo, hoyParaAnomalias, periodoDeAnomalias } from "./contexto.js";

// `consultar.js` se importa adentro de `correr`, no arriba: él importa
// `chequeosDeSalud.js`, que importa a éste, y con el import arriba el ciclo
// hacía que `chequeosDeSalud` armara sus chequeos antes de que este módulo
// terminara de evaluarse (TOPE_CHEQUEO_ANOMALIAS_MS sin inicializar).
const calculoDeAnomalias = async (...args) => (await import("./consultar.js")).calculoDeAnomalias(...args);

/**
 * El período que miran los chequeos de anomalías, como lo dice la respuesta:
 * el mismo que consultar_anomalias_operativas usa por defecto.
 */
export const periodoInformado = ({ desde, hasta, hoy }) => ({
  desde,
  hasta,
  hoy,
  dias: diasDelPeriodo(desde, hasta),
  nota: `Los chequeos de anomalías miran los últimos ${UMBRALES.diasPorDefecto} días hasta hoy, el mismo período que consultar_anomalias_operativas usa por defecto.`,
});

/** El período de los chequeos de anomalías de hoy, para ponerlo en la respuesta de ejecutar_chequeos_salud. */
export async function periodoDeLosChequeosDeAnomalias(db) {
  const hoy = await hoyParaAnomalias(db);
  return periodoInformado({ ...periodoDeAnomalias({ hoy, umbrales: UMBRALES }), hoy });
}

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
    // Los de la tanda 2 que no son de un producto (una transferencia, un pago,
    // una caja) no admiten el filtro de producto ni cuentan productos.
    filtros: d.conProductos === false ? [FILTRO.UBICACION, FILTRO.DESDE, FILTRO.HASTA] : [FILTRO.PRODUCTO, FILTRO.UBICACION, FILTRO.DESDE, FILTRO.HASTA],
    conProductos: d.conProductos !== false,
    campoFecha: "fecha",
    topeMs: TOPE_CHEQUEO_ANOMALIAS_MS,
    // Todos los detectores se corren UNA vez, juntos, y cada chequeo toma lo
    // suyo: cada chequeo armaba su propio contexto y recalculaba el motor del
    // Valor del Stock de cada ubicación (de 1,4 s a 50 s). La cuenta es la de
    // consultar_anomalias_operativas, con la misma clave para los mismos
    // parámetros: lo calculado por una lo reusa la otra durante 5 minutos.
    correr: async (tx, { localIds }) => {
      const hoy = await hoyParaAnomalias(tx);
      const { desde, hasta } = periodoDeAnomalias({ hoy, umbrales: UMBRALES });
      const { calculo } = await calculoDeAnomalias(tx, { ubicaciones: await ubicacionesPorId(tx, localIds), desde, hasta, hoy, umbrales: UMBRALES });
      const fallo = calculo.detectores.find((x) => x.tipo === d.tipo)?.fallo;
      if (fallo) throw new Error(fallo);
      const todas = calculo.anomalias.filter((a) => a.tipo === d.tipo);
      return {
        registros: todas.filter((a) => a.estado === ESTADO_ANOMALIA.PENDIENTE).map(sinInternos),
        resueltas: todas.filter((a) => a.estado === ESTADO_ANOMALIA.RESUELTA).length,
        periodo: periodoInformado({ desde, hasta, hoy }),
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
