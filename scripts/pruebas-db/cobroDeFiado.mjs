// COBRAR UN FIADO ENTRA A LA CAJA (2026-12-30), contra Postgres.
//
//   DATABASE_URL=… npm run test:db -- cobroDeFiado
//
// En el local de prueba se cobraron $1.500 de una cuenta corriente en efectivo:
// el esperado no subió y al cierre pareció que sobraban. Todo por las rutas que
// llama la pantalla: abrir la caja, cobrar, el resumen del turno, el corte y la
// confirmación del cierre.
//
//   1. En efectivo: un INGRESO en ese turno, atado al cobro por id. El esperado
//      sube una vez, no figura como ingreso manual ni como venta, y contando lo
//      que hay el cierre da diferencia 0.
//   2. La misma clave no crea dos cobros ni dos ingresos, tampoco a la vez.
//   3. Sin caja, con la caja cerrada o con la de otro local no se cobra nada.
//   4. Con otro medio no toca la caja, y Tesorería lo suma a ese medio.
//   5. Los de antes, sin medio, se siguen avisando como sin ubicar.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const prisma = await crearClientePrisma({ nivel: ESCRITURA });
const assert = (await import("node:assert/strict")).default;
const { montarLocalPos, abrirCaja, pedido, leer, retenerFila } = await import("./lib/aud2Fixture.mjs");
const { esperarEnTabla } = await import("./carreraForzada.mjs");
const rutaPago = await import("../../app/api/clientes/[id]/cuenta-corriente/pagos/route.js");
const rutaCuenta = await import("../../app/api/clientes/[id]/cuenta-corriente/route.js");
const rutaResumen = await import("../../app/api/pos-ventas/turnos/resumen/route.js");
const rutaIniciarRetiro = await import("../../app/api/pos-ventas/retiros/iniciar/route.js");
const rutaRetiro = await import("../../app/api/pos-ventas/retiros/[token]/route.js");
const rutaCancelarRetiro = await import("../../app/api/pos-ventas/retiros/[token]/cancelar/route.js");
const rutaIniciar = await import("../../app/api/pos-ventas/cierres/iniciar/route.js");
const rutaCorte = await import("../../app/api/pos-ventas/cierres/[token]/route.js");
const rutaConfirmar = await import("../../app/api/pos-ventas/cierres/[token]/confirmar/route.js");
const rutaTurnos = await import("../../app/api/finanzas/pagos-proveedores/turnos-operativos/route.js");
const { leerTesoreria } = await import("../../lib/tesoreria/lecturaTesoreriaServer.js");
const { leerDetalleDeCaja, leerMovimientosDeLaCaja } = await import("../../lib/turnosYCierres/lecturaTurnosYCierresServer.js");
const { fechaArgentinaISO, getRangoArgentina } = await import("../../lib/fechas/rangoArgentina.js");

// Uno detrás del otro, con la salida que lee `contrapruebasRevision.mjs`.
const casos = [];
const test = (nombre, correr) => casos.push({ nombre, correr });

// Los de un cajero: cobrar y ver la cuenta, nada de Finanzas.
const PERMISOS = ["pos.usar", "clientes.cc.ver", "clientes.cc.pagar"];

let n = 0;
async function montar(marca) {
  n += 1;
  const f = await montarLocalPos(prisma, { marca: `cf-${marca}-${n}-${Date.now()}`, permisos: PERMISOS });
  const cliente = await prisma.cliente.create({ data: { grupoId: f.grupo.id, localId: f.local.id, nombre: "Marta" } });
  const cobrar = async (cuerpo) =>
    leer(await rutaPago.POST(
      pedido(`http://ci/api/clientes/${cliente.id}/cuenta-corriente/pagos?localId=${f.local.id}`, f.quien, { nota: null, turnoId: null, ...cuerpo }),
      { params: Promise.resolve({ id: String(cliente.id) }) },
    ));
  const cobros = () => prisma.movimientoCuenta.findMany({ where: { clienteId: cliente.id, tipo: "PAGO" }, orderBy: { id: "asc" } });
  const deCaja = () => prisma.cajaMovimiento.findMany({ where: { turno: { localId: f.local.id } }, orderBy: { id: "asc" } });
  // Lo que lee la lista de la cuenta corriente: con qué se pagó y si entró a la caja.
  const enLaCuenta = async () => {
    const r = await leer(await rutaCuenta.GET(
      pedido(`http://ci/api/clientes/${cliente.id}/cuenta-corriente?localId=${f.local.id}`, f.quien, null, "GET"),
      { params: Promise.resolve({ id: String(cliente.id) }) },
    ));
    assert.equal(r.ok, true, JSON.stringify(r));
    return r.items.map((i) => [i.tipo, i.medio, i.entroALaCaja]);
  };
  return { ...f, cliente, cobrar, cobros, deCaja, enLaCuenta };
}
const clave = () => `cf-${Date.now()}-${(n += 1)}`;
const resumenDe = async (f, turnoId) => leer(await rutaResumen.GET(pedido(`http://ci/api/pos-ventas/turnos/resumen?turnoId=${turnoId}`, f.quien, null, "GET")));
async function tesoreriaDeHoy(f) {
  const hoy = fechaArgentinaISO(new Date());
  return leerTesoreria(prisma, { localId: f.local.id, ...getRangoArgentina(hoy, hoy) });
}

