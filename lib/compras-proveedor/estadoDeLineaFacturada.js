// EL ESTADO DE UNA LÍNEA DE FACTURA CONTRA LA LÍNEA DEL PEDIDO.
//
// ── DE DÓNDE SALE ─────────────────────────────────────────────────────────
//
// De `lib/transferencias/controlFisico.js`, que hace lo mismo para la recepción
// de una transferencia: estados derivados de comparar lo esperado contra lo que
// llegó, y un predicado por filtro. Ese módulo es lógica pura sobre un par de
// números y por eso se pudo adaptar en vez de escribir uno nuevo.
//
// Lo que cambia son dos cosas, y las dos importan:
//
//   1. EL VOCABULARIO. Allá el universo es "el remito" y acá es "la factura".
//      Un remito interno lo escribe el depósito y nunca trae un producto que no
//      se pidió; una factura sí, y seguido.
//
//   2. EL EJE DEL PRECIO. Una transferencia se mueve entre dos locales del
//      mismo grupo y el precio ya está fijado: su recepción solo cuenta bultos.
//      Una factura puede traer el mismo producto a otro precio, y eso es una
//      diferencia tan revisable como que falte una caja. Por eso acá una línea
//      puede estar para revisar SIN que la cantidad difiera.
//
// ── POR QUÉ NO HAY "PENDIENTE" NI "REVISADO" ──────────────────────────────
//
// En transferencias los hay porque existe `revisadoEnRecepcion`: una columna que
// alguien marca al contar. En compras no existe esa marca y esta tanda no la
// agrega — agregarla sería decidir que recibir un pedido es un control físico
// línea por línea, que es justamente lo que la tanda siguiente va a discutir
// cuando toque las validaciones del cierre.
//
// Así que los estados salen ENTEROS de comparar, y son los cuatro casos que el
// diseño nombra: coincide, cambió el precio, vino menos, no estaba en el pedido.
//
// Módulo puro: sin React y sin Prisma.

import { DECISION_DE_PRECIO, decisionVigente, mismoPrecio, seAceptoYYaNoVale } from "@/lib/compras-proveedor/decisionDePrecio";
import { costoQueProponeElPapel } from "@/lib/compras-proveedor/costoConRegalo";
import { formatearMoneda } from "@/lib/moneda";
import { decisionDeCostoSugerida, VARIACION_POR_DEFECTO } from "@/lib/compras-proveedor/decisionDeCostoSugerida";
import { lecturaElegida, CAMBIO_PLAUSIBLE_PCT } from "@/lib/compras-proveedor/comprobante/unidadPorPrecio";
import { bultosYSueltas, cantidadEnUnidades, comoViene, unidadDelBulto } from "@/lib/unidades/reglaDeUnidades";
import { cantidadPorCajaEnNombre } from "@/lib/proveedores/listas/lectura/numeroDeLista";

/**
 * Bultos de la fila a unidades, con la pieza única (tanda 13). La ficha que lee
 * es la del factor de la fila, que es con el que esto contaba a mano: un factor
 * mayor que 1 es un pack para la lectora, y multiplica por él. La usa también
 * la hoja de Corregir, para contar lo mismo que la tarjeta.
 */
/**
 * EL BULTO DE LA FILA, LEÍDO POR LA PIEZA ÚNICA (tanda 16).
 *
 * La fila trae `factorPack` crudo de la ficha, y `esFiambre`, que es exactamente
 * `modoCompraProveedor === "UNIDAD"` (`analisisDeComprobante`). Con los dos, la
 * lectora contesta como para la ficha: un pack da su factor; algo que se compra
 * por unidad —el MANI CON CASCARA X2KG, factor 2— no tiene bulto y da 1. Lo usan
 * el precio de una unidad y el control de cantidad contra precio de la hoja.
 */
export function bultoDeLaFila(fila) {
  return comoViene({ factor_pack: fila?.factorPack, modoCompraProveedor: fila?.esFiambre === true ? "UNIDAD" : null }).factor;
}

export const enUnidadesDeLaFila = (cantidad, factor) =>
  cantidadEnUnidades({ cantidad, unidad: "BULTO", base: { factor_pack: factor } });

/**
 * Lo que dice la tarjeta mientras falta elegir en qué viene lo facturado: no
 * hay una lectura que gane clara (`elegirLectura`) y se pregunta en Corregir.
 * Reemplaza al "No se puede saber en qué viene: revisá la cantidad." que
 * frenaba (Emanuel, 2026-11-07): ni porcentaje ni costo, pero sin freno.
 */
export const TEXTO_ELEGI_EN_QUE_VIENE = "Elegí en qué viene.";

/**
 * Lo que dice cuando la cantidad y el precio de la tarjeta no dan el importe
 * que el papel dice para ese producto (`cuadraConElPapel`): un error del
 * sistema, que no se muestra como bueno ni propone costo.
 */
export const AVISO_NO_DA_EL_PAPEL =
  "La cantidad y el precio no dan el importe del papel: revisá la cantidad.";

/**
 * Lo que dice la pantalla de un producto cuyo papel puede haberse leído corrido
 * una fila (`comprobante/filasCorridas.js`, Mauro #298).
 */
export const AVISO_PAPEL_CORRIDO =
  "Puede que el papel se haya leído corrido: este producto puede tener la cantidad y el precio " +
  "de su vecino. Revisalo contra la foto. Mientras tanto no se propone su costo.";

/** Sin línea del pedido no hay costo propio: ni se compara ni se decide el precio. */
export const AVISO_NO_ESTA_EN_EL_PEDIDO =
  "Este producto no está en el pedido, así que no hay costo tuyo contra el cual compararlo.";

/**
 * ¿EL RENGLÓN DEL PAPEL ESTÁ VINCULADO A UN PRODUCTO QUE NO ESTÁ EN EL PEDIDO?
 * (Globo Rojo, BICARBONATO, 2026-11-15).
 *
 * Lo contado se anota en la línea del pedido y el cierre entra al stock solo
 * lo que tiene una (`recibir/[id]`). Decisión de Emanuel: lo que vino en el
 * papel sin estar pedido TIENE que poder entrar, así que "Revisado y seguir"
 * le agrega la línea al pedido —la ruta de "Agregar producto extra"— y guarda
 * como cualquier otro renglón.
 *
 * Sin producto vinculado no aplica: esa hoja abre directo en el selector, que
 * es donde se elige o se crea el producto.
 */
export function faltaLaLineaDelPedido(fila) {
  return (
    fila?.sinPapel !== true &&
    fila?.lineaId != null &&
    fila?.productoLocalId != null &&
    fila?.pedidoDetalleId == null
  );
}

/** Los estados de una línea. De acá salen la caja de la derecha y los filtros. */
/**
 * LA CANTIDAD DE LA FACTURA, EN LA ESCALA EN QUE SE PIDIÓ.
 *
 * ── EL DEFECTO QUE LA TRAJO ───────────────────────────────────────────────
 *
 * El papel de Mauro dice "80 · PHILIPS MORRIS 10 · $3.360". Los 80 son
 * UNIDADES: son 8 packs de 10, que es exactamente lo que se pidió. La pantalla
 * comparaba 80 contra 8 y decía "sobra 72".
 *
 * El PRECIO ya se comparaba bien —`precioDeLinea` deduce la escala y convierte
 * antes—, y por eso el síntoma era confuso: el precio decía −2,9 % (una baja
 * real del precio del pack) mientras la cantidad decía que sobraban 72.
 *
 * ── Y EL NÚMERO YA ESTABA CALCULADO ───────────────────────────────────────
 *
 * `deducirUnidad` no solo decide la escala: deja las dos lecturas posibles con
 * sus números hechos, y la elegida ya trae `bultos`. O sea que no hay nada que
 * dividir acá: se lee el resultado de la deducción que ya corrió, que es la
 * misma del módulo de listas con su umbral del 35 % y su zona ambigua.
 *
 * Con la zona ambigua —`requiereDecision`— NO se convierte: la escala está en
 * duda y elegir una sería adivinar. La línea se muestra como está y la pantalla
 * pide la decisión, igual que hace listas.
 */
export function cantidadEnEscalaDelPedido(fila) {
  // Lo que solo se recibe en kilos: si el papel los trae en su columna, son ésos
  // y no las piezas (2026-12-31).
  if (fila?.recibeEnKilos === true && num(fila.peso) > 0) return num(fila.peso);
  const cruda = Number(fila?.cantidad);
  const u = fila?.unidad;
  if (!u || u.requiereDecision) return Number.isFinite(cruda) ? cruda : null;
  // La lectura elegida, con la MISMA función que decide el precio: con un pack
  // intermedio —8 packs de 6 en una plancha de 24— son 2 bultos, no 8.
  const bultos = Number(lecturaElegida(u)?.bultos);
  if (Number.isFinite(bultos)) return bultos;
  return Number.isFinite(cruda) ? cruda : null;
}

/**
 * ¿LA CANTIDAD QUEDÓ CONTADA EN BULTOS?
 *
 * Los DOS rótulos de la tarjeta cuelgan de esta pregunta —el de la cantidad y
 * el de los precios— y tienen que contestarla igual o la tarjeta se contradice
 * sola. Medido en el #242: la manteca llegó a decir "1 u" arriba y
 * "$90.481,20 / pack" abajo, sobre el mismo renglón.
 *
 * Espeja las ramas de `cantidadEnEscalaDelPedido`, que es quien convirtió el
 * número: si hay un veredicto de la factura y no requiere decisión, esa función
 * devuelve BULTOS; si no, deja la cantidad cruda, que está en la unidad de la
 * línea del pedido.
 */
export function quedoEnBultos(fila) {
  const veredicto = fila?.unidad;
  if (veredicto && !veredicto.requiereDecision) {
    if (num(lecturaElegida(veredicto)?.bultos) !== null) return true;
  }
  return fila?.unidadPedido === "BULTO";
}

