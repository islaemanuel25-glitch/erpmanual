// lib/mcp/pagoProveedorDelChat.js
//
// REGISTRAR UN PAGO A UN PROVEEDOR POR DICTADO: las piezas puras de
// `registrar_pago_proveedor`.
//
// La pantalla de Pagos a proveedores paga UNA cuenta por vez —una cuenta es la
// deuda de una compra— con "Registrar pago" (`ModalRegistrarPago`), y el
// servidor rechaza pagar más que el saldo de esa cuenta: no hay saldo a favor.
// Lo que el usuario dicta es "le pagué tanto a tal proveedor", así que la
// herramienta lo reparte en pagos de la pantalla, uno por cuenta, y estas son
// las piezas que deciden algo sin tocar la base:
//
//   · qué proveedor es, entre los que tienen cuentas en la ubicación (los que
//     la pantalla lista para pagar). Claro: el id, el nombre exacto o el único
//     que coincide; lo demás vuelve pendiente con candidatos y la IA no elige;
//   · a qué cuentas se imputa: a los comprobantes que dijo el usuario, en ese
//     orden; si no dijo ninguno, en el orden de la solapa Pendientes
//     (`calendarioDeCuentas`): vencidas primero, después por vencimiento, y
//     las sin vencimiento al final;
//   · si el importe pasa lo que se debe, se rechaza como la pantalla
//     (`ERROR_MONTO_MAYOR_AL_SALDO`) y no se registra nada;
//   · el cuerpo de cada POST, con `cuerpoDelPagoProveedor`, el del modal.

import { aCentavos, desdeCentavos } from "@/lib/caja/efectivoEsperado";
import { calendarioDeCuentas } from "@/lib/finanzas/calendarioDePagos";
import {
  ERROR_FECHA_FUTURA,
  ERROR_MONTO_MAYOR_AL_SALDO,
  FILTRO_CUENTAS,
  MEDIO_PAGO_PROVEEDOR,
  ROTULO_MEDIO_PAGO,
  cuerpoDelPagoProveedor,
  leerDiaDePago,
  medioTocaLaCaja,
} from "@/lib/finanzas/pagosProveedores";
import { coincidenciaPorNombre } from "@/lib/mcp/gastoDelChat";

/** Las formas de pago que acepta el chat: los medios de "Registrar pago". */
export const FORMA_DE_PAGO_PROVEEDOR = Object.freeze({
  EFECTIVO: "efectivo",
  TRANSFERENCIA: "transferencia",
  MERCADO_PAGO: "mercado_pago",
  OTRO: "otro",
});

const MEDIO_DE_LA_FORMA = Object.freeze({
  [FORMA_DE_PAGO_PROVEEDOR.EFECTIVO]: MEDIO_PAGO_PROVEEDOR.EFECTIVO,
  [FORMA_DE_PAGO_PROVEEDOR.TRANSFERENCIA]: MEDIO_PAGO_PROVEEDOR.TRANSFERENCIA,
  [FORMA_DE_PAGO_PROVEEDOR.MERCADO_PAGO]: MEDIO_PAGO_PROVEEDOR.MERCADO_PAGO,
  [FORMA_DE_PAGO_PROVEEDOR.OTRO]: MEDIO_PAGO_PROVEEDOR.OTRO,
});

export const medioDelPago = (forma) => MEDIO_DE_LA_FORMA[forma] ?? null;

/** Los proveedores con cuentas en la ubicación, sin repetir. */
export function proveedoresDeLasCuentas(cuentas = []) {
  const vistos = new Map();
  for (const c of cuentas) if (c.proveedor && !vistos.has(c.proveedor.id)) vistos.set(c.proveedor.id, c.proveedor);
  return [...vistos.values()];
}

/**
 * QUÉ PROVEEDOR ES, entre los que tienen cuentas en la ubicación (o, con
 * `alcance` y `falta`, entre los que otra herramienta ofrece: la lista de
 * precios usa la misma regla sobre los proveedores de "Importar lista").
 *
 * @returns {{ proveedor } | { pendiente: string, candidatos: object[] }}
 */
