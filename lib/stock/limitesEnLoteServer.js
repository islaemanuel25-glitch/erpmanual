// lib/stock/limitesEnLoteServer.js
//
// LOS LÍMITES DE STOCK EN LOTE, CONTRA LA BASE (2026-12-09).
//
// Las reglas están en `limitesEnLote.js`. Acá se elige qué productos son, se
// arma su ítem —el mismo del listado de Stock (`mapStockItemLocal` /
// `mapStockItemDeposito`), que es lo que mira el modal de Límites—, se bloquea
// y se escribe, todo o nada, en una transacción con tope explícito.
//
// Cada producto deja, como el modal (`ajustar` con `modo: "limites"`), su fila
// de `AuditoriaStock` con acción LIMITES, y si no tenía fila de stock se crea en
// cero con el origen LIMITES_STOCK declarado. Además, la operación entera queda
// UNA vez en la Bitácora (`limites:N`), con antes y después de cada producto:
// es lo que lee el deshacer. No toca la cantidad, el Control de stock ni los
// máximos por categoría de "Stock alto" (`MaximoStockCategoria`).

import { registrarEnBitacora } from "@/lib/auditoria/interceptor";
import { buscarComoLaCaja } from "@/lib/productos/busquedaComoLaCaja";
import { crearFilaEnCero } from "@/lib/stock/filaDeStock";
import { declararOrigenDeStock, ORIGEN_STOCK } from "@/lib/stock/libro/libroStock";
import { mapStockItemDeposito, mapStockItemLocal } from "@/lib/stock/mapItem";
import { whereUniversoStock } from "@/lib/stock/universoStock";
import { includeItem } from "@/lib/stock/control/controlStockServer";
import {
  ACCION_BITACORA_DESHACER_LIMITES,
  ACCION_BITACORA_LIMITES,
  ENTIDAD_BITACORA_LIMITES,
  MAX_PRODUCTOS_LIMITES,
  MOTIVO_CAMBIO_LIMITES,
  OPCIONES_TX_LIMITES,
  cambioParaLaBitacora,
  idDeOperacionLimites,
  operacionDeLimites,
  planDeLimites,
  planDelDeshacer,
} from "@/lib/stock/limitesEnLote";

/** Lo que dice el modal cuando el grupo exige motivo para los límites. */
export const TEXTO_MOTIVO_LIMITES = "Motivo requerido para modificar límites de stock.";

const aNumero = (v) => (v === null || v === undefined ? null : Number(v));
const aIso = (d) => (d ? new Date(d).toISOString() : null);

async function laUbicacion(db, localId) {
  return db.local.findUnique({ where: { id: localId }, select: { id: true, nombre: true, es_deposito: true } });
}

/** ¿El grupo exige motivo para los límites? La misma lectura que `ajustar`. */
export async function exigeMotivoLimites(db, grupoId) {
  if (!grupoId) return false;
  const c = await db.configuracionGrupo.findUnique({ where: { grupoId }, select: { requireMotivoLimitesStock: true } });
  return c?.requireMotivoLimitesStock === true;
}

/**
 * QUÉ PRODUCTOS SON. Una sola forma por llamada: la lista (por productoId, el
 * baseId de las demás herramientas, cada uno con sus límites si los trae), una
 * categoría, o un texto buscado con el buscador de la caja (`buscarComoLaCaja`,
 * todos los que encuentra, en su orden). Solo los del universo de Stock de la
 * ubicación —lo que la pantalla lista—.
 *
 * @returns {Promise<{ error?: string, ids?: number[], porProducto?: Map, faltan?: number[] }>}
 */
