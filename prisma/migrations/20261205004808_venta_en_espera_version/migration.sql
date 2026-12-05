-- La versión de la venta en espera, para editarla desde el chat
-- (`editar_venta_en_espera`) sin pisar lo que cambió otro. Aditiva: una
-- columna con valor por defecto; las filas que ya están quedan en la versión 1.
-- No toca ninguna otra columna ni tabla.

-- AlterTable
ALTER TABLE "VentaEnEspera" ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;
