// lib/productos/unificacion/unificacionServer.js
//
// UNIFICAR PRODUCTOS DUPLICADOS Y DESHACERLO, CONTRA LA BASE (2026-12-08). Lo
// que se decide está en `unificacion.js` (puro); acá se arma la foto, se escribe
// en UNA transacción por llamada y se anota en la Bitácora en esa misma
// transacción, con el antes y el después de cada fila escrita: eso es lo que
// leen el deshacer y el historial del producto.
//
// ── EL ESTADO EXACTO, Y LA CONCURRENCIA ────────────────────────────────────
//
// Previsualizar y aplicar corren el MISMO plan. Al aplicar, adentro de la
// transacción, primero se toma el bloqueo de códigos del grupo (el de las altas
// de productos) y después se bloquean con `FOR UPDATE` la ficha, las ubicaciones
// y el stock de TODOS los productos involucrados. Una venta escribe esas mismas
// filas de stock, así que espera o hace esperar; dos unificaciones sobre un
// mismo producto se encolan, y la segunda vuelve a planificar sobre lo que dejó
// la primera. Si la huella cambió, no se escribe nada.
//
// ── LO QUE NO SE TOCA ──────────────────────────────────────────────────────
//
// Ventas, compras, transferencias, recepciones, pedidos y movimientos. El stock
// se mueve con su propio origen (UNIFICACION / DESHACER_UNIFICACION), que no es
// compra, venta ni diferencia de conteo.

import { randomUUID } from "node:crypto";

import { registrarEnBitacora } from "@/lib/auditoria/interceptor";
import { getDepositoIdDeGrupo } from "@/lib/visibilidad";
import { declararOrigenDeStock, ORIGEN_STOCK } from "@/lib/stock/libro/libroStock";
import { declararOrigenDeCosto, ORIGEN_COSTO } from "@/lib/precios/origenDeCosto";
import { declararContextoDePrecio, ORIGEN_PRECIO } from "@/lib/precios/contextoDePrecio";
import { bloquearCodigosDelGrupo, validarUnicidadCodigos } from "@/lib/productos/validarCodigosBarra";
import { documentosAbiertos } from "@/lib/productos/presentacion/cambioDePresentacionServer";
import { cambiosParaLaBitacora, planDeshacerUnificacion, planificarUnificacion } from "./unificacion.js";

export const ACCION_UNIFICAR = "producto.unificar";
export const ACCION_DESHACER = "producto.unificacion.deshacer";
export const ENTIDAD_BITACORA = "Unificación de productos";
/** Cómo se nombra una unificación para deshacerla: la fila de la Bitácora. */
export const PREFIJO_OPERACION = "unificacion:";
export const operacionDe = (bitacoraId) => `${PREFIJO_OPERACION}${bitacoraId}`;
/** La referencia del libro de stock y la operación de precios de UNA escritura. */
const operacionNueva = () => `${PREFIJO_OPERACION}${randomUUID()}`;

export const MOTIVO_CAMBIO =
  "Algún producto de la unificación cambió desde la previsualización (stock, ficha, códigos o un documento abierto). No se aplicó nada: previsualizá de nuevo.";

const SELECT_BASE = {
  id: true,
  nombre: true,
  grupoId: true,
  activo: true,
  creadoEnLocalId: true,
  es_combo: true,
  modalidad: true,
  unidad_medida: true,
  factor_pack: true,
  sueltos_por_unidad: true,
  modoCompraProveedor: true,
  pesoReferenciaKg: true,
  modoVentaDeposito: true,
  pesoEsFijo: true,
  codigo_barra: true,
  codigo_barra_secundario: true,
  categoria_id: true,
  proveedor_id: true,
  proveedor2_id: true,
  proveedor3_id: true,
  precio_costo: true,
  precio_venta: true,
  margen: true,
};

const n = (v) => (v === null || v === undefined ? null : Number(v));
const fecha = (v) => (v ? new Date(v).toISOString() : null);

// ── LAS UNIFICACIONES VIGENTES ─────────────────────────────────────────────

/**
 * Las unificaciones de la empresa que no se deshicieron, leídas de la Bitácora
 * (es el único lugar donde vive la marca "unificado en #principal").
 */
