// Red de caracterización del núcleo de creación de transferencias.
//
// Documenta el comportamiento que el flujo manual (POS transferencias → Enviar)
// tenía inline en app/api/pos-transferencias/enviar/route.js antes del refactor, y
// que el servicio debe preservar exactamente. Se usa un doble de Prisma (`tx`) que
// registra cada llamada, así se pueden afirmar los argumentos reales de los upsert
// y del create — no hace falta base de datos ni servidor Next.
//
// Correr con: node --test lib/transferencias/crearTransferencia.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { crearTransferencia } from "./crearTransferencia.js";
import {
  DESCONTAR_Y_TRANSITO,
  SOLO_TRANSITO,
  movimientoStockOrigen,
  esPoliticaValida,
} from "./politicasStock.js";
import { comoViene } from "../unidades/reglaDeUnidades.js";
import { piezasToKg, fichaDeBolsaDePesoFijo } from "../conversiones/stock.js";
import { costoPorKiloDeLaBolsa } from "../compras-proveedor/altaDesdeElPapel.js";
import { valorizarLineaDelRemito } from "./costoTransferencia.js";
import { PRESENTACION, agrupa, presentacionDeProducto } from "../productos/presentacionDeProducto.js";
import { esPiezaParaRecepcion, pesoPiezaParaRecepcion, planificarRecepcion } from "./recepcionServidor.js";

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(AQUI, "..", "..");

// ── Doble de Prisma ──────────────────────────────────────────────────────────
// `productoLocalDestinoExistente`: mapa "localId:baseId" → id ya existente.
// Los que faltan se dan de alta con un solo createMany, con un id nuevo.
//
// La cabecera se crea PRIMERO —para que el Libro de Stock anote el movimiento
// del origen con su id— y los detalles al final, con `createMany`. El doble
// registra las dos cosas y las declaraciones de origen, que llegan por
// `$queryRaw` con el orden en que ocurrieron respecto del stock.
//
// El que falta nace siguiendo al depósito (`filasNuevasEnElLocal`): el doble
// contesta la ficha, el depósito del grupo (el 1, que es el origen) y la fila del
// depósito, con lo que diga `delDeposito` por producto.
function fakeTx({ productoLocalDestinoExistente = {}, delDeposito = {} } = {}) {
  let seqProductoLocal = 500;
  const enLaBase = { ...productoLocalDestinoExistente };
  const calls = {
    productoLocalFindMany: [],
    productoLocalCreateMany: [],
    stockLocalUpsert: [],
    transferenciaCreate: [],
    detalleCreateMany: [],
    transferenciaFindUnique: [],
    orden: [],
  };
  let cabecera = null;
  let detalles = [];

  return {
    calls,
    async $queryRaw(partes, ...valores) {
      calls.orden.push(`declara:${valores.slice(0, 4).join("|")}`);
      return [];
    },
    grupoDeposito: { findFirst: async () => ({ localId: 1 }) },
    productoBase: {
      findMany: async ({ where }) =>
        where.id.in.map((id) => ({
          id, grupoId: 1, precio_costo: 480, precio_venta: 800, margen: 66.67,
          es_combo: false, modalidad: null, creadoEnLocalId: null, ...delDeposito[id]?.ficha,
        })),
    },
    productoLocal: {
      async findMany(args) {
        // La fila del dueño, que da el precio de quien lo sigue.
        if (typeof args.where.localId === "object") {
          assert.deepEqual(args.where.localId.in, [1]);
          return args.where.baseId.in.map((baseId) => ({ localId: 1, baseId, precio_venta: delDeposito[baseId]?.precio_venta ?? 800 }));
        }
        calls.productoLocalFindMany.push(args);
        const { localId, baseId } = args.where;
        return baseId.in
          .filter((b) => enLaBase[`${localId}:${b}`])
          .map((b) => ({ id: enLaBase[`${localId}:${b}`], localId, baseId: b, stock: [] }));
      },
      async createMany(args) {
        calls.productoLocalCreateMany.push(args);
        for (const d of args.data) enLaBase[`${d.localId}:${d.baseId}`] ??= seqProductoLocal += 1;
        return { count: args.data.length };
      },
    },
    stockLocal: {
      async upsert(args) {
        calls.stockLocalUpsert.push(args);
        calls.orden.push("stock");
        return {};
      },
    },
    transferencia: {
      async create(args) {
        calls.transferenciaCreate.push(args);
        calls.orden.push("cabecera");
        cabecera = { id: 9001, ...args.data };
        return cabecera;
      },
      async findUnique(args) {
        calls.transferenciaFindUnique.push(args);
        return { ...cabecera, detalle: detalles };
      },
    },
    transferenciaDetalle: {
      async createMany(args) {
        calls.detalleCreateMany.push(args);
        calls.orden.push("detalles");
        detalles = args.data.map((d, i) => ({ id: 100 + i, ...d }));
        return { count: detalles.length };
      },
    },
  };
}

/** Los detalles que se crearon, como los recibió `createMany`. */
function detallesCreados(tx) {
  return tx.calls.detalleCreateMany[0].data;
}

// `def` respeta el null EXPLÍCITO (a diferencia de ??), para poder ejercitar las
// cadenas de fallback origen → base → vacío.
const def = (v, d) => (v === undefined ? d : v);

