-- Dividir un renglón de la recepción (2026-12-04, recepción #915 Colombres).
-- Aditiva: tres columnas que nacen en null y una tabla nueva. No toca filas.
-- Se aplica ANTES de levantar la imagen que la usa.

-- AlterTable
ALTER TABLE "ComprobanteLinea" ADD COLUMN     "divididaDeId" INTEGER,
ADD COLUMN     "divididoEn" TIMESTAMP(3),
ADD COLUMN     "renglonOriginal" JSONB;

-- CreateTable
CREATE TABLE "CodigoProveedorSurtido" (
    "id" SERIAL NOT NULL,
    "grupoId" INTEGER NOT NULL,
    "proveedorId" INTEGER NOT NULL,
    "codigoInterno" TEXT NOT NULL,
    "descripcionNormalizada" TEXT,
    "candidatos" INTEGER[],
    "creadoPorLineaId" INTEGER,
    "vinculosDesactivados" INTEGER[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CodigoProveedorSurtido_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CodigoProveedorSurtido_creadoPorLineaId_idx" ON "CodigoProveedorSurtido"("creadoPorLineaId");

-- CreateIndex
CREATE UNIQUE INDEX "CodigoProveedorSurtido_grupoId_proveedorId_codigoInterno_key" ON "CodigoProveedorSurtido"("grupoId", "proveedorId", "codigoInterno");

-- CreateIndex
CREATE INDEX "ComprobanteLinea_divididaDeId_idx" ON "ComprobanteLinea"("divididaDeId");
