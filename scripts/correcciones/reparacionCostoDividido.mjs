// EL SQL DE LA REPARACIÓN DEL COSTO DIVIDIDO POR EL PACK, Y EL DE SU REVERSIÓN (INC-0016).
//
// También repara la segunda firma (INC-0017, cantidad en unidades con costo por
// bulto) con la fuente "precio del renglón llevado a la unidad": la misma
// tabla, la misma bitácora y la misma reversión, que puede limitarse a sus
// tandas (`armarReversion({ fuentes })`).
//
// Funciones puras: reciben la selección y devuelven texto. No tocan la base.
// La selección no se decide acá: es `seleccionDeLaReparacion` sobre
// `renglonesDelCostoDividido` (`lib/anomalias/costoDivididoPorElPack.js`), la
// misma que lee la auditoría y que corre el chequeo `costo_multiplicado_por_pack`.
//
// ── POR QUÉ LA MIGRACIÓN LLEVA LOS RENGLONES ESCRITOS ──────────────────────
//
// El costo del libro de un día solo existe en JavaScript (`costoCongeladoPorDia`):
// no hay una función de SQL que lo calcule, y escribir una sería un segundo
// motor de conversión al lado del primero. Así que el generador corre la
// selección contra la base y la migración sale con cada renglón, su "antes" y
// su "después". La lista no la escribe nadie a mano: la escribe la función.
//
// ── LO QUE LA MIGRACIÓN VUELVE A COMPROBAR AL APLICARSE ────────────────────
//
//   · Aborta, sin escribir nada, si algún renglón listado es de una venta sin
//     transferencia (comercial), o no trae su fuente de costo: el del libro y
//     su día para "libro del día"; para "precio de la venta al costo", el
//     precio por unidad y que el renglón sea de verdad COSTO_PURO. Mira solo
//     los renglones que existen en la base: en una sin esas ventas (la CI,
//     que aplica las migraciones desde cero) no hay nada que frenar.
//   · Un renglón se toca solo si sigue con el costo Y la ganancia de antes y
//     no tiene ya una fila en "ReparacionCostoVenta". Por eso correrla dos
//     veces no cambia nada la segunda: es idempotente.
//   · Corrige solo `VentaDetalle.precioCosto` y `ganancia`, y `costoTotal`,
//     `gananciaBruta` y `gananciaNeta` de la venta, por la diferencia exacta
//     de los renglones que tocó. No toca stock, cantidades, importes cobrados,
//     transferencias, deudas, caja ni fichas, ni la versión de la venta.
//   · Deja una entrada en la bitácora por venta corregida, con origen MIGRACION.

import { FUENTE_DEL_COSTO, VENTA_AL_COSTO } from "../../lib/anomalias/fuenteDelCosto.js";

/** Lo que la bitácora escribe en `accion`. */
export const ACCION_REPARAR = "venta.reparar_costo";
export const ACCION_REVERTIR = "venta.revertir_reparacion_costo";

const MOTIVO =
  "INC-0016: la recepción con diferencias había dividido dos veces por el pack el costo de un renglón vendido en unidades. " +
  "Costo del Libro de Costos del día de la venta o, en los días sin libro, el precio de la venta al costo. " +
  "INC-0017: la recepción había dejado la cantidad en unidades con el costo del bulto; costo = el precio del renglón llevado a la unidad.";

const texto = (v) => `'${String(v).replace(/'/g, "''")}'`;
const nulo = (v, f) => (v === null || v === undefined ? "NULL" : f(v));