async function seleccion(db, { localId, esDeposito, productos, categoriaId, texto }) {
  const formas = [productos?.length ? 1 : 0, categoriaId ? 1 : 0, texto ? 1 : 0].reduce((s, x) => s + x, 0);
  if (formas !== 1) return { error: "Elegí los productos de UNA forma: una lista de productoId, una categoriaId o un texto." };
  const universo = whereUniversoStock(localId, esDeposito);
  if (productos?.length) {
    const baseIds = [...new Set(productos.map((p) => Number(p.productoId)).filter((n) => Number.isInteger(n) && n > 0))];
    if (baseIds.length !== productos.length) return { error: "Cada producto va una sola vez, con su productoId." };
    const filas = await db.productoLocal.findMany({ where: { ...universo, baseId: { in: baseIds } }, select: { id: true, baseId: true } });
    const porBase = new Map(filas.map((f) => [f.baseId, f.id]));
    const porProducto = new Map(productos.map((p) => [porBase.get(Number(p.productoId)), p]));
    return { ids: filas.map((f) => f.id), porProducto, faltan: baseIds.filter((b) => !porBase.has(b)) };
  }
  if (categoriaId) {
    const filas = await db.productoLocal.findMany({ where: { ...universo, base: { ...universo.base, categoria_id: Number(categoriaId) } }, select: { id: true } });
    return { ids: filas.map((f) => f.id) };
  }
  const encontrados = await buscarComoLaCaja(db, { localId, q: String(texto) });
  const ids = encontrados.map((e) => e.id).filter(Boolean);
  const delUniverso = ids.length ? await db.productoLocal.findMany({ where: { ...universo, id: { in: ids } }, select: { id: true } }) : [];
  const dentro = new Set(delUniverso.map((f) => f.id));
  return { ids: ids.filter((id) => dentro.has(id)) };
}

/**
 * El ítem del listado de Stock de cada producto, en el orden pedido. Exportado:
 * consultar_control_stock del MCP lo usa para mostrar una diferencia en bultos
 * y sueltas con el mismo ítem que la tarjeta.
 */
export async function itemsDelStock(db, args) {
  return itemsDe(db, args);
}

async function itemsDe(db, { localId, esDeposito, ids }) {
  const filas = await db.productoLocal.findMany({ where: { id: { in: ids } }, include: includeItem(localId) });
  const porId = new Map(filas.map((pl) => [pl.id, esDeposito ? mapStockItemDeposito(pl, pl.base, pl.stock?.[0], localId) : mapStockItemLocal(pl, pl.base, pl.stock?.[0])]));
  return ids.map((id) => porId.get(id)).filter(Boolean);
}

/** Lo que el chat ve de cada producto del plan. */
const vistaDelProducto = (p) => {
  const { escritura, ...resto } = p;
  return resto;
};

/**
 * PREVISUALIZAR O APLICAR LÍMITES EN LOTE.
 *
 * Sin `aplicar` no escribe nada y devuelve la huella. Con `aplicar` y la huella
 * (`esperado`) vuelve a armar el plan adentro de la transacción, con las filas
 * bloqueadas, y escribe solo si es exactamente el mismo y no tiene rechazados.
 *
 * @returns {Promise<{ status:number, ok:boolean, ... }>}
 */
