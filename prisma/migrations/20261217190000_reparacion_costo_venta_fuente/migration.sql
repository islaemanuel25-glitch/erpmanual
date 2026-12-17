-- LA FUENTE DEL COSTO EN LA REPARACIÓN DEL COSTO DIVIDIDO POR EL PACK (INC-0016).
--
-- Los días anteriores al Libro de Costos (antes del 30/09/2026) no tienen costo
-- del libro: para las ventas al costo (COSTO_PURO) la fuente es el precio
-- cobrado. Cada fila dice de cuál salió, y el costo del libro y su día pasan a
-- ser opcionales. Solo estructura: no repara nada.
--
-- La columna nueva se agrega con el valor de las filas que pudiera haber —que
-- solo pueden ser del libro, la única fuente hasta acá— y se le saca el default:
-- de acá en adelante la escribe la reparación, siempre.

-- AlterTable
ALTER TABLE "ReparacionCostoVenta" ADD COLUMN "fuenteDelCosto" TEXT NOT NULL DEFAULT 'libro del día';
ALTER TABLE "ReparacionCostoVenta" ALTER COLUMN "fuenteDelCosto" DROP DEFAULT;
ALTER TABLE "ReparacionCostoVenta" ADD COLUMN "costoPorUnidadDeLaVenta" DECIMAL(14,4);
ALTER TABLE "ReparacionCostoVenta" ALTER COLUMN "costoPorUnidadDelLibro" DROP NOT NULL;
ALTER TABLE "ReparacionCostoVenta" ALTER COLUMN "diaDelLibro" DROP NOT NULL;
