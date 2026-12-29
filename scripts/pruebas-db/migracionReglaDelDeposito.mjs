// LA MIGRACIÓN QUE PONE AL DÍA LOS COSTOS DE LOS LOCALES Y DICE CUÁLES SIGUEN AL
// DEPÓSITO, CONTRA POSTGRES (2026-12-29).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- migracionReglaDelDeposito
//
// Corre el archivo de la migración, leído del disco, sobre filas como las que
// dejaba el código anterior. La historia de precios la escriben los triggers, con
// el origen que declara cada camino.
//
// Lo que tiene que salir bien, además de cada caso: que ningún precio cambie, que
// no toque lo que no le corresponde, y que la segunda corrida no haga nada.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });

const fs = await import("node:fs");
const path = await import("node:path");
const { fileURLToPath } = await import("node:url");
const { ORIGEN_PRECIO, declararContextoDePrecio } = await import("../../lib/precios/contextoDePrecio.js");

const NOMBRE = "20261229150000_regla_del_deposito";
const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SQL = fs.readFileSync(path.join(RAIZ, "prisma/migrations", NOMBRE, "migration.sql"), "utf8");
/** Como la corre Prisma: el archivo entero, en una sola transacción. */
const migrar = () => c.$transaction((tx) => tx.$executeRawUnsafe(SQL), { timeout: 60000 });

let pasadas = 0;
const fallas = [];
const seccion = (t) => console.log(`\n── ${t}`);
function ok(t, cond, d = "falló") {
  if (cond) { pasadas += 1; console.log(`  ✓ ${t}`); }
  else { fallas.push(`${t} — ${d}`); console.log(`  ✗ ${t} — ${d}`); }
}
const json = (x) => JSON.stringify(x, (k, v) => (typeof v === "bigint" ? String(v) : v));
const igual = (t, o, e) => ok(t, json(o) === json(e), `esperado ${json(e)}, obtenido ${json(o)}`);
const n = (v) => (v === null || v === undefined ? null : Number(v));

const marca = `ci-regla-${Date.now()}`;

