// "FACTURA" ES LO QUE FACTURA EL PAPEL, NO UNA SUMA PARCIAL.
//
//   node --import ./scripts/alias-loader.mjs --test components/compras-proveedor/facturaEsElTotalDelPapel.test.mjs
//
// ── EL CASO, MEDIDO EN PRODUCCIÓN EL 2026-09-22 ──────────────────────────
//
// Arcor, pedido 246, comprobante 18. El papel dice subtotal $281.219,03, IVA
// $59.056,00, percepción $8.436,58 y **total $348.711,61**, y la lectura
// cierra. La tarjeta de la recepción decía "Factura **$294.249,80**".
//
// Ese número NO ESTÁ EN EL PAPEL y no puede estar: era la suma de los renglones
// COMPARABLES —7 de los 9, porque dos no tienen producto vinculado— valuados a
// su precio final, con IVA y percepción adentro. Es un número útil, pero no es
// lo que factura el proveedor, y el rótulo decía que sí.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { gananciaDelDeposito } from "@/lib/compras-proveedor/gananciaDelDeposito";
import { filasDeConciliacion } from "@/lib/compras-proveedor/comprobante/filasDeConciliacion";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const codigoDe = (rel) =>
  fs
    .readFileSync(path.join(RAIZ, rel), "utf8")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");

/**
 * Tres renglones con la forma real del pedido 246: dos comparables y uno sin
 * producto vinculado, que es el que hace que la suma sea parcial.
 */
const FILAS = [
  { lineaId: 1, cantidad: 21, costoFactura: 2368.35, costoCatalogo: 2500, cantidadPedida: 21, unidadPedido: "UNIDAD", cantidadRecibida: 21 },
  { lineaId: 2, cantidad: 64, costoFactura: 1791.49, costoCatalogo: 1900, cantidadPedida: 64, unidadPedido: "UNIDAD", cantidadRecibida: 64 },
  { lineaId: 3, cantidad: 16, costoFactura: 1361.93, costoCatalogo: null, cantidadPedida: 16, unidadPedido: "UNIDAD", cantidadRecibida: 16 },
];

test("LA CUENTA SIGUE SIENDO PARCIAL, Y LO DICE", () => {
  // Esto no cambia: la ganancia solo se puede calcular sobre lo comparable.
  const c = gananciaDelDeposito(FILAS);
  assert.equal(c.total, 3);
  assert.equal(c.enLaCuenta, 2, "entró en la cuenta algo sin precio interno");
  assert.equal(c.sinPrecioInterno, 1);
  // Y `facturado` es la suma de ESOS dos, no del papel.
  assert.equal(Math.round(c.facturado * 100) / 100, 164390.71);
});

test("EL RÓTULO «Factura» MUESTRA EL TOTAL DEL PAPEL, NO ESA SUMA", () => {
  const lista = codigoDe("components/compras-proveedor/ListaDeLaFactura.jsx");
  assert.match(lista, /rotulo="Factura"/);
  // Lo decide la cuenta desde el 2026-12-30 (`factura`), que recibe el total del
  // papel: así la ganancia puede ser la resta de lo que se ve.
  assert.match(lista, /gananciaDelDeposito\(filas, \{ totalDelPapel \}\)/);
  assert.match(lista, /valor=\{cuenta\.factura\}/);
  assert.equal(gananciaDelDeposito(FILAS, { totalDelPapel: 511968.28 }).factura, 511968.28);
  // Sin total impreso, la suma de TODOS los renglones del papel (Mauro #590,
  // 2026-11-11); antes caía a la de los comparables.
  const conImportes = FILAS.map((f) => ({ ...f, importeDelPapel: f.cantidad * f.costoFactura }));
  const c = gananciaDelDeposito(conImportes);
  assert.ok(c.delPapel > c.facturado, "el papel factura también lo que no tiene precio interno");
  assert.equal(c.factura, c.delPapel);
  // La suma parcial no desaparece: baja a la línea chica, que dice de cuántos
  // productos es y cuánto facturan los que quedan afuera (`textoDeLaGanancia`).
  assert.match(lista, /\{textoDeLaGanancia\(cuenta\)\}/);
  assert.match(lista, /A tus precios: \$\{formatearMoneda\(cuenta\.interno\)\}/);
});

test("Y LA GANANCIA DICE SOBRE CUÁNTOS SE CALCULÓ, EN EL RÓTULO", () => {
  const lista = codigoDe("components/compras-proveedor/ListaDeLaFactura.jsx");
  // PRODUCTOS, no renglones, en el celular y en la computadora (2026-12-31).
  const rotulo = /Ganancia sobre \$\{cuenta\.productosEnLaCuenta\} de \$\{cuenta\.productos\} productos/;
  assert.match(lista, rotulo);
  assert.match(codigoDe("components/compras-proveedor/RecepcionDeEscritorio.jsx"), rotulo);
  // Y "Al precio del ERP" ya no va como un importe suelto arriba: se leía como
  // si hablara del papel entero.
  assert.ok(!/rotulo="Al precio del ERP"/.test(lista));
});

