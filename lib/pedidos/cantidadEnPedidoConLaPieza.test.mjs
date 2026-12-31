// TANDA 15 DE LA REGLA ÚNICA DE UNIDADES: `cantidadEnPedido` PREGUNTA POR BULTOS
// ENTEROS A LA PIEZA Y VALIDA LO MISMO QUE ANTES.
//
//   node --import ./scripts/alias-loader.mjs --test lib/pedidos/cantidadEnPedidoConLaPieza.test.mjs
//
// La huella es de la grilla corrida con el código anterior a la tanda 15
// (`lib/unidades/tanda15Arnes.mjs`): 672 cambios de cantidad. Desde el 2026-12-31
// los decimales tienen su propia regla —solo en lo que se pide en kilos— y van en
// su caso: la huella es de los 588 cambios de cantidad entera, sacada con el
// código anterior a esa regla.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { pedidos, huella } from "../unidades/tanda15Arnes.mjs";

test("la cantidad en pedido se valida igual que antes de la tanda 15 (grilla completa)", async () => {
  const enteras = Object.entries(await pedidos()).filter(([k]) => !k.endsWith("|2.5"));
  assert.equal(enteras.length, 588);
  assert.equal(huella(Object.fromEntries(enteras)), "91e070247ad7be2c67814b6760e32ca35bc47de077bf8cb77a6e9eb2842425b0");
});

test("dos y medio se guarda en lo que se pide en kilos, y en nada más", async () => {
  const p = await pedidos();
  for (const [k, v] of Object.entries(p).filter(([k]) => k.endsWith("|2.5"))) {
    const [ficha, envio] = k.split("|");
    // Un producto en kg que sale por bulto se pide por bulto.
    const enKilos = ficha === "kilo" || (ficha === "kgPack" && envio !== "SOLO_BULTO");
    if (enKilos) assert.equal(v.cambio?.cantidad, 2.5, k);
    else assert.equal(v.error, "Este producto se pide en cantidades enteras, mayores que cero.", k);
  }
});

test("los casos de la tanda: solo por bulto exige múltiplos del bulto en UNIDAD", async () => {
  const p = await pedidos();
  assert.equal(p["pack12|SOLO_BULTO|UNIDAD|24"].ok, true);
  assert.equal(p["pack12|SOLO_BULTO|UNIDAD|25"].error, "Este producto se pide por bulto completo (x12).");
  assert.equal(p["pack12|MIXTO|UNIDAD|25"].ok, true);
  assert.equal(p["pack12|SOLO_BULTO|BULTO|3"].ok, true);
  assert.equal(p["mani1881|SOLO_UNIDAD|UNIDAD|3"].ok, true, "el maní real sale solo por unidad");
});

test("la pregunta por bultos enteros va a la pieza, no a mano", () => {
  const fuente = fs.readFileSync(new URL("./cantidadEnPedido.js", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  assert.match(fuente, /import \{ bultosDe \} from "@\/lib\/unidades\/reglaDeUnidades";/);
  assert.ok(!/cantidad % factorPack/.test(fuente), "volvió a contar a mano");
});
