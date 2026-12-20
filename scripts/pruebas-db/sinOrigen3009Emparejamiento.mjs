// SIN-ORIGEN-30-09 · LA CONSULTA DE EMPAREJAMIENTO, CONTRA POSTGRES.
//
//   DATABASE_URL=… npm run test:db -- sinOrigen3009Emparejamiento
//
// El 2026-09-30 hasta que se desplegó `cec81f13`, ningún escritor de StockLocal
// declaraba su origen y el libro los anotó SIN_ORIGEN (en producción, 646
// movimientos que cambiaron cantidad, en cuatro ubicaciones). La consulta de
// `scripts/deploy/sin-origen-30-09/emparejamiento.sql` busca el documento de
// cada uno, y `reparacion.sql` (sin aplicar) les pondría origen y referencia.
//
// Cómo se arma el mismo caso: las operaciones las hacen las RUTAS de la app
// —ventas comunes, dos ventas iguales seguidas, la venta interna con su
// remito y su recepción con un faltante dañado, una anulación y un ajuste
// manual—, y una escritura suelta sin documento. La app de hoy declara el
// origen; esa declaración es la VERDAD, se guarda, y después se borra de los
// movimientos (SIN_ORIGEN, sin referencia), que es exactamente como quedaron
// los del 30/09. Recién ahí corre la consulta, y cada pareja que propone se
// compara contra la verdad.
//
// Se apaga el trigger de inmutabilidad para borrar el origen: solo en la copia
// descartable del runner, igual que `lib/ventaInternaConRecepcion.mjs`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import jwt from "jsonwebtoken";
import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
const { sembrarDepositoYMini } = await import("./lib/ventaInternaConRecepcion.mjs");

const RAIZ = path.resolve(import.meta.dirname, "../..");
const DIR = path.join(RAIZ, "scripts/deploy/sin-origen-30-09");
const leerSql = (f) => readFileSync(path.join(DIR, f), "utf8");
const NUCLEO = /-- <núcleo>\n([\s\S]*?)-- <\/núcleo>\n/;
const DIA_DEL_ARCHIVO = "DATE '2026-09-30'";

