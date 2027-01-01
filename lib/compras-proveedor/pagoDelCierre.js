// lib/compras-proveedor/pagoDelCierre.js
//
// CUÁNTO SE LE DEBE AL PROVEEDOR AL CERRAR LA COMPRA, Y QUÉ SE PAGA AHORA. Puro.
//
// Lo usan la hoja de cierre —para mostrar el total y el saldo— y la ruta
// `recibir/[id]` —para decidir qué escribe—. Es UNA regla con dos lectores: si
// la hoja la calculara por su lado, podría mostrar un total que el servidor no
// va a usar.
//
// Lo que NO hace: registrar el pago, validar el turno o tocar la caja. Todo eso
// es de Finanzas (`crearCuentaPorPagarDesdeCompra` → `registrarPagoProveedor`).
// Acá solo se arma el pedido que se le hace a esa capa.
//
// ── LA DEUDA ES LO QUE FACTURA EL PROVEEDOR ─────────────────────────────
//
// No la suma de los productos, no el costo interno, no `totalFactura` —que es
// una suma calculada del ERP y un control—. El pedido 245 lo muestra: los
// renglones valían $499.581,75 y el papel de Arcor imprime $511.968,28, porque
// abajo lleva la percepción de IVA. Se le debe lo segundo.
//
// Con varias facturas es la SUMA de sus totales impresos. Y si una sola no trae
// total —un remito, un papel SIN_TOTAL, uno sin leer—, el total del cierre no se
// conoce: sumar las que sí lo traen daría una deuda corta, y completar con los
// productos sería inventar el número que el lector ya se negó a inventar. Ahí
// viene puesto el que calcula el ERP con lo que entra, a su precio de compra
// (`cuentaDelCierre.js`, 2027-01-01), y la persona puede escribir y confirmar
// otro. Hasta entonces había que escribirlo siempre, y una compra de $4.585.412
// quedó debiendo $1.

import { aCentavos, desdeCentavos } from "@/lib/caja/efectivoEsperado";
import {
  ERROR_MEDIO_INVALIDO,
  ESTADO_CUENTA,
  ROTULO_ESTADO_CUENTA,
  esMedioPagoProveedor,
  leerImporte,
  medioTocaLaCaja,
} from "@/lib/finanzas/pagosProveedores";
import { errorPagadoDeMas } from "@/lib/compras-proveedor/compraPorCargar";

/** Cómo queda el pago al cerrar. Son los MISMOS tres estados de la cuenta. */
export const ESTADO_PAGO_CIERRE = ESTADO_CUENTA;
export const ESTADOS_PAGO_CIERRE = Object.freeze([
  ESTADO_CUENTA.PAGADA,
  ESTADO_CUENTA.PARCIAL,
  ESTADO_CUENTA.PENDIENTE,
]);
export const ROTULO_ESTADO_PAGO_CIERRE = ROTULO_ESTADO_CUENTA;

/** Solo pendiente no saca plata, y por eso solo pendiente no pide permiso financiero. */
export function estadoSacaPlata(estado) {
  return estado === ESTADO_CUENTA.PARCIAL || estado === ESTADO_CUENTA.PAGADA;
}

export const ERROR_FALTA_TOTAL =
  "Alguna factura de este pedido no trae total impreso: escribí el total a pagar al proveedor y confirmalo.";
// El pedido que llegó sin factura no tiene "alguna factura sin total": no tiene
// ninguna. Decirle lo de arriba a quien acaba de tocar "Llegó sin factura" es
// hablarle de un papel que no existe.
export const ERROR_FALTA_TOTAL_SIN_FACTURA =
  "Llegó sin factura: escribí el total a pagar al proveedor y confirmalo.";
export const ERROR_TOTAL_NO_CONFIRMADO ="Confirmá el total a pagar al proveedor antes de cerrar.";
export const ERROR_TOTAL_DISTINTO_DE_LA_FACTURA =
  "El total a pagar no coincide con lo que facturó el proveedor. Recargá la pantalla y volvé a cerrar.";
export const ERROR_ESTADO_PAGO = "Elegí cómo queda el pago: pagada, parcial o pendiente.";
export const ERROR_PARCIAL_FUERA_DE_RANGO =
  "En un pago parcial, lo que se paga ahora tiene que ser mayor a cero y menor al total.";
export const ERROR_PAGADA_NO_CUBRE = "Para dejarla pagada, el pago tiene que cubrir el total completo.";

/**
 * EL TOTAL IMPRESO DE TODAS LAS FACTURAS DEL CIERRE, o que no se conoce.
 *
 * @param {Array<number|string|null>} totales el `totalLeido` de cada comprobante
 *        del pedido que no está anulado, uno por comprobante.
 * @returns {{ completo: boolean, total: number|null, cantidad: number }}
 *   `total` solo cuando TODAS lo traen.
 */
