// TANDA 13 DE LA REGLA ÚNICA DE UNIDADES: `gananciaDelDeposito` VALORIZA CON LA
// PIEZA Y DA LA MISMA GANANCIA QUE ANTES.
//
//   node --import ./scripts/alias-loader.mjs --test lib/compras-proveedor/gananciaDelDepositoConLaPieza.test.mjs
//
// La huella es de la grilla corrida con el código anterior a la tanda 13
// (`lib/unidades/tanda13Arnes.mjs`).

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { ganancias, huella } from "../unidades/tanda13Arnes.mjs";

// 2026-11-11 (Mauro #590): la cuenta suma lo que factura el papel entero
// (`delPapel`) y lo que facturan los que quedan afuera, por qué quedan. Medido
// contra la grilla anterior (`51c8a7cf…`): los cinco totales ganan esos tres
// campos y no cambia ningún otro.
//
// 2026-11-25 (factura P 0100-00189744): la cuenta gana `porqueAfuera`, el
// motivo común de los que quedan afuera, para que el texto no diga "sin tu
// precio" por cualquier motivo. Medido: sacando ese campo de cada total, la
// grilla vuelve a dar `d313cb83…`, la huella de antes. No cambia ningún número.
//
// 2026-12-30: la cuenta gana cuatro campos —a cuántos les falta el producto y
// por cuánto, qué factura se muestra y si la ganancia es la resta—. Sin ellos la
// grilla da la huella de antes: no cambia ningún número.
//
// 2026-12-31 (la ganancia con regalos): de un lado va lo que se pagó y no lo
// que entró, así que `facturado`, `ganancia` y `porcentaje` salen de la huella, y
// hay dos campos nuevos. Todo lo demás —cuánto se valoriza, qué queda afuera, a
// tus precios— da lo mismo que con el código anterior: la huella de abajo salió
// de correrlo a él con esos campos afuera.
const SON_DE_AHORA = [
  "sinProducto", "afueraSinProductoImporte", "factura", "esLaResta",
  "sinComparar", "afueraSinCompararImporte", "facturado", "ganancia", "porcentaje",
];
const comoAntes = (g) =>
  Object.fromEntries(
    Object.entries(g).map(([k, v]) => [
      k,
      k.startsWith("total|") ? Object.fromEntries(Object.entries(v).filter(([c]) => !SON_DE_AHORA.includes(c))) : v,
    ])
  );
test("lo que se valoriza y la ganancia del depósito son los mismos que antes de la tanda 13 (grilla completa)", () => {
  assert.equal(huella(comoAntes(ganancias())),"9801eb2b711838184af7cdba24041b3bb22593036a7aa0ec0a150aa1a8cca297");
});

test("los casos de la tanda: las sueltas se valorizan como fracción del bulto", () => {
  const g = ganancias();
  assert.equal(g["0|pack12|BULTO|2.5|2|6|30"].valoriza, 2.5, "2 bultos y 6 sueltas de 12");
  assert.equal(g["0|pack24|BULTO|2.5|2|6|30"].valoriza, 1.25, "30 unidades de 24");
  assert.equal(g["0|pack12|BULTO|3|0|3|3"].valoriza, 0.25, "0 bultos y 3 sueltas de 12");
  assert.equal(g["0|kilo|UNIDAD|3|3|0|null"].valoriza, 3);
  assert.equal(g["0|fiambrePieza|UNIDAD|3|3|0|null"].valoriza, 3);
  assert.equal(g["0|mani1881|UNIDAD|3|3|0|null"].valoriza, 3);
  assert.equal(g["total|pack12"].interno, 1017600, "a tus precios vale lo que entró");
  // Y lo que se pagó, lo que cobra el papel por los 15 que se comparan.
  const { facturado, delPapel, afueraSinPrecioImporte } = g["total|pack12"];
  assert.equal(Math.round(facturado * 100), Math.round((delPapel - afueraSinPrecioImporte) * 100));
});

test("las sueltas pasan a bultos con la pieza, no a mano", () => {
  const fuente = fs.readFileSync(new URL("./gananciaDelDeposito.js", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  assert.match(fuente, /import \{ bultosEnFraccion \} from "@\/lib\/unidades\/reglaDeUnidades";/);
  assert.ok(!/(sueltas|fisicas) \/ factor/.test(fuente), "volvió a dividir a mano");
});
