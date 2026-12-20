// AUD-54: UNA ESCRITURA AUDITADA ADENTRO DE UNA TRANSACCIÓN PEDÍA UNA SEGUNDA
// CONEXIÓN DEL POOL (2026-12-18). CORREGIDO EL 2026-12-20.
//
//   DATABASE_URL=… npm run test:db -- aud5PoolEnTransaccion
//
// El interceptor de la Bitácora (`lib/auditoria/interceptor.js`,
// `auditarParaBitacora`) leía la fila ANTES de cada update / upsert / delete de
// un modelo auditado con el cliente BASE (`delegate.findFirst`), no con el `tx`
// de la transacción. Esa lectura salía por OTRA conexión del mismo pool
// mientras la transacción retenía la suya. Con el pool lleno de transacciones
// que hacen eso, cada una esperaba una conexión que solo podía soltar otra que
// también estaba esperando: la lectura vencía a los `pool_timeout` segundos,
// el `catch {}` se la tragaba —la Bitácora perdía el "antes"— y la transacción
// seguía corriendo el reloj de su propio `timeout`.
//
// Ahora el cliente de la aplicación deja el `tx` a la vista del interceptor
// (`conTransaccionALaVista`) y la lectura va por la conexión de la misma
// transacción (`lectorDe`). La fila de la Bitácora se sigue escribiendo fuera
// de la transacción, en el flush, y una falla de la Bitácora se sigue
// tragando: la operación del negocio queda igual.
//
// Se mide con el cliente de la aplicación (`lib/prisma.js`) sobre un pool
// chico —5 conexiones, `pool_timeout` de 3 s— para que se llene con pocas
// operaciones. En producción el pool es de 17 (lib/mcp/config.js, incidente
// del 2026-12-10). Tres medidas, las tres impresas:
//
//  1. Cuántas conexiones abre el pool para UNA transacción con UNA escritura
//     auditada, en un proceso que todavía no abrió ninguna. Se cuentan en
//     `pg_stat_activity` por `application_name`. Antes: 2. Ahora: 1.
//  2. Cuánto tarda cada una de 5 transacciones a la vez, con 3 escrituras
//     auditadas cada una, en el pool de 5. Antes: cada escritura esperaba el
//     `pool_timeout` entero (≈ 3 × 3 s). Ahora: no espera.
//  3. La carga real: rondas de ventas internas del depósito y recepciones
//     completas de sus remitos en el mini —por sus rutas—, a la vez, con 1, 5,
//     10 y 20 operaciones. Por ronda: cuántas fallaron y con qué, cuánto tardó
//     la peor, cuántas entradas de la Bitácora perdieron su "antes" y cuántas
//     filas de la Bitácora se tragó el flush.
//
// Y una cuarta, de la regla que no cambia: si la Bitácora falla, la venta y la
// recepción quedan grabadas igual.
//
// No depende de la CPU: lo que se mide es la espera del pool, en segundos.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
const { test, after } = await import("node:test");
const assert = (await import("node:assert/strict")).default;

const POOL = 5;
const ESPERA_POOL_S = 3;
const APLICACION = `aud54-${process.pid}`;
const url = new URL(process.env.DATABASE_URL);
url.searchParams.set("connection_limit", String(POOL));
url.searchParams.set("pool_timeout", String(ESPERA_POOL_S));
url.searchParams.set("application_name", APLICACION);
// El cliente de la aplicación lee DATABASE_URL al construirse.
process.env.DATABASE_URL = url.toString();
const { default: prisma } = await import("../../lib/prisma.js");
const { conAuditoriaPropia, getAuditoriaCtx } = await import("../../lib/auditoria/contexto.js");
const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { medirTransacciones } = await import("./lib/medirTransacciones.mjs");

// El runner muestra la salida de una prueba solo si falla. Las medidas son el
// entregable de AUD-54: con `INFORME_DE_CARGA=<archivo>` quedan además ahí.
const fs = await import("node:fs");
const informar = (linea) => {
  console.log(linea);
  if (process.env.INFORME_DE_CARGA) fs.appendFileSync(process.env.INFORME_DE_CARGA, `${linea}\n`);
};

const marca = `aud5pool-${Date.now()}`;
const grupo = await c.grupo.create({ data: { nombre: `${marca}-micro` } });
const bases = [];
for (let i = 0; i < POOL; i += 1) {
  bases.push(await c.productoBase.create({ data: { grupoId: grupo.id, nombre: `${marca} ${i}`, unidad_medida: "unidad", precio_costo: 100, precio_venta: 200, activo: true } }));
}

