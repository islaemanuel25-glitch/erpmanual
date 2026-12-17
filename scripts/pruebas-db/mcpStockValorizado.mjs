// EL STOCK VALORIZADO DESDE EL CHAT, CONTRA POSTGRES (2026-12-16).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- mcpStockValorizado
//
// Todo por `/api/mcp` (tools/list + tools/call), como el chat. El stock se
// escribe en StockLocal y el Libro de Stock lo captura con sus triggers, como
// en `valorDelStock.mjs`; nada se escribe en el libro a mano.
//
//   A. Una ubicación: unidad, kilo, bulto (pack de 12) y caja (cajón de 24), con
//      los importes a costo y a venta escritos a mano abajo.
//   B. El negativo va en su grupo y resta; el sin costo va aparte y no suma.
//   C. El total a costo es el "Ahora" de Finanzas → Valor del Stock, y cada
//      producto el de su lista: las dos rutas de la pantalla, sin navegador.
//   D. Paginación con los totales sobre todos.
//   E. La empresa completa: solo administrador, y suma las dos ubicaciones.
//   F. Un usuario de un local no ve el depósito ni la empresa.
//   G. Solo lectura.
//
// Los números del guion (costo de la ficha, venta = el doble salvo donde el
// local tiene el suyo):
//   Local:    unidad 20 × $50 = $1.000 (venta con el precio DEL LOCAL, $150: $3.000)
//             kilo 2,5 kg × $1.000 = $2.500 (venta $5.000)
//             negativo −3 × $10 = −$30 (venta −$60)
//             sin costo: 5 unidades, fuera de todo total
//             cero: sin stock, solo se cuenta
//             → $3.470 a costo, $7.940 a venta
//   Depósito: pack de 12, 120 unidades × $1.200/12 = $12.000 (venta $24.000)
//             cajón de 24, 48 unidades × $4.800/24 = $9.600 (venta $19.200)
//             → $21.600 a costo, $43.200 a venta
//   Empresa:  $25.070 a costo, $51.140 a venta.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-stock-valorizado-0123456789abcdef";
process.env.MCP_HABILITADO = "1";