// ProductoLocal del origen, con su ProductoBase.
const plOrigen = (o = {}) => ({
  id: o.id ?? 11,
  baseId: o.baseId ?? 1,
  nombre: def(o.nombre, "Coca Cola 500ml (origen)"),
  descripcion: def(o.descripcion, "desc origen"),
  precio_costo: def(o.precio_costo, 500),
  precio_venta: def(o.precio_venta, 850),
  base: {
    id: o.baseId ?? 1,
    nombre: def(o.baseNombre, "Coca Cola 500ml"),
    descripcion: def(o.baseDescripcion, "desc base"),
    precio_costo: def(o.basePrecioCosto, 480),
    precio_venta: def(o.basePrecioVenta, 800),
    factor_pack: o.factorPack ?? 12,
    unidad_medida: o.unidadMedida ?? "pack",
    modo_envio: o.modoEnvio ?? "MIXTO",
    modoCompraProveedor: o.modoCompraProveedor ?? "BULTO",
    pesoReferenciaKg: o.pesoReferenciaKg ?? null,
    modoVentaDeposito: o.modoVentaDeposito ?? "PESO",
    pesoEsFijo: o.pesoEsFijo ?? false,
  },
});

const item = (o = {}) => {
  const pl = plOrigen(o);
  return {
    baseId: pl.baseId,
    productoLocalOrigenId: pl.id,
    cantidad: o.cantidad ?? 3,
    unidadEnviada: o.unidadEnviada ?? "BULTO",
    factorPack: o.factorPackItem !== undefined ? o.factorPackItem : Number(pl.base.factor_pack || 1),
    productoLocalOrigen: pl,
  };
};

const BASE_ARGS = { origenId: 1, destinoId: 2, creadoPorId: 7, posTransferenciaId: 42 };

// ── 1. Conversión y detalles ─────────────────────────────────────────────────

test("envío en UNIDAD: la cantidad física es la cantidad tal cual", async () => {
  const tx = fakeTx();
  const { movimientos } = await crearTransferencia({
    tx, ...BASE_ARGS,
    politicaStockOrigen: DESCONTAR_Y_TRANSITO,
    items: [item({ cantidad: 5, unidadEnviada: "UNIDAD", factorPack: 12 })],
  });
  assert.equal(movimientos[0].unidadesStock, 5, "UNIDAD no debe multiplicar por el factor");
  assert.equal(tx.calls.stockLocalUpsert[0].update.cantidad.decrement, 5);
});

test("envío en BULTO con factor pack: cantidad × factor", async () => {
  const tx = fakeTx();
  const { movimientos } = await crearTransferencia({
    tx, ...BASE_ARGS,
    politicaStockOrigen: DESCONTAR_Y_TRANSITO,
    items: [item({ cantidad: 3, unidadEnviada: "BULTO", factorPack: 12 })],
  });
  assert.equal(movimientos[0].unidadesStock, 36, "3 bultos × 12 = 36 unidades");
  assert.equal(tx.calls.stockLocalUpsert[0].update.cantidad.decrement, 36);
});

test("BULTO con factor 1 no multiplica", async () => {
  const tx = fakeTx();
  const { movimientos } = await crearTransferencia({
    tx, ...BASE_ARGS,
    items: [item({ cantidad: 4, unidadEnviada: "BULTO", factorPack: 1, factorPackItem: 1 })],
  });
  assert.equal(movimientos[0].unidadesStock, 4);
});

test("sin factorPack en el ítem se deriva con comoViene(base): un pack común da su factor", async () => {
  const tx = fakeTx();
  const { movimientos } = await crearTransferencia({
    tx, ...BASE_ARGS,
    items: [item({ cantidad: 2, unidadEnviada: "BULTO", factorPack: 24, factorPackItem: null })],
  });
  // factorPackItem null → el servicio usa comoViene(base): pack de 24 = 24.
  assert.equal(movimientos[0].factorPack, 24);
  assert.equal(movimientos[0].unidadesStock, 48);
});

test("el detalle guarda cantidad en la unidad enviada, unidadEnviada y precioCosto", async () => {
  const tx = fakeTx();
  await crearTransferencia({
    tx, ...BASE_ARGS,
    items: [item({ cantidad: 3, unidadEnviada: "BULTO", factorPack: 12, precio_costo: 500 })],
  });
  const detalle = detallesCreados(tx)[0];
  assert.equal(detalle.cantidad, 3, "el detalle NO guarda unidades físicas, guarda la cantidad enviada");
  assert.equal(detalle.unidadEnviada, "BULTO");
  assert.equal(detalle.precioCosto, 500, "precioCosto del ProductoLocal de origen");
});

test("precioCosto cae al de la base y luego a 0", async () => {
  const tx1 = fakeTx();
  await crearTransferencia({
    tx: tx1, ...BASE_ARGS,
    items: [item({ precio_costo: null, basePrecioCosto: 480 })],
  });
  assert.equal(detallesCreados(tx1)[0].precioCosto, 480);

  const tx2 = fakeTx();
  await crearTransferencia({
    tx: tx2, ...BASE_ARGS,
    items: [item({ precio_costo: null, basePrecioCosto: null })],
  });
  assert.equal(detallesCreados(tx2)[0].precioCosto, 0);
});

test("el detalle apunta al ProductoLocal del DESTINO, no al del origen", async () => {
  const tx = fakeTx({ productoLocalDestinoExistente: { "2:1": 777 } });
  await crearTransferencia({
    tx, ...BASE_ARGS,
    items: [item({ id: 11, baseId: 1 })],
  });
  const detalle = detallesCreados(tx)[0];
  assert.equal(detalle.productoId, 777, "productoId debe ser el ProductoLocal del destino");
  assert.notEqual(detalle.productoId, 11);
  // Y el movimiento de stock se hizo sobre la fila del ORIGEN.
  assert.equal(tx.calls.stockLocalUpsert[0].where.localId_productoId.localId, 1);
  assert.equal(tx.calls.stockLocalUpsert[0].where.localId_productoId.productoId, 11);
});

