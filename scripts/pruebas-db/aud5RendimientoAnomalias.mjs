// AUD-5: EL RENDIMIENTO DE consultar_anomalias_operativas A 90 DÍAS (2026-12-18).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- aud5RendimientoAnomalias
//
// En producción, la herramienta con 90 días tardó 72,5 s y venció el conector
// del chat. Esta prueba siembra un volumen PARECIDO AL REAL —no datos de
// producción— y mide la misma función que llama la herramienta
// (`consultarAnomalias`), con las mismas cinco ubicaciones y el período de 90
// días. No optimiza nada: deja el número y afirma el tope. El arreglo de AUD-52
// y AUD-53 (2026-12-20) está en `lib/anomalias`; su antes y su después, con la
// misma base sembrada, en el informe de la auditoría.
//
// ── EL VOLUMEN, Y QUÉ SE SUPUSO ─────────────────────────────────────────────
//
// Supuesto a partir de lo que se sabe de producción: un depósito y cuatro
// locales, 3.000 productos en cada uno, y del orden de 150.000 movimientos del
// libro de stock en 90 días (el id ya pasó 148.000 en noviembre). Por día:
//   · 320 ventas (80 por local) de 4 renglones → ~1.280 movimientos;
//   · 3 transferencias del depósito a un local, de 40 renglones → envío y
//     recepción, ~240 movimientos (más el tránsito que libera el origen);
//   · 1 recepción de proveedor en el depósito de 60 renglones;
//   · 20 cambios de costo y precio en la ficha.
// En 100 días (los 90 del período y 10 antes, para la historia de cada
// producto): ~32.000 ventas, ~128.000 renglones, 300 transferencias, 100
// recepciones y ~170.000 movimientos. No se siembran cajas, turnos, gastos ni
// pagos: los detectores de finanzas corren sobre tablas vacías.
//
// `AUD5_ESCALA` (0 < x ≤ 4) multiplica las ventas por día (para ver cómo crece);
// con otra escala el número no es comparable con el tope y se dice.
//
// ── CÓMO SE MUEVE EL TIEMPO ─────────────────────────────────────────────────
//
// Las escrituras son DE VERDAD sobre StockLocal y la ficha: los triggers
// escriben el libro de stock, el de costos y el de precios. Para que cada día
// sembrado caiga en su día, en esta base descartable se reemplaza por la
// siembra `libro_stock_instante()` —el reloj que estampan los tres libros— por
// uno que lee `aud5.reloj` si está puesto; al terminar se restaura la
// definición original, tal cual, antes de medir. Lo que ya estaba en el libro
// (la activación del libro de costos de la migración) se reubica como hace
// `mcpAnomaliasOperativas.mjs`, con el trigger de inmutabilidad apagado.
//
// ── POR QUÉ 25 SEGUNDOS ─────────────────────────────────────────────────────
//
// El conector del chat se cortó a los 72,5 s. La herramienta, además, tiene
// UNA conexión del pool tomada por toda la cuenta —una transacción
// interactiva REPEATABLE READ— y uno de los dos turnos de herramientas
// simultáneas del chat (`HERRAMIENTAS_SIMULTANEAS_POR_DEFECTO`). 25 s deja
// margen bajo el corte del conector aun con la máquina cargada por el POS, y
// es del orden de lo que ya se aceptó para otras consultas del chat
// (consultar_transferencias, ~25 s, `lib/mcp/config.js`).
//
// Corre sola (`CORREN_SOLAS`): con otras pruebas peleando la CPU mediría la
// máquina, no la consulta.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const { test, after } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { execFileSync } = await import("node:child_process");
const { Prisma } = await import("@prisma/client");
const { AR, aplicarMigraciones } = await import("./lib/libroEnElTiempo.mjs");
const { sumarDias } = await import("../../lib/transferencias/periodoDePago.js");

const TOPE_MS = 25_000;
// Cuántas veces es razonable que una cuenta lea cada venta del período: las
// ventas del libro (costos) y las de la caja (finanzas) son dos miradas.
const VECES_MAXIMAS_VENTA = 2;
const DIAS_PERIODO = 90;
const DIAS_SEMBRADOS = 100;
const ESCALA = Math.min(4, Math.max(0.01, Number(process.env.AUD5_ESCALA) || 1));
const PRODUCTOS = 3_000;
const VENTAS_POR_LOCAL_DIA = Math.max(1, Math.round(80 * ESCALA));
const TRANSFERENCIAS_POR_DIA = 3;
const RENGLONES_TRANSFERENCIA = 40;
const RENGLONES_RECEPCION = 60;
const CAMBIOS_DE_COSTO_POR_DIA = 20;
// Las ventas de antes del libro de stock (ver la siembra). 180 días: se supuso
// que la tabla de ventas de producción arranca a mediados de 2026.
const DIAS_DE_VENTAS_ANTERIORES = Number.isInteger(Number(process.env.AUD5_DIAS_VENTAS_ANTERIORES)) && process.env.AUD5_DIAS_VENTAS_ANTERIORES !== undefined ? Number(process.env.AUD5_DIAS_VENTAS_ANTERIORES) : 180;

