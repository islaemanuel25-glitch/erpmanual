// ESCRIBIR EN LA BASE LO QUE EL PAPEL DICTÓ.
//
// La decisión —qué línea de pedido hace falta, con qué cantidad y en qué
// escala— vive en `pedidoDesdeFactura`, que es puro y tiene sus candados. Acá
// están los datos que esa decisión necesita y la escritura, que es lo que no se
// puede probar sin Postgres.
//
// ── POR QUÉ ES IDEMPOTENTE, Y NO UN "CREAR SI NO HAY" ─────────────────────
//
// Volver a leer un comprobante BORRA sus líneas y las escribe de nuevo, así que
// se pierden `productoLocalId` y `pedidoDetalleId`. Si esto solo corriera la
// primera vez, un relectura dejaría el pedido con sus líneas y las del papel
// sin atar a ninguna: la pantalla mostraría todo sin vincular y el cierre no
// tendría dónde escribir. Corre después de cada lectura y vuelve a atar.
//
// Y NO BORRA NADA. Un pedido nacido de una factura puede recibir una segunda
// hoja del mismo papel; borrar lo que la hoja anterior sembró sería perder la
// mitad de la mercadería. Agrega, ata, y rehace la línea que quedó como foto
// de un producto que cambió después de sembrarse (`lineaSembradaQueRehacer`,
// Nutrisur #491): nunca una que ya se contó o sobre la que se aceptó un precio.
//
// ── EL PRECIO QUE SE GUARDA ES EL INTERNO DEL ERP ─────────────────────────
//
// `precio_costo` del producto, no el de la factura. De eso depende que la
// comparación de precio tenga dos lados distintos y que la ganancia del
// depósito sea un número y no cero. Está explicado largo en `pedidoDesdeFactura`.

import {
  analizarLineas,
  aplanarDetalles,
  cargarContexto,
  vinculadasDeTodos,
} from "@/lib/compras-proveedor/comprobante/analisisDeComprobante";
import { leerElRegaloComoElPago } from "@/lib/compras-proveedor/comprobante/leerElRegaloComoElPago";
import {
  lineaSembradaQueRehacer,
  loQueHayQueSembrar,
  resumenDeLaSiembra,
} from "@/lib/compras-proveedor/pedidoDesdeFactura";
import { costoParaUnidad } from "@/lib/compras-proveedor/importacion/merge";
import { RENGLON_VIGENTE } from "@/lib/compras-proveedor/recepcion/renglonDividido";

/** El mismo `select` de líneas que usa la conciliación: una sola forma. */
const SELECT_LINEAS = {
  id: true, orden: true, textoCrudo: true, codigoProveedor: true, cantidad: true,
  netoUnitario: true, subtotalImpreso: true, internoUnitario: true,
  pesoKg: true, bonificacionPct: true, ivaPct: true,
  // Lo que interpretó el modelo: con él se analiza el precio y se sabe si un
  // renglón es envase. Sin esto la siembra costearía distinto que la pantalla.
  costoFinalRenglon: true, enQueViene: true, tipoRenglon: true, descuentoAplicaA: true,
  productoLocalId: true, pedidoDetalleId: true, precioPedidoPrevio: true,
  revisadoEnRecepcion: true, revisadoEnRecepcionAt: true,
  // Por unidad o por bulto, cuando alguien ya lo eligió: la pantalla lo usa
  // para leer el papel y la siembra tiene que leerlo igual, o dicta otra escala.
  unidadElegida: true,
};

/** Lo que la siembra lee de cada papel del pedido. */
const SELECT_COMPROBANTE = {
  id: true, estado: true, tipo: true, puntoVenta: true, numero: true, fecha: true,
  confirmadoEn: true, imagenBorradaEn: true, leidoEn: true, recetaUsada: true,
  proveedor: {
    select: { id: true, nombre: true, umbralRevisarPct: true, umbralSospechaBajaPct: true },
  },
  // Sin el original de un renglón dividido: siembran sus partes, cada una
  // con su producto. Con él, la mercadería entraría dos veces.
  lineas: { where: RENGLON_VIGENTE, orderBy: { orden: "asc" }, select: SELECT_LINEAS },
};

/** Lo que la siembra lee de cada línea del pedido. */
const SELECT_DETALLE = {
  id: true, cantidad: true, precioCosto: true, cantidadRecibida: true, unidad: true,
  // Lo que dice que alguien ya contó: una línea así no se rehace.
  unidadesFisicas: true, kgRecibidos: true,
  producto: { select: { baseId: true, base: { select: { id: true, nombre: true, factor_pack: true, modoCompraProveedor: true } } } },
};