test("varios ítems: un movimiento de stock y un detalle por ítem, en orden", async () => {
  const tx = fakeTx();
  await crearTransferencia({
    tx, ...BASE_ARGS,
    items: [
      item({ id: 11, baseId: 1, cantidad: 3, unidadEnviada: "BULTO", factorPack: 12 }),
      item({ id: 12, baseId: 2, cantidad: 5, unidadEnviada: "UNIDAD", factorPack: 12 }),
    ],
  });
  assert.equal(tx.calls.stockLocalUpsert.length, 2);
  assert.equal(detallesCreados(tx).length, 2);
  assert.equal(tx.calls.stockLocalUpsert[0].update.cantidad.decrement, 36);
  assert.equal(tx.calls.stockLocalUpsert[1].update.cantidad.decrement, 5);
});

// ── 2. Política DESCONTAR_Y_TRANSITO ─────────────────────────────────────────

test("DESCONTAR_Y_TRANSITO: 36 unidades → cantidad -= 36, enTransito += 36", async () => {
  const tx = fakeTx();
  await crearTransferencia({
    tx, ...BASE_ARGS,
    politicaStockOrigen: DESCONTAR_Y_TRANSITO,
    items: [item({ cantidad: 3, unidadEnviada: "BULTO", factorPack: 12 })],
  });
  const { update, create } = tx.calls.stockLocalUpsert[0];
  assert.deepEqual(update, { cantidad: { decrement: 36 }, enTransito: { increment: 36 } });
  // Sin fila previa: verbatim del comportamiento actual (queda en negativo).
  assert.equal(create.cantidad, -36);
  assert.equal(create.enTransito, 36);
});

test("DESCONTAR_Y_TRANSITO es el default cuando no se pasa política", async () => {
  const tx = fakeTx();
  const { movimientos } = await crearTransferencia({
    tx, ...BASE_ARGS,
    items: [item({ cantidad: 3, unidadEnviada: "BULTO", factorPack: 12 })],
  });
  assert.equal(movimientos[0].politicaStockOrigen, DESCONTAR_Y_TRANSITO);
  assert.ok(tx.calls.stockLocalUpsert[0].update.cantidad, "debe descontar cantidad");
});

// ── 3. Política SOLO_TRANSITO (preparada, sin llamador) ──────────────────────

test("SOLO_TRANSITO: 36 unidades → cantidad sin cambios, enTransito += 36", async () => {
  const tx = fakeTx();
  await crearTransferencia({
    tx, ...BASE_ARGS,
    politicaStockOrigen: SOLO_TRANSITO,
    items: [item({ cantidad: 3, unidadEnviada: "BULTO", factorPack: 12 })],
  });
  const { update, create } = tx.calls.stockLocalUpsert[0];
  assert.deepEqual(update, { enTransito: { increment: 36 } });
  assert.equal(update.cantidad, undefined, "SOLO_TRANSITO no debe tocar cantidad");
  assert.equal(create.cantidad, 0);
  assert.equal(create.enTransito, 36);
});

test("SOLO_TRANSITO crea la transferencia igual que DESCONTAR_Y_TRANSITO", async () => {
  const args = { ...BASE_ARGS, items: [item({ cantidad: 3, unidadEnviada: "BULTO", factorPack: 12 })] };
  const a = fakeTx();
  const b = fakeTx();
  await crearTransferencia({ tx: a, ...args, politicaStockOrigen: DESCONTAR_Y_TRANSITO });
  await crearTransferencia({ tx: b, ...args, politicaStockOrigen: SOLO_TRANSITO });
  // Lo único que cambia entre políticas es el movimiento de stock del origen.
  assert.deepEqual(detallesCreados(a), detallesCreados(b));
  assert.deepEqual(a.calls.productoLocalCreateMany, b.calls.productoLocalCreateMany);
  assert.notDeepEqual(a.calls.stockLocalUpsert[0].update, b.calls.stockLocalUpsert[0].update);
});

test("política desconocida es rechazada", async () => {
  const tx = fakeTx();
  await assert.rejects(
    () => crearTransferencia({ tx, ...BASE_ARGS, politicaStockOrigen: "OTRA", items: [item()] }),
    /Pol.tica de stock de origen desconocida/
  );
  assert.equal(tx.calls.transferenciaCreate.length, 0, "no debe crear nada");
});

test("politicasStock: helpers puros", () => {
  assert.equal(esPoliticaValida(DESCONTAR_Y_TRANSITO), true);
  assert.equal(esPoliticaValida(SOLO_TRANSITO), true);
  assert.equal(esPoliticaValida("NADA"), false);
  assert.deepEqual(movimientoStockOrigen(SOLO_TRANSITO, 10).update, { enTransito: { increment: 10 } });
  assert.deepEqual(movimientoStockOrigen(DESCONTAR_Y_TRANSITO, 10).update, {
    cantidad: { decrement: 10 },
    enTransito: { increment: 10 },
  });
  assert.throws(() => movimientoStockOrigen("X", 1), /desconocida/);
});

// ── 4. Producto del destino ──────────────────────────────────────────────────

test("reutiliza el ProductoLocal del destino cuando ya existe, sin escribirlo, y lee los de todos los ítems de una vez", async () => {
  const tx = fakeTx({ productoLocalDestinoExistente: { "2:1": 777 } });
  await crearTransferencia({ tx, ...BASE_ARGS, items: [item({ baseId: 1 }), item({ id: 12, baseId: 2 }), item({ id: 12, baseId: 2 })] });
  assert.deepEqual(tx.calls.productoLocalFindMany.map((a) => a.where), [{ localId: 2, baseId: { in: [1, 2] } }, { localId: 2, baseId: { in: [2] } }]);
  // Solo el que falta, y una sola vez aunque venga en dos ítems.
  assert.deepEqual(tx.calls.productoLocalCreateMany.map((a) => a.data.map((d) => d.baseId)), [[2]]);
  assert.equal(tx.calls.productoLocalCreateMany[0].skipDuplicates, true, "si otro lo creó recién, no se lo modifica ni falla");
  assert.deepEqual(detallesCreados(tx).map((d) => d.productoId), [777, 501, 501]);
});

