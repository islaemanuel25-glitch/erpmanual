// lib/productos/historial/historialDelProductoServer.js
//
// EL HISTORIAL DE UN PRODUCTO EN UNA UBICACIÓN: lo que cada módulo ya guarda,
// leído en UNA instantánea de solo lectura y armado en una línea de tiempo
// (`lineaDeTiempo.js`). Lo usa `/api/productos/historial`, que es lo que corre
// `consultar_historial_producto` del MCP.
//
// ── SOLO LEE ───────────────────────────────────────────────────────────────
//
// Todo corre adentro de `enInstantanea` —la misma del Stock Diario—: una
// transacción `READ ONLY` en REPEATABLE READ. Si algo intentara escribir,
// PostgreSQL lo rechaza; y el libro de stock y `StockLocal` se leen en el
// mismo instante, que es lo que hace que el cuadre signifique algo.
//
// ── DE DÓNDE SALE CADA COSA (reusando, no recalculando) ────────────────────
//
//   · la ficha y sus cambios: `ProductoBase` y la Bitácora de "Producto";
//   · el cambio de presentación y la corrección de códigos: sus filas de la
//     Bitácora, que son las que sus deshacer leen;
//   · compras: `PedidoProveedor` y sus líneas del producto;
//   · códigos del proveedor: `consultarCodigos`, la lectura de
//     `consultar_codigos_proveedor`, con las fechas de cada vínculo;
//   · ventas: `VentaDetalle` por día argentino (`libro_stock_dia`, el reloj del
//     libro), las anuladas aparte;
//   · transferencias: `Transferencia` y sus líneas del producto;
//   · controles y ajustes: `AuditoriaStock` (cada conteo, recuento, borrado,
//     puesto en cero y ajuste manual deja su fila) y las diferencias congeladas;
//   · costo y precio: `historialDelProducto` de `lib/precios`, la lectura de
//     `consultar_historial_precios`;
//   · el stock: el libro histórico (`MovimientoStock`) y `StockLocal`.

import { enInstantanea } from "@/lib/stock/libro/stockDiarioServer";
import { historialDelProducto as historialDePrecios } from "@/lib/precios/historialDePrecios";
import { consultarCodigos, ACCION_CORREGIR, ACCION_DESHACER } from "@/lib/proveedores/identidad/correccionDeCodigosServer";
import { ACCION_CAMBIAR as ACCION_PRESENTACION, ACCION_DESHACER as ACCION_DESHACER_PRESENTACION } from "@/lib/productos/presentacion/cambioDePresentacionServer";
import { presentacionCantidadStock } from "@/lib/stock/presentacion";
import { fromUnidades } from "@/lib/conversiones/stock";
import {
  ACCION_UNIFICAR,
  ACCION_DESHACER as ACCION_DESHACER_UNIFICACION,
  operacionDe as operacionDeUnificacion,
} from "@/lib/productos/unificacion/unificacionServer";
import { TIPO, aISO, armarLineaDeTiempo, clave, cuadreConAbsorbidos, cuadreDelStock, diaDe, enMilesimas, marcarAbsorbido } from "./lineaDeTiempo.js";

/** Hasta cuántos cambios de costo y precio se leen (la lectura de precios corta en este número). */
export const MAX_CAMBIOS_DE_PRECIO = 5000;

const num = (v) => (v === null || v === undefined ? null : Number(v));

/** ¿Estas filas de la Bitácora hablan de este producto? Busca su id donde lo guardan los códigos y la presentación. */
export function mencionaAlProducto(valor, productoId) {
  if (!valor || typeof valor !== "object") return false;
  if (Array.isArray(valor)) return valor.some((v) => mencionaAlProducto(v, productoId));
  if (Number(valor.productoBaseId) === productoId) return true;
  if (Number(valor.productoId) === productoId && ("motivo" in valor || "base" in valor)) return true;
  if (Array.isArray(valor.candidatos) && valor.candidatos.map(Number).includes(productoId)) return true;
  return Object.values(valor).some((v) => typeof v === "object" && mencionaAlProducto(v, productoId));
}

const camposDe = (cambios) =>
  (Array.isArray(cambios) ? cambios : []).flatMap((c) => (c?.campos ?? []).map((f) => ({ campo: f.label, antes: f.antes ?? null, despues: f.despues ?? null })));

/** El texto de cada acción del Control de stock y de los ajustes, como lo dice la pantalla. */
const TEXTO_ACCION_STOCK = Object.freeze({
  CONTROL_CONTEO: "Conteo aceptado en el Control de stock",
  CONTROL_RECUENTO: "Recuento en el Control de stock (reemplaza el conteo anterior)",
  CONTROL_CORRECCION: "Corrección de un conteo del Control de stock",
  CONTROL_CORRECCION_REVISION: "Corrección en la revisión del Control de stock",
  CONTROL_BORRADO: "Conteo borrado en el Control de stock (el stock vuelve)",
  CONTROL_PUESTO_EN_CERO: "Puesto en cero al terminar el Control de stock (nadie lo contó)",
  CONTROL_PUESTO_EN_CERO_DESHECHO: "Se deshizo la puesta en cero de un Control de stock terminado (el stock vuelve)",
});

