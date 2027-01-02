// PEDIDOS PENDIENTES, LA PÁGINA ENTERA, EN LOS DOS ANCHOS.
//
//   node --import ./scripts/alias-loader.mjs --test components/compras-proveedor/pedidosPendientes.test.mjs
//
// La lista contesta filtrando por lo que se le pide, como la ruta (`listarPedidos`).

import { asentar, desmontarPagina, montarPagina, textoDe, visto } from "../../scripts/test/montarPagina.mjs";
import { listarPedidos, pedidoListado } from "../../scripts/test/listarPedidos.mjs";
import test, { afterEach, mock } from "node:test";
import assert from "node:assert/strict";

const { default: Pendientes } = await import("../../app/modulos/compras-proveedor/pendientes/page.jsx");

// Un viernes: la semana va del domingo 27 de diciembre al sábado 2 de enero.
const AHORA = "2027-01-01T23:50:00-03:00";
mock.timers.enable({ apis: ["Date"], now: new Date(AHORA) });

const LISTAR = "/api/compras-proveedor/listar";
const montar = async (px, pedidos, { permisos = ["*"], rutas = {} } = {}) => {
  await montarPagina(Pendientes, {
    px,
    permisos,
    url: "/modulos/compras-proveedor/pendientes",
    rutas: { [LISTAR]: () => listarPedidos(pedidos, visto.pedidas.at(-1).consulta), ...rutas },
  });
  await asentar();
};
afterEach(async () => {
  await desmontarPagina();
  mock.timers.setTime(new Date(AHORA).getTime());
});

const pantalla = () => textoDe(document.querySelector("article"));
const buscar = async (t) => {
  const campo = document.querySelector("article input");
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(campo, t);
    campo.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await asentar();
};
const React = (await import("react")).default;

const BORRADOR_DE_HOY = pedidoListado(1345, { estado: "BORRADOR", creado: "2027-01-01T23:44:00-03:00", cantItems: 1, totalEstimado: 13950, proveedorNombre: "PRUEBA Proveedor" });
const CONFIRMADO_DE_HOY = pedidoListado(1338, { estado: "CONFIRMADO", creado: "2027-01-01T22:10:00-03:00", cantItems: 3, totalEstimado: 243500, proveedorNombre: "PRUEBA Proveedor" });
const DE_HACE_DIEZ = pedidoListado(1194, { estado: "BORRADOR", creado: "2026-12-22T09:22:00-03:00", cantItems: 40, totalEstimado: 5673740.24, proveedorNombre: "Mauro" });
const LOS_TRES = [DE_HACE_DIEZ, CONFIRMADO_DE_HOY, BORRADOR_DE_HOY];

const estan = () => [1345, 1338, 1194].filter((id) => pantalla().includes(`#${id}`));

const ANCHOS = [360];

for (const px of ANCHOS) {
  test(`${px} px · "#1338", "1338" y "mauro" encuentran el suyo, y "#" solo no esconde nada`, async () => {
    await montar(px, LOS_TRES);
    for (const [t, ids] of [["#1338", [1338]], ["1338", [1338]], ["# 1338", [1338]], ["mauro", [1194]], ["#", [1345, 1338, 1194]]]) {
      await buscar(t);
      assert.deepEqual(estan(), ids, t);
    }
  });

  test(`${px} px · con 7 días de calendario es operación normal y con 8 es antiguo, a cualquier hora`, async () => {
    // Creado a las 23:30 y a las 00:10: de a 24 horas daban un día de menos o de más.
    for (const hora of ["00:10", "12:00", "23:30"]) {
      for (const ahora of ["2027-01-01T00:05:00-03:00", AHORA]) {
        mock.timers.setTime(new Date(ahora).getTime());
        for (const [dia, antiguo] of [["2026-12-25", false], ["2026-12-24", true]]) {
          await montar(px, [pedidoListado(70, { estado: "BORRADOR", creado: `${dia}T${hora}:00-03:00` })]);
          const caso = `creado ${dia} ${hora}, visto ${ahora}`;
          assert.equal(pantalla().includes("Antiguo · revisar"), antiguo, caso);
          assert.ok(pantalla().includes(antiguo ? "hace 8 días" : "hace 7 días"), caso);
          await desmontarPagina();
        }
      }
    }
  });
}
