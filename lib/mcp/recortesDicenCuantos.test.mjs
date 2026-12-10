// CANDADO: NINGUNA HERRAMIENTA DEL MCP CORTA UNA LISTA SIN DECIR CUÁNTOS
// QUEDARON AFUERA (2026-12-10).
//
// Por qué existe: en el ERP de pruebas, deshacer_conteo masivo y terminar un
// control cortaban en 1000 elementos sin avisar, con 1.654 puestos en cero. El
// relevamiento de esa tanda encontró quince lugares más con la misma forma: el
// buscador del Control mirando solo su primera página de 25 (un productoId de
// la segunda decía "no aparece"), las ubicaciones cortadas en 30, el catálogo
// del proveedor en 1000, los candidatos del POS, de clientes y de proveedores
// en 10 o en 20, los pendientes de una lista sin candidatos del 31 en adelante.
// La regla: o pagina, o dice que recortó y cuántos quedaron afuera.
//
// Cómo mira, porque un candado que busca texto tiene que decir qué texto:
//
//   · El universo son los `.js` de `lib/mcp/` —enumerados con `git ls-files
//     --cached --others --exclude-standard`, así un archivo nuevo sin commitear
//     también entra (regla 10)—, sin los candados.
//   · Un CORTE es `.slice(0, CONSTANTE)` con la constante en mayúsculas, o un
//     `take:` con un número o una constante: los cortes de texto (`slice(0, 32)`
//     de un hash, `slice(0, 10)` de una fecha) llevan un número y no son listas.
//   · Cada corte tiene que tener cerca —5 renglones antes, 15 después, sin los
//     comentarios— una de las maneras de decirlo: `textoDeRecorte`,
//     `datosDeRecorte`, `afuera` o `recorte`. Si no, rojo con el archivo y el
//     renglón.
//
// Qué NO mira: los cortes de las rutas de `app/api` y de `lib/` fuera de
// `lib/mcp/` que una herramienta llama por adentro. Esos se relevaron a mano
// esta tanda y cada uno devuelve ahora su total; un corte nuevo ahí no lo ve
// este candado.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const { textoDeRecorte, datosDeRecorte } = await import("./recorte.js");

const archivosDelMcp = () =>
  execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "lib/mcp/*.js"], { encoding: "utf8" })
    .split("\n")
    .filter((a) => a && !a.endsWith(".test.js"));

const sinComentarios = (src) => src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");

const CORTE = /\.slice\(0,\s*[A-Z][A-Z0-9_]*\)|\btake:\s*(?:\d+|[A-Z][A-Z0-9_]*)\b/;
const LO_DICE = /textoDeRecorte|datosDeRecorte|afuera|recorte/i;

/** Los cortes que no dicen cuántos quedaron afuera: [{ archivo, renglon, texto }]. */
export function cortesMudos(leer, archivos) {
  const mudos = [];
  for (const archivo of archivos) {
    const renglones = sinComentarios(leer(archivo)).split("\n");
    renglones.forEach((r, i) => {
      if (!CORTE.test(r)) return;
      const cerca = renglones.slice(Math.max(0, i - 5), i + 16).join("\n");
      if (!LO_DICE.test(cerca)) mudos.push({ archivo, renglon: i + 1, texto: r.trim() });
    });
  }
  return mudos;
}

const leer = (a) => readFileSync(a, "utf8");

test("ningún corte de una lista en lib/mcp se calla cuántos quedaron afuera", () => {
  const archivos = archivosDelMcp();
  assert.ok(archivos.length > 20, `enumeró ${archivos.length} archivos: el universo está mal`);
  assert.deepEqual(cortesMudos(leer, archivos), []);
});

test("el censo encuentra los cortes que hay: no mira el lugar equivocado", () => {
  // Los conocidos, por su constante: si un día no los encuentra, el patrón dejó de ver.
  const todos = archivosDelMcp().flatMap((a) => sinComentarios(leer(a)).split("\n").filter((r) => CORTE.test(r)).map((r) => r.trim()));
  for (const constante of ["CANDIDATOS_DEL_CONTEO", "MAX_UBICACIONES", "CANDIDATOS_POR_RENGLON", "CANDIDATOS_DEL_PEDIDO_PROVEEDOR", "CANDIDATOS_POR_PENDIENTE", "MAX_CANDIDATOS"]) {
    assert.ok(todos.some((r) => r.includes(constante)), `no encontró el corte de ${constante}`);
  }
});

