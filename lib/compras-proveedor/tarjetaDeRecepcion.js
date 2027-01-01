// LOS TRES RENGLONES DE LA TARJETA DE RECEPCIÓN.
//
// ── QUÉ DICE LA TARJETA, Y EN QUÉ ORDEN ───────────────────────────────────
//
//   Factura  12 u                 ← cuánto vino, en la escala del pedido
//   Papel    $8.166,54 / u        ← lo que cobra el proveedor, por esa unidad
//   ERP      $9.500,00 / u  +14,0 %  ← el precio interno, en LA MISMA unidad
//
// El porcentaje va sobre el ERP: positivo y verde cuando el precio interno es
// mayor —el depósito gana la diferencia— y negativo y rojo cuando el
// proveedor cobra más.
//
// ── LA MISMA UNIDAD DE LOS DOS LADOS, O NO SE MUESTRA ─────────────────────
//
// Es la regla entera de este archivo. Papas Congeladas comparaba $8.166,54 la
// BOLSA contra $3.800 el KILO y mostraba "+114,9 %" sobre un renglón donde el
// depósito gana catorce por ciento. Son 40 productos activos en esa situación,
// 17 de ellos ya pedidos alguna vez — medido contra producción.
//
// La conversión no se hace acá: llega hecha en la fila, desde
// `costoDelCatalogoEnLaUnidadDelDeposito`. Acá se decide QUÉ SE MUESTRA, y lo
// que no se puede comparar no se muestra: sin producto vinculado o sin costo
// interno, la tarjeta dibuja la línea del Papel sola. Una comparación contra
// nada es peor que ninguna comparación.
//
// Módulo puro: sin React, sin Prisma y sin red.

import {
  bultoDelPapelSinBultoEnLaFicha,
  cantidadEnEscalaDelPedido,
  costoPropioParaDecidir,
  escalaSinDeducir,
  hayDiferenciaDePrecio,
  importeDelPapel,
  laUnidadEsUnKilo,
  loQueNoCuadra,
  precioDeUnaUnidad,
  precioDelPapelConPack,
  quedoEnBultos,
  saltoDePrecioAceptable,
  seDiceEnKilos,
  unidadesConSueltas,
  erpContraElPapelPct,
  variacionDelPrecioPct,
} from "./estadoDeLineaFacturada";
import { esMismoPrecio } from "@/lib/proveedores/listas/rangoAumento";
// ── SIN PAPEL, LA MISMA CANTIDAD CON LA QUE SE VALORIZA LA GANANCIA ─────
//
// Con papel el total es su importe (`totalDeLaLinea`). Sin papel no hay
// importe: los kilos que se muestran son los de `cuantoSeValoriza`, y el total
// es lo que entra por su precio de compra (`importeDeLoQueEntra`).
import { costoQueProponeElPapel } from "./costoConRegalo";
import { DECISION_DE_PRECIO, decisionVigente } from "./decisionDePrecio";
import { cuantoSeValoriza } from "./gananciaDelDeposito";
import { importeDeLoQueEntra } from "./precioDeCompra";
import { desdeCentavos } from "@/lib/caja/efectivoEsperado";
import { enBultos as enBultosEscritos, enPacks, numeroEscrito } from "./cantidadesEnTexto";
import { formatearKgExacto, formatearMoneda } from "@/lib/moneda";
import { lecturaElegida } from "./comprobante/unidadPorPrecio";

const num = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * CÓMO SE NOMBRA LA UNIDAD EN LA QUE SE COMPARAN LOS DOS PRECIOS.
 *
 * Sale del depósito y del pedido, en ese orden:
 *
 *   · si el depósito cuenta por kilo → "kg";
 *   · si el pedido se hizo por bulto Y el bulto existe → "pack";
 *   · si no → "u".
 *
 * El "y el bulto existe" no es un detalle: Papas Congeladas se pide en BULTO y
 * no tiene `factor_pack` —la bolsa ES la unidad de compra—, así que decir
 * "pack" ahí sería nombrar algo que no hay.
 *
 * Es la misma unidad en la que está `costoFactura` —el neto que decide
 * `netoQueFacturaElProveedor`— así que el rótulo y el número no se pueden
 * separar.
 */
