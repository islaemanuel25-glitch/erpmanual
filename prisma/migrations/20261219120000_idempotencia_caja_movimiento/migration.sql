-- LA CLAVE DE IDEMPOTENCIA DEL CAJA +/− (AUD-24, 2026-12-19).
--
-- Aditiva: una columna nula y un índice único. No toca ninguna fila existente:
-- todas quedan en NULL, y Postgres no compara nulos en un índice único, así que
-- el índice no puede chocar con lo que ya hay. Se aplica ANTES de levantar la
-- imagen que la usa: la imagen vieja no lee la columna y no se rompe con ella.
--
-- El modal del POS manda una clave por modal abierto y la reusa en el
-- reintento; el servidor, ante la misma clave en el mismo turno, devuelve el
-- movimiento ya registrado sin escribir nada. Mismo patrón que el pago de
-- cuenta corriente (`MovimientoCuenta`, `@@unique([clienteId, idempotencyKey])`).
-- Los otros caminos que crean CajaMovimiento (retiro, pagos, cierre) tienen su
-- clave en su propia tabla y dejan esta columna en NULL.

ALTER TABLE "CajaMovimiento" ADD COLUMN "idempotencyKey" TEXT;

CREATE UNIQUE INDEX "CajaMovimiento_turnoId_idempotencyKey_key" ON "CajaMovimiento"("turnoId", "idempotencyKey");