/**
 * LO QUE DICE LA FACTURA, EN UNIDADES FÍSICAS.
 *
 * La cantidad en la escala del pedido —ya convertida por la lectura del
 * precio— por el factor del bulto cuando quedó en bultos. El Gancia de DYSSA:
 * 8 packs de 6 son 2 bultos de 24, o sea 48. Es la misma cuenta que hace la
 * franja "Entra al stock" de la hoja con lo que ofrece.
 */
/**
 * LO CONTADO, EN LA ESCALA EN QUE HOY SE MUESTRA: `{ completos, sueltas }`, o null.
 *
 * ── LA MISMA CANTIDAD FÍSICA, NUNCA EL MISMO NÚMERO ───────────────────────
 *
 * Pablo #337, Santa Julia (2026-10-26): se cargaron 5 en "Bultos de 6" —30
 * botellas—. Cuando el producto pasó a mostrarse en unidades, la hoja arrancó
 * con el 5 en "Unidades": 5 botellas y 25 de faltante. El 5 estaba guardado en
 * `cantidadRecibida`, que solo vale en la escala de cuando se guardó; lo que
 * no depende de la escala es `unidadesFisicas` —30—, que la hoja guarda al lado.
 *
 * Así que lo contado se rearma desde las unidades físicas, en la escala que la
 * fila tiene HOY (`quedoEnBultos`): 30 en bultos de 6 son 5 completos; 30 en
 * unidades son 30. Y al revés, 30 unidades que pasan a bultos de 6 son 5. Lo
 * que no completa un bulto queda como sueltas. Null si no hay unidades físicas
 * guardadas —se usa lo de siempre— o si el producto se cuenta en kilos.
 */
export function contadoEnLaEscala(fila) {
  const fisicas = num(fila?.unidadesFisicas);
  if (fisicas === null || fila?.cantidadEnKilos === true || fila?.porKilo === true) return null;
  const factor = num(fila?.factorPack);
  // La partición con piso de la pieza (tanda 17): la misma cuenta que se
  // hacía acá, ahora en un solo lugar (`bultosYSueltas`).
  return bultosYSueltas({ unidades: fisicas, factor: quedoEnBultos(fila) ? factor : null });
}

/**
 * CON QUÉ ARRANCA "CUÁNTO ENTRÓ" AL ABRIR CORREGIR: `{ completos, sueltas }`, o
 * null para arrancar VACÍO.
 *
 * ── LO QUE DICE EL PAPEL, NO LO PEDIDO (Mauro, 2026-11-06) ────────────────
 *
 * Boleta de cigarrillos: el renglón "MARLBORO 20 XL FUXI UVA" decía 10
 * unidades (1 bulto de 10) y la hoja abría con "Bultos de 10: 6", lo pedido de
 * la línea del pedido a la que estaba atado. Si nadie lo miraba, entraban 6
 * bultos. Ese 6 estaba guardado en la LÍNEA DEL PEDIDO —otro renglón del mismo
 * papel la había contado— y no era un conteo de este renglón.
 *
 * Así que lo contado vale solo si una persona revisó ESTE renglón (`revisada`:
 * guardar Corregir lo marca). Si no, arranca con lo que dice el papel pasado a
 * bultos y sueltas con el factor del producto: 10 u en bultos de 10 son 1 y 0.
 * Si el papel no se puede convertir con certeza —la deducción no decidió la
 * unidad, o no hay cantidad— arranca vacío: un vacío no se cierra sin que
 * alguien lo complete.
 *
 * Sin papel no cambia nada: lo que entra es lo contado, y si no, lo pedido
 * (Mauro, 2026-10-26).
 *
 * `unidadesQueCierran`: la única lectura que cierra con el importe del papel,
 * si no es la de la factura (`laCantidadQueCierraConElPapel`, Globo Rojo,
 * BICARBONATO, 2026-11-15). Reemplaza solo lo que dice la factura: lo que una
 * persona contó sigue mandando.
 */
export function cuantoEntroAlAbrir(fila, { unidadesQueCierran = null } = {}) {
  const contado = () => {
    const enLaEscala = contadoEnLaEscala(fila);
    if (enLaEscala) return enLaEscala;
    const recibida = num(fila?.cantidadRecibida);
    if (recibida === null) return null;
    return { completos: recibida, sueltas: num(fila?.unidadesSueltas) ?? 0 };
  };
  if (fila?.sinPapel === true || fila?.revisada === true) {
    const c = contado();
    if (c) return c;
    if (fila?.sinPapel === true) return null;
  }
  if (fila?.unidad?.requiereDecision === true) return null;
  const unidades = num(unidadesQueCierran ?? unidadesFisicasDeLaFactura(fila));
  if (unidades === null || unidades < 0) return null;
  return bultosYSueltas({ unidades, factor: quedoEnBultos(fila) ? num(fila?.factorPack) : null });
}

/**
 * EL BULTO QUE DICE EL PAPEL, DE UN PRODUCTO QUE NO TIENE BULTO EN LA FICHA,
 * o null.
 *
 * Cheddar Feta Tonadita, pedido 564 (2026-11-09): la ficha lo tiene por unidad
 * —sin bulto— y el papel factura "3 bultos de 18". La tarjeta decía "54 u, el
 * papel dice 3 u" y el casillero "Bultos" arrancaba en 54. Lo que se coteja
 * contra la foto son los 3 bultos de 18; lo que entra al stock, las 54
 * unidades.
 *
 * Solo cuando la lectura del renglón lo dijo —un pack del papel ya decidido— y
 * las unidades completan bultos enteros: si no, se cuenta por unidad como
 * siempre.
 */
export function bultoDelPapelSinBultoEnLaFicha(fila) {
  const u = fila?.unidad;
  if (u?.unidad !== "POR_PRESENTACION" || u?.requiereDecision === true) return null;
  if (num(fila?.factorPack) > 1) return null;
  const k = num(u?.unidadesPorFacturada);
  if (!(Number.isInteger(k) && k > 1)) return null;
  const unidades = num(unidadesFisicasDeLaFactura(fila));
  if (unidades === null || unidades <= 0 || unidades % k !== 0) return null;
  return k;
}

/**
 * SIN FACTURA Y CON SUELTAS, TODO LO CONTADO EN UNIDADES, o null (2027-01-01).
 *
 * `cantidad` es solo el casillero de los bultos: con 2 bultos de 6 y 3 sueltas
 * la lista decía "2 PACK x6 · falta 1", y con 0 y 5, "0". Con sueltas lo contado
 * va siempre en bultos de la ficha, sea cual sea la unidad de la línea.
 */
export function unidadesConSueltas(fila) {
  const factor = num(fila?.factorPack);
  const sueltas = num(fila?.entra?.sueltas);
  if (fila?.sinPapel !== true || !(factor > 1) || !(sueltas > 0)) return null;
  return num(fila.entra.fisicas) || enUnidadesDeLaFila(num(fila.cantidad) ?? 0, factor) + sueltas;
}

export function unidadesFisicasDeLaFactura(fila) {
  const conSueltas = unidadesConSueltas(fila);
  if (conSueltas !== null) return conSueltas;
  // El fiambre de peso variable que viene en kilos: lo que dice la factura,
  // contado en piezas, es una ESTIMACIÓN —kilos ÷ peso por pieza—.
  if (fila?.cantidadEnKilos === true) return piezasEstimadasDeLaFactura(fila);
  const enEscala = num(cantidadEnEscalaDelPedido(fila));
  if (enEscala === null) return null;
  const factor = num(fila?.factorPack);
  // Bultos a unidades con la pieza única (tanda 13), con el factor de la fila.
  return quedoEnBultos(fila) && factor !== null && factor > 1 ? enUnidadesDeLaFila(enEscala, factor) : enEscala;
}

/**
 * LO QUE SE ESPERABA RECIBIR, EN UNIDADES FÍSICAS. Una sola cuenta.
 *
 * ── EL DEFECTO QUE LA TRAJO ───────────────────────────────────────────────
 *
 * Recepción de DYSSA #253, un pedido que nació de la factura. El Gancia se
 * sembró con la cantidad cruda del papel —8, en UNIDAD— antes de que la
 * deducción supiera leer el pack de 6. La hoja comparaba esas 8 contra las 48
 * que entran y pedía "Motivo de la diferencia" sobre un renglón exacto, y la
 * tarjeta comparaba 2 bultos contra 8 sin mirar la unidad del pedido: eran DOS
 * cuentas distintas de lo esperado, y ninguna pasaba por la conversión.
 *
 * Ahora las dos preguntan acá:
 *
 *   · en un pedido que NACIÓ DE LA FACTURA no hubo un pedido de una persona:
 *     lo esperado es lo que el papel dice, convertido igual que lo que entra.
 *     Por eso la #253 se ve bien tal como quedó en la base, sin rehacer nada;
 *   · en uno normal, lo pedido, en su unidad: bultos por el factor, o sueltas.
 */
export function unidadesFisicasEsperadas(fila) {
  if (fila?.nacidoDeFactura === true && fila?.sinPapel !== true) {
    const deLaFactura = unidadesFisicasDeLaFactura(fila);
    if (deLaFactura !== null) return deLaFactura;
  }
  const pedida = num(fila?.cantidadPedida);
  if (pedida === null) return null;
  const factor = num(fila?.factorPack);
  const enBultos = (fila?.unidadPedido ?? "BULTO") === "BULTO" && factor !== null && factor > 1;
  return enBultos ? enUnidadesDeLaFila(pedida, factor) : pedida;
}