export async function unificacionesVigentes(db, { grupoId }) {
  const filas = await db.auditoriaBitacora.findMany({
    where: { grupoId, accion: { in: [ACCION_UNIFICAR, ACCION_DESHACER] } },
    select: { id: true, accion: true, cambios: true, createdAt: true, usuarioId: true },
    orderBy: { id: "asc" },
  });
  const deshechas = new Set();
  for (const f of filas) if (f.accion === ACCION_DESHACER) for (const c of Array.isArray(f.cambios) ? f.cambios : []) if (c?.deshace) deshechas.add(c.deshace);
  return filas
    .filter((f) => f.accion === ACCION_UNIFICAR && !deshechas.has(operacionDe(f.id)))
    .map((f) => {
      const u = (Array.isArray(f.cambios) ? f.cambios : []).find((c) => c?.unificacion)?.unificacion ?? {};
      return {
        bitacoraId: f.id,
        operacion: operacionDe(f.id),
        operacionDelLibro: u.operacion ?? null,
        principalId: Number(u.principalId),
        duplicados: (u.duplicados ?? []).map((d) => ({ productoId: Number(d.productoId), nombre: d.nombre })),
        motivo: u.motivo ?? null,
        cuando: fecha(f.createdAt),
        usuarioId: f.usuarioId ?? null,
      };
    });
}

// ── LA FOTO ────────────────────────────────────────────────────────────────

/** LA FOTO de los productos pedidos DE LA EMPRESA: ficha, ubicaciones, stock, macheo y pendientes. */
export async function foto(db, { grupoId, ids }) {
  const unicos = [...new Set(ids.map(Number).filter((x) => Number.isInteger(x) && x > 0))];
  const productos = new Map();
  if (!unicos.length) return productos;
  const bases = await db.productoBase.findMany({ where: { grupoId, id: { in: unicos } }, select: SELECT_BASE, orderBy: { id: "asc" } });
  if (!bases.length) return productos;
  const baseIds = bases.map((b) => b.id);
  const pls = await db.productoLocal.findMany({
    where: { baseId: { in: baseIds } },
    select: {
      id: true,
      baseId: true,
      localId: true,
      precio_costo: true,
      precio_venta: true,
      margen: true,
      reglaPrecio: true,
      recargoFijoUnidad: true,
      codigo_barra_propio: true,
      local: { select: { nombre: true, es_deposito: true } },
    },
    orderBy: { id: "asc" },
  });
  const plIds = pls.map((p) => p.id);
  const [stocks, docs, combos, vinculos, surtidos, vigentes] = await Promise.all([
    plIds.length
      ? db.stockLocal.findMany({
          where: { productoId: { in: plIds } },
          select: { id: true, productoId: true, localId: true, cantidad: true, enTransito: true, stockMin: true, stockMax: true, limitesConfiguradosAt: true },
          orderBy: { id: "asc" },
        })
      : [],
    plIds.length ? documentosAbiertos(db, { plIds, localIds: [...new Set(pls.map((p) => p.localId))] }) : {},
    plIds.length
      ? db.comboComponente.findMany({
          where: { componenteProductoLocalId: { in: plIds } },
          select: { componenteProductoLocalId: true, comboPL: { select: { id: true, base: { select: { nombre: true } }, local: { select: { nombre: true } } } } },
        })
      : [],
    db.productoCodigoProveedor.findMany({
      where: { grupoId, productoBaseId: { in: baseIds } },
      select: { id: true, productoBaseId: true, proveedorId: true, codigoInterno: true, activo: true },
      orderBy: { id: "asc" },
    }),
    db.$queryRaw`SELECT "id", "codigoInterno", "candidatos" FROM "CodigoProveedorSurtido" WHERE "grupoId" = ${grupoId} AND "candidatos" && ${baseIds}::int[] ORDER BY "id"`,
    unificacionesVigentes(db, { grupoId }),
  ]);

  for (const b of bases) {
    const suyos = pls.filter((p) => p.baseId === b.id);
    const idsPl = new Set(suyos.map((p) => p.id));
    const locales = new Set(suyos.map((p) => p.localId));
    const unicosPorId = (xs) => [...new Map(xs.map((x) => [x.id, x])).values()].sort((a, c) => a.id - c.id);
    const absorbidoEn = vigentes.find((u) => u.duplicados.some((d) => d.productoId === b.id));
    productos.set(b.id, {
      base: { ...b, factor_pack: n(b.factor_pack), sueltos_por_unidad: n(b.sueltos_por_unidad), precio_costo: n(b.precio_costo), precio_venta: n(b.precio_venta), margen: n(b.margen), pesoReferenciaKg: n(b.pesoReferenciaKg) },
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
            codigo_barra_propio: p.codigo_barra_propio ?? null,
          },
          stock: s ? { id: s.id, cantidad: n(s.cantidad), enTransito: n(s.enTransito), stockMin: n(s.stockMin), stockMax: n(s.stockMax), limitesConfiguradosAt: fecha(s.limitesConfiguradosAt) } : null,
        };
      }),
      documentos: {
        transferencias: unicosPorId(
          (docs.transferencias ?? []).filter((d) => idsPl.has(d.productoId)).map((d) => ({ id: d.transferencia.id, estado: d.transferencia.estado, origen: d.transferencia.origen?.nombre, destino: d.transferencia.destino?.nombre }))
        ),
        pedidosDeposito: unicosPorId(
          (docs.pedidosDeposito ?? []).filter((d) => idsPl.has(d.productoId) || idsPl.has(d.reemplazoProductoId)).map((d) => ({ id: d.pos.id, estado: d.pos.estado, local: d.pos.origen?.nombre ?? null }))
        ),
        pedidosProveedor: unicosPorId((docs.pedidosProveedor ?? []).filter((d) => idsPl.has(d.productoLocalId)).map((d) => ({ id: d.pedido.id, estado: d.pedido.estado }))),
        recepciones: unicosPorId((docs.recepciones ?? []).filter((d) => idsPl.has(d.productoLocalId)).map((d) => ({ id: d.comprobante.id, pedidoId: d.comprobante.pedidoId, estado: d.comprobante.estado }))),
        ventasEnEspera: unicosPorId((docs.ventasEnEspera ?? []).filter((d) => idsPl.has(d.productoLocalId)).map((d) => ({ id: d.venta.id, local: d.local }))),
        controlesAbiertos: unicosPorId((docs.controles ?? []).filter((c) => locales.has(c.localId)).map((c) => ({ id: c.id, localId: c.localId, local: c.local?.nombre ?? null }))),
        combos: unicosPorId(combos.filter((c) => idsPl.has(c.componenteProductoLocalId)).map((c) => ({ id: c.comboPL.id, nombre: c.comboPL.base?.nombre ?? `#${c.comboPL.id}`, local: c.comboPL.local?.nombre ?? "" }))),
      },
      vinculos: vinculos.filter((v) => v.productoBaseId === b.id).map((v) => ({ id: v.id, proveedorId: v.proveedorId, codigoInterno: v.codigoInterno, activo: v.activo })),
      surtidos: surtidos.filter((s) => s.candidatos.map(Number).includes(b.id)).map((s) => ({ id: s.id, codigoInterno: s.codigoInterno, candidatos: s.candidatos.map(Number) })),
      unificacion: {
        absorbidoEn: absorbidoEn ? { principalId: absorbidoEn.principalId, operacion: absorbidoEn.operacion } : null,
        absorbio: vigentes.filter((u) => u.principalId === b.id).flatMap((u) => u.duplicados.map((d) => d.productoId)),
      },
    });
  }
  return productos;
}

