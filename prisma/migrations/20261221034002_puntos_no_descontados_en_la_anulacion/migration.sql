-- AUD-61 · LO QUE UNA ANULACIÓN NO PUDO DESCONTAR QUEDA ESCRITO EN SU DÉBITO.
--
-- Estrictamente aditiva: una columna entera que admite null, sin DEFAULT. En
-- PostgreSQL se agrega sin reescribir la tabla ni recorrer sus filas. Ningún
-- dato se toca: los movimientos existentes quedan en null ("no faltó nada").
--
-- La regla (Emanuel, 2026-12-21): una anulación de venta nunca se rechaza por
-- los puntos, y el saldo nunca queda negativo. Si el cliente ya usó los puntos
-- que le dio la venta, se le descuenta hasta 0 y acá queda cuántos faltaron.
ALTER TABLE "ClientePuntoMovimiento" ADD COLUMN "puntosNoDescontados" INTEGER;