/**
 * Arma las líneas del pedido con lo que el papel trajo.
 *
 * @returns `{ ok, motivo?, ...resumen }`. Nunca tira: el que la llama está
 *          terminando de guardar una lectura que ya costó una llamada de IA, y
 *          perderla por esto sería cambiar un problema por uno peor.
 */
export async function sembrarPedidoDesdeFactura(prisma, { pedidoId, grupoId, localId } = {}) {
  const pedido = await prisma.pedidoProveedor.findFirst({
    where: { id: Number(pedidoId), grupoId },
    select: { id: true, estado: true, proveedorId: true, nacidoDeFactura: true },
  });
  if (!pedido) return { ok: false, motivo: "NO_EXISTE" };
  // Un pedido normal NO se toca: sus líneas las eligió una persona y el papel
  // no puede agregarle productos por su cuenta.
  if (!pedido.nacidoDeFactura) return { ok: false, motivo: "NO_NACIO_DE_FACTURA" };
  // Cerrado ya movió stock. Sembrar acá agregaría mercadería después del hecho.
  if (pedido.estado !== "ENVIADO") return { ok: false, motivo: `ESTADO_${pedido.estado}` };

  const { comprobantes, detalles } = await loQueLeeLaSiembra(prisma, { pedidoId: pedido.id, grupoId });
  if (!comprobantes.length) return { ok: true, productos: 0, vincularonSolas: 0, sinVincular: 0, renglones: 0 };

  const { resumen, cambios } = await loQueDecideLaSiembra(prisma, { pedido, grupoId, localId, comprobantes, detalles });
  if (!cambios) return { ok: true, ...resumen };

  const creados = await prisma.$transaction((tx) => escribirLaSiembra(tx, cambios));

  return { ok: true, ...resumen, atadas: creados };
}

/**
 * LOS PAPELES Y LAS LÍNEAS DEL PEDIDO, con la forma que la siembra lee. Lo usan
 * la siembra y el reproceso del macheo (`reprocesarMacheo.js`).
 *
 * @param db  el cliente o una transacción
 */
export async function loQueLeeLaSiembra(db, { pedidoId, grupoId }) {
  const comprobantes = await db.comprobanteProveedor.findMany({
    where: { grupoId, pedidoId: Number(pedidoId), estado: { not: "ANULADO" } },
    orderBy: { createdAt: "asc" },
    select: SELECT_COMPROBANTE,
  });
  const detalles = comprobantes.length
    ? await db.pedidoProveedorDetalle.findMany({ where: { pedidoId: Number(pedidoId) }, select: SELECT_DETALLE })
    : [];
  return { comprobantes, detalles };
}

/**
 * ── LA ESCRITURA: LO QUE SE DECIDIÓ, TAL CUAL ─────────────────────────────
 *
 * Qué se crea, qué se rehace y qué renglón se ata lo decidió
 * `cambiosDeLaSiembra`, que es puro y es el mismo que usa la vista previa de
 * dividir un renglón. Acá solo se escribe. La usan la siembra y el reproceso
 * del macheo, adentro de su transacción.
 *
 * @returns cuántos renglones del papel quedaron atados
 */
export async function escribirLaSiembra(tx, cambios) {
  const detallePorBase = new Map(cambios.enlazar);
  for (const c of cambios.crear) {
    const creado = await tx.pedidoProveedorDetalle.create({ data: c.data, select: { id: true } });
    detallePorBase.set(c.productoBaseId, creado.id);
  }
  for (const r of cambios.rehacer) {
    await tx.pedidoProveedorDetalle.update({ where: { id: r.detalleId }, data: r.data });
  }
  let atadas = 0;
  for (const a of cambios.atar) {
    await tx.comprobanteLinea.update({
      where: { id: a.lineaId },
      data: { productoLocalId: a.productoLocalId, pedidoDetalleId: detallePorBase.get(a.productoBaseId) },
    });
    atadas += 1;
  }
  return atadas;
}

/**
 * LO QUE LA SIEMBRA DECIDE, SIN ESCRIBIR: lee lo que la decisión necesita
 * (contexto, vínculos, productos de la ubicación) y devuelve los cambios.
 *
 * `comprobantes` y `detalles` vienen con la forma de `SELECT_COMPROBANTE` y
 * `SELECT_DETALLE` (con más campos también sirve: se recortan a esa forma, para
 * que la decisión no vea nada que la siembra real no lee). Lo usan la siembra y
 * la vista previa de dividir un renglón (`simularDivision`), que pasa los
 * papeles y las líneas del pedido como QUEDARÍAN.
 *
 * @returns `{ resumen, cambios }`, con `cambios` en null si no hay nada que hacer.
 */
