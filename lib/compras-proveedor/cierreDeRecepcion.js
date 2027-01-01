// QUÉ HAY QUE DECIR ANTES DE CERRAR UNA RECEPCIÓN.
//
// ── EL DEFECTO QUE LO TRAJO, MEDIDO ───────────────────────────────────────
//
// El pedido 232 se cerró con 24 líneas y las 24 entraron al stock con la
// cantidad PEDIDA. Nueve de ellas no las trajo ningún comprobante —nadie las
// vio, no hay papel que las respalde— y metieron 620 unidades valorizadas en
// $1.263.705,60. El sistema no preguntó: asumió que había llegado todo.
//
// Eso inventa mercadería, y el error no se ve nunca: el stock queda más alto de
// lo que entró, y la diferencia recién aparece cuando alguien cuenta el
// depósito.
//
// ── LA REGLA ──────────────────────────────────────────────────────────────
//
// Una línea que ningún comprobante trajo puede haber llegado sin papel o no
// haber llegado. Son dos cosas distintas y NO se pueden deducir: hay que
// preguntarlas. Lo que no llegó no entra al stock.
//
// Y lo que queda a medias —renglones sin mirar, precios sin contestar, líneas
// sin vincular— se DICE antes de cerrar. Que se pueda cerrar igual es decisión
// de Emanuel; que se cierre sin que la pantalla lo haya dicho, no.
//
// ── POR QUÉ EL AVISO CUENTA Y NO BLOQUEA ──────────────────────────────────
//
// Un bloqueo sobre "faltan 3 precios por contestar" no hace que alguien los
// conteste: hace que alguien invente una respuesta para poder cerrar, y esa
// respuesta escribe un costo. El aviso que cuenta deja la decisión donde está
// la información —la persona que tiene el papel en la mano— y deja registrado
// que se dijo.
//
// La excepción son las líneas sin comprobante, y por eso ésas SÍ piden una
// respuesta por línea: ahí no hay nada que interpretar mal, la pregunta es
// "¿llegó o no llegó?" y la respuesta por omisión es la segura —no llegó—,
// porque meter al stock algo que nadie vio es el daño que esta tanda arregla.
//
// La SEGUNDA excepción, decidida por Emanuel el 2026-11-05: un salto que SUBE
// más del 35 % y nadie eligió (`subaSinElegir`). Ahí la hoja no trae ninguna
// opción marcada —el sachet de Super Mario sin UxB marcaba aceptar un costo 40
// veces mayor—, y la recepción no se cierra hasta elegir. No obliga a inventar
// un costo: "Dejar el que tenía" está entre las dos opciones y no escribe nada.
//
// Módulo puro: sin React y sin Prisma.

import {
  ESTADO_LINEA,
  cantidadEnEscalaDelPedido,
  enUnidadesDeLaFila,
  estadoDeLinea,
  hayQueDecidirElPrecio,
  subaSinElegir,
  piezasContadasDeLaFila,
  esFilaDeEnvase,
  quedoEnBultos,
  unidadesFisicasDeLaFactura,
} from "@/lib/compras-proveedor/estadoDeLineaFacturada";
// Un solo criterio de "cuántos productos hay acá", compartido con la pantalla
// del pedido recibido y con la cuenta de la ganancia.
import { cuantosProductos } from "@/lib/compras-proveedor/loQueEntro";
// La partición en bultos y sueltas, de la pieza única de unidades.
import { bultosYSueltas } from "@/lib/unidades/reglaDeUnidades";
// La MISMA regla que usa la hoja de Corregir para decir "Ya decidido": una
// decisión vale para una fila solo si sus dos precios son los de esa fila.
import { DECISION_DE_PRECIO, decisionVigente } from "@/lib/compras-proveedor/decisionDePrecio";
import { formatearMoneda } from "@/lib/moneda";
import { esRenglonDeCambio } from "@/lib/compras-proveedor/comprobante/lector/lecturaInterpretada";

/**
 * LAS LÍNEAS DEL PEDIDO QUE SOLO TRAEN CAMBIOS DE MERCADERÍA.
 *
 * Los renglones del papel vinculados a una línea del pedido: si TODOS los que
 * apuntan a una línea son cambios (`esRenglonDeCambio`), esa línea no recibió
 * nada de ningún papel. Con uno solo que no sea cambio, la línea queda como
 * está: lo trajo ese otro renglón.
 *
 * @param lineas  `[{ pedidoDetalleId, cantidad, subtotalImpreso,
 *                subtotalCorregido, costoFinalRenglon, netoUnitario, tipoRenglon }]`
 * @returns Set de ids de línea del pedido
 */
export function detallesQueSoloTraenCambios(lineas = []) {
  const deCambio = new Set();
  const conOtraCosa = new Set();
  for (const l of Array.isArray(lineas) ? lineas : []) {
    const id = Number(l?.pedidoDetalleId);
    if (!Number.isFinite(id) || id <= 0) continue;
    (esRenglonDeCambio(l) ? deCambio : conOtraCosa).add(id);
  }
  return new Set([...deCambio].filter((id) => !conOtraCosa.has(id)));
}

/**
 * ── UN CAMBIO NO MUEVE STOCK NI COSTO AL RECIBIR (Emanuel, 2026-11-25) ────
 *
 * Factura P 0100-00189744: CUNNINGTON 0,001 con importe 0, guardada como
 * bonificado y vinculada a su línea del pedido, decía "Entran 0.001 u al
 * stock". La pantalla ya no la cuelga de esa línea, pero el cierre no confía
 * en la pantalla: lo contado que llegue para una línea que solo trae cambios
 * —la pantalla arranca lo contado con lo pedido— se pone en cero, sin sueltas,
 * físicas ni kilos, y su costo no se escribe.
 *
 * Una línea que alguien marcó "llegó sin papel" no se toca: ahí es una persona
 * diciendo que la mercadería llegó.
 *
 * MODIFICA los mapas que recibe, que son los del cuerpo del pedido de cierre,
 * y devuelve las líneas que tocó.
 */
export function sinMovimientoDeLosCambios({
  detalles = new Set(),
  recibidos = {},
  kgRecibidos = {},
  sueltas = {},
  fisicas = {},
  costosExcluidos = new Set(),
  costosAceptados = new Set(),
  llegaronSinPapel = new Set(),
} = {}) {
  const tocadas = [];
  for (const id of detalles) {
    if (llegaronSinPapel.has(id)) continue;
    recibidos[id] = 0;
    delete kgRecibidos[id];
    delete sueltas[id];
    delete fisicas[id];
    costosExcluidos.add(id);
    costosAceptados.delete(id);
    tocadas.push(id);
  }
  return tocadas;
}

