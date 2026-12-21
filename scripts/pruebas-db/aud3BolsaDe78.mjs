// AUDITORÍA 2026-12-18 · PUNTO 3 · LA BOLSA DE 78 (Mogul Gusanitos Extreme,
// ficha 2210) DE PUNTA A PUNTA, CONTRA POSTGRES.
//
//   DATABASE_URL=… npm run test:db -- aud3BolsaDe78
//
// Los mismos números de producción: factor 78, $ 7.316,96 la bolsa, venta
// interna del depósito a un local vinculado con lista a costo. Todo lo que
// escribe la aplicación lo escriben sus rutas (`pos-ventas/crear`,
// `guardar-recepcion`, `revisar-producto`, `confirmar-recepcion`) por el
// armado compartido `lib/ventaInternaConRecepcion.mjs`.
//
// Tres preguntas:
//
//   A. Con la ficha de HOY (bolsa por pack de 78, venta del depósito por PESO,
//      sin peso fijo): vender 1 bolsa aplica el factor UNA vez en la venta, el
//      remito, el stock del depósito, el tránsito, la recepción, el costo del
//      remito y la corrección económica.
//   B. La #653: vendida antes de la corrección como "1 unidad" a $ 7.316,96,
//      corregida a mano como lo describen los hechos (remito "1 bolsa = 78",
//      venta "1 bolsa · stock 78", depósito −77, tránsito +77) y recibida
//      después contando "1". ¿Entran 78 y el tránsito queda en cero?
//   C. La venta del 2026-11-16 a la mañana, de la ficha VIEJA, que la
//      corrección a mano no tocó (la #685 si no está entre las trece): qué
//      deja en el remito y qué acredita al recibirla.
//
// La corrección a mano de B se escribe con `update` porque así se hizo en
// producción (Bitácora 7827 a 7840, sin usuario): la aplicación no tiene una
// ruta que la produzca. Es la única escritura a mano, en la copia descartable.

import { test } from "node:test";
import assert from "node:assert/strict";
import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
const { sembrarDepositoYMini } = await import("./lib/ventaInternaConRecepcion.mjs");
const { crearProductoVendible } = await import("./fixturePos.mjs");
const { importeEnviadoDeLinea, importeRecibidoDeLinea } = await import("../../lib/transferencias/agregadosPeriodo.js");

const n = (x) => (x === null || x === undefined ? null : Number(x));
// Un requisito roto llega rojo a la corrida (corridaDeBase.test.mjs).
const requerir = (t, cond, d = "") => { if (!cond) { process.exitCode = 1; throw new Error(`requisito: ${t} — ${d}`); } };
const marca = `ci-aud3-${Date.now()}`;
const S = await sembrarDepositoYMini(c, { marca, requerir });
const { dep, local, cliente, linea, vender } = S;
const { cif } = S.productos;

const BOLSA = 7316.96;
const FICHA_HOY = { unidad_medida: "pack", factor_pack: 78, modoVentaDeposito: "PESO", pesoEsFijo: false, pesoReferenciaKg: null };
const FICHA_VIEJA = { unidad_medida: "pack", factor_pack: 78, modoVentaDeposito: "PIEZA", pesoEsFijo: true, pesoReferenciaKg: 0.5 };

const gus = await crearProductoVendible(c, { grupoId: S.grupo.id, localId: dep.id, nombre: "Mogul Gusanitos Extreme", precioVenta: 9000, precioCosto: BOLSA, stock: 7800 });
await c.productoBase.update({ where: { id: gus.baseId }, data: FICHA_HOY });

const stockDe = async (localId) => {
  const pl = await c.productoLocal.findUnique({ where: { localId_baseId: { localId, baseId: gus.baseId } }, select: { id: true } });
  if (!pl) return { cantidad: 0, enTransito: 0 };
  const s = await c.stockLocal.findUnique({ where: { localId_productoId: { localId, productoId: pl.id } } });
  return { cantidad: n(s?.cantidad) ?? 0, enTransito: n(s?.enTransito) ?? 0 };
};
const ultimaVenta = () => c.venta.findFirst({ where: { localId: dep.id, clienteId: cliente.id }, orderBy: { id: "desc" }, select: { id: true } });
const renglonGus = async (ventaId) => {
  const d = await c.ventaDetalle.findFirst({ where: { ventaId, productoBaseId: gus.baseId }, orderBy: { id: "asc" } });
  return { id: d.id, cantidad: n(d.cantidad), cantidadStock: n(d.cantidadStock), precio: n(d.precio), precioCosto: n(d.precioCosto), subtotal: n(d.subtotal), ganancia: n(d.ganancia) };
};
const filaRemito = async (ventaId) => {
  const t = await S.transferenciaDe(ventaId);
  const d = await c.transferenciaDetalle.findFirst({ where: { transferenciaId: t.id, producto: { baseId: gus.baseId } } });
  return { t, d };
};
const remitoPlano = (d) => ({
  cantidad: n(d.cantidad), unidadEnviada: d.unidadEnviada, presentacionEnvio: d.presentacionEnvio,
  cantidadPresentada: n(d.cantidadPresentada), factorPresentacion: d.factorPresentacion, precioCosto: n(d.precioCosto),
  recibido: n(d.recibido),
});
/** Vende gusanitos + 1 CIF (el CIF es el que falta al recibir, para que corra la corrección económica). */
// Cada venta lleva una cantidad de CIF distinta: dos ventas iguales al mismo
// cliente en dos minutos las frena el control del INC-0015.
let cifs = 0;
const venderGus = async (txn, itemGus) => {
  cifs += 1;
  const r = await vender(txn, [itemGus, linea(cif, "CIF LIMA 300ml", 1832.67, cifs + 1, 1832.67)], cliente.id);
  requerir(`la venta ${txn} se registra`, r.status === 200 && r.ok === true, JSON.stringify(r).slice(0, 400));
  return ultimaVenta();
};

