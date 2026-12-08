-- LA EMPRESA EN LOS DOS REGISTROS DEL DIAGNÓSTICO (2026-12-08).
--
-- Aditiva: dos columnas nulas con su índice. No toca ninguna fila existente.
-- Va junto con `20261208120000_registro_de_errores_y_llamadas` y, como ella, se
-- aplica ANTES de levantar la imagen que la usa: la imagen vieja no lee estas
-- columnas y no se rompe con ellas.
--
-- `grupoId` es la empresa (`Grupo`) del usuario, sacada de su ubicación: lo que
-- filtran consultar_errores_sistema y consultar_llamadas_mcp para que un
-- administrador no vea lo de otra empresa. Las llamadas de antes quedan en
-- NULL y no se muestran a nadie; un error sin usuario también queda en NULL, y
-- se muestra marcado como "sin empresa".

ALTER TABLE "ErrorDelSistema" ADD COLUMN "grupoId" INTEGER;
CREATE INDEX "ErrorDelSistema_grupoId_creadoEn_idx" ON "ErrorDelSistema"("grupoId", "creadoEn");

ALTER TABLE "McpLlamada" ADD COLUMN "grupoId" INTEGER;
CREATE INDEX "McpLlamada_grupoId_creadoEn_idx" ON "McpLlamada"("grupoId", "creadoEn");
