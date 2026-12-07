-- POR DÓNDE ENTRÓ CADA MOVIMIENTO DE CAJA (2026-12-07).
--
-- Aditiva: un tipo nuevo y una columna nula en `CajaMovimiento`. No toca
-- ninguna fila existente —todas quedan en NULL, que se muestra "sin dato"—, no
-- cambia ningún tipo, índice ni clave. Se aplica ANTES de levantar la imagen
-- que la usa: la imagen vieja no lee la columna y no se rompe con ella; la
-- nueva la escribe en cada movimiento que crea.
--
--   · `CajaMovimiento.origen`: PANTALLA, POS o MCP. Lo decide quien crea el
--     movimiento (`lib/caja/origenDelMovimiento.js`): MCP si corre desde el
--     chat; si no, POS o PANTALLA según la ruta.

CREATE TYPE "OrigenMovimientoCaja" AS ENUM ('PANTALLA', 'POS', 'MCP');

ALTER TABLE "CajaMovimiento" ADD COLUMN "origen" "OrigenMovimientoCaja";
