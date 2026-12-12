// VENTAS POR MEDIO DE PAGO, EN POSTGRESQL (2026-12-12).
//
//   DATABASE_URL=… npm run test:db -- ventasPorMedioPago
//
// `analizar_ventas_por_medio_pago` agrupa en la base con SQL escrito a mano
// (`lib/reportes-ventas/ventasPorMedioPago.js`), así que lo único que prueba
// que dice lo mismo que Reportes de ventas es correrlo contra Postgres con
// ventas reales y compararlo con el handler real del reporte:
//
//   1. la anulada no entra, la interna no entra, el consumo del personal no es
//      venta — y las tres EXISTEN en la base en el rango (la contraprueba: el
//      fixture de verdad ejerce cada exclusión);
//   2. el pago mixto se parte por la proporción de cada pago, la comisión es
//      toda del medio que la cobró, la cantidad y el ticket van enteros al
//      medio mayor, y los totales por medio cierran peso por peso contra los
//      totales sin separar;
//   3. el costo es el guardado en la venta, aunque el producto cambie de costo;
//   4. una franja que cruza la medianoche junta las 23:30 y las 00:30;
//   5. la semana que cruza de mes es UNA, y el inicio de semana la mueve;
//   6. un producto por kg y uno por unidad: cada fila con su unidad, y ningún
//      total que mezcla productos trae cantidad;
//   7. un no administrador pidiendo otro local o "todos": rechazado; un
//      administrador con "todos": su grupo, sin el local del otro grupo;
//   8. no escribe nada: la cantidad de filas de TODAS las tablas es la misma
//      antes y después;
//   9. PARIDAD: mismo rango y local que `/api/reportes-ventas/general`, totales
//      idénticos de bruto, costo, comisión, neto y ganancia, el desglose por
//      medio y la suma de los productos;
//  10. por la ruta del MCP: la herramienta está en tools/list y contesta.
//
// Las ventas entran por `/api/pos-ventas/crear`, la anulación por el motor real
// (`revertirVenta`), el consumo por su ruta. Escrito directo, como en
// azulChatVentasResumen: la HORA de cada venta (`crear` fecha "ahora" y la
// prueba necesita la medianoche y el cambio de mes) y el costo nuevo del
// producto DESPUÉS de vender (es el estado que se mide, no lo medido).
//
// Corre en la base de DATABASE_URL que le da el corredor. Nivel ESCRITURA:
// host local y NODE_ENV distinto de production.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-medio-pago-0123456789abcdef0123456789";
process.env.MCP_HABILITADO = "1";
const jwt = (await import("jsonwebtoken")).default;
const { crearProductoVendible, abrirTurnoDePrueba, crearOperadorDeCaja } = await import("./fixturePos.mjs");
const { firmarTokenOperador, OperadorCookie } = await import("../../lib/operador.js");
const { DEFAULT_PERMISOS_SISTEMA, ENCARGADO } = await import("../../lib/rbac/systemRoles.js");
const rutaCrear = await import("../../app/api/pos-ventas/crear/route.js");
const rutaConsumo = await import("../../app/api/pos-ventas/consumo-personal/route.js");
const rutaReporte = await import("../../app/api/reportes-ventas/general/route.js");
const rutaMedioPago = await import("../../app/api/reportes-ventas/medio-pago/route.js");
const { revertirVenta } = await import("../../lib/pos-ventas/reversionVenta.js");
const { clienteDelMcp } = await import("./lib/porLaRutaDelMcp.mjs");

let pasadas = 0;
const fallas = [];
let seccionActual = "";
const seccion = (t) => { seccionActual = t; console.log(`\n── ${t} ${"─".repeat(Math.max(0, 64 - t.length))}`); };
function ok(t, cond, d = "falló") {
  if (cond) { pasadas += 1; console.log(`  ✓ ${t}`); }
  else { fallas.push(`[${seccionActual}] ${t} — ${d}`); console.log(`  ✗ ${t} — ${d}`); }
}
const json = (x) => JSON.stringify(x);
const igual = (t, o, e) => ok(t, json(o) === json(e), `esperado ${json(e)}, obtenido ${json(o)}`);
const plata = (n) => Number(Number(n).toFixed(2));

const marca = `ci-medio-pago-${Date.now()}`;
const DESDE = "2026-11-30";
const HASTA = "2026-12-06";

