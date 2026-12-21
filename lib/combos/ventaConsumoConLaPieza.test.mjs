// TANDAS 15 Y 16 DE LA REGLA ÚNICA DE UNIDADES, Y AUD-56: LA VENTA CON COMBO
// (`ventaConsumo`) COSTEA CADA RENGLÓN DESDE LA FICHA, CON LA PIEZA, Y EL COSTO
// DEL CLIENTE NO CAMBIA NADA.
//
//   node --import ./scripts/alias-loader.mjs --test lib/combos/ventaConsumoConLaPieza.test.mjs
//
// La venta es la de `lib/unidades/tanda15Arnes.mjs`: un combo con un componente
// de cada ficha y una línea suelta de cada una, en un local y en el depósito,
// con y sin costo del cliente; los mapas salen de `cargarMapasDeProductos`, la
// función real de `pos-ventas/crear`, con la ficha real del maní.
//
// ── LO QUE CAMBIÓ CON AUD-56 (2026-12-21), Y SOLO ESO ──────────────────────
//
// Hasta acá este candado guardaba la huella de la venta entera, con el costo
// que mandaba el cliente congelado tal cual ($ 500 en todas las líneas "con
// costo") y, sin él, un respaldo que dividía el bulto por el factor también en
// el depósito, donde la línea se cobra por bulto. Desde AUD-56 el costo del
// renglón común lo pone `lib/pos-ventas/costoDelRenglon.js`: lo que vale una
// unidad de stock (`costoUnitarioComponente`, lo mismo que congela el
// componente del combo) por las unidades que descuenta una que se cobra.
//
//   · Con o sin costo del cliente, la venta es la misma.
//   · En un local da lo mismo que el respaldo de la tanda 16, ficha por ficha.
//   · En el depósito el renglón vale el componente × lo que descuenta: el pack
//     de 12 por bulto 38.400 (antes 3.200), los sueltos 120.000 (antes 12.000),
//     el fiambre por pieza 31.500 (antes 9.000), el maní 6.000 (antes 1.500, lo
//     que la tanda 16 dejó anotado como "lo correcto sería el costo de la
//     bolsa") y el kilo con pack 6.000 (antes 1.500).
//
// TODO LO DEMÁS DA LO MISMO: la huella de la venta sin el costo de los renglones
// comunes es la del código anterior a AUD-56, sacada corriéndolo antes de
// tocarlo. Los combos y el consumo de stock no cambian en nada.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { ventas, huella } from "../unidades/tanda15Arnes.mjs";

// Sin el costo del renglón común (y sin la marca `sinCosto`, que no existía).
const sinCostoDelRenglon = (v) =>
  Object.fromEntries(Object.entries(v).map(([k, x]) => {
    const lineas = x.lineasComerciales.map(({ sinCosto, ...l }) => (l.tipo === "COMBO" ? l : { ...l, costoUnitario: "—", costoLinea: "—" }));
    return [k, { ...x, lineasComerciales: lineas }];
  }));
const respaldo = (v, k) => Object.fromEntries(v[k].lineasComerciales.slice(1).map((l) => [l.nombre, l.costoUnitario]));

test("la venta con combo, salvo el costo de los renglones comunes, cobra, costea y consume lo mismo que antes de AUD-56", async () => {
  const v = JSON.parse(JSON.stringify(await ventas()));
  assert.equal(huella(sinCostoDelRenglon(v)), "c62a73de329b82a823d7d643d0fcb7acfd3d1ab1f0718f10bbf9c83aafe131b6");
});

test("AUD-56: el costo que manda el cliente no cambia la venta", async () => {
  const v = JSON.parse(JSON.stringify(await ventas()));
  assert.deepEqual(v["false|true"], v["false|false"], "en un local");
  assert.deepEqual(v["true|true"], v["true|false"], "en el depósito");
});

test("los casos: el costo del combo, el de cada renglón y el consumo del depósito", async () => {
  const v = await ventas();
  assert.equal(v["true|false"].lineasComerciales[0].costoUnitario, 54700, "el combo en el depósito");
  assert.equal(v["false|false"].lineasComerciales[0].costoUnitario, 29200, "el combo en un local");
  assert.deepEqual(respaldo(v, "false|false"), { pack12: 3200, sueltos: 12000, kilo: 8000, fiambrePieza: 9000, mani1881: 3000, kgPack: 3000, unidad12: 500 }, "en un local, lo mismo que la tanda 16");
  assert.deepEqual(respaldo(v, "true|false"), { pack12: 38400, sueltos: 120000, kilo: 8000, fiambrePieza: 31500, mani1881: 6000, kgPack: 6000, unidad12: 500 }, "AUD-56: en el depósito, el componente × lo que descuenta");
  const consumo = Object.fromEntries(v["true|false"].consumoFisicoConsolidado.map((c) => [c.productoBaseId, c.cantidad]));
  assert.deepEqual(consumo, { 101: 40, 102: 606, 103: 4, 104: 5, 1881: 5, 105: 8, 106: 11 });
  for (const k of Object.keys(v)) for (const l of v[k].lineasComerciales) assert.equal(l.sinCosto, false, `${k} ${l.nombre}: todas las fichas tienen costo`);
});

test("AUD-56: el renglón vale lo mismo por unidad de stock que el componente del combo, en las dos ubicaciones", async () => {
  const v = await ventas();
  for (const k of ["false|false", "true|false"]) {
    const combo = v[k].lineasComerciales[0];
    const consumo = Object.fromEntries(v[k].consumoFisicoConsolidado.map((c) => [c.productoBaseId, c.cantidad]));
    for (const l of v[k].lineasComerciales.slice(1)) {
      const comp = combo.componentes.find((c) => c.productoBaseId === l.productoBaseId);
      // Lo que descuenta el renglón: el consumo del producto menos el del combo.
      const unidadesDeStock = (consumo[l.productoBaseId] - combo.cantidad * comp.cantidadPorCombo) / l.cantidad;
      assert.ok(unidadesDeStock > 0, `${k} ${l.nombre}: ${unidadesDeStock}`);
      assert.equal(l.costoUnitario, Math.round(comp.costoUnitario * unidadesDeStock * 100) / 100, `${k} ${l.nombre}`);
    }
  }
});

test("el renglón se costea con `costoDelRenglon`, que no divide a mano ni lee el costo del cliente", () => {
  const sinComentarios = (f) => fs.readFileSync(new URL(f, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  const venta = sinComentarios("./ventaConsumo.js");
  assert.match(venta, /import \{ costoDelRenglon, comboSinCosto \} from "\.\.\/pos-ventas\/costoDelRenglon\.js";/);
  assert.ok(!/item\.precioCosto/.test(venta), "volvió a leer el costo del cliente");
  assert.ok(!/costoBulto \/ factorPack/.test(venta), "volvió a dividir a mano");
  const pieza = sinComentarios("../pos-ventas/costoDelRenglon.js");
  assert.match(pieza, /valorDeUnaUnidadDeStock\(\{ base, productoLocal: null, esDeposito: deposito \}\)/);
  assert.match(sinComentarios("./costo.js"), /return round2\(valorDeUnaUnidadDeStock\(\{ base, productoLocal, esDeposito \}\)\);/, "el componente y el renglón comparten la cuenta");
  assert.match(pieza, /cantidadParaStockNormal\(/);
  assert.ok(!/\/\s*factor/i.test(pieza), "divide por el factor a mano");
});