/**
 * Bloquea los códigos del grupo y la ficha, las ubicaciones y el stock de los productos.
 *
 * La ficha y las ubicaciones van con FOR NO KEY UPDATE, no FOR UPDATE: una venta
 * toma primero la fila de stock y después crea su VentaDetalle, cuya clave
 * foránea pide KEY SHARE sobre la ficha. FOR UPDATE choca con KEY SHARE y las
 * dos transacciones se esperaban en cruz (deadlock, visto en
 * `scripts/pruebas-db/mcpUnificarProductos.mjs`). La unificación no cambia
 * claves, y NO KEY UPDATE sigue excluyendo a otra unificación o a otra edición.
 */
async function bloquear(tx, { grupoId, ids }) {
  await bloquearCodigosDelGrupo(tx, grupoId);
  if (!ids.length) return;
  await tx.$queryRaw`SELECT "id" FROM "ProductoBase" WHERE "grupoId" = ${grupoId} AND "id" = ANY(${ids}::int[]) ORDER BY "id" FOR NO KEY UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "ProductoLocal" WHERE "baseId" = ANY(${ids}::int[]) ORDER BY "id" FOR NO KEY UPDATE`;
  await tx.$queryRaw`SELECT s."id" FROM "StockLocal" s JOIN "ProductoLocal" p ON p."id" = s."productoId" WHERE p."baseId" = ANY(${ids}::int[]) ORDER BY s."id" FOR UPDATE OF s`;
}

