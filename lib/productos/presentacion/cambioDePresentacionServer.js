// lib/productos/presentacion/cambioDePresentacionServer.js
//
// LEER, CAMBIAR Y DESHACER LA PRESENTACIÓN DE PRODUCTOS, CONTRA LA BASE
// (2026-12-08). Lo que se decide está en `cambioDePresentacion.js` (puro); acá
// se arma la foto, se escribe en UNA transacción por llamada y se anota en la
// Bitácora en esa misma transacción, con el antes y el después de cada fila
// escrita: eso es lo que lee el deshacer.
//
// ── EL ESTADO EXACTO ───────────────────────────────────────────────────────
//
// Previsualizar y aplicar corren el MISMO plan. Al aplicar, adentro de la
// transacción y con la ficha, las ubicaciones y el stock de los productos
// bloqueados (`FOR UPDATE`), se vuelve a planificar sobre la foto de ese
// momento y se compara la huella: si cambió una venta, un costo, un documento
// abierto, no se aplica nada.
//
// ── LO QUE NO SE TOCA ──────────────────────────────────────────────────────
//
// Ventas, compras, transferencias, pedidos y movimientos: ninguno. El stock se
// escribe SOLO en una corrección que conserva los bultos, y queda en el libro
// de stock con su propio origen (CAMBIO_PRESENTACION), que no es entrada,
// salida ni diferencia de conteo. Costos y precios se escriben con los
// orígenes del cambio de presentación: el Libro de Costos y la historia de
// precios los registran con la operación `presentacion:<uuid>`.

import { randomUUID } from "node:crypto";

import { registrarEnBitacora } from "@/lib/auditoria/interceptor";
import { getDepositoIdDeGrupo } from "@/lib/visibilidad";
import { declararOrigenDeStock, ORIGEN_STOCK } from "@/lib/stock/libro/libroStock";
import { declararOrigenDeCosto, ORIGEN_COSTO } from "@/lib/precios/origenDeCosto";
import { declararContextoDePrecio, ORIGEN_PRECIO } from "@/lib/precios/contextoDePrecio";
import { ESTADOS_CON_TRANSITO } from "@/lib/productos/cambioDeEscala";
import { ESTADO_PEDIDO, sinCancelados } from "@/lib/pedidos/estados";
import { puedeEditarBaseProducto } from "@/lib/productos/propiedadCosto";
import {
  AL_DESHACER,
  TEXTO_PRESENTACION,
  cambiosParaLaBitacora,
  huellaDelDeshacerPresentacion,
  planDeDeshacerPresentacion,
  planificarCambioDePresentacion,
} from "./cambioDePresentacion.js";

export const ACCION_CAMBIAR = "producto.presentacion.cambiar";
export const ACCION_DESHACER = "producto.presentacion.deshacer";
export const ENTIDAD_BITACORA = "Presentación de producto";
/** Cómo se nombra un cambio para deshacerlo: la fila de la Bitácora. */
export const PREFIJO_OPERACION = "presentacion:";
export const operacionDe = (bitacoraId) => `${PREFIJO_OPERACION}${bitacoraId}`;
/** La operación de la historia de precios y del Libro de Costos de una escritura. */
export const operacionDePrecioNueva = () => `${PREFIJO_OPERACION}${randomUUID()}`;

/** Los pedidos al depósito que todavía pueden cambiar. */
export const ESTADOS_PEDIDO_DEPOSITO_ABIERTOS = Object.freeze([
  ESTADO_PEDIDO.BORRADOR,
  ESTADO_PEDIDO.PREPARANDO,
  ESTADO_PEDIDO.SOLICITADO,
  ESTADO_PEDIDO.ENVIANDO,
]);
/** Los pedidos a proveedor que todavía no se recibieron ni se anularon. */
export const ESTADOS_PEDIDO_PROVEEDOR_CERRADOS = Object.freeze(["RECIBIDO", "ANULADO"]);

export const MOTIVO_CAMBIO =
  "La ficha, el stock o un documento abierto de algún producto cambió desde la previsualización. No se aplicó nada: previsualizá de nuevo.";

const SELECT_BASE = {
  id: true,
  nombre: true,
  grupoId: true,
  unidad_medida: true,
  factor_pack: true,
  sueltos_por_unidad: true,
  precio_costo: true,
  precio_venta: true,
  margen: true,
  redondeo_100: true,
  creadoEnLocalId: true,
  es_combo: true,
};

