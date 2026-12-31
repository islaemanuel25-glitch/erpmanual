// lib/compras-proveedor/comprobante/cobertura.js
//
// CUÁNTO DEL PEDIDO YA LLEGÓ EN ALGÚN COMPROBANTE.
//
// ── POR QUÉ ES CONTRA TODOS Y NO CONTRA UNO ────────────────────────────────
//
// Un pedido se cubre con VARIAS facturas. El de Mauro tiene 34 líneas y el
// comprobante que llegó trajo 21: eso NO es una falta, el resto puede venir en
// otra factura.
//
// La primera versión de este conteo comparaba el pedido contra CADA comprobante
// por separado, y con esa cuenta toda factura parcial se veía incompleta. Es
// exactamente la clase de número que enseña a ignorar los avisos: si siempre
// dice que falta algo, deja de significar que falta algo.
//
// ── NO ES UN ERROR MIENTRAS FALTEN COMPROBANTES ────────────────────────────
//
// Que queden líneas sin cubrir es lo NORMAL hasta que se termine de subir todo.
// Recién con el pedido cerrado —o con quien recibe diciendo que no viene nada
// más— una línea sin cubrir pasa a ser una pregunta.
//
// Por eso esto devuelve números y no un veredicto: quien mira decide si falta
// una factura o falta mercadería, y esas dos cosas el sistema no las distingue.
//
// ── ESTO NO REEMPLAZA AL OTRO CONTEO ───────────────────────────────────────
//
// El de cada comprobante contra su propio papel —cuántos renglones dice ver el
// lector contra cuántos transcribió— sigue siendo por comprobante, y es el que
// delata un renglón no leído. Son dos preguntas distintas:
//
//   · ¿este comprobante se leyó entero?        → por comprobante, ES un error
//   · ¿ya llegó todo lo que se pidió?          → contra todos, NO es un error

import { cuantosProductos } from "../loQueEntro.js";
import { TIPO_RENGLON, tipoDelRenglon } from "./lector/lecturaInterpretada.js";

/**
 * Qué líneas del pedido ya vinieron en algún comprobante.
 *
 * Se cruza por PRODUCTO y no por línea de pedido: el vínculo de una línea de
 * comprobante apunta al producto, y exigir que además apunte a la línea exacta
 * dejaría sin cubrir todo lo que se vinculó sin elegir el renglón.
 *
 * @param detalles            [{ id, productoBaseId, nombre, cantidad }] del pedido
 * @param lineasDeComprobantes [{ productoBaseId, comprobanteId }] de TODOS los
 *                            comprobantes del pedido, ya vinculadas
 */
export function coberturaDelPedido({ detalles = [], lineasDeComprobantes = [] } = {}) {
  const delPedido = Array.isArray(detalles) ? detalles.filter(Boolean) : [];
  const cubiertos = new Set(
    (Array.isArray(lineasDeComprobantes) ? lineasDeComprobantes : [])
      .map((l) => Number(l?.productoBaseId))
      .filter(Number.isFinite)
  );

  const lineas = delPedido.map((d) => ({
    ...d,
    cubierta: cubiertos.has(Number(d.productoBaseId)),
  }));
  const cubiertas = lineas.filter((l) => l.cubierta).length;

  // Lo que vino y NO estaba pedido es la otra mitad de la pregunta, y se cuenta
  // aparte: no es una línea del pedido sin cubrir, es un agregado del proveedor.
  const idsPedidos = new Set(delPedido.map((d) => Number(d.productoBaseId)));
  const deMas = [...cubiertos].filter((id) => !idsPedidos.has(id)).length;

  return {
    totalPedido: delPedido.length,
    cubiertas,
    sinCubrir: delPedido.length - cubiertas,
    deMas,
    lineas,
  };
}

