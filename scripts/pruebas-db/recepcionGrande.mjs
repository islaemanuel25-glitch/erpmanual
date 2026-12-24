// UNA RECEPCIÓN DE 150 RENGLONES, CONTRA POSTGRES (2026-12-24).
//
//   DATABASE_URL=… npm run test:db -- recepcionGrande
//
// El 2026-12-23 confirmar una transferencia grande venció el tope de 5 s de
// Prisma en producción: la transacción leía tres veces por renglón. Acá no se
// cronometra nada: se CUENTAN las lecturas que hace la confirmación (con
// `lib/contadorDeConsultas.mjs`) con 15 y con 150 renglones, y tienen que ser
// las mismas.
//
// Todo pasa por las rutas de verdad (`lib/ventaInternaConRecepcion.mjs`): una
// venta interna fiada, su remito, faltantes, sobrantes y un producto que no
// estaba en el remito. El origen no permite stock negativo, así que los
// sobrantes van por el descuento con guardia. Además:
//   · si algo falla en el último renglón, no queda nada escrito;
//   · confirmar dos veces, seguidas o a la vez, mueve el stock una sola vez.
//
// Con `VOLCADO=<archivo>` escribe el conteo y todo lo que quedó en la base, sin las horas:
// así se comparó el código de antes del arreglo con el de ahora.

import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";
import { contadorDeConsultas } from "./lib/contadorDeConsultas.mjs";

// Solo la app habla a través del contador: lo que lee la prueba no se cuenta.
const urlDirecta = process.env.DATABASE_URL;
const c = await crearClientePrisma({ nivel: ESCRITURA, url: urlDirecta });
const consultas = await contadorDeConsultas(urlDirecta);
process.env.DATABASE_URL = consultas.url;

const { default: prismaDeLaApp } = await import("../../lib/prisma.js");
const { crearProductoVendible } = await import("./fixturePos.mjs");
const { sembrarDepositoYMini } = await import("./lib/ventaInternaConRecepcion.mjs");

const requerir = (t, cond, d = "") => { if (!cond) { process.exitCode = 1; throw new Error(`requisito: ${t} — ${d}`); } };
const S = await sembrarDepositoYMini(c, { marca: "ci-grande", requerir });
await c.configuracionLocal.update({ where: { localId: S.dep.id }, data: { allowNegativeStock: false } });

const STOCK = 1000;
const productos = [];
for (let i = 0; i < 150; i++) {
  const nombre = `PRODUCTO ${String(i).padStart(3, "0")}`;
  productos.push({ nombre, ...(await crearProductoVendible(c, { grupoId: S.grupo.id, localId: S.dep.id, nombre, precioVenta: 150 + i, precioCosto: 100 + i, stock: STOCK })) });
}
const nuevos = [];
for (let i = 0; i < 5; i++) {
  nuevos.push(await crearProductoVendible(c, { grupoId: S.grupo.id, localId: S.dep.id, nombre: `SIN DECLARAR ${i}`, precioVenta: 90, precioCosto: 60, stock: STOCK }));
}

/** De cada diez renglones, uno con faltante y uno con sobrante. */
const diferencia = (i) => (i % 10 === 3 ? -1 : i % 10 === 7 ? 1 : 0);
const LLEGARON_SIN_DECLARAR = 2;

/** Una venta interna fiada de `renglones` productos, contada y revisada por el mini, sin confirmar. */
async function listaParaConfirmar(txn, renglones, cantidad, sinDeclarar) {
  const items = productos.slice(0, renglones).map((p, i) => S.linea(p, p.nombre, 100 + i, cantidad, 100 + i));
  const r = await S.vender(txn, items, S.cliente.id, "FIADO");
  requerir("la venta interna se registra", r.status === 200 && r.ok === true, JSON.stringify(r).slice(0, 400));
  const { id: ventaId } = await c.venta.findFirst({ where: { localId: S.dep.id }, orderBy: { id: "desc" }, select: { id: true } });
  await S.agregarAlRecibir(await S.transferenciaDe(ventaId), sinDeclarar, LLEGARON_SIN_DECLARAR, "UNIDAD");
  const transf = await S.transferenciaDe(ventaId);
  requerir("el remito tiene todos los renglones y el agregado", transf.detalle.length === renglones + 1, String(transf.detalle.length));
  const indice = new Map(productos.map((p, i) => [p.baseId, i]));
  await S.recibirContando(transf, (d) => diferencia(indice.get(d.producto.baseId)), { confirmar: false });
  return { transf, ventaId };
}

