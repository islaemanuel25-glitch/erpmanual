-- REPOSICIÓN DE SIN-ORIGEN-30-09: DESHACE LA ANOTACIÓN.
--
-- Borra de "OrigenAnotadoDeStock" las filas que anotó la tanda SIN-ORIGEN-30-09
-- (`prisma/migrations/20261220152536_sin_origen_30_09_anotacion`) y el resumen
-- que dejó como comentario de la tabla. Nada más: no toca el Libro de Stock
-- —que la anotación tampoco tocó— ni filas de otra tanda. Después de correrla,
-- el detector y el Valor del Stock vuelven a ver esos movimientos SIN_ORIGEN,
-- como antes de la anotación.
--
-- Idempotente: correrla dos veces borra cero la segunda.
--
-- PROBADA con `scripts/pruebas-db/sinOrigen3009Anotacion.mjs`: después de
-- correrla, la tabla queda como antes de la migración de datos.
--
-- EN PRODUCCIÓN NO SE CORRE COMO SCRIPT SUELTO: un paso de datos que corre en
-- producción es una migración. Si hiciera falta, este archivo se copia tal cual
-- como una migración nueva, con la fecha del día. La migración de datos queda
-- registrada como aplicada y no se vuelve a correr sola.

DO $reposicion$
DECLARE
  borrados int;
BEGIN
  DELETE FROM "OrigenAnotadoDeStock" WHERE "tanda" = 'SIN-ORIGEN-30-09';
  GET DIAGNOSTICS borrados = ROW_COUNT;
  RAISE NOTICE 'SIN-ORIGEN-30-09: % anotaciones borradas', borrados;
  IF obj_description('"OrigenAnotadoDeStock"'::regclass, 'pg_class') LIKE 'SIN-ORIGEN-30-09%' THEN
    COMMENT ON TABLE "OrigenAnotadoDeStock" IS NULL;
  END IF;
END
$reposicion$;