/**
 * ── EL FIAMBRE DE PESO VARIABLE: SE PIDE POR PIEZA Y SE FACTURA POR KILO ──
 *
 * Regla de Emanuel (Das #255, 2026-10-10): la boleta trae los kilos que pesó
 * el proveedor, no cuántas piezas entraron. Contra lo pedido —en piezas— se
 * compara con una ESTIMACIÓN: kilos ÷ peso por pieza. El Salame Fela: 10,94 kg
 * ÷ 1,8 kg ≈ 6 piezas.
 *
 * Es una estimación y se dice como tal: con un peso que varía por definición,
 * una diferencia chica contra lo pedido no es una diferencia. Solo cuenta si se
 * aleja más que la variación normal del proveedor.
 *
 * Sin peso por pieza no hay estimación: null, y la línea no se compara en
 * cantidad. No se inventa.
 */
export function piezasEstimadasDeLaFactura(fila) {
  if (fila?.cantidadEnKilos !== true) return null;
  const kilos = num(fila?.peso);
  const porPieza = num(fila?.pesoPorPiezaKg);
  if (kilos === null || porPieza === null || porPieza <= 0) return null;
  return Math.round((kilos / porPieza) * 100) / 100;
}

/**
 * LAS PIEZAS QUE ALGUIEN CONTÓ, en el fiambre que viene en kilos. O null.
 *
 * Un `cantidadRecibida` IGUAL a los kilos del papel no es un conteo: es la
 * cantidad del papel copiada como si fueran piezas, que es como quedó la #255
 * antes de este arreglo —"10,94" en un salame que se cuenta por pieza—. Leerlo
 * como 10,94 piezas diría "sobran 5" sobre un renglón que llegó bien.
 */
export function piezasContadasDeLaFila(fila) {
  if (fila?.cantidadEnKilos !== true) return num(fila?.cantidadRecibida);
  const contadas = num(fila?.cantidadRecibida);
  if (contadas === null || contadas <= 0) return null;
  if (contadas === num(fila?.peso) || contadas === num(fila?.cantidad)) return null;
  return contadas;
}

/**
 * ¿Se aparta de lo esperado más que la variación normal del proveedor? Para lo
 * que pesa distinto cada vez: una diferencia chica no es una diferencia.
 */
export function seApartaDeLoNormal(fila, esperado, real) {
  const variacion = num(fila?.variacionNormalPct) ?? VARIACION_POR_DEFECTO;
  const desvio = esperado === 0 ? Infinity : Math.abs(real - esperado) / esperado;
  return desvio * 100 > variacion + 1e-9;
}

/**
 * ¿LAS PIEZAS QUE LLEGARON DIFIEREN DE LAS PEDIDAS?
 *
 * Con piezas CONTADAS —alguien las cargó— la comparación es exacta, como en
 * cualquier renglón. Sin contar, en el fiambre que viene en kilos, se compara
 * la estimación con la tolerancia de la variación normal del proveedor.
 *
 * @param piezasContadas lo que alguien cargó en el campo, o null
 * @returns `{ difiere, diferencia }` — `diferencia` en piezas, esperadas menos
 *          llegadas; 0 cuando la estimación cae adentro de la tolerancia.
 */
export function difiereDeLoPedido(fila, { piezasContadas = null } = {}) {
  const esperadas = unidadesFisicasEsperadas(fila);
  const contadas = num(piezasContadas);
  if (esperadas === null) return { difiere: false, diferencia: null };
  if (contadas !== null) {
    return { difiere: esperadas !== contadas, diferencia: esperadas - contadas };
  }
  if (fila?.cantidadEnKilos !== true) return { difiere: false, diferencia: null };
  const estimadas = piezasEstimadasDeLaFactura(fila);
  if (estimadas === null) return { difiere: false, diferencia: null };
  if (!seApartaDeLoNormal(fila, esperadas, estimadas)) return { difiere: false, diferencia: 0 };
  return { difiere: true, diferencia: Math.round((esperadas - estimadas) * 100) / 100 };
}

/** ¿La cantidad que se muestra salió de convertir la escala? */
export function cantidadFueConvertida(fila) {
  const cruda = Number(fila?.cantidad);
  const enEscala = cantidadEnEscalaDelPedido(fila);
  return Number.isFinite(cruda) && Number.isFinite(enEscala) && cruda !== enEscala;
}

export const ESTADO_LINEA = Object.freeze({
  /** Cantidad y precio coinciden con lo pedido. */
  COINCIDE: "coincide",
  /** La cantidad coincide pero el precio cambió. */
  PRECIO_DISTINTO: "precioDistinto",
  /** Vino menos de lo pedido. */
  FALTA: "falta",
  /** Vino más de lo pedido. */
  SOBRA: "sobra",
  /** El proveedor facturó algo que no estaba en el pedido. */
  NO_PEDIDO: "noPedido",
  /**
   * Todavía no se sabe QUÉ producto es.
   *
   * No es lo mismo que "no estaba en el pedido" y mezclarlos es un defecto
   * medido: sobre el comprobante 5, ONCE de quince líneas salían rotuladas "no
   * lo pediste" cuando lo que pasaba es que el vínculo no estaba resuelto. El
   * endpoint ya lo distingue —dice "Todavía no se sabe qué producto es"— y acá
   * se lo ignoraba. Una acusa al proveedor de facturar de más; la otra pide un
   * toque para elegir el producto.
   */
  SIN_VINCULAR: "sinVincular",
  /**
   * Un envase a precio simbólico —las botellas de cambio de Secco a $0,025—.
   * Suma al papel y no es un producto: no se vincula, no entra al stock y no
   * tiene precio que decidir. Ver `comprobante/envase.js`.
   */
  ENVASE: "envase",
});

/** ¿Esta fila es un renglón de envase? La pantalla los muestra aparte. */
export function esFilaDeEnvase(fila) {
  return fila?.envase === true;
}

/** Los filtros de la pantalla. Cada uno es un predicado sobre el estado. */
export const FILTRO = Object.freeze({
  TODOS: "todos",
  REVISAR: "revisar",
  COINCIDEN: "coinciden",
  SIN_VINCULAR: "sinVincular",
  NO_PEDIDOS: "noPedidos",
});

/**
 * UN NÚMERO QUE FALTA NO ES UN CERO.
 *
 * `Number(null)` da **0**, y es finito, así que la versión anterior convertía
 * "no hay precio" en "el precio es cero". Con eso, una línea sin costo del
 * pedido comparaba 22.500 contra 0 y decía que el precio había cambiado —y la
 * hoja preguntaba por un precio ofreciendo "Tenías $0,00"— cuando lo que pasaba
 * es que no había nada con qué comparar.
 *
 * Lo encontró el candado de esta tanda, y es la misma familia que el defecto
 * que la trajo: un dato ausente haciéndose pasar por un dato.
 */
const num = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * ¿El precio de la factura difiere del que tenía el pedido?
 *
 * Se compara contra el costo de la LÍNEA DEL PEDIDO y no contra el del
 * catálogo: es el precio al que se pidió, que es lo que alguien acordó. El del
 * catálogo pudo moverse por otra compra entre medio.
 *
 * La tolerancia es de un centavo y no cero: los dos números pasan por
 * conversiones de escala —de bulto a unidad y al revés— y una diferencia de
 * redondeo no es un precio nuevo. Vive en `decisionDePrecio` y se importa: la
 * decisión guardada tiene que usar EXACTAMENTE la misma, o la tarjeta diría "no
 * cambió" mientras la decisión dice "cambió".
 */
export function precioCambio(fila) {
  const factura = costoQueProponeElPapel(fila);
  const pedido = num(fila?.costoCatalogo);
  if (factura === null || pedido === null) return false;
  return !mismoPrecio(factura, pedido);
}

/**
 * ¿HAY DOS PRECIOS PARA COMPARAR? Y SI NO, CUÁL FALTA.
 *
 * ── EL DEFECTO QUE LA TRAJO ───────────────────────────────────────────────
 *
 * La hoja mostraba "El precio bajó 15,0 % · Tenías $26.460,00 · la factura trae
 * $22.500,00" con sus dos opciones, y abajo, en rojo: "El producto vinculado no
 * tiene costo ni bulto cargados, así que no hay con qué comparar". Las dos
 * cosas no pueden ser ciertas a la vez.
 *
 * El cartel era del servidor y miraba OTRA COSA que la pantalla: la columna
 * `productoLocalId` de la línea, que estaba vacía, mientras la comparación se
 * había hecho con el producto que resolvió el alias del proveedor. Medido sobre
 * la línea 112 del comprobante 5: `productoLocalId` en null, y el producto que
 * la pantalla usó —Philips 20 red común— con costo 26.460 y bulto de 10
 * cargados. El cartel no solo contradecía a la hoja: nombraba una causa falsa.
 *
 * Por eso esta pregunta vive acá, en una sola función, y la contestan los dos
 * lados sobre LOS MISMOS DOS NÚMEROS: el que la factura deja comparable y el
 * costo de la línea del pedido. Si los dos están, la hoja compara y la decisión
 * se puede guardar; si falta alguno, no hay opciones que ofrecer y se dice cuál
 * falta.
 */
