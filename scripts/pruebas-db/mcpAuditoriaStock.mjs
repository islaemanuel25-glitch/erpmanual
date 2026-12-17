// LA AUDITORÍA DEL STOCK DESDE EL CHAT, CONTRA POSTGRES (2026-12-16).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- mcpAuditoriaStock
//
// Por `/api/mcp`, como el chat. Un guion de cinco días en un local, escrito DE
// VERDAD sobre StockLocal y la ficha —los triggers escriben los dos libros— y
// después reubicado en el tiempo, como `valorDelStock.mjs`, en la copia
// descartable del runner:
//
//   D-5  alta de todo (el punto cero; ese día no es valorizable).
//   D-3  compra +10 de UNIDAD (a $50) y venta −1,5 kg de KILO (a $1.000).
//   D-2  costo de UNIDAD $50 → $60; costo de SALTO $10 → $100 (×10).
//   D-1  conteo del Control de stock: −2 de UNIDAD (a $60).
//
// Período D-4 a D-1. A mano: UNIDAD abre 20 × $50 = $1.000 y cierra 28 × $60 =
// $1.680. Por cantidad: +10 × $50 − 2 × $60 = $380. Por costo: 30 × $10 = $300.
// $380 + $300 = $680. KILO: −1,5 × $1.000 = −$1.500 por cantidad. SALTO: 4 × $90
// = $360 por costo, y se señala el salto.
//
//   A. Totales: por cantidad + por costo + no explicado = diferencia, y son los
//      de la ruta de la pantalla.
//   B. Por producto, con su unidad (unidad, kilo, pack); los que más subieron y
//      bajaron; negativo y sin costo aparte.
//   C. Por causa, y el detalle de una causa y de un producto con su comprobante.
//   D. Posibles errores de conversión: el salto ×10 y la unidad con factor.
//   E. Paginación con los totales sobre todo.
//   F. Sin historial antes del primer día valorizable; parcial si lo cruza.
//   G. Un usuario de un local no ve el depósito. Solo lectura.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-auditoria-stock-0123456789abcdef";
process.env.MCP_HABILITADO = "1";

