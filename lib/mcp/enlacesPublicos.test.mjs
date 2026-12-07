// lib/mcp/enlacesPublicos.test.mjs
//
// LOS ENLACES QUE DEVUELVE EL MCP SALEN CON LA RAÍZ PÚBLICA DEL ERP (2026-12-07).
//
// En producción el pedido le llega a la app por el proxy, y su host es el
// nombre INTERNO del contenedor: los enlaces salían https://49de2beb6774:3000/…
// y no abrían en ningún teléfono. La raíz es una sola, `raizPublicaDelErp()`
// (`lib/mcp/config.js`, la misma del emisor OAuth: operix.cloud), y
// `correrHerramienta` se la pasa a cada herramienta como `ctx.raizPublica`. El
// host del pedido (`origen`) sirve para correr las rutas adentro y NO llega a
// la herramienta.
//
// Dos candados: que el ctx de una herramienta tenga la raíz pública y no el
// host del pedido (conducta), y que ninguna herramienta lea el host del pedido
// (texto, sin comentarios). Contra Postgres, con los enlaces que devuelven las
// herramientas de verdad: `scripts/pruebas-db/mcpDosPasosYOrigen.mjs`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { raizPublicaDelErp } from "@/lib/mcp/config.js";
import { correrHerramienta } from "@/lib/mcp/servidorMcp.js";

const HOST_INTERNO = "https://49de2beb6774:3000";

test("E1 · la raíz pública es la del emisor, y sin configurar es operix.cloud", () => {
  assert.equal(raizPublicaDelErp({}), "https://operix.cloud");
  assert.equal(raizPublicaDelErp({ MCP_EMISOR: "https://otra.example/" }), "https://otra.example");
});

test("E2 · la herramienta recibe la raíz pública, no el host del pedido", async () => {
  let recibido = null;
  const espia = {
    nombre: "consultar_espia",
    argumentos: {},
    ejecutar: async (_args, _consultar, ctx) => {
      recibido = ctx;
      return { status: 200, datos: { ok: true, link: `${ctx.raizPublica}/modulos/x` } };
    },
  };
  const usuario = { id: 1, nombre: "A", email: "a@ci", rolId: 1, rol: { nombre: "A", permisos: ["*"] }, localId: 1 };
  const r = await correrHerramienta(espia, {}, { usuario, clienteId: null, origen: HOST_INTERNO, db: {} });
  assert.equal(recibido.raizPublica, raizPublicaDelErp());
  assert.ok(!("origen" in recibido), "el host del pedido no llega a la herramienta");
  assert.ok(!JSON.stringify(r).includes("49de2beb6774"), JSON.stringify(r));
});

const sinComentarios = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");

test("E3 · ninguna herramienta arma un enlace con el host del pedido", () => {
  const archivos = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "--", "lib/mcp/*.js"], { encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
  assert.ok(archivos.length > 10);
  const malos = [];
  for (const f of archivos) {
    const texto = sinComentarios(readFileSync(f, "utf8"));
    if (/\bctx\.origen\b/.test(texto)) malos.push(`${f}: ctx.origen`);
    if (/\{[^}]*\borigen\b[^}]*\}\s*=\s*ctx\b/.test(texto)) malos.push(`${f}: origen sacado del ctx`);
    if (/req(?:uest)?\.(?:url|nextUrl|headers)/.test(texto) && /link/.test(texto) && !/servidorMcp|rutaDelErp|oauth/.test(f)) malos.push(`${f}: lee el pedido`);
  }
  assert.deepEqual(malos, []);
  // Y las herramientas que devuelven enlaces los arman con la raíz pública.
  for (const f of ["lib/mcp/herramientas.js", "lib/mcp/herramientasEscritura.js", "lib/mcp/herramientasAnulacion.js", "lib/mcp/herramientasDeshacer.js"]) {
    assert.match(sinComentarios(readFileSync(f, "utf8")), /\bctx\.raizPublica\b/, f);
  }
});
