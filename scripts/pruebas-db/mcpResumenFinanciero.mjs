// EL RESUMEN FINANCIERO AMPLIADO DESDE EL CHAT, CONTRA POSTGRES (2026-12-16).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- mcpResumenFinanciero
//
// Por `/api/mcp`, como el chat. Las filas se siembran como en `finanzas.mjs`
// (ventas, gastos, movimientos y pagos crudos, con fecha), en la copia
// descartable del runner.
//
//   A. Un rango de tres días: el Resultado en bloques, igual a la ruta de la
//      pantalla (Finanzas → Resumen con «Otro»), y la cuenta cierra.
//   B. Gastos por tipo: sueldos, consumo del personal y otros, suman el total.
//   C. Flujo de dinero: pagos a proveedores, compras, deuda, caja. NADA DOS
//      VECES: el pago en efectivo está en pagos y no en los retiros; cada
//      movimiento de caja en una sola clase.
//   D. Faltantes: la venta sin costo con importe y producto, los días sin ventas.
//   E. Contra el período anterior de igual largo.
//   F. Dos locales, uno que no vende por el sistema ("Mini"): dice que no tiene
//      ventas registradas, no un resultado cero.
//   G. Un usuario de un local no ve otro. La llamada vieja no cambió.
//   H. Solo lectura.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-resumen-financiero-0123456789abcdef";
process.env.MCP_HABILITADO = "1";

