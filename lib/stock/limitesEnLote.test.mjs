// CANDADOS DE LOS LÍMITES EN LOTE DEL MCP (`configurar_limites_stock`).
//
// Tres reglas que no se ven en la base sin armar un caso a propósito:
//
//  1. El máximo no puede quedar menor que el mínimo, TAMBIÉN contando el que el
//     producto ya tenía. Si un producto del lote no pasa, el lote entero se
//     rechaza (eso lo hace la ruta con `rechazados`; acá se afirma que el plan
//     lo cuenta).
//  2. Lo que se guarda va redondeado a dos decimales: los de
//     `StockLocal.stockMin/stockMax` (Decimal 12,2). Con tres, la Bitácora
//     diría 1,234 y la base 1,23, y el deshacer creería que alguien lo cambió
//     después y no lo devolvería.
//  3. El deshacer devuelve solo lo que sigue como lo dejó la operación.
//
// Los ítems tienen la forma de `itemsDelStock` (limitesEnLoteServer.js), que es
// la que el plan recibe de verdad: `id` es el productoLocalId.

import test from "node:test";
import assert from "node:assert/strict";
import { limiteEnStock, planDeLimites, planDelDeshacer, cambioParaLaBitacora } from "./limitesEnLote.js";

const kg = { id: 10, baseId: 1, nombre: "Queso", unidadMedida: "kg", factorPack: 1, stockMin: null, stockMax: null };
const pack = { id: 20, baseId: 2, nombre: "Galletitas", unidadMedida: "pack", factorPack: 12, stockMin: null, stockMax: null };

test("1. máximo menor que el mínimo: el producto queda rechazado y el plan lo cuenta", () => {
  const plan = planDeLimites([{ item: pack, minimo: { bultos: 5 }, maximo: { bultos: 2 } }], { esDeposito: true });
  assert.equal(plan.rechazados, 1);
  assert.match(plan.productos[0].motivo, /máximo/);
});

test("1b. también contando el mínimo que ya tenía", () => {
  const plan = planDeLimites([{ item: { ...pack, stockMin: 60 }, maximo: { bultos: 2 } }], { esDeposito: true });
  assert.equal(plan.rechazados, 1);
  assert.match(plan.productos[0].motivo, /ya tenía/);
});

test("1c. iguales sí: mínimo 0 y máximo 0 es un valor", () => {
  const plan = planDeLimites([{ item: pack, minimo: { bultos: 0 }, maximo: { bultos: 0 } }], { esDeposito: true });
  assert.equal(plan.rechazados, 0);
  assert.deepEqual([plan.productos[0].escritura.minimo, plan.productos[0].escritura.maximo], [0, 0]);
});

test("2. un límite en kg se guarda con dos decimales", () => {
  assert.deepEqual(limiteEnStock({ cantidad: 1.234 }, kg, false), { ok: true, valor: 1.23 });
  assert.deepEqual(limiteEnStock({ cantidad: 2.005 }, kg, false).valor, Math.round(2.005 * 100) / 100);
});

test("2b. lo que queda en la Bitácora es lo que guarda la base, y el deshacer lo devuelve", () => {
  const plan = planDeLimites([{ item: kg, minimo: { cantidad: 1.234 } }], { esDeposito: false });
  const cambio = cambioParaLaBitacora(plan.productos[0]);
  assert.equal(cambio.minimo.despues, 1.23);
  // Hoy la fila tiene lo que guardó Postgres: 1,23.
  const d = planDelDeshacer([cambio], new Map([[kg.id, { stockMin: 1.23, stockMax: null }]]));
  assert.deepEqual([d.vuelven.length, d.noSeTocan.length], [1, 0]);
});

test("3. el deshacer no toca lo que alguien cambió después", () => {
  const plan = planDeLimites([{ item: pack, minimo: { bultos: 1 } }], { esDeposito: true });
  const cambio = cambioParaLaBitacora(plan.productos[0]);
  const d = planDelDeshacer([cambio], new Map([[pack.id, { stockMin: 24, stockMax: null }]]));
  assert.deepEqual([d.vuelven.length, d.noSeTocan.length], [0, 1]);
});