// ═══════════════════════════════════════════════════════════════════════════
// SIEMBRA
// ═══════════════════════════════════════════════════════════════════════════

const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
const grupoOtro = await c.grupo.create({ data: { nombre: `${marca}-otro` } });
// Mercado Pago cobra 7 %, como en producción.
await c.configuracionGrupo.create({ data: { grupoId: grupo.id, comisionMercadopago: 7 } });
await c.configuracionGrupo.create({ data: { grupoId: grupoOtro.id } });
const deposito = await c.local.create({ data: { nombre: `${marca}-depo`, es_deposito: true } });
const localA = await c.local.create({ data: { nombre: `${marca}-A` } });
const localB = await c.local.create({ data: { nombre: `${marca}-B` } });
const localX = await c.local.create({ data: { nombre: `${marca}-X` } });
await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: deposito.id } });
for (const [g, l] of [[grupo, localA], [grupo, localB], [grupoOtro, localX]]) await c.grupoLocal.create({ data: { grupoId: g.id, localId: l.id } });
for (const l of [deposito, localA, localB]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: true, allowNegativeStock: true } });

const rolAdmin = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
const rolEncargado = await c.rol.create({ data: { nombre: `${marca}-encargado`, permisos: DEFAULT_PERMISOS_SISTEMA[ENCARGADO] } });
const usuario = (nombre, rolId, localId) =>
  c.usuario.create({ data: { nombre: `${marca}-${nombre}`, email: `${marca}-${nombre}@ci.local`, passwordHash: "x", rolId, localId } });
const adminA = await usuario("admin-a", rolAdmin.id, localA.id);
const adminB = await usuario("admin-b", rolAdmin.id, localB.id);
const adminD = await usuario("admin-d", rolAdmin.id, deposito.id);
const encargadoA = await usuario("encargado-a", rolEncargado.id, localA.id);
ok("el ENCARGADO tiene reportes.ver: es un rol real que ve el reporte", DEFAULT_PERMISOS_SISTEMA[ENCARGADO].includes("reportes.ver"));

const sesion = (u, permisos = ["*"], esDeposito = false) =>
  jwt.sign({ id: u.id, nombre: u.nombre, email: u.email, rolId: null, rolNombre: null, permisos, esDuenoLocal: false, localId: u.localId, esDeposito }, process.env.AUTH_SECRET, { expiresIn: "1h" });
const opA = await crearOperadorDeCaja(c, { localId: localA.id, nombre: `${marca}-opA` });
const opB = await crearOperadorDeCaja(c, { localId: localB.id, nombre: `${marca}-opB` });
const opD = await crearOperadorDeCaja(c, { localId: deposito.id, nombre: `${marca}-opD` });
const cajaDe = { [localA.id]: [adminA, opA], [localB.id]: [adminB, opB], [deposito.id]: [adminD, opD] };
const cookieCaja = (local) => {
  const [u, op] = cajaDe[local.id];
  return [`erpazul_sesion=${sesion(u, ["*"], local.id === deposito.id)}`, `${OperadorCookie.nombre}=${firmarTokenOperador({ operadorId: op.id, nombre: op.nombre, localId: local.id })}`].join("; ");
};
const turno = {};
for (const l of [localA, localB, deposito]) turno[l.id] = await abrirTurnoDePrueba(c, { localId: l.id, vendedorId: cajaDe[l.id][0].id, operadorId: cajaDe[l.id][1].id });

const lata = await crearProductoVendible(c, { grupoId: grupo.id, localId: localA.id, nombre: `${marca}-lata`, precioVenta: 1000, precioCosto: 600, stock: 1000 });
const latasB = await crearProductoVendible(c, { grupoId: grupo.id, localId: localB.id, nombre: `${marca}-lataB`, precioVenta: 1000, precioCosto: 600, stock: 1000 });
const lataD = await crearProductoVendible(c, { grupoId: grupo.id, localId: deposito.id, nombre: `${marca}-lataD`, precioVenta: 1000, precioCosto: 600, stock: 1000 });
// El queso se vende por kilo: la ficha lo dice, `crearProductoVendible` la crea por unidad.
const queso = await crearProductoVendible(c, { grupoId: grupo.id, localId: localA.id, nombre: `${marca}-queso`, precioVenta: 12000, precioCosto: 8000, stock: 100 });
await c.productoBase.update({ where: { id: queso.baseId }, data: { unidad_medida: "kg" } });
// El costo que el POS congela en la venta es el del local: `crearProductoVendible`
// lo deja vacío, y la venta guardaría costo 0.
// La línea viaja con el costo que la caja leyó, como la manda el POS.
for (const [p, costo] of [[lata, 600], [latasB, 600], [lataD, 600], [queso, 8000]]) {
  await c.productoLocal.update({ where: { id: p.productoLocalId }, data: { precio_costo: costo } });
  p.costo = costo;
}
const clienteVinculadoA = await c.cliente.create({ data: { grupoId: grupo.id, localId: deposito.id, nombre: `${marca}-A interno`, localVinculadoId: localA.id } });