/** Lo que una línea sin comprobante puede haber hecho. */
export const LLEGADA = Object.freeze({
  /** Llegó sin papel: entra con lo pedido, que es lo único que se sabe. */
  LLEGO: "LLEGO",
  /** No llegó: no entra al stock. Es la respuesta por omisión. */
  NO_LLEGO: "NO_LLEGO",
});

/**
 * ── SIEMPRE SE TIENE QUE PODER RECIBIR ────────────────────────────────────
 *
 * Regla de Emanuel (2026-10-10, Secco #256): no se pueden prever todos los
 * formatos de papel, y una boleta mal leída no puede dejar la mercadería afuera
 * hasta que alguien arregle el sistema.
 *
 * Con un comprobante que NO CIERRA (MAL_LEIDO) se recibe igual: entra el stock
 * de lo vinculado, con las conversiones de siempre, y NINGÚN costo se toca —es
 * "dejar el que tenía" en cada renglón—, porque los precios salen de una lectura
 * que no se pudo verificar. El pedido queda marcado para la segunda revisión,
 * con el motivo dicho.
 *
 * SIN_TOTAL no entra acá: es un papel que no trae total, no uno que no cierra,
 * y tiene su propio camino desde antes.
 *
 * @param comprobantes  los del pedido: `{ estado, diferenciaCentavos, numero }`
 * @returns `{ noCierra, motivo }` — el motivo, en castellano, para guardar.
 */
export function papelQueNoCierra(comprobantes = []) {
  const malos = (Array.isArray(comprobantes) ? comprobantes : []).filter((c) => c?.estado === "MAL_LEIDO");
  if (!malos.length) return { noCierra: false, motivo: null };
  const partes = malos.map((c) => {
    const nombre = c?.numero ? `la factura ${c.numero}` : "la factura";
    const dif = Number(c?.diferenciaCentavos);
    return Number.isFinite(dif) && dif !== 0
      ? `${nombre} no cerraba por ${formatearMoneda(Math.abs(dif) / 100)}`
      : `${nombre} no cerraba`;
  });
  return {
    noCierra: true,
    motivo:
      `Recibida sin cerrar: ${partes.join("; ")}. ` +
      "Entró el stock de lo vinculado y los costos quedaron como estaban.",
  };
}

const esNumero = (v) => {
  if (v === null || v === undefined || v === "") return false;
  return Number.isFinite(Number(v));
};

/**
 * ── EL FIAMBRE DE PESO VARIABLE QUE EL PAPEL FACTURA EN KILOS, AL CERRAR ──
 *
 * Das #255, 2026-10-10: "SALAME MILAN FELA · 10,94 × 9.375,87". Los 10,94 son
 * kilos, no piezas: lo decide el producto con `kilosQueFacturaElRenglon`, la
 * MISMA función que la tarjeta y la hoja. En esas líneas:
 *
 *   · entra al stock lo que pesó: los kilos de la hoja, o si nadie los tocó,
 *     los del papel —nunca piezas × peso de referencia, que daría 10,94 × 1,8
 *     = 19,7 kg sobre un salame que pesó 10,94—;
 *   · el papel no dice cuántas piezas entraron, así que un "recibido" igual a
 *     sus kilos es el número viejo de la pantalla —los kilos leídos como
 *     unidades— y no un conteo. No se toma como piezas, y por eso el peso
 *     promedio no se recalcula: nunca se inventa un conteo.
 *
 * Fuera de ese caso devuelve lo de siempre: las piezas son lo recibido y los
 * kilos, los de la hoja si los hay.
 *
 * @param kilosDelPapel    lo que devolvió `kilosQueFacturaElRenglon`
 * @param cantRecibida     lo declarado en el campo de cantidad, o 0
 * @param seDeclaro        si alguien declaró una cantidad
 * @param kilosDeLaHoja    los kilos de la hoja, o null si no hay
 * @returns `{ vieneEnKilos, piezasContadas, kilosQueEntran, cantidadRecibidaAGuardar }`
 *          — el peso promedio se recalcula solo con `piezasContadas > 0`.
 */
export function fiambreAlCerrar({ kilosDelPapel, cantRecibida = 0, seDeclaro = false, kilosDeLaHoja = null } = {}) {
  const vieneEnKilos = kilosDelPapel?.cantidadEnKilos === true;
  const hayKilosDeLaHoja = esNumero(kilosDeLaHoja) && Number(kilosDeLaHoja) > 0;
  const piezasContadas =
    vieneEnKilos && Number(cantRecibida) === Number(kilosDelPapel.kilos) ? 0 : Number(cantRecibida) || 0;
  const kilosQueEntran = hayKilosDeLaHoja
    ? Number(kilosDeLaHoja)
    : vieneEnKilos && seDeclaro
      ? Number(kilosDelPapel.kilos)
      : null;
  return {
    vieneEnKilos,
    piezasContadas,
    kilosQueEntran,
    // En lo que viene en kilos, las piezas son las contadas o nada.
    cantidadRecibidaAGuardar: vieneEnKilos ? (piezasContadas > 0 ? piezasContadas : null) : Number(cantRecibida) || 0,
  };
}

/**
 * EL RESUMEN QUE LA PANTALLA TIENE QUE DECIR ANTES DE CERRAR.
 *
 * @param filas           las del comprobante, como las arma `filasDeConciliacion`
 * @param sinComprobante  las líneas del pedido que ningún comprobante trajo
 * @param llegadas        `{ [pedidoDetalleId]: LLEGADA }` lo contestado hasta ahora
 */