const stockDe = async (localId, baseId) => {
  const f = await c.stockLocal.findFirst({ where: { localId, producto: { baseId } }, select: { cantidad: true, enTransito: true } });
  return f && { cantidad: Number(f.cantidad), enTransito: Number(f.enTransito) };
};

const HORA = /^(createdAt|updatedAt|instante|fecha\w*|hora\w*|\w+(At|En))$/;
/** Todo lo que una recepción puede escribir, sin las horas. */
async function loEscrito() {
  const salida = {};
  for (const tabla of [
    "StockLocal", "ProductoLocal", "Transferencia", "TransferenciaDetalle", "AuditoriaStock", "MovimientoStock",
    "CostoUbicacionVersion", "Venta", "VentaDetalle", "VentaPago", "VentaCorreccion", "MovimientoCuenta",
  ]) {
    const filas = await c.$queryRawUnsafe(`SELECT to_jsonb(t) AS f FROM "${tabla}" t ORDER BY t`);
    salida[tabla] = filas.map(({ f }) => Object.fromEntries(Object.entries(f).filter(([k]) => !HORA.test(k))));
  }
  return salida;
}

/** Cada renglón movió el stock UNA vez: el origen pierde lo recibido y el mini lo suma. */
async function elStockQuedoBien(antes, renglones, cantidad, sinDeclarar) {
  for (let i = 0; i < renglones; i++) {
    const { baseId, nombre } = productos[i];
    const recibido = cantidad + diferencia(i);
    assert.deepEqual(await stockDe(S.dep.id, baseId), { cantidad: antes.dep[i] - recibido, enTransito: 0 }, `${nombre} en el depósito`);
    assert.deepEqual(await stockDe(S.local.id, baseId), { cantidad: antes.local[i] + recibido, enTransito: 0 }, `${nombre} en el mini`);
  }
  assert.deepEqual(await stockDe(S.dep.id, sinDeclarar.baseId), { cantidad: STOCK - LLEGARON_SIN_DECLARAR, enTransito: 0 }, "el agregado sale del depósito");
  assert.deepEqual(await stockDe(S.local.id, sinDeclarar.baseId), { cantidad: LLEGARON_SIN_DECLARAR, enTransito: 0 }, "y entra al mini, que no lo tenía");
}
/** El stock de los productos antes de VENDER: el punto de partida de `elStockQuedoBien`. */
async function stockInicial() {
  const de = (localId) => Promise.all(productos.map(async (p) => (await stockDe(localId, p.baseId))?.cantidad ?? 0));
  return { dep: await de(S.dep.id), local: await de(S.local.id) };
}

async function confirmarContando(transf) {
  const antes = consultas.contar();
  const r = await S.confirmarRecepcion(transf);
  const despues = consultas.contar();
  requerir("confirma la recepción", r.status === 200 && r.ok === true, JSON.stringify(r).slice(0, 400));
  return { lecturas: despues.lecturas - antes.lecturas, sentencias: despues.sentencias - antes.sentencias };
}

