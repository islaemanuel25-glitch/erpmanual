-- EL REGISTRO DE ERRORES DEL SERVIDOR Y EL ESTADO DE CADA LLAMADA DEL MCP (2026-12-08).
--
-- Aditiva: una tabla nueva y una columna nula con su índice. No toca ninguna
-- fila existente. Se aplica ANTES de levantar la imagen que las usa: la imagen
-- vieja no lee ni la tabla ni la columna, y no se rompe con ellas.
--
--   · `ErrorDelSistema`: cada excepción que nadie esperaba, con su huella para
--     agruparla (`lib/diagnostico/registroDeErrores.js`). Se borra a los 90 días.
--   · `McpLlamada.estado`: BIEN, ERROR, RECHAZADA_PERMISO o
--     RECHAZADA_CONFIRMACION. Las filas viejas quedan en NULL. El índice por
--     fecha es para borrar lo de más de 30 días sin recorrer la tabla.

CREATE TABLE "ErrorDelSistema" (
    "id" SERIAL NOT NULL,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "origen" TEXT NOT NULL,
    "ruta" TEXT,
    "herramienta" TEXT,
    "metodo" TEXT,
    "usuarioId" INTEGER,
    "operacionId" TEXT,
    "tipo" TEXT,
    "mensaje" TEXT NOT NULL,
    "pila" TEXT,
    "huella" TEXT NOT NULL,

    CONSTRAINT "ErrorDelSistema_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ErrorDelSistema_creadoEn_idx" ON "ErrorDelSistema"("creadoEn");
CREATE INDEX "ErrorDelSistema_huella_creadoEn_idx" ON "ErrorDelSistema"("huella", "creadoEn");

ALTER TABLE "McpLlamada" ADD COLUMN "estado" TEXT;
CREATE INDEX "McpLlamada_creadoEn_idx" ON "McpLlamada"("creadoEn");
