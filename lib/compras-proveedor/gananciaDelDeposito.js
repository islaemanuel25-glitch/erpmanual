// LA GANANCIA DEL DEPÓSITO SOBRE UNA FACTURA.
//
// ── LA REGLA DE NEGOCIO ───────────────────────────────────────────────────
//
// El precio que factura el proveedor y el precio interno del ERP son dos cosas
// distintas, y LA DIFERENCIA ENTRE LOS DOS ES LA GANANCIA DEL DEPÓSITO: es el
// margen con el que el depósito le vende a los locales. Hasta acá la pantalla
// mostraba el total de la factura y nada más, así que saber cuánto se gana en
// una compra pedía hacer la cuenta a mano, renglón por renglón.
//
// ── HAY DOS SUMAS DE LÍNEAS PARECIDAS, Y NO SON LA MISMA ──────────────────
//
// Se van a confundir, así que quedan escritas juntas:
//
//   1. LA QUE ESTÁ PROHIBIDA — sumar las líneas para VERIFICAR LA LECTURA
//      contra el total impreso del papel. Vive en `verificarLecturaInterpretada`
//      (`comprobante/lector/lecturaInterpretada.js`) y ahí la suma se compara contra un número
//      que el papel trae impreso. Cuando ese total NO viene impreso y alguien
//      lo rellena con la suma de las líneas, la verificación compara la cuenta
//      contra sí misma: cierra siempre, con cero de diferencia, y el
//      comprobante queda habilitado para escribir costos. Ese agujero está
//      documentado en CLAUDE.md y no se toca.
//
//   2. LA DE ACÁ — sumar las líneas para saber CUÁNTO SE PAGA y CUÁNTO SE
//      GANA. No verifica nada, no se compara contra el papel y no habilita
//      ninguna escritura: es aritmética sobre las líneas que ya se leyeron.
//      Que el papel de Mauro no traiga total impreso no impide esta cuenta.
//
// La diferencia en una línea: la primera pregunta "¿la lectura es fiel?" y se
// contesta contra el papel; la segunda pregunta "¿cuánto gano?" y se contesta
// contra el precio interno.
//
// ── EL PRECIO INTERNO ES EL MISMO QUE COMPARA LA HOJA, POR REUSO ──────────
//
// No se elige acá qué línea tiene los dos precios: se pregunta con
// `sePuedeCompararElPrecio`, la misma función que decide si la hoja muestra las
// dos opciones o el aviso. Si mañana ese criterio cambia, este total cambia con
// él. Escrito al lado —"tiene costoFactura y costoCatalogo"— serían dos
// criterios, y el día que uno se mueva el pie diría un número que ninguna línea
// respalda.
//
// Y por eso una línea con el precio ya aceptado aporta CERO a la ganancia: al
// aceptar, el interno pasó a ser el de la factura y los dos números son el
// mismo. No hay nada especial que programar para ese caso — sale solo de usar
// los mismos dos precios que muestra la hoja.
//
// ── SOLO QUEDA AFUERA EL QUE TODAVÍA NO SE PESÓ ──────────────────────────
//
// Un producto que se mide en KILOS se valoriza por kilo, y multiplicar piezas
// por un costo por kilo daría un número inventado. Pero eso no quiere decir que
// los kilos falten: **el papel puede traerlos impresos**, y en el de Paty vienen
// en tres de los cuatro —el salame bastón, el salame picado fino y el queso
// danbo—. Esos tres se valorizan con los kilos del papel y entran en la cuenta
// como cualquier otro.
//
// El único que queda afuera es aquel cuyo papel NO trae los kilos: ahí se pesan
// al recibir y recién entonces hay número. Antes quedaban afuera los cuatro,
// porque el criterio miraba si el producto ERA fiambre en vez de mirar si los
// kilos ESTABAN — y la pantalla del #242 decía "4 de fiambre" sobre un papel
// que traía tres de esos cuatro pesados y escritos.
//
// Módulo puro: sin React y sin Prisma.

