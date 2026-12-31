// EL COSTO SE DIVIDE CON LO QUE VINO GRATIS (regla de Emanuel, 2026-12-31).
//
//   node --import ./scripts/alias-loader.mjs --test lib/compras-proveedor/costoConRegalo.test.mjs
//
// 5 bultos de 6 pagos a $59.718,55 y 1 de regalo: $49.765,46 el bulto. Todo pasa
// por `conciliar`, de donde leen la pantalla, aceptar el precio, el cierre y el
// chat. Contra la base, con costo, venta, stock y deuda, lo prueba
// `scripts/pruebas-db/costoConRegalo.mjs`.

import { test } from "node:test";
import assert from "node:assert/strict";

import { LINEA, conciliarPagoYRegalo, entrega } from "@/lib/compras-proveedor/comprobante/pagoYRegalo.fixture.mjs";
import { conElRegaloDelProductoNuevo, costoDelRenglonParaElAlta } from "@/lib/compras-proveedor/altaDesdeElPapel";
import { laLineaEntera } from "@/lib/compras-proveedor/cierreDeRecepcion";
import { costoQueProponeElPapel, filaConLoContado } from "@/lib/compras-proveedor/costoConRegalo";
import { cuadraConElPapel, loQueNoCuadra, porcentajeDelPrecio, saltoDePrecioAceptable } from "@/lib/compras-proveedor/estadoDeLineaFacturada";
import { notaDelRegalo, renglonesDeLaTarjeta, textoDelBonificado, textoDelRegalo } from "@/lib/compras-proveedor/tarjetaDeRecepcion";

// En qué viene ya está elegido, como en la recepción que se vio: se decide
// antes de dividir, con el precio del pago.
const PAGO = { cantidad: 5, precio: 59718.55, unidadElegida: "POR_BULTO" };
const REGALO = { cantidad: 1, precio: 0 };
const filasDe = (caso, opciones) => conciliarPagoYRegalo(entrega(caso), opciones).grupos.flatMap((g) => g.filas);
const pagoDe = (filas) => filas.find((f) => !f.bonificado);
const regaloDe = (filas) => filas.find((f) => f.bonificado);
const conEspacios = (t) => t?.replace(/\u00a0/g, " ") ?? null;

test("5 + 1 en bultos de 6: 49.765,46 el bulto, y el papel sigue en 59.718,55", () => {
  for (const precio of [0, 0.01]) {
    for (const renglones of [[PAGO, { ...REGALO, precio }], [{ ...REGALO, precio }, PAGO]]) {
      const filas = filasDe({ renglones });
      const pago = pagoDe(filas);
      assert.equal(filas.length, 2, "siguen siendo dos renglones");
      assert.equal(costoQueProponeElPapel(pago), 49765.46);
      assert.equal(pago.costoFactura, 59718.55);
      assert.equal(cuadraConElPapel(pago), true, "el control del importe sigue con el precio del papel");
      assert.equal(loQueNoCuadra(pago), null);
      assert.equal(pago.sinJuntar, false);
      assert.equal(regaloDe(filas).sinJuntar, false);
      assert.equal(regaloDe(filas).costoFactura, null, "el regalo no propone costo propio");
    }
  }
});

test("se ve de dónde sale, en la hoja, en la lista y en el renglón de regalo", () => {
  const filas = filasDe({ renglones: [PAGO, REGALO] });
  const pago = pagoDe(filas);
  assert.equal(conEspacios(textoDelRegalo(pago)), "5 pagas + 1 de regalo → queda $49.765,46 el bulto, $8.294,24 la unidad");
  assert.equal(notaDelRegalo(pago), "con 1 de regalo");
  const { papel } = renglonesDeLaTarjeta(pago);
  assert.equal(papel.importe, 49765.46);
  assert.equal(papel.nota, "con 1 de regalo");
  assert.equal(Math.round(porcentajeDelPrecio(pago)), 16, "el ERP se compara con el dividido");
  assert.match(textoDelBonificado(regaloDe(filas)), /Qué costo queda se elige en el renglón pago\./);
});

test("divide solo el regalo que entró, y lo que falta se descuenta primero del regalo", () => {
  const pago = pagoDe(filasDe({ renglones: [PAGO, REGALO] }));
  const con = (bultos) => costoQueProponeElPapel(filaConLoContado(pago, bultos === null ? null : bultos * 6));
  assert.deepEqual([null, 6, 5, 4, 7].map(con), [49765.46, 49765.46, 59718.55, 59718.55, 49765.46]);
  assert.equal(notaDelRegalo(filaConLoContado(pago, 30)), null);
  assert.match(textoDelRegalo(filaConLoContado(pago, 30)), /El regalo no vino/);
});

test("lo contado en la base y lo que está por entrar dan lo mismo que la hoja", () => {
  const revisado = { ...PAGO, revisadoEnRecepcion: true };
  const guardado = { cantidadRecibida: 5, unidadesFisicas: 30 };
  assert.equal(costoQueProponeElPapel(pagoDe(filasDe({ renglones: [revisado, REGALO], contado: guardado }))), 59718.55);
  assert.equal(costoQueProponeElPapel(pagoDe(filasDe({ renglones: [PAGO, REGALO], contado: guardado }))), 49765.46, "sin revisar, la cantidad es la pedida y no un conteo");
  assert.equal(costoQueProponeElPapel(pagoDe(filasDe({ renglones: [PAGO, REGALO] }, { entran: { [LINEA]: { unidades: 30 } } }))), 59718.55);
});

