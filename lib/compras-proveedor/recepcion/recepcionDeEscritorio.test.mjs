// LAS CUENTAS DE LA PANTALLA DE RECIBIR EN LA COMPUTADORA, SIN LA PANTALLA.
//
//   node --import ./scripts/alias-loader.mjs --test lib/compras-proveedor/recepcion/recepcionDeEscritorio.test.mjs
//
// A qué producto se pasa, qué filas lleva la tabla, qué se conserva al releer la
// base y qué se guarda de lo contado sin papel. La pantalla montada, en
// `components/compras-proveedor/recibirMercaderiaEscritorio.test.mjs`.

import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import SunmiTable from "@/components/sunmi/SunmiTable";
import { textoConImpuestos } from "@/lib/compras-proveedor/importeConImpuestos";
import { FILA, filasDeLaTabla } from "@/lib/compras-proveedor/recepcion/listaDeLaRecepcion";
import { loQueCambioEnLaBase } from "@/lib/compras-proveedor/recepcion/loQueCambioEnLaBase";
import { siguienteSinRevisar } from "@/lib/compras-proveedor/recepcion/siguienteSinRevisar";
import { deserializarRecepcionEnCurso, serializarRecepcionEnCurso } from "@/lib/compras-proveedor/retornoPedido";

const F = (n, extra = {}) => ({ lineaId: n, ...extra });

test("el siguiente sin revisar: del filtro, dando la vuelta; después, de toda la lista; al final, ninguno", () => {
  const filas = [1, 2, 3, 4, 5].map((n) => F(n));
  const ir = (actual, revisadas, visibles = filas) =>
    siguienteSinRevisar({ filas, visibles, actual, clave: (f) => f.lineaId, estaRevisada: (f) => revisadas.includes(f.lineaId) })?.lineaId ?? null;
  assert.equal(ir(2, [2]), 3);
  assert.equal(ir(2, [2, 3]), 4);
  assert.equal(ir(5, [5, 1]), 2, "da la vuelta");
  assert.equal(ir(3, [3], [filas[0], filas[4]]), 5, "la revisada ya no está en el filtro y sigue desde su lugar");
  assert.equal(ir(5, [1, 5], [filas[0], filas[4]]), 2, "en el filtro no queda ninguno");
  assert.equal(ir(5, [1, 2, 3, 4, 5]), null);
  assert.equal(ir(5, [1, 2, 3, 4]), null, "nunca el mismo");
});

test("la tabla: un título por factura solo con más de una, el renglón dividido antes de sus partes, y al final lo que no es mercadería", () => {
  const renglonOriginal = { lineaId: 9, descripcion: "COMBO" };
  const filas = [F(1), F(2, { divididaDeId: 9, renglonOriginal }), F(3, { divididaDeId: 9, renglonOriginal }), F(4)];
  const facturaDe = (f) => (f.lineaId < 4 ? { clave: 1, nombre: "Factura 1" } : { clave: 2, nombre: "Factura 2" });
  const noSonProductos = [F(7, { envase: true, textoCrudo: "CAJON", cantidad: 2, subtotal: 100 }), F(8, { cargo: true, textoCrudo: "FLETE", cantidad: 1, subtotal: 50 })];
  const tipos = (o) => filasDeLaTabla({ visibles: filas, ...o }).map((i) => i.texto ?? i.fila?.lineaId ?? i.renglon?.rotulo ?? i.tipo);
  assert.deepEqual(tipos({ facturaDe, noSonProductos }), ["Factura 1", 1, FILA.DIVISION, 2, 3, "Factura 2", 4, "Cargos repartidos en el costo", "FLETE · 1", "Envases", "CAJON · 2"]);
  assert.deepEqual(tipos({ facturaDe: () => ({ clave: 1, nombre: "Factura 1" }) }), [1, FILA.DIVISION, 2, 3, 4]);
  // Filtrada a una sola factura, su título sigue: hay más de una en el pedido.
  assert.deepEqual(filasDeLaTabla({ visibles: [filas[3]], filas, facturaDe }).map((i) => i.tipo), [FILA.TITULO, FILA.LINEA]);
  assert.deepEqual(filasDeLaTabla({ visibles: [], filas, noSonProductos }).map((i) => i.tipo)[0], FILA.VACIO);
  assert.deepEqual(filasDeLaTabla({ visibles: [], filas }), []);
});

test("releer la base no pisa lo que se está contando", () => {
  assert.deepEqual(
    loQueCambioEnLaBase({ enPantalla: { 1: 3, 2: 5, 3: 1 }, antes: { 1: 6, 2: 5, 3: 1 }, ahora: { 1: 6, 2: 48, 4: 7 } }),
    { 1: 3, 2: 48, 4: 7 },
    "lo contado queda, lo que cambió en la base entra y lo que se fue se saca"
  );
});

test("lo contado sin papel viaja entero, y con papel se guarda igual que antes", () => {
  const base = { pedidoId: 5, recibidos: { 11: 3 }, kgRecibidos: {}, sinFactura: true };
  const contado = { revisadas: { "pedido-11": true, "pedido-12": false, 88: true }, sueltas: { 11: 2 }, fisicas: { 11: 38 }, motivos: { 11: { principal: "FALTANTE", detalle: "" }, 12: undefined } };
  const ida = serializarRecepcionEnCurso({ ...base, ...contado });
  assert.deepEqual(ida.revisadas, { "pedido-11": true });
  assert.deepEqual(deserializarRecepcionEnCurso(JSON.stringify(ida)), {
    ...base, revisadas: { "pedido-11": true }, sueltas: { 11: 2 }, fisicas: { 11: 38 }, motivos: { 11: { principal: "FALTANTE", detalle: "" } },
  });
  assert.deepEqual(serializarRecepcionEnCurso({ ...base, sinFactura: false, revisadas: { 88: true }, sueltas: { 11: 2 } }), { pedidoId: 5, recibidos: { 11: 3 }, kgRecibidos: {} });
});

test("«Con impuestos» se dice solo si son dos números distintos", () => {
  assert.match(textoConImpuestos("37563.68", 46578.96), /^Con impuestos: \$ ?46\.578,96$/);
  assert.equal(textoConImpuestos("100", 100.001), null);
  assert.equal(textoConImpuestos(null, 100), null);
});

test("SunmiTable · `filaCompleta` ocupa todas las columnas, y sin ella la tabla es la de siempre", () => {
  const columnas = [{ clave: "a", titulo: "A" }, { clave: "b", titulo: "B" }];
  const filas = [{ id: 1, a: "uno", b: "dos" }, { id: 2, titulo: "Grupo" }];
  const html = (extra) => renderToStaticMarkup(React.createElement(SunmiTable, { columnas, filas, ...extra }));
  assert.match(html({ filaCompleta: (f) => f.titulo ?? null }), /<td colSpan="2"[^>]*>Grupo<\/td>/i);
  assert.doesNotMatch(html({}), /Grupo|colspan/i);
  assert.equal(html({ filaCompleta: () => null }), html({}));
});
