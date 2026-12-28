// LA VUELTA ENTERA DE UNA CAJA EN $0, POR LAS RUTAS REALES Y CONTRA POSTGRESQL.
//
//   node --import ./scripts/alias-loader.mjs scripts/pruebas-db/cajaEnCero.mjs
//
// Abrir en $0, vender en efectivo, dejar $0 de cambio, cerrar contando lo
// vendido, tomar ese cambio de $0, abrir la caja siguiente y cerrarla también en
// $0. Ninguna diferencia, ningún movimiento por mover cero, y ni Turnos y cierres
// ni Tesorería marcan una falta. Y lo que se sigue rechazando: un pedido sin el
// conteo, una apertura con plata y sin origen, una falta sin motivo.
//
// NO DESMONTA: el corredor (`npm run test:db`) le da una base propia y la tira.
// Los datos quedan con una marca única.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const prisma = await crearClientePrisma({ nivel: ESCRITURA });
const jwt = (await import("jsonwebtoken")).default;

const { crearProductoVendible, crearOperadorDeCaja } = await import("./fixturePos.mjs");
const { turnoOperativoDePrueba } = await import("./fixtureTurnoOperativo.mjs");
const { firmarTokenOperador, OperadorCookie } = await import("../../lib/operador.js");
const { itemCrearPayload } = await import("../../lib/pos-ventas/payloadVenta.js");

const R = {
  abrirSin: await import("../../app/api/pos-ventas/turnos/abrir-sin-cambio/route.js"),
  abrirCon: await import("../../app/api/pos-ventas/turnos/abrir-con-cambio/route.js"),
  listar: await import("../../app/api/pos-ventas/cambios-pendientes/listar/route.js"),
  reservar: await import("../../app/api/pos-ventas/cambios-pendientes/reservar/route.js"),
  vender: await import("../../app/api/pos-ventas/crear/route.js"),
  cierreIniciar: await import("../../app/api/pos-ventas/cierres/iniciar/route.js"),
  cierreConfirmar: await import("../../app/api/pos-ventas/cierres/[token]/confirmar/route.js"),
  turnosYCierres: await import("../../app/api/turnos-y-cierres/route.js"),
  tesoreria: await import("../../app/api/finanzas/tesoreria/route.js"),
};

let pasadas = 0;
const fallas = [];
function ok(t, c, d = "") {
  if (c) { pasadas += 1; console.log(`  ✓ ${t}`); }
  else { fallas.push(`${t} — ${d || "falló"}`); console.log(`  ✗ ${t} — ${d || "falló"}`); }
}
const igual = (t, o, e) => ok(t, JSON.stringify(o) === JSON.stringify(e), `esperado ${JSON.stringify(e)}, obtenido ${JSON.stringify(o)}`);
function requerir(t, r) {
  ok(t, r.ok === true, `${r.status} ${r.error ?? ""}`);
  if (r.ok !== true) throw new Error(`requisito: ${t} — ${r.status} ${r.error ?? ""}`);
  return r;
}

const marca = `ci-caja-cero-${Date.now()}`;
const leer = async (r) => ({ status: r.status, ...(await r.json().catch(() => ({}))) });
const pedido = (ruta, quien, cuerpo) => {
  const url = `http://ci${ruta}`;
  const cookie = [`erpazul_sesion=${quien.sesion}`, quien.operador && `${OperadorCookie.nombre}=${quien.operador}`].filter(Boolean).join("; ");
  const req = new Request(url, cuerpo
    ? { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(cuerpo) }
    : { headers: { cookie } });
  Object.defineProperty(req, "nextUrl", { value: new URL(url), configurable: true });
  return req;
};
const conToken = (token) => ({ params: Promise.resolve({ token }) });

