// LA LISTA DE PRECIOS QUE LEYÓ LA IA DEL CLIENTE ENTRA AL MISMO PROCESAMIENTO
// QUE UN ARCHIVO, SIN QUE EL ERP LLAME A NINGUNA IA.
//
//   node --import ./scripts/alias-loader.mjs --test lib/proveedores/listas/listaDelChat.test.mjs
//
// Lo que se afirma acá es lo puro: cómo se arma la tabla con los renglones, que
// ninguna ruta trata los surtidos por su cuenta (los trata el motor para las
// dos: `surtidosEnLaLista.test.mjs`), que un renglón descartado conserva su
// número, la identidad de la lista, y que ni la ruta `desde-datos` ni lo que
// procesa la lista importan algo que llame a un modelo. Lo que se ejerce contra
// Postgres —que la previsualización no sale a la red, y que la lista del chat
// concilia igual que el mismo papel subido como archivo— lo ejercía
// scripts/mcp/probarMcpContraBase.mjs, borrado el 2026-12-10 porque no corría
// en `test:db` ni en CI.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import {
  COLUMNAS_DEL_CHAT,
  tablaDelChat,
  leerListaDelChat,
  hashDeLaListaDelChat,
  nombreDeLaListaDelChat,
} from "./listaDelChat.js";

test("LA TABLA TIENE LAS SEIS COLUMNAS, Y LA QUE NINGÚN RENGLÓN TRAE QUEDA SIN ASIGNAR, COMO EN UN ARCHIVO SIN ESA COLUMNA", () => {
  const { tabla, mapeo } = tablaDelChat([
    { codigoProveedor: "A100", descripcion: "ACEITE 900", precio: 1050 },
    { codigoProveedor: "B200", descripcion: "ARROZ 1KG", precio: 800, presentacion: "10x1" },
  ]);
  assert.deepEqual(mapeo, { codigo: 0, codigoBarra: null, descripcion: 2, cantidad: null, descuento: null, precios: [COLUMNAS_DEL_CHAT.PRECIO] });
  assert.deepEqual(tabla.filas.map((f) => f.y), [1, 2], "el renglón del chat, desde 1");
  assert.deepEqual(tabla.filas[1].valores, ["B200", "", "ARROZ 1KG", "", "10x1", 800]);
  // Con unidades por bulto en algún renglón, la columna se asigna.
  assert.equal(tablaDelChat([{ descripcion: "X", precio: 1, unidadesPorBulto: 12 }]).mapeo.cantidad, COLUMNAS_DEL_CHAT.UNIDADES);
});

test("LAS FILAS SALEN DEL LECTOR GENÉRICO, CON EL PRECIO PUESTO Y ATADAS AL RENGLÓN DEL CHAT; UN DESCARTE CONSERVA SU RENGLÓN; UN SURTIDO ENTRA COMO CUALQUIERA", () => {
  const renglones = [
    { codigoProveedor: "A100", descripcion: "ACEITE 900", precio: 1050 },
    // Un surtido del proveedor entra como un renglón más: lo trata el motor,
    // igual que en un archivo (`surtidosEnLaLista.test.mjs`).
    { codigoProveedor: "SKY1", descripcion: "CHICLE SURTIDO", precio: 900 },
    // Sin código en una lista con códigos: el lector genérico lo descarta, igual que en un archivo.
    { codigoBarra: "7790000000017", descripcion: "SIN CODIGO", precio: 500 },
    { codigoProveedor: "B200", descripcion: "ARROZ 1KG", precio: 800 },
  ];
  const l = leerListaDelChat(renglones);
  assert.deepEqual(l.filas.map((f) => [f.filaExcel, f.codigoCrudo, f.precioConIva]), [[1, "A100", 1050], [2, "SKY1", 900], [3, "B200", 800]]);
  assert.deepEqual([...l.renglonDeLaFila], [[1, 1], [2, 2], [3, 4]], "la fila 3 es el renglón 4 del papel, no el 3");
  assert.deepEqual(l.descartadas.map((d) => [d.renglon, d.motivo]), [[3, "SIN_CODIGO"]]);
});

