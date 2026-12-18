// LA VENTA INTERNA VENDIDA POR BULTOS, RECIBIDA CON DIFERENCIAS: QUÉ COSTO Y
// QUÉ GANANCIA QUEDAN GUARDADOS, CONTRA POSTGRES (INC-0017, 2026-12-18).
//
//   npm run test:db -- costoCantidadEnUnidades
//
// ── EL DEFECTO ─────────────────────────────────────────────────────────────
//
// Venta interna 15234 (#1164, 07/09/2026, COSTO_PURO): 27 renglones vendidos
// por bulto quedaron con la CANTIDAD en unidades y el precio y el costo del
// BULTO, y la ganancia como subtotal − cantidad × costo del bulto. Philips 20
// común: 2 cartones de 10 a $ 54.594 → cantidad 20, costo $ 54.594, ganancia
// −$ 982.692. La venta quedó con −$ 12.228.575,60 de ganancia.
//
// La escribió la corrección económica al confirmar la recepción (15/09). El
// renglón del remito de entonces salía en UNIDAD, sin presentación congelada
// (`presentacionEnvio` nulo), así que `escalaDeRecepcion` le daba factor 1 y
// `lineasCorregidasDeProducto` no partía en bultos —con factor 1 la cantidad
// ES la escala— y sacaba el costo por unidad física como `precioCosto ÷ 1`: el
// del bulto, aplicado a cada unidad.
//
// ── POR QUÉ YA NO PASA ─────────────────────────────────────────────────────
//
// Desde `5f37cd8` (2026-12-17, INC-0016) el costo por unidad física sale del
// propio renglón —`precioCosto ÷ (cantidadStock ÷ cantidad)`— y no del factor
// que llega: con factor 1 la línea queda en unidades con el precio y el costo
// de la unidad, y ganancia cero. Este candado lo prueba por las rutas, con el
// remito como sale hoy y con el remito viejo de la transferencia 180.
//
// El remito viejo no lo puede producir la aplicación de hoy (congela la
// presentación al despachar): la fila del remito se lleva a la forma que tenía
// la 180 —UNIDAD, cantidad en unidades, sin presentación— con su `update`, en
// la copia descartable de la prueba. Todo lo demás lo escriben las rutas.
//
// Contraprueba hecha al escribirlo: con el costo por unidad física calculado
// como `precioCosto ÷ factor` (el de antes de `5f37cd8`), el remito viejo deja
// la Coca en cantidad 12 con el costo del pack, $ 22.500, y −$ 225.000 de
// ganancia —la cuenta de la 15234— y esta prueba da rojo; el remito de hoy
// sigue en verde. (El PRECIO sale distinto que en la 15234 —$ 3.750 y no el del
// pack— porque desde `5f37cd8` también se deriva del renglón.)

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
const { sembrarDepositoYMini } = await import("./lib/ventaInternaConRecepcion.mjs");

let pasadas = 0;
const fallas = [];
let seccionActual = "";
const seccion = (t) => { seccionActual = t; console.log(`\n── ${t} ${"─".repeat(Math.max(0, 62 - t.length))}`); };
function ok(t, cond, d = "falló") {
  if (cond) { pasadas += 1; console.log(`  ✓ ${t}`); }
  else { fallas.push(`[${seccionActual}] ${t} — ${d}`); console.log(`  ✗ ${t} — ${d}`); }
}
const json = (x) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? String(v) : v));
const igual = (t, o, e) => ok(t, json(o) === json(e), `esperado ${json(e)}, obtenido ${json(o)}`);
function requerir(t, cond, d = "") {
  ok(t, cond, d);
  if (!cond) throw new Error(`requisito: ${t} — ${d}`);
}
const n = (x) => (x === null || x === undefined ? null : Number(x));
const r2 = (x) => Math.round(Number(x ?? 0) * 100) / 100;

const marca = `ci-unidades-${Date.now()}`;

