// lib/diagnostico/chequeosDeSalud.js
//
// LOS CHEQUEOS DE SALUD DEL ERP: UNA LISTA FIJA, SOLO LECTURA (2026-12-08).
//
// Lo que corre `ejecutar_chequeos_salud`. Cada chequeo es una pregunta sobre
// los datos —¿hay stock que no coincide con su libro?, ¿un código de barras en
// dos productos?— y devuelve sus registros y con qué herramienta se resuelve.
// Nadie puede mandar una consulta propia: la lista es ésta y el chat elige por
// nombre.
//
// ── RESUMEN Y DETALLE, PAGINADO (2026-12-09) ───────────────────────────────
//
// Antes cada chequeo devolvía su cantidad y hasta 50 ejemplos: en producción
// costos_fuera_de_rango dio 162 y no había forma de ver los otros 112. Ahora:
//
//   · sin nombre, el RESUMEN de todos: cuántos registros, cuántos productos
//     distintos (donde hay productos), cuántos vigentes y cuántos históricos
//     (donde aplica) y cómo pedir el detalle;
//   · con nombre, el DETALLE paginado (`pagina` desde 1, `tamanioPagina` hasta
//     200) y filtrado por lo que ese chequeo admite (`filtros`).
//
// Cada chequeo devuelve TODOS sus registros en un orden estable que termina en
// un id único, y el filtro y la página se aplican después, sobre esa lista: la
// suma de los detalles es el resumen por construcción, y recorrer las páginas
// no repite ni saltea.
//
// Los registros llevan nombres de campo comunes, y los filtros los leen: el
// producto en `productoId` (o `productoIds` si son varios), la ubicación en
// `ubicacionId`, el proveedor en `proveedorId`, la fecha en el campo que el
// chequeo declara (`campoFecha`) y, donde aplica, `estado`.
//
// ── POR QUÉ NINGUNO PUEDE ESCRIBIR ─────────────────────────────────────────
//
// Cada uno corre en su propia transacción abierta con `SET TRANSACTION READ
// ONLY`: Postgres rechaza cualquier escritura, aunque alguien la agregue por
// error. Y con su tope de tiempo (`statement_timeout`): el que se pasa se corta
// solo, se informa como CORTADO y los demás siguen. Una transacción por
// chequeo, y no una para todos, porque una consulta cortada deja la
// transacción inservible y arrastraría a los que vienen detrás.
//
// ── DE UNA SOLA EMPRESA ────────────────────────────────────────────────────
//
// Cada chequeo mira solo la empresa (`Grupo`) del administrador: lo que tiene
// `grupoId` se filtra por él, y lo que vive en una ubicación, por los locales y
// depósitos de la empresa. Sin empresa no corre ninguno. Y el filtro de
// ubicación solo acepta una de la empresa.
//
// ── LO QUE NO ES UN ERROR ──────────────────────────────────────────────────
//
// Las transferencias enviadas sin recibir se muestran agrupadas por local y
// marcadas como informativas: hay locales que a propósito no reciben en el
// sistema, y el ERP no tiene una marca por local que lo diga, así que no se
// puede separar a los que deberían de los que no. No se inventa esa marca.
//
// ── PASADO Y PRESENTE ──────────────────────────────────────────────────────
//
// El único que mezcla cosas que pasaron con cosas que siguen
// pasando es costos_fuera_de_rango: un costo escrito hace meses puede haberse
// corregido después. Cada registro dice si sigue ("vigente") o no
// ("histórico"), juzgando el costo de hoy con el mismo criterio
// (`lib/auditoria/costosFueraDeRango.js`). Los demás ya preguntan por el estado
// de hoy: el stock de hoy, lo abierto hoy, el vínculo activo hoy.

import { REGLAS_DE_INTEGRIDAD } from "@/lib/stock/libro/verificador";
import { costosAplicadosFueraDeRango, ESTADO_COSTO } from "@/lib/auditoria/costosFueraDeRango";
import { ESTADOS_PENDIENTES_DE_RECEPCION } from "@/lib/transferencias/criterioDeCuenta";
import { sinCancelados } from "@/lib/pedidos/estados";
import { ESTADOS_PEDIDO_DEPOSITO_ABIERTOS, ESTADOS_PEDIDO_PROVEEDOR_CERRADOS } from "@/lib/productos/presentacion/cambioDePresentacionServer";
import { ESTADO_PEDIDO_RECEPCION_ANULADA } from "@/lib/compras-proveedor/anularRecepcion";
import { inicioDiaArgentina, finDiaArgentina } from "@/lib/fechas/rangoArgentina";
import { kilosQueFacturaElRenglon } from "@/lib/compras-proveedor/comprobante/precioDeLinea";
import { chequeosDeAnomalias } from "@/lib/anomalias/chequeos";
import { cargarUniverso } from "@/lib/proveedores/listas/cargaErp";
import { productoActivoWhere } from "@/lib/proveedores/listas/productoDeBaja";

export const TOPE_POR_DEFECTO_MS = 15_000;
/** Cuántos días es "abierto hace mucho". */
export const DIAS_VIEJO = 7;
export const TAMANIO_PAGINA_POR_DEFECTO = 50;
export const TAMANIO_PAGINA_MAXIMO = 200;
/**
 * El arreglo del "Comprobante #NaN" de la Bitácora: `0e1db24b`, con su
 * documentación en `aac1cd3c`, del 2026-12-07 15:49 UTC. Lo anterior es la
 * deuda conocida (script `scripts/auditoria/bitacora-comprobante-nan.mjs`); lo
 * posterior quiere decir que el arreglo no alcanzó.
 */
export const ARREGLO_NAN = new Date("2026-12-07T15:49:01Z");

export const ESTADO_CHEQUEO = Object.freeze({ OK: "OK", PROBLEMAS: "PROBLEMAS", INFORMATIVO: "INFORMATIVO", CORTADO: "CORTADO", FALLO: "FALLO" });