test("LA IDENTIDAD DE LA LISTA ES LA FECHA Y LOS RENGLONES: LA MISMA LISTA DA EL MISMO HASH, Y NO CHOCA CON EL DE UN ARCHIVO", () => {
  const renglones = [{ codigoProveedor: "A100", descripcion: "ACEITE 900", precio: 1050 }];
  const h = hashDeLaListaDelChat({ fecha: "2026-12-05", renglones });
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.equal(hashDeLaListaDelChat({ fecha: "2026-12-05", renglones: [{ precio: 1050, descripcion: "ACEITE 900", codigoProveedor: "A100" }] }), h, "el orden de las claves no cambia la lista");
  assert.notEqual(hashDeLaListaDelChat({ fecha: "2026-12-06", renglones }), h);
  assert.notEqual(hashDeLaListaDelChat({ fecha: "2026-12-05", renglones: [{ ...renglones[0], precio: 1051 }] }), h);
  assert.equal(nombreDeLaListaDelChat("2026-12-05"), "Lista del 2026-12-05 leída por el chat");
});

// ── SIN IA EN EL ERP ───────────────────────────────────────────────────────

const sinComentarios = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
const leer = (ruta) => sinComentarios(fs.readFileSync(new URL(`../../../${ruta}`, import.meta.url), "utf8"));
const importsDe = (ruta) =>
  leer(ruta)
    .split("\n")
    .filter((l) => /^\s*import\b|from\s+"/.test(l))
    .join("\n");

// Lo que llama a un modelo, directa o indirectamente: la misma lista que
// `desdeDatosSinGemini.test.mjs`, más los clientes de los proveedores de IA.
const LLAMAN_A_UN_MODELO = [/comprobante\/lector/, /razonarRenglones/, /lib\/ia\//, /gemini/i, /groq/i, /anthropic/i, /openai/i, /generative-?ai/i];

test("LA RUTA DESDE-DATOS Y LO QUE PROCESA LA LISTA NO IMPORTAN NADA QUE LLAME A UN MODELO", () => {
  for (const archivo of [
    "app/api/proveedores/listas/desde-datos/route.js",
    "lib/proveedores/listas/listaDelChat.js",
    "lib/proveedores/listas/procesarListaLeida.js",
    "lib/mcp/listaDePreciosDelChat.js",
  ]) {
    const imports = importsDe(archivo);
    assert.ok(imports.length > 0, `${archivo} sin imports: el candado no estaría mirando nada`);
    for (const patron of LLAMAN_A_UN_MODELO) assert.doesNotMatch(imports, patron, `${archivo} importa ${patron}`);
  }
});

test("LA LISTA DEL CHAT Y LA DEL ARCHIVO ENTRAN AL MISMO PROCESAMIENTO, Y NINGUNA DE LAS DOS RUTAS TRATA LOS SURTIDOS POR SU CUENTA", () => {
  const desdeDatos = leer("app/api/proveedores/listas/desde-datos/route.js");
  const importar = leer("app/api/proveedores/listas/importar/route.js");
  for (const ruta of [desdeDatos, importar]) assert.match(ruta, /await procesarListaLeida\(\{/);
  // La del chat no pasa por el lector de archivos: entra sin `generico`, con todos los renglones.
  assert.match(desdeDatos, /procesarListaLeida\(\{[\s\S]*generico: null/);
  assert.match(desdeDatos, /leerListaDelChat\(renglones\)/);
  // La del archivo sigue con su lector genérico, como antes.
  assert.match(importar, /leerArchivoGenerico\(\{/);
  // El surtido lo trata `procesarListaLeida` para las dos: una ruta que lo
  // separara aparte volvería a tener dos reglas.
  for (const ruta of [desdeDatos, importar]) assert.doesNotMatch(ruta, /urtido/);
});
