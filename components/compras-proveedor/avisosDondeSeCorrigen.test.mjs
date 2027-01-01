// CADA AVISO DE «REVISADO Y SEGUIR» SE DICE DONDE SE CORRIGE (2026-12-31).
//
//   node --import ./scripts/alias-loader.mjs --test components/compras-proveedor/avisosDondeSeCorrigen.test.mjs
//
// Salían al pie de la hoja, fuera de la vista, y parecía que el botón no andaba.
// Primero se arregló el del motivo; el de pesar seguía igual (2027-01-01). Se
// monta la hoja —la ventana del celular y el panel de la computadora— y se mira
// en qué bloque queda el aviso, hasta dónde se desplaza y cuándo se va.

import { test } from "node:test";
import assert from "node:assert/strict";

import { filasDelSalame } from "./salamePorKilo.fixture.mjs";
import { conLaHoja } from "../../scripts/lib/hojaCorregirMontada.mjs";
import { analizarPrecioDeLinea } from "@/lib/compras-proveedor/comprobante/precioDeLinea";
import { filasDeConciliacion } from "@/lib/compras-proveedor/comprobante/filasDeConciliacion";

const GUARDAR = "✓ Revisado y seguir";
const FALTA_EL_MOTIVO = "Elegí por qué la cantidad no coincide.";
const HAY_QUE_PESAR = "Pesá lo que llegó y poné los kilos: el papel no dice cuántas piezas son.";
const CUANTAS_ENTRARON = "Poné cuántas unidades entraron antes de seguir.";
const ELEGI_EL_PRECIO = "Elegí qué precio queda antes de seguir.";

const EN = { celular: {}, computadora: { alCostado: { contexto: "Producto 1 de 1", aviso: null } } };

/** El sachet de `subaSinMarcar`: $26.849,07 contra $668,86, sin nada marcado. Sin `pedido`, vino y no estaba pedido. */
function filaDelSachet({ pedido = true } = {}) {
  const producto = { precio_costo: 668.86, factor_pack: 1, unidad_medida: "unidad", modoCompraProveedor: "BULTO" };
  const det = { id: 9201, cantidad: 200, precioCosto: 668.86, unidad: "UNIDAD", productoBaseId: 701, factorPack: 1, costoMaestroHoy: 668.86 };
  const linea = {
    id: 802, orden: 1, textoCrudo: "HELLMANN'S MAY SACHET 20X118G", cantidad: 5, netoUnitario: null,
    subtotalImpreso: 105290.47, costoFinalRenglon: 134245.36, enQueViene: null,
  };
  const precio = analizarPrecioDeLinea({ linea, producto, proveedor: { nombre: "Super Mario" } });
  const [f] = filasDeConciliacion({
    comprobantes: [{
      id: 72, estado: "CARGADO",
      lineas: [{ ...linea, pedidoDetalleId: pedido ? det.id : null, pedidoDetalle: pedido ? det : null, productoLocalId: 1, precio, unidad: precio.unidad, costoMaestroCatalogo: 668.86, decisionPrecio: null }],
    }],
    detalles: pedido ? [det] : [],
  }).grupos[0].filas;
  return { ...f, costoMaestroHoy: 668.86, variacionNormalPct: 10 };
}

/** El aviso está una sola vez, en ese bloque, y es adonde va la hoja. */
function seDiceEn(h, titulo, texto) {
  const aviso = h.seMostro();
  assert.equal(aviso?.textContent, texto, "la hoja no va hasta el aviso");
  assert.ok(aviso.isConnected, "el aviso no quedó dibujado");
  const bloque = aviso.closest("section");
  if (titulo) assert.ok(bloque?.textContent.startsWith(titulo), `quedó afuera de «${titulo}»`);
  else assert.equal(bloque, null, "no es de ningún bloque: va al pie");
  assert.equal(h.texto().split(texto).length, 2, "se dice una sola vez");
}