test("contraprueba: un corte nuevo sin aviso, en un archivo sin commitear, se pone rojo", () => {
  const nuevo = "lib/mcp/herramientaNueva.js";
  const fuente = "export function candidatos(items) {\n  return items.slice(0, MAX_NUEVOS).map((x) => x.id);\n}\n";
  const mudos = cortesMudos((a) => (a === nuevo ? fuente : leer(a)), [...archivosDelMcp(), nuevo]);
  assert.deepEqual(mudos.map((m) => [m.archivo, m.renglon]), [[nuevo, 2]]);
});

test("contraprueba: sacarle el aviso a uno real lo pone rojo, y un comentario no lo salva", () => {
  const archivo = "lib/mcp/conteoDelChat.js";
  const real = leer(archivo);
  assert.ok(real.includes("textoDeRecorte(hay, candidatos.length"), "el aviso del conteo cambió de forma: reescribir la contraprueba");
  const roto = real
    .replace(/const sobreLosCandidatos = textoDeRecorte\(hay, candidatos\.length, \{ que: "productos" \}\);/, 'const sobreLosCandidatos = ""; // acá iba el recorte')
    .replace(/\/\/[^\n]*(afuera|recorte)[^\n]*/gi, "//")
    .replace(/(Los candidatos son los más parecidos: si hay más, se dice cuántos quedaron afuera\.)/, "");
  const mudos = cortesMudos((a) => (a === archivo ? roto : leer(a)), [archivo]);
  assert.equal(mudos.length, 1, JSON.stringify(mudos));
  assert.match(mudos[0].texto, /CANDIDATOS_DEL_CONTEO/);
});

// ── LOS AVISOS EN CADA PIEZA, CON LA FORMA DE LO QUE DEVUELVEN LAS RUTAS ────
// Los items son los del buscador de la caja (`productoBaseId`, `nombre`,
// `codigoBarra`) y de clientes (`id`, `nombre`, `documento`); `coincidencias` y
// `total` son los campos que esas rutas devuelven desde esta tanda.

const { productoDelPos, clienteDelTexto, productoDelRenglon } = await import("./herramientasEscritura.js");
const { conUbicacionesAfuera, conLoQueQuedoAfuera, coincidenciasDeLaBusqueda, MAX_UBICACIONES } = await import("./herramientas.js");
const { productoDeLaBusqueda } = await import("./historialDelChat.js");
const { productoDelControl } = await import("./conteoDelChat.js");
const { recorteDeMisCajas } = await import("./cajaDelChat.js");

const delPos = (n) => Array.from({ length: n }, (_, i) => ({ productoBaseId: 100 + i, nombre: `Alfajor ${i}`, codigoBarra: `77${i}` }));

test("el buscador de la caja: dice cuántos coincidían y que el productoId pudo quedar afuera de los 10", () => {
  const p = productoDelPos({ texto: "alfajor" }, delPos(10), { coincidencias: 37 });
  assert.match(p.pendiente, /coincide con 37 productos del POS/);
  assert.match(p.pendiente, /quedaron afuera 27/);
  const otro = productoDelPos({ texto: "alfajor", productoId: 999 }, delPos(10), { coincidencias: 37 });
  assert.match(otro.pendiente, /trae los 10 más parecidos de 37/);
  // Sin recorte, nada se agrega.
  assert.doesNotMatch(productoDelPos({ texto: "alfajor" }, delPos(3), { coincidencias: 3 }).pendiente, /afuera/);
});

test("los clientes del POS: los 20 de la ruta no son todos, y lo dice", () => {
  const items = Array.from({ length: 20 }, (_, i) => ({ id: i + 1, nombre: `Cliente ${i}`, documento: null }));
  const c = clienteDelTexto("cliente", items, { total: 45 });
  assert.match(c.pendiente, /coincide con 45 clientes/);
  assert.match(c.pendiente, /van los 10 más parecidos y quedaron afuera 35/);
});

