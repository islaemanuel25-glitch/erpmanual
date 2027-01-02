// PEDIDOS PENDIENTES ABRE CON TODOS LOS DE ANTES, EN LOS DOS ANCHOS.
//
//   node --import ./scripts/alias-loader.mjs --test components/compras-proveedor/pendientesDeAntes.test.mjs
//
// Abría en la semana en curso y nada más: un borrador de antes quedaba
// escondido, y uno del sábado desaparecía el domingo. La lista contesta
// filtrando por lo que se le pide (`listarPedidos`).

import { asentar, boton, desmontarPagina, montarPagina, textoDe, tocar, visto } from "../../scripts/test/montarPagina.mjs";
import { listarPedidos, pedidoListado } from "../../scripts/test/listarPedidos.mjs";
import test, { afterEach, mock } from "node:test";
import assert from "node:assert/strict";

const { default: Pendientes } = await import("../../app/modulos/compras-proveedor/pendientes/page.jsx");

const JUEVES = "2026-12-17T15:00:00-03:00";
mock.timers.enable({ apis: ["Date"], now: new Date(JUEVES) });
const hace = (dias) => new Date(Date.now() - dias * 86400000).toISOString();

const LISTAR = "/api/compras-proveedor/listar";
const montar = async (px, pedidos) => {
  await montarPagina(Pendientes, {
    px,
    url: "/modulos/compras-proveedor/pendientes",
    rutas: { [LISTAR]: () => listarPedidos(pedidos, visto.pedidas.at(-1).consulta) },
  });
  await asentar();
};
afterEach(desmontarPagina);

const pantalla = () => textoDe(document.querySelector("article"));
const atras = () => tocar(document.querySelector("[aria-label='Período anterior']"));
const estan = (...ids) => ids.filter((id) => pantalla().includes(`Proveedor ${id}`));
/** El resumen: en la computadora lleva el estimado en el medio y, con uno solo, cuándo se creó. */
const dice = (px, celular, compu) => assert.ok(pantalla().includes(px < 768 ? celular : compu), pantalla());

const TRES = () => [
  pedidoListado(61, { estado: "BORRADOR", creado: hace(1), totalEstimado: 1000 }),
  pedidoListado(62, { estado: "BORRADOR", creado: hace(20), totalEstimado: 2000 }),
  pedidoListado(63, { estado: "CONFIRMADO", creado: hace(20), totalEstimado: 4000 }),
];

for (const px of [1366, 360]) {
  test(`${px} px · recién abierta están el de ayer y los dos de hace 20 días, y los viejos dicen que hay que revisarlos`, async () => {
    await montar(px, TRES());
    assert.deepEqual(estan(61, 62, 63), [61, 62, 63]);
    assert.equal(pantalla().split("Antiguo · revisar").length - 1, 2);
    assert.ok(pantalla().includes("$7.000,00"), pantalla());
    dice(px, "3 pedidos pendientes · el más viejo hace 20 días", "3 pedidos pendientes · $7.000,00 estimado · el más viejo hace 20 días");
  });

  test(`${px} px · con Día, con Mes y con un «Otro» que llega a hoy también están los de antes`, async () => {
    await montar(px, TRES());
    for (const chip of ["Día", "Mes", "Otro"]) {
      await tocar(boton(chip));
      assert.deepEqual(estan(62, 63), [62, 63], chip);
    }
  });

  test(`${px} px · yendo para atrás, solo los de esa semana`, async () => {
    await montar(px, [...TRES(), pedidoListado(64, { estado: "BORRADOR", creado: hace(7), totalEstimado: 8000 })]);
    assert.deepEqual(estan(61, 62, 63, 64), [61, 62, 63, 64]);
    await atras();
    assert.deepEqual(estan(61, 62, 63, 64), [64]);
    assert.ok(pantalla().includes("$8.000,00"), pantalla());
    dice(px, "1 pedido pendiente · el más viejo hace 7 días", "1 pedido pendiente · $8.000,00 estimado · creado hace 7 días");
    await atras();
    assert.deepEqual(estan(61, 62, 63, 64), []);
    await atras();
    assert.deepEqual(estan(61, 62, 63, 64), [62, 63]);
  });

  test(`${px} px · un domingo está el del sábado`, async () => {
    mock.timers.setTime(new Date("2026-12-20T09:00:00-03:00").getTime());
    try {
      await montar(px, [pedidoListado(65, { estado: "BORRADOR", creado: "2026-12-19T20:00:00-03:00" })]);
      assert.deepEqual(estan(65), [65]);
      dice(px, "1 pedido pendiente · el más viejo hace 1 día", "1 pedido pendiente · $1.000,00 estimado · creado hace 1 día");
    } finally {
      mock.timers.setTime(new Date(JUEVES).getTime());
    }
  });
}