/** Los filtros que existen. Cada chequeo declara cuáles admite. */
export const FILTRO = Object.freeze({
  PROVEEDOR: "proveedorId",
  PRODUCTO: "productoId",
  UBICACION: "ubicacionId",
  DESDE: "desde",
  HASTA: "hasta",
  ESTADO: "estado",
});
export const NOMBRES_DE_FILTROS = Object.freeze(Object.values(FILTRO));
export const ESTADOS_DE_REGISTRO = Object.freeze(Object.values(ESTADO_COSTO));

const DIA_MS = 24 * 60 * 60 * 1000;
const hace = (dias, ahora) => new Date(ahora.getTime() - dias * DIA_MS);
const num = (v) => (v === null || v === undefined ? null : Number(v));
const iso = (d) => (d ? new Date(d).toISOString() : null);
const { PROVEEDOR, PRODUCTO, UBICACION, DESDE, HASTA, ESTADO } = FILTRO;

/** Las reglas del verificador del libro que dicen "el stock no es lo que dice su libro". */
const REGLAS_STOCK_VS_LIBRO = REGLAS_DE_INTEGRIDAD.filter((r) => ["saldo-distinto", "fila-viva-sin-cadena"].includes(r.clave));

/** Agrupa registros por ubicación: `{ ubicacionId, ubicacion, <campo>: n }`. */
function porUbicacionDe(registros, campo) {
  const grupos = new Map();
  for (const r of registros) {
    const g = grupos.get(r.ubicacionId) ?? { ubicacionId: r.ubicacionId, ubicacion: r.ubicacion ?? null, [campo]: 0 };
    g[campo] += 1;
    grupos.set(r.ubicacionId, g);
  }
  return [...grupos.values()];
}

