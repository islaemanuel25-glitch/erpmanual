// RECIBIR UNA COMPRA A PROVEEDOR DE 150 RENGLONES, CONTRA POSTGRES (2026-12-24).
//
//   DATABASE_URL=… npm run test:db -- compraGrande
//
// El cierre que usa la pantalla corría con el tope de 5 s de Prisma y, cuando
// recibe un local, leía renglón por renglón. Acá se CUENTAN las lecturas (con
// `lib/contadorDeConsultas.mjs`) con 15 y con 150 renglones, en el depósito y
// en un local: tienen que ser las mismas. No se cronometra nada.
//
// Los renglones mezclan lo que cambia el camino: productos del depósito que el
// local tiene y que no tiene, exclusivos del local (los únicos cuyo costo mueve
// un local), márgenes propios, de la ficha, recargo fijo y sin regla, packs con
// sueltas, fiambre, renglones que no llegaron y un producto en dos renglones.
//
// La doble recepción ya la prueban `recepcionCompras.mjs` (sección 11, el
// depósito) y `pagarDesdeElPos.mjs` (sección 10.ter, un local).
//
// Con `VOLCADO=<archivo>` escribe el conteo y todo lo que quedó en la base, sin
// las horas: así se comparó el código de antes del arreglo con el de ahora.

import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";
import { contadorDeConsultas } from "./lib/contadorDeConsultas.mjs";
import { conFallaForzada, loEscrito } from "./lib/escritoEnTransferencias.mjs";

// Solo la app habla a través del contador: lo que lee la prueba no se cuenta.
const urlDirecta = process.env.DATABASE_URL;
const c = await crearClientePrisma({ nivel: ESCRITURA, url: urlDirecta });
const consultas = await contadorDeConsultas(urlDirecta);
process.env.DATABASE_URL = consultas.url;

const { default: prismaDeLaApp } = await import("../../lib/prisma.js");
const jwt = (await import("jsonwebtoken")).default;
const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { conAuditoriaPropia, getStore } = await import("../../lib/auditoria/contexto.js");
const { PERMISO_REGISTRAR_PAGOS } = await import("../../lib/finanzas/pagosProveedores.js");
const { POST: recibir } = await import("../../app/api/compras-proveedor/recibir/[id]/route.js");

const TABLAS = [
  "StockLocal", "MovimientoStock", "ProductoBase", "ProductoLocal", "CostoBaseVersion", "CostoUbicacionVersion", "PrecioVentaVersion",
  "PedidoProveedor", "PedidoProveedorDetalle", "CuentaPorPagarProveedor", "PagoProveedor", "CompraConSaldo", "Notificacion", "AuditoriaBitacora",
];
const PERMISOS = ["compras.ver", "compras.crear", "compras.recibir", PERMISO_REGISTRAR_PAGOS];

if (!process.env.AUTH_SECRET) {
  process.exitCode = 1;
  throw new Error("falta AUTH_SECRET: la prueba firma sus sesiones");
}

// ── LA SIEMBRA ─────────────────────────────────────────────────────────────

const rol = await c.rol.create({ data: { nombre: "ci-compra-grande", permisos: PERMISOS } });
const grupo = await c.grupo.create({ data: { nombre: "ci-compra-grande" } });
const dep = await c.local.create({ data: { nombre: "ci-deposito", es_deposito: true } });
const local = await c.local.create({ data: { nombre: "ci-local" } });
const otro = await c.local.create({ data: { nombre: "ci-otro" } });
await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
for (const l of [local, otro]) await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: l.id } });
const proveedor = await c.proveedor.create({ data: { nombre: "ci-proveedor" } });
const sesiones = new Map();
for (const l of [dep, local]) {
  const u = await c.usuario.create({ data: { nombre: l.nombre, email: `${l.nombre}@ci.local`, passwordHash: "x", rolId: rol.id, localId: l.id } });
  sesiones.set(l.id, jwt.sign({ id: u.id, nombre: u.nombre, email: u.email, localId: l.id, permisos: PERMISOS }, process.env.AUTH_SECRET, { expiresIn: "1h" }));
}

const FICHAS = [
  { unidad_medida: "unidad", margen: 40 },
  { unidad_medida: "pack", factor_pack: 12, margen: 30, redondeo_100: true },
  { unidad_medida: "unidad" },
  { unidad_medida: "kg", modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 0.5, modoVentaDeposito: "PESO", margen: 50 },
  { unidad_medida: "pack", factor_pack: 6, margen: 25 },
];
const REGLAS = [{ margen: 35 }, {}, { reglaPrecio: "RECARGO_FIJO_UNIDAD", recargoFijoUnidad: 20 }];
const costoDe = (i) => 1000 + i;

