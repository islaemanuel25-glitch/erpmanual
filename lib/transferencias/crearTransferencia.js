// lib/transferencias/crearTransferencia.js
//
// Núcleo REUTILIZABLE de creación de una transferencia. Extraído verbatim del
// bloque transaccional de app/api/pos-transferencias/enviar/route.js (el único
// punto donde se creaban transferencias), sin cambio de comportamiento.
//
// Qué hace:
//   · asegura el ProductoLocal del destino (lo crea si falta);
//   · calcula las unidades físicas con toUnidades() de lib/conversiones/stock;
//   · mueve el StockLocal del origen según `politicaStockOrigen`;
//   · crea Transferencia (estado "Enviada" + fechaEnvio) y sus TransferenciaDetalle;
//   · devuelve la transferencia creada y un resumen de los movimientos.
//
// Qué NO hace (queda en el llamador): HTTP, sesión, permisos, scope, resolución de
// contexto, carga y bloqueo de PosTransferencia, validación de estados, rechazo de
// combos, validarEnvio(), validación de stock insuficiente / stock negativo, y la
// actualización final de la POS. Tampoco abre transacción: recibe `tx`.
//
// Nota deliberada: al enviar NO se toca el StockLocal del DESTINO. La fila del
// destino se crea al confirmar la recepción (confirmar-recepcion), igual que hoy.
// Tampoco se convierte piezas→kg acá: esa conversión (esFiambreFijo/piezasToKg)
// vive en la recepción. El envío guarda `cantidad` + `unidadEnviada` para que la
// recepción pueda hacerla.

// Imports relativos (convención del resto de lib/: lineaModoDeposito importa
// ./consumoStock.js). Así el módulo resuelve igual en el bundle y en Node puro.
import { toUnidades, sueltosParaCongelar } from "../conversiones/stock.js";
import { comoViene } from "../unidades/reglaDeUnidades.js";
import {
  DESCONTAR_Y_TRANSITO,
  esPoliticaValida,
  movimientoStockOrigen,
} from "./politicasStock.js";
import { declararOrigenDeCosto, ORIGEN_COSTO } from "../precios/origenDeCosto.js";
import { filasNuevasEnElLocal } from "../precios/filaDelDeposito.js";
import { presentacionParaGuardar } from "./costoTransferencia.js";
import { productosDelLocalPorBase } from "./recepcionServidor.js";
import { declararOrigenDeStock, ORIGEN_STOCK } from "../stock/libro/libroStock.js";

export { DESCONTAR_Y_TRANSITO, SOLO_TRANSITO } from "./politicasStock.js";

