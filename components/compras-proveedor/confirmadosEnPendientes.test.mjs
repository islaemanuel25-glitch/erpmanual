// UN CONFIRMADO SIN ENVIAR ESTÁ EN PEDIDOS PENDIENTES, EN LOS DOS ANCHOS.
//
//   node --import ./scripts/alias-loader.mjs --test components/compras-proveedor/confirmadosEnPendientes.test.mjs
//
// No aparecía en ninguna lista: Pendientes pedía solo BORRADOR, Recibir solo
// ENVIADO e Historial solo lo cerrado. Se monta la página entera, y la lista
// contesta filtrando por los estados que se le piden, como la ruta.

import { asentar, boton, botones, desmontarPagina, montarPagina, textoDe, tocar, visto } from "../../scripts/test/montarPagina.mjs";
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

const { default: Pendientes } = await import("../../app/modulos/compras-proveedor/pendientes/page.jsx");

const hace = (dias) => new Date(Date.now() - dias * 86400000).toISOString();
const fila = (id, estado, createdAt) => ({
  id, estado, createdAt, fechaEnviado: null, pagoParcial: false,
  proveedorId: 1, proveedorNombre: `Proveedor ${id}`, depositoNombre: "Depósito", cantItems: 8, totalEstimado: 1000,
});

async function montar(px, filas) {
  const listar = () => {
    const estados = new URLSearchParams(visto.pedidas.at(-1).consulta).get("estados")?.split(",") ?? [];
    const items = filas.filter((f) => estados.includes(f.estado));
    return { ok: true, items, total: items.length };
  };
  await montarPagina(Pendientes, {
    px,
    url: "/modulos/compras-proveedor/pendientes",
    rutas: { "/api/compras-proveedor/listar": listar, "/api/compras-proveedor/anular/64": { ok: true } },
  });
  await asentar();
}
afterEach(desmontarPagina);

/** El pedazo más chico de pantalla con ese proveedor y sus botones. */
function tarjetaDe(id) {
  let el = [...document.querySelectorAll("*")].filter((x) => textoDe(x).includes(`Proveedor ${id}`)).at(-1);
  while (el && !boton("Anular", el)) el = el.parentElement;
  return el;
}

for (const px of [1366, 360]) {
  test(`${px} px · un confirmado y un borrador, cada uno con sus botones`, async () => {
    await montar(px, [fila(64, "CONFIRMADO", hace(0)), fila(65, "BORRADOR", hace(0)), fila(66, "ENVIADO", hace(0))]);
    assert.deepEqual(botones(tarjetaDe(64)).slice(0, 2), ["Ver pedido", "Anular"]);
    assert.deepEqual(botones(tarjetaDe(65)).slice(0, 2), ["Continuar pedido", "Anular"]);
    assert.ok(!textoDe(document.body).includes("Proveedor 66"), "entró uno ya enviado");

    await tocar(boton("Ver pedido"));
    await tocar(boton("Continuar pedido"));
    assert.deepEqual(visto.empujadas, ["/modulos/compras-proveedor/64", "/modulos/compras-proveedor/nueva?pedidoId=65"]);

    window.confirm = () => true;
    await tocar(boton("Anular", tarjetaDe(64)));
    assert.ok(visto.pedidas.some((p) => p.ruta === "/api/compras-proveedor/anular/64"));
  });
}

test("360 px · la línea de estado: «Listo para enviar» el confirmado, «En curso» el borrador", async () => {
  await montar(360, [fila(64, "CONFIRMADO", hace(0)), fila(65, "BORRADOR", hace(0))]);
  assert.ok(textoDe(tarjetaDe(64)).includes("Listo para enviar"));
  assert.ok(textoDe(tarjetaDe(65)).includes("En curso"));
});

test("360 px · pasados los siete días, «Antiguo · revisar» los dos", async () => {
  await montar(360, [fila(64, "CONFIRMADO", hace(20)), fila(65, "BORRADOR", hace(20))]);
  // Arranca en la semana en curso: para verlos hay que ir para atrás.
  const atras = document.querySelector("[aria-label*='nterior']");
  for (let i = 0; i < 4 && !tarjetaDe(64); i++) await tocar(atras);
  const texto = textoDe(document.body);
  assert.equal(texto.split("Antiguo · revisar").length - 1, 2, texto);
  assert.ok(boton("Ver pedido") && boton("Continuar pedido"));
});
