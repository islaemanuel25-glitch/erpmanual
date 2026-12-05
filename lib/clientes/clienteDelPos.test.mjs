// lib/clientes/clienteDelPos.test.mjs
//
// "ELEGIR CLIENTE" ENCUENTRA UN LOCAL PROPIO POR EL NOMBRE DEL LOCAL.
//
// El caso de producción (2026-12-05): desde el chat no se podía dejar una venta
// en espera a nombre de "mini el 7". En Clientes ese local se llama
// "Minimarket7" (`Cliente.localVinculadoId` → Local "mini el 7"), y la búsqueda
// —la misma de la caja y del chat, `/api/clientes/buscar`— solo miraba nombre,
// documento, teléfono y email del cliente: "mini el 7" no traía nada y la
// herramienta contestaba "No encontré el cliente".
//
// Las filas son las cuatro de producción que representan un local propio, con
// la forma que devuelve la ruta (`INCLUDE_CLIENTE_DEL_POS`: el local con id,
// nombre y activo). La consulta de Prisma se corrió contra la base de
// producción, solo lectura: "mini el 7" → Minimarket7 con el filtro nuevo,
// nada con el viejo. Acá se evalúa el mismo `OR` sobre esas filas con un
// intérprete mínimo de los operadores que usa (`contains`, `mode`, y el
// filtro sobre la relación), para que el candado mire lo que la base haría.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { textoDeClientesDelPos } from "./clienteDelPos.js";

const { clienteDelTexto } = await import("../mcp/herramientasEscritura.js");
const { HERRAMIENTAS_ESCRITURA } = await import("../mcp/herramientasEscritura.js");

const local = (id, nombre) => ({ id, nombre, activo: true });
const CLIENTES_DE_LOCALES_PROPIOS = [
  { id: 1, nombre: "Minimarket7", documento: null, telefono: null, email: null, localVinculadoId: 2, localVinculado: local(2, "mini el 7") },
  { id: 2, nombre: "Minimarket casiano", documento: null, telefono: null, email: null, localVinculadoId: 4, localVinculado: local(4, "Casiano casas") },
  { id: 3, nombre: "Minimarket unidas", documento: null, telefono: null, email: null, localVinculadoId: 5, localVinculado: local(5, "Mini unidas") },
  { id: 5, nombre: "Minimarket ayala", documento: null, telefono: null, email: null, localVinculadoId: 3, localVinculado: local(3, "Minimarket ayala") },
];

/** Una condición de Prisma sobre una fila: `contains` (con `mode`) o un filtro sobre una relación. */
function cumple(fila, condicion) {
  return Object.entries(condicion).every(([campo, filtro]) => {
    const valor = fila?.[campo];
    if (filtro && typeof filtro === "object" && "contains" in filtro) {
      if (valor == null) return false;
      const ins = filtro.mode === "insensitive";
      return (ins ? String(valor).toLowerCase() : String(valor)).includes(ins ? filtro.contains.toLowerCase() : filtro.contains);
    }
    if (filtro && typeof filtro === "object") return valor != null && cumple(valor, filtro);
    throw new Error(`operador no previsto en el candado: ${campo}`);
  });
}

const buscar = (q, filas = CLIENTES_DE_LOCALES_PROPIOS) => filas.filter((f) => textoDeClientesDelPos(q).some((c) => cumple(f, c)));

test("buscar un local propio por el nombre del LOCAL trae su cliente, y el chat lo toma", () => {
  const items = buscar("mini el 7");
  assert.deepEqual(items.map((c) => c.id), [1]);
  assert.equal(clienteDelTexto("mini el 7", items).cliente?.nombre, "Minimarket7");
  assert.deepEqual(buscar("Mini unidas").map((c) => c.id), [3]);
});

test("lo que ya encontraba lo sigue encontrando: nombre del cliente, y sin distinguir mayúsculas", () => {
  assert.deepEqual(buscar("minimarket7").map((c) => c.id), [1]);
  assert.deepEqual(buscar("CASIANO").map((c) => c.id), [2]);
  assert.deepEqual(buscar("Minimarket").map((c) => c.id), [1, 2, 3, 5]);
});

test("varios resultados: el nombre exacto del local decide; si no, vuelven candidatos con su local", () => {
  const todos = buscar("mini");
  assert.equal(todos.length, 4);
  assert.equal(clienteDelTexto("Casiano casas", todos).cliente?.id, 2);
  const ambiguo = clienteDelTexto("mini", todos);
  assert.equal(ambiguo.cliente, undefined);
  assert.equal(ambiguo.candidatos.find((c) => c.clienteId === 1).localPropio, "mini el 7");
});

test("la ruta de 'Elegir cliente' usa ese mismo texto, y el chat la usa a ella", () => {
  const sinComentarios = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  const ruta = sinComentarios(readFileSync(new URL("../../app/api/clientes/buscar/route.js", import.meta.url), "utf8"));
  assert.match(ruta, /OR:\s*textoDeClientesDelPos\(q\)/);
  const mcp = sinComentarios(readFileSync(new URL("../mcp/herramientasEscritura.js", import.meta.url), "utf8"));
  // Una sola llamada, en la pieza que comparten armar_carrito_pos y
  // editar_venta_en_espera (2026-12-05): las dos buscan como "Elegir cliente".
  assert.equal(mcp.match(/rutaClientesBuscar, "\/api\/clientes\/buscar"/g)?.length, 1);
  assert.match(mcp, /async function clienteDelBuscadorDelPos\(consultar, \{ cliente, clienteId \}\) \{[\s\S]{0,200}consultar\(rutaClientesBuscar, "\/api\/clientes\/buscar", \{ q: cliente \}\)/);
  for (const nombre of ["armar_carrito_pos", "editar_venta_en_espera"]) {
    const desde = mcp.indexOf(`nombre: "${nombre}"`);
    assert.ok(desde > 0, nombre);
    const hasta = mcp.indexOf("nombre: \"", desde + 10);
    assert.match(mcp.slice(desde, hasta > 0 ? hasta : undefined), /await clienteDelBuscadorDelPos\(consultar, a\)/, nombre);
  }
});

test("la herramienta le dice a la IA que un cliente o un local nombrado va SIEMPRE en el campo cliente", () => {
  const h = HERRAMIENTAS_ESCRITURA.find((x) => x.nombre === "armar_carrito_pos");
  assert.match(h.descripcion, /mandalo SIEMPRE en el campo cliente/);
  assert.match(h.descripcion, /LOCALES PROPIOS/);
  assert.match(h.argumentos.cliente.description, /locales propios/);
  assert.match(h.argumentos.cliente.description, /va acá siempre/);
});
