// EL CATÁLOGO DEL PROVEEDOR: las piezas puras (2026-12-07).
//
//   node --import ./scripts/alias-loader.mjs --test lib/productos/catalogoDelProveedor.test.mjs
//
// Lo que hace contra Postgres —el universo, la visibilidad, los precios iguales
// a ver_producto, la paginación y que no escribe— está en
// `scripts/pruebas-db/mcpCatalogoProveedor.mjs`. Acá, lo que se decide sin base:
// la forma sin prefijo que reconoce el motor, qué es código y qué descripción,
// y las páginas.
//
// Los códigos son los de Arcor que están anotados en el motor
// (`conciliarLista.js`): 1001999 ↔ 1999, 1012631 ↔ 12631, y el par Palito /
// Rocklets que comparte "4266".

import { test } from "node:test";
import assert from "node:assert/strict";

import { codigosDelProducto, paginacion, TAMANIO_PAGINA_MAXIMO, TAMANIO_PAGINA_POR_DEFECTO } from "./catalogoDelProveedor.js";
import { formasSinPrefijo, indexarCodigosProveedor, macheePorCodigo } from "../proveedores/listas/conciliarLista.js";
import { claveDeAlias } from "../proveedores/identidad/servicioIdentidad.js";

const vinculo = (productoBaseId, codigoInterno, extra = {}) => ({ productoBaseId, codigoInterno, activo: true, ...extra });

test("la forma sin prefijo es la que el motor reconoce, y vuelve al mismo producto", () => {
  const vinculos = [vinculo(1, "1001999"), vinculo(2, "1012631"), vinculo(3, "100099")];
  const indice = indexarCodigosProveedor(vinculos);
  assert.deepEqual(formasSinPrefijo(indice, "1001999", 1), [{ codigo: "1999", vinculaSolo: true }]);
  assert.deepEqual(formasSinPrefijo(indice, "1012631", 2), [{ codigo: "12631", vinculaSolo: true }]);
  // Con ceros delante, tal cual: "0099" machea por terminación y "99" no (menos de 4 dígitos).
  assert.deepEqual(formasSinPrefijo(indice, "100099", 3), [{ codigo: "0099", vinculaSolo: true }]);
  // Y cada forma, preguntada al motor, da ese producto: no hay una regla aparte.
  for (const [codigo, id] of [["1999", 1], ["12631", 2], ["0099", 3]]) {
    assert.deepEqual(macheePorCodigo(indice, { codigoCrudo: codigo }).candidatos.map((c) => c.productoBaseId), [id], codigo);
  }
});

test("sin forma corta: un código de barras, uno sin prefijo de Arcor, uno no numérico", () => {
  const indice = indexarCodigosProveedor([vinculo(1, "7790580123456"), vinculo(2, "552631"), vinculo(3, "KIL483")]);
  assert.deepEqual(formasSinPrefijo(indice, "7790580123456", 1), []);
  assert.deepEqual(formasSinPrefijo(indice, "552631", 2), []);
  assert.deepEqual(formasSinPrefijo(indice, "KIL483", 3), []);
});

test("si la forma corta también es de otro producto, se dice que no vincula sola", () => {
  // 1001999 sin "100" y 101999 sin "10" son los dos 1999: el motor pregunta.
  const indice = indexarCodigosProveedor([vinculo(1, "1001999"), vinculo(2, "101999")]);
  assert.deepEqual(formasSinPrefijo(indice, "1001999", 1), [{ codigo: "1999", vinculaSolo: false }]);
  assert.deepEqual(formasSinPrefijo(indice, "101999", 2), [{ codigo: "1999", vinculaSolo: false }]);
});

test("un vínculo dado de baja no da forma corta: el motor no lo usa", () => {
  const indice = indexarCodigosProveedor([vinculo(1, "1001999", { activo: false })]);
  assert.deepEqual(formasSinPrefijo(indice, "1001999", 1), []);
});

test("códigos y descripciones: el alias de texto no es código, el surtido va marcado", () => {
  const vinculos = [
    vinculo(7, "1004266", { descripcionProveedor: "CARAMELO X 100" }),
    vinculo(7, claveDeAlias("CARAMELO MASTICABLE"), { descripcionProveedor: "CARAMELO MASTICABLE" }),
    vinculo(8, "1001999"),
  ];
  const surtidos = [
    { codigoInterno: "1020000", candidatos: [7, 9], descripcionNormalizada: "mogul surtido" },
    { codigoInterno: claveDeAlias("SKYY SABORIZADOS"), candidatos: [7], descripcionNormalizada: "skyy saborizados" },
  ];
  const nombres = { 7: "Caramelos", 9: "Mogul" };
  const r = codigosDelProducto(7, { vinculos, surtidos, indice: indexarCodigosProveedor(vinculos), nombreDe: (id) => nombres[id] ?? null });
  assert.deepEqual(r.codigosProveedor, [
    { codigo: "1004266", formasSinPrefijo: [{ codigo: "4266", vinculaSolo: true }], surtido: false },
    { codigo: "1020000", formasSinPrefijo: [], surtido: true, variedades: [{ id: 7, nombre: "Caramelos" }, { id: 9, nombre: "Mogul" }] },
  ]);
  assert.deepEqual(r.descripcionesProveedor, [
    { descripcion: "CARAMELO X 100" },
    { descripcion: "CARAMELO MASTICABLE" },
    { descripcion: "skyy saborizados", surtido: true, variedades: [{ id: 7, nombre: "Caramelos" }] },
  ]);
  // Los de otro producto no entran, y una variedad que esta ubicación no ve no se nombra.
  const ocho = codigosDelProducto(8, { vinculos, surtidos, indice: indexarCodigosProveedor(vinculos), nombreDe: () => null });
  assert.deepEqual(ocho.codigosProveedor.map((x) => x.codigo), ["1001999"]);
  const sinNombres = codigosDelProducto(9, { vinculos, surtidos, indice: indexarCodigosProveedor(vinculos), nombreDe: (id) => (id === 9 ? "Mogul" : null) });
  assert.deepEqual(sinNombres.codigosProveedor[0].variedades, [{ id: 9, nombre: "Mogul" }]);
});

test("las páginas: desde 1, y el tamaño entre 1 y el techo", () => {
  assert.equal(TAMANIO_PAGINA_MAXIMO, 200);
  assert.deepEqual(paginacion({}), { pagina: 1, tamanioPagina: TAMANIO_PAGINA_POR_DEFECTO });
  assert.deepEqual(paginacion({ pagina: "3", tamanioPagina: "200" }), { pagina: 3, tamanioPagina: 200 });
  assert.deepEqual(paginacion({ pagina: 0, tamanioPagina: 500 }), { pagina: 1, tamanioPagina: 200 });
  assert.deepEqual(paginacion({ pagina: -2, tamanioPagina: 0 }), { pagina: 1, tamanioPagina: TAMANIO_PAGINA_POR_DEFECTO });
});
