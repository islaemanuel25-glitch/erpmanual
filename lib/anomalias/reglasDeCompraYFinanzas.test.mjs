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
import { paresDeGastosDuplicados } from "./detectoresFinanzas.js";

// Un gasto con la forma que trae el detector de la base: `fecha` es @db.Date
// (medianoche UTC) y `createdAt` el instante de la carga.
let idGasto = 430;
const gasto = (dia, hora, { concepto = "Sueldo · Adriana", total = 35000, categoriaId = 5, empleadoId = 7, beneficiario = null, comprobanteNumero = null } = {}) => ({
  id: (idGasto += 1),
  localId: 3,
  categoriaId,
  concepto,
  total,
  beneficiario,
  comprobanteNumero,
  empleadoId,
  anuladoEn: null,
  fecha: new Date(`${dia}T00:00:00Z`),
  createdAt: new Date(`${dia}T${hora}:00-03:00`),
});
const claves = (pares) => pares.map(({ a, b, serie }) => [a.id, b.id, Boolean(serie)]);

test("un sueldo que se paga uno por día no es gasto duplicado (Damaris, Adriana, \"Otros\" en producción)", () => {
  const dias = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"];
  const adriana = dias.map((d) => gasto(d, "09:00"));
  const damaris = dias.slice(0, 6).map((d) => gasto(d, "09:05", { concepto: "Sueldo · Damaris", empleadoId: 8 }));
  const otros = dias.slice(0, 4).map((d) => gasto(d, "12:00", { concepto: "Otros", total: 20000, categoriaId: 9, empleadoId: null }));
  assert.deepEqual(paresDeGastosDuplicados([...adriana, ...damaris, ...otros], UMBRALES), []);
});

test("dos sueldos de Adriana el mismo día, dentro de su serie, sí: con la serie", () => {
  const serie = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"].map((d) => gasto(d, "09:00"));
  const otraVez = gasto("2026-12-03", "18:00");
  assert.deepEqual(claves(paresDeGastosDuplicados([...serie, otraVez], UMBRALES)), [[serie[2].id, otraVez.id, true]]);
});

test("dos \"Otros\" iguales con 20 minutos sí, sin serie; y a menos de 12 horas aunque cambie el día", () => {
  const a = gasto("2026-12-05", "11:00", { concepto: "Otros", total: 20000, categoriaId: 9, empleadoId: null });
  const b = gasto("2026-12-05", "11:20", { concepto: "Otros", total: 20000, categoriaId: 9, empleadoId: null });
  const noche = gasto("2026-12-06", "20:00", { concepto: "Fletes", total: 9000, categoriaId: 9, empleadoId: null });
  const madrugada = gasto("2026-12-07", "02:00", { concepto: "Fletes", total: 9000, categoriaId: 9, empleadoId: null });
  assert.deepEqual(claves(paresDeGastosDuplicados([a, b, noche, madrugada], UMBRALES)), [[a.id, b.id, false], [noche.id, madrugada.id, false]]);
});

test("un intervalo que no es regular no es serie: el par del mismo día sale sin serie", () => {
  const sueltos = ["2026-12-01", "2026-12-02", "2026-12-07"].map((d) => gasto(d, "09:00"));
  const otraVez = gasto("2026-12-07", "18:00");
  assert.deepEqual(claves(paresDeGastosDuplicados([...sueltos, otraVez], UMBRALES)), [[sueltos[2].id, otraVez.id, false]]);
});

test("el mismo comprobante sigue siendo duplicado aunque sea en días distintos", () => {
  const a = gasto("2026-12-01", "10:00", { concepto: "Luz", total: 30000, categoriaId: 2, empleadoId: null, comprobanteNumero: "0001-123" });
  const b = gasto("2026-12-02", "10:00", { concepto: "Luz del mes", total: 30000, categoriaId: 2, empleadoId: null, comprobanteNumero: "0001-123" });
  assert.deepEqual(claves(paresDeGastosDuplicados([a, b], UMBRALES)), [[a.id, b.id, false]]);
});

test("los umbrales de la serie van enteros", () => {
  assert.match(umbralesDeLaLlamada({ gastoSerieMinima: 2.5 }).error, /va entero/);
  assert.match(umbralesDeLaLlamada({ gastoSerieDiasAlrededor: 1.5 }).error, /va entero/);
});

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