let nTxn = 0;
async function vender(local, lineas, pagos, { clienteId = null } = {}) {
  const total = lineas.reduce((a, l) => a + l.precio * l.cantidad, 0);
  const res = await rutaCrear.POST(new Request("http://ci/api/pos-ventas/crear", {
    method: "POST",
    headers: { cookie: cookieCaja(local), "content-type": "application/json" },
    body: json({
      clientTxnId: `${marca}-${++nTxn}`, localId: local.id, turnoId: turno[local.id].id, clienteId,
      formaPago: pagos.length > 1 ? "mixto" : pagos[0].medio.toLowerCase(), totalPantalla: total, pagos,
      items: lineas.map((l) => ({ productoBaseId: l.p.baseId, nombre: "x", precio: l.precio, cantidad: l.cantidad, precioCosto: l.p.costo, esServicio: false })),
    }),
  }));
  const r = await res.json().catch(() => ({}));
  if (res.status !== 200 || !r.ok) throw new Error(`crear venta ${nTxn}: ${res.status} ${r.error || json(r)}`);
  return r.ventaId;
}
const enHora = (id, iso) => c.venta.update({ where: { id }, data: { fecha: new Date(iso) } });

seccion("Siembra por las rutas reales");
const V = {
  // Lunes 30/11, 10:00: la semana de lunes a domingo cruza al 6/12.
  efectivo: await vender(localA, [{ p: lata, precio: 1000, cantidad: 2 }], [{ medio: "EFECTIVO", monto: 2000 }]),
  // Martes 1/12, 23:30: Mercado Pago, una lata y medio kilo de queso.
  mp: await vender(localA, [{ p: lata, precio: 1000, cantidad: 1 }, { p: queso, precio: 12000, cantidad: 0.5 }], [{ medio: "MERCADOPAGO", monto: 7000 }]),
  // Miércoles 2/12, 00:30: mixta, 300 en efectivo y 1.700 por Mercado Pago.
  mixta: await vender(localA, [{ p: lata, precio: 1000, cantidad: 2 }], [{ medio: "EFECTIVO", monto: 300 }, { medio: "MERCADOPAGO", monto: 1700 }]),
  // Martes 1/12, 12:00: se anula.
  anulada: await vender(localA, [{ p: lata, precio: 1000, cantidad: 1 }], [{ medio: "EFECTIVO", monto: 1000 }]),
  // Domingo 6/12, 15:00: con semana de domingo es OTRA semana.
  domingo: await vender(localA, [{ p: lata, precio: 1000, cantidad: 1 }], [{ medio: "EFECTIVO", monto: 1000 }]),
  // Local B, jueves 3/12, 15:00.
  enB: await vender(localB, [{ p: latasB, precio: 1000, cantidad: 3 }], [{ medio: "EFECTIVO", monto: 3000 }]),
  // Depósito: una comercial y una interna (al cliente vinculado al local A).
  depoComercial: await vender(deposito, [{ p: lataD, precio: 1000, cantidad: 1 }], [{ medio: "EFECTIVO", monto: 1000 }]),
  depoInterna: await vender(deposito, [{ p: lataD, precio: 1000, cantidad: 5 }], [{ medio: "EFECTIVO", monto: 5000 }], { clienteId: clienteVinculadoA.id }),
};
await enHora(V.efectivo, "2026-11-30T10:00:00-03:00");
await enHora(V.mp, "2026-12-01T23:30:00-03:00");
await enHora(V.mixta, "2026-12-02T00:30:00-03:00");
await enHora(V.anulada, "2026-12-01T12:00:00-03:00");
await enHora(V.domingo, "2026-12-06T15:00:00-03:00");
await enHora(V.enB, "2026-12-03T15:00:00-03:00");
await enHora(V.depoComercial, "2026-12-03T11:00:00-03:00");
await enHora(V.depoInterna, "2026-12-03T11:30:00-03:00");

