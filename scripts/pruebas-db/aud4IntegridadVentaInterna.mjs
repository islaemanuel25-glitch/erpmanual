// AUDITORÍA 2026-12-18 · PUNTO 4 · INTEGRIDAD ENTRE MÓDULOS, CONTRA POSTGRES.
//
//   DATABASE_URL=… npm run test:db -- aud4IntegridadVentaInterna
//
// Dos defectos confirmados, cada uno con su prueba marcada `todo` (falla hoy
// sin poner la corrida en rojo). Todo lo que escribe la aplicación lo escriben
// sus rutas, por el armado compartido `lib/ventaInternaConRecepcion.mjs`.
//
// AUD-41 · La venta interna FIADO recibida con faltante: `confirmar-recepcion`
//   baja el total de la venta y el monto de su `VentaPago` FIADO
//   (`aplicarCorreccionEconomica`), pero el débito de la cuenta corriente del
//   local vinculado (`MovimientoCuenta`, escrito por `pos-ventas/crear`) queda
//   con el total ORIGINAL. La cuenta corriente le cobra al local lo que no
//   llegó. La corrección desde Reportes sí compensa la cuenta
//   (`ajustarCuentaCorriente`); la de la recepción no.
//
// AUD-42 · Los puntos de fidelidad se acreditan DESPUÉS de la transacción de
//   la venta, en un try/catch que solo escribe en la consola
//   (`pos-ventas/crear`, "Post-transacción: puntos de fidelidad"). Si esa
//   escritura falla, la venta queda cobrada y sin sus puntos, y el reintento
//   del mismo cobro (mismo clientTxnId) contesta "ya registrada" sin volver a
//   acreditar: la escritura parcial queda para siempre. La falla se fuerza con
//   un trigger en la copia descartable.

import { test } from "node:test";
import assert from "node:assert/strict";
import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
const { sembrarDepositoYMini } = await import("./lib/ventaInternaConRecepcion.mjs");

const n = (x) => (x === null || x === undefined ? null : Number(x));
// Un requisito roto NO es el defecto: llega rojo a la corrida aunque el test
// sea `todo` (corridaDeBase.test.mjs). Solo la afirmación final es el AUD.
const requerir = (t, cond, d = "") => { if (!cond) { process.exitCode = 1; throw new Error(`requisito: ${t} — ${d}`); } };
const marca = `ci-aud4-${Date.now()}`;
const S = await sembrarDepositoYMini(c, { marca, requerir });
const { dep, cliente, linea, vender } = S;
const { coca, cif } = S.productos;

/** Lo que la cuenta corriente le cobra a un cliente por una venta: débitos − créditos. */
const deudaDeLaVenta = async (ventaId) => {
  const movs = await c.movimientoCuenta.findMany({ where: { ventaId }, select: { direccion: true, monto: true } });
  return Math.round(movs.reduce((a, m) => a + (m.direccion === "DEBITO" ? 1 : -1) * Number(m.monto), 0) * 100) / 100;
};

test("AUD-41 · la venta interna fiada recibida con faltante: la cuenta corriente sigue la venta", { todo: "AUD-41: confirmar-recepcion baja el total de la venta interna FIADO pero no compensa su MovimientoCuenta" }, async () => {
  const r = await vender("fiado-interno", [linea(coca, "COCA COLA 1,5 L", 22500, 2, 22500), linea(cif, "CIF LIMA 300ml", 1832.67, 5, 1832.67)], cliente.id, "FIADO");
  requerir("la venta interna fiada se registra", r.status === 200 && r.ok === true, JSON.stringify(r).slice(0, 400));
  const venta = await c.venta.findFirst({ where: { localId: dep.id, clienteId: cliente.id }, orderBy: { id: "desc" }, select: { id: true, total: true, esFiado: true } });
  requerir("es fiada", venta.esFiado === true, JSON.stringify(venta));
  const totalAntes = n(venta.total);
  assert.equal(await deudaDeLaVenta(venta.id), totalAntes, "al venderla, la cuenta corriente debe el total");

  // El mini recibe con un CIF de menos (las rutas de la pantalla).
  await S.recibirConFaltante(await S.transferenciaDe(venta.id), cif);
  const despues = await c.venta.findUnique({ where: { id: venta.id }, select: { total: true, pagos: { select: { medio: true, monto: true } } } });
  const totalDespues = n(despues.total);
  requerir("la corrección económica bajó la venta un CIF", Math.abs(totalAntes - totalDespues - 1832.67) < 0.01, `${totalAntes} → ${totalDespues}`);
  requerir("y su pago FIADO", n(despues.pagos.find((p) => p.medio === "FIADO")?.monto) === totalDespues, JSON.stringify(despues.pagos));
  console.log(`# AUD-41 · venta ${totalAntes} → ${totalDespues}; la cuenta corriente debe ${await deudaDeLaVenta(venta.id)}`);
  assert.equal(await deudaDeLaVenta(venta.id), totalDespues, "la cuenta corriente del local tiene que deber lo que la venta factura después de la recepción");
});

test("AUD-42 · si acreditar los puntos falla, la venta no queda cobrada sin ellos", { todo: "AUD-42: los puntos se acreditan fuera de la transacción de pos-ventas/crear; si fallan, la venta queda sin puntos para siempre" }, async () => {
  const comun = await c.cliente.create({ data: { grupoId: S.grupo.id, localId: dep.id, nombre: `${marca}-cliente-comun` } });
  await c.puntosConfigLocal.create({ data: { grupoId: S.grupo.id, localId: dep.id, activo: true, reglasJson: { puntosPorPeso: 0.01 }, redencionJson: { pesoPorPunto: 10 } } });
  const items = [linea(cif, "CIF LIMA 300ml", 1832.67, 10, 1832.67, "NORMAL", null)];

  // La falla, a mitad de camino: la base rechaza el movimiento de puntos.
  await c.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION aud42_falla() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'aud42: falla forzada'; END $$ LANGUAGE plpgsql`);
  await c.$executeRawUnsafe(`CREATE TRIGGER aud42_falla BEFORE INSERT ON "ClientePuntoMovimiento" FOR EACH ROW EXECUTE FUNCTION aud42_falla()`);
  const r1 = await vender("puntos", items, comun.id);
  await c.$executeRawUnsafe(`DROP TRIGGER aud42_falla ON "ClientePuntoMovimiento"`);
  // El reintento del mismo cobro, ya sin falla.
  const r2 = await vender("puntos", items, comun.id);

  const ventas = await c.venta.findMany({ where: { clienteId: comun.id }, select: { id: true, total: true, anuladaEn: true } });
  const puntos = await c.clientePuntoMovimiento.count({ where: { clienteId: comun.id } });
  console.log(`# AUD-42 · primer cobro ${r1.status} ok=${r1.ok}; reintento ${r2.status}; ventas ${ventas.length}; movimientos de puntos ${puntos}`);
  requerir("la venta quedó escrita y el cobro contestó ok", r1.status === 200 && r1.ok === true && ventas.length === 1, JSON.stringify(r1).slice(0, 300));
  assert.ok(puntos > 0, "una venta viva a un cliente con puntos tiene su acreditación (o la venta no existe)");
});

test.after(() => c.$disconnect());
