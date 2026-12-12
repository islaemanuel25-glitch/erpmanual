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
//  10. por la ruta del MCP: la herramienta está en tools/list y contesta;
//  11. con modalidades guardadas, cada una es su fila ("Mercado Pago · Débito
//      o QR") y sus filas suman exacto el total del medio, que se compara
//      contra la consulta filtrada por el medio solo.
//
// Y del 2026-12-12 en adelante: cada período se corta al rango pedido (5), y
// "todos" son las ubicaciones que el usuario ve en Reportes (7).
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
// C cobra Mercado Pago con modalidades: "Débito o QR" y "Crédito".
const localC = await c.local.create({ data: { nombre: `${marca}-C` } });
await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: deposito.id } });
for (const [g, l] of [[grupo, localA], [grupo, localB], [grupo, localC], [grupoOtro, localX]]) await c.grupoLocal.create({ data: { grupoId: g.id, localId: l.id } });
for (const l of [deposito, localA, localB, localC]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: true, allowNegativeStock: true } });

const rolAdmin = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
const rolEncargado = await c.rol.create({ data: { nombre: `${marca}-encargado`, permisos: DEFAULT_PERMISOS_SISTEMA[ENCARGADO] } });
const usuario = (nombre, rolId, localId) =>
  c.usuario.create({ data: { nombre: `${marca}-${nombre}`, email: `${marca}-${nombre}@ci.local`, passwordHash: "x", rolId, localId } });
const adminA = await usuario("admin-a", rolAdmin.id, localA.id);
const adminB = await usuario("admin-b", rolAdmin.id, localB.id);
const adminD = await usuario("admin-d", rolAdmin.id, deposito.id);
const adminC = await usuario("admin-c", rolAdmin.id, localC.id);
// Sin local fijo: el administrador que elige ubicación, de cualquier grupo.
const adminGlobal = await usuario("admin-global", rolAdmin.id, null);
const encargadoA = await usuario("encargado-a", rolEncargado.id, localA.id);
ok("el ENCARGADO tiene reportes.ver: es un rol real que ve el reporte", DEFAULT_PERMISOS_SISTEMA[ENCARGADO].includes("reportes.ver"));

const sesion = (u, permisos = ["*"], esDeposito = false) =>
  jwt.sign({ id: u.id, nombre: u.nombre, email: u.email, rolId: null, rolNombre: null, permisos, esDuenoLocal: false, localId: u.localId, esDeposito }, process.env.AUTH_SECRET, { expiresIn: "1h" });
const opA = await crearOperadorDeCaja(c, { localId: localA.id, nombre: `${marca}-opA` });
const opB = await crearOperadorDeCaja(c, { localId: localB.id, nombre: `${marca}-opB` });
const opD = await crearOperadorDeCaja(c, { localId: deposito.id, nombre: `${marca}-opD` });
const opC = await crearOperadorDeCaja(c, { localId: localC.id, nombre: `${marca}-opC` });
const cajaDe = { [localA.id]: [adminA, opA], [localB.id]: [adminB, opB], [deposito.id]: [adminD, opD], [localC.id]: [adminC, opC] };
const cookieCaja = (local) => {
  const [u, op] = cajaDe[local.id];
  return [`erpazul_sesion=${sesion(u, ["*"], local.id === deposito.id)}`, `${OperadorCookie.nombre}=${firmarTokenOperador({ operadorId: op.id, nombre: op.nombre, localId: local.id })}`].join("; ");
};
const turno = {};
for (const l of [localA, localB, deposito, localC]) turno[l.id] = await abrirTurnoDePrueba(c, { localId: l.id, vendedorId: cajaDe[l.id][0].id, operadorId: cajaDe[l.id][1].id });

