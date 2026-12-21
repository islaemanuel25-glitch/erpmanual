// TANDA 14 DE LA REGLA ÚNICA DE UNIDADES, Y AUD-56: `correccionCompletaServer`
// RESUELVE LO MISMO QUE ANTES, Y EL COSTO DE CADA RENGLÓN LO PONE EL SERVIDOR.
//
//   node --import ./scripts/alias-loader.mjs --test lib/pos-ventas/correccionCompletaServerConLaPieza.test.mjs
//
// La grilla es la de `lib/unidades/tanda14Arnes.mjs`: 120 líneas del editor de
// la corrección, con costos del editor `undefined`, `null`, 3.200, 0 y −1.
//
// ── LO QUE CAMBIÓ CON AUD-56 (2026-12-21), Y SOLO ESO ──────────────────────
//
// Antes, una línea con costo del editor ≥ 0 congelaba ese costo, y sin él
// tomaba de respaldo el bulto ÷ `factor_pack` crudo. Este candado fijaba como
// CONTRADICCIÓN que el maní 1881 tomaba 3.000 ÷ 2 = 1.500, "la misma cuenta de
// la venta al crearse". La venta al crearse la corrigió la tanda 16 y desde
// AUD-56 las dos usan `lib/pos-ventas/costoDelRenglon.js`: la contradicción se
// cierra sola, el maní en un local vale 3.000.
//
// Ahora el costo del editor no se lee. Una línea que ya estaba en la venta
// conserva el costo que congeló (`costoDelRenglonCongelado`, con el renglón de
// la base); una nueva toma el de la ficha. Esta grilla no pasa `originales`, así
// que todas son "nuevas".
//
// TODO LO DEMÁS DA LO MISMO: la huella sin el costo es la del código anterior a
// AUD-56, sacada corriéndolo antes de tocarlo.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { lineasCorregidas, huella, sinCamposDelPredicado } from "../unidades/tanda14Arnes.mjs";

// Sin el costo (y sin la marca `sinCosto`, que no existía).
const sinElCosto = (v) => JSON.parse(JSON.stringify(v, (k, x) => (k === "sinCosto" ? undefined : k === "costoUnitario" ? "—" : x)));

// AUD-31 (2026-12-18) agregó `modoCompraProveedor` y `pesoEsFijo` al `baseStock`
// de cada línea, que el predicado único necesita: se sacan con
// `sinCamposDelPredicado`. Que los campos lleguen se afirma aparte.
test("las líneas corregidas, salvo el costo, se resuelven igual que antes de AUD-56 (grilla completa)", async () => {
  const l = await lineasCorregidas();
  assert.equal(huella(sinElCosto(sinCamposDelPredicado(l))), "6a2d7119a087eba00337b3d7939953deee785dc8df6dfef755d75e3247a00fde");
  const pieza = l["true|fiambrePieza|undefined|NORMAL"][0].baseStock;
  assert.deepEqual([pieza.modoCompraProveedor, pieza.pesoEsFijo], ["UNIDAD", true], "el baseStock le alcanza al predicado");
});

test("AUD-56: el costo que manda el editor no cambia la línea", async () => {
  const l = await lineasCorregidas();
  for (const k of Object.keys(l).filter((x) => x.includes("|undefined|"))) {
    for (const otro of ["null", "3200", "0", "-1"]) {
      assert.deepEqual(l[k.replace("|undefined|", `|${otro}|`)], l[k], `${k} con ${otro}`);
    }
  }
});

test("los casos: el costo de la ficha, con el factor una sola vez", async () => {
  const l = await lineasCorregidas();
  const c = (k) => l[k][0].costoUnitario;
  assert.equal(c("false|pack12|undefined|NORMAL"), 3200, "en un local se vende la unidad: 38.400 ÷ 12");
  assert.equal(c("true|pack12|undefined|NORMAL"), 38400, "en el depósito se vende el bulto (antes 3.200)");
  assert.equal(c("true|pack12|undefined|UNIDAD_REMANENTE"), 3200, "en el depósito, por unidad");
  assert.equal(c("false|kilo|undefined|NORMAL"), 8000);
  assert.equal(c("false|mani1881|undefined|NORMAL"), 3000, "la contradicción de la tanda 14, cerrada (antes 1.500)");
  assert.equal(c("true|mani1881|undefined|NORMAL"), 6000, "en el depósito, por pieza (antes 1.500)");
  for (const [k, x] of Object.entries(l)) if (Array.isArray(x)) assert.equal(x[0].sinCosto, false, `${k}: la ficha tiene costo`);
});

test("el costo del renglón va por `costoDelRenglon`, no a mano ni desde el editor", () => {
  const fuente = fs.readFileSync(new URL("./correccionCompletaServer.js", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  assert.match(fuente, /import \{ costoDelRenglon, costoDelRenglonCongelado, comboSinCosto \} from "@\/lib\/pos-ventas\/costoDelRenglon\.js";/);
  assert.ok(!/l\.precioCosto/.test(fuente), "volvió a leer el costo del editor");
  assert.ok(!/costoBulto \/ factorPack/.test(fuente), "volvió a dividir a mano");
});
