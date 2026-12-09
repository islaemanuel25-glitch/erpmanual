// lib/auditoria/costosFueraDeRango.js
//
// ¿QUÉ COSTOS ESCRITOS POR UNA LISTA QUEDARON FUERA DEL RANGO DEL PROVEEDOR?
// UN CRITERIO, UN LUGAR, DOS LECTORES.
//
// Los lectores son la auditoría que corre quien despliega
// (`scripts/auditoria/costos-aplicados-fuera-de-rango.mjs`) y el chequeo
// `costos_fuera_de_rango` del MCP (`lib/diagnostico/chequeosDeSalud.js`).
//
// ── POR QUÉ NO ALCANZABA CON COMPARTIR LA PREGUNTA DE LA FILA ──────────────
//
// Hasta el 2026-12-09 los dos importaban `fueraDelRango` y
// `rangoDeLaFilaAplicada`, pero cada uno armaba su consulta y contaba otra cosa:
// el deploy titulaba "Costos fuera de rango: 254" sumando los que una persona
// ELIGIÓ a mano y todas las empresas, y su "Con costos fuera de rango: 10"
// eran IMPORTACIONES, no productos; el chequeo contaba solo los que nadie
// eligió, de una empresa: 162. Mismo criterio de fila, dos números que no se
// podían comparar. Ahora la consulta también vive acá: los dos leen la misma
// lista y el número que importa —los que nadie eligió— sale igual de los dos.
//
// No es `quedaFueraDelRango` del motor, a propósito: el motor lo decide sobre
// la fila entera —confirmaciones, vínculos, aceptaciones— y esto es la pregunta
// sobre el número que quedó guardado.
//
// ── VIGENTE O HISTÓRICO ────────────────────────────────────────────────────
//
// Que el costo haya cambiado después no alcanza para darlo por arreglado: el
// costo de HOY en esa ubicación se juzga con el MISMO criterio —su variación
// contra el costo que había antes de la lista, con el mismo rango—. Si también
// queda afuera, el problema sigue ("vigente"); si no, ya se corrigió
// ("histórico").
//
// Solo lee: ni una escritura. La auditoría la corre contra producción.

import { calcularVariacion } from "../proveedores/listas/calculoCosto.js";
import { precioDeLaUbicacion } from "../precios/precioDeLaUbicacion.js";

const numero = (v) => (v === null || v === undefined ? null : Number(v));
const iso = (d) => (d ? new Date(d).toISOString() : null);

export const ESTADO_COSTO = Object.freeze({ VIGENTE: "vigente", HISTORICO: "histórico" });

/**
 * ¿Este porcentaje queda fuera del rango? Un cero no está afuera de nada: ése
 * es un costo que no se movió. Sin rango, no se puede estar afuera.
 */
export function fueraDelRango(pct, min, max) {
  if (min === null || max === null || pct === null) return false;
  if (pct === 0) return false;
  return pct < min || pct > max;
}

/**
 * El rango con el que se juzga una fila: el CONGELADO EN LA FILA y, si falta,
 * el de la cabecera. Es el mismo orden que `rangoDeLaFila` en el motor.
 */
export function rangoDeLaFilaAplicada(fila, cabecera) {
  return {
    min: numero(fila.aumentoEsperadoMinPct) ?? numero(cabecera?.aumentoEsperadoMinPct),
    max: numero(fila.aumentoEsperadoMaxPct) ?? numero(cabecera?.aumentoEsperadoMaxPct),
  };
}

/**
 * El costo de hoy, juzgado igual que el escrito: su variación contra el costo
 * anterior a la lista (`calcularVariacion`, la del motor) y el mismo rango.
 * Sin costo de hoy —el producto ya no está— no hay nada vigente.
 */
export function estadoDelCostoDeHoy({ costoAnterior, costoActual, min, max }) {
  const { diferenciaPct } = calcularVariacion({ costoAnterior, costoNuevo: costoActual });
  return {
    variacionActualPct: diferenciaPct,
    estado: fueraDelRango(diferenciaPct, min, max) ? ESTADO_COSTO.VIGENTE : ESTADO_COSTO.HISTORICO,
  };
}