export async function configurarLimitesEnLote(db, { localId, grupoId, usuarioId, productos = null, categoriaId = null, texto = null, minimo, maximo, motivo = null, aplicar = false, esperado = null }) {
  const local = await laUbicacion(db, localId);
  if (!local) return { status: 404, ok: false, error: "No se cambió nada: la ubicación no existe." };
  const esDeposito = local.es_deposito === true;
  if (!grupoId) return { status: 409, ok: false, error: "No se cambió nada: no se pudo determinar el grupo de la ubicación, y sin eso no queda rastro de quién lo hizo." };
  if (aplicar && (await exigeMotivoLimites(db, grupoId)) && !String(motivo ?? "").trim()) {
    return { status: 400, ok: false, error: `No se cambió nada: ${TEXTO_MOTIVO_LIMITES}` };
  }

  const sel = await seleccion(db, { localId, esDeposito, productos, categoriaId, texto });
  if (sel.error) return { status: 400, ok: false, error: `No se cambió nada: ${sel.error}` };
  if (sel.faltan?.length) {
    return { status: 404, ok: false, error: `No se cambió nada: ${sel.faltan.length === 1 ? "el producto" : "los productos"} ${sel.faltan.join(", ")} no ${sel.faltan.length === 1 ? "está" : "están"} en el stock de ${local.nombre}.` };
  }
  if (!sel.ids.length) return { status: 404, ok: false, error: `No se cambió nada: ningún producto del stock de ${local.nombre} coincide con lo pedido.` };
  if (sel.ids.length > MAX_PRODUCTOS_LIMITES) {
    return { status: 400, ok: false, error: `No se cambió nada: son ${sel.ids.length} productos y el máximo por llamada es ${MAX_PRODUCTOS_LIMITES}. Achicá la selección.` };
  }
  const pedidosDe = (items) =>
    items.map((item) => {
      const propio = sel.porProducto?.get(item.id);
      return { item, minimo: propio?.minimo !== undefined ? propio.minimo : minimo, maximo: propio?.maximo !== undefined ? propio.maximo : maximo };
    });
  const vista = (plan) => ({
    ubicacion: { id: local.id, nombre: local.nombre, esDeposito },
    productos: plan.productos.map(vistaDelProducto),
    total: plan.productos.length,
    cambian: plan.cambian,
    rechazados: plan.rechazados,
  });

  if (!aplicar) {
    const plan = planDeLimites(pedidosDe(await itemsDe(db, { localId, esDeposito, ids: sel.ids })), { esDeposito });
    return { status: 200, ok: true, ...vista(plan), huella: plan.huella, sePuede: plan.rechazados === 0 && plan.productos.length > 0 };
  }

  return db.$transaction(async (tx) => {
    // 1 · Las filas que existen, bloqueadas en un orden fijo: una venta o un
    //     conteo del mismo producto espera, y dos lotes no se cruzan.
    await tx.$queryRaw`SELECT "id" FROM "StockLocal" WHERE "localId" = ${localId} AND "productoId" = ANY(${sel.ids}) ORDER BY "id" FOR UPDATE`;
    // 2 · El plan, otra vez, con lo que hay de verdad.
    const items = await itemsDe(tx, { localId, esDeposito, ids: sel.ids });
    const plan = planDeLimites(pedidosDe(items), { esDeposito });
    if (plan.rechazados || plan.huella !== esperado) {
      return { status: 409, ok: false, error: MOTIVO_CAMBIO_LIMITES, ...vista(plan) };
    }
    // 3 · Las que faltan, en cero, con su origen (el ALTA del Libro). Antes,
    //     la marca de "límites configurados" de las que existen: el deshacer
    //     la devuelve exactamente a ese valor.
    const filasAntes = await tx.stockLocal.findMany({ where: { localId, productoId: { in: sel.ids } }, select: { productoId: true, limitesConfiguradosAt: true } });
    const existentes = new Set(filasAntes.map((f) => f.productoId));
    const marcaAntes = new Map(filasAntes.map((f) => [f.productoId, aIso(f.limitesConfiguradosAt)]));
    const faltantes = plan.productos.filter((p) => !existentes.has(p.productoLocalId));
    if (faltantes.length) {
      await declararOrigenDeStock(tx, { origen: ORIGEN_STOCK.LIMITES_STOCK });
      for (const p of faltantes) await crearFilaEnCero(tx, localId, p.productoLocalId);
    }
    // 4 · Los límites. Lo que no vino quedó como estaba en `escritura`.
    const ahora = new Date();
    for (const p of plan.productos) {
      await tx.stockLocal.update({
        where: { localId_productoId: { localId, productoId: p.productoLocalId } },
        data: { stockMin: p.escritura.minimo, stockMax: p.escritura.maximo, ...(p.escritura.configura ? { limitesConfiguradosAt: ahora } : {}) },
      });
    }
    // 5 · El rastro de cada producto, como el modal, y la operación entera.
    await tx.auditoriaStock.createMany({
      data: plan.productos.map((p) => ({
        grupoId,
        localId,
        productoLocalId: p.productoLocalId,
        userId: usuarioId,
        accion: "LIMITES",
        stockMinAnterior: p.antes.minimo?.unidades ?? null,
        stockMinNuevo: p.escritura.minimo,
        stockMaxAnterior: p.antes.maximo?.unidades ?? null,
        stockMaxNuevo: p.escritura.maximo,
        motivo: motivo || null,
      })),
    });
    // En la Bitácora, cada producto cuyo estado cambió: los límites o la marca
    // (configurar un valor igual al que tenía igual sella la marca, como el modal).
    const marcaDe = (p) => {
      const antes = marcaAntes.get(p.productoLocalId) ?? null;
      return { antes, despues: p.escritura.configura ? aIso(ahora) : antes };
    };
    const cambiados = plan.productos.filter((p) => p.cambia || marcaDe(p).antes !== marcaDe(p).despues);
    const fila = await registrarEnBitacora(tx, {
      accion: ACCION_BITACORA_LIMITES,
      entidad: ENTIDAD_BITACORA_LIMITES,
      entidadId: localId,
      entidadNombre: `${local.nombre}: ${cambiados.length} producto(s)`,
      localId,
      grupoId,
      cambios: cambiados.map((p) => cambioParaLaBitacora(p, marcaDe(p))),
    });
    return { status: 200, ok: true, aplicado: true, operacion: operacionDeLimites(fila.id), ...vista(plan) };
  }, OPCIONES_TX_LIMITES);
}

