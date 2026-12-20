// lib/anomalias/contexto.js
//
// LO QUE COMPARTEN LOS DETECTORES DE UNA LLAMADA (2026-12-17).
//
// Varios detectores miran lo mismo —el Valor del Stock de cada ubicación, sus
// movimientos valorizados—: se pide una vez por llamada y se guarda acá. No se
// calcula nada nuevo: todo sale de los servicios de siempre.
//
//   · `motor(u)`: `valorDelPeriodo`, el motor de Finanzas → Valor del Stock,
//     para el período pedido. Da por producto la cantidad, el costo por unidad
//     física de cada día, las anomalías de conversión y lo que falta.
//   · `motorHoy(u)`: el mismo motor para hoy solo, para decidir si algo sigue.
//   · `movimientos(u)`: los movimientos del libro de stock del período, cada uno
//     con su efecto en pesos sacado de la MISMA valorización
//     (`efectosDeLasPartes`), que es lo que muestra "¿Por qué cambió?".
//   · `costosPorDia(u, productoLocalId)`: la línea de tiempo del costo de la
//     cadena (`costoCongeladoPorDia`) con las versiones que cargó el motor.
//
// Antes del primer día valorizable el motor no da pesos: lo dice `historia`.

import { valorDelPeriodo, sqlMovimientosDeCategoria, sqlOrigenesPresentes, efectosDeLasPartes } from "@/lib/stock/libro/valorDelStockServer";
import { costoCongeladoPorDia } from "@/lib/stock/libro/valorDelStock";
import { hoyDelLibro } from "@/lib/stock/libro/stockDiarioServer";
import { aMilesimas } from "@/lib/stock/libro/stockDiario";
import { sumarDias } from "@/lib/transferencias/periodoDePago";

/** Hoy en Argentina, con el reloj del libro de stock. */
export const hoyParaAnomalias = (db) => hoyDelLibro(db);

/** El período por defecto: los últimos `diasPorDefecto` días hasta hoy. */
export function periodoDeAnomalias({ desde = null, hasta = null, hoy, umbrales }) {
  const h = hasta ?? hoy;
  const d = desde ?? sumarDias(h, -(umbrales.diasPorDefecto - 1));
  return { desde: d, hasta: h };
}