test("el catálogo del pedido al depósito: el productoId que no estaba entre los 100 mirados lo dice", () => {
  const items = Array.from({ length: 100 }, (_, i) => ({ baseId: i + 1, nombre: `Galleta ${i}`, codigoBarra: null, sku: null }));
  const p = productoDelRenglon({ texto: "galleta", productoId: 5000 }, { items, total: 340 });
  assert.match(p.pendiente, /Se miraron 100 de los 340 resultados/);
  assert.match(productoDelRenglon({ texto: "galleta" }, { items, total: 340 }).pendiente, /quedaron afuera 330/);
});

test("el historial de un producto: los candidatos dicen cuántos coincidían", () => {
  const items = Array.from({ length: 12 }, (_, i) => ({ productoBaseId: i + 1, nombre: `Yerba ${i}`, codigoBarra: null }));
  const r = productoDeLaBusqueda(items, "yerba", { coincidencias: 54 });
  assert.equal(r.status, 409);
  assert.match(r.error, /Hay 54 productos: van los 10 más parecidos y quedaron afuera 44/);
});

test("el Control: con el total real, el productoId no encontrado dice cuántos se miraron", () => {
  const items = Array.from({ length: 25 }, (_, i) => ({ id: i + 1, baseId: i + 1, nombre: `Arroz ${i}`, codigoBarra: null, unidad_medida: "unidad", factor_pack: 1 }));
  const p = productoDelControl({ texto: "arroz", productoId: 9999 }, items, { total: 1200 });
  assert.match(p.pendiente, /Se miraron 25 de los 1200 resultados/);
  assert.match(productoDelControl({ texto: "arroz" }, items, { total: 1200 }).pendiente, /coincide con 1200 productos.*quedaron afuera 1190/);
});

test("sin local: las ubicaciones del tope para arriba se nombran, y las búsquedas dicen cuántos coincidían", () => {
  const afuera = [{ localId: 31, ubicacion: "Sucursal 31" }];
  const d = conUbicacionesAfuera({ ok: true, items: [] }, afuera);
  assert.deepEqual(d.ubicacionesSinMirar, { cantidad: 1, aviso: `Se miraron las primeras ${MAX_UBICACIONES} ubicaciones y quedaron afuera 1: para esas, pasá su localId.`, ubicaciones: afuera });
  assert.deepEqual(conUbicacionesAfuera({ ok: true }, []), { ok: true });
  assert.equal(coincidenciasDeLaBusqueda([{ coincidencias: 14, items: [] }, { items: [1, 2] }]), 14);
  assert.equal(conLoQueQuedoAfuera({ ok: true }, 14, 10).recorte.quedaronAfuera, 4);
  assert.equal(conLoQueQuedoAfuera({ ok: true }, 10, 10).recorte, undefined);
});

test("las cajas de un cajero: las más viejas que el tope se dicen", () => {
  assert.equal(recorteDeMisCajas({ totalDeCajas: 30, cajasMostradas: 30 }), null);
  assert.deepEqual(recorteDeMisCajas({ totalDeCajas: 42, cajasMostradas: 30 }), {
    mostradas: 30,
    quedaronAfuera: 12,
    aviso: "Se miraron tus 30 cajas más nuevas de 42: quedaron afuera 12 más viejas, y un período anterior a ésas vuelve vacío por eso.",
  });
});

test("el texto del recorte: cuántos hay, cuántos van y cuántos quedaron afuera; nada si no se recortó", () => {
  assert.equal(textoDeRecorte(1000, 10, { que: "productos" }), " Hay 1000 productos: van los 10 más parecidos y quedaron afuera 990; con un texto más preciso o el código se achica la lista.");
  assert.equal(textoDeRecorte(10, 10), "");
  assert.equal(textoDeRecorte(3, 10), "");
  assert.equal(textoDeRecorte(25, 20, { que: "productos vendidos", cuales: "primeros de cada lista", consejo: "" }), " Hay 25 productos vendidos: van los 20 primeros de cada lista y quedaron afuera 5.");
  assert.deepEqual(datosDeRecorte(30, 20, { que: "clientes" }), { coincidencias: 30, mostrados: 20, quedaronAfuera: 10, aviso: "Hay 30 clientes: van los 20 más parecidos y quedaron afuera 10; con un texto más preciso o el código se achica la lista." });
  assert.equal(datosDeRecorte(20, 20), null);
});
