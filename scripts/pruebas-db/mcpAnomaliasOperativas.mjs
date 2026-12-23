// LAS ANOMALÍAS OPERATIVAS DESDE EL CHAT, CONTRA POSTGRES (2026-12-17).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- mcpAnomaliasOperativas
//
// Por `/api/mcp`, como el chat: consultar_anomalias_operativas y
// ejecutar_chequeos_salud. Los CASOS REALES de pruebas.operix.cloud,
// reproducidos con las mismas cantidades, costos y precios —no se traen datos
// de producción—, escritos DE VERDAD sobre StockLocal, la ficha y las ventas
// —los triggers escriben los libros— y después reubicados en el tiempo, como
// `mcpAuditoriaStock.mjs`, en la copia descartable del runner:
//
//   · Casiano casas, Supremas: el ajuste manual 16907 que la llevó de −10 kg
//     a 9.900 kg a $6.400 y el 17980 que lo revirtió: UN incidente, resuelto,
//     con el neto ($64.000).
//   · El depósito, BARRA TREMBLAY: un envío de 4.700 kg (eran gramos) que la
//     dejó en −4.687 y el conteo que la llevó a 0: un incidente, no tres.
//   · Minimarket ayala, TARTA PROMO: Pascualina ×150, Paleta Fela ×1 kg, Barra
//     Tremblay ×150 kg → $1.870.736 contra $4.500. Error comprobado.
//   · Minimarket ayala, PEHUAMAR PAPAS ACANALADAS 450G: vendida a $2.400 el
//     kilo con costo $18.030, el precio corregido a $25.500 al día siguiente.
//     Las ventas bajo costo aparecen; el precio bajo costo, resuelto.
//   · Minimarket ayala: tres aceitunas por kilo, costo ×10, ~$98 millones.
//   · MANI CON CASCARA X2KG (kilo con pack) y adesivo candela (pack sin factor).
//
// Y los que NO tienen que salir: COLGATE en el depósito (el bulto pasa de 12 a
// 24 y el costo del bulto se duplica: por unidad, igual), un negativo chico de
// un local, dos ventas legítimas iguales.
//
// Un positivo y un negativo por detector; ids estables; un umbral por
// parámetro; un usuario de un local no ve otro; nada escribe; tools/list; y los
// chequeos viejos de ejecutar_chequeos_salud, iguales con y sin los nuevos.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
// Antes de importar la app: cuántas veces corre la cuenta de los detectores se
// cuenta exacto, en vez de cronometrar si se reusó.
const { contadorDeLlamadas } = await import("./lib/contadorDeLlamadas.mjs");
const llamadas = await contadorDeLlamadas();
// `calcular` es async y V8 cuenta cada vuelta de un `await` como una llamada:
// se cuenta el contexto que arma al empezar, que es sincrónico y una vez por cuenta.
const calculos = () => llamadas.contar("lib/anomalias/contexto.js", "contextoDeAnomalias");
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-anomalias-operativas-0123456789abcdef";
process.env.MCP_HABILITADO = "1";

const { clienteDelMcp } = await import("./lib/porLaRutaDelMcp.mjs");
const { AR } = await import("./lib/libroEnElTiempo.mjs");
const { declararOrigenDeStock, ORIGEN_STOCK } = await import("../../lib/stock/libro/libroStock.js");
const { hoyArgentinaISO } = await import("../../lib/fechas/rangoArgentina.js");
const { sumarDias } = await import("../../lib/transferencias/periodoDePago.js");
const { crearCombo } = await import("../../lib/combos/service.js");
const { CHEQUEOS, ejecutarChequeos, localesDeLaEmpresa } = await import("../../lib/diagnostico/chequeosDeSalud.js");
const { consultarAnomalias } = await import("../../lib/anomalias/consultar.js");
const { ubicacionesPorId } = await import("../../lib/anomalias/chequeos.js");
const { UMBRALES } = await import("../../lib/anomalias/umbrales.js");
const { TIPOS_DE_ANOMALIA } = await import("../../lib/anomalias/detectores.js");
const { TIPO_STOCK } = await import("../../lib/anomalias/detectoresStock.js");
const { TIPO_COSTOS } = await import("../../lib/anomalias/detectoresCostos.js");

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

const marca = `ci-anom-${Date.now()}`;
const mcp = clienteDelMcp(c, { prefijo: marca });
const HOY = hoyArgentinaISO();
const D = (n) => sumarDias(HOY, n);

// ── El tiempo: cada paso anota su ventana de reloj real y al final se mueve ──
const TABLAS = ["MovimientoStock", "ReinterpretacionDeStock", "CostoBaseVersion", "CostoUbicacionVersion", "LibroCostoActivacion", "PrecioVentaVersion"];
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
    const cero = AR(`${D(-41)} 09:00:00`);
    await c.$executeRawUnsafe(`UPDATE "${t}" SET "instante" = (${cero})::timestamp(3), "dia" = "libro_stock_dia"((${cero})::timestamp(3)) WHERE "instante" < '${inicio}'`);
    for (const p of pasos) {
      const m = AR(p.momento);
      await c.$executeRawUnsafe(`UPDATE "${t}" SET "instante" = (${m})::timestamp(3), "dia" = "libro_stock_dia"((${m})::timestamp(3)) WHERE "instante" >= '${p.desde}' AND "instante" <= '${p.hasta}'`);
    }
    await c.$executeRawUnsafe(`ALTER TABLE "${t}" ENABLE TRIGGER "${t}_inmutable"`);
  }
}

/** Las filas de TODAS las tablas por su contenido: una lectura no puede cambiar ninguna. */
async function huella() {
  const tablas = await c.$queryRaw`SELECT table_name AS "t" FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name NOT IN ('McpLlamada', '_prisma_migrations') ORDER BY 1`;
  const r = {};
  for (const { t } of tablas) {
    const [{ h }] = await c.$queryRawUnsafe(`SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS "h" FROM "${t}" x`);
    r[t] = h;
  }
  return r;
}

