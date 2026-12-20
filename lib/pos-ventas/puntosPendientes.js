// LOS PUNTOS DE UNA VENTA NO SE PIERDEN SI SU ESCRITURA FALLA (AUD-42).
//
// La regla de negocio (Emanuel, 2026-12-20): una venta cobrada nunca se rechaza
// ni se pierde por culpa de los puntos, y los puntos que le corresponden nunca
// se pierden en silencio. Si no se pudieron acreditar en el momento, quedan
// pendientes y se acreditan solos después, una sola vez.
//
// Dos hechos, dos lugares:
//   · lo que CORRESPONDE: `Venta.puntosAcreditables`, congelado al vender;
//   · lo ACREDITADO: el movimiento ACREDITACION del alta (`correccionId: 0`)
//     en el libro de puntos.
// Pendiente es el predicado que los lee juntos: corresponde algo y el
// movimiento no está. No hay una tercera columna que diga "pendiente" y pueda
// quedar desincronizada.
//
// UNA SOLA VEZ: la garantía dura es el índice único del libro
// `(ventaId, tipo, correccionId)`. Encima, la fila de la venta se toma con
// FOR UPDATE antes de mirar, así que dos acreditaciones a la vez se
// serializan, y una anulación —que marca esa misma fila— no puede cruzarse
// con una acreditación tardía: o la anulación ve el movimiento y lo revierte,
// o la acreditación ve la venta anulada y no escribe. El alta usa
// `skipDuplicates`: si igual chocara, no aborta la transacción del llamador.
//
// No hace falta `veredictoDeReintento` (lib/caja/retiroDinero.js): ese compara
// lo que trae un reintento contra lo ya escrito, y acá el reintento no trae
// nada propio. Los puntos salen siempre de la venta, así que no pueden diferir.

import prisma from "@/lib/prisma";
import { getGrupoIdDeLocal } from "@/lib/grupos";
import { subtotalLinea } from "@/lib/pos-ventas/lineaPorImporte";

/**
 * Los puntos que gana una venta con la configuración del local. Es el cálculo
 * que `pos-ventas/crear` hacía después de la transacción, mudado tal cual para
 * congelarlo en la venta: los servicios y lo excluido (productos o categorías)
 * no suman.
 */
export function puntosQueGanaLaVenta({ items, config, pbMap }) {
  if (!config) return 0;
  const puntosPorPeso = config.reglasJson?.puntosPorPeso || 0;
  const excl = config.exclusionesJson || {};
  const exclCats = new Set(excl.categoriaIds || []);
  const exclProds = new Set(excl.productoBaseIds || []);
  let subtotalElegible = 0;
  for (const item of items) {
    if (item.esServicio === true) continue;
    if (exclProds.has(item.productoBaseId)) continue;
    const catId = pbMap[item.productoBaseId]?.categoria_id;
    if (catId != null && exclCats.has(catId)) continue;
    subtotalElegible += subtotalLinea(item);
  }
  return Math.floor(subtotalElegible * puntosPorPeso);
}

/**
 * Acredita los puntos de UNA venta si le faltan, dentro de la transacción del
 * llamador. Devuelve cuántos movimientos escribió (0 o 1).
 */
export async function acreditarPuntosDeLaVenta(tx, { ventaId, grupoId }) {
  const [venta] = await tx.$queryRaw`
    SELECT id, "localId", "clienteId", "vendedorId", numero, "puntosAcreditables", "anuladaEn"
      FROM "Venta" WHERE id = ${ventaId} FOR UPDATE`;
  if (!venta || venta.clienteId == null || venta.anuladaEn != null) return 0;
  const puntos = Number(venta.puntosAcreditables ?? 0);
  if (!(puntos > 0)) return 0;
  const { count } = await tx.clientePuntoMovimiento.createMany({
    data: [{
      grupoId,
      localId: venta.localId,
      clienteId: venta.clienteId,
      direccion: "CREDITO",
      tipo: "ACREDITACION",
      puntos,
      ventaId: venta.id,
      userId: venta.vendedorId ?? null,
      nota: `Venta #${venta.numero}`,
    }],
    skipDuplicates: true,
  });
  return count;
}

/**
 * La acreditación del alta, dentro de la transacción de la venta, SIN poder
 * tirarla: va en un SAVEPOINT. Si falla, se vuelve al savepoint, la venta sigue
 * y sus puntos quedan pendientes. Devuelve true si quedaron acreditados.
 */
export async function acreditarSinArriesgarLaVenta(tx, { ventaId, grupoId }) {
  await tx.$executeRaw`SAVEPOINT puntos_de_la_venta`;
  try {
    await acreditarPuntosDeLaVenta(tx, { ventaId, grupoId });
    await tx.$executeRaw`RELEASE SAVEPOINT puntos_de_la_venta`;
    return true;
  } catch (error) {
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT puntos_de_la_venta`;
    console.error(`[puntos] venta ${ventaId}: no se pudieron acreditar, quedan pendientes:`, error?.message ?? error);
    return false;
  }
}

/**
 * Cuántas ventas hacia atrás mira el barrido del local: cada venta revisa las
 * anteriores a ella por número, sobre el índice único (localId, numero), así
 * que no cuesta más que leer esas filas. Un pendiente lo reintentan las
 * próximas tantas ventas del local; el barrido del cliente no tiene ventana.
 */
export const VENTAS_DEL_BARRIDO_DEL_LOCAL = 200;

/**
 * Acredita los pendientes de un local, de un cliente o de una venta, cada uno
 * en su propia transacción corta. Lo llaman la venta siguiente del local, el
 * reintento del mismo cobro y la lectura de los puntos del cliente: así se
 * acreditan solos, sin que nadie tenga que acordarse. Un fallo se anota y queda
 * para la próxima; nunca sube al que llamó. Devuelve cuántos acreditó.
 *
 * Para el local, `hastaNumero` es el número de la venta que llama.
 */
export async function acreditarPuntosPendientes({ localId = null, hastaNumero = null, clienteId = null, ventaId = null, limite = 20 } = {}) {
  if (localId == null && clienteId == null && ventaId == null) return 0;
  let acreditados = 0;
  try {
    const pendientes = await prisma.venta.findMany({
      where: {
        ...(ventaId != null ? { id: ventaId } : {}),
        ...(localId != null ? { localId } : {}),
        ...(clienteId != null ? { clienteId } : { clienteId: { not: null } }),
        ...(hastaNumero != null ? { numero: { gt: hastaNumero - VENTAS_DEL_BARRIDO_DEL_LOCAL, lte: hastaNumero } } : {}),
        anuladaEn: null,
        puntosAcreditables: { gt: 0 },
        movimientosPuntos: { none: { tipo: "ACREDITACION", correccionId: 0 } },
      },
      select: { id: true, localId: true },
      orderBy: { id: "asc" },
      take: limite,
    });
    for (const v of pendientes) {
      try {
        const grupoId = await getGrupoIdDeLocal(v.localId);
        acreditados += await prisma.$transaction((tx) => acreditarPuntosDeLaVenta(tx, { ventaId: v.id, grupoId }));
      } catch (error) {
        console.error(`[puntos] venta ${v.id}: el pendiente sigue pendiente:`, error?.message ?? error);
      }
    }
  } catch (error) {
    console.error("[puntos] no se pudieron buscar los pendientes:", error?.message ?? error);
  }
  return acreditados;
}