// ── La base: la copia del corredor, o una propia si se la pidió sola ─────────
//
// `AUD5_BASE=<nombre>`: una base ya sembrada por una corrida anterior con
// `AUD5_CONSERVAR=1`. No siembra: mide sobre los MISMOS datos. Es como se
// comparan dos versiones del código —el antes y el después de AUD-52/53— sin
// que la siembra al azar cambie lo que se compara. `AUD5_RESULTADO=<archivo>`
// guarda el resultado completo de la llamada (todas las anomalías, sin
// paginar, sin la hora del cálculo) para compararlo byte a byte.
let c = await crearClientePrisma({ nivel: ESCRITURA });
let baseDescartable = null;
const REUSADA = process.env.AUD5_BASE || null;
const [{ base: nombreBase }] = await c.$queryRaw`SELECT current_database() AS "base"`;
if (REUSADA) {
  if (!/_t_/.test(REUSADA)) throw new Error(`AUD5_BASE tiene que ser una base descartable (_t_): ${REUSADA}`);
  const url = new URL(process.env.DATABASE_URL);
  url.pathname = `/${REUSADA}`;
  await c.$disconnect();
  c = await crearClientePrisma({ nivel: ESCRITURA, url: url.toString() });
} else if (!/_t_|_contra_/.test(nombreBase)) {
  // Corrida sola (`npm run test:db -- aud5RendimientoAnomalias`): el corredor
  // no arma plantilla y pasa la base de la corrida. Esta prueba reescribe el
  // reloj del libro y apaga su inmutabilidad: eso no se hace sobre esa base.
  // Se arma una descartable igual a la plantilla —migraciones y seed— y se tira.
  const url = new URL(process.env.DATABASE_URL);
  baseDescartable = `${nombreBase}_t_aud5rendimiento`.slice(0, 63);
  const urlDe = (nombre) => Object.assign(new URL(url), { pathname: `/${nombre}` }).toString();
  const admin = await crearClientePrisma({ nivel: ESCRITURA, url: urlDe("postgres") });
  await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${baseDescartable}" WITH (FORCE)`);
  await admin.$executeRawUnsafe(`CREATE DATABASE "${baseDescartable}" TEMPLATE template0`);
  await admin.$disconnect();
  aplicarMigraciones(urlDe(baseDescartable));
  execFileSync(process.execPath, ["prisma/seed.js"], { env: { ...process.env, DATABASE_URL: urlDe(baseDescartable) }, stdio: "ignore" });
  await c.$disconnect();
  c = await crearClientePrisma({ nivel: ESCRITURA, url: urlDe(baseDescartable) });
  process.on("exit", () => {
    if (process.env.AUD5_CONSERVAR === "1") return;
    try {
      execFileSync("psql", [urlDe("postgres"), "-X", "-q", "-c", `DROP DATABASE IF EXISTS "${baseDescartable}" WITH (FORCE)`], { stdio: "ignore" });
    } catch {
      // Que la limpieza falle no cambia lo medido.
    }
  });
}

const { consultarAnomalias, olvidarCalculosDeAnomalias } = await import("../../lib/anomalias/consultar.js");
const { UMBRALES } = await import("../../lib/anomalias/umbrales.js");
const { DETECTORES } = await import("../../lib/anomalias/detectores.js");
const { valorDelPeriodo, sqlMovimientosDeCategoria } = await import("../../lib/stock/libro/valorDelStockServer.js");
const { hoyDelLibro } = await import("../../lib/stock/libro/stockDiarioServer.js");

const seg = (ms) => `${(ms / 1000).toFixed(1)} s`;

// ════════════════════════════════════════════════════════════════════════════
// La siembra
// ════════════════════════════════════════════════════════════════════════════

