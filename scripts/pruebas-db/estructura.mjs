// COMPROBACIONES DE ESTRUCTURA SOBRE UNA BASE CONSTRUIDA DESDE LA BASELINE.
//
//   node --import ./scripts/alias-loader.mjs scripts/pruebas-db/estructura.mjs
//
// ── QUÉ AFIRMA ─────────────────────────────────────────────────────────────
//
// Que la base que sale de `prisma migrate deploy` sobre una base VACÍA tiene lo
// que tiene que tener, con particular insistencia en los NUEVE OBJETOS que
// Prisma no sabe expresar y que se agregaron a mano a la baseline.
//
// Esos nueve son la parte frágil de todo el saneamiento. El resto lo genera
// Prisma y se regenera solo si alguien toca el schema; éstos viven en un bloque
// de SQL escrito a mano al final del archivo, y el día que alguien regenere la
// baseline sin acordarse de ellos, la base sale sin sus invariantes y NADA se
// queja: las tablas están, las columnas están, la aplicación arranca. Se
// enteraría alguien meses después, con dos turnos abiertos para el mismo cajero.
//
// Por eso no alcanza con comprobar que el índice EXISTE: se comprueba también su
// PREDICADO, porque un índice parcial con el WHERE equivocado es exactamente tan
// inútil como no tenerlo, y se ve igual en una lista de nombres.
//
// ── DÓNDE CORRE ────────────────────────────────────────────────────────────
//
// Solo contra la base efímera de CI. La fábrica de `clientePrisma.mjs` en nivel
// LECTURA exige que la URL la haya puesto el operador; acá además todo lo que se
// hace son SELECT sobre los catálogos.

import { crearClientePrisma, LECTURA } from "../lib/clientePrisma.mjs";

const prisma = await crearClientePrisma({ nivel: LECTURA });

let pasadas = 0;
const fallas = [];

function ok(afirmacion, condicion, detalle = "") {
  if (condicion) {
    pasadas += 1;
    console.log(`  ✓ ${afirmacion}`);
  } else {
    fallas.push(`${afirmacion}${detalle ? ` — ${detalle}` : ""}`);
    console.log(`  ✗ ${afirmacion}${detalle ? ` — ${detalle}` : ""}`);
  }
}

function seccion(t) {
  console.log(`\n── ${t} ${"─".repeat(Math.max(0, 66 - t.length))}`);
}

/** La definición que Postgres reporta para un índice, o null si no existe. */
async function defDeIndice(nombre) {
  const filas = await prisma.$queryRaw`
    SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = ${nombre}
  `;
  return filas[0]?.indexdef ?? null;
}

// ═══════════════════════════════════════════════════════════════════════════
// LOS OCHO ÍNDICES PARCIALES
// ═══════════════════════════════════════════════════════════════════════════
//
// Cada uno con el PREDICADO exacto que tiene producción. Se compara normalizando
// espacios y nada más: el texto sale de `pg_get_indexdef`, que es el mismo
// generador en las dos bases, así que una diferencia real se ve.