export function proveedorDelPago(
  { proveedor, proveedorId = null },
  proveedores = [],
  { local = "esta ubicación", alcance = `con cuentas en ${local}`, falta = "Falta el proveedor. Preguntale al usuario a quién le pagó." } = {}
) {
  const candidatos = (ps) => ps.map((p) => ({ proveedorId: p.id, nombre: p.nombre }));
  if (proveedorId) {
    const elegido = proveedores.find((p) => p.id === proveedorId);
    return elegido ? { proveedor: elegido } : { pendiente: `El proveedor ${proveedorId} no está entre los proveedores ${alcance}.`, candidatos: candidatos(proveedores) };
  }
  if (!String(proveedor ?? "").trim()) return { pendiente: falta, candidatos: [] };
  const c = coincidenciaPorNombre(proveedor, proveedores);
  if (c.elegida) return { proveedor: c.elegida };
  if (c.parecidas.length > 1) {
    return {
      pendiente: `«${proveedor}» coincide con ${c.parecidas.length} proveedores. Preguntale al usuario cuál es y llamá de nuevo con su proveedorId.`,
      candidatos: candidatos(c.parecidas),
    };
  }
  return { pendiente: `No hay un proveedor «${proveedor}» ${alcance}.`, candidatos: [] };
}

/** Una cuenta con saldo, para mostrarla y para elegirla. */
export const cuentaParaElChat = (c) => ({
  cuentaId: c.id,
  compra: c.pedidoProveedorId,
  factura: c.factura,
  vencimiento: c.vencimientoProveedor,
  total: c.total,
  saldo: c.saldo,
});

/** Las cuentas con saldo en el orden de la solapa Pendientes de la pantalla. */
export function cuentasEnOrdenDeLaPantalla(cuentas = [], hoy) {
  const conSaldo = cuentas.filter((c) => aCentavos(c.saldo) > 0);
  const cal = calendarioDeCuentas({ cuentas: conSaldo, filtro: FILTRO_CUENTAS.PENDIENTES, rango: { desde: "0000-01-01", hasta: "9999-12-31" }, hoy });
  return [...(cal.vencidas?.cuentas ?? []), ...cal.dias.flatMap((d) => d.cuentas), ...(cal.sinFecha?.cuentas ?? [])];
}

const digitos = (s) => String(s ?? "").replace(/\D/g, "").replace(/^0+/, "");

/** ¿Este número dicho es el de la factura de la cuenta? Con o sin punto de venta y ceros. */
export function esLaFactura(dicho, factura) {
  const d = digitos(dicho);
  if (!d || !factura) return false;
  const partes = (s) => String(s).split(/[-\s/]+/).map(digitos).filter(Boolean);
  const [pvDicho, nroDicho] = partes(dicho);
  const pf = partes(factura);
  // "3-1234" contra "0003-00001234": punto de venta y número, cada uno sin ceros.
  if (nroDicho && pf.length >= 2) return pf[pf.length - 2] === pvDicho && pf[pf.length - 1] === nroDicho;
  return digitos(factura) === d || pf[pf.length - 1] === d;
}

/**
 * LAS CUENTAS QUE DIJO EL USUARIO: por número de factura (`comprobantes`) o por
 * id (`cuentaIds`, para resolver un pendiente). Una que no se encuentra, o que
 * da varias, vuelve pendiente con las cuentas del proveedor.
 *
 * @returns {{ cuentas: object[] } | { pendiente: string, candidatos: object[] }}
 */
