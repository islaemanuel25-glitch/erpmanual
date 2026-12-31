// SE CUENTAN MENOS PIEZAS Y NO PUEDEN QUEDAR LOS KILOS DEL PAPEL (2026-12-31).
//
//   node --import ./scripts/alias-loader.mjs --test components/compras-proveedor/kilosSinPesar.test.mjs
//
// Papel: 10 piezas y 41 kg. En Corregir se ponían 8, el casillero Kilos seguía
// en 41 y la hoja los guardaba como si alguien los hubiera pesado. La hoja se
// usa de verdad y se mira lo que manda. Contra la base:
// `scripts/pruebas-db/loContadoEntra.mjs`.

import { test } from "node:test";
import assert from "node:assert/strict";

import { kilosDeLasPiezas, kilosDelCierre } from "@/lib/compras-proveedor/cierreDeRecepcion";
import { filasDelSalame as filasDe } from "./salamePorKilo.fixture.mjs";
import { conLaHoja } from "../../scripts/lib/hojaCorregirMontada.mjs";

const CON_COLUMNA = () => filasDe([{ cantidad: 10, pesoKg: 41, neto: 24600 }]);

async function usar(fila, pasos) {
  let guardado = null;
  await conLaHoja(fila, { onGuardar: (d) => { guardado = d; } }, pasos);
  return { guardado };
}
const guardarCon = (motivo) => async (h) => { if (motivo) await h.tocar(motivo); await h.tocar("✓ Revisado y seguir"); };

test("8 de 10 con 41 kg: 32,8, dicho como estimado, y no se guarda como pesado", async () => {
  const [f] = CON_COLUMNA();
  assert.equal(f.porKilo, true);
  const { guardado } = await usar(f, async (h) => {
    assert.equal(h.valor("Kilos"), "41");
    assert.equal(h.entra(), "41 kg");
    assert.ok(!h.texto().includes("estimado"));
    await h.escribir("Unidades", 8);
    assert.equal(h.valor("Kilos"), "32.8");
    assert.equal(h.entra(), "32,8 kg");
    assert.match(h.texto(), /el papel dice 41 kg · estimado/);
    await guardarCon("Faltante")(h);
  });
  assert.equal(guardado.cantidadRecibida, 8);
  assert.equal(guardado.kgRecibidos, null, "nadie los pesó");
  assert.equal(guardado.unidadesFisicas, 32.8);
  // El cierre hace la misma cuenta.
  assert.equal(kilosDelCierre({ filas: [f], contados: { 1: 8 } })[1], 32.8);
});

test("volver a las piezas del papel vuelve a sus kilos, y ninguna pieza son 0", async () => {
  const [f] = CON_COLUMNA();
  await usar(f, async (h) => {
    await h.escribir("Unidades", 12);
    assert.equal(h.entra(), "49,2 kg");
    await h.escribir("Unidades", 0);
    assert.equal(h.entra(), "0 kg");
    await h.escribir("Unidades", 10);
    assert.equal(h.entra(), "41 kg");
    assert.ok(!h.texto().includes("estimado"));
  });
});

test("los kilos que alguien escribió mandan, cambien las piezas antes o después", async () => {
  const [f] = CON_COLUMNA();
  for (const pasos of [[["Unidades", 8], ["Kilos", 31.7]], [["Kilos", 31.7], ["Unidades", 8]]]) {
    const { guardado } = await usar(f, async (h) => {
      for (const [donde, valor] of pasos) await h.escribir(donde, valor);
      assert.equal(h.entra(), "31,7 kg");
      assert.ok(!h.texto().includes("estimado"));
      await guardarCon("Faltante")(h);
    });
    assert.equal(guardado.kgRecibidos, 31.7);
  }
  // Y al volver a abrirla, siguen siendo los suyos.
  await usar({ ...f, cantidadRecibida: 8, unidadesFisicas: 31.7, kgRecibidos: 31.7, revisada: true }, async (h) => {
    await h.escribir("Unidades", 9);
    assert.equal(h.entra(), "31,7 kg");
  });
});

test("el papel que factura los kilos y no dice piezas: con otras contadas pide pesar", async () => {
  const [f] = filasDe([{ cantidad: 24, neto: 6000 }], { pedidas: 6 });
  assert.equal(f.cantidadEnKilos, true);
  const { guardado } = await usar(f, async (h) => {
    assert.equal(h.valor("Unidades"), "");
    await h.escribir("Unidades", 5);
    assert.equal(h.entra(), "24 kg", "no se inventa un peso");
    await guardarCon("Faltante")(h);
    assert.match(h.texto(), /Pesá lo que llegó/);
  });
  assert.equal(guardado, null);
  const pesado = await usar(f, async (h) => { await h.escribir("Unidades", 5); await h.escribir("Kilos", 19.6); await guardarCon("Faltante")(h); });
  assert.deepEqual([pesado.guardado.cantidadRecibida, pesado.guardado.kgRecibidos], [5, 19.6]);
  // Las que se esperaban no cambian nada, y si no vino ninguna no hay qué pesar.
  for (const [piezas, motivo] of [[6, null], [0, "Faltante"]]) {
    const r = await usar(f, async (h) => { await h.escribir("Unidades", piezas); await guardarCon(motivo)(h); });
    assert.deepEqual([r.guardado?.cantidadRecibida, r.guardado?.kgRecibidos], [piezas, null]);
  }
});

test("la cuenta sola", () => {
  const de = (piezas, piezasDelPapel, kilosDelPapel) => kilosDeLasPiezas({ piezas, piezasDelPapel, kilosDelPapel });
  assert.equal(de(8, 10, 41), 32.8);
  assert.equal(de(null, 10, 41), 41);
  assert.equal(de(8, null, 41), null);
  assert.equal(de(8, 0, 41), null);
  assert.equal(de(8, 10, null), null);
  // Con bultos y sueltas: 2 bultos de 12 y 6 sueltas, de 3 bultos con 36 kg.
  const pan = { pedidoDetalleId: 1, cantidad: 3, porKilo: true, peso: 36, factorPack: 12, unidadPedido: "BULTO", unidad: { unidad: "POR_BULTO", elegida: "POR_BULTO", factorPack: 12 } };
  assert.equal(kilosDelCierre({ filas: [pan], contados: { 1: 2 }, sueltas: { 1: 6 } })[1], 30);
});