export async function loQueDecideLaSiembra(prisma, { pedido, grupoId, localId, comprobantes: crudos, detalles: detallesCrudos }) {
  const comprobantes = (crudos ?? []).map((c) => segunElSelect(SELECT_COMPROBANTE, c));
  const detalles = (detallesCrudos ?? []).map((d) => segunElSelect(SELECT_DETALLE, d));
  const detallesPlanos = aplanarDetalles(detalles);

  // LA MISMA CASCADA QUE LA PANTALLA. No se busca nada acá: se analiza con la
  // función que ya decide a qué producto corresponde cada renglón.
  const contexto = await cargarContexto(prisma, {
    grupoId,
    localId,
    proveedorId: pedido.proveedorId,
  });
  const porProductoLocal = await vinculadasDeTodos(prisma, comprobantes);
  // Y el regalo, leído como el pago de su producto, con la misma función que la
  // conciliación: si no, la línea nace con otra cantidad que la que se recibe.
  const analizadas = leerElRegaloComoElPago(
    comprobantes.map((c) => ({ ...c, lineas: analizarLineas({ comprobante: c, contexto, detallesPlanos, porProductoLocal }) })),
    { factorDe: (baseId) => contexto.datosPorBase?.get?.(baseId)?.factor_pack ?? null }
  ).flatMap((c) => c.lineas);

  const plan = loQueHayQueSembrar({ filas: analizadas, detalles: detallesPlanos });
  const resumen = resumenDeLaSiembra(plan);
  if (!plan.aCrear.length && !plan.aEnlazar.length) return { resumen, cambios: null, analizadas, localPorBase: new Map() };

  // El producto de esta ubicación, y su costo interno. Un combo no se compra:
  // es el mismo criterio que usa la ruta de crear un pedido.
  const bases = [
    ...new Set([...plan.aCrear.map((c) => c.productoBaseId), ...plan.aEnlazar.map((e) => e.productoBaseId)]),
  ];
  const locales = await prisma.productoLocal.findMany({
    where: { baseId: { in: bases }, localId: Number(localId), activo: true },
    select: {
      id: true,
      baseId: true,
      base: {
        select: {
          id: true, precio_costo: true, es_combo: true,
          // LA FICHA, entera: es lo que la regla única de unidades lee para
          // saber si el producto es un pack. Sin `factor_pack` la siembra no se
          // enteraba, y una línea por unidad salía al costo del bulto —$38.400
          // en vez de $3.200— (2026-11-04).
          factor_pack: true, unidad_medida: true, modoCompraProveedor: true, sueltos_por_unidad: true,
        },
      },
    },
  });
  const localPorBase = new Map(
    locales.filter((pl) => pl.base?.es_combo !== true).map((pl) => [pl.baseId, pl])
  );

  return { resumen, cambios: cambiosDeLaSiembra({ pedidoId: pedido.id, comprobantes, detalles, analizadas, plan, localPorBase }), analizadas, localPorBase };
}

/**
 * QUÉ ESCRIBE LA SIEMBRA, SIN ESCRIBIRLO. Puro.
 *
 * @returns `{ enlazar, crear, rehacer, atar }`:
 *   - `enlazar`: `[productoBaseId, detalleId]` de las líneas del pedido que ya están;
 *   - `crear`: `[{ productoBaseId, data }]`, la línea nueva de cada producto;
 *   - `rehacer`: `[{ detalleId, data }]`, la línea que quedó como foto vieja;
 *   - `atar`: `[{ lineaId, productoLocalId, productoBaseId }]`, cada renglón del
 *     papel con su producto y la línea de su producto (la creada gana a la que estaba).
 */
