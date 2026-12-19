// lib/combos/ventaConsumo.js
//
// Núcleo de la integración de combos en la VENTA del POS. Todo corre DENTRO de la
// `$transaction` de crear (se le pasa `tx`). Se separa del route para poder testearlo.
//
//   · cargarComposicionParaVenta: lee la composición del combo desde la base y la
//     valida ESTRUCTURALMENTE al momento de la venta. Cualquier invalidez
//     estructural (componente inactivo/inexistente/de otro local/combo, cantidad
//     <=0, composición vacía, sin StockLocal) BLOQUEA la venta SIEMPRE, incluso con
//     allowNegativeStock.
//   · construirLineasComerciales: normaliza cada línea (normal o combo, resolviendo
//     el combo contra la base) y arma el plan consolidado de consumo. NO confía en
//     componentes ni costos enviados por el cliente.
//   · aplicarConsumoStock: bloquea (FOR UPDATE), valida y descuenta el consumo
//     consolidado en orden determinístico por productoLocalId (evita deadlock; una
//     sola escritura por ProductoLocal). La insuficiencia respeta allowNegativeStock;
//     el error de stock lleva el producto/componente limitante.

import { esComboBase } from "./guards.js";
import { costoUnitarioComponente, round2 } from "./costo.js";
import { planConsumoVenta } from "./planConsumoVenta.js";
import { sueltosParaCongelar } from "../conversiones/stock.js";
import { comoViene, unidadDelBulto } from "../unidades/reglaDeUnidades.js";
import { errProductoInactivo, estaInactivo } from "../pos-ventas/productoInactivo.js";

export function errVentaCombo(msg, status = 400) {
  const e = new Error(msg);
  e.status = status;
  e.esErrorVentaCombo = true;
  return e;
}

export async function cargarComposicionParaVenta(tx, { localId, comboProductoLocalId, comboNombre, esDeposito }) {
  const lid = Number(localId);
  const filas = await tx.comboComponente.findMany({
    where: { comboProductoLocalId },
    orderBy: { id: "asc" },
  });
  if (!filas.length) {
    throw errVentaCombo(`El combo "${comboNombre || comboProductoLocalId}" no tiene componentes: no se puede vender.`, 400);
  }

  const ids = filas.map((f) => f.componenteProductoLocalId);
  const pls = await tx.productoLocal.findMany({
    where: { id: { in: ids } },
    include: { base: true, stock: { where: { localId: lid }, select: { cantidad: true } } },
  });
  const porId = new Map(pls.map((pl) => [pl.id, pl]));

  const componentes = [];
  for (const f of filas) {
    const pl = porId.get(f.componenteProductoLocalId);
    const nombreC = pl?.base?.nombre || f.componenteProductoLocalId;
    if (!pl) throw errVentaCombo(`El combo "${comboNombre}" tiene un componente inexistente.`, 400);
    if (pl.localId !== lid) throw errVentaCombo(`El combo "${comboNombre}" tiene un componente de otro local.`, 400);
    if (esComboBase(pl.base)) throw errVentaCombo(`El combo "${comboNombre}" contiene otro combo ("${nombreC}").`, 400);
    if (pl.activo !== true || pl.base?.activo !== true) {
      throw errVentaCombo(`El componente "${nombreC}" está inactivo: el combo no se puede vender.`, 400);
    }
    const cantidadPorCombo = Number(f.cantidad);
    if (!(cantidadPorCombo > 0)) {
      throw errVentaCombo(`El combo "${comboNombre}" tiene una cantidad inválida en "${nombreC}".`, 400);
    }
    const tieneStockLocal = Array.isArray(pl.stock) && pl.stock.length > 0;
    if (!tieneStockLocal) {
      throw errVentaCombo(`El componente "${nombreC}" no tiene stock configurado: el combo no se puede vender.`, 400);
    }
    const costoUnitario = costoUnitarioComponente({ base: pl.base, productoLocal: pl, esDeposito });
    // El N con que está escrita `cantidadPorCombo` (la escala de StockLocal de
    // hoy): se congela en `VentaDetalleComponente` para que anular el combo
    // después de que la ficha cambie de N devuelva en la escala correcta.
    componentes.push({
      productoLocalId: pl.id, productoBaseId: pl.baseId, cantidadPorCombo, costoUnitario, nombre: nombreC,
      sueltosPorUnidadCongelado: sueltosParaCongelar(pl.base),
    });
  }

  const costoUnitarioCombo = round2(componentes.reduce((s, c) => s + c.costoUnitario * c.cantidadPorCombo, 0));
  return { componentes, costoUnitarioCombo };
}