const DATOS_DE_STOCK = (d) => {
  const out = {};
  for (const k of ["cantidad", "stockMin", "stockMax"]) if (k in d) out[k] = d[k];
  if ("limitesConfiguradosAt" in d) out.limitesConfiguradosAt = d.limitesConfiguradosAt ? new Date(d.limitesConfiguradosAt) : null;
  return out;
};

/**
 * LA ÚNICA ESCRITURA de una unificación, para unificar y para deshacer. El
 * orden importa por los códigos únicos: primero se sueltan (`antes`), después se
 * asignan (`base`); y el stock sale de donde se va antes de entrar adonde llega.
 * Declara antes el origen del costo y el contexto del precio; el del stock lo
 * declara cada llamador con su literal (UNIFICACION o DESHACER_UNIFICACION),
 * antes de llamar: los triggers de los tres libros los leen en cada fila.
 */
async function escribirUnificacion(tx, { operacion, principalId, usuarioId, sueltan = [], base = null, locales = [], stocksQueSalen = [], stocksQueEntran = [], vinculos = [], surtidos = [] }) {
  await declararOrigenDeCosto(tx, { origen: ORIGEN_COSTO.UNIFICACION, referencia: principalId });
  await declararContextoDePrecio(tx, { origen: ORIGEN_PRECIO.UNIFICACION, operacion, usuarioId });
  const creados = { locales: new Map(), stocks: new Map() };
  for (const b of [...sueltan, ...(base ? [base] : [])]) await tx.productoBase.update({ where: { id: b.id }, data: b.data });
  for (const l of locales) {
    if (l.id) await tx.productoLocal.update({ where: { id: l.id }, data: l.data });
    else creados.locales.set(l.localId, (await tx.productoLocal.create({ data: { localId: l.localId, baseId: principalId, activo: true, ...l.data } })).id);
  }
  for (const s of [...stocksQueSalen, ...stocksQueEntran]) {
    if (s.id) await tx.stockLocal.update({ where: { id: s.id }, data: DATOS_DE_STOCK(s.data) });
    else {
      const plId = creados.locales.get(s.localId) ?? (await tx.productoLocal.findUnique({ where: { localId_baseId: { localId: s.localId, baseId: principalId } }, select: { id: true } }))?.id;
      creados.stocks.set(s.localId, (await tx.stockLocal.create({ data: { localId: s.localId, productoId: plId, cantidad: 0, ...DATOS_DE_STOCK(s.data) } })).id);
    }
  }
  for (const v of vinculos) await tx.productoCodigoProveedor.update({ where: { id: v.id }, data: { productoBaseId: v.hacia } });
  for (const s of surtidos) await tx.codigoProveedorSurtido.update({ where: { id: s.id }, data: { candidatos: s.despues } });
  return creados;
}

/** Los códigos que quedan en el principal no pueden chocar con otro producto. */
async function validarCodigosDelPrincipal(db, { grupoId, plan, depositoLocalId }) {
  const d = plan.escritura.base.despues;
  const r = await validarUnicidadCodigos({
    prisma: db,
    grupoId,
    ambitoLocalId: plan._creadoEnLocalId,
    depositoLocalId,
    baseIdsExcluir: [plan.principal.productoId, ...plan.duplicados.map((x) => x.productoId)],
    principal: d.codigo_barra,
    secundario: d.codigo_barra_secundario,
  });
  return r.ok ? null : r.error;
}

/** Lo que devuelve un plan para mostrar, sin el estado interno. */
const vistaDelPlan = ({ escritura, _creadoEnLocalId, ...resto }) => resto;

/**
 * Previsualiza (`aplicar` false) o aplica una unificación.
 *
 * @returns `{ status, ok, sePuede, huella, ...plan }`; al aplicar, la operación
 *          de la Bitácora (`unificacion:N`).
 */