test("EL TOTAL DEL PAPEL VIAJA DESDE EL COMPROBANTE, NO SE SUMA", () => {
  const filas = codigoDe("lib/compras-proveedor/comprobante/filasDeConciliacion.js");
  assert.match(filas, /totalDelPapel: c\.totalLeido == null \? null : num\(c\.totalLeido\)/);
  // La carga de la conciliación vive en `conciliacionDelPedido.js` desde Mauro #298.
  const carga = codigoDe("lib/compras-proveedor/comprobante/conciliacionDelPedido.js");
  assert.match(carga, /totalLeido: true/);
  // ── Y DESDE QUE UN PEDIDO PUEDE TENER VARIAS FACTURAS, ES LA SUMA ────
  //
  // Era `comprobanteActivo?.totalDelPapel`, o sea el total de UNA: con cuatro
  // facturas de Arcor eso mostraba lo que facturó una sola. La suma vive en
  // `totalImpresoDeLasFacturas`, que se ejerce en `variasFacturasEnUnPedido`.
  const pagina = codigoDe("app/modulos/compras-proveedor/[id]/page.jsx");
  assert.match(pagina, /totalImpresoDeLasFacturas\(conciliacion\?\.grupos\)/);
});

test("SIN TOTAL IMPRESO NO SE INVENTA UNO", () => {
  // El papel de Mauro no trae total. Ahí el rótulo cae a la suma de todos los
  // renglones leídos —lo que factura el papel—, no a un cero ni a un guion, y
  // desde Mauro #590 tampoco a la de los comparables.
  // La suma es de los importes del papel, renglón por renglón: sin ninguno
  // (estas filas no los traen) queda en null y no se inventa un cero. El caso
  // con importes, el real, está en `mauro590Resumen.test.mjs`.
  const c = gananciaDelDeposito(FILAS);
  assert.equal(c.delPapel, null);
  assert.equal(c.factura, c.facturado, "sin importes del papel queda la suma de los comparables");
});

test("Y NULL NO ES CERO: EL QUE NO TRAE TOTAL LLEGA EN NULL A LA PANTALLA", () => {
  // ── ESTE CANDADO SE ESCRIBIÓ DESPUÉS DE DESPLEGAR, Y POR ESO ────────────
  //
  // El de arriba mira el fuente y estaba VERDE mientras producción mostraba
  // "Te facturó Mauro $0,00" en el pedido 232. La rama del `!= null` no se
  // alcanzaba nunca: `num(null)` devuelve 0, así que `totalDelPapel` llegaba
  // en cero y el guardia lo dejaba pasar como si fuera un total impreso.
  //
  // Es el defecto que más se repite en este repo —una defensa escrita e
  // inalcanzable— y solo lo ve un candado que EJERZA el caso en vez de leerlo.
  // Medido en producción: 2 de los 5 comprobantes tienen `totalLeido` en NULL.
  //
  // La forma de los dos comprobantes es la real: el 5 del pedido 232, estado
  // SIN_TOTAL y la columna vacía; el 17 del pedido 245, con su total impreso.
  const r = filasDeConciliacion({
    comprobantes: [
      { id: 5, estado: "SIN_TOTAL", totalLeido: null, lineas: [] },
      { id: 17, estado: "CARGADO", totalLeido: 511968.28, lineas: [] },
    ],
    detalles: [],
  });
  const porId = new Map(r.grupos.map((g) => [g.comprobante.id, g.comprobante.totalDelPapel]));
  assert.equal(porId.get(5), null, "el papel sin total impreso llegó como un número");
  assert.equal(porId.get(17), 511968.28);
});

test("Y LA PANTALLA DE RECIBIDO DICE LO MISMO, POR EL MISMO CAMINO", () => {
  // El pedido ya recibido tenía el MISMO defecto del otro lado: "Te facturó"
  // era la suma de los renglones comparables. Medido sobre el pedido 245: decía
  // $499.581,75 contra los $511.968,28 impresos, y la diferencia eran los
  // $12.386,53 de la percepción de IVA.
  const recibido = codigoDe("components/compras-proveedor/PedidoRecibido.jsx");
  assert.match(recibido, /valor=\{totalDelPapel != null \|\| cuenta\.esLaResta \? cuenta\.factura : cuenta\.facturado\}/);
  // Y la cuenta sigue siendo la misma función en las dos pantallas, con el
  // mismo total: lo que cambió es qué se rotula con qué, no cómo se calcula.
  assert.match(recibido, /gananciaDelDeposito\(filas, \{ totalDelPapel \}\)/);
  const lista = codigoDe("components/compras-proveedor/ListaDeLaFactura.jsx");
  assert.match(lista, /gananciaDelDeposito\(filas, \{ totalDelPapel \}\)/);
  // Las dos sacan el total del MISMO lugar: el comprobante activo. Dos
  // pantallas que dicen "te facturó" no pueden tomar ese número de dos lados.
  const pagina = codigoDe("app/modulos/compras-proveedor/[id]/page.jsx");
  // Tres desde el 2026-12-30: la recepción de la computadora es la tercera.
  const escritorio = codigoDe("components/compras-proveedor/RecepcionDeEscritorio.jsx");
  assert.match(escritorio, /gananciaDelDeposito\(filas, \{ totalDelPapel \}\)/);
  assert.equal(
    (pagina.match(/totalDelPapel=\{totalDeLasFacturas\}/g) || []).length,
    3,
    "una de las tres pantallas dejó de recibir el total del papel"
  );
});
