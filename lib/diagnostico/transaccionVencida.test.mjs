// lib/diagnostico/transaccionVencida.test.mjs
//
// Los textos son los que Prisma devolvió de verdad: el vencido, copiado del
// registro de errores de producción (corregir_codigo_proveedor, 16
// operaciones de Arcor) y de `scripts/pruebas-db/corregirCodigosEnLote.mjs`;
// el sin empezar, el de Prisma 6 cuando se agota `maxWait`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { esTransaccionSinEmpezar, esTransaccionVencida, msQuePasaron } from "./transaccionVencida.js";

const VENCIDA = Object.assign(
  new Error(
    "\nInvalid `prisma.productoCodigoProveedor.create()` invocation:\n\n\nTransaction API error: Transaction already closed: A query cannot be executed on an expired transaction. The timeout for this transaction was 5000 ms, however 6966 ms passed since the start of the transaction. Consider increasing the interactive transaction timeout or doing less work in the transaction."
  ),
  { code: "P2028" }
);
// El de CI (2026-12-09, contraprueba TT-1 con el tope en 2 s): el motor ya
// había olvidado la transacción cuando llegó la consulta siguiente.
const OLVIDADA = Object.assign(
  new Error(
    "\nInvalid `prisma.productoCodigoProveedor.update()` invocation:\n\n\nTransaction API error: Transaction not found. Transaction ID is invalid, refers to an old closed transaction Prisma doesn't have information about anymore, or was obtained before disconnecting."
  ),
  { code: "P2028" }
);
const SIN_EMPEZAR =Object.assign(new Error("Transaction API error: Unable to start a transaction in the given time."), { code: "P2028" });
const OTRO = Object.assign(new Error("Unique constraint failed on the fields: (`codigoInterno`)"), { code: "P2002" });

test("la vencida se reconoce, con los milisegundos que dice Prisma", () => {
  assert.equal(esTransaccionVencida(VENCIDA), true);
  assert.equal(esTransaccionSinEmpezar(VENCIDA), false);
  assert.equal(msQuePasaron(VENCIDA), 6966);
});

test("la vencida que el motor ya olvidó también es vencida, aunque no diga los milisegundos", () => {
  assert.equal(esTransaccionVencida(OLVIDADA), true);
  assert.equal(esTransaccionSinEmpezar(OLVIDADA), false);
  assert.equal(msQuePasaron(OLVIDADA), null);
});

test("la que no llegó a empezar no es una vencida: ahí reintentar sí puede andar", () => {
  assert.equal(esTransaccionVencida(SIN_EMPEZAR), false);
  assert.equal(esTransaccionSinEmpezar(SIN_EMPEZAR), true);
});

test("otro error de la base no es ninguna de las dos", () => {
  assert.equal(esTransaccionVencida(OTRO), false);
  assert.equal(esTransaccionSinEmpezar(OTRO), false);
  assert.equal(msQuePasaron(OTRO), null);
  assert.equal(esTransaccionVencida(null), false);
});