/**
 * `aceptarInactivos`: solo para el cobro offline que se registra ahora pero se
 * cobró antes (la plata ya está en el cajón y la mercadería ya salió): se
 * registra como se cobró, igual que sus ofertas y recargos. Todo lo demás
 * rechaza un producto inactivo (`lib/pos-ventas/productoInactivo.js`).
 */
export async function construirLineasComerciales(tx, { items, productosBaseMap, costosMap, baseStockMap, localId, esDeposito, aceptarInactivos = false }) {
  const lineas = [];
  for (const item of items) {
    const pb = productosBaseMap[item.productoBaseId] || {};
    const pl = await tx.productoLocal.findFirst({
      where: { localId, baseId: item.productoBaseId },
      select: { id: true, activo: true, base: { select: { nombre: true, modalidad: true, activo: true } } },
    });
    if (!pl) {
      const e = new Error(`Producto ${item.nombre || item.productoBaseId} no encontrado en este local`);
      e.esProductoNoEnLocal = true;
      throw e;
    }
    // El combo tiene su propio rechazo, más abajo.
    if (!pb.es_combo && !aceptarInactivos && estaInactivo(pl)) {
      throw errProductoInactivo({ productoBaseId: item.productoBaseId, nombre: pl.base?.nombre || item.nombre });
    }

    // SERVICIO de importe variable: línea SIN stock, con montos server-authoritative
    // (congelados en el route vía item.__servicio). Barrera dura: el producto DEBE ser
    // servicio server-side, aunque el flag haya llegado por otra vía.
    if (item.__servicio) {
      if (pl.base?.modalidad !== "IMPORTE_VARIABLE") {
        throw new Error(`El producto "${pl.base?.nombre || item.productoBaseId}" no es un servicio de importe variable.`);
      }
      const s = item.__servicio;
      lineas.push({
        tipo: "SERVICIO",
        productoBaseId: item.productoBaseId,
        productoLocalId: pl.id,
        nombre: pl.base?.nombre || item.nombre,
        precio: Number(s.precioFinal),
        cantidad: 1,
        costoUnitario: Number(s.precioCosto),
        servicio: s,
        // Snapshot de oferta congelado en el route (siempre "sin oferta" para un
        // servicio; viaja igual para que las tres ramas devuelvan la misma forma).
        oferta: item.__oferta ?? null,
      });
      continue;
    }

    // Producto normal enviado como servicio (o servicio sin resolver): barrera dura.
    if (pl.base?.modalidad === "IMPORTE_VARIABLE") {
      throw new Error(`El producto "${pl.base?.nombre || item.productoBaseId}" es un servicio: debe venderse ingresando su importe.`);
    }

    if (pb.es_combo) {
      // Un combo DESACTIVADO (ProductoLocal.activo=false) no se puede vender, aunque el
      // cliente lo mande manualmente (el buscador ya lo excluye; esto es la barrera dura).
      if (estaInactivo(pl)) {
        throw errVentaCombo(`El combo "${pl.base?.nombre || item.nombre || item.productoBaseId}" está desactivado.`, 400);
      }
      // Combo: se resuelve y valida contra la base; costo desde componentes (no del cliente).
      const { componentes, costoUnitarioCombo } = await cargarComposicionParaVenta(tx, {
        localId,
        comboProductoLocalId: pl.id,
        comboNombre: item.nombre,
        esDeposito,
      });
      lineas.push({
        tipo: "COMBO",
        productoBaseId: item.productoBaseId,
        comboProductoLocalId: pl.id,
        nombre: item.nombre,
        precio: Number(item.precio),
        cantidad: Number(item.cantidad),
        costoUnitario: costoUnitarioCombo,
        componentes,
        // Un combo SÍ puede estar ofertado explícitamente; lo que nunca pasa es
        // que la oferta de un COMPONENTE le cambie el precio — la oferta se
        // resuelve contra el ProductoLocal de la línea, que acá es el del combo.
        oferta: item.__oferta ?? null,
      });
    } else {
      // Normal: costo con la MISMA lógica actual (client precioCosto ?? fallback bulto/factor).
      const { costoBulto, factorPack } = costosMap[item.productoBaseId] || { costoBulto: 0, factorPack: 1 };
      const costoFromClient = Number(item.precioCosto);
      // ── EL BULTO DEL RESPALDO, LEÍDO POR LA PIEZA EN UN LOCAL (tanda 16) ──
      //
      // En un local, el maní 1881 (factor_pack 2, se compra por unidad) no
      // tiene bulto: su costo es por kilo y no se divide por 2. La ficha es la
      // de `baseStockMap`, que trae la unidad de medida y cómo se compra. En el
      // depósito el respaldo queda como estaba: ahí el maní se vende por pieza
      // y lo correcto sería el costo de la pieza, que es otra tanda.
      const bs = baseStockMap[item.productoBaseId] || {};
      const factorDelRespaldo = esDeposito
        ? factorPack
        : comoViene({ factor_pack: factorPack, unidad_medida: bs.unidad_medida, modoCompraProveedor: bs.modoCompraProveedor }).factor;
      const costoUnitario =
        // El respaldo, con el conversor de la pieza única (tanda 15).
        Number.isFinite(costoFromClient) && costoFromClient >= 0 ? costoFromClient : unidadDelBulto({ precio: costoBulto, factor: factorDelRespaldo });
      lineas.push({
        tipo: "NORMAL",
        productoBaseId: item.productoBaseId,
        productoLocalId: pl.id,
        nombre: item.nombre,
        precio: Number(item.precio),
        cantidad: Number(item.cantidad),
        costoUnitario,
        baseStock: baseStockMap[item.productoBaseId],
        modoVentaLinea: item.modoVentaLinea,
        // Peso cargado POR IMPORTE: el total de la línea ya está fijado por el
        // cajero y validado server-side en el route. Se arrastra para que
        // planConsumoVenta no lo re-derive del peso redondeado.
        subtotalFijado: item.subtotalFijado ?? null,
        oferta: item.__oferta ?? null,
      });
    }
  }

  return planConsumoVenta({ lineas, esDeposito });
}