test("crea el ProductoLocal del destino cuando falta: sigue al depósito, con su costo y su precio, y el nombre del origen", async () => {
  // El depósito lo vende a 850 y la ficha dice 800: el que lo sigue toma el del depósito.
  const tx = fakeTx({ delDeposito: { 1: { precio_venta: 850 } } });
  await crearTransferencia({
    tx, ...BASE_ARGS,
    items: [item({ baseId: 1, nombre: "Coca (origen)", descripcion: "d-origen", precio_costo: 500, precio_venta: 850 })],
  });
  assert.deepEqual(tx.calls.productoLocalCreateMany[0].data[0], {
    localId: 2,
    baseId: 1,
    nombre: "Coca (origen)",
    descripcion: "d-origen",
    precio_costo: 480,
    precio_venta: 850,
    margen: null,
    reglaPrecio: "MARGEN_PORCENTUAL",
    recargoFijoUnidad: null,
    activo: true,
  });
});

test("los datos del destino caen a los de la base y luego a cadena vacía", async () => {
  const tx = fakeTx();
  await crearTransferencia({
    tx, ...BASE_ARGS,
    items: [item({
      nombre: null, descripcion: null, precio_costo: null, precio_venta: null,
      baseNombre: "Coca base", baseDescripcion: "d-base", basePrecioCosto: 480, basePrecioVenta: 800,
    })],
  });
  const c = tx.calls.productoLocalCreateMany[0].data[0];
  assert.equal(c.nombre, "Coca base");
  assert.equal(c.descripcion, "d-base");
  assert.equal(c.precio_costo, 480);
  assert.equal(c.precio_venta, 800);
});

test("al ENVIAR no se toca el StockLocal del destino (se crea al recibir)", async () => {
  const tx = fakeTx();
  await crearTransferencia({ tx, ...BASE_ARGS, items: [item()] });
  // Todos los upsert de stock son del ORIGEN. La fila del destino la crea
  // confirmar-recepcion; el envío no la inicializa (comportamiento actual).
  assert.equal(tx.calls.stockLocalUpsert.length, 1);
  for (const c of tx.calls.stockLocalUpsert) {
    assert.equal(c.where.localId_productoId.localId, BASE_ARGS.origenId);
    assert.notEqual(c.where.localId_productoId.localId, BASE_ARGS.destinoId);
  }
});

// ── 5. Fiambre (piezas en el depósito) ───────────────────────────────────────

test("fiambre de pieza fija: el envío descuenta PIEZAS y no convierte a kg", async () => {
  const tx = fakeTx();
  const fiambre = item({
    id: 21, baseId: 5, cantidad: 4, unidadEnviada: "UNIDAD",
    factorPack: 1, factorPackItem: 1,
    unidadMedida: "kg", modoCompraProveedor: "UNIDAD",
    pesoReferenciaKg: 3.2, modoVentaDeposito: "PIEZA", pesoEsFijo: true,
    precio_costo: 11200,
  });
  const { movimientos } = await crearTransferencia({
    tx, ...BASE_ARGS, politicaStockOrigen: DESCONTAR_Y_TRANSITO, items: [fiambre],
  });
  // El depósito cuenta piezas: 4 piezas → 4, NO 12.8 kg.
  assert.equal(movimientos[0].unidadesStock, 4);
  assert.equal(tx.calls.stockLocalUpsert[0].update.cantidad.decrement, 4);
  // El detalle conserva lo que la recepción necesita para hacer piezasToKg().
  const d = detallesCreados(tx)[0];
  assert.equal(d.cantidad, 4);
  assert.equal(d.unidadEnviada, "UNIDAD");
  assert.equal(d.productoId, 501, "ProductoLocal del destino, por el que la recepción resuelve la base");
});

test("cantidad fraccionada (fiambre por peso) se preserva sin redondear", async () => {
  const tx = fakeTx();
  const { movimientos } = await crearTransferencia({
    tx, ...BASE_ARGS,
    items: [item({ cantidad: 1.925, unidadEnviada: "UNIDAD", factorPack: 1, factorPackItem: 1, unidadMedida: "kg" })],
  });
  assert.equal(movimientos[0].unidadesStock, 1.925);
  assert.equal(detallesCreados(tx)[0].cantidad, 1.925);
});

// ── 6. Cabecera de la transferencia ─────────────────────────────────────────

test("cabecera: estado Enviada, fechaEnvio, origen/destino, creadaPor y posTransferenciaId", async () => {
  const antes = Date.now();
  const tx = fakeTx();
  const { transferencia } = await crearTransferencia({
    tx, origenId: 1, destinoId: 2, creadoPorId: 7, posTransferenciaId: 42,
    politicaStockOrigen: DESCONTAR_Y_TRANSITO, items: [item()],
  });
  const data = tx.calls.transferenciaCreate[0].data;
  assert.equal(data.origenId, 1);
  assert.equal(data.destinoId, 2);
  assert.equal(data.creadaPor, 7, "se mapea a Transferencia.creadaPor");
  assert.equal(data.posTransferenciaId, 42);
  assert.equal(data.estado, "Enviada");
  assert.ok(data.fechaEnvio instanceof Date);
  assert.ok(data.fechaEnvio.getTime() >= antes);
  // La cabecera ya no trae los detalles anidados: se agregan al final, y la
  // transferencia se devuelve releída con ellos, en el orden en que se crearon.
  assert.equal(data.detalle, undefined);
  assert.deepEqual(tx.calls.transferenciaFindUnique[0], {
    where: { id: 9001 },
    include: { detalle: { orderBy: { id: "asc" } } },
  });
  assert.ok(detallesCreados(tx).every((d) => d.transferenciaId === 9001));
  assert.equal(transferencia.id, 9001);
  assert.equal(transferencia.detalle.length, 1);
});

