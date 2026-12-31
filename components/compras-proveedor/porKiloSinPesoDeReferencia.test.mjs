// UN PRODUCTO POR KILO CUYA FICHA NO DICE CUÁNTO PESA CADA PIEZA (2026-12-31).
//
// El papel traía 14,13 a $6.300 y la hoja decía "Falta saber qué producto es",
// con el producto vinculado; no proponía el precio, y contar 12,5 decía "falta
// 1,63 u". Si la cuenta del renglón da el kilo, la cantidad son kilos.
//
//   node --import ./scripts/alias-loader.mjs --test components/compras-proveedor/porKiloSinPesoDeReferencia.test.mjs

import test from "node:test";
import assert from "node:assert/strict";

import { SALAME, filasDelSalame } from "./salamePorKilo.fixture.mjs";
import { conLaHoja } from "../../scripts/lib/hojaCorregirMontada.mjs";
import { kilosQueFacturaElRenglon } from "@/lib/compras-proveedor/comprobante/precioDeLinea";
import { gananciaDelDeposito, textoDeLaGanancia } from "@/lib/compras-proveedor/gananciaDelDeposito";
import { loQueDiceLaLinea } from "@/lib/compras-proveedor/loQueDiceLaLinea";
import { filasConLoContado } from "@/lib/compras-proveedor/recepcion/loContadoALaVista";

const FICHA = { ...SALAME, pesoReferenciaKg: null };
const fila = (renglon, ficha = FICHA) => filasDelSalame([renglon], { ficha, pedidas: renglon.cantidad })[0];
const contada = (f, kilos, enLaLinea = {}) => {
  const filas = [{ ...f, revisada: true }];
  return filasConLoContado(filas, { filas, recibidos: { 1: kilos }, sueltas: {}, fisicas: {}, kgRecibidos: {}, motivos: {}, comoElPapel: {}, porDefecto: {}, ...enLaLinea })[0];
};
const enLaHoja = (f) =>
  conLaHoja({ ...f, correccionDelPapel: { comprobanteId: 7, orden: 1, cantidad: f.cantidad, importe: f.cantidad * f.netoUnitario } }, { onCorregirPapel() {} }, (h) => h.texto());

test("con la cuenta que da el kilo, la cantidad del papel son kilos: se compara, se propone y se dice en kg", async () => {
  for (const [renglon, precio, kilos] of [
    [{ cantidad: 14.13, neto: 6300 }, "$6.300,00", "14,13 kg"],
    [{ cantidad: 12, neto: 8000 }, "$8.000,00", "12 kg"],
  ]) {
    const f = fila(renglon);
    assert.equal(loQueDiceLaLinea(f).cantidad, kilos);
    const texto = await enLaHoja(f);
    assert.ok(texto.includes(`la factura trae ${precio} / kg`), texto);
    assert.ok(texto.includes("Aceptar el precio nuevo"), texto);
    assert.ok(texto.includes(`Precio del kilo: ${precio}`), texto);
    assert.ok(texto.includes(`la factura dice ${kilos}`), texto);
    assert.doesNotMatch(texto, /Falta saber|Precio de la unidad/);
  }
});

test("contado de menos, la fila lo dice en kg", () => {
  assert.equal(loQueDiceLaLinea(contada(fila({ cantidad: 14.13, neto: 6300 }), 12.5)).contado, "contaste 12,5 kg · falta 1,63 kg");
});

test("si la cuenta no da el kilo, falta el peso por pieza de la ficha y no el producto", async () => {
  const f = fila({ cantidad: 10, neto: 24000 });
  const texto = await enLaHoja(f);
  assert.match(texto, /Falta el peso por pieza en la ficha del producto/);
  assert.doesNotMatch(texto, /qué producto es|Aceptar el precio nuevo/);
  // Sin costo cargado tampoco falta el producto.
  assert.match(await enLaHoja({ ...f, costoCatalogo: null }), /Falta el peso por pieza en la ficha del producto/);
});

test("qué cantidad son kilos: con decimales, o a menos de un 35 % del costo por kilo", () => {
  const kilos = (cantidad, unitario, costo = 6000) =>
    kilosQueFacturaElRenglon({ linea: { cantidad, costoFinalRenglon: cantidad * unitario }, producto: { ...FICHA, precio_costo: costo } }).kilos;
  assert.equal(kilos(12, 8000), 12);
  assert.equal(kilos(12, 8101), null);
  assert.equal(kilos(12, 3899), null);
  assert.equal(kilos(14.13, 20000), 14.13);
  assert.equal(kilos(12, 6000, 0), null);
  // Con peso en la ficha manda la regla de siempre, y la columna de kilos también.
  assert.deepEqual(kilosQueFacturaElRenglon({ linea: { cantidad: 12, costoFinalRenglon: 1 }, producto: SALAME }), { kilos: 12, cantidadEnKilos: true });
  assert.deepEqual(kilosQueFacturaElRenglon({ linea: { cantidad: 10, pesoKg: 41 }, producto: FICHA }), { kilos: 41, cantidadEnKilos: false });
});

test("el aviso de pesar se va cuando ya hay kilos cargados, en la recepción y en lo recibido", () => {
  const f = fila({ cantidad: 10, neto: 24000 });
  const otra = { ...fila({ cantidad: 12, neto: 6000 }), pedidoDetalleId: 2 };
  const dice = (x) => textoDeLaGanancia(gananciaDelDeposito([x, otra]));
  assert.match(dice({ ...f, loContado: null }), /Uno espera que lo peses/);
  const pesada = contada(f, 41);
  assert.equal(loQueDiceLaLinea(pesada).contado, "contaste 41 kg");
  for (const [donde, x] of [["la recepción", pesada], ["recibido", { ...f, cantidadRecibida: 10, kgRecibidos: 41 }], ["contado en cero", contada(f, 0)]])
    assert.doesNotMatch(dice(x), /peses/, donde);
  // 41 kg a $6.000 son $246.000, y el papel cobra $240.000.
  assert.equal(gananciaDelDeposito([pesada]).ganancia, 6000);
});
