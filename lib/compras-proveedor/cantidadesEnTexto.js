// CÓMO SE ESCRIBE UNA CANTIDAD EN LA RECEPCIÓN (2026-12-31).
//
// "0.25 PACK x24" no dice nada a quien cuenta: son 6 unidades. Lo que no
// completa un bulto se dice en unidades, y lo que lo completa y sobra, con las
// dos partes: "1 PACK x24 y 6 u". Los decimales que quedan —kilos, medias
// unidades— van con coma.
//
// Módulo puro.

import { bultosYSueltas } from "@/lib/unidades/reglaDeUnidades";

/** 6, 2,5: hasta tres decimales, sin ceros de relleno. "—" si no es un número. */
export function numeroEscrito(n) {
  const v = n === null || n === undefined || n === "" ? NaN : Number(n);
  return Number.isFinite(v) ? String(Number(v.toFixed(3))).replace(".", ",") : "—";
}

/** "1 bulto", "20 bultos": el número con su nombre, `[uno, varios]`. */
export const conNombre = (n, [uno, varios]) => `${numeroEscrito(n)} ${n === 1 ? uno : varios}`;

/**
 * UNAS UNIDADES, EN BULTOS Y LO QUE SOBRA.
 *
 * @param unidades  las unidades, no los bultos
 * @param factor    cuántas trae el bulto; 1 o nada es que no hay bulto
 * @param bulto     cómo se escriben los bultos completos. Sin esto va el número
 *                  solo: "3", "6 u", "1 y 6 u"
 * @param unidad    el nombre de la unidad: `[una, varias]`
 */
export function enBultosYUnidades({ unidades, factor, bulto = null, unidad = ["u", "u"] }) {
  // 7 ÷ 12 × 12 no da 7 exacto, y partido daría 6,999.
  const u = Math.round(Number(unidades) * 1000) / 1000;
  const { completos, sueltas } = bultosYSueltas({ unidades: u, factor });
  const enteros = bulto ? bulto(completos) : numeroEscrito(completos);
  if (sueltas === 0) return enteros;
  const resto = conNombre(sueltas, unidad);
  return completos === 0 ? resto : `${enteros} y ${resto}`;
}

/** "3 PACK x24", "1 PACK x24 y 6 u", "6 u". Sin bulto, "18 u". */
export const enPacks = (unidades, factor) =>
  enBultosYUnidades({
    unidades,
    factor,
    bulto: (n) => (Number(factor) > 1 ? `${numeroEscrito(n)} PACK x${numeroEscrito(factor)}` : `${numeroEscrito(n)} u`),
  });

/** "3 bultos", "1 bulto y 6 unidades", "6 unidades". */
export const enBultos = (unidades, factor, deCuantas = "") =>
  enBultosYUnidades({
    unidades,
    factor,
    bulto: (n) => conNombre(n, Number(factor) > 1 ? [`bulto${deCuantas}`, `bultos${deCuantas}`] : ["unidad", "unidades"]),
    unidad: ["unidad", "unidades"],
  });
