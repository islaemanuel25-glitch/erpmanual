// EL COSTO DEL PACK SALE DEL RENGLÓN ENTERO, REDONDEADO UNA SOLA VEZ.
//
//   node --import ./scripts/alias-loader.mjs --test lib/compras-proveedor/comprobante/dyssa893CostoDelPack.test.mjs
//
// ── EL CASO (Emanuel, 2026-12-03, pedido 893) ─────────────────────────────
//
// Releído el presupuesto X de DYSSA, cerró a un centavo, pero la tarjeta
// mostraba el Amargo a 48.006,36 en vez de 48.006,39: el costo de UNA unidad
// del papel se redondeaba al centavo —144.019,17 ÷ 36 = 4.000,53— y recién
// después se multiplicaba por las 12 del pack. Regla de Emanuel: manda el
// importe impreso; costo del pack = (importe + cantidad × interno por unidad)
// ÷ cantidad de packs, redondeado a centavos una sola vez, al final. La misma
// cuenta en la tarjeta y en lo que se escribe en el catálogo, y en un solo
// lugar (`lecturasPosibles` → `precioAEscribir`).
//
// `dyssa893.fixture.json`: el comprobante 131 ya releído, sus nueve renglones,
// las líneas del pedido y las fichas, como están en la base de producción.
// Pasan por `conciliar`, que es lo que ven la pantalla, aceptar el precio y el
// cierre al recibir: `costoFactura` de la fila es `precioAEscribir`, el número
// que se escribe en el catálogo.

import { test } from "node:test";
import assert from "node:assert/strict";

import D from "./dyssa893.fixture.json" with { type: "json" };
import { aplanarDetalles } from "./analisisDeComprobante.js";
import { conciliar } from "./conciliacionDelPedido.js";

const PROVEEDOR = { id: 17, nombre: "Dyssa", umbralRevisarPct: null, umbralSospechaBajaPct: null };

function filas() {
  const fichas = new Map(D.fichas.map((b) => [b.id, b]));
  const contexto = {
    datos: { codigosProveedor: [], productos: [] },
    catalogo: [],
    catalogoNormalizado: [],
    nombrePorBase: new Map(D.fichas.map((b) => [b.id, b.nombre])),
    datosPorBase: fichas,
    decisionPorBase: new Map(),
  };
  const detallesPlanos = aplanarDetalles(
    D.detalles.map((d) => ({ ...d, producto: { id: d.productoLocalId, baseId: d.baseId, base: fichas.get(d.baseId) } }))
  );
  const porProductoLocal = new Map(D.detalles.map((d) => [d.productoLocalId, { id: d.productoLocalId, baseId: d.baseId }]));
  const papeles = D.comprobantes.map((c) => ({ ...c, proveedor: PROVEEDOR, lineas: D.lineas.filter((l) => l.comprobanteId === c.id) }));
  const r = conciliar({ pedido: D.pedido, detallesPlanos, comprobantes: papeles, contexto, porProductoLocal, variacionNormalPct: 10 });
  return r.grupos.flatMap((g) => g.filas);
}

const delCodigo = (todas, codigo) => {
  const del = todas.filter((f) => f.codigoProveedor === codigo);
  assert.equal(del.length, 1, `${codigo} quedó en ${del.length} filas`);
  return del[0];
};

// Lo que pidió Emanuel, por pack del catálogo.
const ESPERADO = [
  ["5000010027", "Amargo", 48006.39, "144.019,17 ÷ 3; con la unidad redondeada daba 48.006,36"],
  ["5000013179", "Gancia, los dos renglones juntos", 72591.31, "(75.827,69 + 69.354,92) ÷ 2; daba 72.591,36"],
  ["1000043316", "Pan rallado", 30960.75, "30.960,75 ÷ 1; daba 30.960,80"],
  ["1000043311", "Arroz", 11434.02, "11.434,02 ÷ 1; daba 11.434,00"],
  ["5000013909", "Fernet, la caja de 24", 43819.36, "los cuatro packs de 6 son una caja"],
];

test("LA TARJETA MUESTRA EL COSTO DEL PACK DEL RENGLÓN ENTERO, REDONDEADO UNA VEZ", () => {
  const todas = filas();
  for (const [codigo, nombre, porPack, porque] of ESPERADO) {
    assert.equal(delCodigo(todas, codigo).costoFactura, porPack, `${nombre}: ${porque}`);
  }
  // Los dos Gancia son una sola fila, con los dos renglones.
  assert.equal(delCodigo(todas, "5000013179").lineaIds.length, 2);
});

test("SIN IVA Y CON LA MISMA CUENTA: Duracell y Sussex", () => {
  const todas = filas();
  assert.equal(delCodigo(todas, "3110001030").costoFactura, 13120.91);
  assert.equal(delCodigo(todas, "3110001028").costoFactura, 13120.91);
  assert.equal(delCodigo(todas, "9000005688").costoFactura, 18494.85, "92.474,25 ÷ 5 packs de 10");
});

test("CONTRAPRUEBA: redondear antes la unidad da los números de la tarjeta vieja, que no son éstos", () => {
  // La cuenta vieja, escrita acá para que se vea que este candado la distingue:
  // costo de una unidad del papel redondeado al centavo, por las del pack.
  const vieja = (renglon, unidades, porPack) => Math.round((renglon / unidades) * 100) / 100 * porPack;
  const amargo = Math.round(vieja(144019.17, 36, 12) * 100) / 100;
  assert.equal(amargo, 48006.36);
  assert.notEqual(amargo, ESPERADO[0][2]);
  const pan = Math.round(vieja(30960.75, 20, 20) * 100) / 100;
  assert.notEqual(pan, ESPERADO[2][2]);
});