export function totalDeLasFacturasDelCierre(totales = []) {
  const lista = Array.isArray(totales) ? totales : [];
  const conocidos = lista.filter((v) => v != null && v !== "" && Number.isFinite(Number(v)));
  const completo = lista.length > 0 && conocidos.length === lista.length;
  return {
    completo,
    total: completo ? desdeCentavos(conocidos.reduce((a, v) => a + aCentavos(v), 0)) : null,
    cantidad: lista.length,
  };
}

/**
 * CUÁNTO SE LE DEBE POR UN COMPROBANTE: su total impreso, o la suma de sus
 * productos si el papel no lo trae.
 *
 * ── LA SUMA SOLO EN UN SIN_TOTAL ──────────────────────────────────────────
 *
 * Desde el 2026-10-26 (Mauro #298) un papel sin total se verifica con la suma
 * de los importes de sus renglones, y esa suma es también lo que se paga: no se
 * escribe más a mano. Vale SOLO para SIN_TOTAL, que es el estado que la puerta
 * deja cuando el papel dice no tener total y cada renglón trajo su importe.
 *
 * ── UN MAL_LEIDO NO DICE CUÁNTO SE DEBE, AUNQUE TRAIGA TOTAL (2027-01-01) ─
 *
 * La compra 759 quedó debiendo los $913.000 de una boleta cuyos productos
 * sumaban $5.679.200. Un papel que no cierra va en null, y el total lo confirma
 * una persona: con los dos números a la vista si trae total
 * (`losDosTotalesDelPapel`), o con el calculado si no.
 *
 * @param c `{ totalLeido, estado, lineas: [{ costoFinalRenglon }] }`
 * @returns pesos, o null si no se conoce.
 */
export function totalAPagarDelComprobante(c) {
  if (c?.estado === "MAL_LEIDO") return null;
  if (c?.totalLeido != null && c.totalLeido !== "" && Number.isFinite(Number(c.totalLeido))) {
    return Number(c.totalLeido);
  }
  if (c?.estado !== "SIN_TOTAL") return null;
  const lineas = Array.isArray(c?.lineas) ? c.lineas : [];
  if (!lineas.length || lineas.some((l) => l?.costoFinalRenglon == null)) return null;
  return desdeCentavos(lineas.reduce((a, l) => a + aCentavos(l.costoFinalRenglon), 0));
}

/**
 * LO QUE SE PAGA POR LO QUE LLEGÓ SIN NINGÚN PAPEL, en centavos.
 *
 * Mauro, 2026-10-26: un producto del pedido que no está en ninguna boleta y
 * llegó igual suma al total a pagar, a costo del ERP. El costo es el de la
 * línea del pedido EN SU ESCALA —la misma de la cantidad—, que es la copia del
 * catálogo tomada al armar el pedido. No hay un precio del proveedor que
 * comparar: por eso tampoco se escribe ningún costo maestro desde acá.
 *
 * @param productos `[{ cantidad, costo }]`, solo los que llegaron sin papel
 */
export function importeSinPapelCentavos(productos = []) {
  return (Array.isArray(productos) ? productos : []).reduce((a, p) => {
    const cantidad = Number(p?.cantidad);
    const costo = Number(p?.costo);
    if (!Number.isFinite(cantidad) || !Number.isFinite(costo) || cantidad <= 0) return a;
    return a + aCentavos(cantidad * costo);
  }, 0);
}

/**
 * EL TOTAL DE LA DEUDA, o por qué no se puede cerrar todavía.
 *
 *   · Si las facturas lo traen todo, manda la factura. Si además vino un total
 *     confirmado y no coincide, se frena: la pantalla estaba mirando otra cosa.
 *   · Si no, hace falta `totalConfirmado` —escrito por la persona— Y la marca
 *     `confirmado`. Un número sin confirmar no se toma: el campo existe para
 *     que alguien lo mire contra el papel, no para que viaje un valor por
 *     omisión.
 *   · O el CALCULADO por el ERP (`cuentaDelCierre`, 2027-01-01): la pantalla
 *     manda el que mostró y acá se compara con el que sale ahora. No pide
 *     confirmar, salvo que haya productos que no se pudieron valuar o una
 *     boleta que no cierra contra su total (`noCierran`).
 *
 * @returns {{ centavos:number, desdeLaFactura:boolean } | { error:string, pideTotal:boolean }}
 */
