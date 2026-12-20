// SIN-ORIGEN-30-09 · LA ANOTACIÓN EN LA TABLA APARTE, CONTRA POSTGRES.
//
//   DATABASE_URL=… npm run test:db -- sinOrigen3009Anotacion
//
// Hasta que entró `cec81f13` (2026-09-30 10:43 hora argentina) ningún escritor
// de StockLocal declaraba su origen, y el libro anotó esos movimientos
// SIN_ORIGEN. El libro no se edita: la migración de datos
// `20261220152536_sin_origen_30_09_anotacion` anota APARTE, en
// "OrigenAnotadoDeStock", el documento de los que se emparejan uno a uno, y
// `lib/stock/libro/origenResuelto.js` lo lee para el detector de anomalías y el
// Valor del Stock. `scripts/deploy/sin-origen-30-09/reposicion.sql` lo deshace.
//
// Cómo se arma el caso: las operaciones las hacen las RUTAS de la app —ventas,
// dos ventas iguales seguidas, la venta interna con su remito y su recepción
// con un faltante dañado, un remito común, una venta corregida, una anulación,
// un ajuste manual y una compra recibida—, más una escritura suelta sin
// documento. La app de hoy declara el origen; esa declaración es la VERDAD, se
// guarda, y después se borra de los movimientos (SIN_ORIGEN, sin referencia),
// que es como quedaron los de la ventana. Borrarla apaga el trigger de
// inmutabilidad, SOLO en la copia descartable del runner y como armado del
// caso, igual que `lib/ventaInternaConRecepcion.mjs`. La anotación, la segunda
// corrida y la reposición corren con el trigger prendido, y el libro se compara
// BYTE A BYTE antes y después de cada una.
//
// La migración se aplica con psql, como `aplicarMigraciones`, cambiándole solo
// la ventana: la del archivo es la de producción (28/09 → 30/09 10:43) y las
// operaciones de acá son de hoy.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";
import jwt from "jsonwebtoken";
import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
const { sembrarDepositoYMini } = await import("./lib/ventaInternaConRecepcion.mjs");

const RAIZ = path.resolve(import.meta.dirname, "../..");
const MIGRACION = readFileSync(path.join(RAIZ, "prisma/migrations/20261220152536_sin_origen_30_09_anotacion/migration.sql"), "utf8");
const REPOSICION = readFileSync(path.join(RAIZ, "scripts/deploy/sin-origen-30-09/reposicion.sql"), "utf8");
const DESDE_DEL_ARCHIVO = "TIMESTAMP '2026-09-28 00:19:00' AS desde";
const HASTA_DEL_ARCHIVO = "TIMESTAMP '2026-09-30 13:43:00' AS hasta";
const TANDA = "SIN-ORIGEN-30-09";

const requerir = (t, cond, d = "") => { if (!cond) { process.exitCode = 1; throw new Error(`requisito: ${t} — ${d}`); } };
const json = (x) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? String(v) : v));
const marca = `ci-sinorigen-${Date.now()}`;
const S = await sembrarDepositoYMini(c, { marca, requerir });
// La sesión del depósito para las rutas que la piden firmada (ajuste y corrección).
const sesion = jwt.sign({ id: S.uDep.id, nombre: S.uDep.nombre, email: S.uDep.email, localId: S.dep.id, grupoId: S.grupo.id, permisos: ["*"] }, process.env.AUTH_SECRET, { expiresIn: "1h" });
const { dep, local, cliente, linea, vender } = S;
const { coca, cif, agua, aceite, queso, salame } = S.productos;

// ── LAS OPERACIONES, POR LAS RUTAS ─────────────────────────────────────────

const [{ desde }] = await c.$queryRaw`SELECT max("id") AS "desde" FROM "MovimientoStock"`;
const ventaDe = async (r, txn) => {
  requerir(`la venta ${txn} se registra`, r.status === 200 && r.ok === true, json(r).slice(0, 300));
  return c.venta.findFirst({ where: { localId: dep.id }, orderBy: { id: "desc" }, select: { id: true, version: true } });
};

