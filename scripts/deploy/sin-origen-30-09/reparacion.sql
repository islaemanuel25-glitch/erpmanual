-- SIN-ORIGEN-30-09 · REPARACIÓN (BORRADOR, NO APLICADA)
--
-- ESCRITA, NO APLICADA. Necesita la autorización de Emanuel. Cuando la dé, va
-- como MIGRACIÓN DE PRISMA, nunca como script: se copia este archivo tal cual a
-- `prisma/migrations/<AAAAMMDDhhmmss>_reparar_origen_stock_30_09/migration.sql`,
-- con la fecha y hora del momento (nunca una futura), y se anota en
-- `docs/deploy/MIGRACIONES-SIN-APLICAR.md`. La deshace `reposicion.sql`.
--
-- QUÉ HACE. A los movimientos SIN_ORIGEN del 2026-09-30 que la consulta de
-- emparejamiento (`emparejamiento.sql`) clasifica UNO_A_UNO, les pone el origen
-- y la referencia del documento que les tocó. Nada más:
--
--   · NO toca cantidades, tránsito, instante, día ni ningún otro campo: el
--     UPDATE nombra solo "origen" y "origenRef", y la verificación del final lo
--     comprueba contra la foto que guarda antes.
--   · NO toca los AMBIGUO ni los SIN_PAREJA: siguen SIN_ORIGEN, y el detector
--     `stock_movimiento_sin_comprobante` los sigue mostrando.
--   · Guarda lo que había en "reparaciones"."origen_stock_2026_09_30", que es la
--     reposición. Va en un esquema aparte a propósito: Prisma compara el esquema
--     `public` contra `schema.prisma`, y una tabla ahí que no está en el modelo
--     la próxima migración la querría borrar.
--
-- EL LIBRO ES INMUTABLE, y ésta es la única excepción. El trigger
-- "MovimientoStock_inmutable" se apaga y se prende DENTRO de la misma
-- transacción: si algo falla, el ROLLBACK lo deja prendido. Apagarlo toma un
-- bloqueo SHARE ROW EXCLUSIVE sobre "MovimientoStock", que frena las ventas (cada
-- una inserta su movimiento) mientras dura: son unos cientos de filas por clave
-- primaria, milisegundos. El tope de espera de 3 s es para no quedarse en cola
-- detrás de una transacción larga; si vence, la migración falla entera y se
-- reintenta.
--
-- CONTRADICE UNA DECISIÓN ESCRITA. `lib/stock/libro/libroStock.js` dice que a
-- los movimientos anteriores a los escritores "no se les deduce una causa por
-- cercanía en el tiempo". Esto es justamente deducirla, con cantidad, ficha,
-- ubicación y ventana, y solo donde hay un único candidato. Es una decisión de
-- Emanuel, no de la migración.

BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE SCHEMA IF NOT EXISTS "reparaciones";
CREATE TABLE "reparaciones"."origen_stock_2026_09_30" (
  "movimientoId"      integer PRIMARY KEY,
  "origenAnterior"    text NOT NULL,
  "origenRefAnterior" text,
  "origen"            text NOT NULL,
  "origenRef"         text NOT NULL,
  -- La foto de lo que NO se puede tocar, para comprobarlo al final.
  "huella"            text NOT NULL,
  "reparadoEn"        timestamp(3) NOT NULL DEFAULT (clock_timestamp() AT TIME ZONE 'UTC')
);

INSERT INTO "reparaciones"."origen_stock_2026_09_30"
  ("movimientoId", "origenAnterior", "origenRefAnterior", "origen", "origenRef", "huella")
