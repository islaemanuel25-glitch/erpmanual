// CANDADOS DE LAS REGLAS PURAS DE LA TANDA 2 DE ANOMALÍAS (2026-12-17).
//
// Los detectores se prueban contra Postgres en
// `scripts/pruebas-db/mcpAnomaliasFinanzas.mjs`. Acá, lo que no toca la base:
// qué locales no confirman recepciones, qué familia ve cada permiso, cuándo un
// papel "no cierra", y que todo documento del libro de stock tenga su tabla o
// diga explícitamente que no la tiene.

import test from "node:test";
import assert from "node:assert/strict";

import { noConfirmaRecepcion } from "../transferencias/criterioDeCuenta.js";
import { FAMILIA, familiasConPermiso, PERMISO_DE_FAMILIA } from "./anomalia.js";
import { cierreDelPapel } from "../compras-proveedor/comprobante/cierreDelPapel.js";
import { ORIGEN_STOCK, ORIGENES_CON_REFERENCIA } from "../stock/libro/origenesDeStock.js";
import { UMBRALES, umbralesDeLaLlamada } from "./umbrales.js";

test("Mini el 7 y Minimarket ayala no confirman recepciones, escritos como se escriban", () => {
  for (const n of ["Mini el 7", "MINI EL 7", "mini  el 7", "Minimarket Ayala", "minimarket ayala (sucursal)"]) assert.equal(noConfirmaRecepcion(n), true, n);
});

test("los demás sí, aunque empiecen parecido", () => {
  for (const n of ["Mini el 70", "Minimarket ayalas", "Casiano casas", "", null, undefined]) assert.equal(noConfirmaRecepcion(n), false, String(n));
});

test("cada familia tiene su permiso, y '*' las ve todas", () => {
  assert.deepEqual(Object.keys(PERMISO_DE_FAMILIA).sort(), Object.values(FAMILIA).sort());
  assert.deepEqual(familiasConPermiso(["*"]), Object.values(FAMILIA));
  assert.deepEqual(familiasConPermiso(["stock.ver"]), [FAMILIA.STOCK, FAMILIA.COSTOS]);
  assert.deepEqual(familiasConPermiso(["finanzas.ver"]), [FAMILIA.FINANZAS]);
  assert.deepEqual(familiasConPermiso(null), []);
});

test("no cierra solo lo que la verificación dice que no cierra: SIN_TOTAL y sin leer no son error", () => {
  assert.equal(cierreDelPapel("DIFIERE").cierra, false);
  assert.equal(cierreDelPapel("MAL_LEIDO").cierra, false);
  assert.equal(cierreDelPapel("CIERRA").cierra, true);
  for (const e of ["SIN_TOTAL", "PENDIENTE_LECTURA", "CARGADO", undefined]) assert.equal(cierreDelPapel(e).cierra, null, String(e));
});

test("todo origen del libro de stock que referencia algo dice a qué tabla, o null si no es un documento", () => {
  for (const o of Object.keys(ORIGENES_CON_REFERENCIA)) assert.ok(Object.values(ORIGEN_STOCK).includes(o), o);
  // Los que mueven por un documento con id tienen su tabla.
  for (const o of [ORIGEN_STOCK.VENTA, ORIGEN_STOCK.COMPRA_PROVEEDOR, ORIGEN_STOCK.TRANSFERENCIA_ENVIO, ORIGEN_STOCK.TRANSFERENCIA_RECEPCION, ORIGEN_STOCK.AJUSTE_MANUAL, ORIGEN_STOCK.AJUSTE_POR_CONTROL]) {
    assert.equal(typeof ORIGENES_CON_REFERENCIA[o], "string", o);
  }
});

test("los umbrales nuevos se validan como los viejos", () => {
  assert.equal(UMBRALES.transferenciaPendienteDias > 0, true);
  assert.equal(umbralesDeLaLlamada({ transferenciaPendienteDias: 5 }).umbrales.transferenciaPendienteDias, 5);
  assert.match(umbralesDeLaLlamada({ transferenciaPendienteDias: 2.5 }).error, /va entero/);
  assert.match(umbralesDeLaLlamada({ gastoDuplicadoDias: 1.5 }).error, /va entero/);
  assert.match(umbralesDeLaLlamada({ cajaDiferenciaMinima: -1 }).error, /mayor que cero/);
});
