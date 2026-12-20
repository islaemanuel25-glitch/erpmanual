-- LAS VENTAS DE UN LOCAL EN UN RANGO DE FECHAS (AUD-52, 2026-12-20).
-- Estrictamente aditiva: un índice y nada más. No toca ninguna fila, columna,
-- función ni trigger.
--
-- Por qué hace falta: las ventas del período de un local —las de anomalías,
-- las sin caja de Turnos y cierres, las de los cobros— se pedían por local Y
-- por fecha, y con los índices sueltos (`localId`, `fecha`) Postgres elegía uno
-- y filtraba el otro: recorría todas las ventas del local desde el principio o
-- todas las ventas de todos los locales del rango. La medición está en
-- `scripts/pruebas-db/aud5RendimientoAnomalias.mjs` (AUD-52 y AUD-53).
--
-- CONCURRENTLY: `Venta` es de las tablas más grandes y la escribe el POS de los
-- cinco locales. Así el índice se arma sin frenar las ventas mientras tanto.
-- Va sola en su migración: CONCURRENTLY no se admite junto con otras
-- sentencias en el mismo bloque. Si una corrida se corta a la mitad, deja un
-- índice inválido con el mismo nombre: se borra con DROP INDEX CONCURRENTLY y
-- se vuelve a aplicar.

-- CreateIndex
CREATE INDEX CONCURRENTLY "Venta_localId_fecha_idx" ON "Venta"("localId", "fecha");
