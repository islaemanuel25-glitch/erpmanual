// DESHACER LO QUE UNA LISTA APLICÓ, CONTRA LA BASE.
//
// El criterio —qué se revierte y a qué valor— es de `reversion.js`, que es puro.
// Esto es lo que lo rodea: leer los productos frescos, armar la previa, comparar
// contra lo que la persona vio y escribir. Vivía adentro de `revertir/route.js`
// y salió de ahí tal cual el 2026-10-24, cuando CANCELAR una lista aplicada
// pasó a deshacer lo aplicado (Emanuel): las dos rutas escriben lo mismo con la
// misma función, o el día que una cambie dicen cosas distintas sobre los mismos
// costos.
//
// ── LA BITÁCORA ES LA MISMA ────────────────────────────────────────────────
//
// `escribirReversion` declara `LISTA_PROVEEDOR_REVERTIR` con la importación de
// referencia, en la transacción de quien llama, antes de escribir. Así una
// cancelación queda en el Libro de Costos igual que una reversión: producto por
// producto, con el costo de antes y el de después, quién y cuándo (el contexto
// de request lo abre `requirePerm`, que cada ruta llama primero). Las filas
// quedan con `revertidaEn` y `revertidaPorUsuarioId`.
//
// ── LO QUE NO SE TOCA ──────────────────────────────────────────────────────
//
// Vínculos, lecturas recordadas y los «No»: dicen quién es cada producto, no
// cuánto sale. Acá solo se escriben el costo y la venta del producto y de sus
// ubicaciones, y las marcas de aplicación de la fila.

import { planDeReversion, TEXTO_OMISION } from "./reversion.js";
import { declararOrigenDeCosto, ORIGEN_COSTO } from "../../precios/origenDeCosto.js";
import { operacionDeLaLista } from "../../precios/contextoDePrecio.js";
import { tomarFichasYUbicaciones } from "../../productos/tomarProductos.js";
import { conSuAuditoria, escribirEnLote } from "./escrituraEnLote.js";

/** Los campos de la fila que el plan necesita, y ninguno más. */
const CAMPOS_FILA = {
  id: true,
  filaExcel: true,
  aplicada: true,
  aplicadaEn: true,
  revertidaEn: true,
  costoPrevioAplicacion: true,
  costoAplicado: true,
  ventaAnterior: true,
  ventaNueva: true,
};

const num = (v) => (v === null || v === undefined ? null : Number(v));

/**
 * Los productos de la importación con sus filas aplicadas y sus overrides.
 *
 * Solo lectura. Es el mismo insumo para la previa y para la ejecución: pedirlo
 * dos veces con dos formas distintas es cómo una previa y su ejecución empiezan
 * a decir cosas diferentes.
 *
 * No se pregunta si el producto es del proveedor: sale de las filas que esta
 * lista APLICÓ. Un costo escrito se tiene que poder deshacer aunque después
 * alguien haya sacado al proveedor de la ficha o dado de baja el vínculo.
 */