test("1 · en efectivo entra al turno, suma una vez y el cierre da diferencia 0", async () => {
  const f = await montar("efectivo");
  const turnoId = await abrirCaja(prisma, f); // $1.000 de fondo

  // La pantalla puede elegir la caja: un cajero no tiene permisos de Finanzas.
  const lista = await leer(await rutaTurnos.GET(pedido(`http://ci/api/finanzas/pagos-proveedores/turnos-operativos?origen=${f.local.id}`, f.quien, null, "GET")));
  assert.deepEqual([lista.status, lista.turnos?.map((t) => t.id)], [200, [turnoId]], JSON.stringify(lista));

  const r = await f.cobrar({ monto: 1500, medio: "EFECTIVO", turnoId: String(turnoId), idempotencyKey: clave() });
  assert.equal(r.ok, true, JSON.stringify(r));

  const [cobro] = await f.cobros();
  const [ingreso, ...otros] = await f.deCaja();
  assert.equal(otros.length, 0);
  assert.deepEqual(
    [ingreso.turnoId, ingreso.tipo, Number(ingreso.monto), ingreso.usuarioId, ingreso.motivo, ingreso.id],
    [turnoId, "INGRESO", 1500, f.cuenta.id, "Cobro de cuenta corriente: Marta", cobro.cajaMovimientoId],
  );
  assert.deepEqual([cobro.medio, cobro.direccion, Number(cobro.monto)], ["EFECTIVO", "CREDITO", 1500]);
  assert.deepEqual(await f.enLaCuenta(), [["PAGO", "EFECTIVO", true]]);

  // El esperado sube $1.500, y no es un ingreso manual ni una venta: es un
  // cobro de fiado, con su nombre y su importe.
  const s = await resumenDe(f, turnoId);
  assert.deepEqual(
    [s.efectivoEsperado, s.movimientos?.ingresos, s.movimientos?.cantidad, s.cantidadVentas, s.totalEfectivo],
    [2500, 0, 0, 0, 0],
    JSON.stringify(s),
  );
  const conSuNombre = (m) => [m.cobroDeFiado, m.neto, m.detalle.map((d) => [d.motivo, d.monto, d.esCobroDeFiado])];
  const elCobro = [1500, 1500, [["Cobro de cuenta corriente: Marta", 1500, true]]];
  assert.deepEqual(conSuNombre(s.movimientos), elCobro);

  // El retiro lo dice igual. Se toma el corte, se mira y se cancela.
  const iniR = await leer(await rutaIniciarRetiro.POST(pedido("http://ci/api/pos-ventas/retiros/iniciar", f.quien, { turnoId, desgloseCambio: { 1000: 1 } })));
  assert.equal(iniR.ok, true, JSON.stringify(iniR));
  const deRetiro = { params: Promise.resolve({ token: iniR.retiro.token }) };
  const retiro = await leer(await rutaRetiro.GET(pedido(`http://ci/api/pos-ventas/retiros/${iniR.retiro.token}`, f.quien, null, "GET"), deRetiro));
  assert.deepEqual([retiro.movimientos.ingresos, ...conSuNombre(retiro.movimientos)], [0, ...elCobro]);
  const cancelado = await leer(await rutaCancelarRetiro.POST(pedido(`http://ci/api/pos-ventas/retiros/${iniR.retiro.token}/cancelar`, f.quien, { motivo: "solo para mirarlo" }), deRetiro));
  assert.equal(cancelado.ok, true, JSON.stringify(cancelado));

  // En Turnos y Cierres es un cobro de fiado, y suma al esperado una vez.
  const detalle = await leerDetalleDeCaja(prisma, turnoId);
  const { movimientos } = await leerMovimientosDeLaCaja(prisma, detalle);
  const enLaCaja = movimientos.filter((m) => m.importe === 1500);
  assert.deepEqual([detalle.detalle.efectivo.cobrosDeFiado, detalle.detalle.efectivo.ingresos], [1500, 0], "el detalle lo llama Ingresos");
  assert.deepEqual(enLaCaja.map((m) => [m.tipo, m.signo, m.concepto]), [["cobro_fiado", 1, "Cobro de cuenta corriente: Marta"]]);

  // Se corta dejando $1.000 y se cuentan los $1.500 que hay.
  const ini = await leer(await rutaIniciar.POST(pedido("http://ci/api/pos-ventas/cierres/iniciar", f.quien, { turnoId, desgloseCambio: { 1000: 1 } })));
  assert.equal(ini.ok, true, JSON.stringify(ini));
  const token = { params: Promise.resolve({ token: ini.cierre.token }) };
  const corte = await leer(await rutaCorte.GET(pedido(`http://ci/api/pos-ventas/cierres/${ini.cierre.token}`, f.quien, null, "GET"), token));
  assert.deepEqual([corte.movimientos.ingresos, corte.movimientos.cantidad], [0, 0], "el cobro figura como ingreso manual en el corte");
  assert.deepEqual(conSuNombre(corte.movimientos), elCobro);
  const fin = await leer(await rutaConfirmar.POST(pedido(`http://ci/api/pos-ventas/cierres/${ini.cierre.token}/confirmar`, f.quien, { desgloseRetiroContado: { 1000: 1, 500: 1 } }), token));
  assert.equal(fin.ok, true, JSON.stringify(fin));
  const turno = await prisma.turno.findUnique({ where: { id: turnoId }, select: { montoEsperadoEfectivo: true, diferenciaEfectivo: true, cierre: true } });
  assert.deepEqual([Number(turno.montoEsperadoEfectivo), Number(turno.diferenciaEfectivo), turno.cierre !== null], [2500, 0, true]);

  // Tesorería: ya va en la entrega de la caja. Ni sin ubicar, ni aparte, ni manual.
  const t = (await tesoreriaDeHoy(f));
  assert.equal(t.resumen.efectivoDeclaradoEntregado, 1500);
  assert.equal(t.resumen.cobradoPorPosDeclarado, 0, "el efectivo se sumó aparte");
  assert.equal(t.resumen.cobrosCuentaCorrienteSinUbicar.cantidad, 0);
  assert.equal(t.resumen.movimientosManuales.cantidad, 0);
  // Y se ve aparte, sin sumarse: el efectivo.
  assert.deepEqual(t.resumen.fiadoCobrado, { digital: 0, porMedio: [{ medio: "EFECTIVO", rotulo: "Efectivo", esEfectivo: true, monto: 1500, cantidad: 1 }] });
});