/** La operación y lo que dejó, si es de esta empresa y esta ubicación. */
async function laOperacion(db, { grupoId, localId, operacion }) {
  const id = idDeOperacionLimites(operacion);
  const fila = id ? await db.auditoriaBitacora.findFirst({ where: { id, grupoId, localId, accion: ACCION_BITACORA_LIMITES }, select: { id: true, cambios: true } }) : null;
  if (!fila) return { error: `No hay ningún cambio de límites ${operacion} en esta ubicación. La operación es la que devolvió configurar_limites_stock (limites:N).` };
  const cambios = (Array.isArray(fila.cambios) ? fila.cambios : []).filter((c) => c?.entidad === "StockLocal" && c?.minimo && c?.maximo);
  return { fila, cambios };
}

async function filasDeHoy(db, localId, ids) {
  const filas = ids.length
    ? await db.stockLocal.findMany({ where: { localId, productoId: { in: ids } }, select: { productoId: true, stockMin: true, stockMax: true, limitesConfiguradosAt: true } })
    : [];
  return new Map(filas.map((f) => [f.productoId, { stockMin: aNumero(f.stockMin), stockMax: aNumero(f.stockMax), configurado: aIso(f.limitesConfiguradosAt) }]));
}

/**
 * DESHACER UN CAMBIO DE LÍMITES por su operación: cada producto vuelve a los
 * límites que tenía, salvo que alguien los haya cambiado después —ese no se
 * toca y se dice—. Mismo protocolo de dos pasos que configurar.
 */
