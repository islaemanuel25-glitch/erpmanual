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
import { loContadoDelCierre } from "@/lib/compras-proveedor/cierreDeRecepcion";
import {
  anotarEnLaBase,
  loGuardado,
  loQueCambioEnLaBase,
  relojDeGuardados,
  sinLoViejo,
} from "@/lib/compras-proveedor/recepcion/loQueCambioEnLaBase";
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

test("a una relectura no se le cree lo que se guardó, o se está guardando, después de que salió", () => {
  const reloj = relojDeGuardados();
  const antesDeTodo = reloj.salir();
  const termino = reloj.guardar(1, ["recibidos"]);
  assert.deepEqual(reloj.despuesDe("recibidos", antesDeTodo), ["1"], "se está guardando");
  const enElMedio = reloj.salir();
  termino(true);
  assert.deepEqual(reloj.despuesDe("recibidos", enElMedio), ["1"], "salió antes de que terminara");
  assert.deepEqual(reloj.despuesDe("sueltas", enElMedio), [], "solo los mapas que se guardaron");
  assert.deepEqual(reloj.despuesDe("recibidos", reloj.salir()), [], "la que sale después trae lo guardado");
  const otra = reloj.salir();
  reloj.guardar(2, ["recibidos"])(false);
  assert.deepEqual(reloj.despuesDe("recibidos", otra), [], "lo que no se pudo guardar no cuenta");

  assert.deepEqual(sinLoViejo({ antes: { 1: 4, 3: 9 }, ahora: { 1: 3, 2: 7, 4: 1 }, guardadas: ["1", "3", "4"] }), { 1: 4, 2: 7, 3: 9 });
});

test("lo que la pantalla guardó queda como lo último que dijo la base", () => {
  const base = { recibidos: { 1: 5 }, sueltas: { 1: 2 }, motivos: {}, costos: { 1: "10.00" } };
  const datos = { cantidadRecibida: "3", unidadesSueltas: null, unidadesFisicas: 36, motivoPrincipal: "FALTANTE", kgRecibidos: null };
  assert.deepEqual(anotarEnLaBase(base, 1, loGuardado(datos)), {
    recibidos: { 1: 3 }, sueltas: {}, fisicas: { 1: 36 }, motivos: { 1: { principal: "FALTANTE", detalle: "" } }, costos: { 1: "10.00" },
  });
  assert.deepEqual(base.recibidos, { 1: 5 }, "no cambia lo que recibe");
  assert.deepEqual(loGuardado({ cantidadRecibida: 2 }), { recibidos: 2 }, "solo lo que se mandó");
});

test("lo que cada línea lleva al cierre: el conteo si alguien contó; si no, el papel", () => {
  const fila = (extra = {}) => ({ lineaId: 1, pedidoDetalleId: 7, cantidad: 5, unidadPedido: "BULTO", factorPack: 12, unidad: { unidad: "POR_BULTO", unidadesPorFacturada: 12 }, revisada: true, ...extra });
  const ir = (filas, extra) => loContadoDelCierre({ filas, recibidos: { 7: 3 }, sueltas: {}, fisicas: { 7: 36 }, kgRecibidos: { 7: 33.5 }, ...extra });
  assert.deepEqual(ir([fila()]), { contados: { 7: 3 }, sueltas: {}, fisicas: { 7: 36 }, kgRecibidos: { 7: 33.5 }, motivos: {} });
  // Los kilos siguen la misma regla (2027-01-01): quedaban los pesados con las piezas del papel.
  const delPapel = { contados: {}, sueltas: {}, fisicas: { 7: 60 }, kgRecibidos: {}, motivos: {} };
  assert.deepEqual(ir([fila({ revisada: false })]), delPapel, "desmarcado");
  assert.deepEqual(ir([fila()], { comoElPapel: { 7: true } }), delPapel, "«Coincide»");
  assert.deepEqual(ir([fila()], { porDefecto: { 7: 3 } }), delPapel, "lo pedido no es un conteo");
  assert.deepEqual(ir([fila(), fila({ lineaId: 2 })], { comoElPapel: { 7: true } }).fisicas, { 7: 120 }, "dos renglones, la suma");
  assert.deepEqual(ir([fila(), fila({ lineaId: 2, noVino: true })], { comoElPapel: { 7: true } }).fisicas, { 7: 60 }, "sin el que no vino");
  assert.deepEqual(ir([fila({ sinPapel: true, revisada: false })]).contados, { 7: 3 }, "sin papel, lo de la pantalla");
  assert.deepEqual(ir([]).contados, { 7: 3 }, "las que no están en ninguna boleta quedan igual");
  assert.deepEqual([ir([fila({ sinPapel: true, revisada: false })]), ir([])].map((r) => r.kgRecibidos), [{ 7: 33.5 }, { 7: 33.5 }], "y sus kilos");
  // Lo que se factura en kilos se puede pesar sin contar piezas: es un conteo.
  const enKilos = (revisada, extra) => ir([fila({ cantidadEnKilos: true, revisada })], { recibidos: {}, fisicas: {}, ...extra }).kgRecibidos;
  assert.deepEqual([enKilos(true), enKilos(false), enKilos(true, { comoElPapel: { 7: true } })], [{ 7: 33.5 }, {}, {}]);
});