test("el tránsito del origen queda a nombre de la transferencia: cabecera, declaración, stock, detalles", async () => {
  const tx = fakeTx();
  await crearTransferencia({
    tx, ...BASE_ARGS, politicaStockOrigen: DESCONTAR_Y_TRANSITO, items: [item({ id: 11 }), item({ id: 12, baseId: 2 })],
  });
  // La primera declaración es la del Libro de Costos; la del stock es la que
  // nombra TRANSFERENCIA_ENVIO con el id de la cabecera, y va antes del stock.
  const declaraStock = tx.calls.orden.findIndex((p) => p.startsWith("declara:erpazul.stock_origen|TRANSFERENCIA_ENVIO|"));
  assert.ok(declaraStock > tx.calls.orden.indexOf("cabecera"), "declaró antes de tener el id");
  assert.ok(declaraStock < tx.calls.orden.indexOf("stock"), "el stock se movió sin origen");
  assert.equal(tx.calls.orden[declaraStock], "declara:erpazul.stock_origen|TRANSFERENCIA_ENVIO|erpazul.stock_origen_ref|9001");
  assert.equal(tx.calls.orden.at(-1), "detalles", "los detalles van al final");
  assert.equal(tx.calls.orden.filter((p) => p === "stock").length, 2);
});

test("sin posTransferenciaId la cabecera queda en null (transferencia no originada en POS)", async () => {
  const tx = fakeTx();
  await crearTransferencia({ tx, origenId: 1, destinoId: 2, items: [item()] });
  const data = tx.calls.transferenciaCreate[0].data;
  assert.equal(data.posTransferenciaId, null);
  assert.equal(data.creadaPor, null);
});

// ── 7. Validaciones de entrada ──────────────────────────────────────────────

test("valida tx, origen/destino e ítems", async () => {
  await assert.rejects(() => crearTransferencia({ origenId: 1, destinoId: 2, items: [item()] }), /tx/);
  const tx = fakeTx();
  await assert.rejects(() => crearTransferencia({ tx, destinoId: 2, items: [item()] }), /obligatorios/);
  await assert.rejects(() => crearTransferencia({ tx, origenId: 1, destinoId: 2, items: [] }),
    /No se generaron detalles v.lidos/);
  await assert.rejects(() => crearTransferencia({ tx, origenId: 1, destinoId: 2 }),
    /No se generaron detalles v.lidos/);
  assert.equal(tx.calls.transferenciaCreate.length, 0);
});

test("ítem sin baseId conserva el mensaje del handler original", async () => {
  const tx = fakeTx();
  await assert.rejects(
    () => crearTransferencia({ tx, ...BASE_ARGS, items: [{ ...item(), baseId: null }] }),
    /Producto sin baseId asignado/
  );
});

test("ítem sin ProductoLocal de origen es rechazado antes de escribir", async () => {
  const tx = fakeTx();
  await assert.rejects(
    () => crearTransferencia({ tx, ...BASE_ARGS, items: [{ ...item(), productoLocalOrigenId: null }] }),
    /ProductoLocal de origen/
  );
  assert.equal(tx.calls.stockLocalUpsert.length, 0);
  assert.equal(tx.calls.transferenciaCreate.length, 0);
});

// ── 8. Regresión del flujo manual: contrato con enviar/route.js ─────────────
// La ruta conserva las responsabilidades que NO deben moverse al servicio. Se
// verifica por inspección del fuente (no hay infraestructura para levantar Next).

const RUTA = path.join(ROOT, "app/api/pos-transferencias/enviar/route.js");
const fuenteRuta = fs.readFileSync(RUTA, "utf8");