const PARCIALES = [
  // La caja abierta es del OPERADOR cuando lo tiene, y de la cuenta cuando no.
  // Reemplazaron a "Turno_local_vendedor_abierto_key" en
  // 20261002120000_caja_por_operador. Las COLUMNAS también se comparan: un
  // índice por (localId, vendedorId) con el predicado del de operador volvería a
  // juntar en un cajón a dos operadores de la misma cuenta.
  {
    nombre: "Turno_local_operador_abierto_key",
    unico: true,
    sobre: `"Turno" USING btree ("localId", "operadorId")`,
    predicado: `WHERE ((cierre IS NULL) AND ("cierreEnPreparacionEn" IS NULL) AND ("operadorId" IS NOT NULL))`,
    regla: "una sola caja operativa por operador y local, con la cuenta que sea",
  },
  {
    nombre: "Turno_local_cuenta_sin_operador_abierto_key",
    unico: true,
    sobre: `"Turno" USING btree ("localId", "vendedorId")`,
    predicado: `WHERE ((cierre IS NULL) AND ("cierreEnPreparacionEn" IS NULL) AND ("operadorId" IS NULL))`,
    regla: "una sola caja operativa sin operador por cuenta y local",
  },
  {
    nombre: "CierrePreparacion_turno_vigente_key",
    unico: true,
    predicado: `WHERE (estado = ANY (ARRAY['PREPARANDO'::"EstadoCierrePreparacion", 'CONFIRMADO'::"EstadoCierrePreparacion"]))`,
    regla: "un solo cierre en preparación por turno",
  },
  {
    nombre: "RetiroPreparacion_turno_vigente_key",
    unico: true,
    predicado: `WHERE (estado = 'PREPARANDO'::"EstadoRetiroPreparacion")`,
    regla: "un solo retiro en preparación por turno",
  },
  {
    nombre: "CambioPendiente_turnoOrigen_vigente_key",
    unico: true,
    predicado: `WHERE (estado <> 'CANCELADO'::"EstadoCambioPendiente")`,
    regla: "un solo cambio pendiente vigente por turno de origen",
  },
  {
    nombre: "ComprobanteProveedor_identidad_key",
    unico: true,
    predicado: `WHERE (estado <> 'ANULADO'::"EstadoComprobante")`,
    regla: "identidad única del comprobante, ignorando los anulados",
  },
  {
    nombre: "importacion_archivo_unica",
    unico: true,
    predicado: `WHERE (estado = ANY (ARRAY['BORRADOR'::"EstadoImportacionLista", 'CONCILIADA'::"EstadoImportacionLista", 'PARCIALMENTE_APLICADA'::"EstadoImportacionLista"]))`,
    regla: "un archivo de lista no se importa dos veces mientras la importación vive",
  },
  {
    nombre: "ListaPrecio_default_unico_por_grupo",
    unico: true,
    predicado: `WHERE (("esDefault" = true) AND (activo = true))`,
    regla: "una sola lista de precios por defecto y activa por grupo",
  },
  {
    // Tesorería: una entrega de efectivo está en a lo sumo UNA verificación
    // vigente. `vigente` es copia del padre por FK compuesta con ON UPDATE
    // CASCADE (20261004120000_verificacion_efectivo).
    nombre: "VerificacionEfectivoEntrega_una_vigente_por_movimiento",
    unico: true,
    sobre: `"VerificacionEfectivoEntrega" USING btree ("cajaMovimientoId")`,
    predicado: `WHERE vigente`,
    regla: "una entrega de efectivo en a lo sumo una verificación vigente",
  },
  {
    nombre: "StockLocal_localId_limitesSinAjustar_idx",
    unico: false,
    predicado: `WHERE ("limitesConfiguradosAt" IS NULL)`,
    regla: "índice parcial de stock sin límites configurados",
  },
];

seccion("Los índices parciales que Prisma no expresa");

for (const idx of PARCIALES) {
  const def = await defDeIndice(idx.nombre);
  ok(`existe "${idx.nombre}" (${idx.regla})`, def != null, "no está en la base");
  if (!def) continue;

  const normal = def.replace(/\s+/g, " ").trim();
  if (idx.sobre) {
    ok(`  y está sobre las columnas correctas`, normal.includes(idx.sobre), `definición encontrada: ${normal}`);
  }
  ok(
    `  y su predicado es el de producción`,
    normal.includes(idx.predicado.replace(/\s+/g, " ").trim()),
    `definición encontrada: ${normal}`
  );
  ok(
    `  y ${idx.unico ? "ES único" : "NO es único"}`,
    normal.startsWith("CREATE UNIQUE INDEX") === idx.unico
  );
}

// El índice viejo por (localId, vendedorId) tiene que haberse ido: si quedara
// conviviendo con los nuevos, dos operadores de la misma cuenta seguirían sin
// poder abrir cada uno su caja, y todo lo de arriba estaría en verde.
ok(
  `ya no existe "Turno_local_vendedor_abierto_key" (la caja no es de la cuenta)`,
  (await defDeIndice("Turno_local_vendedor_abierto_key")) == null,
  "sigue en la base"
);

// ═══════════════════════════════════════════════════════════════════════════
// EL CHECK
// ═══════════════════════════════════════════════════════════════════════════

seccion("El CHECK de combos");

const checks = await prisma.$queryRaw`
  SELECT pg_get_constraintdef(oid) AS def
  FROM pg_constraint
  WHERE conname = 'ComboComponente_mismo_local_check'
`;
ok("existe ComboComponente_mismo_local_check", checks.length === 1);
ok(
  "  y exige que el combo y su componente sean del mismo local",
  (checks[0]?.def || "").replace(/\s+/g, " ").includes(`CHECK (("comboLocalId" = "componenteLocalId"))`),
  `definición: ${checks[0]?.def}`
);

