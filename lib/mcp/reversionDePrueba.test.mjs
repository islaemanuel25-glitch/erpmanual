// lib/mcp/reversionDePrueba.test.mjs
//
// CANDADOS DE revertir_prueba_erp (2026-12-06). La reversión de una prueba va
// SIEMPRE por la anulación o el deshacer que ya tiene cada módulo, nunca por un
// borrado directo ni por una reversión paralela. Lo que pasa contra Postgres
// —que el stock, la caja, el saldo y el precio vuelvan, que una venta posterior
// bloquee el conteo— lo prueba `scripts/pruebas-db/mcpRevertirPrueba.mjs`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { HERRAMIENTAS_ESCRITURA } = await import("./herramientasEscritura.js");
const { herramientasDeLaConexion } = await import("./servidorMcp.js");
const { COMO_SE_REVIERTE, DECISION, motivoDeReversion } = await import("./reversionDePrueba.js");

// La de los candados (2026-12-07): no se come lo que sigue a un "//" de un string.
import { sinComentarios } from "../../scripts/test/sinComentarios.mjs";
const fuente = sinComentarios(readFileSync(new URL("./reversionDePrueba.js", import.meta.url), "utf8"));
const TODAS = new Map(herramientasDeLaConexion({ puedeEscribir: true }).map((h) => [h.nombre, h]));

test("cada herramienta que escribe tiene su entrada en COMO_SE_REVIERTE, y ninguna de más", () => {
  // Una herramienta nueva sin entrada no se podría revertir ni decir por qué:
  // la prueba la mostraría como "sin forma segura" sin que nadie lo decidiera.
  assert.deepEqual(Object.keys(COMO_SE_REVIERTE).sort(), HERRAMIENTAS_ESCRITURA.map((h) => h.nombre).sort());
});

test("cada entrada dice cómo se revierte o por qué no se puede, y qué queda", () => {
  for (const [nombre, e] of Object.entries(COMO_SE_REVIERTE)) {
    const comoSeRevierte = typeof e.inversas === "function";
    const porQueNo = typeof e.bloqueo === "string" && e.bloqueo.length > 20;
    assert.ok(comoSeRevierte !== porQueNo, `${nombre}: tiene que tener inversas o bloqueo, una sola`);
    if (comoSeRevierte) assert.ok(Array.isArray(e.permanentes), `${nombre}: sin permanentes`);
  }
});

test("las anulaciones y los deshacer no se revierten: el ERP no tiene cómo deshacer una anulación", () => {
  const anulaciones = Object.entries(COMO_SE_REVIERTE).filter(([, e]) => /anulación o un deshacer/.test(e.bloqueo ?? "")).map(([n]) => n);
  // Trece: anular_recepcion (2026-12-07). Catorce: deshacer_correccion_codigo (2026-12-07).
  // Quince: deshacer_cambio_presentacion (2026-12-08). Dieciséis:
  // deshacer_unificacion (2026-12-08). Diecisiete: deshacer_limites_stock
  // (2026-12-09). Dieciocho: deshacer_cambio_configuracion_operativa (2026-12-15).
  // Diecinueve: deshacer_edicion_renglon_recepcion (DAB #1104, 2026-12-16).
  assert.equal(anulaciones.length, 19);
  for (const n of anulaciones) assert.match(n, /^(anular|deshacer|descartar|cancelar|borrar)_/, n);
});