// ── PRIMERO EL STOCK, DESPUÉS LA ESCALA (AUD-22) ─────────────────────────────
//
// Cuántas unidades de stock descuenta una línea depende de la escala de la
// ficha (`sueltos_por_unidad`) y, en un combo, de `ComboComponente.cantidad`.
// El cambio de escala convierte el stock, la ficha y los combos en UNA
// transacción, tomando antes las filas de `StockLocal` de todas las ubicaciones
// del producto (AUD-21). Si una venta leía la escala antes de tomar su fila,
// esperaba al cambio con el N viejo en la mano y descontaba 1 sobre un stock ya
// multiplicado por N: quedaba alto en N−1.
//
// Por eso la operación toma acá las filas de stock que va a tocar, y RECIÉN
// DESPUÉS lee la escala. Cuando consigue la fila, el cambio de escala o ya
// confirmó —y la lectura ve el N nuevo junto con el stock convertido— o todavía
// no tomó esa fila —y va a esperar a que esta operación termine, para convertir
// lo que quedó—. En los dos casos escala y stock son del mismo momento.
//
// Sin abrazo mortal: es el mismo bloqueo que ya toma `aplicarConsumoStock`, en
// su mismo orden (`productoId` ascendente), solo que antes de leer. No se toma
// la ficha: la venta no la necesita para escribir —inserta detalles que la
// referencian, KEY SHARE, compatible con el FOR NO KEY UPDATE del cambio— y
// tomarla con otro bloqueo abriría un ciclo con quien ya tiene el stock y quiere
// tocar la ficha. Y entre el cambio y la operación hay a lo sumo UNA fila en
// común —el cambio es un producto en todas sus ubicaciones; la operación, una
// ubicación con varios productos—, así que el orden distinto de cada uno
// (por id el cambio, por producto la venta) no puede cerrar un ciclo.
//
// Las filas: el producto de cada línea en esta ubicación y, si es combo, sus
// componentes; más `productoLocalIds` que el que llama ya conozca (la
// corrección: los de la venta original, cuyo combo pudo cambiar de
// composición). Todas en UN solo orden: si una llegara después en otra tanda,
// el orden dejaría de ser ascendente. Una fila que no existe no se bloquea:
// tampoco hay stock que el cambio pueda convertir.
export async function bloquearStockDeLosProductos(tx, { localId, productoBaseIds = [], productoLocalIds = [] }) {
  const enteros = (xs) => [...new Set(xs.filter((x) => x != null).map(Number).filter(Number.isInteger))];
  const bases = enteros(productoBaseIds);
  const pls = bases.length
    ? await tx.productoLocal.findMany({
        where: { localId: Number(localId), baseId: { in: bases } },
        select: { id: true },
      })
    : [];
  const plIds = pls.map((p) => p.id);
  const componentes = plIds.length
    ? await tx.comboComponente.findMany({
        where: { comboProductoLocalId: { in: plIds } },
        select: { componenteProductoLocalId: true },
      })
    : [];
  const ids = enteros([...plIds, ...componentes.map((c) => c.componenteProductoLocalId), ...productoLocalIds]).sort((a, b) => a - b);
  if (ids.length === 0) return [];
  await tx.$queryRaw`
    SELECT id FROM "StockLocal"
    WHERE "localId" = ${Number(localId)} AND "productoId" = ANY(${ids})
    ORDER BY "productoId"
    FOR UPDATE
  `;
  return ids;
}