import {
  ESTADO_LINEA,
  cantidadEnEscalaDelPedido,
  contadoEnLaEscala,
  estadoDeLinea,
  importeDelPapel,
  motivoSinComparacion,
  sePuedeCompararElPrecio,
} from "@/lib/compras-proveedor/estadoDeLineaFacturada";
import { filaConLoContado } from "@/lib/compras-proveedor/costoConRegalo";
import { loFacturadoQueNoVino } from "@/lib/compras-proveedor/comprobante/loFacturadoQueNoVino";
import { formatearMoneda } from "@/lib/moneda";
// El mismo criterio de "cuántos productos hay acá" que usa la pantalla del
// pedido recibido. Escribir otro al lado sería tener dos, que es el defecto que
// este módulo ya pagó cuatro veces.
import { cuantosProductos } from "@/lib/compras-proveedor/loQueEntro";
import { unidadesFisicasDe } from "@/lib/transferencias/recepcion";
import { bultosEnFraccion } from "@/lib/unidades/reglaDeUnidades";

/** Unidades a bultos con fracción, con la pieza única y el factor de la fila (tanda 13). */
const enBultos = (unidades, factor) => bultosEnFraccion({ unidades, base: { factor_pack: factor } });

const num = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * Los kilos que cargó una persona, o null. En la recepción, los de lo contado
 * (`loContado`); en un pedido ya recibido, los escritos en la línea. Contar cero
 * también contesta: no hay nada que pesar.
 */
function kilosCargadosDeLaFila(fila) {
  const { loContado } = fila;
  if (loContado) return loContado.enKilos || loContado.entro === 0 ? loContado.entro : null;
  if (loContado === null) return null;
  if (fila.recibidoEnCero === true) return 0;
  const pesados = num(fila.kgRecibidos) ?? (fila.recibeEnKilos === true ? num(fila.cantidadRecibida) : null);
  return pesados ?? (num(fila.cantidadRecibida) === 0 ? 0 : null);
}

/** Por qué una línea no entra en la cuenta. `null` = entra. */
export function motivoFueraDeLaCuenta(fila) {
  // NO "es fiambre": "le faltan los kilos". Lo decide `netoQueFacturaElProveedor`
  // mirando el producto y el papel, y viaja en la fila — acá no se vuelve a
  // deducir, que es cómo aparecen dos criterios para la misma pregunta.
  // Y con los kilos ya cargados no falta nada (2026-12-31): se paga el importe
  // del papel por lo que se pesó.
  if (fila?.faltanKilos === true) {
    if (kilosCargadosDeLaFila(fila) === null) return "SIN_KILOS";
    return num(fila.costoCatalogo) === null || fila.corridaSospechada === true ? "SIN_PRECIO_INTERNO" : null;
  }
  // Un regalo no tiene precio del papel que comparar: le alcanza con el tuyo.
  if (fila?.bonificado === true) {
    if (num(fila.costoCatalogo) === null || fila.corridaSospechada === true) return "SIN_PRECIO_INTERNO";
    return fila.unidad?.requiereDecision === true || !(cantidadDelPapel(fila) > 0) ? "SIN_CANTIDAD" : null;
  }
  if (!sePuedeCompararElPrecio(fila)) return "SIN_PRECIO_INTERNO";
  if (num(cantidadEnEscalaDelPedido(fila)) === null) return "SIN_CANTIDAD";
  return null;
}

/**
 * CON CUÁNTO SE VALORIZA UN RENGLÓN.
 *
 * Por kilo, los kilos del papel. Por pieza, la cantidad en la escala del
 * pedido, que es la de siempre. Es el mismo criterio que decide el precio —la
 * unidad la manda el producto— y por eso los dos números del pie salen en la
 * misma escala que los dos precios de la fila.
 */
