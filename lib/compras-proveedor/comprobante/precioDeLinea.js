// lib/compras-proveedor/comprobante/precioDeLinea.js
//
// EL ANÁLISIS DE PRECIO DE UNA LÍNEA LEÍDA, EN UN SOLO LUGAR.
//
// De una línea del comprobante y el producto al que quedó vinculada salen cinco
// cosas encadenadas, y siempre las mismas cinco:
//
//   1. el precio de la factura en ESCALA FINAL: el costo final del renglón que
//      dio el modelo, más su parte de los cargos, dividido como dice el producto,
//   2. si la factura cobra por unidad o por bulto,
//   3. cuál de los dos precios se escribiría según eso,
//   4. cómo clasifica esa diferencia contra el costo de hoy,
//   5. qué se le ofrece a quien mira.
//
// ── POR QUÉ ESTO ES UN MÓDULO Y NO CÓDIGO EN CADA RUTA ─────────────────────
//
// Porque son DOS rutas las que necesitan las cinco: la que dibuja la pantalla y
// la que acepta el precio. Y tienen que dar el mismo número, porque una muestra
// lo que la otra va a escribir.
//
// La segunda copia llegó a existir: la ruta de aceptar nació repitiendo los
// pasos 1 a 3 con el mismo código pegado al lado. No se rompía ese día — se
// rompía el día que alguna de las dos cambiara, mostrando un precio y
// escribiendo otro. Es exactamente la regla 1 de CLAUDE.md, y se juntaron acá
// antes de que la copia se commiteara.
//
// ── EL ORDEN DE LOS PASOS NO ES LIBRE ──────────────────────────────────────
//
// La unidad se decide ANTES de clasificar: si la factura cobra por unidad, lo
// que se compara contra el costo del bulto es el precio multiplicado por el
// pack. Clasificar antes de saber la unidad compara un precio de unidad contra
// un costo de bulto, y eso da siempre una baja brutal.

import {
  aCentavos,
  aPesos,
  costoUnitarioFinalCentavos,
} from "@/lib/compras-proveedor/comprobante/impuestos";
import {
  CAMBIO_PLAUSIBLE_PCT,
  deducirUnidad,
  elegirLecturaDelFiambre,
  explicarVeredicto,
  LECTURA_FIAMBRE,
  lecturaElegida,
  lecturasPosibles,
  TEXTO_ELEGIR_LECTURA,
  UNIDAD,
} from "@/lib/compras-proveedor/comprobante/unidadPorPrecio";
import {
  clasificarDiferenciaCosto,
  umbralesDelProveedor,
} from "@/lib/compras-proveedor/fronteraCosto";
// EL PREDICADO ÚNICO de "¿el DEPÓSITO cuenta este producto por kilo?". Vive con
// el resto de las conversiones de stock, que es donde el ERP ya contesta cómo se
// guarda cada cosa. No es la unidad de VENTA: las papas se venden por kilo en
// dos locales y el depósito las guarda por pieza.
import {
  costoDelCatalogoEnLaUnidadDelDeposito,
  elDepositoCuentaPorKilo,
  esProductoFiambre,
  seRecibeEnKilos,
} from "@/lib/conversiones/stock";
import { pesoPorPieza } from "@/lib/compras-proveedor/calculoPedido";
import { decisionDePrecio } from "@/lib/compras-proveedor/comprobante/aceptarPrecio";

/**
 * Qué producto es esta línea.
 *
 * ── EL VÍNCULO YA HECHO GANA SOBRE LA SUGERENCIA ─────────────────────────
 *
 * Una línea vinculada a mano no vuelve a buscarse: alguien ya decidió. Antes
 * esto no estaba y el producto salía SOLO de la sugerencia automática, así que
 * una línea vinculada a mano perdía su producto y con él el precio, la unidad y
 * la línea del pedido — y la pantalla decía "Todavía no se sabe qué producto
 * es" sobre una línea que sí lo sabía, con el `productoLocalId` escrito en la
 * fila.
 *
 * @param linea            la fila leída, con `productoLocalId` si ya está vinculada
 * @param baseDelLocal     Map productoLocalId → productoBaseId
 * @param sugeridoBaseId   lo que propuso la búsqueda, si no estaba vinculada
 */
export function productoBaseDeLaLinea({ linea, baseDelLocal, sugeridoBaseId } = {}) {
  if (linea?.productoLocalId != null) {
    const base = baseDelLocal?.get?.(linea.productoLocalId);
    // Si el vínculo apunta a un producto que ya no se ve desde acá, el vínculo
    // existe igual: se devuelve nulo y quien llame lo dirá como corresponde, sin
    // hacerlo pasar por "sin vincular".
    return { productoBaseId: base ?? null, desdeVinculo: true };
  }
  return { productoBaseId: sugeridoBaseId ?? null, desdeVinculo: false };
}

