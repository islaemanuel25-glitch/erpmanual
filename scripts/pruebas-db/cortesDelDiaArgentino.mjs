// EL DÍA SE CORTA CON LA HORA DE ARGENTINA, NO CON LA DEL SERVIDOR (2026-12-26).
//
//   DATABASE_URL=… npm run test:db -- cortesDelDiaArgentino
//
// En producción el proceso corre en UTC. Cuatro rutas armaban el corte del día
// sin decir la zona: "Ventas hoy" del Panel volvía a cero a las 21, y Ganancia
// de compras, el ranking de clientes y la Bitácora dejaban afuera lo hecho entre
// las 21 y la medianoche del último día. Por las rutas reales, con el proceso en
// UTC:
//
//   1. el Panel a las 21:30: cuenta la venta de las 10 y la de las 21:15, y las
//      tres consultas (ventas, items, comisión pendiente) hablan del mismo día;
//   2. el Panel a las 00:10: no cuenta las del día anterior;
//   3. las otras tres con desde y hasta en el mismo día: entra lo de las 22 de
//      ese día, no entra lo de las 22 del anterior;
//   4. sin fechas y con fechas inválidas: lo mismo que siempre.
//
// Las ventas entran por `/api/pos-ventas/crear`. Escrito directo: la HORA de
// cada venta (`crear` fecha "ahora"), la compra recibida y las filas de la
// bitácora, que acá solo importan por su instante. Los importes son todos
// distintos a propósito: con el corte corrido entra una y sale otra, y una
// cantidad sola daría lo mismo.
//
// Nivel ESCRITURA: host local y NODE_ENV distinto de production.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

process.env.TZ = "UTC";
const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-cortes-dia-0123456789abcdef0123456789";
const jwt = (await import("jsonwebtoken")).default;
const { crearProductoVendible, abrirTurnoDePrueba, crearOperadorDeCaja } = await import("./fixturePos.mjs");
const { firmarTokenOperador, OperadorCookie } = await import("../../lib/operador.js");
const rutaCrear = await import("../../app/api/pos-ventas/crear/route.js");
const rutaPanel = await import("../../app/api/dashboard/resumen/route.js");
const rutaGanancia = await import("../../app/api/compras-proveedor/ganancia/route.js");
const rutaRanking = await import("../../app/api/clientes/analytics/ranking/route.js");
const rutaBitacora = await import("../../app/api/auditoria/listar/route.js");

let pasadas = 0;
const fallas = [];
let seccionActual = "";
const seccion = (t) => { seccionActual = t; console.log(`\n── ${t} ${"─".repeat(Math.max(0, 64 - t.length))}`); };
const json = (x) => JSON.stringify(x);
function igual(t, obtenido, esperado) {
  if (json(obtenido) === json(esperado)) { pasadas += 1; console.log(`  ✓ ${t}`); return; }
  const d = `esperado ${json(esperado)}, obtenido ${json(obtenido)}`;
  fallas.push(`[${seccionActual}] ${t} — ${d}`);
  console.log(`  ✗ ${t} — ${d}`);
}

/** Corre `fn` con el reloj del proceso parado en ese instante. */
async function aLas(iso, fn) {
  const Real = globalThis.Date;
  const ahora = Real.parse(iso);
  globalThis.Date = class extends Real {
    constructor(...a) { super(...(a.length ? a : [ahora])); }
    static now() { return ahora; }
  };
  try { return await fn(); } finally { globalThis.Date = Real; }
}

// ═══════════════════════════════════════════════════════════════════════════
// SIEMBRA
// ═══════════════════════════════════════════════════════════════════════════