export function resumenDelCierre({ filas = [], sinComprobante = [], llegadas = {} } = {}) {
  // Los envases no se miran ni se vinculan: no son mercadería. Ver `envase.js`.
  // Y lo que no vino tampoco: no queda nada a medias en algo que no está.
  const lista = (Array.isArray(filas) ? filas : []).filter((f) => !esFilaDeEnvase(f) && f?.noVino !== true);
  const huerfanas = Array.isArray(sinComprobante) ? sinComprobante : [];

  // PRODUCTOS, no renglones (2026-12-31): un pago con su regalo son dos
  // renglones de un producto, y sin mirar es uno.
  const cuantos = (cumple) => cuantosProductos(lista.filter(cumple));
  const sinRevisar = cuantos((f) => f?.revisada !== true);
  const preciosSinContestar = cuantos((f) => hayQueDecidirElPrecio(f));
  // Los saltos que suben más del 35 % sin elegir: éstos SÍ frenan el cierre.
  const preciosSinElegir = cuantos((f) => subaSinElegir(f));
  const sinVincular = cuantos((f) => estadoDeLinea(f) === ESTADO_LINEA.SIN_VINCULAR);

  // Sin factura, los que nadie tildó pero ya tienen una cantidad distinta de la
  // pedida: el tilde vive en la pantalla y se pierde al recargar, lo contado no.
  // Ésos entran con lo contado.
  const sinMirarYaContados = lista.filter(
    (f) =>
      f?.sinPapel === true &&
      f?.revisada !== true &&
      (Number(f?.cantidad) !== Number(f?.cantidadPedida) || Number(f?.unidadesSueltas) > 0)
  ).length;

  // Las huérfanas se cuentan por lo que se contestó. Sin respuesta, NO LLEGÓ:
  // el default es el que no inventa mercadería.
  const llegaron = huerfanas.filter((d) => llegada(d, llegadas) === LLEGADA.LLEGO);

  return {
    sinMirarYaContados,
    renglones: lista.length,
    /** Cuántos PRODUCTOS distintos trae el papel, que es lo que dice el texto. */
    productos: cuantosProductos(lista),
    sinRevisar,
    preciosSinContestar,
    preciosSinElegir,
    sinVincular,
    sinComprobante: huerfanas.length,
    llegaron: llegaron.length,
    noLlegaron: huerfanas.length - llegaron.length,
  };
}

/** ¿Hay algo que decir antes de cerrar? */
export function hayQueAvisar(r) {
  if (!r) return false;
  return (
    r.sinComprobante > 0 || r.sinRevisar > 0 || r.preciosSinContestar > 0 || r.preciosSinElegir > 0 || r.sinVincular > 0
  );
}

/**
 * ¿HAY ALGO QUE NO DEJA CERRAR? El texto, o null.
 *
 * Solo los saltos que suben más del 35 % sin elegir (`subaSinElegir`). Lo
 * demás se avisa y se puede cerrar igual.
 */
export function loQueNoDejaCerrar(r) {
  const n = Number(r?.preciosSinElegir) || 0;
  if (n === 0) return null;
  return n === 1
    ? "Un producto sube más del 35 % y no elegiste qué precio queda. Abrí Corregir y elegí uno."
    : `${n} productos suben más del 35 % y no elegiste qué precio queda. Abrí Corregir y elegí uno en cada uno.`;
}

/** Lo que queda a medias, en una frase y sin adornos. `null` si no queda nada. */
//
// `sinPapel`: el pedido llegó sin factura y los productos son los del PEDIDO.
// Decir "del papel" ahí nombra algo que no existe.
export function textoDeLoQueQueda(r, { sinPapel = false } = {}) {
  if (!r) return null;
  const partes = [];
  if (r.sinRevisar > 0) partes.push(`${r.sinRevisar} sin mirar`);
  if (r.preciosSinContestar > 0) partes.push(`${r.preciosSinContestar} con el precio sin contestar`);
  if (r.sinVincular > 0) partes.push(`${r.sinVincular} sin vincular`);
  if (!partes.length) return null;
  // Todos los números cuentan productos, con el criterio de `cuantosProductos`:
  // dos renglones del mismo producto son uno, también los que faltan mirar.
  const deDonde = sinPapel ? "del pedido" : "del papel";
  const cabeza =
    r.productos === 1 ? `Del único producto ${deDonde}` : `De los ${r.productos} productos ${deDonde}`;
  return `${cabeza}: ${partes.join(" · ")}.`;
}

/**
 * QUÉ PASA CON CADA COSA QUE QUEDA A MEDIAS SI SE CIERRA IGUAL (2026-12-30).
 *
 * Una frase por cosa, y solo si la hay. Cada una está mirada contra
 * `recibir/[id]/route.js`:
 *
 *   · precio sin contestar: el costo se escribe solo si alguien lo aceptó
 *     (`costoMaestroDeLaLectura`), así que queda el que había;
 *   · sin vincular: entra al stock lo que está atado a una línea del pedido, y
 *     la deuda es el papel entero (`totalAPagarDelComprobante`);
 *   · sin factura y sin mirar: viaja lo que muestra la pantalla, que arranca en
 *     lo pedido. Con "Cargar a mano" no hubo pedido: es lo que se cargó.
 *
 * Con algo que no deja cerrar no se dice nada de esto: no se cierra.
 */
export function quePasaConLoQueQueda(r, { sinPapel = false, sinPedidoPrevio = false } = {}) {
  if (!r || loQueNoDejaCerrar(r)) return [];
  const frases = [];
  if (r.preciosSinContestar > 0) {
    frases.push(`En ${r.preciosSinContestar === 1 ? "ese producto" : "esos productos"} tu costo queda como está.`);
  }
  if (r.sinVincular > 0) frases.push("Lo que no tiene producto no entra al stock, aunque se paga.");
  if (sinPapel && r.sinRevisar > 0) {
    const cual = sinPedidoPrevio ? "la cantidad cargada" : "la cantidad pedida";
    frases.push(
      `Lo que no miraste entra con ${cual}${!sinPedidoPrevio && r.sinMirarYaContados > 0 ? ", o con la que ya habías contado" : ""}.`
    );
  }
  return frases;
}

/**
 * LO QUE SE LE MANDA AL SERVIDOR PARA CADA LÍNEA SIN COMPROBANTE.
 *
 * Explícito y por línea: la que llegó entra con lo pedido —que es el único
 * número que existe, porque no hay papel que diga otra cosa— o con lo que
 * alguien escribió en su lugar, y la que no llegó entra en CERO. Sin esto el
 * servidor completaba con la cantidad pedida y metía al stock lo que nadie vio.
 */
export function recibidosDeLasHuerfanas({ sinComprobante = [], llegadas = {}, contados = {} } = {}) {
  const out = {};
  for (const d of Array.isArray(sinComprobante) ? sinComprobante : []) {
    const id = d?.pedidoDetalleId;
    if (id == null) continue;
    out[id] = llegada(d, llegadas) === LLEGADA.LLEGO ? cantidadSinPapel(d, contados) : 0;
  }
  return out;
}

