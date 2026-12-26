// EL SUGERIDO DEL PEDIDO A PROVEEDOR, EN LA UNIDAD EN QUE SE COMPRA (2026-12-26).
//
//   node --import ./scripts/alias-loader.mjs --test lib/compras-proveedor/sugeridoDeCompra.test.mjs
//
// Cada caso pasa por los dos lugares que sugieren: el catálogo del pedido
// (`stockYSugeridoDelCatalogo`, lo que la ruta devuelve a la pantalla) y
// `propuestaDeCompra`, la del chat, con el item tal como lo arma la ruta. El
// recorrido entero, con la ruta y la herramienta contra Postgres, está en
// `scripts/pruebas-db/mcpComprasYRecepcion.mjs` (sección D).
//
// `comoAntes` es la cuenta vieja de la ruta, copiada: sirve para afirmar que los
// demás productos no se movieron y como contraprueba de los dos casos rotos.

import { test } from "node:test";
import assert from "node:assert/strict";

const { stockYSugeridoDelCatalogo } = await import("@/lib/compras-proveedor/sugeridoDeCompra");
const { pendienteEnUnidadesDeStock, propuestaDeCompra } = await import("@/lib/mcp/herramientasCompras.js");

const FICHA = {
  factor_pack: null, unidad_medida: "unidad", modoCompraProveedor: "BULTO", sueltos_por_unidad: null,
  pesoReferenciaKg: null, pesoPromedioKg: null, pesoEsFijo: false, modoVentaDeposito: "PESO",
};
const CIGARRILLO = { ...FICHA, unidad_medida: "pack", factor_pack: 10, sueltos_por_unidad: 20 };
const SIN_SUELTOS = { ...CIGARRILLO, sueltos_por_unidad: null };
const FIJO = { ...FICHA, unidad_medida: "kg", modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 4.5, pesoEsFijo: true, modoVentaDeposito: "PIEZA" };
const VARIABLE = { ...FIJO, pesoEsFijo: false, modoVentaDeposito: "PESO", pesoPromedioKg: 4.2 };
const PACK_12 = { ...FICHA, unidad_medida: "pack", factor_pack: 12 };

const stock = (cantidad, stockMin, stockMax) => ({ cantidad, stockMin, stockMax });

/** El item como lo devuelve la ruta: la ficha más la cuenta. */
const item = (base, st, esDeposito) => ({
  modoCompra: base.modoCompraProveedor, factor_pack: base.factor_pack || 1, unidad_medida: base.unidad_medida,
  ...stockYSugeridoDelCatalogo({ base, stock: st, esDeposito }),
  esDeposito, modoVentaDeposito: base.modoVentaDeposito, sueltos_por_unidad: base.sueltos_por_unidad,
  pesoEsFijo: base.pesoEsFijo, pesoReferenciaKg: base.pesoReferenciaKg, pesoPromedioKg: base.pesoPromedioKg,
});
const enElChat = (i) => propuestaDeCompra(i, i.stockMaxUnidades - i.stockUnidades);

/** `peso`: el que elegía la ruta, de referencia en el fijo y promedio en el variable. */
function comoAntes(base, st, peso) {
  const { cantidad, stockMin: min, stockMax: max } = st;
  if (base.modoCompraProveedor === "UNIDAD") {
    const falta = Math.max(0, max - cantidad);
    return { stockActual: cantidad, stockMin: min, stockMax: max, faltante: falta, sugerido: falta > 0 ? Math.ceil(falta / peso) : 0, bajoMin: cantidad < min };
  }
  const f = base.factor_pack || 1;
  const c = (u) => (f > 1 ? Math.floor(u / f) : u);
  const falta = Math.max(0, c(max) - c(cantidad));
  return { stockActual: c(cantidad), stockMin: c(min), stockMax: c(max), faltante: falta, sugerido: falta, bajoMin: c(cantidad) < c(min) };
}
const loMismo = (i) => ({ stockActual: i.stockActual, stockMin: i.stockMin, stockMax: i.stockMax, faltante: i.faltante, sugerido: i.sugerido, bajoMin: i.bajoMin });

test("CIGARRILLO CON SUELTOS: faltan 10 cartones, sugiere 10 y el stock se ve en cartones", () => {
  const st = stock(400, 1000, 2400); // 2, 5 y 12 cartones de 200
  const i = item(CIGARRILLO, st, true);
  assert.deepEqual(loMismo(i), { stockActual: 2, stockMin: 5, stockMax: 12, faltante: 10, sugerido: 10, bajoMin: true });
  assert.deepEqual(pick(enElChat(i)), { cantidad: 10, unidad: "bulto", unidades: 2000 });
  assert.equal(comoAntes(CIGARRILLO, st).sugerido, 200, "la cuenta vieja daba 200");
});

