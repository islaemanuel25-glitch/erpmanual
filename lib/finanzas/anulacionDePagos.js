// lib/finanzas/anulacionDePagos.js
//
// ANULAR UN PAGO A PROVEEDOR, UN PAGO DE UN GASTO O UN GASTO ENTERO (tanda 9
// del relevamiento de reversiones, 2026-12-06). Puro: recibe filas ya leídas y
// decide si se puede, qué pasa con la caja y cómo decirlo. Lo usan IGUAL la
// vista previa (GET de cada ruta, y por ellas las herramientas MCP
// `anular_pago_proveedor` y `anular_gasto`) y la escritura (POST), así que lo
// que se muestra es lo que se hace.
//
// ── LAS REGLAS, DE EMANUEL ─────────────────────────────────────────────────
//
//   · NADA SE BORRA. El pago (o el gasto) se MARCA con quién, cuándo y por qué.
//     El estado sale de `anuladoEn`, como en `Venta.anuladaEn`.
//   · EL ANULADO DEJA DE CONTAR. El saldo de la cuenta y el del gasto son total
//     menos pagos VIGENTES (`estadoDeCuenta` y las consultas).
//   · LA CAJA SE COMPENSA. Si el pago salió de una caja, se registra un INGRESO
//     por el mismo importe en EL TURNO DONDE PASÓ EL PAGO, que apunta desde el
//     pago (`movimientoAnulacionId`). Turno abierto: el ingreso sube su
//     esperado por el camino de siempre. Turno cerrado: además se ajusta el
//     cierre grabado —esperado y diferencia; lo contado no se toca—, con la
//     misma pieza que anular una venta (`ajusteDelCierrePorEfectivo`) y el
//     mismo permiso de turno cerrado (`ventas.corregir_turno_cerrado`).
//   · TESORERÍA NO FRENA. Si ya verificó esa caja, se avisa con los números.
//   · Anular el pago de una compra no anula la compra; anular un gasto anula
//     también sus pagos, cada uno con su compensación.
//
// Lo que sí frena, como en anular venta: el turno del pago con el corte tomado
// y sin confirmar (su esperado está congelado mientras alguien cuenta) y el
// turno anulado.

import { money } from "../proveedores/listas/presentacion.js";
import { ESTADO_TURNO, estadoDelTurno } from "../caja/cierreRelevo.js";
import { diferenciaEnPalabras } from "../pos-ventas/avisosDeLaAnulacion.js";

/** De qué tabla es el pago. */
export const TIPO_PAGO = Object.freeze({ PROVEEDOR: "PROVEEDOR", GASTO: "GASTO" });

/** El permiso de turno cerrado: el que ya usa anular una venta. */
export const PERMISO_TURNO_CERRADO = "ventas.corregir_turno_cerrado";

/** Códigos estables. Se ramifica sobre ellos. */
export const CODIGOS_ANULAR_PAGO = Object.freeze({
  OK: "ANULAR_PAGO_OK",
  AUSENTE: "PAGO_AUSENTE",
  YA_ANULADO: "PAGO_YA_ANULADO",
  GASTO_YA_ANULADO: "GASTO_YA_ANULADO",
  GASTO_DE_CONSUMO: "GASTO_DE_CONSUMO",
  OTRA_UBICACION: "ANULAR_EN_OTRA_UBICACION",
  MOTIVO_AUSENTE: "MOTIVO_AUSENTE",
  SIN_TURNO: "PAGO_SIN_TURNO",
  TURNO_EN_CIERRE: "TURNO_EN_CIERRE",
  TURNO_ANULADO: "TURNO_ANULADO",
  SIN_PERMISO_TURNO_CERRADO: "SIN_PERMISO_TURNO_CERRADO",
  CIERRE_NO_COINCIDE: "CIERRE_NO_COINCIDE",
});

/** El status HTTP de cada rechazo; lo que no está acá es 409. */
export const STATUS_POR_CODIGO_PAGO = Object.freeze({
  [CODIGOS_ANULAR_PAGO.AUSENTE]: 404,
  [CODIGOS_ANULAR_PAGO.MOTIVO_AUSENTE]: 400,
  [CODIGOS_ANULAR_PAGO.OTRA_UBICACION]: 403,
  [CODIGOS_ANULAR_PAGO.SIN_PERMISO_TURNO_CERRADO]: 403,
});

export const ERROR_FALTA_MOTIVO =
  "Escribí por qué se anula. Una anulación sin motivo es indistinguible, dentro de un mes, de un error de datos.";

export const ERROR_OTRA_UBICACION =
  "Esto lo anula la ubicación que lo debe: hay que estar operando en esa ubicación. Un local no anula en otro.";

/**
 * Qué le pasa a la caja con UN pago. `null` si no salió de una caja (medio
 * distinto de efectivo): no hay movimiento que compensar.
 *
 * @param {object} pago  con `cajaMovimientoId`, `turnoId` y `turno` (los campos de `estadoDelTurno`)
 * @param {{puedeTurnoCerrado:boolean}} opciones
 * @returns {null | {puede:true, turnoId, turnoCerrado:boolean} | {puede:false, codigo, error}}
 */