export function cuantoSeValoriza(fila) {
  // «No vino»: nada, igual que contar 0 (2026-12-30).
  if (fila?.noVino === true) return 0;
  // Y lo recibido en 0, que no es «no se sabe» (2027-01-01): los kilos y la
  // cantidad de abajo valen solo si son más de 0, y si no, los del papel.
  if (fila?.recibidoEnCero === true) return 0;
  if (fila?.porKilo === true) {
    // ── SIN PAPEL, LO CONTADO MANDA Y LO QUE NADIE PESÓ SE ESTIMA ──────
    //
    // Es la cuenta del cierre: con cero no entra nada, y 8 piezas de 4 kg son
    // 32. Multiplicar 8 por el precio del kilo decía $48.000 donde entraban
    // $192.000 (2026-12-31).
    const contadas = fila.sinPapel === true ? num(fila.cantidadRecibida) : null;
    if (contadas === 0) return 0;
    // ── LO QUE ENTRÓ MANDA SOBRE LO QUE DIJO EL PAPEL ──────────────────
    //
    // En un pedido ya cerrado, los kilos que entraron al stock son los que
    // alguien pesó; el papel es lo que el proveedor declaró. Mientras no se
    // cerró son el mismo número, así que esto no cambia la recepción.
    const pesados = num(fila?.kgRecibidos);
    if (pesados !== null && pesados > 0) return pesados;
    const kilos = num(fila?.peso);
    if (kilos !== null && kilos > 0) return kilos;
    const pesoDeCadaUna = num(fila.pesoParaEstimar);
    if (contadas !== null && pesoDeCadaUna !== null) return Math.round(contadas * pesoDeCadaUna * 1000) / 1000;
  }

  // ── Y EN LA ESCALA DEL COSTO CONTRA EL QUE SE MULTIPLICA ─────────────
  //
  // `costoCatalogo` viene en la unidad del DEPÓSITO —lo convierte
  // `costoDelCatalogoEnLaUnidadDelDeposito` antes de armar la fila— y
  // `cantidadRecibida` está en la escala de la LÍNEA DEL PEDIDO, que es la
  // misma. Multiplicarlo por la cantidad del papel compara dos escalas.
  //
  // El caso, medido sobre el pedido 242 ya recibido: la Hamburguesa Paty tiene
  // la línea del pedido en escala UNIDAD con 90 y su costo del catálogo es el
  // del BULTO de 30 —$61.703—. Valorizar 90 × 61.703 daba **$5.553.270** de un
  // renglón que vale $185.109, y por eso la pantalla del pedido recibido decía
  // "A tus precios vale $6.247.322" donde la recepción había dicho $879.161.
  //
  // Con lo recibido: 3 × $61.703 = $185.109. La suma de los once renglones da
  // $879.161, que es exactamente lo que mostró la recepción antes de cerrar.
  //
  // ── LAS UNIDADES FÍSICAS MANDAN, EN LA ESCALA DE HOY ──────────────────
  //
  // `cantidadRecibida` vale en la escala de cuando se guardó; las unidades
  // físicas no dependen de la escala. Si están, se pasan a la de hoy
  // (`contadoEnLaEscala`): Pablo #337 valorizaba 5 botellas donde habían
  // entrado 5 bultos de 6, porque el producto pasó a mostrarse en unidades.
  const contado = contadoEnLaEscala(fila);
  if (contado) {
    const factor = num(fila?.factorPack);
    // Las sueltas en fracción de bulto, con la pieza única (tanda 13).
    return contado.completos + (factor !== null && factor > 1 && contado.sueltas > 0 ? enBultos(contado.sueltas, factor) : 0);
  }
  const recibida = num(fila?.cantidadRecibida);

  // ── Y LAS SUELTAS SON PARTE DE LO RECIBIDO ───────────────────────────
  //
  // Solo existen cuando la hoja contó en bultos —`vaPorPack`—, así que
  // `cantidadRecibida` está en bultos y el costo es el de un bulto: una suelta
  // vale 1/factor de bulto. Sin esto, 2 bultos + 3 sueltas se valorizaban como
  // 2 bultos, y 0 bultos + 3 sueltas caía a la cantidad del PAPEL. La cuenta
  // física es `unidadesFisicasDe`, la misma que mueve el stock.
  const sueltas = num(fila?.unidadesSueltas);
  const factor = num(fila?.factorPack);
  if (sueltas !== null && sueltas > 0 && factor !== null && factor > 1) {
    const fisicas = unidadesFisicasDe({
      cantidad: recibida ?? 0,
      sueltas,
      unidad: "BULTO",
      factorPack: factor,
    });
    if (fisicas !== null) return enBultos(fisicas, factor);
  }

  if (recibida !== null && recibida > 0) return recibida;
  return cantidadEnEscalaDelPedido(fila);
}

/** Cuánto dice el papel de este renglón: los kilos, o la cantidad en la escala del pedido. */
const cantidadDelPapel = (fila) =>
  (fila?.porKilo === true && num(fila.peso) > 0 ? num(fila.peso) : num(cantidadEnEscalaDelPedido(fila))) ?? 0;

