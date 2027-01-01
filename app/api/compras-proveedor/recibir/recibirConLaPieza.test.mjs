// TANDA 13 DE LA REGLA ÚNICA DE UNIDADES: `recibir/[id]` VALORIZA LAS SUELTAS
// CON LA PIEZA Y DA LO MISMO QUE ANTES.
//
//   node --import ./scripts/alias-loader.mjs --test app/api/compras-proveedor/recibir/recibirConLaPieza.test.mjs
//
// La cuenta vive adentro del manejador de la ruta y no se puede llamar suelta.
// El candado afirma dos cosas: que la ruta la hace con la cuenta única, y que
// `bultosEnFraccion` da exactamente lo que daba la expresión de antes
// —`contadas / factorPack`— en una grilla de físicas y factores, con el
// `factorPack` tal como lo arma la ruta: `Math.max(1, Number(base?.factor_pack || 1))`.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { bultosEnFraccion } from "../../../../lib/unidades/reglaDeUnidades.js";
import { importeDeLoQueEntra, precioDeCompraDeLaLinea } from "@/lib/compras-proveedor/precioDeCompra";

const comoLaArmaLaRuta = (factorPack) => Math.max(1, Number(factorPack || 1));

test("bultosEnFraccion da lo mismo que contadas / factorPack, para todas las físicas y factores de la grilla", () => {
  for (const crudo of [null, 0, 1, 2, 6, 12, 20, 24, "12"]) for (const contadas of [0, 3, 6, 25, 30, 33, 48, 2.75, 1e-3]) {
    const factorPack = comoLaArmaLaRuta(crudo);
    assert.equal(bultosEnFraccion({ unidades: contadas, base: { factor_pack: factorPack } }), contadas / factorPack, `${contadas} con factor ${crudo}`);
  }
});

test("los casos de la tanda: 2 bultos y 6 sueltas de 12 se valorizan como 2,5; de 24, 30 unidades son 1,25", () => {
  assert.equal(bultosEnFraccion({ unidades: 30, base: { factor_pack: 12 } }), 2.5);
  assert.equal(bultosEnFraccion({ unidades: 30, base: { factor_pack: 24 } }), 1.25);
});

// Desde el 2027-01-01 el importe de la línea —y con él las sueltas— sale de la
// misma cuenta que el total a pagar, que es lo que se ejerce acá.
test("2 bultos y 6 sueltas de 12, a $12.000 el bulto, son $30.000 en la línea por bulto y en la por unidad", () => {
  const base = { factor_pack: 12, precio_costo: 12000 };
  const importe = (unidad, entra) => importeDeLoQueEntra(precioDeCompraDeLaLinea({ precio: 12000, unidad, base, manda: true }), entra).centavos;
  assert.equal(importe("BULTO", { cantidad: 2, sueltas: 6 }), 3000000);
  assert.equal(importe("UNIDAD", { cantidad: 30 }), 3000000);
});

test("la ruta valoriza las sueltas con la pieza, no a mano", () => {
  const fuente = fs.readFileSync(new URL("./[id]/route.js", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  assert.match(fuente, /totalCentavos \+=\s*loQueSePaga\.importes\[det\.id\] \?\?\s*importeDeLoQueEntra\(/);
  assert.match(fuente, /sueltas: sueltasRecibidas,/);
  assert.ok(!/contadas \/ factorPack/.test(fuente), "volvió a dividir a mano");
});