/**
 * CUÁNTO ENTRA DE UNA LÍNEA QUE LLEGÓ SIN PAPEL: lo pedido, salvo que alguien
 * haya escrito otra cosa (Mauro, 2026-10-26: "entra con la cantidad pedida, que
 * se puede cambiar").
 */
export function cantidadSinPapel(d, contados = {}) {
  const escrita = contados?.[d?.pedidoDetalleId];
  if (esNumero(escrita)) return Number(escrita);
  return esNumero(d?.cantidadPedida) ? Number(d.cantidadPedida) : 0;
}

/**
 * LO ELEGIDO EN EL GRUPO "NO ESTÁN EN NINGUNA BOLETA", como `LLEGADA`.
 *
 * Se guarda en la línea del pedido —`llegoSinPapel`— apenas se toca el botón, y
 * de ahí lo leen la pantalla, la cuenta de llegados y el cierre. Nadie contestó
 * es NO_LLEGO: el default que no inventa mercadería. Un mapa explícito manda
 * sobre lo guardado.
 */
export function llegada(d, llegadas = {}) {
  const dicha = llegadas?.[d?.pedidoDetalleId];
  if (dicha === LLEGADA.LLEGO || dicha === LLEGADA.NO_LLEGO) return dicha;
  return d?.llegoSinPapel === true ? LLEGADA.LLEGO : LLEGADA.NO_LLEGO;
}

/**
 * LAS LÍNEAS QUE LLEGARON SIN PAPEL, por su id: el servidor no les toca el costo
 * y suman al total a pagar (`cuentaDelCierre`). Van igual por la pantalla y por
 * el chat.
 */
export function llegaronSinPapel({ sinComprobante = [], llegadas = {} } = {}) {
  return (Array.isArray(sinComprobante) ? sinComprobante : [])
    .filter((d) => d?.pedidoDetalleId != null && llegada(d, llegadas) === LLEGADA.LLEGO)
    .map((d) => d.pedidoDetalleId);
}

/**
 * LO QUE SE LE MANDA AL SERVIDOR, ENTERO Y EXPLÍCITO.
 *
 * El servidor ya no completa lo que falta, así que esta función es la que dice
 * qué entra por cada línea del pedido. Tres fuentes, en este orden:
 *
 *   1. LO QUE LA PERSONA CONTÓ. Manda sobre todo lo demás: es alguien mirando
 *      la mercadería.
 *   2. LO QUE DICE EL PAPEL, para los renglones que un comprobante trajo y
 *      nadie contó. No es inventar: el proveedor afirma por escrito que mandó
 *      eso, y la cantidad va en la ESCALA DEL PEDIDO —los 80 del papel son 8
 *      bultos— que es la misma conversión que muestra la pantalla.
 *   3. LA RESPUESTA POR LÍNEA para las que ningún comprobante trajo: lo pedido
 *      —o lo escrito— si llegó sin papel, CERO si no.
 *
 * Y las del papel se SUMAN por línea de pedido: dos renglones pueden traer el
 * mismo producto —las líneas 120 y 121 del comprobante 5 van las dos al detalle
 * 2565— y pisar en vez de sumar perdería uno de los dos.
 */
/**
 * LAS LÍNEAS CUYO COSTO EL CIERRE NO TOCA: LAS QUE LLEGARON SIN PAPEL.
 *
 * Sin factura no hay un costo nuevo que conocer: el de la línea es una copia
 * del catálogo tomada al armar el pedido. Escribirlo al recibir no agrega nada
 * cuando coinciden, y cuando no coinciden PISA lo más nuevo — por ejemplo el
 * costo que alguien acaba de corregir con el lápiz a editar producto, que es
 * justamente cómo se corrige un costo en un pedido sin factura.
 *
 * Va a `costosExcluidos` de la ruta de recibir, que es la exclusión que la
 * frontera de costo ya respeta siempre.
 *
 * ── Y LAS QUE ALGUIEN DECIDIÓ "DEJAR EL QUE TENÍA" ─────────────────────
 *
 * Con papel, la otra forma de no tocar el costo es la decisión explícita:
 * "Dejar el que tenía" significa recibir la mercadería y NO actualizar el
 * costo maestro desde esa línea. Sin esto, la decisión quedaba guardada y el
 * cierre igual intentaba escribir el costo de la línea: con el freno de
 * variación encendido eso era un 409 sin salida, porque la hoja ya no tenía
 * nada más que ofrecer.
 *
 * La decisión se lee con `decisionVigente` y no con la última guardada para
 * el producto: vale solo si el precio del papel y el costo de la línea son los
 * mismos sobre los que se decidió. Una decisión vieja, tomada contra otros
 * números, no excluye nada. Y es por LÍNEA: otra línea del mismo pedido sigue
 * pasando por el freno.
 *
 * @returns ids de línea del pedido.
 */
export function costosQueNoSeTocan(filas = []) {
  const ids = (Array.isArray(filas) ? filas : [])
    .filter((f) => f?.pedidoDetalleId != null)
    .filter(
      (f) => f?.sinPapel === true || decisionVigente(f)?.decision === DECISION_DE_PRECIO.DEJA_EL_MIO
    )
    .map((f) => f.pedidoDetalleId);
  // Dos renglones del papel pueden apuntar a la misma línea del pedido.
  return [...new Set(ids)];
}

export function recibidosDelCierre(args = {}) {
  return loQueEntraPorLinea(args).recibidos;
}

/**
 * LAS UNIDADES SUELTAS QUE VIAJAN AL CIERRE: las que el papel —o lo pedido, en
 * una línea que llegó sin papel— trae además de los bultos enteros, y las que
 * una persona anotó en Corregir, que mandan.
 *
 * Es la otra mitad de `recibidosDelCierre`: ver `partirEnBultos`.
 *
 * @param sueltas  `{ detalleId: unidades }` que la pantalla lleva de Corregir
 */
export function sueltasDelCierre({ sueltas = {}, ...args } = {}) {
  const out = { ...loQueEntraPorLinea(args).sueltas };
  for (const [id, valor] of Object.entries(sueltas || {})) {
    if (esNumero(valor)) out[id] = Number(valor);
  }
  return out;
}