try {
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  const [local, otro] = await Promise.all(["local", "otro"].map((t) => c.local.create({ data: { nombre: `${marca}-${t}`, es_deposito: false } })));
  for (const l of [local, otro]) await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: l.id } });

  const FICHA = { precio_costo: 1000, precio_venta: 1400, margen: 40, redondeo_100: true, unidad_medida: "unidad", activo: true };
  const RECARGO = (pesos) => ({ reglaPrecio: "RECARGO_FIJO_UNIDAD", recargoFijoUnidad: pesos });
  let numero = 0;
  /** Un producto con la fila del depósito y la del local. `origen`: quién da de alta la del local. */
  async function producto({ ficha = {}, deposito = {}, fila = {}, origen = null } = {}) {
    const base = await c.productoBase.create({
      data: { grupoId: grupo.id, creadoEnLocalId: dep.id, nombre: `${marca}-${(numero += 1)}`, ...FICHA, ...ficha },
    });
    const { precio_costo, precio_venta, margen } = base;
    if (deposito) await c.productoLocal.create({ data: { localId: dep.id, baseId: base.id, precio_costo, precio_venta, margen, ...deposito } });
    const pl = await c.$transaction(async (tx) => {
      if (origen) await declararContextoDePrecio(tx, { origen });
      return tx.productoLocal.create({ data: { localId: local.id, baseId: base.id, precio_costo, precio_venta, ...fila } });
    });
    return { baseId: base.id, id: pl.id };
  }
  /** Una escritura sobre la fila del local, con el origen que declaraba su camino. */
  const escribir = (p, data, origen, operacion = null) =>
    c.$transaction(async (tx) => {
      if (origen) await declararContextoDePrecio(tx, { origen, operacion });
      await tx.productoLocal.update({ where: { id: p.id }, data });
    });
  /** La masiva de antes: cambiaba el precio y no guardaba el %. */
  async function masiva(p, data, enLocal) {
    const id = `${Date.now()}${(numero += 1)}`;
    await escribir(p, data, ORIGEN_PRECIO.MASIVO, `masivo:${id}`);
    await c.auditoriaBitacora.create({
      data: { accion: "precios.aplicar_masivo", entidad: "Actualización de precios", entidadId: id, localId: enLocal.id, grupoId: grupo.id },
    });
  }

  const { PANTALLA, MCP, RECALCULO_MARGEN, LISTA_PROVEEDOR } = ORIGEN_PRECIO;
  // `espera`: el costo y el % con que queda la fila del local. Null = sigue al depósito.
  const casos = [];
  const caso = async (titulo, espera, siembra, despues = null) => {
    const p = await producto(siembra);
    if (despues) await despues(p);
    casos.push({ titulo, espera, ...p });
  };

  // a. El costo.
  await caso("un costo viejo pasa al de la ficha", [1000, 30], { fila: { precio_costo: 800, margen: 30 } });
  await caso("con la ficha en cero, el costo queda", [800, 30], { ficha: { precio_costo: 0 }, fila: { precio_costo: 800, margen: 30 } });
  await caso("si el depósito no coincide con la ficha, el costo queda", [800, 30], { deposito: { precio_costo: 950 }, fila: { precio_costo: 800, margen: 30 } });
  await caso("el que hereda el costo lo sigue heredando", [null, 30], { fila: { precio_costo: null, margen: 30 } });
  await caso("un producto sin creador es del depósito", [1000, null], { ficha: { creadoEnLocalId: null }, fila: { precio_costo: 800, margen: 40 } });

  // b. La regla.
  await caso("el % copiado de la ficha: sigue al depósito", [1000, null], { fila: { margen: 40 } });
  await caso("aunque la fila la haya creado la pantalla", [1000, null], { fila: { margen: 40 }, origen: PANTALLA });
  await caso("aunque su precio esté viejo, si no lo puso a mano", [1000, null], { fila: { margen: 40, precio_venta: 1250 } });
  await caso("un % distinto es del local", [1000, 30], { fila: { margen: 30 } });
  await caso("un 0 % cargado también", [1000, 0], { fila: { margen: 0 } });
  await caso("un % puesto en la pantalla es del local aunque sea igual", [1000, 40], { fila: { margen: 30 } }, (p) => escribir(p, { margen: 40 }, PANTALLA));
  await caso("y uno puesto por el chat", [1000, 40], { fila: { margen: 30 } }, (p) => escribir(p, { margen: 40 }, MCP));
  await caso("uno que escribió una migración no cuenta", [1000, null], { fila: { margen: 30 } }, (p) => escribir(p, { margen: 40 }, null));
  await caso("un precio puesto a mano en la pantalla deja su %", [1000, 70], { fila: { margen: 40 } }, (p) => escribir(p, { precio_venta: 1700 }, PANTALLA));
  await caso("también si no tenía %", [1000, 70], {}, (p) => escribir(p, { precio_venta: 1700 }, MCP));
  await caso("y con el costo que se pone al día", [1000, 70], { fila: { precio_costo: 800, margen: 40 } }, (p) => escribir(p, { precio_venta: 1700 }, PANTALLA));
  await caso("un precio puesto por una masiva de ese local, también", [1000, 60], { fila: { margen: 40 } }, (p) => masiva(p, { precio_venta: 1600 }, local));
  await caso("por una masiva del depósito, no", [1000, null], { fila: { margen: 40 } }, (p) => masiva(p, { precio_venta: 1600 }, dep));
  await caso("ni por una de otro local", [1000, null], { fila: { margen: 40 } }, (p) => masiva(p, { precio_venta: 1600 }, otro));
  await caso("a mano, pero es el que da su regla: sigue", [1000, null], { fila: { margen: 40, precio_venta: 1300 } }, (p) => escribir(p, { precio_venta: 1400 }, PANTALLA));
  await caso("a mano, y después lo cambió una lista: sigue", [1000, null], { fila: { margen: 40 } }, async (p) => {
    await escribir(p, { precio_venta: 1700 }, PANTALLA);
    await escribir(p, { precio_venta: 1800 }, LISTA_PROVEEDOR);
  });
  await caso("o la propagación del depósito", [1000, null], {}, async (p) => {
    await escribir(p, { precio_venta: 1700 }, PANTALLA);
    await escribir(p, { precio_venta: 1400 }, RECALCULO_MARGEN);
  });
  await caso("un recargo propio queda, y su costo se pone al día", [1000, 12, 300], { fila: { precio_costo: 800, margen: 12, ...RECARGO(300) } });
  await caso("con el depósito en recargo, el que no tenía % guarda el de la ficha", [1000, 40, null], { deposito: RECARGO(500) });
  await caso("y el que lo tenía lo conserva", [1000, 40, null], { deposito: RECARGO(500), fila: { margen: 40 } });
  await caso("sin % en la ficha ni en el local: sigue", [1000, null], { ficha: { margen: null } });
  await caso("con el depósito en recargo y sin % en la ficha: ninguno, que no recalcula nada", [1000, 0], { ficha: { margen: null }, deposito: RECARGO(500) });

  // Lo que no toca: cada uno con un costo distinto y el mismo % que la ficha.
  const viejo = { fila: { precio_costo: 800, margen: 40 } };
  const ajenos = [
    await producto({ ficha: { es_combo: true }, ...viejo }),
    await producto({ ficha: { modalidad: "IMPORTE_VARIABLE" }, ...viejo }),
    await producto({ ficha: { creadoEnLocalId: local.id }, deposito: null, ...viejo }),
    await producto({ ficha: { creadoEnLocalId: otro.id }, deposito: null, ...viejo }),
  ].map((p) => p.baseId);

  /** Todas las filas y las fichas; `sin` son las columnas que no se comparan. */
  const foto = async (tabla, sin = [], donde = {}) =>
    (await c[tabla].findMany({ where: donde, orderBy: { id: "asc" } })).map((f) => Object.fromEntries(Object.entries(f).filter(([k]) => !sin.includes(k))));
  const LO_QUE_ESCRIBE = ["precio_costo", "margen", "updatedAt"];
  const todo = () => Promise.all([
    foto("productoBase"),
    foto("productoLocal", LO_QUE_ESCRIBE),
    foto("productoLocal", [], { OR: [{ localId: dep.id }, { baseId: { in: ajenos } }] }),
  ]);
  const antes = await todo();

  seccion("Si un precio cambiara, falla y no deja nada escrito");
  {
    const filas = await foto("productoLocal");
    await c.$executeRawUnsafe(`CREATE FUNCTION ci_mueve_un_precio() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN NEW."precio_venta" := NEW."precio_venta" + 1; RETURN NEW; END $f$`);
    await c.$executeRawUnsafe(`CREATE TRIGGER ci_mueve_un_precio BEFORE UPDATE ON "ProductoLocal" FOR EACH ROW EXECUTE FUNCTION ci_mueve_un_precio()`);
    const error = await migrar().then(() => null, (e) => e.message);
    await c.$executeRawUnsafe(`DROP TRIGGER ci_mueve_un_precio ON "ProductoLocal"`);
    await c.$executeRawUnsafe(`DROP FUNCTION ci_mueve_un_precio()`);
    ok("falla diciendo por qué", /cambiaron el precio, el recargo o la revisión de \d+ ubicaciones/.test(error ?? ""), String(error).slice(0, 300));
    igual("y no queda nada escrito", await foto("productoLocal"), filas);
  }

  seccion("Cada fila de un local");
  await migrar();
  for (const { titulo, espera, id } of casos) {
    const f = await c.productoLocal.findUnique({ where: { id } });
    const obtenido = [n(f.precio_costo), n(f.margen)];
    igual(titulo, espera.length === 3 ? [...obtenido, n(f.recargoFijoUnidad)] : obtenido, espera);
  }

  seccion("Lo que no cambia");
  const despues = await todo();
  igual("ninguna ficha", despues[0], antes[0]);
  igual("ningún precio, recargo, regla ni fecha de revisión", despues[1], antes[1]);
  igual("las filas del depósito, los combos, los servicios y los productos de un local, idénticos", despues[2], antes[2]);

  seccion("Los dos libros y el informe");
  const origenes = async (tabla) => [...new Set((await c[tabla].findMany({ where: { origen: "REGLA_DEL_DEPOSITO" } })).map((v) => `${v.localId}`))];
  igual("el origen queda declarado en el del costo y en el del precio", [await origenes("costoUbicacionVersion"), await origenes("precioVentaVersion")], [[`${local.id}`], [`${local.id}`]]);
  const informe = () => c.auditoriaBitacora.findMany({ where: { accion: "precios.regla_del_deposito" }, orderBy: { id: "asc" } });
  const [fila, ...mas] = await informe();
  const siguen = casos.filter(({ espera }) => espera[1] === null).length;
  igual("una fila por local en la Bitácora: costos, los que siguen y los propios", [
    fila?.localId, fila?.origen, fila?.cambios?.[0]?.campos.map((x) => x.despues), mas.length,
  ], [local.id, "MIGRACION", ["4", String(siguen), String(casos.length - siguen)], 0]);

  seccion("Correrla de nuevo no hace nada");
  const filas = await foto("productoLocal");
  const versiones = () => Promise.all([c.costoUbicacionVersion.count(), c.precioVentaVersion.count(), c.costoBaseVersion.count()]);
  const contadas = await versiones();
  await migrar();
  igual("ninguna fila, tampoco su fecha de actualización", await foto("productoLocal"), filas);
  igual("ninguna versión en los libros ni en la Bitácora", [await versiones(), (await informe()).length], [contadas, 1]);
} catch (e) {
  fallas.push(`excepción: ${e?.stack ?? e}`);
  console.log(`  ✗ excepción: ${e?.message ?? e}`);
} finally {
  await c.$disconnect();
}

console.log(`\n${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const f of fallas) console.log(`  ✗ ${f}`);
  process.exit(1);
}
