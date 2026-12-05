// LA EXTENSIÓN DE LA BITÁCORA CORRE LA ESCRITURA DEL NEGOCIO UNA SOLA VEZ, Y
// SU ERROR SUBE TAL CUAL.
//
// Antes, ante cualquier error, volvía a llamar a la escritura. Si el error era
// del negocio —un choque contra un UNIQUE, P2002—, adentro de una transacción
// el reintento contestaba 25P02 sin código y la ruta, que esperaba el P2002,
// contestaba 500: dos altas a la vez del mismo gasto daban 200 y 500
// (scripts/pruebas-db/gastosApi.mjs). Y si lo que fallaba era anotar DESPUÉS
// de una escritura que ya había salido, la escribía dos veces.
//
// Sin base: se llama a la extensión con una `query` de mentira que cuenta las
// veces que corre.

import { test } from "node:test";
import assert from "node:assert/strict";
import { conAuditoriaPropia } from "./contexto.js";
import { auditoriaExtension } from "./interceptor.js";

const extension = auditoriaExtension({
  gasto: { findFirst: async () => null, findMany: async () => [] },
  productoLocal: { findFirst: async () => ({ id: 3, precio_costo: 10 }), findMany: async () => [] },
});
const operar = (p) => extension.query.$allModels.$allOperations(p);

function choqueDeClave() {
  const e = new Error("Unique constraint failed on the fields: (`localId`,`idempotencyKey`)");
  e.code = "P2002";
  return e;
}

test("un P2002 del negocio sube con su código, y la escritura corrió UNA vez", async () => {
  let veces = 0;
  const query = async () => {
    veces += 1;
    throw veces === 1 ? choqueDeClave() : Object.assign(new Error("current transaction is aborted"), { code: "25P02" });
  };
  await conAuditoriaPropia(async () => {
    await assert.rejects(operar({ model: "Gasto", operation: "create", args: { data: {} }, query }), (e) => e.code === "P2002");
  });
  assert.equal(veces, 1);
});

test("lo mismo en un update", async () => {
  let veces = 0;
  const query = async () => {
    veces += 1;
    throw choqueDeClave();
  };
  await conAuditoriaPropia(async () => {
    await assert.rejects(
      operar({ model: "ProductoLocal", operation: "update", args: { where: { id: 3 }, data: {} }, query }),
      (e) => e.code === "P2002"
    );
  });
  assert.equal(veces, 1);
});

test("si falla ANOTAR después de una escritura que salió, no se escribe dos veces", async () => {
  let veces = 0;
  // Un resultado que no se deja leer: normalizeRow revienta al anotarlo.
  const resultado = { id: 11 };
  Object.defineProperty(resultado, "roto", { enumerable: true, get: () => { throw new Error("no se lee"); } });
  const query = async () => {
    veces += 1;
    return resultado;
  };
  let devuelto;
  await conAuditoriaPropia(async () => {
    devuelto = await operar({ model: "Gasto", operation: "create", args: { data: {} }, query });
  });
  assert.equal(veces, 1);
  assert.equal(devuelto, resultado);
});

test("y una escritura que sale bien se anota y devuelve lo suyo", async () => {
  let veces = 0;
  const query = async () => {
    veces += 1;
    return { id: 12, total: 500 };
  };
  let devuelto;
  await conAuditoriaPropia(async () => {
    devuelto = await operar({ model: "Gasto", operation: "create", args: { data: {} }, query });
  });
  assert.equal(veces, 1);
  assert.deepEqual(devuelto, { id: 12, total: 500 });
});