/**
 * Los cinco pasos, encadenados.
 *
 * @param linea          { cantidad, costoFinalRenglon, peso } del papel
 * @param producto       { precio_costo, factor_pack } — el del ERP, o null
 * @param proveedor      para los umbrales propios del proveedor
 * @param unidadElegida  UNIDAD.POR_UNIDAD | POR_BULTO si una persona ya decidió
 */
/**
 * EL PRECIO QUE EL PROVEEDOR ESTÁ COBRANDO DE VERDAD, POR UNIDAD DE COMPRA.
 *
 * ── POR QUÉ NO ES EL UNITARIO IMPRESO ──────────────────────────────────────
 *
 * El unitario impreso es el precio DE LISTA. Lo que se paga es el subtotal, y
 * entre los dos puede haber un descuento —el papel de Paty tiene renglones al
 * 57 %—. Así que el neto sale de DIVIDIR EL SUBTOTAL IMPRESO, que es el número
 * que el proveedor va a cobrar. No se aplica el descuento al unitario: eso
 * sería recalcular lo que el papel ya dice, y difiere por redondeo.
 *
 * ── POR CUÁNTO SE DIVIDE: LO DECIDE EL PRODUCTO, NO EL PAPEL ───────────────
 *
 * Regla de negocio de Emanuel. Cómo se maneja cada producto en el depósito ya
 * está en el catálogo, y es lo que manda:
 *
 *   · el DEPÓSITO lo cuenta POR KILO  → subtotal ÷ kilos del papel
 *   · el DEPÓSITO lo cuenta POR PIEZA → subtotal ÷ cantidad del papel, AUNQUE
 *                          EL PAPEL TRAIGA PESO y aunque el producto se venda
 *                          por kilo en los locales
 *
 * El peso del papel es un dato, no una orden. Hasta `6787934d` esto dividía por
 * los kilos siempre que el renglón los trajera, y estaba mal: el queso danbo va
 * por kilo, pero las papas van por pieza y su papel igual imprime el peso.
 * Dividir las papas por sus kilos les pone un costo por kilo que después se
 * compara contra un costo de catálogo que está por pieza — y esa comparación no
 * significa nada.
 *
 * ── Y SI NO HAY PRODUCTO TODAVÍA, NO HAY NETO ─────────────────────────────
 *
 * Un renglón sin vincular no sabe por cuánto dividir, así que no se contesta:
 * devuelve `null`. Adivinar con los kilos del papel es exactamente el error que
 * esta función vino a sacar, y "todavía no se sabe" es la verdad — la pantalla
 * ya sabe dibujar un renglón sin vincular.
 *
 * ── LO QUE PASA SI FALTAN LOS KILOS ────────────────────────────────────────
 *
 * Producto por kilo y papel sin kilos: tampoco se inventa. Devuelve `null` con
 * `faltanKilos`, y los kilos se piden AL RECIBIR, que es como ya funciona el
 * fiambre desde antes de todo esto.
 *
 * @param linea     la fila leída: `{ cantidad, peso|pesoKg, subtotalImpreso, netoUnitario }`
 * @param producto  el del catálogo, o null si el renglón no está vinculado
 */