function error(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

/**
 * Crea una transferencia y aplica la política de stock del origen.
 *
 * @param {object}   opts
 * @param {object}   opts.tx                  cliente transaccional de Prisma (obligatorio).
 * @param {number}   opts.origenId            Local que envía.
 * @param {number}   opts.destinoId           Local que recibe.
 * @param {number}   [opts.creadoPorId]       Usuario al que se atribuye el envío (Transferencia.creadaPor).
 * @param {number}   [opts.posTransferenciaId] POS que originó el envío (flujo manual).
 * @param {number}   [opts.ventaId]           Venta que originó el envío (venta interna).
 *   Excluyente con posTransferenciaId: una transferencia no puede tener dos
 *   documentos de origen. Los dos en null se aceptan (no hay evidencia de que el
 *   flujo actual dependa de rechazarlo, y romperlo sería un cambio no pedido).
 * @param {string}   [opts.politicaStockOrigen=DESCONTAR_Y_TRANSITO]
 * @param {Array<object>} opts.items          ítems YA validados por el llamador:
 *   @param {number} items[].baseId                  ProductoBase.id
 *   @param {number} items[].productoLocalOrigenId   ProductoLocal.id del ORIGEN (fila de stock a mover)
 *   @param {number} items[].cantidad                cantidad en la unidad de `unidadEnviada`
 *   @param {string} items[].unidadEnviada           "BULTO" | "UNIDAD"
 *   @param {number} [items[].factorPack]            si falta se deriva con comoViene(base)
 *   @param {object} [items[].productoLocalOrigen]   fila del origen (con `.base`) para los snapshots del destino
 *   @param {number} [items[].reemplazaABaseId]      ProductoBase.id de lo PEDIDO, si va otro en su lugar
 *
 * @returns {Promise<{ transferencia: object, movimientos: Array<object> }>}
 *   movimientos: [{ baseId, productoLocalOrigenId, productoLocalDestinoId,
 *                   cantidad, unidadEnviada, factorPack, unidadesStock,
 *                   politicaStockOrigen }]
 */
export async function crearTransferencia({
  tx,
  origenId,
  destinoId,
  creadoPorId = null,
  posTransferenciaId = null,
  ventaId = null,
  politicaStockOrigen = DESCONTAR_Y_TRANSITO,
  items,
}) {
  if (!tx) throw error("TX_REQUERIDA", "crearTransferencia requiere un cliente transaccional (tx)");
  if (!origenId || !destinoId) {
    throw error("ORIGEN_DESTINO_REQUERIDOS", "origenId y destinoId son obligatorios");
  }
  // Una transferencia tiene UN documento de origen: la POS manual o la venta.
  if (posTransferenciaId != null && ventaId != null) {
    throw error(
      "ORIGEN_DOCUMENTAL_AMBIGUO",
      "Una transferencia no puede originarse en una POS y en una venta a la vez"
    );
  }
  if (!esPoliticaValida(politicaStockOrigen)) {
    throw error("POLITICA_STOCK_INVALIDA", `Política de stock de origen desconocida: ${politicaStockOrigen}`);
  }
  if (!Array.isArray(items) || items.length === 0) {
    throw error("SIN_ITEMS", "No se generaron detalles válidos para la transferencia");
  }

  // Metadata para el Libro de Costos: el alta de abajo puede crear el
  // ProductoLocal del destino con un costo. No cambia qué costo se escribe.
  await declararOrigenDeCosto(tx, {
    origen: ORIGEN_COSTO.ALTA_POR_TRANSFERENCIA_ENVIO,
    referencia: ventaId != null ? `venta:${ventaId}` : posTransferenciaId != null ? `pos:${posTransferenciaId}` : null,
  });

  // Un ítem sin base o sin fila de origen se rechaza ANTES de escribir nada,
  // con el mismo mensaje de siempre. Antes se descubría adentro del recorrido,
  // con los ítems anteriores ya escritos —la transacción los revertía igual—;
  // ahora la cabecera se crea primero, y esto evita crearla para nada.
  for (const item of items) {
    if (!item.baseId) {
      // Mismo mensaje que el handler original (cae en su catch genérico → 500).
      throw error("SIN_BASE_ID", "Producto sin baseId asignado");
    }
    if (!item.productoLocalOrigenId) {
      throw error("SIN_PRODUCTO_ORIGEN", "Producto sin ProductoLocal de origen");
    }
    // Una transferencia viaja en bultos o en unidades. El suelto (tercer nivel
    // de empaque) se vende en el mostrador de un local; no se manda suelto ni se
    // recibe suelto. La columna es el enum `ModoPedido` y lo rechazaría igual,
    // pero acá se dice por qué antes de escribir nada.
    if (item.unidadEnviada !== "BULTO" && item.unidadEnviada !== "UNIDAD") {
      throw error("UNIDAD_ENVIADA_INVALIDA", "Una transferencia se envía por bulto o por unidad, nunca suelto");
    }
  }

  // ── LA CABECERA NACE ANTES QUE EL MOVIMIENTO ────────────────────────────
  //
  // El Libro de Stock anota el descuento y el tránsito del origen con el
  // documento que los explica, y ese documento es esta transferencia: su id
  // tiene que existir antes de tocar el stock. Antes la cabecera se creaba al
  // final, con los detalles anidados; ahora se crea primero y los detalles se
  // agregan al terminar el recorrido. Todo sigue en la transacción del
  // llamador: si algo falla, no queda ni la cabecera.
  //
  // Se declara acá y no en el llamador porque en una venta interna la misma
  // transacción ya declaró VENTA para el consumo: sin volver a declarar, el
  // tránsito quedaría a nombre de la venta.
  const cabecera = await tx.transferencia.create({
    data: {
      origenId,
      destinoId,
      creadaPor: creadoPorId,
      posTransferenciaId,
      ventaId,

      estado: "Enviada",
      fechaEnvio: new Date(),
    },
  });
  await declararOrigenDeStock(tx, {
    origen: ORIGEN_STOCK.TRANSFERENCIA_ENVIO,
    referencia: String(cabecera.id),
  });

  // ── LOS PRODUCTOS DEL DESTINO, DE UNA SOLA VEZ ──────────────────────────
  //
  // Los que ya tiene se usan como están; los que faltan se dan de alta juntos.
  // Era un upsert por ítem, que lee la base cada vez. `skipDuplicates`, por si
  // otro lo crea al mismo tiempo: por eso se releen en vez de suponerlos. Nacen
  // siguiendo al depósito; solo el nombre y la descripción son los del origen.
  const baseIds = [...new Set(items.map((i) => i.baseId))];
  const enElDestino = await productosDelLocalPorBase(tx, destinoId, baseIds);
  const faltan = baseIds.filter((id) => !enElDestino.has(id));
  if (faltan.length > 0) {
    await tx.productoLocal.createMany({
      data: (await filasNuevasEnElLocal(tx, { localId: destinoId, baseIds: faltan })).map((fila) => {
        const origen = items.find((i) => i.baseId === fila.baseId).productoLocalOrigen || null;
        const base = origen?.base || null;
        return {
          ...fila,
          nombre: origen?.nombre || base?.nombre || "",
          descripcion: origen?.descripcion || base?.descripcion || "",
        };
      }),
      skipDuplicates: true,
    });
    for (const [id, p] of await productosDelLocalPorBase(tx, destinoId, faltan)) enElDestino.set(id, p);
  }

  const detallesTransferencia = [];
  const movimientos = [];

  for (const item of items) {
    const origen = item.productoLocalOrigen || null;
    const base = origen?.base || null;

    const productoLocalDestino = enElDestino.get(item.baseId);

    // Unidades físicas. Fórmula única: toUnidades() de lib/conversiones/stock.
    // El factor lo provee el llamador (ya lo calculó para validar stock); si no
    // viene se deriva con `comoViene(base)`, la lectora de la pieza única (tanda
    // 7): un fiambre o un kilo con `factor_pack` cargado no tienen bulto de
    // unidades, y un pack común da el mismo factor que daba `factorBulto`.
    const factorPack =
      item.factorPack != null ? Number(item.factorPack) : comoViene(base).factor;
    // ── LOS SUELTOS POR UNIDAD, CONGELADOS (tercer nivel de empaque) ──────
    //
    // Un bulto son factor × N unidades de stock y una unidad son N. Si el
    // llamador los dice (`item.sueltosPorUnidad`, aunque sea null), mandan: la
    // venta interna los dice porque su cantidad ya viene contada. Si no, son los
    // de la ficha ahora. Se congelan en la línea, y la recepción y la
    // cancelación convierten con ESE número, no con el de la ficha de ese día.
    const sueltosPorUnidad =
      item.sueltosPorUnidad !== undefined
        ? sueltosParaCongelar({ sueltos_por_unidad: item.sueltosPorUnidad })
        : sueltosParaCongelar(base);
    const unidadesStock = toUnidades({
      cantidad: item.cantidad,
      unidad: item.unidadEnviada,
      factorPack,
      sueltosPorUnidad,
    });

    // Stock del ORIGEN según la política.
    const mov = movimientoStockOrigen(politicaStockOrigen, unidadesStock);
    await tx.stockLocal.upsert({
      where: {
        localId_productoId: { localId: origenId, productoId: item.productoLocalOrigenId },
      },
      update: mov.update,
      create: {
        localId: origenId,
        productoId: item.productoLocalOrigenId,
        ...mov.create,
      },
    });

    // ── EL SNAPSHOT DE PRESENTACIÓN, SI EL LLAMADOR LO TRAE ─────────────────
    //
    // Congela CÓMO se contó lo que salió: la presentación, cuántos bultos, las
    // sueltas, el factor y —para PIEZA— el peso de referencia. Sin esto, leer
    // una transferencia vieja significa preguntarle al catálogo de hoy, y editar
    // un producto reescribe la historia de un remito que ya salió.
    //
    // Es OPCIONAL a propósito: un llamador que todavía no lo arme sigue creando
    // transferencias válidas, con el snapshot en null. Es lo mismo que les pasa a
    // las líneas anteriores a la migración, y se lee igual.
    //
    // La cantidad FÍSICA no se toca: sigue saliendo de `item.cantidad`, que es la
    // que mantiene paridad con el descuento de stock del origen.
    const p = item.presentacion || null;

    // Datos congelados del detalle.
    detallesTransferencia.push({
      productoId: productoLocalDestino.id, // ProductoLocal del DESTINO
      cantidad: item.cantidad, // en la unidad de unidadEnviada
      unidadEnviada: item.unidadEnviada,
      sueltosPorUnidadCongelado: sueltosPorUnidad,
      precioCosto: origen?.precio_costo || base?.precio_costo || 0,
      // La escala en la que está ese precio: la presentación de la ficha AHORA.
      // Sin esto, editar la ficha después releería el precio con otro factor.
      ...presentacionParaGuardar(base, "crearTransferencia"),
      ...(p
        ? {
            presentacionEnvio: p.presentacionEnvio,
            cantidadPresentada: p.cantidadPresentada,
            sueltasEnviadas: p.sueltasEnviadas ?? 0,
            factorPresentacion: p.factorPresentacion ?? null,
            pesoPiezaKg: p.pesoPiezaKg ?? null,
          }
        : {}),
      // Lo que el local PIDIÓ, cuando el depósito mandó otro producto en su
      // lugar (`enviar`, "Cambiar por otro", 2026-11-03). Solo si viene: los
      // demás llamadores crean la línea igual que siempre.
      ...(item.reemplazaABaseId != null ? { reemplazaABaseId: item.reemplazaABaseId } : {}),
    });

    movimientos.push({
      baseId: item.baseId,
      productoLocalOrigenId: item.productoLocalOrigenId,
      productoLocalDestinoId: productoLocalDestino.id,
      cantidad: item.cantidad,
      unidadEnviada: item.unidadEnviada,
      factorPack,
      sueltosPorUnidad,
      unidadesStock,
      politicaStockOrigen,
    });
  }

  if (!detallesTransferencia.length) {
    throw error("SIN_ITEMS", "No se generaron detalles válidos para la transferencia");
  }

  // Los detalles, en el orden de los ítems —`createMany` inserta en ese
  // orden—, y la transferencia devuelta con la misma forma que antes: la
  // cabecera con sus detalles.
  await tx.transferenciaDetalle.createMany({
    data: detallesTransferencia.map((d) => ({ transferenciaId: cabecera.id, ...d })),
  });
  const transferencia = await tx.transferencia.findUnique({
    where: { id: cabecera.id },
    include: { detalle: { orderBy: { id: "asc" } } },
  });

  return { transferencia, movimientos };
}

export default crearTransferencia;