/** Cuántos días tiene un período, contando los dos extremos. */
export const diasDelPeriodo = (desde, hasta) => Math.round((Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / 86_400_000) + 1;

/**
 * @param {object} db  el cliente o la transacción de solo lectura.
 * @param {{ ubicaciones: Array<{id:number, nombre:string, esDeposito:boolean}>, desde:string, hasta:string, hoy:string, umbrales:object }} args
 */
export function contextoDeAnomalias(db, { ubicaciones, desde, hasta, hoy, umbrales }) {
  const memo = new Map();
  const una = (clave, fn) => {
    if (!memo.has(clave)) memo.set(clave, fn());
    return memo.get(clave);
  };
  // Sin `hoy`: el día de hoy lo decide el motor con el reloj de PostgreSQL
  // (`hoyDelLibro`), el mismo que dio el `hoy` de acá.
  const motor = (u) => una(`periodo|${u.id}`, () => valorDelPeriodo(db, { localId: u.id, desde, hasta, esDeposito: u.esDeposito }));
  const motorHoy = (u) => (hasta === hoy ? motor(u) : una(`hoy|${u.id}`, () => valorDelPeriodo(db, { localId: u.id, desde: hoy, hasta: hoy, esDeposito: u.esDeposito })));

  const movimientos = (u) =>
    una(`movimientos|${u.id}`, async () => {
      const v = await motor(u);
      const a = v.alcance?.desdeValorizado;
      const z = v.alcance?.hastaValorizado;
      if (!a) return [];
      // El origen resuelto (`origenResuelto.js`): un SIN_ORIGEN con su documento
      // anotado se mira como ese documento.
      const origenes = (await db.$queryRaw`${sqlOrigenesPresentes({ localId: u.id, desde: a, hasta: z })}`).map((o) => o.origen);
      if (!origenes.length) return [];
      // TODOS los del período: el reparto de cada parte necesita a todos sus miembros.
      const filas = await db.$queryRaw`${sqlMovimientosDeCategoria({ localId: u.id, desde: a, hasta: z, origenes })}`;
      const efectoDe = efectosDeLasPartes(v, filas);
      return filas.map((f) => {
        const { costo, efecto } = efectoDe(f);
        const anterior = aMilesimas(f.cantidadAnterior) ?? 0;
        const posterior = aMilesimas(f.cantidadPosterior) ?? 0;
        return {
          id: Number(f.id),
          productoLocalId: Number(f.productoLocalId),
          productoBaseId: Number(f.productoBaseId),
          tipo: f.tipo,
          origen: f.origen,
          origenRef: f.origenRef ?? null,
          instante: f.instante,
          dia: f.dia,
          anterior,
          posterior,
          delta: posterior - anterior,
          costo,
          efecto,
        };
      });
    });

  // El costo de cada día de la cadena, en una tabla: `costoCongeladoPorDia` se
  // consulta con días crecientes (avanza un cursor), así que se recorre una sola
  // vez, en orden, por los días valorizados y el siguiente al último —el que
  // ve los cambios del último día—. Map día → lo de `costoDeLasVersiones` más
  // las versiones que lo produjeron.
  const costosPorDia = (u, productoLocalId) =>
    una(`costos|${u.id}|${productoLocalId}`, async () => {
      const v = await motor(u);
      const r = new Map();
      if (!v.versiones || !v.dias?.length) return r;
      const fn = costoCongeladoPorDia({ ubicaciones: v.versiones.ubicaciones.get(productoLocalId) ?? [], basesPorId: v.versiones.bases });
      for (const d of [...v.dias, sumarDias(v.dias[v.dias.length - 1], 1)]) r.set(d, fn(d));
      return r;
    });

  // Las fichas de los productos de la ubicación, como las lee el stock
  // valorizado (`ventaPorUnidadFisica` y `costoUnitarioComponente` las piden así).
  // Las de TODAS las ubicaciones de la llamada en una sola lectura (AUD-53,
  // 2026-12-20): una por ubicación recorría el catálogo entero cada vez.
  const leerFichas = async (localIds) => {
    const filas = await db.productoLocal.findMany({ where: { localId: { in: localIds } }, include: { base: { include: { proveedor: { select: { id: true, nombre: true } } } } } });
    const porUbicacion = new Map(localIds.map((id) => [id, new Map()]));
    for (const pl of filas) porUbicacion.get(pl.localId).set(pl.id, pl);
    return porUbicacion;
  };
  const todasLasFichas = () => una("fichas", () => leerFichas(ubicaciones.map((x) => x.id)));
  // Una ubicación que no es de la llamada se lee sola, como antes.
  const fichas = async (u) => (await todasLasFichas()).get(u.id) ?? una(`fichas|${u.id}`, async () => (await leerFichas([u.id])).get(u.id));

  // Las cadenas del motor de hoy, por producto de la ubicación.
  const cadenasDeHoy = (u) => una(`cadenasHoy|${u.id}`, async () => new Map((await motorHoy(u)).cadenas.map((c) => [c.productoLocalId, c])));

  return { db, ubicaciones, desde, hasta, hoy, umbrales, una, motor, motorHoy, movimientos, costosPorDia, fichas, cadenasDeHoy };
}

/** Lo que dice el motor del alcance de la historia en pesos de una ubicación. */
export function historiaDeUbicacion(v, u) {
  const desde = v.alcance?.desdeValorizado ?? null;
  if (!desde) {
    return {
      ubicacionId: u.id,
      ubicacion: u.nombre,
      sinHistorialSuficiente: true,
      motivo: "El libro de stock o el de costos no cubren este período: no hay valorización en pesos. Los detectores que la necesitan no miraron esta ubicación.",
    };
  }
  const recortado = desde !== v.periodo?.desde;
  return {
    ubicacionId: u.id,
    ubicacion: u.nombre,
    valorizadoDesde: desde,
    valorizadoHasta: v.alcance.hastaValorizado,
    ...(recortado ? { sinHistorialSuficienteAntes: desde, motivo: `La valorización en pesos arranca el ${desde}: lo anterior no se mira (sin historial suficiente).` } : {}),
  };
}
