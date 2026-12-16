-- La edición de la lectura de un renglón desde el chat (DAB #1104): lo que
-- había antes y lo que se puso, para poder deshacerla. Nullable: ningún
-- renglón existente cambia.
ALTER TABLE "ComprobanteLinea" ADD COLUMN "edicionDeLectura" JSONB;
