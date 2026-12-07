// lib/caja/origenDelMovimiento.test.mjs
//
// CADA MOVIMIENTO DE CAJA GUARDA POR DÓNDE ENTRÓ (2026-12-07).
//
// La regla vive en `origenDelMovimiento` (`lib/caja/origenDelMovimiento.js`):
// el chat gana siempre; si no, el canal que declaró la ruta (POS o pantalla);
// sin contexto de auditoría, null. Y la regla no sirve de nada si un camino
// que crea un movimiento no la llama: por eso el censo de abajo recorre TODO
// lo que crea un `CajaMovimiento` o una `VentaCorreccion` en `app/` y `lib/`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { CANAL, ORIGEN_MOVIMIENTO_CAJA, marcarCanalPos, origenDelMovimiento } from "@/lib/caja/origenDelMovimiento.js";
import { conAuditoriaPropia, getAuditoriaCtx } from "@/lib/auditoria/contexto.js";

test("O1 · la regla: el chat gana, después el canal, después el de la ruta; sin contexto, null", () => {
  assert.equal(origenDelMovimiento(CANAL.POS, null), null);
  assert.equal(origenDelMovimiento(CANAL.PANTALLA, {}), "PANTALLA");
  assert.equal(origenDelMovimiento(undefined, {}), "PANTALLA");
  assert.equal(origenDelMovimiento(CANAL.POS, {}), "POS");
  assert.equal(origenDelMovimiento(CANAL.PANTALLA, { canal: "POS" }), "POS");
  assert.equal(origenDelMovimiento(CANAL.POS, { origen: "MCP" }), "MCP");
  assert.equal(origenDelMovimiento(CANAL.PANTALLA, { origen: "MCP", canal: "POS" }), "MCP");
  assert.deepEqual(Object.values(ORIGEN_MOVIMIENTO_CAJA).sort(), ["MCP", "PANTALLA", "POS"]);
  // Los valores son los del enum de la base.
  const esquema = readFileSync("prisma/schema.prisma", "utf8");
  assert.match(esquema, /enum OrigenMovimientoCaja \{\s*PANTALLA\s+POS\s+MCP\s*\}/);
});

test("O2 · marcarCanalPos marca el pedido en curso, y el chat le sigue ganando", async () => {
  await conAuditoriaPropia(async () => {
    marcarCanalPos();
    assert.equal(origenDelMovimiento(), "POS");
  });
  await conAuditoriaPropia(
    async () => {
      marcarCanalPos();
      assert.equal(getAuditoriaCtx().canal, "POS");
      assert.equal(origenDelMovimiento(), "MCP");
    },
    { origen: "MCP" }
  );
});

// ── El censo ────────────────────────────────────────────────────────────────

const sinComentarios = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");

/** El texto entre el paréntesis de `create(` y el que lo cierra. */
function argumentoDe(texto, desde) {
  const abre = texto.indexOf("(", desde);
  let nivel = 0;
  for (let i = abre; i < texto.length; i += 1) {
    if (texto[i] === "(") nivel += 1;
    else if (texto[i] === ")") {
      nivel -= 1;
      if (nivel === 0) return texto.slice(abre, i + 1);
    }
  }
  return texto.slice(abre);
}

/** Cada creación de los modelos con origen, en app/ y lib/ (lo sin commitear también). */
function creaciones() {
  const archivos = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "--", "app/**/*.js", "app/**/*.jsx", "lib/**/*.js", "lib/**/*.mjs"],
    { encoding: "utf8" }
  )
    .split("\n")
    .filter((f) => f && !/\.test\.mjs$/.test(f));
  const out = [];
  for (const f of archivos) {
    let texto;
    try { texto = sinComentarios(readFileSync(f, "utf8")); } catch { continue; }
    for (const m of texto.matchAll(/\.(cajaMovimiento|ventaCorreccion)\.(create|createMany|upsert)\s*\(/g)) {
      out.push({ archivo: f, modelo: m[1], metodo: m[2], argumento: argumentoDe(texto, m.index) });
    }
    if (/INSERT\s+INTO\s+"?(CajaMovimiento|VentaCorreccion)/i.test(texto)) out.push({ archivo: f, modelo: "SQL", metodo: "INSERT", argumento: "" });
  }
  return out;
}

test("O3 · todo lo que crea un movimiento de caja o una corrección de venta guarda `origen`", () => {
  const todas = creaciones();
  // Los que había al escribir esto: seis movimientos y cuatro correcciones. Si
  // aparece uno nuevo, tiene que guardar su origen como éstos.
  assert.ok(todas.filter((c) => c.modelo === "cajaMovimiento").length >= 6, JSON.stringify(todas.map((c) => c.archivo)));
  assert.ok(todas.filter((c) => c.modelo === "ventaCorreccion").length >= 4, JSON.stringify(todas.map((c) => c.archivo)));
  const sinOrigen = todas.filter((c) => !/\borigen\s*:\s*origenDelMovimiento\s*\(/.test(c.argumento)).map((c) => `${c.archivo} (${c.modelo}.${c.metodo})`);
  assert.deepEqual(sinOrigen, [], "crean sin guardar el origen con origenDelMovimiento()");
});

test("O4 · las rutas del POS crean con CANAL.POS o marcan el pedido; las de Finanzas, con el de por defecto", () => {
  const delPos = creaciones().filter((c) => c.archivo.startsWith("app/api/pos-ventas/"));
  assert.ok(delPos.length >= 6);
  for (const c of delPos) assert.match(c.argumento, /origenDelMovimiento\(\s*CANAL\.POS\s*\)/, c.archivo);
  // Las que llegan por adentro a lo de Finanzas o al motor de anulación marcan el pedido.
  for (const ruta of ["app/api/pos-ventas/pagar/route.js", "app/api/pos-ventas/venta/[id]/anular/route.js"]) {
    assert.match(sinComentarios(readFileSync(ruta, "utf8")), /\bmarcarCanalPos\(\)/, ruta);
  }
});
