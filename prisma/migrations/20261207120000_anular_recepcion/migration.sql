-- ANULAR UNA RECEPCIÓN DE MERCADERÍA YA CONFIRMADA (2026-12-07).
--
-- Aditiva: tres columnas nulas en `PedidoProveedor` y tres en
-- `CuentaPorPagarProveedor`, más un CHECK en cada una. No toca ninguna fila
-- existente (todas quedan en NULL, que es "no anulada"), no cambia ningún tipo
-- ni índice y no agrega claves foráneas. Se aplica ANTES de levantar la imagen
-- que la usa: la imagen vieja no lee estas columnas y no se rompe con ellas.
--
--   · `PedidoProveedor.recepcionAnuladaEn/PorId/motivoAnulacionRecepcion`: quién,
--     cuándo y por qué se anuló la recepción. El estado sale de la fecha.
--   · `CuentaPorPagarProveedor.anuladaEn/PorId/motivoAnulacion`: la deuda que
--     nació de esa recepción, anulada sin borrarse, como el gasto (tanda 9).
--
-- El movimiento del libro de stock y el del libro de costos no necesitan
-- migración: su origen es texto (`ANULACION_RECEPCION`), declarado por la
-- transacción como los demás.

ALTER TABLE "PedidoProveedor" ADD COLUMN     "recepcionAnuladaEn" TIMESTAMP(3),
ADD COLUMN     "recepcionAnuladaPorId" INTEGER,
ADD COLUMN     "motivoAnulacionRecepcion" TEXT;

ALTER TABLE "CuentaPorPagarProveedor" ADD COLUMN     "anuladaEn" TIMESTAMP(3),
ADD COLUMN     "anuladaPorId" INTEGER,
ADD COLUMN     "motivoAnulacion" TEXT;

ALTER TABLE "PedidoProveedor" ADD CONSTRAINT "PedidoProveedor_anulacion_recepcion_completa"
  CHECK (("recepcionAnuladaEn" IS NULL) = ("recepcionAnuladaPorId" IS NULL)
         AND ("recepcionAnuladaEn" IS NULL) = ("motivoAnulacionRecepcion" IS NULL));

ALTER TABLE "CuentaPorPagarProveedor" ADD CONSTRAINT "CuentaPorPagarProveedor_anulacion_completa"
  CHECK (("anuladaEn" IS NULL) = ("anuladaPorId" IS NULL) AND ("anuladaEn" IS NULL) = ("motivoAnulacion" IS NULL));