/**
 * Todos los costos escritos por una lista fuera de su rango, de una empresa o
 * de todas (`grupoId` null). Los que una persona eligió sabiendo vienen con
 * `loEligioUnaPersona: true`: el lector decide si los cuenta.
 *
 * Orden estable: lo aplicado más nuevo primero y, a igual momento, la fila de
 * id mayor. `conListas` agrega la cabecera de cada importación y cuántos
 * costos escribió (lo que imprime la auditoría).
 *
 * @returns {Promise<{ costos: object[], listas?: Map<number, object> }>}
 */
export async function costosAplicadosFueraDeRango(db, { grupoId = null, conListas = false } = {}) {
  const filas = await db.importacionListaFila.findMany({
    where: { aplicada: true, diferenciaPct: { not: null }, ...(grupoId !== null ? { importacion: { grupoId } } : {}) },
    orderBy: [{ aplicadaEn: { sort: "desc", nulls: "last" } }, { id: "desc" }],
    select: {
      id: true,
      importacionId: true,
      filaExcel: true,
      codigoCrudo: true,
      descripcionProveedor: true,
      diferenciaPct: true,
      aumentoEsperadoMinPct: true,
      aumentoEsperadoMaxPct: true,
      fueraDeRangoAceptadaEn: true,
      costoAnterior: true,
      costoAplicado: true,
      costoMaestroPropuesto: true,
      aplicadaEn: true,
      productoBase: { select: { id: true, nombre: true, precio_costo: true } },
      importacion: {
        select: {
          grupoId: true,
          proveedorId: true,
          localOperativoId: true,
          aumentoEsperadoMinPct: true,
          aumentoEsperadoMaxPct: true,
          proveedor: { select: { nombre: true } },
        },
      },
    },
  });
  const afuera = filas.filter((f) => {
    const { min, max } = rangoDeLaFilaAplicada(f, f.importacion);
    return fueraDelRango(numero(f.diferenciaPct), min, max);
  });

  // El costo de hoy en la ubicación de la lista: el propio de la ubicación si
  // tiene uno de verdad, y si no el de la ficha (`precioDeLaUbicacion`). Y
  // desde cuándo: la última versión del libro de costos de lo que vale.
  const unicos = (xs) => [...new Set(xs.filter((x) => x !== null && x !== undefined))];
  const baseIds = unicos(afuera.map((f) => f.productoBase?.id));
  const ubicacionIds = unicos(afuera.map((f) => f.importacion.localOperativoId));
  const filasUbicacion = baseIds.length
    ? await db.productoLocal.findMany({ where: { baseId: { in: baseIds }, localId: { in: ubicacionIds } }, select: { id: true, baseId: true, localId: true, precio_costo: true } })
    : [];
  const deLaUbicacion = new Map(filasUbicacion.map((p) => [`${p.baseId}:${p.localId}`, p]));
  const ultimaDeLaFicha = new Map(
    (baseIds.length
      ? await db.$queryRaw`SELECT DISTINCT ON ("productoBaseId") "productoBaseId" AS "id", "instante" FROM "CostoBaseVersion" WHERE "productoBaseId" = ANY(${baseIds}::int[]) ORDER BY "productoBaseId", "version" DESC`
      : []
    ).map((v) => [Number(v.id), v.instante])
  );
  const plIds = filasUbicacion.map((p) => p.id);
  const ultimaDeLaUbicacion = new Map(
    (plIds.length
      ? await db.$queryRaw`SELECT DISTINCT ON ("productoLocalId") "productoLocalId" AS "id", "instante" FROM "CostoUbicacionVersion" WHERE "productoLocalId" = ANY(${plIds}::int[]) ORDER BY "productoLocalId", "version" DESC`
      : []
    ).map((v) => [Number(v.id), v.instante])
  );
  const nombres = new Map(
    (ubicacionIds.length ? await db.local.findMany({ where: { id: { in: ubicacionIds } }, select: { id: true, nombre: true } }) : []).map((l) => [l.id, l.nombre])
  );

  const costos = afuera.map((f) => {
    const { min, max } = rangoDeLaFilaAplicada(f, f.importacion);
    const ubicacionId = f.importacion.localOperativoId;
    const base = f.productoBase;
    const pl = base ? deLaUbicacion.get(`${base.id}:${ubicacionId}`) : null;
    const propio = pl && precioDeLaUbicacion(null, pl.precio_costo) !== null;
    const costoActual = base ? numero(precioDeLaUbicacion(base.precio_costo, pl?.precio_costo)) : null;
    const desde = !base ? null : propio ? ultimaDeLaUbicacion.get(pl.id) : ultimaDeLaFicha.get(base.id);
    const costoAnterior = numero(f.costoAnterior);
    const hoy = estadoDelCostoDeHoy({ costoAnterior, costoActual, min, max });
    return {
      filaId: f.id,
      listaId: f.importacionId,
      grupoId: f.importacion.grupoId,
      proveedorId: f.importacion.proveedorId,
      proveedor: f.importacion.proveedor?.nombre ?? null,
      productoId: base?.id ?? null,
      producto: base?.nombre || f.descripcionProveedor || `código ${f.codigoCrudo}`,
      ubicacionId,
      ubicacion: nombres.get(ubicacionId) ?? null,
      costoAnterior,
      // El que se ESCRIBIÓ, no el que se proponía: son distintos cuando alguien
      // cambió la lectura entre conciliar y aplicar.
      costoAplicado: numero(f.costoAplicado) ?? numero(f.costoMaestroPropuesto),
      aplicadaEn: iso(f.aplicadaEn),
      variacionPct: numero(f.diferenciaPct),
      rango: { minPct: min, maxPct: max },
      costoActual,
      costoActualDesde: iso(desde),
      variacionActualPct: hoy.variacionActualPct,
      estado: hoy.estado,
      // La marca que distingue "lo eligió una persona sabiendo" de "se coló".
      // Antes de 27c70832 la columna no existía, así que TODO lo viejo llega
      // en null: eso no prueba que nadie lo eligiera, prueba que no se sabe.
      loEligioUnaPersona: f.fueraDeRangoAceptadaEn !== null,
      filaExcel: f.filaExcel,
    };
  });

  if (!conListas) return { costos };
  const listaIds = unicos(costos.map((x) => x.listaId));
  const [cabeceras, aplicadas] = listaIds.length
    ? await Promise.all([
        db.importacionListaProveedor.findMany({
          where: { id: { in: listaIds } },
          select: { id: true, grupoId: true, estado: true, archivoNombre: true, createdAt: true, conciliadaEn: true, aumentoEsperadoMinPct: true, aumentoEsperadoMaxPct: true, proveedorId: true, proveedor: { select: { nombre: true } } },
        }),
        db.importacionListaFila.groupBy({ by: ["importacionId"], where: { aplicada: true, importacionId: { in: listaIds } }, _count: { _all: true } }),
      ])
    : [[], []];
  const cuantas = new Map(aplicadas.map((a) => [a.importacionId, a._count._all]));
  const listas = new Map(
    cabeceras.map((l) => [
      l.id,
      {
        listaId: l.id,
        grupoId: l.grupoId,
        proveedor: l.proveedor?.nombre ?? `#${l.proveedorId}`,
        archivo: l.archivoNombre,
        estado: l.estado,
        leidaEn: iso(l.conciliadaEn ?? l.createdAt),
        rangoConfigurado: { minPct: numero(l.aumentoEsperadoMinPct), maxPct: numero(l.aumentoEsperadoMaxPct) },
        aplicadas: cuantas.get(l.id) ?? 0,
      },
    ])
  );
  return { costos, listas };
}