/**
 * LO QUE SE MANDA A RECIBIR, los cuatro mapas juntos y los motivos: por la
 * pantalla y por el chat salen de acá, y con los mismos se calcula el total a
 * pagar.
 *
 * De la que «No llegó» no entra nada, aunque antes se le hubieran contado
 * sueltas: viajaban igual y entraban al stock (2027-01-01).
 *
 * @param contado      lo de `loContadoDelCierre`
 * @param kgRecibidos  lo de `kilosDelCierre`
 */
export function loQueSeMandaARecibir({ filas, sinComprobante, llegadas = {}, contado, kgRecibidos }) {
  const linea = { filas, sinComprobante, llegadas, contados: contado.contados };
  const entra = {
    recibidos: recibidosDelCierre(linea),
    // Lo que no completa un bulto viaja como sueltas, nunca como bultos con
    // decimales: ver `sueltasDelCierre`.
    sueltas: sueltasDelCierre({ ...linea, sueltas: contado.sueltas }),
    fisicas: { ...contado.fisicas },
    // Lo que el papel dice del fiambre que viene en kilos son kilos, y viajan en
    // su mapa: ver `kilosDelCierre`.
    kgRecibidos: { ...kgRecibidos },
    motivos: { ...contado.motivos },
  };
  for (const d of sinComprobante ?? []) {
    const id = d?.pedidoDetalleId;
    if (id == null || llegada(d, llegadas) === LLEGADA.LLEGO) continue;
    for (const mapa of [entra.sueltas, entra.fisicas]) if (esNumero(mapa[id])) mapa[id] = 0;
    delete entra.kgRecibidos[id];
  }
  return entra;
}

/**
 * DE LO QUE LLEVA LA PANTALLA, QUÉ ES UN CONTEO (2026-12-30).
 *
 * En una línea con papel hay un conteo solo si alguno de sus renglones está
 * revisado y la cantidad la puso una persona en Corregir. No lo son:
 *
 *   · "✓ Coincide" (`comoElPapel`): dice que llegó lo del papel. Con dos
 *     renglones de la misma línea que no se juntaron, es la suma de los dos y
 *     no el último que se tocó;
 *   · lo pedido, con lo que arranca la pantalla (`porDefecto`): al recargar, un
 *     "✓ Coincide" vuelve marcado y la cantidad vuelve a ser la pedida.
 *
 * Ahí manda el papel en los cuatro mapas a la vez. Antes solo mandaba en los
 * bultos, y las unidades que entran quedaban en las de un solo renglón o en las
 * de un conteo que ya no vale.
 *
 * ── LOS KILOS TAMBIÉN (2027-01-01) ─────────────────────────────────────────
 *
 * Papel 10 piezas y 41 kg, contadas 8 y pesados 33,5, y después desmarcado:
 * entraban las 10 del papel con los 33,5 pesados. Lo que se factura en kilos se
 * puede pesar sin contar piezas, y eso sí es un conteo (`soloLaPesaron`).
 *
 * ── Y EL MOTIVO, CON LO QUE EXPLICABA (2027-01-01) ─────────────────────────
 *
 * Contado de menos por «Faltante» y desmarcado, entraba lo del papel y la línea
 * quedaba recibida con el motivo; y con un motivo la ruta no controla la escala.
 * Va en null y no se saca: lo que no viaja, la ruta lo deja como está escrito.
 *
 * @returns `{ contados, sueltas, fisicas, kgRecibidos, motivos }`
 */
export function loContadoDelCierre({
  filas = [],
  recibidos = {},
  sueltas = {},
  fisicas = {},
  kgRecibidos = {},
  motivos = {},
  comoElPapel = {},
  porDefecto = {},
} = {}) {
  const out = { contados: { ...recibidos }, sueltas: { ...sueltas }, fisicas: { ...fisicas }, kgRecibidos: { ...kgRecibidos }, motivos: { ...motivos } };
  const porLinea = new Map();
  for (const f of filas) {
    if (f?.pedidoDetalleId == null || f.sinPapel === true) continue;
    porLinea.set(f.pedidoDetalleId, [...(porLinea.get(f.pedidoDetalleId) ?? []), f]);
  }
  for (const [id, renglones] of porLinea) {
    if (laContoAlguien({ id, renglones, recibidos, comoElPapel, porDefecto })) continue;
    delete out.contados[id];
    if (!soloLaPesaron({ id, renglones, kgRecibidos, motivos, comoElPapel })) {
      delete out.kgRecibidos[id];
      // El de la que «No vino» queda como estaba.
      if (motivos[id] != null && !renglones.every((f) => f.noVino === true)) out.motivos[id] = null;
    }
    // Lo que el papel dice en kilos no dice piezas: va por `kilosDelCierre`.
    if (renglones.some((f) => f.cantidadEnKilos === true)) continue;
    if (esNumero(sueltas[id])) out.sueltas[id] = loQueEntraPorLinea({ filas: renglones }).sueltas[id] ?? 0;
    // Las unidades viajan siempre, también si nadie tocó nada: con dos renglones
    // la ruta no controla la escala, y sin este número la deduce.
    const unidades = unidadesDeLosRenglones(renglones);
    if (unidades === null) delete out.fisicas[id];
    else out.fisicas[id] = unidades;
  }
  return out;
}

/** ¿Lo que la pantalla lleva de esta línea lo contó una persona? Ver `loContadoDelCierre`. */
export function laContoAlguien({ id, renglones = [], recibidos = {}, comoElPapel = {}, porDefecto = {} } = {}) {
  const esLaPedida = id in porDefecto && Number(porDefecto[id]) === Number(recibidos[id]);
  return renglones.some((f) => f?.revisada === true) && esNumero(recibidos[id]) && comoElPapel[id] !== true && !esLaPedida;
}

/** ¿La pesó alguien sin contar piezas? Pasa donde el papel factura los kilos: ahí lo guardado son los kilos, o el motivo. */
const soloLaPesaron = ({ id, renglones, kgRecibidos = {}, motivos = {}, comoElPapel = {} }) =>
  renglones.some((f) => f.cantidadEnKilos === true) &&
  renglones.some((f) => f.revisada === true) &&
  comoElPapel[id] !== true &&
  (kgRecibidos[id] != null || motivos[id] != null);

