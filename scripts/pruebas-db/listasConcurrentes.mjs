// APLICAR, DESHACER Y CANCELAR UNA LISTA MIENTRAS OTRO TOCA LO MISMO.
//
//   DATABASE_URL=… npm run test:db -- listasConcurrentes
//
// Hasta el 2026-12-27 aplicar leía la lista, las fichas y los precios de cada
// local sin tomarlos: un costo que cambiaba en el medio se pisaba en vez de
// omitirse, y dos aplicaciones a la vez escribían las dos. Deshacer, igual.
//
// Por las rutas reales: `importar`, `seleccion`, `aplicar`, `revertir`,
// `cancelar` y `productos/editar`. Cada carrera se fuerza: otra sesión retiene
// una fila, se encolan las dos operaciones mirando `pg_locks`, y se suelta.
//
// Contraprueba (2026-12-27): sacando de `aplicar` la toma de la lista y de las
// fichas dan rojo «el costo cambia primero», «aplicar dos veces», «deshacer gana
// y aplicar llega después» y «cancelar gana y aplicar llega después».
//
// El último caso compara costos, precios, renglones, Bitácora y Libros contra
// lo que dejaba deshacer cuando escribía producto por producto: los valores
// salieron de correrlo con ese código (`fdcd7c0b`).

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
const { test, before, after, afterEach } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { NextRequest } = await import("next/server");
const XLSX = (await import("xlsx")).default;
const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { MOTIVO_OMISION } = await import("../../lib/proveedores/listas/aplicacion.js");
const { retenerFila } = await import("./lib/aud2Fixture.mjs");
const { esperarEnFila } = await import("./carreraForzada.mjs");
const R = {
  importar: await import("../../app/api/proveedores/listas/importar/route.js"),
  seleccion: await import("../../app/api/proveedores/listas/[id]/seleccion/route.js"),
  aplicar: await import("../../app/api/proveedores/listas/[id]/aplicar/route.js"),
  revertir: await import("../../app/api/proveedores/listas/[id]/revertir/route.js"),
  cancelar: await import("../../app/api/proveedores/listas/[id]/cancelar/route.js"),
  editar: await import("../../app/api/productos/editar/[id]/route.js"),
};

after(() => c.$disconnect());
afterEach((t) => { if (!t.passed) process.exitCode = 1; });

const marca = `ci-listas-conc-${Date.now()}`;
const num = (v) => (v === null || v === undefined ? null : Number(v));
let grupo;
let dep;
let locales;
let usuario;
let proveedor;
let nCodigo = 8200000;

before(async () => {
  grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  dep = await c.local.create({ data: { nombre: "Depósito", es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  locales = [];
  for (const nombre of ["Local 1", "Local 2"]) {
    const l = await c.local.create({ data: { nombre, es_deposito: false } });
    await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: l.id } });
    locales.push(l);
  }
  for (const l of [dep, ...locales]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false } });
  const rol = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  usuario = await c.usuario.create({
    data: { nombre: marca, email: `${marca}@ci.local`, passwordHash: "x", rolId: rol.id, localId: dep.id, activo: true },
  });
  proveedor = await c.proveedor.create({
    data: {
      nombre: `${marca}-proveedor`, creadoEnLocalId: dep.id, parserListaId: "ARCOR_XLSX",
      listaAumentoEsperadoMinPct: 0, listaAumentoEsperadoMaxPct: 60,
      listaRecargoPct: 0, listaImpuestosDefinidos: true, listaImpuestoAdicionalPct: 0,
    },
  });
});

/** Un producto a $1.000 con margen 30 y sus dos locales: uno con margen 40 y otro con el precio de la ficha. */
async function producto(nombre, { renglones = 1 } = {}) {
  const base = await c.productoBase.create({
    data: {
      grupoId: grupo.id, creadoEnLocalId: dep.id, nombre, proveedor_id: proveedor.id,
      unidad_medida: "unidad", redondeo_100: true, activo: true, precio_costo: 1000, precio_venta: 1300, margen: 30,
    },
  });
  const codigos = [];
  for (let i = 0; i < renglones; i++) {
    codigos.push(String((nCodigo += 1)));
    await c.productoCodigoProveedor.create({
      data: { grupoId: grupo.id, proveedorId: proveedor.id, productoBaseId: base.id, codigoInterno: codigos[i], activo: true, origenAlta: "VINCULACION_MANUAL" },
    });
  }
  const pls = [
    await c.productoLocal.create({ data: { localId: locales[0].id, baseId: base.id, activo: true, precio_costo: 1000, margen: 40, precio_venta: 1400 } }),
    await c.productoLocal.create({ data: { localId: locales[1].id, baseId: base.id, activo: true, precio_costo: 1000, precio_venta: 1300 } }),
  ];
  return { id: base.id, nombre, codigos, pls: pls.map((p) => p.id) };
}