const lata = await crearProductoVendible(c, { grupoId: grupo.id, localId: localA.id, nombre: `${marca}-lata`, precioVenta: 1000, precioCosto: 600, stock: 1000 });
const latasB = await crearProductoVendible(c, { grupoId: grupo.id, localId: localB.id, nombre: `${marca}-lataB`, precioVenta: 1000, precioCosto: 600, stock: 1000 });
const lataD = await crearProductoVendible(c, { grupoId: grupo.id, localId: deposito.id, nombre: `${marca}-lataD`, precioVenta: 1000, precioCosto: 600, stock: 1000 });
const lataC = await crearProductoVendible(c, { grupoId: grupo.id, localId: localC.id, nombre: `${marca}-lataC`, precioVenta: 500, precioCosto: 300, stock: 1000 });
// El queso se vende por kilo: la ficha lo dice, `crearProductoVendible` la crea por unidad.
const queso = await crearProductoVendible(c, { grupoId: grupo.id, localId: localA.id, nombre: `${marca}-queso`, precioVenta: 12000, precioCosto: 8000, stock: 100 });
await c.productoBase.update({ where: { id: queso.baseId }, data: { unidad_medida: "kg" } });
// El costo que el POS congela en la venta es el del local: `crearProductoVendible`
// lo deja vacío, y la venta guardaría costo 0.
// La línea viaja con el costo que la caja leyó, como la manda el POS.
for (const [p, costo] of [[lata, 600], [latasB, 600], [lataD, 600], [queso, 8000], [lataC, 300]]) {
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
      formaPago: pagos.length > 1 ? "mixto" : (pagos[0].medio ?? "mercadopago").toLowerCase(), totalPantalla: total, pagos,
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

// Local C. Primero Mercado Pago SIN modalidad, como cobraba antes de
// configurarlas; después el medio con sus dos modalidades, por la ruta real
// ({ medioCobroLocalId, modalidadId, monto }), que congela medioNombre,
// modalidadNombre y, en `medio`, el tipo contable de la modalidad.
V.cSinModalidad = await vender(localC, [{ p: lataC, precio: 500, cantidad: 2 }], [{ medio: "MERCADOPAGO", monto: 1000 }]);
const medioMPC = await c.medioCobroLocal.create({
  data: { localId: localC.id, nombre: "Mercado Pago", activo: true, orden: 10, tipoContable: "MERCADOPAGO", procesador: "MERCADOPAGO" },
});
const modQR = await c.medioCobroModalidadLocal.create({
  data: { medioCobroLocalId: medioMPC.id, nombre: "Débito o QR", tipoContable: "DEBITO", recargoPct: 0, comisionPct: 3, orden: 1 },
});
const modCredito = await c.medioCobroModalidadLocal.create({
  data: { medioCobroLocalId: medioMPC.id, nombre: "Crédito", tipoContable: "CREDITO", recargoPct: 0, comisionPct: 6, orden: 2 },
});
V.cQR = await vender(localC, [{ p: lataC, precio: 500, cantidad: 4 }], [{ medioCobroLocalId: medioMPC.id, modalidadId: modQR.id, monto: 2000 }]);
V.cCredito = await vender(localC, [{ p: lataC, precio: 500, cantidad: 2 }], [{ medioCobroLocalId: medioMPC.id, modalidadId: modCredito.id, monto: 1000 }]);
// Mixta: 500 en efectivo y 1.500 con Débito o QR.
V.cMixta = await vender(localC, [{ p: lataC, precio: 500, cantidad: 4 }], [{ medio: "EFECTIVO", monto: 500 }, { medioCobroLocalId: medioMPC.id, modalidadId: modQR.id, monto: 1500 }]);
await enHora(V.cSinModalidad, "2026-12-01T10:00:00-03:00");
await enHora(V.cQR, "2026-12-02T11:00:00-03:00");
await enHora(V.cCredito, "2026-12-03T12:00:00-03:00");
await enHora(V.cMixta, "2026-12-04T17:00:00-03:00");
igual("C: lo que congeló cada pago (medio, medioNombre, modalidad)",
  (await c.ventaPago.findMany({ where: { ventaId: { in: [V.cQR, V.cCredito] } }, orderBy: { ventaId: "asc" }, select: { medio: true, medioNombre: true, modalidadNombre: true, comision: true } }))
    .map((p) => [p.medio, p.medioNombre, p.modalidadNombre, plata(p.comision)]),
  [["DEBITO", "Mercado Pago", "Débito o QR", 60], ["CREDITO", "Mercado Pago", "Crédito", 60]]);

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
const cookieGlobal = `erpazul_sesion=${sesion(adminGlobal)}`;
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
const MP_SIN = "Mercado Pago · sin registrar";
igual("efectivo: 2.000 + 300 + 1.000", medio(r, "Efectivo").importeBruto, 3300);
igual("Mercado Pago sin modalidad: 7.000 + 1.700", medio(r, MP_SIN).importeBruto, 8700);
igual("la comisión es toda de Mercado Pago: 490 + 119", [medio(r, MP_SIN).comisiones, medio(r, "Efectivo").comisiones], [609, 0]);
igual("el ticket de la mixta va entero a Mercado Pago (el mayor)", [medio(r, "Efectivo").tickets, medio(r, MP_SIN).tickets], [2, 2]);
igual("Mercado Pago sin modalidad: tipoReal no registrado, sin tipoModalidad", [medio(r, MP_SIN).tipoReal, medio(r, MP_SIN).tipoModalidad], ["no registrado", null]);
igual("participación: 3.300 y 8.700 sobre 12.000", [medio(r, "Efectivo").participacionPct, medio(r, MP_SIN).participacionPct], [27.5, 72.5]);
ok("el control cierra: por medio contra sin separar", r.control.aplica && r.control.cierra, json(r.control));
igual("diferencias en cero, peso por peso", Object.values(r.control.diferencias), [0, 0, 0, 0, 0, 0]);
{
  const sum = (k) => plata(r.porMedio.reduce((a, m) => a + m[k], 0));
  igual("Σ por medio = totales, en los cinco importes", ["importeBruto", "costo", "comisiones", "netoRecibido", "gananciaNeta"].map(sum), ["importeBruto", "costo", "comisiones", "netoRecibido", "gananciaNeta"].map((k) => r.totales[k]));
}
{
  const dia = await analizar({ localId: String(localA.id), agrupacion: "dia" });
  const ef = fila(dia, { nombre: `${marca}-lata`, medio: "Efectivo" }).find((x) => x.periodo.desde === "2026-12-02");
  const mp = fila(dia, { nombre: `${marca}-lata`, medio: MP_SIN }).find((x) => x.periodo.desde === "2026-12-02");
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
  // Cada período, cortado al rango pedido (30/11 al 6/12): ni el 29/11 ni el
  // 7/12 en adelante se consultaron.
  igual("de domingo: 30/11–5/12 con tres, y el 6/12 solo con una",
    dom.porPeriodo.map((p) => [p.periodo.desde, p.periodo.hasta, p.tickets]), [["2026-11-30", "2026-12-05", 3], ["2026-12-06", "2026-12-06", 1]]);
  igual("la comparación entre períodos dice la variación", dom.porPeriodo[1].variacionBrutoPct, plata(((1000 - 11000) / 11000) * 100));
  const mes = await analizar({ localId: String(localA.id), agrupacion: "mes" });
  igual("por mes: noviembre (solo el 30) y diciembre (hasta el 6)", mes.porPeriodo.map((p) => [p.periodo.desde, p.periodo.hasta, p.importeBruto]), [["2026-11-30", "2026-11-30", 2000], ["2026-12-01", "2026-12-06", 10000]]);
  // Un rango que empieza y termina a mitad de semana: martes 1/12 al jueves 3/12.
  const medio3 = await analizar({ localId: String(localA.id), agrupacion: "semana", fechaDesde: "2026-12-01", fechaHasta: "2026-12-03" });
  igual("del martes al jueves: una semana, 1/12–3/12, con la de las 23:30 y la de las 00:30",
    medio3.porPeriodo.map((p) => [p.periodo.desde, p.periodo.hasta, p.tickets]), [["2026-12-01", "2026-12-03", 2]]);
  ok("y las filas de productos dicen el mismo período", medio3.filas.length > 0 && medio3.filas.every((f) => f.periodo.desde === "2026-12-01" && f.periodo.hasta === "2026-12-03"), json(medio3.filas.map((f) => f.periodo)));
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
  igual("un encargado pidiendo todos: solo el suyo, como en Reportes", [todosNoAdmin.status, todosNoAdmin.locales?.map((l) => l.id)], [200, [localA.id]]);
  const propio = await analizar({ localId: String(localA.id) }, cookieEncargado);
  igual("su propio local, sí", [propio.status, propio.totales?.tickets], [200, 4]);
  const otroGrupo = await analizar({ localId: String(localX.id) });
  igual("un admin pidiendo un local de otro grupo: 403", otroGrupo.status, 403);
  const todos = await analizar({ alcance: "todos" });
  igual("un admin con local fijo y todos: su grupo (depósito, A, B y C), sin X", todos.locales.map((l) => l.id).sort((a, b) => a - b), [deposito.id, localA.id, localB.id, localC.id].sort((a, b) => a - b));
  igual("y la comparación entre locales", todos.porLocal.map((l) => [l.localId, l.tickets, l.importeBruto]),
    [[deposito.id, 1, 1000], [localA.id, 4, 12000], [localB.id, 1, 3000], [localC.id, 4, 6000]].sort((a, b) => a[0] - b[0]));
  ok("todos también cierra", todos.control.cierra, json(todos.control));
  // Un administrador sin local fijo elige cualquier ubicación en Reportes: los
  // locales de los DOS grupos. Antes tomaba solo el grupo de la primera.
  const global = await analizar({ alcance: "todos" }, cookieGlobal);
  const ve = new Set(global.locales?.map((l) => l.id));
  ok("un admin global con todos: los dos grupos (depósito, A, B, C y X)", global.status === 200 && [deposito.id, localA.id, localB.id, localC.id, localX.id].every((id) => ve.has(id)), json(global.locales));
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
for (const [local, cookie] of [[localA, cookieAdmin(adminA)], [localB, cookieAdmin(adminB)], [deposito, cookieAdmin(adminD)], [localC, cookieAdmin(adminC)]]) {
  const rep = await reporte(local.id, cookie);
  const an = await analizar({ localId: String(local.id), limite: "100" }, cookie);
  const s = rep.resumen;
  igual(`${local.nombre}: bruto, costo, comisión, neto y ganancia idénticos al reporte`,
    [an.totales.importeBruto, an.totales.costo, an.totales.comisiones, an.totales.netoRecibido, an.totales.gananciaNeta, an.totales.tickets],
    [Number(s.totalBruto), Number(s.totalCostos), Number(s.totalComisiones), Number(s.totalNeto), Number(s.gananciaNeta), s.cantidadVentas]);
  // El reporte desglosa por tipo contable (`desglosarPorMedio`): las filas del
  // análisis, juntadas por el suyo, tienen que dar lo mismo.
  const porTipo = {};
  for (const m of an.porMedio) {
    porTipo[m.tipoContable] ??= [m.tipoContable, 0, 0];
    porTipo[m.tipoContable][1] = plata(porTipo[m.tipoContable][1] + m.importeBruto);
    porTipo[m.tipoContable][2] = plata(porTipo[m.tipoContable][2] + m.comisiones);
  }
  igual(`${local.nombre}: el desglose por medio, idéntico`,
    Object.values(porTipo).sort(),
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

seccion("11 · Medio y modalidad");
{
  const cookie = cookieAdmin(adminC);
  const rc = await analizar({ localId: String(localC.id), franjas: "00:00-16:00,16:00-24:00" }, cookie);
  const de = (m) => medio(rc, m);
  igual("cada modalidad, su fila: bruto, comisión y tickets",
    ["Mercado Pago · Débito o QR", "Mercado Pago · Crédito", MP_SIN, "Efectivo"].map((m) => [m, de(m)?.importeBruto, de(m)?.comisiones, de(m)?.tickets]),
    [["Mercado Pago · Débito o QR", 3500, 105, 2], ["Mercado Pago · Crédito", 1000, 60, 1], [MP_SIN, 1000, 70, 1], ["Efectivo", 500, 0, 0]]);
  igual("el tipo de cada modalidad, y el no registrado sin inferir",
    [de("Mercado Pago · Débito o QR").tipoModalidad, de("Mercado Pago · Crédito").tipoModalidad, de(MP_SIN).tipoModalidad, de(MP_SIN).tipoReal],
    ["DEBITO", "CREDITO", null, "no registrado"]);
  const mpC = rc.porMedioCobro.find((g) => g.medioCobro === "Mercado Pago");
  const suma = (k) => plata(rc.porMedio.filter((m) => m.medioCobro === "Mercado Pago").reduce((a, m) => a + m[k], 0));
  const IMP = ["importeBruto", "costo", "comisiones", "netoRecibido", "gananciaNeta", "tickets"];
  igual("Σ de las modalidades de Mercado Pago = su total, en los cinco importes y los tickets", IMP.map(suma), IMP.map((k) => mpC[k]));
  // El total del medio sacado por OTRO camino: la consulta filtrada por el
  // medio solo, que es la que el filtro usa (con todas sus modalidades).
  const soloMP = await analizar({ localId: String(localC.id), mediosPago: "mercadopago" }, cookie);
  igual("el medio solo, como filtro: el mismo total que la suma de sus modalidades",
    IMP.map((k) => soloMP.totales[k]), IMP.map((k) => mpC[k]));
  igual("participación del medio: 5.500 de 6.000", mpC.participacionPct, plata((5500 / 6000) * 100));
  const credito = await analizar({ localId: String(localC.id), mediosPago: "Mercado Pago · Crédito" }, cookie);
  igual("filtro medio + modalidad: solo Crédito", [credito.totales.importeBruto, credito.porMedio.map((m) => m.medio)], [1000, ["Mercado Pago · Crédito"]]);
  const sin = await analizar({ localId: String(localC.id), mediosPago: "mercadopago:sin registrar" }, cookie);
  igual("filtro 'sin registrar': solo la que no guardó modalidad", [sin.totales.importeBruto, sin.porMedio.map((m) => m.medio)], [1000, [MP_SIN]]);
  const franja = (m, f) => rc.porMedioYFranja.find((x) => x.medio === m && x.franja === f);
  igual("por franja, con la misma separación: la mixta de las 17:00 en 16–24",
    [franja("Mercado Pago · Débito o QR", "16:00–24:00")?.importeBruto, franja("Mercado Pago · Débito o QR", "00:00–16:00")?.importeBruto, franja("Efectivo", "16:00–24:00")?.importeBruto],
    [1500, 2000, 500]);
  igual("Σ de medio × franja = totales", plata(rc.porMedioYFranja.reduce((a, x) => a + x.importeBruto, 0)), rc.totales.importeBruto);
  ok("y el total sigue cerrando contra la venta entera", rc.control.cierra, json(rc.control));
}

// ═══════════════════════════════════════════════════════════════════════════

console.log(`\n${pasadas} pasaron, ${fallas.length} fallaron`);
if (fallas.length) {
  for (const f of fallas) console.log(`  ✗ ${f}`);
  process.exit(1);
}
await c.$disconnect();
process.exit(0);