export async function deshacerLimitesEnLote(db, { localId, grupoId, usuarioId, operacion, motivo = null, aplicar = false, esperado = null }) {
  const local = await laUbicacion(db, localId);
  if (!local) return { status: 404, ok: false, error: "No se cambió nada: la ubicación no existe." };
  const leer = async (dbx) => {
    const o = await laOperacion(dbx, { grupoId, localId, operacion });
    if (o.error) return o;
    const ids = o.cambios.map((c) => Number(c.id));
    return { ...o, plan: planDelDeshacer(o.cambios, await filasDeHoy(dbx, localId, ids)) };
  };
  const vista = (l) => ({
    ubicacion: { id: local.id, nombre: local.nombre },
    deshace: operacionDeLimites(l.fila.id),
    vuelven: l.plan.vuelven,
    noSeTocan: l.plan.noSeTocan,
  });

  if (!aplicar) {
    const l = await leer(db);
    if (l.error) return { status: 404, ok: false, error: `No se cambió nada: ${l.error}` };
    return { status: 200, ok: true, ...vista(l), huella: l.plan.huella, sePuede: l.plan.vuelven.length > 0 };
  }
  if ((await exigeMotivoLimites(db, grupoId)) && !String(motivo ?? "").trim()) {
    return { status: 400, ok: false, error: `No se cambió nada: ${TEXTO_MOTIVO_LIMITES}` };
  }
  return db.$transaction(async (tx) => {
    const o = await laOperacion(tx, { grupoId, localId, operacion });
    if (o.error) return { status: 404, ok: false, error: `No se cambió nada: ${o.error}` };
    const ids = o.cambios.map((c) => Number(c.id));
    await tx.$queryRaw`SELECT "id" FROM "StockLocal" WHERE "localId" = ${localId} AND "productoId" = ANY(${ids}) ORDER BY "id" FOR UPDATE`;
    const l = { ...o, plan: planDelDeshacer(o.cambios, await filasDeHoy(tx, localId, ids)) };
    if (!l.plan.vuelven.length || l.plan.huella !== esperado) return { status: 409, ok: false, error: MOTIVO_CAMBIO_LIMITES, ...vista(l) };
    for (const v of l.plan.vuelven) {
      const marca = "configurado" in v.a ? { limitesConfiguradosAt: v.a.configurado ? new Date(v.a.configurado) : null } : {};
      await tx.stockLocal.update({ where: { localId_productoId: { localId, productoId: v.productoLocalId } }, data: { stockMin: v.a.minimo, stockMax: v.a.maximo, ...marca } });
    }
    await tx.auditoriaStock.createMany({
      data: l.plan.vuelven.map((v) => ({
        grupoId,
        localId,
        productoLocalId: v.productoLocalId,
        userId: usuarioId,
        accion: "LIMITES",
        stockMinAnterior: v.de.minimo,
        stockMinNuevo: v.a.minimo,
        stockMaxAnterior: v.de.maximo,
        stockMaxNuevo: v.a.maximo,
        motivo: motivo || `Deshace ${operacionDeLimites(l.fila.id)}`,
      })),
    });
    const fila = await registrarEnBitacora(tx, {
      accion: ACCION_BITACORA_DESHACER_LIMITES,
      entidad: ENTIDAD_BITACORA_LIMITES,
      entidadId: localId,
      entidadNombre: `${local.nombre}: deshace ${operacionDeLimites(l.fila.id)}`,
      localId,
      grupoId,
      cambios: l.plan.vuelven.map((v) => ({
        entidad: "StockLocal",
        nombre: v.nombre,
        id: String(v.productoLocalId),
        deshace: operacionDeLimites(l.fila.id),
        minimo: { antes: v.de.minimo, despues: v.a.minimo },
        maximo: { antes: v.de.maximo, despues: v.a.maximo },
        ...("configurado" in v.a ? { configurado: { antes: v.de.configurado ?? null, despues: v.a.configurado ?? null } } : {}),
        campos: [
          { label: "Stock mínimo", antes: v.de.minimo == null ? null : String(v.de.minimo), despues: v.a.minimo == null ? null : String(v.a.minimo) },
          { label: "Stock máximo", antes: v.de.maximo == null ? null : String(v.de.maximo), despues: v.a.maximo == null ? null : String(v.a.maximo) },
        ],
      })),
    });
    return { status: 200, ok: true, aplicado: true, operacion: operacionDeLimites(fila.id), ...vista(l) };
  }, OPCIONES_TX_LIMITES);
}