async function correr() {
  const rol = await prisma.rol.create({ data: { nombre: `${marca}-rol`, permisos: ["*"] } });
  const grupo = await prisma.grupo.create({ data: { nombre: `${marca}-grupo` } });
  const local = await prisma.local.create({ data: { nombre: `${marca}-local`, tipo: "local" } });
  await prisma.grupoLocal.create({ data: { grupoId: grupo.id, localId: local.id } });
  await prisma.configuracionLocal.create({ data: { localId: local.id, exigirOperador: true } });
  const usuario = await prisma.usuario.create({
    data: { nombre: `${marca}-cuenta`, email: `${marca}@ci.local`, passwordHash: "x", rolId: rol.id, localId: local.id },
  });
  const producto = await crearProductoVendible(prisma, {
    grupoId: grupo.id, localId: local.id, nombre: `${marca}-producto`, precioVenta: 1000, precioCosto: 600, stock: 100,
  });
  const turnoOperativoId = await turnoOperativoDePrueba(prisma, local.id);

  const sesion = (permisos) =>
    jwt.sign({ id: usuario.id, nombre: usuario.nombre, email: usuario.email, localId: local.id, grupoId: grupo.id, permisos }, process.env.AUTH_SECRET, { expiresIn: "1h" });
  const admin = { sesion: sesion(["*"]) };
  const operador = async (nombre) => {
    const op = await crearOperadorDeCaja(prisma, { localId: local.id, nombre: `${marca}-${nombre}` });
    return { sesion: sesion(["pos.usar"]), operador: firmarTokenOperador({ operadorId: op.id, nombre: op.nombre, localId: local.id }) };
  };

  const POS = "/api/pos-ventas";
  const abrirSin = async (quien, cuerpo) =>
    leer(await R.abrirSin.POST(pedido(`${POS}/turnos/abrir-sin-cambio`, quien, { turnoOperativoId, ...cuerpo })));
  const abrirCon = async (quien, cuerpo) =>
    leer(await R.abrirCon.POST(pedido(`${POS}/turnos/abrir-con-cambio`, quien, { turnoOperativoId, ...cuerpo })));
  const cerrar = async (quien, turnoId, desgloseCambio, desgloseRetiroContado) => {
    const ini = requerir("toma el corte", await leer(await R.cierreIniciar.POST(pedido(`${POS}/cierres/iniciar`, quien, { turnoId, desgloseCambio }))));
    return requerir("confirma el cierre", await leer(await R.cierreConfirmar.POST(
      pedido(`${POS}/cierres/${ini.cierre.token}/confirmar`, quien, { desgloseRetiroContado }), conToken(ini.cierre.token))));
  };
  /** Toma el sobre que dejó una caja. Tiene que estar ofrecido en la lista. */
  const tomarSobreDe = async (quien, turnoOrigenId) => {
    const lista = requerir("lista los cambios", await leer(await R.listar.GET(pedido(`${POS}/cambios-pendientes/listar`, quien))));
    const sobre = lista.items.find((i) => i.turnoOrigenId === turnoOrigenId);
    ok("el cambio de la caja anterior está ofrecido", Boolean(sobre));
    requerir("lo reserva", await leer(await R.reservar.POST(pedido(`${POS}/cambios-pendientes/reservar`, quien, { cambioPendienteId: sobre.id }))));
    return sobre;
  };
  const retiros = (turnoId) => prisma.cajaMovimiento.count({ where: { turnoId } });

  console.log("\n── Lo que se sigue rechazando");
  const ana = await operador("ana");
  const sinConteo = await abrirSin(ana, { motivo: "x" });
  igual("abrir sin mandar el conteo", [sinConteo.status, /Falta el conteo/.test(sinConteo.error)], [400, true]);
  const nulo = await abrirSin(ana, { motivo: "x", desgloseContado: null });
  igual("abrir mandando el conteo en null", nulo.status, 400);
  const sinOrigen = await abrirSin(ana, { desgloseContado: { 1000: 2 } });
  igual("abrir con plata y sin origen", [sinOrigen.status, sinOrigen.necesitaMotivo], [400, true]);
  igual("ninguno dejó una caja", await prisma.turno.count({ where: { localId: local.id } }), 0);

  console.log("\n── La vuelta entera en $0");
  const a = requerir("Ana abre con el conteo vacío", await abrirSin(ana, { desgloseContado: {}, motivo: "" }));
  const filaA = await prisma.turno.findUnique({ where: { id: a.turno.id } });
  igual("abre en $0 y guarda por qué", [Number(filaA.montoInicial), filaA.observacionFondoApertura, a.origenDeclarado], [0, "Abrió en $0", false]);
  requerir("vende $2.000 en efectivo", await leer(await R.vender.POST(pedido(`${POS}/crear`, ana, {
    clientTxnId: `${marca}-1`, localId: local.id, clienteId: null, turnoId: a.turno.id, formaPago: "EFECTIVO",
    esFiado: false, descuento: 0, descuentoPorPuntos: 0, puntosCanje: 0,
    items: [itemCrearPayload({ productoBaseId: producto.baseId, nombre: "P", precio: 1000, cantidad: 2, precioCosto: 600 })],
  }))));
  const cA = await cerrar(ana, a.turno.id, {}, { 1000: 2 });
  igual("cierra sin diferencia, con $0 de cambio", [cA.cuentas.diferencia, cA.cuentas.retiroFinal, cA.cuentas.totalCambio], [0, 2000, 0]);

  const beto = await operador("beto");
  const sobreA = await tomarSobreDe(beto, a.turno.id);
  igual("el cambio es de $0", Number(sobreA.total), 0);
  const b0 = await abrirCon(beto, { cambioPendienteId: sobreA.id });
  igual("recibir sin mandar el conteo", b0.status, 400);
  const b = requerir("Beto recibe los $0 sin escribir nada", await abrirCon(beto, { cambioPendienteId: sobreA.id, desgloseRecibido: {} }));
  igual("abre en $0 y sin diferencia", [b.recepcion.montoInicial, b.recepcion.diferencia, b.recepcion.clase], [0, 0, "COINCIDE"]);

  console.log("\n── Una caja sin ventas, de $0 a $0");
  const cB = await cerrar(beto, b.turno.id, {}, {});
  igual("cierra en $0 y sin diferencia", [cB.cuentas.diferencia, cB.cuentas.retiroFinal], [0, 0]);
  igual("no crea ningún movimiento de caja", await retiros(b.turno.id), 0);

  console.log("\n── Turnos y cierres y Tesorería");
  const tyc = requerir("lee Turnos y cierres", await leer(await R.turnosYCierres.GET(pedido("/api/turnos-y-cierres", admin))));
  igual("están las dos cajas, y ninguna falta ni sobra", tyc.grupos.map((g) => g.diferencias),
    [{ cerradas: 2, faltan: 0, sobran: 0, sinConteo: 0 }]);
  igual("y las dos dan $0 de diferencia", tyc.grupos[0].cajas.map((c) => [c.id, c.diferencia]), [[a.turno.id, 0], [b.turno.id, 0]]);
  const { tesoreria } = requerir("lee Tesorería", await leer(await R.tesoreria.GET(pedido("/api/finanzas/tesoreria", admin))));
  igual("Tesorería tiene una sola entrega, la de Ana", tesoreria.entregas.map((e) => [e.turnoId, e.montoDeclarado]), [[a.turno.id, 2000]]);
  igual("y ninguna alerta", tesoreria.alertas, []);

  console.log("\n── Con plata de por medio, la falta se sigue explicando");
  const cata = await operador("cata");
  const c = requerir("Cata abre con $3.000", await abrirSin(cata, { desgloseContado: { 1000: 3 }, motivo: "del depósito" }));
  igual("guarda el origen escrito", c.motivo, "del depósito");
  const cC = await cerrar(cata, c.turno.id, { 1000: 2 }, {});
  igual("cerrar en $0 esperando $1.000 deja la falta", [cC.cuentas.diferencia, await retiros(c.turno.id)], [-1000, 0]);
  const dani = await operador("dani");
  const sobreC = await tomarSobreDe(dani, c.turno.id);
  const sinMotivo = await abrirCon(dani, { cambioPendienteId: sobreC.id, desgloseRecibido: {} });
  igual("recibir $0 de un cambio de $2.000 pide el motivo", [sinMotivo.status, sinMotivo.necesitaMotivo, sinMotivo.diferencia], [400, true, -2000]);
  const d = requerir("con el motivo, abre", await abrirCon(dani, { cambioPendienteId: sobreC.id, desgloseRecibido: { 1000: "0" }, motivoDiferencia: "vacío" }));
  igual("en $0 y con la falta registrada", [d.recepcion.montoInicial, d.recepcion.diferencia], [0, -2000]);
}

try {
  await correr();
} catch (e) {
  fallas.push(e.message);
  console.error(e);
} finally {
  await prisma.$disconnect();
}
console.log(`\n${pasadas} en verde, ${fallas.length} en rojo`);
for (const f of fallas) console.log(`  ✗ ${f}`);
process.exit(fallas.length ? 1 : 0);