/**
 * LO QUE COBRA EL PAPEL POR LOS RENGLONES DE UNA LÍNEA. Con regalo ya está
 * sumado (`costoConRegalo.plata`); si no, su precio por lo que factura. El
 * regalo solo paga su importe: $0, o su centavo.
 */
function loQueSePaga(vinieron) {
  const regalo = vinieron.find((f) => f.costoConRegalo)?.costoConRegalo;
  if (regalo) return regalo.plata;
  return vinieron.reduce(
    (a, f) => a + (f.bonificado === true || f.faltanKilos === true ? importeDelPapel(f) ?? 0 : cantidadDelPapel(f) * num(f.costoFactura)),
    0
  );
}

/**
 * LOS RENGLONES QUE COBRA EL PAPEL. Un «No vino» puede ser un renglón que el
 * lector inventó o un facturado que no llegó: con el total impreso lo dice la
 * suma, igual que en `lecturaGuardada.js`; sin él, queda afuera.
 */
function lasFacturadas(conPapel, total) {
  const suma = (filas) => filas.reduce((a, f) => a + (importeDelPapel(f) ?? 0), 0);
  const vinieron = conPapel.filter((f) => f?.noVino !== true);
  const noVinieron = conPapel.filter((f) => f?.noVino === true);
  const cierra = (contados) => Math.abs(suma(vinieron) + suma(contados) - total) < 1;
  const contados = total === null || cierra([]) ? [] : loFacturadoQueNoVino(noVinieron).find(cierra) ?? [];
  return new Set([...vinieron, ...contados]);
}

/** ¿Está escrito cuánto entró de esta línea? */
const seSabeCuantoEntro = (fila) =>
  fila.recibidoEnCero === true ||
  (fila.porKilo === true && num(fila.kgRecibidos) > 0) ||
  contadoEnLaEscala(fila) !== null ||
  num(fila.cantidadRecibida) > 0 ||
  num(fila.unidadesSueltas) > 0;

/**
 * CUÁNTO ENTRA DE UNA LÍNEA, en la unidad de su costo. Lo contado es de la línea
 * entera y vale una vez, aunque el papel la traiga en dos renglones; sin contar,
 * lo que dicen todos sus renglones, los de regalo también.
 *
 * `loContado` lo pone la recepción en cada dibujo (`filasConLoContado`): está y
 * es null cuando nadie contó. Un pedido ya recibido no lo trae y vale lo escrito.
 */
function loQueEntraDeLaLinea(vinieron, fila) {
  const { loContado } = fila;
  if (fila.faltanKilos === true) return kilosCargadosDeLaFila(fila);
  if (loContado?.enKilos) return loContado.entro;
  if (loContado) return cuantoSeValoriza({ ...fila, unidadesFisicas: loContado.entro });
  if (loContado === undefined && seSabeCuantoEntro(fila)) return num(cuantoSeValoriza(fila)) ?? 0;
  const regalo = fila.costoConRegalo;
  if (regalo) return (regalo.pagas + regalo.regalo) / regalo.unidadesPorCosto;
  return vinieron.reduce((a, f) => a + cantidadDelPapel(f), 0);
}

/** A tus precios, lo que entra de la línea. */
function loQueVale(vinieron) {
  // La escala la dice el renglón pago: el regalo no tiene precio con qué decidirla.
  const fila = vinieron.find((f) => f.bonificado !== true) ?? vinieron[0];
  const entra = loQueEntraDeLaLinea(vinieron, fila);
  const costo = num(fila.costoCatalogo) ?? 0;
  // Con el costo dividido ya aceptado, el producto da ganancia cero: se vuelve a
  // la plata y no al costo redondeado (6 × $49.765,46 dan un centavo de más).
  const { costoConRegalo: regalo } = fila.loContado ? filaConLoContado(fila, fila.loContado.entro) : fila;
  if (regalo && Math.round(regalo.costo * 100) === Math.round(costo * 100)) {
    return (regalo.plata * entra * regalo.unidadesPorCosto) / (regalo.pagas + regalo.deRegalo);
  }
  return entra * costo;
}