/** Los chequeos de los datos. Los de anomalías van detrás (`CHEQUEOS`). */
const CHEQUEOS_DE_DATOS = [
  {
    nombre: "stock_vs_libro",
    descripcion: "El stock de cada producto en cada ubicación coincide con su libro de stock (el último saldo de la cadena).",
    resuelve:
      "Ninguna herramienta del chat: el libro lo escribe la base con un trigger, así que una diferencia es un defecto, no un dato para corregir. Avisar con los ejemplos; el detalle completo lo da scripts/verificar-libro-stock.mjs.",
    filtros: [PRODUCTO, UBICACION],
    conProductos: true,
    // Las mismas reglas que `scripts/verificar-libro-stock.mjs`, no unas parecidas.
    // Las reglas recorren toda la base; lo que devuelven se acota a las
    // ubicaciones de la empresa por el id de su fila de stock.
    correr: async (tx, { localIds }) => {
      const registros = [];
      for (const regla of REGLAS_STOCK_VS_LIBRO) {
        const filas = await tx.$queryRaw`${regla.sql}`;
        const ids = filas.map((f) => Number(f.id));
        const propias = new Map(
          (ids.length
            ? await tx.stockLocal.findMany({ where: { id: { in: ids }, localId: { in: localIds } }, select: { id: true, localId: true, local: { select: { nombre: true } }, producto: { select: { baseId: true } } } })
            : []
          ).map((s) => [s.id, s])
        );
        const deLaRegla = filas
          .filter((f) => propias.has(Number(f.id)))
          .map((f) => {
            const s = propias.get(Number(f.id));
            return { regla: regla.clave, stockLocalId: s.id, ubicacionId: s.localId, ubicacion: s.local?.nombre ?? null, productoId: s.producto?.baseId ?? null, detalle: f.detalle };
          })
          .sort((a, b) => a.stockLocalId - b.stockLocalId);
        registros.push(...deLaRegla);
      }
      return { registros };
    },
  },
  {
    nombre: "inactivos_con_stock",
    descripcion: "Productos inactivos o unificados (la ficha o su fila de la ubicación apagada) con stock distinto de cero.",
    resuelve: "contar_stock para dejarlo en lo que hay de verdad; si es un duplicado que se unificó con stock, revisar la unificación con consultar_historial_producto.",
    filtros: [PRODUCTO, UBICACION],
    conProductos: true,
    correr: async (tx, { localIds }) => {
      const filas = await tx.$queryRaw`
        SELECT s."id", s."localId", l."nombre" AS "local", b."id" AS "productoId", b."nombre" AS "producto",
               s."cantidad", b."activo" AS "fichaActiva", pl."activo" AS "ubicacionActiva"
        FROM "StockLocal" s
        JOIN "ProductoLocal" pl ON pl."id" = s."productoId"
        JOIN "ProductoBase" b ON b."id" = pl."baseId"
        JOIN "Local" l ON l."id" = s."localId"
        WHERE s."localId" = ANY(${localIds}::int[]) AND s."cantidad" <> 0 AND (b."activo" = false OR pl."activo" = false)
        ORDER BY abs(s."cantidad") DESC, s."id"`;
      return {
        registros: filas.map((f) => ({ stockLocalId: f.id, ubicacionId: f.localId, ubicacion: f.local, productoId: f.productoId, producto: f.producto, cantidad: num(f.cantidad), inactiva: f.fichaActiva ? "la fila de la ubicación" : "la ficha" })),
      };
    },
  },
  {
    nombre: "stock_negativo",
    descripcion: "Stock negativo, contado por ubicación.",
    resuelve: "contar_stock en la ubicación, con lo que hay de verdad.",
    filtros: [PRODUCTO, UBICACION],
    conProductos: true,
    correr: async (tx, { localIds }) => {
      const filas = await tx.$queryRaw`
        SELECT s."id", s."localId", l."nombre" AS "local", b."id" AS "productoId", b."nombre" AS "producto", s."cantidad"
        FROM "StockLocal" s
        JOIN "ProductoLocal" pl ON pl."id" = s."productoId"
        JOIN "ProductoBase" b ON b."id" = pl."baseId"
        JOIN "Local" l ON l."id" = s."localId"
        WHERE s."localId" = ANY(${localIds}::int[]) AND s."cantidad" < 0
        ORDER BY l."nombre", s."cantidad", s."id"`;
      return {
        registros: filas.map((f) => ({ stockLocalId: f.id, ubicacionId: f.localId, ubicacion: f.local, productoId: f.productoId, producto: f.producto, cantidad: num(f.cantidad) })),
      };
    },
    resumir: (registros) => ({ porUbicacion: porUbicacionDe(registros, "productos") }),
  },
  {
    nombre: "codigo_repetido",
    descripcion:
      "El mismo código de barras en dos productos activos que se escanean en la misma ubicación (el universo del escáner del POS: los productos activos de esa ubicación, con su principal, su secundario y el código propio del local).",
    resuelve: "editar_producto para sacarle el código al que no corresponde; si son el mismo producto cargado dos veces, previsualizar_unificar_productos.",
    filtros: [PRODUCTO, UBICACION],
    conProductos: true,
    correr: async (tx, { localIds }) => {
      const filas = await tx.$queryRaw`
        WITH codigos AS (
          SELECT pl."localId", b."id" AS "productoId", b."nombre" AS "producto", trim(c) AS "codigo"
          FROM "ProductoLocal" pl
          JOIN "ProductoBase" b ON b."id" = pl."baseId"
          CROSS JOIN LATERAL unnest(ARRAY[b."codigo_barra", b."codigo_barra_secundario", pl."codigo_barra_propio"]) AS c
          WHERE pl."localId" = ANY(${localIds}::int[]) AND pl."activo" = true AND b."activo" = true AND c IS NOT NULL AND trim(c) <> ''
        )
        SELECT k."localId", l."nombre" AS "local", k."codigo",
               array_agg(DISTINCT k."productoId" ORDER BY k."productoId") AS "productoIds",
               array_agg(DISTINCT k."producto") AS "productos"
        FROM codigos k JOIN "Local" l ON l."id" = k."localId"
        GROUP BY k."localId", l."nombre", k."codigo"
        HAVING count(DISTINCT k."productoId") > 1
        ORDER BY l."nombre", k."codigo", k."localId"`;
      return {
        registros: filas.map((f) => ({ ubicacionId: f.localId, ubicacion: f.local, codigo: f.codigo, productoIds: f.productoIds.map(Number), productos: f.productos })),
      };
    },
  },
  {
    nombre: "vinculos_a_inactivos",
    descripcion: "Vínculos del motor de macheo (código del proveedor → producto, y códigos surtidos con candidatos) que apuntan a productos inactivos o unificados.",
    resuelve: "corregir_codigo_proveedor para apuntarlo al producto vivo (después de una unificación, al principal).",
    filtros: [PROVEEDOR, PRODUCTO],
    conProductos: true,
    correr: async (tx, { grupoId }) => {
      const vinculos = await tx.$queryRaw`
        SELECT v."id", v."proveedorId", p."nombre" AS "proveedor", v."codigoInterno", b."id" AS "productoId", b."nombre" AS "producto"
        FROM "ProductoCodigoProveedor" v
        JOIN "ProductoBase" b ON b."id" = v."productoBaseId"
        LEFT JOIN "Proveedor" p ON p."id" = v."proveedorId"
        WHERE v."grupoId" = ${grupoId} AND v."activo" = true AND b."activo" = false
        ORDER BY v."id"`;
      const surtidos = await tx.$queryRaw`
        SELECT s."id", s."proveedorId", p."nombre" AS "proveedor", s."codigoInterno",
               array_agg(b."id" ORDER BY b."id") AS "inactivos"
        FROM "CodigoProveedorSurtido" s
        JOIN "ProductoBase" b ON b."id" = ANY(s."candidatos") AND b."activo" = false
        LEFT JOIN "Proveedor" p ON p."id" = s."proveedorId"
        WHERE s."grupoId" = ${grupoId}
        GROUP BY s."id", s."proveedorId", p."nombre", s."codigoInterno"
        ORDER BY s."id"`;
      return {
        registros: [
          ...vinculos.map((v) => ({ tipo: "vínculo", id: v.id, proveedorId: v.proveedorId, proveedor: v.proveedor, codigo: v.codigoInterno, productoId: v.productoId, producto: v.producto })),
          ...surtidos.map((s) => ({ tipo: "surtido", id: s.id, proveedorId: s.proveedorId, proveedor: s.proveedor, codigo: s.codigoInterno, productoIds: s.inactivos.map(Number) })),
        ],
      };
    },
  },
  {
    nombre: "vinculos_que_no_se_usan",
    descripcion:
      "Vínculos activos (código del proveedor → producto) de un producto activo que el motor de macheo no recibe en ninguna ubicación de la empresa: la factura o la lista lo vuelve a pedir aunque ya esté vinculado.",
    resuelve:
      "Tiene que dar cero: un vínculo activo alcanza para que el producto se reconozca. Si el producto es exclusivo de un local que ya no es de la empresa, corregir_codigo_proveedor para apuntarlo al que se usa; si no, es un defecto de la carga y hay que avisarlo con los ejemplos.",
    filtros: [PROVEEDOR, PRODUCTO],
    conProductos: true,
    // Pregunta con `cargarUniverso`, la función de la carga, y no con otra regla
    // parecida. Que un exclusivo de un local no llegue al depósito está bien, así
    // que el problema es el que no llega a NINGUNA ubicación. Cada una mira solo
    // lo que las anteriores no entregaron, y los depósitos van primero: entregan
    // casi todo.
    correr: async (tx, { grupoId, localIds }) => {
      const depositos = new Set((await tx.grupoDeposito.findMany({ where: { grupoId }, select: { localId: true } })).map((d) => d.localId));
      const ubicaciones = [...localIds].sort((a, b) => depositos.has(b) - depositos.has(a) || a - b);
      const vinculos = await tx.productoCodigoProveedor.findMany({
        where: { grupoId, activo: true, productoBase: productoActivoWhere() },
        orderBy: { id: "asc" },
        select: { id: true, proveedorId: true, productoBaseId: true, codigoInterno: true, proveedor: { select: { nombre: true } }, productoBase: { select: { nombre: true } } },
      });
      const porProveedor = new Map();
      for (const v of vinculos) porProveedor.set(v.proveedorId, [...(porProveedor.get(v.proveedorId) ?? []), v]);
      const sinUsar = [];
      for (const [proveedorId, suyos] of porProveedor) {
        let faltan = suyos;
        for (const localId of ubicaciones) {
          if (faltan.length === 0) break;
          const { vinculosEnUniverso } = await cargarUniverso(tx, { grupoId, proveedorId, localId, vinculos: faltan, select: { id: true } });
          const entregados = new Set(vinculosEnUniverso.map((v) => v.id));
          faltan = faltan.filter((v) => !entregados.has(v.id));
        }
        sinUsar.push(...faltan);
      }
      return {
        registros: sinUsar
          .sort((a, b) => a.id - b.id)
          .map((v) => ({ id: v.id, proveedorId: v.proveedorId, proveedor: v.proveedor.nombre, codigo: v.codigoInterno, productoId: v.productoBaseId, producto: v.productoBase.nombre })),
      };
    },
  },
  {
    nombre: "sin_precio_con_stock",
    descripcion: "Productos activos sin precio de venta (vacío o cero) en una ubicación donde tienen stock. No cuenta combos ni servicios de importe.",
    resuelve: "cambiar_precio_venta en esa ubicación.",
    filtros: [PRODUCTO, UBICACION],
    conProductos: true,
    correr: async (tx, { localIds }) => {
      const filas = await tx.$queryRaw`
        SELECT s."id", s."localId", l."nombre" AS "local", b."id" AS "productoId", b."nombre" AS "producto", s."cantidad", pl."precio_venta" AS "precio"
        FROM "StockLocal" s
        JOIN "ProductoLocal" pl ON pl."id" = s."productoId"
        JOIN "ProductoBase" b ON b."id" = pl."baseId"
        JOIN "Local" l ON l."id" = s."localId"
        WHERE s."localId" = ANY(${localIds}::int[]) AND s."cantidad" > 0 AND pl."activo" = true AND b."activo" = true
          AND b."es_combo" = false AND coalesce(b."modalidad"::text, '') <> 'IMPORTE_VARIABLE'
          AND (pl."precio_venta" IS NULL OR pl."precio_venta" <= 0)
        ORDER BY l."nombre", b."nombre", s."id"`;
      return {
        registros: filas.map((f) => ({ stockLocalId: f.id, ubicacionId: f.localId, ubicacion: f.local, productoId: f.productoId, producto: f.producto, stock: num(f.cantidad), precio: num(f.precio) })),
      };
    },
  },
  {
    nombre: "costos_fuera_de_rango",
    descripcion:
      "Costos escritos por una lista de proveedor fuera del rango de aumento configurado y que nadie eligió a mano (los elegidos a mano se cuentan aparte). La misma consulta y el mismo criterio que la auditoría del despliegue (scripts/auditoria/costos-aplicados-fuera-de-rango.mjs): el rango de la fila, y si falta el de la cabecera. Cada uno trae el costo de hoy en la ubicación de la lista y su estado: vigente si el costo de hoy también queda fuera del rango (contra el costo anterior a la lista), histórico si ya se corrigió.",
    resuelve: "deshacer_lista_proveedor si la lista entera está mal; si es un producto, cambiar_costo con el valor correcto.",
    filtros: [PROVEEDOR, PRODUCTO, UBICACION, DESDE, HASTA, ESTADO],
    conProductos: true,
    conEstado: true,
    campoFecha: "aplicadaEn",
    correr: async (tx, { grupoId }) => {
      const { costos } = await costosAplicadosFueraDeRango(tx, { grupoId });
      // Las que una persona eligió sabiendo son legítimas: se cuentan aparte.
      const sinCampos = ({ grupoId: _g, filaExcel: _f, loEligioUnaPersona: _e, ...r }) => r;
      return {
        registros: costos.filter((x) => !x.loEligioUnaPersona).map(sinCampos),
        elegidas: costos.filter((x) => x.loEligioUnaPersona).map(sinCampos),
      };
    },
    resumir: (_registros, { elegidas = [] }, cumple) => ({ elegidasAMano: elegidas.filter(cumple).length }),
  },
  {
    nombre: "compras_anuladas_con_deuda",
    descripcion: "Compras anuladas (pedido a proveedor ANULADO) cuya cuenta por pagar sigue viva.",
    resuelve: "Ninguna herramienta la anula sola: anular la recepción o el pedido anula la deuda en la misma operación, así que una viva es un defecto. Revisar la compra en Compras a proveedor.",
    filtros: [PROVEEDOR, DESDE, HASTA],
    campoFecha: "anuladoEn",
    correr: async (tx, { grupoId }) => {
      const filas = await tx.cuentaPorPagarProveedor.findMany({
        where: { grupoId, anuladaEn: null, pedido: { estado: ESTADO_PEDIDO_RECEPCION_ANULADA } },
        orderBy: { id: "asc" },
        select: { id: true, total: true, pedidoProveedorId: true, proveedorId: true, proveedor: { select: { nombre: true } }, pedido: { select: { fechaAnulado: true } } },
      });
      return {
        registros: filas.map((c) => ({ cuentaId: c.id, pedidoId: c.pedidoProveedorId, proveedorId: c.proveedorId, proveedor: c.proveedor?.nombre ?? null, total: num(c.total), anuladoEn: iso(c.pedido?.fechaAnulado) })),
      };
    },
  },
  {
    nombre: "ventas_en_espera_viejas",
    descripcion: `Ventas en espera abiertas hace más de ${DIAS_VIEJO} días.`,
    resuelve: "descartar_venta_en_espera, o retomarla en la caja.",
    filtros: [UBICACION, DESDE, HASTA],
    campoFecha: "creadaEn",
    correr: async (tx, { ahora, localIds }) => {
      const filas = await tx.ventaEnEspera.findMany({
        where: { localId: { in: localIds }, creadoEn: { lt: hace(DIAS_VIEJO, ahora) } },
        orderBy: [{ creadoEn: "asc" }, { id: "asc" }],
        select: { id: true, localId: true, creadoEn: true, _count: { select: { renglones: true } } },
      });
      const locales = await nombresDeLocales(tx, filas.map((f) => f.localId));
      return { registros: filas.map((f) => ({ ventaEnEspera: f.id, ubicacionId: f.localId, ubicacion: locales.get(f.localId) ?? null, creadaEn: f.creadoEn.toISOString(), productos: f._count.renglones })) };
    },
  },
  {
    nombre: "recepciones_preparadas_viejas",
    descripcion: `Recepciones preparadas (el comprobante de un pedido a proveedor que todavía no se recibió) abiertas hace más de ${DIAS_VIEJO} días.`,
    resuelve: "borrar_recepcion_preparada si no va, o terminar de recibirla en Recibir mercadería.",
    filtros: [PROVEEDOR, UBICACION, DESDE, HASTA],
    campoFecha: "cargadoEn",
    correr: async (tx, { ahora, grupoId }) => {
      const filas = await tx.comprobanteProveedor.findMany({
        where: { grupoId, pedidoId: { not: null }, estado: { not: "ANULADO" }, createdAt: { lt: hace(DIAS_VIEJO, ahora) } },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, pedidoId: true, numero: true, createdAt: true, proveedorId: true, localOperativoId: true },
      });
      const pedidoIds = [...new Set(filas.map((f) => f.pedidoId))];
      const pedidos = pedidoIds.length ? await tx.pedidoProveedor.findMany({ where: { id: { in: pedidoIds } }, select: { id: true, estado: true } }) : [];
      const abiertos = new Set(pedidos.filter((p) => !ESTADOS_PEDIDO_PROVEEDOR_CERRADOS.includes(p.estado)).map((p) => p.id));
      const viejas = filas.filter((f) => abiertos.has(f.pedidoId));
      const locales = await nombresDeLocales(tx, viejas.map((f) => f.localOperativoId));
      return {
        registros: viejas.map((f) => ({ comprobanteId: f.id, pedidoId: f.pedidoId, numero: f.numero, proveedorId: f.proveedorId, ubicacionId: f.localOperativoId, ubicacion: locales.get(f.localOperativoId) ?? null, cargadoEn: f.createdAt.toISOString() })),
      };
    },
  },
  {
    nombre: "pedidos_deposito_viejos",
    descripcion: `Pedidos de un local al depósito abiertos (borrador, solicitado, preparando o enviando) hace más de ${DIAS_VIEJO} días. La ubicación de cada uno es el local que pidió.`,
    resuelve: "cancelar_pedido_deposito si ya no va, o terminarlo con preparar_pedido_deposito.",
    filtros: [UBICACION, DESDE, HASTA],
    campoFecha: "creadoEn",
    correr: async (tx, { ahora, localIds }) => {
      const filas = await tx.posTransferencia.findMany({
        // En PosTransferencia el origen es el depósito que manda y el destino el
        // local que pidió.
        where: sinCancelados({ destinoId: { in: localIds }, estado: { in: [...ESTADOS_PEDIDO_DEPOSITO_ABIERTOS] }, createdAt: { lt: hace(DIAS_VIEJO, ahora) } }),
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, estado: true, createdAt: true, destinoId: true, origen: { select: { nombre: true } }, destino: { select: { nombre: true } } },
      });
      return { registros: filas.map((f) => ({ pedido: f.id, estado: f.estado, ubicacionId: f.destinoId, local: f.destino?.nombre ?? null, deposito: f.origen?.nombre ?? null, creadoEn: f.createdAt.toISOString() })) };
    },
  },
  {
    nombre: "transferencias_sin_recibir",
    descripcion:
      "Transferencias enviadas que el local de destino todavía no recibió, agrupadas por local. INFORMATIVO: hay locales que a propósito no reciben en el sistema (la opción del local \"no confirma la recepción\"), así que no se marcan como error. La ubicación de cada una es la de destino.",
    resuelve: "Recibirla en el local (Transferencias), o cancelar_transferencia si no salió.",
    informativo: true,
    filtros: [UBICACION, DESDE, HASTA],
    campoFecha: "enviadaEn",
    correr: async (tx, { localIds }) => {
      const filas = await tx.transferencia.findMany({
        where: { destinoId: { in: localIds }, estado: { in: [...ESTADOS_PENDIENTES_DE_RECEPCION] } },
        orderBy: [{ destinoId: "asc" }, { fechaEnvio: "asc" }, { id: "asc" }],
        select: { id: true, estado: true, destinoId: true, fechaEnvio: true, createdAt: true, destino: { select: { nombre: true } }, origen: { select: { nombre: true } } },
      });
      return {
        registros: filas.map((t) => ({ transferencia: t.id, estado: t.estado, origen: t.origen?.nombre ?? null, ubicacionId: t.destinoId, ubicacion: t.destino?.nombre ?? null, enviadaEn: (t.fechaEnvio ?? t.createdAt).toISOString() })),
      };
    },
    resumir: (registros) => {
      const porLocal = new Map();
      for (const t of registros) {
        const g = porLocal.get(t.ubicacionId) ?? { ubicacionId: t.ubicacionId, ubicacion: t.ubicacion, transferencias: 0, laMasVieja: null };
        g.transferencias += 1;
        if (!g.laMasVieja || t.enviadaEn < g.laMasVieja) g.laMasVieja = t.enviadaEn;
        porLocal.set(t.ubicacionId, g);
      }
      return { porLocal: [...porLocal.values()] };
    },
  },
  {
    // (2026-12-15) La recepción #1079: la barra cremac (2364) tenía 35,63 en el
    // pedido —kilos— y la recepción la iba a multiplicar por el peso de la
    // pieza; la Mozzarella Paladini (3749) tenía 14,13 y se recibía en bultos
    // enteros. El caso real es el RENGLÓN, no la ficha: un pedido abierto con
    // kilos con coma en un producto por kilo que se recibe por pieza o por
    // bulto entero, y cuyo papel no trae los kilos. La ficha no se mira: cómo
    // es cada producto lo decide quien lo crea (Emanuel). Solo lista: no
    // corrige nada.
    nombre: "renglones_con_kilos_sin_papel",
    descripcion:
      "Renglones de pedidos a proveedor abiertos, de productos por kilo que se reciben por pieza o por bulto entero, con una cantidad con coma —kilos— y sin papel que traiga los kilos: la recepción la tomaría como piezas (y la multiplicaría por el peso de referencia) o como bultos enteros.",
    resuelve:
      "Si la cantidad son kilos: preparar_recepcion_factura con el papel, que trae los kilos y la recepción los usa. Si son piezas o bultos: editar_pedido_proveedor con la cantidad entera.",
    filtros: [PRODUCTO],
    conProductos: true,
    correr: async (tx, { grupoId }) => {
      const renglones = await tx.pedidoProveedorDetalle.findMany({
        where: {
          pedido: { grupoId, estado: { notIn: [...ESTADOS_PEDIDO_PROVEEDOR_CERRADOS] } },
          producto: { base: { unidad_medida: "kg" } },
        },
        select: {
          id: true,
          pedidoId: true,
          productoLocalId: true,
          cantidad: true,
          kgRecibidos: true,
          producto: {
            select: {
              base: {
                select: { id: true, nombre: true, unidad_medida: true, modoCompraProveedor: true, modoVentaDeposito: true, pesoEsFijo: true, pesoReferenciaKg: true, factor_pack: true },
              },
            },
          },
        },
        orderBy: { id: "asc" },
      });
      // Con coma, y sin kilos ya cargados a mano: los de un producto por pieza
      // los usa la recepción (`kilosEstimados`); por bulto no cuentan.
      const conComa = renglones.filter(
        (r) => !Number.isInteger(Number(r.cantidad)) && (r.producto.base.modoCompraProveedor !== "UNIDAD" || r.kgRecibidos === null)
      );
      const lineas = conComa.length
        ? await tx.comprobanteLinea.findMany({
            where: { comprobante: { pedidoId: { in: conComa.map((r) => r.pedidoId) } } },
            select: { pedidoDetalleId: true, productoLocalId: true, cantidad: true, pesoKg: true, comprobante: { select: { pedidoId: true } } },
          })
        : [];
      const registros = [];
      for (const r of conComa) {
        const b = r.producto.base;
        // Su renglón del papel, como lo enlaza la recepción, o por el producto
        // en el mismo pedido si el renglón no quedó enlazado.
        const suyas = lineas.filter((l) =>
          l.pedidoDetalleId != null ? l.pedidoDetalleId === r.id : l.comprobante.pedidoId === r.pedidoId && l.productoLocalId === r.productoLocalId
        );
        // Los kilos del papel, con la misma función que la recepción.
        const traeKilos = suyas.some((l) => kilosQueFacturaElRenglon({ linea: l, producto: b }).kilos !== null);
        if (traeKilos) continue;
        registros.push({
          productoId: b.id,
          producto: b.nombre,
          pedidoId: r.pedidoId,
          detalleId: r.id,
          cantidad: num(r.cantidad),
          modoCompraProveedor: b.modoCompraProveedor,
          pesoReferenciaKg: num(b.pesoReferenciaKg),
          conPapel: suyas.length > 0,
          loArregla:
            b.modoCompraProveedor === "UNIDAD"
              ? `La recepción tomaría ${num(r.cantidad)} como piezas: ingresaría ${num(r.cantidad)} × ${num(b.pesoReferenciaKg) ?? "?"} kg. Si son kilos, preparar_recepcion_factura con el papel que los trae; si son piezas, editar_pedido_proveedor con la cantidad entera.`
              : `La recepción cuenta bultos enteros y ${num(r.cantidad)} no lo es. Si son kilos, preparar_recepcion_factura con el papel que los trae; si son bultos, editar_pedido_proveedor con la cantidad entera.`,
        });
      }
      return { registros };
    },
  },
  {
    nombre: "bitacora_comprobante_nan",
    descripcion: `Filas de la Bitácora con "Comprobante #NaN" escritas después del arreglo (${ARREGLO_NAN.toISOString()}). Las de antes son la deuda conocida.`,
    resuelve: "Ninguna herramienta: quiere decir que el arreglo del interceptor de la Bitácora no alcanzó para alguna ruta. Avisar con los ejemplos.",
    filtros: [UBICACION, DESDE, HASTA],
    campoFecha: "cuando",
    // La fila guarda su empresa, o al menos su ubicación.
    correr: async (tx, { grupoId, localIds }) => {
      const filas = await tx.auditoriaBitacora.findMany({
        where: { OR: [{ grupoId }, { grupoId: null, localId: { in: localIds } }], entidadId: "NaN", createdAt: { gte: ARREGLO_NAN } },
        orderBy: { id: "asc" },
        select: { id: true, createdAt: true, accion: true, entidad: true, usuarioId: true, localId: true },
      });
      return { registros: filas.map((f) => ({ bitacoraId: f.id, cuando: f.createdAt.toISOString(), accion: f.accion, entidad: f.entidad, usuarioId: f.usuarioId, ubicacionId: f.localId })) };
    },
  },
];

