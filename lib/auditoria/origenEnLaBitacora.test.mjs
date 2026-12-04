// LA BITÁCORA DICE SI LA ACCIÓN LA HIZO EL MCP.
//
// El MCP corre cada ruta del ERP adentro de `conAuditoriaPropia` con origen
// "MCP" (lib/mcp/rutaDelErp.js); la ruta no sabe quién la llamó. Lo que se
// afirma acá es la cadena entera sin base: el origen entra al store, el flush
// lo escribe en la fila, y una ruta llamada desde el navegador lo deja vacío.
//
// No se ejerce `after()`: fuera de un pedido de Next no corre, y por eso la
// prueba contra Postgres del MCP no puede ver la fila. El flush se llama a mano
// con el mismo store que habría usado `after()`.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { conAuditoriaPropia, getStore } from "./contexto.js";
import { flushAuditoria, registrarEscriturasEnLote } from "./interceptor.js";

const baseDePrueba = () => {
  const filas = [];
  return {
    filas,
    productoBase: { findUnique: async () => ({ nombre: "Dover Rojo" }) },
    grupoLocal: { findFirst: async () => null },
    grupoDeposito: { findFirst: async () => null },
    auditoriaBitacora: { create: async ({ data }) => filas.push(data) },
  };
};

const cambiarUnCosto = () =>
  registrarEscriturasEnLote(
    [{ modelo: "ProductoBase", id: 7 }],
    { ProductoBase: new Map([[7, { id: 7, nombre: "Dover Rojo", precio_costo: 8800 }]]) },
    { ProductoBase: new Map([[7, { id: 7, nombre: "Dover Rojo", precio_costo: 8700 }]]) }
  );

test("UNA RUTA CORRIDA POR EL MCP DEJA origen MCP EN LA FILA DE LA BITÁCORA", async () => {
  const base = baseDePrueba();
  await conAuditoriaPropia(
    async () => {
      cambiarUnCosto();
      await flushAuditoria(base, getStore());
    },
    { origen: "MCP" }
  );
  assert.equal(base.filas.length, 1);
  assert.equal(base.filas[0].origen, "MCP");
  assert.equal(base.filas[0].entidadNombre, "Dover Rojo");
});

test("SIN ORIGEN —el navegador, un script— LA FILA LO DEJA VACÍO", async () => {
  const base = baseDePrueba();
  await conAuditoriaPropia(async () => {
    cambiarUnCosto();
    await flushAuditoria(base, getStore());
  });
  assert.equal(base.filas.length, 1);
  assert.equal(base.filas[0].origen, null);
});

test("EL MCP LLAMA A CADA RUTA CON EL ORIGEN MCP", () => {
  const sinComentarios = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  const fuente = sinComentarios(fs.readFileSync(new URL("../mcp/rutaDelErp.js", import.meta.url), "utf8"));
  assert.match(fuente, /export const ORIGEN_MCP = "MCP"/);
  assert.match(fuente, /conAuditoriaPropia\([\s\S]{0,400}?\{\s*origen: ORIGEN_MCP,?\s*\}\)/);
});
