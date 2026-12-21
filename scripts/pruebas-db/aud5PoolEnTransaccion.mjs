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
// chico —5 conexiones, `pool_timeout` de 3 s—. En producción el pool es de 17
// (lib/mcp/config.js, incidente del 2026-12-10).
//
// ── NADA DE LO QUE SE AFIRMA DEPENDE DEL RELOJ (2026-12-21) ─────────────────
//
// Hasta el 2026-12-21 se afirmaba con milisegundos —"sola, menos de 1 s"; "5 a
// la vez, cada una menos de 3 s"— y con rondas de hasta 20 operaciones a la
// vez sin ninguna P2024 en un pool de 5. Las tres cosas dependen de la
// velocidad de la máquina, y en CI dio rojo una vez y verde al relanzar, sin
// cambios. Lo que AUD-54 protege no es una velocidad: es que una operación con
// escrituras auditadas NO NECESITE una segunda conexión. Eso se afirma ahora
// dejándole a la operación UNA sola conexión libre, sin ninguna espera de
// reloj en el medio:
//
//  1. Cuántas conexiones abre el pool para UNA transacción con UNA escritura
//     auditada, en un proceso que todavía no abrió ninguna (contadas en
//     `pg_stat_activity` por `application_name`). Antes: 2. Ahora: 1.
//  2. Cinco transacciones, cada una con su conexión, esperan en una barrera a
//     que las cinco estén adentro —el pool de 5 queda tomado entero, seguro, y
//     no "seguramente"— y recién ahí hacen 3 escrituras auditadas cada una.
//     Cada escritura tiene que dejar su "antes". Con el error, la lectura del
//     interceptor no tiene conexión: vence y el "antes" se pierde, siempre.
//  3. Las rutas de verdad —ventas internas del depósito y recepciones
//     completas de sus remitos en el mini— de a una, con las otras cuatro
//     conexiones del pool retenidas por transacciones abiertas. Si una ruta
//     pidiera una segunda conexión mientras tiene la suya (lo que hacía que a
//     cuatro veces el pool fallaran), se queda sin: P2024, transacción vencida
//     o "antes" perdido. Sin fallas, sin "antes" perdidos, sin filas tragadas.
//
// Y una cuarta, de la regla que no cambia: si la Bitácora falla, la venta y la
// recepción quedan grabadas igual.
//
// Las rondas de carga con 1, 5, 10, 20 y 40 operaciones a la vez se siguen
// midiendo e imprimiendo —son el entregable de AUD-54, con
// `INFORME_DE_CARGA=<archivo>`—, pero ya no se afirman: con veinte a la vez en
// cinco conexiones, la espera de cada una es la cola misma, y la cola depende
// de la máquina. La garantía que daban (ninguna operación necesita dos
// conexiones) la da el punto 3 sin depender de nada.
//
// Contraprueba (2026-12-21): con `lectorDe` leyendo siempre con el base —el
// código de antes del arreglo—, los puntos 1, 2 y 3 dan rojo.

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

/** El tope de cada transacción de la prueba: un tope de seguridad, no lo que se mide. */
const TX = { timeout: 30_000, maxWait: 30_000 };

/** Updates auditados de `b` adentro de `tx`. */
const escribir = async (tx, b, n, escrituras) => {
  for (let k = 0; k < escrituras; k += 1) {
    await tx.productoBase.update({ where: { id: b.id }, data: { descripcion: `${marca} ${n} ${k}` } });
  }
};

// ── 1. Conexiones por escritura auditada ────────────────────────────────────
//
// Primero de todo: el pool todavía no abrió ninguna conexión, y abre de a una
// cuando hace falta. Lo que quede abierto después de UNA transacción con UNA
// escritura auditada es lo que esa transacción necesitó a la vez.
const conexionesAntes = await conexionesDeLaAplicacion();
await conAuditoriaPropia(() => prisma.$transaction((tx) => escribir(tx, bases[0], "contar", 1), TX));
const conexionesPorEscritura = (await conexionesDeLaAplicacion()) - conexionesAntes;
informar(`# 1 · una transacción con una escritura auditada abrió ${conexionesPorEscritura} conexión(es) del pool (había ${conexionesAntes}).`);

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

const refs = globalThis.__auditoriaRefs;

/**
 * Corre `fn` con un contexto de auditoría propio, como un pedido, y al final
 * vuelca su Bitácora como lo haría el `after()` de la ruta: fuera de toda
 * transacción. Devuelve las entradas que juntó, con su "antes".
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

/** Una barrera: cada una espera hasta que llegaron `n`. Sin reloj. */
const barrera = (n) => {
  let llegaron = 0;
  let abrir;
  const abierta = new Promise((r) => (abrir = r));
  return () => {
    llegaron += 1;
    if (llegaron === n) abrir();
    return abierta;
  };
};