/** El reloj de la siembra: `aud5.reloj` si está puesto, el de siempre si no. */
async function relojDeSiembra() {
  const [{ def }] = await c.$queryRaw`SELECT pg_get_functiondef('"libro_stock_instante"'::regproc) AS "def"`;
  await c.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION "libro_stock_instante"() RETURNS timestamp(3) LANGUAGE sql VOLATILE AS $f$
    SELECT coalesce(nullif(current_setting('aud5.reloj', true), '')::timestamp(3), (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3)) $f$`);
  return () => c.$executeRawUnsafe(def);
}

async function sembrar(HOY) {
  const D = (n) => sumarDias(HOY, n);
  const t0 = performance.now();
  const marca = `aud5-${Date.now()}`;

  // Lo que ya estaba (la activación del libro de costos de la migración, lo
  // del seed) pasa a antes de toda la historia sembrada.
  const cero = AR(`${D(-DIAS_SEMBRADOS - 1)} 09:00:00`);
  for (const t of ["MovimientoStock", "ReinterpretacionDeStock", "CostoBaseVersion", "CostoUbicacionVersion", "LibroCostoActivacion", "PrecioVentaVersion"]) {
    await c.$executeRawUnsafe(`ALTER TABLE "${t}" DISABLE TRIGGER "${t}_inmutable"`);
    await c.$executeRawUnsafe(`UPDATE "${t}" SET "instante" = (${cero})::timestamp(3), "dia" = "libro_stock_dia"((${cero})::timestamp(3))`);
    await c.$executeRawUnsafe(`ALTER TABLE "${t}" ENABLE TRIGGER "${t}_inmutable"`);
  }

  // La siembra tiene que dar la MISMA base cada vez: cada bloque fija la
  // semilla de random() (`setseed`), y el autovacuum queda apagado en esta
  // base descartable para que un ANALYZE a mitad de la carga no cambie el plan
  // —y con él el orden en que se sortean los renglones— de una corrida a otra.
  await c.$executeRawUnsafe(`DO $s$ DECLARE t text; BEGIN
    FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
      EXECUTE format('ALTER TABLE %I SET (autovacuum_enabled = false)', t);
    END LOOP;
  END $s$`);
  const restaurarReloj = await relojDeSiembra();
  try {
    const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
    await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
    const dep = await c.local.create({ data: { nombre: `DEPOSITO ${marca}`, es_deposito: true } });
    const locales = [];
    for (let i = 1; i <= 4; i += 1) locales.push(await c.local.create({ data: { nombre: `Local ${i} ${marca}`, es_deposito: false } }));
    await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
    for (const l of locales) await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: l.id } });
    const rol = await c.rol.create({ data: { nombre: `${marca}-rol`, permisos: ["*"] } });
    const usuario = await c.usuario.create({ data: { nombre: `${marca}-u`, email: `${marca}@ci.local`, passwordHash: "x", rolId: rol.id, localId: null, activo: true } });
    const proveedor = await c.proveedor.create({ data: { nombre: `PROVEEDOR ${marca}` } });
    const todas = [dep, ...locales];

    // El catálogo y el stock inicial, un día antes del período sembrado.
    const alta = AR(`${D(-DIAS_SEMBRADOS)} 07:00:00`);
    await c.$executeRawUnsafe(`DO $s$ BEGIN
      PERFORM setseed(0.5);
      PERFORM set_config('aud5.reloj', (${alta})::timestamp(3)::text, true);
      INSERT INTO "ProductoBase" ("grupoId", "nombre", "unidad_medida", "precio_costo", "precio_venta", "activo", "createdAt", "updatedAt")
        SELECT ${grupo.id}, 'AUD5 producto ' || g, 'unidad', x.c, round(x.c * 1.4, 2), true, now(), now()
        FROM generate_series(1, ${PRODUCTOS}) g, LATERAL (SELECT round((100 + random() * 19900)::numeric, 2) AS c) x;
      ${todas
        .map(
          (l) => `
      INSERT INTO "ProductoLocal" ("localId", "baseId", "activo", "createdAt", "updatedAt")
        SELECT ${l.id}, b."id", true, now(), now() FROM "ProductoBase" b WHERE b."grupoId" = ${grupo.id} ORDER BY b."id";
      INSERT INTO "StockLocal" ("localId", "productoId", "cantidad", "updatedAt")
        SELECT ${l.id}, pl."id", ${l.id === dep.id ? "500 + floor(random() * 1500)" : "20 + floor(random() * 60)"}, now()
        FROM "ProductoLocal" pl WHERE pl."localId" = ${l.id} ORDER BY pl."id";`
        )
        .join("\n")}
    END $s$`);
    // Los ProductoLocal de cada ubicación son ids contiguos: así un renglón
    // al azar es una suma, no un ORDER BY random() por venta.
    const rango = new Map();
    for (const l of todas) {
      const [r] = await c.$queryRaw`SELECT min("id")::int AS "min", count(*)::int AS "n" FROM "ProductoLocal" WHERE "localId" = ${l.id}`;
      rango.set(l.id, r);
    }

    const ids = locales.map((l) => l.id);

    // Las ventas de ANTES del libro: en producción la tabla de ventas viene de
    // meses antes que el libro de stock (27/09). No mueven stock —el libro no
    // existía— y van en bloque, al mismo ritmo diario.
    if (DIAS_DE_VENTAS_ANTERIORES > 0) {
      const ventasAntes = DIAS_DE_VENTAS_ANTERIORES * VENTAS_POR_LOCAL_DIA;
      const [{ desdeId }] = await c.$queryRaw`SELECT coalesce(max("id"), 0)::int AS "desdeId" FROM "Venta"`;
      await c.$executeRawUnsafe(`
        INSERT INTO "Venta" ("localId", "vendedorId", "numero", "fecha", "subtotal", "total", "formaPago", "createdAt", "updatedAt")
        SELECT l, ${usuario.id}, g + 1, x.ts, 0, 0, 'efectivo', x.ts, x.ts
        FROM unnest(ARRAY[${ids.join(",")}]) l, generate_series(0, ${ventasAntes - 1}) g,
             LATERAL (SELECT ((${AR(`${D(-DIAS_SEMBRADOS - DIAS_DE_VENTAS_ANTERIORES)} 12:00:00`)})::timestamp(3) + g * (interval '1 day' / ${VENTAS_POR_LOCAL_DIA})) AS ts) x`);
      await c.$executeRawUnsafe(`DO $s$ BEGIN
        PERFORM setseed(0.25);
        INSERT INTO "VentaDetalle" ("ventaId", "productoBaseId", "nombre", "precio", "precioCosto", "cantidad", "subtotal", "productoLocalId", "cantidadStock", "createdAt")
        SELECT v."id", b."id", b."nombre", b."precio_venta", b."precio_costo", q.n, b."precio_venta" * q.n, pl."id", q.n, v."fecha"
        FROM "Venta" v
        JOIN (VALUES ${ids.map((i) => `(${i}, ${rango.get(i).min})`).join(",")}) AS r("localId", "minimo") ON r."localId" = v."localId"
        CROSS JOIN LATERAL (SELECT DISTINCT r."minimo" + floor(random() * ${PRODUCTOS})::int AS "id" FROM generate_series(1, 4) WHERE v."id" IS NOT NULL) x
        JOIN "ProductoLocal" pl ON pl."id" = x."id" JOIN "ProductoBase" b ON b."id" = pl."baseId",
        LATERAL (SELECT 1 + floor(random() * 3) AS n WHERE v."id" IS NOT NULL) q
        WHERE v."id" > ${desdeId}
        ORDER BY v."id";
      END $s$`);
      await c.$executeRawUnsafe(`
        UPDATE "Venta" v SET "subtotal" = s.t, "total" = s.t, "costoTotal" = s.c
        FROM (SELECT "ventaId", sum("subtotal") AS t, sum("precioCosto" * "cantidad") AS c FROM "VentaDetalle" WHERE "ventaId" > ${desdeId} GROUP BY 1) s
        WHERE v."id" = s."ventaId"`);
    }

    for (let k = DIAS_SEMBRADOS; k >= 1; k -= 1) {
      const dia = D(-k);
      const numeroDia = DIAS_SEMBRADOS - k;
      const destinos = Array.from({ length: TRANSFERENCIAS_POR_DIA }, (_, i) => ids[(numeroDia * TRANSFERENCIAS_POR_DIA + i) % ids.length]);
      await c.$executeRawUnsafe(`DO $s$
      DECLARE
        t timestamp(3) := (${AR(`${dia} 08:00:00`)})::timestamp(3);
        paso interval := interval '9 hours' / ${VENTAS_POR_LOCAL_DIA * ids.length};
        locales int[] := ARRAY[${ids.join(",")}];
        minimos int[] := ARRAY[${ids.map((i) => rango.get(i).min).join(",")}];
        destinos int[] := ARRAY[${destinos.join(",")}];
        enviadas int[] := '{}';
        v int; tr int; pp int; i int; j int; l int; num int;
      BEGIN
        PERFORM setseed(${k / 1000});
        -- Cambios de costo y precio en la ficha.
        PERFORM set_config('aud5.reloj', t::text, true);
        UPDATE "ProductoBase" SET "precio_costo" = round("precio_costo" * (0.97 + random() * 0.08)::numeric, 2), "precio_venta" = round("precio_costo" * 1.4, 2), "updatedAt" = t
         WHERE "id" IN (SELECT "id" FROM "ProductoBase" WHERE "grupoId" = ${grupo.id} ORDER BY random() LIMIT ${CAMBIOS_DE_COSTO_POR_DIA});

        -- Una recepción de proveedor en el depósito.
        t := t + interval '30 minutes';
        PERFORM set_config('aud5.reloj', t::text, true);
        INSERT INTO "PedidoProveedor" ("grupoId", "depositoId", "proveedorId", "estado", "fechaConfirmado", "fechaEnviado", "fechaRecibido", "createdAt", "updatedAt")
          VALUES (${grupo.id}, ${dep.id}, ${proveedor.id}, 'RECIBIDO', t, t, t, t, t) RETURNING "id" INTO pp;
        PERFORM set_config('erpazul.stock_origen', 'COMPRA_PROVEEDOR', true);
        PERFORM set_config('erpazul.stock_origen_ref', pp::text, true);
        UPDATE "StockLocal" SET "cantidad" = "cantidad" + 20 + floor(random() * 100), "updatedAt" = t
         WHERE "localId" = ${dep.id} AND "id" IN (SELECT "id" FROM "StockLocal" WHERE "localId" = ${dep.id} ORDER BY random() LIMIT ${RENGLONES_RECEPCION});

        -- Las transferencias: el envío a la mañana...
        FOR i IN 1..${TRANSFERENCIAS_POR_DIA} LOOP
          t := t + interval '20 minutes';
          PERFORM set_config('aud5.reloj', t::text, true);
          INSERT INTO "Transferencia" ("origenId", "destinoId", "estado", "fechaEnvio", "fechaRecepcion", "creadaPor", "createdAt", "updatedAt")
            VALUES (${dep.id}, destinos[i], 'Recibida', t, t + interval '2 hours', ${usuario.id}, t, t) RETURNING "id" INTO tr;
          enviadas := enviadas || tr;
          INSERT INTO "TransferenciaDetalle" ("transferenciaId", "productoId", "cantidad", "recibido", "precioCosto", "createdAt", "updatedAt")
            SELECT tr, pl."id", q.n, q.n, b."precio_costo", t, t
            FROM (SELECT "id" FROM "ProductoLocal" WHERE "localId" = ${dep.id} ORDER BY random() LIMIT ${RENGLONES_TRANSFERENCIA}) x
            JOIN "ProductoLocal" pl ON pl."id" = x."id" JOIN "ProductoBase" b ON b."id" = pl."baseId",
            LATERAL (SELECT 5 + floor(random() * 30) AS n) q;
          PERFORM set_config('erpazul.stock_origen', 'TRANSFERENCIA_ENVIO', true);
          PERFORM set_config('erpazul.stock_origen_ref', tr::text, true);
          UPDATE "StockLocal" s SET "cantidad" = s."cantidad" - d."cantidad", "enTransito" = s."enTransito" + d."cantidad", "updatedAt" = t
            FROM "TransferenciaDetalle" d WHERE d."transferenciaId" = tr AND s."localId" = ${dep.id} AND s."productoId" = d."productoId";
        END LOOP;
        -- ...y la recepción dos horas después.
        t := t + interval '2 hours';
        FOR i IN 1..${TRANSFERENCIAS_POR_DIA} LOOP
          tr := enviadas[i];
          t := t + interval '10 minutes';
          PERFORM set_config('aud5.reloj', t::text, true);
          PERFORM set_config('erpazul.stock_origen', 'TRANSFERENCIA_RECEPCION', true);
          PERFORM set_config('erpazul.stock_origen_ref', tr::text, true);
          UPDATE "StockLocal" s SET "cantidad" = s."cantidad" + d."cantidad", "updatedAt" = t
            FROM "TransferenciaDetalle" d JOIN "ProductoLocal" o ON o."id" = d."productoId"
            JOIN "ProductoLocal" pd ON pd."baseId" = o."baseId" AND pd."localId" = destinos[i]
            WHERE d."transferenciaId" = tr AND s."productoId" = pd."id";
          UPDATE "StockLocal" s SET "enTransito" = s."enTransito" - d."cantidad", "updatedAt" = t
            FROM "TransferenciaDetalle" d WHERE d."transferenciaId" = tr AND s."productoId" = d."productoId";
        END LOOP;

        -- Las ventas, repartidas en el día y entre los locales.
        FOR i IN 1..${VENTAS_POR_LOCAL_DIA} LOOP
          FOR j IN 1..array_length(locales, 1) LOOP
            l := locales[j];
            t := t + paso;
            PERFORM set_config('aud5.reloj', t::text, true);
            SELECT coalesce(max("numero"), 0) + 1 INTO num FROM "Venta" WHERE "localId" = l;
            INSERT INTO "Venta" ("localId", "vendedorId", "numero", "fecha", "subtotal", "total", "formaPago", "createdAt", "updatedAt")
              VALUES (l, ${usuario.id}, num, t, 0, 0, 'efectivo', t, t) RETURNING "id" INTO v;
            INSERT INTO "VentaDetalle" ("ventaId", "productoBaseId", "nombre", "precio", "precioCosto", "cantidad", "subtotal", "productoLocalId", "cantidadStock", "createdAt")
              SELECT v, b."id", b."nombre", b."precio_venta", b."precio_costo", q.n, b."precio_venta" * q.n, pl."id", q.n, t
              FROM (SELECT DISTINCT minimos[j] + floor(random() * ${PRODUCTOS})::int AS "id" FROM generate_series(1, 4)) x
              JOIN "ProductoLocal" pl ON pl."id" = x."id" JOIN "ProductoBase" b ON b."id" = pl."baseId",
              LATERAL (SELECT 1 + floor(random() * 3) AS n) q;
            UPDATE "Venta" SET ("subtotal", "total", "costoTotal") = (SELECT sum("subtotal"), sum("subtotal"), sum("precioCosto" * "cantidad") FROM "VentaDetalle" WHERE "ventaId" = v) WHERE "id" = v;
            PERFORM set_config('erpazul.stock_origen', 'VENTA', true);
            PERFORM set_config('erpazul.stock_origen_ref', v::text, true);
            UPDATE "StockLocal" s SET "cantidad" = s."cantidad" - d."cantidadStock", "updatedAt" = t
              FROM "VentaDetalle" d WHERE d."ventaId" = v AND s."productoId" = d."productoLocalId";
          END LOOP;
        END LOOP;
      END $s$`);
    }
    return { dep, locales, ms: performance.now() - t0 };
  } finally {
    await restaurarReloj();
  }
}

// ════════════════════════════════════════════════════════════════════════════
// El cronómetro de cada consulta (solo diagnóstico: no se afirma)
// ════════════════════════════════════════════════════════════════════════════

const RAW = new Set(["$queryRaw", "$queryRawUnsafe", "$executeRaw", "$executeRawUnsafe"]);

/** Envuelve `$transaction` para que cada consulta del tx quede anotada. */
function cronometrar(cliente) {
  const consultas = [];
  const original = cliente.$transaction;
  const anotar = async (etiqueta, sql, valores, fn) => {
    const inicio = performance.now();
    try {
      return await fn();
    } finally {
      consultas.push({ etiqueta, sql, valores, ms: performance.now() - inicio, en: inicio });
    }
  };
  const envolverTx = (tx) =>
    new Proxy(tx, {
      get(target, prop) {
        const valor = Reflect.get(target, prop);
        if (RAW.has(prop)) {
          return (...args) => {
            let sql = null;
            let valores = [];
            if (typeof args[0] === "string") {
              sql = args[0];
              valores = args.slice(1);
            } else if (Array.isArray(args[0]) && args[0].raw) {
              const s = Prisma.sql(args[0], ...args.slice(1));
              sql = s.text;
              valores = s.values;
            } else if (args[0]?.text !== undefined) {
              sql = args[0].text;
              valores = args[0].values;
            }
            return anotar(String(sql).replace(/\s+/g, " ").trim().slice(0, 110), sql, valores, () => valor.apply(target, args));
          };
        }
        if (typeof prop === "string" && !prop.startsWith("$") && valor && typeof valor === "object") {
          return new Proxy(valor, {
            get(d, op) {
              const f = Reflect.get(d, op);
              if (typeof f !== "function") return f;
              return (...args) => anotar(`${prop}.${String(op)}`, null, null, () => f.apply(d, args));
            },
          });
        }
        return valor;
      },
    });
  cliente.$transaction = function (arg, opciones) {
    if (typeof arg !== "function") return original.call(this, arg, opciones);
    return original.call(this, (tx) => arg(envolverTx(tx)), opciones);
  };
  return { consultas, restaurar: () => (cliente.$transaction = original) };
}

/**
 * El tiempo de reloj con alguna consulta en vuelo: la unión de los intervalos.
 * Sumar las duraciones cuenta dos veces las de un `Promise.all`, que en una
 * transacción interactiva igual van de a una por la misma conexión.
 */
function tiempoEnLaBase(consultas) {
  const iv = consultas.map((q) => [q.en, q.en + q.ms]).sort((a, b) => a[0] - b[0]);
  let total = 0;
  let [a, b] = iv[0] ?? [0, 0];
  for (const [x, y] of iv.slice(1)) {
    if (x > b) {
      total += b - a;
      [a, b] = [x, y];
    } else b = Math.max(b, y);
  }
  return total + (b - a);
}

/** Las consultas, partidas por detector con los SAVEPOINT que pone `calcular`. */
function porDetector(consultas, inicio, fin) {
  const tramos = [];
  let actual = null;
  for (const q of consultas) {
    if (q.etiqueta.startsWith("SAVEPOINT detector")) {
      actual = { desde: q.en, consultas: [] };
      tramos.push(actual);
    } else if (q.etiqueta.startsWith("RELEASE SAVEPOINT") || q.etiqueta.startsWith("ROLLBACK TO SAVEPOINT")) {
      if (actual) actual.hasta = q.en;
      actual = null;
    } else if (actual) actual.consultas.push(q);
  }
  const tras = consultas.filter((q) => q.en > (tramos.at(-1)?.hasta ?? fin));
  return {
    detectores: tramos.map((t, i) => {
      const db = tiempoEnLaBase(t.consultas);
      const peores = masCaras(t.consultas).slice(0, 3).map((q) => `${q.n}× ${q.etiqueta.slice(0, 60)} (${seg(q.ms)})`);
      return { tipo: DETECTORES[i]?.tipo ?? `#${i}`, ms: (t.hasta ?? fin) - t.desde, db, consultas: t.consultas.length, peores };
    }),
    despues: tras.reduce((s, q) => s + q.ms, 0),
    antes: (tramos[0]?.desde ?? fin) - inicio,
  };
}

