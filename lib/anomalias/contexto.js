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
//   · `movimientosDeAfuera(u, lado, productos)`: los de unos productos de antes
//     del período (desde el primer día valorizable) o de después (hasta hoy),
//     igual de valorizados.
//   · `valorDelMovimiento(u, m)`: el costo y el efecto de un movimiento de
//     cualquier día, esté o no en el período. Los días de afuera los valoriza
//     el mismo motor, que corre una vez por ubicación y solo si alguien los pide.
//   · `costosPorDia(u, productoLocalId)`: la línea de tiempo del costo de la
//     cadena (`costoCongeladoPorDia`) con las versiones que cargó el motor.
//
// Antes del primer día valorizable el motor no da pesos: lo dice `historia`.

import { valorDelPeriodo, efectosDeLasPartes, LIBRO_DEL_PERIODO } from "@/lib/stock/libro/valorDelStockServer";
import { costoCongeladoPorDia, valorEnCentavos } from "@/lib/stock/libro/valorDelStock";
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

export const SIN_VALOR = Object.freeze({ costo: null, efecto: null });

/** Una fila del libro de stock como la leen los detectores, con su valor. */
export function movimientoDeLaFila(f, { costo, efecto }) {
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
}

/** Los movimientos de los días que valorizó el motor; con `productos`, solo los de ésos (enteros: el reparto es por producto). */
function movimientosDelMotor(v, productos = null) {
  if (!v.alcance?.desdeValorizado) return [];
  const todas = v[LIBRO_DEL_PERIODO] ?? [];
  const filas = productos ? todas.filter((f) => productos.has(Number(f.productoLocalId))) : todas;
  const efectoDe = efectosDeLasPartes(v, filas);
  return filas.map((f) => movimientoDeLaFila(f, efectoDe(f)));
}

/**
 * El costo de cada día de una cadena, en una tabla: `costoCongeladoPorDia` se
 * consulta con días crecientes (avanza un cursor), así que se recorre una sola
 * vez, en orden, por los días valorizados y el siguiente al último —el que
 * ve los cambios del último día—. Map día → lo de `costoDeLasVersiones` más
 * las versiones que lo produjeron.
 */
function tablaDeCostos(v, productoLocalId) {
  const r = new Map();
  if (!v.versiones || !v.dias?.length) return r;
  const fn = costoCongeladoPorDia({ ubicaciones: v.versiones.ubicaciones.get(productoLocalId) ?? [], basesPorId: v.versiones.bases });
  for (const d of [...v.dias, sumarDias(v.dias[v.dias.length - 1], 1)]) r.set(d, fn(d));
  return r;
}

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

  // TODOS los del período que cambiaron cantidad, sin el ESTADO_INICIAL: el
  // reparto de cada parte necesita a todos sus miembros. Salen de las filas
  // que ya leyó el motor (AUD-51), con el origen resuelto
  // (`origenResuelto.js`) y en el mismo orden; antes se volvían a pedir a
  // la base dos veces por ubicación.
  const movimientos = (u) => una(`movimientos|${u.id}`, async () => movimientosDelMotor(await motor(u)));

  // ── Los días de afuera del período ──
  // El motor de lo anterior —desde el primer día valorizable— y el de lo
  // posterior —hasta hoy—. Null si no hay días de ese lado.
  const motorDeAfuera = (u, lado) =>
    una(`${lado}|${u.id}`, async () => {
      const { primerDia, desdeValorizado, hastaValorizado } = (await motor(u)).alcance ?? {};
      if (!desdeValorizado) return null;
      const [d, h] = lado === "antes" ? [primerDia, sumarDias(desdeValorizado, -1)] : [sumarDias(hastaValorizado, 1), hoy];
      return d <= h ? valorDelPeriodo(db, { localId: u.id, desde: d, hasta: h, esDeposito: u.esDeposito }) : null;
    });

  const movimientosDeAfuera = async (u, lado, productos) => {
    const v = productos.size ? await motorDeAfuera(u, lado) : null;
    return v ? movimientosDelMotor(v, productos) : [];
  };

  const valorDelMovimiento = async (u, m) => {
    const { desdeValorizado, hastaValorizado } = (await motor(u)).alcance ?? {};
    if (!desdeValorizado) return SIN_VALOR;
    const lado = m.dia < desdeValorizado ? "antes" : m.dia > hastaValorizado ? "despues" : "periodo";
    const v = lado === "periodo" ? await motor(u) : await motorDeAfuera(u, lado);
    if (!v?.dias?.length || m.dia < v.dias[0]) return SIN_VALOR;
    const delProducto = await una(`valores|${lado}|${u.id}|${m.productoLocalId}`, () => new Map(movimientosDelMotor(v, new Set([m.productoLocalId])).map((x) => [x.id, x])));
    const x = delProducto.get(m.id);
    if (x && x.efecto !== null) return { costo: x.costo, efecto: x.efecto };
    // El motor deja de valorizar una cadena desde el primer día sin costo de
    // los que se le piden: el de este movimiento puede tenerlo igual.
    const costo = (await una(`costos|${lado}|${u.id}|${m.productoLocalId}`, () => tablaDeCostos(v, m.productoLocalId))).get(m.dia)?.costo ?? null;
    return costo === null ? SIN_VALOR : { costo, efecto: valorEnCentavos(m.delta, costo) };
  };

  const costosPorDia = (u, productoLocalId) => una(`costos|periodo|${u.id}|${productoLocalId}`, async () => tablaDeCostos(await motor(u), productoLocalId));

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

  return { db, ubicaciones, desde, hasta, hoy, umbrales, una, motor, motorHoy, movimientos, movimientosDeAfuera, valorDelMovimiento, costosPorDia, fichas, cadenasDeHoy };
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
