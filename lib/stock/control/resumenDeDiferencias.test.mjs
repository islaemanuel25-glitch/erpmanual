// EL ÚNICO CRITERIO DE SOBRANTES Y FALTANTES DE UN CONTROL (2026-12-10).
//
//   node --import ./scripts/alias-loader.mjs --test lib/stock/control/resumenDeDiferencias.test.mjs
//
// El mismo control daba 0 sobrantes y 0 faltantes en consultar_control_stock
// (que salteaba los puestos en cero) y 1265 y 389 en consultar_historial_controles
// (que los contaba). La regla está en `resumenDeDiferencias`, que usan las dos
// herramientas y el informe de la pantalla; el camino de punta a punta lo
// ejerce scripts/pruebas-db/mcpStockCriterioYPaginas.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { diferenciaDe, resumenDeDiferencias, desgloseSinPlata } from "./controlStock.js";

// La forma de las filas de `calcularDiferencias` / `DiferenciaControlStock`.
const fila = (productoLocalId, sistema, contado, costo, puestoEnCero = false) => {
  const diferencia = diferenciaDe({ sistema, contado });
  return { productoLocalId, nombre: `P${productoLocalId}`, unidadFisica: "UNIDAD", sistema, contado, diferencia, costoUnitario: costo, importe: costo == null ? null : diferencia * costo, puestoEnCero };
};

const filas = [
  fila(1, 10, 12, 100), // contado a mano: sobran 2 → +200
  fila(2, 10, 7, 100), // contado a mano: faltan 3 → −300
  fila(3, 30, 0, 50, true), // puesto en cero con 30: faltante → −1500
  fila(4, -27, 0, 10, true), // puesto en cero con −27: SOBRANTE → +270
  fila(5, 5, 0, 20, true), // puesto en cero con 5, después revertido → −100
  fila(6, 8, 0, null, true), // puesto en cero sin costo
];

test("la diferencia es contado − sistema: un puesto en cero positivo es faltante y uno negativo sobrante", () => {
  assert.equal(diferenciaDe({ sistema: 30, contado: 0 }), -30);
  assert.equal(diferenciaDe({ sistema: -27, contado: 0 }), 27);
});

test("el desglose: contados a mano, puestos en cero, revertidos y el total sin los revertidos", () => {
  const r = resumenDeDiferencias(filas, { revertidos: new Set([5]) });
  assert.deepEqual(r.contadosAMano, { productos: 2, sobrantes: 1, faltantes: 1, sobrante: 200, faltante: 300, neto: -100, sinCosto: 0 });
  assert.deepEqual(r.puestosEnCero, { productos: 4, sobrantes: 1, faltantes: 3, sobrante: 270, faltante: 1600, neto: -1330, sinCosto: 1 });
  assert.deepEqual(r.revertidos, { productos: 1, sobrantes: 0, faltantes: 1, sobrante: 0, faltante: 100, neto: -100, sinCosto: 0 });
  // Total = a mano + puestos en cero − revertidos, en cantidades y en plata.
  assert.deepEqual(r.total, { productos: 5, sobrantes: 2, faltantes: 3, sobrante: 470, faltante: 1800, neto: -1330, sinCosto: 1 });
  assert.deepEqual(r.totales, { faltante: 1800, sobrante: 470, productos: 5, sinCosto: 1 });
});

test("sin revertidos, el total cuenta todos los puestos en cero", () => {
  const r = resumenDeDiferencias(filas);
  assert.deepEqual([r.total.sobrantes, r.total.faltantes, r.total.neto, r.revertidos.productos], [2, 4, -1430, 0]);
});

test("las filas sin diferencia no cuentan", () => {
  const r = resumenDeDiferencias([fila(9, 4, 4, 100), fila(10, 0, 0, 100, true)]);
  assert.equal(r.total.productos, 0);
});

test("sin permiso de ver costos el desglose va sin plata, con las cantidades", () => {
  const s = desgloseSinPlata(resumenDeDiferencias(filas, { revertidos: new Set([5]) }));
  assert.deepEqual([s.total.sobrantes, s.total.faltantes, s.total.sobrante, s.total.faltante, s.total.neto], [2, 3, null, null, null]);
  assert.deepEqual([s.totales.productos, s.totales.faltante], [5, null]);
});
