// LOS FRENOS DE ANULAR UN PEDIDO Y BORRAR UN COMPROBANTE, DEL LADO DEL SERVIDOR.
//
//   node --import ./scripts/alias-loader.mjs --test lib/compras-proveedor/frenosDeAnularYBorrar.test.mjs
//
// Salen del relevamiento de reversiones sobre 76987ee:
//
//   · borrar el comprobante de una compra RECIBIDA pasaba, porque la guarda
//     miraba `confirmadoEn` y esa columna no la escribe nadie;
//   · anular una compra pagada desde el POS dejaba vivos la deuda, el pago y el
//     retiro de caja.
//
// Las dos pruebas contra Postgres están en scripts/pruebas-db/frenosDeReversion.mjs.
// Los candados que miran código sacan los comentarios antes de mirar (regla 5).

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { frenoPorPagos, MOTIVO_NO_ANULAR, sePuedeAnular } from "./anularPedido.js";
import { sirveComoMensaje } from "./comprobante/errorDeRuta.js";

const RAIZ = path.resolve(import.meta.dirname, "../..");
const codigoDe = (rel) =>
  fs.readFileSync(path.join(RAIZ, rel), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");

const ANULAR = "app/api/compras-proveedor/anular/[id]/route.js";
const BORRAR = "app/api/compras-proveedor/comprobantes/borrar/[id]/route.js";

// ── ANULAR ─────────────────────────────────────────────────────────────────

test("UN PEDIDO CON PAGOS NO SE ANULA: uno solo alcanza", () => {
  assert.equal(frenoPorPagos(1), MOTIVO_NO_ANULAR.TIENE_PAGOS(1));
  assert.equal(frenoPorPagos(3), MOTIVO_NO_ANULAR.TIENE_PAGOS(3));
});

test("sin pagos (o sin cuenta) no frena: se anula como siempre", () => {
  for (const n of [0, null, undefined]) assert.equal(frenoPorPagos(n), null, String(n));
  // La regla de estados no cambió.
  for (const e of ["BORRADOR", "CONFIRMADO", "ENVIADO"]) assert.equal(sePuedeAnular(e), true, e);
  for (const e of ["RECIBIDO", "ANULADO"]) assert.equal(sePuedeAnular(e), false, e);
});

test("el motivo dice qué pasa y qué hacer, en singular y en plural", () => {
  assert.match(MOTIVO_NO_ANULAR.TIENE_PAGOS(1), /tiene un pago registrado/);
  assert.match(MOTIVO_NO_ANULAR.TIENE_PAGOS(2), /tiene 2 pagos registrados/);
  assert.match(MOTIVO_NO_ANULAR.TIENE_PAGOS(1), /Anulá primero el pago/);
  assert.ok(sirveComoMensaje(MOTIVO_NO_ANULAR.TIENE_PAGOS(1)));
});

test("LA RUTA PREGUNTA ADENTRO DE LA TRANSACCIÓN, con el pedido bloqueado y ANTES de marcar", () => {
  const c = codigoDe(ANULAR);
  const tx = c.indexOf("prisma.$transaction(");
  const candado = c.indexOf('FOR UPDATE', tx);
  // Cuenta los pagos VIGENTES (tanda 9, 2026-12-06): con los pagos anulados,
  // el freno se levanta y la compra se puede anular.
  const cuenta = c.indexOf("pagos: { where: { anuladoEn: null } }", tx);
  const freno = c.indexOf("frenoPorPagos(", tx);
  const marca = c.indexOf('estado: "ANULADO"', tx);
  assert.ok(tx > 0 && candado > tx, "el pedido no se bloquea adentro de la transacción");
  assert.ok(cuenta > candado, "no se cuentan los pagos de la cuenta después del candado");
  assert.ok(freno > cuenta && marca > freno, "el freno no va antes de marcar ANULADO");
  // Y se devuelve como rechazo, no como error mudo.
  assert.match(c, /if \(resultado\.rechazo\)/);
});

// ── BORRAR ─────────────────────────────────────────────────────────────────

test("LA RUTA DE BORRAR LEE EL ESTADO DEL PEDIDO bloqueado y se lo pasa a la regla, antes de borrar", () => {
  const c = codigoDe(BORRAR);
  const tx = c.indexOf("prisma.$transaction(");
  const candado = c.indexOf('"PedidoProveedor" WHERE id = ${comprobante.pedidoId} FOR UPDATE', tx);
  const regla = c.indexOf("sePuedeBorrar(comprobante, estadoDelPedido)", tx);
  const borra = c.indexOf("comprobanteProveedor.delete(", tx);
  assert.ok(tx > 0 && candado > tx, "el pedido no se bloquea adentro de la transacción");
  assert.ok(regla > candado, "la regla no recibe el estado leído con el candado");
  assert.ok(borra > regla, "se borra antes de preguntar");
  // La marca muerta no vuelve a decidir.
  assert.doesNotMatch(c, /confirmadoEn/);
  assert.doesNotMatch(codigoDe("lib/compras-proveedor/comprobante/borrado.js"), /confirmadoEn/);
});