export function unidadDeComparacion(fila) {
  if (seDiceEnKilos(fila)) return "kg";
  // El fiambre que el depósito cuenta por pieza se compara en piezas
  // (`lecturaDelFiambrePorPieza`, 2026-11-07): "/ u" no decía de qué.
  if (fila?.unidad?.fiambrePorPieza === true) return "pieza";
  return quedoEnBultos(fila) && num(fila?.factorPack) > 1 ? "pack" : "u";
}

/** La de los dos precios de UNA unidad (`precioDeUnaUnidad`): "u", o "kg" en lo que solo se recibe en kilos. */
export const unidadDeUnaUnidad = (fila) => (laUnidadEsUnKilo(fila) ? "kg" : "u");

/**
 * QUÉ COSTO QUEDA SI SE ACEPTA, CON EL NÚMERO (Emanuel, 2026-11-07).
 *
 * "Pasa a ser tu costo" no decía cuál. Es el precio del papel en la unidad en
 * que se comparó; en un fiambre por pieza, además el kilo que se escribe en el
 * catálogo —la pieza ÷ su peso—, que es el número que la Mortadela Paladini del
 * pedido 530 nunca mostró antes de quedar guardado mal.
 */
export function textoDelCostoQueQueda(fila) {
  const precio = costoQueProponeElPapel(fila);
  if (precio === null) return "Pasa a ser tu costo. El margen se recalcula.";
  const peso = num(fila?.unidad?.pesoPorPiezaKg);
  const unidad = unidadDeComparacion(fila);
  const delKilo =
    fila?.unidad?.fiambrePorPieza === true && peso > 0
      ? ` (${formatearMoneda(Math.round((precio / peso) * 100) / 100)} el kilo)`
      : "";
  return `Queda ${formatearMoneda(precio)} ${unidad === "pieza" ? "la pieza" : `/ ${unidad}`}${delKilo}. El margen se recalcula.`;
}

// `quedoEnBultos` vive desde el 2026-10-09 en `estadoDeLineaFacturada`, al
// lado de `cantidadEnEscalaDelPedido`, que es la función que espeja: ahí la
// necesita la cuenta de lo esperado en unidades físicas, y dejarla acá obligaba
// a un import circular. Se reexporta para que la tarjeta y la hoja la sigan
// pidiendo de donde siempre.
export { quedoEnBultos };

/**
 * LO PEDIDO Y LO FACTURADO, CON SU UNIDAD: "1 bulto", "2 bultos", "14,13 kg".
 *
 * La hoja de Corregir decía "Pediste 1" y "La factura dice 2 · el papel dice
 * 112 u" (2026-12-30): números sin decir de qué. Lo facturado está en la escala
 * que contesta `quedoEnBultos`, la misma de la tarjeta; lo pedido, en la de la
 * línea del pedido, que puede ser otra (Paty #242: 90 unidades contra 3 bultos).
 */
function conSuUnidad(cantidad, { enBultos, enKilos, factorPack }) {
  const n = num(cantidad) ?? 0;
  if (enKilos) return formatearKgExacto(n);
  const factor = num(factorPack);
  if (enBultos && factor === null) return `${numeroEscrito(n)} ${n === 1 ? "bulto" : "bultos"}`;
  return enBultos && factor > 1 ? enBultosEscritos(n * factor, factor) : enBultosEscritos(n, null);
}

/** Un bulto de 1 es una unidad: se dice "21 unidades", no "21 bultos" (#473, 2026-12-30). */
export const esBultoDeUno = (fila) => num(fila?.factorPack) === 1;

