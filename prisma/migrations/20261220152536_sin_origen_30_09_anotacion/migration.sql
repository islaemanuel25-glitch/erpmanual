-- MIGRACIÓN DE DATOS · SIN-ORIGEN-30-09: ANOTAR EL ORIGEN DE LOS MOVIMIENTOS
-- SIN ORIGEN QUE SE EMPAREJAN UNO A UNO CON SU DOCUMENTO.
--
-- NO TOCA EL LIBRO. "MovimientoStock" no se edita ni se borra —su trigger
-- `MovimientoStock_inmutable` lo frena y no se apaga, ni acá ni en ningún
-- lado—. Lo único que escribe es "OrigenAnotadoDeStock", la tabla aparte de la
-- migración anterior, que lee `lib/stock/libro/origenResuelto.js`.
--
-- QUÉ ANOTA. Los movimientos del libro con origen SIN_ORIGEN que cambiaron la
-- CANTIDAD en la ventana en que la aplicación todavía no declaraba el origen:
-- desde el punto cero del libro (2026-09-28 00:19 UTC) hasta que entró
-- `cec81f13` (2026-09-30 13:43 UTC = 10:43 hora argentina). Y de ésos, SOLO los
-- que tienen UN solo documento candidato que además no es candidato de ningún
-- otro movimiento (UNO_A_UNO). Los AMBIGUOS y los SIN PAREJA no se anotan:
-- siguen SIN_ORIGEN y el detector los sigue mostrando.
--
-- CÓMO EMPAREJA (el detalle de cada documento, en el núcleo):
--   · misma ubicación (`localId`) y misma ficha (`productoBaseId`);
--   · el instante del documento a 15 s o menos del movimiento, para los dos
--     lados (antes de `cec81f13` el stock se movía ANTES de crear la venta y la
--     cabecera de la transferencia; después, al revés). El libro no guarda el
--     txid: por eso la ventana y la unicidad;
--   · la cantidad: VENTA lo consumido al crearla (la línea en `cantidadStock`,
--     los componentes si es combo; en la venta interna lo que manda su remito;
--     en la corregida, las líneas de hoy más lo que cada corrección devolvió),
--     CORRECCION_VENTA y ANULACION_VENTA el `impactoStock`, TRANSFERENCIA_ENVIO
--     lo enviado (menos el remito de una venta interna, que va SOLO_TRANSITO),
--     COMPRA_PROVEEDOR el `stockIngresado`, AJUSTE_MANUAL la cantidad FINAL de
--     la auditoría contra la posterior del movimiento, y TRANSFERENCIA_RECEPCION
--     sin cantidad (sale de un plan de conversión que no queda guardado): la
--     ficha en el remito, que el movimiento sume y que caiga en la ventana.
--
-- IDEMPOTENTE. Inserta con ON CONFLICT DO NOTHING sobre el id del movimiento:
-- correrla dos veces no cambia nada la segunda. Y como el libro no cambia, la
-- clasificación de la segunda vez es la misma.
--
-- IMPRIME, al aplicarse, por ubicación: anotados (y cuántos nuevos), ambiguos y
-- sin pareja; y cuántos SIN_ORIGEN del 30/09 quedaron después de la ventana.
-- Con NOTICE, que psql muestra y Prisma no; por eso lo mismo queda como
-- comentario de la tabla (ver al final).
--
-- PROBADA con `scripts/pruebas-db/sinOrigen3009Anotacion.mjs`, que arma el caso
-- con las rutas de la app en una base descartable.
--
-- VOLVER ATRÁS: `scripts/deploy/sin-origen-30-09/reposicion.sql` borra las
-- filas de esta tanda y nada más.

DO $anotacion$
DECLARE
  r record;
  nuevos int;
  resumen text;
BEGIN
  -- Temporal y ON COMMIT DROP: se va sola al terminar, sin un DROP TABLE que
  -- el clasificador del despliegue tome por una tabla de la aplicación.
  CREATE TEMP TABLE "_sin_origen_30_09" ON COMMIT DROP AS
