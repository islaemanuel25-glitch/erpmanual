// lib/compras-proveedor/recepcion/renglonDividido.js
//
// UN RENGLÓN DIVIDIDO NO CUENTA: CUENTAN SUS PARTES.
//
// Dividir un renglón (`dividirRenglon.js`) deja el original en la base, con
// `divididoEn` puesto, para que el comprobante siga diciendo lo que dice el
// papel. Pero para todo lo operativo —la conciliación, el veredicto de si el
// papel cierra, la siembra del pedido, la confirmación— el original ya no
// existe: si se lo contara junto con sus partes, el importe entraría dos veces
// y el papel pasaría a "no cierra".
//
// Por eso cada consulta operativa de renglones lleva este filtro, y no uno
// escrito a mano en cada lugar: es el mismo criterio, y tiene que poder
// encontrarse con un solo `git grep`. Las que NO lo llevan, a propósito, son las
// que miran el papel tal cual (la lectura corrida, el código compartido): ahí el
// original es el renglón del papel y las partes no estaban impresas.
//
// Módulo puro: sin Prisma.

/** El `where` de los renglones que cuentan: todos menos los originales divididos. */
export const RENGLON_VIGENTE = Object.freeze({ divididoEn: null });

/** ¿Es el original de una división? */
function esRenglonDividido(linea) {
  return linea?.divididoEn != null;
}

/** ¿Es una parte de una división? */
export function esParteDeUnaDivision(linea) {
  return linea?.divididaDeId != null;
}

/** ¿Este papel tiene alguna división? Mira original y partes. */
export function papelConDivision(lineas = []) {
  return (Array.isArray(lineas) ? lineas : []).some((l) => esRenglonDividido(l) || esParteDeUnaDivision(l));
}

/** Lo que se le contesta a quien quiere tocar un papel dividido por un camino que la rompería. */
export const TEXTO_PAPEL_DIVIDIDO =
  "Este papel tiene un renglón dividido en partes. Para volver a leerlo, corregirlo o unirlo, primero deshacé la división.";

/** Lo que se le contesta a quien quiere vincular una parte o el original suelto. */
export const TEXTO_PARTE_DE_DIVISION =
  "Es una parte de un renglón dividido: su producto lo decide la división. Para cambiarlo, volvé a dividir el renglón o deshacé la división.";
