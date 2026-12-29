// lib/transferencias/cancelarRemito.js
//
// EL ÚNICO FINAL DE UN REMITO QUE SE ANULA.
//
// ── POR QUÉ EXISTE (tanda 8 del relevamiento, 2026-12-07) ──────────────────
//
// Un remito enviado se anulaba por dos caminos que terminaban distinto:
//
//   1. "Cancelar transferencia" (`app/api/transferencias/cancelar`): stock al
//      origen, tránsito liberado, la venta —si el remito vino de una— ANULADA y
//      el remito en Cancelada con quién, cuándo y por qué.
//   2. Recibir todo en 0 con motivo y confirmar
//      (`app/api/transferencias/confirmar-recepcion`): el mismo stock al origen,
//      pero la venta se REESCRIBÍA en vez de anularse y el remito quedaba
//      "Recibida" con diferencias.
//
// Es la duplicación que el proyecto ya pagó caro con "Cancelar transferencia":
// dos caminos que hacen lo mismo se separan el día que uno cambia. Ahora los
// dos llaman a esta función, en su transacción, y terminan en el mismo estado.
// La recepción PARCIAL —algo llegó— sigue por la recepción y corrige la venta
// por lo recibido; esto es solo para cuando no llegó nada.
//
// ── QUÉ HACE, EN ORDEN ─────────────────────────────────────────────────────
//
//   1. La barrera: pasa el remito a "Cancelando" desde los estados que le
//      dicen (el botón: Enviada o Recibiendo; la recepción: Confirmando, que es
//      el lock que ella ya tomó). Si no está en ninguno, otro lo tocó.
//   2. Relee el remito ADENTRO del lock y vuelve a mirar que no se haya
//      recibido nada y que la venta no esté anulada (el freno de b30c4df): entre
//      la lectura de afuera y la barrera, el destino pudo guardar algo.
//   3. Declara el Libro de Stock a nombre de la cancelación y devuelve cada
//      renglón al origen según la política con la que nació el remito
//      (`reversionStockOrigen`). El producto que no está en el origen se crea
//      con el alta de la recepción (`asegurarProductoEnElLocal`).
//   4. Si el remito vino de una venta, la anula con el motor de ventas
//      (`revertirVenta`), que declara ANULACION_VENTA para lo suyo.
//   5. Cierra el remito en Cancelada con autor, fecha y motivo.
//   6. El pedido del local que originó el remito (`PosTransferencia`) pasa de
//      Enviado a Cancelado, con quién y cuándo: antes seguía diciendo "Enviado"
//      con el remito ya cancelado.
//
// No borra nada: ni el remito, ni sus líneas, ni la venta, ni el pedido.

import { getGrupoIdDeLocal } from "@/lib/grupos";
import { productosEnElOrigen, renglonesDeLaCancelacion, SELECT_DETALLE_DE_LA_CANCELACION } from "@/lib/transferencias/renglonesDeLaCancelacion";
import { reversionStockOrigen, politicaDeLaTransferencia } from "@/lib/transferencias/politicasStock";
import { tieneRecepcionCargada, motivoVentaAnuladaDelRemito } from "@/lib/transferencias/cancelarTransferencia";
import { asegurarProductoEnElLocal, filasQueFaltan } from "@/lib/transferencias/recepcionServidor";
import { revertirVenta } from "@/lib/pos-ventas/reversionVenta";
import { declararOrigenDeStock, ORIGEN_STOCK } from "@/lib/stock/libro/libroStock";
import { declararOrigenDeCosto, ORIGEN_COSTO } from "@/lib/precios/origenDeCosto";
import { ESTADO_PEDIDO } from "@/lib/pedidos/estados";

/** El select completo. Igual para la vista previa y para cancelar. */
export const SELECT_TRANSFERENCIA_A_CANCELAR = {
  id: true,
  estado: true,
  origenId: true,
  destinoId: true,
  ventaId: true,
  posTransferenciaId: true,
  origen: { select: { id: true, nombre: true } },
  destino: { select: { id: true, nombre: true } },
  // Lo que decide qué renglón vuelve al origen (`renglonesDeLaCancelacion`).
  detalle: { select: SELECT_DETALLE_DE_LA_CANCELACION, orderBy: { id: "asc" } },
  venta: {
    select: {
      id: true,
      numero: true,
      total: true,
      esFiado: true,
      clienteId: true,
      localId: true,
      operadorId: true,
      turnoId: true,
      version: true,
      anuladaEn: true,
      turno: { select: { id: true, cierre: true } },
      pagos: { select: { medio: true, monto: true } },
      detalles: {
        select: {
          id: true,
          nombre: true,
          productoLocalId: true,
          cantidadStock: true,
          // Tercer nivel de empaque: lo que `deltaDeDevolucion` necesita para
          // devolver en la escala de hoy.
          sueltosPorUnidadCongelado: true,
          productoBase: { select: { sueltos_por_unidad: true } },
          componentes: {
            select: {
              productoLocalId: true, cantidad: true, sueltosPorUnidadCongelado: true,
              productoBase: { select: { sueltos_por_unidad: true } },
            },
          },
        },
      },
    },
  },
};