export function motivoSinComparacion(fila) {
  // Mauro #298: los números de esta fila pueden ser los de su vecina
  // (`filasCorridas.js`). Compararlos sería proponer el costo de otro producto.
  if (fila?.corridaSospechada === true) return AVISO_PAPEL_CORRIDO;
  // Pablo #337: sin saber en qué viene, cualquier comparación es de otra
  // escala; y lo que se dice es lo que no cuadra de verdad (`loQueNoCuadra`).
  const noCuadra = loQueNoCuadra(fila);
  if (noCuadra) return noCuadra.texto;
  if (cuadraConElPapel(fila) === false) return AVISO_NO_DA_EL_PAPEL;
  // Secco #256: los precios salen de una lectura que no se pudo verificar.
  if (fila?.papelNoCierra === true) {
    return "El papel no cierra, así que no propone ningún costo.";
  }
  // Leído antes de la lectura interpretada (2026-10-10): no guardó el costo
  // final de cada renglón, y ya no se arma con la receta de formato.
  if (fila?.lecturaAnterior === true) {
    return "Este papel se leyó con el lector anterior: tocá «Leer de nuevo» en el comprobante para que proponga el costo.";
  }
  const factura = num(fila?.costoFactura);
  const propio = num(fila?.costoCatalogo);
  if (factura === null && fila?.faltanKilos === true) {
    // El producto se sabe; lo que no se sabe es cuánto pesó (2026-12-31).
    return fila.recibeEnKilos === true
      ? "Falta el peso por pieza en la ficha del producto: el papel no dice los kilos, así que no hay un precio por kilo para comparar."
      : "El papel no dice los kilos, así que no hay un precio por kilo para comparar.";
  }
  if (factura === null && propio === null) {
    return "Todavía no se sabe qué producto es ni a cuál del pedido va: no hay dos precios para comparar.";
  }
  if (factura === null) {
    return "Falta saber qué producto es, así que la factura no deja un precio comparable.";
  }
  if (propio === null) {
    return fila?.pedidoDetalleId == null
      ? AVISO_NO_ESTA_EN_EL_PEDIDO
      : "Este producto no tiene precio cargado en el pedido, así que no hay contra qué comparar.";
  }
  return null;
}

/** ¿Se puede comparar el precio de esta línea? */
export function sePuedeCompararElPrecio(fila) {
  return motivoSinComparacion(fila) === null;
}

/**
 * ¿HAY QUE PREGUNTAR POR EL PRECIO?
 *
 * Que el precio sea distinto es un HECHO; que haya que preguntarlo es otra
 * cosa, y son dos preguntas separadas a propósito. La diferencia entre lo que
 * factura el proveedor y el costo interno es la ganancia del depósito: es
 * estable, esperada, y vuelve igual en cada recepción. Una vez decidida, sigue
 * siendo una diferencia —la tarjeta la muestra— pero deja de ser algo a
 * resolver.
 */
export function hayQueDecidirElPrecio(fila) {
  return hayDiferenciaDePrecio(fila) && decisionVigente(fila) == null;
}

/**
 * ¿EL PAPEL VIENE MÁS BARATO, DENTRO DE LA VARIACIÓN NORMAL, Y NADIE DECIDIÓ?
 *
 * Emanuel, 2026-10-28: ahí la tarjeta ofrece "✓ Coincide" igual, y tocarlo es
 * la decisión "dejar el mío" —queda el precio más alto, que es lo que la hoja
 * ya trae marcado (`decisionDeCostoSugerida`)—. Arcor #362: nueve MOGUL 5 a
 * 7,3 % más baratos que el ERP con la variación de Arcor en 10 % pedían entrar
 * a Corregir uno por uno para contestar lo que ya venía contestado.
 *
 * Contra el MISMO costo propio contra el que decide la hoja
 * (`costoPropioParaDecidir`). Más caro, o fuera de la variación, sigue como
 * siempre: hay que entrar a Corregir.
 */
export function bajaQueDejaElTuyo(fila) {
  if (!hayQueDecidirElPrecio(fila)) return false;
  const pct = porcentajeDelPrecio(fila);
  if (pct === null || !(pct < 0)) return false;
  const variacion = num(fila?.variacionNormalPct) ?? VARIACION_POR_DEFECTO;
  return Math.abs(pct) <= variacion;
}

/**
 * ¿EL CATÁLOGO SE MOVIÓ DESPUÉS DEL PEDIDO, AUNQUE EL PAPEL COINCIDA CON LA
 * LÍNEA?
 *
 * La hoja compara el papel contra el costo de la línea del pedido, y el cierre
 * de la recepción, contra el costo maestro de HOY. Casi siempre son el mismo
 * número; cuando el catálogo cambió entre el pedido y la recepción —una lista
 * del proveedor, una corrección con el lápiz— no. Con papel y línea en 1.000 y
 * el catálogo en 1.300, la hoja decía "el precio es el mismo" y el cierre
 * frenaba: nadie tenía qué elegir para destrabarlo.
 *
 * Contesta con LA MISMA regla con la que frena el cierre —`decisionDeCostoSugerida`
 * con la variación del proveedor—, así que pregunta exactamente cuando el
 * cierre frenaría y no antes: dentro de la variación no hay nada que decidir.
 *
 * `costoMaestroHoy` llega en la misma unidad que `costoCatalogo`: los dos pasan
 * por `costoDelCatalogoEnLaUnidadDelDeposito` al armar la fila.
 */
export function elCatalogoSeMovio(fila, { variacionPct } = {}) {
  if (precioCambio(fila)) return false;
  const factura = costoQueProponeElPapel(fila);
  const maestro = num(fila?.costoMaestroHoy);
  if (factura === null || maestro === null) return false;
  if (!mismoPrecio(factura, maestro) && seAceptoYYaNoVale(fila)) return true;
  return decisionDeCostoSugerida({
    papel: factura,
    tuyo: maestro,
    variacionPct,
    factorPack: fila?.factorPack,
  }).exigeElegir;
}

/**
 * ¿ESTA FILA SOLO TIENE EL COSTO DE UN PAPEL, CUANDO LA ENTREGA TRAE VARIOS?
 * Falta leer un papel de la recepción, o el producto viene en varios papeles
 * con distinta escala y no se pudo juntar (`juntarElMismoProducto`). Regla de
 * Emanuel (vinos, 2026-11-11): ahí no se propone ningún costo.
 */
const sinCostoDeUnPapelSolo = (fila) => fila?.faltaLeerUnPapel === true || fila?.sinJuntar === true;

/**
 * ¿HAY UNA DIFERENCIA DE PRECIO QUE DECIDIR? La de siempre —el papel contra la
 * línea del pedido— o la del catálogo que se movió, que la conciliación marca
 * en la fila con `catalogoMovido`.
 */
export function hayDiferenciaDePrecio(fila) {
  // Un papel que no cierra no propone costo: se recibe con el que estaba, así
  // que no hay ninguna diferencia que decidir. Ver `papelQueNoCierra`.
  if (fila?.papelNoCierra === true) return false;
  // Ni un regalo: un bonificado conserva su costo, y el precio simbólico del
  // papel nunca se escribe como costo (Arcor #582, 2026-11-10).
  if (fila?.bonificado === true) return false;
  // Ni el costo de un papel solo, cuando la entrega trae varios (vinos,
  // 2026-11-11): falta leer uno, o el producto no se pudo juntar.
  if (sinCostoDeUnPapelSolo(fila)) return false;
  // Ni una fila que puede tener los números de su vecina (`filasCorridas.js`).
  if (fila?.corridaSospechada === true) return false;
  // Ni una cuya escala no se sabe: un costo que salta así nunca entra.
  if (escalaSinDeducir(fila)) return false;
  // Ni una cuya cuenta no da el importe del papel: es un error del sistema.
  if (cuadraConElPapel(fila) === false) return false;
  // Lo mismo una lectura de antes de la interpretada: no propone costo (ver
  // `motivoSinComparacion`). Un papel sin total sí lo propone desde el
  // 2026-10-26: se verifica con la suma de sus renglones (`puerta.js`).
  if (fila?.lecturaAnterior === true) return false;
  return precioCambio(fila) || fila?.catalogoMovido === true;
}

/**
 * CONTRA QUÉ COSTO PROPIO SE DECIDE, para mostrarlo y compararlo.
 *
 * El de la línea del pedido, salvo cuando la diferencia es la del catálogo
 * movido: ahí "tu precio" es el costo maestro de hoy, que es lo que el cierre
 * va a comparar. La decisión se GUARDA igual contra la línea —lo hace
 * `aceptar-precio`— y por eso `decisionVigente` la sigue reconociendo.
 */
export function costoPropioParaDecidir(fila) {
  if (!precioCambio(fila) && fila?.catalogoMovido === true) return fila?.costoMaestroHoy ?? null;
  return fila?.costoCatalogo ?? null;
}

/** Cuánto cambió, en porcentaje. `null` cuando no hay con qué comparar. */
export function porcentajeDelPrecio(fila) {
  const factura = costoQueProponeElPapel(fila);
  const pedido = num(costoPropioParaDecidir(fila));
  if (factura === null || pedido === null || pedido === 0) return null;
  return ((factura - pedido) / pedido) * 100;
}

/**
 * CUÁNTO ESTÁ EL ERP CONTRA EL PAPEL, EN PORCENTAJE SOBRE EL PRECIO INTERNO.
 *
 * Es lo que dibuja la tarjeta al lado del precio del ERP, y se lee así:
 *
 *   · POSITIVO y verde → el ERP está MÁS CARO que lo que factura el
 *     proveedor. El depósito gana la diferencia.
 *   · NEGATIVO y rojo → el ERP está más barato: el proveedor cobra más que el
 *     precio interno.
 *
 * El color lo pone `tonoDelPorcentaje`. Medido sobre el #298 de Mauro: Philips
 * 10, papel $33.600 contra ERP $34.603,20, "+2,9 %" en verde.
 *
 * Del 2026-11-06 al 2026-11-09 la tarjeta mostró `variacionDelPrecioPct` en
 * su lugar, sin que Emanuel lo pidiera. Desde el 2026-11-10 vuelve a mostrar
 * éste, por `erpContraElPapelPct`.
 *
 * ── SE PROBÓ AL REVÉS Y SE VOLVIÓ ─────────────────────────────────────────
 *
 * El 2026-10-26, en 7a50f0e5, pasó a medir el papel contra el ERP y el signo y
 * el color se dieron vuelta: Philips 10 decía "−2,9 %" en rojo. Emanuel lo quiso
 * como era. La hoja de Corregir no se tocó: ahí "El precio bajó 2,9 %" habla
 * del precio, y la tarjeta habla de cuánto queda.
 *
 * Va SOBRE EL ERP y no sobre la factura, que es la base con la que la persona
 * piensa: "sobre lo que yo cobro, cuánto me queda". Es la misma base que usa el
 * pie de la pantalla —`gananciaDelDeposito` divide por el interno— y tenerlas
 * distintas haría que el renglón y el total dijeran dos números sobre el mismo
 * hecho.
 *
 * LOS DOS PRECIOS TIENEN QUE ESTAR EN LA MISMA UNIDAD, y eso NO se resuelve
 * acá: llega resuelto en la fila. Papas Congeladas comparaba $8.166,54 la bolsa
 * contra $3.800 el kilo y mostraba +114,9 % de aumento sobre un renglón donde
 * el depósito gana.
 */
