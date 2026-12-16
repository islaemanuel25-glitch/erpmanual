// lib/mcp/dosPasos.test.mjs
//
// LAS DE DOS PASOS SE PUBLICAN PARTIDAS (2026-12-07), Y EL SERVIDOR HACE
// CUMPLIR EL CIRCUITO.
//
// `separarDosPasos` (`lib/mcp/dosPasos.js`) parte cada herramienta que declara
// `confirmacionId` en previsualizar_<nombre> —de solo lectura, la MISMA función
// llamada sin id— y <nombre>, con el id obligatorio. `correrHerramienta`
// (`lib/mcp/servidorMcp.js`) rechaza la ejecución sin id, o con el id que dio
// la previsualización de otra herramienta, ANTES de correr nada.
//
// Lo que se prueba acá es puro: herramientas de mentira y una base de mentira
// que sabe de qué herramienta es cada confirmación. Contra Postgres, con las 19
// de verdad: `scripts/pruebas-db/mcpDosPasosYOrigen.mjs`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";

import { confirmacionDeOtra, faltaConfirmacion, previsualizacionDe, separarDosPasos } from "@/lib/mcp/dosPasos.js";
import { anotacionesDe, correrHerramienta, herramientasDeLaConexion } from "@/lib/mcp/servidorMcp.js";
import { hashear } from "@/lib/mcp/oauth.js";

/** Una herramienta de dos pasos de mentira, que anota cómo la llamaron. */
function deDosPasos(nombre = "anular_algo", llamadas = []) {
  return {
    nombre,
    titulo: "Anular algo",
    descripcion: "Anula algo.",
    permiso: "algo.anular",
    destructiva: true,
    argumentos: { localId: z.number(), motivo: z.string(), confirmacionId: z.string().optional() },
    ejecutar: async (args, _consultar, ctx) => {
      llamadas.push({ args, herramienta: ctx?.herramienta });
      return args.confirmacionId
        ? { status: 200, datos: { ok: true, aplicado: true } }
        : { status: 200, datos: { ok: true, previsualizacion: true, confirmacionId: "id-de-la-previsualizacion" } };
    },
  };
}
const deUnPaso = { nombre: "consultar_algo", titulo: "Consultar", descripcion: "Lee.", argumentos: { localId: z.number() }, ejecutar: async () => ({ status: 200, datos: { ok: true } }) };