// Una venta común de dos productos, que después se anula.
const ventaComun = await ventaDe(await vender("comun", [linea(coca, "COCA", 27000, 2, 22500, "NORMAL", null), linea(cif, "CIF", 2500, 5, 1832.67, "NORMAL", null)]), "comun");
// Dos ventas IGUALES seguidas del mismo producto: ninguna puede atribuirse sola.
const agua1 = await ventaDe(await vender("agua-1", [linea(agua, "AGUA", 7200, 1, 6000, "NORMAL", null)]), "agua-1");
const agua2 = await ventaDe(await vender("agua-2", [linea(agua, "AGUA", 7200, 1, 6000, "NORMAL", null)]), "agua-2");
// La venta interna al mini: venta, remito y la recepción con un aceite dañado.
const ventaInterna = await ventaDe(await vender("interna", [linea(aceite, "ACEITE", 56500, 3, 56500), linea(queso, "QUESO", 6500, 2, 6500)], cliente.id, "FIADO"), "interna");
await S.recibirConFaltante(await S.transferenciaDe(ventaInterna.id), aceite);
// Un remito común del depósito al mini, sin venta: descuenta y deja en tránsito.
const { crearTransferencia } = await import("../../lib/transferencias/crearTransferencia.js");
const plSalame = await c.productoLocal.findUnique({ where: { id: salame.productoLocalId }, include: { base: true } });
await c.$transaction((tx) => crearTransferencia({
  tx, origenId: dep.id, destinoId: local.id, creadoPorId: S.uDep.id,
  items: [{ baseId: salame.baseId, productoLocalOrigenId: salame.productoLocalId, cantidad: 2, unidadEnviada: "UNIDAD", factorPack: 1, productoLocalOrigen: plSalame }],
}));
// Una venta corregida: tres aguas que se corrigen a una. La corrección reescribe
// la línea, así que lo consumido al crearla ya no está en la línea.
const corregida = await ventaDe(await vender("corregida", [linea(agua, "AGUA", 7200, 3, 6000, "NORMAL", null)]), "corregida");
process.env.CORRECCION_VENTAS_BETA_USER_IDS = String(S.uDep.id);
const rutaCorregir = await import("../../app/api/pos-ventas/venta/[id]/corregir/route.js");
const resCorr = await rutaCorregir.POST(
  new Request(`http://ci/api/pos-ventas/venta/${corregida.id}/corregir`, {
    method: "POST", headers: { cookie: `erpazul_sesion=${sesion}`, "content-type": "application/json" },
    body: JSON.stringify({
      motivo: "se cobraron dos de más", idempotencyKey: `${marca}-corr`, version: corregida.version,
      lineas: [{ productoBaseId: agua.baseId, cantidad: 1, precio: 7200 }],
      pagos: [{ medio: "EFECTIVO", monto: 7200 }],
    }),
  }),
  { params: Promise.resolve({ id: String(corregida.id) }) }
);
requerir("la corrección se aplica", resCorr.status === 200, json(await resCorr.json().catch(() => ({}))).slice(0, 300));
// La anulación de la venta común.
const anulada = await S.anularVenta(ventaComun);
requerir("anula la venta común", anulada.status === 200, json(anulada).slice(0, 300));
// Un ajuste manual por la ruta de Stock.
const rutaAjuste = await import("../../app/api/stock_locales/ajustar/route.js");
const { MOTIVO_DIFERENCIA } = await import("../../lib/stock/motivosDeDiferencia.js");
const ajuste = await rutaAjuste.POST(new Request("http://ci/api/stock_locales/ajustar", {
  method: "POST",
  headers: { cookie: `erpazul_sesion=${sesion}`, "content-type": "application/json" },
  body: JSON.stringify({ modo: "ajuste", localId: dep.id, productoLocalId: cif.productoLocalId, idempotencyKey: `${marca}-ajuste`, tipo: "sumar", cantidad: 4, motivoPrincipal: MOTIVO_DIFERENCIA.SOBRANTE }),
}));
requerir("el ajuste manual se registra", ajuste.status === 200, json(await ajuste.clone().json().catch(() => ({}))).slice(0, 300));
// Una compra al proveedor, recibida en el depósito por la ruta de Compras.
const { NextRequest } = await import("next/server");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const rutaRecibir = await import("../../app/api/compras-proveedor/recibir/[id]/route.js");
const proveedor = await c.proveedor.create({ data: { nombre: `${marca} Distribuidora`, creadoEnLocalId: dep.id } });
const pedido = await c.pedidoProveedor.create({
  data: {
    grupoId: S.grupo.id, depositoId: dep.id, creadoEnLocalId: dep.id, proveedorId: proveedor.id, estado: "ENVIADO", creadoPorId: S.uDep.id,
    // 7 y no 12: la anulación de la venta común devuelve 12 Cocas en el mismo
    // instante, y una compra de 12 sería —con razón— ambigua con ella.
    detalles: { create: [{ productoLocalId: coca.productoLocalId, cantidad: 7, unidad: "UNIDAD", precioCosto: 3750 }] },
  },
  include: { detalles: true },
});
const recibida = await rutaRecibir.POST(
  new NextRequest(new URL(`/api/compras-proveedor/recibir/${pedido.id}`, S.ORIGEN), {
    method: "POST",
    headers: { cookie: cookiesDelUsuario(await S.leerUsuario(c, S.uDep.id), { localId: dep.id, esDeposito: true }), "content-type": "application/json" },
    body: JSON.stringify({ recibidos: { [pedido.detalles[0].id]: 7 }, pagoAlProveedor: { estado: "PENDIENTE", totalAPagar: "26250", totalConfirmado: true } }),
  }),
  { params: Promise.resolve({ id: String(pedido.id) }) }
);
requerir("la compra se recibe", recibida.status === 200, json(await recibida.clone().json().catch(() => ({}))).slice(0, 300));
// Y una escritura sin documento, como las que no tienen pareja.
await c.$transaction((tx) => tx.stockLocal.updateMany({ where: { localId: dep.id, productoId: salame.productoLocalId }, data: { cantidad: { decrement: 1 } } }));

