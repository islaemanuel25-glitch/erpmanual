// LO QUE NO COMPLETA UN BULTO SE DICE EN UNIDADES (2026-12-31).
//
// Recibiendo salía "0.25 PACK x24", "0.5 PACK x10", "0.1 PACK x10".

import test from "node:test";
import assert from "node:assert/strict";

import { enBultos, enBultosYUnidades, enPacks, numeroEscrito } from "./cantidadesEnTexto.js";
import { loQueDiceLaLinea, loPedidoEnNumeros } from "./loQueDiceLaLinea.js";
import { textoDeLaCantidad } from "./tarjetaDeRecepcion.js";
import { deducirUnidad } from "./comprobante/unidadPorPrecio.js";

test("sin completar el bulto, en unidades; completándolo, las dos partes", () => {
  assert.equal(enPacks(6, 24), "6 u");
  assert.equal(enPacks(5, 10), "5 u");
  assert.equal(enPacks(1, 10), "1 u");
  assert.equal(enPacks(30, 24), "1 PACK x24 y 6 u");
  assert.equal(enPacks(48, 24), "2 PACK x24");
  assert.equal(enPacks(18, null), "18 u");
  assert.equal(enBultos(30, 24), "1 bulto y 6 unidades");
  assert.equal(enBultos(1, 24), "1 unidad");
  assert.equal(enBultosYUnidades({ unidades: 72, factor: 24 }), "3");
  // Una fracción de bulto que no es exacta en binario no deja decimales.
  assert.equal(enPacks((7 / 12) * 12, 12), "7 u");
});

test("los decimales que quedan van con coma, y lo que no es un número no es cero", () => {
  assert.equal(numeroEscrito(2.5), "2,5");
  assert.equal(numeroEscrito(8), "8");
  assert.equal(numeroEscrito(null), "—");
});

// Un renglón facturado por unidad: el papel dice `cantidad` a $1.000 y el ERP
// tiene el bulto a $1.000 × factor.
const porUnidad = (cantidad, factorPack, cantidadPedida) => ({
  id: 1,
  pedidoDetalleId: 1,
  productoLocalId: 1,
  cantidad,
  factorPack,
  cantidadPedida,
  unidadPedido: "BULTO",
  unidad: {
    ...deducirUnidad({
      costoAnteriorFinal: 1000 * factorPack,
      precioFacturaFinal: 1000,
      factorPack,
      cantidad,
    }),
  },
});

test("el renglón de la recepción lo dice igual, y la diferencia con lo pedido también", () => {
  const conLecturas = (cantidad, factor, pedida) => {
    const f = porUnidad(cantidad, factor, pedida);
    f.unidad.lecturas = { porUnidad: { bultos: cantidad / factor }, porBulto: { bultos: cantidad } };
    return f;
  };
  assert.equal(textoDeLaCantidad(conLecturas(6, 24, 1)), "6 u");
  assert.equal(textoDeLaCantidad(conLecturas(30, 24, 1)), "1 PACK x24 y 6 u");
  assert.equal(loQueDiceLaLinea(conLecturas(6, 24, 1)).diferencia, "falta 18 u");
  assert.equal(loQueDiceLaLinea(conLecturas(30, 24, 3)).diferencia, "falta 1 PACK x24 y 18 u");
  assert.equal(loQueDiceLaLinea(conLecturas(54, 24, 1)).diferencia, "sobra 1 PACK x24 y 6 u");
  assert.equal(loQueDiceLaLinea(conLecturas(48, 24, 1)).diferencia, "sobra 1");
  assert.equal(loQueDiceLaLinea(conLecturas(30, 24, 3)).cantidad, "1 PACK x24 y 6 u");
  assert.equal(loQueDiceLaLinea(conLecturas(48, 24, 2)).cantidad, "2 PACK x24");
  assert.equal(loPedidoEnNumeros({ unidadPedido: "BULTO", factorPack: 24, cantidadPedida: 0.25 }), "6 u");
  assert.equal(loPedidoEnNumeros({ unidadPedido: "BULTO", factorPack: 24, cantidadPedida: 1.25 }), "1 PACK x24 y 6 u");
  assert.equal(loPedidoEnNumeros({ unidadPedido: "BULTO", factorPack: 12, cantidadPedida: 3 }), "3");
  assert.equal(loPedidoEnNumeros({ unidadPedido: "UNIDAD", factorPack: 24, cantidadPedida: 18 }), "18");
});
