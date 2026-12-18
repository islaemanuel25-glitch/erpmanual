// LA REPARACIÓN DE LA CANTIDAD EN UNIDADES CON COSTO POR BULTO Y SU REVERSIÓN,
// CONTRA POSTGRES (INC-0017).
//
//   npm run test:db -- reparacionCantidadEnUnidades
//
// La misma selección, el mismo generador y la misma migración que el INC-0016
// (`reparacionCostoDividido.mjs`), con la segunda firma: la venta 15234 (#1164),
// renglones vendidos por bulto que la recepción dejó con la cantidad en
// unidades y el precio y el costo del bulto. Se corre de punta a punta: el
// generador como en el servidor (otro proceso, LECTURA, `--firma
// cantidad-en-unidades`), la auditoría, el SQL aplicado dos veces y la reversión
// solo de esta firma.
//
// ── DE DÓNDE SALE EL ESTADO ROTO ──────────────────────────────────────────
//
// Las ventas, el remito y la recepción los escriben las rutas. El remito se
// lleva a la forma de la transferencia 180 —UNIDAD, sin presentación— como en
// `costoCantidadEnUnidades.mjs`. Lo que la aplicación ya no produce es el
// defecto (`5f37cd8`): la Coca se lleva a lo que dejaba la cuenta vieja
// —cantidad 12 con precio y costo del pack, ganancia 45.000 − 12 × 22.500— y
// ANTES de seguir se afirma que es la forma de la 15234: el subtotal es el de
// los bultos (12 ÷ 6 × 22.500) y la ganancia, −225.000. Esa forma la dio la
// cuenta vieja corrida de verdad (contraprueba de `costoCantidadEnUnidades.mjs`).
//
// Tres ventas: una interna al costo (se repara con el precio del renglón), una
// interna con margen vendida al precio del costo (tiene la firma y queda "sin
// fuente" por no ser al costo) y una comercial con la misma forma (aborta).
//
// Contrapruebas hechas al escribirlo, cada una en rojo donde se dice:
//   · aceptar cualquier tipo de precio en la firma nueva → "la de margen no se
//     lista" (y el SQL aborta solo, por su guarda);
//   · sacar del SQL la exigencia de cantidad = cantidadStock → "el SQL no
//     acepta un renglón en bultos";
//   · sacar `r.firma` del aborto por comerciales → "aborta ante la comercial";
//   · sacar el HAVING de la reversión por fuente → "la reversión del INC-0016
//     no toca esta tanda".

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
const { sembrarDepositoYMini } = await import("./lib/ventaInternaConRecepcion.mjs");
const { armarMigracionDeLaReparacion, armarReversion, ACCION_REPARAR, ACCION_REVERTIR } = await import("../correcciones/reparacionCostoDividido.mjs");
const { FUENTE_DEL_COSTO, FIRMA } = await import("../../lib/anomalias/fuenteDelCosto.js");
const { spawnSync } = await import("node:child_process");
const fs = await import("node:fs");
const os = await import("node:os");
const path = await import("node:path");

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

