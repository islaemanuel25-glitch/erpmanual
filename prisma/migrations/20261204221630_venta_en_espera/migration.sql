-- La venta en espera del POS (herramienta MCP `armar_carrito_pos`). Aditiva:
-- dos tablas nuevas que nacen vacías. No toca ninguna fila ni columna existente.
--
-- · VentaEnEspera: un carrito armado desde el chat que espera que una caja de
--   esa ubicación lo retome. Sin precios: se vuelven a tomar del POS al retomar.
-- · VentaEnEsperaRenglon: sus productos y cantidades. Sin clave foránea al
--   producto (ni al local, el cliente o el autor): no traba eliminar nada.

-- CreateTable
CREATE TABLE "VentaEnEspera" (
    "id" SERIAL NOT NULL,
    "localId" INTEGER NOT NULL,
    "clienteId" INTEGER,
    "origen" TEXT NOT NULL,
    "autorId" INTEGER NOT NULL,
    "huella" TEXT NOT NULL,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VentaEnEspera_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VentaEnEsperaRenglon" (
    "id" SERIAL NOT NULL,
    "ventaEnEsperaId" INTEGER NOT NULL,
    "productoLocalId" INTEGER NOT NULL,
    "cantidad" DECIMAL(12,3) NOT NULL,
    "orden" INTEGER NOT NULL,

    CONSTRAINT "VentaEnEsperaRenglon_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "VentaEnEspera_localId_creadoEn_idx" ON "VentaEnEspera"("localId", "creadoEn");

-- CreateIndex
CREATE INDEX "VentaEnEspera_localId_huella_creadoEn_idx" ON "VentaEnEspera"("localId", "huella", "creadoEn");

-- CreateIndex
CREATE INDEX "VentaEnEsperaRenglon_ventaEnEsperaId_idx" ON "VentaEnEsperaRenglon"("ventaEnEsperaId");

-- AddForeignKey
ALTER TABLE "VentaEnEsperaRenglon" ADD CONSTRAINT "VentaEnEsperaRenglon_ventaEnEsperaId_fkey" FOREIGN KEY ("ventaEnEsperaId") REFERENCES "VentaEnEspera"("id") ON DELETE CASCADE ON UPDATE CASCADE;
