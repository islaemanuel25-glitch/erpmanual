// LA GEMELA DE UNA VENTA RECIÉN ESCRITA NO ENTRA.
//
//   node --import ./scripts/alias-loader.mjs --test lib/pos-ventas/ventaDuplicadaReciente.test.mjs
//
// Contra PostgreSQL y por el handler real, con carreras forzadas, está en
// scripts/pruebas-db/ventaDuplicada.mjs (incluye el caso de producción: venta
// interna al mismo cliente, dos ids, segundos de diferencia). Acá, las piezas
// puras y lo que tiene que decir la ruta.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  VENTANA_DUPLICADO_MS,
  ErrorVentaDuplicadaReciente,
  aplicaControlDeDuplicado,
  firmaDeDetalles,
  frenarVentaDuplicadaReciente,
  mensajeVentaDuplicada,
} from "@/lib/pos-ventas/ventaDuplicadaReciente";
import { CODIGO_RECHAZO_VENTA, clasificarRechazo, DESTINO_RECHAZO } from "@/lib/pos-ventas/rechazoVenta";

const linea = (productoBaseId, cantidad, precio) => ({ productoBaseId, cantidad, precio });

test("la firma no depende del orden ni de cómo vino el número", () => {
  const a = firmaDeDetalles([linea(5, 2, 100), linea(6, 1, 50.5)]);
  const b = firmaDeDetalles([linea(6, "1.000", "50.50"), linea(5, "2", "100")]);
  assert.equal(a, b);
  assert.notEqual(a, firmaDeDetalles([linea(5, 3, 100), linea(6, 1, 50.5)]), "otra cantidad");
  assert.notEqual(a, firmaDeDetalles([linea(5, 2, 100), linea(6, 1, 51)]), "otro precio");
  assert.notEqual(a, firmaDeDetalles([linea(5, 2, 100)]), "una línea menos");
});

test("solo se controla la venta con cliente: sin cliente dos iguales seguidas son normales", () => {
  assert.equal(aplicaControlDeDuplicado({ clienteId: 3 }), true);
  assert.equal(aplicaControlDeDuplicado({ clienteId: null }), false);
  assert.equal(aplicaControlDeDuplicado({}), false);
});

