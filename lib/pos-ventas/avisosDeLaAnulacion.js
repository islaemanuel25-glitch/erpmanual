// lib/pos-ventas/avisosDeLaAnulacion.js
//
// LOS PUNTOS Y TESORERÍA AL ANULAR UNA VENTA (2026-12-05). Puro: recibe filas
// ya leídas y devuelve qué hacer y cómo decirlo. Lo usan IGUAL la ruta de
// anular —el GET para la vista previa, el motor para escribir— y por la ruta
// el panel "⛔ Anular venta" y la herramienta anular_venta: los renglones salen
// de acá una sola vez y los dos los muestran tal cual.
//
// ── LOS PUNTOS ─────────────────────────────────────────────────────────────
//
// Hasta acá la anulación no tocaba los puntos: llamaba a
// `ajustarPuntosCorreccion` con `puntosOriginal: null` y esa función no emite
// nada así. El cliente se quedaba con los puntos que sumó, y si había pagado
// con puntos, los perdía.
//
// La reversa sale del LIBRO de puntos de la venta —todos sus movimientos, los
// del alta y los de cada corrección—, no del alta sola: una corrección pudo
// haber cambiado lo sumado o trasladado los puntos a otro cliente. Por cliente:
//   · sumados = lo que la venta le acreditó, neto de los ajustes posteriores;
//   · usados  = lo que canjeó para pagarla (`CANJE`);
//   · neto    = sumados − usados. La anulación emite UN movimiento al revés.
//
// ── SI YA LOS GASTÓ (decisión de Emanuel, 2026-12-06) ──────────────────────
//
// Una venta mal cargada tiene que poder anularse SIEMPRE. Si el cliente ya usó
// parte de los puntos que la venta le sumó, se descuenta lo que se puede y su
// saldo queda en 0, nunca negativo: no se inventa una deuda de puntos. La
// vista previa lo dice con los números, el movimiento registra lo realmente
// descontado y la Bitácora la diferencia.
//
// Vale SOLO para anular una venta. El canje (en la venta y en la ficha del
// cliente) y la corrección completa siguen rechazando con saldo insuficiente:
// por eso el tope se calcula acá y el movimiento pasa por
// `ajustarPuntosCorreccion` ya recortado, sin aflojar su regla.

import { money } from "../proveedores/listas/presentacion.js";
import { fechaHoraAR } from "../fechas/formatearFechaHora.js";

/** Códigos de lo que puede frenar la anulación por los puntos. */
export const CODIGOS_PUNTOS_ANULACION = Object.freeze({
  VARIOS_CLIENTES: "PUNTOS_DE_VARIOS_CLIENTES",
});

/**
 * El libro de puntos de UNA venta, por cliente: lo que le dejó vigente
 * (`sumados`: acreditaciones y ajustes de cada corrección) y lo que canjeó
 * para pagarla (`usados`). Lo leen igual la anulación y la corrección
 * completa, que ajusta contra lo vigente y no contra el alta.
 *
 * @param {Array<{clienteId:number, direccion:string, tipo:string, puntos:number}>} movimientos
 * @returns {Map<number, {sumados:number, usados:number}>}
 */
export function puntosDeLaVentaPorCliente(movimientos = []) {
  const porCliente = new Map();
  for (const m of movimientos) {
    const c = porCliente.get(m.clienteId) ?? { sumados: 0, usados: 0 };
    const p = Number(m.puntos) || 0;
    if (m.tipo === "CANJE") c.usados += m.direccion === "DEBITO" ? p : -p;
    else c.sumados += m.direccion === "CREDITO" ? p : -p;
    porCliente.set(m.clienteId, c);
  }
  return porCliente;
}

/** La nota del movimiento que deja la anulación. */
export const notaDeLaAnulacion = (numero) => `Anulación de venta #${numero}`;
// Empieza igual que la otra: lo que busca "la nota de la anulación" la encuentra.
export const notaDeLaAnulacionConFaltante = (numero, faltan) =>
  `${notaDeLaAnulacion(numero)} — faltaron ${pts(faltan)} por descontar (ya usados)`;

const pts = (n) => `${n} punto${Math.abs(n) === 1 ? "" : "s"}`;

