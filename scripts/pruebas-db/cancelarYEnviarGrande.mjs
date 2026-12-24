// CANCELAR Y ENVIAR UNA TRANSFERENCIA DE 150 RENGLONES, CONTRA POSTGRES (2026-12-24).
//
//   DATABASE_URL=… npm run test:db -- cancelarYEnviarGrande
//
// La hermana de `recepcionGrande.mjs`: el mismo defecto —leer la base renglón
// por renglón adentro de una transacción con el tope de 5 s— en cancelar un
// remito (el botón, y la recepción confirmada con todo en 0) y en enviar un
// pedido. No se cronometra: se CUENTAN las lecturas con 15 y con 150 renglones,
// y tienen que ser las mismas. Además, en cada lugar: si algo falla al final no
// queda nada escrito, y hacerlo dos veces mueve el stock una sola vez.
//
// Con `VOLCADO=<archivo>` escribe el conteo y todo lo que quedó en la base, sin
// las horas: así se comparó el código de antes con el de ahora.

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
const { loEscrito, conFallaForzada } = await import("./lib/escritoEnTransferencias.mjs");
const { sembrarDepositoYMini } = await import("./lib/ventaInternaConRecepcion.mjs");

const requerir = (t, cond, d = "") => { if (!cond) { process.exitCode = 1; throw new Error(`requisito: ${t} — ${d}`); } };
const S = await sembrarDepositoYMini(c, { marca: "ci-cancelar-grande", requerir });
// Dos depósitos arman el mismo pedido: uno de cada cinco renglones sale del de frío.
const frio = await c.local.create({ data: { nombre: "ci-cancelar-grande-frio", es_deposito: true } });
await c.grupoDeposito.create({ data: { grupoId: S.grupo.id, localId: frio.id } });
// A donde se mudan los productos que "faltan" en el origen al cancelar.
const aparte = await c.local.create({ data: { nombre: "ci-cancelar-grande-aparte" } });

const STOCK = 1000;
let nProducto = 0;
/** Productos nuevos del depósito; uno de cada tres ya existe en el mini. */
async function productosNuevos(cuantos) {
  const salida = [];
  for (let i = 0; i < cuantos; i++) {
    const nombre = `PRODUCTO ${String((nProducto += 1)).padStart(4, "0")}`;
    const p = await crearProductoVendible(c, { grupoId: S.grupo.id, localId: S.dep.id, nombre, precioVenta: 150 + i, precioCosto: 100 + i, stock: STOCK });
    const enOtro = async (localId, stock) => {
      const pl = await c.productoLocal.create({ data: { localId, baseId: p.baseId, nombre, activo: true, precio_costo: 77 } });
      if (stock != null) await c.stockLocal.create({ data: { localId, productoId: pl.id, cantidad: stock } });
    };
    if (i % 5 === 2) await enOtro(frio.id, STOCK);
    if (i % 3 === 0) await enOtro(S.local.id, 10);
    salida.push({ nombre, ...p });
  }
  return salida;
}

/** Un pedido del mini preparado por los dos depósitos, listo para enviar. */
async function pedidoPreparado(productos, cantidad) {
  const ahora = new Date();
  return c.posTransferencia.create({
    data: {
      origenId: S.dep.id, destinoId: S.local.id, usuarioId: S.uLocal.id, estado: "Solicitado", solicitadoAt: ahora,
      detalles: {
        create: productos.map((p, i) => ({
          productoId: p.productoLocalId, sugerido: cantidad, preparado: cantidad, unidadSugerida: "UNIDAD", unidadPreparada: "UNIDAD",
          revisadoEn: ahora, resueltoPorDepositoId: i % 5 === 2 ? frio.id : S.dep.id,
        })),
      },
    },
  });
}

/** Una venta interna fiada y su remito, sin recibir. */
async function remitoDeVenta(productos, cantidad) {
  const items = productos.map((p, i) => S.linea(p, p.nombre, 100 + i, cantidad, 100 + i));
  const r = await S.vender(`venta-${productos[0].nombre}`, items, S.cliente.id, "FIADO");
  requerir("la venta interna se registra", r.status === 200 && r.ok === true, JSON.stringify(r).slice(0, 400));
  const { id } = await c.venta.findFirst({ where: { localId: S.dep.id }, orderBy: { id: "desc" }, select: { id: true } });
  return S.transferenciaDe(id);
}

/** Los remitos de un pedido enviado: uno por depósito. */
async function remitosDePedido(productos, cantidad) {
  const pedido = await pedidoPreparado(productos, cantidad);
  const r = await S.enviarPedido(pedido.id);
  requerir("el pedido se envía", r.status === 200 && r.ok === true, JSON.stringify(r).slice(0, 400));
  return c.transferencia.findMany({ where: { posTransferenciaId: pedido.id }, orderBy: { id: "asc" }, include: { detalle: true } });
}