test("2 · la misma clave: un cobro y un ingreso, en fila y a la vez", async () => {
  const f = await montar("reintento");
  const turnoId = await abrirCaja(prisma, f);
  const cuerpo = { monto: 1500, medio: "EFECTIVO", turnoId, idempotencyKey: clave() };
  const [a, b] = [await f.cobrar(cuerpo), await f.cobrar(cuerpo)];
  assert.deepEqual([a.ok, b.ok, b.yaRegistrado, a.movimiento.id === b.movimiento.id], [true, true, true, true], JSON.stringify([a, b]));
  assert.deepEqual([(await f.cobros()).length, (await f.deCaja()).length], [1, 1]);

  // Con otro medio no es el mismo cobro: no escribe nada.
  const otroMedio = await f.cobrar({ ...cuerpo, medio: "MERCADOPAGO", turnoId: null });
  assert.equal(otroMedio.status, 409, JSON.stringify(otroMedio));

  // A la vez: los dos pasan la primera mirada antes de que ninguno escriba.
  const juntos = { ...cuerpo, idempotencyKey: clave() };
  const candado = await retenerFila(prisma, (tx) => tx.$executeRawUnsafe(`LOCK TABLE "MovimientoCuenta" IN SHARE ROW EXCLUSIVE MODE`));
  let dos;
  try {
    dos = [f.cobrar(juntos), f.cobrar(juntos)];
    dos.forEach((p) => p.catch(() => {}));
    // Uno tiene el turno y espera la tabla; el otro espera el turno.
    assert.equal(await esperarEnTabla(prisma, "MovimientoCuenta", 1), 1);
  } finally {
    await candado.soltar();
  }
  const [c, d] = await Promise.all(dos);
  assert.deepEqual([c.ok, d.ok, c.movimiento?.id === d.movimiento?.id], [true, true, true], JSON.stringify([c, d]));
  assert.deepEqual([(await f.cobros()).length, (await f.deCaja()).length], [2, 2]);
});