/**
 * LOS RENGLONES DE CADA LÍNEA DEL PEDIDO, juntos: el pago y su regalo son un
 * producto. Los que no tienen línea van de a uno.
 */
function porLinea(filas) {
  const grupos = new Map();
  filas.forEach((f, i) => {
    const clave = f?.pedidoDetalleId ?? `suelta-${i}`;
    grupos.set(clave, [...(grupos.get(clave) ?? []), f]);
  });
  return [...grupos.values()];
}

/**
 * Los tres números del pie, y cuántas líneas los respaldan.
 *
 * ── DE UN LADO LO QUE SE PAGÓ, DEL OTRO TODO LO QUE ENTRA (2026-12-31) ──
 *
 * `facturado` es la plata del papel; `interno`, tu precio por todas las
 * unidades que entran, también las de regalo. 3 pagas a $21.000 y 1 de regalo,
 * con tu precio en $20.000: 80.000 − 63.000 = 17.000. Antes los dos lados
 * usaban la misma cantidad y el regalo quedaba "sin tu precio cargado".
 *
 * `totalDelPapel` es el total impreso, si lo hay: con él la ganancia puede ser
 * la resta exacta de los dos números que la pantalla muestra (ver abajo).
 */
export function gananciaDelDeposito(filas = [], { totalDelPapel = null } = {}) {
  // Los envases a precio simbólico no son mercadería: ni se ganan ni quedan
  // "afuera de la cuenta" por falta de precio. Ver `comprobante/envase.js`.
  const lista = (Array.isArray(filas) ? filas : []).filter((f) => f?.envase !== true);

  // ── LO QUE FACTURA EL PAPEL ENTERO, RENGLÓN POR RENGLÓN (Mauro #590) ───
  //
  // Sin total impreso, "Factura" mostraba $4.113.800: la suma de los 26 de 31
  // que tienen tu precio. Emanuel lo leyó como el total del papel y pensó que
  // no coincidían los importes. El papel suma $4.844.300: todos los renglones
  // leídos, con envases, cargos y descuentos, que también los cobra. Null si
  // ningún renglón trae importe.
  const conPapel = (Array.isArray(filas) ? filas : []).filter((f) => f?.sinPapel !== true);
  const facturadas = lasFacturadas(conPapel, num(totalDelPapel));
  const conImporte = conPapel.filter((f) => facturadas.has(f)).map(importeDelPapel).filter((v) => v !== null);
  const r = {
    delPapel: conImporte.length ? conImporte.reduce((a, v) => a + v, 0) : null,
    // Lo que facturan los que quedan afuera de la ganancia, por qué quedan.
    afueraSinPrecioImporte: 0,
    afueraSinKilosImporte: 0,
    facturado: 0,
    interno: 0,
    ganancia: 0,
    porcentaje: null,
    total: lista.length,
    enLaCuenta: 0,
    afuera: 0,
    sinPrecioInterno: 0,
    // De los de arriba, a cuántos lo que les falta es el PRODUCTO y no el
    // precio: están sin vincular (#1227).
    sinProducto: 0,
    afueraSinProductoImporte: 0,
    // Y a cuántos no les falta el tuyo: el papel no deja uno para comparar.
    sinComparar: 0,
    afueraSinCompararImporte: 0,
    sinKilos: 0,
  };

  // ── LA PLATA SE SUMA POR RENGLÓN; EL TEXTO CUENTA PRODUCTOS ────────────
  //
  // Son dos preguntas distintas y las dos tienen que ser verdad. Un producto
  // que viene en dos renglones aporta DOS veces a la plata —son dos partidas
  // facturadas— y es UN producto cuando se lo nombra en pantalla. Por eso los
  // contadores de renglones se conservan y al lado se guardan los de producto,
  // con el mismo criterio que usa la pantalla del pedido recibido.
  const dentro = [];
  // ── POR QUÉ QUEDAN AFUERA, CON LAS PALABRAS DE LA HOJA (2026-11-25) ────
  //
  // Factura P 0100-00189744: "Ninguno de los 5 productos tiene tu precio
  // cargado", y la línea del pedido SÍ tenía costo —la tarjeta de al lado
  // decía "tu costo queda en $1.837,50"—. El texto decía "sin precio" para
  // cualquier motivo de `motivoSinComparacion`: papel que no cierra, producto
  // sin resolver, escala sin saber. Se guarda el motivo de cada uno, y si es
  // el mismo para todos se dice ése.
  const motivosAfuera = new Set();

  for (const renglones of porLinea(lista)) {
    // El producto entra o queda afuera ENTERO: con un renglón que no se puede
    // sumar, lo que se pagó o lo que entra no se sabe.
    const fila = renglones.find(motivoFueraDeLaCuenta);
    const motivo = fila ? motivoFueraDeLaCuenta(fila) : null;
    if (motivo) {
      const cuantos = cuantosProductos(renglones);
      const importe = renglones.reduce((a, f) => a + (importeDelPapel(f) ?? 0), 0);
      r.afuera += renglones.length;
      if (motivo === "SIN_KILOS") {
        r.sinKilos += cuantos;
        r.afueraSinKilosImporte += importe;
        continue;
      }
      motivosAfuera.add(motivoSinComparacion(fila) ?? "No se sabe cuánto trae el papel.");
      r.sinPrecioInterno += cuantos;
      r.afueraSinPrecioImporte += importe;
      if (estadoDeLinea(fila) === ESTADO_LINEA.SIN_VINCULAR) {
        r.sinProducto += cuantos;
        r.afueraSinProductoImporte += importe;
      } else if (num(fila.costoCatalogo) !== null) {
        r.sinComparar += cuantos;
        r.afueraSinCompararImporte += importe;
      }
      continue;
    }
    // ── CON CUÁNTO SE VALORIZA: LO DICE LA UNIDAD DEL PRODUCTO ──────────
    //
    // Un producto por kilo se valoriza con LOS KILOS, no con las piezas: los
    // dos precios de la fila ya están por kilo.
    const vinieron = renglones.filter((f) => f.noVino !== true);
    r.enLaCuenta += renglones.length;
    dentro.push(...renglones);
    // Lo facturado que no llegó se paga igual: es lo mismo que contarlo en 0.
    r.facturado += loQueSePaga(renglones.filter((f) => f.sinPapel === true || facturadas.has(f)));
    if (vinieron.length) r.interno += loQueVale(vinieron);
  }

  r.productos = cuantosProductos(lista);
  r.productosEnLaCuenta = cuantosProductos(dentro);
  // El motivo, si todos los que quedan afuera por precio comparten uno.
  r.porqueAfuera = motivosAfuera.size === 1 ? [...motivosAfuera][0] : null;

  // En centavos, como se escriben los dos: la resta es la que hace quien mira.
  const resta = (vale, sePago) => (Math.round(vale * 100) - Math.round(sePago * 100)) / 100;
  r.ganancia = resta(r.interno, r.facturado);

  // ── LA GANANCIA ES LA RESTA DE LO QUE SE VE (2026-12-30) ───────────────
  //
  // #1267: factura y "a tus precios" restaban $16.930,84 y la pantalla decía
  // $16.930,96; #473, $2.444,29 contra $2.444,07. `facturado` se arma con el
  // precio por unidad de cada renglón, ya redondeado, y arrastra centavos.
  //
  // Con TODOS los productos en la cuenta y menos de un peso de diferencia con
  // el papel, eso es redondeo: se resta contra el papel, en centavos, que es
  // como se escribe. Con alguno afuera, o con más diferencia, son dos cuentas
  // distintas de verdad y queda la de siempre.
  const segunElPapel = num(totalDelPapel) ?? r.delPapel;
  r.factura = segunElPapel ?? r.facturado;
  r.esLaResta = segunElPapel !== null && r.enLaCuenta > 0 && r.afuera === 0 && Math.abs(r.facturado - segunElPapel) < 1;
  if (r.esLaResta) r.ganancia = resta(r.interno, r.factura);
  // ── EL PORCENTAJE VA SOBRE EL INTERNO, COMO EL DE CADA LÍNEA ───────────
  //
  // La tarjeta de una línea dice "bajó 15,0 %" y ese porcentaje se calcula
  // sobre el precio interno —`porcentajeDelPrecio`—. Si el pie usara la factura
  // como base, una factura de una sola línea mostraría 15,0 arriba y 17,6 abajo
  // sobre el mismo renglón, y no hay forma de que quien mira sepa cuál creer.
  r.porcentaje = r.interno === 0 ? null : (r.ganancia / r.interno) * 100;
  return r;
}