-- <núcleo>
WITH
param AS (
  SELECT TIMESTAMP '2026-09-28 00:19:00' AS desde,
         TIMESTAMP '2026-09-30 13:43:00' AS hasta,
         interval '15 seconds' AS ventana
),
mov AS (
  SELECT m."id", m."localId", m."productoBaseId", m."instante", m."cantidadPosterior",
         COALESCE(m."cantidadPosterior", 0) - COALESCE(m."cantidadAnterior", 0) AS delta
  FROM "MovimientoStock" m CROSS JOIN param p
  WHERE m."origen" = 'SIN_ORIGEN'
    AND m."tipo"::text <> 'ESTADO_INICIAL'
    AND m."instante" >= p.desde AND m."instante" < p.hasta
    AND COALESCE(m."cantidadPosterior", 0) <> COALESCE(m."cantidadAnterior", 0)
),
-- Lo que la venta CONSUMIÓ al crearse, que no siempre es lo que dicen hoy sus
-- líneas: la recepción de una venta interna y la corrección las reescriben.
consumo_venta AS (
  -- La venta interna: el depósito descontó lo que manda el remito, que la
  -- recepción no reescribe (reescribe las líneas de la venta).
  SELECT t."ventaId", pl."baseId" AS "productoBaseId", td."cantidad" AS cantidad
  FROM "Transferencia" t
  JOIN "TransferenciaDetalle" td ON td."transferenciaId" = t."id" AND NOT td."agregadoEnRecepcion"
  JOIN "ProductoLocal" pl ON pl."id" = td."productoId"
  WHERE t."ventaId" IS NOT NULL
  UNION ALL
  -- La venta común: sus líneas de hoy...
  SELECT d."ventaId", d."productoBaseId", COALESCE(d."cantidadStock", d."cantidad")
  FROM "VentaDetalle" d
  WHERE NOT d."esServicio"
    AND NOT EXISTS (SELECT 1 FROM "VentaDetalleComponente" k WHERE k."ventaDetalleId" = d."id")
    AND NOT EXISTS (SELECT 1 FROM "Transferencia" t WHERE t."ventaId" = d."ventaId")
  UNION ALL
  SELECT d."ventaId", k."productoBaseId", k."cantidad"
  FROM "VentaDetalle" d
  JOIN "VentaDetalleComponente" k ON k."ventaDetalleId" = d."id"
  WHERE NOT EXISTS (SELECT 1 FROM "Transferencia" t WHERE t."ventaId" = d."ventaId")
  UNION ALL
  -- ...más lo que cada corrección le devolvió al stock al reescribirlas. La
  -- anulación no reescribe las líneas, y la de recepción es de venta interna.
  SELECT vc."ventaId", pl."baseId", (e.fila ->> 'delta')::numeric
  FROM "VentaCorreccion" vc
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(vc."impactoStock") = 'array' THEN vc."impactoStock" ELSE '[]'::jsonb END
  ) AS e(fila)
  JOIN "ProductoLocal" pl ON pl."id" = (e.fila ->> 'productoLocalId')::int
  WHERE vc."tipo" NOT IN ('ANULACION', 'RECEPCION_TRANSFERENCIA')
    AND NOT EXISTS (SELECT 1 FROM "Transferencia" t WHERE t."ventaId" = vc."ventaId")
),
-- Los documentos de la ventana, con un día de margen para cada lado.
doc AS (
  SELECT 'VENTA'::text AS origen, v."id" AS ref, v."localId", c."productoBaseId",
         -SUM(c.cantidad) AS delta, NULL::numeric AS posterior, v."createdAt" AS instante
  FROM "Venta" v
  CROSS JOIN param p
  JOIN consumo_venta c ON c."ventaId" = v."id"
  WHERE v."createdAt" >= p.desde - interval '1 day' AND v."createdAt" < p.hasta + interval '1 day'
  GROUP BY v."id", v."localId", c."productoBaseId", v."createdAt"

  UNION ALL
  SELECT CASE WHEN vc."tipo" = 'ANULACION' THEN 'ANULACION_VENTA' ELSE 'CORRECCION_VENTA' END,
         vc."id", v."localId", pl."baseId",
         SUM((e.fila ->> 'delta')::numeric), NULL::numeric, vc."createdAt"
  FROM "VentaCorreccion" vc
  CROSS JOIN param p
  JOIN "Venta" v ON v."id" = vc."ventaId"
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(vc."impactoStock") = 'array' THEN vc."impactoStock" ELSE '[]'::jsonb END
  ) AS e(fila)
  JOIN "ProductoLocal" pl ON pl."id" = (e.fila ->> 'productoLocalId')::int
  WHERE vc."createdAt" >= p.desde - interval '1 day' AND vc."createdAt" < p.hasta + interval '1 day'
  GROUP BY vc."id", vc."tipo", v."localId", pl."baseId", vc."createdAt"

  UNION ALL
  SELECT 'TRANSFERENCIA_ENVIO', t."id", t."origenId", pl."baseId",
         -SUM(td."cantidad"), NULL::numeric, COALESCE(t."fechaEnvio", t."createdAt")
  FROM "Transferencia" t
  CROSS JOIN param p
  JOIN "TransferenciaDetalle" td ON td."transferenciaId" = t."id" AND NOT td."agregadoEnRecepcion"
  JOIN "ProductoLocal" pl ON pl."id" = td."productoId"
  WHERE t."createdAt" >= p.desde - interval '1 day' AND t."createdAt" < p.hasta + interval '1 day'
    AND t."ventaId" IS NULL
  GROUP BY t."id", t."origenId", pl."baseId", COALESCE(t."fechaEnvio", t."createdAt")

  UNION ALL
  SELECT DISTINCT 'TRANSFERENCIA_RECEPCION', t."id", lado."localId", pl."baseId",
         NULL::numeric, NULL::numeric, t."fechaRecepcion"
  FROM "Transferencia" t
  CROSS JOIN param p
  JOIN "TransferenciaDetalle" td ON td."transferenciaId" = t."id"
  JOIN "ProductoLocal" pl ON pl."id" = td."productoId"
  CROSS JOIN LATERAL (VALUES (t."destinoId"), (t."origenId")) AS lado("localId")
  WHERE t."fechaRecepcion" >= p.desde - interval '1 day' AND t."fechaRecepcion" < p.hasta + interval '1 day'

  UNION ALL
  SELECT 'COMPRA_PROVEEDOR', pp."id", pp."depositoId", pl."baseId",
         SUM(ppd."stockIngresado"), NULL::numeric, pp."fechaRecibido"
  FROM "PedidoProveedor" pp
  CROSS JOIN param p
  JOIN "PedidoProveedorDetalle" ppd ON ppd."pedidoId" = pp."id" AND ppd."stockIngresado" IS NOT NULL
  JOIN "ProductoLocal" pl ON pl."id" = ppd."productoLocalId"
  WHERE pp."fechaRecibido" >= p.desde - interval '1 day' AND pp."fechaRecibido" < p.hasta + interval '1 day'
  GROUP BY pp."id", pp."depositoId", pl."baseId", pp."fechaRecibido"

  UNION ALL
  SELECT 'AJUSTE_MANUAL', a."id", a."localId", pl."baseId",
         NULL::numeric, a."cantidadNueva", a."createdAt"
  FROM "AuditoriaStock" a
  CROSS JOIN param p
  JOIN "ProductoLocal" pl ON pl."id" = a."productoLocalId"
  WHERE a."transferenciaId" IS NULL
    AND a."controlStockId" IS NULL
    AND a."cantidadNueva" IS NOT NULL
    AND a."cantidadAnterior" IS DISTINCT FROM a."cantidadNueva"
    AND a."createdAt" >= p.desde - interval '1 day' AND a."createdAt" < p.hasta + interval '1 day'
),
candidato AS (
  SELECT m."id" AS "movimientoId", d.origen, d.ref, d."localId", d."productoBaseId"
  FROM mov m
  CROSS JOIN param p
  JOIN doc d ON d."localId" = m."localId"
            AND d."productoBaseId" = m."productoBaseId"
            AND d.instante BETWEEN m."instante" - p.ventana AND m."instante" + p.ventana
            AND CASE
                  WHEN d.delta IS NOT NULL THEN round(d.delta, 3) = round(m.delta, 3)
                  WHEN d.posterior IS NOT NULL THEN round(d.posterior, 3) = round(m."cantidadPosterior", 3)
                  ELSE m.delta > 0
                END
),
por_movimiento AS (
  SELECT "movimientoId", count(*) AS n FROM candidato GROUP BY "movimientoId"
),
por_documento AS (
  SELECT origen, ref, "localId", "productoBaseId", count(*) AS n
  FROM candidato GROUP BY origen, ref, "localId", "productoBaseId"
)
SELECT m."id" AS "movimientoId", m."localId", m."productoBaseId", m.delta, m."instante",
       CASE
         WHEN pm.n IS NULL THEN 'SIN_PAREJA'
         WHEN pm.n = 1 AND pd.n = 1 THEN 'UNO_A_UNO'
         ELSE 'AMBIGUO'
       END AS clasificacion,
       CASE WHEN pm.n = 1 AND pd.n = 1 THEN c.origen END AS "origenPropuesto",
       CASE WHEN pm.n = 1 AND pd.n = 1 THEN c.ref::text END AS "refPropuesta",
       COALESCE(pm.n, 0) AS candidatos