/**
 * Qué hace la anulación con los puntos.
 *
 * @param {object} args
 * @param {number} args.numero  el ticket
 * @param {Array<{clienteId:number, direccion:string, tipo:string, puntos:number}>} args.movimientos
 *   TODOS los movimientos de puntos de la venta
 * @param {Record<number, number>} args.saldos  saldo actual de cada cliente del libro
 * @param {Record<number, string>} [args.nombres]
 * @returns {{ clientes: object[], movimientos: object[], renglones: string[], bloqueo: null|{codigo:string, error:string} }}
 */
export function planDePuntosDeLaAnulacion({ numero, movimientos = [], saldos = {}, nombres = {} }) {
  const clientes = [];
  for (const [clienteId, { sumados, usados }] of [...puntosDeLaVentaPorCliente(movimientos)].sort((a, b) => a[0] - b[0])) {
    const neto = sumados - usados;
    if (sumados === 0 && usados === 0) continue;
    const saldoAntes = Number(saldos[clienteId]) || 0;
    // Lo que se descuenta de verdad: el neto, pero nunca más que el saldo (y
    // nada si el saldo ya no es positivo). Un crédito no tiene tope.
    const descontado = neto > 0 ? Math.min(neto, Math.max(0, saldoAntes)) : 0;
    const noDescontado = neto > 0 ? neto - descontado : 0;
    const efectivo = neto > 0 ? descontado : neto;
    clientes.push({
      clienteId,
      nombre: nombres[clienteId] ?? `Cliente ${clienteId}`,
      sumados,
      usados,
      neto,
      saldoAntes,
      saldoDespues: saldoAntes - efectivo,
      descontado,
      noDescontado,
      // El tipo es el que escribe `ajustarPuntosCorreccion`, por donde pasa:
      // un débito al cliente "anterior" es AJUSTE, un crédito al "nuevo" es
      // ACREDITACION.
      // Lo que no se pudo descontar queda escrito en el débito de la
      // anulación (2026-12-21, AUD-61): por eso hay movimiento aunque se
      // descuenten 0, con `puntosNoDescontados` diciendo cuántos faltaron.
      movimiento:
        efectivo === 0 && noDescontado === 0
          ? null
          : noDescontado > 0
            ? { clienteId, direccion: "DEBITO", tipo: "AJUSTE", puntos: descontado, puntosNoDescontados: noDescontado, nota: notaDeLaAnulacionConFaltante(numero, noDescontado) }
            : { clienteId, direccion: efectivo > 0 ? "DEBITO" : "CREDITO", tipo: efectivo > 0 ? "AJUSTE" : "ACREDITACION", puntos: Math.abs(efectivo), nota: notaDeLaAnulacion(numero) },
    });
  }

  const renglones = clientes.map((c) => {
    if (c.noDescontado > 0) {
      return `El cliente ${c.nombre} ya usó ${c.noDescontado} de los puntos de esta venta: se descuentan ${c.descontado} y su saldo queda en ${c.saldoDespues}.`;
    }
    const partes = [];
    if (c.sumados > 0) partes.push(`se le descuentan los ${pts(c.sumados)} que sumó con esta venta`);
    if (c.usados > 0) partes.push(`se le devuelven los ${pts(c.usados)} que usó para pagarla`);
    if (!partes.length) partes.push(c.neto > 0 ? `se le descuentan ${pts(c.neto)}` : `se le devuelven ${pts(-c.neto)}`);
    const saldo = c.neto === 0 ? `Su saldo queda en ${c.saldoAntes}.` : `Su saldo pasa de ${c.saldoAntes} a ${c.saldoDespues}.`;
    return `Puntos de ${c.nombre}: ${partes.join(" y ")}. ${saldo}`;
  });

  // `@@unique([ventaId, tipo, correccionId])`: una anulación es UNA corrección
  // y escribe a lo sumo un movimiento de cada tipo. Dos clientes en el mismo
  // sentido solo salen de correcciones que cambiaron el cliente más de una vez.
  let bloqueo = null;
  const conMovimiento = clientes.filter((c) => c.movimiento);
  const repetido = ["DEBITO", "CREDITO"].find((d) => conMovimiento.filter((c) => c.movimiento.direccion === d).length > 1);
  if (repetido) {
    bloqueo = {
      codigo: CODIGOS_PUNTOS_ANULACION.VARIOS_CLIENTES,
      error: `Esta venta movió puntos de ${conMovimiento.map((c) => c.nombre).join(" y ")}, por correcciones que cambiaron el cliente. La anulación no sabe compensar a más de un cliente en el mismo sentido: no se puede anular desde acá.`,
    };
  }

  return { clientes, movimientos: conMovimiento.map((c) => c.movimiento), renglones, bloqueo };
}