{
  const venta = await c.venta.findUnique({
    where: { id: V.anulada },
    select: {
      id: true, numero: true, total: true, esFiado: true, clienteId: true, localId: true, operadorId: true, turnoId: true, version: true, anuladaEn: true,
      turno: { select: { id: true, cierre: true } },
      pagos: { select: { medio: true, monto: true } },
      detalles: { select: { id: true, nombre: true, productoLocalId: true, cantidadStock: true, componentes: { select: { productoLocalId: true, cantidad: true } } } },
    },
  });
  await c.$transaction((tx) => revertirVenta(tx, { venta, grupoId: grupo.id, usuarioId: adminA.id, motivo: "prueba medio de pago", versionEsperada: venta.version }));
}
const mpFila = await c.venta.findUnique({ where: { id: V.mp }, select: { comisionBancaria: true, comisionPendiente: true } });
igual("Mercado Pago cobró su 7 % al vender: 490 sobre 7.000", [plata(mpFila.comisionBancaria), mpFila.comisionPendiente], [490, false]);
ok("la anulada existe en el rango, marcada", (await c.venta.findUnique({ where: { id: V.anulada }, select: { anuladaEn: true } })).anuladaEn != null);
ok("la interna existe en el rango: tiene su remito", (await c.transferencia.findFirst({ where: { ventaId: V.depoInterna } })) != null);

// El costo de la lata sube DESPUÉS de vender: el análisis tiene que seguir con 600.
await c.productoBase.update({ where: { id: lata.baseId }, data: { precio_costo: 900 } });
await c.productoLocal.update({ where: { id: lata.productoLocalId }, data: { precio_costo: 900 } });

// ═══════════════════════════════════════════════════════════════════════════
// AYUDAS
// ═══════════════════════════════════════════════════════════════════════════

const cookieAdmin = (u) => `erpazul_sesion=${sesion(u)}; erpazul_grupo_activo=${grupo.id}`;
const cookieEncargado = `erpazul_sesion=${sesion(encargadoA, DEFAULT_PERMISOS_SISTEMA[ENCARGADO])}`;
async function get(ruta, url, cookie) {
  const req = new Request(url, { headers: { cookie } });
  req.nextUrl = new URL(req.url);
  const r = await ruta.GET(req);
  return { status: r.status, ...(await r.json().catch(() => ({}))) };
}
const analizar = (params, cookie = cookieAdmin(adminA)) =>
  get(rutaMedioPago, `http://ci/api/reportes-ventas/medio-pago?${new URLSearchParams({ fechaDesde: DESDE, fechaHasta: HASTA, ...params })}`, cookie);
const reporte = (localId, cookie = cookieAdmin(adminA)) =>
  get(rutaReporte, `http://ci/api/reportes-ventas/general?${new URLSearchParams({ fechaDesde: DESDE, fechaHasta: HASTA, localId: String(localId) })}`, cookie);
const medio = (r, m) => r.porMedio.find((x) => x.medio === m);
const fila = (r, f) => r.filas.filter((x) => Object.entries(f).every(([k, v]) => x[k] === v));

// ═══════════════════════════════════════════════════════════════════════════
// CASOS
// ═══════════════════════════════════════════════════════════════════════════