/**
 * ¿CUÁNTOS KILOS FACTURA ESTE RENGLÓN? Y SI LA CANTIDAD MISMA SON LOS KILOS.
 *
 * ── EL CASO (Emanuel, Das #255, 2026-10-10) ───────────────────────────────
 *
 * "0223 SALAME MILAN FELA · 10,94 × 9.375,87 = 102.572,05". No hay columna de
 * peso: los 10,94 SON los kilos que pesó el proveedor, y 9.375,87 es el neto
 * POR KILO. La pantalla lo leía como 10,94 unidades, sin precio —"faltan los
 * kilos"— y con "✓ Coincide".
 *
 * Regla de Emanuel: el fiambre de peso VARIABLE se pide por pieza pero el
 * proveedor lo VENDE POR PESO, así que su boleta trae los kilos que pesó y no
 * cuántas piezas entraron. Lo decide EL PRODUCTO, no el papel:
 *
 *   · `esProductoFiambre` —se compra por pieza, se mide en kilos, tiene peso
 *     de referencia— y
 *   · `elDepositoCuentaPorKilo` —el depósito NO lo cuenta por pieza: peso no
 *     fijo, venta en depósito por peso—.
 *
 * Los dos son los predicados de la biblioteca (`lib/conversiones/stock.js`);
 * acá no se escribe una copia más de "fiambre fijo" —hay trece congeladas—.
 * Los kilos que se compran por bulto —trozado, pan— NO entran: ahí la cantidad
 * cuenta cajones. Y el fiambre de peso fijo —la mortadela— tampoco: sigue por
 * pieza, como siempre.
 *
 * Si el papel imprime una columna de kilos, mandan esos kilos y la cantidad
 * son piezas, como en el salamín picado de Paty.
 *
 * ── SIN PESO DE REFERENCIA, SI LA CUENTA DA EL KILO (2026-12-31) ──────────
 *
 * Un producto por kilo sin peso por pieza ni factor (`seRecibeEnKilos`) se
 * recibe en kilos, y del papel no se sabe si cuenta kilos o piezas. Lo contesta
 * el renglón: son kilos si tiene decimales —no hay media pieza facturada— o si
 * lo que cobra por cada uno está cerca del costo por kilo, con el mismo margen
 * que la cuenta del bulto (`CAMBIO_PLAUSIBLE_PCT`). Si no, no se sabe. Van como
 * los de la columna de kilos: lo que se recibe ya son kilos, no hay piezas que
 * estimar.
 *
 * @returns `{ kilos, cantidadEnKilos }` — `kilos` null si no se sabe.
 */
export function kilosQueFacturaElRenglon({ linea, producto } = {}) {
  const impresos = Number(linea?.peso ?? linea?.pesoKg);
  if (Number.isFinite(impresos) && impresos > 0) return { kilos: impresos, cantidadEnKilos: false };
  const cantidad = Number(linea?.cantidad);
  if (!producto || !Number.isFinite(cantidad) || cantidad <= 0) return { kilos: null, cantidadEnKilos: false };
  if (seRecibeEnKilos(producto)) return { kilos: laCantidadDaElKilo({ linea, producto, cantidad }) ? cantidad : null, cantidadEnKilos: false };
  if (!esProductoFiambre(producto) || !elDepositoCuentaPorKilo(producto)) {
    return { kilos: null, cantidadEnKilos: false };
  }
  return { kilos: cantidad, cantidadEnKilos: true };
}

/** ¿Lo que cobra el renglón por cada uno es el precio de un kilo? */
function laCantidadDaElKilo({ linea, producto, cantidad }) {
  if (!Number.isInteger(cantidad)) return true;
  const importe = Number(linea?.costoFinalRenglon ?? linea?.costoFinal);
  const costo = Number(producto.precio_costo);
  if (!(importe > 0) || !(costo > 0)) return false;
  return Math.abs(importe / cantidad / costo - 1) * 100 <= CAMBIO_PLAUSIBLE_PCT;
}

export function netoQueFacturaElProveedor({ linea, producto } = {}) {
  if (!producto) return { neto: null, porKilo: null, faltanKilos: false, sinProducto: true };

  const porKilo = elDepositoCuentaPorKilo(producto);
  const { kilos, cantidadEnKilos } = kilosQueFacturaElRenglon({ linea, producto });
  const cantidad = Number(linea?.cantidad);
  const hayKilos = kilos !== null;

  if (porKilo && !hayKilos) {
    // Los kilos se piden al recibir. No se cae a la cantidad: eso daría un
    // "precio por kilo" que en realidad es por pieza, y nada lo delataría.
    return { neto: null, porKilo: true, faltanKilos: true, sinProducto: false };
  }

  const divisor = porKilo ? kilos : cantidad;
  // Lo corregido manda sobre lo leído: si alguien —o la cuenta del papel—
  // arregló un dígito, el costo que se propone tiene que salir de ESE importe.
  const subtotal = Number(linea?.subtotalCorregido ?? linea?.subtotalImpreso);
  if (!Number.isFinite(divisor) || divisor <= 0) {
    // Sin cantidad no hay por cuánto dividir: el "renglón" es una unidad al
    // precio impreso, que es lo único que hay.
    const unitario = Number(linea?.netoUnitario);
    return {
      neto: Number.isFinite(unitario) ? unitario : null,
      porKilo,
      faltanKilos: false,
      sinProducto: false,
      subtotal: Number.isFinite(unitario) ? unitario : null,
      divisor: 1,
    };
  }
  if (!Number.isFinite(subtotal)) {
    // ── SIN IMPORTE IMPRESO, EL DIVISOR SIGUE SIENDO LA CANTIDAD ──────────
    //
    // El costo sale del costo final del renglón, que se divide por la cantidad
    // o los kilos: dividirlo por uno porque el papel no imprimió el importe
    // haría del renglón entero el costo de una unidad.
    const unitario = Number(linea?.netoUnitario);
    return {
      neto: Number.isFinite(unitario) ? unitario : null,
      porKilo,
      faltanKilos: false,
      sinProducto: false,
      subtotal: Number.isFinite(unitario) ? unitario * divisor : null,
      divisor,
      kilos: porKilo ? kilos : null,
      cantidadEnKilos: porKilo && cantidadEnKilos,
    };
  }
  // El subtotal y el divisor viajan aparte del cociente: el costo se arma POR
  // RENGLÓN —neto + IVA + percepciones, recién después dividido— y no desde el
  // neto unitario ya redondeado. Ver `costoUnitarioFinalCentavos`.
  return {
    neto: subtotal / divisor, porKilo, faltanKilos: false, sinProducto: false, subtotal, divisor,
    // Los kilos que factura y si la cantidad misma lo son: viajan a la fila de
    // la recepción, que rotula "kg" y estima piezas con ellos.
    kilos: porKilo ? kilos : null,
    cantidadEnKilos: porKilo && cantidadEnKilos,
  };
}