test("el motivo viaja con lo contado, y va en null si la línea no la contó nadie", () => {
  const falto = { principal: "Faltante", detalle: "" };
  const fila = (extra = {}) => ({ lineaId: 1, pedidoDetalleId: 7, cantidad: 5, unidadPedido: "BULTO", factorPack: 12, revisada: true, ...extra });
  const ir = (filas, extra) => loContadoDelCierre({ filas, recibidos: { 7: 3 }, motivos: { 7: falto }, ...extra }).motivos[7];
  assert.equal(ir([fila()]), falto, "contado");
  for (const [que, filas, extra] of [
    ["desmarcado", [fila({ revisada: false })]],
    ["«Coincide»", [fila()], { comoElPapel: { 7: true } }],
    ["lo pedido", [fila()], { porDefecto: { 7: 3 } }],
    ["facturado en kilos, desmarcado", [fila({ cantidadEnKilos: true, revisada: false })], { recibidos: {}, kgRecibidos: { 7: 33.5 } }],
    ["uno no vino y el otro sin contar", [fila({ revisada: false }), fila({ lineaId: 2, revisada: false, noVino: true })]],
  ]) assert.equal(ir(filas, extra), null, que);
  // Pesado sin contar piezas es un conteo; «No vino» y sin papel, como estaban.
  assert.equal(ir([fila({ cantidadEnKilos: true })], { recibidos: {}, kgRecibidos: { 7: 33.5 } }), falto, "pesado sin piezas");
  assert.equal(ir([fila({ revisada: false, noVino: true })]), falto, "no vino");
  assert.equal(ir([fila({ revisada: false, sinPapel: true })]), falto, "sin papel");
  assert.equal(ir([]), falto, "en ninguna boleta");
});

test("«Coincide» queda en la pestaña solo si hay alguno, y un dato roto no lo prende", () => {
  const base = { pedidoId: 5, recibidos: { 11: 5 }, kilosCargados: {} };
  const vuelta = { pedidoId: 5, recibidos: { 11: 5 }, kgRecibidos: {} };
  assert.deepEqual(serializarRecepcionEnCurso({ ...vuelta, comoElPapel: { 11: false } }), base);
  const ida = serializarRecepcionEnCurso({ ...vuelta, comoElPapel: { 11: true, 12: false } });
  assert.deepEqual(ida, { ...base, comoElPapel: { 11: true } });
  assert.deepEqual(deserializarRecepcionEnCurso(JSON.stringify(ida)), { ...vuelta, comoElPapel: { 11: true } });
  assert.deepEqual(deserializarRecepcionEnCurso(JSON.stringify({ ...base, comoElPapel: { x: true, 11: "si" } })), vuelta);
  // Los kilos de una pestaña de antes del 2026-12-31 podían ser estimados.
  assert.deepEqual(deserializarRecepcionEnCurso(JSON.stringify({ ...vuelta, kgRecibidos: { 11: 20 } })), vuelta);
  const pesado = { ...vuelta, kgRecibidos: { 11: 20 } };
  assert.deepEqual(deserializarRecepcionEnCurso(JSON.stringify(serializarRecepcionEnCurso(pesado))), pesado);
});

test("lo contado sin papel viaja entero, y con papel se guarda igual que antes", () => {
  const base = { pedidoId: 5, recibidos: { 11: 3 }, kgRecibidos: {}, sinFactura: true };
  const contado = { revisadas: { "pedido-11": true, "pedido-12": false, 88: true }, sueltas: { 11: 2 }, fisicas: { 11: 38 }, motivos: { 11: { principal: "FALTANTE", detalle: "" }, 12: undefined } };
  const ida = serializarRecepcionEnCurso({ ...base, ...contado });
  assert.deepEqual(ida.revisadas, { "pedido-11": true });
  assert.deepEqual(deserializarRecepcionEnCurso(JSON.stringify(ida)), {
    ...base, revisadas: { "pedido-11": true }, sueltas: { 11: 2 }, fisicas: { 11: 38 }, motivos: { 11: { principal: "FALTANTE", detalle: "" } },
  });
  assert.deepEqual(serializarRecepcionEnCurso({ ...base, sinFactura: false, revisadas: { 88: true }, sueltas: { 11: 2 } }), { pedidoId: 5, recibidos: { 11: 3 }, kilosCargados: {} });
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
