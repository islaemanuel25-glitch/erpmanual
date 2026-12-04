-- MCP: la huella de un papel SIN NÚMERO (presupuesto, remito interno, compra
-- informal), para no prepararlo dos veces sin inventarle un número. Aditiva:
-- una columna nueva que nace vacía y su índice. No toca ninguna fila existente.

-- AlterTable
ALTER TABLE "ComprobanteProveedor" ADD COLUMN     "huella" TEXT;

-- CreateIndex
CREATE INDEX "ComprobanteProveedor_grupoId_proveedorId_huella_idx" ON "ComprobanteProveedor"("grupoId", "proveedorId", "huella");