const n = (v) => (v === null || v === undefined ? null : Number(v));

/**
 * Los documentos abiertos que nombran a las ubicaciones del producto. La usa
 * también la unificación de productos (`unificacionServer.js`): son los mismos
 * pendientes que la frenan.
 */
export async function documentosAbiertos(db, { plIds, localIds }) {
  if (!plIds.length) return new Map();
  const [transferencias, pedidosDeposito, pedidosProveedor, lineasComprobante, ventasEnEspera, controles] = await Promise.all([
    db.transferenciaDetalle.findMany({
      where: { productoId: { in: plIds }, transferencia: { estado: { in: [...ESTADOS_CON_TRANSITO] } } },
      select: {
        productoId: true,
        presentacionEnvio: true,
        transferencia: { select: { id: true, estado: true, origen: { select: { nombre: true } }, destino: { select: { nombre: true } } } },
      },
    }),
    db.posTransferenciaDetalle.findMany({
      where: {
        OR: [{ productoId: { in: plIds } }, { reemplazoProductoId: { in: plIds } }],
        // Los abiertos ya no incluyen a los cancelados; el filtro único va
        // igual, escrito en la llamada (lib/pedidos/sinCancelados.test.mjs).
        pos: sinCancelados({ estado: { in: [...ESTADOS_PEDIDO_DEPOSITO_ABIERTOS] } }),
      },
      select: { productoId: true, reemplazoProductoId: true, pos: { select: { id: true, estado: true, origen: { select: { nombre: true } } } } },
    }),
    db.pedidoProveedorDetalle.findMany({
      where: { productoLocalId: { in: plIds }, pedido: { estado: { notIn: [...ESTADOS_PEDIDO_PROVEEDOR_CERRADOS] } } },
      select: { productoLocalId: true, pedido: { select: { id: true, estado: true } } },
    }),
    db.comprobanteLinea.findMany({
      where: { productoLocalId: { in: plIds }, comprobante: { pedidoId: { not: null } } },
      select: { productoLocalId: true, comprobante: { select: { id: true, pedidoId: true, estado: true } } },
    }),
    db.ventaEnEsperaRenglon.findMany({
      where: { productoLocalId: { in: plIds } },
      select: { productoLocalId: true, venta: { select: { id: true, localId: true } } },
    }),
    db.controlStock.findMany({ where: { estado: "ABIERTO", localId: { in: localIds } }, select: { id: true, localId: true, estado: true, local: { select: { nombre: true } } } }),
  ]);
  // Una recepción preparada es un comprobante de un pedido que todavía no se recibió.
  const pedidoIds = [...new Set(lineasComprobante.map((l) => l.comprobante.pedidoId))];
  const pedidos = pedidoIds.length ? await db.pedidoProveedor.findMany({ where: { id: { in: pedidoIds } }, select: { id: true, estado: true } }) : [];
  const abierto = new Set(pedidos.filter((p) => !ESTADOS_PEDIDO_PROVEEDOR_CERRADOS.includes(p.estado)).map((p) => p.id));
  const nombresLocales = new Map(
    (await db.local.findMany({ where: { id: { in: [...new Set(ventasEnEspera.map((v) => v.venta.localId))] } }, select: { id: true, nombre: true } })).map((l) => [l.id, l.nombre])
  );
  return {
    transferencias,
    pedidosDeposito,
    pedidosProveedor,
    recepciones: lineasComprobante.filter((l) => abierto.has(l.comprobante.pedidoId)),
    ventasEnEspera: ventasEnEspera.map((v) => ({ ...v, local: nombresLocales.get(v.venta.localId) ?? `local #${v.venta.localId}` })),
    controles,
  };
}

/** Sin repetidos, por id. */
const unicosPorId = (xs) => [...new Map(xs.map((x) => [x.id, x])).values()].sort((a, b) => a.id - b.id);