const { clienteDelMcp } = await import("./lib/porLaRutaDelMcp.mjs");
const { AR } = await import("./lib/libroEnElTiempo.mjs");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { elegirUbicacion, llamarRuta, pedidoComoElUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { GET: rutaResumen } = await import("../../app/api/stock_locales/diario/resumen/route.js");
const { GET: rutaProductos } = await import("../../app/api/stock_locales/diario/productos/route.js");
const { declararOrigenDeStock, ORIGEN_STOCK } = await import("../../lib/stock/libro/libroStock.js");
const { hoyArgentinaISO } = await import("../../lib/fechas/rangoArgentina.js");
const { sumarDias } = await import("../../lib/transferencias/periodoDePago.js");

let pasadas = 0;
const fallas = [];
let seccionActual = "";
const seccion = (t) => { seccionActual = t; console.log(`\n── ${t} ${"─".repeat(Math.max(0, 62 - t.length))}`); };
function ok(t, cond, d = "falló") {
  if (cond) { pasadas += 1; console.log(`  ✓ ${t}`); }
  else { fallas.push(`[${seccionActual}] ${t} — ${d}`); console.log(`  ✗ ${t} — ${d}`); }
}
const json = (x) => JSON.stringify(x);
const igual = (t, o, e) => ok(t, json(o) === json(e), `esperado ${json(e)}, obtenido ${json(o)}`);
function requerir(t, cond, d = "") {
  ok(t, cond, d);
  if (!cond) throw new Error(`requisito: ${t} — ${d}`);
}
const cent = (x) => Math.round(Number(x) * 100);

const marca = `ci-audit-${Date.now()}`;
const mcp = clienteDelMcp(c, { prefijo: marca });
const ORIGEN = "http://ci";
const HOY = hoyArgentinaISO();
const D = (n) => sumarDias(HOY, n);

async function comoLaPantalla(usuario, localId, handler, ruta, parametros) {
  const u = await leerUsuario(c, usuario.id);
  const eleccion = await elegirUbicacion({ usuario: u, origen: ORIGEN, localId });
  return llamarRuta(handler, pedidoComoElUsuario({ usuario: u, origen: ORIGEN, ruta, parametros: { ...parametros, localId }, contexto: eleccion.contexto }));
}

// ── El tiempo: cada paso anota su ventana de reloj real y al final se mueve ──
const TABLAS = ["MovimientoStock", "ReinterpretacionDeStock", "CostoBaseVersion", "CostoUbicacionVersion", "LibroCostoActivacion"];
const reloj = async () => (await c.$queryRaw`SELECT (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3)::text AS "t"`)[0].t;
const pasos = [];
async function paso(momento, fn) {
  const desde = await reloj();
  await fn();
  const hasta = await reloj();
  pasos.push({ momento, desde, hasta });
}
async function reubicar(inicio) {
  for (const t of TABLAS) {
    await c.$executeRawUnsafe(`ALTER TABLE "${t}" DISABLE TRIGGER "${t}_inmutable"`);
    // Primero lo anterior al guion —la activación, lo de la siembra del
    // template—, que es el punto cero: después de mover los pasos al pasado,
    // también quedarían antes de `inicio`.
    const cero = AR(`${D(-5)} 09:00:00`);
    await c.$executeRawUnsafe(`UPDATE "${t}" SET "instante" = (${cero})::timestamp(3), "dia" = "libro_stock_dia"((${cero})::timestamp(3)) WHERE "instante" < '${inicio}'`);
    for (const p of pasos) {
      const m = AR(p.momento);
      await c.$executeRawUnsafe(`UPDATE "${t}" SET "instante" = (${m})::timestamp(3), "dia" = "libro_stock_dia"((${m})::timestamp(3)) WHERE "instante" >= '${p.desde}' AND "instante" <= '${p.hasta}'`);
    }
    await c.$executeRawUnsafe(`ALTER TABLE "${t}" ENABLE TRIGGER "${t}_inmutable"`);
  }
}

try {
  seccion("Siembra y guion");
  const [{ base: nombreBase }] = await c.$queryRaw`SELECT current_database() AS "base"`;
  requerir("corre sobre una copia descartable del runner", /_t_/.test(nombreBase), `la base es ${nombreBase}: correrla con npm run test:db`);
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  const loc = await c.local.create({ data: { nombre: `${marca}-local`, es_deposito: false } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: loc.id } });
  for (const l of [dep, loc]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false } });
  const rolTodo = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const rolStock = await c.rol.create({ data: { nombre: `${marca}-stock`, permisos: ["stock.ver"] } });
  const uAdmin = await c.usuario.create({ data: { nombre: `${marca}-adm`, email: `${marca}-adm@ci.local`, passwordHash: "x", rolId: rolTodo.id, localId: null, activo: true } });
  const uLocal = await c.usuario.create({ data: { nombre: `${marca}-loc`, email: `${marca}-loc@ci.local`, passwordHash: "x", rolId: rolStock.id, localId: loc.id, activo: true } });

  const inicio = await reloj();
  const P = {};
  async function producto(clave, nombre, localId, stock, { costo, unidad = "unidad", factor = null }) {
    const base = await c.productoBase.create({
      data: { grupoId: grupo.id, creadoEnLocalId: localId, nombre: `${nombre} ${marca}`, unidad_medida: unidad, factor_pack: factor, precio_costo: costo, precio_venta: costo * 2, margen: 100, redondeo_100: false, activo: true },
    });
    const pl = await c.productoLocal.create({ data: { localId, baseId: base.id, activo: true } });
    const st = await c.stockLocal.create({ data: { localId, productoId: pl.id, cantidad: stock } });
    P[clave] = { baseId: base.id, plId: pl.id, stId: st.id, nombre: base.nombre };
  }
  await paso(`${D(-5)} 10:00:00`, async () => {
    await producto("unidad", "UNIDAD", loc.id, 20, { costo: 50 });
    await producto("kilo", "KILO", loc.id, 2.5, { costo: 1000, unidad: "kg" });
    await producto("salto", "SALTO", loc.id, 4, { costo: 10 });
    await producto("pack", "PACK12", loc.id, 24, { costo: 1200, unidad: "pack", factor: 12 });
    await producto("caja", "CAJA6", loc.id, 6, { costo: 600, factor: 6 });
    await producto("negativo", "NEGATIVO", loc.id, -3, { costo: 10 });
    await producto("sinCosto", "SINCOSTO", loc.id, 5, { costo: 0 });
    await producto("deDeposito", "DEL DEPOSITO", dep.id, 7, { costo: 10 });
  });
  const mover = (p, delta, origen, referencia) =>
    c.$transaction(async (tx) => {
      await declararOrigenDeStock(tx, { origen, referencia });
      await tx.stockLocal.update({ where: { id: p.stId }, data: { cantidad: { increment: delta } } });
    });
  await paso(`${D(-3)} 12:00:00`, async () => {
    await mover(P.unidad, 10, ORIGEN_STOCK.COMPRA_PROVEEDOR, "PP-77");
    await mover(P.kilo, -1.5, ORIGEN_STOCK.VENTA, "V-9");
  });
  await paso(`${D(-2)} 12:00:00`, async () => {
    await c.productoBase.update({ where: { id: P.unidad.baseId }, data: { precio_costo: 60 } });
    await c.productoBase.update({ where: { id: P.salto.baseId }, data: { precio_costo: 100 } });
  });
  await paso(`${D(-1)} 12:00:00`, async () => {
    await mover(P.unidad, -2, ORIGEN_STOCK.AJUSTE_POR_CONTROL, "CTRL-5");
  });
  await reubicar(inicio);
  ok("guion escrito y reubicado", true);

  const consultar = (args, u = uAdmin) => mcp.porElMcp("consultar_auditoria_stock", u, args);
  const fila = (r, p) => r.datos.productos?.find((x) => x.productoLocalId === p.plId);
  const foto = async () => json({
    stock: await c.stockLocal.findMany({ where: { localId: { in: [dep.id, loc.id] } }, orderBy: { id: "asc" } }),
    movimientos: await c.movimientoStock.count(),
    costos: await c.costoBaseVersion.count(),
    bitacora: await c.auditoriaBitacora.count(),
  });
  const antes = await foto();
  const PERIODO = { fechaDesde: D(-4), fechaHasta: D(-1) };

  seccion("A · Totales: cantidad + costo + no explicado = diferencia");
  const r = await consultar({ ...PERIODO, localId: loc.id, tamanioPagina: 200 });
  requerir("contesta", !r.error && r.datos?.ok === true, r.texto.slice(0, 800));
  const T = r.datos.totales;
  igual("cuadra al centavo", cent(T.porCantidad) + cent(T.porCosto) + cent(T.noExplicado), cent(T.diferencia));
  igual("y no queda nada sin explicar", T.noExplicado, 0);
  igual("diferencia = final − inicial", cent(T.final) - cent(T.inicial), cent(T.diferencia));
  const pant = await comoLaPantalla(uAdmin, loc.id, rutaResumen, "/api/stock_locales/diario/resumen", { desde: D(-4), hasta: D(-1) });
  requerir("la ruta de la pantalla contesta", pant.status === 200 && pant.datos?.ok, json(pant.datos).slice(0, 300));
  const pv = pant.datos.valor;
  igual("los mismos números que Finanzas → Valor del Stock", [T.inicial, T.final, T.diferencia, T.porCantidad, T.deEsoPorCambioDeCosto, T.deEsoPorCambioDeUnidad], [pv.inicial, pv.final, pv.variacion, pv.fisico, pv.revalorizacion, pv.reexpresion]);
  igual("historia completa en este período", [r.datos.historia.completo, r.datos.valorizado.desde, r.datos.valorizado.hasta], [true, D(-4), D(-1)]);

  seccion("B · Por producto, con su unidad");
  const U = fila(r, P.unidad);
  igual("UNIDAD: 20 → 28 unidades, $50 → $60", [U?.unidad, U?.cantidadInicial, U?.cantidadFinal, U?.costoInicial, U?.costoFinal], ["unidades", 20, 28, 50, 60]);
  igual("UNIDAD: $1.000 → $1.680 = $380 por cantidad + $300 por costo", [U?.inicial, U?.final, U?.porCantidad, U?.porCosto, U?.variacion], [1000, 1680, 380, 300, 680]);
  const K = fila(r, P.kilo);
  igual("KILO: 2,5 → 1 kg, −$1.500 por cantidad", [K?.unidad, K?.cantidadInicial, K?.cantidadFinal, K?.porCantidad, K?.porCosto], ["kg", 2.5, 1, -1500, 0]);
  const PK = fila(r, P.pack);
  igual("PACK12 se lee en unidades a $100 cada una, sin variación", [PK?.unidad, PK?.cantidadFinal, PK?.costoFinal, PK?.variacion], ["unidades", 24, 100, 0]);
  const pantProd = await comoLaPantalla(uAdmin, loc.id, rutaProductos, "/api/stock_locales/diario/productos", { desde: D(-4), hasta: D(-1), pageSize: 200 });
  const enPantalla = pantProd.datos.items.find((x) => x.productoLocalId === P.unidad.plId)?.valor;
  igual("la fila de UNIDAD es la del Stock Diario", [U?.variacion, U?.porCantidad, U?.final], [enPantalla?.variacion, enPantalla?.fisico, enPantalla?.final]);
  igual("más subieron: UNIDAD y después SALTO", r.datos.masSubieron.slice(0, 2).map((x) => x.productoLocalId), [P.unidad.plId, P.salto.plId]);
  igual("más bajó: KILO", r.datos.masBajaron[0]?.productoLocalId, P.kilo.plId);
  const N = fila(r, P.negativo);
  igual("el negativo, marcado y con su importe negativo", [N?.stockNegativo, N?.final], [true, -30]);
  const S = fila(r, P.sinCosto);
  igual("el sin costo, aparte: sin importe, no cero", [S?.sinCosto, S?.valor?.sinDato, S?.variacion], [true, true, undefined]);
  ok("y contado en los totales como sin costo", T.sinCosto.productos >= 1, json(T.sinCosto));

  seccion("C · Por causa, y el detalle con su comprobante");
  const causa = (k) => r.datos.porCausa.causas.find((x) => x.causa === k);
  igual("compras +$500, ventas −$1.500, ajustes −$120", [causa("COMPRAS")?.neto, causa("VENTAS")?.neto, causa("AJUSTES")?.neto], [500, -1500, -120]);
  igual("las causas suman la variación por cantidad", r.datos.porCausa.causas.reduce((a, x) => a + cent(x.neto), 0) + cent(r.datos.porCausa.sinClasificar.efecto), cent(T.porCantidad));
  const rv = await consultar({ ...PERIODO, localId: loc.id, causa: "VENTAS" });
  const mv = rv.datos?.movimientos;
  igual("la venta: −1,5 kg a $1.000, comprobante V-9, del D-3", [mv?.total, mv?.items[0]?.cantidad, mv?.items[0]?.efecto, mv?.items[0]?.comprobante, mv?.items[0]?.dia, mv?.items[0]?.origen], [1, -1.5, -1500, "V-9", D(-3), "VENTA"]);
  ok("el usuario va como sin dato, con su porqué", mv?.usuario?.sinDato === true && /no guarda/.test(mv.usuario.motivo), json(mv?.usuario));
  const ru = await consultar({ ...PERIODO, localId: loc.id, productoLocalId: P.unidad.plId });
  const origenes = (ru.datos?.movimientos?.items ?? []).map((x) => [x.origen, x.comprobante]);
  igual("los movimientos de UNIDAD: la compra y el conteo", origenes, [["COMPRA_PROVEEDOR", "PP-77"], ["AJUSTE_POR_CONTROL", "CTRL-5"]]);

  seccion("D · Posibles errores de conversión");
  const conv = (p) => r.datos.posiblesErroresDeConversion.find((x) => x.productoLocalId === p.plId)?.posibleErrorDeConversion?.map((a) => a.anomalia) ?? [];
  igual("SALTO: el costo se multiplicó por 10", conv(P.salto), ["SALTO_DE_COSTO"]);
  igual("CAJA6: unidad con factor (costo de bulto en la unidad)", conv(P.caja), ["UNIDAD_CON_FACTOR"]);
  ok("UNIDAD (de 50 a 60) no se señala", conv(P.unidad).length === 0, json(conv(P.unidad)));

  seccion("E · Paginación, totales sobre todo");
  const p1 = await consultar({ ...PERIODO, localId: loc.id, tamanioPagina: 2 });
  const p4 = await consultar({ ...PERIODO, localId: loc.id, tamanioPagina: 2, pagina: 4 });
  igual("2 por página, 7 productos, 4 páginas, la última con 1", [p1.datos?.productos?.length, p1.datos?.total, p1.datos?.paginas, p4.datos?.productos?.length], [2, 7, 4, 1]);
  igual("los totales no cambian con la página", json(p4.datos?.totales), json(T));
  igual("el primero es el de mayor variación absoluta: KILO", p1.datos?.productos?.[0]?.productoLocalId, P.kilo.plId);

  seccion("F · Antes de la historia");
  const viejo = await consultar({ fechaDesde: D(-10), fechaHasta: D(-6), localId: loc.id });
  igual("antes del libro: sin historial suficiente, sin valor", [viejo.datos?.historia?.sinHistorialSuficiente, viejo.datos?.valor?.sinDato, viejo.datos?.totales], [true, true, undefined]);
  const cruza = await consultar({ fechaDesde: D(-6), fechaHasta: D(-1), localId: loc.id });
  igual("lo cruza: parcial, valorizado desde el primer día", [cruza.datos?.historia?.parcial, cruza.datos?.valorizado?.desde, cruza.datos?.totales?.diferencia], [true, D(-4), T.diferencia]);
  ok("y lo dice", /Sin historial suficiente antes del/.test(cruza.datos?.historia?.motivo ?? ""), cruza.datos?.historia?.motivo);

  seccion("G · Alcance y solo lectura");
  const ajeno = await consultar({ ...PERIODO, localId: dep.id }, uLocal);
  ok("un usuario del local no ve el depósito", ajeno.error && !ajeno.texto.includes("DEL DEPOSITO"), ajeno.texto.slice(0, 300));
  const propio = await consultar(PERIODO, uLocal);
  igual("y ve su local con los mismos totales", json(propio.datos?.totales), json(T));
  const malo = await consultar({ fechaDesde: D(-1), fechaHasta: D(-4), localId: loc.id });
  ok("hasta antes de desde: error claro", malo.error && /anterior a fechaDesde/.test(malo.texto), malo.texto.slice(0, 200));
  igual("ni stock, ni libros, ni Bitácora cambiaron", await foto(), antes);
} catch (err) {
  fallas.push(`[${seccionActual}] excepción: ${err.stack ?? err}`);
  console.log(`  ✗ excepción: ${err.stack ?? err}`);
} finally {
  await c.$disconnect();
}

console.log(`\nAfirmaciones que pasaron: ${pasadas}`);
console.log(`${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const x of fallas) console.log(`  · ${x}`);
  process.exit(1);
}