const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), "reparacion-unidades-"));
const sinMarcaDelCargador = { ...process.env, __ERPAZUL_ALIAS_LOADER__: "" };
function generar(nombre, ...extra) {
  const destino = path.join(carpeta, nombre);
  const r = spawnSync(process.execPath, ["--import", "./scripts/alias-loader.mjs", "scripts/correcciones/generarReparacionCostoDividido.mjs", "--migracion", destino, ...extra], {
    env: sinMarcaDelCargador, encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
  });
  const archivo = path.join(destino, "migration.sql");
  return { status: r.status, salida: `${r.stdout}${r.stderr}`, sql: fs.existsSync(archivo) ? fs.readFileSync(archivo, "utf8") : null };
}
const listadosEn = (sql) => [...sql.matchAll(/^ {4}\((\d+), (\d+),/gm)].map((m) => ({ ventaDetalleId: Number(m[1]), ventaId: Number(m[2]) }));

const marca = `ci-reparacion-unidades-${Date.now()}`;

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra: tres ventas de Coca por bultos con el remito viejo");
  // ═════════════════════════════════════════════════════════════════════════
  const S = await sembrarDepositoYMini(c, { marca, requerir });
  const { dep, cliente, linea, vender } = S;
  const { coca, cif } = S.productos;

  /** Dos packs de Coca y cinco CIF al mini, recibida con el remito de la 180. */
  const internaConRemitoViejo = async (txn, listaId = S.lista.id) => {
    const r = await vender(txn, [linea(coca, "COCA COLA 1,5 L", 22500, 2, 22500, "NORMAL", listaId), linea(cif, "CIF LIMA 300ml", 1832.67, 5, 1832.67, "NORMAL", listaId)], cliente.id);
    requerir(`la venta ${txn} se registra`, r.status === 200 && r.ok === true, json(r).slice(0, 400));
    const v = await c.venta.findFirst({ where: { localId: dep.id, clienteId: cliente.id }, orderBy: { id: "desc" }, select: { id: true } });
    const t = await S.transferenciaDe(v.id);
    requerir(`y su transferencia (${txn})`, !!t, "sin transferencia");
    const fila = t.detalle.find((d) => d.producto.baseId === coca.baseId);
    await c.transferenciaDetalle.update({
      where: { id: fila.id },
      data: { unidadEnviada: "UNIDAD", cantidad: 12, presentacionEnvio: null, cantidadPresentada: 0, sueltasEnviadas: 0, factorPresentacion: null, pesoPiezaKg: 0 },
    });
    await S.recibirConFaltante(await S.transferenciaDe(v.id), cif);
    return v;
  };
  const alCosto = await internaConRemitoViejo("al-costo");
  const conMargen = await c.listaPrecio.create({ data: { grupoId: S.grupo.id, nombre: `${marca}-margen`, tipoBase: "COSTO", margenPorcentaje: 20 } });
  await c.cliente.update({ where: { id: cliente.id }, data: { listaPrecioId: conMargen.id } });
  const noAlCosto = await internaConRemitoViejo("con-margen", conMargen.id);
  await c.cliente.update({ where: { id: cliente.id }, data: { listaPrecioId: S.lista.id } });
  const rc = await vender("comercial", [linea(coca, "COCA COLA 1,5 L", 22500, 2, 22500, "NORMAL", null)], null);
  requerir("la venta comercial se registra", rc.status === 200 && rc.ok === true, json(rc).slice(0, 400));
  const comercial = await c.venta.findFirst({ where: { localId: dep.id, clienteId: null }, orderBy: { id: "desc" }, select: { id: true } });
  const ventas = [alCosto.id, noAlCosto.id, comercial.id];

  const cocaDe = async (ventaId) => (await c.ventaDetalle.findMany({ where: { ventaId, productoBaseId: coca.baseId, cantidad: { gt: 0 } }, orderBy: { id: "asc" } }));
  const forma = (d) => [n(d.cantidad), n(d.cantidadStock), n(d.precio), n(d.precioCosto), n(d.subtotal), n(d.ganancia), d.tipoPrecioAplicado];
  igual("las internas quedan bien con la recepción de hoy: 12 a 3.750, ganancia 0",
    [(await cocaDe(alCosto.id)).map(forma), (await cocaDe(noAlCosto.id)).map((d) => d.tipoPrecioAplicado)],
    [[[12, 12, 3750, 3750, 45000, 0, "COSTO_PURO"]], ["COSTO_MAS_MARGEN"]]);

  const cabecera = (id) => c.venta.findUnique({ where: { id }, select: { total: true, costoTotal: true, gananciaBruta: true, gananciaNeta: true } });
  const estado = async () => ({
    detalles: await c.ventaDetalle.findMany({ where: { ventaId: { in: ventas } }, orderBy: { id: "asc" } }),
    ventas: await c.venta.findMany({ where: { id: { in: ventas } }, orderBy: { id: "asc" }, select: { id: true, total: true, subtotal: true, netoRecibido: true, costoTotal: true, gananciaBruta: true, gananciaNeta: true, version: true, corregida: true, anuladaEn: true } }),
    stock: await c.stockLocal.findMany({ where: { localId: { in: [dep.id, S.local.id] } }, orderBy: [{ localId: "asc" }, { productoId: "asc" }], select: { localId: true, productoId: true, cantidad: true } }),
    fichas: await c.productoBase.findMany({ where: { id: { in: Object.values(S.productos).map((p) => p.baseId) } }, orderBy: { id: "asc" } }),
    correcciones: await c.ventaCorreccion.count({ where: { ventaId: { in: ventas } } }),
    caja: await c.cajaMovimiento.count(),
  });
  const reparacion = () => c.reparacionCostoVenta.findMany({ orderBy: { id: "asc" } });
  const bitacora = (accion) => c.auditoriaBitacora.findMany({ where: { accion }, orderBy: { id: "asc" } });

  // ═════════════════════════════════════════════════════════════════════════
  seccion("Con los renglones bien, el generador no escribe nada");
  // ═════════════════════════════════════════════════════════════════════════
  const nada = generar("antes", "--firma", "cantidad-en-unidades");
  igual("sale en 0 y sin archivo", [nada.status, nada.sql], [0, null]);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("El estado de la 15234: cantidad en unidades con precio y costo del pack");
  // ═════════════════════════════════════════════════════════════════════════
  const degradar = async (ventaId, precioDelBulto) => {
    for (const d of await cocaDe(ventaId)) {
      await c.ventaDetalle.update({
        where: { id: d.id },
        data: { precio: precioDelBulto, precioCosto: 22500, ganancia: r2(n(d.subtotal) - n(d.cantidad) * 22500) },
      });
    }
    const filas = await c.ventaDetalle.findMany({ where: { ventaId } });
    const costoTotal = r2(filas.reduce((a, d) => a + n(d.subtotal) - n(d.ganancia), 0));
    const cab = await cabecera(ventaId);
    await c.venta.update({ where: { id: ventaId }, data: { costoTotal, gananciaBruta: r2(n(cab.total) - costoTotal), gananciaNeta: r2(n(cab.total) - costoTotal) } });
  };
  await degradar(alCosto.id, 22500);
  await degradar(noAlCosto.id, 22500);
  const [rota] = await cocaDe(alCosto.id);
  igual("al costo: 12 a 22.500 con costo 22.500, subtotal de los bultos (12 ÷ 6 × 22.500) y −225.000", forma(rota), [12, 12, 22500, 22500, 45000, -225000, "COSTO_PURO"]);
  igual("y su cabecera, −225.000", n((await cabecera(alCosto.id)).gananciaBruta), -225000);
  const [rotaConMargen] = await cocaDe(noAlCosto.id);
  const conRota = await estado();

  // ═════════════════════════════════════════════════════════════════════════
  seccion("El generador arma la migración de la firma nueva");
  // ═════════════════════════════════════════════════════════════════════════
  const g = generar("reparacion", "--firma", "cantidad-en-unidades");
  requerir("sale en 0 y escribe la migración", g.status === 0 && !!g.sql, g.salida.slice(0, 800));
  igual("lista la Coca de la venta al costo y nada más", listadosEn(g.sql), [{ ventaDetalleId: rota.id, ventaId: alCosto.id }]);
  ok("con la fuente nueva y 3.750 por unidad", g.sql.includes(`'${FUENTE_DEL_COSTO.PRECIO_DEL_RENGLON}', NULL, NULL, 3750.0000)`), g.sql.slice(0, 2500));
  ok("la de margen no se lista: queda sin fuente, por no ser al costo, y no aborta",
    g.salida.includes(`[${FIRMA.CANTIDAD_EN_UNIDADES}] venta ${noAlCosto.id} (#`) && g.salida.includes(`renglón ${rotaConMargen.id} `) && /no es una venta al costo/.test(g.salida),
    g.salida.slice(0, 800));

  const aud = spawnSync(process.execPath, ["--import", "./scripts/alias-loader.mjs", "scripts/auditoria/costo-doble-conversion.mjs", "--json"], {
    env: sinMarcaDelCargador, encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
  });
  requerir("la auditoría corre", aud.status === 0, `${aud.stdout}${aud.stderr}`.slice(0, 600));
  const informe = JSON.parse(aud.stdout);
  igual("la auditoría separa la firma y da los números del generador",
    [informe.porFirma.cantidadEnUnidades.reparables.renglones, informe.porFirma.cantidadEnUnidades.reparables.impacto, informe.porFirma.cantidadEnUnidades.sinFuente,
      informe.porFirma.dobleDivision.reparables.renglones, informe.porFuente.precioDelRenglon.renglones],
    [1, -225000, 1, 0, 1]);
  igual("y todavía nada impide reparar", informe.impideLaReparacion, []);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("La migración repara");
  // ═════════════════════════════════════════════════════════════════════════
  await c.$executeRawUnsafe(g.sql);
  const [reparada] = await cocaDe(alCosto.id);
  igual("la Coca: costo 3.750 por unidad, ganancia 0; precio y cantidades como estaban", forma(reparada), [12, 12, 22500, 3750, 45000, 0, "COSTO_PURO"]);
  const cab = await cabecera(alCosto.id);
  igual("cabecera: ganancia 0 y costo total igual al total", [n(cab.gananciaBruta), n(cab.gananciaNeta), n(cab.costoTotal)], [0, 0, n(cab.total)]);
  const despues = await estado();
  const sinCostoNiGanancia = (e) => ({
    ...e,
    detalles: e.detalles.map(({ precioCosto, ganancia, ...resto }) => resto),
    ventas: e.ventas.map(({ costoTotal, gananciaBruta, gananciaNeta, ...resto }) => resto),
  });
  igual("no toca stock, cantidades, importes, versión, fichas, correcciones ni caja", sinCostoNiGanancia(despues), sinCostoNiGanancia(conRota));
  const deVenta = (e, id) => json([e.detalles.filter((d) => d.ventaId === id), e.ventas.find((v) => v.id === id)]);
  ok("no toca la de margen ni la comercial", deVenta(despues, noAlCosto.id) === deVenta(conRota, noAlCosto.id) && deVenta(despues, comercial.id) === deVenta(conRota, comercial.id));
  const filas = await reparacion();
  igual("una fila de la reparación, con su fuente y el costo por unidad de la venta",
    filas.map((f) => [f.ventaDetalleId, n(f.precioCostoAntes), n(f.precioCostoDespues), n(f.gananciaAntes), f.fuenteDelCosto, n(f.costoPorUnidadDeLaVenta), f.costoPorUnidadDelLibro, f.diaDelLibro]),
    [[rota.id, 22500, 3750, -225000, FUENTE_DEL_COSTO.PRECIO_DEL_RENGLON, 3750, null, null]]);
  const entradas = await bitacora(ACCION_REPARAR);
  igual("una entrada en la bitácora, que dice la fuente", [entradas.map((e) => e.entidadId), json(entradas[0]?.cambios).includes(FUENTE_DEL_COSTO.PRECIO_DEL_RENGLON)], [[String(alCosto.id)], true]);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("La segunda corrida no cambia nada");
  // ═════════════════════════════════════════════════════════════════════════
  await c.$executeRawUnsafe(g.sql);
  igual("ni renglones ni filas ni bitácora", [await estado(), (await reparacion()).length, (await bitacora(ACCION_REPARAR)).length], [despues, 1, 1]);
  const otra = generar("despues", "--firma", "cantidad-en-unidades");
  igual("y el generador ya no encuentra nada que reparar", [otra.status, otra.sql], [0, null]);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("La reversión de esta firma, y solo de ésta");
  // ═════════════════════════════════════════════════════════════════════════
  await c.$executeRawUnsafe(armarReversion({ fuentes: [FUENTE_DEL_COSTO.LIBRO, FUENTE_DEL_COSTO.VENTA_AL_COSTO] }));
  igual("la reversión del INC-0016 no toca esta tanda", [await estado(), (await reparacion()).every((f) => f.revertidaEn === null)], [despues, true]);
  await c.$executeRawUnsafe(armarReversion({ fuentes: [FUENTE_DEL_COSTO.PRECIO_DEL_RENGLON] }));
  igual("la de esta firma deja todo como antes", await estado(), conRota);
  ok("marca la fila como revertida", (await reparacion()).every((f) => f.revertidaEn !== null));
  igual("con su entrada en la bitácora", (await bitacora(ACCION_REVERTIR)).map((e) => e.entidadId), [String(alCosto.id)]);
  await c.$executeRawUnsafe(g.sql);
  igual("y la reparación ya aplicada no se vuelve a aplicar sola", await estado(), conRota);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("El SQL no acepta un renglón en bultos con la fuente nueva");
  // ═════════════════════════════════════════════════════════════════════════
  // La fila de la reparación sobre un renglón cuya cantidad no es la de stock:
  // la guarda del SQL lo frena aunque alguien la escribiera a mano.
  const enBultos = (await c.ventaDetalle.findMany({ where: { ventaId: alCosto.id, productoBaseId: cif.baseId, cantidad: { gt: 0 } }, orderBy: { id: "asc" } }))[0];
  await c.ventaDetalle.update({ where: { id: enBultos.id }, data: { cantidadStock: n(enBultos.cantidad) * 2 } });
  const filaFalsa = {
    ventaId: alCosto.id, numero: 0, ventaDetalleId: enBultos.id, ubicacion: "-", destino: "-", producto: "-", cantidad: n(enBultos.cantidad), cantidadStock: n(enBultos.cantidad) * 2,
    precioCosto: n(enBultos.precioCosto), ganancia: n(enBultos.ganancia), fuenteDelCosto: FUENTE_DEL_COSTO.PRECIO_DEL_RENGLON, costoPorUnidadDelLibro: null,
    costoPorUnidadDeLaVenta: 1, dia: null, despues: { precioCosto: 1, ganancia: 0 },
  };
  let error = null;
  try {
    await c.$executeRawUnsafe(armarMigracionDeLaReparacion([filaFalsa], { generadaEn: "prueba", periodo: { desde: "-", hasta: "-" } }));
  } catch (e) {
    error = e;
  }
  ok("el SQL no acepta un renglón en bultos", /sin fuente de costo/.test(String(error?.message ?? "")), String(error?.message ?? "no abortó").slice(0, 300));
  await c.ventaDetalle.update({ where: { id: enBultos.id }, data: { cantidadStock: enBultos.cantidadStock } });

  // ═════════════════════════════════════════════════════════════════════════
  seccion("Aborta ante la comercial con la misma forma");
  // ═════════════════════════════════════════════════════════════════════════
  // La Coca de la comercial: 2 packs, llevada a 12 con el precio y el costo
  // del pack. El detector la marca (22.500 contra 3.750 la unidad) y tiene la
  // firma: la causa es de la recepción, así que no se repara nada a ciegas.
  const [cocaComercial] = await cocaDe(comercial.id);
  await c.ventaDetalle.update({ where: { id: cocaComercial.id }, data: { cantidad: 12, precio: 22500, precioCosto: 22500, ganancia: r2(n(cocaComercial.subtotal) - 12 * 22500) } });
  const conComercial = await estado();
  const abortada = generar("con-comercial", "--firma", "cantidad-en-unidades");
  igual("el generador sale en 1 y no escribe nada", [abortada.status, abortada.sql === null], [1, true]);
  ok("diciendo que es una venta comercial", /venta comercial/.test(abortada.salida) && abortada.salida.includes(`venta ${comercial.id}`), abortada.salida.slice(0, 600));
  igual("sin tocar la base", await estado(), conComercial);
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