export function gananciaDelRenglonPct(fila) {
  return erpContraElPapelPct({ papel: costoQueProponeElPapel(fila), erp: fila?.costoCatalogo });
}

/**
 * EL MISMO NÚMERO, CON LOS DOS PRECIOS SUELTOS: (ERP − papel) / ERP.
 *
 * ── VUELVE AL RENGLÓN ERP DE LA RECEPCIÓN (Emanuel, 2026-11-10) ───────────
 *
 * Es la regla del 2026-10-26, que el 2026-11-06 se cambió sin que la pidiera:
 * el % al lado del ERP dice cómo está el ERP contra el papel. COLÓN SELECTO
 * TINTO DULCE, papel $7.423,98 contra ERP $6.666,67 la unidad: −11,4 % en
 * rojo; mostraba +11,4 % en rojo. La tarjeta y el "Tenías…" de Corregir lo
 * piden por `renglonesDeLaTarjeta`; el título de la hoja sigue diciendo cuánto
 * varió el precio (`variacionDelPrecioPct`), que es otra pregunta.
 */
export function erpContraElPapelPct({ papel, erp } = {}) {
  const p = num(papel);
  const e = num(erp);
  if (p === null || e === null || e === 0) return null;
  return ((e - p) / e) * 100;
}

/**
 * CUÁNTO VARIÓ EL PRECIO: (papel − ERP) / ERP, en porcentaje. Sube, positivo;
 * baja, negativo. `{ papel, erp }` en la misma unidad, o null.
 *
 * ── UN SOLO CÁLCULO PARA LOS TRES LUGARES (Emanuel, 2026-11-06) ───────────
 *
 * La Mortadela Paladini subió de $40.000,01 a $41.330,09 y la pantalla decía
 * tres cosas: "ERP … −3,3 %" en la tarjeta y en Corregir —que medían el ERP
 * contra el papel, `gananciaDelRenglonPct`—, y "El precio subió 3,3 %" en el
 * título, que salía de otra cuenta.
 *
 * Desde el 2026-11-10 lo dice solo el TÍTULO de Corregir ("El precio subió
 * 11,4 %"). El renglón ERP de la tarjeta y del "Tenías…" volvió a la regla del
 * 2026-10-26 (`erpContraElPapelPct`): Emanuel no había pedido cambiarla.
 *
 * `gananciaDelRenglonPct` sigue para lo que mira el TAMAÑO de la diferencia
 * (`escalaSinDeducir`, `precioDentroDeLaVariacion`), donde el signo no cuenta.
 */
export function variacionDelPrecioPct({ papel, erp } = {}) {
  const p = num(papel);
  const e = num(erp);
  if (p === null || e === null || e === 0) return null;
  return ((p - e) / e) * 100;
}

/**
 * ¿EL PAPEL SUBE MÁS DE LO QUE UN PRECIO PUEDE SUBIR DE UNA COMPRA A OTRA?
 *
 * Con el umbral único de la pieza de unidades (`CAMBIO_PLAUSIBLE_PCT`, 35 %),
 * sobre los precios de una unidad (`precioDeUnaUnidad`). Solo una suba: una
 * baja sigue con el más alto marcado, que es dejar el tuyo.
 */
export function subeMasQueLoPlausible(deUnaUnidad) {
  const papel = num(deUnaUnidad?.papel);
  const erp = num(deUnaUnidad?.erp);
  if (papel === null || erp === null || !(erp > 0)) return false;
  return ((papel - erp) / erp) * 100 > CAMBIO_PLAUSIBLE_PCT;
}

/** Lo que dice la hoja cuando se quiere seguir sin elegir el precio. */
export const TEXTO_ELEGI_EL_PRECIO = "Elegí qué precio queda antes de seguir.";

/**
 * ¿UN SALTO QUE HAY QUE ELEGIR A MANO, Y NADIE ELIGIÓ? (Emanuel, 2026-11-05)
 *
 * Cuando el papel sube más del 35 %, la hoja no trae ninguna opción marcada:
 * el sachet de Super Mario releído sin UxB —$26.849,07 contra $668,86— traía
 * marcado "Aceptar el precio nuevo" por ser el más alto, y un toque de más
 * dejaba un costo 40 veces mayor. Mientras nadie elija, la recepción no se
 * cierra (`resumenDelCierre`). Una decisión vigente sobre estos números ya es
 * la elección.
 */
export function subaSinElegir(fila) {
  if (!saltoDePrecioAceptable(fila) || frenoYaDecidido(fila) || decisionVigente(fila) != null) return false;
  return subeMasQueLoPlausible(precioDeUnaUnidad(fila));
}

/**
 * ¿NO SE SABE EN QUÉ VIENE LO FACTURADO? Entonces no hay precio que comparar.
 *
 * Dos casos, y en los dos la tarjeta frena con `AVISO_ESCALA`, sin porcentaje y
 * sin proponer costo:
 *
 *   · la deducción de la escala no pudo decidir y nadie eligió
 *     (`requiereDecision`);
 *   · la que quedó implica un cambio más grande que el que un precio puede
 *     tener de una compra a otra (`CAMBIO_PLAUSIBLE_PCT`). Una diferencia que
 *     solo se explica por la escala no es una variación de precio, y un costo
 *     que salta así nunca puede entrar.
 *
 * Pablo #337 (2026-10-26): Chandon, 72 a $7.700 —el papel aclara "precio x2
 * 15400"— contra $90.000 del ERP. Ninguna lectura lo explicaba, y la tarjeta
 * mostraba "+91,4 %" en verde como si fuera normal.
 */
export function escalaSinDeducir(fila) {
  if (fila?.unidad?.requiereDecision === true) return true;
  const pct = gananciaDelRenglonPct(fila);
  return pct !== null && Math.abs(pct) > CAMBIO_PLAUSIBLE_PCT;
}

/**
 * CUÁNTAS UNIDADES TRAE CADA UNO DE LO QUE FACTURA EL RENGLÓN, SEGÚN EL PAPEL,
 * o null si el papel no lo dice.
 *
 * Bebidas (2026-11-07): "7UP LATA X 6", "SCHNEIDER 710 cc x 24". Si la
 * deducción ya eligió un pack intermedio, es ése (`unidadesPorFacturada`); si
 * no, el que dice el nombre (`cantidadPorCajaEnNombre`, la misma función que el
 * alta desde la recepción: "X 6", "x 24"; "X 4.5 KG" es peso y no cuenta).
 */
export function packDelPapel(fila) {
  const u = fila?.unidad;
  if (u?.unidad === "POR_PRESENTACION" && Number.isInteger(u?.unidadesPorFacturada) && u.unidadesPorFacturada > 1) {
    return u.unidadesPorFacturada;
  }
  // La cantidad son kilos: sin `unidad` porque no hay bulto que deducir, no
  // porque falte decidirla. "BARRA X 4" no divide el precio del kilo.
  if (fila?.cantidadEnKilos === true) return null;
  const n = cantidadPorCajaEnNombre(fila?.textoCrudo);
  if (n === null) return null;
  // ── EL NOMBRE NO DICE SI LA CANTIDAD CUENTA PACKS O UNIDADES ──────────
  //
  // "DURAZNOS EN MITADES ALCO X 12 UN 820G", 12 a $ 3.272,60: el papel ya
  // cuenta latas, y dividir por 12 de nuevo daría $ 272,72 la lata. Así que el
  // N del nombre vale solo si ACERCA el precio del papel al de una unidad del
  // ERP —la misma condición con la que la deducción usa el UxB impreso—.
  // Schneider: 52.500 contra 1.020,83 la unidad; ÷ 24 da 2.187,50, más cerca.
  const cantidad = num(fila?.cantidad);
  const importe = importeDelPapel(fila);
  const costo = num(fila?.costoMaestroHoy ?? fila?.costoCatalogo);
  const factor = bultoDeLaFila(fila);
  if (!(cantidad > 0) || !(importe > 0) || !(costo > 0)) return null;
  const erp = factor > 1 ? unidadDelBulto({ precio: costo, factor }) : costo;
  const lejania = (papel) => Math.abs(Math.log(papel / erp));
  return lejania(importe / (cantidad * n)) < lejania(importe / cantidad) ? n : null;
}

/**
 * EL PRECIO DE UNA UNIDAD, DEL PAPEL Y DEL ERP: `{ papel, erp }`, o null.
 *
 * Los dos en la MISMA unidad, que es la única forma de compararlos a la vista:
 * el del papel es su importe dividido por la cantidad que imprime; el del ERP,
 * el costo del producto dividido por lo que trae el bulto. Pablo #337, Santa
 * Julia: $116.700 ÷ 30 = $3.890 contra $40.140 ÷ 6 = $6.690.
 *
 * Con regalo del mismo producto, el del papel es el dividido: es el que queda.
 */
export function precioDeUnaUnidad(fila) {
  const p = precioPagoDeUnaUnidad(fila);
  const [dividido, pago] = [num(fila?.costoConRegalo?.costo), num(fila?.costoFactura)];
  // Redondeado: la cola de la división diría que subió un costo que es el mismo.
  return p && dividido !== null && pago > 0 ? { ...p, papel: Math.round(((p.papel * dividido) / pago) * 1e6) / 1e6 } : p;
}