/**
 * CUÁNTOS PRODUCTOS TRAE CADA PAPEL, Y CUÁNTOS YA TIENEN PRODUCTO DEL CATÁLOGO.
 *
 * ── EL CASO (Coca-Cola #259, 2026-10-22) ──────────────────────────────────
 *
 * La tarjeta decía "17 productos" y la cabecera "4 productos del pedido · 4 de
 * 4 llegaron". Las dos cuentas eran otras cosas:
 *
 *   · "17 productos" contaba TODOS los renglones del papel, envases y cargos
 *     incluidos —una botella de cambio o el flete no son productos—.
 *   · El pedido nació de esa factura, y sus líneas se crean SOLO con los
 *     renglones que se pudieron atar a un producto, una por producto
 *     (`pedidoDesdeFactura`). Contra ese pedido, "4 de 4 llegaron" es verdad
 *     por construcción: no puede decir otra cosa, y escondía los renglones
 *     del papel que todavía no tienen producto.
 *
 * Así que la tarjeta cuenta solo mercadería, y en un pedido nacido de factura
 * la pregunta que vale es cuántos de esos productos ya tienen producto.
 *
 * ── PRODUCTOS, NO RENGLONES (2026-12-31) ──────────────────────────────────
 *
 * Un producto que vino pago y además de regalo ocupa dos renglones, y decía "3
 * productos del papel" de dos. Se cuentan con `cuantosProductos`, la misma
 * cuenta de lo ya recibido: los renglones del mismo producto son uno, y el que
 * todavía no tiene producto cuenta solo. Los renglones van aparte: contra ellos
 * se compara lo que el lector dijo ver en la tabla.
 *
 * @param lineas  `[{ tipoRenglon, productoLocalId }]`, de un papel o de varios
 * @returns `{ productos, conProducto, renglones }`
 */
export function contarProductosDelPapel(lineas = []) {
  // Envases, cargos y descuentos no son productos (`tipoDelRenglon`). Un
  // renglón sin tipo —lecturas de antes— es mercadería, como lo trata el
  // resto del módulo, salvo que su importe sea negativo.
  const mercaderia = (Array.isArray(lineas) ? lineas : []).filter((l) => tipoDelRenglon(l) === TIPO_RENGLON.MERCADERIA);
  return {
    productos: cuantosProductos(mercaderia),
    conProducto: cuantosProductos(mercaderia.filter((l) => l.productoLocalId != null)),
    renglones: mercaderia.length,
  };
}

/** Lo mismo, papel por papel: Map comprobanteId → la cuenta de sus renglones. */
export function productosDelPapel(lineas = []) {
  const porComprobante = new Map();
  for (const l of Array.isArray(lineas) ? lineas : []) {
    if (!porComprobante.has(l.comprobanteId)) porComprobante.set(l.comprobanteId, []);
    porComprobante.get(l.comprobanteId).push(l);
  }
  return new Map([...porComprobante].map(([id, suyas]) => [id, contarProductosDelPapel(suyas)]));
}

/**
 * Cómo se dice, sin que suene a error.
 *
 * El texto cambia según haya o no comprobantes sin leer: mientras los haya, que
 * falten líneas es lo esperable y decirlo de otra forma sería un aviso que se
 * aprende a ignorar.
 */
export function textoDeCobertura(cobertura, { comprobantesSinLeer = 0, pedidoCerrado = false } = {}) {
  const c = cobertura || {};
  if (!c.totalPedido) return null;

  const base = `${c.cubiertas} de ${c.totalPedido} productos del pedido ya vinieron en algún comprobante`;

  if (c.sinCubrir === 0) {
    return {
      texto: `${base}. Está todo cubierto.`,
      tono: "ok",
      esAviso: false,
    };
  }
  if (comprobantesSinLeer > 0) {
    return {
      texto:
        `${base}. Faltan ${c.sinCubrir}, y todavía hay ${comprobantesSinLeer} ` +
        `${comprobantesSinLeer === 1 ? "comprobante sin leer" : "comprobantes sin leer"}: ` +
        `puede estar ahí.`,
      tono: "neutro",
      esAviso: false,
    };
  }
  if (!pedidoCerrado) {
    return {
      texto:
        `${base}. Faltan ${c.sinCubrir}. Puede que estén en una factura que todavía no se subió.`,
      tono: "neutro",
      esAviso: false,
    };
  }
  // Recién con el pedido cerrado una línea sin cubrir es una pregunta.
  return {
    texto: `${base}. Quedaron ${c.sinCubrir} sin ningún comprobante que las respalde.`,
    tono: "aviso",
    esAviso: true,
  };
}