seccion("1 · Lo que no es venta no entra");
const antesDelConsumo = await analizar({ localId: String(localA.id), agrupacion: "semana" });
igual("la ruta contesta", [antesDelConsumo.status, antesDelConsumo.ok], [200, true]);
igual("cuatro tickets en A: sin la anulada", antesDelConsumo.totales.tickets, 4);
igual("bruto de A: 2.000 + 7.000 + 2.000 + 1.000, sin los 1.000 de la anulada", antesDelConsumo.totales.importeBruto, 12000);
{
  const empleado = await c.empleado.create({ data: { nombre: `${marca}-empleada`, localId: localA.id } });
  const req = new Request("http://ci/api/pos-ventas/consumo-personal", {
    method: "POST",
    headers: { cookie: cookieCaja(localA), "content-type": "application/json" },
    body: json({ turnoId: turno[localA.id].id, empleadoId: empleado.id, idempotencyKey: `${marca}-consumo`, items: [{ productoBaseId: lata.baseId, nombre: "x", precio: 1000, cantidad: 4, precioCosto: 600, modoVentaLinea: "NORMAL" }] }),
  });
  req.nextUrl = new URL(req.url);
  const r = await rutaConsumo.POST(req);
  const cuerpo = await r.json().catch(() => ({}));
  igual("el consumo del personal se registra por su ruta", [r.status, cuerpo.ok], [200, true]);
  await c.consumoPersonal.updateMany({ where: { localId: localA.id }, data: { createdAt: new Date("2026-12-01T13:00:00-03:00") } });
  ok("y existe en el rango", (await c.consumoPersonal.count({ where: { localId: localA.id, createdAt: { gte: new Date("2026-11-30T03:00:00Z"), lte: new Date("2026-12-07T02:59:59Z") } } })) === 1);
}
const conConsumo = await analizar({ localId: String(localA.id), agrupacion: "semana" });
igual("el consumo no suma: mismos tickets, bruto y costo", [conConsumo.totales.tickets, conConsumo.totales.importeBruto, conConsumo.totales.costo], [antesDelConsumo.totales.tickets, antesDelConsumo.totales.importeBruto, antesDelConsumo.totales.costo]);
const depo = await analizar({ localId: String(deposito.id) }, cookieAdmin(adminD));
igual("en el depósito solo la comercial: la interna no entra", [depo.totales.tickets, depo.totales.importeBruto], [1, 1000]);

seccion("2 · Pago mixto: se parte sin duplicar");
const r = conConsumo;
igual("efectivo: 2.000 + 300 + 1.000", medio(r, "efectivo").importeBruto, 3300);
igual("mercadopago: 7.000 + 1.700", medio(r, "mercadopago").importeBruto, 8700);
igual("la comisión es toda de Mercado Pago: 490 + 119", [medio(r, "mercadopago").comisiones, medio(r, "efectivo").comisiones], [609, 0]);
igual("el ticket de la mixta va entero a Mercado Pago (el mayor)", [medio(r, "efectivo").tickets, medio(r, "mercadopago").tickets], [2, 2]);
igual("tipoReal de Mercado Pago sin modalidad: no registrado", medio(r, "mercadopago").tipoReal, "no registrado");
igual("participación: 3.300 y 8.700 sobre 12.000", [medio(r, "efectivo").participacionPct, medio(r, "mercadopago").participacionPct], [27.5, 72.5]);
ok("el control cierra: por medio contra sin separar", r.control.aplica && r.control.cierra, json(r.control));
igual("diferencias en cero, peso por peso", Object.values(r.control.diferencias), [0, 0, 0, 0, 0, 0]);
{
  const sum = (k) => plata(r.porMedio.reduce((a, m) => a + m[k], 0));
  igual("Σ por medio = totales, en los cinco importes", ["importeBruto", "costo", "comisiones", "netoRecibido", "gananciaNeta"].map(sum), ["importeBruto", "costo", "comisiones", "netoRecibido", "gananciaNeta"].map((k) => r.totales[k]));
}
{
  const dia = await analizar({ localId: String(localA.id), agrupacion: "dia" });
  const ef = fila(dia, { nombre: `${marca}-lata`, medio: "efectivo" }).find((x) => x.periodo.desde === "2026-12-02");
  const mp = fila(dia, { nombre: `${marca}-lata`, medio: "mercadopago" }).find((x) => x.periodo.desde === "2026-12-02");
  igual("la lata de la mixta en efectivo: 300 de bruto y cantidad 0", [ef.importeBruto, ef.cantidad, ef.tickets], [300, 0, 0]);
  igual("en Mercado Pago: 1.700, las 2 latas y el ticket", [mp.importeBruto, mp.cantidad, mp.tickets], [1700, 2, 1]);
  igual("el costo (1.200) se parte igual: 180 y 1.020", [ef.costo, mp.costo], [180, 1020]);
}

seccion("3 · Costo histórico, no el actual");
{
  const latas = fila(r, { nombre: `${marca}-lata` });
  const unidades = latas.reduce((a, x) => a + x.cantidad, 0);
  const costo = plata(latas.reduce((a, x) => a + x.costo, 0));
  igual("6 latas vendidas a costo 600 = 3.600, aunque hoy cuesten 900", [unidades, costo], [6, 3600]);
  const ahora = await c.productoBase.findUnique({ where: { id: lata.baseId }, select: { precio_costo: true } });
  igual("y el costo actual de la ficha es 900 (la contraprueba)", Number(ahora.precio_costo), 900);
}

