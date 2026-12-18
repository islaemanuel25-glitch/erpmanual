// lib/pos-ventas/ajusteCuentaCorriente.js
//
// El ajuste de CUENTA CORRIENTE de una venta que cambia de importe, de cliente
// o de forma de pago. Movimientos compensatorios: no borra los anteriores, usa
// `correccionId` para distinguirlos.
//   · fiada antes → reversa CREDITO (tipo AJUSTE) al cliente anterior por totalAnterior.
//   · fiada después → DEBITO (tipo VENTA) al cliente nuevo por totalNuevo.
//
// Vive en su propio archivo desde el 2026-12-18 (AUD-41) porque lo usan tres
// caminos: la corrección completa, la anulación y la corrección económica de
// una recepción. Ese último no puede importar `correccionCompletaServer`
// —arrastraría el flujo COMPLETA, con su turno y su beta, y un candado lo
// prohíbe (`recepcionDiferencias.test.mjs`, el 20e)—, y escribir un
// ajuste parecido al lado sería un segundo criterio para la misma deuda.
// `correccionCompletaServer` lo reexporta, así sus llamadores no cambian.
//
// No mira turno ni permisos: recibe la transacción ya abierta y escribe.
// La unicidad `@@unique([ventaId, tipo, correccionId])` de MovimientoCuenta es
// lo que impide aplicarlo dos veces para la misma corrección.
export async function ajustarCuentaCorriente(tx, {
  correccionId, grupoId, localId, ventaId, numero, userId,
  esFiadoAntes, esFiadoDespues, clienteAntes, clienteDespues, totalAnterior, totalNuevo,
}) {
  const movimientos = [];
  if (esFiadoAntes && clienteAntes) {
    const m = await tx.movimientoCuenta.create({
      data: {
        grupoId, localId, clienteId: clienteAntes, tipo: "AJUSTE", direccion: "CREDITO",
        monto: totalAnterior, ventaId, correccionId, userId: userId || null,
        nota: `Reversa por corrección de venta #${numero}`,
      },
    });
    movimientos.push({ id: m.id, tipo: "reversa", clienteId: clienteAntes, direccion: "CREDITO", monto: totalAnterior });
  }
  if (esFiadoDespues && clienteDespues) {
    const m = await tx.movimientoCuenta.create({
      data: {
        grupoId, localId, clienteId: clienteDespues, tipo: "VENTA", direccion: "DEBITO",
        monto: totalNuevo, ventaId, correccionId, userId: userId || null,
        nota: `Corrección de venta #${numero}`,
      },
    });
    movimientos.push({ id: m.id, tipo: "debito", clienteId: clienteDespues, direccion: "DEBITO", monto: totalNuevo });
  }
  return movimientos;
}