export function textoDeLoPedido(fila) {
  return conSuUnidad(fila?.cantidadPedida, {
    // Lo que no estaba en el pedido no tiene unidad pedida: la del papel.
    enBultos: fila?.unidadPedido ? fila.unidadPedido === "BULTO" : quedoEnBultos(fila),
    enKilos: fila?.recibeEnKilos === true,
    factorPack: fila?.factorPack,
  });
}

export function textoDeLoFacturado(fila) {
  return conSuUnidad(cantidadEnEscalaDelPedido(fila), {
    enBultos: quedoEnBultos(fila),
    enKilos: fila?.recibeEnKilos === true,
    factorPack: fila?.factorPack,
  });
}

/**
 * LA CANTIDAD COMO SE DICE ARRIBA: "12 u", "3 PACK x30".
 *
 * ── LA UNIDAD DE LA CANTIDAD NO ES LA DE LOS PRECIOS ──────────────────────
 *
 * Se parecen y no son la misma, y confundirlas produjo dos rótulos falsos en la
 * primera versión de esta tarjeta, medidos sobre el #242:
 *
 *   · "Salametro · Factura 2 kg". Son 2 PIEZAS, que pesan 2,9 kg. El producto
 *     se costea por kilo —y por eso los precios dicen "/ kg"— pero la cantidad
 *     del pedido está en piezas. "2 kg" afirmaba un peso que no es.
 *   · "Hamburguesa · Factura 3 u". Son 3 PACKS de 30. La cantidad ya venía
 *     convertida a bultos y el rótulo seguía mirando la unidad del pedido, que
 *     en esa línea es UNIDAD.
 *
 * Así que la cantidad se rotula con LA PRESENTACIÓN EN LA QUE ESTÁ CONTADA, que
 * es la que resolvió `cantidadEnEscalaDelPedido`: si esa función devolvió
 * bultos, dice PACK; si devolvió unidades sueltas o piezas, dice "u". Nunca
 * dice "kg" — los kilos del papel son otro dato y se ven en la hoja de
 * Corregir.
 */
