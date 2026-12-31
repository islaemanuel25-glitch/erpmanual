// LOS NÚMEROS SON LOS DEL COMPROBANTE 5 DEL PEDIDO 232, MEDIDOS.
//
// Tres de sus quince líneas, con los dos precios que la pantalla muestra. No se
// escribió ninguno a mano: un fixture "razonable" es cómo tres candados de este
// repo quedaron verdes para siempre probando una combinación que el endpoint no
// manda nunca.
//
// Y el total de las quince, medido contra producción el 2026-09-20, está al
// final: factura 2.700.500,00 · interno 2.801.001,60 · ganancia 100.501,60.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  gananciaDelDeposito,
  motivoFueraDeLaCuenta,
  textoDeLaCuenta,
  textoDeLaGanancia,
} from "@/lib/compras-proveedor/gananciaDelDeposito";
import { dividirElCosto } from "@/lib/compras-proveedor/costoConRegalo";

/** Una fila con la forma que arma `filasDeConciliacion`. */
const fila = (extra = {}) => ({
  lineaId: 110,
  producto: "Philips 10",
  productoLocalId: 6079,
  pedidoDetalleId: 2574,
  cantidad: 80,
  cantidadPedida: 8,
  unidad: { unidad: "POR_UNIDAD", lecturas: { porUnidad: { bultos: 8 }, porBulto: { bultos: 80 } } },
  costoFactura: 33600,
  costoCatalogo: 34603.2,
  subtotal: 268800,
  esFiambre: false,
  decisionPrecio: null,
  ...extra,
});

test("los tres números salen de la MISMA cantidad de los dos lados", () => {
  // 8 bultos —no los 80 del papel— por cada precio. Si un lado usara la
  // cantidad cruda, la resta no sería una ganancia sino una diferencia de
  // escalas, y daría diez veces el número real.
  const r = gananciaDelDeposito([fila()]);
  assert.equal(r.facturado, 8 * 33600);
  assert.equal(r.interno, 8 * 34603.2);
  assert.equal(Math.round(r.ganancia * 100) / 100, 8025.6);
  assert.equal(r.enLaCuenta, 1);
  assert.equal(r.afuera, 0);
});

test("EL PORCENTAJE COINCIDE EN MAGNITUD CON EL DE LA LÍNEA", () => {
  // La tarjeta de esa misma línea dice "bajó 3,0 %" —calculado sobre el precio
  // interno— y el pie tiene que decir la misma magnitud con el signo dado
  // vuelta: uno nombra el cambio de precio y el otro la ganancia.
  const r = gananciaDelDeposito([fila()]);
  const deLaLinea = ((33600 - 34603.2) / 34603.2) * 100;
  assert.equal(Math.round(r.porcentaje * 10) / 10, Math.round(-deLaLinea * 10) / 10);
});

test("una línea con el precio ya aceptado aporta CERO", () => {
  // Al aceptar, el interno pasó a ser el de la factura: los dos números son el
  // mismo. No hay nada especial programado para este caso y esa es la prueba.
  const r = gananciaDelDeposito([fila({ costoCatalogo: 33600 })]);
  assert.equal(r.ganancia, 0);
  assert.equal(r.porcentaje, 0);
  assert.equal(r.enLaCuenta, 1);
});

test("sin precio interno la línea no entra, y se cuenta afuera", () => {
  // Es el caso de una línea sin vincular: la hoja tampoco la compara.
  const sinInterno = fila({ costoCatalogo: null, pedidoDetalleId: null });
  assert.equal(motivoFueraDeLaCuenta(sinInterno), "SIN_PRECIO_INTERNO");
  const r = gananciaDelDeposito([fila(), sinInterno]);
  assert.equal(r.enLaCuenta, 1);
  assert.equal(r.afuera, 1);
  assert.equal(r.sinPrecioInterno, 1);
  assert.equal(r.facturado, 8 * 33600, "la que no entra no suma de ningún lado");
});

test("el que NO tiene los kilos queda afuera con su propio motivo", () => {
  // ── ESTE CANDADO CAMBIÓ DE CRITERIO A PROPÓSITO ──────────────────────
  //
  // Decía "el fiambre queda afuera" y afirmaba `esFiambre: true`. Era verdad a
  // medias: lo que no se puede valorizar es un producto por kilo SIN los kilos,
  // y el papel puede traerlos impresos. En el #242 venían en tres de los
  // cuatro, y la pantalla igual los dejaba afuera y decía "4 de fiambre".
  //
  // Ahora el motivo mira si los kilos ESTÁN, no si el producto ES fiambre.
  const f = fila({ porKilo: true, faltanKilos: true });
  assert.equal(motivoFueraDeLaCuenta(f), "SIN_KILOS");
  const r = gananciaDelDeposito([f]);
  assert.equal(r.enLaCuenta, 0);
  assert.equal(r.sinKilos, 1);
  assert.equal(r.porcentaje, null, "sin líneas no hay porcentaje que inventar");
});