test("150 renglones: el resultado es el correcto y las lecturas son las mismas que con 15", async () => {
  // Una primera, que no se mide: deja las conexiones y las cachés como en marcha.
  await confirmarContando((await listaParaConfirmar("arranque", 5, 9, nuevos[0])).transf);

  const chica = await confirmarContando((await listaParaConfirmar("chica", 15, 4, nuevos[1])).transf);
  const antes = await stockInicial();
  const { transf, ventaId } = await listaParaConfirmar("grande", 150, 6, nuevos[2]);
  const grande = await confirmarContando(transf);
  console.log(`# 15 renglones: ${JSON.stringify(chica)} · 150 renglones: ${JSON.stringify(grande)}`);
  if (process.env.VOLCADO) writeFileSync(process.env.VOLCADO, JSON.stringify({ conteo: { chica, grande }, ...(await loEscrito()) }, null, 1));

  await elStockQuedoBien(antes, 150, 6, nuevos[2]);

  // La auditoría: una fila por diferencia, y lo anterior más lo movido da lo nuevo.
  const auditoria = await c.auditoriaStock.findMany({ where: { transferenciaId: transf.id }, orderBy: { id: "asc" } });
  const cuantas = (accion) => auditoria.filter((a) => a.accion.startsWith(accion)).length;
  assert.deepEqual([cuantas("DIFERENCIA"), cuantas("EXCEDENTE"), cuantas("AGREGADO"), auditoria.length], [15, 15, 1, 31]);
  for (const a of auditoria) {
    const movio = a.accion.startsWith("DIFERENCIA") ? 1 : a.accion.startsWith("EXCEDENTE") ? -1 : -LLEGARON_SIN_DECLARAR;
    assert.equal(Number(a.cantidadNueva) - Number(a.cantidadAnterior), movio, a.motivo);
  }

  // La plata: baja un faltante de cada uno, sube el agregado; el sobrante no se factura.
  const venta = await c.venta.findUnique({ where: { id: ventaId }, select: { total: true } });
  const esperado = productos.reduce((t, _, i) => t + (100 + i) * (6 + Math.min(0, diferencia(i))), 0) + LLEGARON_SIN_DECLARAR * 60;
  assert.equal(Number(venta.total), esperado);
  const cabecera = await c.transferencia.findUnique({ where: { id: transf.id }, select: { estado: true, tieneDiferencias: true } });
  assert.deepEqual(cabecera, { estado: "Recibida", tieneDiferencias: true });

  assert.ok(grande.sentencias > chica.sentencias, "el contador no está contando");
  assert.equal(grande.lecturas, chica.lecturas, "la confirmación volvió a leer renglón por renglón");
});

test("si falla en el último renglón no queda nada escrito, y después se puede confirmar", async () => {
  const antes = await stockInicial();
  const { transf } = await listaParaConfirmar("falla", 15, 3, nuevos[3]);
  const ultimo = Math.max(...transf.detalle.map((d) => d.id));
  const previo = await loEscrito();
  await c.$executeRawUnsafe(`CREATE FUNCTION recepcion_falla() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'falla forzada'; END $$ LANGUAGE plpgsql`);
  await c.$executeRawUnsafe(`CREATE TRIGGER recepcion_falla BEFORE UPDATE ON "TransferenciaDetalle" FOR EACH ROW WHEN (OLD."id" = ${ultimo}) EXECUTE FUNCTION recepcion_falla()`);
  try {
    assert.equal((await S.confirmarRecepcion(transf)).status, 500, "la falla forzada tenía que cortar la confirmación");
  } finally {
    await c.$executeRawUnsafe(`DROP TRIGGER recepcion_falla ON "TransferenciaDetalle"`);
  }
  assert.deepEqual(await loEscrito(), previo, "quedó algo escrito de una recepción que falló");
  await confirmarContando(transf);
  await elStockQuedoBien(antes, 15, 3, nuevos[3]);
});

test("confirmar dos veces, a la vez y después otra más, mueve el stock una sola vez", async () => {
  const antes = await stockInicial();
  const { transf } = await listaParaConfirmar("doble", 15, 2, nuevos[4]);
  const dos = await Promise.all([S.confirmarRecepcion(transf), S.confirmarRecepcion(transf)]);
  assert.equal(dos.filter((r) => r.ok === true).length, 1, `una sola confirma: ${JSON.stringify(dos)}`);
  const despues = await loEscrito();
  assert.notEqual((await S.confirmarRecepcion(transf)).ok, true, "una recepción confirmada no se confirma de nuevo");
  assert.deepEqual(await loEscrito(), despues, "la segunda confirmación escribió algo");
  await elStockQuedoBien(antes, 15, 2, nuevos[4]);
});

test.after(async () => {
  await prismaDeLaApp.$disconnect();
  await c.$disconnect();
  await consultas.cerrar();
});
