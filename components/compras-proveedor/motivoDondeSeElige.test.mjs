// «ELEGÍ POR QUÉ LA CANTIDAD NO COINCIDE» SE DICE DONDE SE ELIGE (2026-12-31).
//
//   node --import ./scripts/alias-loader.mjs --test components/compras-proveedor/motivoDondeSeElige.test.mjs
//
// Salía al pie de la hoja, fuera de la vista, y parecía que «Revisado y seguir»
// no andaba. Se monta la hoja y se mira dónde queda y hasta dónde se desplaza.

import { test } from "node:test";
import assert from "node:assert/strict";

import { filasDelSalame } from "./salamePorKilo.fixture.mjs";
import { conLaHoja } from "../../scripts/lib/hojaCorregirMontada.mjs";

const FALTA = "Elegí por qué la cantidad no coincide.";
const bloque = (h) => h.boton("Faltante")?.closest("section");

test("el aviso va adentro del bloque del motivo, y la hoja se desplaza hasta ahí", async () => {
  const [f] = filasDelSalame([{ cantidad: 10, pesoKg: 41, neto: 24600 }]);
  let guardado = null;
  await conLaHoja(f, { onGuardar: (d) => { guardado = d; } }, async (h) => {
    await h.contar(8);
    await h.tocar("✓ Revisado y seguir");
    assert.equal(guardado, null);
    assert.match(bloque(h).textContent, /^Motivo de la diferencia/);
    assert.ok(bloque(h).textContent.includes(FALTA), "el aviso quedó afuera del bloque");
    assert.equal(h.texto().split(FALTA).length, 2, "se dice una sola vez");
    assert.equal(h.seMostro(), bloque(h), "la hoja no va hasta el motivo");

    await h.tocar("Otro");
    assert.ok(!h.texto().includes(FALTA), "elegido, el aviso se va");
    await h.tocar("✓ Revisado y seguir");
    assert.ok(bloque(h).textContent.includes("Contá qué pasó."));
    await h.escribir("Qué pasó", "se rompió una");
    await h.tocar("✓ Revisado y seguir");
  });
  assert.equal(guardado.cantidadRecibida, 8);
});
