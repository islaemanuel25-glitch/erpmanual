// lib/finanzas/movimientosDeCajaServer.js
//
// LOS VÍNCULOS QUE DECIDEN LA CLASE DE CADA MOVIMIENTO DE CAJA, LEÍDOS DE LA
// BASE EN UN SOLO LUGAR.
//
// `clasificarMovimientos` (movimientosDeCaja.js) es pura y recibe los cuatro
// conjuntos por argumento. Quién los arma estaba escrito adentro del tablero de
// Finanzas; Tesorería necesita exactamente lo mismo, y dos copias de las cuatro
// consultas son dos lugares donde un vínculo nuevo se agrega en uno y se olvida
// en el otro —la regla 1 de CLAUDE.md—. Por eso viven acá y las usan los dos.
//
// Se pregunta por los ids de los MOVIMIENTOS, no por turnos ni por fechas: un
// movimiento leído puede pertenecer a un turno que abrió antes del rango, y
// buscándolo por turno quedaría sin clasificar.
//
// Nunca por el texto del motivo, que es libre.

/**
 * @param {object} db  cliente Prisma o de transacción
 * @param {number[]} idsDeMovimiento
 * @returns {Promise<{idsDeRecaudacion:Set<number>, idsDeCierre:Set<number>,
 *   idsDePagoProveedor:Set<number>, idsDePagoGasto:Set<number>,
 *   idsDePagoAnulado:Set<number>, idsDeCobroFiado:Set<number>}>}
 *   los conjuntos en la forma exacta que pide `clasificarMovimientos`.
 */
export async function vinculosDeMovimientos(db, idsDeMovimiento = []) {
  if (!idsDeMovimiento.length) {
    return { idsDeRecaudacion: new Set(), idsDeCierre: new Set(), idsDePagoProveedor: new Set(), idsDePagoGasto: new Set(), idsDePagoAnulado: new Set(), idsDeCobroFiado: new Set() };
  }
  const [arqueosConRetiro, turnosConRetiroDeCierre, pagosConRetiro, pagosDeGastoConRetiro, idsDeCobroFiado] = await Promise.all([
    db.arqueoCaja.findMany({
      where: { cajaMovimientoRetiroId: { in: idsDeMovimiento } },
      select: { cajaMovimientoRetiroId: true },
    }),
    db.turno.findMany({
      where: { retiroCierreMovimientoId: { in: idsDeMovimiento } },
      select: { retiroCierreMovimientoId: true },
    }),
    // El pago a proveedor en efectivo se reconoce por `PagoProveedor.cajaMovimientoId`
    // (UNIQUE). Sin esto caería en los retiros manuales, y el día que se sumen los
    // pagos ese mismo peso contaría dos veces.
    //
    // La misma consulta trae los pagos ANULADOS (tanda 9): su retiro y el
    // ingreso que lo compensa (`movimientoAnulacionId`) son la clase
    // PAGO_ANULADO. NO filtra `anuladoEn` a propósito: el retiro de un anulado
    // sigue siendo de un pago, nunca un retiro manual. Va en la misma consulta y
    // no en otra para que la lectura de Tesorería no sume consultas (su tope
    // fijo está en scripts/pruebas-db/tesoreriaApi.mjs, sección E).
    db.pagoProveedor.findMany({
      where: { OR: [{ cajaMovimientoId: { in: idsDeMovimiento } }, { movimientoAnulacionId: { in: idsDeMovimiento } }] },
      select: { cajaMovimientoId: true, movimientoAnulacionId: true, anuladoEn: true },
    }),
    // El pago de un gasto en efectivo, igual, por `PagoGasto.cajaMovimientoId`.
    db.pagoGasto.findMany({
      where: { OR: [{ cajaMovimientoId: { in: idsDeMovimiento } }, { movimientoAnulacionId: { in: idsDeMovimiento } }] },
      select: { cajaMovimientoId: true, movimientoAnulacionId: true, anuladoEn: true },
    }),
    idsDeCobrosDeFiado(db, idsDeMovimiento),
  ]);
  const idsDePagoAnulado = new Set();
  for (const p of [...pagosConRetiro, ...pagosDeGastoConRetiro]) {
    if (p.anuladoEn == null) continue;
    if (p.cajaMovimientoId != null) idsDePagoAnulado.add(p.cajaMovimientoId);
    if (p.movimientoAnulacionId != null) idsDePagoAnulado.add(p.movimientoAnulacionId);
  }
  // Un pago traído solo por su ingreso compensatorio aporta igual su retiro: un
  // id fuera de `idsDeMovimiento` en el conjunto no clasifica nada.
  const conRetiro = (pagos) => new Set(pagos.filter((p) => p.cajaMovimientoId != null).map((p) => p.cajaMovimientoId));
  return {
    idsDeRecaudacion: new Set(arqueosConRetiro.map((a) => a.cajaMovimientoRetiroId)),
    idsDeCierre: new Set(turnosConRetiroDeCierre.map((t) => t.retiroCierreMovimientoId)),
    idsDePagoProveedor: conRetiro(pagosConRetiro),
    idsDePagoGasto: conRetiro(pagosDeGastoConRetiro),
    idsDePagoAnulado,
    idsDeCobroFiado,
  };
}

/**
 * De esos movimientos, cuáles son el ingreso de un fiado cobrado en efectivo.
 * Aparte porque el POS arma sus "Ingresos manuales" (el resumen del turno, el
 * retiro y el cierre) sin clasificar todo, y ahí un cobro tampoco es manual.
 */
export async function idsDeCobrosDeFiado(db, idsDeMovimiento = []) {
  if (!idsDeMovimiento.length) return new Set();
  const cobros = await db.movimientoCuenta.findMany({
    where: { cajaMovimientoId: { in: idsDeMovimiento } },
    select: { cajaMovimientoId: true },
  });
  return new Set(cobros.map((c) => c.cajaMovimientoId));
}