// ── LA VERDAD, Y LA VENTANA ARMADA ─────────────────────────────────────────

const verdad = new Map(
  (await c.$queryRaw`
    SELECT "id", "origen", "origenRef", "localId", "productoBaseId",
           (COALESCE("cantidadPosterior", 0) - COALESCE("cantidadAnterior", 0))::text AS "delta"
    FROM "MovimientoStock"
    WHERE "id" > ${desde} AND COALESCE("cantidadPosterior", 0) <> COALESCE("cantidadAnterior", 0)
    ORDER BY "id"`).map((m) => [m.id, { origen: m.origen, ref: m.origenRef, localId: m.localId, productoBaseId: m.productoBaseId, delta: Number(m.delta) }])
);
const origenesDelCaso = new Set([...verdad.values()].map((v) => v.origen));
for (const o of ["VENTA", "CORRECCION_VENTA", "ANULACION_VENTA", "TRANSFERENCIA_ENVIO", "TRANSFERENCIA_RECEPCION", "AJUSTE_MANUAL", "COMPRA_PROVEEDOR", "SIN_ORIGEN"]) {
  requerir(`el caso tiene un movimiento ${o}`, origenesDelCaso.has(o), json([...origenesDelCaso]));
}
const [{ dias, desdeVentana, hastaVentana }] = await c.$queryRaw`
  SELECT count(DISTINCT "dia")::int AS "dias",
         (min("instante") - interval '1 minute')::text AS "desdeVentana",
         (max("instante") + interval '1 minute')::text AS "hastaVentana"
  FROM "MovimientoStock" WHERE "id" > ${desde}`;
requerir("todas las operaciones cayeron en un mismo día", dias === 1, json(dias));

await c.$executeRawUnsafe(`ALTER TABLE "MovimientoStock" DISABLE TRIGGER "MovimientoStock_inmutable"`);
await c.$executeRaw`UPDATE "MovimientoStock" SET "origen" = 'SIN_ORIGEN', "origenRef" = NULL WHERE "id" > ${desde}`;
await c.$executeRawUnsafe(`ALTER TABLE "MovimientoStock" ENABLE TRIGGER "MovimientoStock_inmutable"`);

