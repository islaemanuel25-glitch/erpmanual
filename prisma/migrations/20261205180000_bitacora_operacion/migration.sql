-- Bitácora completa (tanda 3 del relevamiento de reversiones): la fila de un
-- masivo de precios o costos agrupa a la de sus efectos sobre los productos.
-- Aditiva: una columna nula nueva y su índice. No toca ninguna fila existente.

-- AlterTable
ALTER TABLE "AuditoriaBitacora" ADD COLUMN     "operacionId" INTEGER;

-- CreateIndex
CREATE INDEX "AuditoriaBitacora_operacionId_idx" ON "AuditoriaBitacora"("operacionId");
