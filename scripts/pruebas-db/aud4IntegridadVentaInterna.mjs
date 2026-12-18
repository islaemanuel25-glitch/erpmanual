// AUDITORÍA 2026-12-18 · PUNTO 4 · INTEGRIDAD ENTRE MÓDULOS, CONTRA POSTGRES.
//
//   DATABASE_URL=… npm run test:db -- aud4IntegridadVentaInterna
//
// Dos defectos confirmados. Todo lo que escribe la aplicación lo escriben sus
// rutas, por el armado compartido `lib/ventaInternaConRecepcion.mjs`.
//
// AUD-41 · CORREGIDO (2026-12-18, rama arreglo/aud-41). La venta interna FIADO
//   recibida con faltante: `confirmar-recepcion` bajaba el total de la venta y
//   el monto de su `VentaPago` FIADO (`aplicarCorreccionEconomica`), pero el
//   débito de la cuenta corriente del local vinculado (`MovimientoCuenta`,
//   escrito por `pos-ventas/crear`) quedaba con el total ORIGINAL. Ahora el
//   aplicador compensa con `ajustarCuentaCorriente` y el mismo plan. Las
//   pruebas cubren el faltante, el reintento, el sobrante, la línea agregada y
//   que una recepción confirmada no se puede anular por ningún camino.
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

/** Una venta interna fiada al mini, vendida por la ruta del POS. */
const venderFiado = async (txn, items) => {
  const r = await vender(txn, items, cliente.id, "FIADO");
  requerir("la venta interna fiada se registra", r.status === 200 && r.ok === true, JSON.stringify(r).slice(0, 400));
  const venta = await c.venta.findFirst({ where: { localId: dep.id, clienteId: cliente.id }, orderBy: { id: "desc" }, select: { id: true, total: true, esFiado: true, version: true } });
  requerir("es fiada", venta.esFiado === true, JSON.stringify(venta));
  requerir("al venderla, la cuenta corriente debe el total", (await deudaDeLaVenta(venta.id)) === n(venta.total), `${await deudaDeLaVenta(venta.id)} ≠ ${venta.total}`);
  return venta;
};
const leerVenta = (id) => c.venta.findUnique({ where: { id }, select: { id: true, total: true, version: true, anuladaEn: true, pagos: { select: { medio: true, monto: true } } } });
const COCA2 = () => linea(coca, "COCA COLA 1,5 L", 22500, 2, 22500);
const CIF5 = () => linea(cif, "CIF LIMA 300ml", 1832.67, 5, 1832.67);

test("AUD-41 · la venta interna fiada recibida con faltante: la cuenta corriente sigue la venta", async () => {
  const venta = await venderFiado("fiado-interno", [COCA2(), CIF5()]);
  const totalAntes = n(venta.total);

  // El mini recibe con un CIF de menos (las rutas de la pantalla).
  await S.recibirConFaltante(await S.transferenciaDe(venta.id), cif);
  const despues = await leerVenta(venta.id);
  const totalDespues = n(despues.total);
  requerir("la corrección económica bajó la venta un CIF", Math.abs(totalAntes - totalDespues - 1832.67) < 0.01, `${totalAntes} → ${totalDespues}`);
  requerir("y su pago FIADO", n(despues.pagos.find((p) => p.medio === "FIADO")?.monto) === totalDespues, JSON.stringify(despues.pagos));
  console.log(`# AUD-41 · venta ${totalAntes} → ${totalDespues}; la cuenta corriente debe ${await deudaDeLaVenta(venta.id)}`);
  assert.equal(await deudaDeLaVenta(venta.id), totalDespues, "la cuenta corriente del local tiene que deber lo que la venta factura después de la recepción");

  // El documento: los movimientos nuevos nombran la venta y la corrección de la
  // recepción, que nombra la transferencia en su clave.
  const corr = await c.ventaCorreccion.findFirst({ where: { ventaId: venta.id }, select: { id: true, idempotencyKey: true } });
  const transf = await S.transferenciaDe(venta.id);
  assert.ok(corr?.idempotencyKey?.includes(String(transf.id)), `la corrección no nombra la transferencia: ${corr?.idempotencyKey}`);
  const compensatorios = await c.movimientoCuenta.findMany({ where: { ventaId: venta.id, correccionId: corr.id }, select: { tipo: true, direccion: true, monto: true, clienteId: true } });
  assert.deepEqual(
    compensatorios.map((m) => [m.tipo, m.direccion, n(m.monto), m.clienteId]).sort(),
    [["AJUSTE", "CREDITO", totalAntes, cliente.id], ["VENTA", "DEBITO", totalDespues, cliente.id]].sort(),
    "la compensación es la reversa de lo enviado y el débito de lo que llegó, sobre la corrección de la recepción"
  );
});