/**
 * Qué tan chico tiene que ser un precio, contra el costo de UNA unidad del
 * producto, para ser simbólico: menos del 1 %. Arcor #582: $1,362 y $0,855 por
 * display contra miles de pesos el display.
 */
export const PRECIO_SIMBOLICO_PCT = 1;

/**
 * ¿EL PAPEL LE PUSO A ESTE RENGLÓN UN PRECIO SIMBÓLICO, DE REGALO?
 *
 * Solo si el producto ya tiene un costo real: sin él no hay contra qué decir
 * que el precio es simbólico, y el del papel es el único que hay. Se compara
 * contra el costo de UNA unidad —el del catálogo dividido por su pack—, que es
 * el más chico posible: un precio que no llega al 1 % de eso no es un precio
 * de compra en ninguna lectura, ni por unidad ni por bulto.
 */
export function esPrecioSimbolico({ precioFinal, costoAnterior, factorPack } = {}) {
  const p = Number(precioFinal);
  const c = Number(costoAnterior);
  if (!Number.isFinite(p) || !Number.isFinite(c) || p <= 0 || c <= 0) return false;
  const f = Number(factorPack);
  const deUnaUnidad = c / (Number.isFinite(f) && f > 1 ? f : 1);
  return p < (deUnaUnidad * PRECIO_SIMBOLICO_PCT) / 100;
}

/**
 * EL COSTO DE LO QUE FACTURA EL RENGLÓN, CON TODO LO QUE EL PAPEL COBRA.
 *
 * El costo final del renglón —con sus impuestos según ese papel— más su parte
 * de los cargos del proveedor (en centavos, de `cargosDelPapel`), dividido por
 * la cantidad o los kilos. Es la regla de la recepción, y la usa también el
 * alta de un producto desde un renglón que no existe en el catálogo, para que
 * el costo que se precarga sea el mismo que la recepción le habría escrito.
 */
export function precioFinalDelRenglon({ costoFinalRenglon, cargoDeLaLinea = 0, divisor }) {
  return aPesos(
    costoUnitarioFinalCentavos({
      lineaCentavos: aCentavos(costoFinalRenglon) + (Number(cargoDeLaLinea) || 0),
      divisor,
    })
  );
}

