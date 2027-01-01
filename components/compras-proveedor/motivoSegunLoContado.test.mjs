// SI LLEGÓ DE MÁS, EL MOTIVO ES SOBRANTE Y NO FALTANTE (2027-01-01).
//
//   node --import ./scripts/alias-loader.mjs --test components/compras-proveedor/motivoSegunLoContado.test.mjs
//
// La hoja de Corregir ofrecía Faltante, Dañado y Otro también con más de lo
// pedido. Ahora van según el signo, como en transferencias.

import { test } from "node:test";
import assert from "node:assert/strict";

import { aplanarDetalles } from "@/lib/compras-proveedor/comprobante/analisisDeComprobante";
import { filaSinPapel, filasDeConciliacion } from "@/lib/compras-proveedor/comprobante/filasDeConciliacion";
import { filasDelSalame } from "./salamePorKilo.fixture.mjs";
import { conLaHoja } from "../../scripts/lib/hojaCorregirMontada.mjs";

const GUARDAR = "✓ Revisado y seguir";
const FALTA_EL_MOTIVO = "Elegí por qué la cantidad no coincide.";
const DE_MENOS = ["Faltante", "Dañado", "Otro"];
const DE_MAS = ["Sobrante", "Otro"];

/** Una gaseosa por pack de 6, 4 pedidos, sin factura. */
const gaseosa = (guardado = {}) =>
  filaSinPapel(
    filasDeConciliacion({
      comprobantes: [],
      detalles: aplanarDetalles([{
        id: 1, cantidad: 4, unidad: "BULTO", precioCosto: 13950, cantidadRecibida: null, unidadesSueltas: null, unidadesFisicas: null, kgRecibidos: null, motivoPrincipal: null, motivoDetalle: null, ...guardado,
        producto: { id: 11, baseId: 21, base: { id: 21, nombre: "Gaseosa", factor_pack: 6, precio_costo: 13950 } },
      }]),
    }).sinComprobante[0],
    guardado.cantidadRecibida == null ? null : guardado
  );

const ofrecidos = (h) => ["Faltante", "Dañado", "Sobrante", "Otro"].filter((t) => h.boton(t));
const elegido = (h) => ofrecidos(h).filter((t) => h.boton(t).getAttribute("aria-pressed") === "true");

const usar = async (fila, pasos) => {
  const guardados = [];
  await conLaHoja(fila, { onGuardar: (d) => { guardados.push(d); } }, (h) => pasos(h, guardados));
  return guardados;
};

test("de menos ofrece Faltante, Dañado y Otro; de más, Sobrante y Otro; justo, nada", async () => {
  const [salame] = filasDelSalame([{ cantidad: 10, pesoKg: 41, neto: 24600 }]);
  // El que factura los kilos se compara por las piezas estimadas.
  const pesado = { ...salame, cantidadEnKilos: true, cantidad: 40, peso: 40, pesoPorPiezaKg: 4 };
  for (const [nombre, fila, justo] of [["sin factura", gaseosa(), 4], ["con factura", salame, 10], ["facturado en kilos", pesado, 10]]) {
    await usar(fila, async (h) => {
      for (const [cuantos, esperados] of [[justo, []], [justo - 1, DE_MENOS], [justo + 1, DE_MAS], [0, DE_MENOS], [justo, []]]) {
        await h.contar(cuantos);
        assert.deepEqual(ofrecidos(h), esperados, `${nombre}, contando ${cuantos}`);
      }
    });
  }
});

test("las sueltas cuentan para el signo", () =>
  usar(gaseosa(), async (h) => {
    await h.contar(4, 2);
    assert.deepEqual(ofrecidos(h), DE_MAS);
    await h.contar(3, 5);
    assert.deepEqual(ofrecidos(h), DE_MENOS);
    await h.contar(3, 6);
    assert.deepEqual(ofrecidos(h), []);
  }));

test("al pasar de menos a más, y al revés, el motivo que ya no corresponde se pide de nuevo", async () => {
  for (const [primero, motivo, despues, nuevo] of [[3, "Faltante", 5, "Sobrante"], [3, "Dañado", 5, "Sobrante"], [5, "Sobrante", 3, "Faltante"]]) {
    const guardados = await usar(gaseosa(), async (h, hasta) => {
      await h.contar(primero);
      await h.tocar(motivo);
      assert.deepEqual(elegido(h), [motivo]);
      await h.contar(despues);
      assert.deepEqual(elegido(h), [], `«${motivo}» quedó elegido con ${despues}`);
      await h.tocar(GUARDAR);
      assert.equal(hasta.length, 0, "guardó sin motivo");
      assert.ok(h.texto().includes(FALTA_EL_MOTIVO));
      await h.tocar(nuevo);
      await h.tocar(GUARDAR);
    });
    assert.deepEqual(guardados.map((g) => [g.cantidadRecibida, g.motivoPrincipal]), [[despues, nuevo]]);
  }
});

test("el que sigue sirviendo no se pierde: Otro en los dos sentidos, y contar de nuevo para el mismo lado", () =>
  usar(gaseosa(), async (h) => {
    await h.contar(3);
    await h.tocar("Otro");
    await h.escribir("Qué pasó", "vino abierto");
    await h.contar(5);
    assert.deepEqual(elegido(h), ["Otro"]);
    assert.equal(h.valor("Qué pasó"), "vino abierto");
    await h.contar(3);
    await h.tocar("Faltante");
    await h.contar(2);
    assert.deepEqual(elegido(h), ["Faltante"]);
  }));

test("un motivo viejo que hoy no se ofrecería se ve como está, hasta que se cuenta de nuevo", async () => {
  const vieja = () => gaseosa({ cantidadRecibida: 5, unidadesFisicas: 30, motivoPrincipal: "Faltante" });
  const sinTocar = await usar(vieja(), async (h) => {
    assert.deepEqual(elegido(h), ["Faltante"]);
    await h.tocar(GUARDAR);
  });
  assert.deepEqual(sinTocar.map((g) => [g.cantidadRecibida, g.motivoPrincipal]), [[5, "Faltante"]]);

  await usar(vieja(), async (h) => {
    await h.contar(6);
    assert.deepEqual([ofrecidos(h), elegido(h)], [DE_MAS, []]);
  });
  await usar(vieja(), async (h) => {
    await h.tocar("Sobrante");
    assert.deepEqual([ofrecidos(h), elegido(h)], [DE_MAS, ["Sobrante"]]);
  });
});
