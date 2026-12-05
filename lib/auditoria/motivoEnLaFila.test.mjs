// EL MOTIVO QUE DA EL CHAT AL DESHACER ALGO QUEDA EN LA FILA DE LA OPERACIÓN,
// UNA SOLA VEZ.
//
// Las herramientas de deshacer del MCP (`lib/mcp/herramientasDeshacer.js`)
// corren rutas que no piden motivo. El motivo viaja en el contexto
// (`conAuditoriaPropia`) y se suma como un campo más a la MISMA fila que la
// ruta escribe: la de su transacción (`registrarEnBitacora`) o, si no tiene,
// la del flush. Nunca a las dos, y nunca una fila aparte.
//
// Sin base: la transacción y la base son de mentira y guardan lo que se crea.

import { test } from "node:test";
import assert from "node:assert/strict";
import { conAuditoriaPropia, getStore } from "./contexto.js";
import { conMotivo, flushAuditoria, registrarEnBitacora, registrarEscriturasEnLote } from "./interceptor.js";

const baseDePrueba = () => {
  const filas = [];
  return {
    filas,
    productoBase: { findUnique: async () => ({ nombre: "Dover Rojo" }) },
    grupoLocal: { findFirst: async () => null },
    grupoDeposito: { findFirst: async () => null },
    auditoriaBitacora: { create: async ({ data }) => (filas.push(data), data) },
  };
};

const cambiarUnCosto = () =>
  registrarEscriturasEnLote(
    [{ modelo: "ProductoBase", id: 7 }],
    { ProductoBase: new Map([[7, { id: 7, nombre: "Dover Rojo", precio_costo: 8800 }]]) },
    { ProductoBase: new Map([[7, { id: 7, nombre: "Dover Rojo", precio_costo: 8700 }]]) }
  );

const motivosDe = (fila) => (fila.cambios ?? []).flatMap((c) => c.campos ?? []).filter((x) => x.label === "Motivo");

const operacion = {
  accion: "pedido.anular",
  entidad: "Pedido",
  entidadId: 910,
  entidadNombre: "Pedido #910",
  localId: 3,
  grupoId: 1,
  cambios: [{ entidad: "Pedido", nombre: "Pedido #910", id: "910", campos: [{ label: "Estado", antes: "BORRADOR", despues: "ANULADO" }] }],
};

test("con fila de la transacción: el motivo va en ELLA, y el flush no lo repite", async () => {
  const base = baseDePrueba();
  await conAuditoriaPropia(
    async () => {
      await registrarEnBitacora(base, operacion);
      cambiarUnCosto();
      await flushAuditoria(base, getStore());
    },
    { origen: "MCP", motivo: "Mauro lo cargó dos veces" }
  );
  assert.equal(base.filas.length, 2);
  assert.deepEqual(motivosDe(base.filas[0]), [{ label: "Motivo", antes: null, despues: "Mauro lo cargó dos veces" }]);
  // El campo se SUMA: lo que la ruta escribió sigue igual.
  assert.deepEqual(base.filas[0].cambios[0].campos[0], { label: "Estado", antes: "BORRADOR", despues: "ANULADO" });
  assert.deepEqual(motivosDe(base.filas[1]), []);
});

test("sin fila de la transacción: el motivo va en la del flush", async () => {
  const base = baseDePrueba();
  await conAuditoriaPropia(
    async () => {
      cambiarUnCosto();
      await flushAuditoria(base, getStore());
    },
    { origen: "MCP", motivo: "la cliente se arrepintió" }
  );
  assert.equal(base.filas.length, 1);
  assert.deepEqual(motivosDe(base.filas[0]), [{ label: "Motivo", antes: null, despues: "la cliente se arrepintió" }]);
});

test("sin motivo, las filas quedan exactamente como antes", async () => {
  const base = baseDePrueba();
  await conAuditoriaPropia(
    async () => {
      await registrarEnBitacora(base, operacion);
      cambiarUnCosto();
      await flushAuditoria(base, getStore());
    },
    { origen: "MCP" }
  );
  assert.deepEqual(base.filas[0].cambios, operacion.cambios);
  assert.equal(base.filas.flatMap(motivosDe).length, 0);
});

test("conMotivo no toca la lista que recibe", () => {
  const cambios = [{ entidad: "X", nombre: "X", id: "1", campos: [] }];
  const con = conMotivo(cambios, "porque sí");
  assert.equal(cambios[0].campos.length, 0);
  assert.equal(con[0].campos.length, 1);
  assert.equal(conMotivo(cambios, null), cambios);
});