// ── A ─────────────────────────────────────────────────────────────────────
test("AUD-3 · A · ficha de hoy: 1 bolsa vendida es 78 unidades una sola vez, de la venta a la recepción", async () => {
  const dep0 = await stockDe(dep.id);
  const mini0 = await stockDe(local.id);
  const v = await venderGus("hoy", linea(gus, "Mogul Gusanitos Extreme", BOLSA, 1, BOLSA));
  const r = await renglonGus(v.id);
  assert.deepEqual([r.cantidad, r.cantidadStock, r.precio, r.precioCosto, r.subtotal, r.ganancia], [1, 78, BOLSA, BOLSA, BOLSA, 0], "venta: 1 bolsa, stock 78, al costo");
  const { t, d } = await filaRemito(v.id);
  const rem = remitoPlano(d);
  assert.deepEqual([rem.cantidad, rem.presentacionEnvio, rem.cantidadPresentada, rem.factorPresentacion], [78, "PACK", 1, 78], "remito: 1 PACK x78 = 78 físicas");
  assert.equal(importeEnviadoDeLinea(d, { origenEsDeposito: true }), BOLSA, "el remito vale una bolsa");
  const dep1 = await stockDe(dep.id);
  assert.deepEqual([dep0.cantidad - dep1.cantidad, dep1.enTransito - dep0.enTransito], [78, 78], "depósito −78 y +78 en tránsito");

  await S.recibirConFaltante(t, cif);
  const dep2 = await stockDe(dep.id);
  const mini2 = await stockDe(local.id);
  assert.deepEqual([mini2.cantidad - mini0.cantidad, dep2.enTransito - dep0.enTransito, dep2.cantidad - dep1.cantidad], [78, 0, 0], "mini +78, tránsito vuelve a 0, depósito sin ajuste");
  const d2 = await c.transferenciaDetalle.findUnique({ where: { id: d.id } });
  assert.equal(n(d2.recibido), 1, "recibido en bolsas");
  assert.equal(importeRecibidoDeLinea(d2, { origenEsDeposito: true }), BOLSA, "lo que el mini paga: una bolsa");
  const r2 = await renglonGus(v.id);
  assert.deepEqual([r2.cantidad, r2.cantidadStock, r2.precio, r2.precioCosto, r2.subtotal, r2.ganancia], [1, 78, BOLSA, BOLSA, BOLSA, 0], "la corrección económica (por el CIF) no toca la bolsa");
});