/**
 * TODOS LOS CHEQUEOS: los de los datos y, detrás, los detectores de anomalías
 * operativas (2026-12-17), uno por detector, corridos por este mismo motor
 * (`lib/anomalias/chequeos.js`). Los de antes no cambian ni de orden ni de
 * forma; el detector que ya era un chequeo (stock_vs_libro) no se repite.
 */
export const CHEQUEOS = Object.freeze([...CHEQUEOS_DE_DATOS, ...chequeosDeAnomalias(FILTRO)]);

async function nombresDeLocales(tx, ids) {
  const unicos = [...new Set(ids)];
  if (!unicos.length) return new Map();
  return new Map((await tx.local.findMany({ where: { id: { in: unicos } }, select: { id: true, nombre: true } })).map((l) => [l.id, l.nombre]));
}

/**
 * Los locales y depósitos de una empresa (`Grupo`): lo mismo que
 * `getLocalIdsDeGrupo` de `lib/grupos.js`, pero con el cliente que se le pasa
 * (aquélla usa el global, y los candados corren contra su propia base).
 */
export async function localesDeLaEmpresa(db, grupoId) {
  const [locales, depositos] = await Promise.all([
    db.grupoLocal.findMany({ where: { grupoId }, select: { localId: true } }),
    db.grupoDeposito.findMany({ where: { grupoId }, select: { localId: true } }),
  ]);
  return [...new Set([...locales, ...depositos].map((f) => f.localId))];
}