/**
 * SOBRE QUÉ SE CALCULÓ LA GANANCIA, CON LA PLATA (Mauro #590, 2026-11-11).
 *
 * «Ganancia calculada sobre 26 de 31 productos ($4.113.800). Los otros 5 no
 * tienen tu precio cargado ($730.500).» Va debajo de la ganancia, para que
 * nadie lea la plata de los 26 como la del papel. Null sin productos.
 */
export function textoDeLaGanancia(r) {
  if (!r || r.total === 0) return null;
  // Con un motivo común, se dice ése: "sin tu precio" solo cuando es eso.
  if (r.enLaCuenta === 0 && r.porqueAfuera && r.sinKilos === 0) {
    return `Ninguno de los ${r.productos} productos entra en la ganancia. ${r.porqueAfuera}`;
  }
  if (r.enLaCuenta === 0) {
    const falta = r.sinComparar > 0 || r.sinKilos > 0 ? "entra en la ganancia" : "tiene tu precio cargado: no hay ganancia que calcular";
    return `Ninguno de los ${r.productos} productos ${falta}.`;
  }
  const partes = [
    r.afuera === 0
      ? // Con percepciones o algo que no vino, el papel dice más que lo que se
        // compara: el importe va a la vista, que es de donde sale la resta.
        `Ganancia calculada sobre ${r.productos === 1 ? "1 producto" : `los ${r.productos} productos`}${r.esLaResta ? "" : ` (${formatearMoneda(r.facturado)})`}.`
      : `Ganancia calculada sobre ${r.productosEnLaCuenta} de ${r.productos} productos (${formatearMoneda(r.facturado)}).`,
  ];
  // Al que está sin vincular no le falta el precio: le falta el producto. "El
  // otro" solo cuando es el único motivo; con los dos, cada uno con su número.
  const sinPrecio = r.sinPrecioInterno - r.sinProducto - r.sinComparar;
  const varios = [sinPrecio, r.sinProducto, r.sinComparar].filter((n) => n > 0).length > 1;
  const decir = (n, uno, muchos, importe) => {
    if (n === 0) return;
    const quien = n === 1 ? `${varios ? "Uno" : "El otro"} ${uno}` : `${varios ? n : `Los otros ${n}`} ${muchos}`;
    partes.push(`${quien} (${formatearMoneda(importe)}).`);
  };
  decir(r.sinProducto, "no tiene producto elegido", "no tienen producto elegido", r.afueraSinProductoImporte);
  decir(
    sinPrecio,
    "no tiene tu precio cargado",
    "no tienen tu precio cargado",
    r.afueraSinPrecioImporte - r.afueraSinProductoImporte - r.afueraSinCompararImporte
  );
  // "Sin tu precio" se dice solo del que no lo tiene (2026-12-31).
  decir(r.sinComparar, "no se puede comparar", "no se pueden comparar", r.afueraSinCompararImporte);
  if (r.sinKilos > 0) {
    const uno = r.sinKilos === 1;
    partes.push(`${uno ? "Uno espera" : `${r.sinKilos} esperan`} que lo peses (${formatearMoneda(r.afueraSinKilosImporte)}).`);
  }
  return partes.join(" ");
}

/** Cuántos productos respaldan el número, en un renglón y sin adornos. */
export function textoDeLaCuenta(r) {
  if (!r || r.total === 0) return "Sin productos leídos.";
  // Los dos números son de PRODUCTO y no de renglón, porque la palabra que
  // llevan al lado es "productos". Decir 15 sobre 14 distintos sería falso, y
  // es el defecto que ya apareció en la tarjeta del papel.
  if (r.enLaCuenta === 0) return `Ninguno de los ${r.productos} productos tiene los dos precios.`;
  const partes = [`${r.productosEnLaCuenta} de ${r.productos} productos en la cuenta`];
  if (r.sinPrecioInterno > 0) partes.push(`${r.sinPrecioInterno} sin precio interno`);
  if (r.sinKilos > 0)
    partes.push(
      `${r.sinKilos} ${r.sinKilos === 1 ? "espera" : "esperan"} que lo peses: el papel no trae los kilos`
    );
  return partes.join(" · ");
}
