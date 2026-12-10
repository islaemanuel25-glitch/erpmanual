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
import { limiteEnStock, limiteEnLasDosEscalas, planDeLimites, planDelDeshacer, cambioParaLaBitacora } from "./limitesEnLote.js";
import { MODO_CASILLEROS } from "./control/controlStock.js";
import { UNIDAD_FISICA_STOCK } from "./escalaFisica.js";
import { textoDelTotal, totalDelRenglon } from "../mcp/conteoDelChat.js";
import { enDosEscalas } from "../mcp/herramientasStock.js";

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

test("4. cajas para un producto SIN pack: rechazado con su motivo y el plan lo cuenta (frena el lote)", () => {
  const suelto = { id: 30, baseId: 3, nombre: "Yerba", unidadMedida: "unidad", factorPack: 1, stockMin: null, stockMax: null };
  const plan = planDeLimites([{ item: suelto, minimo: { sueltas: 3 } }, { item: { ...suelto, id: 31 }, maximo: { bultos: 5 } }], { esDeposito: true });
  assert.equal(plan.rechazados, 1);
  assert.equal(plan.productos[1].motivo, "«Yerba» no tiene pack: mandalo en sueltas.");
  // En sueltas sí: 3, y no se asume que un bulto vale 1.
  assert.equal(plan.productos[0].escritura.minimo, 3);
  // En un local, el mismo caso dice que va en unidades.
  assert.match(limiteEnStock({ bultos: 2 }, suelto, false).motivo, /no tiene pack/);
});

test("5. el deshacer devuelve la marca de «límites configurados» exactamente a la de antes", () => {
  const plan = planDeLimites([{ item: pack, minimo: { bultos: 1 } }], { esDeposito: true });
  const sello = "2026-12-09T12:00:00.123Z";
  const cambio = cambioParaLaBitacora(plan.productos[0], { antes: null, despues: sello });
  const d = planDelDeshacer([cambio], new Map([[pack.id, { stockMin: 12, stockMax: null, configurado: sello }]]));
  assert.deepEqual(d.vuelven[0].a, { minimo: null, maximo: null, configurado: null });
  // Si alguien la volvió a sellar después (otro guardado del modal), no se toca.
  const otro = planDelDeshacer([cambio], new Map([[pack.id, { stockMin: 12, stockMax: null, configurado: "2026-12-10T08:00:00.000Z" }]]));
  assert.deepEqual([otro.vuelven.length, otro.noSeTocan.length], [0, 1]);
  // Ya deshecho (límites y marca como antes): nada que deshacer.
  const ya = planDelDeshacer([cambio], new Map([[pack.id, { stockMin: null, stockMax: null, configurado: null }]]));
  assert.deepEqual([ya.vuelven.length, ya.noSeTocan.length], [0, 0]);
});

test("6. un solo formato de cantidad: las unidades con su signo y el desglose sin signo", () => {
  // "−2 bultos + 3 sueltas (−27 un)" se podía leer como −2 × 12 + 3 = −21
  // (2026-12-10). Ahora el número que manda va primero.
  const desglose = { modo: MODO_CASILLEROS.DESGLOSE, factorPack: 12, unidadFisica: UNIDAD_FISICA_STOCK.UNIDAD };
  const simple = { modo: MODO_CASILLEROS.SIMPLE, unidadFisica: UNIDAD_FISICA_STOCK.UNIDAD };
  assert.equal(textoDelTotal(-27, desglose), "−27 un (2 bultos y 3 sueltas)");
  assert.equal(textoDelTotal(30, desglose), "30 un (2 bultos y 6 sueltas)");
  assert.equal(textoDelTotal(-24, desglose), "−24 un (2 bultos)", "un múltiplo exacto, sin sueltas");
  assert.equal(textoDelTotal(-3, desglose), "−3 un (3 sueltas)");
  assert.equal(textoDelTotal(13, desglose), "13 un (1 bulto y 1 suelta)");
  assert.equal(textoDelTotal(0, desglose), "0 un", "cero, sin paréntesis");
  assert.equal(textoDelTotal(-4, simple), "−4 un", "en un local o sin pack, solo unidades");
  assert.equal(textoDelTotal(27, simple), "27 un");
  // Los números aparte: unidades con su signo, bultos y sueltas en positivo.
  assert.deepEqual(enDosEscalas(-27, pack, true), { unidades: -27, bultos: 2, sueltas: 3, texto: "−27 un (2 bultos y 3 sueltas)" });
  assert.deepEqual(enDosEscalas(-4, pack, false), { unidades: -4, texto: "−4 un" });
  // Y los límites, por la misma pieza.
  assert.equal(limiteEnLasDosEscalas(27, pack, true).texto, "27 un (2 bultos y 3 sueltas)");
  assert.equal(limiteEnLasDosEscalas(-24, pack, true).texto, "−24 un (2 bultos)");
});

test("7. contar_stock: cajas para un producto sin pack vuelven rechazadas (sinPack), no pendientes", () => {
  const suelto = { id: 30, baseId: 3, nombre: "Yerba", unidadMedida: "unidad", factorPack: 1 };
  const t = totalDelRenglon({ bultos: 2 }, suelto, true);
  assert.equal(t.ok, false);
  assert.equal(t.sinPack, true);
  assert.match(t.motivo, /no tiene pack/);
});

test("3. el deshacer no toca lo que alguien cambió después", () => {
  const plan = planDeLimites([{ item: pack, minimo: { bultos: 1 } }], { esDeposito: true });
  const cambio = cambioParaLaBitacora(plan.productos[0]);
  const d = planDelDeshacer([cambio], new Map([[pack.id, { stockMin: 24, stockMax: null }]]));
  assert.deepEqual([d.vuelven.length, d.noSeTocan.length], [0, 1]);
});