/** Las consultas agrupadas por su texto, de la más cara a la más barata. */
function masCaras(consultas) {
  const g = new Map();
  for (const q of consultas) {
    const e = g.get(q.etiqueta) ?? { etiqueta: q.etiqueta, ms: 0, n: 0, peor: q };
    e.ms += q.ms;
    e.n += 1;
    if (q.ms > e.peor.ms) e.peor = q;
    g.set(q.etiqueta, e);
  }
  return [...g.values()].sort((a, b) => b.ms - a.ms);
}

async function explicar(q) {
  try {
    const filas = await c.$transaction(async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      return tx.$queryRawUnsafe(`EXPLAIN (ANALYZE, BUFFERS) ${q.sql}`, ...q.valores);
    }, { timeout: 300_000 });
    return filas.map((f) => f["QUERY PLAN"]);
  } catch (e) {
    return [`(no se pudo explicar: ${String(e?.message ?? e).slice(0, 200)})`];
  }
}

// ════════════════════════════════════════════════════════════════════════════

const HOY = await hoyDelLibro(c);
/** Las ubicaciones de una siembra anterior, por el nombre que les puso `sembrar`. */
async function ubicacionesSembradas() {
  const dep = await c.local.findFirst({ where: { nombre: { startsWith: "DEPOSITO aud5-" } }, orderBy: { id: "desc" } });
  if (!dep) throw new Error(`AUD5_BASE=${REUSADA}: no tiene una siembra de esta prueba`);
  const marca = dep.nombre.slice("DEPOSITO ".length);
  const locales = await c.local.findMany({ where: { nombre: { endsWith: ` ${marca}` }, es_deposito: false }, orderBy: { id: "asc" } });
  return { dep, locales, ms: 0 };
}
const { dep, locales, ms: msSiembra } = REUSADA ? await ubicacionesSembradas() : await sembrar(HOY);
if (baseDescartable && process.env.AUD5_CONSERVAR === "1") console.log(`Base sembrada y conservada: ${baseDescartable}`);
const ubicaciones = [dep, ...locales].map((l) => ({ id: l.id, nombre: l.nombre, esDeposito: l.es_deposito }));
const desde = sumarDias(HOY, -(DIAS_PERIODO - 1));