test("la ruta delega en el servicio con DESCONTAR_Y_TRANSITO", () => {
  assert.match(fuenteRuta, /crearTransferencia\(\{/);
  assert.match(fuenteRuta, /politicaStockOrigen:\s*DESCONTAR_Y_TRANSITO/);
  assert.match(fuenteRuta, /posTransferenciaId:\s*pos\.id/);
  assert.match(fuenteRuta, /creadoPorId:\s*pos\.usuarioId/);
});

test("la ruta ya no crea la transferencia ni mueve stock por su cuenta", () => {
  assert.equal(/tx\.transferencia\.create/.test(fuenteRuta), false, "la creación debe vivir en el servicio");
  assert.equal(/tx\.stockLocal\.upsert/.test(fuenteRuta), false, "el movimiento de stock debe vivir en el servicio");
  assert.equal(/tx\.productoLocal\.(upsert|create)/.test(fuenteRuta), false, "el alta del destino debe vivir en el servicio");
});

test("la barrera atómica contra doble envío sigue en la ruta", () => {
  assert.match(fuenteRuta, /posTransferencia\.updateMany/);
  assert.match(fuenteRuta, /estado:\s*\{\s*in:\s*\["Borrador",\s*"Preparando",\s*"Solicitado"\]\s*\}/);
  assert.match(fuenteRuta, /data:\s*\{\s*estado:\s*"Enviando"\s*\}/);
  assert.match(fuenteRuta, /lock\.count === 0/);
  assert.match(fuenteRuta, /ALREADY_SENT/);
});

test("la ruta sigue abriendo una única transacción y llama al servicio dentro", () => {
  const aperturas = fuenteRuta.match(/prisma\.\$transaction/g) || [];
  assert.equal(aperturas.length, 1, "una sola transacción");
  const iTx = fuenteRuta.indexOf("prisma.$transaction");
  const iSvc = fuenteRuta.indexOf("crearTransferencia({");
  assert.ok(iSvc > iTx, "la llamada al servicio debe estar dentro de la transacción");
});

test("la ruta conserva permisos, scope, estados, combos, validarEnvio y stock negativo", () => {
  assert.match(fuenteRuta, /checkPerm\(session, "pos_transferencias\.enviar"\)/);
  assert.match(fuenteRuta, /No autorizado para esta transferencia/);
  assert.match(fuenteRuta, /es_deposito/);
  assert.match(fuenteRuta, /\["Borrador", "Preparando", "Solicitado"\]\.includes\(pos\.estado\)/);
  assert.match(fuenteRuta, /esComboBase\(base\)/);
  assert.match(fuenteRuta, /COMBO_NO_TRANSFERIBLE/);
  assert.match(fuenteRuta, /validarEnvio\(\{/);
  assert.match(fuenteRuta, /allowNegativeStock/);
  assert.match(fuenteRuta, /STOCK_INSUFICIENTE/);
});

test("la ruta sigue cerrando la POS en Enviado y conserva sus respuestas HTTP", () => {
  assert.match(fuenteRuta, /posTransferencia\.update\(\{[\s\S]*?estado:\s*"Enviado"/);
  // Decía "Esta transferencia ya fue enviada." (400). Desde el 2026-10-28 dos
  // depósitos pueden tocar enviar el mismo pedido y el segundo lee "Este pedido
  // ya se envió." (409): el doble envío sigue rechazado, con otro texto.
  assert.match(fuenteRuta, /MENSAJE_YA_SE_ENVIO = "Este pedido ya se envió\."/);
  assert.match(fuenteRuta, /"ALREADY_SENT"\) \{\s*return NextResponse\.json\(\{ ok: false, error: MENSAJE_YA_SE_ENVIO \}, \{ status: 409 \}\)/);
  assert.match(fuenteRuta, /Los combos no se transfieren/);
  // Decía "Error interno al enviar POS". Desde el incidente del pedido #19
  // (2026-10-28) el que envía nunca lee "POS" ni "interno": la falla que no se
  // sabe nombrar dice esto, y la de un producto lo nombra
  // (`ProductoQueNoSeEnvia`, sección 17 de `pedidosEnviarCancelar.mjs`).
  assert.match(fuenteRuta, /const MENSAJE_NO_SE_PUDO = "No se pudo enviar el pedido\. Probá de nuevo\.";/);
  assert.match(fuenteRuta, /return NextResponse\.json\(\{ ok: false, error: MENSAJE_NO_SE_PUDO \}, \{ status: 500 \}\);/);
  assert.doesNotMatch(fuenteRuta.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, ""), /error: "[^"]*\b(POS|interno)\b/i);
  assert.match(fuenteRuta, /ok:\s*true,\s*\n?\s*item:\s*transferencia/);
});

test("el servicio no conoce HTTP, sesión, permisos ni PosTransferencia", () => {
  const svc = fs.readFileSync(path.join(AQUI, "crearTransferencia.js"), "utf8");
  for (const prohibido of [
    "NextResponse", "getUsuarioSession", "checkPerm", "requirePerm",
    "req.json", "posTransferencia.findUnique", "posTransferencia.update",
    "posTransferencia.updateMany", "prisma.$transaction", "status: 4", "status: 5",
  ]) {
    assert.equal(svc.includes(prohibido), false, `el servicio no debería mencionar "${prohibido}"`);
  }
  // Sí debe aceptar el vínculo con la POS como dato.
  assert.match(svc, /posTransferenciaId/);
});

// ── 5. Documento de origen: POS manual vs venta interna (etapa 4) ─────────────

test("venta interna: persiste ventaId y deja posTransferenciaId en null", async () => {
  const tx = fakeTx();
  const { transferencia } = await crearTransferencia({
    ...BASE_ARGS,
    posTransferenciaId: null,
    ventaId: 555,
    politicaStockOrigen: SOLO_TRANSITO,
    tx,
    items: [item({ cantidad: 36, unidadEnviada: "UNIDAD", factorPackItem: 1 })],
  });
  const data = tx.calls.transferenciaCreate[0].data;
  assert.equal(data.ventaId, 555);
  assert.equal(data.posTransferenciaId, null);
  assert.equal(data.estado, "Enviada");
  assert.ok(data.fechaEnvio instanceof Date);
  assert.equal(transferencia.ventaId, 555);
});

test("flujo manual: conserva posTransferenciaId y ventaId queda null", async () => {
  const tx = fakeTx();
  await crearTransferencia({
    ...BASE_ARGS, // posTransferenciaId: 42
    tx,
    items: [item()],
  });
  const data = tx.calls.transferenciaCreate[0].data;
  assert.equal(data.posTransferenciaId, 42);
  assert.equal(data.ventaId, null, "por defecto no hay venta de origen");
});

test("rechaza los dos documentos de origen a la vez", async () => {
  const tx = fakeTx();
  await assert.rejects(
    () => crearTransferencia({
      ...BASE_ARGS, // posTransferenciaId: 42
      ventaId: 555,
      tx,
      items: [item()],
    }),
    (e) => {
      assert.equal(e.code, "ORIGEN_DOCUMENTAL_AMBIGUO");
      return true;
    }
  );
  // Se rechaza ANTES de tocar nada.
  assert.equal(tx.calls.stockLocalUpsert.length, 0);
  assert.equal(tx.calls.transferenciaCreate.length, 0);
});

test("los dos en null se siguen aceptando (compatibilidad, sin evidencia de romperlo)", async () => {
  const tx = fakeTx();
  const { transferencia } = await crearTransferencia({
    origenId: 1, destinoId: 2, creadoPorId: 7, tx, items: [item()],
  });
  assert.equal(transferencia.posTransferenciaId, null);
  assert.equal(transferencia.ventaId, null);
});

test("venta interna con SOLO_TRANSITO: NO descuenta cantidad, solo enTransito", async () => {
  const tx = fakeTx();
  await crearTransferencia({
    ...BASE_ARGS,
    posTransferenciaId: null,
    ventaId: 555,
    politicaStockOrigen: SOLO_TRANSITO,
    tx,
    items: [item({ cantidad: 1.925, unidadEnviada: "UNIDAD", factorPackItem: 1 })],
  });
  const mov = tx.calls.stockLocalUpsert[0];
  assert.deepEqual(mov.update, { enTransito: { increment: 1.925 } });
  assert.equal("cantidad" in mov.update, false, "el descuento ya lo hizo la venta");
  // Y apunta al ProductoLocal del ORIGEN.
  assert.equal(mov.where.localId_productoId.localId, 1);
  assert.equal(mov.where.localId_productoId.productoId, 11);
});

// ── LA TANDA 7 DE LA REGLA ÚNICA: EL PESO FIJO NO TIENE BULTO DE UNIDADES ────
//
// La ficha REAL del MANI CON CASCARA X2KG (id 1881), tal como la devolvió la
// consulta de solo lectura en producción el 2026-11-05: factor_pack 2,
// unidad_medida kg, compra por UNIDAD, pesoReferenciaKg 2, modoVentaDeposito
// PIEZA, pesoEsFijo true, modo_envio SOLO_UNIDAD. En el depósito se cuenta por
// bolsa de 2 kg y en los locales se vende por kilo, y la ficha está bien así.
//
// Antes de la tanda, 3 bolsas despachadas en BULTO descontaban 6 del depósito
// (3 × factor_pack) y ponían 6 en tránsito, mientras el local recibía 6 kg por
// 3 piezas y el tránsito bajaba 3. Las tres bolsas que sobraban salían del
// depósito sin llegar a ningún lado.
//
// El factor es el que calcula `pos-transferencias/enviar` —`comoViene(base)`,
// lo afirma `lib/unidades/stockPesoFijo.test.mjs` leyendo la ruta— y la
// presentación es la que congela esa misma ruta, armada con la misma llamada.
// La forma del detalle es la de la línea 15967 de la transferencia 498 de
// producción: presentacionEnvio PIEZA, cantidadPresentada, sueltas 0 y
// pesoPiezaKg 2.
const FICHA_1881 = {
  baseId: 1881, baseNombre: "MANI CON CASCARA X2KG", factorPack: 2, unidadMedida: "kg",
  modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 2, modoVentaDeposito: "PIEZA", pesoEsFijo: true,
  modoEnvio: "SOLO_UNIDAD",
};

/** Despacha `cantidad` del 1881 en `unidad`, como lo hace `enviar`, y lo recibe entero. */
function despacharYRecibir1881(opciones) {
  return despacharYRecibirFicha(FICHA_1881, opciones);
}

/**
 * Lo mismo para cualquier ficha (la ananá del alta desde el comprobante,
 * 2026-11-17). Devuelve además el detalle creado, para valorizarlo.
 */
async function despacharYRecibirFicha(ficha, { cantidad, unidad, factorPackItem }) {
  const pl = plOrigen(ficha);
  const base = pl.base;
  const factorPack = factorPackItem !== undefined ? factorPackItem : comoViene(base).factor;
  const d = presentacionDeProducto({
    unidadMedida: base.unidad_medida, factorPack: base.factor_pack, modoVentaDeposito: base.modoVentaDeposito,
    pesoReferenciaKg: base.pesoReferenciaKg, modoCompraProveedor: base.modoCompraProveedor,
    pesoEsFijo: base.pesoEsFijo, contadoEn: unidad,
  });
  const tx = fakeTx();
  await crearTransferencia({
    tx, ...BASE_ARGS,
    politicaStockOrigen: DESCONTAR_Y_TRANSITO,
    items: [{
      baseId: pl.baseId, productoLocalOrigenId: pl.id, cantidad, unidadEnviada: unidad, factorPack,
      productoLocalOrigen: pl,
      presentacion: {
        presentacionEnvio: d.presentacion, cantidadPresentada: cantidad, sueltasEnviadas: 0,
        factorPresentacion: agrupa(d.presentacion) ? d.factor : null,
        pesoPiezaKg: d.presentacion === PRESENTACION.PIEZA ? d.pesoPiezaKg : null,
      },
    }],
  });
  const salida = tx.calls.stockLocalUpsert[0].update;

  // La recepción, como `confirmar-recepcion`: el plan de la línea, y los kilos
  // si se despachó en piezas.
  const linea = { ...detallesCreados(tx)[0], id: 1, recibido: cantidad, producto: { base } };
  const plan = planificarRecepcion([linea]).planes.get(1);
  const entraAlLocal = esPiezaParaRecepcion(linea)
    ? piezasToKg(plan.recibida, pesoPiezaParaRecepcion(linea))
    : plan.recibidaUnidades;

  return {
    presentacion: d.presentacion,
    saleDelDeposito: salida.cantidad.decrement,
    entraAlTransito: salida.enTransito.increment,
    saleDelTransito: plan.enviadaUnidades,
    entraAlLocal,
    linea,
  };
}

// ── LA ANANÁ DEL ALTA DESDE EL COMPROBANTE (2026-11-17) ────────────────────
//
// Boleta del 16/11, "BIOM ANANA TROZ X500GR -20-": 3 bolsas por $ 16.463,62. El
// alta por kilo la crea con la ficha del maní (`fichaDeBolsaDePesoFijo(0,5)`) y
// el costo del kilo desde el de la bolsa (`costoPorKiloDeLaBolsa`). Recibidas
// las 3 en el depósito, se transfiere 1 a un local.
const COSTO_BOLSA_ANANA = Math.round((16463.62 / 3) * 100) / 100;
const COSTO_KILO_ANANA = costoPorKiloDeLaBolsa({ costoBolsa: COSTO_BOLSA_ANANA, pesoKg: 0.5 });
const FICHA_ANANA = (() => {
  const f = fichaDeBolsaDePesoFijo(0.5);
  return {
    baseId: 3990, baseNombre: "BIOM ANANA TROZ X500GR -20-", factorPack: f.factor_pack, unidadMedida: f.unidad_medida,
    modoCompraProveedor: f.modoCompraProveedor, pesoReferenciaKg: f.pesoReferenciaKg, modoVentaDeposito: f.modoVentaDeposito,
    pesoEsFijo: f.pesoEsFijo, modoEnvio: f.modo_envio,
    precio_costo: COSTO_KILO_ANANA, basePrecioCosto: COSTO_KILO_ANANA,
  };
})();

test("ANANÁ: 1 bolsa transferida descuenta 1 bolsa del depósito y el local recibe 0,5 kg", async () => {
  assert.equal(COSTO_BOLSA_ANANA, 5487.87);
  assert.equal(COSTO_KILO_ANANA, 10975.74, "5.487,87 ÷ 0,5 kg");
  for (const unidad of ["UNIDAD", "BULTO"]) {
    const r = await despacharYRecibirFicha(FICHA_ANANA, { cantidad: 1, unidad });
    assert.equal(r.presentacion, PRESENTACION.PIEZA, "la bolsa viaja como pieza");
    assert.equal(r.saleDelDeposito, 1, "el depósito cuenta bolsas");
    assert.equal(r.entraAlLocal, 0.5, "1 bolsa de 0,5 kg son 0,5 kg en el local");
    assert.equal(r.entraAlTransito, r.saleDelTransito, "el tránsito vuelve a cero");
  }
});

test("ANANÁ: la bolsa viaja valorizada a lo que costó la bolsa", async () => {
  const { linea } = await despacharYRecibirFicha(FICHA_ANANA, { cantidad: 1, unidad: "UNIDAD" });
  const remito = valorizarLineaDelRemito(linea, { origenEsDeposito: true });
  assert.equal(remito.costoPresentacion, 5487.87, "la bolsa a lo que dice el papel");
  assert.equal(Math.round(remito.subtotal * 100) / 100, 5487.87);
});

test("1881: 3 bolsas en BULTO descuentan 3 del depósito, el local recibe 6 kg y el tránsito vuelve a cero", async () => {
  const r = await despacharYRecibir1881({ cantidad: 3, unidad: "BULTO" });
  assert.equal(r.presentacion, PRESENTACION.PIEZA);
  assert.equal(r.saleDelDeposito, 3, "el depósito cuenta bolsas: 3 bolsas son 3, no 3 × factor_pack");
  assert.equal(r.entraAlLocal, 6, "3 piezas de 2 kg son 6 kg en el local");
  assert.equal(r.entraAlTransito, r.saleDelTransito, "lo que entra al tránsito al despachar sale entero al recibir");
});

test("1881: en UNIDAD da lo mismo que antes de la tanda — 3 del depósito, 6 kg al local", async () => {
  const r = await despacharYRecibir1881({ cantidad: 3, unidad: "UNIDAD" });
  assert.deepEqual(
    [r.saleDelDeposito, r.entraAlLocal, r.entraAlTransito, r.saleDelTransito],
    [3, 6, 3, 3]
  );
});

test("1881: sin factor en el ítem, crearTransferencia también lo lee con la pieza", async () => {
  const r = await despacharYRecibir1881({ cantidad: 3, unidad: "BULTO", factorPackItem: null });
  assert.equal(r.saleDelDeposito, 3);
  assert.equal(r.entraAlTransito, r.saleDelTransito);
});

test("contraprueba: un pack común de 12 despacha los mismos números que antes de la tanda", async () => {
  const pl = plOrigen({ factorPack: 12 });
  assert.equal(comoViene(pl.base).factor, 12, "el factor que calcula enviar para un pack de 12");
  for (const [cantidad, unidad, factorPackItem, esperado] of [
    [3, "BULTO", comoViene(pl.base).factor, 36],
    [5, "UNIDAD", comoViene(pl.base).factor, 5],
    [3, "BULTO", null, 36],
  ]) {
    const tx = fakeTx();
    await crearTransferencia({
      tx, ...BASE_ARGS,
      politicaStockOrigen: DESCONTAR_Y_TRANSITO,
      items: [item({ cantidad, unidadEnviada: unidad, factorPack: 12, factorPackItem })],
    });
    assert.deepEqual(
      tx.calls.stockLocalUpsert[0].update,
      { cantidad: { decrement: esperado }, enTransito: { increment: esperado } },
      `${cantidad} ${unidad}, factor del ítem ${factorPackItem}`
    );
  }
});