export async function cargarProductosParaRevertir(db, { importacionId, grupoId }) {
  const filas = await db.importacionListaFila.findMany({
    where: { importacionId, aplicada: true, productoBaseId: { not: null } },
    select: { ...CAMPOS_FILA, productoBaseId: true },
    orderBy: { filaExcel: "asc" },
  });
  const ids = [...new Set(filas.map((f) => f.productoBaseId))];
  if (ids.length === 0) return [];

  const productos = await db.productoBase.findMany({
    where: { id: { in: ids }, grupoId },
    select: { id: true, nombre: true, precio_costo: true, precio_venta: true },
  });
  const overrides = await db.productoLocal.findMany({
    where: { baseId: { in: ids } },
    select: { id: true, baseId: true, localId: true, precio_costo: true, precio_venta: true },
  });
  // Los precios que escribió esta lista, en el orden en que los escribió: una
  // sola consulta para todos los productos. Las de la ficha (`productoLocalId`
  // null) también, porque dicen que el producto tiene historia.
  const historial = await db.precioVentaVersion.findMany({
    where: { operacion: operacionDeLaLista(importacionId), productoBaseId: { in: ids } },
    select: { productoBaseId: true, productoLocalId: true, instante: true, precioAntes: true, precioDespues: true },
    orderBy: { version: "asc" },
  });
  // Y los costos por ubicación. El Libro guarda el que quedó: el de antes es el de
  // la versión anterior de la misma fila, si la tiene.
  const costos = await db.$queryRaw`
    SELECT v."productoBaseId", v."productoLocalId", v."instante",
           a."version" IS NOT NULL AS "conAnterior", a."precioCosto" AS "costoAntes"
    FROM "CostoUbicacionVersion" v
    LEFT JOIN LATERAL (
      SELECT x."version", x."precioCosto" FROM "CostoUbicacionVersion" x
      WHERE x."localId" = v."localId" AND x."productoLocalId" = v."productoLocalId" AND x."version" < v."version"
      ORDER BY x."version" DESC LIMIT 1
    ) a ON true
    WHERE v."operacion" = ${operacionDeLaLista(importacionId)} AND v."productoBaseId" = ANY(${ids}::int[])
    ORDER BY v."version"`;
  const costosPorProducto = new Map();
  for (const v of costos) {
    if (!costosPorProducto.has(v.productoBaseId)) costosPorProducto.set(v.productoBaseId, []);
    costosPorProducto.get(v.productoBaseId).push({ ...v, costoAntes: num(v.costoAntes) });
  }

  const filasPorProducto = new Map();
  for (const f of filas) {
    if (!filasPorProducto.has(f.productoBaseId)) filasPorProducto.set(f.productoBaseId, []);
    filasPorProducto.get(f.productoBaseId).push({
      id: f.id,
      filaExcel: f.filaExcel,
      aplicada: f.aplicada,
      aplicadaEn: f.aplicadaEn,
      revertidaEn: f.revertidaEn,
      costoPrevioAplicacion: num(f.costoPrevioAplicacion),
      costoAplicado: num(f.costoAplicado),
      ventaAnterior: num(f.ventaAnterior),
      ventaNueva: num(f.ventaNueva),
    });
  }
  const overridesPorProducto = new Map();
  for (const o of overrides) {
    if (!overridesPorProducto.has(o.baseId)) overridesPorProducto.set(o.baseId, []);
    overridesPorProducto.get(o.baseId).push({
      id: o.id,
      localId: o.localId,
      precioCosto: num(o.precio_costo),
      precioVenta: num(o.precio_venta),
    });
  }

  const historialPorProducto = new Map();
  for (const v of historial) {
    if (!historialPorProducto.has(v.productoBaseId)) historialPorProducto.set(v.productoBaseId, []);
    historialPorProducto.get(v.productoBaseId).push({
      productoLocalId: v.productoLocalId,
      instante: v.instante,
      precioAntes: num(v.precioAntes),
      precioDespues: num(v.precioDespues),
    });
  }

  return productos.map((p) => ({
    id: p.id,
    nombre: p.nombre,
    precioCostoActual: num(p.precio_costo),
    precioVentaActual: num(p.precio_venta),
    filas: filasPorProducto.get(p.id) ?? [],
    overrides: overridesPorProducto.get(p.id) ?? [],
    historialVentas: historialPorProducto.get(p.id) ?? [],
    historialCostos: costosPorProducto.get(p.id) ?? [],
  }));
}

/** El plan de una importación, leído con `db` (la raíz para la previa, el tx para escribir). */
export async function planDeLaImportacion(db, args) {
  return planDeReversion({ productos: await cargarProductosParaRevertir(db, args) });
}

/**
 * Toma los productos que la lista aplicó, antes de armar el plan que se va a
 * escribir: con la misma función y en el mismo orden que aplicar. La previa no
 * la llama: mirar no hace esperar a nadie.
 */
export async function tomarLoAplicado(tx, importacionId) {
  const filas = await tx.importacionListaFila.findMany({
    where: { importacionId, aplicada: true, productoBaseId: { not: null } },
    select: { productoBaseId: true },
  });
  await tomarFichasYUbicaciones(tx, filas.map((f) => f.productoBaseId));
}

/** Los que quedan afuera, con su texto. */
export function omitidosDelPlan(plan) {
  return plan.items
    .filter((x) => !x.revierte)
    .map((x) => ({
      productoBaseId: x.productoBaseId,
      nombre: x.nombre ?? null,
      motivo: x.motivo,
      texto: TEXTO_OMISION[x.motivo] ?? "No se puede revertir.",
    }));
}

/** La previa lista para mostrar: los números y los omitidos con su texto. */
export function respuestaDePrevia(plan) {
  return {
    resumen: plan.resumen,
    omitidos: omitidosDelPlan(plan),
    // El detalle completo viaja para poder mostrar el primer puñado sin pedirlo
    // de nuevo. La pantalla decide cuánto muestra.
    items: plan.items
      .filter((x) => x.revierte)
      .map((x) => ({
        productoBaseId: x.productoBaseId,
        nombre: x.nombre,
        costoActual: x.costoActual,
        costoDestino: x.costoDestino,
        ventaActual: x.ventaActual,
        ventaDestino: x.ventaDestino,
        ubicaciones: x.overrides.length,
        filasExcel: x.filasExcel,
      })),
  };
}

