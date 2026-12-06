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

test("UN CAMBIO EN UNA LÍNEA DE COMPROBANTE SE ANOTA BAJO SU COMPROBANTE, NO 'Comprobante #NaN'", async () => {
  // Dividir un renglón escribe la línea del papel (`divididoEn`). El
  // comprobante sale de la fila: la entrada del buffer no lo trae.
  const base = baseDePrueba();
  await conAuditoriaPropia(
    async () => {
      registrarEscriturasEnLote(
        [{ modelo: "ComprobanteLinea", id: 51 }],
        { ComprobanteLinea: new Map([[51, { id: 51, comprobanteId: 915, divididoEn: null }]]) },
        { ComprobanteLinea: new Map([[51, { id: 51, comprobanteId: 915, divididoEn: "2026-12-04T10:00:00.000Z" }]]) }
      );
      await flushAuditoria(base, getStore());
    },
    { origen: "MCP" }
  );
  assert.equal(base.filas.length, 1);
  assert.equal(base.filas[0].entidad, "Comprobante");
  assert.equal(base.filas[0].entidadId, "915");
  assert.equal(base.filas[0].origen, "MCP");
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
  // Desde el 2026-12-05 viaja también el motivo de las herramientas de
  // deshacer; el origen sigue siendo MCP y nada más se suma. Desde el
  // 2026-12-06 viaja también `operacionDePrecio` (la operación de
  // `deshacer_cambio_precio`): tampoco cambia el origen, que sigue fijo. Y
  // desde el mismo día la captura de la sesión de prueba (`prueba`,
  // `lib/mcp/pruebaErp.js`): tampoco cambia el origen.
  assert.match(fuente, /conAuditoriaPropia\([\s\S]{0,400}?\{\s*origen: ORIGEN_MCP,\s*(motivo,?\s*)?(operacionDePrecio,?\s*)?(prueba,?\s*)?\}\)/);
  assert.doesNotMatch(fuente, /origen:\s*(?!ORIGEN_MCP)[\w.]+\s*,\s*(motivo|operacionDePrecio|prueba)/, "ningún otro origen viaja con el motivo, la operación o la prueba");
});