test("facturado en kilos, Corregir abre con los kilos de los dos renglones", () => {
  const fila = (peso) => ({ pedidoDetalleId: 7, cantidadEnKilos: true, peso });
  const [pago, regalo] = [fila(10), fila(2)];
  const linea = laLineaEntera(pago, { filas: [pago, regalo] });
  assert.deepEqual([linea.kilos, linea.unidades, linea.contado], [12, null, null]);
  assert.equal(laLineaEntera(pago, { filas: [pago, { ...regalo, noVino: true }] }), null, "el que no vino no suma");
  assert.equal(laLineaEntera(pago, { filas: [pago, { ...regalo, cantidadEnKilos: false }] }), null, "kilos con otra cosa no se suman");
});

test("un regalo en «No vino» no divide, y se dice", () => {
  const pago = pagoDe(filasDe({ renglones: [PAGO, { ...REGALO, noVino: true }] }));
  assert.equal(costoQueProponeElPapel(pago), 59718.55);
  assert.match(textoDelRegalo(pago), /El regalo no vino/);
  assert.equal(costoQueProponeElPapel(pagoDe(filasDe({ renglones: [PAGO, { ...REGALO, noVino: true }, REGALO] }))), 49765.46, "el otro regalo sí");
});

test("varios pagos en la misma escala, varios regalos y varios papeles, todos en la misma cuenta", () => {
  const costo = (renglones) => costoQueProponeElPapel(pagoDe(filasDe({ renglones })));
  assert.equal(costo([PAGO, REGALO, REGALO]), 42656.11);
  assert.equal(costo([PAGO, { ...REGALO, papel: 1 }]), 49765.46);
  assert.equal(costo([{ ...PAGO, cantidad: 2 }, { ...PAGO, cantidad: 3, papel: 1 }, REGALO]), 49765.46);
  assert.equal(costo([{ ...PAGO, cantidad: 2 }, { ...PAGO, cantidad: 3 }, REGALO]), 49765.46);
});

test("sin saber en qué viene el pago no se divide: se pregunta primero, como siempre", () => {
  const pago = pagoDe(filasDe({ renglones: [{ ...PAGO, unidadElegida: null }, REGALO] }));
  assert.equal(pago.unidad.requiereDecision, true);
  assert.equal(pago.costoConRegalo, null);
  assert.equal(saltoDePrecioAceptable(pago), false, "y no se puede aceptar ningún costo");
});

test("con los pagos en escalas distintas, o sin leer un papel, no se propone costo", () => {
  const dos = filasDe({
    renglones: [PAGO, { cantidad: 12, precio: 9953.09, viene: "unidad", unidadElegida: "POR_UNIDAD" }, REGALO],
  });
  assert.ok(dos.every((f) => f.sinJuntar === true), JSON.stringify(dos.map((f) => f.sinJuntar)));
  assert.ok(dos.every((f) => f.costoConRegalo === null));
  const falta = entrega({ renglones: [PAGO, REGALO, { cantidad: 1, precio: 1, papel: 1 }] });
  falta.papeles[1] = { ...falta.papeles[1], estado: "PENDIENTE_LECTURA", lineas: [] };
  assert.ok(conciliarPagoYRegalo(falta).grupos.flatMap((g) => g.filas).every((f) => f.faltaLeerUnPapel === true));
});

test("sin regalo, o sin pago, la fila es la de siempre", () => {
  for (const renglones of [[PAGO], [REGALO]]) {
    const [fila] = filasDe({ renglones });
    assert.deepEqual([fila.costoConRegalo, fila.delPago, textoDelRegalo(fila), notaDelRegalo(fila)], [null, null, null, null]);
    assert.equal(filaConLoContado(fila, 3), fila);
    assert.equal(costoQueProponeElPapel(fila), fila.costoFactura);
  }
});

test("el producto nuevo se crea con el costo ya dividido", () => {
  const nuevo = (columnas) => ({ lineaId: columnas.lineaId, productoBaseId: null, codigoProveedor: "A1", textoCrudo: "TORO", enQueViene: "bulto de 6", cargoDelRenglon: 0, ...columnas });
  const pago = nuevo({ lineaId: 1, cantidad: 5, importeDelPapel: 298592.75 });
  const costos = (...filas) => conElRegaloDelProductoNuevo(filas).map(costoDelRenglonParaElAlta);
  for (const importeDelPapel of [0, 0.01]) {
    assert.equal(costos(pago, nuevo({ lineaId: 2, cantidad: 1, importeDelPapel }))[0], 49765.46);
  }
  assert.equal(costos(pago)[0], 59718.55);
  assert.equal(costos(pago, nuevo({ lineaId: 2, cantidad: 1, importeDelPapel: 0, codigoProveedor: "B2" }))[0], 59718.55, "el regalo de otro producto no divide");
  assert.equal(costos(pago, nuevo({ lineaId: 2, cantidad: 6, importeDelPapel: 0, enQueViene: "unidad" }))[0], null, "en otra forma no se sabe por cuánto");
  assert.equal(costos(pago, nuevo({ lineaId: 2, cantidad: 1, importeDelPapel: 0, noVino: true }))[0], 59718.55);
});
