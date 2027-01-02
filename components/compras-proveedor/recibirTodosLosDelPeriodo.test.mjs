// RECIBIR MUESTRA Y SUMA TODOS LOS PEDIDOS DEL PERÍODO, EN LOS DOS ANCHOS.
//
//   node --import ./scripts/alias-loader.mjs --test components/compras-proveedor/recibirTodosLosDelPeriodo.test.mjs
//
// Pedía 200 y filtraba acá, pero la ruta corta en 50: un local con 481 enviados
// veía los últimos 50, y en las semanas de antes "No hay pedidos esperando".
// La lista contesta filtrando por lo que se le pide (`listarPedidos`).

import { asentar, boton, desmontarPagina, montarPagina, textoDe, tocar, visto } from "../../scripts/test/montarPagina.mjs";
import { listarPedidos, pedidoListado } from "../../scripts/test/listarPedidos.mjs";
import test, { afterEach, mock } from "node:test";
import assert from "node:assert/strict";

const { default: Recibir } = await import("../../app/modulos/compras-proveedor/recepcion/page.jsx");
const { default: Pendientes } = await import("../../app/modulos/compras-proveedor/pendientes/page.jsx");

// Un jueves: la semana va del domingo 13 al sábado 19 de diciembre de 2026.
mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-17T15:00:00-03:00") });
const hace = (dias) => new Date(Date.now() - dias * 86400000).toISOString();

const LISTAR = "/api/compras-proveedor/listar";
const consultas = () => visto.pedidas.filter((p) => p.ruta === LISTAR).map((p) => new URLSearchParams(p.consulta));
const montar = async (Pagina, px, pedidos, listar = () => listarPedidos(pedidos, visto.pedidas.at(-1).consulta)) => {
  await montarPagina(Pagina, { px, url: "/modulos/compras-proveedor/recepcion", rutas: { [LISTAR]: listar } });
  await asentar();
};
afterEach(desmontarPagina);

const pantalla = () => textoDe(document.querySelector("article"));
const atras = () => tocar(document.querySelector("[aria-label='Período anterior']"));
/** Los números de pedido que se ven: las hojas que empiezan con `#`. */
const numeros = () =>
  [...document.querySelectorAll("article *")]
    .flatMap((e) => [...e.childNodes].some((n) => n.nodeType === 3) ? [/^#(\d+)/.exec(textoDe(e))?.[1]] : [])
    .filter(Boolean)
    .map(Number)
    .sort((a, b) => a - b);
const plata = (n) => `$${n.toLocaleString("es-AR", { minimumFractionDigits: 2 })}`;

// Cuarenta por semana, en tres semanas: los de hoy, hace 7 y hace 14 días.
const CIENTO_VEINTE = Array.from({ length: 120 }, (_, i) => {
  const cuando = hace(Math.floor(i / 40) * 7);
  return pedidoListado(i + 1001, { creado: cuando, enviado: cuando, totalEstimado: 1000 + i });
});
const suma = (pedidos) => pedidos.reduce((a, p) => a + p.totalEstimado, 0);

for (const px of [1366, 360]) {
  test(`${px} px · 120 enviados en tres semanas: cada semana muestra los suyos y el total da justo`, async () => {
    await montar(Recibir, px, CIENTO_VEINTE);
    for (const semana of [0, 1, 2]) {
      const suyos = CIENTO_VEINTE.slice(semana * 40, (semana + 1) * 40);
      assert.deepEqual(numeros(), suyos.map((p) => p.id), `hace ${semana} semanas`);
      assert.ok(pantalla().includes("40 pedidos esperando"), pantalla().slice(0, 300));
      assert.ok(pantalla().includes(plata(suma(suyos))), `el total de hace ${semana} semanas no es ${plata(suma(suyos))}`);
      await atras();
    }
    assert.ok(pantalla().includes("No hay pedidos esperando mercadería en este período."));
  });

  test(`${px} px · más de cincuenta en una misma semana: están todos`, async () => {
    const setenta = Array.from({ length: 70 }, (_, i) => pedidoListado(i + 2001, { creado: hace(1), enviado: hace(1) }));
    await montar(Recibir, px, setenta);
    assert.equal(numeros().length, 70);
    assert.ok(pantalla().includes("70 pedidos esperando"));
    assert.ok(pantalla().includes(plata(70000)));
  });

  test(`${px} px · creado una semana y enviado la otra: va en la del envío`, async () => {
    await montar(Recibir, px, [pedidoListado(64, { creado: hace(8), enviado: hace(1) })]);
    assert.deepEqual(numeros(), [64]);
    await atras();
    assert.deepEqual(numeros(), []);
  });

  test(`${px} px · abre en la semana en curso, sin los de antes, y a la base le pide solo el período`, async () => {
    await montar(Recibir, px, [pedidoListado(65, { creado: hace(1), enviado: hace(1) }), pedidoListado(66, { creado: hace(20), enviado: hace(20) })]);
    assert.deepEqual(numeros(), [65]);
    await atras();
    assert.deepEqual(consultas().map((q) => [q.get("fechaDesde"), q.get("fechaHasta")]), [["2026-12-13", "2026-12-19"], ["2026-12-06", "2026-12-12"]]);
  });

  test(`${px} px · si la lista no llega, no dice que no hay pedidos`, async () => {
    await montar(Recibir, px, [], () => ({ ok: false, error: "Error interno" }));
    assert.ok(!pantalla().includes("No hay pedidos"), pantalla());
    assert.ok(pantalla().includes("No se pudieron traer los pedidos."));
  });
}

test("si contesta primero la semana que se pidió segunda, queda la que se está mirando", async () => {
  const pedidos = [pedidoListado(65, { creado: hace(1), enviado: hace(1) }), pedidoListado(66, { creado: hace(8), enviado: hace(8) })];
  let soltar;
  await montar(Recibir, 1366, pedidos, () => {
    const respuesta = listarPedidos(pedidos, visto.pedidas.at(-1).consulta);
    return soltar ? respuesta : new Promise((r) => { soltar = () => r(respuesta); });
  });
  await atras();
  assert.deepEqual(numeros(), [66]);
  soltar();
  await asentar();
  assert.deepEqual(numeros(), [66]);
});

for (const px of [1366, 360]) {
  test(`${px} px · Pedidos pendientes tampoco corta en cincuenta`, async () => {
    const setenta = Array.from({ length: 70 }, (_, i) => pedidoListado(i + 3001, { estado: "BORRADOR", creado: hace(1) }));
    await montar(Pendientes, px, setenta);
    assert.equal([...document.querySelectorAll("button")].filter((b) => textoDe(b) === "Continuar pedido").length, 70);
    assert.ok(pantalla().includes("70 pedidos pendientes") && pantalla().includes(plata(70000)));
    assert.ok(boton("Anular"));
  });
}
