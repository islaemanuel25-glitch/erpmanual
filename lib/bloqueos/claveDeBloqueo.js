// lib/bloqueos/claveDeBloqueo.js
//
// LA ÚNICA FÁBRICA DE CLAVES DE BLOQUEO CONSULTIVO (`pg_advisory_xact_lock`).
//
// Un bloqueo consultivo de PostgreSQL es un número: dos transacciones que piden
// el MISMO número se esperan, sin importar qué quería decir cada una. Antes cada
// ruta armaba el suyo, y varias usaban el id pelado: el candado de ventas de un
// local era `localId` y el de anular o corregir una venta era `ventaId`. Anular
// la venta #7 frenaba todas las ventas del local 7 mientras duraba (AUD-59).
//
// Acá cada TIPO de bloqueo tiene su espacio, y el espacio va en los bits altos
// de la clave: dos tipos distintos no pueden dar el mismo número, cualquiera sea
// el id. Siempre la forma de un solo `bigint`; la de dos `int4` no se usa más.
//
//   clave = espacio × 2^48 + lo que identifica al bloqueado (48 bits)
//
// Lo que identifica son enteros (uno ocupa 48 bits; dos, 24 cada uno; tres, 16
// cada uno) o un texto, que se resume en 48 bits. Un entero que no entra NO se
// recorta —recortarlo haría chocar a dos—: es un error.
//
// Un texto resumido puede coincidir con otro texto del MISMO espacio. Eso solo
// hace esperar a dos que no hacía falta; nunca cruza a otro tipo de bloqueo.
//
// LOS NÚMEROS DE ESPACIO NO SE CAMBIAN NI SE REUSAN: un número nuevo para un
// tipo nuevo. El candado `lib/bloqueos/bloqueosPorClave.test.mjs` frena
// cualquier `pg_advisory` escrito fuera de este archivo.

import { createHash } from "node:crypto";

/** Los tipos de bloqueo. El número es para siempre. */
export const ESPACIO_DE_BLOQUEO = Object.freeze({
  /** Las ventas de un local: el número de venta, el registro de cobros offline y las ofertas. */
  VENTAS_DEL_LOCAL: 1,
  /** Una venta: la anulación y la corrección completa. */
  VENTA: 2,
  /** El pedido del local al depósito, por el par depósito→local. */
  PAR_DEL_PEDIDO: 3,
  /** El borrador de transferencia de una persona, por origen, destino y usuario. */
  BORRADOR_DE_TRANSFERENCIA: 4,
  /** Los códigos de barras de un grupo. */
  CODIGOS_DEL_GRUPO: 5,
  /** La cuota diaria de consultas a la IA, una sola para todo el sistema. */
  CUOTA_DE_IA: 6,
});

const BITS = 48n;
const ESPACIOS = new Set(Object.values(ESPACIO_DE_BLOQUEO));

function resumir(texto) {
  return BigInt(`0x${createHash("sha256").update(texto).digest("hex").slice(0, 12)}`);
}

/**
 * La clave de un bloqueo.
 * @param {number} espacio uno de `ESPACIO_DE_BLOQUEO`.
 * @param {...(number|string)} partes los ids enteros, o un solo texto.
 * @returns {bigint}
 */
export function claveDeBloqueo(espacio, ...partes) {
  if (!ESPACIOS.has(espacio)) throw new Error(`Espacio de bloqueo desconocido: ${espacio}`);
  let resto = 0n;
  if (partes.length === 1 && typeof partes[0] === "string") {
    resto = resumir(partes[0]);
  } else if (partes.length > 0) {
    if (partes.length > 3) throw new Error(`Un bloqueo se identifica con hasta tres enteros, no ${partes.length}`);
    const ancho = BITS / BigInt(partes.length);
    for (const p of partes) {
      const n = Number(p);
      if (!Number.isSafeInteger(n) || n < 0 || BigInt(n) >= 1n << ancho) {
        throw new Error(`El id ${p} no entra en la clave de bloqueo (espacio ${espacio}, ${ancho} bits)`);
      }
      resto = (resto << ancho) | BigInt(n);
    }
  }
  return (BigInt(espacio) << BITS) | resto;
}

/**
 * Toma el bloqueo dentro de la transacción `tx`. Es de transacción: se suelta
 * solo al confirmar o revertir. Afuera de una transacción no protege nada.
 */
export async function tomarBloqueo(tx, espacio, ...partes) {
  const clave = claveDeBloqueo(espacio, ...partes);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${clave}::bigint)`;
}

/**
 * Cómo aparece la clave en `pg_locks`: la forma de un `bigint` muestra la mitad
 * alta en `classid`, la baja en `objid` y `objsubid = 1`. Para las pruebas que
 * cuentan quién espera.
 */
export function claveEnPgLocks(clave) {
  const c = BigInt(clave);
  return { classid: Number(c >> 32n), objid: Number(c & 0xffffffffn) };
}