// Lo que se espera: todos menos las dos aguas iguales (ambiguas) y la escritura
// suelta (sin pareja), con el origen y el documento que la app había declarado.
const ambiguos = [...verdad].filter(([, v]) => v.origen === "VENTA" && [String(agua1.id), String(agua2.id)].includes(v.ref)).map(([id]) => id);
const sinPareja = [...verdad].filter(([, v]) => v.origen === "SIN_ORIGEN").map(([id]) => id);
requerir("dos aguas iguales y una escritura suelta", ambiguos.length === 2 && sinPareja.length === 1, json([ambiguos, sinPareja]));
const esperados = [...verdad].filter(([id]) => !ambiguos.includes(id) && !sinPareja.includes(id)).map(([id, v]) => ({ movimientoId: id, origen: v.origen, origenRef: String(v.ref) }));

// ── LAS HERRAMIENTAS ───────────────────────────────────────────────────────

// psql, sin los parámetros de Prisma en la URL. Devuelve también lo que imprimió
// por stderr: ahí salen los NOTICE.
const url = process.env.DATABASE_URL.split("?")[0];
const psql = (texto) => {
  const r = spawnSync("psql", [url, "-X", "-q", "-v", "ON_ERROR_STOP=1"], { input: texto, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`psql: ${r.stderr}`);
  return { salida: r.stdout, avisos: r.stderr };
};
const copia = (consulta) => execFileSync("psql", [url, "-X", "-q", "-c", `COPY (${consulta}) TO STDOUT`], { encoding: "utf8" });
/** El libro entero, byte a byte, como lo escribe PostgreSQL. */
const libro = () => copia(`SELECT * FROM "MovimientoStock" ORDER BY "id"`);
/** La tabla aparte entera, y su comentario. */
const anotadas = () => copia(`SELECT * FROM "OrigenAnotadoDeStock" ORDER BY "movimientoId"`) + `#${copia(`SELECT obj_description('"OrigenAnotadoDeStock"'::regclass, 'pg_class')`)}`;
const triggerDelLibro = async () => (await c.$queryRaw`SELECT "tgenabled"::text AS "e" FROM "pg_trigger" WHERE "tgname" = 'MovimientoStock_inmutable'`)[0].e;

const conLaVentana = (sql) => {
  requerir("la migración trae la ventana de producción, una vez cada borde", sql.split(DESDE_DEL_ARCHIVO).length === 2 && sql.split(HASTA_DEL_ARCHIVO).length === 2);
  return sql.replace(DESDE_DEL_ARCHIVO, `TIMESTAMP '${desdeVentana}' AS desde`).replace(HASTA_DEL_ARCHIVO, `TIMESTAMP '${hastaVentana}' AS hasta`);
};
const anotar = () => psql(conLaVentana(MIGRACION));
const reponer = () => psql(REPOSICION);

const { contextoDeAnomalias, hoyParaAnomalias } = await import("../../lib/anomalias/contexto.js");
const { ubicacionesPorId } = await import("../../lib/anomalias/chequeos.js");
const { UMBRALES } = await import("../../lib/anomalias/umbrales.js");
const { DETECTORES_COMPRAS } = await import("../../lib/anomalias/detectoresCompras.js");
const { valorDelPeriodo, movimientosDeCategoria } = await import("../../lib/stock/libro/valorDelStockServer.js");
const { CATEGORIA, categoriaDelOrigen } = await import("../../lib/stock/libro/explicacionDelValor.js");
const hoy = await hoyParaAnomalias(c);
const ubicaciones = await ubicacionesPorId(c, [dep.id, local.id]);
const sinComprobante = DETECTORES_COMPRAS.find((d) => d.tipo === "stock_movimiento_sin_comprobante");

/** Lo que muestra el detector: id de movimiento → motivo, de los nuestros. */
async function loQueMuestraElDetector() {
  const ctx = contextoDeAnomalias(c, { ubicaciones, desde: hoy, hasta: hoy, hoy, umbrales: UMBRALES });
  const r = new Map();
  for (const a of await sinComprobante.detectar(ctx)) {
    for (const m of a.evidencia.movimientos) if (verdad.has(m.movimientoId)) r.set(m.movimientoId, a.evidencia.motivo);
  }
  return r;
}
/** Cómo clasifica el Valor del Stock los nuestros: id → categoría, de las dos ubicaciones. */
async function comoLosClasificaElValor() {
  const r = new Map();
  for (const u of ubicaciones) {
    for (const categoria of Object.values(CATEGORIA)) {
      const p = await movimientosDeCategoria(c, { localId: u.id, desde: hoy, hasta: hoy, categoria, esDeposito: u.esDeposito, page: 1, pageSize: 200, hoy });
      for (const m of p.movimientos.items) if (verdad.has(m.id)) r.set(m.id, { categoria: m.categoria, origen: m.origen, origenRef: m.origenRef });
    }
  }
  return r;
}
const sinClasificar = async (localId, esDeposito) =>
  (await valorDelPeriodo(c, { localId, desde: hoy, hasta: hoy, esDeposito, hoy })).totales.explicacion.categorias.find((x) => x.categoria === CATEGORIA.SIN_CLASIFICAR).movimientos;

// ── LA CORRIDA ─────────────────────────────────────────────────────────────

// El estado de ANTES de la migración de datos: la base del runner ya la aplicó
// al armarse (sin movimientos, así que no anotó nada), y le dejó el comentario
// en cero. Se le saca el comentario para estar donde estaría producción antes.
requerir("la tabla aparte empieza vacía", (await c.$queryRaw`SELECT count(*)::int AS n FROM "OrigenAnotadoDeStock"`)[0].n === 0);
await c.$executeRawUnsafe(`COMMENT ON TABLE "OrigenAnotadoDeStock" IS NULL`);

const libroAntes = libro();
const anotadasAntes = anotadas();
const detectorAntes = await loQueMuestraElDetector();
const valorAntes = await comoLosClasificaElValor();
const sinClasificarAntes = await sinClasificar(dep.id, true);

const primera = anotar();
const libroTrasAnotar = libro();
const filas = await c.$queryRaw`SELECT "movimientoId", "origen", "origenRef", "tanda" FROM "OrigenAnotadoDeStock" ORDER BY "movimientoId"`;
const anotadasTrasAnotar = anotadas();
const detectorDespues = await loQueMuestraElDetector();
const valorDespues = await comoLosClasificaElValor();
const sinClasificarDespues = await sinClasificar(dep.id, true);

const segunda = anotar();
const anotadasTrasSegunda = anotadas();
const libroTrasSegunda = libro();

const reposicion = reponer();
const anotadasTrasReponer = anotadas();
const libroTrasReponer = libro();
const detectorTrasReponer = await loQueMuestraElDetector();
const segundaReposicion = reponer();

console.log(`# verdad: ${json([...verdad].map(([id, v]) => `${id}:${v.origen}:${v.ref ?? ""}`))}`);
console.log(`# anotados: ${json(filas.map((f) => `${f.movimientoId}:${f.origen}:${f.origenRef}`))}`);
console.log(`# avisos de la primera corrida:\n${primera.avisos.trim().replace(/^/gm, "#   ")}`);

// ── LAS AFIRMACIONES ───────────────────────────────────────────────────────

test("anota exactamente los uno a uno, cada uno con su origen y documento verdaderos", () => {
  assert.deepEqual(filas.map(({ movimientoId, origen, origenRef }) => ({ movimientoId, origen, origenRef })), esperados);
  assert.ok(filas.every((f) => f.tanda === TANDA));
  const origenes = new Set(filas.map((f) => f.origen));
  for (const o of ["VENTA", "CORRECCION_VENTA", "ANULACION_VENTA", "TRANSFERENCIA_ENVIO", "TRANSFERENCIA_RECEPCION", "AJUSTE_MANUAL", "COMPRA_PROVEEDOR"]) {
    assert.ok(origenes.has(o), `${o} no se anotó: ${json([...origenes])}`);
  }
});

test("los ambiguos y los sin pareja NO se anotan", () => {
  const ids = new Set(filas.map((f) => f.movimientoId));
  for (const id of [...ambiguos, ...sinPareja]) assert.equal(ids.has(id), false, `movimiento ${id}`);
});

test("imprime, por ubicación, anotados, ambiguos y sin pareja, y lo deja en el comentario de la tabla", () => {
  assert.match(primera.avisos, new RegExp(`SIN-ORIGEN-30-09: ${esperados.length} anotados nuevos en esta corrida`));
  const nombreDep = `${marca}-deposito`;
  const delDep = esperados.filter((e) => verdad.get(e.movimientoId).localId === dep.id).length;
  const delMini = esperados.length - delDep;
  assert.match(primera.avisos, new RegExp(`SIN-ORIGEN-30-09 · ${nombreDep}: anotados ${delDep}, ambiguos 2, sin pareja 1`));
  assert.match(primera.avisos, new RegExp(`SIN-ORIGEN-30-09 · ${marca}-mini: anotados ${delMini}, ambiguos 0, sin pareja 0`));
  assert.match(primera.avisos, new RegExp(`SIN-ORIGEN-30-09 · TOTAL: anotados ${esperados.length}, ambiguos 2, sin pareja 1`));
  assert.match(anotadasTrasAnotar, new RegExp(`${nombreDep} ${delDep} / 2 / 1;`));
});

test("el libro queda IDÉNTICO byte a byte, y su trigger de inmutabilidad prendido", async () => {
  assert.ok(libroAntes.length > 0);
  assert.equal(libroTrasAnotar, libroAntes);
  assert.equal(libroTrasSegunda, libroAntes);
  assert.equal(libroTrasReponer, libroAntes);
  assert.equal(await triggerDelLibro(), "O");
  await assert.rejects(c.$executeRaw`UPDATE "MovimientoStock" SET "origen" = 'X' WHERE "id" = ${sinPareja[0]}`, /no se modifica/);
});

test("aplicarla otra vez no cambia nada", () => {
  assert.equal(anotadasTrasSegunda, anotadasTrasAnotar, "la tabla y su comentario, byte a byte");
  assert.match(segunda.avisos, /SIN-ORIGEN-30-09: 0 anotados nuevos en esta corrida/);
});

test("la reposición deja la tabla como estaba, y correrla otra vez no borra nada", () => {
  assert.notEqual(anotadasTrasAnotar, anotadasAntes, "la anotación cambió la tabla: si no, la reposición no prueba nada");
  assert.equal(anotadasTrasReponer, anotadasAntes);
  assert.match(reposicion.avisos, new RegExp(`${esperados.length} anotaciones borradas`));
  assert.match(segundaReposicion.avisos, /0 anotaciones borradas/);
});

test("el detector deja de mostrar los anotados y sigue mostrando los ambiguos y los sin pareja", () => {
  // Antes: todos, sin origen declarado.
  assert.deepEqual([...detectorAntes.keys()].sort((a, b) => a - b), [...verdad.keys()]);
  assert.ok([...detectorAntes.values()].every((m) => m === "sin origen declarado"));
  // Después: solo los que no se anotaron.
  assert.deepEqual([...detectorDespues.keys()].sort((a, b) => a - b), [...ambiguos, ...sinPareja].sort((a, b) => a - b));
  assert.ok([...detectorDespues.values()].every((m) => m === "sin origen declarado"));
  // Y la reposición los vuelve a mostrar todos.
  assert.deepEqual(detectorTrasReponer, detectorAntes);
});

test("el Valor del Stock clasifica los anotados por su documento; los otros siguen sin clasificar", () => {
  assert.equal(valorAntes.size, verdad.size, "antes los ve a todos");
  assert.ok([...valorAntes.values()].every((m) => m.categoria === CATEGORIA.SIN_CLASIFICAR && m.origen === "SIN_ORIGEN"));
  for (const e of esperados) {
    assert.deepEqual(valorDespues.get(e.movimientoId), { categoria: categoriaDelOrigen(e.origen), origen: e.origen, origenRef: e.origenRef }, `movimiento ${e.movimientoId}`);
  }
  for (const id of [...ambiguos, ...sinPareja]) assert.equal(valorDespues.get(id)?.categoria, CATEGORIA.SIN_CLASIFICAR, `movimiento ${id}`);
  // El resumen: los SIN_ORIGEN del depósito eran todos los suyos y quedan tres.
  const delDep = [...verdad.values()].filter((v) => v.localId === dep.id).length;
  assert.deepEqual([sinClasificarAntes, sinClasificarDespues], [delDep, 3]);
});
