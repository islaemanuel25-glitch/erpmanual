// QUÉ BORRA EL RESET OPERATIVO Y QUÉ LO IMPIDE.
//
// El plan vive acá —y no en la ruta— para que el candado
// `resetOperativo.test.mjs` lo pueda leer junto con las claves foráneas de las
// migraciones.
//
// ── POR QUÉ EXISTEN LOS BLOQUEOS (issue #102) ──────────────────────────────
//
// El reset borra pedidos a proveedor y turnos, pero no las tablas de plata que
// cuelgan de ellos. Tres claves son ON DELETE RESTRICT y apuntan a algo del
// plan desde afuera del plan:
//
//   - CuentaPorPagarProveedor → PedidoProveedor: la crea el cierre de una
//     compra. Desde la primera compra cerrada, el borrado de pedidos falla.
//   - CajaMovimiento → Turno: un ingreso, un retiro o un pago desde caja.
//   - ConsumoPersonal → Turno: lo que el personal consumió en un turno.
//
// Hasta el arreglo, la transacción llegaba al `deleteMany`, PostgreSQL la
// rechazaba y la ruta contestaba 500 "Error interno" sin decir por qué.
//
// Se decidió NO borrarlas: son deuda, pagos y caja registrados, y un reset no
// tiene vuelta atrás. El reset se niega ANTES de empezar —antes de escribir
// el respaldo— y dice qué y cuánto lo impide.
//
// Si aparece otra clave así, el candado se pone rojo nombrándola: hay que
// decidir si su tabla entra al plan o entra acá.
//
// ── Y EL ORDEN ADENTRO DEL PLAN ────────────────────────────────────────────
//
// Relevando el #102 apareció una cuarta forma del mismo 500, ésta adentro del
// plan: ComboComponente cuelga de ProductoLocal dos veces, el combo con
// CASCADE y el componente con RESTRICT. Dejado a la cascada, el borrado de
// ProductoLocal falla en cuanto un componente sale antes que su combo dentro
// de la misma sentencia —lo normal, porque el componente se da de alta
// primero—. Por eso ComboComponente se borra explícito, antes. El candado
// exige que toda clave RESTRICT entre dos tablas del plan tenga la hija
// borrada en un paso ANTERIOR al de la madre.

export const PLAN_RESET = [
  "VentaDetalle",
  "Venta",
  "MovimientoCuenta",
  "ClientePuntoMovimiento",
  "Turno",
  "TransferenciaDetalle",
  "Transferencia",
  "PosTransferenciaDetalle",
  "PosTransferencia",
  "PedidoProveedorDetalle",
  "PedidoProveedor",
  "PrecioUpdateItem",
  "PrecioUpdate",
  "AuditoriaStock",
  "StockLocal",
  "ProductoListaPrecio",
  "ListaPrecio",
  "ComboComponente",
  "ProductoLocal",
  "ProductoBase",
  "PosVentaCounter",
];

/**
 * Las tablas fuera del plan que, con una sola fila, hacen fallar el reset.
 * `restringe` es la tabla del plan a la que apunta su clave RESTRICT.
 */
export const BLOQUEOS_DEL_RESET = [
  {
    tabla: "CuentaPorPagarProveedor",
    restringe: "PedidoProveedor",
    contar: (db) => db.cuentaPorPagarProveedor.count(),
    texto: (n) => `${n} ${n === 1 ? "cuenta por pagar" : "cuentas por pagar"} a proveedores, de compras cerradas`,
  },
  {
    tabla: "CajaMovimiento",
    restringe: "Turno",
    contar: (db) => db.cajaMovimiento.count(),
    texto: (n) => `${n} ${n === 1 ? "movimiento" : "movimientos"} de caja en los turnos`,
  },
  {
    tabla: "ConsumoPersonal",
    restringe: "Turno",
    contar: (db) => db.consumoPersonal.count(),
    texto: (n) => `${n} ${n === 1 ? "consumo" : "consumos"} del personal en los turnos`,
  },
];

/**
 * Cuenta las filas de cada bloqueo y devuelve solo los que tienen alguna.
 * @returns {Promise<{tabla: string, cantidad: number, texto: string}[]>}
 */
export async function contarBloqueosDelReset(db) {
  const cantidades = await Promise.all(BLOQUEOS_DEL_RESET.map((b) => b.contar(db)));
  return BLOQUEOS_DEL_RESET.map((b, i) => ({ tabla: b.tabla, cantidad: cantidades[i], texto: b.texto(cantidades[i]) })).filter(
    (b) => b.cantidad > 0
  );
}

/** El mensaje para el administrador cuando hay bloqueos. */
export function mensajeDeBloqueoDelReset(bloqueos) {
  return (
    `El reset no se ejecutó y no se borró nada: hay ${bloqueos.map((b) => b.texto).join("; ")}. ` +
    "El reset no borra deuda, pagos ni caja registrados, y sin borrarlos no puede borrar los pedidos ni los turnos de los que dependen."
  );
}