const marca = `ci-cortes-dia-${Date.now()}`;
const grupo = await c.grupo.create({ data: { nombre: marca } });
// Sin comisión de Mercado Pago: esa venta queda con la comisión pendiente.
await c.configuracionGrupo.create({ data: { grupoId: grupo.id } });
const local = await c.local.create({ data: { nombre: marca } });
await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: local.id } });
await c.configuracionLocal.create({ data: { localId: local.id, exigirOperador: true, allowNegativeStock: true } });
const rol = await c.rol.create({ data: { nombre: marca, permisos: ["*"] } });
const admin = await c.usuario.create({ data: { nombre: marca, email: `${marca}@ci.local`, passwordHash: "x", rolId: rol.id, localId: local.id } });
const operador = await crearOperadorDeCaja(c, { localId: local.id, nombre: marca });
const turno = await abrirTurnoDePrueba(c, { localId: local.id, vendedorId: admin.id, operadorId: operador.id });
const lata = await crearProductoVendible(c, { grupoId: grupo.id, localId: local.id, nombre: marca, precioVenta: 1000, precioCosto: 600, stock: 1000 });
const cliente = await c.cliente.create({ data: { grupoId: grupo.id, localId: local.id, nombre: marca } });

const sesion = jwt.sign({ id: admin.id, nombre: admin.nombre, email: admin.email, rolId: null, rolNombre: null, permisos: ["*"], esDuenoLocal: false, localId: local.id, esDeposito: false }, process.env.AUTH_SECRET, { expiresIn: "1h" });
const cookie = `erpazul_sesion=${sesion}; erpazul_grupo_activo=${grupo.id}`;
const cookieCaja = `erpazul_sesion=${sesion}; ${OperadorCookie.nombre}=${firmarTokenOperador({ operadorId: operador.id, nombre: operador.nombre, localId: local.id })}`;

let nVenta = 0;
async function vender(iso, cantidad, { medio = "EFECTIVO", clienteId = null } = {}) {
  const total = 1000 * cantidad;
  const res = await rutaCrear.POST(new Request("http://ci/api/pos-ventas/crear", {
    method: "POST",
    headers: { cookie: cookieCaja, "content-type": "application/json" },
    body: json({
      clientTxnId: `${marca}-${++nVenta}`, localId: local.id, turnoId: turno.id, clienteId,
      formaPago: medio.toLowerCase(), totalPantalla: total, pagos: [{ medio, monto: total }],
      items: [{ productoBaseId: lata.baseId, nombre: "x", precio: 1000, cantidad, precioCosto: 600, esServicio: false }],
    }),
  }));
  const r = await res.json();
  if (!r.ok) throw new Error(`crear venta ${nVenta}: ${res.status} ${json(r)}`);
  await c.venta.update({ where: { id: r.ventaId }, data: { fecha: new Date(iso) } });
}

async function get(ruta, params = {}) {
  const req = new Request(`http://ci/x?${new URLSearchParams(params)}`, { headers: { cookie } });
  req.nextUrl = new URL(req.url);
  const r = await ruta.GET(req);
  return { status: r.status, ...(await r.json()) };
}

// Ranking: las 22 del 4 y las 22 del 5, con cliente. Panel: el 9 y el 10.
await vender("2026-12-04T22:00:00-03:00", 1, { clienteId: cliente.id });
await vender("2026-12-05T22:00:00-03:00", 2, { clienteId: cliente.id });
await vender("2026-12-09T22:00:00-03:00", 16);
await vender("2026-12-10T10:00:00-03:00", 4, { medio: "MERCADOPAGO" });
await vender("2026-12-10T21:15:00-03:00", 8);

const proveedor = await c.proveedor.create({ data: { nombre: marca } });
const compra = (iso, totalFactura) => c.pedidoProveedor.create({
  data: { grupoId: grupo.id, depositoId: local.id, creadoEnLocalId: local.id, proveedorId: proveedor.id, estado: "RECIBIDO", fechaRecibido: new Date(iso), totalFactura, totalReal: totalFactura - 10 },
});
await compra("2026-12-04T22:00:00-03:00", 100);
await compra("2026-12-05T22:00:00-03:00", 200);

const anotar = (iso, entidadNombre) => c.auditoriaBitacora.create({
  data: { createdAt: new Date(iso), usuarioId: admin.id, localId: local.id, grupoId: grupo.id, accion: marca, entidad: "Producto", entidadNombre },
});
await anotar("2026-12-04T22:00:00-03:00", "del 4");
await anotar("2026-12-05T22:00:00-03:00", "del 5");

igual("el proceso corre en UTC, como en producción", new Date().getTimezoneOffset(), 0);