export async function unificarProductos(db, { grupoId, localId = null, usuarioId = null, principalId, duplicadoIds = [], conservar = {}, codigosDeBarras = null, codigosPropios = null, motivo = null, aplicar = false, esperado = null }) {
  const ids = [Number(principalId), ...duplicadoIds.map(Number)].filter((x) => Number.isInteger(x) && x > 0);
  const planificar = async (dbx) => {
    const depositoLocalId = await getDepositoIdDeGrupo(grupoId, dbx);
    const productos = await foto(dbx, { grupoId, ids });
    const plan = planificarUnificacion({ principalId, duplicadoIds, conservar, codigosDeBarras, codigosPropios, productos, operandoEnLocalId: localId, depositoLocalId });
    plan._creadoEnLocalId = productos.get(Number(principalId))?.base?.creadoEnLocalId ?? null;
    if (plan.escritura?.base) {
      const choque = await validarCodigosDelPrincipal(dbx, { grupoId, plan, depositoLocalId });
      if (choque) {
        plan.bloqueos.push(choque);
        plan.sePuede = false;
      }
    }
    return plan;
  };

  if (!aplicar) {
    const plan = await planificar(db);
    return { status: 200, ok: true, ...vistaDelPlan(plan) };
  }

  return db.$transaction(
    async (tx) => {
      await bloquear(tx, { grupoId, ids });
      const plan = await planificar(tx);
      if (!plan.sePuede || plan.huella !== esperado) return { status: 409, ok: false, error: MOTIVO_CAMBIO, ...vistaDelPlan(plan) };
      const operacion = operacionNueva();
      const ultimoMovimiento = (await tx.movimientoStock.aggregate({ _max: { id: true } }))._max.id ?? 0;
      const e = plan.escritura;
      await declararOrigenDeStock(tx, { origen: ORIGEN_STOCK.UNIFICACION, referencia: operacion });
      const creados = await escribirUnificacion(tx, {
        operacion,
        principalId: e.principalId,
        usuarioId,
        sueltan: e.duplicados.map((d) => ({ id: d.productoId, data: d.base.despues })),
        base: { id: e.principalId, data: e.base.despues },
        locales: [
          ...e.duplicados.flatMap((d) => d.locales.map((l) => ({ id: l.id, data: l.despues }))),
          ...e.locales.map((l) => ({ id: l.id, localId: l.localId, data: l.despues })),
        ],
        stocksQueSalen: e.duplicados.flatMap((d) => d.stocks.map((s) => ({ id: s.id, data: s.despues }))),
        stocksQueEntran: e.stocks.map((s) => ({ id: s.id, localId: s.localId, data: s.despues })),
        vinculos: e.vinculos.map((v) => ({ id: v.id, hacia: e.principalId })),
        surtidos: e.surtidos,
      });
      const fila = await registrarEnBitacora(tx, {
        accion: ACCION_UNIFICAR,
        entidad: ENTIDAD_BITACORA,
        entidadId: e.principalId,
        entidadNombre: `${plan.principal.nombre} ← ${plan.duplicados.map((d) => `${d.nombre} (#${d.productoId})`).join(", ")}`.slice(0, 300),
        localId,
        grupoId,
        cambios: cambiosParaLaBitacora({ plan, operacion, motivo, ultimoMovimiento, creados }),
        absorbe: ["ProductoBase", "ProductoLocal", "StockLocal", "ProductoCodigoProveedor", "CodigoProveedorSurtido"],
      });
      return { status: 200, ok: true, aplicado: true, operacion: operacionDe(fila.id), ...vistaDelPlan(plan) };
    },
    { timeout: 60000 }
  );
}

// ── DESHACER ───────────────────────────────────────────────────────────────

/** El id de la fila de la Bitácora de una operación: "unificacion:12" o 12. */
export function idDeOperacion(operacion) {
  const m = /^(?:unificacion:)?(\d+)$/.exec(String(operacion ?? "").trim());
  return m ? Number(m[1]) : null;
}

/** La fila de una unificación vigente de la empresa, o el porqué no. */
async function registroDe(db, { grupoId, operacion }) {
  const id = idDeOperacion(operacion);
  const fila = id ? await db.auditoriaBitacora.findFirst({ where: { id, grupoId, accion: ACCION_UNIFICAR }, select: { id: true, cambios: true, entidadId: true, entidadNombre: true } }) : null;
  if (!fila) return { error: `No hay ninguna unificación ${operacion} en tu empresa. La operación es la que devolvió unificar_productos (unificacion:N).`, status: 404 };
  const vigente = (await unificacionesVigentes(db, { grupoId })).some((u) => u.bitacoraId === fila.id);
  if (!vigente) return { error: `La unificación ${operacionDe(fila.id)} ya se deshizo.`, status: 409 };
  const u = (Array.isArray(fila.cambios) ? fila.cambios : []).find((c) => c?.unificacion)?.unificacion;
  return { fila, u };
}

async function leerParaDeshacer(db, { grupoId, u }) {
  const r = u.escritura;
  const ids = [Number(r.principalId), ...r.duplicados.map((d) => Number(d.productoId))];
  const plIds = [...r.locales.map((l) => l.id ?? l.creada), ...r.duplicados.flatMap((d) => d.locales.map((l) => l.id))].filter(Boolean).map(Number);
  const stockIds = [...r.stocks.map((s) => s.id ?? s.creado), ...r.duplicados.flatMap((d) => d.stocks.map((s) => s.id))].filter(Boolean).map(Number);
  const propiosQueVuelven = r.duplicados.flatMap((d) => d.locales.map((l) => ({ localId: l.localId, codigo: l.antes.codigo_barra_propio })));
  const [bases, locales, stocks, vinculos, surtidos, propiosEnUso, nombres] = await Promise.all([
    db.productoBase.findMany({ where: { grupoId, id: { in: ids } }, select: SELECT_BASE }),
    db.productoLocal.findMany({ where: { id: { in: plIds }, base: { grupoId } }, select: { id: true, precio_costo: true, precio_venta: true, margen: true, reglaPrecio: true, recargoFijoUnidad: true, codigo_barra_propio: true } }),
    db.stockLocal.findMany({ where: { id: { in: stockIds }, producto: { base: { grupoId } } }, select: { id: true, cantidad: true, stockMin: true, stockMax: true, limitesConfiguradosAt: true } }),
    db.productoCodigoProveedor.findMany({ where: { grupoId, id: { in: r.vinculos.map((v) => Number(v.id)) } }, select: { id: true, productoBaseId: true, proveedorId: true, codigoInterno: true } }),
    db.codigoProveedorSurtido.findMany({ where: { grupoId, id: { in: r.surtidos.map((s) => Number(s.id)) } }, select: { id: true, candidatos: true } }),
    propiosQueVuelven.length
      ? db.productoLocal.findMany({ where: { OR: propiosQueVuelven.map((p) => ({ localId: p.localId, codigo_barra_propio: p.codigo })) }, select: { localId: true, codigo_barra_propio: true } })
      : [],
    db.local.findMany({ where: { id: { in: [...new Set([...r.stocks, ...r.locales].map((x) => x.localId))] } }, select: { id: true, nombre: true } }),
  ]);
  const num = (o, ks) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, ks.includes(k) ? n(v) : v]));
  return {
    ids,
    actuales: {
      bases: new Map(bases.map((b) => [b.id, num(b, ["precio_costo", "precio_venta", "margen", "factor_pack"])])),
      locales: new Map(locales.map((l) => [l.id, num(l, ["precio_costo", "precio_venta", "margen", "recargoFijoUnidad"])])),
      stocks: new Map(stocks.map((s) => [s.id, { ...num(s, ["cantidad", "stockMin", "stockMax"]), limitesConfiguradosAt: fecha(s.limitesConfiguradosAt) }])),
      vinculos: new Map(vinculos.map((v) => [v.id, v])),
      surtidos: new Map(surtidos.map((s) => [s.id, s])),
      propiosEnUso: new Set(propiosEnUso.map((p) => `${p.localId}:${p.codigo_barra_propio}`)),
      nombresLocales: new Map(nombres.map((l) => [l.id, l.nombre])),
    },
  };
}

