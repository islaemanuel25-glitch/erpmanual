// AUDITORÍA 2026-12-18 · AUD-31 · EL MOTOR DEL POS CUENTA PIEZAS EN UN
// PRODUCTO QUE NO ES POR KILO.
//
//   node --import ./scripts/alias-loader.mjs --test lib/pos-ventas/aud31ConsumoDePiezaFueraDeKilo.test.mjs
//
// CORREGIDO el 2026-12-18: `cantidadParaStockNormal` ahora pregunta a
// `esFiambreFijoEnUbicacion`. Lo que sigue es el defecto que estos candados
// atajan.
//
// Es la causa de Mogul Gusanitos Extreme (2210, 2026-11-16): bolsa de 78 con
// "venta en el depósito por PIEZA de 0,5 kg". `cantidadParaStockNormal`
// decidía "vende por pieza" con `modoVentaDeposito === "PIEZA"` y peso > 0, sin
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
import { esFiambreFijoEnUbicacion, fichaDeBolsaDePesoFijo, unidadesDeStockPorEscalon } from "../conversiones/stock.js";

const GUSANITOS_ANTES = { unidad_medida: "pack", factor_pack: 78, modoVentaDeposito: "PIEZA", pesoEsFijo: true, pesoReferenciaKg: 0.5, modoCompraProveedor: "BULTO" };
// La forma de `baseStockMap` de `cargarMapasDeProductos` (lib/pos-ventas/
// mapasDeProductos.js), campo por campo: es lo que recibe el motor en la venta.
function baseStockDe(p) {
  return {
    modoVentaDeposito: p.modoVentaDeposito || "PESO",
    pesoReferenciaKg: Number(p.pesoReferenciaKg || 0),
    modoCompraProveedor: p.modoCompraProveedor || null,
    pesoEsFijo: p.pesoEsFijo ?? null,
    factorPack: Math.max(1, Number(p.factor_pack) || 1),
    modo_envio: p.modo_envio || null,
    unidad_medida: p.unidad_medida || "unidad",
    sueltos_por_unidad: p.sueltos_por_unidad ?? null,
  };
}
const baseStock = baseStockDe(GUSANITOS_ANTES);

// Un fiambre de pieza fija de verdad: la ficha que arma `fichaDeBolsaDePesoFijo`
// para el MANI CON CASCARA X2KG (1881).
const MANI_1881 = fichaDeBolsaDePesoFijo(2);

test("AUD-31 · el predicado canónico dice que la bolsa NO se cuenta en piezas", () => {
  assert.equal(esFiambreFijoEnUbicacion(GUSANITOS_ANTES, true), false);
  assert.equal(unidadesDeStockPorEscalon({ factor_pack: 78, unidad_medida: "pack" }).bulto, 78);
});

test("AUD-31 · una bolsa vendida en el depósito descuenta 78, como dice el predicado canónico", () => {
  assert.equal(cantidadParaStockNormal({ cantidadVenta: 1, esDeposito: true, baseStock, modoVentaLinea: "NORMAL" }), 78);
  assert.equal(cantidadParaStockNormal({ cantidadVenta: 3, esDeposito: true, baseStock, modoVentaLinea: "NORMAL" }), 234);
});

test("AUD-31 · la venta y el predicado contestan lo mismo para la bolsa y para la pieza de verdad", () => {
  for (const ficha of [GUSANITOS_ANTES, MANI_1881]) {
    const bs = baseStockDe(ficha);
    const pieza = esFiambreFijoEnUbicacion(ficha, true);
    const descuenta = cantidadParaStockNormal({ cantidadVenta: 1, esDeposito: true, baseStock: bs, modoVentaLinea: "NORMAL" });
    assert.equal(esFiambreFijoEnUbicacion(bs, true), pieza, "el baseStock tiene que alcanzarle al predicado");
    if (pieza) assert.equal(descuenta, 1, "una pieza fija del depósito descuenta una pieza");
  }
  // La pieza fija sigue siendo pieza en el depósito: el arreglo no la tocó.
  assert.equal(esFiambreFijoEnUbicacion(MANI_1881, true), true);
  assert.equal(cantidadParaStockNormal({ cantidadVenta: 2, esDeposito: true, baseStock: baseStockDe(MANI_1881), modoVentaLinea: "NORMAL" }), 2);
});