/** Las conexiones que el cliente de la aplicación tiene abiertas en este momento. */
const conexionesDeLaAplicacion = async () => {
  const [{ n }] = await c.$queryRaw`SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name = ${APLICACION}`;
  return n;
};

/** Una transacción interactiva con `escrituras` updates auditados, como la de una ruta. */
const unaTransaccion = (b, n, escrituras = 1) =>
  conAuditoriaPropia(() =>
    prisma.$transaction(async (tx) => {
      for (let k = 0; k < escrituras; k += 1) {
        await tx.productoBase.update({ where: { id: b.id }, data: { descripcion: `${marca} ${n} ${k}` } });
      }
    }, { timeout: 30_000, maxWait: 30_000 })
  );

// ── 1. Conexiones por escritura auditada ────────────────────────────────────
//
// Primero de todo: el pool todavía no abrió ninguna conexión, y abre de a una
// cuando hace falta. Lo que quede abierto después de UNA transacción con UNA
// escritura auditada es lo que esa transacción necesitó a la vez.
const conexionesAntes = await conexionesDeLaAplicacion();
await unaTransaccion(bases[0], "contar");
const conexionesPorEscritura = (await conexionesDeLaAplicacion()) - conexionesAntes;
informar(`# 1 · una transacción con una escritura auditada abrió ${conexionesPorEscritura} conexión(es) del pool (había ${conexionesAntes}).`);

// ── 2. El pool lleno de transacciones con escrituras auditadas ─────────────
const medir = medirTransacciones(prisma);
const sola = await medir.durante(() => unaTransaccion(bases[0], "sola", 3));
const juntas = await medir.durante(() => Promise.all(bases.map((b, i) => unaTransaccion(b, `juntas-${i}`, 3))));
medir.restaurar();
const msSola = sola.transacciones[0]?.ms ?? null;
const msJuntas = juntas.transacciones.map((t) => t.ms);
informar(`# 2 · pool de ${POOL}, pool_timeout ${ESPERA_POOL_S} s, 3 escrituras auditadas por transacción.`);
informar(`#     sola: ${Math.round(msSola)} ms; ${POOL} a la vez: ${msJuntas.map((m) => `${Math.round(m)} ms`).join(", ")}.`);

// ── 3. La carga real: ventas y recepciones a la vez ─────────────────────────
//
// Las operaciones de carga pueden fallar —es lo que se mide—: su requisito
// tira sin marcar la corrida en rojo, y la falla se cuenta. Lo que arma la
// base de la prueba sí la marca.
let enCarga = false;
const requerir = (t, cond, d = "") => {
  if (cond) return;
  if (!enCarga) process.exitCode = 1;
  throw new Error(`requisito: ${t} — ${d}`);
};
const { sembrarDepositoYMini } = await import("./lib/ventaInternaConRecepcion.mjs");
const S = await sembrarDepositoYMini(c, { marca, requerir });
const { coca, cif } = S.productos;
// Cada venta con otra cantidad de CIF: dos carritos iguales al mismo cliente en
// dos minutos los frena, con razón, el freno de venta duplicada.
let ventasHechas = 0;
const carrito = () => [S.linea(coca, "COCA COLA 1,5 L", 22500, 2, 22500), S.linea(cif, "CIF LIMA 300ml", 1832.67, 1 + (ventasHechas += 1), 1832.67)];
const refs = globalThis.__auditoriaRefs;

/** Una venta interna del depósito al mini: deja el remito para recibir. */
const venderInterna = async (txn) => {
  const r = await S.vender(txn, carrito(), S.cliente.id, "FIADO");
  requerir("la venta interna se registra", r.status === 200 && r.ok === true, JSON.stringify(r).slice(0, 300));
  const v = await c.venta.findFirst({ where: { localId: S.dep.id, clienteId: S.cliente.id }, orderBy: { id: "desc" }, select: { id: true } });
  return v.id;
};

// Lo que el flush se traga lo avisa por la consola (fuera de producción).
const tragadas = [];
const warnOriginal = console.warn;
console.warn = (...a) => {
  if (String(a[0]).startsWith("[auditoria]")) tragadas.push(a.map(String).join(" "));
  else warnOriginal(...a);
};
// Las rutas contestan "Error interno" y dejan la causa en la consola: ahí se
// cuenta si fue el pool agotado o la transacción vencida.
const errores = [];
const errorOriginal = console.error;
console.error = (...a) => {
  errores.push(a.map((x) => `${x?.code ?? ""} ${x?.message ?? x}`).join(" "));
  errorOriginal(...a);
};
const causas = (lista) => ({
  P2024: lista.filter((t) => /P2024|fetching a new connection/i.test(t)).length,
  P2028: lista.filter((t) => /P2028|Transaction already closed|expired/i.test(t)).length,
});