/** El mismo par con el precio impreso, sin dividir: con él se dice si es otro producto. */
function precioPagoDeUnaUnidad(fila) {
  // ── LO QUE TRAE CADA RENGLÓN, SEGÚN EL PAPEL (2026-11-07) ─────────────
  //
  // "SCHNEIDER 710 cc x 24", 5 a $ 52.500: cada uno de los 5 es un pack de 24,
  // así que la unidad del papel es 52.500 ÷ 24 = 2.187,50, no 52.500. Sin
  // dividir, se comparaba un pack contra la unidad del ERP y el cociente —51—
  // parecía otra escala.
  // Y si la deducción ya eligió una lectura —por bulto, por un pack—, ésa: el
  // Colon tinto dulce es 1 pack de 6, y su unidad es 44.543,90 ÷ 6 (2026-11-07).
  const n = unidadesDeLaLectura(fila) ?? packDelPapel(fila) ?? 1;
  const cantidad = num(fila?.cantidad) === null ? null : num(fila.cantidad) * n;
  const importe = importeDelPapel(fila);
  const costo = num(fila?.costoMaestroHoy ?? fila?.costoCatalogo);
  // El bulto de la ficha leído por la pieza (tanda 16): el maní 1881 trae
  // factor_pack 2, pero se compra por unidad y no tiene bulto.
  const factor = bultoDeLaFila(fila);
  if (!(cantidad > 0) || importe === null || !(importe > 0) || costo === null || !(costo > 0)) return null;
  // El costo de una unidad del bulto, con el conversor de la pieza única (tanda 13).
  return { papel: importe / cantidad, erp: factor > 1 ? unidadDelBulto({ precio: costo, factor }) : costo };
}

/**
 * ¿LO QUE ENTRA Y LO QUE CUESTA SE DICEN EN KILOS? Solo para escribirlo.
 *
 * `porKilo` no alcanza: sin papel pide además que se compre por pieza, y un
 * queso que se compra por bulto y no tiene peso por pieza decía "Entra al
 * stock: 5 unidades" siendo 5 kg. Las cuentas siguen mirando `porKilo`.
 */
export const seDiceEnKilos = (fila) => fila?.porKilo === true || fila?.recibeEnKilos === true;

/**
 * ¿Esa UNA unidad de `precioDeUnaUnidad` es un kilo? Lo que solo se recibe en
 * kilos, salvo que el papel traiga los kilos aparte: ahí su cantidad son piezas.
 */
export const laUnidadEsUnKilo = (fila) =>
  fila?.recibeEnKilos === true && !(num(fila.peso) > 0 && num(fila.peso) !== num(fila.cantidad));

/**
 * EL PACK DE LO QUE FACTURA EL RENGLÓN, o null si es la unidad: el de la
 * lectura que quedó (`unidadesDeLaLectura`) o, sin lectura, el que dice el
 * papel (`packDelPapel`).
 */
export function packDelRenglon(fila) {
  const n = unidadesDeLaLectura(fila) ?? packDelPapel(fila);
  return Number.isInteger(n) && n > 1 ? n : null;
}

/**
 * EL PRECIO DEL PAPEL CON SU RÓTULO REAL (Emanuel, 2026-11-07): con pack —de
 * la ficha o del papel—, "$44.543,90 el pack de 6 · $7.423,98 la unidad"; sin
 * pack, null y se dice como siempre. Nunca "/ u" a un precio de pack.
 */
export function precioDelPapelConPack(fila) {
  const n = packDelRenglon(fila);
  const cantidad = num(fila?.cantidad);
  const importe = importeDelPapel(fila);
  if (n === null || !(cantidad > 0) || !(importe > 0) || fila?.bonificado === true) return null;
  const pack = importe / cantidad;
  return { n, pack, unidad: pack / n, texto: `${formatearMoneda(pack)} el pack de ${n} · ${formatearMoneda(pack / n)} la unidad` };
}

/**
 * CUÁNTAS UNIDADES TRAE CADA UNO DE LO QUE FACTURA EL RENGLÓN, SEGÚN LA
 * LECTURA QUE QUEDÓ, o null si no quedó ninguna.
 *
 * Por unidad, 1; por bulto, el de la ficha (`bultoDeLaFila`); un pack, el suyo.
 * Lo elegido a mano manda. Colon tinto dulce (2026-11-07): la deducción eligió
 * el pack de 6 y la tarjeta comparaba $ 44.543,90 —el pack— contra $ 6.666,67
 * la unidad, porque el precio "de una unidad" dividía por la cantidad impresa.
 */
export function unidadesDeLaLectura(fila) {
  const u = fila?.unidad;
  if (!u || u.requiereDecision === true) return null;
  const factor = bultoDeLaFila(fila);
  if (u.unidad === "POR_UNIDAD") return 1;
  if (u.unidad === "POR_BULTO") return factor > 1 ? factor : null;
  if (u.unidad === "POR_PRESENTACION" && Number.isInteger(u.unidadesPorFacturada) && u.unidadesPorFacturada > 1) {
    return u.unidadesPorFacturada;
  }
  return null;
}

/**
 * QUÉ ES LO QUE NO CUADRA CUANDO LA TARJETA FRENA: `{ que, texto }`, o null.
 *
 * Emanuel, 2026-10-26: el freno tiene que decir lo que no cuadra de verdad.
 * Pablo #337, Santa Julia: 30 × $3.890 = $116.700 cierra con el importe, y lo
 * que no cuadra es el precio —$3.890 la unidad contra $6.690—, no la escala.
 * Decirle "revisá la cantidad" mandaba a revisar lo único que estaba bien.
 *
 * Se mira el precio de una unidad de los dos lados (`precioDeUnaUnidad`):
 *
 *   · si uno es el otro por un número entero —el doble, seis veces—, dentro de
 *     la variación del proveedor, lo que no cuadra es la ESCALA: el papel cuenta
 *     en otra unidad. Chandon, $7.700 contra $15.000 la botella: la mitad, y el
 *     papel aclara "precio x2". Ahí sí, "revisá la cantidad";
 *   · si no, es el PRECIO: se dicen los dos, en la misma unidad, y cuánto se
 *     separan. Sin "Fijate si es este producto" desde el 2026-10-29: la alerta
 *     de un salto de precio es visual (Emanuel, PICNIC 38g).
 */
export function loQueNoCuadra(fila) {
  if (!escalaSinDeducir(fila)) return null;
  // ── NO SE ADIVINA LA ESCALA: SE ELIGE, Y SI NO ES CLARA SE PREGUNTA ────
  //
  // Emanuel, 2026-11-07: gana la lectura que deja menos diferencia contra tu
  // costo (`elegirLectura`, en la deducción). Acá decía "No se puede saber en
  // qué viene: revisá la cantidad" cuando un precio era un entero de veces el
  // otro (`vecesEntero`): el Colon tinto dulce, 1 a $ 44.543,90 contra
  // $ 6.666,67 la unidad, daba 6,68 ≈ 7 —un pack que no existe— y frenaba sobre
  // un pack de 6 que subió 11,4 %. Ese cartel no existe más: si no hay una
  // ganadora clara, se pregunta en Corregir y la tarjeta dice "Elegí en qué
  // viene". Nunca se frena.
  if (fila?.unidad?.requiereDecision === true) return { que: "ELEGIR", texto: TEXTO_ELEGI_EN_QUE_VIENE };
  const p = precioDeUnaUnidad(fila);
  if (!p) return { que: "ELEGIR", texto: TEXTO_ELEGI_EN_QUE_VIENE };
  const variacion = (num(fila?.variacionNormalPct) ?? VARIACION_POR_DEFECTO) / 100;
  // ── CON LA CANTIDAD DEL PAPEL YA LEÍDA, PUEDE SER OTRO PRODUCTO ────────
  //
  // "SCHNEIDER 710 cc x 24" vinculado a "361 LATA X24": el papel dice cuántas
  // trae cada renglón, y 2.187,50 la unidad contra 1.020,83 no se parece. Lo más
  // probable es que sea otro producto: se dice eso y se manda a "Cambiar". Un
  // aumento real se sigue pudiendo aceptar (`saltoDePrecioAceptable`).
  //
  // Con regalo del mismo producto alcanza con que uno de los dos se parezca, el
  // pago o el dividido: 3 pagas y 3 de regalo dejan el costo en la mitad, y en
  // la entrega siguiente el pago es el doble. El producto es el mismo.
  const nDelPapel = packDelPapel(fila);
  const pct = ((p.papel - p.erp) / p.erp) * 100;
  const pago = precioPagoDeUnaUnidad(fila).papel;
  const pctDelPago = ((pago - p.erp) / p.erp) * 100;
  // ── DENTRO DE LA VARIACIÓN NO ES OTRO PRODUCTO (Emanuel, 2026-11-07) ───
  //
  // Colombres, "7UP LATA X 6" sobre un pedido por UNIDAD: 983,33 la unidad
  // contra 1.000, −1,7 %, y Corregir decía "El precio no se parece al de este
  // producto". Una diferencia dentro de la variación del proveedor es un precio
  // que se movió: el mismo umbral que decide "Coincide" (`precioDentroDeLaVariacion`).
  // El aviso queda para lo que, con la cantidad del papel leída, no cierra
  // (Schneider, +114 %).
  if (nDelPapel !== null && Math.min(Math.abs(pct), Math.abs(pctDelPago)) > variacion * 100) {
    return {
      que: "PRECIO",
      otroProducto: true,
      texto:
        `El precio no se parece al de este producto: el papel cobra ${formatearMoneda(pago)} la unidad ` +
        `(vienen de a ${nDelPapel}) y vos la tenés a ${formatearMoneda(p.erp)} ` +
        `(${Math.round(Math.abs(pctDelPago))} % ${pctDelPago < 0 ? "menos" : "más"}). Revisá si es el producto correcto; si no, tocá «Cambiar».`,
    };
  }
  const [cadaUna, vosLaTenes] = laUnidadEsUnKilo(fila) ? ["el kilo", "vos lo tenés"] : ["la unidad", "vos la tenés"];
  if (fila?.costoConRegalo?.deRegalo > 0) {
    return {
      que: "PRECIO",
      texto:
        `Con lo que vino de regalo queda a ${formatearMoneda(p.papel)} ${cadaUna} y ${vosLaTenes} a ${formatearMoneda(p.erp)} ` +
        `(${Math.round(Math.abs(pct))} % ${pct < 0 ? "menos" : "más"}).`,
    };
  }
  return {
    que: "PRECIO",
    texto:
      `El papel cobra ${formatearMoneda(p.papel)} ${cadaUna} y ${vosLaTenes} a ${formatearMoneda(p.erp)} ` +
      `(${Math.round(Math.abs(pct))} % ${pct < 0 ? "menos" : "más"}).`,
  };
}

