-- LA CLAVE DE IDEMPOTENCIA DEL PAGO DE CUENTA CORRIENTE (AUD-23, 2026-12-18).
--
-- Aditiva: una columna nula y un índice único. No toca ninguna fila existente:
-- todas quedan en NULL, y Postgres no compara nulos en un índice único, así que
-- el índice no puede chocar con lo que ya hay. Se aplica ANTES de levantar la
-- imagen que la usa: la imagen vieja no lee la columna y no se rompe con ella.
--
-- La pantalla manda una clave por intento de pago y la reusa en el reintento;
-- el servidor, ante la misma clave para el mismo cliente, devuelve el pago ya
-- registrado sin escribir nada. Mismo patrón que `VentaCorreccion`
-- (`@@unique([ventaId, idempotencyKey])`).

ALTER TABLE "MovimientoCuenta" ADD COLUMN "idempotencyKey" TEXT;

CREATE UNIQUE INDEX "MovimientoCuenta_clienteId_idempotencyKey_key" ON "MovimientoCuenta"("clienteId", "idempotencyKey");
