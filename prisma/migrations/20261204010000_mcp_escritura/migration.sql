-- MCP, segunda tanda: escritura (DEC-0015). Aditiva: una columna nueva que
-- nace vacía y una tabla nueva. No toca ninguna fila existente.

-- AlterTable
ALTER TABLE "McpLlamada" ADD COLUMN     "resultado" JSONB;

-- CreateTable
CREATE TABLE "McpConfirmacion" (
    "id" SERIAL NOT NULL,
    "idHash" TEXT NOT NULL,
    "usuarioId" INTEGER NOT NULL,
    "clienteId" INTEGER,
    "herramienta" TEXT NOT NULL,
    "localId" INTEGER,
    "argumentos" JSONB NOT NULL,
    "previsualizacion" JSONB NOT NULL,
    "venceEn" TIMESTAMP(3) NOT NULL,
    "usadaEn" TIMESTAMP(3),
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "McpConfirmacion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "McpConfirmacion_idHash_key" ON "McpConfirmacion"("idHash");

-- CreateIndex
CREATE INDEX "McpConfirmacion_venceEn_idx" ON "McpConfirmacion"("venceEn");