export const NOMBRES_DE_CHEQUEOS = CHEQUEOS.map((c) => c.nombre);

/** Los filtros que admite cada chequeo, por nombre: lo que publica la herramienta. */
export const FILTROS_POR_CHEQUEO = Object.freeze(Object.fromEntries(CHEQUEOS.map((c) => [c.nombre, Object.freeze([...(c.filtros ?? [])])])));

/** El aviso del resumen: cómo se pide el detalle de un chequeo. */
export const verDetalle = (nombre) => `pasá chequeo: ${nombre} para ver el detalle`;

const esCorte = (e) => /statement timeout|canceling statement|se pasó de su tope/i.test(String(e?.message ?? e)) || e?.meta?.code === "57014";

/** Los productos de un registro: uno, varios o ninguno. */
const productosDe = (r) => (Array.isArray(r.productoIds) ? r.productoIds : r.productoId !== null && r.productoId !== undefined ? [r.productoId] : []);

/** ¿El registro pasa los filtros pedidos? Una función de los filtros ya validados. */
function predicadoDe(chequeo, filtros) {
  const p = [];
  if (filtros[PRODUCTO] !== undefined) p.push((r) => productosDe(r).includes(filtros[PRODUCTO]));
  if (filtros[UBICACION] !== undefined) p.push((r) => r.ubicacionId === filtros[UBICACION]);
  if (filtros[PROVEEDOR] !== undefined) p.push((r) => r.proveedorId === filtros[PROVEEDOR]);
  if (filtros[ESTADO] !== undefined) p.push((r) => r.estado === filtros[ESTADO]);
  const fecha = (r) => (r[chequeo.campoFecha] ? new Date(r[chequeo.campoFecha]).getTime() : null);
  if (filtros[DESDE] !== undefined) {
    const d = inicioDiaArgentina(filtros[DESDE]).getTime();
    p.push((r) => fecha(r) !== null && fecha(r) >= d);
  }
  if (filtros[HASTA] !== undefined) {
    const h = finDiaArgentina(filtros[HASTA]).getTime();
    p.push((r) => fecha(r) !== null && fecha(r) <= h);
  }
  return (r) => p.every((f) => f(r));
}

