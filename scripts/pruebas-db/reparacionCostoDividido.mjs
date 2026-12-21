// LA REPARACIÓN DEL COSTO DIVIDIDO POR EL PACK Y SU REVERSIÓN, CONTRA POSTGRES (INC-0016).
//
//   npm run test:db -- reparacionCostoDividido
//
// La migración se arma con datos que solo están en la base a reparar, y decide
// en SQL al aplicarse: ni el build ni un candado de funciones puras la prueban
// (CLAUDE.md, regla 2). Acá se corre de punta a punta: el generador como se
// corre en el servidor (proceso aparte, cliente en LECTURA), el SQL que escribe
// aplicado contra la base, dos veces, y la reversión.
//
// ── DE DÓNDE SALE EL ESTADO ROTO ──────────────────────────────────────────
//
// La venta interna, el remito y la corrección los escriben las rutas de la
// aplicación (`lib/ventaInternaConRecepcion.mjs`). Lo que ya no se puede
// producir por la aplicación es el defecto: el código que lo escribía se
// arregló en `5f37cd8`. Así que los renglones se llevan al estado en que los
// dejaba la división vieja —el costo por unidad física `precioCosto ÷ factor`
// (`git show 94c0c45:lib/transferencias/correccionEconomica.js`)— con su misma
// cuenta, y ANTES de seguir se afirma que ese estado es el de producción: Coca
// a 625 por unidad con 50.000 de ganancia, Aceite a 251,11 con 31.640,03, el
// Agua suelta a 166,67 y el bulto del Agua a 1.000, que son los números que dio
// la división vieja corrida de verdad por estas mismas rutas (contraprueba de
// `costoCorreccionRecepcion.mjs`). Si la cuenta de abajo no reprodujera eso,
// esta prueba se cae en la siembra, no en la reparación.
//
// ── EL COSTO DEL DÍA DE LA VENTA, NO EL DE HOY ────────────────────────────
//
// Las ventas quedan de anteayer y la Coca sube ayer a $ 24.000 el pack: el
// libro la da a 3.750 la unidad el día de la venta y a 4.000 hoy (el costo de
// un día es el vigente a sus 00:00). Una reparación que tomara el costo de hoy
// escribiría 4.000.
//
// ── LOS DÍAS SIN LIBRO ────────────────────────────────────────────────────
//
// Dos ventas internas de 40 días atrás, donde el libro no tiene costo: una al
// costo (COSTO_PURO), que se repara con el precio cobrado, y una con margen
// vendida al mismo precio que el costo, que tiene la firma contra el precio y
// queda "sin fuente de costo, no reparado" solo por no ser una venta al costo.
//
// Contrapruebas hechas al escribirlo, cada una en rojo donde se dice:
//   · aceptar cualquier tipo de precio en los días sin libro → "ninguno de la
//     de septiembre con margen" (y el SQL aborta solo, por su guarda);
//   · sacar del SQL la exigencia de COSTO_PURO → "aborta: sin fuente de costo";
//   · contar mal una fuente en la auditoría → "la auditoría da los números";
//   · tomar el costo de hoy del libro en vez del día de la venta → "Coca: 3.750";
//   · sacar el aborto por venta comercial del SQL → "el SQL aborta";
//   · sacar la guarda del "antes" → la sección "La segunda corrida no cambia
//     nada" (la segunda pasada choca con las filas ya escritas).

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
const { sembrarDepositoYMini } = await import("./lib/ventaInternaConRecepcion.mjs");
const { armarMigracionDeLaReparacion, REVERSION_SQL, ACCION_REPARAR, ACCION_REVERTIR } = await import("../correcciones/reparacionCostoDividido.mjs");
const { FUENTE_DEL_COSTO } = await import("../../lib/anomalias/fuenteDelCosto.js");
const { spawnSync } = await import("node:child_process");
const fs = await import("node:fs");
const os = await import("node:os");
const path = await import("node:path");

// ═══════════════════════════════════════════════════════════════════════════
// ARNÉS
// ═══════════════════════════════════════════════════════════════════════════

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
const costoPorUnidadDeStock = (d) => r2((n(d.precioCosto) * n(d.cantidad)) / n(d.cantidadStock));
const costosPorUnidad = (filas) => [...new Set(filas.filter((d) => n(d.cantidadStock) > 0).map(costoPorUnidadDeStock))];
const suma = (filas, campo) => r2(filas.reduce((a, d) => a + n(d[campo]), 0));