/**
 * ¿LA TARJETA FRENA, PERO YA SE DECIDIÓ "DEJO MI PRECIO"? Entonces no hay nada
 * que resolver: no se escribe costo, entra el stock y listo (Emanuel,
 * 2026-10-26). La hoja lo dice como decidido y la tarjeta no lo marca.
 *
 * Cualquier "dejo mi precio" sobre este producto, aunque sea de otros números:
 * dejar el propio no depende de cuánto diga el papel.
 */
export function frenoYaDecidido(fila) {
  return loQueNoCuadra(fila) !== null && fila?.decisionPrecio?.decision === DECISION_DE_PRECIO.DEJA_EL_MIO;
}

/**
 * ¿LA ÚNICA RAZÓN PARA NO COMPARAR ES UN SALTO DE PRECIO? Entonces se puede
 * aceptar el del papel (Emanuel, 2026-10-29: PICNIC 38g, $375,35 la unidad
 * contra $246,00, un aumento real).
 *
 * Reemplaza a la regla de antes, que ante un salto grande no ofrecía aceptar ni
 * con confirmación. Lo que sigue sin aceptarse es lo que no es un precio: una
 * escala sin saber, un papel corrido o que no cierra. La hoja y la ruta
 * preguntan esto mismo.
 */
export function saltoDePrecioAceptable(fila) {
  // Un regalo no ofrece aceptar su precio simbólico (Arcor #582).
  if (fila?.bonificado === true) return false;
  // Ni el costo de un papel solo cuando la entrega trae varios.
  if (sinCostoDeUnPapelSolo(fila)) return false;
  // Ni uno cuya cuenta no da el importe: con regalo, el salto puede ser del
  // costo dividido y el control del papel sigue corriendo.
  if (cuadraConElPapel(fila) === false) return false;
  const noCuadra = loQueNoCuadra(fila);
  return noCuadra?.que === "PRECIO" && motivoSinComparacion(fila) === noCuadra.texto;
}

// `productoSinBulto` y `saltoSinBultoConOpciones` se borraron el 2026-11-27:
// existían para levantar, solo en productos sin bulto, el bloqueo de una baja
// grande (maní de Prod Nat). Desde Hellmanns 250G esa baja no bloquea en ningún
// producto, así que no había nada que levantar.

/** Qué queda si se acepta el salto: el precio de una unidad del papel. */
export function textoSiAceptaElSalto(papel) {
  return `Pasa a ser tu costo: ${formatearMoneda(papel)}. El margen se recalcula.`;
}

/**
 * Qué queda si no se acepta: lo que entra —ya dicho como lo dice la franja de
 * la hoja, "40 unidades"— y el costo de una unidad que el producto conserva.
 */
export function textoSiNoAceptaElSalto({ entra, erp }) {
  return `Si no lo aceptás, entran ${entra} y tu costo queda en ${formatearMoneda(erp)}.`;
}

/**
 * LO QUE DICE EL PAPEL QUE CUESTA ESTA FILA: su costo final, o el importe.
 *
 * Es el total de la tarjeta, SIEMPRE (Emanuel, 2026-10-26). Pablo #337: Santa
 * Julia decía Total $233.400 sobre un papel de $116.700, porque se multiplicaba
 * lo recibido por el precio del bulto en otra escala.
 */
export function importeDelPapel(fila) {
  return num(fila?.importeDelPapel);
}

/**
 * ¿LA CANTIDAD Y EL PRECIO DE LA TARJETA DAN EL IMPORTE DEL PAPEL? Si no, es
 * un error del sistema y la fila no se muestra como buena.
 *
 * Lo que la tarjeta dice que vino, en su escala, por el precio que dice el
 * papel en esa escala, menos la parte de los cargos del proveedor que se le
 * sumó a ese precio (`cargos.js`). Con un peso y un milésimo de tolerancia: el
 * precio en otra escala sale de una división. Null si no hay con qué cuadrar.
 *
 * ── EN UN PRODUCTO POR KILO, LA CANTIDAD SON LOS KILOS DEL PAPEL ──────────
 *
 * Fox, 2026-11-03: "Salamin Fox Picado Fino · 6 u · 4 kg", papel $18.809,21
 * / kg, importe $75.236,83. Se multiplicaban las 6 PIEZAS por el precio del
 * KILO —$112.855— y la tarjeta decía que no daba el importe en los tres
 * renglones del pedido. Con `porKilo` el precio está por kilo
 * (`unidadDeComparacion` dice "/ kg" con la misma pregunta), así que la
 * cantidad que lo multiplica son los kilos que imprime el papel —`peso`—, no
 * los que alguien pesó después. Sin esos kilos no hay con qué cuadrar.
 *
 * La tolerancia no cambió con esto (Emanuel, 2026-11-03): la causa eran las
 * piezas multiplicando el precio del kilo, no el redondeo.
 *
 * Todo con el precio impreso, también con regalo del mismo producto: el costo
 * dividido por más unidades que las del renglón nunca daría el importe. Y corre
 * si cualquiera de los dos es un precio posible: el salto del otro no dice que
 * no se sepa en qué viene.
 */
export function cuadraConElPapel(fila) {
  if (escalaSinDeducir(fila) && escalaSinDeducir({ ...fila, costoConRegalo: null })) return null;
  if (fila?.cantidadEnKilos === true) return null;
  const cantidad = fila?.porKilo === true ? num(fila?.peso) : num(cantidadEnEscalaDelPedido(fila));
  const precio = num(fila?.costoFactura);
  const importe = importeDelPapel(fila);
  if (cantidad === null || precio === null || importe === null) return null;
  if (fila?.porKilo === true && !(cantidad > 0)) return null;
  const esperado = importe + (num(fila?.cargoDelRenglon) ?? 0);
  return Math.abs(cantidad * precio - esperado) <= Math.max(1, Math.abs(esperado) / 1000);
}

/**
 * ¿EL PRECIO DEL PAPEL ESTÁ DENTRO DE LA VARIACIÓN NORMAL DEL PROVEEDOR?
 *
 * Contra el costo de la línea del pedido, con la variación vigente del
 * proveedor que la conciliación pone en la fila. Una decisión tomada sobre la
 * diferencia no la achica: un −16,3 % decidido sigue siendo un −16,3 %.
 */
export function precioDentroDeLaVariacion(fila) {
  const pct = gananciaDelRenglonPct(fila);
  // Sin los dos precios no hay variación que medir —una fila sin papel, un
  // producto sin costo cargado—: eso lo dice `motivoSinComparacion`, no esto.
  if (pct === null) return true;
  const variacion = num(fila?.variacionNormalPct) ?? VARIACION_POR_DEFECTO;
  return Math.abs(pct) <= variacion;
}

/**
 * ¿LO ÚNICO QUE SE APARTA ES EL PRECIO, Y DENTRO DE LA VARIACIÓN NORMAL?
 *
 * Emanuel, 2026-10-29: la alerta de la tarjeta es para una diferencia MAYOR a la
 * variación normal de la receta del proveedor. Un precio distinto dentro de esa
 * variación se sigue decidiendo en la hoja —no es "Coincide"—, pero no se pinta
 * de alerta. Una cantidad distinta, una escala sin saber, un papel corrido o una
 * cuenta que no da el importe siguen alertando.
 */
export function precioDistintoDentroDeLaVariacion(fila) {
  if (estadoDeLinea(fila) !== ESTADO_LINEA.PRECIO_DISTINTO || fila?.corridaSospechada === true) return false;
  if (precioPorUnidadDentroDeLaVariacion(fila) !== null) return true;
  return !escalaSinDeducir(fila) && cuadraConElPapel(fila) !== false && precioDentroDeLaVariacion(fila);
}

/**
 * EL PRECIO POR UNIDAD, CUANDO LA LÍNEA DEL PEDIDO ESTÁ EN OTRA ESCALA QUE EL
 * PAPEL, Y DENTRO DE LA VARIACIÓN: la diferencia en porcentaje, o null.
 *
 * Colon tinto dulce y Liverpool (2026-11-07): la línea del pedido está POR
 * UNIDAD ($ 6.666,67) y el papel factura el pack ($ 44.543,90). Comparados como
 * están dan +568 % y la fila va por el camino del salto (`escalaSinDeducir`),
 * que compara la unidad de los dos lados con la lectura que ganó. Si ahí la
 * diferencia cae dentro de la variación del proveedor, es un precio común y la
 * fila se trata como cualquiera: una baja deja el tuyo ("Coincide") y una suba
 * se decide, sin tono de alerta. Con la escala sin elegir, un papel corrido o
 * un posible otro producto, null.
 */
export function precioPorUnidadDentroDeLaVariacion(fila) {
  if (!escalaSinDeducir(fila) || fila?.corridaSospechada === true) return null;
  const noCuadra = loQueNoCuadra(fila);
  if (noCuadra?.que !== "PRECIO" || noCuadra.otroProducto === true) return null;
  const p = precioDeUnaUnidad(fila);
  if (!p) return null;
  const pct = ((p.papel - p.erp) / p.erp) * 100;
  const variacion = num(fila?.variacionNormalPct) ?? VARIACION_POR_DEFECTO;
  return Math.abs(pct) <= variacion ? pct : null;
}