// ── B ─────────────────────────────────────────────────────────────────────
test("AUD-3 · B · la #653: vendida como 1 unidad, corregida a mano a 1 bolsa, recibida contando 1", async () => {
  await c.productoBase.update({ where: { id: gus.baseId }, data: FICHA_VIEJA });
  const dep0 = await stockDe(dep.id);
  const mini0 = await stockDe(local.id);
  // Como quedó en producción: "1 unidad" a precio de bolsa (venta 1364, renglón 103450).
  const v = await venderGus("vieja-653", linea(gus, "Mogul Gusanitos Extreme", BOLSA, 1, BOLSA, "UNIDAD_REMANENTE"));
  const r = await renglonGus(v.id);
  const { t, d } = await filaRemito(v.id);
  const antes = remitoPlano(d);
  const dep1 = await stockDe(dep.id);
  console.log("# B · venta antes de la corrección:", JSON.stringify(r));
  console.log("# B · remito antes de la corrección:", JSON.stringify(antes));
  console.log("# B · depósito Δcantidad, Δtránsito:", dep0.cantidad - dep1.cantidad, dep1.enTransito - dep0.enTransito);
  assert.deepEqual([r.cantidad, r.cantidadStock], [1, 1], "la forma de producción: 1 unidad de stock por bolsa");
  // En producción la #653 congeló $ 7.316,96, el costo que mandó el POS. Desde
  // AUD-56 (2026-12-21) lo pone el servidor: "1 unidad" de una bolsa de 78
  // cuesta 1/78 de bolsa, lo cobre a lo que lo cobre.
  assert.equal(r.precioCosto, Math.round((BOLSA / 78) * 100) / 100, "el costo de la unidad lo pone el servidor (AUD-56)");

  // La corrección a mano del 2026-11-16 15:14/15:23, como la describen los hechos.
  await c.productoBase.update({ where: { id: gus.baseId }, data: FICHA_HOY });
  await c.ventaDetalle.update({ where: { id: r.id }, data: { cantidadStock: 78 } });
  const corregido = await renglonGus(v.id);
  // El remito de la venta "1 unidad" salió como "0 PACK x78 + 1 suelta"
  // (cantidadPresentada 0, sueltasEnviadas 1). La corrección tiene que dejar
  // las sueltas en 0: con la suelta puesta, "1 PACK + 1" acredita 79 y deja el
  // tránsito en −1 (medido al escribir esta prueba).
  await c.transferenciaDetalle.update({ where: { id: d.id }, data: { cantidad: 78, presentacionEnvio: "PACK", cantidadPresentada: 1, sueltasEnviadas: 0, factorPresentacion: 78, valorizacionUnidadMedida: "pack", valorizacionFactorPack: 78 } });
  const plDep = await c.productoLocal.findUnique({ where: { localId_baseId: { localId: dep.id, baseId: gus.baseId } } });
  await c.stockLocal.update({ where: { localId_productoId: { localId: dep.id, productoId: plDep.id } }, data: { cantidad: { decrement: 77 }, enTransito: { increment: 77 } } });

  await S.recibirConFaltante(await S.transferenciaDe(v.id), cif);
  const dep2 = await stockDe(dep.id);
  const mini2 = await stockDe(local.id);
  const d2 = await c.transferenciaDetalle.findUnique({ where: { id: d.id } });
  assert.equal(n(d2.recibido), 1, "se contó 1 (una bolsa)");
  assert.deepEqual([mini2.cantidad - mini0.cantidad, dep2.enTransito - dep0.enTransito, dep0.cantidad - dep2.cantidad], [78, 0, 78], "entran 78, el tránsito queda en 0 y el depósito perdió 78 en total");
  assert.equal(importeRecibidoDeLinea(d2, { origenEsDeposito: true }), BOLSA, "lo que el local paga: una bolsa");
  const r2 = await renglonGus(v.id);
  // Lo que se afirma es que recibir no toca la venta: sigue facturando una
  // bolsa, con el costo y la ganancia que quedaron después de la corrección a
  // mano. (Antes de AUD-56 eso era "al costo", ganancia 0, porque el POS había
  // mandado el costo de la bolsa.)
  assert.deepEqual(
    [r2.cantidad, r2.cantidadStock, r2.subtotal, r2.precioCosto, r2.ganancia],
    [1, 78, BOLSA, corregido.precioCosto, corregido.ganancia],
    "recibir no cambia la venta: sigue facturando una bolsa",
  );
});

// ── C ─────────────────────────────────────────────────────────────────────
test("AUD-3 · C · una venta de la ficha vieja que la corrección no tocó: qué acredita al recibirla", async () => {
  await c.productoBase.update({ where: { id: gus.baseId }, data: FICHA_VIEJA });
  const dep0 = await stockDe(dep.id);
  const mini0 = await stockDe(local.id);
  const v = await venderGus("vieja-sin-corregir", linea(gus, "Mogul Gusanitos Extreme", BOLSA, 1, BOLSA, "UNIDAD_REMANENTE"));
  const { d } = await filaRemito(v.id);
  console.log("# C · remito:", JSON.stringify(remitoPlano(d)));
  const r = await renglonGus(v.id);
  // La venta cobró una bolsa; el remito vale 1/78 de bolsa ("0 PACK x78 + 1"):
  // es lo que el local "paga" en Pago a depósito si la recibe así.
  console.log("# C · venta subtotal", r.subtotal, "· remito vale", importeEnviadoDeLinea(d, { origenEsDeposito: true }));
  assert.equal(r.subtotal, BOLSA);
  assert.ok(Math.abs(importeEnviadoDeLinea(d, { origenEsDeposito: true }) - BOLSA / 78) < 0.01, "el remito vale 1/78 de bolsa");
  // La ficha se corrige antes de recibir, como pasó a las 15:14.
  await c.productoBase.update({ where: { id: gus.baseId }, data: FICHA_HOY });
  await S.recibirConFaltante(await S.transferenciaDe(v.id), cif);
  const dep2 = await stockDe(dep.id);
  const mini2 = await stockDe(local.id);
  console.log("# C · Δmini, Δtránsito depósito, Δdepósito:", mini2.cantidad - mini0.cantidad, dep2.enTransito - dep0.enTransito, dep0.cantidad - dep2.cantidad);
  assert.deepEqual([mini2.cantidad - mini0.cantidad, dep2.enTransito - dep0.enTransito, dep0.cantidad - dep2.cantidad], [1, 0, 1], "lo que salió (1) es lo que entra: coherente consigo mismo, una bolsa contada como 1/78");
});

test.after(() => c.$disconnect());