/**
 * LO CONTADO DE ESTA LÍNEA, con los nombres de la línea del pedido (2027-01-01).
 *
 * Con esto abre Corregir y se arma la fila sin factura. La hoja arrancaba con la
 * fila de la última conciliación, que guardar no vuelve a pedir: contados 11
 * bultos y 2 sueltas, al reabrir decía los 10 del papel y otro toque los pisaba.
 *
 * Con factura, qué es un conteo lo dicen `laContoAlguien` y `soloLaPesaron`.
 *
 * Sin factura no hay papel al que volver: es lo que la pantalla lleva, lo pedido
 * si nadie contó.
 *
 * @param fila   la que se corrige; sin factura alcanzan `sinPapel` y su línea
 * @param lleva  los mapas de la pantalla, y `filas` con la marca que se ve
 * @returns null si no hay un conteo
 */
export function loContadoDeLaLinea(fila, lleva = {}) {
  const id = fila?.pedidoDetalleId;
  if (id == null || fila.noVino === true) return null;
  const { recibidos = {}, sueltas = {}, fisicas = {}, kgRecibidos = {}, motivos = {} } = lleva;
  let cantidadRecibida = recibidos[id];
  if (fila.sinPapel === true) {
    if (!esNumero(cantidadRecibida)) return null;
  } else {
    const renglones = renglonesDeLaLinea(fila, lleva.filas);
    if (!laContoAlguien({ ...lleva, id, renglones })) {
      if (!(fila.cantidadEnKilos === true && soloLaPesaron({ ...lleva, id, renglones }))) return null;
      cantidadRecibida = null;
    }
  }
  return {
    cantidadRecibida,
    unidadesSueltas: sueltas[id] ?? null,
    unidadesFisicas: fisicas[id] ?? null,
    kgRecibidos: kgRecibidos[id] ?? null,
    motivoPrincipal: motivos[id]?.principal ?? null,
    motivoDetalle: motivos[id]?.detalle ?? null,
  };
}

/** Los renglones del papel que van a la misma línea del pedido que `fila`, sin los que no vinieron. */
export const renglonesDeLaLinea = (fila, filas = []) =>
  filas.filter((f) => f?.pedidoDetalleId != null && f.pedidoDetalleId === fila?.pedidoDetalleId && f.noVino !== true && f.sinPapel !== true);

/**
 * LA LÍNEA ENTERA, PARA CONTARLA UNA SOLA VEZ (2026-12-30).
 *
 * El pago y el regalo del mismo producto son dos renglones y una sola línea del
 * pedido, con un solo lugar para lo contado. Corregir abría con lo de un
 * renglón, y contar los 18 pagos pisaba los 6 de regalo. Con más de un renglón,
 * se cuenta y se compara contra la suma.
 *
 * @param fila  la que se está corrigiendo
 * @returns null si la línea viene en un solo renglón (o unos en kilos y otros no), o
 *   `{ renglones, unidades, kilos }`: las unidades de cada renglón, la suma —null
 *   si de alguno no se sabe— y los kilos que dice el papel —null si a alguno le
 *   faltan—. Lo ya contado lo da `loContadoDeLaLinea`.
 */
export function laLineaEntera(fila, { filas = [] } = {}) {
  if (fila?.noVino === true) return null;
  const renglones = renglonesDeLaLinea(fila, filas);
  if (renglones.length < 2) return null;
  // Facturada en kilos, el papel no dice cuántas piezas son: se suman los kilos.
  const enKilos = renglones.some((f) => f.cantidadEnKilos === true);
  if (enKilos && !renglones.every((f) => f.cantidadEnKilos === true)) return null;
  const unidades = enKilos ? null : unidadesDeLosRenglones(renglones);
  return {
    renglones: unidades === null ? null : renglones.map((f) => unidadesDeLosRenglones([f])),
    unidades,
    kilos: kilosQueTraeElPapel(renglones),
  };
}

/** "Viene en 2 renglones: 18 + 6. Contá todo junto." */
export const textoDeLaLineaEntera = (linea) =>
  linea?.renglones ? `Viene en ${linea.renglones.length} renglones: ${linea.renglones.join(" + ")}. Contá todo junto.` : null;

/** ¿Se sabe cuántas unidades son las de este renglón? El regalo que no se pudo leer al lado de un pago leído, no. */
const seSabeCuantasSon = (f, renglones) =>
  f.unidad?.requiereDecision !== true && !(f.bonificado === true && f.unidad == null && renglones.some((r) => r.unidad != null));

/**
 * Las unidades que traen estos renglones del papel, sin los que no vinieron. Si
 * de alguno no se saben, null: una suma a medias se lee como la entera.
 */
export function unidadesDeLosRenglones(renglones) {
  const vinieron = renglones.filter((f) => f.noVino !== true);
  let suma = 0;
  for (const f of vinieron) {
    const unidades = seSabeCuantasSon(f, vinieron) ? unidadesFisicasDeLaFactura(f) : null;
    if (unidades === null) return null;
    suma += unidades;
  }
  // 7 ÷ 12 × 12 no da 7 exacto.
  return Math.round(suma * 1e6) / 1e6;
}

/**
 * ── LOS BULTOS QUE NO SE COMPLETAN VAN COMO SUELTAS, NO COMO DECIMALES ────
 *
 * Arcor, 2026-10-27: el cierre rechazó la compra entera con "cantidad debe ser
 * un entero". El campo de bultos solo admite enteros —el servidor multiplica
 * por el factor del bulto y no adivina—, y esta función le mandaba lo que dice
 * el papel convertido a la escala del pedido, que puede no completar un bulto:
 * 30 unidades de un bulto de 12 son 2,5 bultos. `deducirUnidad` lo deja así a
 * propósito —"se dice, no se redondea"— y acá se mandaba tal cual.
 *
 * La forma exacta de decir 2,5 bultos de 12 ya existía: 2 bultos y 6 sueltas,
 * que es como lo carga una persona en Corregir y como el servidor lo guarda y
 * lo valoriza. Nada se redondea: si las unidades no dan un número entero, la
 * cantidad va como venía y el cierre la frena nombrando el producto.
 *
 * @returns `{ enteros, sueltas }`, o null si no corresponde partir.
 */
// Parte con PISO, con la pieza (`bultosYSueltas`, tanda 17): -0,5 bultos de 12
// dan -1 bulto y 6 sueltas, así un papel con cantidad negativa (una nota de
// crédito) deja la cantidad en -1 y el cierre lo frena por negativo.
// `fromUnidades` truncaría a 0 y -6, y por eso no se usa acá.
function partirEnBultos(cantidad, { factorPack, enBultos }) {
  const factor = Number(factorPack);
  if (Number.isInteger(cantidad) || !enBultos || !Number.isFinite(factor) || factor <= 1) return null;
  const unidades = cantidad * factor;
  const exactas = Math.round(unidades);
  if (Math.abs(unidades - exactas) > 1e-6) return null;
  const { completos, sueltas } = bultosYSueltas({ unidades: exactas, factor });
  return { enteros: completos, sueltas };
}

