// LA TRANSFERENCIA SIN PEDIDO VIENE CON EL DEPÓSITO DONDE ESTÁS PARADO (2026-12-31).
//
//   node --import ./scripts/alias-loader.mjs --test app/modulos/pos-transferencias/transferenciaDesdeDondeEstas.test.mjs
//
// Venía elegido el primer grupo de la lista: parado en otro depósito se podía
// mandar mercadería desde el equivocado. Los grupos son la respuesta REAL de la
// ruta (`entradaEscritorioAntes.fixture.json`); `activo` es lo que la ruta dice
// con el contexto (`scripts/pruebas-db/transferenciaDesdeDondeEstas.mjs`).

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const A = await import("../pedidos/montarPantallaPedidos.mjs");
const { default: Pagina } = await import("./page.jsx");

afterEach(A.desmontarTodo);

const { me, opciones, solicitados } = JSON.parse(readFileSync("app/modulos/pos-transferencias/entradaEscritorioAntes.fixture.json", "utf8")).respuestas.admin;
// El único grupo con depósito Y local venía primero: se lo pasa al final, para
// que "el de donde estás" y "el primero" sean distintos.
const [otro, ...resto] = opciones.cuerpo.grupos;
const grupos = [...resto.filter((g) => g.depositos.length), otro];
const primero = grupos[0];

/** Lo que dicen los tres desplegables: grupo, depósito y destino. */
async function elegidos(activo) {
  await A.montar({
    pagina: Pagina,
    ancho: "escritorio",
    inicio: A.real.carritoVacio,
    otras: {
      "/api/me": me,
      "/api/pos-transferencias/opciones": { ...opciones, cuerpo: { ...opciones.cuerpo, grupos, ...(activo === undefined ? {} : { activo }) } },
      "/api/pos-transferencias/solicitados": solicitados,
    },
  });
  return [...A.contenido().querySelectorAll(".sunmi-select-trigger")].map((x) => x.textContent.trim());
}

test("el fixture: el grupo donde se está tiene depósito y local, y no es el primero", () => {
  assert.ok(otro.depositos.length && otro.locales.length && primero.depositos.length);
  assert.notEqual(otro.id, primero.id);
});

test("PARADO EN UN DEPÓSITO: su grupo y ese depósito", async () => {
  const [grupo, deposito] = await elegidos({ localId: otro.depositos[0].id, grupoId: otro.id });
  assert.deepEqual([grupo, deposito], [otro.nombre, otro.depositos[0].nombre]);
});

test("PARADO EN UN LOCAL: su grupo, y ese local como destino", async () => {
  const [grupo, deposito, destino] = await elegidos({ localId: otro.locales.at(-1).id, grupoId: otro.id });
  assert.deepEqual([grupo, deposito, destino], [otro.nombre, otro.depositos[0].nombre, otro.locales.at(-1).nombre]);
});

test("parado en un local que no puede recibir: no se propone otro destino", async () => {
  const [grupo, , destino] = await elegidos({ localId: 2147483000, grupoId: otro.id });
  assert.equal(grupo, otro.nombre);
  assert.ok(!otro.locales.some((l) => l.nombre === destino), `propuso ${destino}`);
});

for (const [caso, activo] of [["sin contexto", null], ["un contexto sin grupo", { localId: 2147483000, grupoId: null }]]) {
  test(`${caso}: el primero, como siempre`, async () => {
    assert.deepEqual((await elegidos(activo)).slice(0, 2), [primero.nombre, primero.depositos[0].nombre]);
  });
}
