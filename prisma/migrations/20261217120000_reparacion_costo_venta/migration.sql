-- LA TABLA DE LA REPARACIÓN DEL COSTO DIVIDIDO POR EL PACK (INC-0016).
--
-- Solo la tabla: no repara nada. La reparación es otra migración, que arma
-- scripts/correcciones/generarReparacionCostoDividido.mjs con la selección del
-- chequeo costo_multiplicado_por_pack, y escribe acá un renglón por cada
-- renglón de venta que corrige. La reversión lee de acá.

-- CreateTable
CREATE TABLE "ReparacionCostoVenta" (
    "id" SERIAL NOT NULL,
    "ventaId" INTEGER NOT NULL,
    "ventaDetalleId" INTEGER NOT NULL,
    "precioCostoAntes" DECIMAL(12,2) NOT NULL,
    "precioCostoDespues" DECIMAL(12,2) NOT NULL,
    "gananciaAntes" DECIMAL(12,2) NOT NULL,
    "gananciaDespues" DECIMAL(12,2) NOT NULL,
    "ventaCostoTotalAntes" DECIMAL(12,2) NOT NULL,
    "ventaCostoTotalDespues" DECIMAL(12,2) NOT NULL,
    "ventaGananciaBrutaAntes" DECIMAL(12,2) NOT NULL,
    "ventaGananciaBrutaDespues" DECIMAL(12,2) NOT NULL,
    "ventaGananciaNetaAntes" DECIMAL(12,2) NOT NULL,
    "ventaGananciaNetaDespues" DECIMAL(12,2) NOT NULL,
    "costoPorUnidadDelLibro" DECIMAL(14,4) NOT NULL,
    "diaDelLibro" DATE NOT NULL,
    "reparadaEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revertidaEn" TIMESTAMP(3),

    CONSTRAINT "ReparacionCostoVenta_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ReparacionCostoVenta_ventaDetalleId_key" ON "ReparacionCostoVenta"("ventaDetalleId");

-- CreateIndex
CREATE INDEX "ReparacionCostoVenta_ventaId_idx" ON "ReparacionCostoVenta"("ventaId");