const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), "reparacion-costo-"));
/** El generador como se corre en el servidor: otro proceso, cliente en LECTURA. */
function generar(nombre) {
  const destino = path.join(carpeta, nombre);
  const r = spawnSync(process.execPath, ["--import", "./scripts/alias-loader.mjs", "scripts/correcciones/generarReparacionCostoDividido.mjs", "--migracion", destino], {
    // Sin la marca del cargador de alias: la heredaría y no se registraría en
    // el hijo, y los "@/…" no resolverían.
    env: { ...process.env, __ERPAZUL_ALIAS_LOADER__: "" }, encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
  });
  const archivo = path.join(destino, "migration.sql");
  return { status: r.status, salida: `${r.stdout}${r.stderr}`, sql: fs.existsSync(archivo) ? fs.readFileSync(archivo, "utf8") : null };
}

const marca = `ci-reparacion-${Date.now()}`;

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra: venta interna recibida con diferencias, y una comercial");
  // ═════════════════════════════════════════════════════════════════════════
  const S = await sembrarDepositoYMini(c, { marca, requerir });
  const { dep, cliente, linea, vender } = S;
  const { coca, aceite, agua, queso, salame, cif } = S.productos;

  const interna = await vender("interna", [
    linea(coca, "COCA COLA 1,5 L", 3750, 16, 3750, "UNIDAD_REMANENTE"),
    linea(aceite, "ACEITE COCINERO 900 ML X15", 3766.67, 9, 3766.67, "UNIDAD_REMANENTE"),
    linea(agua, "AGUA 2 L X6", 6000, 2, 6000),
    linea(agua, "AGUA 2 L X6", 1000, 3, 1000, "UNIDAD_REMANENTE"),
    linea(queso, "QUESO CREMOSO", 6500, 0.235, 6500),
    linea(salame, "SALAME MILAN PIEZA", 12000, 2, 12000),
    linea(cif, "CIF LIMA 300ml", 1832.67, 5, 1832.67),
  ], cliente.id);
  requerir("la venta interna se registra", interna.status === 200 && interna.ok === true, json(interna).slice(0, 400));
  const ventaInterna = await c.venta.findFirst({ where: { localId: dep.id, clienteId: cliente.id }, orderBy: { id: "desc" }, select: { id: true } });
  const transf = await S.transferenciaDe(ventaInterna.id);
  requerir("y crea su transferencia", !!transf, "sin transferencia");
  await S.recibirConFaltante(transf, cif);

  const comercial = await vender("comercial", [
    linea(coca, "COCA COLA 1,5 L", 4500, 4, 3750, "UNIDAD_REMANENTE", null),
    linea(aceite, "ACEITE COCINERO 900 ML X15", 67800, 1, 56500, "NORMAL", null),
  ], null);
  requerir("la venta comercial se registra", comercial.status === 200 && comercial.ok === true, json(comercial).slice(0, 400));
  const ventaComercial = await c.venta.findFirst({ where: { localId: dep.id, clienteId: null }, orderBy: { id: "desc" }, select: { id: true } });
  const ventas = [ventaInterna.id, ventaComercial.id];

  // ── Las ventas pasan a anteayer y la Coca sube ayer ──────────────────────
  // El costo de un día del libro es el vigente a sus 00:00, y un cambio de
  // ficha entra al día siguiente (`costoCongeladoPorDia`). Para que el costo de
  // HOY del libro sea otro que el del día de la venta, la venta tiene que ser
  // de anteayer y el cambio de ayer: se corre todo un día atrás, se sube la
  // Coca, y se corre todo otro día. Con los triggers de inmutabilidad apagados
  // solo en esta copia descartable.
  const unDiaAtras = async () => {
    const [{ corte }] = await c.$queryRaw`SELECT (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3)::text AS "corte"`;
    for (const t of ["MovimientoStock", "ReinterpretacionDeStock", "CostoBaseVersion", "CostoUbicacionVersion", "LibroCostoActivacion", "PrecioVentaVersion"]) {
      await c.$executeRawUnsafe(`ALTER TABLE "${t}" DISABLE TRIGGER "${t}_inmutable"`);
      await c.$executeRawUnsafe(
        `UPDATE "${t}" SET "instante" = "instante" - interval '1 day', "dia" = "libro_stock_dia"("instante" - interval '1 day') WHERE "instante" <= '${corte}'`
      );
      await c.$executeRawUnsafe(`ALTER TABLE "${t}" ENABLE TRIGGER "${t}_inmutable"`);
    }
    await c.$executeRawUnsafe(`UPDATE "Venta" SET "fecha" = "fecha" - interval '1 day' WHERE "id" IN (${ventas.join(", ")})`);
  };
  await unDiaAtras();
  await c.productoBase.update({ where: { id: coca.baseId }, data: { precio_costo: 24000 } });
  await unDiaAtras();
  // ── Septiembre: dos ventas internas de antes del Libro de Costos ─────────
  // Una al costo (COSTO_PURO, la lista del cliente) y una con margen (la lista
  // del cliente cambia a una de 20 % solo para esa venta). La segunda se vende
  // AL MISMO PRECIO que el costo a propósito: así, una vez rota, tiene la firma
  // contra el precio y lo único que la deja afuera es no ser una venta al
  // costo. Después de vendidas y recibidas, su fecha pasa a 40 días atrás,
  // donde el libro no tiene costo.
  const ventaDeSeptiembre = async (txn, listaId = S.lista.id) => {
    const r = await vender(txn, [
      linea(coca, "COCA COLA 1,5 L", 3750, 16, 3750, "UNIDAD_REMANENTE", listaId),
      linea(cif, "CIF LIMA 300ml", 1832.67, 5, 1832.67, "NORMAL", listaId),
    ], cliente.id);
    requerir(`la venta ${txn} se registra`, r.status === 200 && r.ok === true, json(r).slice(0, 400));
    const v = await c.venta.findFirst({ where: { localId: dep.id, clienteId: cliente.id }, orderBy: { id: "desc" }, select: { id: true } });
    const t = await S.transferenciaDe(v.id);
    requerir(`y su transferencia (${txn})`, !!t, "sin transferencia");
    await S.recibirConFaltante(t, cif);
    return v;
  };
  // En septiembre la Coca costaba 22.500 el bulto (3.750 la unidad). Desde
  // AUD-56 (2026-12-21) el costo del renglón lo pone el servidor desde la ficha
  // y no el que manda el POS, así que la ficha se pone en ese costo mientras se
  // venden y vuelve a 24.000 después: la venta congela 3.750 como entonces.
  await c.productoBase.update({ where: { id: coca.baseId }, data: { precio_costo: 22500 } });
  const alCosto = await ventaDeSeptiembre("septiembre-al-costo");
  const conMargen = await c.listaPrecio.create({ data: { grupoId: S.grupo.id, nombre: `${marca}-margen`, tipoBase: "COSTO", margenPorcentaje: 20 } });
  await c.cliente.update({ where: { id: cliente.id }, data: { listaPrecioId: conMargen.id } });
  const noAlCosto = await ventaDeSeptiembre("septiembre-con-margen", conMargen.id);
  await c.cliente.update({ where: { id: cliente.id }, data: { listaPrecioId: S.lista.id } });
  await c.productoBase.update({ where: { id: coca.baseId }, data: { precio_costo: 24000 } });
  const tipos = await c.ventaDetalle.findMany({ where: { ventaId: { in: [alCosto.id, noAlCosto.id] }, productoBaseId: coca.baseId }, select: { ventaId: true, tipoPrecioAplicado: true } });
  igual("la de septiembre al costo es COSTO_PURO y la otra no",
    [...new Set(tipos.filter((x) => x.ventaId === alCosto.id).map((x) => x.tipoPrecioAplicado))].concat([...new Set(tipos.filter((x) => x.ventaId === noAlCosto.id).map((x) => x.tipoPrecioAplicado))]),
    ["COSTO_PURO", "COSTO_MAS_MARGEN"]);
  await c.$executeRawUnsafe(`UPDATE "Venta" SET "fecha" = "fecha" - interval '40 days' WHERE "id" IN (${alCosto.id}, ${noAlCosto.id})`);
  ventas.push(alCosto.id, noAlCosto.id);

  // Lo que dice el libro, con el mismo contexto que la selección.
  const { contextoDeAnomalias, hoyParaAnomalias } = await import("../../lib/anomalias/contexto.js");
  const { ubicacionesPorId } = await import("../../lib/anomalias/chequeos.js");
  const { UMBRALES } = await import("../../lib/anomalias/umbrales.js");
  const hoy = await hoyParaAnomalias(c);
  const [{ diaVenta }] = await c.$queryRaw`SELECT to_char("libro_stock_dia"(v."fecha"), 'YYYY-MM-DD') AS "diaVenta" FROM "Venta" v WHERE v."id" = ${ventaInterna.id}`;
  const [uDep] = await ubicacionesPorId(c, [dep.id]);
  const ctxLibro = contextoDeAnomalias(c, { ubicaciones: [uDep], desde: diaVenta, hasta: hoy, hoy, umbrales: UMBRALES });
  const libroCoca = await ctxLibro.costosPorDia(uDep, coca.productoLocalId);
  igual("el libro: la Coca a 3.750 el día de la venta y a 4.000 hoy", [libroCoca.get(diaVenta)?.costo, libroCoca.get(hoy)?.costo], [3750, 4000]);
  const [{ diaSeptiembre }] = await c.$queryRaw`SELECT to_char("libro_stock_dia"(v."fecha"), 'YYYY-MM-DD') AS "diaSeptiembre" FROM "Venta" v WHERE v."id" = ${alCosto.id}`;
  const ctxSeptiembre = contextoDeAnomalias(c, { ubicaciones: [uDep], desde: diaSeptiembre, hasta: hoy, hoy, umbrales: UMBRALES });
  igual("y el día de las de septiembre no tiene costo en el libro", (await ctxSeptiembre.costosPorDia(uDep, coca.productoLocalId)).get(diaSeptiembre)?.costo ?? null, null);

  const detalles = (ventaId) =>
    c.ventaDetalle.findMany({
      where: { ventaId },
      orderBy: { id: "asc" },
      select: { id: true, productoBaseId: true, cantidad: true, cantidadStock: true, precio: true, precioCosto: true, subtotal: true, ganancia: true },
    });
  const deProducto = (filas, p) => filas.filter((d) => d.productoBaseId === p.baseId);
  const cabecera = (id) =>
    c.venta.findUnique({ where: { id }, select: { total: true, subtotal: true, netoRecibido: true, costoTotal: true, gananciaBruta: true, gananciaNeta: true, version: true, corregida: true } });
  /** Todo lo que la reparación NO puede tocar, más lo que sí, para comparar enteros. */
  const estado = async () => ({
    detalles: await c.ventaDetalle.findMany({ where: { ventaId: { in: ventas } }, orderBy: { id: "asc" } }),
    ventas: await c.venta.findMany({ where: { id: { in: ventas } }, orderBy: { id: "asc" }, select: { id: true, total: true, subtotal: true, netoRecibido: true, costoTotal: true, gananciaBruta: true, gananciaNeta: true, version: true, corregida: true, anuladaEn: true } }),
    stock: await c.stockLocal.findMany({ where: { localId: { in: [dep.id, S.local.id] } }, orderBy: [{ localId: "asc" }, { productoId: "asc" }], select: { localId: true, productoId: true, cantidad: true } }),
    transferencia: await c.transferencia.findUnique({ where: { id: transf.id }, include: { detalle: { orderBy: { id: "asc" } } } }),
    pagos: await c.ventaPago.findMany({ where: { ventaId: { in: ventas } }, orderBy: { id: "asc" } }),
    fichas: await c.productoBase.findMany({ where: { id: { in: Object.values(S.productos).map((p) => p.baseId) } }, orderBy: { id: "asc" } }),
    correcciones: await c.ventaCorreccion.count({ where: { ventaId: { in: ventas } } }),
    caja: await c.cajaMovimiento.count(),
  });
  const reparacion = () => c.reparacionCostoVenta.findMany({ orderBy: { id: "asc" } });
  const bitacora = (accion) => c.auditoriaBitacora.findMany({ where: { accion }, orderBy: { id: "asc" } });

  // ═════════════════════════════════════════════════════════════════════════
  seccion("Con los renglones bien, el generador no escribe nada");
  // ═════════════════════════════════════════════════════════════════════════
  const nada = generar("antes-del-defecto");
  igual("sale en 0 y sin archivo", [nada.status, nada.sql], [0, null]);
  ok("y dice que no hay nada que reparar", /Ningún renglón que reparar/.test(nada.salida), nada.salida.slice(0, 400));

  // ═════════════════════════════════════════════════════════════════════════
  seccion("El estado de producción: la división vieja");
  // ═════════════════════════════════════════════════════════════════════════
  // De cada renglón que salió de uno vendido en UNIDADES, el costo por unidad
  // física de la división vieja es el de hoy ÷ factor: el precio de costo de
  // la línea queda en round2(hoy ÷ factor) —en la de bultos era el de la unidad
  // con la cantidad en bultos—, y la ganancia, contra ese costo por unidad.
  // El bulto del Agua salió de un renglón vendido por bulto: no lo tocaba.
  // El renglón de bultos también llevaba el PRECIO de la unidad ("2 packs a
  // $ 3.750"), con el subtotal del pack.
  const degradar = async (ventaId, vendidasEnUnidades) => {
    for (const [d, f] of vendidasEnUnidades) {
      const unidadVieja = n(d.cantidadStock) > 0 ? (n(d.precioCosto) * n(d.cantidad)) / n(d.cantidadStock) / f : 0;
      const deBultos = n(d.cantidad) !== n(d.cantidadStock);
      await c.ventaDetalle.update({
        where: { id: d.id },
        data: {
          ...(deBultos ? { precio: r2(n(d.precio) / f) } : {}),
          precioCosto: r2(n(d.precioCosto) / f),
          ganancia: (Math.round(n(d.subtotal) * 100) - Math.round(n(d.cantidadStock) * unidadVieja * 100)) / 100,
        },
      });
    }
    const rotos = await detalles(ventaId);
    const costoTotalRoto = r2(rotos.reduce((a, d) => a + n(d.subtotal) - n(d.ganancia), 0));
    const cabSana = await cabecera(ventaId);
    await c.venta.update({
      where: { id: ventaId },
      data: { costoTotal: costoTotalRoto, gananciaBruta: r2(n(cabSana.total) - costoTotalRoto), gananciaNeta: r2(n(cabSana.total) - costoTotalRoto) },
    });
    return rotos;
  };
  const sanos = await detalles(ventaInterna.id);
  const conDefecto = await degradar(ventaInterna.id, [
    ...deProducto(sanos, coca).map((d) => [d, 6]),
    ...deProducto(sanos, aceite).map((d) => [d, 15]),
    ...deProducto(sanos, agua).filter((d) => n(d.cantidad) === n(d.cantidadStock) && n(d.cantidad) > 0).map((d) => [d, 6]),
  ]);
  const sanosAlCosto = await detalles(alCosto.id);
  const alCostoRoto = await degradar(alCosto.id, deProducto(sanosAlCosto, coca).map((d) => [d, 6]));
  const noAlCostoRoto = await degradar(noAlCosto.id, deProducto(await detalles(noAlCosto.id), coca).map((d) => [d, 6]));
  igual("septiembre al costo: la Coca a 625 por unidad, como la del libro", costosPorUnidad(deProducto(alCostoRoto, coca)), [625]);
  igual("septiembre con margen: también", costosPorUnidad(deProducto(noAlCostoRoto, coca)), [625]);
  igual("Coca: 625 por unidad y 50.000 de ganancia, como la venta 102166", [costosPorUnidad(deProducto(conDefecto, coca)), suma(deProducto(conDefecto, coca), "ganancia")], [[625], 50000]);
  igual("Aceite: 251,11 y 31.640,03, como la 105262", [costosPorUnidad(deProducto(conDefecto, aceite)), suma(deProducto(conDefecto, aceite), "ganancia")], [[251.11], 31640.03]);
  igual("Agua: el bulto a 1.000 y las sueltas a 166,67", costosPorUnidad(deProducto(conDefecto, agua)), [1000, 166.67]);
  const cabRota = await cabecera(ventaInterna.id);
  igual("cabecera: 84.140,03 de ganancia que no existe", n(cabRota.gananciaBruta), 84140.03);
  const rota = await estado();

  // ═════════════════════════════════════════════════════════════════════════
  seccion("El generador arma la migración");
  // ═════════════════════════════════════════════════════════════════════════
  const g = generar("reparacion");
  requerir("sale en 0 y escribe la migración", g.status === 0 && !!g.sql, g.salida.slice(0, 600));
  const delLibro = conDefecto.filter((d) => n(d.cantidadStock) > 0 && [coca, aceite].some((p) => p.baseId === d.productoBaseId)).map((d) => d.id)
    .concat(deProducto(conDefecto, agua).filter((d) => n(d.cantidad) > 0 && n(d.cantidad) === n(d.cantidadStock)).map((d) => d.id));
  const deLaVentaAlCosto = deProducto(alCostoRoto, coca).filter((d) => n(d.cantidad) > 0).map((d) => d.id);
  const esperados = [...delLibro, ...deLaVentaAlCosto].sort((a, b) => a - b);
  const listados = [...g.sql.matchAll(/^ {4}\((\d+), (\d+),/gm)].map((m) => Number(m[1])).sort((a, b) => a - b);
  igual("lista la Coca, el Aceite y el Agua suelta, la Coca de septiembre al costo, y ninguno más", listados, esperados);
  const fuenteListada = (id) => g.sql.match(new RegExp(`^ {4}\\(${id}, \\d+, [^,]+, [^,]+, [^,]+, [^,]+, '([^']+)'`, "m"))?.[1] ?? null;
  igual("las de antes del libro, con la fuente del libro", [...new Set(delLibro.map(fuenteListada))], [FUENTE_DEL_COSTO.LIBRO]);
  igual("la de septiembre, con el precio de la venta al costo", [...new Set(deLaVentaAlCosto.map(fuenteListada))], [FUENTE_DEL_COSTO.VENTA_AL_COSTO]);
  ok("ningún renglón de la venta comercial", ![...g.sql.matchAll(/^ {4}\((\d+), (\d+),/gm)].some((m) => Number(m[2]) === ventaComercial.id));
  ok("ninguno de la de septiembre con margen", ![...g.sql.matchAll(/^ {4}\((\d+), (\d+),/gm)].some((m) => Number(m[2]) === noAlCosto.id));
  const sinFuenteEsperados = deProducto(noAlCostoRoto, coca).filter((d) => n(d.cantidad) > 0).map((d) => d.id);
  ok("y la lista como sin fuente de costo, sin abortar: en la salida y en la migración",
    sinFuenteEsperados.length === 2 &&
      new RegExp(`Sin fuente de costo, no reparado: ${sinFuenteEsperados.length} renglones`).test(g.salida) &&
      sinFuenteEsperados.every((id) => g.salida.includes(`venta ${noAlCosto.id} (#`) && g.salida.includes(`renglón ${id} `) && g.sql.includes(`renglón ${id} `)),
    g.salida.slice(0, 800));

  // La auditoría, corrida igual que en el servidor, cuenta lo mismo.
  const aud = spawnSync(process.execPath, ["--import", "./scripts/alias-loader.mjs", "scripts/auditoria/costo-doble-conversion.mjs", "--json"], {
    env: { ...process.env, __ERPAZUL_ALIAS_LOADER__: "" }, encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
  });
  requerir("la auditoría corre", aud.status === 0, `${aud.stdout}${aud.stderr}`.slice(0, 600));
  const informe = JSON.parse(aud.stdout);
  igual("la auditoría da los números del generador, con las dos fuentes separadas",
    [informe.porFuente.libro.renglones, informe.porFuente.ventaAlCosto.renglones, informe.porFuente.ventaAlCosto.ventas, informe.sinFuente.map((x) => x.ventaDetalleId).sort((a, b) => a - b)],
    [delLibro.length, deLaVentaAlCosto.length, 1, [...sinFuenteEsperados].sort((a, b) => a - b)]);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("La migración repara");
  // ═════════════════════════════════════════════════════════════════════════
  await c.$executeRawUnsafe(g.sql);
  const reparados = await detalles(ventaInterna.id);
  igual("Coca: 3.750 por unidad (no los 4.000 de hoy), ganancia 0", [costosPorUnidad(deProducto(reparados, coca)), suma(deProducto(reparados, coca), "ganancia")], [[3750], 0]);
  const cocaSuelta = deProducto(reparados, coca).find((d) => n(d.cantidad) === n(d.cantidadStock));
  const cocaSueltaRota = deProducto(conDefecto, coca).find((d) => d.id === cocaSuelta.id);
  igual("Coca suelta: 625 → 3.750", [n(cocaSueltaRota.precioCosto), n(cocaSuelta.precioCosto)], [625, 3750]);
  const aceiteSuelto = deProducto(reparados, aceite).find((d) => n(d.cantidad) > 0);
  igual("Aceite: 251,11 → 3.766,67, ganancia 31.640,03 → 0",
    [n(deProducto(conDefecto, aceite).find((d) => d.id === aceiteSuelto.id).precioCosto), n(aceiteSuelto.precioCosto), suma(deProducto(conDefecto, aceite), "ganancia"), n(aceiteSuelto.ganancia)],
    [251.11, 3766.67, 31640.03, 0]);
  const conStock = (filas) => filas.filter((d) => n(d.cantidadStock) > 0).map((d) => [d.id, n(d.precioCosto), n(d.ganancia)]);
  igual("los renglones que movieron algo quedan como los deja hoy la recepción arreglada", conStock(reparados), conStock(sanos));
  // El renglón de bultos en cero que deja la corrección cuando todo fue suelto
  // (el 267072 de la venta 105262) no suma costo ni ganancia y el detector no
  // lo mira (`cantidad > 0`): queda con el costo de la unidad que le puso la
  // división vieja, como está en producción.
  const vacio = deProducto(reparados, aceite).find((d) => n(d.cantidad) === 0);
  igual("el bulto vacío del Aceite no se toca", [n(vacio.precioCosto), n(vacio.ganancia)], [n(deProducto(conDefecto, aceite).find((d) => d.id === vacio.id).precioCosto), 0]);
  const cabReparada = await cabecera(ventaInterna.id);
  igual("cabecera: ganancia 0 y costo total igual al total", [n(cabReparada.gananciaBruta), n(cabReparada.gananciaNeta), n(cabReparada.costoTotal)], [0, 0, n(cabReparada.total)]);

  const alCostoReparado = await detalles(alCosto.id);
  const porCantidad = (filas) => deProducto(filas, coca).filter((d) => n(d.cantidad) > 0).map((d) => [n(d.cantidad), n(d.cantidadStock), n(d.precioCosto), n(d.ganancia)]);
  igual("septiembre al costo: la Coca al precio de la venta —bulto 22.500, suelta 3.750— y ganancia 0",
    porCantidad(alCostoReparado), [[2, 12, 22500, 0], [4, 4, 3750, 0]]);
  igual("y queda como la deja hoy la recepción arreglada", conStock(alCostoReparado), conStock(sanosAlCosto));
  const cabAlCosto = await cabecera(alCosto.id);
  igual("con su cabecera en ganancia 0", [n(cabAlCosto.gananciaBruta), n(cabAlCosto.gananciaNeta), n(cabAlCosto.costoTotal)], [0, 0, n(cabAlCosto.total)]);

  const despues = await estado();
  const sinCostoNiGanancia = (e) => ({
    ...e,
    detalles: e.detalles.map(({ precioCosto, ganancia, ...resto }) => resto),
    ventas: e.ventas.map(({ costoTotal, gananciaBruta, gananciaNeta, ...resto }) => resto),
  });
  igual("no toca stock, cantidades, importes, versión, pagos, transferencia, fichas, correcciones ni caja", sinCostoNiGanancia(despues), sinCostoNiGanancia(rota));
  const intactos = (a, b, filtro) => json(a.detalles.filter(filtro)) === json(b.detalles.filter(filtro));
  ok("no toca el renglón por bulto del Agua", intactos(despues, rota, (d) => d.productoBaseId === agua.baseId && n(d.cantidad) !== n(d.cantidadStock)));
  const cabDe = (e, id) => json(e.ventas.find((v) => v.id === id));
  ok("no toca la venta comercial", intactos(despues, rota, (d) => d.ventaId === ventaComercial.id) && cabDe(despues, ventaComercial.id) === cabDe(rota, ventaComercial.id));
  ok("no toca la de septiembre que no es al costo", intactos(despues, rota, (d) => d.ventaId === noAlCosto.id) && cabDe(despues, noAlCosto.id) === cabDe(rota, noAlCosto.id));
  ok("no toca los que ya estaban bien (queso, salame, CIF)", intactos(despues, rota, (d) => [queso, salame, cif].some((p) => p.baseId === d.productoBaseId)));

  const filas = await reparacion();
  igual("una fila de la reparación por renglón corregido", filas.map((f) => f.ventaDetalleId).sort((a, b) => a - b), esperados);
  const filaCoca = filas.find((f) => f.ventaDetalleId === cocaSuelta.id);
  igual("con el antes, el después, el costo y el día del libro",
    [n(filaCoca.precioCostoAntes), n(filaCoca.precioCostoDespues), n(filaCoca.costoPorUnidadDelLibro), n(filaCoca.ventaGananciaBrutaAntes), n(filaCoca.ventaGananciaBrutaDespues), filaCoca.revertidaEn],
    [625, 3750, 3750, 84140.03, 0, null]);
  igual("el día del libro es el de la venta, y la fuente, el libro", [filaCoca.diaDelLibro.toISOString().slice(0, 10), filaCoca.fuenteDelCosto, filaCoca.costoPorUnidadDeLaVenta], [diaVenta, FUENTE_DEL_COSTO.LIBRO, null]);
  const filasAlCosto = filas.filter((f) => f.ventaId === alCosto.id);
  igual("las de septiembre: fuente el precio de la venta al costo, 3.750 por unidad, sin costo ni día del libro",
    [...new Set(filasAlCosto.map((f) => json([f.fuenteDelCosto, n(f.costoPorUnidadDeLaVenta), f.costoPorUnidadDelLibro, f.diaDelLibro])))],
    [json([FUENTE_DEL_COSTO.VENTA_AL_COSTO, 3750, null, null])]);
  const entradas = await bitacora(ACCION_REPARAR);
  igual("una entrada en la bitácora por venta corregida", entradas.map((e) => [e.entidadId, e.origen]), [[String(ventaInterna.id), "MIGRACION"], [String(alCosto.id), "MIGRACION"]]);
  ok("que dice la fuente de cada renglón", json(entradas[1].cambios).includes(FUENTE_DEL_COSTO.VENTA_AL_COSTO) && json(entradas[0].cambios).includes(FUENTE_DEL_COSTO.LIBRO));

  // ═════════════════════════════════════════════════════════════════════════
  seccion("La segunda corrida no cambia nada");
  // ═════════════════════════════════════════════════════════════════════════
  await c.$executeRawUnsafe(g.sql);
  igual("la segunda corrida no cambia nada", [await estado(), (await reparacion()).length, (await bitacora(ACCION_REPARAR)).length], [despues, filas.length, 2]);
  const otra = generar("despues-de-reparar");
  igual("y el generador ya no encuentra nada", [otra.status, otra.sql], [0, null]);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("La reversión deja todo como antes");
  // ═════════════════════════════════════════════════════════════════════════
  await c.$executeRawUnsafe(REVERSION_SQL);
  igual("los renglones y la cabecera vuelven a su valor de antes, y nada más cambia", await estado(), rota);
  ok("cada fila de la reparación queda marcada como revertida", (await reparacion()).every((f) => f.revertidaEn !== null));
  igual("con su entrada en la bitácora", (await bitacora(ACCION_REVERTIR)).map((e) => e.entidadId).sort(), [String(ventaInterna.id), String(alCosto.id)].sort());
  await c.$executeRawUnsafe(REVERSION_SQL);
  igual("revertir dos veces no cambia nada la segunda", [await estado(), (await bitacora(ACCION_REVERTIR)).length], [rota, 2]);
  await c.$executeRawUnsafe(g.sql);
  igual("y la reparación ya aplicada no se vuelve a aplicar sola", await estado(), rota);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("Aborta ante un renglón de venta comercial");
  // ═════════════════════════════════════════════════════════════════════════
  // La Coca suelta de la venta comercial con la misma firma (3.750 ÷ 6).
  const cocaComercial = deProducto(await detalles(ventaComercial.id), coca)[0];
  await c.ventaDetalle.update({ where: { id: cocaComercial.id }, data: { precioCosto: 625, ganancia: r2(n(cocaComercial.subtotal) - 625 * n(cocaComercial.cantidad)) } });
  const conComercial = await estado();
  const abortada = generar("con-comercial");
  igual("el generador sale en 1 y no escribe nada", [abortada.status, abortada.sql], [1, null]);
  ok("diciendo que es una venta comercial", /venta comercial/.test(abortada.salida) && abortada.salida.includes(`venta ${ventaComercial.id}`), abortada.salida.slice(0, 400));

  // Y el SQL, aunque alguien le metiera ese renglón a mano: aborta entero.
  const filaComercial = {
    ...JSON.parse(json(filas[0])), ventaId: ventaComercial.id, numero: 0, ventaDetalleId: cocaComercial.id, ubicacion: "-", destino: "-", producto: "-",
    cantidad: n(cocaComercial.cantidad), cantidadStock: n(cocaComercial.cantidadStock), precioCosto: 625, ganancia: r2(n(cocaComercial.subtotal) - 625 * n(cocaComercial.cantidad)),
    fuenteDelCosto: FUENTE_DEL_COSTO.LIBRO, costoPorUnidadDelLibro: 3750, costoPorUnidadDeLaVenta: null, dia: diaVenta, despues: { precioCosto: 3750, ganancia: 3000 },
  };
  const filaInterna = { ...filaComercial, ventaId: ventaInterna.id, ventaDetalleId: cocaSuelta.id, precioCosto: 625, ganancia: n(cocaSueltaRota.ganancia), despues: { precioCosto: 3750, ganancia: 0 } };
  let error = null;
  try {
    await c.$executeRawUnsafe(armarMigracionDeLaReparacion([filaInterna, filaComercial], { generadaEn: "prueba", periodo: { desde: diaVenta, hasta: diaVenta } }));
  } catch (e) {
    error = e;
  }
  ok("el SQL aborta con un renglón de venta comercial", /sin transferencia \(comerciales\)/.test(String(error?.message ?? "")), String(error?.message ?? "no abortó").slice(0, 300));
  igual("sin escribir nada", [await estado(), (await reparacion()).length], [conComercial, filas.length]);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("El SQL no acepta el precio como costo de una venta que no fue al costo");
  // ═════════════════════════════════════════════════════════════════════════
  const cocaConMargen = deProducto(noAlCostoRoto, coca).find((d) => n(d.cantidad) > 0 && n(d.cantidad) === n(d.cantidadStock));
  const filaConMargen = {
    ...filaInterna, ventaId: noAlCosto.id, ventaDetalleId: cocaConMargen.id, precioCosto: n(cocaConMargen.precioCosto), ganancia: n(cocaConMargen.ganancia),
    fuenteDelCosto: FUENTE_DEL_COSTO.VENTA_AL_COSTO, costoPorUnidadDelLibro: null, costoPorUnidadDeLaVenta: 3750, despues: { precioCosto: 3750, ganancia: 0 },
  };
  error = null;
  try {
    await c.$executeRawUnsafe(armarMigracionDeLaReparacion([filaConMargen], { generadaEn: "prueba", periodo: { desde: diaSeptiembre, hasta: diaSeptiembre } }));
  } catch (e) {
    error = e;
  }
  ok("aborta: sin fuente de costo", /sin fuente de costo/.test(String(error?.message ?? "")), String(error?.message ?? "no abortó").slice(0, 300));
  igual("sin escribir nada", [await estado(), (await reparacion()).length], [conComercial, filas.length]);
} catch (e) {
  fallas.push(`[${seccionActual}] ${e?.stack || e}`);
  console.error(e);
} finally {
  fs.rmSync(carpeta, { recursive: true, force: true });
  await c.$disconnect().catch(() => {});
}

console.log(`\n${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const f of fallas) console.log(`  ✗ ${f}`);
  process.exit(1);
}