test("CIGARRILLO CON SUELTOS y cartones abiertos: la pantalla y el chat siguen iguales", () => {
  for (let cantidad = -45; cantidad <= 2500; cantidad += 7) {
    for (const max of [2000, 2100, 2399]) {
      const i = item(CIGARRILLO, stock(cantidad, 300, max), true);
      assert.equal(i.sugerido, enElChat(i).cantidad, `stock ${cantidad}, máximo ${max}`);
      assert.equal(i.bajoMin, cantidad < 300);
    }
  }
});

test("EL ATADO QUE SE COMPRA SUELTO (sin pack) se sugiere en atados, no en cigarrillos", () => {
  const i = item({ ...CIGARRILLO, factor_pack: null }, stock(0, 20, 200), false);
  assert.deepEqual([i.sugerido, enElChat(i).cantidad, enElChat(i).unidad], [10, 10, "unidad"]);
});

test("EL MISMO CIGARRILLO SIN SUELTOS EN LA FICHA: lo mismo que antes", () => {
  const st = stock(20, 50, 120);
  const i = item(SIN_SUELTOS, st, true);
  assert.equal(i.sugerido, 10);
  assert.deepEqual(loMismo(i), comoAntes(SIN_SUELTOS, st));
  assert.equal(enElChat(i).cantidad, 10);
});

test("FIAMBRE FIJO EN EL DEPÓSITO: faltan 18 piezas de 4,5 kg, sugiere 18", () => {
  const st = stock(2, 5, 20);
  const i = item(FIJO, st, true);
  assert.equal(i.sugerido, 18);
  assert.deepEqual(pick(enElChat(i)), { cantidad: 18, unidad: "unidad", unidades: 18 });
  assert.equal(comoAntes(FIJO, st, 4.5).sugerido, 4,"la cuenta vieja daba 4");
});

test("ESE FIAMBRE EN UN LOCAL, POR KILO: lo mismo que antes", () => {
  const st = stock(2, 5, 20);
  const i = item(FIJO, st, false);
  assert.equal(i.sugerido, 4);
  assert.deepEqual(loMismo(i), comoAntes(FIJO, st, 4.5));
  assert.deepEqual(pick(enElChat(i)), { cantidad: 4, unidad: "unidad", unidades: 18 });
});

test("PACK DE 12, UNIDAD, KILO Y PESO VARIABLE: ningún número se mueve en la pantalla", () => {
  const KILO = { ...FICHA, unidad_medida: "kg" };
  for (const base of [SIN_SUELTOS, PACK_12, FICHA, KILO, { ...KILO, factor_pack: 5 }, VARIABLE, { ...VARIABLE, pesoPromedioKg: 1.1 }]) {
    for (const esDeposito of [true, false]) {
      for (const cantidad of [-13, 0, 2.5, 7, 11.7, 12, 24, 35, 60]) {
        for (const max of [12, 15, 24, 30, 60.5]) {
          const st = stock(cantidad, 11, max);
          assert.deepEqual(loMismo(item(base, st, esDeposito)), comoAntes(base, st, base.pesoPromedioKg), JSON.stringify({ base, st }));
        }
      }
    }
  }
});

test("PACK DE 12 Y UNIDAD: la pantalla y el chat dan lo mismo", () => {
  const pack = item(PACK_12, stock(24, 36, 120), true);
  assert.deepEqual([pack.sugerido, enElChat(pack).cantidad, enElChat(pack).unidad], [8, 8, "bulto"]);
  const suelto = item(FICHA, stock(3, 5, 10), true);
  assert.deepEqual([suelto.sugerido, enElChat(suelto).cantidad, enElChat(suelto).unidad], [7, 7, "unidad"]);
});

test("SIN LÍMITES CARGADOS no se sugiere nada", () => {
  for (const base of [CIGARRILLO, FIJO, PACK_12]) {
    const i = item(base, null, true);
    assert.deepEqual([i.sugerido, i.faltante, i.sinParametros, i.bajoMin, i.stockMax], [0, 0, true, false, null]);
  }
});

test("LO YA PEDIDO SE DESCUENTA EN LA UNIDAD DEL STOCK", () => {
  const cig = item(CIGARRILLO, stock(0, 1, 2), true);
  assert.equal(pendienteEnUnidadesDeStock({ cantidad: 3, unidad: "BULTO" }, cig), 600);
  assert.equal(pendienteEnUnidadesDeStock({ cantidad: 3, unidad: "UNIDAD" }, cig), 60);
  const pieza = { cantidad: 3, unidad: "UNIDAD" };
  assert.equal(pendienteEnUnidadesDeStock(pieza, item(FIJO, stock(0, 1, 2), true)), 3);
  assert.equal(pendienteEnUnidadesDeStock(pieza, item(FIJO, stock(0, 1, 2), false)), 13.5);
  assert.equal(pendienteEnUnidadesDeStock({ cantidad: 3, unidad: "BULTO" }, item(PACK_12, stock(0, 1, 2), true)), 36);
});

function pick({ cantidad, unidad, unidades }) {
  return { cantidad, unidad, unidades };
}