// ═══════════════════════════════════════════════════════════════════════════
// CASOS
// ═══════════════════════════════════════════════════════════════════════════

const panel = async () => {
  const { status, resumen: r } = await get(rutaPanel);
  return [status, r?.cantidadVentas, r?.totalVentas, r?.itemsVendidos, r?.estadoFinanciero?.pendientes];
};

seccion("1 · Panel a las 21:30");
igual("Panel 21:30: la de las 10 y la de las 21:15, items y comisión pendiente del mismo día",
  await aLas("2026-12-10T21:30:00-03:00", panel), [200, 2, 12000, 12, 1]);

seccion("2 · Panel a las 00:10");
igual("Panel 00:10: ninguna del día anterior",
  await aLas("2026-12-11T00:10:00-03:00", panel), [200, 0, 0, 0, 0]);

const compras = (r) => [r.status, r.error ?? r.compras.map((x) => x.totalFactura)];
const ranking = (r) => [r.status, r.error ?? r.items.map((x) => x.totalFacturado)];
const bitacora = async (params) => {
  const r = await get(rutaBitacora, { accion: marca, ...params });
  return [r.status, r.items?.map((x) => x.entidadNombre)];
};
const DIA = "2026-12-05";

seccion("3 · Desde y hasta en el mismo día");
igual("Ganancia: entra la compra de las 22 y no la de las 22 del día anterior",
  compras(await get(rutaGanancia, { desde: DIA, hasta: DIA })), [200, [200]]);
igual("Ranking: entra la venta de las 22 y no la de las 22 del día anterior",
  ranking(await get(rutaRanking, { from: DIA, to: DIA })), [200, [2000]]);
igual("Bitácora: entra lo de las 22 y no lo de las 22 del día anterior",
  await bitacora({ desde: DIA, hasta: DIA }), [200, ["del 5"]]);

seccion("4 · Sin fechas y con fechas inválidas");
const sinFechas = await aLas("2026-12-10T21:30:00-03:00", () => get(rutaRanking));
igual("Ranking sin fechas: los últimos 30 días hasta ahora",
  [sinFechas.from, sinFechas.to, ...ranking(sinFechas)], ["2026-11-11T00:30:00.000Z", "2026-12-11T00:30:00.000Z", 200, [3000]]);
igual("Bitácora sin fechas: sin límite", await bitacora({}), [200, ["del 5", "del 4"]]);
igual("Ganancia sin una de las dos: 400",
  compras(await get(rutaGanancia, { desde: DIA })), [400, "desde y hasta son requeridos (YYYY-MM-DD)"]);
for (const mala of ["hola", "2026-13-01", "30/07/2026", `${DIA}abc`]) {
  igual(`Ganancia con «${mala}»: 400`, [compras(await get(rutaGanancia, { desde: mala, hasta: DIA })), compras(await get(rutaGanancia, { desde: DIA, hasta: mala }))],
    [[400, "Fechas inválidas"], [400, "Fechas inválidas"]]);
  igual(`Ranking con «${mala}»: 400`, [ranking(await get(rutaRanking, { from: mala, to: DIA })), ranking(await get(rutaRanking, { from: DIA, to: mala }))],
    [[400, "Formato de fecha inválido (YYYY-MM-DD)"], [400, "Formato de fecha inválido (YYYY-MM-DD)"]]);
  igual(`Bitácora con «${mala}»: ese extremo queda sin límite`, [await bitacora({ desde: mala, hasta: DIA }), await bitacora({ desde: DIA, hasta: mala })],
    [[200, ["del 5", "del 4"]], [200, ["del 5"]]]);
}
igual("Ranking con las fechas al revés: 400",
  ranking(await get(rutaRanking, { from: "2026-12-06", to: DIA })), [400, "from no puede ser posterior a to"]);

// ═══════════════════════════════════════════════════════════════════════════

console.log(`\nAfirmaciones que pasaron: ${pasadas}, fallaron: ${fallas.length}`);
for (const f of fallas) console.log(`  ✗ ${f}`);
await c.$disconnect();
process.exit(fallas.length ? 1 : 0);