/**
 * Le asigna a cada fila del libro la clave del documento que la escribió,
 * cuando el documento no se nombra en `origenRef` sino que se reconoce por sus
 * valores: la fila de AuditoriaStock de un conteo (mismo control, producto,
 * antes y después) y el renglón de stock de un cambio de presentación (misma
 * fila de StockLocal, antes y después). Cada documento se usa una sola vez, en
 * orden de id.
 */
export function asignarDocumentos(movimientos, { auditorias = [], presentaciones = [] }) {
  const usadas = new Set();
  const usadosStock = new Set();
  return movimientos.map((m) => {
    if (m.origen === "AJUSTE_POR_CONTROL") {
      const a = auditorias.find(
        (x) =>
          !usadas.has(x.id) &&
          String(x.controlStockId) === String(m.origenRef) &&
          x.productoLocalId === m.productoLocalId &&
          enMilesimas(x.cantidadAnterior) === enMilesimas(m.cantidadAnterior ?? 0) &&
          enMilesimas(x.cantidadNueva) === enMilesimas(m.cantidadPosterior)
      );
      if (a) {
        usadas.add(a.id);
        return { ...m, clave: clave.ajuste(a.id) };
      }
    }
    if (m.origen === "CAMBIO_PRESENTACION") {
      for (const p of presentaciones) {
        const i = p.stocks.findIndex(
          (s, j) =>
            !usadosStock.has(`${p.id}:${j}`) &&
            s.id === m.stockLocalId &&
            enMilesimas(s.antes) === enMilesimas(m.cantidadAnterior) &&
            enMilesimas(s.despues) === enMilesimas(m.cantidadPosterior)
        );
        if (i >= 0) {
          usadosStock.add(`${p.id}:${i}`);
          return { ...m, clave: clave.presentacion(p.id) };
        }
      }
    }
    return m;
  });
}

/**
 * EL HISTORIAL DE UN PRODUCTO EN UNA UBICACIÓN.
 *
 * Trae lo de esa ubicación y lo general (la ficha, los códigos, el costo y el
 * precio de la ficha). De las otras ubicaciones, nada: las transferencias con
 * otra ubicación aparecen, con lo que movieron ACÁ.
 *
 * @returns null si el producto no es del grupo.
 */
export async function historialDeUbicacion(db, { productoBaseId, grupoId, localId }) {
  return enInstantanea(db, async (tx) => {
    const h = await historialEnTx(tx, { productoBaseId, grupoId, localId });
    if (!h) return null;
    const { absorbe, ...principal } = h;
    // La historia de los productos que absorbió, en la MISMA instantánea. Un
    // solo nivel: la unificación no deja unificar en cadena (un principal que
    // ya fue absorbido, o un duplicado que absorbió a otros, bloquean).
    const absorbidos = [];
    for (const a of absorbe) {
      const d = await historialEnTx(tx, { productoBaseId: a.productoId, grupoId, localId });
      if (!d) continue;
      absorbidos.push({ ...a, nombre: d.producto.nombre, stockActual: d.stockActual, cuadre: d.cuadre, eventos: marcarAbsorbido(d.eventos, { productoId: a.productoId, nombre: d.producto.nombre, operacion: a.operacion }) });
    }
    return {
      ...principal,
      absorbidos: absorbidos.map(({ eventos, ...resto }) => resto),
      cuadreConAbsorbidos: absorbidos.length
        ? cuadreConAbsorbidos(
            { productoId: principal.producto.id, nombre: principal.producto.nombre, cuadre: principal.cuadre },
            absorbidos.map((a) => ({ productoId: a.productoId, nombre: a.nombre, cuadre: a.cuadre }))
          )
        : null,
      eventos: [...principal.eventos, ...absorbidos.flatMap((a) => a.eventos)],
    };
  });
}

/**
 * Las unificaciones de la Bitácora en que el producto participó, como principal
 * o como duplicado, y las que se deshicieron. De ahí salen sus eventos y a
 * quiénes absorbió (las vigentes en que es el principal).
 */
