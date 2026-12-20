-- LA TABLA APARTE DE SIN-ORIGEN-30-09: el origen que el Libro de Stock no tiene.
--
-- ESQUEMA, estrictamente aditiva: una tabla nueva y su índice. No toca
-- "MovimientoStock" ni ninguna otra tabla: sin clave foránea a propósito, porque
-- una FK le agregaría triggers internos al libro.
--
-- La llena la migración de datos siguiente
-- (`…_sin_origen_30_09_anotacion`) y la lee una sola función,
-- `lib/stock/libro/origenResuelto.js`.

CREATE TABLE "OrigenAnotadoDeStock" (
    "movimientoId" INTEGER NOT NULL,
    "origen" TEXT NOT NULL,
    "origenRef" TEXT,
    "tanda" TEXT NOT NULL,
    "anotadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrigenAnotadoDeStock_pkey" PRIMARY KEY ("movimientoId")
);

CREATE INDEX "OrigenAnotadoDeStock_tanda_idx" ON "OrigenAnotadoDeStock"("tanda");
