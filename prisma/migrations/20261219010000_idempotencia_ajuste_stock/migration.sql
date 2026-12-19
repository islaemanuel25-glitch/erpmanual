-- LA CLAVE DE IDEMPOTENCIA DEL AJUSTE MANUAL DE STOCK (AUD-26, 2026-12-19).
--
-- Aditiva: una columna nula y un índice único. No toca ninguna fila existente:
-- todas quedan en NULL, y Postgres no compara nulos en un índice único, así que
-- la historia entra sin chocar. Solo la escribe el ajuste manual
-- (`app/api/stock_locales/ajustar`, modo ajuste).

-- AlterTable
ALTER TABLE "AuditoriaStock" ADD COLUMN "idempotencyKey" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "AuditoriaStock_localId_idempotencyKey_key" ON "AuditoriaStock"("localId", "idempotencyKey");