const numero = (v, decimales = 2) => {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`valor no numérico en la reparación: ${v}`);
  return n.toFixed(decimales);
};
const entero = (v) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`id inválido en la reparación: ${v}`);
  return String(n);
};
const fecha = (v) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw new Error(`día inválido en la reparación: ${v}`);
  return `'${v}'::date`;
};
/** Para un comentario de SQL: una sola línea y sin cerrar nada. */
const comentario = (t) => String(t ?? "").replace(/\s+/g, " ").replace(/\*\//g, "").trim();

/**
 * La migración de la reparación.
 *
 * @param {Array<object>} reparar  los renglones `reparable` de la selección.
 * @param {{ generadaEn: string, periodo: { desde: string, hasta: string }, sinFuente?: Array<object> }} meta
 */
export function armarMigracionDeLaReparacion(reparar, { generadaEn, periodo, sinFuente = [] }) {
  if (!reparar.length) throw new Error("no hay renglones que reparar: no se arma una migración vacía");
  const ventas = new Set(reparar.map((r) => r.ventaId));
  const ganancia = reparar.reduce((a, r) => a + Math.round(r.ganancia * 100) - Math.round(r.despues.ganancia * 100), 0) / 100;
  const ordenados = [...reparar].sort((a, b) => a.ventaId - b.ventaId || a.ventaDetalleId - b.ventaDetalleId);
  const fuentes = new Set(Object.values(FUENTE_DEL_COSTO));
  const deLaFuente = (f) => reparar.filter((r) => r.fuenteDelCosto === f).length;

  const filas = ordenados.map((r) => {
    if (!fuentes.has(r.fuenteDelCosto)) throw new Error(`fuente de costo desconocida en el renglón ${r.ventaDetalleId}: ${r.fuenteDelCosto}`);
    const delLibro = r.fuenteDelCosto === FUENTE_DEL_COSTO.LIBRO;
    return (
      `    -- venta ${r.ventaId} (#${r.numero}) · ${comentario(r.ubicacion)} → ${comentario(r.destino)} · ${comentario(r.producto)} · ` +
      `${r.cantidad} (stock ${r.cantidadStock}) · costo ${r.precioCosto} → ${r.despues.precioCosto} · ganancia ${r.ganancia} → ${r.despues.ganancia} · ${r.fuenteDelCosto}\n` +
      `    (${entero(r.ventaDetalleId)}, ${entero(r.ventaId)}, ${numero(r.precioCosto)}, ${numero(r.ganancia)}, ` +
      `${numero(r.despues.precioCosto)}, ${numero(r.despues.ganancia)}, ${texto(r.fuenteDelCosto)}, ` +
      `${delLibro ? numero(r.costoPorUnidadDelLibro, 4) : "NULL"}, ${delLibro ? fecha(r.dia) : "NULL"}, ` +
      `${delLibro ? "NULL" : nulo(r.costoPorUnidadDeLaVenta, (v) => numero(v, 4))})`
    );
  });
  const listaSinFuente = sinFuente.length
    ? sinFuente
        .map((x) => `--   venta ${x.ventaId} (#${x.numero}) renglón ${x.ventaDetalleId} · ${comentario(x.producto)} · ${x.fecha} · ${comentario(x.motivo)}`)
        .join("\n")
    : "--   ninguno";

  return `-- REPARACIÓN DEL COSTO DIVIDIDO DOS VECES POR EL PACK EN LAS VENTAS INTERNAS (INC-0016).
--
-- Generada el ${generadaEn} por scripts/correcciones/generarReparacionCostoDividido.mjs
-- con la selección de lib/anomalias/costoDivididoPorElPack.js —la del chequeo
-- costo_multiplicado_por_pack—, período ${periodo.desde} a ${periodo.hasta}:
-- ${reparar.length} renglones de ${ventas.size} ventas internas, ${numero(ganancia)} de ganancia que no existía.
--   fuente "${FUENTE_DEL_COSTO.LIBRO}": ${deLaFuente(FUENTE_DEL_COSTO.LIBRO)} renglones
--   fuente "${FUENTE_DEL_COSTO.VENTA_AL_COSTO}": ${deLaFuente(FUENTE_DEL_COSTO.VENTA_AL_COSTO)} renglones
--   fuente "${FUENTE_DEL_COSTO.PRECIO_DEL_RENGLON}" (INC-0017): ${deLaFuente(FUENTE_DEL_COSTO.PRECIO_DEL_RENGLON)} renglones
--
-- Cada renglón lleva lo que tenía al generarse y lo que tiene que quedar: el
-- costo del Libro de Costos del DÍA DE LA VENTA o, en los días sin libro y solo
-- en ventas al costo (${VENTA_AL_COSTO}), el precio cobrado, en la escala del
-- renglón; y la ganancia contra ese costo. Se toca solo si sigue con el costo y
-- la ganancia de antes y no está ya en "ReparacionCostoVenta": correrla dos
-- veces no cambia nada la segunda. La cabecera se mueve por la diferencia
-- exacta de lo que se tocó. Aborta sin escribir nada si algún renglón que
-- existe en esta base es de una venta comercial o no trae su fuente de costo;
-- en una base sin esas ventas no hace nada.
--
-- Sin fuente de costo, NO reparados (días sin libro, no ${VENTA_AL_COSTO} o el costo no
-- es el precio ÷ factor):
${listaSinFuente}
--
-- Volver atrás: node scripts/correcciones/reversionReparacionCostoDividido.mjs
-- arma la migración que devuelve cada renglón y cada venta a su valor de antes,
-- leyendo de "ReparacionCostoVenta".

DO $reparacion$
DECLARE
  v record;
  cab record;
  ids int[];
  delta numeric(12,2);
  ventas int := 0;
  renglones int := 0;
BEGIN
  DROP TABLE IF EXISTS pg_temp."_reparacion_costo";
  CREATE TEMP TABLE "_reparacion_costo" (
    "ventaDetalleId" int PRIMARY KEY,
    "ventaId" int NOT NULL,
    "precioCostoAntes" numeric(12,2) NOT NULL,
    "gananciaAntes" numeric(12,2) NOT NULL,
    "precioCostoDespues" numeric(12,2) NOT NULL,
    "gananciaDespues" numeric(12,2) NOT NULL,
    "fuenteDelCosto" text NOT NULL,
    "costoPorUnidadDelLibro" numeric(14,4),
    "diaDelLibro" date,
    "costoPorUnidadDeLaVenta" numeric(14,4)
  );
  INSERT INTO "_reparacion_costo" VALUES
${filas.join(",\n")};

  -- Los dos controles miran solo los renglones que EXISTEN en esta base. En una
  -- base sin esas ventas —la de la CI, que aplica todas las migraciones desde
  -- cero, o una de desarrollo— no hay nada que reparar ni que frenar: el ciclo
  -- de abajo ya las saltea. Sin esto, una venta que no existe se leía como
  -- comercial (no tiene transferencia) y la migración abortaba en cualquier
  -- base que no fuera la que la generó.
  -- Ninguna venta comercial: la causa es de la recepción de una transferencia.
  IF EXISTS (SELECT 1 FROM "_reparacion_costo" r JOIN "Venta" ve ON ve."id" = r."ventaId"
              WHERE NOT EXISTS (SELECT 1 FROM "Transferencia" t WHERE t."ventaId" = r."ventaId")) THEN
    RAISE EXCEPTION 'INC-0016: la reparación lista renglones de ventas sin transferencia (comerciales): %',
      (SELECT string_agg(DISTINCT r."ventaId"::text, ', ') FROM "_reparacion_costo" r JOIN "Venta" ve ON ve."id" = r."ventaId"
        WHERE NOT EXISTS (SELECT 1 FROM "Transferencia" t WHERE t."ventaId" = r."ventaId"));
  END IF;
  -- Ninguno sin su fuente de costo: el libro de su día, o el precio de una
  -- venta que de verdad fue al costo.
  IF EXISTS (SELECT 1 FROM "_reparacion_costo" r JOIN "VentaDetalle" d ON d."id" = r."ventaDetalleId"
              WHERE NOT (
                (r."fuenteDelCosto" = '${FUENTE_DEL_COSTO.LIBRO}' AND r."costoPorUnidadDelLibro" > 0 AND r."diaDelLibro" IS NOT NULL)
                OR (r."fuenteDelCosto" = '${FUENTE_DEL_COSTO.VENTA_AL_COSTO}' AND r."costoPorUnidadDeLaVenta" > 0
                    AND d."tipoPrecioAplicado" = '${VENTA_AL_COSTO}' AND r."gananciaDespues" = 0)
                OR (r."fuenteDelCosto" = '${FUENTE_DEL_COSTO.PRECIO_DEL_RENGLON}' AND r."costoPorUnidadDeLaVenta" > 0
                    AND d."tipoPrecioAplicado" = '${VENTA_AL_COSTO}' AND r."gananciaDespues" = 0
                    AND d."cantidad" = d."cantidadStock"))) THEN
    RAISE EXCEPTION 'INC-0016: la reparación lista renglones sin fuente de costo: %',
      (SELECT string_agg(r."ventaDetalleId"::text, ', ') FROM "_reparacion_costo" r JOIN "VentaDetalle" d ON d."id" = r."ventaDetalleId"
        WHERE NOT (
          (r."fuenteDelCosto" = '${FUENTE_DEL_COSTO.LIBRO}' AND r."costoPorUnidadDelLibro" > 0 AND r."diaDelLibro" IS NOT NULL)
          OR (r."fuenteDelCosto" = '${FUENTE_DEL_COSTO.VENTA_AL_COSTO}' AND r."costoPorUnidadDeLaVenta" > 0
              AND d."tipoPrecioAplicado" = '${VENTA_AL_COSTO}' AND r."gananciaDespues" = 0)
          OR (r."fuenteDelCosto" = '${FUENTE_DEL_COSTO.PRECIO_DEL_RENGLON}' AND r."costoPorUnidadDeLaVenta" > 0
              AND d."tipoPrecioAplicado" = '${VENTA_AL_COSTO}' AND r."gananciaDespues" = 0
              AND d."cantidad" = d."cantidadStock")));
  END IF;

  FOR v IN SELECT DISTINCT r."ventaId" FROM "_reparacion_costo" r ORDER BY 1 LOOP
    SELECT ve."costoTotal", ve."gananciaBruta", ve."gananciaNeta", ve."localId", ve."numero" INTO cab
      FROM "Venta" ve WHERE ve."id" = v."ventaId" FOR UPDATE;
    IF NOT FOUND THEN CONTINUE; END IF;
    PERFORM 1 FROM "VentaDetalle" d WHERE d."ventaId" = v."ventaId" FOR UPDATE;

    -- Los renglones que siguen como estaban al generarse y no se repararon ya.
    SELECT array_agg(r."ventaDetalleId" ORDER BY r."ventaDetalleId"), sum(r."gananciaAntes" - r."gananciaDespues")
      INTO ids, delta
      FROM "_reparacion_costo" r
      JOIN "VentaDetalle" d ON d."id" = r."ventaDetalleId" AND d."ventaId" = r."ventaId"
     WHERE r."ventaId" = v."ventaId"
       AND d."precioCosto" = r."precioCostoAntes" AND d."ganancia" = r."gananciaAntes"
       AND NOT EXISTS (SELECT 1 FROM "ReparacionCostoVenta" x WHERE x."ventaDetalleId" = r."ventaDetalleId");
    IF ids IS NULL THEN CONTINUE; END IF;

    INSERT INTO "ReparacionCostoVenta" (
      "ventaId", "ventaDetalleId", "precioCostoAntes", "precioCostoDespues", "gananciaAntes", "gananciaDespues",
      "ventaCostoTotalAntes", "ventaCostoTotalDespues", "ventaGananciaBrutaAntes", "ventaGananciaBrutaDespues",
      "ventaGananciaNetaAntes", "ventaGananciaNetaDespues", "fuenteDelCosto", "costoPorUnidadDelLibro", "diaDelLibro",
      "costoPorUnidadDeLaVenta")
    SELECT r."ventaId", r."ventaDetalleId", r."precioCostoAntes", r."precioCostoDespues", r."gananciaAntes", r."gananciaDespues",
           cab."costoTotal", cab."costoTotal" + delta, cab."gananciaBruta", cab."gananciaBruta" - delta,
           cab."gananciaNeta", cab."gananciaNeta" - delta, r."fuenteDelCosto", r."costoPorUnidadDelLibro", r."diaDelLibro",
           r."costoPorUnidadDeLaVenta"
      FROM "_reparacion_costo" r WHERE r."ventaDetalleId" = ANY (ids);

    UPDATE "VentaDetalle" d SET "precioCosto" = r."precioCostoDespues", "ganancia" = r."gananciaDespues"
      FROM "_reparacion_costo" r WHERE r."ventaDetalleId" = d."id" AND d."id" = ANY (ids);

    UPDATE "Venta" SET "costoTotal" = "costoTotal" + delta, "gananciaBruta" = "gananciaBruta" - delta,
           "gananciaNeta" = "gananciaNeta" - delta, "updatedAt" = CURRENT_TIMESTAMP
     WHERE "id" = v."ventaId";

    INSERT INTO "AuditoriaBitacora"
      ("createdAt", "usuarioId", "operadorId", "localId", "grupoId", "accion", "entidad", "entidadId", "entidadNombre", "cambios", "origen")
    SELECT CURRENT_TIMESTAMP, NULL, NULL, cab."localId",
           (SELECT gd."grupoId" FROM "GrupoDeposito" gd WHERE gd."localId" = cab."localId" ORDER BY gd."id" LIMIT 1),
           '${ACCION_REPARAR}', 'Venta', v."ventaId"::text, 'Ticket #' || cab."numero",
           jsonb_build_array(jsonb_build_object(
             'entidad', 'Venta', 'nombre', 'Ticket #' || cab."numero", 'id', v."ventaId"::text,
             'motivo', '${MOTIVO.replace(/'/g, "''")}',
             'campos',
               jsonb_build_array(
                 jsonb_build_object('campo', 'costoTotal', 'label', 'Costo total', 'antes', cab."costoTotal", 'despues', cab."costoTotal" + delta),
                 jsonb_build_object('campo', 'gananciaBruta', 'label', 'Ganancia bruta', 'antes', cab."gananciaBruta", 'despues', cab."gananciaBruta" - delta),
                 jsonb_build_object('campo', 'gananciaNeta', 'label', 'Ganancia neta', 'antes', cab."gananciaNeta", 'despues', cab."gananciaNeta" - delta))
               || (SELECT jsonb_agg(c ORDER BY o, k)
                     FROM "_reparacion_costo" r JOIN "VentaDetalle" d ON d."id" = r."ventaDetalleId",
                          LATERAL (VALUES
                            (r."ventaDetalleId", 1, jsonb_build_object('campo', 'precioCosto', 'label', 'Costo · ' || d."nombre" || ' (renglón ' || r."ventaDetalleId" || ', ' || r."fuenteDelCosto" || ')',
                                                    'antes', r."precioCostoAntes", 'despues', r."precioCostoDespues")),
                            (r."ventaDetalleId", 2, jsonb_build_object('campo', 'ganancia', 'label', 'Ganancia · ' || d."nombre" || ' (renglón ' || r."ventaDetalleId" || ')',
                                                    'antes', r."gananciaAntes", 'despues', r."gananciaDespues"))) AS x(o, k, c)
                    WHERE r."ventaDetalleId" = ANY (ids))
           )),
           'MIGRACION';

    ventas := ventas + 1;
    renglones := renglones + cardinality(ids);
  END LOOP;

  DROP TABLE pg_temp."_reparacion_costo";
  RAISE NOTICE 'INC-0016: % renglones reparados en % ventas', renglones, ventas;
END
$reparacion$;
`;
}

/**
 * La migración que vuelve atrás la reparación, leyendo de "ReparacionCostoVenta".
 * No lleva datos: es siempre la misma.
 *
 * Va por tandas —una venta y un momento de reparación—, de la más nueva a la
 * más vieja, y devuelve una tanda solo si la venta y cada uno de sus renglones
 * siguen exactamente en el "después": si alguien los movió desde entonces, esa
 * venta no se toca y se avisa. Correrla dos veces no cambia nada la segunda.
 *
 * Con `fuentes`, solo las tandas cuyos renglones son TODOS de esas fuentes:
 * así se deshace la reparación del INC-0017 (`PRECIO_DEL_RENGLON`) sin tocar
 * la del INC-0016. Se filtra la tanda entera y no el renglón, porque la
 * cabecera de la venta se devuelve por tanda. Sin `fuentes`, todas.
 *
 * @param {{ fuentes?: string[] | null }} [opciones]
 */
export function armarReversion({ fuentes = null } = {}) {
  const conocidas = new Set(Object.values(FUENTE_DEL_COSTO));
  if (fuentes) {
    if (!fuentes.length) throw new Error("la reversión por fuente necesita al menos una fuente");
    for (const f of fuentes) if (!conocidas.has(f)) throw new Error(`fuente de costo desconocida en la reversión: ${f}`);
  }
  const soloEsas = fuentes ? `\n    HAVING bool_and(x."fuenteDelCosto" IN (${fuentes.map(texto).join(", ")}))` : "";
  const alcance = fuentes ? `solo las tandas de la fuente ${fuentes.map((f) => `"${f}"`).join(", ")}` : "todas las tandas";
  return `-- REVERSIÓN DE LA REPARACIÓN DEL COSTO DE VENTAS (INC-0016 / INC-0017): ${alcance}.
--
-- Armada por scripts/correcciones/reversionReparacionCostoDividido.mjs. Devuelve
-- cada renglón y cada venta reparados a su valor de antes, leyendo de
-- "ReparacionCostoVenta", y marca la fila con "revertidaEn". Solo si la venta y
-- sus renglones siguen en el "después"; si no, esa venta no se toca.

DO $reversion$
DECLARE
  t record;
  cab record;
  sigue int;
  ventas int := 0;
  renglones int := 0;
  salteadas text := '';
BEGIN
  FOR t IN
    SELECT x."ventaId", x."reparadaEn", count(*) AS "cuantos",
           min(x."ventaCostoTotalAntes") AS "costoTotalAntes", min(x."ventaCostoTotalDespues") AS "costoTotalDespues",
           min(x."ventaGananciaBrutaAntes") AS "gananciaBrutaAntes", min(x."ventaGananciaBrutaDespues") AS "gananciaBrutaDespues",
           min(x."ventaGananciaNetaAntes") AS "gananciaNetaAntes", min(x."ventaGananciaNetaDespues") AS "gananciaNetaDespues"
      FROM "ReparacionCostoVenta" x
     WHERE x."revertidaEn" IS NULL
     GROUP BY x."ventaId", x."reparadaEn"${soloEsas}
     ORDER BY x."reparadaEn" DESC, x."ventaId"
  LOOP
    SELECT ve."costoTotal", ve."gananciaBruta", ve."gananciaNeta", ve."localId", ve."numero" INTO cab
      FROM "Venta" ve WHERE ve."id" = t."ventaId" FOR UPDATE;
    PERFORM 1 FROM "VentaDetalle" d WHERE d."ventaId" = t."ventaId" FOR UPDATE;
    SELECT count(*) INTO sigue
      FROM "ReparacionCostoVenta" x JOIN "VentaDetalle" d ON d."id" = x."ventaDetalleId" AND d."ventaId" = x."ventaId"
     WHERE x."ventaId" = t."ventaId" AND x."reparadaEn" = t."reparadaEn" AND x."revertidaEn" IS NULL
       AND d."precioCosto" = x."precioCostoDespues" AND d."ganancia" = x."gananciaDespues";
    IF cab IS NULL OR sigue <> t."cuantos"
       OR cab."costoTotal" <> t."costoTotalDespues" OR cab."gananciaBruta" <> t."gananciaBrutaDespues" OR cab."gananciaNeta" <> t."gananciaNetaDespues" THEN
      salteadas := salteadas || ' ' || t."ventaId";
      CONTINUE;
    END IF;

    UPDATE "VentaDetalle" d SET "precioCosto" = x."precioCostoAntes", "ganancia" = x."gananciaAntes"
      FROM "ReparacionCostoVenta" x
     WHERE x."ventaDetalleId" = d."id" AND x."ventaId" = t."ventaId" AND x."reparadaEn" = t."reparadaEn" AND x."revertidaEn" IS NULL;
    UPDATE "Venta" SET "costoTotal" = t."costoTotalAntes", "gananciaBruta" = t."gananciaBrutaAntes",
           "gananciaNeta" = t."gananciaNetaAntes", "updatedAt" = CURRENT_TIMESTAMP
     WHERE "id" = t."ventaId";

    INSERT INTO "AuditoriaBitacora"
      ("createdAt", "usuarioId", "operadorId", "localId", "grupoId", "accion", "entidad", "entidadId", "entidadNombre", "cambios", "origen")
    SELECT CURRENT_TIMESTAMP, NULL, NULL, cab."localId",
           (SELECT gd."grupoId" FROM "GrupoDeposito" gd WHERE gd."localId" = cab."localId" ORDER BY gd."id" LIMIT 1),
           '${ACCION_REVERTIR}', 'Venta', t."ventaId"::text, 'Ticket #' || cab."numero",
           jsonb_build_array(jsonb_build_object(
             'entidad', 'Venta', 'nombre', 'Ticket #' || cab."numero", 'id', t."ventaId"::text,
             'motivo', 'INC-0016: se deshace la reparación del costo y vuelve lo que tenía.',
             'campos', jsonb_build_array(
               jsonb_build_object('campo', 'costoTotal', 'label', 'Costo total', 'antes', t."costoTotalDespues", 'despues', t."costoTotalAntes"),
               jsonb_build_object('campo', 'gananciaBruta', 'label', 'Ganancia bruta', 'antes', t."gananciaBrutaDespues", 'despues', t."gananciaBrutaAntes"),
               jsonb_build_object('campo', 'gananciaNeta', 'label', 'Ganancia neta', 'antes', t."gananciaNetaDespues", 'despues', t."gananciaNetaAntes"))
           )),
           'MIGRACION';

    UPDATE "ReparacionCostoVenta" SET "revertidaEn" = CURRENT_TIMESTAMP
     WHERE "ventaId" = t."ventaId" AND "reparadaEn" = t."reparadaEn" AND "revertidaEn" IS NULL;

    ventas := ventas + 1;
    renglones := renglones + t."cuantos";
  END LOOP;

  IF salteadas <> '' THEN
    RAISE NOTICE 'INC-0016: ventas que cambiaron desde la reparación y no se revierten:%', salteadas;
  END IF;
  RAISE NOTICE 'INC-0016: % renglones revertidos en % ventas', renglones, ventas;
END
$reversion$;
`;
}

/** La reversión de todas las tandas: la del INC-0016, tal como se escribió. */
export const REVERSION_SQL = armarReversion();