/** LA FOTO de los productos pedidos DE LA EMPRESA: ficha, ubicaciones, stock y documentos abiertos. */
export async function foto(db, { grupoId, ids }) {
  const unicos = [...new Set(ids.map(Number).filter((x) => Number.isInteger(x) && x > 0))];
  const productos = new Map();
  if (!unicos.length) return productos;
  const bases = await db.productoBase.findMany({ where: { grupoId, id: { in: unicos } }, select: SELECT_BASE, orderBy: { id: "asc" } });
  if (!bases.length) return productos;
  const pls = await db.productoLocal.findMany({
    where: { baseId: { in: bases.map((b) => b.id) } },
    select: {
      id: true,
      baseId: true,
      localId: true,
      precio_costo: true,
      precio_venta: true,
      margen: true,
      reglaPrecio: true,
      recargoFijoUnidad: true,
      local: { select: { nombre: true, es_deposito: true } },
    },
    orderBy: { id: "asc" },
  });
  const plIds = pls.map((p) => p.id);
  const stocks = plIds.length
    ? await db.stockLocal.findMany({ where: { productoId: { in: plIds } }, select: { id: true, productoId: true, localId: true, cantidad: true, enTransito: true }, orderBy: { id: "asc" } })
    : [];
  const docs = await documentosAbiertos(db, { plIds, localIds: [...new Set(pls.map((p) => p.localId))] });

  for (const b of bases) {
    const suyos = pls.filter((p) => p.baseId === b.id);
    const ids = new Set(suyos.map((p) => p.id));
    const locales = new Set(suyos.map((p) => p.localId));
    const nombreDe = (plId) => suyos.find((p) => p.id === plId)?.local?.nombre ?? null;
    productos.set(b.id, {
      base: {
        ...b,
        factor_pack: n(b.factor_pack),
        sueltos_por_unidad: n(b.sueltos_por_unidad),
        precio_costo: n(b.precio_costo),
        precio_venta: n(b.precio_venta),
        margen: n(b.margen),
      },
      ubicaciones: suyos.map((p) => {
        const s = stocks.find((x) => x.productoId === p.id);
        return {
          localId: p.localId,
          local: p.local?.nombre ?? `local #${p.localId}`,
          esDeposito: !!p.local?.es_deposito,
          pl: {
            id: p.id,
            precio_costo: n(p.precio_costo),
            precio_venta: n(p.precio_venta),
            margen: n(p.margen),
            reglaPrecio: p.reglaPrecio,
            recargoFijoUnidad: n(p.recargoFijoUnidad),
          },
          stock: s ? { id: s.id, cantidad: n(s.cantidad), enTransito: n(s.enTransito) } : null,
        };
      }),
      documentos: {
        transferencias: unicosPorId(
          docs.transferencias
            .filter((d) => ids.has(d.productoId))
            .map((d) => ({ id: d.transferencia.id, estado: d.transferencia.estado, origen: d.transferencia.origen?.nombre, destino: d.transferencia.destino?.nombre, congelada: d.presentacionEnvio != null }))
        ),
        pedidosDeposito: unicosPorId(
          docs.pedidosDeposito
            .filter((d) => ids.has(d.productoId) || ids.has(d.reemplazoProductoId))
            .map((d) => ({ id: d.pos.id, estado: d.pos.estado, local: d.pos.origen?.nombre ?? null }))
        ),
        pedidosProveedor: unicosPorId(docs.pedidosProveedor.filter((d) => ids.has(d.productoLocalId)).map((d) => ({ id: d.pedido.id, estado: d.pedido.estado }))),
        recepciones: unicosPorId(
          docs.recepciones.filter((d) => ids.has(d.productoLocalId)).map((d) => ({ id: d.comprobante.id, pedidoId: d.comprobante.pedidoId, estado: d.comprobante.estado }))
        ),
        ventasEnEspera: unicosPorId(docs.ventasEnEspera.filter((d) => ids.has(d.productoLocalId)).map((d) => ({ id: d.venta.id, local: d.local }))),
        controlesAbiertos: unicosPorId(docs.controles.filter((c) => locales.has(c.localId)).map((c) => ({ id: c.id, estado: c.estado, local: c.local?.nombre ?? nombreDe(c.localId) }))),
      },
    });
  }
  return productos;
}

