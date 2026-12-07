-- POR DÓNDE ENTRÓ CADA CORRECCIÓN DE VENTA (2026-12-07).
--
-- Aditiva, compañera de `20261207150000_origen_movimiento_caja` (usa su tipo):
-- una columna nula en `VentaCorreccion`. No toca ninguna fila existente —todas
-- quedan en NULL, que se muestra "sin dato"—. Se aplica ANTES de levantar la
-- imagen que la usa: la imagen vieja no lee la columna y no se rompe con ella.
--
--   · `VentaCorreccion.origen`: PANTALLA, POS o MCP, decidido igual que el del
--     movimiento de caja (`lib/caja/origenDelMovimiento.js`). Una venta anulada
--     no deja movimiento de caja: su origen en la caja sale de acá.

ALTER TABLE "VentaCorreccion" ADD COLUMN "origen" "OrigenMovimientoCaja";