/** Un freno de adentro de la transacción: nada quedó escrito. */
export class ErrorCancelacion extends Error {
  constructor(code, message, status = 409) {
    super(message);
    this.name = "ErrorCancelacion";
    this.code = code;
    this.status = status;
  }
}

export const MENSAJE_YA_PROCESADA = "Alguien tocó esta transferencia mientras la cancelábamos. Volvé a cargar la pantalla.";

/**
 * Cancela el remito. Corre ADENTRO de la transacción de quien llama.
 *
 * @param tx
 * @param {object} args
 * @param {number} args.transferenciaId
 * @param {string[]} args.desde       estados desde los que se toma la barrera
 * @param {number|null} args.usuarioId quien cancela (canceladaPorId, el pedido y la venta)
 * @param {string} args.motivo        no vacío: lo validó quien llama
 * @param {number} [args.versionVenta] la versión de la venta que vio quien llama
 *   (el botón la manda para no anular una venta que otro corrigió mientras
 *   tanto); sin ella, la que se lee adentro del lock
 */
export async function cancelarRemito(tx, { transferenciaId, desde, usuarioId = null, motivo, versionVenta }) {
  // ── 1 · La barrera ─────────────────────────────────────────────────────
  const lock = await tx.transferencia.updateMany({
    where: { id: transferenciaId, estado: { in: desde } },
    data: { estado: "Cancelando" },
  });
  if (lock.count === 0) throw new ErrorCancelacion("YA_PROCESADA", MENSAJE_YA_PROCESADA);

  // ── 2 · La lectura que manda, y los dos frenos sobre ella ──────────────
  const t = await tx.transferencia.findUnique({ where: { id: transferenciaId }, select: SELECT_TRANSFERENCIA_A_CANCELAR });
  if (tieneRecepcionCargada(t.detalle)) {
    throw new ErrorCancelacion(
      "CON_RECEPCION",
      "El destino cargó cantidades recibidas mientras tanto: algo llegó, así que no se cancela. Se termina confirmando la recepción."
    );
  }
  const anulada = motivoVentaAnuladaDelRemito(t.venta);
  if (anulada) throw new ErrorCancelacion("VENTA_ANULADA", anulada);

  // ── 3 · El stock del origen, según la política del remito ──────────────
  //
  // Con `DESCONTAR_Y_TRANSITO` —un remito manual— se devuelve `cantidad`
  // porque esta transferencia fue la que la descontó. Con `SOLO_TRANSITO`
  // —nació de una venta— NO se devuelve: la descontó la venta, y de devolverla
  // se encarga la reversión de la venta, más abajo. Si las dos devolvieran, el
  // origen recuperaría la mercadería dos veces.
  const politica = politicaDeLaTransferencia(t);
  // A nombre de esta transferencia. Si nació de una venta, la reversión de
  // abajo declara ANULACION_VENTA para lo suyo: cada tramo con su documento.
  await declararOrigenDeStock(tx, { origen: ORIGEN_STOCK.TRANSFERENCIA_CANCELACION, referencia: String(t.id) });
  // Y para el Libro de Costos: si un producto falta en el origen, más abajo se
  // crea su ProductoLocal con un costo. No cambia qué costo se escribe.
  await declararOrigenDeCosto(tx, { origen: ORIGEN_COSTO.ALTA_POR_TRANSFERENCIA_CANCELACION, referencia: t.id });

  const devueltos = [];
  const creados = [];
  const enElOrigen = await productosEnElOrigen(tx, t);
  const renglones = renglonesDeLaCancelacion(t, enElOrigen);
  const nuevas = await filasQueFaltan(tx, t.origenId, [...new Set(renglones.filter((r) => r.creaEnElOrigen).map((r) => r.baseId))], enElOrigen);
  for (const r of renglones) {
    if (r.saltea) continue;
    let productoId = r.productoOrigenId;
    let { update } = reversionStockOrigen(politica, r.unidades);
    if (r.creaEnElOrigen) {
      // ── EL PRODUCTO QUE NO ESTÁ EN EL ORIGEN ────────────────────────────
      //
      // La regla es la de la recepción: si falta la fila, se crea con su alta
      // (`asegurarProductoEnElLocal`), en 0 y sin límites, y la mercadería
      // entra ahí. El ERP no tiene otra regla para devolver stock a una fila
      // que no existe: `aplicarDeltaStock` la saltea igual que lo hacía esto.
      //
      // Sobre una fila RECIÉN creada vuelve solo la `cantidad`: ese tránsito
      // nunca se reservó en ella, y restárselo la dejaría en negativo. Con
      // SOLO_TRANSITO no queda nada que escribir acá: la mercadería la devuelve
      // la venta, que ahora sí encuentra la fila.
      const { productoLocal } = await asegurarProductoEnElLocal(tx, { localId: t.origenId, producto: r.producto, conStock: true, existentes: enElOrigen, nuevas });
      productoId = productoLocal.id;
      update = update.cantidad ? { cantidad: update.cantidad } : null;
      creados.push({ baseId: r.baseId, nombre: r.nombre, unidades: r.unidades, crea: r.creaEnElOrigen });
    }
    if (update) {
      await tx.stockLocal.updateMany({ where: { localId: t.origenId, productoId }, data: update });
    }
    devueltos.push({ baseId: r.baseId, nombre: r.nombre, unidades: r.unidades, politica });
  }

  // ── 4 · La venta vinculada, si la hay ──────────────────────────────────
  //
  // Se reusa el motor de reversión de ventas. No se escribe uno nuevo.
  //
  // `transferencia` se le pasa a propósito y NO es decorativo: es lo que hace
  // que `impactoEnArqueo` sepa que esta venta tenía remito y devuelva
  // `deltaEsperado: 0`. Ese mismo dato hace que el motor deje
  // `turnoIdCorreccion` en null y no pida ajuste de cierre: una venta con
  // remito nunca contó para el arqueo, no hay diferencia que imputar.
  let reversion = null;
  if (t.venta) {
    reversion = await revertirVenta(tx, {
      venta: { ...t.venta, transferencia: { id: t.id } },
      grupoId: await getGrupoIdDeLocal(t.venta.localId),
      usuarioId,
      motivo,
      versionEsperada: versionVenta ?? t.venta.version,
      origen: `cancelacion de la transferencia #${t.id}`,
    });
  }

  // ── 5 · Cerrar el remito, con su rastro ────────────────────────────────
  await tx.transferencia.update({
    where: { id: t.id },
    data: {
      estado: "Cancelada",
      canceladaEn: new Date(),
      canceladaPorId: usuarioId,
      motivoCancelacion: motivo,
    },
  });

  // ── 6 · El pedido del local ────────────────────────────────────────────
  //
  // Un pedido sale en UN remito (`pos-transferencias/enviar`). Si ese remito
  // se cancela, el pedido queda Cancelado con quién y cuándo, los mismos campos
  // que deja cancelarlo antes de enviarlo (`pos-transferencias/cancelar`). La
  // condición `estado: Enviado` va en el mismo update: un pedido en otro
  // estado no se toca. Y si algún otro remito vivo saliera del mismo pedido,
  // el pedido no se cancela: todavía hay mercadería en camino.
  let pedido = null;
  if (t.posTransferenciaId) {
    const otrosVivos = await tx.transferencia.count({
      where: { posTransferenciaId: t.posTransferenciaId, id: { not: t.id }, estado: { notIn: ["Cancelada", "Cancelando"] } },
    });
    if (otrosVivos === 0) {
      const r = await tx.posTransferencia.updateMany({
        where: { id: t.posTransferenciaId, estado: ESTADO_PEDIDO.ENVIADO },
        data: { estado: ESTADO_PEDIDO.CANCELADO, canceladoAt: new Date(), canceladoPorUserId: usuarioId },
      });
      if (r.count > 0) pedido = { id: t.posTransferenciaId, estado: ESTADO_PEDIDO.CANCELADO };
    }
  }

  return {
    transferenciaId: t.id,
    politica,
    lineasLiberadas: devueltos.length,
    creadosEnElOrigen: creados,
    pedido,
    venta: reversion ? { id: t.venta.id, numero: t.venta.numero, ...reversion } : null,
  };
}