FROM mov m
LEFT JOIN por_movimiento pm ON pm."movimientoId" = m."id"
LEFT JOIN candidato c ON c."movimientoId" = m."id" AND pm.n = 1
LEFT JOIN por_documento pd ON pd.origen = c.origen AND pd.ref = c.ref
                          AND pd."localId" = c."localId" AND pd."productoBaseId" = c."productoBaseId"
-- </núcleo>
  ;

  INSERT INTO "OrigenAnotadoDeStock" ("movimientoId", "origen", "origenRef", "tanda")
  SELECT x."movimientoId", x."origenPropuesto", x."refPropuesta", 'SIN-ORIGEN-30-09'
  FROM pg_temp."_sin_origen_30_09" x
  WHERE x.clasificacion = 'UNO_A_UNO'
  ORDER BY x."movimientoId"
  ON CONFLICT ("movimientoId") DO NOTHING;
  GET DIAGNOSTICS nuevos = ROW_COUNT;

  RAISE NOTICE 'SIN-ORIGEN-30-09: % anotados nuevos en esta corrida', nuevos;
  resumen := 'SIN-ORIGEN-30-09, por ubicación (anotados / ambiguos / sin pareja):';
  FOR r IN
    SELECT coalesce(l."nombre", 'ubicación ' || x."localId") AS ubicacion,
           count(*) FILTER (WHERE x.clasificacion = 'UNO_A_UNO') AS anotados,
           count(*) FILTER (WHERE x.clasificacion = 'AMBIGUO') AS ambiguos,
           count(*) FILTER (WHERE x.clasificacion = 'SIN_PAREJA') AS sin_pareja
    FROM pg_temp."_sin_origen_30_09" x
    LEFT JOIN "Local" l ON l."id" = x."localId"
    GROUP BY ROLLUP (coalesce(l."nombre", 'ubicación ' || x."localId"))
    ORDER BY 1 NULLS LAST
  LOOP
    RAISE NOTICE 'SIN-ORIGEN-30-09 · %: anotados %, ambiguos %, sin pareja %',
      coalesce(r.ubicacion, 'TOTAL'), r.anotados, r.ambiguos, r.sin_pareja;
    resumen := resumen || format(' %s %s / %s / %s;', coalesce(r.ubicacion, 'TOTAL'), r.anotados, r.ambiguos, r.sin_pareja);
  END LOOP;

  -- Los del 30/09 después de la ventana no son de esta tanda: se cuentan para
  -- que se vea que existen, y no se tocan.
  SELECT count(*) INTO nuevos
  FROM "MovimientoStock" m
  WHERE m."origen" = 'SIN_ORIGEN'
    AND m."dia" = DATE '2026-09-30'
    AND m."instante" >= TIMESTAMP '2026-09-30 13:43:00'
    AND COALESCE(m."cantidadPosterior", 0) <> COALESCE(m."cantidadAnterior", 0);
  RAISE NOTICE 'SIN-ORIGEN-30-09: % movimientos SIN_ORIGEN del 30/09 después de la ventana (no se anotan)', nuevos;
  resumen := resumen || format(' después de la ventana, el 30/09: %s.', nuevos);

  -- Prisma no muestra los NOTICE al aplicar (medido con `migrate dev`): el
  -- resumen queda además como comentario de la tabla, y se lee con
  --   SELECT obj_description('"OrigenAnotadoDeStock"'::regclass);
  -- No lleva fecha ni "nuevos": aplicarla otra vez deja el mismo texto.
  EXECUTE format('COMMENT ON TABLE "OrigenAnotadoDeStock" IS %L', resumen);
END
$anotacion$;