export function cajaDelPago(pago, { puedeTurnoCerrado = false } = {}) {
  if (pago?.cajaMovimientoId == null) return null;
  const no = (codigo, error) => ({ puede: false, codigo, error });
  if (!pago.turnoId || !pago.turno) {
    return no(CODIGOS_ANULAR_PAGO.SIN_TURNO, `El pago #${pago.id} salió de una caja que no se encuentra: no hay dónde compensarlo.`);
  }
  const estado = estadoDelTurno(pago.turno);
  if (estado === ESTADO_TURNO.CIERRE_EN_PREPARACION) {
    return no(
      CODIGOS_ANULAR_PAGO.TURNO_EN_CIERRE,
      `La caja del turno #${pago.turnoId}, de donde salió el pago, tomó el corte de cierre y todavía no se confirmó. Confirmá o cancelá el cierre y volvé a intentar.`
    );
  }
  if (estado === ESTADO_TURNO.ANULADO) {
    return no(CODIGOS_ANULAR_PAGO.TURNO_ANULADO, `El turno #${pago.turnoId}, de donde salió el pago, está anulado.`);
  }
  const turnoCerrado = estado === ESTADO_TURNO.CERRADO;
  if (turnoCerrado && !puedeTurnoCerrado) {
    return no(
      CODIGOS_ANULAR_PAGO.SIN_PERMISO_TURNO_CERRADO,
      `El pago salió de la caja del turno #${pago.turnoId}, que ya está cerrado. La compensación va en ese cierre, y para eso hace falta el permiso para corregir con turno cerrado.`
    );
  }
  return { puede: true, turnoId: pago.turnoId, turnoCerrado };
}

/**
 * ¿Se pueden anular ESTOS pagos? Uno (anular un pago) o todos los vigentes de
 * un gasto (anular el gasto). El primer rechazo manda.
 *
 * @returns {{puede:true, cajas:Array<{pagoId, turnoId, turnoCerrado, monto}>} | {puede:false, codigo, error}}
 */
export function veredictoAnulacionDePagos(pagos = [], { puedeTurnoCerrado = false } = {}) {
  const cajas = [];
  for (const p of pagos) {
    if (p.anuladoEn != null) {
      return { puede: false, codigo: CODIGOS_ANULAR_PAGO.YA_ANULADO, error: `El pago #${p.id} ya está anulado.` };
    }
    const caja = cajaDelPago(p, { puedeTurnoCerrado });
    if (caja && !caja.puede) return caja;
    if (caja) cajas.push({ pagoId: p.id, turnoId: caja.turnoId, turnoCerrado: caja.turnoCerrado, monto: Number(p.monto) });
  }
  return { puede: true, codigo: CODIGOS_ANULAR_PAGO.OK, cajas };
}

/** Las compensaciones de varios pagos, juntas por turno: un ajuste por cierre. */
export function compensacionesPorTurno(cajas = []) {
  const porTurno = new Map();
  for (const c of cajas) {
    const t = porTurno.get(c.turnoId) ?? { turnoId: c.turnoId, turnoCerrado: c.turnoCerrado, montoCentavos: 0, pagoIds: [] };
    t.montoCentavos += Math.round(Number(c.monto) * 100);
    t.pagoIds.push(c.pagoId);
    porTurno.set(c.turnoId, t);
  }
  return [...porTurno.values()].sort((a, b) => a.turnoId - b.turnoId);
}

/** El motivo del ingreso que compensa. Texto para un humano: el vínculo es la columna. */
export function motivoDelIngresoCompensatorio({ tipo, pagoId, proveedorNombre = null, gastoId = null, concepto = null }) {
  return tipo === TIPO_PAGO.PROVEEDOR
    ? `Anulación del pago #${pagoId} a proveedor${proveedorNombre ? `: ${proveedorNombre}` : ""}`
    : `Anulación del pago #${pagoId} del gasto #${gastoId}${concepto ? `: ${concepto}` : ""}`;
}

/**
 * Los renglones de lo que va a pasar con UNA caja, en palabras. `ajuste` es lo
 * que devolvió `ajusteDelCierrePorEfectivo` si el turno está cerrado.
 */
export function renglonesDeLaCaja({ turnoId, turnoCerrado, montoCentavos, ajuste = null }) {
  const monto = money(montoCentavos / 100);
  if (!turnoCerrado) {
    return [
      `Salió en efectivo de la caja del turno #${turnoId}, que está abierta: se registra en ella un ingreso de ${monto} que compensa el retiro, y su efectivo esperado sube ${monto}.`,
    ];
  }
  const c = ajuste?.cierre;
  const r = [
    `Salió en efectivo de la caja del turno #${turnoId}, que ya está CERRADA: el ingreso de ${monto} que compensa el retiro va en ESE turno, no en la caja de hoy.`,
  ];
  if (c) {
    r.push(`Su efectivo esperado pasa de ${money(c.esperadoAntes)} a ${money(c.esperadoDespues)}.`);
    r.push(
      c.contado == null
        ? "Ese turno se cerró sin conteo: no hay diferencia que recalcular."
        : `La diferencia de su cierre pasa de ${diferenciaEnPalabras(c.diferenciaAntes)} a ${diferenciaEnPalabras(c.diferenciaDespues)}. Lo que se contó al cerrar no cambia.`
    );
  }
  return r;
}

/** "La deuda con X pasa de A a B" / "El saldo del gasto pasa de A a B". */
export function renglonDelSaldo({ tipo, proveedorNombre = null, saldoAntes, saldoDespues, gastoAnulado = false }) {
  if (tipo === TIPO_PAGO.PROVEEDOR) {
    return `La deuda${proveedorNombre ? ` con ${proveedorNombre}` : " con el proveedor"} vuelve a subir: el saldo de la cuenta pasa de ${money(saldoAntes)} a ${money(saldoDespues)}. La compra no se anula.`;
  }
  if (gastoAnulado) return "El gasto queda anulado: deja de sumar en el resumen y deja de figurar en Pendientes. No debe nada.";
  return `El saldo del gasto pasa de ${money(saldoAntes)} a ${money(saldoDespues)}.`;
}