/** De cada diez renglones, uno sin fila de stock en el origen y otro sin el producto. */
async function faltanEnElOrigen(productos) {
  for (const [i, p] of productos.entries()) {
    if (i % 10 === 4) await c.stockLocal.deleteMany({ where: { localId: S.dep.id, productoId: p.productoLocalId } });
    if (i % 10 === 8) {
      await c.stockLocal.updateMany({ where: { productoId: p.productoLocalId }, data: { localId: aparte.id } });
      await c.productoLocal.update({ where: { id: p.productoLocalId }, data: { localId: aparte.id } });
    }
  }
}
const faltaba = (i) => i % 10 === 4 || i % 10 === 8;

const stockDe = async (localId, baseId) => {
  const f = await c.stockLocal.findFirst({ where: { localId, producto: { localId, baseId } }, select: { cantidad: true, enTransito: true } });
  return f && { cantidad: Number(f.cantidad), enTransito: Number(f.enTransito) };
};

async function contando(accion) {
  const antes = consultas.contar();
  const r = await accion();
  const despues = consultas.contar();
  requerir("la ruta contesta bien", r.status === 200 && r.ok === true, JSON.stringify(r).slice(0, 400));
  return { lecturas: despues.lecturas - antes.lecturas, sentencias: despues.sentencias - antes.sentencias, respuesta: r };
}

const conteo = {};
/** Mide `preparar` + `accion` con 15 y con 150 renglones, y devuelve lo de 150. */
async function mismasLecturas(nombre, preparar, accion) {
  // Una primera, que no se mide: deja las conexiones y las cachés como en marcha.
  await contando(() => S.enviarPedido(arranque.shift().id));
  const medir = async (renglones) => {
    const productos = await productosNuevos(renglones);
    const caso = await preparar(productos);
    return { productos, caso, ...(await contando(() => accion(caso))) };
  };
  const chica = await medir(15);
  const grande = await medir(150);
  conteo[nombre] = Object.fromEntries([["15", chica], ["150", grande]].map(([k, m]) => [k, { lecturas: m.lecturas, sentencias: m.sentencias }]));
  console.log(`# ${nombre}: ${JSON.stringify(conteo[nombre])}`);
  assert.ok(grande.sentencias > chica.sentencias, "el contador no está contando");
  return { ...grande, chica };
}
const noCrecen = (m) => assert.equal(m.lecturas, m.chica.lecturas, "volvió a leer renglón por renglón");
const arranque = [];
for (let i = 0; i < 5; i++) arranque.push(await pedidoPreparado(await productosNuevos(1), 1));

test("enviar 150 renglones de dos depósitos: el resultado es el correcto y las lecturas no crecen", async () => {
  const m = await mismasLecturas("enviar", (p) => pedidoPreparado(p, 6), (pedido) => S.enviarPedido(pedido.id));
  assert.equal((await c.posTransferencia.findUnique({ where: { id: m.caso.id } })).estado, "Enviado");
  const remitos = await c.transferencia.findMany({ where: { posTransferenciaId: m.caso.id }, orderBy: { id: "asc" }, include: { detalle: true } });
  assert.deepEqual(remitos.map((t) => [t.origenId, t.estado, t.detalle.length]), [[S.dep.id, "Enviada", 120], [frio.id, "Enviada", 30]]);
  for (const [i, p] of m.productos.entries()) {
    const salio = { cantidad: STOCK - 6, enTransito: 6 };
    assert.deepEqual(await stockDe(S.dep.id, p.baseId), i % 5 === 2 ? { cantidad: STOCK, enTransito: 0 } : salio, p.nombre);
    if (i % 5 === 2) assert.deepEqual(await stockDe(frio.id, p.baseId), salio, `${p.nombre} en frío`);
    // Enviar no toca el stock del destino; el producto que no tenía, queda dado de alta.
    assert.deepEqual(await stockDe(S.local.id, p.baseId), i % 3 === 0 ? { cantidad: 10, enTransito: 0 } : null);
    const alla = await c.productoLocal.findUnique({ where: { localId_baseId: { localId: S.local.id, baseId: p.baseId } } });
    assert.ok(remitos.some((t) => t.detalle.some((d) => d.productoId === alla.id && Number(d.cantidad) === 6)), `${p.nombre} en el remito`);
    if (i % 3 === 0) assert.equal(Number(alla.precio_costo), 77, "enviar no pisa el costo que el local ya tenía");
  }
  noCrecen(m);
});

test("cancelar el remito de una venta de 150 renglones, con productos que faltan en el origen", async () => {
  const preparar = async (p) => { const t = await remitoDeVenta(p, 6); await faltanEnElOrigen(p); return t; };
  const m = await mismasLecturas("cancelar venta", preparar, (t) => S.cancelarRemito(t));
  assert.equal((await c.transferencia.findUnique({ where: { id: m.caso.id } })).estado, "Cancelada");
  assert.ok((await c.venta.findUnique({ where: { id: m.caso.ventaId } })).anuladaEn, "la venta queda anulada");
  assert.equal(m.respuesta.creadosEnElOrigen.length, 30);
  for (const [i, p] of m.productos.entries()) {
    // La venta devuelve a la fila que vendió: la del producto mudado quedó en `aparte`.
    const esperado = i % 10 === 8 ? { cantidad: 0, enTransito: 0 } : faltaba(i) ? { cantidad: 6, enTransito: 0 } : { cantidad: STOCK, enTransito: 0 };
    assert.deepEqual(await stockDe(S.dep.id, p.baseId), esperado, p.nombre);
  }
  noCrecen(m);
});