export function textoDeLaCantidad(fila) {
  // ── EL FIAMBRE DE PESO VARIABLE QUE SE FACTURA POR KILO ───────────────
  //
  // Das #255: "SALAME MILAN FELA · 10,94 × 9.375,87". Los 10,94 son KILOS, y
  // la tarjeta decía "10.94 u". En ese renglón la cantidad del papel no son
  // piezas: es el peso, y se dice como peso.
  if (fila?.cantidadEnKilos === true) {
    const kilos = num(fila?.peso);
    return kilos !== null && kilos > 0 ? formatearKgExacto(kilos) : null;
  }
  // ── LO QUE SOLO SE RECIBE EN KILOS (2026-12-15) ───────────────────────
  //
  // Por kilo, sin peso por pieza ni factor (`seRecibeEnKilos`): la cantidad
  // son kilos. Decía "14.13 u" sobre la Mozzarella de la #1074.
  if (fila?.recibeEnKilos === true) {
    const kilos = num(cantidadEnEscalaDelPedido(fila));
    return kilos !== null && kilos > 0 ? formatearKgExacto(kilos) : null;
  }
  // ── UN PACK INTERMEDIO SE DICE COMO LO DICE EL PAPEL (2026-11-07) ─────
  //
  // Bebidas: "7UP LATA X 6", 8 packs de 6, contra SEVEN UP x24. La tarjeta
  // decía "2 PACK x24", que es lo que entra al stock pero no lo que factura el
  // papel, y no se podía cotejar contra la foto. Se dice "8 PACK x6"; lo que
  // entra —2 bultos de 24— lo dice "Cuánto entró".
  if (esPackIntermedio(fila)) {
    const cantPapel = num(fila?.cantidad);
    const porPack = fila.unidad.unidadesPorFacturada;
    if (cantPapel !== null) return enPacks(cantPapel * porPack, porPack);
  }
  // ── UN PRODUCTO SIN BULTO QUE EL PAPEL FACTURA EN BULTOS (2026-11-09) ──
  //
  // Cheddar Feta Tonadita: "3 bultos de 18 = 54 unidades", la misma frase que
  // "Cuánto entró" en la hoja (sale de la misma lectura). Decía "54 u, el
  // papel dice 3 u".
  if (bultoDelPapelSinBultoEnLaFicha(fila)) {
    const frase = lecturaElegida(fila.unidad)?.loQueDiceLaFactura;
    if (frase) return frase;
  }
  const factor = num(fila?.factorPack);
  const conSueltas = unidadesConSueltas(fila);
  const cant = num(cantidadEnEscalaDelPedido(fila));
  if (cant === null) return null;

  // La MISMA pregunta que usan los precios, para que los dos rótulos no puedan
  // decir cosas distintas sobre el mismo renglón. Lo que no completa un bulto se
  // dice en unidades: "6 u" y no "0.25 PACK x24" (2026-12-31).
  const piezas =
    conSueltas !== null
      ? enPacks(conSueltas, factor)
      : quedoEnBultos(fila) && factor !== null && factor > 1
        ? enPacks(cant * factor, factor)
        : enPacks(cant, null);

  // ── Y LOS KILOS DEL PAPEL AL LADO, CUANDO LOS TRAE ───────────────────
  //
  // En un producto que el depósito cuenta por peso, las piezas solas no dicen
  // cuánto entra: el salamín picado son 3 piezas Y 2,100 kg, y lo que se guarda
  // son los kilos. La tarjeta decía "3 u" y quien la miraba no tenía cómo saber
  // que el papel traía el peso impreso.
  //
  // Solo cuando el DEPÓSITO cuenta por peso: en las papas el papel también trae
  // kilos y no significan nada para el stock, que va por bolsa.
  // Sin papel, los que entran: con ellos se valoriza el renglón.
  const kilos = num(fila?.sinPapel === true ? cuantoSeValoriza(fila) : fila?.peso);
  if (fila?.porKilo === true && kilos !== null && kilos > 0) {
    // `formatearKgExacto` y no una función nueva al lado: ya escribe los kilos
    // como los escribe el resto del sistema —coma decimal, hasta tres
    // decimales, sin ceros de relleno— y su archivo dice por qué separarlas es
    // justamente cómo nacieron los 36 formateadores que hubo que juntar.
    return `${piezas} · ${formatearKgExacto(kilos)}`;
  }
  return piezas;
}

/** El porcentaje como se escribe: "+14,0 %", "−3,2 %". */
export function textoDelPorcentaje(pct) {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return null;
  const signo = pct >= 0 ? "+" : "−";
  return `${signo}${Math.abs(pct).toFixed(1).replace(".", ",")} %`;
}

/**
 * DE DÓNDE SALE EL COSTO DE UN PRODUCTO QUE VINO EN VARIOS PAPELES (vinos,
 * 2026-11-11): «Factura: 240 a $1.581,56 · Presupuesto: 240 a $1.275,45 →
 * queda $1.428,50 la unidad». Cada papel con su precio por unidad con todo
 * adentro, y lo que queda es el promedio ponderado (`juntarElMismoProducto`).
 * Null si el producto vino en un solo papel.
 */
export function textoDeLosPapeles(fila) {
  const papeles = Array.isArray(fila?.papeles) ? fila.papeles : [];
  const queda = num(fila?.porUnidadJunto);
  if (papeles.length < 2 || queda === null) return null;
  const partes = papeles.map((p) => `${p.nombre}: ${numeroEscrito(p.unidades)} a ${formatearMoneda(p.porUnidad)}`);
  return `${partes.join(" · ")} → queda ${formatearMoneda(queda)} ${laUnidadEsUnKilo(fila) ? "el kilo" : "la unidad"}`;
}