test("D1 · cada una con confirmacionId sale en dos; las demás quedan como están", () => {
  const [p, e, u] = separarDosPasos([deDosPasos(), deUnPaso]);
  assert.deepEqual([p.nombre, e.nombre, u.nombre], ["previsualizar_anular_algo", "anular_algo", "consultar_algo"]);
  assert.equal(u, deUnPaso);
  // La previsualización: sin confirmacionId, de solo lectura, sabe de quién es.
  assert.deepEqual(Object.keys(p.argumentos), ["localId", "motivo"]);
  assert.equal(p.previsualizaPara, "anular_algo");
  assert.equal(p.destructiva, false);
  assert.deepEqual(anotacionesDe(p), { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
  assert.match(p.descripcion, /PASO 1 DE 2, SOLO LECTURA/);
  // La ejecución: el id obligatorio, sigue destructiva, explica el circuito.
  assert.equal(e.argumentos.confirmacionId.isOptional(), false);
  assert.equal(e.aplicaDosPasos, true);
  assert.equal(anotacionesDe(e).destructiveHint, true);
  assert.match(e.descripcion, /PASO 2 DE 2/);
  assert.ok(e.descripcion.includes("previsualizar_anular_algo"));
  // Separar dos veces no parte de nuevo lo ya partido.
  assert.deepEqual(separarDosPasos([p, e, u]).map((h) => h.nombre), ["previsualizar_anular_algo", "anular_algo", "consultar_algo"]);
});

test("D2 · la previsualización corre la MISMA función, sin confirmacionId, y dice el paso 2", async () => {
  const llamadas = [];
  const p = previsualizacionDe(deDosPasos("anular_algo", llamadas));
  const r = await p.ejecutar({ localId: 1, motivo: "x", confirmacionId: "colado" }, null, { herramienta: "anular_algo" });
  assert.deepEqual(llamadas.map((l) => l.args), [{ localId: 1, motivo: "x", confirmacionId: undefined }]);
  assert.equal(r.datos.confirmacionId, "id-de-la-previsualizacion");
  assert.match(r.datos.siguientePaso, /anular_algo con los MISMOS argumentos/);
});

// La base de mentira: solo contesta de qué herramienta es una confirmación,
// buscada como la busca `herramientaDeLaConfirmacion` (por el hash del id).
const ADMIN = { id: 1, nombre: "Admin", email: "a@ci", rolId: 1, rol: { nombre: "Admin", permisos: ["*"] }, localId: 1 };
const baseCon = (confirmaciones) => {
  const porHash = new Map(Object.entries(confirmaciones).map(([id, herramienta]) => [hashear(id), herramienta]));
  return {
    // Sin sesión de prueba abierta.
    pruebaErp: { findFirst: async () => null, findUnique: async () => null },
    mcpConfirmacion: {
      findUnique: async ({ where }) => {
        const de = porHash.get(where?.idHash);
        return de ? { herramienta: de, usuarioId: ADMIN.id, clienteId: null } : null;
      },
    },
  };
};
const correr = (h, args, db) => correrHerramienta(h, args, { usuario: ADMIN, clienteId: null, origen: "https://49de2beb6774:3000", db });

test("D3 · el servidor: sin id no corre; con el de otra, rechazo; con el suyo, corre la herramienta", async () => {
  const llamadas = [];
  const [p, e] = separarDosPasos([deDosPasos("anular_algo", llamadas)]);
  const db = baseCon({ "id-de-otra-123": "registrar_gasto", "id-suyo-12345": "anular_algo" });

  const sin = await correr(e, { localId: 1, motivo: "x" }, db);
  assert.equal(sin.status, 400);
  assert.equal(sin.datos.error, faltaConfirmacion("anular_algo"));
  assert.match(sin.datos.error, /previsualizá primero con previsualizar_anular_algo/);

  const ajena = await correr(e, { localId: 1, motivo: "x", confirmacionId: "id-de-otra-123" }, db);
  assert.equal(ajena.status, 409);
  assert.equal(ajena.datos.error, confirmacionDeOtra("anular_algo", "registrar_gasto"));
  assert.equal(llamadas.length, 0, "con el id faltante o ajeno no se corrió nada");

  const suya = await correr(e, { localId: 1, motivo: "x", confirmacionId: "id-suyo-12345" }, db);
  assert.equal(suya.datos.aplicado, true);
  // La previsualización guarda su confirmación a nombre de la ejecución.
  await correr(p, { localId: 1, motivo: "x" }, db);
  assert.deepEqual(llamadas.map((l) => l.herramienta), ["anular_algo", "anular_algo"]);
});

test("D4 · lo que se publica: 36 previsualizaciones, cada una al lado de su ejecución", () => {
  const todas = herramientasDeLaConexion({ puedeEscribir: true });
  const previas = todas.filter((h) => h.previsualizaPara);
  // 21: corregir_codigo_proveedor y deshacer_correccion_codigo (2026-12-07).
  // 23: cambiar_presentacion y deshacer_cambio_presentacion (2026-12-08).
  // 25: unificar_productos y deshacer_unificacion (2026-12-08).
  // 28: configurar_limites_stock, deshacer_limites_stock y
  // finalizar_control_stock (2026-12-09).
  // 31: editar_pedido_proveedor, cambiar_estado_pedido_proveedor y
  // confirmar_recepcion (2026-12-10).
  // 33: cambiar_configuracion_operativa y
  // deshacer_cambio_configuracion_operativa (2026-12-15).
  // 34: reprocesar_macheo_recepcion (2026-12-16).
  // 36: editar_renglon_recepcion y deshacer_edicion_renglon_recepcion
  // (DAB #1104, 2026-12-16).
  assert.equal(previas.length, 36);
  for (const p of previas) {
    const e = todas.find((h) => h.nombre === p.previsualizaPara);
    assert.ok(e?.aplicaDosPasos, p.nombre);
    assert.equal(anotacionesDe(p).readOnlyHint, true, p.nombre);
    assert.equal(e.argumentos.confirmacionId.isOptional(), false, e.nombre);
  }
  // Sin escritura no se publica ninguna de las dos mitades.
  assert.equal(herramientasDeLaConexion({ puedeEscribir: false }).filter((h) => h.previsualizaPara || h.aplicaDosPasos).length, 0);
});
