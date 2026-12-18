// AUDITORÍA 2026-12-18 · AUD-31 · EL MOTOR DEL POS CUENTA PIEZAS EN UN
// PRODUCTO QUE NO ES POR KILO.
//
//   node --import ./scripts/alias-loader.mjs --test lib/pos-ventas/aud31ConsumoDePiezaFueraDeKilo.test.mjs
//
// Es la causa de Mogul Gusanitos Extreme (2210, 2026-11-16): bolsa de 78 con
// "venta en el depósito por PIEZA de 0,5 kg". `cantidadParaStockNormal`
// decide "vende por pieza" con `modoVentaDeposito === "PIEZA"` y peso > 0, sin
// preguntar si el producto se mide en kilos, así que una bolsa vendida en el
// depósito descontó 1 unidad de stock y no 78. El predicado canónico
// (`esFiambreFijoEnUbicacion`) exige kilos y contesta que NO es pieza, y por
// eso el remito de la misma venta salió en PACK x78: la venta y su remito
// leyeron la misma ficha con dos predicados distintos.
//
// La divergencia está anotada como deuda en
// `lib/conversiones/copiasPredicadoFiambre.test.mjs` ("la del motor del POS ni
// siquiera exige kg"). Lo único que hoy la tapa es que crear y editar un
// producto rechazan esa ficha (`piezaFijaFueraDeKilo`, desde el 2026-11-16):
// una ficha así que ya estuviera en la base sigue vendiendo de a 1/78. No hay
// chequeo de salud que las busque.
//
// La forma del dato es la de producción: la ficha de la 2210 antes de
// corregirla, como la escribe `altaPorKiloDesdeElPapel.test.mjs`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { cantidadParaStockNormal } from "./consumoStock.js";
import { esFiambreFijoEnUbicacion, unidadesDeStockPorEscalon } from "../conversiones/stock.js";

const GUSANITOS_ANTES = { unidad_medida: "pack", factor_pack: 78, modoVentaDeposito: "PIEZA", pesoEsFijo: true, pesoReferenciaKg: 0.5, modoCompraProveedor: "BULTO" };
const baseStock = {
  factorPack: GUSANITOS_ANTES.factor_pack,
  modoVentaDeposito: GUSANITOS_ANTES.modoVentaDeposito,
  pesoReferenciaKg: GUSANITOS_ANTES.pesoReferenciaKg,
  unidad_medida: GUSANITOS_ANTES.unidad_medida,
  modo_envio: null,
};

test("AUD-31 · el predicado canónico dice que la bolsa NO se cuenta en piezas", () => {
  assert.equal(esFiambreFijoEnUbicacion(GUSANITOS_ANTES, true), false);
  assert.equal(unidadesDeStockPorEscalon({ factor_pack: 78, unidad_medida: "pack" }).bulto, 78);
});

test(
  "AUD-31 · una bolsa vendida en el depósito descuenta 78, como dice el predicado canónico",
  { todo: "AUD-31: cantidadParaStockNormal trata como pieza un producto no medido en kilos con PIEZA y peso (descuenta 1 por bolsa)" },
  () => {
    assert.equal(cantidadParaStockNormal({ cantidadVenta: 1, esDeposito: true, baseStock, modoVentaLinea: "NORMAL" }), 78);
  }
);
