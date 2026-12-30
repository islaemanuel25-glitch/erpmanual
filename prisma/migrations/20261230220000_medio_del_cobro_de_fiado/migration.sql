-- COBRAR UN FIADO ENTRA A LA CAJA.
--
-- Estrictamente aditiva: dos columnas que admiten null, sin DEFAULT. Los cobros
-- de antes quedan con las dos en null: no se guardaba con qué se cobró, y no se
-- inventa. Tesorería los sigue avisando como dinero sin ubicar.
--
-- `cajaMovimientoId` apunta al INGRESO del turno donde entró el efectivo. UNIQUE:
-- un ingreso es de un solo cobro. Postgres no compara nulls en un índice único.
ALTER TABLE "MovimientoCuenta" ADD COLUMN "medio" "MedioPago";
ALTER TABLE "MovimientoCuenta" ADD COLUMN "cajaMovimientoId" INTEGER;

CREATE UNIQUE INDEX "MovimientoCuenta_cajaMovimientoId_key" ON "MovimientoCuenta"("cajaMovimientoId");

ALTER TABLE "MovimientoCuenta" ADD CONSTRAINT "MovimientoCuenta_cajaMovimientoId_fkey" FOREIGN KEY ("cajaMovimientoId") REFERENCES "CajaMovimiento"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