// Las tablas auditadas con update o delete: una entrada sin "antes" de una
// fila que ya existía antes de la ronda es un "antes" perdido.
const AUDITADAS = ["PedidoProveedor", "Transferencia", "PosTransferencia", "PosTransferenciaDetalle", "PosTransferenciaPorAceptar",
  "ProductoBase", "ProductoLocal", "Usuario", "Rol", "OperadorLocal", "ComprobanteLinea", "ComprobanteProveedor", "VentaEnEspera"];
const lc = (s) => s.charAt(0).toLowerCase() + s.slice(1);
const maximosDeId = async () => {
  const out = {};
  for (const m of AUDITADAS) out[m] = (await c[lc(m)].aggregate({ _max: { id: true } }))._max.id ?? 0;
  return out;
};

/**
 * Corre `fn` con un contexto de auditoría propio, como un pedido, y al final
 * vuelca su Bitácora como lo haría el `after()` de la ruta: fuera de toda
 * transacción.
 */
const comoUnPedido = (fn) =>
  conAuditoriaPropia(async () => {
    const t0 = performance.now();
    let error = null;
    try {
      await fn();
    } catch (e) {
      error = e;
    }
    const ms = performance.now() - t0;
    const store = getAuditoriaCtx();
    const entradas = [...(store?.__auditBuffer?.values() ?? [])];
    if (store) await flushAuditoria(refs.base, store);
    return { ms, error, entradas };
  });

