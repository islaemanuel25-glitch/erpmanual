// lib/anomalias/formato.js
//
// Cómo se escriben los números en las explicaciones de las anomalías, y qué
// herramienta del MCP deshace cada origen del libro de stock. Solo texto.

import { ORIGEN_STOCK } from "@/lib/stock/libro/origenesDeStock";

const AR = (n, dec) => Number(n).toLocaleString("es-AR", { minimumFractionDigits: dec, maximumFractionDigits: dec });

/** "$63.380.646,40". */
export const pesos = (n) => (n === null || n === undefined ? "sin dato" : `${n < 0 ? "−" : ""}$${AR(Math.abs(n), 2)}`);

/** Una cantidad con hasta tres decimales, como la escribe la pantalla del stock. */
export const cantidad = (n) => (n === null || n === undefined ? "sin dato" : `${n < 0 ? "−" : ""}${Number(Math.abs(n)).toLocaleString("es-AR", { maximumFractionDigits: 3 })}`);

/** Cuántas veces, con dos decimales como mucho. */
export const veces = (r) => AR(Math.round(r * 100) / 100, Number.isInteger(Math.round(r * 100) / 100) ? 0 : 2);

/** La unidad física del motor, para leer. */
export const UNIDAD_FISICA = Object.freeze({ UNIDAD: "unidades", KG: "kg", PIEZA: "piezas" });
export const unidadDe = (u) => UNIDAD_FISICA[u] ?? "unidades";

/**
 * La herramienta del MCP que deshace un movimiento del libro según su origen, y
 * cómo se dice. Solo texto: la anomalía no corrige nada.
 */
export function correccionDelMovimiento(origen, ref) {
  const r = ref ? ` ${ref}` : "";
  switch (origen) {
    case ORIGEN_STOCK.COMPRA_PROVEEDOR:
      return { herramienta: "anular_recepcion", texto: `Si la recepción del pedido${r} ingresó de más (por ejemplo, gramos cargados como kilos), previsualizar_anular_recepcion y anular_recepcion, y volver a recibirla bien. Si lo que entró es real, no hay nada que corregir.` };
    case ORIGEN_STOCK.VENTA:
    case ORIGEN_STOCK.CORRECCION_VENTA:
      return { herramienta: "anular_venta", texto: `Si la venta${r} está mal cargada, previsualizar_anular_venta y anular_venta, y volver a hacerla.` };
    case ORIGEN_STOCK.TRANSFERENCIA_ENVIO:
    case ORIGEN_STOCK.TRANSFERENCIA_RECEPCION:
      return { herramienta: "cancelar_transferencia", texto: `Si la transferencia${r} salió mal, previsualizar_cancelar_transferencia y cancelar_transferencia (mientras no esté recibida); si ya se recibió, contar_stock en las dos puntas.` };
    case ORIGEN_STOCK.AJUSTE_POR_CONTROL:
      // Un conteo físico es la verdad del estante: no se sugiere deshacerlo.
      // La única excepción (el saldo con forma de carga sin coma) la decide el
      // detector de diferencias de inventario, que la pide aparte.
      return { herramienta: null, texto: `El conteo del control${r} es lo que había en el estante: la diferencia es real (faltante o sobrante) y no hay nada que corregir en el sistema.` };
    default:
      return { herramienta: "contar_stock", texto: "Contar el producto y dejarlo en lo que hay de verdad con previsualizar_contar_stock y contar_stock." };
  }
}