// ── TESORERÍA YA VERIFICÓ LA CAJA ──────────────────────────────────────────
//
// Tesorería verifica ENTREGAS de efectivo; una caja está verificada si una
// verificación VIGENTE cubre alguna entrega suya (`turnoIdSnapshot`). Anular
// una venta de esa caja cambia un cierre que ya se dio por bueno. NO se
// bloquea: se avisa antes, con los números, y la Bitácora lo marca.
//
// "La diferencia" es la del cierre de la caja (contado − esperado), la que la
// anulación recalcula. La de la verificación misma —verificado − declarado—
// no se mueve: anular no cambia lo que se entregó ni lo que Tesorería contó.

/** La verificación VIGENTE más reciente de la caja, o null. Recibe `formatoDeVerificacion`. */
export function verificacionVigenteDeLaCaja(verificaciones = []) {
  const vigentes = verificaciones.filter((v) => v.vigente === true);
  return vigentes.length ? vigentes[vigentes.length - 1] : null;
}

/** "faltante $ 11.400,00", "sobrante $ 200,00" o "sin diferencia": las palabras del panel. */
export function diferenciaEnPalabras(d) {
  const x = Number(d || 0);
  if (Math.round(x * 100) === 0) return "sin diferencia";
  return `${x < 0 ? "faltante" : "sobrante"} ${money(Math.abs(x))}`;
}
const enPalabras = diferenciaEnPalabras;

/**
 * El aviso, o null si la caja no está verificada.
 *
 * @param {object} args
 * @param {object|null} args.verificacion  `formatoDeVerificacion` de la vigente
 * @param {object|null} args.cierre        `cierreDelTurnoOriginal` del preview (turno cerrado)
 * @param {object|null} args.arqueo        `impactoEnArqueo` (turno abierto)
 */
export function avisoDeTesoreria({ verificacion, cierre = null, arqueo = null }) {
  if (!verificacion) return null;
  const quien = verificacion.verificadaPor?.nombre ?? `el usuario ${verificacion.verificadaPorUsuarioId}`;
  const inicio = `Esta caja ya fue verificada por Tesorería el ${fechaHoraAR(verificacion.verificadaEn)} por ${quien}.`;
  let cambio;
  if (cierre) {
    const esperado = `el esperado pasa de ${money(cierre.esperadoAntes)} a ${money(cierre.esperadoDespues)}`;
    cambio =
      cierre.contado == null
        ? `Al anular, ${esperado}; ese cierre no tiene conteo, así que no hay diferencia que recalcular.`
        : `Al anular, ${esperado} y la diferencia de la verificación de ${enPalabras(cierre.diferenciaAntes)} a ${enPalabras(cierre.diferenciaDespues)}.`;
  } else if (arqueo?.contabaEnArqueo && arqueo.deltaEfectivo) {
    // Anular una venta lo baja; anular un pago que salió de la caja lo sube
    // (el ingreso compensa el retiro, tanda 9).
    cambio = `Al anular, el efectivo esperado de la caja ${arqueo.deltaEfectivo < 0 ? "baja" : "sube"} ${money(Math.abs(arqueo.deltaEfectivo))}.`;
  } else {
    cambio = "Al anular, el efectivo esperado de la caja no se mueve.";
  }
  return {
    verificacionId: verificacion.id,
    verificadaEn: verificacion.verificadaEn,
    verificadaPor: quien,
    aviso: `${inicio} ${cambio}`,
  };
}

/**
 * La marca de la Bitácora de que una anulación cambió una caja ya verificada:
 * la misma para anular una venta y para anular un pago (tanda 9), así se busca
 * igual en las dos.
 * @param {{verificacionId:number, verificadaEn:Date, verificadaPor:string}|null} tesoreria lo de `avisoDeTesoreria`
 */
export function campoDeTesoreriaEnBitacora(tesoreria) {
  if (!tesoreria) return null;
  return {
    label: "Caja verificada por Tesorería",
    antes: null,
    despues: `Sí: verificación #${tesoreria.verificacionId} del ${fechaHoraAR(tesoreria.verificadaEn)} por ${tesoreria.verificadaPor}`,
  };
}