/**
 * EL CANDADO CONTRA LA PREVIA VIEJA. Los tres números que la persona vio. Si
 * alguno cambió, alguien tocó un producto mientras la previa estaba abierta y
 * lo que se está por escribir no es lo que se aprobó.
 */
export function difiereDeLaPrevia(esperado, resumen) {
  return (
    Number(esperado?.revierten) !== resumen.revierten ||
    Number(esperado?.ventasQueSeTocan) !== resumen.ventasQueSeTocan ||
    Number(esperado?.omitidos) !== resumen.omitidos
  );
}

/**
 * Escribe el plan con `tx`. Declara el origen en el Libro de Costos antes de
 * escribir. Devuelve lo escrito.
 */
export async function escribirReversion(tx, { plan, importacionId, usuarioId, ahora = new Date() }) {
  // Metadata para el Libro de Costos: no cambia qué costo se escribe.
  await declararOrigenDeCosto(tx, { origen: ORIGEN_COSTO.LISTA_PROVEEDOR_REVERTIR, referencia: importacionId });

  // Se junta todo y va en lote, como aplicar (2026-12-27): producto por producto
  // eran cinco idas a la base por cada uno, y una lista muy grande se podía
  // aplicar y no deshacer.
  const items = plan.items.filter((x) => x.revierte);
  const bases = [];
  const locales = [];
  const orden = [];
  for (const item of items) {
    // El maestro. La venta vuelve solo si el plan lo dice: cuando alguien la
    // movió a mano, `ventaDestino` viene en null y no se toca.
    const dataBase = { precio_costo: item.costoDestino };
    if (item.ventaDestino !== null) dataBase.precio_venta = item.ventaDestino;
    bases.push({ id: item.productoBaseId, data: dataBase });
    orden.push({ modelo: "ProductoBase", id: item.productoBaseId });

    for (const ov of item.overrides) {
      const dataLocal = { precio_costo: ov.costoDestino };
      // Con `tocaVenta`, un destino null se escribe: el local no tenía precio propio.
      if (ov.tocaVenta) dataLocal.precio_venta = ov.ventaDestino;
      locales.push({ id: ov.productoLocalId, data: dataLocal });
      orden.push({ modelo: "ProductoLocal", id: ov.productoLocalId });
    }
  }
  await conSuAuditoria(tx, orden, async () => {
    await escribirEnLote(tx, "ProductoBase", bases, ahora);
    await escribirEnLote(tx, "ProductoLocal", locales, ahora);
  });

  // La fila vuelve a contar como pendiente y CONSERVA su lectura
  // confirmada: el trabajo de decidir cómo se lee el precio no se pierde
  // por deshacer la escritura. El historial de la aplicación tampoco se
  // borra: es la prueba de qué se había escrito.
  //
  // ── Y VUELVE TILDADA, QUE ES LA MITAD QUE FALTABA ──────────────────
  //
  // `aplicar` apaga `seleccionada` al escribir —una fila cerrada marcada
  // para aplicar es una contradicción— y acá se la devolvía a pendiente
  // SIN volver a tildarla. El resultado: la fila volvía a contarse entre
  // las que se actualizan y `aplicar`, que consulta por `seleccionada`,
  // no la tocaba nunca más. Deshacer dejaba filas imposibles de aplicar.
  //
  // Es el caso que Emanuel encontró: una lista con tres deshechos y ocho
  // "listas" donde aplicar escribía cero, una y otra vez.
  //
  // Se tilda solo lo SELECCIONABLE y no excluido, que es el mismo
  // criterio con el que nace una fila al conciliar —`seleccionadaPorDefecto
  // = seleccionable`—. Una fila que alguien dejó como está sigue dejada:
  // deshacer devuelve un costo, no borra decisiones. (Cancelar destilda todo
  // después, en su misma transacción: una cancelada no tiene nada para
  // aplicar.)
  const filas = items.flatMap((x) => x.filas);
  if (filas.length > 0) {
    await tx.importacionListaFila.updateMany({
      where: { id: { in: filas }, importacionId },
      data: { aplicada: false, revertidaEn: ahora, revertidaPorUsuarioId: usuarioId },
    });
    await tx.importacionListaFila.updateMany({
      where: { id: { in: filas }, importacionId, seleccionable: true, excluidaManual: false },
      data: { seleccionada: true },
    });
  }

  return {
    productos: items.length,
    filas: filas.length,
    ventas: items.filter((x) => x.ventaDestino !== null).length,
    overrides: locales.length,
  };
}