/** Bloquea la ficha, las ubicaciones y el stock de los productos hasta el final de la transacción. */
async function bloquear(tx, { grupoId, ids }) {
  if (!ids.length) return;
  await tx.$queryRaw`SELECT "id" FROM "ProductoBase" WHERE "grupoId" = ${grupoId} AND "id" = ANY(${ids}::int[]) ORDER BY "id" FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "ProductoLocal" WHERE "baseId" = ANY(${ids}::int[]) ORDER BY "id" FOR UPDATE`;
  await tx.$queryRaw`SELECT s."id" FROM "StockLocal" s JOIN "ProductoLocal" p ON p."id" = s."productoId" WHERE p."baseId" = ANY(${ids}::int[]) ORDER BY s."id" FOR UPDATE OF s`;
}

/**
 * LA ÚNICA ESCRITURA de un cambio de presentación, para cambiar y para
 * deshacer: la ficha, las ubicaciones cuyo costo o precio cambia y el stock
 * que se ajusta. Declara antes los tres orígenes, con la referencia del
 * producto: los triggers del Libro de Costos, de la historia de precios y del
 * libro de stock los leen en cada fila.
 */
async function escribirPresentacion(tx, { productoId, base, locales = [], stocks = [], operacionDePrecio, usuarioId }) {
  await declararOrigenDeCosto(tx, { origen: ORIGEN_COSTO.CAMBIO_PRESENTACION, referencia: productoId });
  await declararContextoDePrecio(tx, { origen: ORIGEN_PRECIO.CAMBIO_PRESENTACION, operacion: operacionDePrecio, usuarioId });
  await declararOrigenDeStock(tx, { origen: ORIGEN_STOCK.CAMBIO_PRESENTACION, referencia: String(productoId) });
  await tx.productoBase.update({
    where: { id: productoId },
    data: { unidad_medida: base.unidad_medida, factor_pack: base.factor_pack, precio_costo: base.precio_costo, precio_venta: base.precio_venta },
  });
  for (const l of locales) {
    await tx.productoLocal.update({ where: { id: l.id }, data: { precio_costo: l.precio_costo, precio_venta: l.precio_venta } });
  }
  for (const s of stocks) await tx.stockLocal.update({ where: { id: s.id }, data: { cantidad: s.cantidad } });
}

/** Lo que devuelve un plan para mostrar, sin el estado interno. */
const vistaDelPlan = (plan) => ({ pasos: plan.pasos, bloqueadas: plan.bloqueadas });

/**
 * Previsualiza (`aplicar` false) o aplica un cambio de presentación.
 *
 * @returns `{ status, ok, plan, pasos, ...}`: al previsualizar, la huella; al
 *          aplicar, la operación de la Bitácora (`presentacion:N`).
 */
export async function cambiarPresentacion(db, { grupoId, localId = null, usuarioId = null, operaciones = [], aplicar = false, esperado = null }) {
  const ids = [...new Set(operaciones.map((o) => Number(o?.productoId)).filter((x) => Number.isInteger(x) && x > 0))];
  const planificar = async (dbx) => {
    const depositoLocalId = await getDepositoIdDeGrupo(grupoId, dbx);
    const productos = await foto(dbx, { grupoId, ids });
    return planificarCambioDePresentacion({ operaciones, productos, operandoEnLocalId: localId, depositoLocalId });
  };

  if (!aplicar) {
    const plan = await planificar(db);
    return { status: 200, ok: true, plan, ...vistaDelPlan(plan) };
  }

  return db.$transaction(
    async (tx) => {
      await bloquear(tx, { grupoId, ids });
      const plan = await planificar(tx);
      if (plan.bloqueadas || !plan.cambia || plan.huella !== esperado) {
        return { status: 409, ok: false, error: MOTIVO_CAMBIO, plan, ...vistaDelPlan(plan) };
      }
      const operacionDePrecio = operacionDePrecioNueva();
      // El último movimiento del libro de stock antes de escribir: el deshacer
      // cuenta los que vinieron después (las horas del libro y de la Bitácora no
      // se comparan: una es argentina y la otra no).
      const ultimoMovimiento = (await tx.movimientoStock.aggregate({ _max: { id: true } }))._max.id ?? 0;
      for (const e of plan.escrituras) {
        await escribirPresentacion(tx, {
          productoId: e.productoId,
          base: e.base.despues,
          locales: e.locales.map((l) => ({ id: l.id, ...l.despues })),
          stocks: e.stocks.map((s) => ({ id: s.id, ...s.despues })),
          operacionDePrecio,
          usuarioId,
        });
      }
      const fila = await registrarEnBitacora(tx, {
        accion: ACCION_CAMBIAR,
        entidad: ENTIDAD_BITACORA,
        entidadId: plan.escrituras.length === 1 ? plan.escrituras[0].productoId : null,
        entidadNombre: plan.escrituras.map((e) => e.nombre).join(", ").slice(0, 300),
        localId,
        grupoId,
        cambios: cambiosParaLaBitacora(plan.escrituras, { operacionDePrecio, ultimoMovimiento }),
        absorbe: ["ProductoBase", "ProductoLocal"],
      });
      return { status: 200, ok: true, aplicado: true, operacion: operacionDe(fila.id), operacionDePrecio, plan, ...vistaDelPlan(plan) };
    },
    { timeout: 60000 }
  );
}