const volumen = (
  await c.$queryRaw`
  SELECT (SELECT count(*) FROM "MovimientoStock")::int AS "movimientos",
         (SELECT count(*) FROM "MovimientoStock" WHERE "dia" >= ${desde}::date)::int AS "movimientosDelPeriodo",
         (SELECT count(*) FROM "Venta")::int AS "ventas", (SELECT count(*) FROM "VentaDetalle")::int AS "renglonesDeVenta",
         (SELECT count(*) FROM "Transferencia")::int AS "transferencias", (SELECT count(*) FROM "PedidoProveedor")::int AS "recepciones",
         (SELECT count(*) FROM "ProductoLocal")::int AS "productosLocales",
         (SELECT count(*) FROM "CostoBaseVersion")::int AS "versionesDeCosto", (SELECT count(*) FROM "PrecioVentaVersion")::int AS "versionesDePrecio",
         pg_size_pretty(pg_total_relation_size('"MovimientoStock"')) AS "tamanioLibro"`
)[0];
// VACUUM y no solo ANALYZE: recién sembradas, las tablas no tienen el mapa de
// visibilidad que en producción les deja el autovacuum, y sin él una pregunta
// por la clave primaria (¿existe esta venta?) igual va a buscar la fila. Se
// mide la base como está en régimen, no como queda en el segundo de la carga.
//
// Y el ANALYZE mira TODAS las filas, no una muestra: con la muestra al azar de
// siempre (30.000 filas) el plan podía cambiar de una corrida a otra sobre los
// mismos datos, y con él cuántas ventas se leen. La meta de estadísticas se
// pone en la base y la toman las conexiones nuevas, por eso se reconecta.
{
  const [{ base }] = await c.$queryRaw`SELECT current_database() AS "base"`;
  await c.$executeRawUnsafe(`ALTER DATABASE "${base}" SET default_statistics_target = 10000`);
  await c.$disconnect();
}
await c.$executeRawUnsafe(`VACUUM ANALYZE`);
console.log(`Siembra (${seg(msSiembra)}, escala ${ESCALA}): ${JSON.stringify(volumen)}`);
const porUbicacion = await c.$queryRaw`
  SELECT "localId", count(*)::int AS "n" FROM "MovimientoStock" WHERE "dia" >= ${desde}::date GROUP BY 1 ORDER BY 1`;