// ── 2. El pool tomado entero, y recién ahí las escrituras auditadas ────────
//
// La sola es la contraprueba de la cuenta: sin nadie más, el "antes" está.
const sola = await comoUnPedido(() => prisma.$transaction((tx) => escribir(tx, bases[0], "sola", 3), TX));
const llegar = barrera(POOL);
const juntas = await Promise.all(
  bases.map((b, i) =>
    comoUnPedido(() =>
      prisma.$transaction(async (tx) => {
        // La conexión de esta transacción ya está tomada; recién cuando las
        // cinco lo están se escribe: no queda ninguna libre en el pool.
        await tx.$queryRaw`SELECT 1`;
        await llegar();
        await escribir(tx, b, `juntas-${i}`, 3);
      }, TX)
    )
  )
);
const sinAntes = (r) => r.entradas.filter((e) => e.antes == null).length;
informar(`# 2 · pool de ${POOL} tomado entero, 3 escrituras auditadas por transacción: sola ${sola.entradas.length} entrada(s), ${sinAntes(sola)} sin "antes"; ` +
  `las ${POOL} juntas ${juntas.filter((r) => r.error).length} con error, ${juntas.reduce((a, r) => a + r.entradas.length, 0)} entradas, ${juntas.reduce((a, r) => a + sinAntes(r), 0)} sin "antes".`);

// ── 3. Las rutas de verdad, con una sola conexión libre ────────────────────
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

/** Una venta interna del depósito al mini: deja el remito para recibir. */
const venderInterna = async (txn) => {
  const r = await S.vender(txn, carrito(), S.cliente.id, "FIADO");
  requerir("la venta interna se registra", r.status === 200 && r.ok === true, JSON.stringify(r).slice(0, 300));
  const v = await c.venta.findFirst({ where: { localId: S.dep.id, clienteId: S.cliente.id }, orderBy: { id: "desc" }, select: { id: true } });
  return v.id;
};

// Las tablas auditadas con update o delete: una entrada sin "antes" de una
// fila que ya existía antes de la operación es un "antes" perdido.
const AUDITADAS = ["PedidoProveedor", "Transferencia", "PosTransferencia", "PosTransferenciaDetalle", "PosTransferenciaPorAceptar",
  "ProductoBase", "ProductoLocal", "Usuario", "Rol", "OperadorLocal", "ComprobanteLinea", "ComprobanteProveedor", "VentaEnEspera"];
const lc = (s) => s.charAt(0).toLowerCase() + s.slice(1);
const maximosDeId = async () => {
  const out = {};
  for (const m of AUDITADAS) out[m] = (await c[lc(m)].aggregate({ _max: { id: true } }))._max.id ?? 0;
  return out;
};
const antesPerdidosDe = (res, maximos) =>
  res.flatMap((r) => r.entradas)
    .filter((e) => e.antes == null && e.tipo !== "eliminado" && typeof e.id === "number" && maximos[e.modelo] != null && e.id <= maximos[e.modelo]).length;