test("AUD-41 · reintentar la recepción no ajusta la cuenta dos veces", async () => {
  const venta = await venderFiado("fiado-reintento", [COCA2(), CIF5()]);
  const transf = await S.transferenciaDe(venta.id);
  await S.recibirConFaltante(transf, cif);
  const totalDespues = n((await leerVenta(venta.id)).total);
  const movimientos = await c.movimientoCuenta.count({ where: { ventaId: venta.id } });
  requerir("la primera confirmación ajustó la cuenta", (await deudaDeLaVenta(venta.id)) === totalDespues);

  // El mismo toque otra vez, como un reintento de la pantalla.
  const otra = await S.confirmarRecepcion(transf);
  console.log(`# AUD-41 · reintento por la ruta: ${otra.status} ${otra.codigo ?? otra.code ?? ""}`);
  assert.notEqual(otra.ok, true, "una recepción ya confirmada no se confirma de nuevo");

  // Y el aplicador mismo, salteando la guarda de estado de la ruta: la
  // corrección ya existe para esta transferencia y no se escribe otra.
  const { aplicarCorreccionEconomica } = await import("../../lib/transferencias/aplicarCorreccionEconomica.js");
  const directo = await c
    .$transaction((tx) =>
      aplicarCorreccionEconomica(tx, {
        transferencia: { id: transf.id, ventaId: venta.id, estado: "Confirmando" },
        recibido: [{ productoBaseId: cif.baseId, recibidasFisicas: 4, factor: 1 }, { productoBaseId: coca.baseId, recibidasFisicas: 12, factor: 6 }],
        usuarioId: S.uLocal.id,
        grupoId: S.grupo.id,
      })
    )
    .then((r) => `contestó ${r.aplicada ? "APLICADA" : r.motivo}`, (e) => `rechazó: ${e.code ?? e.message.slice(0, 80)}`);
  console.log(`# AUD-41 · reintento directo del aplicador: ${directo}`);
  assert.equal(await c.movimientoCuenta.count({ where: { ventaId: venta.id } }), movimientos, "el reintento escribió movimientos de cuenta");
  assert.equal(await deudaDeLaVenta(venta.id), totalDespues, "después del reintento la cuenta sigue debiendo lo que factura la venta");
  assert.equal(n((await leerVenta(venta.id)).total), totalDespues, "y la venta sigue en su total corregido");
});

test("AUD-41 · llega de más: el sobrante no se factura y la cuenta queda igual a la venta", async () => {
  const venta = await venderFiado("fiado-sobrante", [COCA2(), CIF5()]);
  await S.recibirContando(await S.transferenciaDe(venta.id), (d) => (d.producto.baseId === cif.baseId ? +1 : 0));
  const despues = n((await leerVenta(venta.id)).total);
  console.log(`# AUD-41 · sobrante: venta ${n(venta.total)} → ${despues}; la cuenta debe ${await deudaDeLaVenta(venta.id)}`);
  assert.equal(despues, n(venta.total), "recibir de más no factura de más (regla del 2026-11-16)");
  assert.equal(await deudaDeLaVenta(venta.id), despues, "la cuenta corriente sigue igual a la venta");
});

test("AUD-41 · llega un producto que no estaba en el remito: la venta sube y la cuenta sube lo mismo", async () => {
  const { agua } = S.productos;
  const venta = await venderFiado("fiado-agregado", [COCA2()]);
  const transf = await S.transferenciaDe(venta.id);
  await S.agregarAlRecibir(transf, agua, 1, "BULTO");
  await S.recibirContando(await S.transferenciaDe(venta.id), () => 0);
  const despues = n((await leerVenta(venta.id)).total);
  console.log(`# AUD-41 · agregado: venta ${n(venta.total)} → ${despues}; la cuenta debe ${await deudaDeLaVenta(venta.id)}`);
  requerir("la línea agregada subió la venta", despues > n(venta.total), `${venta.total} → ${despues}`);
  assert.equal(await deudaDeLaVenta(venta.id), despues, "la cuenta corriente sube exactamente lo que sube la venta");
});

test("AUD-41 · una recepción confirmada no se anula: ni cancelando el remito ni anulando la venta", async () => {
  // Otro carrito: el de la prueba del sobrante queda con su total intacto y el
  // POS frena un cobro igual al recién hecho (VENTA_DUPLICADA_RECIENTE).
  const venta = await venderFiado("fiado-anular", [COCA2(), linea(cif, "CIF LIMA 300ml", 1832.67, 3, 1832.67)]);
  const transf = await S.transferenciaDe(venta.id);
  await S.recibirConFaltante(transf, cif);
  const corregida = await leerVenta(venta.id);
  const total = n(corregida.total);

  const cancelar = await S.cancelarRemito(transf);
  const anular = await S.anularVenta(corregida);
  console.log(`# AUD-41 · anular lo recibido: cancelar remito ${cancelar.status} ${cancelar.code ?? ""}; anular venta ${anular.status} ${anular.code ?? ""}`);
  assert.equal(cancelar.status, 409, "un remito Recibido no se cancela");
  assert.notEqual(anular.ok, true, "una venta con remito no se anula desde el POS");
  const final = await leerVenta(venta.id);
  assert.equal(final.anuladaEn, null, "la venta sigue viva");
  assert.equal(n(final.total), total, "con su total corregido");
  assert.equal(await deudaDeLaVenta(venta.id), total, "y la cuenta corriente igual a la venta");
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