test("y un producto por kilo CON los kilos del papel entra en la cuenta", () => {
  // La otra mitad, que es la que estaba mal. Los dos precios de la fila están
  // por kilo, así que el multiplicador son los kilos del papel.
  const conKilos = fila({ porKilo: true, faltanKilos: false, peso: 11.685, costoFactura: 11018.49, costoCatalogo: 10120 });
  assert.equal(motivoFueraDeLaCuenta(conKilos), null, "un producto pesado quedó afuera");
  const r = gananciaDelDeposito([conKilos]);
  assert.equal(r.enLaCuenta, 1);
  assert.equal(r.sinKilos, 0);
  assert.equal(Math.round(r.facturado), Math.round(11.685 * 11018.49));
  assert.equal(Math.round(r.interno), Math.round(11.685 * 10120));
});

test("el texto dice cuántos entraron Y cuántos no", () => {
  // DOS RENGLONES DE DOS PRODUCTOS. Es la forma real: en el comprobante 5, los
  // trece renglones vinculados son trece productos distintos, medido.
  const todas = gananciaDelDeposito([fila(), fila({ lineaId: 111, productoLocalId: 6081 })]);
  assert.equal(textoDeLaCuenta(todas), "2 de 2 productos en la cuenta");

  const conAfuera = gananciaDelDeposito([
    fila(),
    fila({ lineaId: 122, productoLocalId: 6086, costoCatalogo: null, pedidoDetalleId: null }),
    fila({ lineaId: 130, productoLocalId: 6090, pedidoDetalleId: 2580, porKilo: true, faltanKilos: true }),
  ]);
  assert.match(
    textoDeLaCuenta(conAfuera),
    /^1 de 3 productos en la cuenta/,
    "arranca por lo que sí entró"
  );
  assert.match(textoDeLaCuenta(conAfuera), /1 sin precio interno/);
  // Ya no dice "de fiambre": dice qué falta y qué hacer.
  assert.match(textoDeLaCuenta(conAfuera), /1 espera que lo peses/);
  assert.match(textoDeLaCuenta(conAfuera), /el papel no trae los kilos/);
});

test("EL TEXTO CUENTA PRODUCTOS, NO RENGLONES: dos renglones del mismo producto son UNO", () => {
  // La contraprueba de la palabra. Con el conteo por renglón, esta frase diría
  // "2 de 2 productos" sobre UN solo producto — que es exactamente la
  // afirmación falsa que la tanda de la palabra vino a sacar.
  const mismoProducto = gananciaDelDeposito([fila(), fila({ lineaId: 111 })]);
  assert.equal(mismoProducto.total, 2, "los renglones se siguen contando, y son dos");
  assert.equal(mismoProducto.productos, 1);
  assert.equal(textoDeLaCuenta(mismoProducto), "1 de 1 productos en la cuenta");
  // Y LA PLATA NO SE AGRUPA: son dos partidas facturadas del mismo producto y
  // las dos se pagan. Agrupar acá sería perder la mitad de la factura.
  assert.equal(mismoProducto.facturado, 2 * 8 * 33600);
});

test("un renglón sin vincular cuenta como propio: no se puede probar que sea otro", () => {
  const r = gananciaDelDeposito([
    fila({ productoLocalId: null, costoCatalogo: null, pedidoDetalleId: null }),
    fila({ lineaId: 113, productoLocalId: null, costoCatalogo: null, pedidoDetalleId: null }),
  ]);
  assert.equal(r.productos, 2, "dos renglones del papel sin vínculo son dos cosas distintas");
});

test("sin ningún producto con los dos precios, lo dice en vez de mostrar cero", () => {
  const r = gananciaDelDeposito([fila({ costoCatalogo: null, pedidoDetalleId: null })]);
  assert.equal(r.enLaCuenta, 0);
  assert.match(textoDeLaCuenta(r), /Ninguno de los 1 productos/);
});

// ── CON REGALO: LO QUE SE PAGÓ CONTRA TODO LO QUE ENTRA (2026-12-31) ──────