// Y se EJERCE: una defensa que nunca se activa es una defensa que nadie sabe si
// corre. Se intenta violar el CHECK a propósito y se exige que Postgres lo
// rechace. Sin esto, un CHECK escrito con el predicado invertido pasaría las dos
// afirmaciones de arriba.
try {
  await prisma.$executeRawUnsafe(`
    INSERT INTO "ComboComponente"
      ("comboProductoLocalId","comboLocalId","componenteProductoLocalId","componenteLocalId","cantidad")
    VALUES (1, 1, 2, 999, 1)
  `);
  ok("el CHECK RECHAZA un componente de otro local", false, "la fila entró: el CHECK no está haciendo nada");
} catch (err) {
  const msg = String(err?.message || "");
  // Puede fallar por el CHECK o por la FK (no existen esos productos). Solo
  // cuenta si el motivo es el CHECK: una FK rechazando la fila no prueba nada
  // sobre la regla que se quiere comprobar.
  ok(
    "el CHECK RECHAZA un componente de otro local",
    msg.includes("ComboComponente_mismo_local_check"),
    `rechazó por otro motivo: ${msg.split("\n")[0]}`
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// LOS CUATRO ÍNDICES QUE AHORA SÍ DECLARA EL SCHEMA
// ═══════════════════════════════════════════════════════════════════════════

seccion("Los cuatro índices que se agregaron a schema.prisma");

for (const [nombre, sobre] of [
  ["ComprobanteLinea_codigoProveedor_idx", `"ComprobanteLinea" USING btree ("codigoProveedor")`],
  ["ComprobanteProveedor_grupoId_estado_createdAt_idx", `"ComprobanteProveedor" USING btree ("grupoId", estado, "createdAt")`],
  ["ImportacionListaFila_importacionId_resultadoInterpretacion_idx", `"ImportacionListaFila" USING btree ("importacionId", "resultadoInterpretacion")`],
  ["ProductoLocal_precioRevisadoAt_idx", `"ProductoLocal" USING btree ("precioRevisadoAt")`],
]) {
  const def = await defDeIndice(nombre);
  ok(`existe "${nombre}"`, def != null);
  if (def) ok(`  y sobre las columnas correctas`, def.replace(/\s+/g, " ").includes(sobre), def);
}

// ═══════════════════════════════════════════════════════════════════════════
// LOS TRES NOMBRES FÍSICOS RESUELTOS CON map:
// ═══════════════════════════════════════════════════════════════════════════

seccion("Los tres nombres físicos que ahora coinciden con producción");

for (const nombre of [
  "fila_unica_por_importacion",
  "codigo_interno_unico_por_proveedor",
  "ProductoCodigoProveedor_grupoId_proveedorId_descripcionNorma_id",
]) {
  ok(`el índice se llama "${nombre}", como en producción`, (await defDeIndice(nombre)) != null);
}

// Y los nombres por defecto que Prisma habría puesto NO tienen que estar: si
// están los dos, es que `map:` creó uno nuevo en vez de renombrar.
for (const viejo of [
  "ImportacionListaFila_importacionId_hojaNombre_filaExcel_key",
  "ProductoCodigoProveedor_grupoId_proveedorId_codigoInterno_key",
  "ProductoCodigoProveedor_grupoId_proveedorId_descripcionNorm_idx",
]) {
  ok(`y NO quedó además el nombre por defecto "${viejo}"`, (await defDeIndice(viejo)) == null);
}

// ═══════════════════════════════════════════════════════════════════════════
// LOS ENUMS
// ═══════════════════════════════════════════════════════════════════════════

seccion("Los enums: mismo conjunto de valores que el schema del repo");

// La diferencia aceptada es de ORDEN, no de contenido (`ALTER TYPE … ADD VALUE`
// agrega al final). Lo que sí tiene que valer: el CONJUNTO de cada enum es el
// que declara `prisma/schema.prisma` HOY.
//
// Hasta el 2026-12-06 esto era una lista fija con dos enums tal como estaban en
// producción el 2026-09-04: la migración que agregó ALIAS_CONFIRMADO a
// TipoCoincidenciaLista la dejó en rojo para siempre, y los otros 38 enums no
// los miraba nadie. Ahora se leen todos del schema: una migración nueva cambia
// los dos lados a la vez, y un valor que el schema declara y ninguna migración
// creó —o al revés— da rojo nombrando el enum.
const fsEnums = await import("node:fs");
const SCHEMA = fsEnums.readFileSync(new URL("../../prisma/schema.prisma", import.meta.url), "utf8");
const ESPERADOS = Object.fromEntries(
  [...SCHEMA.matchAll(/^enum\s+(\w+)\s*\{([\s\S]*?)^\}/gm)].map(([, tipo, cuerpo]) => [
    tipo,
    cuerpo
      .split("\n")
      .map((l) => l.replace(/\/\/.*$/, "").trim())
      .filter((l) => l && !l.startsWith("@@"))
      .map((l) => l.split(/\s+/)[0])
      .sort(),
  ])
);
ok("el schema declara enums (el lector los encontró)", Object.keys(ESPERADOS).length >= 40, `encontrados: ${Object.keys(ESPERADOS).length}`);

const filasEnums = await prisma.$queryRaw`
  SELECT t.typname AS tipo, e.enumlabel AS v FROM pg_type t
  JOIN pg_enum e ON e.enumtypid = t.oid
  JOIN pg_namespace n ON n.oid = t.typnamespace AND n.nspname = 'public'`;
const enLaBase = new Map();
for (const { tipo, v } of filasEnums) enLaBase.set(tipo, [...(enLaBase.get(tipo) ?? []), v]);

for (const [tipo, esperado] of Object.entries(ESPERADOS)) {
  const encontrados = (enLaBase.get(tipo) ?? []).sort();
  ok(
    `${tipo} tiene los ${esperado.length} valores del schema`,
    JSON.stringify(encontrados) === JSON.stringify(esperado),
    `en la base: ${encontrados.join(",") || "(no existe)"} · en el schema: ${esperado.join(",")}`
  );
}
const sobrantes = [...enLaBase.keys()].filter((t) => !Object.hasOwn(ESPERADOS, t));
ok("ningún enum de la base falta en el schema", sobrantes.length === 0, sobrantes.join(", "));

// ═══════════════════════════════════════════════════════════════════════════
// EL LIBRO DE STOCK: TRIGGERS Y FUNCIONES QUE PRISMA NO VE
// ═══════════════════════════════════════════════════════════════════════════
//
// Son objetos de la misma familia que los de arriba: viven en SQL escrito a mano
// —la migración `20260927120000_libro_stock`— y `migrate diff` no los ve, así
// que una base construida sin ellos pasaría el chequeo de deriva en verde. Sin el
// trigger de StockLocal el libro deja de capturar y nada se queja; sin los de
// inmutabilidad, la historia se puede reescribir.
//
// Se comprueba la existencia, que estén HABILITADOS y sobre qué eventos: un
// trigger que ve solo UPDATE se lee igual en una lista de nombres.

seccion("El libro de stock: triggers y funciones");

const { TRIGGERS_OBLIGATORIOS } = await import("../../lib/stock/libro/libroStock.js");

// tgtype es una máscara: 1 fila, 2 BEFORE, 4 INSERT, 8 DELETE, 16 UPDATE.
const EVENTOS_ESPERADOS = {
  StockLocal_libro: { fila: true, antes: false, eventos: ["INSERT", "DELETE", "UPDATE"] },
  ProductoBase_libro_reinterpretacion: { fila: true, antes: false, eventos: ["UPDATE"] },
  Local_libro_reinterpretacion: { fila: true, antes: false, eventos: ["UPDATE"] },
  MovimientoStock_inmutable: { fila: true, antes: true, eventos: ["DELETE", "UPDATE"] },
  ReinterpretacionDeStock_inmutable: { fila: true, antes: true, eventos: ["DELETE", "UPDATE"] },
};

for (const { tabla, nombre } of TRIGGERS_OBLIGATORIOS) {
  const filas = await prisma.$queryRaw`
    SELECT t.tgtype::int AS tipo, t.tgenabled AS estado
    FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
    WHERE c.relname = ${tabla} AND t.tgname = ${nombre} AND NOT t.tgisinternal
  `;
  const t = filas[0];
  const esperado = EVENTOS_ESPERADOS[nombre];
  const eventos = t
    ? [["INSERT", 4], ["DELETE", 8], ["UPDATE", 16]].filter(([, bit]) => t.tipo & bit).map(([e]) => e)
    : [];
  ok(
    `"${nombre}" sobre "${tabla}": habilitado, ${esperado.antes ? "BEFORE" : "AFTER"} de fila, en ${esperado.eventos.join("/")}`,
    Boolean(t) &&
      t.estado !== "D" &&
      Boolean(t.tipo & 1) === esperado.fila &&
      Boolean(t.tipo & 2) === esperado.antes &&
      JSON.stringify(eventos) === JSON.stringify(esperado.eventos),
    t ? `tipo ${t.tipo}, estado ${t.estado}, eventos ${eventos.join("/")}` : "no existe"
  );
}

const funcionesDelLibro = [
  "libro_stock_instante",
  "libro_stock_dia",
  "libro_stock_origen",
  "libro_stock_origen_ref",
  "libro_stock_registrar",
  "libro_stock_reinterpretacion",
  "libro_stock_reinterpretacion_producto",
  "libro_stock_reinterpretacion_local",
  "libro_stock_inmutable",
];
const presentes = (
  await prisma.$queryRaw`SELECT proname FROM pg_proc WHERE proname LIKE 'libro_stock%'`
).map((f) => f.proname);
ok(
  `las ${funcionesDelLibro.length} funciones del libro existen`,
  funcionesDelLibro.every((f) => presentes.includes(f)),
  `faltan: ${funcionesDelLibro.filter((f) => !presentes.includes(f)).join(", ")}`
);

// ═══════════════════════════════════════════════════════════════════════════
// LA FORMA GENERAL
// ═══════════════════════════════════════════════════════════════════════════

seccion("La forma general");

const [{ n: tablas }] = await prisma.$queryRaw`
  SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='public' AND tablename <> '_prisma_migrations'
`;
const [{ n: columnas }] = await prisma.$queryRaw`
  SELECT count(*)::int AS n FROM information_schema.columns
  WHERE table_schema='public' AND table_name <> '_prisma_migrations'
`;
const [{ n: indices }] = await prisma.$queryRaw`
  SELECT count(*)::int AS n FROM pg_indexes WHERE schemaname='public' AND tablename <> '_prisma_migrations'
`;

console.log(`   tablas ${tablas} · columnas ${columnas} · índices ${indices}`);

// ── POR QUÉ ACÁ NO HAY NÚMEROS EXACTOS ────────────────────────────────────
//
// Este archivo tenía tres afirmaciones fijas —61 tablas, 890 columnas, 277
// índices—, que son los totales de producción al 2026-09-04. Estaban bien
// mientras el único consumidor era la rama del saneamiento.
//
// En cualquier rama con una migración nueva son falsos POR DISEÑO: la rama de
// Ofertas agrega cuatro tablas, y tiene que agregarlas. Dejarlos habría
// convertido este candado en uno que se pone rojo cada vez que alguien hace su
// trabajo, y a la tercera vez se ignora el archivo entero — incluidas las 43
// afirmaciones de arriba, que son las que de verdad cuidan algo.
//
// La igualdad exacta, objeto por objeto, vive en `comparar-con-produccion.mjs`:
// desde el 2026-12-06 compara la base construida contra el schema vigente del
// repo con `prisma migrate diff`, no contra la foto de producción de septiembre
// (`docs/deploy/estructura-produccion/`, que queda como constancia del squash).
//
// Lo que sí se afirma acá es un piso que ninguna migración puede cruzar hacia
// abajo: una rama puede AGREGAR estructura, nunca perder la que ya existía.
ok(`al menos las 61 tablas de producción`, tablas >= 61, `hay ${tablas}`);
ok(`al menos las 890 columnas de producción`, columnas >= 890, `hay ${columnas}`);
ok(`al menos los 277 índices de producción`, indices >= 277, `hay ${indices}`);

// ═══════════════════════════════════════════════════════════════════════════

await prisma.$disconnect();

console.log(`\n${"═".repeat(72)}`);
console.log(`Afirmaciones que pasaron: ${pasadas}`);
console.log(`Afirmaciones que fallaron: ${fallas.length}`);
if (fallas.length > 0) {
  console.log("");
  for (const f of fallas) console.log(`  ✗ ${f}`);
  process.exit(1);
}
