-- Anular gastos y pagos (tanda 9 del relevamiento de reversiones, 2026-12-06).
-- Un gasto, un pago de gasto o un pago a proveedor NO se borra: se marca como
-- anulado con quién, cuándo y por qué. El estado sale de `anuladoEn` y de
-- ninguna otra columna, como `Venta.anuladaEn`.
--
-- Aditiva: columnas nulas nuevas, dos índices únicos, dos claves foráneas y
-- CHECKs que solo miran las columnas nuevas. No toca ninguna fila existente: en
-- todas valen null y los CHECKs se cumplen.

-- AlterTable
ALTER TABLE "Gasto" ADD COLUMN     "anuladoEn" TIMESTAMP(3),
ADD COLUMN     "anuladoPorId" INTEGER,
ADD COLUMN     "motivoAnulacion" TEXT;

-- AlterTable
ALTER TABLE "PagoGasto" ADD COLUMN     "anuladoEn" TIMESTAMP(3),
ADD COLUMN     "anuladoPorId" INTEGER,
ADD COLUMN     "motivoAnulacion" TEXT,
ADD COLUMN     "movimientoAnulacionId" INTEGER;

-- AlterTable
ALTER TABLE "PagoProveedor" ADD COLUMN     "anuladoEn" TIMESTAMP(3),
ADD COLUMN     "anuladoPorId" INTEGER,
ADD COLUMN     "motivoAnulacion" TEXT,
ADD COLUMN     "movimientoAnulacionId" INTEGER;

-- CreateIndex
CREATE UNIQUE INDEX "PagoGasto_movimientoAnulacionId_key" ON "PagoGasto"("movimientoAnulacionId");

-- CreateIndex
CREATE UNIQUE INDEX "PagoProveedor_movimientoAnulacionId_key" ON "PagoProveedor"("movimientoAnulacionId");

-- AddForeignKey
ALTER TABLE "PagoProveedor" ADD CONSTRAINT "PagoProveedor_movimientoAnulacionId_fkey" FOREIGN KEY ("movimientoAnulacionId") REFERENCES "CajaMovimiento"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PagoGasto" ADD CONSTRAINT "PagoGasto_movimientoAnulacionId_fkey" FOREIGN KEY ("movimientoAnulacionId") REFERENCES "CajaMovimiento"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Los tres campos de la anulación van juntos o no van: una anulación sin autor
-- o sin motivo es indistinguible, dentro de un mes, de un error de datos. Y el
-- ingreso que compensa la caja solo existe en un pago anulado.
ALTER TABLE "Gasto" ADD CONSTRAINT "Gasto_anulacion_completa"
  CHECK (("anuladoEn" IS NULL) = ("anuladoPorId" IS NULL) AND ("anuladoEn" IS NULL) = ("motivoAnulacion" IS NULL));
ALTER TABLE "PagoGasto" ADD CONSTRAINT "PagoGasto_anulacion_completa"
  CHECK (("anuladoEn" IS NULL) = ("anuladoPorId" IS NULL) AND ("anuladoEn" IS NULL) = ("motivoAnulacion" IS NULL)
         AND ("movimientoAnulacionId" IS NULL OR "anuladoEn" IS NOT NULL));
ALTER TABLE "PagoProveedor" ADD CONSTRAINT "PagoProveedor_anulacion_completa"
  CHECK (("anuladoEn" IS NULL) = ("anuladoPorId" IS NULL) AND ("anuladoEn" IS NULL) = ("motivoAnulacion" IS NULL)
         AND ("movimientoAnulacionId" IS NULL OR "anuladoEn" IS NOT NULL));