async function llamar(ruta, metodo, url, { cuerpo, formulario, id } = {}) {
  const headers = { cookie: cookiesDelUsuario(await leerUsuario(c, usuario.id), { localId: dep.id, esDeposito: true }) };
  if (cuerpo !== undefined) headers["content-type"] = "application/json";
  const req = new NextRequest(new URL(url, "http://ci"), { method: metodo, headers, body: formulario ?? (cuerpo && JSON.stringify(cuerpo)) });
  let res;
  await conAuditoriaPropia(async () => {
    res = await ruta[metodo](req, { params: Promise.resolve({ id: String(id) }) });
    await flushAuditoria(c, getStore());
  }, {});
  return { status: res.status, ...(await res.json()) };
}
const bien = (r, que) => assert.equal(r.ok, true, `${que}: ${JSON.stringify(r).slice(0, 500)}`);

/** Importa `[[codigo, precio]]` y devuelve el id de la lista. */
async function importar(renglones) {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ["Producto", "Descripción", "U.M.", "UxBU", "Precio S/IVA", "Precio C/IVA"],
    ...renglones.map(([codigo, precio]) => [codigo, `RENGLON ${codigo}`, "UN", 1, Math.round((precio / 1.21) * 100) / 100, precio]),
  ]), "Hoja1");
  const formulario = new FormData();
  formulario.append("archivo", new File([Buffer.from(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }))], "lista.xlsx"), "lista.xlsx");
  formulario.append("proveedorId", String(proveedor.id));
  const r = await llamar(R.importar, "POST", "/api/proveedores/listas/importar", { formulario });
  bien(r, "importar");
  return r.importacionId;
}
const aplicar = (id) => llamar(R.aplicar, "POST", `/api/proveedores/listas/${id}/aplicar`, { cuerpo: { modoPrecioVenta: "RECALCULAR_POR_MARGEN" }, id });
async function previa(id) {
  const { resumen } = await llamar(R.revertir, "GET", `/api/proveedores/listas/${id}/revertir`, { id });
  return { revierten: resumen.revierten, ventasQueSeTocan: resumen.ventasQueSeTocan, omitidos: resumen.omitidos };
}
const deshacer = (id, confirmacion) => llamar(R.revertir, "POST", `/api/proveedores/listas/${id}/revertir`, { cuerpo: { confirmacion }, id });
const cancelar = (id, confirmacion) => llamar(R.cancelar, "POST", `/api/proveedores/listas/${id}/cancelar`, { cuerpo: { confirmacion }, id });
/** La ficha entera, como la manda el formulario, con otro costo. */
async function cambiarCosto(p, precio_costo) {
  const b = await c.productoBase.findUnique({ where: { id: p.id } });
  return llamar(R.editar, "PUT", `/api/productos/editar/${p.id}`, {
    id: p.id,
    cuerpo: { nombre: b.nombre, unidad_medida: b.unidad_medida, precio_venta: Number(b.precio_venta), precio_costo, margen: Number(b.margen), redondeo_100: b.redondeo_100, activo: b.activo, proveedor_id: b.proveedor_id },
  });
}

const costos = async (p) => {
  const b = await c.productoBase.findUnique({ where: { id: p.id }, include: { locales: { orderBy: { id: "asc" } } } });
  return [num(b.precio_costo), ...b.locales.map((l) => num(l.precio_costo))];
};
const filasDe = (id) => c.importacionListaFila.findMany({ where: { importacionId: id }, orderBy: { filaExcel: "asc" } });
const estadoDe = async (id) => (await c.importacionListaProveedor.findUnique({ where: { id } })).estado;
const operaciones = async (id, accion) => c.auditoriaBitacora.count({ where: { entidadId: String(id), accion } });
/** Cuántas veces escribió una lista el costo de un producto, según el Libro de Costos. */
const versiones = async (p, id, origen) =>
  Number((await c.$queryRaw`SELECT count(*)::int AS n FROM "CostoBaseVersion" WHERE "productoBaseId" = ${p.id} AND origen = ${origen} AND "origenRef" LIKE ${`%${id}%`}`)[0].n);

