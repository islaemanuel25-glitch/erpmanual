// CÓMO SE DICE Y CUÁNTO VALE CADA RENGLÓN DE UN PEDIDO QUE NO SE RECIBIÓ.
//
// Lo usan el celular y la computadora en la pantalla del pedido confirmado y
// del anulado. Qué es el producto lo dice su ficha (`naturalezaLinea`) y no el
// enum de la línea: un producto sin pack puede decir BULTO y son unidades.
//
// Módulo puro.

import { naturalezaLinea, subtotalLinea } from "@/lib/compras-proveedor/calculoPedido";
import { conNombre, numeroEscrito } from "@/lib/compras-proveedor/cantidadesEnTexto";

/**
 * LA CUENTA DE UN RENGLÓN, con la misma regla en todos lados (`subtotalLinea`).
 *
 * Sin costo cargado no vale cero: no se sabe cuánto vale, y va en null. Lo mismo
 * una pieza que se paga por kilo y no tiene su peso cargado.
 *
 * @param det  una línea de `/api/compras-proveedor/obtener`
 * @returns `{ cantidad, costo, subtotal, kg }`; `kg` solo en lo que va por pieza
 *          y se paga por kilo
 */
export function cuentaDelRenglon(det) {
  const cantidad = Number(det?.cantidad) || 0;
  const costo = Number(det?.precioCosto) || 0;
  const { subtotal, kg } = subtotalLinea({
    base: det?.producto?.base ?? null,
    cantidad,
    costo,
    // La cantidad que puso una factura por kilo ya son kilos.
    ...(det?.cantidadEnKilos ? { kg: cantidad } : {}),
  });
  return { cantidad, costo: costo > 0 ? costo : null, subtotal: costo > 0 ? subtotal : null, kg };
}

const UNIDADES = ["unidad", "unidades"];

/** `{ pediste, por }`: "20 bultos de 20" y "el bulto". */
function enPalabras(det, { cantidad, kg }) {
  const base = det?.producto?.base ?? null;
  const naturaleza = naturalezaLinea(base);
  if (det?.cantidadEnKilos || naturaleza === "KG") return { pediste: `${numeroEscrito(cantidad)} kg`, por: "el kilo" };
  if (naturaleza === "FIAMBRE") {
    const piezas = conNombre(cantidad, ["pieza", "piezas"]);
    return { pediste: kg == null ? piezas : `${piezas} (${numeroEscrito(kg)} kg)`, por: "el kilo" };
  }
  if (naturaleza === "PACK" && det?.unidad !== "UNIDAD") {
    const de = ` de ${numeroEscrito(base.factor_pack)}`;
    return { pediste: conNombre(cantidad, [`bulto${de}`, `bultos${de}`]), por: "el bulto" };
  }
  return { pediste: conNombre(cantidad, UNIDADES), por: "la unidad" };
}

/** Un renglón, ya dicho: `{ id, producto, pediste, por, costo, total }`. */
export function renglonDelPedido(det) {
  const cuenta = cuentaDelRenglon(det);
  return {
    id: det?.id ?? null,
    producto: det?.producto?.base?.nombre || "Sin nombre",
    ...enPalabras(det, cuenta),
    costo: cuenta.costo,
    total: cuenta.subtotal,
  };
}

/** La suma de los renglones que se ven, o null si ninguno tiene importe. */
export function totalDeLosRenglones(renglones = []) {
  const conTotal = renglones.filter((r) => r.total != null);
  return conTotal.length ? conTotal.reduce((acc, r) => acc + r.total, 0) : null;
}