try {
  seccion("Siembra");
  const S = await sembrarDepositoYMini(c, { marca, requerir });
  const { dep, cliente, linea, vender } = S;
  const { coca, cif } = S.productos;

  /** Dos packs de Coca (6 × $ 3.750) y cinco CIF, al costo, al mini. */
  const ventaPorBultos = async (txn) => {
    const r = await vender(txn, [linea(coca, "COCA COLA 1,5 L", 22500, 2, 22500), linea(cif, "CIF LIMA 300ml", 1832.67, 5, 1832.67)], cliente.id);
    requerir(`la venta ${txn} se registra`, r.status === 200 && r.ok === true, json(r).slice(0, 400));
    const v = await c.venta.findFirst({ where: { localId: dep.id, clienteId: cliente.id }, orderBy: { id: "desc" }, select: { id: true } });
    const t = await S.transferenciaDe(v.id);
    requerir(`y su transferencia (${txn})`, !!t, "sin transferencia");
    return { venta: v, transf: t };
  };
  const renglonesDeCoca = async (ventaId) =>
    (await c.ventaDetalle.findMany({ where: { ventaId, productoBaseId: coca.baseId }, orderBy: { id: "asc" } }))
      .map((d) => ({ cantidad: n(d.cantidad), cantidadStock: n(d.cantidadStock), precio: n(d.precio), precioCosto: n(d.precioCosto), subtotal: n(d.subtotal), ganancia: n(d.ganancia), tipo: d.tipoPrecioAplicado }));

  seccion("El remito de hoy: la Coca sigue en bultos");
  const hoy = await ventaPorBultos("remito-de-hoy");
  igual("al venderla: 2 packs (12 unidades) a $ 22.500, ganancia 0", await renglonesDeCoca(hoy.venta.id),
    [{ cantidad: 2, cantidadStock: 12, precio: 22500, precioCosto: 22500, subtotal: 45000, ganancia: 0, tipo: "COSTO_PURO" }]);
  await S.recibirConFaltante(hoy.transf, cif);
  igual("recibida con un faltante de CIF: igual, ganancia 0", await renglonesDeCoca(hoy.venta.id),
    [{ cantidad: 2, cantidadStock: 12, precio: 22500, precioCosto: 22500, subtotal: 45000, ganancia: 0, tipo: "COSTO_PURO" }]);

  seccion("El remito viejo de la 180: en UNIDAD y sin presentación");
  const vieja = await ventaPorBultos("remito-viejo");
  const filaCoca = vieja.transf.detalle.find((d) => d.producto.baseId === coca.baseId);
  await c.transferenciaDetalle.update({
    where: { id: filaCoca.id },
    data: { unidadEnviada: "UNIDAD", cantidad: 12, presentacionEnvio: null, cantidadPresentada: 0, sueltasEnviadas: 0, factorPresentacion: null, pesoPiezaKg: 0 },
  });
  await S.recibirConFaltante(await S.transferenciaDe(vieja.venta.id), cif);
  const coca180 = await renglonesDeCoca(vieja.venta.id);
  igual("la Coca queda en unidades con el precio y el costo de la unidad, ganancia 0 (no −$ 225.000)", coca180,
    [{ cantidad: 12, cantidadStock: 12, precio: 3750, precioCosto: 3750, subtotal: 45000, ganancia: 0, tipo: "COSTO_PURO" }]);
  const cab = await c.venta.findUnique({ where: { id: vieja.venta.id }, select: { total: true, costoTotal: true, gananciaBruta: true } });
  igual("y la venta, ganancia 0 con el costo igual al total", [n(cab.gananciaBruta), r2(n(cab.costoTotal) - n(cab.total))], [0, 0]);
} catch (e) {
  fallas.push(`[${seccionActual}] ${e?.stack || e}`);
  console.error(e);
} finally {
  await c.$disconnect().catch(() => {});
}

console.log(`\n${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const f of fallas) console.log(`  ✗ ${f}`);
  process.exit(1);
}