for (const [donde, marco] of Object.entries(EN)) {
  const usar = async (fila, props, pasos) => {
    const guardados = [];
    await conLaHoja(fila, { ...marco, onGuardar: (d) => { guardados.push(d); }, ...props }, (h) => pasos(h, guardados));
    return guardados;
  };

  test(`${donde} · el motivo: va en su bloque, y se va al elegirlo y al contarlo`, async () => {
    const [f] = filasDelSalame([{ cantidad: 10, pesoKg: 41, neto: 24600 }]);
    const guardados = await usar(f, {}, async (h, hasta) => {
      await h.contar(8);
      await h.tocar(GUARDAR);
      assert.equal(hasta.length, 0);
      seDiceEn(h, "Motivo de la diferencia", FALTA_EL_MOTIVO);
      await h.tocar("Otro");
      assert.ok(!h.texto().includes(FALTA_EL_MOTIVO), "elegido, el aviso se va");

      await h.tocar(GUARDAR);
      seDiceEn(h, "Motivo de la diferencia", "Contá qué pasó.");
      await h.escribir("Qué pasó", "se rompió una");
      assert.ok(!h.texto().includes("Contá qué pasó."));
      await h.tocar(GUARDAR);
    });
    assert.equal(guardados[0].cantidadRecibida, 8);
  });

  test(`${donde} · el motivo: volver a la cantidad del papel también saca el aviso`, async () => {
    const [f] = filasDelSalame([{ cantidad: 10, pesoKg: 41, neto: 24600 }]);
    await usar(f, {}, async (h) => {
      await h.contar(8);
      await h.tocar(GUARDAR);
      await h.contar(10);
      await h.contar(8);
      assert.ok(!h.texto().includes(FALTA_EL_MOTIVO));
    });
  });

  test(`${donde} · pesar: el papel trae los kilos en la cantidad y se cuentan menos`, async () => {
    const [f] = filasDelSalame([{ cantidad: 41, neto: 6000 }]);
    assert.equal(f.cantidadEnKilos, true, "el papel trae los kilos en la cantidad");
    const guardados = await usar(f, {}, async (h, hasta) => {
      await h.contar(8);
      await h.tocar("Faltante");
      await h.tocar(GUARDAR);
      assert.equal(hasta.length, 0);
      seDiceEn(h, "Cuánto entró", HAY_QUE_PESAR);
      await h.escribir("Kilos", "32.5");
      assert.ok(!h.texto().includes(HAY_QUE_PESAR), "pesado, el aviso se va");
      await h.tocar(GUARDAR);
    });
    assert.equal(guardados[0].kgRecibidos, 32.5);
  });

  test(`${donde} · lo que no estaba en el pedido: pide cuántas entraron, y si no se pudo agregar va al pie`, async () => {
    const SIN_ALCANCE = "Pedido fuera de tu alcance";
    await usar(filaDelSachet({ pedido: false }), { onAgregarAlPedido: async () => ({ ok: false, error: SIN_ALCANCE }) }, async (h, hasta) => {
      await h.contar(0);
      await h.tocar(GUARDAR);
      seDiceEn(h, "Cuánto entró", CUANTAS_ENTRARON);
      await h.contar(5);
      assert.ok(!h.texto().includes(CUANTAS_ENTRARON));
      await h.tocar(GUARDAR);
      seDiceEn(h, null, SIN_ALCANCE);
      assert.equal(hasta.length, 0);
    });
  });

  test(`${donde} · el precio: sin elegir, y si no se pudo guardar lo elegido`, async () => {
    const NO_SE_PUDO = "El papel se volvió a leer";
    const f = { ...filaDelSachet(), cantidadPedida: 5 };
    await usar(f, { onAceptarPrecio: async () => ({ ok: false, error: NO_SE_PUDO }), onDejarMiPrecio: async () => ({ ok: true }) }, async (h, hasta) => {
      await h.tocar(GUARDAR);
      seDiceEn(h, "El precio subió", ELEGI_EL_PRECIO);
      await h.tocar(h.elQueDice("Aceptar el precio nuevo"));
      assert.ok(!h.texto().includes(ELEGI_EL_PRECIO), "elegido, el aviso se va");
      await h.tocar(GUARDAR);
      seDiceEn(h, "El precio subió", NO_SE_PUDO);
      await h.tocar(h.elQueDice("Dejar el que tenía"));
      assert.ok(!h.texto().includes(NO_SE_PUDO));
      assert.equal(hasta.length, 0);
      await h.tocar(GUARDAR);
      assert.equal(hasta.length, 1);
    });
  });

  test(`${donde} · no se pudo guardar: al pie, y tocar de nuevo lo vuelve a mostrar`, async () => {
    const SIN_RED = "No se pudo guardar Salame: sin conexión";
    const [f] = filasDelSalame([{ cantidad: 10, pesoKg: 41, neto: 24600 }]);
    await usar(f, { onGuardar: async () => ({ ok: false, error: SIN_RED }) }, async (h) => {
      await h.tocar(GUARDAR);
      seDiceEn(h, null, SIN_RED);
      const antes = h.cuantasVecesSeMostro();
      await h.tocar(GUARDAR);
      assert.equal(h.cuantasVecesSeMostro(), antes + 1);
      seDiceEn(h, null, SIN_RED);
    });
  });
}