/** "1", "1,250 kg" o —si no completa lo que factura el papel— "4 u". */
function deAPartes({ pagas, porCantidad, enKilos }, regalo) {
  if (enKilos) return [formatearKgExacto(pagas), formatearKgExacto(regalo)];
  const enLoDelPapel = [pagas / porCantidad, regalo / porCantidad];
  return enLoDelPapel.every((n) => Math.abs(n - Math.round(n)) < 1e-6)
    ? enLoDelPapel.map((n) => String(Math.round(n)))
    : [`${numeroEscrito(pagas)} u`, `${numeroEscrito(regalo)} u`];
}

/**
 * DE DÓNDE SALE EL COSTO CUANDO ADEMÁS VINO DE REGALO (2026-12-31): «5 pagas + 1
 * de regalo → queda $49.765,46 el bulto, $8.294,24 la unidad». Si el regalo no
 * vino, que no se divide y en cuánto queda. Null sin regalo del mismo producto.
 *
 * @param tiene  una fila o el `precio` de un renglón: lo que lleva `costoConRegalo`
 */
export function textoDelRegalo(tiene) {
  const c = tiene?.costoConRegalo;
  if (!c) return null;
  const queda = c.enKilos
    ? `queda ${formatearMoneda(c.costo)} el kilo`
    : c.unidadesPorCosto > 1
      ? `queda ${formatearMoneda(c.costo)} el bulto, ${formatearMoneda(c.porUnidad)} la unidad`
      : `queda ${formatearMoneda(c.costo)} la unidad`;
  if (!(c.deRegalo > 0)) return c.regaloDelPapel > 0 ? `El regalo no vino: el costo no se divide y ${queda}.` : null;
  const [pagas, regalo] = deAPartes(c, c.deRegalo);
  return `${pagas} pagas + ${regalo} de regalo → ${queda}`;
}

/** Debajo del precio, en la lista: "con 1 de regalo". Null si no divide ninguno. */
export function notaDelRegalo(fila) {
  const c = fila?.costoConRegalo;
  return c?.deRegalo > 0 ? `con ${deAPartes(c, c.deRegalo)[1]} de regalo` : null;
}

/**
 * POR QUÉ NO SE PROPONE COSTO CUANDO LA ENTREGA TRAE VARIOS PAPELES (vinos,
 * 2026-11-11). Null si se propone como siempre.
 */
export function textoDelCostoDeVariosPapeles(fila) {
  if (fila?.faltaLeerUnPapel === true) {
    return "Falta leer otro papel de esta entrega: el costo se propone cuando estén todos.";
  }
  if (fila?.sinJuntar === true) {
    return "Este producto viene en otro papel contado de otra forma: el costo no se propone de un papel solo.";
  }
  return null;
}

/**
 * LO QUE SE DICE DE UN REGALO, EN LA TARJETA Y EN LA HOJA (Arcor #582,
 * 2026-11-10): que vino bonificado, cuánto entra al stock y en cuánto queda el
 * costo, con el número. Nada de porcentaje contra el ERP ni de "el precio
 * bajó": el «Mogul masti extreme» a $1,36 decía "+99,8 %" y ofrecía aceptar el
 * regalo como costo. Null si el renglón no vino bonificado.
 */