console.log(`Movimientos del período por ubicación: ${porUbicacion.map((f) => `${f.localId}: ${f.n}`).join(", ")}`);

// ── Cuántas filas lee Postgres de cada tabla: las cuenta la propia prueba ───
// Hasta el 2026-12-21 se leía `pg_stat_user_tables` antes y después de la
// llamada. Ese contador es de toda la base y se publica cuando la conexión
// quiere (al terminar una transacción, si pasó un segundo, y hasta diez
// segundos después si la entrada está ocupada): dio rojo en CI dos veces y
// verde al repetir, la segunda con la espera ya "arreglada".
//
// La cuenta entera de la herramienta es UNA transacción (`consultarAnomalias`
// abre una REPEATABLE READ), y adentro de una transacción la conexión no
// publica nada: lo que lleva leído está en `pg_stat_xact_user_tables`, que es
// de esa conexión sola. Se lee al empezar y al terminar, ADENTRO de la misma
// transacción, y la resta es exactamente lo que leyó la cuenta: ninguna otra
// conexión y ningún reloj entran. Los trabajadores en paralelo leen en su
// propia conexión y no sumarían acá, por eso esta transacción no los usa: la
// prueba cuenta filas, y las filas son las mismas con o sin ellos.
const TABLAS_LEIDAS = ["Venta", "VentaDetalle", "MovimientoStock", "ProductoLocal", "ProductoBase", "StockLocal", "Turno", "PrecioVentaVersion", "CostoBaseVersion"];
async function leidasEnLaTransaccion(tx) {
  const filas = await tx.$queryRawUnsafe(
    `SELECT relname AS "tabla", (coalesce(seq_tup_read, 0) + coalesce(idx_tup_fetch, 0))::bigint::text AS "leidas"
     FROM pg_stat_xact_user_tables WHERE relname = ANY($1::text[])`,
    TABLAS_LEIDAS
  );
  return new Map(filas.map((f) => [f.tabla, Number(f.leidas)]));
}
/** Envuelve `$transaction` para contar las filas que lee cada una. */
function contarFilas(cliente) {
  const leidas = Object.fromEntries(TABLAS_LEIDAS.map((t) => [t, 0]));
  let transacciones = 0;
  const original = cliente.$transaction;
  cliente.$transaction = function (arg, opciones) {
    if (typeof arg !== "function") return original.call(this, arg, opciones);
    return original.call(
      this,
      async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL max_parallel_workers_per_gather = 0`);
        const antes = await leidasEnLaTransaccion(tx);
        const r = await arg(tx);
        const despues = await leidasEnLaTransaccion(tx);
        for (const t of TABLAS_LEIDAS) leidas[t] += (despues.get(t) ?? 0) - (antes.get(t) ?? 0);
        transacciones += 1;
        return r;
      },
      opciones
    );
  };
  return { leidas, transacciones: () => transacciones, restaurar: () => (cliente.$transaction = original) };
}

// ── La medición: la misma llamada que hace la herramienta ────────────────────
// Cada llamada medida arranca en una conexión nueva: Postgres guarda los planes
// de las sentencias preparadas por conexión y, después de cinco corridas de la
// misma, puede pasar a un plan genérico que lee otras filas. Sin esto, la
// llamada repetida leía 150.000 movimientos más que la primera.
olvidarCalculosDeAnomalias();
await c.$disconnect();
const cuenta = contarFilas(c);
const reloj = cronometrar(c);
const inicio = performance.now();
let resultado = null;
let error = null;
try {
  resultado = await consultarAnomalias(c, { ubicaciones, fechaDesde: desde, fechaHasta: HOY, umbrales: UMBRALES, filtros: {} });
} catch (e) {
  error = e;
}
const fin = performance.now();
const msTotal = fin - inicio;
reloj.restaurar();
cuenta.restaurar();
const leidas = cuenta.leidas;
const transaccionesContadas = cuenta.transacciones();
// El resultado completo, sin paginar: sale de la cuenta que se acaba de
// guardar (mismos parámetros), así que no vuelve a calcular. Sin la hora del
// cálculo, que cambia en cada corrida, y sin la marca de la siembra.
if (process.env.AUD5_RESULTADO && resultado) {
  const todo = await consultarAnomalias(c, { ubicaciones, fechaDesde: desde, fechaHasta: HOY, umbrales: UMBRALES, filtros: {}, tamanioPagina: 1_000_000 });
  const { calculo: _hora, ...sinHora } = todo;
  const marca = dep.nombre.slice("DEPOSITO ".length);
  const texto = JSON.stringify(sinHora, (_, v) => (typeof v === "bigint" ? String(v) : v), 1).split(marca).join("MARCA");
  (await import("node:fs")).writeFileSync(process.env.AUD5_RESULTADO, texto);
  console.log(`Resultado completo (${todo.anomalias.length} anomalías) guardado en ${process.env.AUD5_RESULTADO}`);
}
const [enElPeriodo] = await c.$queryRaw`
  SELECT (SELECT count(*) FROM "Venta" WHERE "fecha" >= (${desde}::date - 1)::timestamp)::int AS "ventas",
         (SELECT count(*) FROM "VentaDetalle" d JOIN "Venta" v ON v."id" = d."ventaId" WHERE v."fecha" >= (${desde}::date - 1)::timestamp)::int AS "renglones",
         (SELECT count(*) FROM "MovimientoStock" WHERE "dia" >= ${desde}::date)::int AS "movimientos"`;

// La misma cuenta otra vez, sin lo guardado y sin cronómetro: si las dos no se
// parecen, el número tiene ruido y no se le puede atribuir nada. Y las filas
// leídas otra vez: si la foto es buena, tienen que dar IGUAL.
olvidarCalculosDeAnomalias();
await c.$disconnect();
const cuenta2 = contarFilas(c);
const inicio2 = performance.now();
await consultarAnomalias(c, { ubicaciones, fechaDesde: desde, fechaHasta: HOY, umbrales: UMBRALES, filtros: {} }).catch(() => null);
const msSegunda = performance.now() - inicio2;
cuenta2.restaurar();
const leidas2 = cuenta2.leidas;
olvidarCalculosDeAnomalias();

console.log(`\nconsultarAnomalias, ${DIAS_PERIODO} días, ${ubicaciones.length} ubicaciones: ${seg(msTotal)} (repetida sin medir cada consulta: ${seg(msSegunda)})${error ? ` — FALLÓ: ${String(error.message).slice(0, 300)}` : ""}`);
if (resultado?.detectores) {
  const caidos = resultado.detectores.filter((d) => d.fallo);
  console.log(`Anomalías: ${resultado.totales?.anomalias}; detectores caídos: ${caidos.length ? caidos.map((d) => `${d.tipo} (${d.fallo.slice(-160)})`).join("; ") : "ninguno"}`);
}
const consultas = reloj.consultas;
const enDb = tiempoEnLaBase(consultas);
console.log(`Consultas: ${consultas.length}, ${seg(enDb)} esperando a la base; el resto (${seg(msTotal - enDb)}) es JavaScript del proceso.`);
console.log(`Filas leídas por la transacción de la llamada (contadas por la prueba): ${JSON.stringify(leidas)}`);
console.log(`Las mismas, en la llamada repetida: ${JSON.stringify(leidas2)}`);
console.log(`Del período hay: ${JSON.stringify(enElPeriodo)} → Venta leída ${(leidas.Venta / enElPeriodo.ventas).toFixed(1)} veces, VentaDetalle ${(leidas.VentaDetalle / enElPeriodo.renglones).toFixed(1)}, MovimientoStock ${(leidas.MovimientoStock / enElPeriodo.movimientos).toFixed(1)}`);

// AUD-52: las ventas del período de una ubicación, ¿cuántas ventas lee
// Postgres para dar las de UN local en el período? El plan, no el reloj.
// La de un local con ventas (la del depósito no tiene ninguna): la más lenta.
const ventasDelPeriodoSql = consultas
  // Desde AUD-52 es UNA consulta por ubicación, que empieza por los renglones.
  .filter((q) => q.sql && q.etiqueta.startsWith(`WITH "renglones" AS MATERIALIZED`))
  .sort((a, b) => b.ms - a.ms)[0];
let ventasExaminadas = null;
let ventasDelLocal = null;
if (ventasDelPeriodoSql) {
  const plan = await c.$queryRawUnsafe(`EXPLAIN (ANALYZE, FORMAT JSON) ${ventasDelPeriodoSql.sql}`, ...ventasDelPeriodoSql.valores);
  const examinadas = (n) =>
    (n["Relation Name"] === "Venta" ? ((n["Actual Rows"] ?? 0) + (n["Rows Removed by Filter"] ?? 0)) * (n["Actual Loops"] ?? 1) : 0) + (n.Plans ?? []).reduce((s, p) => s + examinadas(p), 0);
  ventasExaminadas = examinadas(plan[0]["QUERY PLAN"][0].Plan);
  const localId = ventasDelPeriodoSql.valores[0];
  [{ n: ventasDelLocal }] = await c.$queryRaw`
    SELECT count(*)::int AS "n" FROM "Venta" v WHERE v."localId" = ${localId} AND v."anuladaEn" IS NULL AND "libro_stock_dia"(v."fecha") BETWEEN ${desde}::date AND ${HOY}::date`;
  console.log(`AUD-52: para las ventas del período del local ${localId} (${ventasDelLocal}) Postgres examina ${ventasExaminadas} filas de Venta.`);
}

const pd = porDetector(consultas, inicio, fin);
console.log(`Antes del primer detector: ${seg(pd.antes)}; después del último (historia): ${seg(pd.despues)}`);
console.log("Por detector (total / en la base / consultas):");
for (const d of [...pd.detectores].sort((a, b) => b.ms - a.ms)) {
  console.log(`  ${seg(d.ms).padStart(8)} / ${seg(d.db).padStart(7)} / ${String(d.consultas).padStart(5)}  ${d.tipo}`);
  if (d.ms >= 300) for (const p of d.peores) console.log(`${" ".repeat(34)}· ${p}`);
}
const top = masCaras(consultas);
console.log("Las consultas más caras (total / veces / peor):");
for (const q of top.slice(0, 15)) console.log(`  ${seg(q.ms).padStart(8)} / ${String(q.n).padStart(5)} / ${seg(q.peor.ms).padStart(7)}  ${q.etiqueta}`);

// ── El motor y los movimientos, por ubicación (fuera de la cuenta) ───────────
console.log("Por ubicación, fuera de la cuenta (motor valorDelPeriodo / movimientos valorizables):");
for (const u of ubicaciones) {
  const a = performance.now();
  const v = await valorDelPeriodo(c, { localId: u.id, desde, hasta: HOY, esDeposito: u.esDeposito });
  const b = performance.now();
  const origenes = (await c.$queryRaw`SELECT DISTINCT "origen" FROM "MovimientoStock" WHERE "localId" = ${u.id}`).map((o) => o.origen);
  const filas = await c.$queryRaw`${sqlMovimientosDeCategoria({ localId: u.id, desde: v.alcance.desdeValorizado, hasta: v.alcance.hastaValorizado, origenes })}`;
  const z = performance.now();
  console.log(`  ${u.nombre.split(" aud5")[0].padEnd(10)} motor ${seg(b - a)} (${v.cadenas.length} cadenas × ${v.dias.length} días), movimientos ${seg(z - b)} (${filas.length})`);
}

// ── EXPLAIN de las que dominan ───────────────────────────────────────────────
for (const q of top.filter((x) => x.peor.sql).slice(0, 4)) {
  console.log(`\nEXPLAIN ANALYZE de: ${q.etiqueta} (peor ${seg(q.peor.ms)})`);
  for (const l of (await explicar(q.peor)).slice(0, 22)) console.log(`  ${l}`);
}

test(`AUD-51: consultar_anomalias_operativas a ${DIAS_PERIODO} días contesta en menos de ${TOPE_MS / 1000} s`, {
  // Medido el 2026-12-18 en la máquina de desarrollo (4 núcleos de 2,1 GHz):
  // 12,5 a 14 s con este volumen, 20 s al doble y 37,6 s al cuádruple —crece
  // lineal—. En producción, 72,5 s. Acá no se cruza el tope con el volumen
  // supuesto: queda como `todo` hasta medir el volumen real (las consultas de
  // solo lectura están en el informe de la auditoría).
  todo: "AUD-51: en producción tardó 72,5 s y venció el conector; en desarrollo nunca cruzó el tope. AUD-52 y AUD-53 (lo que crecía con la historia de Venta) se corrigieron el 2026-12-20; falta medir producción con la consulta de solo lectura del informe de la auditoría.",
}, () => {
  assert.equal(error, null, `la consulta falló: ${error?.message}`);
  assert.ok(msTotal < TOPE_MS, `tardó ${seg(msTotal)}, el tope es ${seg(TOPE_MS)}`);
});

// Las dos que siguen no dependen de la máquina: cuentan filas, no segundos.
// Dejaron de ser `todo` el 2026-12-20, con el arreglo. Contraprueba: el código
// de antes (main en 230dac53) sobre la misma base sembrada examina 44.800
// ventas para dar 14.240 y lee Venta 1.669.791 veces con 57.601 en el período
// (29 veces): las dos en rojo. Repetida el 2026-12-20 con la foto nueva (las
// conexiones cerradas): el código de antes lee 773.760 filas de Venta con
// 28.801 en el período (26,9 veces) y AUD-53 da rojo; el de hoy, 57.281. Las
// dos llamadas de cada corrida midieron lo mismo fila por fila.
test("AUD-52: las ventas del período de un local se leen sin recorrer las ventas de antes del período", () => {
  assert.ok(ventasExaminadas !== null, "no se encontró la consulta de las ventas del período");
  assert.ok(ventasExaminadas <= Math.ceil(ventasDelLocal * 1.1) + 100, `examina ${ventasExaminadas} ventas para dar ${ventasDelLocal}`);
});

test(`AUD-53: la llamada lee cada venta del período a lo sumo ${VECES_MAXIMAS_VENTA} veces`, () => {
  assert.ok(leidas.Venta <= VECES_MAXIMAS_VENTA * enElPeriodo.ventas, `leyó ${leidas.Venta} filas de Venta con ${enElPeriodo.ventas} ventas en el período (${(leidas.Venta / enElPeriodo.ventas).toFixed(1)} veces)`);
});

// Lo que sostiene a AUD-53: la cuenta mide la llamada y nada más. La misma
// cuenta dos veces sobre la misma base lee las mismas filas.
test("AUD-53: la medición es exacta: la llamada repetida lee las mismas filas de cada tabla", () => {
  assert.deepEqual(leidas2, leidas);
});

test("la medición vale: el volumen sembrado es el supuesto y la consulta miró las cinco ubicaciones", () => {
  try {
    if (ESCALA === 1) assert.ok(volumen.movimientosDelPeriodo >= 140_000, `movimientos del período: ${volumen.movimientosDelPeriodo}`);
    assert.equal(error, null, `la consulta falló: ${error?.message}`);
    assert.equal(resultado.historia.length, 5);
    assert.ok(resultado.historia.every((h) => h.valorizadoDesde === desde), JSON.stringify(resultado.historia));
    assert.ok(resultado.detectores.every((d) => !d.fallo), JSON.stringify(resultado.detectores.filter((d) => d.fallo)));
    // Si la cuenta no pasó por la transacción contada, AUD-53 "pasaría"
    // leyendo cero filas.
    assert.equal(transaccionesContadas, 1, `la llamada abrió ${transaccionesContadas} transacciones; se cuenta la de la herramienta`);
    assert.ok(leidas.MovimientoStock > 0 && leidas.Venta > 0, `la cuenta no leyó ninguna fila: ${JSON.stringify(leidas)}`);
  } catch (e) {
    // Lo que no es `todo` tiene que llegar rojo a la corrida.
    process.exitCode = 1;
    throw e;
  }
});

// AUD-62 (2026-12-21): el cálculo toma la hora dos veces —la de la respuesta y
// la de lo guardado— y con un milisegundo en el medio la página que reusa el
// cálculo dice otra hora. Lo encontró la vuelta 19 de 50 de
// mcpAnomaliasOperativas con la máquina cargada. Acá el reloj avanza un
// milisegundo en cada lectura durante la primera llamada, así el defecto sale
// siempre y no cuando la máquina quiere. Una ubicación y un día: es barato.
test("AUD-62: la página que reusa el cálculo dice la misma hora de cálculo que la primera", {
  todo: "AUD-62: lib/anomalias/consultar.js toma Date.now() para la respuesta y otro para guardar el cálculo.",
}, async () => {
  olvidarCalculosDeAnomalias();
  const args = { ubicaciones: [ubicaciones[0]], fechaDesde: HOY, fechaHasta: HOY, umbrales: UMBRALES, filtros: {}, tamanioPagina: 1 };
  const ahoraReal = Date.now;
  let t = ahoraReal();
  Date.now = () => (t += 1);
  let primera;
  try {
    primera = await consultarAnomalias(c, args);
  } finally {
    Date.now = ahoraReal;
  }
  const segunda = await consultarAnomalias(c, { ...args, pagina: 2 });
  // Que la primera calculó y la segunda reusó es la precondición, no el
  // defecto: si no se cumple, la corrida da rojo aunque esto sea `todo`.
  if (primera.calculo?.reusado !== false || segunda.calculo?.reusado !== true) {
    process.exitCode = 1;
    assert.fail(`precondición: reusado ${primera.calculo?.reusado} y ${segunda.calculo?.reusado}`);
  }
  assert.equal(segunda.calculo.calculadoEn, primera.calculo.calculadoEn);
});

after(async () => {
  await c.$disconnect();
});