export async function aplicarConsumoStock(tx, { localId, consumoFisicoConsolidado, allowNegativeStock, aceptarInactivos = false }) {
  // Orden determinístico por productoLocalId ascendente → sin deadlock entre cajas.
  const ordenado = [...consumoFisicoConsolidado].sort((a, b) => a.productoLocalId - b.productoLocalId);
  let allowNegativeStockUsed = false;
  const descuentos = [];

  for (const c of ordenado) {
    const locked = await tx.$queryRaw`
      SELECT cantidad
      FROM "StockLocal"
      WHERE "localId" = ${localId}
        AND "productoId" = ${c.productoLocalId}
      FOR UPDATE
    `;
    // ── ¿SIGUE ACTIVO, AHORA QUE LA FILA DE STOCK ES NUESTRA? ──────────────
    //
    // `construirLineasComerciales` ya lo miró, pero sin bloqueo: una
    // unificación pudo apagar el duplicado entre esa lectura y esta. La
    // unificación toma esta misma fila con FOR UPDATE y apaga la ficha en su
    // transacción, así que hay dos órdenes y los dos terminan bien: si ella
    // llegó primero, esta lectura —que corre después de esperarla— ve la ficha
    // apagada y la venta se corta; si llegó la venta, la unificación espera y
    // pasa el stock que quedó. Se lee DESPUÉS del bloqueo y sin tomar uno nuevo
    // sobre la ficha: un bloqueo más, en otro orden, abriría un deadlock con
    // quien ya tiene el stock y quiere tocar la ficha.
    if (!aceptarInactivos) {
      const [fila] = await tx.$queryRaw`
        SELECT pl."activo" AS "activoLocal", b."activo" AS "activoFicha", b."id" AS "baseId", b."nombre" AS "nombre"
        FROM "ProductoLocal" pl JOIN "ProductoBase" b ON b."id" = pl."baseId"
        WHERE pl."id" = ${c.productoLocalId}
      `;
      if (!fila || fila.activoLocal !== true || fila.activoFicha !== true) {
        throw errProductoInactivo({ productoBaseId: fila?.baseId ?? c.productoBaseId, nombre: fila?.nombre ?? c.nombre });
      }
    }
    const stockActual =
      locked && Array.isArray(locked) && locked.length > 0 ? Number(locked[0].cantidad || 0) : 0;

    if (stockActual < c.cantidad) {
      if (!allowNegativeStock) {
        const e = new Error(
          `Stock insuficiente para ${c.nombre || "producto"}. Disponible: ${stockActual}, requerido: ${c.cantidad}`
        );
        e.status = 409;
        e.limitante = {
          productoLocalId: c.productoLocalId,
          productoBaseId: c.productoBaseId,
          nombre: c.nombre,
          disponible: stockActual,
          requerido: c.cantidad,
          fuentes: c.fuentes,
        };
        throw e;
      }
      allowNegativeStockUsed = true;
      console.log(
        "[POS venta con stock negativo consolidado] productoLocalId=%s localId=%s requerido=%s stockActual=%s",
        c.productoLocalId,
        localId,
        c.cantidad,
        stockActual
      );
    }

    // Una sola escritura por ProductoLocal (consumo ya consolidado).
    await tx.stockLocal.updateMany({
      where: { localId, productoId: c.productoLocalId },
      data: { cantidad: { decrement: c.cantidad } },
    });
    descuentos.push({ productoLocalId: c.productoLocalId, cantidad: c.cantidad });
  }

  return { allowNegativeStockUsed, descuentos };
}