const FECHA = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Lo que se pidió, validado contra el chequeo y la empresa. Devuelve el error,
 * o null. Los filtros sin valor (undefined o null) no cuentan como pedidos.
 */
function rechazoDelPedido(chequeo, filtros, localIds) {
  const admitidos = chequeo.filtros ?? [];
  const pedidos = Object.keys(filtros);
  const desconocidos = pedidos.filter((k) => !NOMBRES_DE_FILTROS.includes(k));
  if (desconocidos.length) return `No existe el filtro ${desconocidos.join(", ")}. Los que existen: ${NOMBRES_DE_FILTROS.join(", ")}.`;
  const noAdmitidos = pedidos.filter((k) => !admitidos.includes(k));
  if (noAdmitidos.length) {
    return `El chequeo ${chequeo.nombre} no admite ${noAdmitidos.join(", ")}. ${admitidos.length ? `Admite: ${admitidos.join(", ")}.` : "No admite ningún filtro."}`;
  }
  for (const k of [PRODUCTO, UBICACION, PROVEEDOR]) {
    if (filtros[k] !== undefined && !(Number.isInteger(filtros[k]) && filtros[k] > 0)) return `${k} tiene que ser un id: un entero positivo.`;
  }
  if (filtros[UBICACION] !== undefined && !localIds.includes(filtros[UBICACION])) {
    return `La ubicación ${filtros[UBICACION]} no es de esta empresa: los ids salen de listar_ubicaciones.`;
  }
  for (const k of [DESDE, HASTA]) {
    if (filtros[k] !== undefined && !(FECHA.test(String(filtros[k])) && !Number.isNaN(inicioDiaArgentina(filtros[k])?.getTime?.()))) return `${k} va como AAAA-MM-DD.`;
  }
  if (filtros[DESDE] !== undefined && filtros[HASTA] !== undefined && filtros[DESDE] > filtros[HASTA]) return "desde es posterior a hasta.";
  if (filtros[ESTADO] !== undefined && !ESTADOS_DE_REGISTRO.includes(filtros[ESTADO])) return `estado es ${ESTADOS_DE_REGISTRO.join(" o ")}.`;
  return null;
}