function loQueEntraPorLinea({
  filas = [],
  sinComprobante = [],
  llegadas = {},
  contados = {},
} = {}) {
  const delPapel = {};
  // Las unidades del papel que no completan un bulto, por línea, con el factor
  // para juntarlas cuando dos renglones suman uno entero.
  const sueltasDelPapel = {};
  const factorDe = {};
  // ── EL FIAMBRE QUE VIENE EN KILOS NO DICE PIEZAS ──────────────────────
  //
  // En el Salame de Das #255 el papel dice 10,94 KILOS. Mandarlos acá, que es
  // el mapa de PIEZAS, era lo que el cierre rechazaba —"cantidad debe ser un
  // entero"— y, si pasara, lo que entraría como 10,94 piezas. Lo que dice el
  // papel de esas líneas va por `kilosDelCierre`; acá solo van piezas que
  // alguien contó de verdad.
  const enKilos = new Map();
  for (const f of Array.isArray(filas) ? filas : []) {
    const id = f?.pedidoDetalleId;
    // Lo que una persona dijo que no vino no entra: ni stock ni costo.
    if (id == null || f?.noVino === true) continue;
    if (f?.cantidadEnKilos === true && !sonPiezasSinPesar(f, renglonesDeLaLinea(f, filas))) {
      enKilos.set(String(id), f);
      continue;
    }
    const cantidad = Number(cantidadEnEscalaDelPedido(f));
    if (!Number.isFinite(cantidad)) continue;
    const partida = partirEnBultos(cantidad, { factorPack: f?.factorPack, enBultos: quedoEnBultos(f) });
    if (partida) {
      delPapel[id] = (delPapel[id] ?? 0) + partida.enteros;
      sueltasDelPapel[id] = (sueltasDelPapel[id] ?? 0) + partida.sueltas;
      factorDe[id] = Number(f.factorPack);
      continue;
    }
    delPapel[id] = (delPapel[id] ?? 0) + cantidad;
  }
  // Dos renglones de 6 sueltas en bultos de 12 son un bulto más.
  for (const [id, sueltas] of Object.entries(sueltasDelPapel)) {
    const partidas = bultosYSueltas({ unidades: sueltas, factor: factorDe[id] });
    delPapel[id] += partidas.completos;
    sueltasDelPapel[id] = partidas.sueltas;
  }

  const out = { ...delPapel };
  const sueltas = { ...sueltasDelPapel };
  // Lo contado está en la escala de la LÍNEA DEL PEDIDO, no en la del papel:
  // para partirlo hace falta saber si esa línea se pide en bultos, y de cuántos.
  const lineaDelPedido = new Map();
  for (const f of Array.isArray(filas) ? filas : []) {
    if (f?.pedidoDetalleId == null || lineaDelPedido.has(String(f.pedidoDetalleId))) continue;
    lineaDelPedido.set(String(f.pedidoDetalleId), f);
  }
  // ── LO CONTADO POR UNA PERSONA PISA LO QUE DICE EL PAPEL, Y SOLO ESO ─────
  //
  // `contados` es lo que lleva la pantalla, y la pantalla lo arranca con LO
  // PEDIDO. Sobre una línea con papel eso no es un conteo: en la boleta de
  // cigarrillos de Mauro (2026-11-06) el renglón decía 10 unidades, lo pedido
  // eran 6 bultos de 10, y el cierre entraba 60. Sobre una línea con papel, lo
  // contado vale solo si alguien revisó alguno de sus renglones (`revisada`:
  // guardar Corregir lo marca). Las que ningún papel trajo siguen como siempre.
  const conPapel = (Array.isArray(filas) ? filas : []).filter((f) => f?.pedidoDetalleId != null && f?.sinPapel !== true);
  const detallesConPapel = new Set(conPapel.map((f) => String(f.pedidoDetalleId)));
  const revisadaPorDetalle = new Set(conPapel.filter((f) => f?.revisada === true).map((f) => String(f.pedidoDetalleId)));
  for (const [id, valor] of Object.entries(contados || {})) {
    if (!esNumero(valor)) continue;
    if (detallesConPapel.has(String(id)) && !revisadaPorDetalle.has(String(id))) continue;
    // Sus sueltas, si las hay, son las que anotó en Corregir, no las del papel.
    delete sueltas[id];
    const fiambre = enKilos.get(String(id));
    if (fiambre) {
      // Un "contado" igual a los kilos del papel es el número viejo de la
      // pantalla, no un conteo: la misma regla que la tarjeta.
      const piezas = Number(valor) === 0 ? 0 : piezasContadasDeLaFila({ ...fiambre, cantidadRecibida: valor });
      if (piezas !== null) out[id] = piezas;
      continue;
    }
    // ── LO CONTADO TAMPOCO VIAJA COMO BULTOS CON DECIMALES ─────────────────
    //
    // Arcor #351, detalle 3270 (2026-10-27): la Presto Pronta se pidió como 0,5
    // bultos de 30 —el pedido nació de la factura, que traía 15 unidades—, y la
    // pantalla arranca lo contado con lo pedido. Ese 0,5 pisaba al papel ya
    // partido y llegaba al cierre como bultos con decimales. Es la misma
    // cantidad física que dice el papel: 0 bultos y 15 sueltas, exactas.
    const linea = lineaDelPedido.get(String(id));
    const partida = linea
      ? partirEnBultos(Number(valor), { factorPack: linea.factorPack, enBultos: linea.unidadPedido === "BULTO" })
      : null;
    if (partida) {
      out[id] = partida.enteros;
      sueltas[id] = partida.sueltas;
      continue;
    }
    out[id] = Number(valor);
  }

  // Las que ningún comprobante trajo: lo pedido puede no completar un bulto.
  const huerfanas = recibidosDeLasHuerfanas({ sinComprobante, llegadas, contados });
  for (const d of Array.isArray(sinComprobante) ? sinComprobante : []) {
    const id = d?.pedidoDetalleId;
    if (id == null || !(id in huerfanas)) continue;
    const partida = partirEnBultos(Number(huerfanas[id]), {
      factorPack: d?.factorPack,
      enBultos: d?.unidad === "BULTO",
    });
    if (!partida) continue;
    huerfanas[id] = partida.enteros;
    sueltas[id] = partida.sueltas;
  }
  return { recibidos: { ...out, ...huerfanas }, sueltas };
}