export function resolverTotalDelCierre({
  totales = [],
  totalConfirmado = null,
  confirmado = false,
  // Lo que llegó sin ningún papel, a costo del ERP (`importeSinPapelCentavos`).
  // Se suma a lo que facturan los comprobantes: es mercadería que entra y se
  // debe aunque nadie la haya facturado.
  sinPapelCentavos = 0,
  // Lo que calculó `cuentaDelCierre`, y si el total que vino es ése.
  propuesto = null,
  faltan = [],
  noCierran = [],
  calculado = false,
} = {}) {
  const facturas = totalDeLasFacturasDelCierre(totales);
  const escrito = totalConfirmado === null || totalConfirmado === undefined || totalConfirmado === ""
    ? null
    : leerImporte(totalConfirmado);

  if (facturas.completo) {
    const deLaFactura = aCentavos(facturas.total) + (Number(sinPapelCentavos) || 0);
    if (deLaFactura <= 0) return { error: ERROR_FALTA_TOTAL, pideTotal: true };
    if (escrito && !escrito.error && escrito.centavos !== deLaFactura) {
      return { error: ERROR_TOTAL_DISTINTO_DE_LA_FACTURA, pideTotal: false };
    }
    return { centavos: deLaFactura, desdeLaFactura: true };
  }

  if (!escrito) {
    return { error: facturas.cantidad === 0 ? ERROR_FALTA_TOTAL_SIN_FACTURA : ERROR_FALTA_TOTAL, pideTotal: true };
  }
  if (calculado === true && (propuesto === null || escrito.centavos !== propuesto)) {
    return { error: ERROR_TOTAL_DISTINTO_DE_LA_FACTURA, pideTotal: false };
  }
  if (escrito.error) return { error: escrito.error, pideTotal: true };
  if (calculado === true && !faltan.length && !noCierran.length) return { centavos: propuesto, desdeLaFactura: false };
  if (confirmado !== true) return { error: ERROR_TOTAL_NO_CONFIRMADO, pideTotal: true };
  return { centavos: escrito.centavos, desdeLaFactura: false };
}

/**
 * QUÉ SE LE PIDE A FINANZAS: el pago inicial, o ninguno.
 *
 * El medio, el origen y el turno solo se exigen PRESENTES acá; que el turno esté
 * abierto, que el origen sea del grupo y que el efectivo salga de ese cajón lo
 * decide `registrarPagoProveedor`, que es la única que sabe hacerlo.
 *
 * @param {object} args
 * @param {string} args.estado  PAGADA | PARCIAL | PENDIENTE
 * @param {number} args.totalCentavos  el de `resolverTotalDelCierre`
 * @param {object} [args.pago]  { monto, medio, turnoId }
 * @param {number} [args.yaPagadoCentavos]  lo que ya se pagó desde la caja del
 *        POS antes de recibir (una compra por cargar). Lo que se paga ahora es
 *        sobre lo que FALTA: pagada ya cubierta no saca plata otra vez.
 * @returns {{ pagoInicial: null | { monto:number, medio:string, turnoId:number|null } } | { error:string }}
 */
export function planDelPagoInicial({ estado, totalCentavos, pago = null, yaPagadoCentavos = 0 } = {}) {
  if (!ESTADOS_PAGO_CIERRE.includes(estado)) return { error: ERROR_ESTADO_PAGO };
  if (estado === ESTADO_CUENTA.PENDIENTE) return { pagoInicial: null };

  const faltaCentavos = Math.max(0, totalCentavos - (yaPagadoCentavos || 0));
  // Ya pagada desde la caja: "Pagada" es como queda, no un pago nuevo. Se
  // pregunta antes que el medio, porque no hay nada que pagar con ninguno.
  if (estado === ESTADO_CUENTA.PAGADA && yaPagadoCentavos > 0 && faltaCentavos === 0) return { pagoInicial: null };

  if (!esMedioPagoProveedor(pago?.medio)) return { error: ERROR_MEDIO_INVALIDO };

  let centavos;
  if (estado === ESTADO_CUENTA.PAGADA) {
    // Pagada es lo que falta: si la pantalla manda un monto, tiene que ser ése.
    if (pago?.monto !== undefined && pago?.monto !== null && pago?.monto !== "") {
      const leido = leerImporte(pago.monto);
      if (leido.error || leido.centavos !== faltaCentavos) return { error: ERROR_PAGADA_NO_CUBRE };
    }
    centavos = faltaCentavos;
  } else {
    const leido = leerImporte(pago?.monto);
    if (leido.error || leido.centavos >= faltaCentavos) return { error: ERROR_PARCIAL_FUERA_DE_RANGO };
    centavos = leido.centavos;
  }

  const turno = pago?.turnoId === null || pago?.turnoId === undefined || pago?.turnoId === ""
    ? null
    : Number(pago.turnoId);

  return { pagoInicial: { monto: desdeCentavos(centavos), medio: pago.medio, turnoId: turno } };
}