const numeroONull = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function analizarPrecioDeLinea({
  linea,
  producto,
  proveedor,
  unidadElegida,
  /**
   * Cuántas unidades trae lo que este proveedor factura de este producto, tal
   * como quedó confirmado en su vínculo (`ProductoCodigoProveedor.
   * unidadesPorPresentacion`). Ver `unidadesGuardadasDeLaLinea`.
   */
  unidadesGuardadas = null,
  /**
   * El pack que propuso la IA para este renglón, solo si su propuesta ya cerró
   * con los números y apunta a este producto (`propuestaIa.js`). Decide como
   * lo confirmado: solo si el precio lo explica.
   */
  packPropuesto = null,
  /** La variación normal del proveedor; sin receta, la de siempre. */
  variacionPct = null,
  /**
   * ── LO QUE LE TOCA A ESTE RENGLÓN DE LOS CARGOS DEL PROVEEDOR ───────────
   *
   * En centavos, tal como lo devuelve `cargosDelPapel` (`cargos.js`): su parte
   * del flete o del servicio logístico, en proporción a su costo final.
   *
   * Entra por parámetro porque el reparto es del COMPROBANTE ENTERO: hace falta
   * el costo de todos los renglones para saber qué proporción le toca a uno.
   * En cero por omisión: un papel sin cargos da el costo final solo.
   */
  cargoDeLaLinea = 0,
} = {}) {
  if (!producto) return null;

  // 1. Por cuánto se divide: lo decide EL PRODUCTO.
  const base = netoQueFacturaElProveedor({ linea, producto });

  // ── FALTAN LOS KILOS: NO HAY PRECIO, Y SE DICE ──────────────────────────
  //
  // Un producto por kilo cuyo papel no trae kilos no tiene precio todavía, y
  // los kilos se piden al recibir. Devolver un número igual —dividiendo por las
  // piezas— sería un "precio por kilo" que en realidad es por pieza, y nada lo
  // delataría río abajo: entraría al catálogo como costo y se compararía contra
  // el costo por kilo de ayer.
  if (base.faltanKilos) {
    return {
      precioFinal: null,
      costoAnterior: Number(producto.precio_costo ?? 0),
      precioAEscribir: null,
      faltanKilos: true,
      porKilo: true,
      unidad: null,
      clasificacion: null,
      decision: null,
    };
  }

  const costoAnterior = Number(producto.precio_costo ?? 0);

  // ── LA LECTURA INTERPRETADA TRAE EL COSTO DEL RENGLÓN ──────────────────
  //
  // El modelo leyó el papel entero y dio lo que cuesta el renglón con todo
  // adentro según ESE papel (`lector/lecturaInterpretada.js`); la suma de esos
  // costos contra el total impreso ya la controló la puerta. Acá no se vuelve a
  // armar con reglas de formato: se divide por los kilos o por la cantidad —lo
  // decide el producto— y siguen las reglas de negocio de siempre.
  const costoFinalDelRenglon = numeroONull(linea?.costoFinalRenglon ?? linea?.costoFinal);

  // ── SIN COSTO FINAL NO HAY PRECIO ──────────────────────────────────────
  //
  // Dos casos, y en ninguno se arma un costo con reglas de formato —eso es
  // exactamente lo que la lectura interpretada vino a sacar: Secco #256 con la
  // receta genérica sumándole un 21 % que el papel ya traía—:
  //   · el modelo no dio el costo de este renglón: la puerta ya marcó el papel
  //     como mal leído;
  //   · es una lectura de ANTES de la interpretada (2026-10-10), que no guardó
  //     costos finales: se vuelve a leer y pasa por la interpretada. Las ya
  //     recibidas no se tocan: su costo ya está escrito.
  if (costoFinalDelRenglon === null) {
    return {
      precioFinal: null,
      costoAnterior,
      precioAEscribir: null,
      faltanKilos: false,
      sinCostoDelPapel: true,
      // Una lectura vieja se distingue de un costo que el modelo no dio: la
      // pantalla le dice a la persona que la vuelva a leer.
      lecturaAnterior: linea?.lecturaAnterior === true,
      porKilo: base.porKilo,
      kilos: base.kilos ?? null,
      unidad: null,
      clasificacion: null,
      decision: null,
    };
  }

  // ── EL RENGLÓN BONIFICADO NO PROPONE COSTO ─────────────────────────────
  //
  // Descuento del 100 %: un renglón regalado cuesta cero. La mercadería entra
  // al stock, pero un costo de cero escrito en el producto le rompería el
  // margen: conserva el que tenía, y la línea dice "bonificado". Sin precio no
  // hay unidad que deducir ni diferencia que clasificar.
  if (costoFinalDelRenglon === 0) {
    return {
      precioFinal: null,
      costoAnterior,
      precioAEscribir: null,
      faltanKilos: false,
      bonificado: true,
      porKilo: base.porKilo,
      // Un bonificado de peso variable entra igual al stock, en kilos.
      cantidadEnKilos: base.cantidadEnKilos === true,
      kilos: base.kilos ?? null,
      pesoPorPiezaKg: base.cantidadEnKilos ? pesoPorPieza(producto) : null,
      unidad: null,
      clasificacion: null,
      decision: null,
    };
  }

  // ── EL PRECIO FINAL LLEVA TODO LO QUE EL PAPEL COBRA ──────────────────
  //
  // El costo final del renglón —con todo adentro según ESE papel— más su parte
  // de los cargos del proveedor (flete, servicio logístico: `cargos.js`, regla
  // de Emanuel del 2026-10-08: el costo lleva todo lo de la boleta), y recién
  // después dividido por los kilos o la cantidad, que decidió el producto en
  // `netoQueFacturaElProveedor`.
  const precioFinal = precioFinalDelRenglon({ costoFinalRenglon: costoFinalDelRenglon, cargoDeLaLinea, divisor: base.divisor });

  // ── EL REGALO A PRECIO SIMBÓLICO TAMPOCO PROPONE COSTO (Arcor #582) ────
  //
  // «HW MOGUL EXT. MASTI CONFITADOS 16x30g 1 DI a 1,362» y «HW MOGUL MINI
  // GUSANITOS 10x50G 12 DI a 0,855»: Arcor factura el regalo a un precio
  // simbólico. Regla de Emanuel: entra al stock, pero si el producto ya tiene
  // un costo real no lo toca, y la hoja no propone bajarlo a $1. Es el camino
  // del bonificado, con la marca de que el papel sí le puso un precio.
  if (esPrecioSimbolico({ precioFinal, costoAnterior, factorPack: producto.factor_pack })) {
    return {
      // Sin precio final, como el bonificado: con $1,36 acá la tarjeta lo
      // comparaba contra el ERP ("+99,8 %") y la hoja ofrecía aceptarlo.
      precioFinal: null,
      // El del papel, solo para mostrar: nunca se escribe.
      precioDelRegalo: precioFinal,
      costoAnterior,
      precioAEscribir: null,
      faltanKilos: false,
      bonificado: true,
      precioSimbolico: true,
      porKilo: base.porKilo,
      cantidadEnKilos: base.cantidadEnKilos === true,
      kilos: base.kilos ?? null,
      pesoPorPiezaKg: base.cantidadEnKilos ? pesoPorPieza(producto) : null,
      unidad: null,
      clasificacion: null,
      decision: null,
    };
  }
  const factorPack = producto.factor_pack;
  const cantidad = Number(linea?.cantidad);

  // ── LA CANTIDAD SON KILOS: NO HAY BULTO NI PACK QUE DEDUCIR ─────────────
  //
  // El precio ya es POR KILO —subtotal ÷ kilos— y el costo del catálogo de un
  // producto que el depósito cuenta por kilo también: se comparan directo, con
  // la misma frontera de siempre. Deducir si 10,94 son unidades o bultos sería
  // preguntarle al cociente algo que no tiene sentido sobre un peso.
  if (base.cantidadEnKilos) {
    const clasificacion = clasificarDiferenciaCosto({
      costoAnterior,
      costoNuevo: precioFinal,
      umbrales: umbralesDelProveedor(proveedor),
    });
    return {
      precioFinal,
      costoAnterior,
      precioAEscribir: precioFinal,
      faltanKilos: false,
      porKilo: true,
      cantidadEnKilos: true,
      kilos: base.kilos,
      // El puente entre lo pedido en piezas y lo facturado en kilos. El de la
      // biblioteca —`pesoPorPieza`—, no uno parecido.
      pesoPorPiezaKg: pesoPorPieza(producto),
      unidad: null,
      clasificacion,
      decision: decisionDePrecio({ clasificacion, costoAnterior, costoNuevo: precioFinal }),
    };
  }

  // ── EL FIAMBRE QUE EL DEPÓSITO CUENTA POR PIEZA: SE COMPARA EN PIEZAS ──
  //
  // Mortadela Paladini, pedido 530 (2026-11-07): el catálogo guarda el kilo
  // ($8.888,89) y el depósito cuenta piezas de 4,5 kg. Comparado contra el
  // kilo, $41.330,09 la pieza era un +365 % que ninguna escala explicaba; y una
  // vez aceptado, el cierre escribía la pieza como si fuera el kilo. En la
  // unidad del depósito —la ficha manda, regla de Emanuel— es +3,3 %.
  //
  // Se prueban las dos lecturas —por pieza y por kilo— y gana la de menor
  // diferencia (`elegirLecturaDelFiambre`, el mismo criterio que los packs).
  // Lo que viaja es el precio de UNA PIEZA y el costo de una pieza: la hoja,
  // la tarjeta y la ruta de aceptar comparan pieza contra pieza, y el cierre lo
  // vuelve al kilo antes de escribir (`costoDelDepositoEnLaUnidadDelCatalogo`).
  const costoPorPieza = costoDelCatalogoEnLaUnidadDelDeposito({ base: producto, costo: costoAnterior });
  if (esProductoFiambre(producto) && !base.porKilo && costoPorPieza !== null && costoPorPieza !== costoAnterior) {
    return lecturaDelFiambrePorPieza({
      precioFinal,
      costoPorPieza,
      pesoPorPiezaKg: Number(producto.pesoReferenciaKg),
      unidadElegida,
      variacionPct,
      proveedor,
      cantidad,
    });
  }

  // 2. ¿Por unidad, por un pack intermedio o por bulto? El texto impreso
  //    confirma un pack; lo ya confirmado en el vínculo del proveedor, si el
  //    precio lo sigue explicando, decide sin volver a preguntar.
  const deducido = deducirUnidad({
    costoAnteriorFinal: costoAnterior,
    precioFacturaFinal: precioFinal,
    factorPack,
    descripcion: linea?.textoCrudo ?? linea?.descripcion ?? null,
    unidadesGuardadas,
    enQueViene: linea?.enQueViene ?? null,
    packPropuesto,
    // Gana la lectura que deja menos diferencia contra tu costo (Emanuel,
    // 2026-11-07), con la variación del proveedor.
    variacionPct,
    // Para la caja de varios bultos que sale del precio (DAB #1104): tiene que
    // cerrar contra el subtotal impreso. Solo si el renglón se divide por su
    // cantidad; por kilos no hay caja.
    ...(!base.porKilo && base.divisor === cantidad && Number.isFinite(base.subtotal)
      ? { cantidad, subtotalCentavos: Math.round(base.subtotal * 100) }
      : {}),
  });
  // Si una persona eligió, esa manda: eligió mirando la factura, que es más de
  // lo que puede hacer el cociente.
  const elegidaValida = unidadElegida === UNIDAD.POR_UNIDAD || unidadElegida === UNIDAD.POR_BULTO;
  // ── O UN PACK, ELEGIDO EN LA PREGUNTA DE CORREGIR (2026-11-07) ────────
  //
  // "PACK_6": cuando ninguna lectura gana clara, Corregir pregunta entre las
  // lecturas con nombre —por unidad, por el bulto, por el pack del papel— y la
  // elegida queda en el renglón (`unidadElegida`). Por unidad y por bulto son
  // las de siempre; el pack del papel se guarda con su número.
  const packElegido = /^PACK_(\d+)$/.exec(String(unidadElegida ?? ""));
  const kElegido = packElegido ? Number(packElegido[1]) : null;
  const veredicto = elegidaValida
    ? {
        ...deducido,
        unidad: unidadElegida,
        unidadesPorFacturada: unidadElegida === UNIDAD.POR_UNIDAD ? 1 : Number(factorPack) || deducido.unidadesPorFacturada,
        requiereDecision: false,
        elegidaAMano: true,
      }
    : kElegido > 1
      ? { ...deducido, unidad: UNIDAD.POR_PRESENTACION, unidadesPorFacturada: kElegido, requiereDecision: false, elegidaAMano: true }
      : deducido;

  const lecturas = lecturasPosibles({
    cantidad,
    precioFinal,
    factorPack,
    unidadesPorFacturada: veredicto.unidadesPorFacturada,
    posibles: veredicto.posibles,
    // El costo del bulto sale del renglón entero, redondeado una vez (DYSSA
    // #893). Solo si el renglón se divide por su cantidad: por kilos, los
    // bultos no salen de la cantidad y queda la cuenta desde el precio.
    lineaCentavos:
      !base.porKilo && base.divisor === cantidad && costoFinalDelRenglon !== null
        ? aCentavos(costoFinalDelRenglon) + (Number(cargoDeLaLinea) || 0)
        : null,
  });

  // 3. Qué precio se escribiría: el del BULTO del catálogo, según la lectura
  //    elegida. Por bulto —o sin lectura— el precio entra tal cual.
  const elegida = lecturaElegida({ ...veredicto, lecturas });
  const precioAEscribir = elegida ? elegida.costoPorBulto : precioFinal;

  // 4. Cómo clasifica esa diferencia. Se reusa la frontera que ya gobierna la
  //    recepción: acá no hay ningún umbral nuevo.
  const clasificacion = clasificarDiferenciaCosto({
    costoAnterior,
    costoNuevo: precioAEscribir,
    umbrales: umbralesDelProveedor(proveedor),
  });

  // 5. Qué se le ofrece a quien mira.
  const decision = decisionDePrecio({ clasificacion, costoAnterior, costoNuevo: precioAEscribir });

  return {
    precioFinal,
    costoAnterior,
    precioAEscribir,
    faltanKilos: false,
    // POR KILO O POR PIEZA, dicho por el producto. Viaja para que la pantalla
    // pueda rotular el precio sin volver a deducirlo del papel. Y los kilos que
    // trae, si va por kilo: los de su columna.
    porKilo: base.porKilo,
    kilos: base.kilos ?? null,
    unidad: {
      ...veredicto,
      precioFinal,
      lecturas,
      explicacion: explicarVeredicto({ veredicto, cantidad, precioFinal, factorPack, proveedor: proveedor?.nombre }),
    },
    clasificacion,
    decision,
  };
}

