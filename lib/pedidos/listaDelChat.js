// lib/pedidos/listaDelChat.js
//
// LA LISTA DEL CHAT PARA EL PEDIDO AL DEPÓSITO: LO QUE NO ES DE NINGUNA RUTA.
//
// La herramienta MCP `armar_pedido_deposito` (lib/mcp/herramientasEscritura.js)
// busca cada renglón con el catálogo de Pedidos y lo carga con
// `app/api/pedidos/cargar-lista/route.js`. Acá van las piezas puras que usan
// las dos: la huella de un renglón, la ventana de reintento, cómo cuenta el
// − / + de la pantalla y cómo se dice esa cantidad.
//
// Puro: no toca la base.

import { createHash } from "node:crypto";
import { DECIMALES_DE_LO_PEDIDO, salePorBulto } from "@/lib/pedidos/lineasDelPedido";
import { rotuloDeLoPedido, sePideEnKilos } from "@/lib/pedidos/preparacionDelPedido";

/**
 * Cuántos minutos un renglón ya cargado no vuelve a sumar si llega otra vez
 * igual. Es "un lapso corto": el de un reintento del chat, no el de volver a
 * pedir lo mismo más tarde.
 */
export const VENTANA_DE_REINTENTO_MIN = 10;

/** El texto de un renglón, sin mayúsculas ni espacios de más: "5 9 de Oro" y "5  9 de oro" son el mismo. */
const textoNormal = (t) => String(t ?? "").trim().replace(/\s+/g, " ").toLowerCase();

/**
 * La huella de cada renglón, como lo dijo el usuario: texto y cantidad, y
 * cuántas veces ya apareció ese mismo renglón antes en la lista (el mismo
 * renglón dos veces en una lista son dos renglones, y en el reintento siguen
 * siendo dos). El producto elegido NO entra: el renglón que la primera vez
 * volvió pendiente y la segunda llega con su `productoId` es el mismo renglón.
 *
 * @param {number} localId
 * @param {{ texto: string, cantidad: number }[]} renglones
 * @returns {string[]} una por renglón, en el mismo orden.
 */
export function huellasDeLaLista(localId, renglones = []) {
  const vistas = new Map();
  return renglones.map((r) => {
    const base = `${Number(localId)}|${textoNormal(r?.texto)}|${Number(r?.cantidad)}`;
    const n = vistas.get(base) ?? 0;
    vistas.set(base, n + 1);
    return createHash("sha256").update(`${base}|${n}`).digest("hex");
  });
}

/**
 * En qué cuenta el − / + de la pantalla de Pedidos para este producto: bultos
 * si sale por bulto, unidades si no. Es `salePorBulto`, el criterio de la
 * tarjeta (`components/pedidos/TarjetaPedido.jsx`).
 *
 * @param {{ modoEnvio: string, factorPack: number }} producto como lo manda el catálogo.
 * @returns {"BULTO"|"UNIDAD"}
 */
export const unidadDeLaPantalla = (producto) => (salePorBulto(producto) ? "BULTO" : "UNIDAD");

/**
 * La cantidad dicha como la lee el depósito en el pedido: "2 PACK x10",
 * "5 UNIDAD", "3 CAJÓN x20", "5,000 KG". Es `rotuloDeLoPedido`, el mismo texto de
 * la pantalla de preparar y del PDF del pedido.
 */
export function comoSeTomo(producto, cantidad) {
  return rotuloDeLoPedido({
    sugerido: cantidad,
    unidadSugerida: unidadDeLaPantalla(producto),
    unidadMedida: producto?.unidadMedida,
    factorPack: producto?.factorPack,
    // Un producto por peso, en lo que lo lee el depósito: kilos, unidades o piezas.
    esFiambre: producto?.esFiambre,
    modoVentaDeposito: producto?.modoVentaDeposito,
    pesoReferenciaKg: producto?.pesoReferenciaKg,
    seCargaEnKilos: producto?.seCargaEnKilos,
  });
}

/**
 * Si la pantalla puede cargar esa cantidad de ese producto: enteros, y en lo que
 * se pide en kilos hasta dos decimales. Lo que la pantalla no carga, tampoco lo
 * carga el chat ni lo guarda el servidor.
 */
export function cantidadQueLaPantallaCarga(cantidad, producto) {
  const n = Number(cantidad);
  if (!Number.isFinite(n) || n <= 0) return false;
  return sePideEnKilos(producto) ? Number(n.toFixed(DECIMALES_DE_LO_PEDIDO)) === n : Number.isInteger(n);
}

/** Qué decir de una cantidad que no se puede cargar. */
export const porQueNoSeCarga = (producto) =>
  sePideEnKilos(producto)
    ? `Los kilos van con hasta ${DECIMALES_DE_LO_PEDIDO} decimales y mayores que cero.`
    : "Este producto se pide en cantidades enteras, mayores que cero.";