/**
 * El producto `i` de una tanda. En un local: uno de cada tres es exclusivo
 * suyo (y de ésos, uno de cada dos todavía no tiene ubicación en el local) y
 * de los del depósito el local tiene la mitad.
 */
async function sembrarProducto(tanda, i, dueno) {
  const enLocal = dueno.id === local.id;
  const exclusivo = enLocal && i % 3 === 0;
  const base = await c.productoBase.create({
    data: {
      grupoId: grupo.id, nombre: `${tanda} ${String(i).padStart(3, "0")}`, precio_costo: costoDe(i), precio_venta: costoDe(i) * 2,
      creadoEnLocalId: exclusivo ? local.id : dep.id, ...FICHAS[i % FICHAS.length],
    },
  });
  const ubicaciones = [dep, otro, ...(i % 2 === 0 ? [local] : [])];
  let delDeposito = null;
  for (const [n, l] of ubicaciones.entries()) {
    const pl = await c.productoLocal.create({ data: { localId: l.id, baseId: base.id, precio_costo: costoDe(i), precio_venta: costoDe(i) * 2, ...REGLAS[(i + n) % REGLAS.length] } });
    if (l.id === dep.id) delDeposito = pl.id;
  }
  return { base, delDeposito, exclusivo, ficha: FICHAS[i % FICHAS.length], teniaElLocal: i % 2 === 0 };
}

const NO_LLEGO = (i) => i % 10 === 9;
const TOTAL = 50_000;

/** Una compra de `renglones` líneas, enviada, y el cuerpo con el que la pantalla la cierra. La última línea repite el producto de la primera. */
async function compraEnviada(tanda, renglones, dueno) {
  const productos = [];
  for (let i = 0; i < renglones - 1; i++) productos.push(await sembrarProducto(tanda, i, dueno));
  const lineas = [...productos.map((p, i) => ({ p, i })), { p: productos[0], i: 0, repetida: true }];
  const pedido = await c.pedidoProveedor.create({
    data: { grupoId: grupo.id, depositoId: dep.id, creadoEnLocalId: dueno.id, proveedorId: proveedor.id, estado: "ENVIADO" },
  });
  const cuerpo = {
    recibidos: {}, sueltas: {}, fisicas: {}, kgRecibidos: {}, costosAceptados: [],
    pagoAlProveedor: {
      estado: "PARCIAL", totalAPagar: String(TOTAL), totalConfirmado: true, saldoConfirmado: TOTAL - 20_000,
      pago: { medio: "TRANSFERENCIA", monto: "20000" },
    },
  };
  for (const l of lineas) {
    const d = await c.pedidoProveedorDetalle.create({
      data: { pedidoId: pedido.id, productoLocalId: l.p.delDeposito, cantidad: 3, unidad: "BULTO", precioCosto: costoDe(l.i) + (l.repetida ? 40 : 20) },
    });
    l.detalleId = d.id;
    l.recibido = NO_LLEGO(l.i) ? 0 : 3;
    l.entra = l.recibido * (l.p.ficha.factor_pack ?? 1);
    cuerpo.recibidos[d.id] = l.recibido;
    if (l.recibido === 0) continue;
    if (l.p.ficha.factor_pack === 12) { l.entra += 5; cuerpo.sueltas[d.id] = 5; cuerpo.fisicas[d.id] = l.entra; }
    if (l.p.ficha.unidad_medida === "kg") { l.entra = 1.75; cuerpo.kgRecibidos[d.id] = 1.75; }
    cuerpo.costosAceptados.push(d.id);
  }
  return { id: pedido.id, dueno, lineas, cuerpo };
}

/** Cierra por la ruta. La Bitácora se vuelca a mano (en un script no hay `after()`), y sin contarla: corre después de la respuesta. */
const cerrar = (compra) => conAuditoriaPropia(async () => {
  // El primer renglón se editó después de cargarlo: Postgres lo devuelve último
  // si no se le pide un orden, y el costo del producto repetido sería el suyo.
  await c.$executeRawUnsafe(`UPDATE "PedidoProveedorDetalle" SET "cantidad" = "cantidad" WHERE "id" = ${compra.lineas[0].detalleId}`);
  await c.$executeRawUnsafe(`ANALYZE "PedidoProveedorDetalle"`);
  const antes = consultas.contar();
  const res = await recibir(
    new Request(`http://ci/api/compras-proveedor/recibir/${compra.id}`, {
      method: "POST",
      headers: { cookie: `erpazul_sesion=${sesiones.get(compra.dueno.id)}`, "content-type": "application/json" },
      body: JSON.stringify(compra.cuerpo),
    }),
    { params: Promise.resolve({ id: String(compra.id) }) }
  );
  const cuerpo = await res.json();
  const despues = consultas.contar();
  await flushAuditoria(c, getStore());
  return { status: res.status, cuerpo, conteo: { lecturas: despues.lecturas - antes.lecturas, sentencias: despues.sentencias - antes.sentencias } };
});
async function cerrarBien(compra) {
  const r = await cerrar(compra);
  assert.equal(r.status, 200, JSON.stringify(r.cuerpo).slice(0, 400));
  return r.conteo;
}

