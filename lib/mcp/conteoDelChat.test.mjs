// lib/mcp/conteoDelChat.test.mjs
//
// Las piezas puras de `contar_stock`, sobre ítems REALES del listado del
// Control de stock: los de `components/stock_locales/control/
// lecturaReal.fixture.json`, que escribe `scripts/pruebas-db/controlStock.mjs`
// contra la base. Lo que la herramienta hace contra la base lo prueban
// `scripts/pruebas-db/mcpStock*.mjs` (el arnés viejo,
// `scripts/mcp/probarMcpContraBase.mjs`, se borró el 2026-12-10).
//
//   node --import ./scripts/alias-loader.mjs --test lib/mcp/conteoDelChat.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  CANDIDATOS_DEL_CONTEO,
  huellaDelConteo,
  mismoConteo,
  productoDelControl,
  renglonDeLaPrevia,
  textoDeDiferencia,
  totalDelRenglon,
} from "./conteoDelChat.js";
import { casillerosDe, totalDeCasilleros } from "@/lib/stock/control/controlStock";

const F = JSON.parse(readFileSync("components/stock_locales/control/lecturaReal.fixture.json", "utf8"));
const agua = F.listaDeposito.items.find((i) => i.nombre === "Agua x6"); // pack ×6 en el depósito
const sueltoDeposito = F.listaDeposito.items.find((i) => i.nombre === "Quieto sin Libro");
const queso = F.guardadoDelQueso.item; // por kg en un local, ya contado
const coco = F.listaPorTexto.items.find((i) => i.nombre === "Coco rallado");

test("el fixture trae lo que el candado necesita (si cambia, que se vea acá y no como un verde vacío)", () => {
  assert.equal(agua.unidadMedida, "pack");
  assert.equal(agua.factorPack, 6);
  assert.equal(queso.unidadMedida, "kg");
  assert.ok(queso.conteo && queso.conteo.total === 1.25);
  assert.equal(coco.unidadMedida, "unidad");
  assert.equal(F.listaPorTexto.items.length, 2);
});

test("qué producto es: código exacto, único resultado, o pendiente con candidatos (la IA no elige)", () => {
  const items = F.listaPorTexto.items;
  assert.equal(productoDelControl({ texto: "8000000000202" }, items).producto.id, coco.id);
  assert.equal(productoDelControl({ texto: "coco rallado" }, [coco]).producto.id, coco.id);
  const amb = productoDelControl({ texto: "coco" }, items);
  assert.match(amb.pendiente, /coincide con 2/);
  assert.deepEqual(amb.candidatos.map((c) => c.productoId).sort(), items.map((i) => i.baseId).sort());
  assert.match(amb.candidatos[0].seCuenta, /cantidad/);
  assert.deepEqual(productoDelControl({ texto: "nada" }, []).candidatos, []);
  // Con el productoId que eligió el usuario, ése; con uno que no está en lo buscado, no se inventa.
  assert.equal(productoDelControl({ texto: "coco", productoId: coco.baseId }, items).producto.id, coco.id);
  assert.ok(productoDelControl({ texto: "coco", productoId: 99999 }, items).pendiente);
  // Nunca más de CANDIDATOS_DEL_CONTEO.
  const muchos = Array.from({ length: 25 }, (_, i) => ({ ...coco, id: i + 1, baseId: i + 1, codigoBarra: null }));
  assert.equal(productoDelControl({ texto: "x" }, muchos).candidatos.length, CANDIDATOS_DEL_CONTEO);
});

test("depósito, pack: bultos + sueltas, con la misma cuenta que la tarjeta; una cantidad suelta no se adivina", () => {
  const t = totalDelRenglon({ bultos: 3, sueltas: 4 }, agua, true);
  assert.equal(t.ok, true);
  assert.equal(t.total, totalDeCasilleros({ bultos: "3", sueltas: "4" }, casillerosDe(agua, true)).total);
  assert.equal(t.total, 22);
  assert.equal(totalDelRenglon({ bultos: 2 }, agua, true).total, 12);
  assert.match(totalDelRenglon({ cantidad: 22 }, agua, true).motivo, /bultos/);
  assert.match(totalDelRenglon({}, agua, true).motivo, /Falta/);
  // El mismo pack EN UN LOCAL se cuenta en una cantidad.
  assert.equal(totalDelRenglon({ cantidad: 22 }, agua, false).total, 22);
  assert.match(totalDelRenglon({ bultos: 3 }, agua, false).motivo, /cantidad/);
  // Lo que no es pack en el depósito, en una cantidad.
  assert.equal(totalDelRenglon({ cantidad: 7 }, sueltoDeposito, true).total, 7);
});

test("por peso, en kilos con decimales; en unidades, enteros", () => {
  assert.equal(totalDelRenglon({ kg: 1.25 }, queso, false).total, 1.25);
  assert.match(totalDelRenglon({ cantidad: 1.25 }, queso, false).motivo, /kilos/);
  assert.equal(totalDelRenglon({ cantidad: 5 }, coco, false).total, 5);
  assert.ok(!totalDelRenglon({ cantidad: 2.5 }, coco, false).ok);
  assert.match(totalDelRenglon({ kg: 2 }, coco, false).motivo, /cantidad/);
});

test("la previsualización: stock del sistema ahora, contado, diferencia contra ese stock, y 'ya contado'", () => {
  const c = casillerosDe(coco, false);
  const r = renglonDeLaPrevia(coco, 5, c);
  assert.equal(r.stockSistemaAhora, 3);
  assert.equal(r.diferencia, 2);
  assert.equal(r.diferenciaTexto, "sobran 2 un");
  assert.equal(r.yaContado, undefined);
  const q = renglonDeLaPrevia(queso, 1, casillerosDe(queso, false));
  assert.equal(q.diferencia, -0.25);
  assert.equal(q.yaContadoTexto, "ya contado: 1,25 kg");
  const a = renglonDeLaPrevia(agua, 22, casillerosDe(agua, true));
  // Las unidades primero y el desglose entre paréntesis (2026-12-10), con los
  // números aparte para que el chat no tenga que leer el texto.
  assert.equal(a.contadoTexto, "22 un (3 bultos y 4 sueltas)");
  assert.deepEqual([a.contado, a.contadoPartes], [22, { bultos: 3, sueltas: 4 }]);
  assert.equal(q.yaContadoPartes, undefined, "lo que se pesa no tiene partes");
  assert.equal(a.diferenciaTexto, "faltan 18 un");
  assert.equal(textoDeDiferencia(0, c), "igual");
});

test("la huella compara producto y total, no el stock", () => {
  assert.deepEqual(huellaDelConteo([{ productoLocalId: 2, total: 1 }, { productoLocalId: 1, total: 5 }]), [[1, 5], [2, 1]]);
  assert.equal(mismoConteo([{ productoLocalId: 1, total: 5 }], [{ productoLocalId: 1, total: 5, stockSistemaAhora: 9 }]), true);
  assert.equal(mismoConteo([{ productoLocalId: 1, total: 5 }], [{ productoLocalId: 1, total: 6 }]), false);
  assert.equal(mismoConteo([{ productoLocalId: 1, total: 5 }], [{ productoLocalId: 2, total: 5 }]), false);
});