export function textoDelBonificado(fila) {
  if (fila?.bonificado !== true) return null;
  const cantidad = textoDeLaCantidad(fila);
  const entra = cantidad ? `Entra${/^1 /.test(cantidad) ? "" : "n"} ${cantidad} al stock` : "Entra al stock";
  // Con un pago del mismo producto al lado, el costo que queda es el que se
  // eligió allá: la decisión es del producto, así que este renglón la trae.
  let costo = num(fila?.costoCatalogo);
  if (fila.delPago) {
    // Con el precio del pago y sin su importe: el de este renglón es el del
    // regalo, y no hay cuenta que controlar acá.
    const pago = { ...fila, bonificado: false, costoFactura: fila.delPago.costo, costoConRegalo: fila.delPago, importeDelPapel: null };
    const decision = decisionVigente(pago)?.decision ?? null;
    if (decision === DECISION_DE_PRECIO.ACEPTA_FACTURA) costo = num(fila.delPago.costo);
    else if (decision === DECISION_DE_PRECIO.DEJA_EL_MIO) costo = num(costoPropioParaDecidir(pago));
    else if (hayDiferenciaDePrecio(pago) || saltoDePrecioAceptable(pago)) return `Vino bonificado. ${entra}. Qué costo queda se elige en el renglón pago.`;
  }
  const queda = costo !== null ? ` y tu costo queda en ${formatearMoneda(costo)} / ${unidadDeComparacion(fila)}` : " y tu costo no se toca";
  return `Vino bonificado. ${entra}${queda}.`;
}

/**
 * EL DESCUENTO DEL PAPEL QUE YA BAJÓ EL COSTO DE ESTE PRODUCTO, DICHO CON EL
 * NÚMERO (SL22-5181, 2026-11-10): «Con el descuento «Desc x 24u Pegamentos»
 * (−$4.511,04) ya aplicado». El precio que trae la factura ya lo lleva adentro
 * (`descuentosDelPapel`); esto dice de dónde salió. Null sin descuento.
 */
export function textoDelDescuentoAplicado(fila) {
  const d = num(fila?.descuentoDelRenglon);
  if (d === null || d >= 0) return null;
  const nombres = (Array.isArray(fila?.descuentosQueLleva) ? fila.descuentosQueLleva : []).filter(Boolean);
  const cual = nombres.length ? ` ${nombres.map((n) => `«${n}»`).join(" y ")}` : "";
  return `Con el descuento${cual} (−${formatearMoneda(Math.abs(d))}) ya aplicado`;
}

/**
 * EL COLOR DEL % DEL RENGLÓN ERP (Emanuel, regla del 2026-10-26, vuelta el
 * 2026-11-10): ERP más caro que el papel, positivo y el color de éxito del
 * tema; más barato, negativo y el de peligro; el mismo precio, apagado.
 *
 * No es `tonoDelPorcentaje`: ése colorea cuánto varió un costo en las listas
 * de proveedor, donde subir es lo malo. Acá el número es el ERP contra el
 * papel, y que el ERP quede arriba es lo bueno.
 */
export function tonoDelErpContraElPapel(pct) {
  if (pct === null || pct === undefined || !Number.isFinite(pct) || esMismoPrecio(pct)) return "sunmi-text-muted";
  return pct > 0 ? "sunmi-text-success" : "sunmi-text-danger";
}

/**
 * LOS TRES RENGLONES, YA RESUELTOS.
 *
 * @returns `{ cantidad, papel, erp }`. `erp` es null cuando no hay con qué
 *          comparar, y ahí la tarjeta dibuja el Papel solo.
 */
/**
 * LO QUE VALE ESTE RENGLÓN, EN LA MISMA BASE QUE EL "PAPEL".
 *
 * ── QUÉ ESTABA MAL ────────────────────────────────────────────────────────
 *
 * La tarjeta mostraba abajo a la derecha `fila.subtotal`, que es el subtotal
 * IMPRESO: el neto, sin IVA ni los conceptos del pie. Dos centímetros más
 * arriba, el renglón "Papel" muestra el costo unitario CON los impuestos
 * repartidos, que es la regla de negocio vigente. Medido sobre el pedido 246:
 * "Papel $21.790,88 / pack" y abajo "$17.573,34", que es ese mismo importe
 * dividido por 1,24. Dos bases en la misma tarjeta, y la de abajo sin rótulo
 * que dijera cuál era.
 *
 * ── DE DÓNDE SALE ─────────────────────────────────────────────────────────
 *
 * Del costo final de la fila según el papel —`importeDelPapel`: lo que cuesta
 * con todo lo que el papel le carga—, no de `subtotal`, que es el neto y que
 * la hoja de Corregir compara contra lo impreso. Así queda en la misma base que
 * el renglón "Papel". Hasta el 2026-10-26 se multiplicaba lo recibido por el
 * precio de la tarjeta, y eso podía no dar el papel (ver abajo).
 *
 * @returns el importe, o `null` cuando el papel no dio el costo de esa fila.
 */
