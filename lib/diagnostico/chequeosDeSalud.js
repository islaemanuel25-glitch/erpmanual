// lib/diagnostico/chequeosDeSalud.js
//
// LOS CHEQUEOS DE SALUD DEL ERP: UNA LISTA FIJA, SOLO LECTURA (2026-12-08).
//
// Lo que corre `ejecutar_chequeos_salud`. Cada chequeo es una pregunta sobre
// los datos —¿hay stock que no coincide con su libro?, ¿un código de barras en
// dos productos?— y devuelve cuántos casos hay, hasta 50 ejemplos y con qué
// herramienta se resuelve. Nadie puede mandar una consulta propia: la lista es
// ésta y el chat elige por nombre.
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
// depósitos de la empresa. Sin empresa no corre ninguno.
//
// ── LO QUE NO ES UN ERROR ──────────────────────────────────────────────────
//
// Las transferencias enviadas sin recibir se muestran agrupadas por local y
// marcadas como informativas: hay locales que a propósito no reciben en el
// sistema, y el ERP no tiene una marca por local que lo diga, así que no se
// puede separar a los que deberían de los que no. No se inventa esa marca.

import { REGLAS_DE_INTEGRIDAD } from "@/lib/stock/libro/verificador";
import { fueraDelRango, rangoDeLaFilaAplicada } from "@/lib/auditoria/costosFueraDeRango";
import { ESTADOS_PENDIENTES_DE_RECEPCION } from "@/lib/transferencias/criterioDeCuenta";
import { sinCancelados } from "@/lib/pedidos/estados";
import { ESTADOS_PEDIDO_DEPOSITO_ABIERTOS, ESTADOS_PEDIDO_PROVEEDOR_CERRADOS } from "@/lib/productos/presentacion/cambioDePresentacionServer";
import { ESTADO_PEDIDO_RECEPCION_ANULADA } from "@/lib/compras-proveedor/anularRecepcion";

export const MAX_EJEMPLOS = 50;
export const TOPE_POR_DEFECTO_MS = 15_000;
/** Cuántos días es "abierto hace mucho". */
export const DIAS_VIEJO = 7;
/**
 * El arreglo del "Comprobante #NaN" de la Bitácora: `0e1db24b`, con su
 * documentación en `aac1cd3c`, del 2026-12-07 15:49 UTC. Lo anterior es la
 * deuda conocida (script `scripts/auditoria/bitacora-comprobante-nan.mjs`); lo
 * posterior quiere decir que el arreglo no alcanzó.
 */
export const ARREGLO_NAN = new Date("2026-12-07T15:49:01Z");

export const ESTADO_CHEQUEO = Object.freeze({ OK: "OK", PROBLEMAS: "PROBLEMAS", INFORMATIVO: "INFORMATIVO", CORTADO: "CORTADO", FALLO: "FALLO" });

const DIA_MS = 24 * 60 * 60 * 1000;
const hace = (dias, ahora) => new Date(ahora.getTime() - dias * DIA_MS);
const num = (v) => (v === null || v === undefined ? null : Number(v));
const primeros = (lista) => lista.slice(0, MAX_EJEMPLOS);

/** Las reglas del verificador del libro que dicen "el stock no es lo que dice su libro". */
const REGLAS_STOCK_VS_LIBRO = REGLAS_DE_INTEGRIDAD.filter((r) => ["saldo-distinto", "fila-viva-sin-cadena"].includes(r.clave));