export function cambiosDeLaSiembra({ pedidoId, comprobantes, detalles, analizadas, plan, localPorBase }) {
  const enlazar = plan.aEnlazar.map((e) => [e.productoBaseId, e.detalleId]);
  const crear = [];
  for (const c of plan.aCrear) {
    const pl = localPorBase.get(c.productoBaseId);
    if (!pl) continue; // No está en esta ubicación: la línea queda sin atar.
    crear.push({
      productoBaseId: c.productoBaseId,
      data: {
          pedidoId,
          productoLocalId: pl.id,
          cantidad: c.cantidad,
          unidad: c.unidad,
          // El precio interno del ERP. Si el producto no tiene costo cargado
          // queda en null, que es lo que ya significa "no hay con qué comparar"
          // en toda la pantalla — no se pone el de la factura.
          //
          // ── Y EN LA UNIDAD EN QUE QUEDA LA LÍNEA ─────────────────────────
          //
          // `precio_costo` de un producto PACK está POR BULTO, y acá la unidad
          // la decide el papel: `pedidoDesdeFactura` pone UNIDAD cuando no pudo
          // resolverla. Sin convertir, la línea queda con la cantidad en
          // sueltas y el precio en packs — que es el defecto que dejó al
          // renglón de las hamburguesas del #242 en 90 × $61.703.
          //
          // `costoParaUnidad` es la misma función que usa la importación desde
          // archivo, y sabe además que un fiambre o un producto por kilo NO se
          // divide por el pack.
          precioCosto: costoParaUnidad({
            costoMaestro: pl.base?.precio_costo ?? null,
            unidad: c.unidad,
            producto: pl.base,
          }),
      },
    });
  }

    // ── LA LÍNEA QUE QUEDÓ COMO FOTO VIEJA SE REHACE ──────────────────────
    //
    // Con la MISMA cuenta de precio que la creación de arriba —`costoParaUnidad`
    // sobre el costo de hoy—, así una línea rehecha y una recién creada no
    // pueden diferir. Una sobre la que ya se aceptó precio no se toca: su
    // `precioPedidoPrevio` lo dice, en cualquier renglón del papel que la apunte.
    const conPrecioAceptado = new Set(
      comprobantes
        .flatMap((c) => c.lineas ?? [])
        .filter((l) => l.pedidoDetalleId != null && l.precioPedidoPrevio != null)
        .map((l) => l.pedidoDetalleId)
    );
    const rehacer = [];
    const detallePorId = new Map(detalles.map((d) => [d.id, d]));
    for (const d of plan.dictadoDeLasExistentes ?? []) {
      const detalle = detallePorId.get(d.detalleId);
      const pl = localPorBase.get(d.productoBaseId);
      if (!detalle || !pl) continue;
      const costoMaestro = pl.base?.precio_costo ?? null;
      const data = lineaSembradaQueRehacer({
        detalle,
        dictado: d,
        precioEnSuUnidad: costoParaUnidad({ costoMaestro, unidad: detalle.unidad, producto: pl.base }),
        precioDictado: costoParaUnidad({ costoMaestro, unidad: d.unidad, producto: pl.base }),
        base: pl.base,
        conPrecioAceptado: conPrecioAceptado.has(detalle.id),
      });
      if (data) rehacer.push({ detalleId: detalle.id, data });
    }

    // Y las líneas del papel quedan atadas: `productoLocalId` es lo que hace
    // que la pantalla la muestre vinculada, y `pedidoDetalleId` lo que permite
    // aceptar un precio y recibirla. La línea creada para un producto gana a la
    // que ya estaba; con una creada, el renglón nunca está atado a ella todavía.
    const enlazadaPorBase = new Map(enlazar);
    const creadaPorBase = new Set(crear.map((c) => c.productoBaseId));
    const atar = [];
    for (const f of analizadas) {
      const base = f?.productoBaseId ?? null;
      if (base == null) continue;
      const creada = creadaPorBase.has(base);
      const detalleId = creada ? null : enlazadaPorBase.get(base) ?? null;
      const pl = localPorBase.get(base);
      if ((!creada && detalleId == null) || !pl) continue;
      if (!creada && f.productoLocalId === pl.id && f.pedidoDetalleId === detalleId) continue;
      atar.push({ lineaId: f.id, productoLocalId: pl.id, productoBaseId: base });
    }
    return { enlazar, crear, rehacer, atar };
}

/** Recorta una fila a la forma de un `select` de Prisma: ni un campo más. */
function segunElSelect(select, fila) {
  if (fila == null || typeof fila !== "object") return fila;
  const fuera = {};
  for (const [k, v] of Object.entries(select)) {
    if (!(k in fila)) continue;
    if (v === true) fuera[k] = fila[k];
    else if (Array.isArray(fila[k])) fuera[k] = fila[k].map((x) => segunElSelect(v.select, x));
    else fuera[k] = segunElSelect(v.select, fila[k]);
  }
  return fuera;
}