const motivoDe = (e) => {
  const t = String(e?.message ?? e);
  if (/P2024|fetching a new connection|connection pool/i.test(t)) return "pool agotado (P2024)";
  if (/P2028|Transaction already closed|expired|timeout/i.test(t)) return "transacción vencida (P2028)";
  const rechazo = t.match(/requisito: ([^—]+?) — \{"status":(\d+)/);
  if (rechazo) return `${rechazo[1]}: ${rechazo[2]}`;
  return t.slice(0, 160);
};

// Los remitos para recibir se arman antes, uno por uno.
const CARGAS = [1, POOL, 2 * POOL, 4 * POOL, 8 * POOL];
const remitos = [];
for (let i = 0; i < CARGAS.reduce((a, n) => a + Math.ceil(n / 2), 0); i += 1) {
  remitos.push(await S.transferenciaDe(await venderInterna(`remito-${i}`)));
}

const rondas = [];
for (const N of CARGAS) {
  const maximos = await maximosDeId();
  const filasAntes = await c.auditoriaBitacora.count();
  const tragadasAntes = tragadas.length;
  const erroresAntes = errores.length;
  enCarga = true;
  const ops = [];
  for (let i = 0; i < N; i += 1) {
    if (i % 2 === 0) {
      const transf = remitos.shift();
      ops.push(comoUnPedido(() => S.recibirContando(transf, () => 0)));
    } else {
      ops.push(comoUnPedido(() => venderInterna(`carga-${N}-${i}`)));
    }
  }
  const t0 = performance.now();
  const res = await Promise.all(ops);
  const msRonda = performance.now() - t0;
  enCarga = false;
  const fallas = res.filter((r) => r.error).map((r) => motivoDe(r.error));
  const antesPerdidos = res.flatMap((r) => r.entradas)
    .filter((e) => e.antes == null && e.tipo !== "eliminado" && typeof e.id === "number" && maximos[e.modelo] != null && e.id <= maximos[e.modelo]).length;
  const ronda = {
    N,
    fallas,
    peorMs: Math.max(...res.map((r) => r.ms)),
    msRonda,
    entradas: res.reduce((a, r) => a + r.entradas.length, 0),
    antesPerdidos,
    filasBitacora: (await c.auditoriaBitacora.count()) - filasAntes,
    flushTragados: tragadas.length - tragadasAntes,
    causas: causas(errores.slice(erroresAntes)),
  };
  rondas.push(ronda);
  const porMotivo = {};
  for (const f of fallas) porMotivo[f] = (porMotivo[f] ?? 0) + 1;
  informar(
    `# 3 · ${N} a la vez (pool ${POOL}): ${N - fallas.length} bien, ${fallas.length} mal${fallas.length ? ` ${JSON.stringify(porMotivo)}` : ""}; ` +
      `en la consola ${ronda.causas.P2024} P2024 (pool agotado) y ${ronda.causas.P2028} P2028 (transacción vencida); ` +
      `la peor ${Math.round(ronda.peorMs)} ms; ${ronda.entradas} entradas, ${antesPerdidos} sin su "antes"; ` +
      `${ronda.filasBitacora} filas de Bitácora, ${ronda.flushTragados} tragadas por el flush.`
  );
}

test("contraprueba: sola, la transacción no espera al pool", () => {
  try {
    assert.ok(msSola !== null && msSola < 1_000, `sola tardó ${Math.round(msSola)} ms`);
  } catch (e) {
    process.exitCode = 1;
    throw e;
  }
});

test("AUD-54: una transacción con una escritura auditada toma UNA conexión del pool", () => {
  assert.equal(conexionesPorEscritura, 1, `abrió ${conexionesPorEscritura}`);
});

test(`AUD-54: ${POOL} transacciones con escrituras auditadas, en un pool de ${POOL}, no esperan al pool`, () => {
  assert.ok(msJuntas.every((m) => m < ESPERA_POOL_S * 1_000), `tardaron ${msJuntas.map((m) => Math.round(m)).join(", ")} ms`);
});

// Hasta cuatro veces el pool: antes del arreglo fallaba desde el doble. La
// ronda de ocho veces se mide y se imprime, sin afirmar: ahí ya puede
// agotarse el pool por la carga misma, no por la Bitácora.
test("AUD-54: ventas y recepciones a la vez hasta cuatro veces el pool, sin fallas ni Bitácora perdida", () => {
  for (const r of rondas.filter((x) => x.N <= 4 * POOL)) {
    assert.deepEqual(r.fallas, [], `${r.N} a la vez: ${r.fallas.join(" | ")}`);
    assert.deepEqual(r.causas, { P2024: 0, P2028: 0 }, `${r.N} a la vez`);
    assert.equal(r.antesPerdidos, 0, `${r.N} a la vez: ${r.antesPerdidos} entradas sin su "antes"`);
    assert.equal(r.flushTragados, 0, `${r.N} a la vez: el flush se tragó ${r.flushTragados}`);
    assert.ok(r.filasBitacora >= Math.ceil(r.N / 2), `${r.N} a la vez: ${r.filasBitacora} filas de Bitácora`);
  }
});

test("AUD-54: si la Bitácora falla, la venta y la recepción quedan grabadas igual", async () => {
  const transf = remitos.shift() ?? (await S.transferenciaDe(await venderInterna("remito-extra")));
  const filasAntes = await c.auditoriaBitacora.count();
  const tragadasAntes = tragadas.length;
  // La Bitácora no puede escribir: un trigger rechaza todo INSERT. Solo en la
  // copia descartable del runner (`sembrarDepositoYMini` lo exige).
  await c.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION aud54_bitacora_rota() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'aud54: bitacora rota'; END $$ LANGUAGE plpgsql`);
  await c.$executeRawUnsafe(`CREATE TRIGGER aud54_bitacora_rota BEFORE INSERT ON "AuditoriaBitacora" FOR EACH ROW EXECUTE FUNCTION aud54_bitacora_rota()`);
  let venta, recepcion, ventaId;
  try {
    venta = await comoUnPedido(async () => { ventaId = await venderInterna("con-bitacora-rota"); });
    recepcion = await comoUnPedido(() => S.recibirContando(transf, () => 0));
  } finally {
    await c.$executeRawUnsafe(`DROP TRIGGER IF EXISTS aud54_bitacora_rota ON "AuditoriaBitacora"`);
    await c.$executeRawUnsafe(`DROP FUNCTION IF EXISTS aud54_bitacora_rota()`);
  }
  assert.equal(venta.error, null, `la venta falló: ${venta.error?.message}`);
  assert.equal(recepcion.error, null, `la recepción falló: ${recepcion.error?.message}`);
  assert.ok(ventaId && (await c.venta.findUnique({ where: { id: ventaId } })), "la venta no quedó grabada");
  const t = await c.transferencia.findUnique({ where: { id: transf.id }, select: { estado: true } });
  assert.notEqual(t.estado, transf.estado, `la recepción no quedó grabada: sigue ${t.estado}`);
  // Y la Bitácora sí falló: el flush se la tragó y no quedó ninguna fila.
  assert.equal(await c.auditoriaBitacora.count(), filasAntes, "con el trigger puesto no debería quedar ninguna fila");
  assert.ok(tragadas.length > tragadasAntes, "el flush no avisó que se tragó la falla");
});

after(async () => {
  console.warn = warnOriginal;
  console.error = errorOriginal;
  await prisma.$disconnect();
  await c.$disconnect();
});
