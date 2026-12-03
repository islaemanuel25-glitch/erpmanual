-- Los tokens de entrada y el costo estimado de cada llamada al lector
-- (2026-12-03). Solo agrega columnas que pueden quedar vacías: la versión
-- anterior del código no las lee ni las escribe.
ALTER TABLE "LlamadaLector" ADD COLUMN "tokensEntrada" INTEGER;
ALTER TABLE "LlamadaLector" ADD COLUMN "costoMicroUsd" INTEGER;