test("3 · sin caja abierta en el local no se cobra nada en efectivo, y dice por qué", async () => {
  const f = await montar("sin-caja");
  const ajeno = await montar("ajeno");
  const turnoAjeno = await abrirCaja(prisma, ajeno);
  const nada = async () => assert.deepEqual([(await f.cobros()).length, (await f.deCaja()).length, (await ajeno.deCaja()).length], [0, 0, 0]);
  const efectivo = (turnoId) => f.cobrar({ monto: 1500, medio: "EFECTIVO", turnoId, idempotencyKey: clave() });

  const sinTurno = await efectivo(null);
  assert.equal(sinTurno.status, 400, JSON.stringify(sinTurno));
  assert.match(sinTurno.error, /caja abierta/);

  const deOtro = await efectivo(turnoAjeno);
  assert.equal(deOtro.status, 403, JSON.stringify(deOtro));
  assert.match(deOtro.error, /otro local/);

  // La caja que ya tomó su corte no opera más: lo que entre no cae en ese cierre.
  const turnoId = await abrirCaja(prisma, f);
  const ini = await leer(await rutaIniciar.POST(pedido("http://ci/api/pos-ventas/cierres/iniciar", f.quien, { turnoId, desgloseCambio: { 1000: 1 } })));
  assert.equal(ini.ok, true, JSON.stringify(ini));
  const cerrada = await efectivo(turnoId);
  assert.equal(cerrada.status, 409, JSON.stringify(cerrada));
  assert.match(cerrada.error, /no está abierta/);

  // Sin medio tampoco, ni fiado con fiado.
  for (const medio of [undefined, "", "FIADO", "TRANSFERENCIA"]) {
    assert.equal((await f.cobrar({ monto: 1500, medio, idempotencyKey: clave() })).status, 400);
  }
  await nada();
});

test("4 · con otro medio no toca la caja y Tesorería lo suma a ese medio, sin comisión", async () => {
  const f = await montar("mp");
  const turnoId = await abrirCaja(prisma, f);
  // Aunque la pantalla mande un turno, un cobro digital no entra a ningún cajón.
  const r = await f.cobrar({ monto: 1500, medio: "MERCADOPAGO", turnoId, idempotencyKey: clave() });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([(await f.cobros())[0].cajaMovimientoId, (await f.deCaja()).length], [null, 0]);
  assert.deepEqual(await f.enLaCuenta(), [["PAGO", "MERCADOPAGO", false]]);

  const { resumen, cajas } = await tesoreriaDeHoy(f);
  const mp = resumen.cobradoPorMedio.find((m) => m.medio === "MERCADOPAGO");
  assert.deepEqual([mp?.montoDeclarado, mp?.comisionEstimada, mp?.netoEstimado], [1500, 0, 1500]);
  assert.equal(resumen.cobrosCuentaCorrienteSinUbicar.cantidad, 0);
  assert.deepEqual(resumen.fiadoCobrado, { digital: 1500, porMedio: [{ medio: "MERCADOPAGO", rotulo: mp.rotulo, esEfectivo: false, monto: 1500, cantidad: 1 }] });
  assert.equal(resumen.cobradoPorPosDeclarado, 1500, "el fiado se sumó dos veces");
  assert.equal(cajas.length, 0, "el cobro digital no es de ninguna caja");
});

test("5 · un cobro de antes, sin medio, sigue avisado como sin ubicar", async () => {
  const f = await montar("viejo");
  await prisma.movimientoCuenta.create({
    data: { grupoId: f.grupo.id, localId: f.local.id, clienteId: f.cliente.id, tipo: "PAGO", direccion: "CREDITO", monto: 700, userId: f.cuenta.id },
  });
  const { resumen } = await tesoreriaDeHoy(f);
  assert.deepEqual([resumen.cobrosCuentaCorrienteSinUbicar.monto, resumen.cobrosCuentaCorrienteSinUbicar.cantidad], [700, 1]);
  assert.equal(resumen.cobradoPorPosDeclarado, 0);
  assert.deepEqual(await f.enLaCuenta(), [["PAGO", null, false]]);
});

let pasadas = 0;
const fallas = [];
for (const { nombre, correr } of casos) {
  try {
    await correr();
    pasadas += 1;
    console.log(`  ✓ ${nombre}`);
  } catch (e) {
    fallas.push(`[cobro de fiado] ${nombre} — ${e.message}`);
  }
}
await prisma.$disconnect();
console.log(`\nAfirmaciones que pasaron: ${pasadas}`);
console.log(`${pasadas} pasadas, ${fallas.length} fallas`);
for (const x of fallas) console.log(`  ✗ ${x}`);
process.exit(fallas.length ? 1 : 0);