test("el mensaje dice cuál es la gemela y qué hacer si de verdad es otra venta", () => {
  const m = mensajeVentaDuplicada({ numero: 1880, segundos: 6.8 });
  assert.match(m, /#1880/);
  assert.match(m, /No se cobró de nuevo/);
  assert.match(m, /dos minutos/);
  assert.equal(VENTANA_DUPLICADO_MS, 120_000);
});

// Un `tx` de mentira que guarda lo que se le pidió: alcanza para ver qué
// decide la función con cada respuesta de la base.
function txFalso({ candidatas, propias }) {
  const pedidos = [];
  return {
    pedidos,
    venta: { findMany: async (args) => (pedidos.push(args), candidatas) },
    ventaDetalle: { findMany: async () => propias },
  };
}
const nueva = { id: 11, localId: 1, turnoId: 4, clienteId: 3, total: 1000, fecha: new Date("2026-12-14T13:10:11.836Z") };

test("con una gemela vigente, lanza con el número de la que ya estaba", async () => {
  const tx = txFalso({
    candidatas: [{ id: 10, numero: 1880, fecha: new Date("2026-12-14T13:10:04.988Z"), detalles: [linea(5, 2, 500)] }],
    propias: [linea(5, "2.000", "500.00")],
  });
  await assert.rejects(frenarVentaDuplicadaReciente(tx, nueva), (err) => {
    assert.ok(err instanceof ErrorVentaDuplicadaReciente);
    assert.equal(err.esVentaDuplicadaReciente, true);
    assert.equal(err.ventaId, 10);
    assert.equal(err.numero, 1880);
    return true;
  });
  // Busca en la misma caja, mismo cliente, mismo total, vigentes, otra venta,
  // y solo dentro de la ventana.
  const w = tx.pedidos[0].where;
  assert.equal(w.localId, 1);
  assert.equal(w.turnoId, 4);
  assert.equal(w.clienteId, 3);
  assert.equal(w.total, 1000);
  assert.equal(w.anuladaEn, null, "una anulada no cuenta: después de anular, se puede volver a cobrar");
  assert.deepEqual(w.id, { not: 11 });
  assert.equal(nueva.fecha.getTime() - w.fecha.gte.getTime(), VENTANA_DUPLICADO_MS);
});

test("mismo total con otro carrito, o sin candidatas: pasa", async () => {
  const otroCarrito = txFalso({
    candidatas: [{ id: 10, numero: 1880, fecha: new Date(), detalles: [linea(6, 1, 1000)] }],
    propias: [linea(5, 2, 500)],
  });
  await frenarVentaDuplicadaReciente(otroCarrito, nueva);
  const vacia = txFalso({ candidatas: [], propias: [] });
  await frenarVentaDuplicadaReciente(vacia, nueva);
  const sinCliente = txFalso({ candidatas: [], propias: [] });
  await frenarVentaDuplicadaReciente(sinCliente, { ...nueva, clienteId: null });
  assert.equal(sinCliente.pedidos.length, 0, "sin cliente ni siquiera consulta");
});

test("los dos rechazos nuevos van a REVISAR en la cola offline, no se reintentan solos", () => {
  const caja = { operativa: true };
  for (const codigo of [CODIGO_RECHAZO_VENTA.ID_REQUERIDO, CODIGO_RECHAZO_VENTA.VENTA_DUPLICADA_RECIENTE]) {
    assert.equal(clasificarRechazo({ codigo, cajaOriginal: caja }).destino, DESTINO_RECHAZO.REVISAR, codigo);
  }
});

// ── Lo que tiene que decir la ruta ──────────────────────────────────────────
const ruta = readFileSync("app/api/pos-ventas/crear/route.js", "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\/\/[^\n]*/g, "");

test("crear: sin id del cobro no escribe nada", () => {
  const rechazo = ruta.indexOf("CODIGO_RECHAZO_VENTA.ID_REQUERIDO");
  assert.ok(rechazo > 0, "rechaza sin id");
  assert.ok(rechazo < ruta.indexOf("$transaction("), "antes de abrir la transacción");
});

test("crear: el control corre DENTRO de la transacción, con la venta ya escrita", () => {
  const control = ruta.indexOf("await frenarVentaDuplicadaReciente(tx, nuevaVenta)");
  assert.ok(control > 0);
  assert.ok(control > ruta.indexOf("$transaction("), "adentro de la transacción");
  assert.ok(control > ruta.indexOf("tx.venta.create("), "después de escribir la venta");
  assert.match(ruta, /if \(err\.esVentaDuplicadaReciente\)[\s\S]{0,300}status: 409/);
});

test("crear: el débito del fiado no se traga su error", () => {
  // Un catch alrededor del débito dejaba la venta escrita sin su deuda (o la
  // transacción abortada con un error que no era el real).
  assert.equal(sinCatchEnElFiado(ruta), true);
});

function sinCatchEnElFiado(fuente) {
  // El último antes del control: el primero es el chequeo del límite de crédito.
  const fin = fuente.indexOf("frenarVentaDuplicadaReciente(tx");
  const inicio = fuente.lastIndexOf("if (esFiadoVenta && clienteId) {", fin);
  assert.ok(inicio >= 0 && fin > inicio, "está el bloque del fiado");
  const bloque = fuente.slice(inicio, fin);
  assert.match(bloque, /tx\.movimientoCuenta\.create\(/, "el bloque es el del débito");
  return !/\bcatch\s*\(/.test(bloque.slice(0, bloque.indexOf("tx.movimientoCuenta.create(") + 600));
}

test("contraprueba: la versión del 2026-12-14 con el catch NO pasa", () => {
  const vieja = `if (esFiadoVenta && clienteId) {
    try { const existente = await tx.movimientoCuenta.findFirst({});
      if (!existente) { await tx.movimientoCuenta.create({ data: {} }); }
    } catch (ccErr) { console.error(ccErr.message); }
  }
  await frenarVentaDuplicadaReciente(tx, nuevaVenta);`;
  assert.equal(sinCatchEnElFiado(vieja), false);
});