/** El saldo que queda después del pago de ahora, para mostrarlo antes de cerrar. */
export function saldoDespuesDelCierre({ totalCentavos, pagoCentavos = 0 } = {}) {
  return desdeCentavos(Math.max(0, (totalCentavos || 0) - (pagoCentavos || 0)));
}

// El origen no se elige —es la ubicación dueña del pedido—: esto solo aparece
// si la pantalla no la recibió.
export const ERROR_FALTA_ORIGEN =
  "No se pudo determinar la ubicación que paga. Recargá la pantalla y volvé a intentar.";
export const ERROR_FALTA_TURNO = "Elegí el turno de caja del que sale el efectivo.";

/**
 * ¿LA HOJA PUEDE CONFIRMAR? Y si puede, qué muestra y qué manda.
 *
 * Pasa por `resolverTotalDelCierre` y `planDelPagoInicial`, las dos que usa el
 * servidor, así que lo que la hoja deja confirmar es lo que el servidor acepta.
 * Agrega solo lo que el servidor resuelve de otro modo: que haya un origen
 * elegido y, en efectivo, un turno.
 *
 * ── EL CALCULADO VALE MIENTRAS NADIE ESCRIBA OTRO ─────────────────────────
 *
 * Con el campo vacío manda `propuesto`, que cambia solo si cambia lo contado.
 * `totalConfirmado` es el importe que se confirmó, en centavos: si el total pasa
 * a ser otro, la confirmación se cae sola.
 *
 * @returns {{ listo:boolean, error:string|null, totalCentavos:number|null,
 *            total:number|null, saldo:number|null, pideTotal:boolean,
 *            calculado:boolean, confirmado:boolean, pideConfirmar:boolean }}
 */
export function pagoDelCierreEnPantalla({
  totales = [],
  totalEscrito = "",
  totalConfirmado = null,
  estado = null,
  pago = {},
  yaPagadoCentavos = 0,
  sinPapelCentavos = 0,
  propuesto = null,
  faltan = [],
  noCierran = [],
} = {}) {
  const sinCubrir = !totalDeLasFacturasDelCierre(totales).completo;
  const calculado = sinCubrir && propuesto !== null && String(totalEscrito ?? "").trim() === "";
  const elTotal = calculado ? desdeCentavos(propuesto) : totalEscrito;
  const leido = sinCubrir ? leerImporte(elTotal) : { error: true };
  const confirmado = !leido.error && totalConfirmado === leido.centavos;
  const deuda = resolverTotalDelCierre({
    totales,
    totalConfirmado: elTotal,
    confirmado,
    sinPapelCentavos,
    propuesto,
    faltan,
    noCierran,
    calculado,
  });
  const comun = { pideTotal: sinCubrir, calculado, confirmado, pideConfirmar: sinCubrir && (!calculado || faltan.length > 0 || noCierran.length > 0) };
  if (deuda.error) {
    // Un total escrito pero sin confirmar igual se muestra: la persona tiene que
    // ver lo que está por confirmar.
    const total = leido.error ? null : desdeCentavos(leido.centavos);
    return { listo: false, error: deuda.error, totalCentavos: null, total, saldo: total, ...comun };
  }

  const total = desdeCentavos(deuda.centavos);
  if (yaPagadoCentavos > deuda.centavos) {
    return {
      listo: false,
      error: errorPagadoDeMas({ yaPagadoCentavos, totalCentavos: deuda.centavos }),
      totalCentavos: deuda.centavos,
      total,
      saldo: null,
      ...comun,
    };
  }
  const plan = planDelPagoInicial({ estado, totalCentavos: deuda.centavos, pago, yaPagadoCentavos });
  if (plan.error) {
    return { listo: false, error: plan.error, totalCentavos: deuda.centavos, total, saldo: null, ...comun };
  }

  const pagoCentavos = (plan.pagoInicial ? aCentavos(plan.pagoInicial.monto) : 0) + (yaPagadoCentavos || 0);
  const saldo = saldoDespuesDelCierre({ totalCentavos: deuda.centavos, pagoCentavos });
  if (plan.pagoInicial) {
    if (!pago?.localOrigenId) {
      return { listo: false, error: ERROR_FALTA_ORIGEN, totalCentavos: deuda.centavos, total, saldo, ...comun };
    }
    if (medioTocaLaCaja(plan.pagoInicial.medio) && !plan.pagoInicial.turnoId) {
      return { listo: false, error: ERROR_FALTA_TURNO, totalCentavos: deuda.centavos, total, saldo, ...comun };
    }
  }
  return { listo: true, error: null, totalCentavos: deuda.centavos, total, saldo, ...comun };
}