//
// ── SIN PAPEL, LO QUE ENTRA POR SU PRECIO DE COMPRA ───────────────────────
//
// Una fila que llegó sin factura no tiene `costoFactura`: el precio es el que ya
// tiene el ERP (`precioDeCompraDeLaLinea`). No es una comparación —no hay dos
// números— sino lo que vale lo que se contó.
//
// ── CON PAPEL, EL TOTAL ES EL IMPORTE DEL PAPEL, SIEMPRE ──────────────────
//
// Regla de Emanuel del 2026-10-26. Era lo recibido por el precio de la tarjeta,
// y en Pablo #337 Santa Julia decía Total $233.400 sobre un papel de $116.700:
// lo recibido estaba en otra escala que el precio. El importe es un dato del
// papel; si la cantidad y el precio de la tarjeta no lo dan, el error es del
// sistema y la fila no se marca como buena (`cuadraConElPapel`).
export function totalDeLaLinea(fila) {
  if (fila?.sinPapel !== true) return importeDelPapel(fila);
  // La misma cuenta que el total a pagar (`cuentaDelCierre`), renglón por renglón.
  const { centavos } = importeDeLoQueEntra(fila.compra, fila.entra);
  return centavos === null ? null : desdeCentavos(centavos);
}

/**
 * ¿El papel factura un pack que es una parte del bulto del ERP? "7UP LATA X 6"
 * contra el bulto de 24, ya deducido por el precio y confirmado por el papel.
 */
export function esPackIntermedio(fila) {
  const k = fila?.unidad?.unidadesPorFacturada;
  const factor = num(fila?.factorPack);
  return (
    fila?.unidad?.unidad === "POR_PRESENTACION" &&
    fila?.unidad?.requiereDecision !== true &&
    Number.isInteger(k) && k > 1 && factor !== null && k < factor
  );
}