const motivoDe = (e) => {
  const t = String(e?.message ?? e);
  if (/P2024|fetching a new connection|connection pool/i.test(t)) return "pool agotado (P2024)";
  if (/P2028|Transaction already closed|expired|timeout/i.test(t)) return "transacción vencida (P2028)";
  const rechazo = t.match(/requisito: ([^—]+?) — \{"status":(\d+)/);
  if (rechazo) return `${rechazo[1]}: ${rechazo[2]}`;
  return t.slice(0, 160);
};

/**
 * Retiene `n` conexiones del pool de la aplicación con transacciones abiertas
 * que no tocan nada, hasta `soltar()`. Vuelve cuando las `n` están tomadas.
 */
async function retenerConexiones(n) {
  let soltar;
  const suelta = new Promise((r) => (soltar = r));
  const adentro = [];
  const fines = [];
  for (let i = 0; i < n; i += 1) {
    let entro;
    adentro.push(new Promise((r) => (entro = r)));
    fines.push(prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1`;
      entro();
      await suelta;
    }, { timeout: 600_000, maxWait: 30_000 }));
  }
  await Promise.all(adentro);
  return async () => {
    soltar();
    await Promise.all(fines);
  };
}

// Los remitos para recibir se arman antes, uno por uno: los del punto 3 y los
// de las rondas de carga.
const DE_A_UNA = 4;
const CARGAS = [1, POOL, 2 * POOL, 4 * POOL, 8 * POOL];
const remitos = [];
for (let i = 0; i < DE_A_UNA + CARGAS.reduce((a, n) => a + Math.ceil(n / 2), 0); i += 1) {
  remitos.push(await S.transferenciaDe(await venderInterna(`remito-${i}`)));
}

const deAUna = { res: [], antesPerdidos: 0, filasBitacora: 0, flushTragados: 0, causas: null };
{
  const maximos = await maximosDeId();
  const filasAntes = await c.auditoriaBitacora.count();
  const tragadasAntes = tragadas.length;
  const erroresAntes = errores.length;
  const soltar = await retenerConexiones(POOL - 1);
  enCarga = true;
  try {
    for (let i = 0; i < 2 * DE_A_UNA; i += 1) {
      if (i % 2 === 0) {
        const transf = remitos.shift();
        deAUna.res.push(await comoUnPedido(() => S.recibirContando(transf, () => 0)));
      } else {
        deAUna.res.push(await comoUnPedido(() => venderInterna(`de-a-una-${i}`)));
      }
    }
  } finally {
    enCarga = false;
    await soltar();
  }
  deAUna.antesPerdidos = antesPerdidosDe(deAUna.res, maximos);
  deAUna.filasBitacora = (await c.auditoriaBitacora.count()) - filasAntes;
  deAUna.flushTragados = tragadas.length - tragadasAntes;
  deAUna.causas = causas(errores.slice(erroresAntes));
  deAUna.fallas = deAUna.res.filter((r) => r.error).map((r) => motivoDe(r.error));
  informar(`# 3 · ${2 * DE_A_UNA} operaciones de a una con ${POOL - 1} de las ${POOL} conexiones retenidas: ${deAUna.fallas.length} fallas${deAUna.fallas.length ? ` (${deAUna.fallas.join(" | ")})` : ""}; ` +
    `en la consola ${deAUna.causas.P2024} P2024 y ${deAUna.causas.P2028} P2028; ${deAUna.res.reduce((a, r) => a + r.entradas.length, 0)} entradas, ${deAUna.antesPerdidos} sin su "antes"; ` +
    `${deAUna.filasBitacora} filas de Bitácora, ${deAUna.flushTragados} tragadas por el flush.`);
}

// ── Las rondas de carga: se miden y se imprimen, no se afirman ──────────────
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
  const res = await Promise.all(ops);
  enCarga = false;
  const fallas = res.filter((r) => r.error).map((r) => motivoDe(r.error));
  const porMotivo = {};
  for (const f of fallas) porMotivo[f] = (porMotivo[f] ?? 0) + 1;
  const cs = causas(errores.slice(erroresAntes));
  informar(
    `# carga · ${N} a la vez (pool ${POOL}): ${N - fallas.length} bien, ${fallas.length} mal${fallas.length ? ` ${JSON.stringify(porMotivo)}` : ""}; ` +
      `en la consola ${cs.P2024} P2024 y ${cs.P2028} P2028; la peor ${Math.round(Math.max(...res.map((r) => r.ms)))} ms; ` +
      `${res.reduce((a, r) => a + r.entradas.length, 0)} entradas, ${antesPerdidosDe(res, maximos)} sin su "antes"; ` +
      `${(await c.auditoriaBitacora.count()) - filasAntes} filas de Bitácora, ${tragadas.length - tragadasAntes} tragadas por el flush.`
  );
}

test("contraprueba de la cuenta: sola, la escritura auditada deja su \"antes\"", () => {
  try {
    assert.equal(sola.error, null, `falló: ${sola.error?.message}`);
    assert.ok(sola.entradas.length >= 1, "la transacción no dejó ninguna entrada: la cuenta no está mirando");
    assert.equal(sinAntes(sola), 0);
  } catch (e) {
    process.exitCode = 1;
    throw e;
  }
});

test("AUD-54: una transacción con una escritura auditada toma UNA conexión del pool", () => {
  assert.equal(conexionesPorEscritura, 1, `abrió ${conexionesPorEscritura}`);
});

test(`AUD-54: con el pool de ${POOL} tomado entero por ${POOL} transacciones, cada escritura auditada deja su "antes"`, () => {
  assert.deepEqual(juntas.map((r) => r.error?.message ?? null), Array(POOL).fill(null));
  assert.equal(juntas.filter((r) => r.entradas.length >= 1).length, POOL, "alguna transacción no dejó entradas");
  assert.equal(juntas.reduce((a, r) => a + sinAntes(r), 0), 0, "la lectura del interceptor no tuvo conexión");
});

test("AUD-54: ventas y recepciones de a una, con una sola conexión libre: sin fallas ni Bitácora perdida", () => {
  assert.equal(deAUna.res.length, 2 * DE_A_UNA);
  assert.deepEqual(deAUna.fallas, []);
  assert.deepEqual(deAUna.causas, { P2024: 0, P2028: 0 });
  assert.equal(deAUna.antesPerdidos, 0, `${deAUna.antesPerdidos} entradas sin su "antes"`);
  assert.equal(deAUna.flushTragados, 0, `el flush se tragó ${deAUna.flushTragados}`);
  assert.ok(deAUna.filasBitacora >= DE_A_UNA, `${deAUna.filasBitacora} filas de Bitácora`);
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