export const CHEQUEOS = Object.freeze([
  {
    nombre: "stock_vs_libro",
    descripcion: "El stock de cada producto en cada ubicación coincide con su libro de stock (el último saldo de la cadena).",
    resuelve:
      "Ninguna herramienta del chat: el libro lo escribe la base con un trigger, así que una diferencia es un defecto, no un dato para corregir. Avisar con los ejemplos; el detalle completo lo da scripts/verificar-libro-stock.mjs.",
    // Las mismas reglas que `scripts/verificar-libro-stock.mjs`, no unas parecidas.
    // Las reglas recorren toda la base; lo que devuelven se acota a las
    // ubicaciones de la empresa por el id de su fila de stock.
    correr: async (tx, { localIds }) => {
      const ejemplos = [];
      for (const regla of REGLAS_STOCK_VS_LIBRO) {
        const filas = await tx.$queryRaw`${regla.sql}`;
        const ids = filas.map((f) => Number(f.id));
        const propias = ids.length
          ? new Set((await tx.stockLocal.findMany({ where: { id: { in: ids }, localId: { in: localIds } }, select: { id: true } })).map((s) => s.id))
          : new Set();
        ejemplos.push(...filas.filter((f) => propias.has(Number(f.id))).map((f) => ({ regla: regla.clave, stockLocalId: Number(f.id), detalle: f.detalle })));
      }
      return { cantidad: ejemplos.length, ejemplos };
    },
  },
  {
    nombre: "inactivos_con_stock",
    descripcion: "Productos inactivos o unificados (la ficha o su fila de la ubicación apagada) con stock distinto de cero.",
    resuelve: "contar_stock para dejarlo en lo que hay de verdad; si es un duplicado que se unificó con stock, revisar la unificación con consultar_historial_producto.",
    correr: async (tx, { localIds }) => {
      const filas = await tx.$queryRaw`
        SELECT s."localId", l."nombre" AS "local", b."id" AS "productoId", b."nombre" AS "producto",
               s."cantidad", b."activo" AS "fichaActiva", pl."activo" AS "ubicacionActiva"
        FROM "StockLocal" s
        JOIN "ProductoLocal" pl ON pl."id" = s."productoId"
        JOIN "ProductoBase" b ON b."id" = pl."baseId"
        JOIN "Local" l ON l."id" = s."localId"
        WHERE s."localId" = ANY(${localIds}::int[]) AND s."cantidad" <> 0 AND (b."activo" = false OR pl."activo" = false)
        ORDER BY abs(s."cantidad") DESC, s."id"`;
      return {
        cantidad: filas.length,
        ejemplos: filas.map((f) => ({ localId: f.localId, local: f.local, productoId: f.productoId, producto: f.producto, cantidad: num(f.cantidad), inactiva: f.fichaActiva ? "la fila de la ubicación" : "la ficha" })),
      };
    },
  },
  {
    nombre: "stock_negativo",
    descripcion: "Stock negativo, contado por ubicación.",
    resuelve: "contar_stock en la ubicación, con lo que hay de verdad.",
    correr: async (tx, { localIds }) => {
      const filas = await tx.$queryRaw`
        SELECT s."localId", l."nombre" AS "local", b."id" AS "productoId", b."nombre" AS "producto", s."cantidad"
        FROM "StockLocal" s
        JOIN "ProductoLocal" pl ON pl."id" = s."productoId"
        JOIN "ProductoBase" b ON b."id" = pl."baseId"
        JOIN "Local" l ON l."id" = s."localId"
        WHERE s."localId" = ANY(${localIds}::int[]) AND s."cantidad" < 0
        ORDER BY l."nombre", s."cantidad", s."id"`;
      const porUbicacion = new Map();
      for (const f of filas) {
        const u = porUbicacion.get(f.localId) ?? { localId: f.localId, local: f.local, productos: 0 };
        u.productos += 1;
        porUbicacion.set(f.localId, u);
      }
      return {
        cantidad: filas.length,
        porUbicacion: [...porUbicacion.values()],
        ejemplos: filas.map((f) => ({ localId: f.localId, local: f.local, productoId: f.productoId, producto: f.producto, cantidad: num(f.cantidad) })),
      };
    },
  },
  {
    nombre: "codigo_repetido",
    descripcion:
      "El mismo código de barras en dos productos activos que se escanean en la misma ubicación (el universo del escáner del POS: los productos activos de esa ubicación, con su principal, su secundario y el código propio del local).",
    resuelve: "editar_producto para sacarle el código al que no corresponde; si son el mismo producto cargado dos veces, previsualizar_unificar_productos.",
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
        ORDER BY l."nombre", k."codigo"`;
      return {
        cantidad: filas.length,
        ejemplos: filas.map((f) => ({ localId: f.localId, local: f.local, codigo: f.codigo, productoIds: f.productoIds, productos: f.productos })),
      };
    },
  },
  {
    nombre: "vinculos_a_inactivos",
    descripcion: "Vínculos del motor de macheo (código del proveedor → producto, y códigos surtidos con candidatos) que apuntan a productos inactivos o unificados.",
    resuelve: "corregir_codigo_proveedor para apuntarlo al producto vivo (después de una unificación, al principal).",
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
        cantidad: vinculos.length + surtidos.length,
        ejemplos: [
          ...vinculos.map((v) => ({ tipo: "vínculo", id: v.id, proveedorId: v.proveedorId, proveedor: v.proveedor, codigo: v.codigoInterno, productoId: v.productoId, producto: v.producto })),
          ...surtidos.map((s) => ({ tipo: "surtido", id: s.id, proveedorId: s.proveedorId, proveedor: s.proveedor, codigo: s.codigoInterno, productosInactivos: s.inactivos })),
        ],
      };
    },
  },
  {
    nombre: "sin_precio_con_stock",
    descripcion: "Productos activos sin precio de venta (vacío o cero) en una ubicación donde tienen stock. No cuenta combos ni servicios de importe.",
    resuelve: "cambiar_precio_venta en esa ubicación.",
    correr: async (tx, { localIds }) => {
      const filas = await tx.$queryRaw`
        SELECT s."localId", l."nombre" AS "local", b."id" AS "productoId", b."nombre" AS "producto", s."cantidad", pl."precio_venta" AS "precio"
        FROM "StockLocal" s
        JOIN "ProductoLocal" pl ON pl."id" = s."productoId"
        JOIN "ProductoBase" b ON b."id" = pl."baseId"
        JOIN "Local" l ON l."id" = s."localId"
        WHERE s."localId" = ANY(${localIds}::int[]) AND s."cantidad" > 0 AND pl."activo" = true AND b."activo" = true
          AND b."es_combo" = false AND coalesce(b."modalidad"::text, '') <> 'IMPORTE_VARIABLE'
          AND (pl."precio_venta" IS NULL OR pl."precio_venta" <= 0)
        ORDER BY l."nombre", b."nombre", s."id"`;
      return {
        cantidad: filas.length,
        ejemplos: filas.map((f) => ({ localId: f.localId, local: f.local, productoId: f.productoId, producto: f.producto, stock: num(f.cantidad), precio: num(f.precio) })),
      };
    },
  },
  {
    nombre: "costos_fuera_de_rango",
    descripcion:
      "Costos escritos por una lista de proveedor fuera del rango de aumento configurado y que nadie eligió a mano. El mismo criterio que la auditoría del despliegue (scripts/auditoria/costos-aplicados-fuera-de-rango.mjs): el rango de la fila, y si falta el de la cabecera.",
    resuelve: "deshacer_lista_proveedor si la lista entera está mal; si es un producto, cambiar_costo con el valor correcto.",
    correr: async (tx, { grupoId }) => {
      const filas = await tx.importacionListaFila.findMany({
        where: { aplicada: true, diferenciaPct: { not: null }, importacion: { grupoId } },
        orderBy: { id: "asc" },
        select: {
          id: true,
          importacionId: true,
          diferenciaPct: true,
          aumentoEsperadoMinPct: true,
          aumentoEsperadoMaxPct: true,
          fueraDeRangoAceptadaEn: true,
          costoAnterior: true,
          costoAplicado: true,
          aplicadaEn: true,
          productoBase: { select: { id: true, nombre: true } },
          importacion: { select: { aumentoEsperadoMinPct: true, aumentoEsperadoMaxPct: true, proveedor: { select: { nombre: true } } } },
        },
      });
      const afuera = filas.filter((f) => {
        const { min, max } = rangoDeLaFilaAplicada(f, f.importacion);
        return fueraDelRango(num(f.diferenciaPct), min, max);
      });
      // Las que una persona eligió sabiendo son legítimas: se cuentan aparte.
      const sinElegir = afuera.filter((f) => f.fueraDeRangoAceptadaEn === null);
      return {
        cantidad: sinElegir.length,
        elegidasAMano: afuera.length - sinElegir.length,
        ejemplos: sinElegir.map((f) => {
          const { min, max } = rangoDeLaFilaAplicada(f, f.importacion);
          return {
            filaId: f.id,
            listaId: f.importacionId,
            proveedor: f.importacion?.proveedor?.nombre ?? null,
            productoId: f.productoBase?.id ?? null,
            producto: f.productoBase?.nombre ?? null,
            costoAnterior: num(f.costoAnterior),
            costoEscrito: num(f.costoAplicado),
            variacionPct: num(f.diferenciaPct),
            rango: { minPct: min, maxPct: max },
            aplicadaEn: f.aplicadaEn?.toISOString?.() ?? null,
          };
        }),
      };
    },
  },
  {
    nombre: "compras_anuladas_con_deuda",
    descripcion: "Compras anuladas (pedido a proveedor ANULADO) cuya cuenta por pagar sigue viva.",
    resuelve: "Ninguna herramienta la anula sola: anular la recepción o el pedido anula la deuda en la misma operación, así que una viva es un defecto. Revisar la compra en Compras a proveedor.",
    correr: async (tx, { grupoId }) => {
      const filas = await tx.cuentaPorPagarProveedor.findMany({
        where: { grupoId, anuladaEn: null, pedido: { estado: ESTADO_PEDIDO_RECEPCION_ANULADA } },
        orderBy: { id: "asc" },
        select: { id: true, total: true, pedidoProveedorId: true, proveedor: { select: { nombre: true } }, pedido: { select: { fechaAnulado: true } } },
      });
      return {
        cantidad: filas.length,
        ejemplos: filas.map((c) => ({ cuentaId: c.id, pedidoId: c.pedidoProveedorId, proveedor: c.proveedor?.nombre ?? null, total: num(c.total), anuladoEn: c.pedido?.fechaAnulado?.toISOString?.() ?? null })),
      };
    },
  },
  {
    nombre: "ventas_en_espera_viejas",
    descripcion: `Ventas en espera abiertas hace más de ${DIAS_VIEJO} días.`,
    resuelve: "descartar_venta_en_espera, o retomarla en la caja.",
    correr: async (tx, { ahora, localIds }) => {
      const filas = await tx.ventaEnEspera.findMany({
        where: { localId: { in: localIds }, creadoEn: { lt: hace(DIAS_VIEJO, ahora) } },
        orderBy: { creadoEn: "asc" },
        select: { id: true, localId: true, creadoEn: true, _count: { select: { renglones: true } } },
      });
      const locales = await nombresDeLocales(tx, filas.map((f) => f.localId));
      return { cantidad: filas.length, ejemplos: filas.map((f) => ({ ventaEnEspera: f.id, localId: f.localId, local: locales.get(f.localId) ?? null, creadaEn: f.creadoEn.toISOString(), productos: f._count.renglones })) };
    },
  },
  {
    nombre: "recepciones_preparadas_viejas",
    descripcion: `Recepciones preparadas (el comprobante de un pedido a proveedor que todavía no se recibió) abiertas hace más de ${DIAS_VIEJO} días.`,
    resuelve: "borrar_recepcion_preparada si no va, o terminar de recibirla en Recibir mercadería.",
    correr: async (tx, { ahora, grupoId }) => {
      const filas = await tx.comprobanteProveedor.findMany({
        where: { grupoId, pedidoId: { not: null }, estado: { not: "ANULADO" }, createdAt: { lt: hace(DIAS_VIEJO, ahora) } },
        orderBy: { createdAt: "asc" },
        select: { id: true, pedidoId: true, numero: true, createdAt: true },
      });
      const pedidoIds = [...new Set(filas.map((f) => f.pedidoId))];
      const pedidos = pedidoIds.length ? await tx.pedidoProveedor.findMany({ where: { id: { in: pedidoIds } }, select: { id: true, estado: true } }) : [];
      const abiertos = new Set(pedidos.filter((p) => !ESTADOS_PEDIDO_PROVEEDOR_CERRADOS.includes(p.estado)).map((p) => p.id));
      const viejas = filas.filter((f) => abiertos.has(f.pedidoId));
      return { cantidad: viejas.length, ejemplos: viejas.map((f) => ({ comprobanteId: f.id, pedidoId: f.pedidoId, numero: f.numero, cargadoEn: f.createdAt.toISOString() })) };
    },
  },
  {
    nombre: "pedidos_deposito_viejos",
    descripcion: `Pedidos de un local al depósito abiertos (borrador, solicitado, preparando o enviando) hace más de ${DIAS_VIEJO} días.`,
    resuelve: "cancelar_pedido_deposito si ya no va, o terminarlo con preparar_pedido_deposito.",
    correr: async (tx, { ahora, localIds }) => {
      const filas = await tx.posTransferencia.findMany({
        // En PosTransferencia el origen es el depósito que manda y el destino el
        // local que pidió.
        where: sinCancelados({ destinoId: { in: localIds }, estado: { in: [...ESTADOS_PEDIDO_DEPOSITO_ABIERTOS] }, createdAt: { lt: hace(DIAS_VIEJO, ahora) } }),
        orderBy: { createdAt: "asc" },
        select: { id: true, estado: true, createdAt: true, origen: { select: { nombre: true } }, destino: { select: { nombre: true } } },
      });
      return { cantidad: filas.length, ejemplos: filas.map((f) => ({ pedido: f.id, estado: f.estado, local: f.destino?.nombre ?? null, deposito: f.origen?.nombre ?? null, creadoEn: f.createdAt.toISOString() })) };
    },
  },
  {
    nombre: "transferencias_sin_recibir",
    descripcion:
      "Transferencias enviadas que el local de destino todavía no recibió, agrupadas por local. INFORMATIVO: hay locales que a propósito no reciben en el sistema, y el ERP no tiene una marca por local que lo diga, así que no se marcan como error.",
    resuelve: "Recibirla en el local (Transferencias), o cancelar_transferencia si no salió.",
    informativo: true,
    correr: async (tx, { localIds }) => {
      const filas = await tx.transferencia.findMany({
        where: { destinoId: { in: localIds }, estado: { in: [...ESTADOS_PENDIENTES_DE_RECEPCION] } },
        orderBy: [{ destinoId: "asc" }, { fechaEnvio: "asc" }, { id: "asc" }],
        select: { id: true, estado: true, destinoId: true, fechaEnvio: true, createdAt: true, destino: { select: { nombre: true } }, origen: { select: { nombre: true } } },
      });
      const porLocal = new Map();
      for (const t of filas) {
        const g = porLocal.get(t.destinoId) ?? { localId: t.destinoId, local: t.destino?.nombre ?? null, transferencias: 0, laMasVieja: null };
        g.transferencias += 1;
        const cuando = (t.fechaEnvio ?? t.createdAt).toISOString();
        if (!g.laMasVieja || cuando < g.laMasVieja) g.laMasVieja = cuando;
        porLocal.set(t.destinoId, g);
      }
      return {
        cantidad: filas.length,
        porLocal: [...porLocal.values()],
        ejemplos: filas.map((t) => ({ transferencia: t.id, estado: t.estado, desde: t.origen?.nombre ?? null, hacia: t.destino?.nombre ?? null, enviadaEn: (t.fechaEnvio ?? t.createdAt).toISOString() })),
      };
    },
  },
  {
    nombre: "bitacora_comprobante_nan",
    descripcion: `Filas de la Bitácora con "Comprobante #NaN" escritas después del arreglo (${ARREGLO_NAN.toISOString()}). Las de antes son la deuda conocida.`,
    resuelve: "Ninguna herramienta: quiere decir que el arreglo del interceptor de la Bitácora no alcanzó para alguna ruta. Avisar con los ejemplos.",
    // La fila guarda su empresa, o al menos su ubicación.
    correr: async (tx, { grupoId, localIds }) => {
      const filas = await tx.auditoriaBitacora.findMany({
        where: { OR: [{ grupoId }, { grupoId: null, localId: { in: localIds } }], entidadId: "NaN", createdAt: { gte: ARREGLO_NAN } },
        orderBy: { id: "asc" },
        select: { id: true, createdAt: true, accion: true, entidad: true, usuarioId: true },
      });
      return { cantidad: filas.length, ejemplos: filas.map((f) => ({ bitacoraId: f.id, cuando: f.createdAt.toISOString(), accion: f.accion, entidad: f.entidad, usuarioId: f.usuarioId })) };
    },
  },
]);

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

const esCorte = (e) => /statement timeout|canceling statement|se pasó de su tope/i.test(String(e?.message ?? e)) || e?.meta?.code === "57014";

/**
 * Corre los chequeos: todos, o uno por nombre. Cada uno en su transacción de
 * solo lectura y con su tope; uno que falla o se corta no tira a los demás.
 * `chequeos` y `topes` son para los candados (un chequeo lento, un tope chico).
 */
export async function ejecutarChequeos(db, { grupoId, nombre = null, chequeos = CHEQUEOS, topes = {}, ahora = new Date() } = {}) {
  // Sin empresa no se corre nada: un chequeo sin ese filtro vería las demás.
  if (!Number.isInteger(grupoId)) return { ok: false, error: "No se sabe de qué empresa es el usuario: los chequeos no se corren." };
  const elegidos = nombre ? chequeos.filter((c) => c.nombre === nombre) : chequeos;
  if (nombre && elegidos.length === 0) {
    return { ok: false, error: `No hay un chequeo "${nombre}". Los que hay: ${chequeos.map((c) => c.nombre).join(", ")}.` };
  }
  const localIds = await localesDeLaEmpresa(db, grupoId);
  const resultados = [];
  for (const c of elegidos) {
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
      const cantidad = Number(r.cantidad) || 0;
      const { ejemplos = [], ...resto } = r;
      resultados.push({
        nombre: c.nombre,
        descripcion: c.descripcion,
        estado: c.informativo ? ESTADO_CHEQUEO.INFORMATIVO : cantidad > 0 ? ESTADO_CHEQUEO.PROBLEMAS : ESTADO_CHEQUEO.OK,
        ...resto,
        cantidad,
        ejemplos: primeros(ejemplos),
        ejemplosMostrados: Math.min(ejemplos.length, MAX_EJEMPLOS),
        resuelve: c.resuelve,
        duracionMs: Date.now() - inicio,
      });
    } catch (e) {
      const cortado = esCorte(e);
      resultados.push({
        nombre: c.nombre,
        descripcion: c.descripcion,
        estado: cortado ? ESTADO_CHEQUEO.CORTADO : ESTADO_CHEQUEO.FALLO,
        cantidad: null,
        error: cortado ? `Se cortó: pasó su tope de ${topeMs} ms. Los demás chequeos siguieron.` : `No se pudo correr: ${String(e?.message ?? e).slice(0, 300)}`,
        resuelve: c.resuelve,
        duracionMs: Date.now() - inicio,
      });
    }
  }
  const cuenta = (estado) => resultados.filter((r) => r.estado === estado).length;
  return {
    ok: true,
    corridos: resultados.length,
    conProblemas: cuenta(ESTADO_CHEQUEO.PROBLEMAS),
    cortados: cuenta(ESTADO_CHEQUEO.CORTADO),
    fallidos: cuenta(ESTADO_CHEQUEO.FALLO),
    chequeos: resultados,
  };
}