/** Corre un chequeo en su transacción de solo lectura, con su tope. */
async function correrUno(db, c, { ahora, grupoId, localIds, topes }) {
  const topeMs = Math.max(1, Math.round(topes[c.nombre] ?? c.topeMs ?? TOPE_POR_DEFECTO_MS));
  const inicio = Date.now();
  try {
    const r = await db.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
        await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = ${topeMs}`);
        return c.correr(tx, { ahora, grupoId, localIds });
      },
      { timeout: topeMs + 5_000, maxWait: 10_000 }
    );
    const { registros = [], ...crudo } = r ?? {};
    return { registros, crudo, duracionMs: Date.now() - inicio };
  } catch (e) {
    const cortado = esCorte(e);
    return {
      estado: cortado ? ESTADO_CHEQUEO.CORTADO : ESTADO_CHEQUEO.FALLO,
      error: cortado ? `Se cortó: pasó su tope de ${topeMs} ms. Los demás chequeos siguieron.` : `No se pudo correr: ${String(e?.message ?? e).slice(0, 300)}`,
      duracionMs: Date.now() - inicio,
    };
  }
}

/** Los números de un conjunto de registros: total, productos, vigentes e históricos. */
function cuentas(c, registros, crudo, cumple) {
  const totalRegistros = registros.length;
  return {
    estado: c.informativo ? ESTADO_CHEQUEO.INFORMATIVO : totalRegistros > 0 ? ESTADO_CHEQUEO.PROBLEMAS : ESTADO_CHEQUEO.OK,
    totalRegistros,
    productosUnicos: c.conProductos ? new Set(registros.flatMap(productosDe)).size : null,
    ...(c.conEstado
      ? { vigentes: registros.filter((r) => r.estado === ESTADO_COSTO.VIGENTE).length, historicos: registros.filter((r) => r.estado === ESTADO_COSTO.HISTORICO).length }
      : {}),
    ...(c.resumir ? c.resumir(registros, crudo, cumple) : {}),
  };
}

/**
 * Corre los chequeos.
 *
 * Sin `nombre`, el RESUMEN de todos: por cada uno su estado, `totalRegistros`,
 * `productosUnicos` (null si el chequeo no es de productos), vigentes e
 * históricos donde aplica, sus filtros y cómo pedir el detalle. Sin filtros ni
 * página: son del detalle.
 *
 * Con `nombre`, el DETALLE: los registros que pasan `filtros`, de a
 * `tamanioPagina` (50 por defecto, hasta 200), la `pagina` pedida (desde 1).
 * Una página fuera de rango vuelve vacía con los totales.
 *
 * Cada chequeo en su transacción de solo lectura y con su tope; uno que falla
 * o se corta no tira a los demás. `chequeos` y `topes` son para los candados
 * (un chequeo lento, un tope chico).
 */
export async function ejecutarChequeos(
  db,
  { grupoId, nombre = null, filtros = {}, pagina = null, tamanioPagina = null, chequeos = CHEQUEOS, topes = {}, ahora = new Date() } = {}
) {
  // Sin empresa no se corre nada: un chequeo sin ese filtro vería las demás.
  if (!Number.isInteger(grupoId)) return { ok: false, error: "No se sabe de qué empresa es el usuario: los chequeos no se corren." };
  const pedidos = Object.fromEntries(Object.entries(filtros ?? {}).filter(([, v]) => v !== undefined && v !== null));
  const pideDetalle = Object.keys(pedidos).length > 0 || pagina !== null || tamanioPagina !== null;

  if (!nombre) {
    if (pideDetalle) return { ok: false, error: "Los filtros, pagina y tamanioPagina son del detalle de un chequeo: pasá también chequeo con su nombre." };
    const localIds = await localesDeLaEmpresa(db, grupoId);
    const resultados = [];
    for (const c of chequeos) {
      const r = await correrUno(db, c, { ahora, grupoId, localIds, topes });
      const base = { nombre: c.nombre, descripcion: c.descripcion };
      const pie = { filtros: c.filtros ?? [], verDetalle: verDetalle(c.nombre), resuelve: c.resuelve, duracionMs: r.duracionMs };
      resultados.push(r.error ? { ...base, estado: r.estado, totalRegistros: null, error: r.error, ...pie } : { ...base, ...cuentas(c, r.registros, r.crudo, () => true), ...pie });
    }
    const cuenta = (estado) => resultados.filter((r) => r.estado === estado).length;
    return {
      ok: true,
      modo: "resumen",
      corridos: resultados.length,
      conProblemas: cuenta(ESTADO_CHEQUEO.PROBLEMAS),
      cortados: cuenta(ESTADO_CHEQUEO.CORTADO),
      fallidos: cuenta(ESTADO_CHEQUEO.FALLO),
      chequeos: resultados,
    };
  }

  const c = chequeos.find((x) => x.nombre === nombre);
  if (!c) return { ok: false, error: `No hay un chequeo "${nombre}". Los que hay: ${chequeos.map((x) => x.nombre).join(", ")}.` };
  const pag = pagina ?? 1;
  const tam = tamanioPagina ?? TAMANIO_PAGINA_POR_DEFECTO;
  if (!(Number.isInteger(pag) && pag >= 1)) return { ok: false, error: "pagina va desde 1." };
  if (!(Number.isInteger(tam) && tam >= 1 && tam <= TAMANIO_PAGINA_MAXIMO)) return { ok: false, error: `tamanioPagina va de 1 a ${TAMANIO_PAGINA_MAXIMO}.` };
  const localIds = await localesDeLaEmpresa(db, grupoId);
  const rechazo = rechazoDelPedido(c, pedidos, localIds);
  if (rechazo) return { ok: false, error: rechazo };

  const r = await correrUno(db, c, { ahora, grupoId, localIds, topes });
  const base = { ok: true, modo: "detalle", nombre: c.nombre, descripcion: c.descripcion, filtros: c.filtros ?? [], filtrosAplicados: pedidos };
  if (r.error) return { ...base, estado: r.estado, totalRegistros: null, error: r.error, resuelve: c.resuelve, duracionMs: r.duracionMs };
  const cumple = predicadoDe(c, pedidos);
  const filtrados = r.registros.filter(cumple);
  const desde = (pag - 1) * tam;
  return {
    ...base,
    ...cuentas(c, filtrados, r.crudo, cumple),
    totalPaginas: Math.ceil(filtrados.length / tam),
    pagina: pag,
    tamanioPagina: tam,
    registros: filtrados.slice(desde, desde + tam),
    resuelve: c.resuelve,
    duracionMs: r.duracionMs,
  };
}