try {
  seccion("Siembra y guion");
  const [{ base: nombreBase }] = await c.$queryRaw`SELECT current_database() AS "base"`;
  // Apaga triggers del libro: solo en una copia que se tira (la de test:db, o
  // la de contrapruebasRevision.mjs, casos AN-).
  requerir("corre sobre una copia descartable del runner", /_t_|_contra_/.test(nombreBase), `la base es ${nombreBase}: correrla con npm run test:db`);
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const dep = await c.local.create({ data: { nombre: `DEPOSITO ${marca}`, es_deposito: true } });
  const casiano = await c.local.create({ data: { nombre: `Casiano casas ${marca}`, es_deposito: false } });
  const ayala = await c.local.create({ data: { nombre: `Minimarket ayala ${marca}`, es_deposito: false } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  for (const l of [casiano, ayala]) await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: l.id } });
  for (const l of [dep, casiano, ayala]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false } });
  const rolTodo = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const rolStock = await c.rol.create({ data: { nombre: `${marca}-stock`, permisos: ["stock.ver"] } });
  const uAdmin = await c.usuario.create({ data: { nombre: `${marca}-adm`, email: `${marca}-adm@ci.local`, passwordHash: "x", rolId: rolTodo.id, localId: null, activo: true } });
  const uLocal = await c.usuario.create({ data: { nombre: `${marca}-loc`, email: `${marca}-loc@ci.local`, passwordHash: "x", rolId: rolStock.id, localId: ayala.id, activo: true } });

  // LA CORRECCIÓN Y SU ERROR ORIGINAL (2026-12-22), en otra empresa: sus
  // ajustes pendientes no se mezclan con los chequeos de la de arriba.
  const grupoCorr = await c.grupo.create({ data: { nombre: `${marca}-grupo-corr` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupoCorr.id, allowNegativeStock: true } });
  const depCorr = await c.local.create({ data: { nombre: `DEPOSITO CORR ${marca}`, es_deposito: true } });
  const localCorr = await c.local.create({ data: { nombre: `Local corr ${marca}`, es_deposito: false } });
  await c.grupoDeposito.create({ data: { grupoId: grupoCorr.id, localId: depCorr.id } });
  await c.grupoLocal.create({ data: { grupoId: grupoCorr.id, localId: localCorr.id } });
  for (const l of [depCorr, localCorr]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false } });

  const inicio = await reloj();
  const P = {};
  const proveedor = await c.proveedor.create({ data: { nombre: `PEHUAMAR SA ${marca}` } });
  async function producto(clave, nombre, localId, stock, { costo, precio = costo * 2, unidad = "unidad", factor = null, maximo = undefined, proveedorId = null, grupoId = grupo.id }) {
    const base = await c.productoBase.create({
      data: { grupoId, creadoEnLocalId: localId, nombre: `${nombre} ${marca}`, unidad_medida: unidad, factor_pack: factor, precio_costo: costo, precio_venta: precio, margen: null, redondeo_100: false, activo: true, proveedor_id: proveedorId },
    });
    const pl = await c.productoLocal.create({ data: { localId, baseId: base.id, activo: true } });
    const st = await c.stockLocal.create({ data: { localId, productoId: pl.id, cantidad: stock, ...(maximo !== undefined ? { stockMax: maximo } : {}) } });
    P[clave] = { baseId: base.id, plId: pl.id, stId: st.id, nombre: base.nombre, localId };
  }
  // KIMBIES ya tenía las 1.189 unidades antes de que empezara la historia
  // valorizable (en pruebas, el estado inicial del 27/09): el alta se escribe
  // un día antes que todo lo demás.
  await paso(`${D(-42)} 10:00:00`, () => producto("kimbies", "KIMBIES", dep.id, 1189, { costo: 10000 }));
  const deCorr = (clave, stock, costo, localId = depCorr.id) => producto(clave, `CORR ${clave}`, localId, stock, { costo, grupoId: grupoCorr.id });
  await paso(`${D(-42)} 11:00:00`, () => deCorr("previo", 64, 2350));
  let combo = null;
  let comboSano = null;
  await paso(`${D(-40)} 10:00:00`, async () => {
    // Casiano casas.
    await producto("supremas", "Supremas", casiano.id, 3, { costo: 6400, precio: 9000, unidad: "kg" });
    // Dos conteos que cancelan un negativo y dejan un saldo de su escala: no
    // son cargas sin coma aunque muevan mucho (corrida en pruebas, 2026-12-17).
    await producto("derna", "DERNA PETACA", casiano.id, 204, { costo: 1000 });
    await producto("fernet", "Fernet Branca", casiano.id, 0, { costo: 5000 });
    // Costo y pack (corrida en pruebas): la venta congeló el costo dividido por
    // el factor una vez de más. COCA COLA "unidad" con factor 6: el libro no
    // divide y el POS sí ($3.750 contra $625). ACEITE COCINERO x15: la venta
    // congeló $3.766,67 por unidad sobre un bulto de 15 ($251,11 contra
    // $3.766,67). Y uno igual, bien vendido.
    await producto("coca", "COCA COLA 1.5L", casiano.id, 30, { costo: 3750, precio: 6000, factor: 6 });
    await producto("aceite", "ACEITE COCINERO x15", casiano.id, 150, { costo: 56500, precio: 90000, unidad: "pack", factor: 15 });
    await producto("aceiteBien", "ACEITE BIEN VENDIDO x15", casiano.id, 150, { costo: 56500, precio: 90000, unidad: "pack", factor: 15 });
    // Minimarket ayala.
    await producto("pehuamar", "PEHUAMAR PAPAS ACANALADAS 450G", ayala.id, 20, { costo: 18030, precio: 2400, unidad: "kg", proveedorId: proveedor.id });
    await producto("aceituna1", "ACEITUNA VERDE", ayala.id, 400, { costo: 9800, precio: 15000, unidad: "kg" });
    await producto("aceituna2", "ACEITUNA NEGRA", ayala.id, 350, { costo: 9800, precio: 15000, unidad: "kg" });
    await producto("aceituna3", "ACEITUNA RELLENA", ayala.id, 250, { costo: 9800, precio: 15000, unidad: "kg" });
    await producto("mani", "MANI CON CASCARA X2KG", ayala.id, 10, { costo: 3000, unidad: "kg", factor: 2 });
    await producto("candela", "adesivo candela", ayala.id, 5, { costo: 800, unidad: "pack" });
    await producto("pascualina", "Pascualina Tapa", ayala.id, 30, { costo: 1500 });
    await producto("paleta", "Paleta Fela", ayala.id, 8, { costo: 10736, unidad: "kg" });
    await producto("barra", "Barra Tremblay", ayala.id, 6, { costo: 10900, unidad: "kg" });
    await producto("chico", "NEGATIVO CHICO", ayala.id, 2, { costo: 100 });
    await producto("largo", "NEGATIVO LARGO", ayala.id, 1, { costo: 100 });
    await producto("grande", "NEGATIVO GRANDE", ayala.id, 0, { costo: 50000 });
    // Negativos que ya estaban al empezar el período (el libro arrancó con
    // ellos, como los 2.776 del 27/09 en pruebas): uno quieto y uno que crece.
    await producto("heredado", "NEGATIVO HEREDADO", ayala.id, -5, { costo: 1000 });
    await producto("heredadoCrece", "HEREDADO QUE CRECE", ayala.id, -2, { costo: 10000 });
    await producto("legit", "GALLETITAS LEGITIMAS", ayala.id, 30, { costo: 500, precio: 1000 });
    await producto("sobre", "SOBRE MAXIMO", ayala.id, 100, { costo: 200, maximo: 20 });
    await producto("justo", "JUSTO EN EL MAXIMO", ayala.id, 21, { costo: 200, maximo: 20 });
    // El máximo en otra unidad (corrida en pruebas): 1.000 sobres contra un
    // máximo de 50, que son 50 cajitas de 20. En un local la pantalla de
    // límites guarda el número tal cual. Y uno que sobra aun leído en bultos.
    await producto("cafe", "LA VIRGINIA CAFE 7G", ayala.id, 1000, { costo: 2000, precio: 4000, unidad: "pack", factor: 20, maximo: 50 });
    await producto("cafeDeMas", "CAFE QUE SOBRA EN BULTOS", ayala.id, 5000, { costo: 2000, precio: 4000, unidad: "pack", factor: 20, maximo: 50 });
    await producto("ajuste", "AJUSTE GRANDE", ayala.id, 60, { costo: 10000 });
    await producto("ajusteChico", "AJUSTE CHICO", ayala.id, 10, { costo: 10000 });
    // El ajuste manual sigue como siempre: ajuste excesivo, pendiente.
    await producto("ajusteManual", "AJUSTE MANUAL GRANDE", ayala.id, 60, { costo: 10000 });
    await producto("pack", "GASEOSA X12", ayala.id, 24, { costo: 1200, unidad: "pack", factor: 12 });
    await producto("sinCosto", "SIN COSTO", ayala.id, 10, { costo: 0, precio: 700 });
    await producto("historico", "COSTO HISTORICO", ayala.id, 10, { costo: 1000, precio: 6000 });
    await producto("libro", "LIBRO ROTO", ayala.id, 10, { costo: 100 });
    // El depósito.
    // El precio del bulto queda por encima del costo antes y después del cambio
    // de presentación: el caso de pruebas es la variación, no el margen.
    await producto("colgate", "COLGATE TRIPLE ACCION 90g", dep.id, 10, { costo: 12000, precio: 30000, unidad: "pack", factor: 12 });
    // BARRA TREMBLAY en el depósito: un envío en gramos cargado como kilos y el
    // conteo del 15/12 que la llevó de −4.687 kg a 0.
    await producto("barraDep", "BARRA TREMBLAY", dep.id, 20, { costo: 10900, unidad: "kg" });
    // La corrección no es el problema (corrida en pruebas): un conteo que baja
    // un stock inflado a 0. PEHUAMAR en el depósito, inflado por una compra de
    // 36.490 antes del período; KIMBIES (más arriba), inflado desde antes de
    // la historia valorizable.
    await producto("pehuDep", "PEHUAMAR PAPAS DEPOSITO", dep.id, 20, { costo: 1500 });
    // Los conteos del Control de stock del depósito (producción, 14 al 16/12):
    // ALA JABON baja de 1.601 a 288 con su escala de siempre; el DENTRIFICO
    // (COLGATE 90Gx4u) sube de 8 a 528 cuando nunca pasó de 144.
    await producto("alaJabon", "ALA JABON EN PAN 200GR", dep.id, 2141, { costo: 1000 });
    await producto("dentrifico", "COLGATE DENTRIFICO 90Gx4u", dep.id, 144, { costo: 2000 });
    // Un costo ×10 y su corrección, tres días después.
    await producto("revertido", "COSTO REVERTIDO", ayala.id, 10, { costo: 1000, precio: 20000 });
    // TARTA PROMO (producto 3257 en pruebas) con la receta en gramos cargados como kilos.
    combo = await crearCombo({
      prisma: c,
      grupoId: grupo.id,
      localId: ayala.id,
      data: { nombre: `TARTA PROMO ${marca}`, precio_venta: 4500, componentes: [{ componenteProductoLocalId: P.pascualina.plId, cantidad: 150 }, { componenteProductoLocalId: P.paleta.plId, cantidad: 1 }, { componenteProductoLocalId: P.barra.plId, cantidad: 150 }] },
    });
    comboSano = await crearCombo({
      prisma: c,
      grupoId: grupo.id,
      localId: ayala.id,
      data: { nombre: `TARTA BIEN CARGADA ${marca}`, precio_venta: 4500, componentes: [{ componenteProductoLocalId: P.pascualina.plId, cantidad: 1 }, { componenteProductoLocalId: P.paleta.plId, cantidad: 0.15 }] },
    });
  });

  const mover = (p, delta, origen, referencia) =>
    c.$transaction(async (tx) => {
      await declararOrigenDeStock(tx, { origen, referencia });
      await tx.stockLocal.update({ where: { id: p.stId }, data: { cantidad: { increment: delta } } });
    });
  let numero = 0;
  /** Una venta del POS: la venta, su renglón con el costo que congeló, y el stock. */
  async function vender(p, dia, { cantidad = 1, cantidadStock = cantidad, precio, precioCosto, horaAR = "12:00" }) {
    numero += 1;
    const v = await c.venta.create({
      data: { localId: p.localId, vendedorId: uAdmin.id, numero, fecha: new Date(`${dia}T${horaAR}:00.000-03:00`), subtotal: precio * cantidad, total: precio * cantidad, formaPago: "EFECTIVO" },
    });
    await c.ventaDetalle.create({
      data: { ventaId: v.id, productoBaseId: p.baseId, productoLocalId: p.plId, nombre: p.nombre, precio, precioCosto, cantidad, cantidadStock, subtotal: precio * cantidad, ganancia: (precio - precioCosto) * cantidad },
    });
    await mover(p, -cantidadStock, ORIGEN_STOCK.VENTA, `V-${v.numero}`);
    return v;
  }

  // Supremas, como en pruebas: su escala de siempre, el negativo chico (−10 kg),
  // el ajuste manual 16907 que la llevó a 9.900 kg a $6.400 y el 17980 que lo
  // revirtió.
  await paso(`${D(-30)} 11:00:00`, () => mover(P.supremas, 10, ORIGEN_STOCK.COMPRA_PROVEEDOR, "PP-SUP-1"));
  for (const [n, q] of [[-28, 2], [-25, 1.5], [-20, 2.5], [-15, 3], [-12, 1.798]]) await paso(`${D(n)} 12:00:00`, () => mover(P.supremas, -q, ORIGEN_STOCK.VENTA, `V-SUP${n}`));
  await paso(`${D(-9)} 12:00:00`, () => mover(P.supremas, -12.202, ORIGEN_STOCK.VENTA, "V-SUP-9"));
  await paso(`${D(-8)} 10:00:00`, () => mover(P.supremas, 9910, ORIGEN_STOCK.AJUSTE_MANUAL, "16907"));
  await paso(`${D(-2)} 10:00:00`, () => mover(P.supremas, -9900, ORIGEN_STOCK.AJUSTE_MANUAL, "17980"));
  // DERNA PETACA: de 204 a −1.116 en seis ventas de 220, y el conteo a 300.
  // Fernet Branca: de 0 a −60 en cinco de 12, y el conteo a 24.
  for (const n of [-20, -18, -16, -14, -12, -10]) await paso(`${D(n)} 15:00:00`, () => mover(P.derna, -220, ORIGEN_STOCK.VENTA, `V-DERNA${n}`));
  for (const n of [-20, -18, -16, -14, -12]) await paso(`${D(n)} 15:30:00`, () => mover(P.fernet, -12, ORIGEN_STOCK.VENTA, `V-FERNET${n}`));
  await paso(`${D(-4)} 15:00:00`, async () => {
    await mover(P.derna, 1416, ORIGEN_STOCK.AJUSTE_POR_CONTROL, "CTRL-DERNA");
    await mover(P.fernet, 84, ORIGEN_STOCK.AJUSTE_POR_CONTROL, "CTRL-FERNET");
  });
  // BARRA TREMBLAY en el depósito: cinco envíos de su escala, el de 4.700 y el conteo.
  for (const [n, q] of [[-28, 1], [-25, 1.5], [-20, 2], [-15, 1], [-12, 1.5]]) await paso(`${D(n)} 14:00:00`, () => mover(P.barraDep, -q, ORIGEN_STOCK.TRANSFERENCIA_ENVIO, `T-BARRA${n}`));
  await paso(`${D(-7)} 14:00:00`, () => mover(P.barraDep, -4700, ORIGEN_STOCK.TRANSFERENCIA_ENVIO, "T-BARRA-7"));
  await paso(`${D(-3)} 14:00:00`, () => mover(P.barraDep, 4687, ORIGEN_STOCK.AJUSTE_POR_CONTROL, "CTRL-BARRA"));
  // PEHUAMAR en el depósito: sus envíos de siempre, la compra de 36.490 que lo
  // infló (D-36, antes del período), más envíos, y el conteo a 0.
  for (const [n, q] of [[-39, 5], [-38, 3], [-37, 4]]) await paso(`${D(n)} 09:30:00`, () => mover(P.pehuDep, -q, ORIGEN_STOCK.TRANSFERENCIA_ENVIO, `T-PEHU${n}`));
  await paso(`${D(-36)} 09:30:00`, () => mover(P.pehuDep, 36490, ORIGEN_STOCK.COMPRA_PROVEEDOR, "PP-INFLA"));
  for (const [n, q] of [[-20, 6], [-15, 2], [-10, 2], [-8, 2]]) await paso(`${D(n)} 09:30:00`, () => mover(P.pehuDep, -q, ORIGEN_STOCK.TRANSFERENCIA_ENVIO, `T-PEHU${n}`));
  // KIMBIES: envíos chicos y el conteo a 0.
  for (const [n, q] of [[-30, 3], [-25, 2], [-20, 4], [-15, 3], [-12, 5], [-10, 2]]) await paso(`${D(n)} 09:45:00`, () => mover(P.kimbies, -q, ORIGEN_STOCK.TRANSFERENCIA_ENVIO, `T-KIM${n}`));
  for (const [n, q] of [[-30, 120], [-25, 80], [-20, 150], [-15, 100], [-10, 90]]) await paso(`${D(n)} 09:50:00`, () => mover(P.alaJabon, -q, ORIGEN_STOCK.TRANSFERENCIA_ENVIO, `T-ALA${n}`));
  for (const [n, q] of [[-30, 30], [-25, 40], [-20, 36], [-15, 30]]) await paso(`${D(n)} 09:55:00`, () => mover(P.dentrifico, -q, ORIGEN_STOCK.TRANSFERENCIA_ENVIO, `T-DENT${n}`));
  await paso(`${D(-3)} 15:00:00`, async () => {
    await mover(P.alaJabon, -1313, ORIGEN_STOCK.AJUSTE_POR_CONTROL, "CTRL-ALA");
    await mover(P.dentrifico, 520, ORIGEN_STOCK.AJUSTE_POR_CONTROL, "CTRL-DENT");
    await mover(P.pehuDep, -36486, ORIGEN_STOCK.AJUSTE_POR_CONTROL, "CTRL-INFLA");
    await mover(P.kimbies, -1170, ORIGEN_STOCK.AJUSTE_POR_CONTROL, "CTRL-KIM");
  });
  // El costo ×10 y su corrección.
  await paso(`${D(-6)} 11:00:00`, () => c.productoBase.update({ where: { id: P.revertido.baseId }, data: { precio_costo: 10000 } }));
  await paso(`${D(-3)} 11:00:00`, () => c.productoBase.update({ where: { id: P.revertido.baseId }, data: { precio_costo: 1000 } }));

  // El negativo largo: cruza el D-25 y vuelve el D-5 (veinte días).
  await paso(`${D(-25)} 13:00:00`, () => mover(P.largo, -2, ORIGEN_STOCK.VENTA, "V-LARGO"));
  await paso(`${D(-5)} 13:00:00`, () => mover(P.largo, 3, ORIGEN_STOCK.COMPRA_PROVEEDOR, "PP-LARGO"));
  // Aceitunas: el costo del kilo ×10.
  await paso(`${D(-5)} 10:00:00`, async () => {
    for (const k of ["aceituna1", "aceituna2", "aceituna3"]) await c.productoBase.update({ where: { id: P[k].baseId }, data: { precio_costo: 98000 } });
  });
  // COLGATE en el depósito: el bulto trae el doble y cuesta el doble.
  await paso(`${D(-6)} 10:00:00`, () => c.productoBase.update({ where: { id: P.colgate.baseId }, data: { factor_pack: 24, precio_costo: 24000 } }));
  // GASEOSA X12: el costo del bulto cargado como si fuera el de la unidad (×12).
  await paso(`${D(-4)} 10:00:00`, () => c.productoBase.update({ where: { id: P.pack.baseId }, data: { precio_costo: 14400 } }));
  // Los negativos de un local.
  await paso(`${D(-4)} 12:00:00`, () => mover(P.chico, -3, ORIGEN_STOCK.VENTA, "V-CHICO"));
  await paso(`${D(-5)} 12:00:00`, () => mover(P.grande, -10, ORIGEN_STOCK.VENTA, "V-GRANDE"));
  await paso(`${D(-4)} 13:00:00`, () => mover(P.heredadoCrece, -30, ORIGEN_STOCK.VENTA, "V-CRECE"));
  // Los conteos.
  await paso(`${D(-4)} 16:00:00`, async () => {
    await mover(P.ajuste, -50, ORIGEN_STOCK.AJUSTE_POR_CONTROL, "CTRL-1");
    await mover(P.ajusteChico, -2, ORIGEN_STOCK.AJUSTE_POR_CONTROL, "CTRL-2");
    await mover(P.ajusteManual, -50, ORIGEN_STOCK.AJUSTE_MANUAL, "AJ-1");
  });
  // Las ventas.
  await paso(`${D(-3)} 12:00:00`, async () => {
    // A las 22:30 de Argentina: en UTC ya es el día siguiente (el caso de pruebas).
    await vender(P.pehuamar, D(-3), { precio: 2400, precioCosto: 18030, horaAR: "22:30" });
    await vender(P.sinCosto, D(-3), { precio: 700, precioCosto: 0 });
  });
  await paso(`${D(-2)} 12:00:00`, async () => {
    await vender(P.pehuamar, D(-2), { precio: 2400, precioCosto: 18030 });
    await vender(P.legit, D(-2), { precio: 1000, precioCosto: 500 });
    await vender(P.legit, D(-2), { precio: 1000, precioCosto: 500 });
    await vender(P.historico, D(-2), { precio: 6000, precioCosto: 5000 });
    await vender(P.coca, D(-2), { precio: 1000, precioCosto: 625 });
    await vender(P.aceite, D(-2), { precio: 90000, precioCosto: 3766.67, cantidad: 1, cantidadStock: 15 });
    await vender(P.aceiteBien, D(-2), { precio: 90000, precioCosto: 56500, cantidad: 1, cantidadStock: 15 });
  });
  // TARTA PROMO vendida, como la vende el POS: una línea del combo, sus
  // componentes congelados en VentaDetalleComponente y el descuento de cada
  // componente con el id de la venta. Con la receta en gramos, cada tarta
  // descuenta 150 kg de Barra Tremblay (en pruebas: 150, 150 y 300 kg).
  // Antes, la barra con sus ventas de siempre, de medio kilo.
  for (const [n, q] of [[-26, 0.3], [-24, 0.5], [-22, 0.4], [-20, 0.6], [-18, 0.2], [-16, 0.5]]) await paso(`${D(n)} 17:00:00`, () => mover(P.barra, -q, ORIGEN_STOCK.VENTA, `V-BARRA${n}`));
  async function venderCombo(dia, tartas) {
    numero += 1;
    const v = await c.venta.create({ data: { localId: ayala.id, vendedorId: uAdmin.id, numero, fecha: new Date(`${dia}T18:00:00.000-03:00`), subtotal: 4500 * tartas, total: 4500 * tartas, formaPago: "EFECTIVO" } });
    const d = await c.ventaDetalle.create({
      data: { ventaId: v.id, productoBaseId: combo.baseId, nombre: combo.nombre, precio: 4500, precioCosto: combo.costoTotal, cantidad: tartas, subtotal: 4500 * tartas, ganancia: (4500 - combo.costoTotal) * tartas },
    });
    const componentes = [[P.pascualina, 150, 1500], [P.paleta, 1, 10736], [P.barra, 150, 10900]];
    await c.ventaDetalleComponente.createMany({ data: componentes.map(([p, q, costo]) => ({ ventaDetalleId: d.id, productoBaseId: p.baseId, productoLocalId: p.plId, cantidad: q * tartas, precioCosto: costo })) });
    for (const [p, q] of componentes) await mover(p, -q * tartas, ORIGEN_STOCK.VENTA, String(v.id));
  }
  for (const [n, tartas] of [[-6, 1], [-5, 1], [-4, 2]]) await paso(`${D(n)} 18:00:00`, () => venderCombo(D(n), tartas));
  // VARIOS ERRORES Y UNA CORRECCIÓN. Los siete primeros son de Mini unidas
  // (octubre), con sus cantidades de antes y después; los errores van acá entre
  // el D-10 y el D-8 y la corrección el D-6, para poder pedirlos por separado.
  // `errores` y `correcciones`: [día, delta]. `habitual`: lo que se vende por día.
  const VARIOS = {
    pechuga: { stock: -0.543, costo: 2000, errores: [[-9, 987], [-9, 540]], ventas: [[-8, -0.6]], correcciones: [[-6, -1525.857]] },
    chisitos265: { stock: 0, costo: 2000, errores: [[-10, 265], [-9, 265], [-9, 265], [-8, 190]], correcciones: [[-6, -984.015]] },
    acanaladas: { stock: 0, costo: 2000, errores: [[-10, 840], [-9, 420], [-8, 160]], correcciones: [[-6, -1418.58]] },
    papas: { stock: 0, costo: 2000, errores: [[-9, 7500], [-8, 2510]], correcciones: [[-6, -10010]] },
    jamon: { stock: 0, costo: 2000, errores: [[-9, 160], [-8, 160]], correcciones: [[-6, -320]] },
    aceitunas: { stock: 2317.13, costo: 2000, habitual: 1.5, errores: [[-9, 500]], correcciones: [[-6, -2799.93]] },
    chisitos400: { stock: -18.881, costo: 2000, errores: [[-8, 18881]], correcciones: [[-6, -18862119], [-5, 18843256.881]] },
    // G. Lo que tiene que seguir pendiente.
    elTercero: { stock: 1000, costo: 2000, errores: [[-9, 400], [-8, 300]], correcciones: [[-6, -400]] },
    dosYSePasa: { stock: 3000, costo: 2000, errores: [[-9, 200], [-8, 200]], correcciones: [[-6, -2000]] },
    dosYOtro: { stock: 1000, costo: 2000, errores: [[-9, 200], [-8, 200]], correcciones: [[-6, -400]], nuevo: [-4, 300] },
    // Baja a cero desde un stock normal: lo que sacó de más no venía inflado.
    vacia: { stock: 260, costo: 5000, habitual: 10, errores: [[-9, 400]], correcciones: [[-6, -560]] },
    // La corrección se da por buena (sobran 400 sobre 10.000), pero dejó −300.
    dejaNegativo: { stock: 100, costo: 2000, errores: [[-9, 10000]], correcciones: [[-6, -10400]] },
    // Lo que se pasó lo devuelve otro que también se pasa.
    rebota: { stock: 3000, costo: 2000, errores: [[-9, 200]], correcciones: [[-6, -1200], [-5, 3000]] },
  };
  // LA CORRECCIÓN Y SU ERROR ORIGINAL. Producción: el 15/12 es acá el D-7 y el
  // 16/12 el D-6, el primer día del período por defecto de los chequeos.
  const MANUAL = ORIGEN_STOCK.AJUSTE_MANUAL;
  const CONTEO = ORIGEN_STOCK.AJUSTE_POR_CONTROL;
  await paso(`${D(-42)} 12:00:00`, () => mover(P.previo, 2048, CONTEO, "C-PREVIO"));
  await paso(`${D(-40)} 11:00:00`, async () => {
    // A: Bahía lomito de atún (producto 1694), con sus cantidades y su costo.
    await deCorr("lomito", 64, 2350);
    await deCorr("cambiaCosto", 64, 2000);
    // B: ajustes manuales grandes que no corrigen nada.
    await deCorr("solo", 1000, 2000);
    await deCorr("mismoSigno", 1000, 2000);
    await deCorr("contrarioChico", 1000, 2000);
    await deCorr("yaCorregido", 1000, 2000);
    await deCorr("conError", 1000, 2000);
    await deCorr("otroProducto", 1000, 2000);
    // C: la "corrección" que se pasa, manual y por conteo.
    await deCorr("sePasa", 3000, 2000);
    await deCorr("sePasaConteo", 3000, 2000);
    // D: error, corrección y nuevo error.
    await deCorr("cadena", 100, 2000);
    // Los inflados: con historia, y la corrección no llega al 80 % de la entrada.
    for (const k of ["inflaManual", "inflaConteo"]) await deCorr(k, 200, 1000);
    await deCorr("inflaDosVeces", 200, 2000);
  });
  // F y G: varios errores y una corrección (`VARIOS`, más abajo).
  await paso(`${D(-40)} 11:15:00`, async () => {
    for (const [k, x] of Object.entries(VARIOS)) await deCorr(k, x.stock, x.costo);
  });
  for (let n = -30; n < -20; n += 1) await paso(`${D(n)} 11:15:00`, async () => {
    for (const [k, x] of Object.entries(VARIOS)) if (x.habitual) await mover(P[k], -x.habitual, ORIGEN_STOCK.VENTA, `V-${k}${n}`);
  });
  const deVarios = [];
  for (const [k, x] of Object.entries(VARIOS)) {
    x.errores.forEach(([dia, d], i) => deVarios.push([dia, k, d, `E${i + 1}-${k}`, MANUAL]));
    (x.ventas ?? []).forEach(([dia, d]) => deVarios.push([dia, k, d, `V-${k}`, ORIGEN_STOCK.VENTA]));
    x.correcciones.forEach(([dia, d], i) => deVarios.push([dia, k, d, `K${i + 1}-${k}`, MANUAL]));
    if (x.nuevo) deVarios.push([x.nuevo[0], k, x.nuevo[1], `N-${k}`, MANUAL]);
  }
  // Los de un día, en el orden en que están escritos, cada uno en su minuto.
  const losDelDia = async (n) => {
    const cola = deVarios.filter(([dia]) => dia === n);
    for (let i = 0; i < cola.length; i += 1) {
      const [, k, d, ref, origen] = cola[i];
      await paso(`${D(n)} 08:${String(i).padStart(2, "0")}:00`, () => mover(P[k], d, origen, ref));
    }
  };
  for (let n = -10; n <= -4; n += 1) await losDelDia(n);
  // El mismo producto en otra ubicación: la misma base, otra cadena del libro.
  await paso(`${D(-40)} 11:30:00`, async () => {
    const pl = await c.productoLocal.create({ data: { localId: localCorr.id, baseId: P.otroProducto.baseId, activo: true } });
    const st = await c.stockLocal.create({ data: { localId: localCorr.id, productoId: pl.id, cantidad: 100 } });
    P.otraUbicacion = { ...P.otroProducto, plId: pl.id, stId: st.id, localId: localCorr.id };
  });
  for (let n = -30; n < -20; n += 1) await paso(`${D(n)} 11:00:00`, async () => {
    for (const k of ["inflaManual", "inflaConteo", "inflaDosVeces"]) await mover(P[k], -10, ORIGEN_STOCK.VENTA, `V-${k}${n}`);
  });
  await paso(`${D(-12)} 11:00:00`, async () => {
    await mover(P.yaCorregido, 400, CONTEO, "C-YA");
    for (const k of ["inflaManual", "inflaConteo", "inflaDosVeces"]) await mover(P[k], 2000, ORIGEN_STOCK.COMPRA_PROVEEDOR, `PP-${k}`);
  });
  for (const n of [-11, -10, -9]) await paso(`${D(n)} 11:00:00`, async () => {
    for (const k of ["inflaManual", "inflaConteo", "inflaDosVeces"]) await mover(P[k], -150, ORIGEN_STOCK.VENTA, `V-${k}${n}`);
  });
  await paso(`${D(-10)} 12:00:00`, async () => {
    await mover(P.yaCorregido, -400, MANUAL, "AJ-YA");
    await mover(P.mismoSigno, -300, MANUAL, "AJ-MISMO");
    await mover(P.contrarioChico, 100, CONTEO, "C-CHICO");
  });
  await paso(`${D(-8)} 11:00:00`, async () => {
    await mover(P.cadena, 400, CONTEO, "C-CADENA");
    // La primera corrección del inflado: deja 250 de los 1.650 que tenía.
    await mover(P.inflaDosVeces, -1400, MANUAL, "AJ-INFLA-1");
  });
  await paso(`${D(-7)} 10:00:00`, async () => {
    await mover(P.lomito, 2048, CONTEO, "6");
    await mover(P.cambiaCosto, 1000, CONTEO, "C-COSTO");
    await mover(P.conError, 400, CONTEO, "C-ERROR");
    await mover(P.otraUbicacion, 400, CONTEO, "C-OTRA");
    await mover(P.sePasa, 200, CONTEO, "C-PASA");
    await mover(P.sePasaConteo, 200, CONTEO, "C-PASA-2");
  });
  await paso(`${D(-7)} 11:00:00`, () => c.productoBase.update({ where: { id: P.cambiaCosto.baseId }, data: { precio_costo: 2350 } }));
  await paso(`${D(-6)} 10:30:00`, async () => {
    await mover(P.lomito, -2068, MANUAL, "17965");
    await mover(P.previo, -2068, MANUAL, "AJ-PREVIO");
    await mover(P.cambiaCosto, -1000, MANUAL, "AJ-COSTO");
    for (const k of ["solo", "mismoSigno", "contrarioChico", "yaCorregido", "otroProducto"]) await mover(P[k], -400, MANUAL, `AJ-B-${k}`);
    await mover(P.sePasa, -2000, MANUAL, "AJ-PASA");
    await mover(P.sePasaConteo, -2000, CONTEO, "C-PASA-3");
    await mover(P.cadena, -400, MANUAL, "AJ-CADENA");
    await mover(P.inflaManual, -1560, MANUAL, "AJ-INFLA");
    await mover(P.inflaConteo, -1560, CONTEO, "C-INFLA");
    await mover(P.inflaDosVeces, -245, MANUAL, "AJ-INFLA-2");
  });
  await paso(`${D(-4)} 10:30:00`, () => mover(P.cadena, 400, MANUAL, "AJ-NUEVO"));
  // PEHUAMAR: el precio corregido.
  await paso(`${D(-1)} 10:00:00`, () => c.productoBase.update({ where: { id: P.pehuamar.baseId }, data: { precio_venta: 25500 } }));
  await reubicar(inicio);
  // El stock cambiado con el trigger del libro apagado, como una escritura que se lo saltea.
  await c.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = replica");
    await tx.$executeRaw`UPDATE "StockLocal" SET "cantidad" = "cantidad" + 7 WHERE "id" = ${P.libro.stId}`;
  });
  ok("guion escrito y reubicado", true);

  // El guion dura 30 días: se piden los 30 a propósito. El período por defecto
  // (los últimos 7) tiene su propia sección.
  const consultar = (args, u = uAdmin) => mcp.porElMcp("consultar_anomalias_operativas", u, { tamanioPagina: 200, ...(args.fechaDesde || args.fechaHasta ? {} : { fechaDesde: D(-29) }), ...args });
  const de = (r, tipo, p) => (r.datos?.anomalias ?? []).filter((a) => a.tipo === tipo && (!p || a.producto?.productoLocalId === p.plId || (a.producto?.productoLocalId === null && a.productoId === p.baseId)));
  const uno = (r, tipo, p) => de(r, tipo, p)[0] ?? null;
  // El OAuth del arnés (el cliente y un token por usuario) se emite antes de
  // tomar la huella: es la sesión de la prueba, no algo que escriba la herramienta.
  for (const u of [uAdmin, uLocal]) await mcp.tokenDe(u);
  const antes = await huella();

  seccion("La herramienta, por /api/mcp");
  const rC = await consultar({ localId: casiano.id });
  requerir("está en tools/list y contesta en tools/call", !rC.esquema && !rC.error && rC.datos?.ok === true, rC.texto.slice(0, 800));
  const rA = await consultar({ localId: ayala.id });
  requerir("contesta para Minimarket ayala", !rA.error && rA.datos?.ok === true, rA.texto.slice(0, 800));
  const rD = await consultar({ localId: dep.id });
  requerir("contesta para el depósito", !rD.error && rD.datos?.ok === true, rD.texto.slice(0, 800));
  for (const r of [rC, rA, rD]) igual(`ningún detector falló en ${r.datos.alcance}`, r.datos.detectores.filter((d) => d.fallo), []);
  igual("corre los catorce detectores", rA.datos.detectores.map((d) => d.tipo), [...TIPOS_DE_ANOMALIA]);
  igual("la respuesta dice el período que usó: los 30 días pedidos", rA.datos.periodo, { desde: D(-29), hasta: HOY, hoy: HOY, dias: 30, porDefecto: false });
  const porDefecto = await mcp.porElMcp("consultar_anomalias_operativas", uAdmin, { localId: ayala.id });
  igual("sin fechas, el período por defecto: los últimos 7 días hasta hoy, y lo dice", porDefecto.datos?.periodo, { desde: D(-6), hasta: HOY, hoy: HOY, dias: 7, porDefecto: true });

  seccion("Caso real · Supremas en Casiano casas");
  // El ajuste manual 16907 (de −10 a 9.900 kg a $6.400) y el 17980 que lo
  // revirtió son UN incidente: sale una sola vez, resuelto, con el neto.
  igual("sale una sola vez", rC.datos.anomalias.filter((a) => a.producto?.productoLocalId === P.supremas.plId).map((a) => a.tipo), [TIPO_STOCK.AJUSTE_EXCESIVO]);
  const sup = uno(rC, TIPO_STOCK.AJUSTE_EXCESIVO, P.supremas);
  requerir("como ajuste excesivo", sup !== null, json(rC.datos.anomalias.map((a) => [a.tipo, a.producto?.nombre])));
  igual("el ajuste 16907 del D-8: de −10 kg a 9.900 kg", [sup.origen.origen, sup.origen.comprobante, sup.origen.dia, sup.valorRegistrado.antes, sup.valorRegistrado.despues, sup.valorRegistrado.unidad], ["AJUSTE_MANUAL", "16907", D(-8), -10, 9900, "kg"]);
  igual("resuelto por el 17980 del D-2, que lo llevó de 9.900 a 0", [sup.estado, sup.evidencia.corregidoCon?.comprobante, sup.evidencia.corregidoCon?.dia, sup.evidencia.corregidoCon?.antes, sup.evidencia.corregidoCon?.despues], ["resuelta", "17980", D(-2), 9900, 0]);
  igual("impacto neto: los 10 kg que quedaron a $6.400 = $64.000 (bruto $63.424.000), gravedad del neto", [sup.impactoEconomico, sup.evidencia.impactoBruto, sup.gravedad], [64000, 63424000, "baja"]);
  ok("y la explicación lo dice", /Lo corrigió AJUSTE_MANUAL 17980/.test(sup.explicacion) && /resuelto/.test(sup.explicacion), sup.explicacion);
  // 9.900 kg dividido por mil son 9,9 kg: la escala de Supremas (su mayor
  // saldo anterior fue 13 kg).
  igual("posible carga sin coma: el saldo de 9.900 kg serían 9,9 kg", [sup.evidencia.posibleCargaSinComa?.que, sup.evidencia.posibleCargaSinComa?.factor, sup.evidencia.posibleCargaSinComa?.seria, sup.evidencia.posibleCargaSinComa?.escala], ["saldo", 1000, 9.9, 13]);
  ok("y la explicación lo dice con esas palabras", /posible carga sin coma o con unidad equivocada/i.test(sup.explicacion) && /serían 9,9 kg/.test(sup.explicacion), sup.explicacion);
  igual("la corrección: contar el producto (un ajuste manual no tiene deshacer)", sup.correccionSugerida.herramienta, "contar_stock");
  igual("el usuario: sin dato, el libro no lo guarda", sup.usuario.sinDato, true);
  // Lo que se mira es el SALDO que dejó: cancelar un negativo grande y quedar
  // en la escala del producto no es una carga sin coma.
  const conteoDe = (p) => uno(rC, TIPO_STOCK.DIFERENCIA_INVENTARIO, p);
  igual(
    "DERNA PETACA (−1.116 → 300) y Fernet Branca (−60 → 24): el conteo sale, sin posible carga sin coma",
    [P.derna, P.fernet].map((p) => [conteoDe(p)?.valorRegistrado?.antes, conteoDe(p)?.valorRegistrado?.despues, conteoDe(p)?.evidencia?.posibleCargaSinComa, /sin coma/.test(conteoDe(p)?.explicacion ?? "")]),
    [[-1116, 300, undefined, false], [-60, 24, undefined, false]]
  );
  // Un conteo físico es la verdad del estante: diferencia de inventario, baja,
  // resuelta, sin deshacer_conteo. Nunca "ajuste excesivo".
  igual(
    "DERNA y Fernet: diferencia de inventario, baja, resuelta, nada que corregir; ninguna como ajuste excesivo (el negativo que dejaron las ventas sale aparte: ése es el error)",
    [P.derna, P.fernet].map((p) => [rC.datos.anomalias.filter((a) => a.producto?.productoLocalId === p.plId).map((a) => a.tipo).sort(), conteoDe(p)?.gravedad, conteoDe(p)?.estado, conteoDe(p)?.correccionSugerida?.herramienta]),
    [P.derna, P.fernet].map(() => [[TIPO_STOCK.DIFERENCIA_INVENTARIO, TIPO_STOCK.NEGATIVO].sort(), "baja", "resuelta", null])
  );
  seccion("Caso real · el costo de la venta contra el libro, por el factor del pack");
  // En la unidad del stock los dos costos difieren justo por el factor: es un
  // costo por pack, y lo dice UN detector, no el de costo histórico.
  const tiposDe = (r, p) => r.datos.anomalias.filter((a) => a.producto?.productoLocalId === p.plId).map((a) => a.tipo).sort();
  // La COCA "unidad" con factor sale además como error de conversión: es la
  // ficha (una unidad no lleva factor), otro hecho, y no habla de costos.
  igual(
    "COCA COLA 1.5L ($625 contra $3.750) y ACEITE COCINERO x15 ($251,11 contra $3.766,67): una vez como costo por pack y ninguna como costo histórico",
    [P.coca, P.aceite].map((p) => tiposDe(rC, p).filter((t) => t.startsWith("costo") || t === TIPO_COSTOS.COSTO_HISTORICO)),
    [[TIPO_COSTOS.POR_PACK], [TIPO_COSTOS.POR_PACK]]
  );
  igual("el histórico de verdad ($5.000 contra $1.000, sin factor) sigue saliendo como histórico", de(rA, TIPO_COSTOS.COSTO_HISTORICO).length, 1);
  const pkCoca = uno(rC, TIPO_COSTOS.POR_PACK, P.coca);
  const pkAceite = uno(rC, TIPO_COSTOS.POR_PACK, P.aceite);
  igual(
    "con el factor y los dos costos en la unidad del stock",
    [pkCoca?.evidencia?.factorDelPack, pkCoca?.valorEsperado?.costoPorUnidadDelLibro, pkCoca?.valorRegistrado?.costoPorUnidadDeLaVenta, pkAceite?.evidencia?.factorDelPack, pkAceite?.valorEsperado?.costoPorUnidadDelLibro, pkAceite?.valorRegistrado?.costoPorUnidadDeLaVenta],
    [6, 3750, 625, 15, 3766.67, 251.11]
  );
  igual("el aceite vendido con el costo del libro: nada", tiposDe(rC, P.aceiteBien), []);
  igual("el negativo chico de Supremas (−10 kg, $64.000, un día) NO aparece", de(rC, TIPO_STOCK.NEGATIVO, P.supremas), []);
  igual("y ningún movimiento desproporcionado en Casiano", de(rC, TIPO_STOCK.MOVIMIENTO_DESPROPORCIONADO).length, 0);

  seccion("Caso real · BARRA TREMBLAY en el depósito");
  // El envío de 4.700 kg (eran gramos) que la dejó en −4.687 y el conteo que la
  // llevó a 0: un incidente, no tres (movimiento, negativo y conteo).
  igual("sale una sola vez", rD.datos.anomalias.filter((a) => a.producto?.productoLocalId === P.barraDep.plId).map((a) => a.tipo), [TIPO_STOCK.MOVIMIENTO_DESPROPORCIONADO]);
  const barra = uno(rD, TIPO_STOCK.MOVIMIENTO_DESPROPORCIONADO, P.barraDep);
  requerir("como movimiento desproporcionado", barra !== null, json(rD.datos.anomalias.map((a) => [a.tipo, a.producto?.nombre])));
  igual("el envío T-BARRA-7: de 13 kg a −4.687 kg", [barra.origen.comprobante, barra.valorRegistrado.antes, barra.valorRegistrado.despues], ["T-BARRA-7", 13, -4687]);
  igual("resuelto por el conteo CTRL-BARRA, de −4.687 a 0", [barra.estado, barra.evidencia.corregidoCon?.origen, barra.evidencia.corregidoCon?.comprobante, barra.evidencia.corregidoCon?.antes, barra.evidencia.corregidoCon?.despues], ["resuelta", "AJUSTE_POR_CONTROL", "CTRL-BARRA", -4687, 0]);
  igual("neto: los 13 kg que faltan a $10.900 = −$141.700 (bruto −$51.230.000)", [barra.impactoEconomico, barra.evidencia.impactoBruto, barra.gravedad], [-141700, -51230000, "media"]);
  ok("dice que parece una carga en gramos", typeof barra.evidencia.posibleCargaEnGramos === "string", json(barra.evidencia));
  // El alta (20) y los cinco envíos: mediana de 1 1 1,5 1,5 2 20 = 1,5.
  igual("y lo compara con la mediana de sus seis movimientos anteriores", [barra.valorEsperado.movimientosMirados, barra.valorEsperado.medianaDeSusMovimientos, barra.evidencia.vecesLaMediana], [6, 1.5, 3133.33]);

  seccion("Caso real · la corrección de un stock inflado no es el problema");
  igual("PEHUAMAR en el depósito sale una sola vez, por la entrada", tiposDe(rD, P.pehuDep), [TIPO_STOCK.MOVIMIENTO_DESPROPORCIONADO]);
  const infla = uno(rD, TIPO_STOCK.MOVIMIENTO_DESPROPORCIONADO, P.pehuDep);
  igual(
    "el incidente es la compra PP-INFLA (+36.490, D-36), resuelta por el conteo CTRL-INFLA (36.486 → 0), con el neto: 4 unidades a $1.500",
    [infla?.origen?.comprobante, infla?.origen?.dia, infla?.valorRegistrado?.cantidad, infla?.estado, infla?.evidencia?.corregidoCon?.comprobante, infla?.evidencia?.corregidoCon?.antes, infla?.evidencia?.corregidoCon?.despues, infla?.impactoEconomico, infla?.evidencia?.impactoBruto, infla?.gravedad],
    ["PP-INFLA", D(-36), 36490, "resuelta", "CTRL-INFLA", 36486, 0, 6000, 54735000, "baja"]
  );
  const kim = uno(rD, TIPO_STOCK.DIFERENCIA_INVENTARIO, P.kimbies);
  igual(
    "KIMBIES (1.170 → 0, inflado desde antes de la historia valorizable): corrección de stock inflado de origen desconocido, media, resuelta, sin inventar la causa",
    [tiposDe(rD, P.kimbies), kim?.gravedad, kim?.estado, kim?.evidencia?.correccionDeStockInflado?.origen, kim?.evidencia?.correccionDeStockInflado?.entradaAnteriorALaHistoria?.dia < kim?.evidencia?.correccionDeStockInflado?.historiaValorizableDesde, /origen desconocido/.test(kim?.explicacion ?? "")],
    [[TIPO_STOCK.DIFERENCIA_INVENTARIO], "media", "resuelta", "desconocido", true, true]
  );

  seccion("Caso real · los conteos del Control de stock del depósito");
  const ala = uno(rD, TIPO_STOCK.DIFERENCIA_INVENTARIO, P.alaJabon);
  igual(
    "ALA JABON (1.601 → 288): diferencia de inventario, baja, resuelta, con los pesos como información y sin deshacer_conteo",
    [tiposDe(rD, P.alaJabon), ala?.valorRegistrado?.antes, ala?.valorRegistrado?.despues, ala?.gravedad, ala?.estado, ala?.impactoEconomico, ala?.correccionSugerida?.herramienta, /diferencia de inventario/.test(ala?.explicacion ?? "")],
    [[TIPO_STOCK.DIFERENCIA_INVENTARIO], 1601, 288, "baja", "resuelta", -1313000, null, true]
  );
  const dent = uno(rD, TIPO_STOCK.DIFERENCIA_INVENTARIO, P.dentrifico);
  igual(
    "COLGATE DENTRIFICO (8 → 528, nunca pasó de 144): posible carga sin coma, media, a revisar, y recién ahí deshacer_conteo",
    [tiposDe(rD, P.dentrifico), dent?.valorRegistrado?.antes, dent?.valorRegistrado?.despues, dent?.gravedad, dent?.estado, dent?.correccionSugerida?.herramienta, dent?.evidencia?.posibleCargaSinComa?.seria, dent?.evidencia?.posibleCargaSinComa?.escala],
    [[TIPO_STOCK.DIFERENCIA_INVENTARIO], 8, 528, "media", "pendiente", "deshacer_conteo", 52.8, 144]
  );
  ok("y dice que se revise si el conteo se cargó bien", /revisá si el conteo se cargó bien/i.test(dent?.explicacion ?? "") && /revisá si el conteo/i.test(dent?.correccionSugerida?.texto ?? ""), dent?.explicacion);
  // En ninguna respuesta se sugiere deshacer un conteo, salvo el del DENTRIFICO.
  igual(
    "deshacer_conteo solo para el conteo con forma de carga sin coma",
    [rA, rC, rD].flatMap((r) => r.datos.anomalias).filter((a) => a.correccionSugerida?.herramienta === "deshacer_conteo").map((a) => a.producto?.productoLocalId),
    [P.dentrifico.plId]
  );
  igual("y ningún conteo sale como ajuste excesivo", [rA, rC, rD].flatMap((r) => r.datos.anomalias).filter((a) => a.tipo === TIPO_STOCK.AJUSTE_EXCESIVO && a.origen?.origen === "AJUSTE_POR_CONTROL").length, 0);

  seccion("Caso real · TARTA PROMO en Minimarket ayala");
  const tarta = (rA.datos.anomalias ?? []).find((a) => a.tipo === TIPO_COSTOS.COMBO && a.producto?.productoLocalId === combo.productoLocalId);
  requerir("aparece la receta", tarta !== undefined, json(de(rA, TIPO_COSTOS.COMBO)));
  igual("$1.870.736 contra $4.500: error comprobado, alta", [tarta.valorRegistrado.costo, tarta.valorRegistrado.precio, tarta.comprobada, tarta.gravedad], [1870736, 4500, true, "alta"]);
  igual("la Barra Tremblay ×150 kg parece en gramos (la Paleta ×1 kg no)", (tarta.evidencia.cantidadesQueParecenGramos ?? []).map((x) => x.cantidad), [150]);
  // Una causa, un incidente: lo que descontaron sus ventas va adentro.
  igual(
    "sus ventas (150, 150 y 300 kg de Barra Tremblay) van adentro, con su impacto sumado: −$6.540.000 de las ventas y −$1.866.236 de la receta",
    [(tarta.evidencia.ventasQueDescontaronDeMas ?? []).map((x) => [x.componente === P.barra.nombre, x.cantidad, x.dia]), tarta.evidencia.impactoDeLasVentas, tarta.evidencia.impactoDeLaReceta, tarta.impactoEconomico, tarta.estado],
    [[[true, -150, D(-6)], [true, -150, D(-5)], [true, -300, D(-4)]], -6540000, -1866236, -8406236, "pendiente"]
  );
  igual("y la barra de Ayala no sale aparte: ni como gramos en la venta ni por el negativo que dejaron", rA.datos.anomalias.filter((a) => a.producto?.productoLocalId === P.barra.plId).map((a) => a.tipo), []);
  ok("el combo bien cargado no aparece", !rA.datos.anomalias.some((a) => a.producto?.productoLocalId === comboSano.productoLocalId), json(de(rA, TIPO_COSTOS.COMBO).map((a) => a.producto)));

  seccion("Caso real · PEHUAMAR vendida bajo costo, precio ya corregido");
  const bajo = de(rA, TIPO_COSTOS.VENTA_BAJO_COSTO, P.pehuamar);
  igual("dos días de ventas a $2.400 con costo $18.030", bajo.map((a) => [a.origen.dia, a.valorRegistrado.precio, a.valorRegistrado.costo]).sort(), [[D(-3), 2400, 18030], [D(-2), 2400, 18030]].sort());
  igual(
    "la venta de las 22:30 tiene la fecha de su día en hora de Argentina, como el texto",
    bajo.filter((a) => a.origen.dia === D(-3)).map((a) => [a.fecha, a.explicacion.includes(D(-3).split("-").reverse().slice(0, 2).join("/")) || a.explicacion.includes(D(-3))]),
    [[`${D(-3)}T22:30:00.000-03:00`, true]]
  );
  ok("comprobadas (el costo es 7,5 veces el precio) y resueltas (hoy $25.500)", bajo.length === 2 && bajo.every((a) => a.comprobada && a.estado === "resuelta" && a.impactoEconomico === -15630), json(bajo.map((a) => [a.comprobada, a.estado, a.impactoEconomico])));
  const precioBajo = de(rA, TIPO_COSTOS.MARGEN_NEGATIVO, P.pehuamar);
  igual("el precio bajo costo: uno, resuelto, corregido a $25.500", precioBajo.map((a) => [a.estado, a.evidencia.corregidoCon?.precioNuevo, a.valorRegistrado.precio, a.valorRegistrado.costo]), [["resuelta", 25500, 2400, 18030]]);
  igual("lo que se perdió: las dos ventas", precioBajo[0]?.impactoEconomico, -31260);

  seccion("Caso real · las tres aceitunas por kilo");
  const aceitunas = ["aceituna1", "aceituna2", "aceituna3"].map((k) => uno(rA, TIPO_COSTOS.SALTO, P[k]));
  ok("las tres aparecen como salto de costo ×10", aceitunas.every((a) => a && a.evidencia.veces === 10 && a.valorEsperado.costoPorUnidadAntes === 9800 && a.valorRegistrado.costoPorUnidadDespues === 98000), json(aceitunas));
  igual("1.000 kg × $88.200 de salto: $88.200.000, las tres críticas", [aceitunas.reduce((s, a) => s + (a?.impactoEconomico ?? 0), 0), aceitunas.map((a) => a?.gravedad)], [88200000, ["crítica", "crítica", "crítica"]]);
  const valorHoy = aceitunas.reduce((s, a) => s + (a?.valorRegistrado?.costoDeHoy ?? 0), 0);
  igual("valen hoy 1.000 kg × $98.000 = $98 millones", 1000 * (aceitunas[0]?.valorRegistrado?.costoDeHoy ?? 0), 98000000);
  ok("y quedan con el precio por debajo del costo, pendiente", ["aceituna1", "aceituna2", "aceituna3"].every((k) => uno(rA, TIPO_COSTOS.MARGEN_NEGATIVO, P[k])?.estado === "pendiente"), String(valorHoy));

  seccion("Caso real · MANI y adesivo candela, los de la auditoría");
  const mani = uno(rA, TIPO_STOCK.CONVERSION, P.mani);
  igual("MANI: kilo con pack, error comprobado", [mani?.valorRegistrado?.anomalia, mani?.comprobada], ["KG_CON_FACTOR", true]);
  const candela = uno(rA, TIPO_STOCK.CONVERSION, P.candela);
  igual("candela: pack sin factor, error comprobado", [candela?.valorRegistrado?.anomalia, candela?.comprobada], ["BULTO_SIN_FACTOR", true]);
  igual("la corrección: cambiar_presentacion", [mani?.correccionSugerida?.herramienta, candela?.correccionSugerida?.herramienta], ["cambiar_presentacion", "cambiar_presentacion"]);
  igual("un producto bien cargado no aparece", de(rA, TIPO_STOCK.CONVERSION, P.legit), []);

  seccion("Casos reales negativos");
  igual("COLGATE en el depósito: nada", rD.datos.anomalias.filter((a) => a.producto?.productoLocalId === P.colgate.plId).map((a) => a.tipo), []);
  igual("el negativo chico del local: nada", de(rA, TIPO_STOCK.NEGATIVO, P.chico), []);
  igual("dos ventas legítimas iguales: nada", rA.datos.anomalias.filter((a) => a.producto?.productoLocalId === P.legit.plId).map((a) => a.tipo), []);

  seccion("Un positivo y un negativo por detector");
  // Stock.
  ok("sobre el máximo: 100 con máximo 20", uno(rA, TIPO_STOCK.SOBRE_MAXIMO, P.sobre)?.valorRegistrado?.deMas === 80, json(de(rA, TIPO_STOCK.SOBRE_MAXIMO)));
  igual("21 con máximo 20 entra en el margen", de(rA, TIPO_STOCK.SOBRE_MAXIMO, P.justo), []);
  const cafe = uno(rA, TIPO_STOCK.SOBRE_MAXIMO, P.cafe);
  igual(
    "LA VIRGINIA CAFE 7G (1.000 contra máximo 50, pack de 20, en un local): no sobra nada, máximo posiblemente cargado en bultos, gravedad baja",
    [cafe?.gravedad, cafe?.evidencia?.posibleMaximoEnBultos, cafe?.valorEsperado?.siFueraEnBultos, cafe?.valorRegistrado?.deMas, /posiblemente cargado en bultos/.test(cafe?.explicacion ?? "")],
    ["baja", true, 1000, undefined, true]
  );
  const cafeDeMas = uno(rA, TIPO_STOCK.SOBRE_MAXIMO, P.cafeDeMas);
  igual("5.000 contra máximo 50 sobra aun en bultos (1.000): sobre el máximo, como siempre", [cafeDeMas?.valorRegistrado?.deMas, cafeDeMas?.evidencia?.posibleMaximoEnBultos], [4950, undefined]);
  const grande = uno(rA, TIPO_STOCK.NEGATIVO, P.grande);
  igual("negativo grande: −10 a $50.000, pendiente", [grande?.valorRegistrado?.negativoMasBajo, grande?.impactoEconomico, grande?.estado], [-10, -500000, "pendiente"]);
  const largo = uno(rA, TIPO_STOCK.NEGATIVO, P.largo);
  igual("negativo que duró 20 días: resuelto, cerrado por la compra", [largo?.valorRegistrado?.diasNegativo, largo?.estado, largo?.evidencia?.loCerro?.comprobante], [20, "resuelta", "PP-LARGO"]);
  // Los heredados: el que ya estaba y no creció no es del período.
  const resumenNeg = (r, u) => (r.datos?.anomalias ?? []).filter((a) => a.tipo === TIPO_STOCK.NEGATIVO && a.origen?.clave === `negativo-heredado:${u.id}`);
  igual("el negativo heredado quieto no es anomalía propia", de(rA, TIPO_STOCK.NEGATIVO, P.heredado), []);
  const resA = resumenNeg(rA, ayala);
  igual(
    "va en UNA anomalía de la ubicación, gravedad baja: 1 producto, $5.000, pendiente",
    [resA.length, resA[0]?.gravedad, resA[0]?.valorRegistrado?.productos, resA[0]?.impactoEconomico, resA[0]?.estado, resA[0]?.evidencia?.lista?.map((x) => [x.productoLocalId, x.alEmpezar])],
    [1, "baja", 1, -5000, "pendiente", [[P.heredado.plId, -5]]]
  );
  ok("y dice cuántos son y cuánto valen", /^1 productos? de .* ya estaban en negativo/.test(resA[0]?.explicacion ?? "") && /\$\s?-?5\.000/.test(resA[0]?.explicacion ?? ""), resA[0]?.explicacion);
  igual("en Casiano y en el depósito no hay heredados: ningún resumen", [resumenNeg(rC, casiano).length, resumenNeg(rD, dep).length], [0, 0]);
  const crece = uno(rA, TIPO_STOCK.NEGATIVO, P.heredadoCrece);
  igual(
    "el heredado que crece 30 a $10.000 sí: por lo que creció, con la venta que lo agrandó",
    [crece?.valorRegistrado?.crecioEnElPeriodo, crece?.valorRegistrado?.negativoMasBajo, crece?.impactoEconomico, crece?.origen?.comprobante, crece?.estado],
    [-30, -32, -300000, "V-CRECE", "pendiente"]
  );
  ok("y no va además en el resumen", !(resA[0]?.evidencia?.lista ?? []).some((x) => x.productoLocalId === P.heredadoCrece.plId), json(resA[0]?.evidencia?.lista));
  const aj = uno(rA, TIPO_STOCK.DIFERENCIA_INVENTARIO, P.ajuste);
  igual(
    "el conteo CTRL-1 de −50 a $10.000: diferencia de inventario, baja, resuelta, sin deshacer_conteo; no ajuste excesivo",
    [aj?.impactoEconomico, aj?.origen?.comprobante, aj?.gravedad, aj?.estado, aj?.correccionSugerida?.herramienta, de(rA, TIPO_STOCK.AJUSTE_EXCESIVO, P.ajuste).length],
    [-500000, "CTRL-1", "baja", "resuelta", null, 0]
  );
  igual("el conteo chico (−$20.000) no", [de(rA, TIPO_STOCK.DIFERENCIA_INVENTARIO, P.ajusteChico), de(rA, TIPO_STOCK.AJUSTE_EXCESIVO, P.ajusteChico)], [[], []]);
  const manual = uno(rA, TIPO_STOCK.AJUSTE_EXCESIVO, P.ajusteManual);
  igual(
    "el ajuste manual AJ-1 de −50 a $10.000 sigue como siempre: ajuste excesivo, pendiente, con la gravedad del impacto y contar_stock",
    [manual?.impactoEconomico, manual?.origen?.comprobante, manual?.gravedad, manual?.estado, manual?.correccionSugerida?.herramienta],
    [-500000, "AJ-1", "media", "pendiente", "contar_stock"]
  );
  igual("el CTRL-1 (de 60 a 10, su escala) no parece una carga sin coma", aj?.evidencia?.posibleCargaSinComa, undefined);
  const libro = uno(rA, TIPO_STOCK.CONTRA_EL_LIBRO, P.libro);
  igual("stock distinto del libro: el que se cambió sin el trigger, comprobado", [libro?.comprobada, libro?.evidencia?.stockLocalId], [true, P.libro.stId]);
  igual("solo ése", de(rA, TIPO_STOCK.CONTRA_EL_LIBRO).length, 1);
  ok("movimiento desproporcionado: ninguno en ayala (las ventas son de su escala)", de(rA, TIPO_STOCK.MOVIMIENTO_DESPROPORCIONADO).length === 0, json(de(rA, TIPO_STOCK.MOVIMIENTO_DESPROPORCIONADO).map((a) => a.explicacion)));
  // Costos.
  const pk = uno(rA, TIPO_COSTOS.POR_PACK, P.pack);
  igual("costo por pack: $100 → $1.200 por unidad, factor 12", [pk?.valorEsperado?.costoPorUnidadAntes, pk?.valorRegistrado?.costoPorUnidadDespues, pk?.evidencia?.factorDelPack], [100, 1200, 12]);
  igual("y no cuenta además como salto", de(rA, TIPO_COSTOS.SALTO, P.pack), []);
  // El COSTO REVERTIDO entra a esta lista: su salto sale una vez (la vuelta no es otro salto).
  igual("el resto, sin cambios de costo, no aparece en ninguno de los dos", rA.datos.anomalias.filter((a) => [TIPO_COSTOS.POR_PACK, TIPO_COSTOS.SALTO].includes(a.tipo)).map((a) => a.producto?.productoLocalId).sort(), [P.aceituna1.plId, P.aceituna2.plId, P.aceituna3.plId, P.pack.plId, P.revertido.plId].sort());
  const rev = de(rA, TIPO_COSTOS.SALTO, P.revertido);
  igual(
    "costo ×10 y su corrección tres días después: un salto, resuelto, neto $0 (bruto $90.000), con la corrección en la evidencia",
    rev.map((a) => [a.estado, a.impactoEconomico, a.evidencia.impactoBruto, a.evidencia.corregidoCon?.costoPorUnidad, a.evidencia.corregidoCon?.dia, a.gravedad]),
    // El día de la corrección es, como el del salto, el primero que se
    // valoriza con el costo nuevo: el cambio fue el D-3 a media mañana.
    [["resuelta", 0, 90000, 1000, D(-2), "baja"]]
  );
  const sc = uno(rA, TIPO_COSTOS.STOCK_SIN_COSTO, P.sinCosto);
  igual("stock sin costo: 9 unidades sin valorizar, comprobado", [sc?.valorRegistrado?.stock, sc?.comprobada, sc?.impactoEconomico?.sinDato], [9, true, true]);
  igual("solo ése", de(rA, TIPO_COSTOS.STOCK_SIN_COSTO).map((a) => a.producto.productoLocalId), [P.sinCosto.plId]);
  const vs = uno(rA, TIPO_COSTOS.VENTA_SIN_COSTO, P.sinCosto);
  igual("venta sin costo: la del D-3, pendiente (sigue sin costo), con su vendedor", [vs?.origen?.dia, vs?.estado, vs?.usuario?.vendedores?.[0]?.id], [D(-3), "pendiente", uAdmin.id]);
  igual("solo ésa", de(rA, TIPO_COSTOS.VENTA_SIN_COSTO).length, 1);
  igual("ventas bajo costo: solo las de PEHUAMAR", [...new Set(de(rA, TIPO_COSTOS.VENTA_BAJO_COSTO).map((a) => a.producto.productoLocalId))], [P.pehuamar.plId]);
  const hist = uno(rA, TIPO_COSTOS.COSTO_HISTORICO, P.historico);
  igual("costo histórico: la venta congeló $5.000 y el libro dice $1.000", [hist?.valorRegistrado?.costoPorUnidadDeLaVenta, hist?.valorEsperado?.costoPorUnidadDelLibro, hist?.evidencia?.veces], [5000, 1000, 5]);
  igual("solo ése (PEHUAMAR y las legítimas congelaron el costo del libro)", de(rA, TIPO_COSTOS.COSTO_HISTORICO).map((a) => a.producto.productoLocalId), [P.historico.plId]);
  // La GASEOSA X12 también: con el costo ×12 el bulto cuesta $14.400 y se vende a $2.400.
  igual("precio bajo costo: PEHUAMAR (resuelto), las tres aceitunas y la gaseosa (pendientes)", de(rA, TIPO_COSTOS.MARGEN_NEGATIVO).map((a) => [a.producto.productoLocalId, a.estado]).sort(), [[P.pehuamar.plId, "resuelta"], [P.aceituna1.plId, "pendiente"], [P.aceituna2.plId, "pendiente"], [P.aceituna3.plId, "pendiente"], [P.pack.plId, "pendiente"]].sort());
  igual("la gaseosa, por el cambio de costo del D-4", [uno(rA, TIPO_COSTOS.MARGEN_NEGATIVO, P.pack)?.origen?.tipo, uno(rA, TIPO_COSTOS.MARGEN_NEGATIVO, P.pack)?.fecha?.slice(0, 10) <= D(-4)], ["cambio de costo", true]);
  igual("sin cambios de costo ni de precio, ningún otro", de(rA, TIPO_COSTOS.MARGEN_NEGATIVO, P.legit), []);

  seccion("Totales, filtros y paginación");
  const T = rA.datos.totales;
  igual("los totales cuentan todo", T.anomalias, rA.datos.anomalias.length);
  igual("por tipo suman el total", Object.values(T.porTipo).reduce((s, n) => s + n, 0), T.anomalias);
  igual("comprobadas + a revisar = total", T.comprobadas + T.aRevisar, T.anomalias);
  const p1 = await consultar({ localId: ayala.id, tamanioPagina: 3 });
  igual("paginada: 3 por página, los mismos totales", [p1.datos?.anomalias?.length, json(p1.datos?.totales), p1.datos?.paginas], [3, json(T), Math.ceil(T.anomalias / 3)]);
  igual("de la más grave a la menos", p1.datos.anomalias.map((a) => a.gravedad).every((g, i, xs) => i === 0 || ["crítica", "alta", "media", "baja"].indexOf(xs[i - 1]) <= ["crítica", "alta", "media", "baja"].indexOf(g)), true);
  // Calcular una vez y paginar sobre eso: un período que nadie pidió todavía.
  await calculos();
  // El reloj quieto durante la primera página: el cálculo toma la hora dos
  // veces, una para la respuesta y otra para lo guardado, y con un milisegundo
  // en el medio las dos páginas dicen horas distintas del mismo cálculo. Es
  // AUD-62, anotado y con su prueba en aud5RendimientoAnomalias; acá se mide
  // el reuso, no ese defecto (en la vuelta 19 de 50 con la máquina cargada,
  // 2026-12-21, el milisegundo cayó en el medio).
  const ahoraReal = Date.now;
  const quieto = ahoraReal();
  Date.now = () => quieto;
  let pag1;
  try {
    pag1 = await consultar({ localId: ayala.id, fechaDesde: D(-20), tamanioPagina: 4 });
  } finally {
    Date.now = ahoraReal;
  }
  const calculosPrimera = await calculos();
  const pag2 = await consultar({ localId: ayala.id, fechaDesde: D(-20), tamanioPagina: 4, pagina: 2 });
  const calculosSegunda = await calculos();
  const todoD20 = await consultar({ localId: ayala.id, fechaDesde: D(-20) });
  igual("la primera página calcula, la segunda reusa ese cálculo", [pag1.datos?.calculo?.reusado, pag2.datos?.calculo?.reusado, pag2.datos?.calculo?.calculadoEn === pag1.datos?.calculo?.calculadoEn], [false, true, true]);
  igual("y las páginas son tramos de la misma lista", [...(pag1.datos?.anomalias ?? []), ...(pag2.datos?.anomalias ?? [])].map((a) => a.id), (todoD20.datos?.anomalias ?? []).slice(0, 8).map((a) => a.id));
  // Lo que el tope de 2 s defendía es que la segunda página no vuelva a correr
  // los detectores: se cuenta cuántas veces corre la cuenta, sin cronómetro.
  igual("los detectores corren una vez para la primera página y ninguna para la segunda", [calculosPrimera, calculosSegunda], [1, 0]);
  ok("el cálculo dice hasta cuándo vale: 5 minutos, en hora de Argentina", /-03:00$/.test(pag1.datos?.calculo?.vigenteHasta ?? "") && Date.parse(pag1.datos.calculo.vigenteHasta) - Date.parse(pag1.datos.calculo.calculadoEn) === 5 * 60_000, json(pag1.datos?.calculo));
  const crit = await consultar({ localId: ayala.id, gravedad: "crítica" });
  igual("por gravedad: las críticas son las tres aceitunas, por el salto y por el precio", crit.datos?.anomalias?.map((a) => [a.producto.productoLocalId, a.tipo]).sort(), ["aceituna1", "aceituna2", "aceituna3"].flatMap((k) => [[P[k].plId, TIPO_COSTOS.SALTO], [P[k].plId, TIPO_COSTOS.MARGEN_NEGATIVO]]).sort());
  const res = await consultar({ localId: ayala.id, estado: "resuelta" });
  ok("por estado: solo resueltas", res.datos?.anomalias?.length > 0 && res.datos.anomalias.every((a) => a.estado === "resuelta"), json(res.datos?.totales));
  const porTipo = await consultar({ localId: ayala.id, tipo: TIPO_COSTOS.COMBO });
  igual("por tipo: solo corre ese detector", [porTipo.datos?.detectores?.map((d) => d.tipo), porTipo.datos?.anomalias?.length], [[TIPO_COSTOS.COMBO], 1]);
  const porProd = await consultar({ localId: ayala.id, productoId: P.pehuamar.baseId });
  igual("por producto", [...new Set(porProd.datos?.anomalias?.map((a) => a.productoId))], [P.pehuamar.baseId]);
  const porProv = await consultar({ localId: ayala.id, proveedorId: proveedor.id });
  igual("por proveedor: las de PEHUAMAR, las mismas que por producto", porProv.datos?.anomalias?.map((a) => a.id), porProd.datos?.anomalias?.map((a) => a.id));
  igual("un proveedor sin productos: ninguna", (await consultar({ localId: ayala.id, proveedorId: proveedor.id + 100000 })).datos?.totales?.anomalias, 0);
  const comp = await consultar({ localId: ayala.id, soloComprobadas: true });
  ok("solo comprobadas", comp.datos?.anomalias?.length === T.comprobadas && comp.datos.anomalias.every((a) => a.certeza === "error comprobado"), json(comp.datos?.totales));
  const viejo = await consultar({ localId: ayala.id, fechaDesde: D(-60), fechaHasta: D(-45) });
  ok("antes de la historia: lo dice", viejo.datos?.historia?.[0]?.sinHistorialSuficiente === true, json(viejo.datos?.historia));
  const malo = await consultar({ localId: ayala.id, fechaDesde: D(-1), fechaHasta: D(-4) });
  ok("hasta antes de desde: error claro", malo.error && /anterior a fechaDesde/.test(malo.texto), malo.texto.slice(0, 200));

  seccion("Ids estables");
  const rA2 = await consultar({ localId: ayala.id });
  igual("dos llamadas, los mismos ids", rA2.datos.anomalias.map((a) => a.id), rA.datos.anomalias.map((a) => a.id));
  igual("sin repetidos", new Set(rA.datos.anomalias.map((a) => a.id)).size, rA.datos.anomalias.length);
  // Un período que termina antes de la corrección del D-2: el corrector cae
  // afuera y el neto se valoriza al costo del ajuste.
  const otroPeriodo = await consultar({ localId: casiano.id, fechaDesde: D(-10), fechaHasta: D(-7) });
  const supOtro = uno(otroPeriodo, TIPO_STOCK.AJUSTE_EXCESIVO, P.supremas);
  igual("otro período, el mismo id para Supremas, y el mismo neto con la corrección fuera del período", [supOtro?.id, supOtro?.estado, supOtro?.impactoEconomico], [sup.id, "resuelta", 64000]);

  seccion("Umbrales por parámetro");
  const conUmbral = await consultar({ localId: ayala.id, umbrales: { negativoImpactoMinimo: 50 } });
  igual("con negativoImpactoMinimo 50, el negativo chico aparece", uno(conUmbral, TIPO_STOCK.NEGATIVO, P.chico)?.impactoEconomico, -100);
  igual("y la respuesta dice con qué umbral", conUmbral.datos?.umbralesCambiados, { negativoImpactoMinimo: 50 });
  igual("el mismo id que tendría con cualquier umbral", uno(conUmbral, TIPO_STOCK.NEGATIVO, P.grande)?.id, grande?.id);
  const sinBarra = await consultar({ localId: dep.id, umbrales: { movimientoVecesLaMediana: 10000 } });
  // PEHUAMAR sí: con ese umbral su conteo no baja un "inflado", pero su entrada
  // (sin historial, marcada por el impacto) hace par con él aunque sea de antes
  // del período.
  igual(
    "con movimientoVecesLaMediana 10.000, el envío de la BARRA no",
    de(sinBarra, TIPO_STOCK.MOVIMIENTO_DESPROPORCIONADO).map((a) => [a.producto.productoLocalId, a.origen.comprobante, a.estado]),
    [[P.pehuDep.plId, "PP-INFLA", "resuelta"]]
  );
  // Y entonces el incidente es el negativo que dejó, cerrado por el conteo:
  // tampoco sale el conteo como ajuste aparte.
  const barraNeg = de(sinBarra, TIPO_STOCK.NEGATIVO, P.barraDep);
  igual(
    "y queda el negativo, resuelto por el conteo que lo cerró, con el mismo neto; el conteo no sale aparte",
    [barraNeg.map((a) => [a.estado, a.impactoEconomico, a.evidencia.corregidoCon?.comprobante, a.evidencia.impactoBruto]), de(sinBarra, TIPO_STOCK.DIFERENCIA_INVENTARIO, P.barraDep).length + de(sinBarra, TIPO_STOCK.AJUSTE_EXCESIVO, P.barraDep).length],
    [[["resuelta", -141700, "CTRL-BARRA", -51088300]], 0]
  );
  const umbralMalo = await consultar({ localId: ayala.id, umbrales: { impactoCritico: 10, impactoAlto: 100 } });
  ok("un orden de gravedades imposible se rechaza", umbralMalo.error, umbralMalo.texto.slice(0, 200));

  seccion("Alcance: un usuario de un local no ve otro");
  const ajeno = await consultar({ localId: casiano.id }, uLocal);
  ok("uLocal (Minimarket) no ve Casiano", ajeno.error && !ajeno.texto.includes("Supremas"), ajeno.texto.slice(0, 300));
  const propio = await consultar({}, uLocal);
  igual("y ve lo suyo, igual que el administrador", propio.datos?.anomalias?.map((a) => a.id), rA.datos.anomalias.map((a) => a.id));
  const empresaLocal = await consultar({ todasLasUbicaciones: true }, uLocal);
  ok("la empresa completa: solo administrador", empresaLocal.error && /administrador/i.test(empresaLocal.texto), empresaLocal.texto.slice(0, 300));
  const empresa = await consultar({ todasLasUbicaciones: true, localId: ayala.id });
  requerir("el administrador ve la empresa completa", !empresa.error && empresa.datos?.ok, empresa.texto.slice(0, 500));
  // Las ubicaciones del selector de local, como la pantalla: un administrador
  // sin local ve también las de la plantilla de la base.
  ok("con las tres ubicaciones del guion entre las del selector", [dep.id, casiano.id, ayala.id].every((id) => empresa.datos.ubicaciones.some((u) => u.id === id)), json(empresa.datos.ubicaciones));
  const idsEmpresa = new Set(empresa.datos.anomalias.map((a) => a.id));
  igual("y las anomalías de las tres, con los mismos ids", [rA, rC, rD].flatMap((r) => r.datos.anomalias.map((a) => a.id)).filter((id) => !idsEmpresa.has(id)), []);

  seccion("ejecutar_chequeos_salud: los nuevos, y los viejos iguales");
  // En frío: nadie pidió todavía las ubicaciones de la empresa con el período
  // por defecto. Los catorce detectores corren una vez para todos los chequeos.
  await calculos();
  const ch = await mcp.porElMcp("ejecutar_chequeos_salud", uAdmin, { localId: ayala.id });
  const calculosEnFrio = await calculos();
  requerir("corre", !ch.error && ch.datos?.ok, ch.texto.slice(0, 500));
  const chOtraVez = await mcp.porElMcp("ejecutar_chequeos_salud", uAdmin, { localId: ayala.id });
  const calculosOtraVez = await calculos();
  // Un solo cálculo: el primer chequeo de anomalías paga la cuenta y los demás
  // la toman de la memoria; la segunda vez, ninguno la vuelve a hacer. Se
  // cuenta cuántas veces corren los detectores: antes se cronometraba (15 s en
  // frío, y los demás chequeos por debajo de la mitad del primero), y eso medía
  // también la carga de la máquina.
  igual("en frío, los detectores corren una sola vez para todos los chequeos de anomalías", calculosEnFrio, 1);
  igual("la segunda vez no corren", calculosOtraVez, 0);
  const sinMs = (xs) => xs.map(({ duracionMs, ...x }) => x);
  igual("la segunda vez, lo mismo y sacado de la memoria", sinMs(chOtraVez.datos.chequeos), sinMs(ch.datos.chequeos));
  igual("dice qué período miraron los chequeos de anomalías: los últimos 7 días, el mismo que consultar_anomalias_operativas por defecto", [ch.datos.periodoDeLasAnomalias?.desde, ch.datos.periodoDeLasAnomalias?.hasta, ch.datos.periodoDeLasAnomalias?.dias], [porDefecto.datos.periodo.desde, porDefecto.datos.periodo.hasta, 7]);
  igual("y cada chequeo de anomalías lo trae", [...new Set(ch.datos.chequeos.filter((x) => TIPOS_DE_ANOMALIA.includes(x.nombre)).map((x) => json([x.periodo?.desde, x.periodo?.hasta])))], [json([D(-6), HOY])]);
  const nuevos = TIPOS_DE_ANOMALIA.filter((t) => t !== TIPO_STOCK.CONTRA_EL_LIBRO);
  igual("muestra un chequeo por detector nuevo (el del libro ya era stock_vs_libro)", ch.datos.chequeos.map((x) => x.nombre).filter((n) => TIPOS_DE_ANOMALIA.includes(n)), nuevos);
  igual("ninguno falló", ch.datos.chequeos.filter((x) => x.error).map((x) => [x.nombre, x.error]), []);
  // La misma memoria con la misma clave: la consulta de las ubicaciones de la
  // empresa con el período por defecto toma la cuenta que hicieron los
  // chequeos. Va por la función que usa la herramienta y no por el MCP porque
  // acá el selector de un administrador trae además las ubicaciones de la
  // plantilla de la base (1 a 15), que no son de la empresa: otra clave.
  const despuesDeLosChequeos = await consultarAnomalias(c, { ubicaciones: await ubicacionesPorId(c, await localesDeLaEmpresa(c, grupo.id)), umbrales: UMBRALES });
  igual("consultar_anomalias_operativas, con las mismas ubicaciones y el mismo período, reusa la cuenta de los chequeos", [despuesDeLosChequeos.calculo?.reusado, despuesDeLosChequeos.periodo?.porDefecto], [true, true]);
  const viejos = CHEQUEOS.filter((x) => !TIPOS_DE_ANOMALIA.includes(x.nombre));
  const soloViejos = await ejecutarChequeos(c, { grupoId: grupo.id, chequeos: viejos });
  const sinDuracion = (xs) => xs.map(({ duracionMs, ...x }) => x);
  igual("los viejos devuelven lo mismo que sin los nuevos", sinDuracion(ch.datos.chequeos.filter((x) => !nuevos.includes(x.nombre))), sinDuracion(soloViejos.chequeos));
  // Los registros del chequeo son lo pendiente: el ajuste manual AJ-1, no
  // Supremas (resuelta) ni ningún conteo (son diferencias de inventario).
  const chAj = await mcp.porElMcp("ejecutar_chequeos_salud", uAdmin, { localId: ayala.id, chequeo: TIPO_STOCK.AJUSTE_EXCESIVO });
  igual("el detalle del chequeo de ajustes trae solo el ajuste manual AJ-1, con el mismo id", (chAj.datos?.registros ?? []).map((x) => x.id), [manual.id]);
  // El de diferencias de inventario mira todas las ubicaciones del grupo: lo
  // pendiente es solo el conteo con forma de carga sin coma.
  const chDif = await mcp.porElMcp("ejecutar_chequeos_salud", uAdmin, { localId: ayala.id, chequeo: TIPO_STOCK.DIFERENCIA_INVENTARIO });
  igual("y el de diferencias de inventario, solo el DENTRIFICO a revisar", (chDif.datos?.registros ?? []).map((x) => x.id), [uno(rD, TIPO_STOCK.DIFERENCIA_INVENTARIO, P.dentrifico)?.id]);
  const chCombo = await mcp.porElMcp("ejecutar_chequeos_salud", uAdmin, { localId: ayala.id, chequeo: TIPO_COSTOS.COMBO });
  igual("y la TARTA PROMO con el mismo id", (chCombo.datos?.registros ?? []).map((x) => x.id), [tarta.id]);
  // Los filtros del detalle (los mismos de los chequeos de datos), sobre un chequeo de anomalías.
  const neg = (args) => mcp.porElMcp("ejecutar_chequeos_salud", uAdmin, { localId: ayala.id, chequeo: TIPO_STOCK.NEGATIVO, tamanioPagina: 200, ...args });
  const negTodo = await neg({});
  ok("el chequeo del negativo trae el grande (pendiente) y no el largo (resuelto) ni el chico", (negTodo.datos?.registros ?? []).some((x) => x.id === grande.id) && !(negTodo.datos?.registros ?? []).some((x) => x.id === largo.id || x.productoId === P.chico.baseId), negTodo.texto.slice(0, 300));
  igual("productoId lo deja solo", (await neg({ productoId: P.grande.baseId })).datos?.registros?.map((x) => x.id), [grande.id]);
  igual("ubicacionId de Minimarket lo trae", (await neg({ ubicacionId: ayala.id })).datos?.registros?.some((x) => x.id === grande.id), true);
  igual("ubicacionId de Casiano, no", (await neg({ ubicacionId: casiano.id })).datos?.registros?.some((x) => x.id === grande.id), false);
  igual("desde el día que cruzó, sí; desde mañana, no", [(await neg({ desde: D(-5) })).datos?.registros?.some((x) => x.id === grande.id), (await neg({ desde: D(1) })).datos?.totalRegistros], [true, 0]);
  igual("hasta el día anterior, no", (await neg({ hasta: D(-6) })).datos?.registros?.some((x) => x.id === grande.id), false);
  const chBajo = ch.datos.chequeos.find((x) => x.nombre === TIPO_COSTOS.VENTA_BAJO_COSTO);
  igual("las ventas bajo costo de PEHUAMAR cuentan como resueltas, no pendientes", [chBajo?.totalRegistros, chBajo?.resueltas], [0, 2]);

  seccion("La corrección y su error original, en cualquier rango");
  const RESUELTA = "resuelta";
  const PENDIENTE = "pendiente";
  const enRango = (desde, hasta, localId = depCorr.id) => consultar({ localId, fechaDesde: D(desde), fechaHasta: D(hasta) });
  const delProducto = (r, p) => r.datos.anomalias.filter((a) => a.producto?.productoLocalId === p.plId);
  const resumen = (a) => [a.tipo, a.origen.comprobante, a.estado, a.impactoEconomico, a.evidencia.corregidoCon?.comprobante ?? null];
  const r77 = await enRango(-7, -7);
  const r76 = await enRango(-7, -6);
  const r66 = await enRango(-6, -6);
  const r30 = await enRango(-30, 0);
  const rotulo = new Map([[r77, "solo el día del error"], [r76, "los dos días"], [r66, "solo el día de la corrección"], [r30, "30 días"]]);

  // A. El caso real: 64 → 2.112 por el conteo 6 y 2.112 → 44 por el ajuste 17965.
  for (const r of [r77, r76, r66, r30]) {
    igual(`A · lomito de atún, ${rotulo.get(r)}: una sola, la del error, resuelta, neto −$47.000`, delProducto(r, P.lomito).map(resumen), [[TIPO_STOCK.DIFERENCIA_INVENTARIO, "6", RESUELTA, -47000, "17965"]]);
  }
  igual("A · con el mismo id en los cuatro rangos", new Set([r77, r76, r66, r30].flatMap((r) => delProducto(r, P.lomito).map((a) => a.id))).size, 1);
  igual("A · la fecha y el bruto son los del error original", delProducto(r66, P.lomito).map((a) => [a.origen.dia, a.valorRegistrado.antes, a.valorRegistrado.despues, a.evidencia.impactoBruto]), [[D(-7), 64, 2112, 4812800]]);
  // Cada uno al costo de su día: +1.000 a $2.000 y −1.000 a $2.350.
  for (const r of [r77, r76, r66]) igual(`cada movimiento al costo de su día, ${rotulo.get(r)}`, delProducto(r, P.cambiaCosto).map(resumen), [[TIPO_STOCK.DIFERENCIA_INVENTARIO, "C-COSTO", RESUELTA, -350000, "AJ-COSTO"]]);
  // El error es de antes de la historia valorizable: al costo de la corrección, y lo dice.
  for (const r of [r66, r30]) igual(`el error anterior a la historia valorizable, ${rotulo.get(r)}: al costo del día de la corrección, y lo dice`, delProducto(r, P.previo).map((a) => [...resumen(a), /costo del día de la corrección/.test(a.notaImpacto ?? "")]), [[TIPO_STOCK.DIFERENCIA_INVENTARIO, "C-PREVIO", RESUELTA, -47000, "AJ-PREVIO", true]]);

  // B. Un ajuste manual grande que no corrige un error sigue pendiente.
  const deB = { solo: "sin ningún error anterior", mismoSigno: "con uno anterior del mismo signo", contrarioChico: "con uno contrario que no era anómalo", yaCorregido: "con un error que ya había corregido otro ajuste", otroProducto: "con un error igual en otro producto y en otra ubicación" };
  for (const [k, porque] of Object.entries(deB)) {
    for (const r of [r66, r76, r30]) igual(`B · ajuste manual ${porque}, ${rotulo.get(r)}: pendiente`, delProducto(r, P[k]).filter((a) => a.origen.dia === D(-6)).map(resumen), [[TIPO_STOCK.AJUSTE_EXCESIVO, `AJ-B-${k}`, PENDIENTE, -800000, null]]);
  }
  const rOtra = await enRango(-7, -6, localCorr.id);
  igual("B · y los errores del otro producto y de la otra ubicación siguen sin corrección", [...delProducto(r76, P.conError), ...delProducto(rOtra, P.otraUbicacion)].map((a) => [a.origen.comprobante, a.evidencia.corregidoCon ?? null]), [["C-ERROR", null], ["C-OTRA", null]]);

  // C. +200 y −2.000 manual: queda uno, pendiente por lo que sobró.
  for (const r of [r77, r76, r66]) igual(`C · +200 y "corrección" manual de −2.000, ${rotulo.get(r)}: un incidente, pendiente por −$3.600.000`, delProducto(r, P.sePasa).map((a) => [...resumen(a), a.gravedad, /se pasó/.test(a.explicacion)]), [[TIPO_STOCK.DIFERENCIA_INVENTARIO, "C-PASA", PENDIENTE, -3600000, "AJ-PASA", "alta", true]]);
  for (const r of [r77, r76, r66]) igual(`C · si lo corrige un conteo, resuelto como siempre, ${rotulo.get(r)}`, delProducto(r, P.sePasaConteo).map(resumen), [[TIPO_STOCK.DIFERENCIA_INVENTARIO, "C-PASA-2", RESUELTA, -3600000, "C-PASA-3"]]);

  // D. Error (D-8), corrección (D-6) y nuevo error (D-4), cortada en cada punto.
  const primero = [TIPO_STOCK.DIFERENCIA_INVENTARIO, "C-CADENA", RESUELTA, 0, "AJ-CADENA"];
  const nuevo = [TIPO_STOCK.AJUSTE_EXCESIVO, "AJ-NUEVO", PENDIENTE, 800000, null];
  for (const [desde, hasta, esperado] of [
    [-9, -3, [primero, nuevo]], [-8, -8, [primero]], [-8, -7, [primero]], [-8, -6, [primero]], [-8, -4, [primero, nuevo]], [-7, -7, []],
    [-7, -6, [primero]], [-7, -4, [primero, nuevo]], [-6, -6, [primero]], [-6, -5, [primero]], [-6, -4, [primero, nuevo]], [-5, -5, []], [-5, -4, [nuevo]], [-4, -4, [nuevo]], [-3, 0, []],
  ]) {
    const r = await enRango(desde, hasta);
    igual(`D · la cadena de D${desde} a D${hasta}`, delProducto(r, P.cadena).map(resumen).sort((a, b) => b[0].localeCompare(a[0])), [...esperado].sort((a, b) => b[0].localeCompare(a[0])));
  }

  // La BARRA con el envío del D-7 afuera y el conteo del D-3 adentro: el envío,
  // resuelto, y ni el conteo ni el negativo que quedó en el medio.
  const barraCortada = await consultar({ localId: dep.id, fechaDesde: D(-6), fechaHasta: D(-1) });
  igual(
    "la BARRA de D-6 a D-1: una sola, el envío de antes, resuelto por el conteo",
    barraCortada.datos.anomalias.filter((a) => a.producto?.productoLocalId === P.barraDep.plId).map((a) => [a.tipo, a.id, a.estado, a.impactoEconomico]),
    [[TIPO_STOCK.MOVIMIENTO_DESPROPORCIONADO, barra.id, "resuelta", barra.impactoEconomico]]
  );
  igual("y el negativo heredado no la cuenta en su resumen", JSON.stringify(de(barraCortada, TIPO_STOCK.NEGATIVO)).includes("BARRA TREMBLAY"), false);

  // Los inflados cuya corrección no llega al 80 % de la entrada: la misma
  // regla de lo que queda sin compensar, y una sola vez en cualquier rango.
  const ajustesDe = (r, p) => delProducto(r, p).filter((a) => a.tipo !== TIPO_STOCK.NEGATIVO).map(resumen);
  for (const [desde, hasta] of [[-12, -6], [-6, -6], [-30, 0]]) {
    const r = await enRango(desde, hasta);
    igual(`inflado con corrección manual que quedó corta, D${desde} a D${hasta}: pendiente por los 440 que quedaron`, ajustesDe(r, P.inflaManual), [[TIPO_STOCK.MOVIMIENTO_DESPROPORCIONADO, "PP-inflaManual", PENDIENTE, 440000, "AJ-INFLA"]]);
    igual(`el mismo con un conteo, D${desde} a D${hasta}: resuelto`, ajustesDe(r, P.inflaConteo), [[TIPO_STOCK.MOVIMIENTO_DESPROPORCIONADO, "PP-inflaConteo", RESUELTA, 440000, "C-INFLA"]]);
  }
  // La entrada la corrigió el primero; el segundo no se la lleva otra vez.
  const laEntrada = [TIPO_STOCK.MOVIMIENTO_DESPROPORCIONADO, "PP-inflaDosVeces", PENDIENTE, 1200000, "AJ-INFLA-1"];
  const elSegundo = [TIPO_STOCK.AJUSTE_EXCESIVO, "AJ-INFLA-2", PENDIENTE, -490000, null];
  for (const [desde, hasta, esperado] of [[-12, -7, [laEntrada]], [-12, -6, [elSegundo, laEntrada]], [-8, -6, [elSegundo, laEntrada]], [-6, -6, [elSegundo]], [-30, 0, [elSegundo, laEntrada]]]) {
    igual(`una entrada la corrige un solo ajuste, D${desde} a D${hasta}`, ajustesDe(await enRango(desde, hasta), P.inflaDosVeces).sort((a, b) => a[0].localeCompare(b[0])), esperado);
  }
  igual("ninguna anomalía repetida en ningún rango", [r77, r76, r66, r30].map((r) => r.datos.anomalias.length - new Set(r.datos.anomalias.map((a) => a.id)).size), [0, 0, 0, 0]);

  // F. Los siete casos de Mini unidas: varios errores y un ajuste que los cierra.
  const incidente = (a) => [a.tipo, a.origen.comprobante, a.estado, a.impactoEconomico, a.evidencia.impactoBruto ?? null, (a.evidencia.otrosErrores ?? []).map((x) => x.comprobante), [a.evidencia.corregidoCon, ...(a.evidencia.tambienCorregidoCon ?? [])].filter(Boolean).map((x) => x.comprobante)];
  const suma = (xs) => xs.reduce((t, [, d]) => t + d, 0);
  const aPesosDe = (x, d) => Math.round(d * x.costo * 100) / 100;
  const delGrupo = (k, estado, { errores = VARIOS[k].errores, correcciones = VARIOS[k].correcciones } = {}) => [
    TIPO_STOCK.AJUSTE_EXCESIVO, `E1-${k}`, estado, aPesosDe(VARIOS[k], suma(errores) + suma(correcciones)), aPesosDe(VARIOS[k], suma(errores)),
    errores.slice(1).map((_, i) => `E${i + 2}-${k}`), correcciones.map((_, i) => `K${i + 1}-${k}`),
  ];
  const idsDeF = new Map();
  const RANGOS_F = [[-30, 0, "completo"], [-10, -8, "solo los errores"], [-8, -8, "solo el último día de errores"], [-6, -6, "solo la corrección"], [-6, -5, "la corrección y lo que siguió"], [-7, -7, "un día sin ninguno"]];
  for (const [desde, hasta, cual] of RANGOS_F) {
    const r = await enRango(desde, hasta);
    for (const k of ["pechuga", "chisitos265", "acanaladas", "papas", "jamon", "aceitunas", "chisitos400"]) {
      const tiene = [...VARIOS[k].errores, ...VARIOS[k].correcciones].some(([dia]) => dia >= desde && dia <= hasta);
      const salen = delProducto(r, P[k]);
      igual(`F · ${k}, ${cual}: ${tiene ? "una sola, resuelta" : "nada"}`, salen.map(incidente), tiene ? [delGrupo(k, RESUELTA)] : []);
      for (const a of salen) idsDeF.set(k, (idsDeF.get(k) ?? new Set()).add(a.id));
    }
    igual(`F · ${cual}: ninguna repetida`, r.datos.anomalias.length - new Set(r.datos.anomalias.map((a) => a.id)).size, 0);
  }
  igual("F · cada uno con el mismo id en todos los rangos", [...idsDeF].map(([k, ids]) => [k, ids.size]), ["pechuga", "chisitos265", "acanaladas", "papas", "jamon", "aceitunas", "chisitos400"].map((k) => [k, 1]));
  const rF = await enRango(-5, -5);
  igual("F · chisitos400, solo el día del segundo arreglo: el mismo", delProducto(rF, P.chisitos400).map(incidente), [delGrupo("chisitos400", RESUELTA)]);
  const cuatro = delProducto(await enRango(-30, 0), P.chisitos265)[0];
  igual("F · cada error en la evidencia con su antes y su después", (cuatro?.evidencia.otrosErrores ?? []).map((x) => [Number.isInteger(x.movimientoId), x.antes, x.despues]), [[true, 265, 530], [true, 530, 795], [true, 795, 985]]);

  // G. Lo que no cierra sigue pendiente.
  const suelto = (ref, impacto) => [TIPO_STOCK.AJUSTE_EXCESIVO, ref, PENDIENTE, impacto, null, [], []];
  const porOrigen = (xs) => xs.map(incidente).sort((a, b) => a[1].localeCompare(b[1]));
  for (const [desde, hasta, cual] of [[-30, 0, "completo"], [-9, -9, "solo el primer error"], [-8, -8, "solo el segundo"], [-6, -6, "solo la corrección"]]) {
    const r = await enRango(desde, hasta);
    const cae = (dia) => dia >= desde && dia <= hasta;
    igual(`G · +400, +300 y −400, ${cual}: el +300 sigue pendiente`, porOrigen(delProducto(r, P.elTercero)), [
      ...(cae(-9) || cae(-6) ? [delGrupo("elTercero", RESUELTA, { errores: [[-9, 400]] })] : []),
      ...(cae(-8) ? [suelto("E2-elTercero", 600000)] : []),
    ]);
    igual(`G · +200, +200 y −2.000, ${cual}: un incidente, pendiente por el neto`, delProducto(r, P.dosYSePasa).map(incidente), [delGrupo("dosYSePasa", PENDIENTE)]);
    igual(`G · dos errores, su corrección y uno nuevo, ${cual}`, porOrigen(delProducto(r, P.dosYOtro)), [delGrupo("dosYOtro", RESUELTA), ...(cae(-4) ? [suelto("N-dosYOtro", 600000)] : [])]);
    igual(`G · la corrección que vació un stock normal, ${cual}: pendiente`, delProducto(r, P.vacia).map(incidente), cae(-8) && !cae(-9) ? [] : [delGrupo("vacia", PENDIENTE)]);
    igual(`G · el segundo arreglo también se pasó, ${cual}: pendiente`, delProducto(r, P.rebota).map(incidente), cae(-8) && !cae(-9) ? [] : [delGrupo("rebota", PENDIENTE)]);
  }
  for (const [desde, hasta] of [[-30, 0], [-6, -6]]) {
    igual(`G · una corrección buena que dejó el stock en −300, D${desde} a D${hasta}: el incidente resuelto y el negativo, pendiente`, porOrigen(delProducto(await enRango(desde, hasta), P.dejaNegativo)).map((x) => x.slice(0, 4)), [
      [TIPO_STOCK.AJUSTE_EXCESIVO, "E1-dejaNegativo", RESUELTA, -800000],
      [TIPO_STOCK.NEGATIVO, "K1-dejaNegativo", PENDIENTE, -600000],
    ]);
  }
  igual("G · solo el error nuevo", delProducto(await enRango(-4, -4), P.dosYOtro).map(incidente), [suelto("N-dosYOtro", 600000)]);

  // E. Los chequeos de salud, cuyo período empieza el día de la corrección.
  const chCorr = await mcp.porElMcp("ejecutar_chequeos_salud", uAdmin, { localId: depCorr.id, chequeo: TIPO_STOCK.AJUSTE_EXCESIVO, tamanioPagina: 200 });
  igual("E · el chequeo mira desde el día de la corrección", chCorr.datos?.periodoDeLasAnomalias?.desde ?? chCorr.datos?.periodo?.desde, D(-6));
  igual("E · y el lomito no suma pendientes", (chCorr.datos?.registros ?? []).filter((x) => x.productoId === P.lomito.baseId).length, 0);
  igual("E · el ajuste manual sin error anterior, sí", (chCorr.datos?.registros ?? []).filter((x) => x.productoId === P.solo.baseId).length, 1);

  seccion("Solo lectura");
  igual("ninguna tabla cambió (salvo el registro de llamadas del MCP)", Object.entries(await huella()).filter(([t, h]) => antes[t] !== h).map(([t]) => t), []);
} catch (err) {
  fallas.push(`[${seccionActual}] excepción: ${err.stack ?? err}`);
  console.log(`  ✗ excepción: ${err.stack ?? err}`);
} finally {
  await c.$disconnect();
  await llamadas.cerrar();
}

console.log(`\nAfirmaciones que pasaron: ${pasadas}`);
console.log(`${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  // Con `✗ [sección]`, como las demás: es lo que busca contrapruebasRevision.mjs.
  for (const x of fallas) console.log(`  ✗ ${x}`);
  process.exit(1);
}