seccion("4 · Franja que cruza la medianoche");
{
  const f = await analizar({ localId: String(localA.id), franjas: "08:00-16:00,16:00-22:00,22:00-02:00" });
  const de = (e) => f.porFranja.find((x) => x.franja === e);
  igual("22:00–02:00 junta las 23:30 del 1/12 y las 00:30 del 2/12", [de("22:00–02:00").tickets, de("22:00–02:00").importeBruto], [2, 9000]);
  igual("08:00–16:00: la del lunes 10:00 y la del domingo 15:00", [de("08:00–16:00").tickets, de("08:00–16:00").importeBruto], [2, 3000]);
  igual("16:00–22:00 sin ventas no aparece", de("16:00–22:00"), undefined);
  const sinFin = await analizar({ localId: String(localA.id), franjas: "16:00-00:00" });
  igual("16:00–00:00 es hasta el fin del día: la de las 23:30 sola", [sinFin.parametros.franjas, sinFin.totales.tickets], [["16:00–24:00"], 1]);
  const pisan = await analizar({ localId: String(localA.id), franjas: "08:00-16:00,15:00-18:00" });
  igual("franjas que se pisan: 400, una venta contaría dos veces", pisan.status, 400);
}

seccion("5 · Semana que cruza de mes");
{
  const lun = await analizar({ localId: String(localA.id), agrupacion: "semana" });
  igual("de lunes: una sola semana, del 30/11 al 6/12", lun.porPeriodo.map((p) => [p.periodo.desde, p.periodo.hasta, p.tickets]), [["2026-11-30", "2026-12-06", 4]]);
  const dom = await analizar({ localId: String(localA.id), agrupacion: "semana", inicioSemana: "domingo" });
  igual("de domingo: 29/11–5/12 con tres, y 6/12–12/12 con una",
    dom.porPeriodo.map((p) => [p.periodo.desde, p.periodo.hasta, p.tickets]), [["2026-11-29", "2026-12-05", 3], ["2026-12-06", "2026-12-12", 1]]);
  igual("la comparación entre períodos dice la variación", dom.porPeriodo[1].variacionBrutoPct, plata(((1000 - 11000) / 11000) * 100));
  const mes = await analizar({ localId: String(localA.id), agrupacion: "mes" });
  igual("por mes: noviembre y diciembre", mes.porPeriodo.map((p) => [p.periodo.desde, p.periodo.hasta, p.importeBruto]), [["2026-11-01", "2026-11-30", 2000], ["2026-12-01", "2026-12-31", 10000]]);
}

seccion("6 · Por kilo y por unidad, sin sumar cantidades");
{
  const q = fila(r, { nombre: `${marca}-queso` });
  igual("el queso sale en kg: 0,5", q.map((x) => [x.unidad, x.cantidad]), [["kg", 0.5]]);
  igual("la lata sale en unidad", [...new Set(fila(r, { nombre: `${marca}-lata` }).map((x) => x.unidad))], ["unidad"]);
  ok("ningún total que mezcla productos trae cantidad",
    [r.totales, ...r.porMedio, ...r.porFranja, ...r.porLocal, ...r.porPeriodo].every((x) => !("cantidad" in x)));
  const queso4 = await analizar({ localId: String(localA.id), productoId: String(queso.baseId) });
  igual("con productoId, los totales son del producto: 6.000 de bruto", [queso4.totales.importeBruto, queso4.control.aplica], [6000, false]);
}

seccion("7 · Quién ve qué");
{
  const ajeno = await analizar({ localId: String(localB.id) }, cookieEncargado);
  igual("un encargado de A pidiendo B: 403", ajeno.status, 403);
  const todosNoAdmin = await analizar({ alcance: "todos" }, cookieEncargado);
  igual("un encargado pidiendo todos: 403", todosNoAdmin.status, 403);
  const propio = await analizar({ localId: String(localA.id) }, cookieEncargado);
  igual("su propio local, sí", [propio.status, propio.totales?.tickets], [200, 4]);
  const otroGrupo = await analizar({ localId: String(localX.id) });
  igual("un admin pidiendo un local de otro grupo: 403", otroGrupo.status, 403);
  const todos = await analizar({ alcance: "todos" });
  igual("un admin con todos: su grupo (depósito, A y B), sin X", todos.locales.map((l) => l.id).sort((a, b) => a - b), [deposito.id, localA.id, localB.id].sort((a, b) => a - b));
  igual("y la comparación entre locales", todos.porLocal.map((l) => [l.localId, l.tickets, l.importeBruto]), [[deposito.id, 1, 1000], [localA.id, 4, 12000], [localB.id, 1, 3000]].sort((a, b) => a[0] - b[0]));
  ok("todos también cierra", todos.control.cierra, json(todos.control));
}

