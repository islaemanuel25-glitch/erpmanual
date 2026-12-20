-- SIN-ORIGEN-30-09 · REPOSICIÓN DE LA REPARACIÓN (BORRADOR, NO APLICADA)
--
-- Deshace `reparacion.sql`: los movimientos vuelven a SIN_ORIGEN y sin
-- referencia, exactamente como estaban, leyendo lo que la reparación guardó en
-- "reparaciones"."origen_stock_2026_09_30". Va también como migración de Prisma,
-- con la fecha y hora del momento, si alguna vez hace falta.
--
-- Solo repone las filas que siguen con el origen que les puso la reparación: si
-- otra cosa las cambió después, no las pisa y la verificación falla.

BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE "MovimientoStock" DISABLE TRIGGER "MovimientoStock_inmutable";

UPDATE "MovimientoStock" m
SET "origen" = r."origenAnterior", "origenRef" = r."origenRefAnterior"
FROM "reparaciones"."origen_stock_2026_09_30" r
WHERE m."id" = r."movimientoId" AND m."origen" = r."origen" AND m."origenRef" = r."origenRef";

ALTER TABLE "MovimientoStock" ENABLE TRIGGER "MovimientoStock_inmutable";

DO $$
DECLARE
  v_anotadas integer;
  v_repuestas integer;
BEGIN
  SELECT count(*) INTO v_anotadas FROM "reparaciones"."origen_stock_2026_09_30";
  SELECT count(*) INTO v_repuestas
  FROM "reparaciones"."origen_stock_2026_09_30" r
  JOIN "MovimientoStock" m ON m."id" = r."movimientoId"
  WHERE m."origen" = r."origenAnterior" AND m."origenRef" IS NOT DISTINCT FROM r."origenRefAnterior";
  IF v_repuestas <> v_anotadas THEN
    RAISE EXCEPTION 'reposición del origen 2026-09-30: % anotadas, % repuestas', v_anotadas, v_repuestas;
  END IF;
  RAISE NOTICE 'reposición del origen 2026-09-30: % movimientos vuelven a SIN_ORIGEN', v_repuestas;
END
$$;

DROP TABLE "reparaciones"."origen_stock_2026_09_30";

COMMIT;