test("las inversas son SOLO las anulaciones del ERP, y cada una existe y es de dos pasos o lo declara", () => {
  const nombradas = [...fuente.matchAll(/herramienta:\s*"([a-z_]+)"/g)].map((m) => m[1]);
  assert.ok(nombradas.length >= 10, "no encontré las inversas en la fuente");
  const anulaciones = new Set(Object.entries(COMO_SE_REVIERTE).filter(([, e]) => e.bloqueo && /anulación o un deshacer/.test(e.bloqueo)).map(([n]) => n));
  for (const n of nombradas) {
    assert.ok(TODAS.has(n), `${n} no es una herramienta del servidor`);
    assert.ok(anulaciones.has(n), `${n} no es una anulación del ERP: revertir solo puede usar las anulaciones de cada módulo`);
  }
  // La única de un paso, la división, lo declara: las demás previsualizan antes de anular.
  assert.equal(COMO_SE_REVIERTE.dividir_renglon_recepcion.unPaso, true);
  assert.deepEqual(Object.entries(COMO_SE_REVIERTE).filter(([, e]) => e.unPaso).map(([n]) => n), ["dividir_renglon_recepcion"]);
});

test("revertir nunca borra ni escribe el negocio por su cuenta: todo pasa por correrInterna", () => {
  assert.doesNotMatch(fuente, /\.(delete|deleteMany|updateMany|createMany)\(/);
  // El único SQL crudo es el BLOQUEO de la fila de la prueba (2026-12-07):
  // lee y bloquea, no escribe nada del negocio. Cualquier otro sigue prohibido.
  const bloqueo = 'await tx.$queryRaw`SELECT id FROM "PruebaErp" WHERE id = ${prueba.id} FOR NO KEY UPDATE NOWAIT`;';
  assert.equal(fuente.split(bloqueo).length - 1, 1, "el bloqueo de la prueba tiene que estar, una vez");
  assert.doesNotMatch(fuente.split(bloqueo).join(""), /\$executeRaw|\$queryRaw/);
  assert.doesNotMatch(fuente, /from\s+"@\/app\/api/);
  // Las únicas escrituras directas son sobre las tablas de la prueba misma.
  const escrituras = [...fuente.matchAll(/(?:db|tx)\.(\w+)\.(update|create|upsert)\(/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(escrituras)].sort(), ["pruebaErp", "pruebaErpRegistro"]);
  assert.match(fuente, /ctx\.correrInterna\(paso\.herramienta,/);
});

test("cada anulación va con el motivo «Reversión de prueba <id>»", () => {
  assert.equal(motivoDeReversion(41), "Reversión de prueba 41");
  // Todas las inversas se arman con conMotivo, salvo las que declaran que su
  // anulación no recibe motivo, con el porqué.
  const armadas = [...fuente.matchAll(/herramienta:\s*"([a-z_]+)",\s*args:\s*(\w+\(|\{)/g)].map((m) => [m[1], m[2]]);
  assert.ok(armadas.length >= 10, "no encontré las inversas en la fuente");
  const sinConMotivo = armadas.filter(([, como]) => como !== "conMotivo(").map(([n]) => n);
  assert.deepEqual(sinConMotivo, ["deshacer_division_renglon"]);
  const declaran = Object.entries(COMO_SE_REVIERTE).filter(([, e]) => e.sinMotivo).map(([n]) => n);
  assert.deepEqual(declaran, ["dividir_renglon_recepcion"]);
  assert.match(COMO_SE_REVIERTE.dividir_renglon_recepcion.sinMotivo, /no recibe motivo/);
});

test("confirmar se ata al plan mostrado: la huella sale del plan, y con un error frena", () => {
  assert.match(fuente, /huella:\s*huellaDelPlan\(plan\)/);
  // Frena en la primera anulación que falla y no sigue.
  assert.match(fuente, /fallo = \{[^}]*\};\s*break;/);
  assert.match(fuente, /if \(fallo\) \{[\s\S]*?break;\s*\}/);
  assert.deepEqual(Object.keys(DECISION).sort(), ["BLOQUEADA", "CUBIERTA", "QUEDA", "REVERTIR", "SIN_CAMBIOS", "YA_REVERTIDA"]);
});

test("la herramienta no se anota en una prueba abierta y es destructiva", () => {
  const h = TODAS.get("revertir_prueba_erp");
  assert.ok(h);
  assert.equal(h.gestionaPrueba, true);
  assert.equal(h.destructiva, true);
  assert.equal(h.permiso, "*");
});