seccion("8 · No escribe nada");
{
  const tablas = (await c.$queryRaw`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`).map((t) => t.tablename);
  const huella = async () => {
    const h = {};
    for (const t of tablas) h[t] = Number((await c.$queryRawUnsafe(`SELECT COUNT(*)::int AS n FROM "${t}"`))[0].n);
    return h;
  };
  const antes = await huella();
  for (const params of [{ localId: String(localA.id), franjas: "22:00-02:00" }, { alcance: "todos", agrupacion: "dia", orden: "ganancia" }]) await analizar(params);
  const despues = await huella();
  const cambiaron = tablas.filter((t) => antes[t] !== despues[t]);
  igual(`las ${tablas.length} tablas tienen las mismas filas antes y después`, cambiaron, []);
}

seccion("9 · Paridad con Reportes de ventas");
for (const [local, cookie] of [[localA, cookieAdmin(adminA)], [localB, cookieAdmin(adminB)], [deposito, cookieAdmin(adminD)]]) {
  const rep = await reporte(local.id, cookie);
  const an = await analizar({ localId: String(local.id), limite: "100" }, cookie);
  const s = rep.resumen;
  igual(`${local.nombre}: bruto, costo, comisión, neto y ganancia idénticos al reporte`,
    [an.totales.importeBruto, an.totales.costo, an.totales.comisiones, an.totales.netoRecibido, an.totales.gananciaNeta, an.totales.tickets],
    [Number(s.totalBruto), Number(s.totalCostos), Number(s.totalComisiones), Number(s.totalNeto), Number(s.gananciaNeta), s.cantidadVentas]);
  igual(`${local.nombre}: el desglose por medio, idéntico`,
    an.porMedio.map((m) => [m.medio, m.importeBruto, m.comisiones]).sort(),
    rep.desglosePago.map((d) => [d.formaPago, plata(d.total), plata(d.comision)]).sort());
  const prod = rep.productosPorOrden.vendidos;
  const sumaRep = (k) => plata(prod.reduce((a, p) => a + p[k], 0));
  const sumaAn = (k) => plata(an.filas.reduce((a, f) => a + f[k], 0));
  igual(`${local.nombre}: la suma de los productos, idéntica (cobrado, costo, comisión, ganancia)`,
    [sumaAn("importeBruto"), sumaAn("costo"), sumaAn("comisiones"), sumaAn("gananciaNeta")],
    [sumaRep("cobrado"), sumaRep("totalCosto"), sumaRep("comision"), sumaRep("ganancia")]);
}

seccion("10 · Por la ruta del MCP");
{
  const mcp = clienteDelMcp(c, { prefijo: marca });
  const res = await mcp.herramienta("analizar_ventas_por_medio_pago", adminA, { localId: localA.id, desde: DESDE, hasta: HASTA, franjas: [{ desde: "22:00", hasta: "02:00" }], mediosPago: ["mercadopago"] });
  igual("la herramienta está publicada, pasa el esquema y contesta", [res.error, res.datos?.ok], [false, true]);
  igual("con mediosPago solo Mercado Pago: 7.000 + 1.700", res.datos?.totales?.importeBruto, 8700);
  const ajena = await mcp.herramienta("analizar_ventas_por_medio_pago", encargadoA, { localId: localB.id, desde: DESDE, hasta: HASTA });
  ok("por el MCP, el encargado de A pidiendo B tampoco entra", ajena.error && !ajena.datos?.totales, ajena.texto.slice(0, 120));
}

// ═══════════════════════════════════════════════════════════════════════════

console.log(`\n${pasadas} pasaron, ${fallas.length} fallaron`);
if (fallas.length) {
  for (const f of fallas) console.log(`  ✗ ${f}`);
  process.exit(1);
}
await c.$disconnect();
process.exit(0);
