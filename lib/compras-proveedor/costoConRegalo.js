// EL COSTO SE DIVIDE CON LO QUE VINO GRATIS (regla de Emanuel, 2026-12-31).
//
// 5 bultos pagos a $59.718,55 y 1 de regalo del mismo producto: se pagaron
// $298.592,75 y entraron 6 bultos, así que el bulto cuesta $49.765,46.
//
// Arriba va lo que cobra el papel por el producto en la entrega —pago y regalo,
// con impuestos y cargos— y abajo todas las unidades, pagas y de regalo. Con
// los kilos en lo que se mide por kilo.
//
// ── EN SU PROPIO CAMPO ─────────────────────────────────────────────────────
//
// `costoFactura` sigue siendo el precio del papel del renglón pago: con él se
// decide en qué viene y se controla que la cuenta dé el importe impreso. El
// dividido viaja en `costoConRegalo`, y es el que se compara con el ERP, se
// propone y se escribe. Quien necesite ese número lo pide a
// `costoQueProponeElPapel`: es la única forma de no leer el del papel sin
// querer.
//
// ── QUÉ REGALO DIVIDE ──────────────────────────────────────────────────────
//
// Solo el que entró. Lo que falta se descuenta primero del regalo, para no
// bajar un costo por algo que no vino: lo contado menos las pagas, nunca menos
// de cero ni más que el regalo del papel. Sin contar, todo.
//
// Módulo puro: sin React, sin Prisma y sin red.

import { aCentavos } from "@/lib/compras-proveedor/comprobante/impuestos";

const num = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const redondeo = (n) => Math.round(n * 1000) / 1000;

/**
 * Lo que una persona contó de una línea del pedido, en unidades o en kilos.
 *
 * @param det  la línea, con lo contado: `cantidadRecibida`, `unidadesSueltas`,
 *             `unidadesFisicas`, `kgRecibidos`, y en qué se cuenta: `unidad`,
 *             `factorPack`
 */
export function contadoEnUnidades(det, { kilos = false } = {}) {
  const recibida = num(det?.cantidadRecibida);
  if (kilos) return num(det?.kgRecibidos) ?? (det?.recibeEnKilos === true ? recibida : null);
  const fisicas = num(det?.unidadesFisicas);
  if (fisicas !== null || recibida === null) return fisicas;
  return recibida * (det?.unidad === "BULTO" ? num(det?.factorPack) ?? 1 : 1) + (num(det?.unidadesSueltas) ?? 0);
}

/**
 * ¿SE CONTÓ EN CERO? (2027-01-01). Cero bultos o piezas; o, si nadie las contó,
 * cero kilos: con otras piezas contadas, unos kilos en cero son que nadie pesó.
 * Sin ninguno de los dos no se sabe, que es otra cosa.
 *
 * @param det  lo contado de la línea, con los nombres de `contadoEnUnidades`
 */
export const contadaEnCero = (det) =>
  num(det?.cantidadRecibida ?? det?.kgRecibidos) === 0 && !(num(det?.unidadesSueltas) > 0);

/**
 * ¿SE RECIBIÓ EN CERO? (2027-01-01). Hacen falta los dos hechos que deja el cierre:
 * que no sumó nada al stock (`stockIngresado`) y que alguien la contó en cero. Con
 * uno solo no se sabe: una compra de antes no guardó lo que entró, y una línea que
 * nadie contó también suma 0. Las unidades, las sueltas y los kilos de un conteo
 * anterior no se miran: el cierre en cero no los borra.
 */
export const seRecibioEnCero = (det) =>
  num(det?.stockIngresado) === 0 && contadaEnCero({ cantidadRecibida: det.cantidadRecibida, kgRecibidos: det.kgRecibidos });

/**
 * LA CUENTA, que es una sola: `costoConRegalo` de una fila.
 *
 * @param plata             lo que cobra el papel por el producto, en pesos: los
 *                          pagos y los regalos, con sus cargos
 * @param pagas             unidades (o kilos) pagas
 * @param regalo            las de regalo de los renglones que vinieron
 * @param regaloDelPapel    las de regalo del papel, también las de "No vino"
 * @param costoDelPago      el costo del papel sin dividir; null si los pagos son
 *                          varios por kilo y no hay uno solo
 * @param unidadesPorCosto  cuántas unidades cuesta el número que se escribe: 6
 *                          si es el del bulto de 6, 1 si es el de la unidad o el
 *                          del kilo
 * @param porCantidad       de a cuántas las cuenta el papel
 * @param entraron          lo contado, en unidades (o kilos); null es sin contar
 * @returns lo mismo, con `deRegalo` —las que dividen—, `costo`, redondeado una
 *          vez al centavo, y `porUnidad`
 */
export function dividirElCosto({ entraron = null, ...cuenta }) {
  const { plata, pagas, regalo, costoDelPago, unidadesPorCosto } = cuenta;
  const contado = num(entraron);
  const deRegalo = contado === null ? regalo : redondeo(Math.min(Math.max(contado - pagas, 0), regalo));
  // Sin regalo que divida, el costo es el del papel tal cual.
  const costo =
    deRegalo > 0 || costoDelPago === null
      ? Math.round((aCentavos(plata) * unidadesPorCosto) / (pagas + deRegalo)) / 100
      : costoDelPago;
  return { ...cuenta, deRegalo, costo, porUnidad: costo / unidadesPorCosto };
}

/**
 * LA FILA, CON EL COSTO QUE LE TOCA A LO QUE SE ESTÁ CONTANDO AHORA. Es la misma
 * cuenta con otro número contado: la usan Corregir, mientras se escribe, y el
 * chat. Sin regalo al lado, la fila vuelve igual.
 */
export function filaConLoContado(fila, entraron) {
  if (!fila?.costoConRegalo) return fila;
  return { ...fila, costoConRegalo: dividirElCosto({ ...fila.costoConRegalo, entraron }) };
}

/**
 * EL COSTO QUE EL PAPEL PROPONE PARA ESTA FILA: el dividido con el regalo si lo
 * hay, y si no el del papel. Contra éste se compara el ERP, y éste se escribe.
 */
export function costoQueProponeElPapel(fila) {
  return num(fila?.costoConRegalo?.costo) ?? num(fila?.costoFactura);
}

/** Lo mismo sobre el `precio` de un renglón analizado (`analizarLineas`). */
export function costoQueProponeElPrecio(precio) {
  return num(precio?.costoConRegalo?.costo) ?? num(precio?.precioAEscribir);
}