export function renglonesDeLaTarjeta(fila) {
  const sinEscala = escalaSinDeducir(fila);
  // ── SIN ESCALA SABIDA, LOS DOS PRECIOS POR UNIDAD ─────────────────────
  //
  // Pablo #337 (2026-10-26): Santa Julia decía "Papel $3.890 / u" y "ERP
  // $40.140 / u", cuando $40.140 es el pack de 6. Sin saber en qué viene el
  // papel, lo único comparable es el precio de UNA unidad de cada lado
  // (`precioDeUnaUnidad`): $3.890 contra $6.690, los dos "/ u", igual que en la
  // hoja de Corregir.
  //
  // ── Y UN PACK INTERMEDIO, TAMBIÉN POR UNIDAD (2026-11-07) ──────────────
  //
  // La cantidad dice "8 PACK x6" y el bulto del ERP es de 24: ningún precio de
  // pack es el mismo de los dos lados. Se compara la unidad —5.900 ÷ 6 =
  // 983,33 contra 1.000, "−1,7 %"—, que es el mismo porcentaje que el del bulto.
  const deUnaUnidad = sinEscala || esPackIntermedio(fila) ? precioDeUnaUnidad(fila) : null;
  const unidad = deUnaUnidad ? unidadDeUnaUnidad(fila) : unidadDeComparacion(fila);
  // Con regalo, el dividido: es contra el que se compara el ERP.
  const papel = deUnaUnidad ? deUnaUnidad.papel : costoQueProponeElPapel(fila);
  // El costo propio, del MISMO lugar que la hoja de Corregir. Con el catálogo
  // movido es el de hoy: con el del pedido, el #1227 decía "El precio subió
  // 0,0 %" al lado de "Tenías $1.800,00 · la factura trae $2.290,14".
  const erp = deUnaUnidad ? deUnaUnidad.erp : num(costoPropioParaDecidir(fila));
  // Sin saber en qué viene no hay porcentaje: sería de otra escala, y un
  // "+91,4 %" en verde se lee como normal (Pablo #337, `escalaSinDeducir`).
  //
  // ── SALVO QUE LO QUE NO CUADRA SEA EL PRECIO (Emanuel, 2026-10-29) ─────
  //
  // PICNIC 38g: $375,35 la unidad contra $246,00. La cantidad cierra con el
  // importe, así que los dos precios de una unidad SÍ son de la misma escala.
  // Un papel corrido no: sus números pueden ser del vecino.
  //
  // ── EL % DEL RENGLÓN ERP ES EL ERP CONTRA EL PAPEL (Emanuel, 2026-10-26) ─
  //
  // (ERP − papel) / ERP: el ERP más caro es "+", más barato "−". El 2026-11-06
  // se cambió a cuánto varió el precio sin que Emanuel lo pidiera, y el COLÓN
  // TINTO DULCE —papel $7.423,98, ERP $6.666,67— decía "+11,4 %" en rojo. Vuelve
  // el 2026-11-10: "−11,4 %" en rojo.
  //
  // `variacion` es la otra pregunta —cuánto varió el precio— y la usa solo el
  // título de Corregir ("El precio subió 11,4 %"). Las dos salen de acá, de los
  // mismos dos precios, así que título y renglón no pueden contradecirse.
  const saltoDePrecio =
    deUnaUnidad !== null && fila?.corridaSospechada !== true && loQueNoCuadra(fila)?.que === "PRECIO";
  const compara = !sinEscala || saltoDePrecio;
  const pct = compara ? erpContraElPapelPct({ papel, erp }) : null;
  const variacion = compara ? variacionDelPrecioPct({ papel, erp }) : null;

  return {
    cantidad: textoDeLaCantidad(fila),
    /** Un regalo: la frase de `textoDelBonificado`, en lugar del renglón ERP. */
    bonificado: textoDelBonificado(fila),
    /** Lo que vale el renglón entero, en la misma base que `papel`. */
    total: totalDeLaLinea(fila),
    // Un renglón bonificado no tiene precio del papel, y no es que falte: el
    // papel lo regala. Se dice "bonificado" donde iría el importe.
    papel:
      fila?.bonificado === true
        ? { importe: null, unidad, bonificado: true }
        : papel === null
          ? null
          : {
              importe: papel,
              unidad,
              // El precio del pack del papel es el de antes de dividir.
              pack: notaDelRegalo(fila) ? null : precioDelPapelConPack(fila),
              ...(notaDelRegalo(fila) ? { nota: notaDelRegalo(fila) } : {}),
            },
    /** Sin papel: el costo del pedido, solo, sin nada contra qué compararlo. */
    costo: fila?.sinPapel === true && erp !== null ? { importe: erp, unidad } : null,
    // ── SIN LOS DOS PRECIOS NO HAY LÍNEA DE ERP ────────────────────────
    //
    // Un renglón sin vincular no tiene producto, y uno sin costo cargado no
    // tiene contra qué. En los dos casos la tarjeta muestra el Papel solo: es
    // la verdad, y es lo que la persona necesita para cotejar contra la foto.
    erp:
      // Ni en un regalo: no hay porcentaje que valga contra un precio simbólico.
      papel === null || erp === null || fila?.bonificado === true
        ? null
        : {
            importe: erp,
            unidad,
            pct,
            variacion,
            // "+2,9 %" en verde cuando el ERP está más caro que el papel,
            // "−11,4 %" en rojo cuando está más barato. Texto y color salen
            // de acá, así la tarjeta y la hoja dicen lo mismo.
            texto: textoDelPorcentaje(pct),
            tono: tonoDelErpContraElPapel(pct),
          },
  };
}
