// lib/auditoria/pruebaEnCurso.js
//
// LA CAPTURA DE UNA LLAMADA DEL MCP ADENTRO DE UNA SESIÓN DE PRUEBA
// (2026-12-06, primera tanda de revertir_prueba_erp).
//
// Cuando una herramienta que escribe corre dentro de una prueba, el servidor
// MCP arma UNA captura (`nuevaCaptura`) y la pone en el contexto de auditoría
// de cada ruta que llama (`conAuditoriaPropia({ prueba })`). Ahí la llenan los
// mismos lugares que ya registran lo que pasa, sin un registro paralelo:
//
//   · el interceptor de Prisma (`interceptor.js`), que ya ve cada escritura de
//     las tablas que audita, anota además el ESTADO ANTERIOR de cada fila que
//     la ruta crea, edita o borra, de cualquier tabla salvo las de abajo;
//   · `registrarEnBitacora` y el flush anotan el id de la fila de la Bitácora
//     que escriben;
//   · las dos declaraciones de origen que leen los triggers de los libros
//     —stock y costos (`escribirOrigenEnTransaccion`) y precios
//     (`declararContextoDePrecio`)— anotan el txid de su transacción, y con él
//     el servidor encuentra después las filas que esos triggers escribieron.
//
// Fuera de una prueba no hay captura en el contexto y nada de esto corre: ni
// una consulta de más. Lo que hacen los locales u otros usuarios nunca pasa por
// una captura, porque la captura vive en el contexto de ESTA llamada.

import { getStore } from "./contexto.js";

/** Las operaciones de Prisma que escriben. */
export const ESCRITURAS = new Set(["create", "createMany", "update", "updateMany", "upsert", "delete", "deleteMany"]);

/**
 * Tablas cuyas escrituras NO se anotan como filas de la prueba, con su motivo.
 * Las de la Bitácora y los libros ya están referenciadas por id (no son "lo que
 * la herramienta tocó", son el registro de eso); las del MCP y las de la
 * prueba misma son la maquinaria.
 */
export const TABLAS_QUE_NO_SE_ANOTAN = Object.freeze({
  AuditoriaBitacora: "Se referencia por id en `bitacoraIds`.",
  MovimientoStock: "Libro de stock: lo escribe un trigger; se referencia en `libro`.",
  ReinterpretacionDeStock: "Libro de stock: ídem.",
  CostoBaseVersion: "Libro de costos: ídem.",
  CostoUbicacionVersion: "Libro de costos: ídem.",
  PrecioVentaVersion: "Historia de precios: ídem.",
  McpLlamada: "La llamada misma: se referencia en `mcpLlamadaId`.",
  McpConfirmacion: "El primer paso de una herramienta de dos pasos: maquinaria del MCP.",
  PruebaErp: "La prueba misma.",
  PruebaErpRegistro: "El registro de la prueba.",
});

/** Las tablas de los libros que se buscan por txid al cerrar el registro, con su clave. */
export const LIBROS = Object.freeze({
  MovimientoStock: "id",
  ReinterpretacionDeStock: "id",
  CostoBaseVersion: "version",
  CostoUbicacionVersion: "version",
  PrecioVentaVersion: "version",
});

/** Una captura vacía para el registro `registroId`. */
export function nuevaCaptura(registroId) {
  return { registroId, filas: new Map(), enLote: [], bitacoraIds: [], transacciones: new Set() };
}

/** La captura que anota esta escritura, o null. */
export function capturaQueAnota(store, model, operation) {
  const prueba = store?.prueba;
  if (!prueba || !ESCRITURAS.has(operation)) return null;
  if (Object.hasOwn(TABLAS_QUE_NO_SE_ANOTAN, model)) return null;
  return prueba;
}

/**
 * Anota el txid de la transacción `tx` en la captura de la prueba en curso.
 * Sin prueba en curso no consulta nada. Si falla, no rompe la escritura del
 * negocio: el libro de esa transacción queda sin referencia y se avisa.
 */
export async function anotarTransaccionDePrueba(tx) {
  const prueba = getStore()?.prueba;
  if (!prueba) return;
  try {
    const [fila] = await tx.$queryRaw`SELECT txid_current()::text AS "txid"`;
    if (fila?.txid) prueba.transacciones.add(String(fila.txid));
  } catch (e) {
    console.error("[prueba] no se pudo anotar la transacción:", e?.message ?? e);
  }
}

/** Anota en la captura el id de una fila de la Bitácora recién escrita. */
export function anotarBitacoraDePrueba(store, id) {
  if (store?.prueba && id != null) store.prueba.bitacoraIds.push(Number(id));
}