const { clienteDelMcp } = await import("./lib/porLaRutaDelMcp.mjs");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { elegirUbicacion, llamarRuta, pedidoComoElUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { GET: rutaResumen } = await import("../../app/api/stock_locales/diario/resumen/route.js");
const { GET: rutaProductos } = await import("../../app/api/stock_locales/diario/productos/route.js");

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

const marca = `ci-stockval-${Date.now()}`;
const mcp = clienteDelMcp(c, { prefijo: marca });
const ORIGEN = "http://ci";

/** La ruta que usa la pantalla, como el usuario, en la ubicación pedida. */
async function comoLaPantalla(usuario, localId, handler, ruta, parametros) {
  const u = await leerUsuario(c, usuario.id);
  const eleccion = await elegirUbicacion({ usuario: u, origen: ORIGEN, localId });
  return llamarRuta(handler, pedidoComoElUsuario({ usuario: u, origen: ORIGEN, ruta, parametros: { ...parametros, localId }, contexto: eleccion.contexto }));
}

try {
  seccion("Siembra");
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
  const cat = await c.categoria.create({ data: { nombre: `${marca}-Almacén` } });
  const prov = await c.proveedor.create({ data: { nombre: `${marca}-Prov`, creadoEnLocalId: dep.id } });

  async function producto(nombre, localId, stock, { costo, unidad = "unidad", factor = null, ventaLocal = null, categoria = null, proveedor = null }) {
    const base = await c.productoBase.create({
      data: {
        grupoId: grupo.id, creadoEnLocalId: localId, nombre: `${nombre} ${marca}`, unidad_medida: unidad, factor_pack: factor,
        precio_costo: costo, precio_venta: costo * 2, margen: 100, redondeo_100: false, activo: true,
        ...(categoria ? { categoria_id: categoria } : {}), ...(proveedor ? { proveedor_id: proveedor } : {}),
      },
    });
    const pl = await c.productoLocal.create({ data: { localId, baseId: base.id, activo: true, ...(ventaLocal ? { precio_venta: ventaLocal } : {}) } });
    await c.stockLocal.create({ data: { localId, productoId: pl.id, cantidad: stock } });
    return { baseId: base.id, plId: pl.id, nombre: base.nombre };
  }
  const P = {
    unidad: await producto("UNIDAD", loc.id, 20, { costo: 50, ventaLocal: 150, categoria: cat.id, proveedor: prov.id }),
    kilo: await producto("KILO", loc.id, 2.5, { costo: 1000, unidad: "kg", categoria: cat.id }),
    negativo: await producto("NEGATIVO", loc.id, -3, { costo: 10 }),
    sinCosto: await producto("SINCOSTO", loc.id, 5, { costo: 0 }),
    // Abre el día en −2 y hoy se le suman 2: termina en cero —sin stock, no se
    // lista— pero ESTUVO negativo en el día, que es lo que cuenta la pantalla.
    cero: await producto("CERO", loc.id, -2, { costo: 10 }),
    pack: await producto("PACK12", dep.id, 120, { costo: 1200, unidad: "pack", factor: 12, proveedor: prov.id }),
    cajon: await producto("CAJON24", dep.id, 48, { costo: 4800, unidad: "cajon", factor: 24, proveedor: prov.id }),
  };
  ok("sembrado", true);

  // El Libro de Costos se activó al migrar esta base, hoy, y el día de la
  // activación no es valorizable. Como en `valorDelStock.mjs`, los dos libros
  // se REUBICAN en el tiempo —acá, dos días atrás, todo junto—: las escrituras
  // fueron de verdad, solo cambia cuándo quedaron anotadas. Solo en la copia
  // descartable del runner: sobre otra base, no se toca nada.
  const [{ base: nombreBase }] = await c.$queryRaw`SELECT current_database() AS "base"`;
  requerir("corre sobre una copia descartable del runner", /_t_/.test(nombreBase), `la base es ${nombreBase}: correrla con npm run test:db`);
  const TABLAS_DEL_LIBRO = ["MovimientoStock", "ReinterpretacionDeStock", "CostoBaseVersion", "CostoUbicacionVersion", "LibroCostoActivacion"];
  for (const t of TABLAS_DEL_LIBRO) {
    await c.$executeRawUnsafe(`ALTER TABLE "${t}" DISABLE TRIGGER "${t}_inmutable"`);
    await c.$executeRawUnsafe(`UPDATE "${t}" SET "instante" = "instante" - interval '2 days', "dia" = "libro_stock_dia"("instante" - interval '2 days')`);
    await c.$executeRawUnsafe(`ALTER TABLE "${t}" ENABLE TRIGGER "${t}_inmutable"`);
  }
  // Hoy, después de reubicar: CERO pasa de −2 a 0.
  await c.stockLocal.updateMany({ where: { localId: loc.id, productoId: P.cero.plId }, data: { cantidad: { increment: 2 } } });

  const consultar =(args, u = uAdmin) => mcp.porElMcp("consultar_stock_valorizado", u, args);
  const deProducto = (r, p) => r.datos.productos.find((x) => x.productoLocalId === p.plId);
  const foto = async () => ({
    stock: (await c.stockLocal.findMany({ where: { localId: { in: [dep.id, loc.id] } }, orderBy: { id: "asc" } })).map((x) => json(x)),
    movimientos: await c.movimientoStock.count(),
    bitacora: await c.auditoriaBitacora.count(),
    fichas: (await c.productoBase.findMany({ where: { grupoId: grupo.id }, orderBy: { id: "asc" } })).map((x) => json(x)),
  });
  const antes = await foto();

  seccion("A · Una ubicación: unidad, kilo, y en el depósito bulto y caja");
  const rl = await consultar({ localId: loc.id });
  requerir("la consulta del local contesta", !rl.error && rl.datos?.ok === true, rl.texto.slice(0, 800));  const u = deProducto(rl, P.unidad);
  igual("unidad: 20 unidades, $1.000 a costo, $3.000 a venta con el precio del local", [u?.stock.cantidad, u?.stock.unidad, u?.aCosto, u?.aVenta, u?.grupo], [20, "unidades", 1000, 3000, "positivo"]);
  const k = deProducto(rl, P.kilo);
  igual("kilo: 2,5 kg, $2.500 a costo, $5.000 a venta", [k?.stock.cantidad, k?.stock.unidad, k?.aCosto, k?.aVenta], [2.5, "kg", 2500, 5000]);
  const rd = await consultar({ localId: dep.id });
  requerir("la consulta del depósito contesta", !rd.error && rd.datos?.ok === true, rd.texto.slice(0, 800));
  const pk = deProducto(rd, P.pack);
  igual("pack de 12: 120 unidades, leídas como 10 bultos; $12.000 y $24.000", [pk?.stock.cantidad, pk?.stock.unidad, /10 bultos/.test(pk?.stock.texto ?? ""), pk?.aCosto, pk?.aVenta], [120, "unidades", true, 12000, 24000]);
  const cj = deProducto(rd, P.cajon);
  igual("cajón de 24: 48 unidades = 2 bultos; $9.600 y $19.200", [cj?.stock.cantidad, /2 bultos/.test(cj?.stock.texto ?? ""), cj?.aCosto, cj?.aVenta], [48, true, 9600, 19200]);
  igual("depósito: $21.600 a costo y $43.200 a venta", [rd.datos.totales.aCosto, rd.datos.totales.aVenta], [21600, 43200]);

  seccion("B · El negativo resta y el sin costo va aparte");
  const ng = deProducto(rl, P.negativo);
  igual("negativo: −3 unidades en su grupo, −$30 y −$60", [ng?.grupo, ng?.stock.cantidad, ng?.aCosto, ng?.aVenta], ["negativo", -3, -30, -60]);
  const sc = deProducto(rl, P.sinCosto);
  igual("sin costo: en su grupo, con la cantidad y sin importe (no cero)", [sc?.grupo, sc?.stock.cantidad, sc?.aCosto?.sinDato, typeof sc?.aCosto?.motivo], ["sinCosto", 5, true, "string"]);
  igual("local: $3.470 a costo y $7.940 a venta, con el negativo restando y sin el sin costo", [rl.datos.totales.aCosto, rl.datos.totales.aVenta], [3470, 7940]);
  igual("los grupos por separado", [rl.datos.totales.stockPositivo.aCosto, rl.datos.totales.stockNegativo.aCosto, rl.datos.totales.sinCosto.productos], [3500, -30, 1]);
  igual("el producto sin stock no se lista, se cuenta", [deProducto(rl, P.cero), rl.datos.totales.productosSinStock], [undefined, 1]);
  const almacen = rl.datos.porCategoria.find((g) => g.categoria === `${marca}-Almacén`);
  igual("por categoría: Almacén suma unidad + kilo, y va primero", [almacen?.aCosto, almacen?.productos, rl.datos.porCategoria[0].categoria], [3500, 2, `${marca}-Almacén`]);
  igual("por proveedor, de mayor a menor en el depósito", rd.datos.porProveedor.map((g) => [g.proveedor, g.aCosto]), [[`${marca}-Prov`, 21600]]);

  seccion("C · Contra las rutas del Valor del Stock, sin navegador");
  for (const [l, r] of [[loc, rl], [dep, rd]]) {
    const pant = await comoLaPantalla(uAdmin, l.id, rutaResumen, "/api/stock_locales/diario/resumen", { unidad: "DIA" });
    requerir(`el resumen de la pantalla contesta (${l.nombre})`, pant.status === 200 && pant.datos?.ok, json(pant.datos).slice(0, 300));
    igual(`el total a costo es el "Ahora" de la pantalla (${l.nombre})`, r.datos.totales.aCosto, pant.datos.valor.final);
    igual(`y la herramienta dice que coincide`, r.datos.ubicaciones[0].coincideConValorDelStock, true);
    const lista = await comoLaPantalla(uAdmin, l.id, rutaProductos, "/api/stock_locales/diario/productos", { unidad: "DIA", pageSize: "200" });
    requerir("la lista de la pantalla contesta", lista.status === 200 && lista.datos?.ok, json(lista.datos).slice(0, 300));
    const deLaPantalla = Object.fromEntries(lista.datos.items.filter((i) => i.valor?.completo && i.valor.cantidadFinal !== 0).map((i) => [i.productoLocalId, i.valor.final]));
    const deLaHerramienta = Object.fromEntries(r.datos.productos.filter((x) => x.grupo !== "sinCosto").map((x) => [x.productoLocalId, x.aCosto]));
    igual(`cada producto vale lo mismo que en la lista de la pantalla (${l.nombre})`, deLaHerramienta, deLaPantalla);
    igual(`"estuvieron negativos en el período" es el número de la pantalla (${l.nombre})`,
      [r.datos.totales.estuvieronNegativosEnElPeriodo, r.datos.ubicaciones[0].estuvieronNegativosEnElPeriodo], [pant.datos.valor.productosConStockNegativo, pant.datos.valor.productosConStockNegativo]);
  }
  // Los dos números del local, a mano: NEGATIVO lo está ahora; CERO abrió el
  // día en −2 y terminó en 0. Ahora: 1. Estuvieron en el día: 2.
  igual("local: negativos ahora 1, estuvieron negativos en el período 2", [rl.datos.totales.negativosAhora, rl.datos.totales.estuvieronNegativosEnElPeriodo], [1, 2]);
  igual("depósito: ninguno de los dos", [rd.datos.totales.negativosAhora, rd.datos.totales.estuvieronNegativosEnElPeriodo], [0, 0]);

  seccion("D · Paginación con los totales sobre todos");
  const p2 = await consultar({ localId: loc.id, pagina: 2, tamanioPagina: 2 });
  // El orden: positivos de mayor a menor (kilo, unidad), el negativo, el sin costo.
  igual("página 2 de a 2: el negativo y el sin costo, 2 páginas, 4 en total",
    [p2.datos.productos.map((x) => x.productoLocalId), p2.datos.paginas, p2.datos.total], [[P.negativo.plId, P.sinCosto.plId], 2, 4]);
  igual("los totales y los grupos no cambian con la página", [p2.datos.totales, p2.datos.porCategoria, p2.datos.porProveedor], [rl.datos.totales, rl.datos.porCategoria, rl.datos.porProveedor]);
  const solo = await consultar({ localId: loc.id, listar: "negativo" });
  igual("listar solo el negativo", [solo.datos.productos.map((x) => x.productoLocalId), solo.datos.totales.aCosto], [[P.negativo.plId], 3470]);

  seccion("E · La empresa completa");
  const re = await consultar({ todasLasUbicaciones: true });
  requerir("el administrador la pide", !re.error && re.datos?.ok === true, re.texto.slice(0, 800));
  const nuestras = re.datos.ubicaciones.filter((x) => [dep.id, loc.id].includes(x.localId));
  igual("las dos ubicaciones, cada una igual al Valor del Stock", nuestras.map((x) => [x.localId, x.aCosto, x.coincideConValorDelStock]).sort(), [[dep.id, 21600, true], [loc.id, 3470, true]].sort());
  const sumaUbic = Math.round(re.datos.ubicaciones.reduce((a, x) => a + (x.aCosto?.sinDato ? 0 : x.aCosto), 0) * 100) / 100;
  igual("el total de la empresa es la suma de las ubicaciones", re.datos.totales.aCosto, sumaUbic);
  ok("y contiene lo nuestro: $25.070 a costo, $51.140 a venta", re.datos.totales.aCosto - sumaUbic === 0 && nuestras.reduce((a, x) => a + x.aCosto, 0) === 25070 && nuestras.reduce((a, x) => a + x.aVenta, 0) === 51140, json(nuestras));

  seccion("F · Un usuario de un local");
  const fl = await consultar({}, uLocal);
  requerir("ve su local", !fl.error && fl.datos?.ok === true, fl.texto.slice(0, 400));
  igual("con los mismos números", [fl.datos.ubicaciones[0].localId, fl.datos.totales.aCosto], [loc.id, 3470]);
  const fd = await consultar({ localId: dep.id }, uLocal);
  ok("no ve el depósito", fd.error && !fd.texto.includes("PACK12"), fd.texto.slice(0, 300));
  const fe = await consultar({ todasLasUbicaciones: true }, uLocal);
  ok("no pide la empresa completa", fe.error && /solo un administrador/.test(fe.texto), fe.texto.slice(0, 300));

  seccion("G · Solo lectura");
  igual("ni stock, ni movimientos, ni fichas, ni Bitácora cambiaron", await foto(), antes);
} catch (e) {
  fallas.push(`[${seccionActual}] excepción: ${e.stack ?? e}`);
  console.log(`  ✗ excepción: ${e.stack ?? e}`);
} finally {
  await c.$disconnect();
}

console.log(`\nAfirmaciones que pasaron: ${pasadas}`);
console.log(`${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const f of fallas) console.log(`  · ${f}`);
  process.exit(1);
}