export function unificacionesDelProducto(filas, productoId) {
  const deshace = new Map(); // operacion de la unificación → fila del deshacer
  for (const f of filas) {
    if (f.accion !== ACCION_DESHACER_UNIFICACION) continue;
    for (const c of Array.isArray(f.cambios) ? f.cambios : []) if (c?.deshace) deshace.set(c.deshace, { fila: f, referencia: c.operacion ?? null });
  }
  const propias = [];
  for (const f of filas) {
    if (f.accion !== ACCION_UNIFICAR) continue;
    const u = (Array.isArray(f.cambios) ? f.cambios : []).find((c) => c?.unificacion)?.unificacion;
    if (!u) continue;
    const principalId = Number(u.principalId);
    const duplicados = (u.duplicados ?? []).map((d) => ({ productoId: Number(d.productoId), nombre: d.nombre ?? null }));
    const rol = principalId === productoId ? "principal" : duplicados.some((d) => d.productoId === productoId) ? "duplicado" : null;
    if (!rol) continue;
    const operacion = operacionDeUnificacion(f.id);
    propias.push({ fila: f, rol, operacion, referencia: u.operacion ?? null, principalId, principalNombre: u.principalNombre ?? null, duplicados, motivo: u.motivo ?? null, deshecha: deshace.get(operacion) ?? null });
  }
  return propias;
}