test("cancelar el remito de un pedido de 150 renglones devuelve la mercadería al depósito", async () => {
  const preparar = async (p) => { const [t] = await remitosDePedido(p, 6); await faltanEnElOrigen(p); return t; };
  const m = await mismasLecturas("cancelar pedido", preparar, (t) => S.cancelarRemito(t));
  for (const [i, p] of m.productos.entries()) {
    if (i % 5 === 2) continue; // lo mandó el otro depósito, en su remito
    assert.deepEqual(await stockDe(S.dep.id, p.baseId), { cantidad: faltaba(i) ? 6 : STOCK, enTransito: 0 }, p.nombre);
  }
  noCrecen(m);
});

const NADA = (d) => -Number(d.cantidadPresentada ?? d.cantidad);
test("recibir los 150 renglones en 0 termina en la misma cancelación, sin leer por renglón", async () => {
  const preparar = async (p) => { const t = await remitoDeVenta(p, 6); await S.recibirContando(t, NADA, { confirmar: false }); return t; };
  const m = await mismasLecturas("todo en 0", preparar, (t) => S.confirmarRecepcion(t));
  assert.equal(m.respuesta.cancelada, true);
  assert.equal((await c.transferencia.findUnique({ where: { id: m.caso.id } })).estado, "Cancelada");
  assert.ok((await c.venta.findUnique({ where: { id: m.caso.ventaId } })).anuladaEn, "la venta queda anulada");
  for (const [i, p] of m.productos.entries()) {
    assert.deepEqual(await stockDe(S.dep.id, p.baseId), { cantidad: STOCK, enTransito: 0 }, p.nombre);
    assert.deepEqual(await stockDe(S.local.id, p.baseId), i % 3 === 0 ? { cantidad: 10, enTransito: 0 } : null);
  }
  noCrecen(m);
});

test("si falla al final no queda nada escrito, y hacerlo dos veces mueve el stock una sola vez", async () => {
  const pedido = async () => (await pedidoPreparado(await productosNuevos(15), 3)).id;
  const remitoDePedido = async () => (await remitosDePedido(await productosNuevos(15), 3))[0];
  const enCero = async () => { const t = await remitoDeVenta(await productosNuevos(15), 3); await S.recibirContando(t, NADA, { confirmar: false }); return t; };
  const cancelada = { tabla: "Transferencia", cuando: `NEW."estado" = 'Cancelada'` };
  const casos = [
    ["enviar", pedido, (id) => S.enviarPedido(id), { tabla: "PosTransferencia", cuando: `NEW."estado" = 'Enviado'` }],
    ["cancelar un pedido", remitoDePedido, (t) => S.cancelarRemito(t), cancelada],
    ["cancelar una venta", async () => remitoDeVenta(await productosNuevos(15), 3), (t) => S.cancelarRemito(t), cancelada],
    ["recibir todo en 0", enCero, (t) => S.confirmarRecepcion(t), cancelada],
  ];
  for (const [nombre, preparar, accion, falla] of casos) {
    const caso = await preparar();
    const previo = await loEscrito(c);
    await conFallaForzada(c, falla, async () => assert.equal((await accion(caso)).status, 500, `${nombre}: la falla forzada tenía que cortar`));
    assert.deepEqual(await loEscrito(c), previo, `${nombre}: quedó algo escrito de una operación que falló`);

    const movimientos = await c.movimientoStock.count();
    const dos = await Promise.all([accion(caso), accion(caso)]);
    assert.equal(dos.filter((r) => r.ok === true).length, 1, `${nombre}: una sola pasa: ${JSON.stringify(dos).slice(0, 600)}`);
    const despues = await loEscrito(c);
    const movio = (await c.movimientoStock.count()) - movimientos;
    assert.ok(movio > 0, `${nombre}: movió stock`);
    assert.notEqual((await accion(caso)).ok, true, `${nombre}: de nuevo no se puede`);
    assert.deepEqual(await loEscrito(c), despues, `${nombre}: la repetición escribió algo`);
    // Una sola vez: ningún renglón quedó con el movimiento repetido.
    const repetidos = await c.$queryRawUnsafe(
      `SELECT "productoLocalId", "tipo", "origen", "origenRef", count(*)::int AS n FROM "MovimientoStock" WHERE "origenRef" IS NOT NULL GROUP BY 1, 2, 3, 4 HAVING count(*) > 1`
    );
    assert.deepEqual(repetidos, [], `${nombre}: un renglón movió el stock dos veces`);
  }
});

test.after(async () => {
  if (process.env.VOLCADO) writeFileSync(process.env.VOLCADO, JSON.stringify({ conteo, ...(await loEscrito(c)) }, null, 1));
  await prismaDeLaApp.$disconnect();
  await c.$disconnect();
  await consultas.cerrar();
});