const requerir = (t, cond, d = "") => { if (!cond) { process.exitCode = 1; throw new Error(`requisito: ${t} — ${d}`); } };
const json = (x) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? String(v) : v));
const marca = `ci-sinorigen-${Date.now()}`;
const S = await sembrarDepositoYMini(c, { marca, requerir });
// La sesión del depósito para las rutas que la piden firmada (ajuste y corrección).
const sesion = jwt.sign({ id: S.uDep.id, nombre: S.uDep.nombre, email: S.uDep.email, localId: S.dep.id, grupoId: S.grupo.id, permisos: ["*"] }, process.env.AUTH_SECRET, { expiresIn: "1h" });
const { dep, cliente, linea, vender } = S;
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
await ventaDe(await vender("agua-1", [linea(agua, "AGUA", 7200, 1, 6000, "NORMAL", null)]), "agua-1");
await ventaDe(await vender("agua-2", [linea(agua, "AGUA", 7200, 1, 6000, "NORMAL", null)]), "agua-2");
// La venta interna al mini: venta, remito y la recepción con un aceite dañado.
const ventaInterna = await ventaDe(await vender("interna", [linea(aceite, "ACEITE", 56500, 3, 56500), linea(queso, "QUESO", 6500, 2, 6500)], cliente.id, "FIADO"), "interna");
await S.recibirConFaltante(await S.transferenciaDe(ventaInterna.id), aceite);
// Un remito común del depósito al mini, sin venta: descuenta y deja en tránsito.
const { crearTransferencia } = await import("../../lib/transferencias/crearTransferencia.js");
const plSalame = await c.productoLocal.findUnique({ where: { id: salame.productoLocalId }, include: { base: true } });
await c.$transaction((tx) => crearTransferencia({
  tx, origenId: dep.id, destinoId: S.local.id, creadoPorId: S.uDep.id,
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
// Y una escritura sin documento, como las que no tienen pareja.
await c.$transaction((tx) => tx.stockLocal.updateMany({ where: { localId: dep.id, productoId: salame.productoLocalId }, data: { cantidad: { decrement: 1 } } }));

// ── LA VERDAD, Y EL 30/09 ARMADO ───────────────────────────────────────────

const verdad = new Map(
  (await c.$queryRaw`
    SELECT "id", "origen", "origenRef" FROM "MovimientoStock"
    WHERE "id" > ${desde} AND COALESCE("cantidadPosterior", 0) <> COALESCE("cantidadAnterior", 0)
    ORDER BY "id"`).map((m) => [m.id, { origen: m.origen, ref: m.origenRef }])
);
const dias = await c.$queryRaw`SELECT DISTINCT "dia"::text AS "dia" FROM "MovimientoStock" WHERE "id" > ${desde}`;
requerir("todas las operaciones cayeron en un mismo día", dias.length === 1, json(dias));
const dia = dias[0].dia;
const foto = async () => c.$queryRaw`
  SELECT "id", "stockLocalId", "localId", "productoLocalId", "productoBaseId", "tipo"::text AS "tipo",
         "cantidadAnterior"::text AS "ca", "cantidadPosterior"::text AS "cp", "enTransitoAnterior"::text AS "ta",
         "enTransitoPosterior"::text AS "tp", "instante"::text AS "instante", "dia"::text AS "dia"
  FROM "MovimientoStock" WHERE "id" > ${desde} ORDER BY "id"`;
const fotoAntes = await foto();

await c.$executeRawUnsafe(`ALTER TABLE "MovimientoStock" DISABLE TRIGGER "MovimientoStock_inmutable"`);
await c.$executeRaw`UPDATE "MovimientoStock" SET "origen" = 'SIN_ORIGEN', "origenRef" = NULL WHERE "id" > ${desde}`;
await c.$executeRawUnsafe(`ALTER TABLE "MovimientoStock" ENABLE TRIGGER "MovimientoStock_inmutable"`);

const conElDia = (sql) => {
  requerir("el archivo trae el día del incidente", sql.includes(DIA_DEL_ARCHIVO));
  return sql.replaceAll(DIA_DEL_ARCHIVO, `DATE '${dia}'`);
};
const nucleo = conElDia(leerSql("emparejamiento.sql").match(NUCLEO)[1]);
const clasificado = async () =>
  new Map((await c.$queryRawUnsafe(`${nucleo} SELECT * FROM clasificado ORDER BY "movimientoId"`)).map((x) => [x.movimientoId, x]));
const resultado = await clasificado();

// psql, sin los parámetros de Prisma en la URL.
const url = process.env.DATABASE_URL.split("?")[0];
const psql = (texto) =>
  execFileSync("psql", [url, "-X", "-q", "-v", "ON_ERROR_STOP=1"], { input: texto, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });

const deVerdad = (id) => verdad.get(id);
const movimientosDe = (origen, ref) => [...verdad].filter(([, v]) => v.origen === origen && String(v.ref) === String(ref)).map(([id]) => id);

console.log(`# verdad: ${json([...verdad].map(([id, v]) => `${id}:${v.origen}:${v.ref ?? ""}`))}`);
console.log(`# consulta: ${json([...resultado.values()].map((x) => `${x.movimientoId}:${x.clasificacion}:${x.origenPropuesto ?? ""}:${x.refPropuesta ?? ""}:${x.candidatos}`))}`);

// ── LAS AFIRMACIONES ───────────────────────────────────────────────────────

test("la consulta ve exactamente los movimientos sin origen que cambiaron cantidad", () => {
  assert.deepEqual([...resultado.keys()].sort((a, b) => a - b), [...verdad.keys()]);
});

test("cada pareja uno a uno es la verdadera: mismo origen y mismo documento", () => {
  const unoAUno = [...resultado.values()].filter((x) => x.clasificacion === "UNO_A_UNO");
  assert.ok(unoAUno.length > 0);
  for (const x of unoAUno) {
    const v = deVerdad(x.movimientoId);
    assert.equal(x.origenPropuesto, v.origen, `movimiento ${x.movimientoId}`);
    assert.equal(x.refPropuesta, String(v.ref), `movimiento ${x.movimientoId}`);
  }
});

test("cada tipo de documento del caso se empareja uno a uno", () => {
  const origenes = new Set([...resultado.values()].filter((x) => x.clasificacion === "UNO_A_UNO").map((x) => x.origenPropuesto));
  for (const o of ["VENTA", "CORRECCION_VENTA", "ANULACION_VENTA", "TRANSFERENCIA_ENVIO", "TRANSFERENCIA_RECEPCION", "AJUSTE_MANUAL"]) {
    assert.ok(origenes.has(o), `${o} no se emparejó: ${json([...origenes])}`);
  }
});

test("las dos ventas iguales seguidas quedan AMBIGUAS, no atribuidas", () => {
  const agua1 = [...resultado.values()].filter((x) => x.productoBaseId === agua.baseId && Number(x.delta) === -6);
  assert.equal(agua1.length, 2);
  for (const x of agua1) assert.equal(x.clasificacion, "AMBIGUO");
});

test("la escritura sin documento queda SIN_PAREJA", () => {
  const suelta = [...resultado.values()].filter((x) => x.productoBaseId === salame.baseId && x.localId === dep.id && Number(x.delta) === -1);
  assert.equal(suelta.length, 1);
  assert.equal(suelta[0].clasificacion, "SIN_PAREJA");
  assert.equal(deVerdad(suelta[0].movimientoId).origen, "SIN_ORIGEN");
});

test("lo único que la consulta no atribuye es lo ambiguo y lo que no tiene documento", () => {
  const conteo = { UNO_A_UNO: 0, AMBIGUO: 0, SIN_PAREJA: 0 };
  for (const x of resultado.values()) conteo[x.clasificacion]++;
  console.log(`# ${json(conteo)} de ${resultado.size}`);
  assert.deepEqual(conteo, { UNO_A_UNO: resultado.size - 3, AMBIGUO: 2, SIN_PAREJA: 1 });
  // Y ningún documento le quedó a dos movimientos uno a uno.
  const docs = [...resultado.values()].filter((x) => x.clasificacion === "UNO_A_UNO").map((x) => `${x.origenPropuesto}|${x.refPropuesta}|${x.localId}|${x.productoBaseId}`);
  assert.equal(new Set(docs).size, docs.length);
  assert.ok(movimientosDe("VENTA", ventaInterna.id).length > 0, "la venta interna movió stock con su origen");
});

test("el archivo entero corre en una transacción de solo lectura y cuenta lo mismo", () => {
  const salida = psql(`\\pset format unaligned\n\\pset tuples_only on\nBEGIN TRANSACTION READ ONLY;\n${conElDia(leerSql("emparejamiento.sql"))}\nROLLBACK;\n`);
  const total = salida.split("\n").find((l) => /^\|\|\|/.test(l));
  assert.ok(total, salida);
  assert.equal(Number(total.split("|")[3]), resultado.size);
});

test("la reparación pone origen y referencia a los uno a uno, sin tocar nada más, y la reposición la deshace", async () => {
  assert.equal(leerSql("reparacion.sql").match(NUCLEO)[1], leerSql("emparejamiento.sql").match(NUCLEO)[1], "la reparación tiene que usar el mismo núcleo que la consulta");
  psql(conElDia(leerSql("reparacion.sql")));
  const despues = await c.$queryRaw`SELECT "id", "origen", "origenRef" FROM "MovimientoStock" WHERE "id" > ${desde} ORDER BY "id"`;
  for (const m of despues) {
    const x = resultado.get(m.id);
    if (x?.clasificacion === "UNO_A_UNO") {
      assert.deepEqual([m.origen, m.origenRef], [x.origenPropuesto, x.refPropuesta], `movimiento ${m.id}`);
    } else {
      assert.deepEqual([m.origen, m.origenRef], ["SIN_ORIGEN", null], `movimiento ${m.id} no se toca`);
    }
  }
  assert.deepEqual(await foto(), fotoAntes, "ninguna cantidad, instante ni otro campo cambió");
  const [trigger] = await c.$queryRaw`SELECT "tgenabled"::text AS "estado" FROM "pg_trigger" WHERE "tgname" = 'MovimientoStock_inmutable'`;
  assert.equal(trigger.estado, "O", "el trigger de inmutabilidad quedó prendido");
  await assert.rejects(c.$executeRaw`UPDATE "MovimientoStock" SET "origen" = 'X' WHERE "id" = ${desde + 1}`, /no se modifica/);

  psql(leerSql("reposicion.sql"));
  const repuesto = await c.$queryRaw`SELECT count(*)::int AS "n" FROM "MovimientoStock" WHERE "id" > ${desde} AND ("origen" <> 'SIN_ORIGEN' OR "origenRef" IS NOT NULL)`;
  assert.equal(repuesto[0].n, 0, "todos vuelven a SIN_ORIGEN");
  const [tabla] = await c.$queryRaw`SELECT to_regclass('"reparaciones"."origen_stock_2026_09_30"')::text AS "t"`;
  assert.equal(tabla.t, null);
  assert.deepEqual(await foto(), fotoAntes);
});
