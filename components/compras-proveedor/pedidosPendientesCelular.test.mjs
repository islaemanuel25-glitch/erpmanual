// PEDIDOS PENDIENTES EN EL CELULAR: COPIA DE RECIBIR MERCADERÍA.
//
//   node --import ./scripts/alias-loader.mjs --test components/compras-proveedor/pedidosPendientesCelular.test.mjs
//
// La versión del celular se arma con las mismas piezas que Recibir. Las piezas
// reciben por props lo único que cambia —palabras, estado y botones— y Recibir
// no pasa ninguno: lo de Recibir lo cuida `components/periodo/diaConBanda.test.mjs`.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const h = (C, p) => renderToStaticMarkup(React.createElement(C, p));
const sinComentarios = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
const pagina = sinComentarios(readFileSync("app/modulos/compras-proveedor/pendientes/page.jsx", "utf8"));
const celular = pagina.slice(pagina.indexOf('<div className="md:hidden p-2">'));

test("P1 · el celular usa las piezas de Recibir, y en ningún ancho quedan los filtros viejos", () => {
  assert.ok(pagina.indexOf('<div className="md:hidden p-2">') > 0, "falta la versión del celular");
  // El período es el selector estándar de Tesorería, el mismo que Recibir.
  for (const pieza of ["<TarjetaPorEntrar", "<SelectorDePeriodo", "<SunmiInput", "<DiaDePedidos", "<SunmiPantallaDeTrabajo"]) {
    assert.ok(celular.includes(pieza), `el celular no usa ${pieza}`);
  }
  assert.match(pagina, /useAccionDePagina\(\(\) => <SunmiBackButton href="\/modulos\/compras" \/>, \[\]\)/);
  for (const viejo of ["<FiltrosPedidosProveedor", "<ListadoPedidosProveedor", "<SunmiHeader", "proveedorId", "pageSize"]) {
    assert.ok(!pagina.includes(viejo), `le quedó ${viejo}`);
  }
  // Una sola versión montada, y ninguna hasta saber el ancho.
  assert.match(pagina, /if \(desdeMd === null\) return null;/);
  assert.match(pagina, /if \(desdeMd\) \{\s*return \(\s*<>\s*<PedidosPendientesEscritorio/);
});

test("P2 · cada pedido lleva su estado y los dos botones de siempre, con la medida del de Recibir", async () => {
  const { default: DiaDePedidos } = await import("@/components/compras-proveedor/DiaDePedidos.jsx");
  const { default: SunmiButton } = await import("@/components/sunmi/SunmiButton.jsx");
  const { agruparPedidosPorDia } = await import("@/lib/compras-proveedor/diasDePedidos");
  const [dia] = agruparPedidosPorDia([
    { id: 7, proveedorNombre: "Arcor", cantItems: 2, totalEstimado: 1000, createdAt: "2026-11-24T10:00:00-03:00" },
  ]);
  const salida = h(DiaDePedidos, {
    dia,
    estadoDe: () => "En curso",
    renderAccion: (p, clase) =>
      React.createElement(
        React.Fragment,
        null,
        React.createElement(SunmiButton, { className: clase }, "Continuar pedido"),
        React.createElement(SunmiButton, { className: clase }, "Anular")
      ),
  });
  assert.match(salida, />En curso</);
  assert.doesNotMatch(salida, /Esperando mercadería|>Recibir</);
  assert.match(salida, />Continuar pedido</);
  assert.match(salida, />Anular</);
  assert.equal((salida.match(/min-h-botonRecibir/g) || []).length, 2);
});

test("P3 · la tarjeta del total dice pendientes, no esperando", async () => {
  const { default: TarjetaPorEntrar } = await import("@/components/compras-proveedor/TarjetaPorEntrar.jsx");
  const props = { titulo: "Pendientes", aclaracion: "estimado", estadoSingular: "pedido pendiente", estadoPlural: "pedidos pendientes" };
  assert.match(h(TarjetaPorEntrar, { ...props, pedidos: 2, diasDelMasViejo: 4 }), />2 pedidos pendientes · el más viejo hace 4 días</);
  assert.match(h(TarjetaPorEntrar, { ...props, pedidos: 1, diasDelMasViejo: 1 }), />1 pedido pendiente · el más viejo hace 1 día</);
  assert.match(h(TarjetaPorEntrar, { ...props, pedidos: 0 }), />Sin pedidos pendientes</);
  assert.match(h(TarjetaPorEntrar, { ...props, pedidos: 1, diasDelMasViejo: 10 }), />1 pedido pendiente · el más viejo hace 10 días</);
  assert.match(h(TarjetaPorEntrar, { ...props, pedidos: 3, diasDelMasViejo: 10 }), />3 pedidos pendientes · el más viejo hace 10 días</);
  assert.match(h(TarjetaPorEntrar, { ...props, pedidos: 2, diasDelMasViejo: 1 }), />2 pedidos pendientes · el más viejo hace 1 día</);
});

test("P5 · los links viejos van a Pendientes sin el proveedor, y a Historial con él", async () => {
  const { default: Compras } = await import("../../app/modulos/compras-proveedor/page.jsx");
  const { default: Activos } = await import("../../app/modulos/compras-proveedor/activos/page.jsx");
  const destino = async (Pagina, sp) => {
    try {
      await Pagina({ searchParams: Promise.resolve(sp) });
    } catch (e) {
      return e.digest.split(";")[2];
    }
    return null;
  };
  const M = "/modulos/compras-proveedor";
  assert.equal(await destino(Compras, { vista: "historial", proveedorId: "7" }), `${M}/historial?proveedorId=7`);
  assert.equal(await destino(Compras, { proveedorId: "7" }), `${M}/pendientes`);
  assert.equal(await destino(Compras, {}), `${M}/pendientes`);
  assert.equal(await destino(Activos, { proveedorId: "7" }), `${M}/pendientes`);
});

test("P4 ·de hoy no es «hace 0 días», en Pendientes y en Recibir", async () => {
  const { default: TarjetaPorEntrar } = await import("@/components/compras-proveedor/TarjetaPorEntrar.jsx");
  for (const [props, uno, varios] of [
    [{}, "pedido esperando", "pedidos esperando"],
    [{ estadoSingular: "pedido pendiente", estadoPlural: "pedidos pendientes" }, "pedido pendiente", "pedidos pendientes"],
  ]) {
    assert.ok(h(TarjetaPorEntrar, { ...props, pedidos: 1, diasDelMasViejo: 0 }).includes(`>1 ${uno} · de hoy<`));
    assert.ok(h(TarjetaPorEntrar, { ...props, pedidos: 4, diasDelMasViejo: 0 }).includes(`>4 ${varios} · el más viejo, de hoy<`));
  }
});