const tomarLaLista = (id) => retenerFila(c, (tx) => tx.$queryRaw`SELECT id FROM "ImportacionListaProveedor" WHERE id = ${id} FOR UPDATE`);
/** Encola las dos detrás de lo retenido, en ese orden, y suelta. */
async function enFila(retencion, primera, segunda) {
  let a;
  let b;
  try {
    a = primera();
    assert.equal(await esperarEnFila(c, 1, a), 1, "la primera espera");
    b = segunda();
    assert.equal(await esperarEnFila(c, 2, b), 2, "la segunda espera");
  } finally {
    await retencion.soltar();
  }
  return Promise.all([a, b]);
}

test("el costo cambia primero: la fila se omite con su motivo y el costo nuevo queda", async () => {
  const p = await producto("Cambia primero");
  const id = await importar([[p.codigos[0], 1500]]);
  const ficha = await retenerFila(c, (tx) => tx.$queryRaw`SELECT id FROM "ProductoBase" WHERE id = ${p.id} FOR NO KEY UPDATE`);
  const [cambio, a] = await enFila(ficha, () => cambiarCosto(p, 1234), () => aplicar(id));
  bien(cambio, "cambiar el costo");
  bien(a, "aplicar");
  assert.deepEqual([a.resumen.aplicadas, a.resumen.omitidas], [0, 1], JSON.stringify(a.resumen));
  const [fila] = await filasDe(id);
  assert.deepEqual([fila.aplicada, fila.motivoAplicacion], [false, MOTIVO_OMISION.COSTO_CAMBIO_DESDE_CONCILIACION]);
  assert.deepEqual(await costos(p), [1234, 1234, 1234]);
});

test("aplicar primero: el cambio de costo espera y entra después", async () => {
  const p = await producto("Aplicar primero");
  const id = await importar([[p.codigos[0], 1500]]);
  const ubicacion = await retenerFila(c, (tx) => tx.$queryRaw`SELECT id FROM "ProductoLocal" WHERE id = ${p.pls[0]} FOR NO KEY UPDATE`);
  const [a, cambio] = await enFila(ubicacion, () => aplicar(id), () => cambiarCosto(p, 1234));
  bien(a, "aplicar");
  bien(cambio, "cambiar el costo");
  assert.equal(a.resumen.aplicadas, 1, JSON.stringify(a.resumen));
  const [fila] = await filasDe(id);
  assert.deepEqual([fila.aplicada, num(fila.costoPrevioAplicacion), num(fila.costoAplicado)], [true, 1000, 1500]);
  assert.deepEqual(await costos(p), [1234, 1234, 1234]);
});

test("aplicar dos veces a la vez: escribe una sola", async () => {
  const p = await producto("Dos veces");
  const id = await importar([[p.codigos[0], 1500]]);
  const [a, b] = await enFila(await tomarLaLista(id), () => aplicar(id), () => aplicar(id));
  bien(a, "la primera");
  bien(b, "la segunda");
  assert.deepEqual([a.yaAplicada, b.yaAplicada, b.conflictoIdempotente], [false, true, true]);
  assert.deepEqual(await costos(p), [1500, 1500, 1500]);
  assert.equal(await operaciones(id, "lista_proveedor.aplicar"), 1, "una sola operación en la Bitácora");
  assert.equal(await versiones(p, id, "LISTA_PROVEEDOR_APLICAR"), 1, "una sola versión en el Libro de Costos");
});

/** Una lista de dos productos con el primero aplicado y el segundo listo para aplicar. */
async function aMedias(nombre) {
  const [p, q] = [await producto(`${nombre} A`), await producto(`${nombre} B`)];
  const id = await importar([[p.codigos[0], 1500], [q.codigos[0], 1200]]);
  const filaDeQ = (await filasDe(id)).find((f) => f.productoBaseId === q.id).id;
  const marcar = (accion) => llamar(R.seleccion, "POST", `/api/proveedores/listas/${id}/seleccion`, { cuerpo: { accion, ids: [filaDeQ] }, id });
  bien(await marcar("DESMARCAR"), "destildar");
  bien(await aplicar(id), "aplicar el primero");
  assert.deepEqual([await costos(p), await costos(q)], [[1500, 1500, 1500], [1000, 1000, 1000]]);
  bien(await marcar("MARCAR"), "tildar");
  return { id, p, q };
}
/** Cada renglón dice lo que tiene su producto, en la ficha y en los locales. */
async function nadaAMedias(id, esperado) {
  const filas = await filasDe(id);
  const vistos = [];
  for (const f of filas) {
    const tres = await costos({ id: f.productoBaseId });
    assert.equal(new Set(tres).size, 1, `la ficha y los locales no coinciden: ${tres}`);
    assert.equal(tres[0], f.aplicada ? num(f.costoAplicado) : 1000, `el renglón ${f.filaExcel} no dice lo que quedó`);
    vistos.push([f.aplicada, tres[0]]);
  }
  assert.deepEqual(vistos, esperado);
}

