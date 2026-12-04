-- MCP, tercera tanda: por dónde entró cada acción de la Bitácora. Aditiva: una
-- columna nueva que nace vacía. No toca ninguna fila existente.

-- AlterTable
ALTER TABLE "AuditoriaBitacora" ADD COLUMN     "origen" TEXT;