/** Cuántas unidades faltan respecto de lo pedido. Negativo = sobran. */
export function diferenciaDeCantidad(fila) {
  // El fiambre que viene en kilos se compara por su estimación de piezas, con
  // tolerancia: ver `difiereDeLoPedido`. Lo contado a mano, si lo hay, manda.
  if (fila?.cantidadEnKilos === true) {
    return difiereDeLoPedido(fila, { piezasContadas: piezasContadasDeLaFila(fila) }).diferencia;
  }
  // EN UNIDADES FÍSICAS DE LOS DOS LADOS, y devuelta en la escala que muestra
  // la tarjeta. Comparar 80 unidades contra 8 bultos es lo que decía "sobra
  // 72"; comparar 2 bultos contra un pedido de 8 en UNIDAD es lo que decía
  // "faltan 6" sobre el Gancia de la #253. Ver `unidadesFisicasEsperadas`.
  const facturada = unidadesFisicasDeLaFactura(fila);
  const esperada = unidadesFisicasEsperadas(fila);
  if (facturada === null || esperada === null) return null;
  const factor = num(fila?.factorPack);
  const porBulto = quedoEnBultos(fila) && factor !== null && factor > 1 ? factor : 1;
  return (esperada - facturada) / porBulto;
}

/**
 * EL ESTADO DE UNA LÍNEA. De acá salen la caja de la derecha Y el filtro.
 *
 * El orden de las preguntas importa, igual que en transferencias: primero la
 * PROCEDENCIA. Una línea que no estaba en el pedido no es "un sobrante" — no
 * hay nada con qué compararla, así que no pertenece a ninguna de las otras
 * categorías y va aparte.
 */
export function estadoDeLinea(fila = {}) {
  // Un envase no es un producto: no hay nada que vincular ni que comparar.
  if (esFilaDeEnvase(fila)) return ESTADO_LINEA.ENVASE;
  // Primero: ¿se sabe qué producto es? Sin eso no hay nada con qué comparar, y
  // rotularlo "no lo pediste" acusa al proveedor de algo que no hizo.
  if (fila?.productoLocalId == null && fila?.pedidoDetalleId == null) {
    return ESTADO_LINEA.SIN_VINCULAR;
  }
  if (fila?.pedidoDetalleId == null) return ESTADO_LINEA.NO_PEDIDO;

  const dif = diferenciaDeCantidad(fila);
  if (dif !== null && dif > 0) return ESTADO_LINEA.FALTA;
  if (dif !== null && dif < 0) return ESTADO_LINEA.SOBRA;

  // ── UN REGALO, CON LA CANTIDAD BIEN, ESTÁ RESUELTO (Arcor #582) ────────
  //
  // No hay precio que decidir: conserva su costo. El «Mogul masti extreme»
  // a $1,36 iba a revisar con "+99,8 %" y ofrecía aceptar el regalo como costo.
  if (fila?.bonificado === true) return ESTADO_LINEA.COINCIDE;

  // La cantidad coincide. Queda el otro eje, que en transferencias no existe.
  // Una baja dentro de la variación no pide decidir: su "Coincide" es dejar el
  // tuyo (`bajaQueDejaElTuyo`).
  if (hayQueDecidirElPrecio(fila) && !bajaQueDejaElTuyo(fila)) return ESTADO_LINEA.PRECIO_DISTINTO;

  // Con la línea del pedido en otra escala que el papel, la misma regla con el
  // precio por unidad: una baja dentro de la variación coincide (2026-11-07).
  const porUnidad = precioPorUnidadDentroDeLaVariacion(fila);
  if (porUnidad !== null) {
    return porUnidad <= 0 && cuadraConElPapel(fila) !== false ? ESTADO_LINEA.COINCIDE : ESTADO_LINEA.PRECIO_DISTINTO;
  }

  // ── "COINCIDE" ES QUE COINCIDE DE VERDAD (Emanuel, 2026-10-26) ─────────
  //
  // Pablo #337 decía "✓ Coincide" sobre Santa Julia en 2,5 packs y −16,3 %, y
  // sobre Chandon a $7.700 contra $90.000: en los dos se había tocado "dejar el
  // mío", y una decisión tomada bastaba para pasar a Coincide. La decisión
  // dice qué costo queda; no hace que el papel y el pedido coincidan. Hacen
  // falta las cuatro cosas: la escala sabida, la cuenta de la tarjeta igual al
  // importe del papel, y el precio dentro de la variación del proveedor.
  if (escalaSinDeducir(fila) || cuadraConElPapel(fila) === false || !precioDentroDeLaVariacion(fila)) {
    return ESTADO_LINEA.PRECIO_DISTINTO;
  }

  return ESTADO_LINEA.COINCIDE;
}

/** ¿Esta línea pide que alguien la mire? */
export function pideRevision(fila) {
  const estado = estadoDeLinea(fila);
  return estado !== ESTADO_LINEA.COINCIDE && estado !== ESTADO_LINEA.ENVASE;
}

/** Qué le falta a esta línea, en dos palabras. */
export function rotuloDelEstado(fila) {
  switch (estadoDeLinea(fila)) {
    case ESTADO_LINEA.COINCIDE:
      // Un regalo no "coincide" con nada: vino bonificado.
      return fila?.bonificado === true ? "Bonificado" : "Coincide";
    case ESTADO_LINEA.SIN_VINCULAR:
      return "Elegí el producto";
    case ESTADO_LINEA.NO_PEDIDO:
      return "No lo pediste";
    case ESTADO_LINEA.ENVASE:
      // El cargo del proveedor va por la misma vía que el envase —no es
      // producto ni entra al stock— pero no es un envase: se reparte en el
      // costo de la mercadería (`cargos.js`).
      // Un descuento, igual: no es producto, y se reparte (`descuentosDelPapel`).
      return fila?.cargo === true ? "Cargo" : fila?.descuento === true ? "Descuento" : "Envase";
    default:
      return "Revisar";
  }
}

/**
 * ¿LO ÚNICO DISTINTO ES EL PRECIO, Y YA SE CONTESTÓ? (2026-12-31)
 *
 * Aceptado el del papel o dejado el que tenía, no queda nada que mirar: el
 * renglón sale de "Distintas". No pasa a "coincide": un −16,3 % decidido sigue
 * siendo un −16,3 % (`estadoDeLinea`). Una escala sin elegir o una cuenta que no
 * da el importe no son el precio, y siguen ahí.
 */
export function precioYaContestado(fila) {
  return (
    estadoDeLinea(fila) === ESTADO_LINEA.PRECIO_DISTINTO &&
    decisionVigente(fila) != null &&
    fila?.corridaSospechada !== true &&
    loQueNoCuadra(fila)?.que !== "ELEGIR" &&
    cuadraConElPapel(fila) !== false
  );
}

export function pasaFiltro(fila, filtro) {
  const estado = estadoDeLinea(fila);
  // Lo contado distinto del papel es una distinta, aunque el papel y el pedido
  // digan lo mismo (`filasConLoContado`, 2026-12-31). Y lo que «No vino» también:
  // el papel lo cobra y no entró nada.
  const contadoDistinto = fila?.noVino === true || Boolean(fila?.loContado?.faltan);
  switch (filtro) {
    case FILTRO.REVISAR:
      return contadoDistinto || (
        estado !== ESTADO_LINEA.COINCIDE &&
        estado !== ESTADO_LINEA.NO_PEDIDO &&
        estado !== ESTADO_LINEA.SIN_VINCULAR &&
        estado !== ESTADO_LINEA.ENVASE &&
        !precioYaContestado(fila)
      );
    case FILTRO.COINCIDEN:
      return estado === ESTADO_LINEA.COINCIDE && !contadoDistinto;
    case FILTRO.NO_PEDIDOS:
      return estado === ESTADO_LINEA.NO_PEDIDO;
    case FILTRO.SIN_VINCULAR:
      return estado === ESTADO_LINEA.SIN_VINCULAR;
    case FILTRO.TODOS:
    default:
      // ── "TODOS" SON TODAS LAS LÍNEAS DE LA FACTURA ─────────────────────
      //
      // Las no pedidas incluidas. Es el mismo defecto que transferencias ya
      // tuvo y dejó anotado: excluirlas hacía que alguien informara un producto
      // que llegó de más y lo viera desaparecer de los cuatro filtros —existía
      // en la base y en ninguna vista—.
      return true;
  }
}

/** Los cuatro filtros con su conteo, listos para `SunmiFiltroEstado`. */
export function opcionesDeFiltro(filas = []) {
  const lista = Array.isArray(filas) ? filas : [];
  return [
    { clave: FILTRO.TODOS, texto: "Todas", cantidad: lista.length },
    {
      // Las que difieren del papel, tildadas o no: decir "Revisar" se leía como
      // las que faltan revisar, que es otro número y está arriba (#1227).
      clave: FILTRO.REVISAR,
      texto: "Distintas",
      cantidad: lista.filter((f) => pasaFiltro(f, FILTRO.REVISAR)).length,
    },
    {
      clave: FILTRO.COINCIDEN,
      texto: "Coinciden",
      cantidad: lista.filter((f) => pasaFiltro(f, FILTRO.COINCIDEN)).length,
    },
    {
      // "Sin vincular" y no "No pedidas": con un papel recién leído la mayoría
      // cae acá, y decirle "no pedidas" a lo que falta identificar manda a
      // discutir con el proveedor en vez de a tocar la línea.
      clave: FILTRO.SIN_VINCULAR,
      texto: "Sin vincular",
      cantidad: lista.filter((f) => pasaFiltro(f, FILTRO.SIN_VINCULAR)).length,
    },
  ];
}