test("aplicar gana y deshacer llega con la previa vieja: no deshace nada y lo dice", async () => {
  const { id } = await aMedias("Aplicar gana");
  const vista = await previa(id);
  const [a, d] = await enFila(await tomarLaLista(id), () => aplicar(id), () => deshacer(id, vista));
  bien(a, "aplicar");
  assert.deepEqual([d.status, d.ok], [409, false], JSON.stringify(d).slice(0, 300));
  await nadaAMedias(id, [[true, 1500], [true, 1200]]);
  // Con la previa de ahora se deshacen los dos.
  bien(await deshacer(id, await previa(id)), "deshacer");
  await nadaAMedias(id, [[false, 1000], [false, 1000]]);
});

test("deshacer gana y aplicar llega después: aplica todo lo tildado sobre lo deshecho", async () => {
  const { id } = await aMedias("Deshacer gana");
  const vista = await previa(id);
  const [d, a] = await enFila(await tomarLaLista(id), () => deshacer(id, vista), () => aplicar(id));
  bien(d, "deshacer");
  bien(a, "aplicar");
  await nadaAMedias(id, [[true, 1500], [true, 1200]]);
});

test("deshacer dos veces a la vez: deshace una sola", async () => {
  const { id, p } = await aMedias("Deshacer dos veces");
  const vista = await previa(id);
  const [a, b] = await enFila(await tomarLaLista(id), () => deshacer(id, vista), () => deshacer(id, vista));
  bien(a, "la primera");
  assert.deepEqual([b.status, b.ok], [409, false], JSON.stringify(b).slice(0, 300));
  await nadaAMedias(id, [[false, 1000], [false, 1000]]);
  assert.equal(await versiones(p, id, "LISTA_PROVEEDOR_REVERTIR"), 1);
});

test("cancelar gana y aplicar llega después: la lista cancelada no escribe", async () => {
  const { id } = await aMedias("Cancelar gana");
  const vista = await previa(id);
  const [x, a] = await enFila(await tomarLaLista(id), () => cancelar(id, vista), () => aplicar(id));
  bien(x, "cancelar");
  assert.deepEqual([a.status, a.ok], [409, false], JSON.stringify(a).slice(0, 300));
  assert.equal(await estadoDe(id), "CANCELADA");
  await nadaAMedias(id, [[false, 1000], [false, 1000]]);
});

