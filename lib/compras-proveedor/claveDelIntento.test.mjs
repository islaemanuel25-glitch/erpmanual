// Candados de LA CLAVE DEL INTENTO AL CREAR UN PEDIDO A PROVEEDOR (AUD-57).
//
//   node --import ./scripts/alias-loader.mjs --test lib/compras-proveedor/claveDelIntento.test.mjs
//
// Lo que se prueba contra Postgres (la ruta, el índice, dos a la vez) está en
// scripts/pruebas-db/aud6Sospechas.mjs y mcpComprasYRecepcion.mjs. Acá: las
// piezas puras, y que ningún llamador de la ruta se quede sin mandar la clave.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

import { claveParaElEnvio, INTENTO_VACIO } from "./claveDelIntento.js";
import { huellaDelPedido } from "./crearPedidoConClave.js";
import { clavesDelPedidoDelChat, TRAMO_DE_LA_CLAVE_MS } from "../mcp/claveDelPedidoDelChat.js";
import { sinComentarios } from "../../scripts/test/sinComentarios.mjs";

test("el mismo cuerpo reenviado lleva la misma clave; otro cuerpo, otra", () => {
  const cuerpo = { proveedorId: 3, items: [{ productoLocalId: 9, cantidad: 2 }] };
  const a = claveParaElEnvio(INTENTO_VACIO, cuerpo);
  const b = claveParaElEnvio(a.intento, { ...cuerpo });
  assert.equal(b.clave, a.clave, "el reintento de lo mismo");
  const c = claveParaElEnvio(b.intento, { ...cuerpo, items: [{ productoLocalId: 9, cantidad: 3 }] });
  assert.notEqual(c.clave, a.clave, "cambió el carrito: es otro intento");
  const d = claveParaElEnvio(INTENTO_VACIO, cuerpo);
  assert.notEqual(d.clave, a.clave, "después de crear se olvida: el mismo carrito otra vez es otro pedido");
  assert.ok(a.clave.length <= 120, "entra en la regla de la ruta");
});

test("la huella no depende del orden de los renglones ni de costo vacío contra ausente", () => {
  const r1 = { productoLocalId: 1, cantidad: 2, unidad: "UNIDAD", precioCosto: 600 };
  const r2 = { productoLocalId: 2, cantidad: 1, unidad: "BULTO", precioCosto: "" };
  const h = huellaDelPedido({ proveedorId: 5, items: [r1, r2] });
  assert.equal(huellaDelPedido({ proveedorId: 5, items: [{ ...r2, precioCosto: null }, r1] }), h);
  assert.notEqual(huellaDelPedido({ proveedorId: 5, items: [{ ...r1, cantidad: 3 }, r2] }), h);
  assert.notEqual(huellaDelPedido({ proveedorId: 5, nacidoDeFactura: true, items: [r1, r2] }), h);
  assert.notEqual(huellaDelPedido({ proveedorId: 6, items: [r1, r2] }), h);
});

test("el chat: misma persona y mismos argumentos, la misma clave; el tramo anterior se ofrece para buscar", () => {
  const base = { usuarioId: 7, clienteId: "c", herramienta: "crear_pedido_proveedor", argumentos: { proveedorId: 1, renglones: [{ a: 1 }] } };
  const ahora = 1_800_000_000_000;
  const k = clavesDelPedidoDelChat({ ...base, ahora });
  assert.equal(clavesDelPedidoDelChat({ ...base, argumentos: { renglones: [{ a: 1 }], proveedorId: 1 }, ahora }).actual, k.actual, "el orden de las claves no cambia nada");
  assert.notEqual(clavesDelPedidoDelChat({ ...base, usuarioId: 8, ahora }).actual, k.actual, "otra persona");
  assert.notEqual(clavesDelPedidoDelChat({ ...base, argumentos: { proveedorId: 2 }, ahora }).actual, k.actual, "otro pedido");
  assert.equal(clavesDelPedidoDelChat({ ...base, ahora: ahora + TRAMO_DE_LA_CLAVE_MS }).anterior, k.actual, "un reintento del otro lado del borde la encuentra");
  assert.ok(k.actual.length <= 120);
});

// ── NINGÚN LLAMADOR SIN LA CLAVE ─────────────────────────────────────────
//
// La ruta rechaza sin clave: un llamador que no la manda no duplica, pero
// deja de andar. Enumerado con `git grep --untracked` (regla 10), y la lista
// de llamadores está escrita para que uno nuevo se vea.
// Contraprueba (2026-12-21): sacando `idempotencyKey` del cuerpo del carrito,
// este candado da rojo nombrando nueva/page.jsx.
const LLAMADORES = [
  "app/modulos/compras-proveedor/nueva/page.jsx",
  "app/modulos/compras-proveedor/recepcion/page.jsx",
  "components/compras-proveedor/ImportarPedidoDesdeArchivo.jsx",
  "lib/mcp/herramientasEscritura.js",
];

test("todo lo que llama a compras-proveedor/crear manda la clave del intento", () => {
  const hallados = execFileSync("git", ["grep", "-l", "--untracked", "/api/compras-proveedor/crear\"", "--", "app", "components", "lib"], { encoding: "utf8" })
    .split("\n")
    .filter((f) => f && !f.endsWith(".test.mjs"));
  assert.deepEqual(hallados.sort(), [...LLAMADORES].sort(), "un llamador nuevo de la ruta: que mande idempotencyKey y sumarlo acá");
  for (const f of LLAMADORES) {
    const codigo = sinComentarios(readFileSync(f, "utf8"));
    const marca = '"/api/compras-proveedor/crear"';
    let desde = codigo.indexOf(marca);
    assert.ok(desde >= 0, f);
    while (desde >= 0) {
      assert.match(codigo.slice(desde, desde + 900), /idempotencyKey/, `${f}: la llamada no manda la clave`);
      desde = codigo.indexOf(marca, desde + 1);
    }
  }
});