const { clienteDelMcp } = await import("./lib/porLaRutaDelMcp.mjs");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { elegirUbicacion, llamarRuta, pedidoComoElUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { GET: rutaTablero } = await import("../../app/api/finanzas/tablero/route.js");
const { hoyArgentinaISO } = await import("../../lib/fechas/rangoArgentina.js");
const { sumarDias } = await import("../../lib/transferencias/periodoDePago.js");
const { CATEGORIA_SUELDOS } = await import("../../lib/caja/tipoEgreso.js");
const { CATEGORIA_CONSUMO_PERSONAL } = await import("../../lib/pos-ventas/consumoPersonal.js");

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

const marca = `ci-resfin-${Date.now()}`;
const mcp = clienteDelMcp(c, { prefijo: marca });
const ORIGEN = "http://ci";
const HOY = hoyArgentinaISO();
const D = (dias) => sumarDias(HOY, dias);
/** Mediodía argentino de un día: lejos de los bordes. */
const mediodia = (dia) => new Date(`${dia}T15:00:00Z`);

async function comoLaPantalla(usuario, parametros) {
  const u = await leerUsuario(c, usuario.id);
  const eleccion = u.localId ? await elegirUbicacion({ usuario: u, origen: ORIGEN, localId: u.localId }) : { contexto: null };
  return llamarRuta(rutaTablero, pedidoComoElUsuario({ usuario: u, origen: ORIGEN, ruta: "/api/finanzas/tablero", parametros, contexto: eleccion.contexto }));
}

try {
  seccion("Siembra");
  const [{ base: nombreBase }] = await c.$queryRaw`SELECT current_database() AS "base"`;
  requerir("corre sobre una copia descartable del runner", /_t_/.test(nombreBase), `la base es ${nombreBase}: correrla con npm run test:db`);
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  const loc = await c.local.create({ data: { nombre: `${marca}-A` } });
  const mini = await c.local.create({ data: { nombre: `${marca}-Mini` } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  for (const l of [loc, mini]) await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: l.id } });
  const rol = await c.rol.create({ data: { nombre: `${marca}-fin`, permisos: ["finanzas.ver"] } });
  const uDep = await c.usuario.create({ data: { nombre: `${marca}-dep`, email: `${marca}-dep@ci.local`, passwordHash: "x", rolId: rol.id, localId: dep.id, activo: true } });
  const uLoc = await c.usuario.create({ data: { nombre: `${marca}-loc`, email: `${marca}-loc@ci.local`, passwordHash: "x", rolId: rol.id, localId: loc.id, activo: true } });

  const base = await c.productoBase.create({ data: { grupoId: grupo.id, nombre: `SIN COSTO ${marca}`, unidad_medida: "unidad", precio_costo: 0, precio_venta: 500 } });
  let numero = 990000;
  const venta = async (dia, total, costo, extra = {}) =>
    c.venta.create({
      data: { localId: loc.id, vendedorId: uLoc.id, numero: ++numero, fecha: mediodia(dia), subtotal: total, total, costoTotal: costo, gananciaBruta: total - costo, formaPago: "efectivo", netoRecibido: total, ...extra },
    });
  // Período: tres días, de D(-2) a hoy. Ventas solo hoy.
  await venta(HOY, 1000, 600, { formaPago: "mercadopago", comisionBancaria: 70, netoRecibido: 930 });
  const vSinCosto = await venta(HOY, 500, 0);
  await c.ventaDetalle.create({ data: { ventaId: vSinCosto.id, productoBaseId: base.id, nombre: base.nombre, precio: 500, precioCosto: 0, cantidad: 1, subtotal: 500 } });
  // El período anterior de igual largo: D(-5) a D(-3).
  await venta(D(-4), 800, 400);

  const categoria = async (nombre) => (await c.categoriaGasto.findFirst({ where: { nombre } })) ?? c.categoriaGasto.create({ data: { nombre, orden: 99 } });
  const cSueldos = await categoria(CATEGORIA_SUELDOS);
  const cConsumo = await categoria(CATEGORIA_CONSUMO_PERSONAL);
  const cOtra = await c.categoriaGasto.create({ data: { nombre: `${marca}-Limpieza`, orden: 98 } });
  const gasto = (localId, cat, total, dia = D(-1)) =>
    c.gasto.create({ data: { grupoId: grupo.id, localId, categoriaId: cat.id, concepto: `${marca}-${cat.nombre}`, total, fecha: new Date(`${dia}T12:00:00Z`), creadoPorId: uLoc.id, idempotencyKey: `${marca}-${localId}-${cat.id}-${total}` } });
  await gasto(loc.id, cSueldos, 300);
  await gasto(loc.id, cConsumo, 50);
  await gasto(loc.id, cOtra, 100);
  await gasto(mini.id, cOtra, 200);

  // Caja de A: un ingreso, un retiro sin tipo, un retiro del dueño y un pago a proveedor en efectivo.
  const turno = await c.turno.create({ data: { localId: loc.id, vendedorId: uLoc.id, montoInicial: 0, apertura: mediodia(D(-1)) } });
  const mov = (tipo, monto, extra = {}) => c.cajaMovimiento.create({ data: { turnoId: turno.id, usuarioId: uLoc.id, tipo, monto, motivo: `${marca}-${tipo}-${monto}`, createdAt: mediodia(D(-1)), ...extra } });
  await mov("INGRESO", 100);
  await mov("RETIRO", 40);
  await mov("RETIRO", 60, { tipoEgreso: "RETIRO_DUENO" });
  const movPago = await mov("RETIRO", 250, { tipoEgreso: "PROVEEDOR" });
  const prov = await c.proveedor.create({ data: { nombre: `${marca}-Prov` } });
  const pedido = await c.pedidoProveedor.create({ data: { grupoId: grupo.id, depositoId: dep.id, proveedorId: prov.id, estado: "RECIBIDO", nroFactura: "0001-1" } });
  const cuenta = await c.cuentaPorPagarProveedor.create({ data: { grupoId: grupo.id, pedidoProveedorId: pedido.id, proveedorId: prov.id, localGastoId: loc.id, total: 1000, creadoPorId: uLoc.id } });
  await c.pagoProveedor.create({ data: { cuentaId: cuenta.id, monto: 250, fecha: mediodia(D(-1)), medio: "EFECTIVO", localOrigenId: loc.id, usuarioId: uLoc.id, turnoId: turno.id, cajaMovimientoId: movPago.id, idempotencyKey: `${marca}-p1` } });
  await c.pagoProveedor.create({ data: { cuentaId: cuenta.id, monto: 100, fecha: mediodia(D(-1)), medio: "TRANSFERENCIA", localOrigenId: loc.id, usuarioId: uLoc.id, idempotencyKey: `${marca}-p2` } });
  ok("sembrado", true);

  const consultar = (args, u = uDep) => mcp.porElMcp("consultar_resumen_financiero", u, args);
  const foto = async () => json({
    ventas: await c.venta.count(), gastos: await c.gasto.count(), movs: await c.cajaMovimiento.count(), pagos: await c.pagoProveedor.count(),
    cuentas: await c.cuentaPorPagarProveedor.count(), bitacora: await c.auditoriaBitacora.count(),
  });
  const antes = await foto();

  seccion("A · Un rango: el Resultado igual a la pantalla");
  const r = await consultar({ fechaDesde: D(-2), fechaHasta: HOY, destinoLocalId: loc.id });
  requerir("contesta", !r.error && r.datos?.ok === true, r.texto.slice(0, 800));
  const A = r.datos.locales[0];
  const e = A.resultadoEconomico;
  igual("ventas $1.500, costo $600, ganancia bruta $900", [e.ventas, e.costoDeLoVendido, e.gananciaBruta], [1500, 600, 900]);
  ok("la cuenta cierra: ganancia bruta − comisiones − gastos = resultado", cent(e.gananciaBruta) - cent(e.comisionesDeCobro) - cent(e.gastos.total) === cent(e.resultado), json(e));
  ok("con la comisión de Mercado Pago restando", e.comisionesDeCobro > 0, json(e.comisionesDeCobro));
  const pant = await comoLaPantalla(uDep, { unidad: "OTRO", desde: D(-2), hasta: HOY, destino: loc.id });
  requerir("la ruta de la pantalla contesta", pant.status === 200 && pant.datos?.ok, json(pant.datos).slice(0, 300));
  const pr = pant.datos.resumen;
  igual("los mismos números que Finanzas → Resumen", [e.ventas, e.costoDeLoVendido, e.gananciaBruta, e.comisionesDeCobro, e.gastos.total, e.resultado], [pr.ventas, pr.costoVendido, pr.margenBruto, pr.comisionesDeCobro, pr.gastos, pr.resultado]);
  ok("la pantalla sin desglose=1 no recibe el desglose", pant.datos.desglose === undefined, Object.keys(pant.datos).join(","));

  seccion("B · Gastos por tipo");
  igual("sueldos $300, consumo del personal $50, otros $100", [e.gastos.sueldos.total, e.gastos.consumoDelPersonal.total, e.gastos.otros.total], [300, 50, 100]);
  igual("suman el total de gastos del Resumen", cent(e.gastos.sueldos.total) + cent(e.gastos.consumoDelPersonal.total) + cent(e.gastos.otros.total), cent(pr.gastos));

  seccion("C · Flujo de dinero, y nada dos veces");
  const f = A.flujoDeDinero;
  igual("pagos a proveedores: $350 en 2, uno desde la caja", [f.pagosAProveedores.total, f.pagosAProveedores.cantidad, f.pagosAProveedores.desdeLaCaja], [350, 2, 1]);
  igual("compras del local $1.000, deuda de hoy $650", [f.comprasDelLocal.total, f.deudaConProveedoresHoy.total], [1000, 650]);
  igual("caja: ingresos $100; retiros manuales $100 = $40 sin clasificar + $60 del dueño", [f.caja.ingresosManuales.total, f.caja.retirosManuales.total, f.caja.retirosManuales.porTipo.map((x) => [x.tipo, x.total]).sort()], [100, 100, [["Retiro del dueño", 60], ["Sin clasificar", 40]]]);
  igual("el pago en efectivo NO está en los retiros: está en pagos, y la caja lo marca como ya contado", f.caja.yaContados.pagosAProveedoresEnEfectivo.total, 250);
  const deLaCaja = cent(f.caja.ingresosManuales.total) + cent(f.caja.retirosManuales.total) + cent(f.caja.retirosDeRecaudacion.total)
    + cent(f.caja.yaContados.pagosAProveedoresEnEfectivo.total) + cent(f.caja.yaContados.pagosDeGastosEnEfectivo.total) + cent(f.caja.yaContados.pagosAnuladosYSuCompensacion.total);
  const enLaBase = (await c.cajaMovimiento.findMany({ where: { turnoId: turno.id } })).reduce((a, m) => a + cent(m.monto), 0);
  igual("cada movimiento de caja en una sola clase: la suma de las clases es la de la base", deLaCaja, enLaBase);
  ok("ni los pagos a proveedores ni el flujo cambian el Resultado", e.resultado === pr.resultado, json([e.resultado, pr.resultado]));

  seccion("D · Faltantes");
  igual("una venta sin costo, $500, con su producto", [A.faltantes.ventasSinCosto.cantidad, A.faltantes.ventasSinCosto.importe, A.faltantes.ventasSinCosto.productos.map((p) => p.nombre)], [1, 500, [base.nombre]]);
  igual("la pantalla cuenta la misma venta sin costo", A.faltantes.ventasSinCosto.cantidad, pr.ventasSinCosto);
  igual("los dos días sin ventas", A.faltantes.diasSinVentas, [D(-2), D(-1)]);

  seccion("E · Contra el período anterior de igual largo");
  const rc = await consultar({ fechaDesde: D(-2), fechaHasta: HOY, destinoLocalId: loc.id, compararConAnterior: true });
  requerir("contesta", !rc.error && rc.datos?.ok, rc.texto.slice(0, 500));
  const v = rc.datos.locales[0].contraElAnterior;
  igual("el anterior es D-5 a D-3", [v.periodoAnterior.rango.desde, v.periodoAnterior.rango.hasta], [D(-5), D(-3)]);
  igual("ventas $1.500 contra $800: +$700", [v.ventas.actual, v.ventas.anterior, v.ventas.diferencia], [1500, 800, 700]);
  const pantAnt = await comoLaPantalla(uDep, { unidad: "OTRO", desde: D(-5), hasta: D(-3), destino: loc.id });
  igual("el anterior es el de la pantalla para esas fechas", [v.resultado.anterior, v.ventas.anterior], [pantAnt.datos.resumen.resultado, pantAnt.datos.resumen.ventas]);

  seccion("F · Dos locales, uno que no vende por el sistema");
  const r2 = await consultar({ fechaDesde: D(-2), fechaHasta: HOY, localIds: [loc.id, mini.id] });
  requerir("contesta", !r2.error && r2.datos?.ok, r2.texto.slice(0, 500));
  const M = r2.datos.locales.find((x) => x.local.id === mini.id);
  igual("Mini dice que no tiene ventas registradas, sin resultado", [M.resultadoEconomico.sinVentasRegistradas, M.resultadoEconomico.resultado, M.resultadoEconomico.gastos.total], [true, undefined, 200]);
  const t = r2.datos.totalDeLosLocales;
  igual("el total suma solo importes, solo de los que venden, y nombra a Mini aparte", [t.ventas, t.resultado, t.gastos, t.sinVentasRegistradas.map((x) => x.gastos)], [1500, e.resultado, 450, [200]]);

  seccion("G · Alcance, y la llamada de siempre");
  const ajeno = await consultar({ fechaDesde: D(-2), fechaHasta: HOY, localIds: [mini.id] }, uLoc);
  ok("un usuario de A no ve Mini", ajeno.error && !ajeno.texto.includes("Mini"), ajeno.texto.slice(0, 300));
  const propio = await consultar({ fechaDesde: D(-2), fechaHasta: HOY }, uLoc);
  igual("y ve el suyo con los mismos números", propio.datos?.locales?.[0]?.resultadoEconomico?.resultado, e.resultado);
  const vieja = await consultar({ periodo: "DIA", destinoLocalId: loc.id });
  const pantHoy = await comoLaPantalla(uDep, { unidad: "DIA", destino: loc.id });
  igual("sin nada nuevo, la respuesta es la de la ruta, como antes", [vieja.datos?.vista, vieja.datos?.resumen?.resultado, vieja.datos?.locales], [pantHoy.datos.vista, pantHoy.datos.resumen.resultado, undefined]);

  seccion("H · Solo lectura");
  igual("ni ventas, ni gastos, ni caja, ni pagos, ni Bitácora cambiaron", await foto(), antes);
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