export function cuentasDichas({ comprobantes = [], cuentaIds = [] }, cuentasDelProveedor = []) {
  const candidatos = cuentasDelProveedor.filter((c) => aCentavos(c.saldo) > 0).map(cuentaParaElChat);
  const elegidas = [];
  for (const id of cuentaIds) {
    const c = cuentasDelProveedor.find((x) => x.id === id);
    if (!c) return { pendiente: `La cuenta ${id} no es de este proveedor en esta ubicación.`, candidatos };
    elegidas.push(c);
  }
  for (const dicho of comprobantes) {
    const iguales = cuentasDelProveedor.filter((c) => esLaFactura(dicho, c.factura));
    if (iguales.length !== 1) {
      return {
        pendiente: iguales.length
          ? `«${dicho}» coincide con ${iguales.length} cuentas de este proveedor. Preguntale al usuario cuál y llamá de nuevo con su id en cuentaIds.`
          : `No hay una cuenta de este proveedor con la factura «${dicho}».`,
        candidatos,
      };
    }
    elegidas.push(iguales[0]);
  }
  const sinRepetir = [...new Map(elegidas.map((c) => [c.id, c])).values()];
  const pagada = sinRepetir.find((c) => aCentavos(c.saldo) <= 0);
  if (pagada) return { pendiente: `La cuenta de la factura ${pagada.factura ?? `#${pagada.id}`} ya está pagada.`, candidatos };
  return { cuentas: sinRepetir };
}

/**
 * EL REPARTO: cada cuenta hasta su saldo, en orden, hasta cubrir el importe. La
 * última puede quedar parcial. Si el importe pasa lo que se debe en esas
 * cuentas, no reparte: la pantalla no deja pagar de más ni deja saldo a favor.
 *
 * @returns {{ imputaciones: Array<{ cuenta, centavos }> } | { excede: true, debe: number }}
 */
export function imputar(importe, cuentas = []) {
  let resta = aCentavos(importe);
  const debe = cuentas.reduce((acc, c) => acc + aCentavos(c.saldo), 0);
  if (resta > debe) return { excede: true, debe: desdeCentavos(debe) };
  const imputaciones = [];
  for (const c of cuentas) {
    if (resta <= 0) break;
    const centavos = Math.min(resta, aCentavos(c.saldo));
    if (centavos <= 0) continue;
    imputaciones.push({ cuenta: c, centavos });
    resta -= centavos;
  }
  return { imputaciones };
}

/** El rechazo de pagar de más, con las palabras de la pantalla y cuánto se debe. */
export const motivoDePagarDeMas = ({ importe, debe, proveedor }) =>
  `${ERROR_MONTO_MAYOR_AL_SALDO} El importe (${importe}) supera lo que se le debe a ${proveedor} en esas cuentas (${debe}): la pantalla no deja pagar de más ni dejar saldo a favor. No se registra.`;

/** Lo que falta de un pago para poder registrarlo, en criollo; null si no falta nada. */
export function queFaltaDelPago(p) {
  const faltan = [];
  if (!(Number(p.importe) > 0)) faltan.push("el importe (mayor a cero)");
  if (!p.formaPago) faltan.push("la forma de pago ('efectivo', 'transferencia', 'mercado_pago' u 'otro')");
  return faltan.length ? `Falta ${faltan.join(" y ")}.` : null;
}

/**
 * EL DÍA DEL PAGO, con la regla de la pantalla: un efectivo sale ahora de la
 * caja y no lleva fecha; los demás, hoy o un día pasado, nunca futuro.
 *
 * @returns {{ fecha: string|null } | { pendiente: string }}
 */
export function fechaDelPago(p, hoy) {
  if (medioTocaLaCaja(medioDelPago(p.formaPago))) {
    if (p.fecha && p.fecha !== hoy) return { pendiente: "Un pago en efectivo sale ahora de la caja: no se le pone otra fecha que hoy." };
    return { fecha: null };
  }
  const d = leerDiaDePago(p.fecha, hoy);
  if (d.error) return { pendiente: d.error === ERROR_FECHA_FUTURA ? `${d.error} No se registra.` : d.error };
  return { fecha: d.valor };
}

/** Un cuerpo por cuenta, con la función del modal; la nota es el detalle. */
export function cuerpoDeLaImputacion(p, { centavos, turno = null, fecha }) {
  return cuerpoDelPagoProveedor({ monto: desdeCentavos(centavos), medio: medioDelPago(p.formaPago), turnoId: turno?.id ?? null, fecha, nota: String(p.detalle ?? "").trim() }, null);
}

/** Dónde impacta, dicho como el historial de pagos de la cuenta. */
export function dondeImpactaElPago(p, turno) {
  const medio = medioDelPago(p.formaPago);
  if (medioTocaLaCaja(medio)) return `Sale del efectivo de la Caja #${turno.id}${turno.quien ? ` (${turno.quien})` : ""}.`;
  return `Se paga por ${ROTULO_MEDIO_PAGO[medio].toLowerCase()}: no toca ninguna caja.`;
}