test("deshacer con dos renglones del mismo producto, precios por local y una venta a mano: lo mismo que de a uno", async () => {
  const doble = await producto("Doble", { renglones: 2 });
  const aMano = await producto("Venta a mano");
  const localAMano = await producto("Local a mano");
  const id = await importar([[doble.codigos[0], 1500], [doble.codigos[1], 1100], [aMano.codigos[0], 1500], [localAMano.codigos[0], 1500]]);
  bien(await aplicar(id), "aplicar");
  await c.productoBase.update({ where: { id: aMano.id }, data: { precio_venta: 7777 } });
  await c.productoLocal.update({ where: { id: aMano.pls[1] }, data: { precio_venta: 6666 } });
  await c.productoLocal.update({ where: { id: localAMano.pls[0] }, data: { precio_venta: 8888 } });
  const desde = (await c.auditoriaBitacora.findFirst({ orderBy: { id: "desc" } })).id;
  const r = await deshacer(id, await previa(id));
  bien(r, "deshacer");

  const ps = [doble, aMano, localAMano];
  const foto = {};
  for (const p of ps) {
    const b = await c.productoBase.findUnique({ where: { id: p.id }, include: { locales: { orderBy: { id: "asc" } } } });
    foto[p.nombre] = [b, ...b.locales].map((x) => [num(x.precio_costo), num(x.precio_venta)]);
  }
  assert.deepEqual(foto, {
    Doble: [[1000, 1300], [1000, 1400], [1000, 1300]],
    "Venta a mano": [[1000, 7777], [1000, 1400], [1000, 6666]],
    "Local a mano": [[1000, 1300], [1000, 8888], [1000, 1300]],
  });
  const filas = await filasDe(id);
  assert.deepEqual(filas.map((f) => [f.aplicada, f.seleccionada, !!f.revertidaEn, f.revertidaPorUsuarioId, num(f.costoAplicado)]),
    [1500, 1100, 1500, 1500].map((costo) => [false, true, true, usuario.id, costo]));

  // Los Libros: una versión por producto y por local, del origen de deshacer.
  const ids = ps.map((p) => p.id);
  const libro = (await c.$queryRaw`
    SELECT p.nombre, NULL AS lugar, v."precioCosto"::text AS costo FROM "CostoBaseVersion" v JOIN "ProductoBase" p ON p.id = v."productoBaseId"
     WHERE v."productoBaseId" = ANY(${ids}::int[]) AND v.origen = 'LISTA_PROVEEDOR_REVERTIR'
    UNION ALL
    SELECT p.nombre, l.nombre, v."precioCosto"::text FROM "CostoUbicacionVersion" v JOIN "ProductoBase" p ON p.id = v."productoBaseId" JOIN "Local" l ON l.id = v."localId"
     WHERE v."productoBaseId" = ANY(${ids}::int[]) AND v.origen = 'LISTA_PROVEEDOR_REVERTIR'`)
    .map((v) => `${v.nombre} · ${v.lugar ?? "ficha"}: ${v.costo}`).sort();
  assert.deepEqual(libro, ps.flatMap((p) => ["ficha", "Local 1", "Local 2"].map((l) => `${p.nombre} · ${l}: 1000.00`)).sort());
  const precios = (await c.$queryRaw`
    SELECT p.nombre, l.nombre AS lugar, v."precioAntes"::text AS antes, v."precioDespues"::text AS despues
      FROM "PrecioVentaVersion" v JOIN "ProductoBase" p ON p.id = v."productoBaseId"
      LEFT JOIN "ProductoLocal" pl ON pl.id = v."productoLocalId" LEFT JOIN "Local" l ON l.id = pl."localId"
     WHERE v."productoBaseId" = ANY(${ids}::int[]) AND v.origen::text = 'LISTA_PROVEEDOR_REVERTIR'`)
    .map((v) => `${v.nombre} · ${v.lugar ?? "ficha"}: ${v.antes} → ${v.despues}`).sort();
  assert.deepEqual(precios, PRECIOS_AL_DESHACER);
  // La Bitácora: qué dice de cada producto.
  const bitacora = (await c.auditoriaBitacora.findMany({ where: { id: { gt: desde } }, orderBy: { id: "asc" } }))
    .flatMap((b) => (b.cambios ?? []).flatMap((x) => (x.campos ?? []).map((k) => `${b.accion} · ${x.nombre ?? x.entidad} · ${k.label}: ${k.antes} → ${k.despues}`))).sort();
  assert.deepEqual(bitacora, BITACORA_AL_DESHACER);
});

// Las de «Venta a mano» en la ficha y el Local 2, y la de «Local a mano» en el
// Local 1, no vuelven: alguien las cambió después de aplicar.
const PRECIOS_AL_DESHACER = [
  "Doble · Local 1: 1600.00 → 1400.00",
  "Doble · Local 2: 1500.00 → 1300.00",
  "Doble · ficha: 1500.00 → 1300.00",
  "Local a mano · Local 2: 2000.00 → 1300.00",
  "Local a mano · ficha: 2000.00 → 1300.00",
  "Venta a mano · Local 1: 2100.00 → 1400.00",
];
const BITACORA_AL_DESHACER = [
  "producto.editar · Doble · Precio de costo: 1.100 → 1.000",
  "producto.editar · Doble · Precio de venta: 1.500 → 1.300",
  "producto.editar · Local a mano · Precio de costo: 1.500 → 1.000",
  "producto.editar · Local a mano · Precio de venta: 2.000 → 1.300",
  "producto.editar · Venta a mano · Precio de costo: 1.500 → 1.000",
  "producto.editar · Venta a mano · Precio de venta: 2.100 → 1.400",
];
