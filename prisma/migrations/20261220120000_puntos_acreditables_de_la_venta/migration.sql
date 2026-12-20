-- LOS PUNTOS QUE LE CORRESPONDEN A CADA VENTA, CONGELADOS AL VENDERLA (AUD-42, 2026-12-20).
--
-- Aditiva: una columna nula. No toca ninguna fila existente: la historia queda
-- en NULL, que no es pendiente, así que nada se acredita solo hacia atrás. Solo
-- la escribe `pos-ventas/crear`; la lee `lib/pos-ventas/puntosPendientes.js`.

-- AlterTable
ALTER TABLE "Venta" ADD COLUMN "puntosAcreditables" INTEGER;