// ── DESHACER ───────────────────────────────────────────────────────────────

/** El id de la fila de la Bitácora de una operación: "presentacion:12" o 12. */
export function idDeOperacion(operacion) {
  const m = /^(?:presentacion:)?(\d+)$/.exec(String(operacion ?? "").trim());
  return m ? Number(m[1]) : null;
}

async function leerParaDeshacer(db, { grupoId, operacion, localId }) {
  const id = idDeOperacion(operacion);
  const fila = id ? await db.auditoriaBitacora.findFirst({ where: { id, grupoId, accion: ACCION_CAMBIAR } }) : null;
  if (!fila) {
    return { error: `No hay ningún cambio de presentación ${operacion} en tu empresa. La operación es la que devolvió cambiar_presentacion (presentacion:N).` };
  }
  const cambios = (Array.isArray(fila.cambios) ? fila.cambios : []).map((c) => c?.presentacion).filter(Boolean);
  const ids = cambios.map((c) => Number(c.productoId));
  const [bases, locales, stocks, depositoLocalId] = await Promise.all([
    db.productoBase.findMany({ where: { grupoId, id: { in: ids } }, select: SELECT_BASE }),
    db.productoLocal.findMany({ where: { id: { in: cambios.flatMap((c) => c.locales.map((l) => Number(l.id))) }, base: { grupoId } }, select: { id: true, precio_costo: true, precio_venta: true } }),
    db.stockLocal.findMany({ where: { id: { in: cambios.flatMap((c) => c.stocks.map((s) => Number(s.id))) }, producto: { base: { grupoId } } }, select: { id: true, cantidad: true } }),
    getDepositoIdDeGrupo(grupoId, db),
  ]);
  const actuales = {
    bases: new Map(bases.map((b) => [b.id, b])),
    locales: new Map(locales.map((l) => [l.id, l])),
    stocks: new Map(stocks.map((s) => [s.id, s])),
  };
  const administra = (b) => puedeEditarBaseProducto(localId, b.creadoEnLocalId, depositoLocalId);
  const items = planDeDeshacerPresentacion({ cambios, actuales }).map((i) => {
    const b = actuales.bases.get(Number(i.productoId));
    if (i.decision === AL_DESHACER.VUELVE && b && !administra(b)) {
      return { ...i, decision: AL_DESHACER.CAMBIO, texto: `${i.nombre}: ${TEXTO_PRESENTACION.NO_ES_DUENO}` };
    }
    return i;
  });
  // Lo que pasó después en el stock, para decirlo: el stock en unidades no se
  // toca al deshacer salvo el ajuste de una corrección por bultos.
  const desde = Math.max(0, ...cambios.map((c) => Number(c.ultimoMovimiento ?? 0)));
  const posteriores = ids.length
    ? await db.movimientoStock.groupBy({
        by: ["productoBaseId"],
        where: { productoBaseId: { in: ids }, id: { gt: desde }, origen: { not: ORIGEN_STOCK.CAMBIO_PRESENTACION } },
        _count: { _all: true },
      })
    : [];
  const movimientos = new Map(posteriores.map((p) => [p.productoBaseId, p._count._all]));
  return { fila, items, movimientos, ids };
}