/** 3 pagas a $21.000 y 1 de regalo del mismo producto, con tu precio en 20.000. */
const conRegalo = ({ pago = {}, regalo = {}, costo = 20000 } = {}) => {
  const comun = { productoLocalId: 10, pedidoDetalleId: 20, unidad: null, unidadPedido: "UNIDAD", factorPack: null, costoCatalogo: costo };
  const cuenta = dividirElCosto({ plata: 63000, pagas: 3, regalo: 1, regaloDelPapel: 1, costoDelPago: 21000, unidadesPorCosto: 1, porCantidad: 1 });
  return [
    fila({ ...comun, lineaId: 1, cantidad: 3, costoFactura: 21000, subtotal: 63000, importeDelPapel: 63000, costoConRegalo: cuenta, ...pago }),
    fila({ ...comun, lineaId: 2, cantidad: 1, bonificado: true, costoFactura: null, subtotal: 0, importeDelPapel: 0, delPago: cuenta, ...regalo }),
  ];
};
const ganancia = (filas, opciones = { totalDelPapel: 63000 }) => gananciaDelDeposito(filas, opciones);

test("3 PAGAS A 21.000 Y 1 DE REGALO, A 20.000: 80.000 − 63.000 = 17.000", () => {
  const r = ganancia(conRegalo());
  assert.deepEqual([r.factura, r.interno, r.ganancia, r.esLaResta], [63000, 80000, 17000, true]);
  assert.deepEqual([r.productos, r.productosEnLaCuenta, r.afuera], [1, 1, 0], "el regalo quedaba «sin tu precio cargado»");
  assert.equal(textoDeLaGanancia(r), "Ganancia calculada sobre 1 producto.");
});

test("con el dividido ya aceptado, ese producto da ganancia cero", () => {
  const r = ganancia(conRegalo({ costo: 15750 }));
  assert.equal(r.ganancia, 0);
  // 5 + 1 a $59.718,55: el costo se redondea y 6 × $49.765,46 no son lo pagado.
  const cuenta = dividirElCosto({ plata: 298592.75, pagas: 30, regalo: 6, costoDelPago: 59718.55, unidadesPorCosto: 6, porCantidad: 6 });
  assert.equal(cuenta.costo, 49765.46);
  const enBultos = { unidadPedido: "BULTO", factorPack: 6, costoCatalogo: cuenta.costo, costoConRegalo: cuenta };
  const [pago, regalo] = conRegalo();
  const filas = [
    { ...pago, ...enBultos, cantidad: 5, costoFactura: 59718.55, importeDelPapel: 298592.75 },
    { ...regalo, ...enBultos, costoConRegalo: null },
  ];
  assert.equal(ganancia(filas, { totalDelPapel: 298592.75 }).ganancia, 0);
});

test("lo que entra es lo contado, una vez por producto", () => {
  // El pedido recibido lo trae escrito en la línea; la recepción, en `loContado`.
  const recibido = { cantidadRecibida: 4, unidadesSueltas: 0, unidadesFisicas: 4 };
  assert.equal(ganancia(conRegalo({ pago: recibido, regalo: recibido })).interno, 80000, "sumó la línea dos veces");
  const contadas = (entro) => ({ loContado: { entro, papel: 4, faltan: 4 - entro, enKilos: false, renglones: 2 } });
  const con = (entro, costo) => ganancia(conRegalo({ pago: contadas(entro), regalo: contadas(entro), costo }));
  assert.deepEqual([con(3).interno, con(3).ganancia], [60000, -3000]);
  assert.equal(con(0).interno, 0, "contado 0 volvía a la cantidad del papel");
  // Sin el regalo, el costo aceptado es el del papel entero: también da cero.
  assert.equal(con(3, 21000).ganancia, 0);
});

test("un facturado que no llegó se paga igual: «No vino» da lo mismo que contarlo en 0", () => {
  const suelto = { unidad: null, unidadPedido: "UNIDAD", factorPack: null, cantidad: 3, costoFactura: 21000, costoCatalogo: 20000, subtotal: 63000, importeDelPapel: 63000 };
  const con = (extra) => [
    fila({ ...suelto, lineaId: 1, productoLocalId: 10, pedidoDetalleId: 20 }),
    fila({ ...suelto, lineaId: 2, productoLocalId: 11, pedidoDetalleId: 21, ...extra }),
  ];
  const ver = (filas, totalDelPapel) => {
    const r = ganancia(filas, { totalDelPapel });
    return [r.factura, r.interno, r.ganancia, r.esLaResta];
  };
  assert.deepEqual(ver(con({ noVino: true }), 126000), [126000, 60000, -66000, true]);
  assert.deepEqual(ver(con({ loContado: { entro: 0, papel: 3, faltan: 3, enKilos: false, renglones: 1 } }), 126000), [126000, 60000, -66000, true]);
  // El papel cierra sin él: el renglón lo inventó el lector y no se paga.
  assert.deepEqual(ver(con({ noVino: true }), 63000), [63000, 60000, -3000, true]);
});

