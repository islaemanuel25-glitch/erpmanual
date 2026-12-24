// LO QUE COMPARTEN LAS PRUEBAS DE OPERACIONES GRANDES (2026-12-24):
// `recepcionGrande.mjs`, `cancelarYEnviarGrande.mjs` y, con sus propias
// tablas, `compraGrande.mjs`.

const HORA = /^(createdAt|updatedAt|instante|fecha\w*|hora\w*|\w+(At|En))$/;

/** Todo lo que una transferencia puede escribir al enviarse, recibirse o cancelarse, sin las horas. */
const DE_UNA_TRANSFERENCIA = [
  "StockLocal", "ProductoLocal", "Transferencia", "TransferenciaDetalle", "PosTransferencia", "AuditoriaStock", "MovimientoStock",
  "CostoUbicacionVersion", "Venta", "VentaDetalle", "VentaPago", "VentaCorreccion", "MovimientoCuenta",
];
export async function loEscrito(c, tablas = DE_UNA_TRANSFERENCIA) {
  const salida = {};
  for (const tabla of tablas) {
    const filas = await c.$queryRawUnsafe(`SELECT to_jsonb(t) AS f FROM "${tabla}" t ORDER BY t`);
    salida[tabla] = filas.map(({ f }) => Object.fromEntries(Object.entries(f).filter(([k]) => !HORA.test(k))));
  }
  return salida;
}

/** Corre `accion` con un UPDATE de `tabla` que falla cuando se cumple `cuando` (SQL sobre OLD y NEW). */
export async function conFallaForzada(c, { tabla, cuando }, accion) {
  await c.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION falla_forzada() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'falla forzada'; END $$ LANGUAGE plpgsql`);
  await c.$executeRawUnsafe(`CREATE TRIGGER falla_forzada BEFORE UPDATE ON "${tabla}" FOR EACH ROW WHEN (${cuando}) EXECUTE FUNCTION falla_forzada()`);
  try {
    return await accion();
  } finally {
    await c.$executeRawUnsafe(`DROP TRIGGER falla_forzada ON "${tabla}"`);
  }
}