-- <núcleo>
WITH
param AS (
  SELECT DATE '2026-09-30' AS dia, interval '15 seconds' AS ventana
),
mov AS (
  SELECT m."id", m."localId", m."productoBaseId", m."instante", m."cantidadPosterior",
         COALESCE(m."cantidadPosterior", 0) - COALESCE(m."cantidadAnterior", 0) AS delta
  FROM "MovimientoStock" m CROSS JOIN param p
  WHERE m."origen" = 'SIN_ORIGEN'
    AND m."dia" = p.dia
    AND COALESCE(m."cantidadPosterior", 0) <> COALESCE(m."cantidadAnterior", 0)
),
-- Los documentos del día, con un día de margen para cada lado (el día del libro
-- es el argentino; los instantes de la app, UTC).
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
doc AS (
  SELECT 'VENTA'::text AS origen, v."id" AS ref, v."localId", c."productoBaseId",
         -SUM(c.cantidad) AS delta, NULL::numeric AS posterior, v."createdAt" AS instante
  FROM "Venta" v
  CROSS JOIN param p
  JOIN consumo_venta c ON c."ventaId" = v."id"
  WHERE v."createdAt" >= p.dia - interval '1 day' AND v."createdAt" < p.dia + interval '2 days'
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
  WHERE vc."createdAt" >= p.dia - interval '1 day' AND vc."createdAt" < p.dia + interval '2 days'
  GROUP BY vc."id", vc."tipo", v."localId", pl."baseId", vc."createdAt"

  UNION ALL
  SELECT 'TRANSFERENCIA_ENVIO', t."id", t."origenId", pl."baseId",
         -SUM(td."cantidad"), NULL::numeric, COALESCE(t."fechaEnvio", t."createdAt")
  FROM "Transferencia" t
  CROSS JOIN param p
  JOIN "TransferenciaDetalle" td ON td."transferenciaId" = t."id" AND NOT td."agregadoEnRecepcion"
  JOIN "ProductoLocal" pl ON pl."id" = td."productoId"
  WHERE t."createdAt" >= p.dia - interval '1 day' AND t."createdAt" < p.dia + interval '2 days'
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
  WHERE t."fechaRecepcion" >= p.dia - interval '1 day' AND t."fechaRecepcion" < p.dia + interval '2 days'

  UNION ALL
  SELECT 'COMPRA_PROVEEDOR', pp."id", pp."depositoId", pl."baseId",
         SUM(ppd."stockIngresado"), NULL::numeric, pp."fechaRecibido"
  FROM "PedidoProveedor" pp
  CROSS JOIN param p
  JOIN "PedidoProveedorDetalle" ppd ON ppd."pedidoId" = pp."id" AND ppd."stockIngresado" IS NOT NULL
  JOIN "ProductoLocal" pl ON pl."id" = ppd."productoLocalId"
  WHERE pp."fechaRecibido" >= p.dia - interval '1 day' AND pp."fechaRecibido" < p.dia + interval '2 days'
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
    AND a."createdAt" >= p.dia - interval '1 day' AND a."createdAt" < p.dia + interval '2 days'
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
),
clasificado AS (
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
)
-- </núcleo>
SELECT x."movimientoId", 'SIN_ORIGEN', NULL, x."origenPropuesto", x."refPropuesta",
       md5(concat_ws('|', ms."stockLocalId", ms."localId", ms."productoLocalId", ms."productoBaseId", ms."tipo",
                     ms."cantidadAnterior", ms."cantidadPosterior", ms."enTransitoAnterior", ms."enTransitoPosterior",
                     ms."instante", ms."dia"))
FROM clasificado x
JOIN "MovimientoStock" ms ON ms."id" = x."movimientoId"
WHERE x.clasificacion = 'UNO_A_UNO';

ALTER TABLE "MovimientoStock" DISABLE TRIGGER "MovimientoStock_inmutable";

UPDATE "MovimientoStock" m
SET "origen" = r."origen", "origenRef" = r."origenRef"
FROM "reparaciones"."origen_stock_2026_09_30" r
WHERE m."id" = r."movimientoId" AND m."origen" = 'SIN_ORIGEN';

ALTER TABLE "MovimientoStock" ENABLE TRIGGER "MovimientoStock_inmutable";

-- Lo que se comprueba antes de confirmar: que cada fila anotada cambió, y que
-- ninguna cambió nada más que su origen.
DO $$
DECLARE
  v_anotadas integer;
  v_reparadas integer;
  v_huella_distinta integer;
BEGIN
  SELECT count(*) INTO v_anotadas FROM "reparaciones"."origen_stock_2026_09_30";
  SELECT count(*) INTO v_reparadas
  FROM "reparaciones"."origen_stock_2026_09_30" r
  JOIN "MovimientoStock" m ON m."id" = r."movimientoId"
  WHERE m."origen" = r."origen" AND m."origenRef" = r."origenRef";
  SELECT count(*) INTO v_huella_distinta
  FROM "reparaciones"."origen_stock_2026_09_30" r
  JOIN "MovimientoStock" ms ON ms."id" = r."movimientoId"
  WHERE r."huella" <> md5(concat_ws('|', ms."stockLocalId", ms."localId", ms."productoLocalId", ms."productoBaseId", ms."tipo",
                                    ms."cantidadAnterior", ms."cantidadPosterior", ms."enTransitoAnterior", ms."enTransitoPosterior",
                                    ms."instante", ms."dia"));
  IF v_reparadas <> v_anotadas OR v_huella_distinta <> 0 THEN
    RAISE EXCEPTION 'reparación del origen 2026-09-30: % anotadas, % reparadas, % con otra huella', v_anotadas, v_reparadas, v_huella_distinta;
  END IF;
  RAISE NOTICE 'reparación del origen 2026-09-30: % movimientos con su documento', v_reparadas;
END
$$;

COMMIT;