test("un regalo sin ningún pago vale a tu precio y no se pagó", () => {
  const [, regalo] = conRegalo();
  const r = ganancia([{ ...regalo, delPago: null }], { totalDelPapel: 0 });
  assert.deepEqual([r.facturado, r.interno, r.ganancia], [0, 20000, 20000]);
  assert.equal(ganancia([{ ...regalo, costoCatalogo: null }]).sinPrecioInterno, 1, "sin tu precio sigue afuera");
});

test("«NO TIENE TU PRECIO» SE DICE SOLO DEL QUE NO LO TIENE", () => {
  const otro = { lineaId: 9, productoLocalId: 11, pedidoDetalleId: 21, importeDelPapel: 5000 };
  const r = ganancia([...conRegalo(), fila({ ...otro, costoFactura: null, papelNoCierra: true })]);
  assert.match(textoDeLaGanancia(r), /El otro no se puede comparar \(\$5\.000,00\)\./);
  const sinElTuyo = ganancia([...conRegalo(), fila({ ...otro, costoCatalogo: null })]);
  assert.match(textoDeLaGanancia(sinElTuyo), /El otro no tiene tu precio cargado \(\$5\.000,00\)\./);
});

// ── EL TOTAL MEDIDO CONTRA PRODUCCIÓN ─────────────────────────────────────

test("las quince líneas del comprobante 5 dan lo medido", () => {
  // Los pares (cantidad en la escala del pedido, costo de factura, costo del
  // ERP) de las quince líneas, leídos de la conciliación de producción el
  // 2026-09-20. Si la fórmula cambia, este total deja de dar y hay que mirar.
  const medidas = [
    [8, 33600, 34603.2],
    [5, 34000, 35078.4],
    [10, 22500, 26460],
    [6, 52500, 54594],
    [1, 30100, 30780],
    [1, 30100, 30780],
    [5, 46500, 46980],
    [2, 46500, 46980],
    [4, 58000, 60480],
    [1, 62000, 65880],
    // Ésta va al revés: la factura trae 40.500 contra 39.420 del ERP, o sea que
    // el depósito compra POR ENCIMA de su propio precio y aporta ganancia
    // negativa. El total de abajo la incluye, que es lo que hace que sea un
    // total y no un resumen de las que convienen.
    [1, 40500, 39420],
    [2, 40500, 40500],
    [2, 40500, 40500],
    [12, 36500, 37260],
    [11, 36500, 37260],
  ];
  const filas = medidas.map(([bultos, factura, erp], i) => ({
    lineaId: 110 + i,
    pedidoDetalleId: 2500 + i,
    productoLocalId: 6000 + i,
    cantidad: bultos,
    cantidadPedida: bultos,
    costoFactura: factura,
    costoCatalogo: erp,
    esFiambre: false,
  }));

  const r = gananciaDelDeposito(filas);
  assert.equal(r.enLaCuenta, 15);
  assert.equal(r.afuera, 0);
  assert.equal(Math.round(r.facturado * 100) / 100, 2700500);
  assert.equal(Math.round(r.interno * 100) / 100, 2801001.6);
  assert.equal(Math.round(r.ganancia * 100) / 100, 100501.6);
  assert.equal(Math.round(r.porcentaje * 10) / 10, 3.6);
});

test("CONTRAPRUEBA: contando una línea sin precio interno, el total cambia", () => {
  // Si `sePuedeCompararElPrecio` dejara pasar una línea sin los dos precios, el
  // interno sumaría cero por ella y la ganancia saldría MENOR de lo que es. Sin
  // esta prueba, el filtro podría no estar filtrando nada.
  const buena = fila();
  const rota = fila({ lineaId: 122, costoCatalogo: null, pedidoDetalleId: null });
  const conFiltro = gananciaDelDeposito([buena, rota]);
  const sinFiltro =
    8 * 34603.2 + 0 - (8 * 33600 + 8 * 33600); // lo que daría contándola a mano
  assert.notEqual(Math.round(conFiltro.ganancia * 100) / 100, Math.round(sinFiltro * 100) / 100);
  assert.equal(Math.round(conFiltro.ganancia * 100) / 100, 8025.6);
});