const vistaDelDeshacer = (items, movimientos) => ({
  vuelven: items.filter((i) => i.decision === AL_DESHACER.VUELVE).map((i) => i.texto),
  noSeTocan: items.filter((i) => i.decision === AL_DESHACER.CAMBIO).map((i) => i.texto),
  yaEstaban: items.filter((i) => i.decision === AL_DESHACER.YA_ESTA).map((i) => i.texto),
  movimientosDespues: items
    .filter((i) => (movimientos.get(Number(i.productoId)) ?? 0) > 0)
    .map(
      (i) =>
        `${i.nombre}: hubo ${movimientos.get(Number(i.productoId))} movimiento(s) de stock después del cambio (ventas, entradas, ajustes); no se tocan, el stock en unidades sigue como está.`
    ),
  productos: items.map((i) => ({ productoId: i.productoId, nombre: i.nombre, decision: i.decision, base: i.base ?? null, locales: i.locales, stocks: i.stocks })),
});

/** Previsualiza o aplica el deshacer de un cambio de presentación entero. */
export async function deshacerCambioDePresentacion(db, { grupoId, localId = null, usuarioId = null, operacion, aplicar = false, esperado = null }) {
  if (!aplicar) {
    const l = await leerParaDeshacer(db, { grupoId, operacion, localId });
    if (l.error) return { status: 404, ok: false, error: l.error };
    const vuelve = l.items.some((i) => i.decision === AL_DESHACER.VUELVE);
    return { status: 200, ok: true, sePuede: vuelve, huella: huellaDelDeshacerPresentacion(l.items), operacion: operacionDe(l.fila.id), ...vistaDelDeshacer(l.items, l.movimientos) };
  }
  return db.$transaction(
    async (tx) => {
      const id = idDeOperacion(operacion);
      const original = id ? await tx.auditoriaBitacora.findFirst({ where: { id, grupoId, accion: ACCION_CAMBIAR }, select: { cambios: true } }) : null;
      const ids = (Array.isArray(original?.cambios) ? original.cambios : []).map((c) => Number(c?.presentacion?.productoId)).filter((x) => x > 0);
      await bloquear(tx, { grupoId, ids });
      const l = await leerParaDeshacer(tx, { grupoId, operacion, localId });
      if (l.error) return { status: 404, ok: false, error: l.error };
      if (huellaDelDeshacerPresentacion(l.items) !== esperado || !l.items.some((i) => i.decision === AL_DESHACER.VUELVE)) {
        return { status: 409, ok: false, error: MOTIVO_CAMBIO, ...vistaDelDeshacer(l.items, l.movimientos) };
      }
      const operacionDePrecio = operacionDePrecioNueva();
      const escritas = [];
      for (const i of l.items.filter((x) => x.decision === AL_DESHACER.VUELVE)) {
        const locales = i.locales.filter((x) => x.vuelve);
        const stocks = i.stocks.filter((x) => x.vuelve);
        await escribirPresentacion(tx, {
          productoId: Number(i.productoId),
          base: i.base.antes,
          locales: locales.map((x) => ({ id: x.id, ...x.antes })),
          stocks: stocks.map((x) => ({ id: x.id, ...x.queda })),
          operacionDePrecio,
          usuarioId,
        });
        escritas.push({
          productoId: Number(i.productoId),
          nombre: i.nombre,
          motivo: "deshacer",
          conservarCosto: null,
          conservarStock: null,
          base: { antes: i.base.despues, despues: i.base.antes },
          locales: locales.map((x) => ({ id: x.id, localId: x.localId, local: x.local, antes: x.despues, despues: x.antes })),
          stocks: stocks.map((x) => ({ id: x.id, localId: x.localId, local: x.local, antes: x.ahora, despues: x.queda })),
        });
      }
      const fila = await registrarEnBitacora(tx, {
        accion: ACCION_DESHACER,
        entidad: ENTIDAD_BITACORA,
        entidadId: l.fila.entidadId,
        entidadNombre: l.fila.entidadNombre,
        localId,
        grupoId,
        cambios: cambiosParaLaBitacora(escritas, { operacionDePrecio }).map((c) => ({ ...c, deshace: operacionDe(l.fila.id) })),
        absorbe: ["ProductoBase", "ProductoLocal"],
      });
      return { status: 200, ok: true, aplicado: true, operacion: operacionDe(fila.id), deshace: operacionDe(l.fila.id), ...vistaDelDeshacer(l.items, l.movimientos) };
    },
    { timeout: 60000 }
  );
}

