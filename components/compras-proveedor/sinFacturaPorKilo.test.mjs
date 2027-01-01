// SIN FACTURA, LO QUE VA POR KILO SE DICE EN KILOS (2026-12-31).
//
// 10 salames pedidos por pieza, 4 kg de referencia, $6.000 el kilo, y se cuentan
// 8: entraban 32 kg y la pantalla decía "0 kg" y $48.000.

import test from "node:test";
import assert from "node:assert/strict";

import { aplanarDetalles } from "@/lib/compras-proveedor/comprobante/analisisDeComprobante";
import { filaSinPapel, filasDeConciliacion } from "@/lib/compras-proveedor/comprobante/filasDeConciliacion";
import { loQueDiceLaLinea } from "@/lib/compras-proveedor/loQueDiceLaLinea";
import { sumaDeLosTotales } from "@/lib/compras-proveedor/recepcion/listaDeLaRecepcion";
import { conLaHoja } from "../../scripts/lib/hojaCorregirMontada.mjs";
import { SALAME } from "./salamePorKilo.fixture.mjs";

const delPedido = (ficha = SALAME) =>
  filasDeConciliacion({
    comprobantes: [],
    detalles: aplanarDetalles([{
      id: 1, cantidad: 10, unidad: "UNIDAD", precioCosto: ficha.precio_costo, cantidadRecibida: null, unidadesSueltas: null, kgRecibidos: null,
      motivoPrincipal: null, motivoDetalle: null, producto: { id: 11, baseId: ficha.id, base: ficha },
    }]),
  }).sinComprobante[0];

const dice = (contada, kilos = null, ficha) => {
  const fila = filaSinPapel(delPedido(ficha), { cantidadRecibida: contada, kgRecibidos: kilos });
  return [loQueDiceLaLinea(fila).cantidad, sumaDeLosTotales([fila])];
};

test("la fila y el total salen de los kilos: los pesados, o lo contado por el peso de la pieza", () => {
  assert.deepEqual(dice(8), ["32 kg", 192000]);
  assert.deepEqual(dice(8, 31), ["31 kg", 186000]);
  assert.deepEqual(dice(10), ["40 kg", 240000]);
  assert.deepEqual(dice(0), ["0 kg", 0]);
});

test("el de peso fijo se cuenta por pieza, y sigue en piezas", () => {
  assert.equal(dice(8, null, { ...SALAME, pesoEsFijo: true, modoVentaDeposito: "PIEZA" })[0], "8 u");
});

test("la hoja dice los kilos que entran mientras se cuenta", async () => {
  await conLaHoja(filaSinPapel(delPedido(), { cantidadRecibida: 10 }), {}, async (h) => {
    assert.equal(h.entra(), "40 kg");
    await h.contar(8);
    assert.equal(h.entra(), "32 kg");
    await h.escribir("Kilos", 31);
    assert.equal(h.entra(), "31 kg");
  });
});