const pctDicho = (d) => `${d >= 0 ? "+" : "−"}${Math.abs(d).toFixed(1).replace(".", ",")} %`;
const decirLecturaDelFiambre = (l) =>
  `${l.lectura === LECTURA_FIAMBRE.POR_PIEZA ? "por pieza" : "por kilo"} (${pctDicho(l.diferenciaPct)})`;

/**
 * LA LECTURA DE UN FIAMBRE QUE EL DEPÓSITO CUENTA POR PIEZA, con la forma de
 * siempre de `analizarPrecioDeLinea`. Todo en el precio de UNA PIEZA.
 *
 * Gana la lectura de menor diferencia; si alguien eligió en la hoja, manda la
 * elegida —"Por pieza" se guarda como POR_BULTO (la pieza es lo que el depósito
 * cuenta entero) y "Por kilo" como POR_UNIDAD—. Sin ganadora ni elección, se
 * pregunta con las dos lecturas y sus números, y no hay precio que aceptar.
 */
function lecturaDelFiambrePorPieza({ precioFinal, costoPorPieza, pesoPorPiezaKg, unidadElegida, variacionPct, proveedor, cantidad }) {
  const eleccion = elegirLecturaDelFiambre({ precioFinal, costoPorPieza, pesoPorPiezaKg, variacionPct });
  const elegidaAMano =
    unidadElegida === UNIDAD.POR_BULTO
      ? LECTURA_FIAMBRE.POR_PIEZA
      : unidadElegida === UNIDAD.POR_UNIDAD
        ? LECTURA_FIAMBRE.POR_KILO
        : null;
  const lectura = elegidaAMano
    ? eleccion.lecturas.find((l) => l.lectura === elegidaAMano) ?? null
    : eleccion.ganadora;
  const decirTodas = eleccion.lecturas.map(decirLecturaDelFiambre).join(", ");

  const unidad = lectura
    ? {
        unidad: UNIDAD.POR_BULTO,
        requiereDecision: false,
        elegidaAMano: elegidaAMano !== null,
        lecturaDelFiambre: lectura.lectura,
        porque: elegidaAMano
          ? `Elegido en la hoja: ${decirLecturaDelFiambre(lectura)}.`
          : `Gana la lectura que deja menos diferencia contra tu costo: ${decirTodas}.`,
        texto:
          lectura.lectura === LECTURA_FIAMBRE.POR_PIEZA
            ? "La factura cobra la pieza, igual que el depósito. El precio entra tal cual."
            : `La factura cobra el kilo. La pieza de ${limpioKg(pesoPorPiezaKg)} kg sale de multiplicar por su peso.`,
      }
    : {
        unidad: UNIDAD.NO_SE_PUEDE_DECIDIR,
        requiereDecision: true,
        porque: `Ninguna lectura gana clara: ${decirTodas}. Elegí en qué viene.`,
        texto: TEXTO_ELEGIR_LECTURA,
      };
  // Sin lectura elegida no hay precio por pieza: se muestra el del papel tal
  // cual, como en un pack que pregunta, y la escala sin saber frena el aceptar.
  const precioAEscribir = lectura ? Math.round(lectura.papelPorPieza * 100) / 100 : precioFinal;
  const clasificacion = clasificarDiferenciaCosto({
    costoAnterior: costoPorPieza,
    costoNuevo: precioAEscribir,
    umbrales: umbralesDelProveedor(proveedor),
  });
  return {
    precioFinal,
    costoAnterior: costoPorPieza,
    precioAEscribir,
    faltanKilos: false,
    porKilo: false,
    // El peso de la pieza viaja con la fila: la hoja dice con él cuánto queda
    // el kilo que se va a escribir.
    pesoPorPiezaKg,
    unidad: {
      ...unidad,
      fiambrePorPieza: true,
      pesoPorPiezaKg,
      lecturasCandidatas: eleccion.lecturas,
      precioFinal,
      lecturas: lecturasPosibles({ cantidad, precioFinal: precioAEscribir, factorPack: null }),
      explicacion: null,
    },
    clasificacion,
    decision: decisionDePrecio({ clasificacion, costoAnterior: costoPorPieza, costoNuevo: precioAEscribir }),
  };
}

const limpioKg = (n) => String(Number(n)).replace(".", ",");
