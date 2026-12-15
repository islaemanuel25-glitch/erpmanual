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
import { labelDe } from "./formato.js";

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

test("MARCAR REVISADA: CON EL 'DESPUÉS' CORTO Y SIN PODER RELEER, LA FILA NOMBRA SU COMPROBANTE Y NO INVENTA VACÍOS", async () => {
  // La forma REAL de marcar revisada (`marcar-revisada/route.js`): el "antes"
  // es la línea entera (el interceptor la lee con findFirst) y el "después"
  // es lo que pidió el `select` —id, revisada y cuándo—, sin `comprobanteId`.
  // El candado anterior usaba un "después" completo, que esa ruta nunca
  // produce, y por eso estaba verde con 1.659 filas "Comprobante #NaN" en
  // producción.
  //
  // La base de prueba no tiene `comprobanteLinea.findMany`: la relectura del
  // flush falla y queda lo anotado. Es el camino de respaldo; el de siempre,
  // releyendo, lo prueba `scripts/pruebas-db/bitacoraSoloLoQueQuedo.mjs`.
  const base = baseDePrueba();
  const antes = {
    id: 51, comprobanteId: 915, orden: 3, textoCrudo: "YERBA X 1KG", cantidad: "2", netoUnitario: "500",
    revisadoEnRecepcion: false, revisadoEnRecepcionPorId: null, revisadoEnRecepcionAt: null,
  };
  const despues = { id: 51, revisadoEnRecepcion: true, revisadoEnRecepcionAt: "2026-12-07T10:00:00.000Z" };
  await conAuditoriaPropia(
    async () => {
      registrarEscriturasEnLote(
        [{ modelo: "ComprobanteLinea", id: 51 }],
        { ComprobanteLinea: new Map([[51, antes]]) },
        { ComprobanteLinea: new Map([[51, despues]]) }
      );
      await flushAuditoria(base, getStore());
    },
    { origen: "MCP" }
  );
  assert.equal(base.filas.length, 1);
  assert.equal(base.filas[0].entidad, "Comprobante");
  assert.equal(base.filas[0].entidadId, "915");
  assert.equal(base.filas[0].origen, "MCP");
  const campos = base.filas[0].cambios.flatMap((x) => x.campos);
  assert.deepEqual(campos.map((x) => x.label).sort(), [labelDe("revisadoEnRecepcion"), labelDe("revisadoEnRecepcionAt")].sort());
  assert.ok(campos.every((x) => x.despues != null), JSON.stringify(campos));
});

test("CON LA RELECTURA DEL FLUSH, EL 'DESPUÉS' ES LA FILA COMO QUEDÓ Y LO QUE SE DESHIZO NO SE ANOTA", async () => {
  // Una línea editada y una creada. La base dice que la editada quedó con
  // `revisadoEnRecepcion` en true y que la creada NO está: su transacción se
  // cayó. Sale una fila, con la editada sola.
  const base = baseDePrueba();
  base.comprobanteLinea = {
    findMany: async () => [{ id: 51, comprobanteId: 915, orden: 3, revisadoEnRecepcion: true }],
  };
  await conAuditoriaPropia(async () => {
    registrarEscriturasEnLote(
      [{ modelo: "ComprobanteLinea", id: 51 }, { modelo: "ComprobanteLinea", id: 52 }],
      { ComprobanteLinea: new Map([[51, { id: 51, comprobanteId: 915, orden: 3, revisadoEnRecepcion: false }]]) },
      { ComprobanteLinea: new Map([[51, { id: 51 }], [52, { id: 52, comprobanteId: 916, orden: 1 }]]) }
    );
    await flushAuditoria(base, getStore());
  });
  assert.equal(base.filas.length, 1);
  assert.equal(base.filas[0].entidadId, "915");
  assert.deepEqual(base.filas[0].cambios.flatMap((x) => x.campos).map((x) => x.label), [labelDe("revisadoEnRecepcion")]);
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
  // `lib/mcp/pruebaErp.js`): tampoco cambia el origen. Y desde el 2026-12-10
  // el `operacionId` de la fila madre que escribe una herramienta de Compras,
  // para colgar de ella las filas de las rutas: tampoco cambia el origen. Y
  // desde el 2026-12-15 esa misma fila sin escribir (`operacionPendiente`),
  // que escribe la ruta adentro de su transacción: tampoco cambia el origen.
  assert.match(fuente, /conAuditoriaPropia\([\s\S]{0,400}?\{\s*origen: ORIGEN_MCP,\s*(motivo,?\s*)?(operacionDePrecio,?\s*)?(prueba,?\s*)?(operacionId,?\s*)?(operacionPendiente,?\s*)?\}\)/);
  assert.doesNotMatch(fuente, /origen:\s*(?!ORIGEN_MCP)[\w.]+\s*,\s*(motivo|operacionDePrecio|prueba|operacionId|operacionPendiente)/, "ningún otro origen viaja con el motivo, la operación o la prueba");
});