async function historialEnTx(tx, { productoBaseId, grupoId, localId }) {
  {
    const base = await tx.productoBase.findFirst({
      where: { id: productoBaseId, grupoId },
      include: {
        categoria: { select: { nombre: true } },
        proveedor: { select: { id: true, nombre: true } },
        proveedor2: { select: { id: true, nombre: true } },
        proveedor3: { select: { id: true, nombre: true } },
        creadoEnLocal: { select: { id: true, nombre: true } },
      },
    });
    if (!base) return null;
    const local = await tx.local.findUnique({ where: { id: localId }, select: { id: true, nombre: true, es_deposito: true } });
    if (!local) return null;

    const pls = await tx.productoLocal.findMany({ where: { baseId: base.id }, select: { id: true, localId: true } });
    const plsAca = pls.filter((p) => p.localId === localId).map((p) => p.id);
    const nombres = new Map([[local.id, local.nombre]]);
    const eventos = [];
    const usuarios = new Map();
    const quien = (id) => (id ? { id, nombre: usuarios.get(id) ?? null } : null);

    // ── El libro de stock y el stock de hoy ──────────────────────────────
    const movimientosCrudos = await tx.$queryRaw`
      SELECT m."id", m."stockLocalId", m."localId", m."productoLocalId", m."tipo"::text AS "tipo",
             m."cantidadAnterior"::text AS "cantidadAnterior", m."cantidadPosterior"::text AS "cantidadPosterior",
             m."enTransitoAnterior"::text AS "enTransitoAnterior", m."enTransitoPosterior"::text AS "enTransitoPosterior",
             m."instante", to_char(m."dia", 'YYYY-MM-DD') AS "dia", m."origen", m."origenRef"
      FROM "MovimientoStock" m
      WHERE m."localId" = ${localId} AND m."productoBaseId" = ${base.id}
      ORDER BY m."id"`;
    const stock = plsAca.length
      ? await tx.stockLocal.findFirst({ where: { localId, productoId: { in: plsAca } }, select: { cantidad: true, enTransito: true } })
      : null;

    // ── La ficha ─────────────────────────────────────────────────────────
    const proveedores = [base.proveedor, base.proveedor2, base.proveedor3].filter(Boolean);
    eventos.push({
      clave: clave.ficha(),
      tipo: TIPO.FICHA_CREADA,
      instante: aISO(base.createdAt),
      dia: diaDe(base.createdAt),
      localId: null,
      ubicacion: null,
      descripcion: `Alta de la ficha${base.creadoEnLocal ? ` en ${base.creadoEnLocal.nombre}` : ""}`,
      datos: {
        creadaEn: base.creadoEnLocal?.nombre ?? null,
        // Cómo está la ficha ahora (la historia de cada campo va en los cambios).
        actual: {
          nombre: base.nombre,
          codigoBarra: base.codigo_barra,
          codigoBarraSecundario: base.codigo_barra_secundario,
          sku: base.sku,
          categoria: base.categoria?.nombre ?? null,
          proveedores: proveedores.map((p) => p.nombre),
          unidadMedida: base.unidad_medida,
          factorPack: base.factor_pack,
          activo: base.activo,
        },
      },
    });

    // ── La Bitácora: la ficha, la presentación y los códigos ─────────────
    const deLaFicha = await tx.auditoriaBitacora.findMany({
      where: { entidad: "Producto", entidadId: String(base.id), OR: [{ localId }, { localId: null }] },
      orderBy: { id: "asc" },
    });
    const deVarios = await tx.auditoriaBitacora.findMany({
      where: { grupoId, accion: { in: [ACCION_PRESENTACION, ACCION_DESHACER_PRESENTACION, ACCION_CORREGIR, ACCION_DESHACER] } },
      orderBy: { id: "asc" },
    });
    const unificaciones = unificacionesDelProducto(
      await tx.auditoriaBitacora.findMany({ where: { grupoId, accion: { in: [ACCION_UNIFICAR, ACCION_DESHACER_UNIFICACION] } }, orderBy: { id: "asc" } }),
      base.id
    );
    const filasBitacora = new Map();
    for (const f of deLaFicha) filasBitacora.set(f.id, f);
    for (const f of deVarios) if (mencionaAlProducto(f.cambios, base.id)) filasBitacora.set(f.id, f);

    // ── Compras ──────────────────────────────────────────────────────────
    const lineasCompra = plsAca.length
      ? await tx.pedidoProveedorDetalle.findMany({
          where: { productoLocalId: { in: plsAca }, pedido: { grupoId, depositoId: localId } },
          include: { pedido: { include: { proveedor: { select: { nombre: true } } } } },
          orderBy: { id: "asc" },
        })
      : [];

    // ── Transferencias (la línea es del producto en el DESTINO) ─────────
    const lineasTransf = pls.length
      ? await tx.transferenciaDetalle.findMany({
          where: { productoId: { in: pls.map((p) => p.id) }, transferencia: { OR: [{ origenId: localId }, { destinoId: localId }] } },
          include: { transferencia: true },
          orderBy: { id: "asc" },
        })
      : [];

    // ── Controles y ajustes ──────────────────────────────────────────────
    const auditorias = plsAca.length
      ? await tx.auditoriaStock.findMany({
          where: { localId, productoLocalId: { in: plsAca }, transferenciaId: null, transferenciaDetalleId: null },
          orderBy: { id: "asc" },
        })
      : [];
    const diferencias = plsAca.length
      ? await tx.diferenciaControlStock.findMany({ where: { productoLocalId: { in: plsAca }, control: { localId } }, orderBy: { id: "asc" } })
      : [];

    // ── Ventas por día argentino ─────────────────────────────────────────
    const ventasPorDia = await tx.$queryRaw`
      SELECT to_char("libro_stock_dia"(v."fecha"), 'YYYY-MM-DD') AS "dia",
             count(DISTINCT v."id") FILTER (WHERE v."anuladaEn" IS NULL)::int AS "ventas",
             coalesce(sum(d."cantidad") FILTER (WHERE v."anuladaEn" IS NULL), 0)::text AS "cantidad",
             coalesce(sum(d."subtotal") FILTER (WHERE v."anuladaEn" IS NULL), 0)::text AS "importe",
             count(DISTINCT v."id") FILTER (WHERE v."anuladaEn" IS NOT NULL)::int AS "anuladas",
             coalesce(sum(d."cantidad") FILTER (WHERE v."anuladaEn" IS NOT NULL), 0)::text AS "cantidadAnulada",
             coalesce(sum(d."subtotal") FILTER (WHERE v."anuladaEn" IS NOT NULL), 0)::text AS "importeAnulado",
             max(v."fecha") AS "ultima"
      FROM "VentaDetalle" d JOIN "Venta" v ON v."id" = d."ventaId"
      WHERE d."productoBaseId" = ${base.id} AND v."localId" = ${localId}
      GROUP BY 1`;
    const anulacionesPorDia = await tx.$queryRaw`
      SELECT to_char("libro_stock_dia"(v."anuladaEn"), 'YYYY-MM-DD') AS "dia",
             count(DISTINCT v."id")::int AS "ventas",
             coalesce(sum(d."cantidad"), 0)::text AS "cantidad",
             coalesce(sum(d."subtotal"), 0)::text AS "importe",
             array_agg(DISTINCT v."numero" ORDER BY v."numero") AS "numeros",
             max(v."anuladaEn") AS "ultima"
      FROM "VentaDetalle" d JOIN "Venta" v ON v."id" = d."ventaId"
      WHERE d."productoBaseId" = ${base.id} AND v."localId" = ${localId} AND v."anuladaEn" IS NOT NULL
      GROUP BY 1`;

    // ── Códigos del proveedor ────────────────────────────────────────────
    const vinculos = await tx.productoCodigoProveedor.findMany({
      where: { grupoId, productoBaseId: base.id },
      select: { id: true, proveedorId: true, createdAt: true, proveedor: { select: { nombre: true } } },
    });
    const surtidos = await tx.$queryRaw`
      SELECT s."id", s."proveedorId", s."createdAt", p."nombre" AS "proveedor"
      FROM "CodigoProveedorSurtido" s JOIN "Proveedor" p ON p."id" = s."proveedorId"
      WHERE s."grupoId" = ${grupoId} AND ${base.id} = ANY(s."candidatos")`;
    const detalleDeCodigos = new Map();
    for (const proveedorId of new Set([...vinculos.map((v) => v.proveedorId), ...surtidos.map((s) => s.proveedorId)])) {
      const r = await consultarCodigos(tx, { grupoId, proveedorId, productoId: base.id });
      for (const v of r.vinculos ?? []) detalleDeCodigos.set(v.surtido ? `s${v.surtidoId}` : `v${v.vinculoId}`, v);
    }

    // ── Costo y precio ───────────────────────────────────────────────────
    const precios = await historialDePrecios(tx, { productoBaseId: base.id, grupoId, localId, limite: MAX_CAMBIOS_DE_PRECIO });

    // ── Los nombres que hacen falta ──────────────────────────────────────
    const idsLocales = new Set(lineasTransf.flatMap((l) => [l.transferencia.origenId, l.transferencia.destinoId]));
    for (const l of await tx.local.findMany({ where: { id: { in: [...idsLocales] } }, select: { id: true, nombre: true } })) nombres.set(l.id, l.nombre);
    const idsUsuarios = new Set([
      ...[...filasBitacora.values()].map((f) => f.usuarioId),
      ...unificaciones.flatMap((u) => [u.fila.usuarioId, u.deshecha?.fila.usuarioId]),
      ...auditorias.map((a) => a.userId),
      ...lineasCompra.flatMap((l) => [l.pedido.creadoPorId, l.pedido.recepcionAnuladaPorId]),
      ...lineasTransf.flatMap((l) => [l.transferencia.creadaPor, l.transferencia.canceladaPorId]),
    ].filter(Boolean));
    for (const u of await tx.usuario.findMany({ where: { id: { in: [...idsUsuarios] } }, select: { id: true, nombre: true } })) usuarios.set(u.id, u.nombre);

    // ── Los eventos de la Bitácora ───────────────────────────────────────
    const presentaciones = [];
    for (const f of [...filasBitacora.values()].sort((a, b) => a.id - b.id)) {
      const esPresentacion = f.accion === ACCION_PRESENTACION || f.accion === ACCION_DESHACER_PRESENTACION;
      const esCodigo = f.accion === ACCION_CORREGIR || f.accion === ACCION_DESHACER;
      const cambios = Array.isArray(f.cambios) ? f.cambios : [];
      const propios = esPresentacion ? cambios.filter((c) => Number(c?.presentacion?.productoId) === base.id) : esCodigo ? cambios.filter((c) => mencionaAlProducto(c, base.id)) : cambios;
      if (esPresentacion) {
        presentaciones.push({
          id: f.id,
          stocks: propios.flatMap((c) => (c.presentacion?.stocks ?? []).map((s) => ({ id: Number(s.id), antes: s.antes?.cantidad ?? null, despues: s.despues?.cantidad ?? null }))),
        });
      }
      eventos.push({
        clave: esPresentacion ? clave.presentacion(f.id) : clave.bitacora(f.id),
        tipo: esPresentacion ? TIPO.CAMBIO_PRESENTACION : esCodigo ? TIPO.CODIGO_CORREGIDO : TIPO.FICHA_MODIFICADA,
        instante: aISO(f.createdAt),
        dia: diaDe(f.createdAt),
        localId: null,
        ubicacion: null,
        descripcion: esPresentacion
          ? f.accion === ACCION_DESHACER_PRESENTACION
            ? "Se deshizo un cambio de presentación"
            : "Cambio de presentación (factor del pack o unidad)"
          : esCodigo
            ? f.accion === ACCION_DESHACER
              ? "Se deshizo una corrección de códigos del proveedor"
              : "Corrección de códigos del proveedor"
            : "Modificación de la ficha",
        datos: {
          bitacoraId: f.id,
          accion: f.accion,
          quien: quien(f.usuarioId),
          origen: f.origen ?? null,
          ubicacionDeQuienLoHizo: f.localId ?? null,
          cambios: camposDe(propios),
          ...(esCodigo ? { operacion: `codigos:${f.id}`, proveedor: f.entidadNombre ?? null } : {}),
        },
      });
    }

    // ── Los eventos de las unificaciones ─────────────────────────────────
    // La clave es la referencia del libro de esa escritura: ahí caen sus filas
    // de MovimientoStock (origen UNIFICACION / DESHACER_UNIFICACION).
    for (const u of unificaciones) {
      const otros = u.duplicados.map((d) => `#${d.productoId}${d.nombre ? ` ${d.nombre}` : ""}`).join(", ");
      const comun = {
        operacion: u.operacion,
        rol: u.rol,
        principal: { productoId: u.principalId, nombre: u.principalNombre },
        duplicados: u.duplicados,
        motivo: u.motivo,
      };
      eventos.push({
        clave: u.referencia ? clave.unificacion(u.referencia) : clave.bitacora(u.fila.id),
        tipo: TIPO.UNIFICACION,
        instante: aISO(u.fila.createdAt),
        dia: diaDe(u.fila.createdAt),
        localId: null,
        ubicacion: null,
        descripcion:
          u.rol === "principal"
            ? `Unificación ${u.operacion}: absorbió a ${otros}; su stock pasó a este producto${u.deshecha ? " (después deshecha)" : ""}`
            : `Unificado en #${u.principalId}${u.principalNombre ? ` ${u.principalNombre}` : ""} (${u.operacion}): se desactivó y su stock pasó al principal${u.deshecha ? " (después deshecha)" : ""}`,
        datos: { ...comun, quien: quien(u.fila.usuarioId), deshecha: Boolean(u.deshecha) },
      });
      if (u.deshecha) {
        const f = u.deshecha.fila;
        eventos.push({
          clave: u.deshecha.referencia ? clave.unificacionDeshecha(u.deshecha.referencia) : clave.bitacora(f.id),
          tipo: TIPO.UNIFICACION_DESHECHA,
          instante: aISO(f.createdAt),
          dia: diaDe(f.createdAt),
          localId: null,
          ubicacion: null,
          descripcion:
            u.rol === "principal"
              ? `Se deshizo la unificación ${u.operacion}: se devolvió el stock a ${otros}`
              : `Se deshizo la unificación ${u.operacion}: el producto volvió a estar activo con su stock`,
          datos: { ...comun, quien: quien(f.usuarioId), bitacoraId: f.id },
        });
      }
    }

    // ── Los eventos de compras, por pedido ───────────────────────────────
    const porPedido = new Map();
    for (const l of lineasCompra) {
      const p = porPedido.get(l.pedidoId) ?? { pedido: l.pedido, lineas: [] };
      p.lineas.push(l);
      porPedido.set(l.pedidoId, p);
    }
    for (const { pedido: p, lineas } of porPedido.values()) {
      const comun = {
        pedidoId: p.id,
        proveedor: p.proveedor?.nombre ?? null,
        estado: p.estado,
        factura: p.nroFactura ?? null,
        fechaFactura: aISO(p.fechaFactura),
        ubicaciones: [p.depositoId],
      };
      const sumar = (f) => lineas.reduce((a, l) => a + (num(l[f]) ?? 0), 0);
      eventos.push({
        clave: clave.pedido(p.id),
        tipo: TIPO.PEDIDO_PROVEEDOR,
        instante: aISO(p.createdAt),
        dia: diaDe(p.createdAt),
        localId,
        ubicacion: local.nombre,
        descripcion: `Pedido a proveedor #${p.id}${p.proveedor ? ` a ${p.proveedor.nombre}` : ""} (${p.estado})`,
        datos: {
          ...comun,
          cantidadPedida: sumar("cantidad"),
          presentacion: lineas[0].unidad,
          costo: num(lineas[0].precioCosto),
          creadoPor: quien(p.creadoPorId),
          anuladoEn: aISO(p.fechaAnulado),
        },
      });
      if (p.fechaRecibido) {
        eventos.push({
          clave: clave.recepcion(p.id),
          tipo: TIPO.RECEPCION,
          instante: aISO(p.fechaRecibido),
          dia: diaDe(p.fechaRecibido),
          localId,
          ubicacion: local.nombre,
          descripcion: `Recepción del pedido #${p.id}${p.nroFactura ? `, factura ${p.nroFactura}` : ""}${p.recepcionAnuladaEn ? " (después anulada)" : ""}`,
          datos: {
            ...comun,
            cantidadRecibida: sumar("cantidadRecibida"),
            presentacion: lineas[0].unidad,
            unidadesFisicas: sumar("unidadesFisicas") || null,
            stockIngresado: sumar("stockIngresado") || null,
            costo: num(lineas[0].precioCosto),
            totalFactura: num(p.totalFactura),
            anulada: Boolean(p.recepcionAnuladaEn),
          },
        });
      }
      if (p.recepcionAnuladaEn) {
        eventos.push({
          clave: clave.recepcionAnulada(p.id),
          tipo: TIPO.RECEPCION_ANULADA,
          instante: aISO(p.recepcionAnuladaEn),
          dia: diaDe(p.recepcionAnuladaEn),
          localId,
          ubicacion: local.nombre,
          descripcion: `Recepción del pedido #${p.id} anulada`,
          datos: { ...comun, motivo: p.motivoAnulacionRecepcion ?? null, anuladaPor: quien(p.recepcionAnuladaPorId) },
        });
      }
    }

    // ── Los eventos de transferencias, por transferencia ─────────────────
    const porTransf = new Map();
    for (const l of lineasTransf) {
      const t = porTransf.get(l.transferenciaId) ?? { t: l.transferencia, lineas: [] };
      t.lineas.push(l);
      porTransf.set(l.transferenciaId, t);
    }
    for (const { t, lineas } of porTransf.values()) {
      const enviada = lineas.reduce((a, l) => a + Number(l.cantidad), 0);
      const recibida = lineas.some((l) => l.recibido != null) ? lineas.reduce((a, l) => a + (num(l.recibido) ?? 0), 0) : null;
      const comun = {
        transferenciaId: t.id,
        origen: nombres.get(t.origenId) ?? null,
        destino: nombres.get(t.destinoId) ?? null,
        estado: t.estado,
        cantidadEnviada: enviada,
        cantidadRecibida: recibida,
        presentacion: lineas[0].unidadEnviada ?? null,
        ubicaciones: [t.origenId, t.destinoId],
      };
      const texto = `#${t.id} de ${comun.origen} a ${comun.destino}`;
      if (t.estado === "Pendiente") {
        eventos.push({ clave: clave.transferenciaCreada(t.id), tipo: TIPO.TRANSFERENCIA_CREADA, instante: aISO(t.createdAt), dia: diaDe(t.createdAt), localId: t.origenId, ubicacion: comun.origen, descripcion: `Transferencia ${texto} creada, sin enviar`, datos: { ...comun, creadaPor: quien(t.creadaPor) } });
      } else {
        const cuando = t.fechaEnvio ?? t.createdAt;
        eventos.push({ clave: clave.transferenciaEnviada(t.id), tipo: TIPO.TRANSFERENCIA_ENVIADA, instante: aISO(cuando), dia: diaDe(cuando), localId: t.origenId, ubicacion: comun.origen, descripcion: `Transferencia ${texto} enviada (${t.estado})`, datos: { ...comun, creadaPor: quien(t.creadaPor) } });
      }
      if (t.fechaRecepcion || t.estado === "Recibida") {
        const cuando = t.fechaRecepcion ?? t.updatedAt;
        eventos.push({ clave: clave.transferenciaRecibida(t.id), tipo: TIPO.TRANSFERENCIA_RECIBIDA, instante: aISO(cuando), dia: diaDe(cuando), localId: t.destinoId, ubicacion: comun.destino, descripcion: `Transferencia ${texto} recibida${t.tieneDiferencias ? " con diferencias" : ""}`, datos: { ...comun, conDiferencias: t.tieneDiferencias === true } });
      }
      if (t.canceladaEn) {
        eventos.push({ clave: clave.transferenciaCancelada(t.id), tipo: TIPO.TRANSFERENCIA_CANCELADA, instante: aISO(t.canceladaEn), dia: diaDe(t.canceladaEn), localId: t.origenId, ubicacion: comun.origen, descripcion: `Transferencia ${texto} cancelada`, datos: { ...comun, motivo: t.motivoCancelacion ?? null, canceladaPor: quien(t.canceladaPorId) } });
      }
    }

    // ── Los eventos de controles y ajustes ───────────────────────────────
    for (const a of auditorias) {
      const delControl = a.accion in TEXTO_ACCION_STOCK;
      // Los límites no mueven cantidad: no son parte de la historia del stock.
      if (a.accion === "LIMITES" || (!delControl && a.cantidadAnterior == null && a.cantidadNueva == null)) continue;
      eventos.push({
        clave: clave.ajuste(a.id),
        tipo: delControl ? TIPO.CONTEO : TIPO.AJUSTE_MANUAL,
        instante: aISO(a.createdAt),
        dia: diaDe(a.createdAt),
        localId,
        ubicacion: local.nombre,
        descripcion: delControl ? TEXTO_ACCION_STOCK[a.accion] : `Ajuste manual de stock (${a.accion})`,
        datos: {
          auditoriaStockId: a.id,
          accion: a.accion,
          controlId: a.controlStockId ?? null,
          stockAntes: num(a.cantidadAnterior),
          stockDespues: num(a.cantidadNueva),
          motivo: [a.motivoPrincipal, a.motivo].filter(Boolean).join(" — ") || null,
          quien: quien(a.userId),
        },
      });
    }
    for (const d of diferencias) {
      eventos.push({
        clave: clave.diferencia(d.id),
        tipo: TIPO.DIFERENCIA_CONTROL,
        instante: aISO(d.creadoEn),
        dia: diaDe(d.creadoEn),
        localId,
        ubicacion: local.nombre,
        descripcion: `Diferencia del Control de stock #${d.controlId}${d.puestoEnCero ? " (puesto en cero)" : ""}`,
        datos: { controlId: d.controlId, sistema: num(d.sistema), contado: num(d.contado), diferencia: num(d.diferencia), unidadFisica: d.unidadFisica, importe: num(d.importe), puestoEnCero: d.puestoEnCero },
      });
    }

    // ── Los eventos de ventas ────────────────────────────────────────────
    for (const v of ventasPorDia) {
      eventos.push({
        clave: clave.ventas(localId, v.dia),
        tipo: TIPO.VENTAS,
        instante: aISO(v.ultima),
        dia: v.dia,
        localId,
        ubicacion: local.nombre,
        descripcion: `Ventas del ${v.dia}`,
        datos: {
          ventas: v.ventas,
          cantidad: Number(v.cantidad),
          importe: Number(v.importe),
          anuladas: { ventas: v.anuladas, cantidad: Number(v.cantidadAnulada), importe: Number(v.importeAnulado) },
        },
      });
    }
    for (const v of anulacionesPorDia) {
      eventos.push({
        clave: clave.ventasAnuladas(localId, v.dia),
        tipo: TIPO.VENTAS_ANULADAS,
        instante: aISO(v.ultima),
        dia: v.dia,
        localId,
        ubicacion: local.nombre,
        descripcion: `Ventas anuladas el ${v.dia}`,
        datos: { ventas: v.ventas, cantidad: Number(v.cantidad), importe: Number(v.importe), numeros: (v.numeros ?? []).map(Number) },
      });
    }

    // ── Los eventos de los códigos ───────────────────────────────────────
    for (const v of vinculos) {
      const d = detalleDeCodigos.get(`v${v.id}`) ?? {};
      eventos.push({
        clave: clave.vinculo(v.id),
        tipo: TIPO.CODIGO_PROVEEDOR,
        instante: aISO(v.createdAt),
        dia: diaDe(v.createdAt),
        localId: null,
        ubicacion: null,
        descripcion: `Vínculo con el código ${d.codigo ?? d.texto ?? "?"} de ${v.proveedor?.nombre ?? "el proveedor"}${d.activo === false ? " (hoy dado de baja)" : ""}`,
        datos: { vinculoId: v.id, proveedor: v.proveedor?.nombre ?? null, ...d },
      });
    }
    for (const s of surtidos) {
      const d = detalleDeCodigos.get(`s${s.id}`) ?? {};
      eventos.push({
        clave: clave.surtido(s.id),
        tipo: TIPO.CODIGO_SURTIDO,
        instante: aISO(s.createdAt),
        dia: diaDe(s.createdAt),
        localId: null,
        ubicacion: null,
        descripcion: `Surtido ${d.codigo ?? d.texto ?? ""} de ${s.proveedor}: el código reparte varias variedades`.replace("  ", " "),
        datos: { surtidoId: Number(s.id), proveedor: s.proveedor, ...d },
      });
    }

    // ── Los eventos de costo y precio ────────────────────────────────────
    for (const c of precios?.cambios ?? []) {
      const deUbicacion = c.alcance === "ubicacion";
      eventos.push({
        clave: clave.version(c.campo, c.version),
        tipo: c.campo === "costo" ? TIPO.COSTO : TIPO.PRECIO_VENTA,
        instante: c.cuando,
        dia: diaDe(c.cuando),
        localId: deUbicacion ? c.localId ?? localId : null,
        ubicacion: deUbicacion ? nombres.get(c.localId ?? localId) ?? local.nombre : null,
        descripcion: `${c.campo === "costo" ? "Costo" : "Precio de venta"} ${deUbicacion ? `en ${local.nombre}` : "de la ficha"}: ${c.antes ?? "—"} → ${c.despues ?? "hereda"}`,
        datos: c,
      });
    }

    // ── El libro, la línea de tiempo y el cuadre ─────────────────────────
    const movimientos = asignarDocumentos(
      movimientosCrudos.map((m) => ({ ...m, id: Number(m.id), stockLocalId: Number(m.stockLocalId), localId: Number(m.localId), productoLocalId: Number(m.productoLocalId) })),
      { auditorias, presentaciones }
    );
    const linea = armarLineaDeTiempo({ eventos, movimientos, ubicaciones: nombres });
    const cuadre = cuadreDelStock({ localId, eventos: linea, movimientos, stock });

    const unidades = num(stock?.cantidad) ?? 0;
    const factor = Number(base.factor_pack || 1);
    const presentacion = presentacionCantidadStock(
      {
        stock: unidades,
        unidadMedida: base.unidad_medida,
        factorPack: base.factor_pack,
        sueltosPorUnidad: base.sueltos_por_unidad,
        nombreUnidad: base.nombre_unidad,
        nombreBulto: base.nombre_bulto,
        pesoEsFijo: base.pesoEsFijo,
        pesoReferenciaKg: base.pesoReferenciaKg,
        modoVentaDeposito: base.modoVentaDeposito,
      },
      local.es_deposito === true
    );
    const enBultos = factor > 1 ? fromUnidades({ unidades, factorPack: factor }) : null;

    return {
      producto: { id: base.id, nombre: base.nombre, codigoBarra: base.codigo_barra, unidadMedida: base.unidad_medida, factorPack: base.factor_pack, activo: base.activo },
      ubicacion: { id: local.id, nombre: local.nombre, esDeposito: local.es_deposito === true },
      stockActual: {
        localId: local.id,
        ubicacion: local.nombre,
        tieneFila: Boolean(stock),
        unidades,
        enTransito: num(stock?.enTransito) ?? 0,
        bultos: enBultos ? enBultos.bultos : null,
        sueltas: enBultos ? enBultos.sueltas : null,
        unidadesPorBulto: factor > 1 ? factor : null,
        texto: presentacion.texto,
      },
      cuadre,
      eventos: linea,
      absorbe: unificaciones
        .filter((u) => u.rol === "principal" && !u.deshecha)
        .flatMap((u) => u.duplicados.map((d) => ({ productoId: d.productoId, operacion: u.operacion, unificadoEn: aISO(u.fila.createdAt) }))),
    };
  }
}
