-- AUD-57 · UN PEDIDO A PROVEEDOR SE CREA UNA SOLA VEZ POR INTENTO.
--
-- Estrictamente aditiva: dos columnas de texto que admiten null, sin DEFAULT,
-- y un índice único sobre la ubicación y la clave. Ningún dato se toca: los
-- pedidos de antes quedan con las dos en null, y PostgreSQL no compara nulls
-- en un índice único, así que no chocan entre sí.
--
-- La clave la manda la pantalla (una por intento, la misma en el reintento) o
-- la arma el chat; `huellaDelPedido` es lo que se pidió, para distinguir un
-- reintento de otro pedido con la clave repetida. Lo usa
-- `lib/compras-proveedor/crearPedidoConClave.js`.
--
-- El índice se arma sobre una tabla chica (un pedido por compra) y en una sola
-- sentencia, igual que los de AUD-24 y AUD-26.
ALTER TABLE "PedidoProveedor" ADD COLUMN "idempotencyKey" TEXT;
ALTER TABLE "PedidoProveedor" ADD COLUMN "huellaDelPedido" TEXT;

CREATE UNIQUE INDEX "PedidoProveedor_creadoEnLocalId_idempotencyKey_key" ON "PedidoProveedor"("creadoEnLocalId", "idempotencyKey");