/**
 * ¿Este renglón leído "en kilos" cuenta piezas que nadie pesó?
 *
 * En un producto por kilo, una cantidad sin columna de kilos al lado se lee como
 * los kilos. Pero si otro renglón del mismo producto sí trae la columna, un
 * número entero acá son piezas: "1" al lado de "2 piezas, 8,06 kg" no es un kilo.
 */
const sonPiezasSinPesar = (f, renglones) =>
  f.cantidadEnKilos === true && Number.isInteger(Number(f.cantidad)) && renglones.some((r) => r.cantidadEnKilos !== true && Number(r.peso) > 0);

/**
 * LOS KILOS QUE TRAE EL PAPEL PARA UNA LÍNEA QUE EL DEPÓSITO CUENTA POR KILO, o
 * null (2026-12-31).
 *
 * Vengan en la cantidad (Das: "10,94") o en su columna (Paty: "3 piezas, 6,70
 * kg"), con los renglones sumados. Si a alguno le faltan es null: no se mezcla un
 * pedazo del papel con la estimación. Lo que solo se recibe en kilos
 * (`recibeEnKilos`) no pasa por acá: ahí la cantidad ya son los kilos.
 *
 * @param renglones  los de la línea que vinieron (`renglonesDeLaLinea`)
 */
export function kilosQueTraeElPapel(renglones = []) {
  const losTrae = (f) =>
    Number(f.peso) > 0 && f.recibeEnKilos !== true && (f.cantidadEnKilos === true ? !sonPiezasSinPesar(f, renglones) : f.porKilo === true);
  if (!renglones.length || !renglones.every(losTrae)) return null;
  return Math.round(renglones.reduce((a, f) => a + Number(f.peso), 0) * 1000) / 1000;
}

/**
 * LOS KILOS DE LAS PIEZAS CONTADAS QUE NADIE PESÓ, con los del papel, o null si
 * el papel no alcanza para saberlos (2026-12-31).
 *
 * Las mismas piezas que el papel, sus kilos; otras, lo que pesa cada una en ese
 * papel: 8 de 10 con 41 kg son 32,8. Sin piezas en el papel —Das, que factura
 * los kilos en la cantidad— no hay con qué hacer la cuenta y no se inventa.
 */
export function kilosDeLasPiezas({ piezas = null, piezasDelPapel = null, kilosDelPapel = null } = {}) {
  if (!(Number(kilosDelPapel) > 0)) return null;
  if (piezas === null || piezas === piezasDelPapel) return Number(kilosDelPapel);
  if (piezas === 0) return 0;
  return piezasDelPapel > 0 ? Math.round(((piezas * kilosDelPapel) / piezasDelPapel) * 1000) / 1000 : null;
}

/**
 * LOS KILOS QUE VIAJAN AL CIERRE: los que cargó una persona, y si nadie los
 * cargó, LOS DEL PAPEL (`kilosQueTraeElPapel`). Es la otra mitad de
 * `recibidosDelCierre`, que lleva las piezas.
 *
 * ── LA ESTIMACIÓN NO VIAJA (2026-12-31) ─────────────────────────────────────
 *
 * Al abrir el pedido, la pantalla y el MCP llenaban los kilos con lo PEDIDO por
 * el peso de cada pieza. Primero pisó a los del papel (#1079: la barra cremac
 * entraba con 156,772 kg en vez de 35,63) y después a lo CONTADO: papel 10,
 * contadas 8, entraban 10. Ahora de lo que nadie pesó no viaja nada, y el cierre
 * estima con lo contado (`kilosEstimados`).
 *
 * Los kilos del papel son los de SUS piezas: si se contaron otras y nadie las
 * pesó, van en proporción (`kilosDeLasPiezas`), el mismo número que mostró la
 * hoja. Con cero piezas no entra ningún kilo, y de lo que «No vino» tampoco.
 *
 * @param kgRecibidos  `{ detalleId: kilos }` que cargó una persona y valen
 *                     (`loContadoDelCierre`)
 * @param contados     `{ detalleId: cantidad }` de lo mismo
 * @param sueltas      `{ detalleId: unidades }` de lo mismo
 */
export function kilosDelCierre({ filas = [], kgRecibidos = {}, contados = {}, sueltas = {} } = {}) {
  const lista = (Array.isArray(filas) ? filas : []).filter((f) => f?.pedidoDetalleId != null && f.sinPapel !== true);
  const out = {};
  for (const [id, valor] of Object.entries(kgRecibidos || {})) {
    if (esNumero(valor) && Number(valor) > 0) out[id] = Number(valor);
  }
  for (const f of lista) {
    const id = f.pedidoDetalleId;
    const renglones = renglonesDeLaLinea(f, lista);
    if (!renglones.length) {
      delete out[id];
      continue;
    }
    if (esNumero(kgRecibidos?.[id])) continue;
    const factor = quedoEnBultos(f) ? Number(f.factorPack) || 1 : 1;
    const enPiezas = (cantidad, deMas) => (esNumero(cantidad) ? enUnidadesDeLaFila(Number(cantidad), factor) + (Number(deMas) || 0) : null);
    const delPapel = loQueEntraPorLinea({ filas: renglones });
    const kilos = kilosDeLasPiezas({
      // Lo que viene en kilos no dice piezas: contarlas no cambia lo que pesó.
      piezas: f.cantidadEnKilos === true ? null : enPiezas(contados?.[id], sueltas?.[id]),
      piezasDelPapel: enPiezas(delPapel.recibidos[id], delPapel.sueltas[id]),
      kilosDelPapel: kilosQueTraeElPapel(renglones),
    });
    if (kilos !== null) out[id] = kilos;
  }
  for (const [id, cantidad] of Object.entries(contados || {})) {
    if (esNumero(cantidad) && Number(cantidad) === 0) delete out[id];
  }
  return out;
}

/** Los kilos que alguien cargó en las líneas del pedido: `{ detalleId: kilos }`. */
export const kilosCargados = (detalles = []) =>
  Object.fromEntries(detalles.filter((d) => d.kgRecibidos != null).map((d) => [d.id, Number(d.kgRecibidos)]));