/** Cuántos movimientos de stock tuvo el principal después de unificar (ventas, entradas, ajustes). */
async function movimientosDespues(db, { u }) {
  return db.movimientoStock.count({
    where: { productoBaseId: Number(u.principalId), id: { gt: Number(u.ultimoMovimiento ?? 0) }, NOT: { origen: { in: [ORIGEN_STOCK.UNIFICACION, ORIGEN_STOCK.DESHACER_UNIFICACION] } } },
  });
}

const vistaDelDeshacer = (plan, { operacion, u, movimientos }) => ({
  operacion,
  principal: { productoId: Number(u.principalId), nombre: u.principalNombre },
  duplicados: u.duplicados,
  stockDelPrincipal: plan.stocksDelPrincipal,
  stockDeLosDuplicados: plan.devueltosA,
  vinculosQueVuelven: plan.escritura.vinculos.length,
  surtidosQueVuelven: plan.escritura.surtidos.length,
  noSeTocan: plan.informes,
  avisos: [
    ...plan.avisos,
    ...(movimientos > 0 ? [`El principal tuvo ${movimientos} movimiento(s) de stock después de unificar: no se tocan; se devuelve igual a cada duplicado exactamente lo que se le pasó.`] : []),
  ],
});

/** Previsualiza o aplica el deshacer de una unificación entera. */
export async function deshacerUnificacion(db, { grupoId, localId = null, usuarioId = null, operacion, aplicar = false, esperado = null }) {
  const leer = async (dbx) => {
    const reg = await registroDe(dbx, { grupoId, operacion });
    if (reg.error) return reg;
    const { actuales } = await leerParaDeshacer(dbx, { grupoId, u: reg.u });
    const plan = planDeshacerUnificacion({ registro: reg.u.escritura, actuales });
    const movimientos = await movimientosDespues(dbx, { u: reg.u });
    return { ...reg, plan, movimientos };
  };
  if (!aplicar) {
    const l = await leer(db);
    if (l.error) return { status: l.status, ok: false, error: l.error };
    return { status: 200, ok: true, sePuede: true, huella: l.plan.huella, ...vistaDelDeshacer(l.plan, { operacion: operacionDe(l.fila.id), u: l.u, movimientos: l.movimientos }) };
  }
  return db.$transaction(
    async (tx) => {
      const id = idDeOperacion(operacion);
      const original = id ? await tx.auditoriaBitacora.findFirst({ where: { id, grupoId, accion: ACCION_UNIFICAR }, select: { cambios: true } }) : null;
      const u0 = (Array.isArray(original?.cambios) ? original.cambios : []).find((c) => c?.unificacion)?.unificacion;
      await bloquear(tx, { grupoId, ids: u0 ? [Number(u0.principalId), ...u0.duplicados.map((d) => Number(d.productoId))] : [] });
      const l = await leer(tx);
      if (l.error) return { status: l.status, ok: false, error: l.error };
      if (l.plan.huella !== esperado) return { status: 409, ok: false, error: MOTIVO_CAMBIO, ...vistaDelDeshacer(l.plan, { operacion: operacionDe(l.fila.id), u: l.u, movimientos: l.movimientos }) };
      const e = l.plan.escritura;
      const op = operacionNueva();
      // Al revés que al unificar: el principal suelta los códigos antes de que vuelvan a los duplicados.
      await declararOrigenDeStock(tx, { origen: ORIGEN_STOCK.DESHACER_UNIFICACION, referencia: op });
      await escribirUnificacion(tx, {
        operacion: op,
        principalId: Number(e.principalId),
        usuarioId,
        sueltan: e.base ? [{ id: Number(e.principalId), data: e.base.despues }] : [],
        base: null,
        locales: e.locales.map((x) => ({ id: x.id, data: x.despues })),
        stocksQueSalen: e.stocks.map((s) => ({ id: s.id, data: s.despues })),
        stocksQueEntran: [],
        vinculos: e.vinculos,
        surtidos: e.surtidos,
      });
      for (const d of e.duplicados) {
        await escribirUnificacion(tx, {
          operacion: op,
          principalId: Number(e.principalId),
          usuarioId,
          sueltan: d.base ? [{ id: Number(d.productoId), data: d.base.despues }] : [],
          locales: d.locales.map((x) => ({ id: x.id, data: x.despues })),
          stocksQueEntran: d.stocks.map((s) => ({ id: s.id, data: s.despues })),
        });
      }
      const fila = await registrarEnBitacora(tx, {
        accion: ACCION_DESHACER,
        entidad: ENTIDAD_BITACORA,
        entidadId: l.fila.entidadId,
        entidadNombre: l.fila.entidadNombre,
        localId,
        grupoId,
        cambios: [{ deshace: operacionDe(l.fila.id), operacion: op, escritura: e, noSeTocan: l.plan.informes }],
        absorbe: ["ProductoBase", "ProductoLocal", "StockLocal", "ProductoCodigoProveedor", "CodigoProveedorSurtido"],
      });
      // La vista va primero: trae la operación deshecha, y la de esta respuesta es la fila nueva.
      return { ...vistaDelDeshacer(l.plan, { operacion: operacionDe(l.fila.id), u: l.u, movimientos: l.movimientos }), status: 200, ok: true, aplicado: true, operacion: operacionDe(fila.id), deshace: operacionDe(l.fila.id) };
    },
    { timeout: 60000 }
  );
}
