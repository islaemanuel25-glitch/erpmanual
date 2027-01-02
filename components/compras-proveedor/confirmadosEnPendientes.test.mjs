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
import { MOTIVO_NO_ANULAR } from "../../lib/compras-proveedor/anularPedido.js";

const { default: Pendientes } = await import("../../app/modulos/compras-proveedor/pendientes/page.jsx");

const hace = (dias) => new Date(Date.now() - dias * 86400000).toISOString();
const fila = (id, estado, createdAt) => ({
  id, estado, createdAt, fechaEnviado: null, pagoParcial: false,
  proveedorId: 1, proveedorNombre: `Proveedor ${id}`, depositoNombre: "Depósito", cantItems: 8, totalEstimado: 1000,
});

const ANULAR = "/api/compras-proveedor/anular/64";
const seAnulo = () => visto.pedidas.some((p) => p.ruta === ANULAR);
// Las ventanas del navegador ya no se usan: si vuelven, se ve.
window.confirm = window.alert = () => assert.fail("usó una ventana del navegador");

async function montar(px, filas, anular = { ok: true }) {
  const listar = () => {
    const estados = new URLSearchParams(visto.pedidas.at(-1).consulta).get("estados")?.split(",") ?? [];
    const items = filas.filter((f) => estados.includes(f.estado));
    return { ok: true, items, total: items.length };
  };
  await montarPagina(Pendientes, {
    px,
    url: "/modulos/compras-proveedor/pendientes",
    rutas: { "/api/compras-proveedor/listar": listar, [ANULAR]: anular },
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

  });

  test(`${px} px · anular pregunta con la ventana del pedido, y si sale se va de la lista`, async () => {
    const filas = [{ ...fila(64, "CONFIRMADO", hace(0)), facturas: 1 }, fila(65, "BORRADOR", hace(0))];
    await montar(px, filas, () => {
      filas.shift();
      return { ok: true };
    });
    await tocar(boton("Anular", tarjetaDe(64)));
    const ventana = textoDe(document.querySelector("[data-sunmi-modal]"));
    assert.ok(ventana.includes("¿Anular este pedido?"));
    assert.ok(ventana.includes("Vas a anular el pedido #64 de Proveedor 64. Tiene 8 productos. No se borra nada: queda anulado."), ventana);
    assert.ok(ventana.includes("Tiene 1 factura subida: se anula con el pedido."), ventana);

    await tocar(boton("No, dejarlo"));
    assert.ok(!document.querySelector("[data-sunmi-modal]") && !seAnulo(), "«No, dejarlo» no anula nada");

    await tocar(boton("Anular", tarjetaDe(64)));
    await tocar(boton("Sí, anularlo"));
    assert.ok(seAnulo());
    assert.ok(!document.querySelector("[data-sunmi-modal]"));
    assert.ok(!textoDe(document.body).includes("Proveedor 64") && textoDe(document.body).includes("Proveedor 65"));
  });

  test(`${px} px · si la ruta lo rechaza, el motivo queda en la ventana y el pedido en la lista`, async () => {
    await montar(px, [fila(64, "CONFIRMADO", hace(0))], () => ({ ok: false, error: MOTIVO_NO_ANULAR.TIENE_PAGOS(1) }));
    await tocar(boton("Anular", tarjetaDe(64)));
    await tocar(boton("Sí, anularlo"));
    assert.ok(textoDe(document.querySelector("[data-sunmi-modal]")).includes(MOTIVO_NO_ANULAR.TIENE_PAGOS(1)));
    assert.ok(textoDe(document.querySelector("article")).includes("Proveedor 64"));
  });
}

for (const px of [1366, 360]) {
  test(`${px} px · el estado: «Listo para enviar» el confirmado, «En curso» el borrador`, async () => {
    await montar(px, [fila(64, "CONFIRMADO", hace(0)), fila(65, "BORRADOR", hace(0))]);
    assert.ok(textoDe(tarjetaDe(64)).includes("Listo para enviar"));
    assert.ok(textoDe(tarjetaDe(65)).includes("En curso"));
  });

  test(`${px} px · pasados los siete días, «Antiguo · revisar» los dos`, async () => {
    await montar(px, [fila(64, "CONFIRMADO", hace(20)), fila(65, "BORRADOR", hace(20))]);
    const texto = textoDe(document.body);
    assert.equal(texto.split("Antiguo · revisar").length - 1, 2, texto);
    assert.ok(boton("Ver pedido") && boton("Continuar pedido"));
  });
}
