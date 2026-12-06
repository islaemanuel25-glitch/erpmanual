-- REVERTIR UNA SESIÓN DE PRUEBA DEL MCP (2026-12-06): segunda tanda de
-- revertir_prueba_erp.
--
-- ADITIVA: un enum nuevo y cuatro columnas nulas en las dos tablas de la
-- sesión de prueba (`20261206230000_prueba_erp`). Ninguna tabla del negocio
-- cambia. Va ANTES de levantar la imagen (anotada en
-- docs/deploy/MIGRACIONES-SIN-APLICAR.md): el código nuevo lee y escribe estas
-- columnas.

-- CreateEnum
CREATE TYPE "ReversionPruebaErp" AS ENUM ('TOTAL', 'PARCIAL');

-- AlterTable
ALTER TABLE "PruebaErp" ADD COLUMN "reversion" "ReversionPruebaErp",
ADD COLUMN "revertidaEn" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "PruebaErpRegistro" ADD COLUMN "reversion" JSONB,
ADD COLUMN "revertidoEn" TIMESTAMP(3);