/** Lo que entró, a dónde y con qué costo, contra lo que la compra decía. */
async function quedoBien({ id, dueno, lineas }) {
  const enLocal = dueno.id === local.id;
  for (const { p, i } of lineas.slice(0, -1)) {
    const suyas = lineas.filter((l) => l.p === p);
    const entra = suyas.reduce((t, l) => t + l.entra, 0);
    const pls = await c.productoLocal.findMany({ where: { baseId: p.base.id }, include: { stock: true } });
    const propio = pls.find((x) => x.localId === dueno.id);
    if (enLocal && entra === 0) assert.equal(!!propio, p.teniaElLocal, `${p.base.nombre}: lo que no llegó no se da de alta`);
    else assert.equal(Number(propio.stock.reduce((t, s) => t + Number(s.cantidad), 0)), entra, `${p.base.nombre}: stock`);
    assert.equal(pls.filter((x) => x.localId !== dueno.id).flatMap((x) => x.stock).length, 0, `${p.base.nombre}: entró en otra ubicación`);
    // El costo lo mueve solo el dueño del producto; con dos renglones, gana el segundo.
    const escribe = entra > 0 && (!enLocal || p.exclusivo);
    const costo = escribe ? costoDe(i) + (suyas.length > 1 ? 40 : 20) : costoDe(i);
    const base = await c.productoBase.findUnique({ where: { id: p.base.id } });
    assert.equal(Number(base.precio_costo), costo, `${p.base.nombre}: costo de la ficha`);
    for (const x of pls) assert.equal(Number(x.precio_costo), costo, `${p.base.nombre}: costo en la ubicación ${x.localId}`);
  }
  const cuenta = await c.cuentaPorPagarProveedor.findUnique({ where: { pedidoProveedorId: id }, include: { pagos: true } });
  assert.deepEqual([Number(cuenta.total), cuenta.pagos.map((x) => Number(x.monto))], [TOTAL, [20_000]]);
}

// ── LAS PRUEBAS ────────────────────────────────────────────────────────────

const conteo = {};
for (const [donde, dueno] of [["el depósito", dep], ["un local", local]]) {
  test(`150 renglones en ${donde}: entra lo que tiene que entrar y las lecturas son las mismas que con 15`, async () => {
    // Una primera, que no se mide: deja las conexiones y las cachés como en marcha.
    await cerrarBien(await compraEnviada(`${donde} arranque`, 6, dueno));
    const chica = await compraEnviada(`${donde} chica`, 15, dueno);
    const grande = await compraEnviada(`${donde} grande`, 150, dueno);
    conteo[donde] = { 15: await cerrarBien(chica), 150: await cerrarBien(grande) };
    console.log(`# ${donde}: ${JSON.stringify(conteo[donde])}`);
    for (const compra of [chica, grande]) await quedoBien(compra);
    if (process.env.VOLCADO) writeFileSync(process.env.VOLCADO, JSON.stringify({ conteo, ...(await loEscrito(c, TABLAS)) }));
    assert.ok(conteo[donde][150].sentencias > conteo[donde][15].sentencias, "el contador no está contando");
    assert.equal(conteo[donde][150].lecturas, conteo[donde][15].lecturas, "el cierre volvió a leer renglón por renglón");
  });

  test(`si falla en el último renglón en ${donde} no queda nada escrito, y después se puede recibir`, async () => {
    const compra = await compraEnviada(`${donde} falla`, 15, dueno);
    const previo = await loEscrito(c, TABLAS);
    await conFallaForzada(c, { tabla: "PedidoProveedorDetalle", cuando: `OLD."id" = ${compra.lineas.at(-1).detalleId}` }, async () => {
      assert.equal((await cerrar(compra)).status, 500, "la falla forzada tenía que cortar el cierre");
    });
    assert.deepEqual(await loEscrito(c, TABLAS), previo, "quedó algo escrito de una recepción que falló");
    await cerrarBien(compra);
    await quedoBien(compra);
  });
}

test.after(async () => {
  await prismaDeLaApp.$disconnect();
  await c.$disconnect();
  await consultas.cerrar();
});
