-- LOS LOCALES QUE NO CONFIRMAN LA RECEPCIÓN DE SUS TRANSFERENCIAS, COMO OPCIÓN DEL LOCAL.
--
-- Hasta acá la detección de anomalías los reconocía por el NOMBRE ("mini el 7",
-- "Minimarket ayala"): un cambio de nombre los habría vuelto a marcar. Columna
-- aditiva, falsa por defecto, y verdadera para esos dos, buscados por id (2 y
-- 3 en producción, comprobado con listar_ubicaciones el 2026-12-18; pruebas es
-- una copia de producción). En una base que aplica las migraciones desde cero
-- —la CI, desarrollo, las copias de test:db— todavía no hay locales: no toca
-- nada, y los que se creen después nacen en falso.

ALTER TABLE "Local" ADD COLUMN "noConfirmaRecepcion" BOOLEAN NOT NULL DEFAULT false;

UPDATE "Local" SET "noConfirmaRecepcion" = true WHERE "id" IN (2, 3);
