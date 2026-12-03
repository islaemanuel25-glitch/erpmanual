// UN RECIBO DIGITAL Y DERECHO SE LEE COMO ANTES: COLOMBRES #40003010.
//
//   node --import ./scripts/alias-loader.mjs --test lib/compras-proveedor/comprobante/lector/colombres40003010.test.mjs
//
// ── EL CASO, DE PRODUCCIÓN (Emanuel, 2026-12-03) ─────────────────────────
//
// DISTRIBUIDORA COLOMBRES, "Recibo de Venta #40003010" del 3/12/26, comprobante
// 136: papel digital, derecho y nítido. La pantalla dijo "El lector dice ver 5
// productos y transcribió 0", aun con el reintento. Antes de ese día los papeles
// así se leían bien.
//
// La causa, medida con su foto en un contenedor descartable, cinco lecturas por
// versión: los tres agregados al prompt del mismo día —qué es el interno por
// unidad y la alícuota de cada renglón, el presupuesto sin IVA, y el control de
// la suma de internos contra el pie—. Con ellos cerró 1 de 5 y volvían los
// renglones sin un número; sin ellos, 4 de 5, igual que el código de antes de
// ese día (b2a564a6). Los campos nuevos del esquema, solos, no lo provocan.
//
// ── QUÉ AFIRMA ────────────────────────────────────────────────────────────
//
// 1. Que el papel, leído con sus números, cierra a cero centavos: cinco
//    renglones sin IVA ni internos, el total es la suma (lo dio Emanuel contra
//    el papel; la llamada 369 de `LlamadaLector` confirma descripciones,
//    códigos, total y que el modelo contó 5).
// 2. Que el prompt no lleva esos agregados: es lo que da rojo con el código
//    que falla. Un candado no puede llamar al modelo; lo que puede es
//    impedir que vuelva lo que lo rompía.

import { test } from "node:test";
import assert from "node:assert/strict";

import { normalizarLectura } from "./contrato.js";
import { pasarPorLaPuerta, ESTADO } from "./puerta.js";
import { verificarLecturaInterpretada, instruccionesInterpretadas } from "./lecturaInterpretada.js";

const renglon = (codigoProveedor, descripcion, cantidad, precioImpreso, importeImpreso) => ({
  codigoProveedor,
  descripcion: `${codigoProveedor} - ${descripcion}`,
  cantidad,
  enQueViene: "unidad",
  precioImpreso,
  importeImpreso,
  costoFinal: importeImpreso,
  tipo: "MERCADERIA",
});

const PAPEL = {
  identidad: { fecha: "2026-12-03", numero: "40003010" },
  lineas: [
    renglon("2727828282", "SKY SABORIZADOS x UNIDAD", 84, 8600, 722400),
    renglon("636272781", "PETACA CAFÉ AL COGÑAC X 1", 120, 1350, 162000),
    renglon("26627271818", "PETACA WHISKY X UNIDAD", 180, 1350, 243000),
    renglon("72727171881", "PETACAS VODKA X 1", 120, 1350, 162000),
    renglon("4568733333333", "SANTA JULIA CHENIN X UNIDAD", 30, 6300, 189000),
  ],
  pie: { total: 1478400 },
  lineasEnElPapel: 5,
  hayTotalImpreso: true,
  discriminaImpuestos: false,
  explicacion: "Recibo de venta sin impuestos: Producto, Cantidad, Unitario, Descuento y Total; el total es la suma.",
};

test("EL RECIBO, LEÍDO CON SUS NÚMEROS: cinco renglones y cierra a cero centavos", () => {
  const l = normalizarLectura(PAPEL, { interpretada: true });
  assert.equal(l.lineas.length, 5);
  const v = verificarLecturaInterpretada(l);
  assert.equal(v.cierra, true);
  assert.equal(v.diferenciaCentavos, 0);
  assert.equal(v.sumaCentavos, 147840000);
  assert.equal(pasarPorLaPuerta({ lectura: l, receta: { interpretada: true, explicacion: null, tipoComprobante: "SIN_FACTURA" } }).estado, ESTADO.CARGADO);
  // Ninguna regla le suma nada: no trae impuestos.
  assert.deepEqual(l.lineas.map((x) => x.costoFinal), [722400, 162000, 243000, 162000, 189000]);
  assert.equal(l.formaQueCerro, undefined);
});

test("EL PROMPT NO LLEVA LOS AGREGADOS QUE LO HACÍAN VOLVER SIN NÚMEROS", () => {
  const texto = instruccionesInterpretadas({});
  const otraVez = [
    [/internoUnitario\s+el impuesto interno POR UNIDAD/, "la instrucción del interno por unidad"],
    [/alicuotaIva\s+la alícuota de IVA impresa/, "la instrucción de la alícuota"],
    [/Un PRESUPUESTO —dice «PRESUPUESTO»/, "la regla del presupuesto sin IVA"],
    [/suma de cantidad × internoUnitario de todas las filas/, "el control de internos contra el pie"],
  ];
  for (const [patron, que] of otraVez) assert.doesNotMatch(texto, patron, `volvió ${que}`);
  // Lo de antes sigue: la cuenta de cada fila y la del papel.
  assert.match(texto, /cantidad × precio × \(1 − bonificación\) dé el importe impreso/);
  assert.match(texto, /LA CUENTA: la suma de los costoFinal/);
});
