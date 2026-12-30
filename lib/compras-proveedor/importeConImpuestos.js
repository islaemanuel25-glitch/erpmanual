// lib/compras-proveedor/importeConImpuestos.js
//
// EL IMPORTE DEL PAPEL Y EL TOTAL DEL RENGLÓN NO SON EL MISMO NÚMERO.
//
// En el #473 la hoja de Corregir decía "Importe $37.563,68" y la tarjeta del
// mismo renglón, "$46.578,96": uno es la columna del papel, sin impuestos, y el
// otro lo que el renglón cuesta. Cuando difieren, cada uno dice cuál es.
//
// Módulo puro. No calcula nada: los dos números vienen guardados.

import { formatearMoneda } from "@/lib/moneda";

export const ROTULO_IMPORTE_SIN_IMPUESTOS = "Importe sin impuestos";

/** "Con impuestos: $46.578,96", o null si el importe del papel ya es el total. */
export function textoConImpuestos(importe, conImpuestos) {
  if (importe == null || importe === "" || conImpuestos == null) return null;
  const a = Number(importe);
  const b = Number(conImpuestos);
  if (!Number.isFinite(a) || !Number.isFinite(b) || Math.round(a * 100) === Math.round(b * 100)) return null;
  return `Con impuestos: ${formatearMoneda(b)}`;
}
