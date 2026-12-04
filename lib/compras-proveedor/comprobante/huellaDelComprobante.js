// lib/compras-proveedor/comprobante/huellaDelComprobante.js
//
// LA HUELLA DE UN PAPEL SIN NÚMERO.
//
// Un presupuesto, un remito interno o una compra informal no traen número de
// comprobante, y el número NO se inventa: ni en la base, ni en la respuesta,
// ni en la pantalla. Sin número, lo que evita preparar dos veces el mismo papel
// es esta huella: un resumen de lo que el papel dice —proveedor, local, tipo,
// fecha, total y renglones— que no cambia si la IA del cliente lo manda otra
// vez con los renglones en otro orden, o con otros espacios o mayúsculas.
//
// Lo usa `comprobantes/desde-datos` (la herramienta `preparar_recepcion_factura`
// del MCP), y solo cuando el papel no trae número: con número, la identidad es
// la de siempre (`comprobanteConLaMismaIdentidad`).

import { createHash } from "node:crypto";

/** Texto comparable: sin espacios de más y en minúsculas. */
const texto = (v) =>
  String(v ?? "")
    .normalize("NFKC")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();

/** Un número en una escala entera fija (centavos, milésimas), o vacío. */
const escala = (v, factor) => {
  if (v === null || v === undefined || v === "") return "";
  const n = Number(v);
  return Number.isFinite(n) ? String(Math.round(n * factor)) : "";
};

/**
 * UN RENGLÓN, NORMALIZADO: el código del proveedor o, si no hay, el de barras
 * o, si no hay, la descripción; la cantidad, el precio unitario y el subtotal.
 */
export function renglonDeLaHuella(r = {}) {
  const codigo = texto(r.codigoProveedor) || texto(r.codigoBarra);
  return [
    codigo ? `c:${codigo}` : `d:${texto(r.descripcion)}`,
    escala(r.cantidad, 1000),
    escala(r.precioUnitario, 100),
    escala(r.subtotal, 100),
  ].join("|");
}

/**
 * @param {object} p
 * @param {number} p.proveedorId
 * @param {number} p.localId   la ubicación donde se prepara la recepción
 * @param {object} p.datos     lo que manda la herramienta: tipo, fecha, total, renglones
 * @returns {string} sha256 en hexadecimal
 */
export function huellaDelComprobante({ proveedorId, localId, datos = {} } = {}) {
  const renglones = (Array.isArray(datos.renglones) ? datos.renglones : []).map(renglonDeLaHuella).sort();
  const partes = [
    `proveedor:${Number(proveedorId) || ""}`,
    `local:${Number(localId) || ""}`,
    `tipo:${texto(datos.tipo).toUpperCase()}`,
    `fecha:${texto(datos.fecha).slice(0, 10)}`,
    `total:${escala(datos.total, 100)}`,
    ...renglones.map((r) => `renglon:${r}`),
  ];
  return createHash("sha256").update(partes.join("\n")).digest("hex");
}
