// LA MEDICIÓN DE DAÑOS DE LA AUDITORÍA DEL 2026-12-18, CONTRA POSTGRES.
//
//   DATABASE_URL=… npm run test:db -- medirDanosAuditoria
//
// `scripts/medir-danos-auditoria.mjs` se corre UNA vez contra producción, así
// que lo que encuentre tiene que ser exactamente lo que hay. Acá se arma, en una
// base descartable, UN caso de cada defecto y al lado uno PARECIDO que no lo es
// —la misma firma con la clave de idempotencia, a más de dos minutos, con la
// escala correcta…—, se corre el script como se va a correr (proceso aparte,
// por la fábrica en LECTURA, escribiendo el JSON) y se exige que encuentre esos
// casos y ninguno más.
//
// Los casos se escriben a mano porque el código de hoy ya no los produce: ESE
// es el arreglo. Lo que sí pasa por el camino de la app es el libro: los
// movimientos de stock los escribe el trigger de StockLocal con el origen que
// declara `declararOrigenDeStock`, y las reinterpretaciones el de la ficha.
// Ninguna escritura directa al libro.
//
// Y la otra mitad: que el script NO PUEDE escribir. Se intenta un INSERT dentro
// de `enLecturaSola` y PostgreSQL lo rechaza (25006); la contraprueba hace el
// mismo INSERT en una transacción común y pasa.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
const { crearProductoVendible, abrirTurnoDePrueba } = await import("./fixturePos.mjs");
const { declararOrigenDeStock } = await import("../../lib/stock/libro/libroStock.js");
const { costoPorUnidadFisica } = await import("../../lib/conversiones/costoPorUnidadFisica.js");
const { enLecturaSola, MEDICIONES } = await import("../medir-danos-auditoria.mjs");

const RAIZ = path.resolve(import.meta.dirname, "../..");
const [{ base }] = await c.$queryRaw`SELECT current_database() AS "base"`;
assert.match(base, /_t_|_contra_/, `corre sobre una copia descartable del runner, no sobre ${base}`);

// ── LO COMÚN ───────────────────────────────────────────────────────────────

const marca = `ci-danos-${Date.now()}`;
const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
const mini = await c.local.create({ data: { nombre: `${marca}-mini` } });
const rol = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
const usuario = await c.usuario.create({ data: { nombre: `${marca}-u`, email: `${marca}@ci.local`, passwordHash: "x", rolId: rol.id, localId: dep.id, activo: true } });
const interno = await c.cliente.create({ data: { grupoId: grupo.id, localId: dep.id, nombre: `${marca}-mini (interno)`, localVinculadoId: mini.id } });
const cliente = await c.cliente.create({ data: { grupoId: grupo.id, localId: mini.id, nombre: `${marca}-cliente` } });
const ahora = Date.now();
const hace = (seg) => new Date(ahora - seg * 1000);

let numero = 0;
const venta = (localId, total, extra = {}) =>
  c.venta.create({ data: { localId, vendedorId: usuario.id, numero: ++numero, subtotal: total, total, formaPago: "EFECTIVO", ...extra } });
// Con costo, como lo congela la venta: un renglón a costo 0 es el caso de AUD-56.
const detalle = (ventaId, p, nombre, datos) =>
  c.ventaDetalle.create({ data: { ventaId, productoBaseId: p.baseId, productoLocalId: p.productoLocalId, nombre, precio: 1000, subtotal: 1000, precioCosto: 600, ...datos } });
const producto = async (localId, nombre, ficha, stock = 1000) => {
  const p = await crearProductoVendible(c, { grupoId: grupo.id, localId, nombre: `${marca}-${nombre}`, stock });
  if (ficha) await c.productoBase.update({ where: { id: p.baseId }, data: ficha });
  return p;
};
const stockLocal = (p) => c.stockLocal.findFirst({ where: { productoId: p.productoLocalId } });
/** Mueve el stock como la app: el origen declarado en la transacción y el trigger escribe el libro. */
const moverStock = (p, cantidad, origen, referencia) =>
  c.$transaction(async (tx) => {
    await declararOrigenDeStock(tx, { origen, referencia: String(referencia) });
    const s = await tx.stockLocal.findFirst({ where: { productoId: p.productoLocalId } });
    await tx.stockLocal.update({ where: { id: s.id }, data: { cantidad } });
  });
/** Cambia la escala de la ficha como `cambioDeEscala`: la ficha primero, después el stock, en una transacción. */
const cambiarEscala = (p, nuevo, cantidad) =>
  c.$transaction(async (tx) => {
    await declararOrigenDeStock(tx, { origen: "CAMBIO_DE_ESCALA", referencia: String(p.baseId) });
    await tx.productoBase.update({ where: { id: p.baseId }, data: { sueltos_por_unidad: nuevo } });
    const s = await tx.stockLocal.findFirst({ where: { productoId: p.productoLocalId } });
    await tx.stockLocal.update({ where: { id: s.id }, data: { cantidad } });
  });

/** Lo que el script tiene que encontrar: clave → casos. Lo que no esté acá, no lo tiene que encontrar. */
const esperado = new Map(MEDICIONES.map((m) => [m.clave, []]));
const espera = (clave, ...casos) => esperado.get(clave).push(...casos);

// ── AUD-31: bolsa por pieza vendida en el depósito y descontada de a una ─────

const bolsa = await producto(dep.id, "BOLSA X6", { unidad_medida: "pack", factor_pack: 6, modoVentaDeposito: "PIEZA", pesoReferenciaKg: 1 });
const bolsaMini = await c.productoLocal.create({ data: { localId: mini.id, baseId: bolsa.baseId, nombre: `${marca}-BOLSA X6`, activo: true } });
{
  const v = await venta(dep.id, 2000);
  await detalle(v.id, bolsa, "BOLSA X6", { cantidad: 2, cantidadStock: 2 }); // debía descontar 12
  await c.transferencia.create({ data: { origenId: dep.id, destinoId: mini.id, ventaId: v.id } });
  espera("AUD-31", `venta ${v.id} · ficha ${bolsa.baseId}`);
  // Parecido: la misma ficha descontada bien.
  const bien = await venta(dep.id, 2000);
  await detalle(bien.id, bolsa, "BOLSA X6", { cantidad: 2, cantidadStock: 12 });
}

// ── AUD-41: venta interna fiada cuya cuenta corriente no bajó con el faltante ──

{
  const v = await venta(dep.id, 900, { clienteId: interno.id, esFiado: true, formaPago: "FIADO" });
  await c.movimientoCuenta.create({ data: { grupoId: grupo.id, localId: dep.id, clienteId: interno.id, tipo: "VENTA", direccion: "DEBITO", monto: 1000, ventaId: v.id } });
  espera("AUD-41", `venta ${v.id}`);
  const bien = await venta(dep.id, 500, { clienteId: interno.id, esFiado: true, formaPago: "FIADO" });
  await c.movimientoCuenta.create({ data: { grupoId: grupo.id, localId: dep.id, clienteId: interno.id, tipo: "VENTA", direccion: "DEBITO", monto: 500, ventaId: bien.id } });
}

// ── AUD-23: pago y ajuste de cuenta corriente repetidos ─────────────────────

const mov = (tipo, direccion, monto, nota, segundos, extra = {}) =>
  c.movimientoCuenta.create({ data: { grupoId: grupo.id, localId: mini.id, clienteId: cliente.id, tipo, direccion, monto, nota, userId: usuario.id, createdAt: hace(segundos), ...extra } });
{
  const a = await mov("PAGO", "CREDITO", 300, "pago", 600);
  const b = await mov("PAGO", "CREDITO", 300, "pago", 570);
  espera("AUD-23 pago", `pago ${a.id} repetido en ${b.id}`);
  // Parecido: el mismo pago a tres minutos, que es otro pago.
  await mov("PAGO", "CREDITO", 400, "pago", 900);
  await mov("PAGO", "CREDITO", 400, "pago", 720);

  const x = await mov("AJUSTE", "DEBITO", 200, "ajuste", 500);
  const y = await mov("AJUSTE", "DEBITO", 200, "ajuste", 490);
  espera("AUD-23 ajuste", `ajuste ${x.id} repetido en ${y.id}`);
  // Parecido: el segundo trae clave de idempotencia, o sea que es de después del arreglo.
  await mov("AJUSTE", "DEBITO", 250, "ajuste", 400);
  await mov("AJUSTE", "DEBITO", 250, "ajuste", 390, { idempotencyKey: `${marca}-k1` });
}

// ── AUD-24: Caja +/− repetido ───────────────────────────────────────────────

const turnoMini = await abrirTurnoDePrueba(c, { localId: mini.id, vendedorId: usuario.id });
{
  const caja = (tipo, monto, motivo, segundos) => c.cajaMovimiento.create({ data: { turnoId: turnoMini.id, usuarioId: usuario.id, tipo, monto, motivo, createdAt: hace(segundos) } });
  const a = await caja("EGRESO", 150, "Flete", 300);
  const b = await caja("EGRESO", 150, "Flete", 280);
  espera("AUD-24", `movimiento ${a.id} repetido en ${b.id}`);
  // Parecido: dos retiros de recaudación iguales, que tienen su propio circuito.
  await caja("EGRESO", 5000, "Retiro de recaudación", 250);
  await caja("EGRESO", 5000, "Retiro de recaudación", 240);
}

// ── AUD-26: ajuste manual de stock repetido ─────────────────────────────────

const yerba = await producto(mini.id, "YERBA");
{
  const ajuste = (anterior, nueva, segundos) =>
    c.auditoriaStock.create({ data: { grupoId: grupo.id, localId: mini.id, productoLocalId: yerba.productoLocalId, userId: usuario.id, accion: "AJUSTE_SUMAR", cantidadAnterior: anterior, cantidadNueva: nueva, motivoPrincipal: "Sobrante", motivo: "conteo", createdAt: hace(segundos) } });
  const a = await ajuste(10, 15, 200);
  const b = await ajuste(15, 20, 180);
  espera("AUD-26", `ajuste ${a.id} repetido en ${b.id}`);
  // Parecido: el segundo no arranca donde terminó el primero.
  await ajuste(30, 35, 170);
  await ajuste(36, 41, 160);
}

// ── AUD-21: cambio de escala que pisó una venta del medio ───────────────────

// Sin `sueltos_por_unidad` la escala es 1 (la base no acepta un 1 escrito).
const pila = await producto(mini.id, "PILA", null, 8);
const pila2 = await producto(mini.id, "PILA OTRA", null, 8);
{
  await moverStock(pila, 7, "VENTA", 999999);
  await cambiarEscala(pila, 6, 41); // 8 × 6 = 48 leído antes de la venta, menos uno: 41. Debía ser 42.
  const [{ id }] = await c.$queryRaw`SELECT max(id) AS id FROM "MovimientoStock" WHERE "productoLocalId" = ${pila.productoLocalId}`;
  espera("AUD-21", `movimiento ${id} (venta 999999)`);
  // Parecido: los mismos números, pero lo del medio fue una compra, que no es una venta confirmada.
  await moverStock(pila2, 7, "COMPRA_PROVEEDOR", 1);
  await cambiarEscala(pila2, 6, 41);
}

// ── AUD-22: venta que descontó con la escala vieja ──────────────────────────

const vela = await producto(mini.id, "VELA");
await cambiarEscala(vela, 6, 6000);
{
  const v = await venta(mini.id, 1000);
  await detalle(v.id, vela, "VELA", { cantidad: 2, cantidadStock: 2, sueltosPorUnidadCongelado: null }); // debía descontar 12
  await moverStock(vela, 5998, "VENTA", v.id);
  const [{ id }] = await c.$queryRaw`SELECT max(id) AS id FROM "MovimientoStock" WHERE "productoLocalId" = ${vela.productoLocalId}`;
  espera("AUD-22", `venta ${v.id} · ficha ${vela.baseId} · movimiento ${id}`);
  // Parecido: la venta siguiente, ya con la escala nueva.
  const bien = await venta(mini.id, 1000);
  await detalle(bien.id, vela, "VELA", { cantidad: 2, cantidadStock: 12, sueltosPorUnidadCongelado: 6 });
  await moverStock(vela, 5986, "VENTA", bien.id);
}

// ── AUD-22b: anulación que devolvió con la escala vieja ─────────────────────

const fosforo = await producto(mini.id, "FOSFORO");
await cambiarEscala(fosforo, 6, 6000);
{
  const anular = async (v, devuelto, cantidad) => {
    const vc = await c.ventaCorreccion.create({ data: { ventaId: v.id, tipo: "ANULACION", motivo: "prueba", versionAntes: 1, versionDespues: 2, totalAnterior: 1000, totalNuevo: 0, diferencia: -1000, snapshotAntes: {}, snapshotDespues: {} } });
    await moverStock(fosforo, cantidad, "ANULACION_VENTA", vc.id);
    const [{ id }] = await c.$queryRaw`SELECT max(id) AS id FROM "MovimientoStock" WHERE "productoLocalId" = ${fosforo.productoLocalId}`;
    return id;
  };
  const v = await venta(mini.id, 1000);
  await detalle(v.id, fosforo, "FOSFORO", { cantidad: 2, cantidadStock: 2, sueltosPorUnidadCongelado: null });
  const id = await anular(v, 2, 6002); // debía devolver 12
  espera("AUD-22b", `movimiento ${id} (venta ${v.id})`);
  const bien = await venta(mini.id, 1000);
  await detalle(bien.id, fosforo, "FOSFORO", { cantidad: 2, cantidadStock: 2, sueltosPorUnidadCongelado: null });
  await anular(bien, 12, 6014);
}

// ── AUD-55: caja cerrada con un retiro a medio contar ───────────────────────

{
  const turno = async () => c.turno.create({ data: { localId: dep.id, vendedorId: usuario.id, montoInicial: 0, apertura: hace(7200), cierre: hace(600) } });
  const retiro = (t, datos) =>
    c.retiroPreparacion.create({ data: { token: `${marca}-${t.id}`, turnoId: t.id, localId: dep.id, iniciadoPorUsuarioId: usuario.id, corteEn: hace(1200), efectivoEsperadoCorte: 8000, desgloseCambio: {}, totalCambio: 0, efectivoRetiradoEsperado: 5000, idempotencyKey: `${marca}-r${t.id}`, ...datos } });
  const t1 = await turno();
  const r = await retiro(t1, {});
  espera("AUD-55", `retiro ${r.id} (turno ${t1.id})`);
  // Parecido: el retiro se confirmó antes del cierre.
  await retiro(await turno(), { estado: "CONFIRMADO", confirmadoEn: hace(900) });
}

// ── AUD-42: puntos que no se acreditaron ────────────────────────────────────

await c.puntosConfigLocal.create({ data: { grupoId: grupo.id, localId: mini.id, activo: true, reglasJson: { puntosPorPeso: 0.01 } } });
{
  const v = await venta(mini.id, 1000, { clienteId: cliente.id, puntosAcreditables: 50 });
  espera("AUD-42 desde el arreglo", `venta ${v.id}`);
  const bien = await venta(mini.id, 1000, { clienteId: cliente.id, puntosAcreditables: 30 });
  await c.clientePuntoMovimiento.create({ data: { grupoId: grupo.id, localId: mini.id, clienteId: cliente.id, direccion: "CREDITO", tipo: "ACREDITACION", puntos: 30, ventaId: bien.id } });

  const vieja = await venta(mini.id, 2000, { clienteId: cliente.id });
  espera("AUD-42 historia", `venta ${vieja.id}`);
  // Parecido: una venta vieja que no llegaba a un punto.
  await venta(mini.id, 50, { clienteId: cliente.id });
}

// ── AUD-57: pedido a proveedor creado dos veces ─────────────────────────────
//
// La forma que dejaba el doble envío: el mismo carrito dos veces a 40 s, y los
// dos recibidos y pagados. Los parecidos que no lo son: el mismo carrito a tres
// minutos (otro pedido), otra cantidad, otra ubicación, y un nacido de factura
// al lado de uno común.
const pedidoCon = (proveedorId, segundos, { localId = mini.id, cantidad = 2, renglones = true, ...extra } = {}) =>
  c.pedidoProveedor.create({
    data: {
      grupoId: grupo.id, depositoId: dep.id, creadoEnLocalId: localId, proveedorId, creadoPorId: usuario.id, createdAt: hace(segundos), ...extra,
      ...(renglones ? { detalles: { create: [{ productoLocalId: lata.productoLocalId, cantidad, unidad: "UNIDAD", precioCosto: 600 }] } } : {}),
    },
  });
const recibidoYPagado = async (p) => {
  await c.pedidoProveedor.update({ where: { id: p.id }, data: { estado: "RECIBIDO", fechaRecibido: new Date(), totalReal: 5000 } });
  const cuenta = await c.cuentaPorPagarProveedor.create({ data: { grupoId: grupo.id, pedidoProveedorId: p.id, proveedorId: p.proveedorId, localGastoId: mini.id, total: 5000, creadoPorId: usuario.id } });
  await c.pagoProveedor.create({ data: { cuentaId: cuenta.id, monto: 5000, fecha: new Date(), medio: "TRANSFERENCIA", localOrigenId: mini.id, usuarioId: usuario.id, idempotencyKey: `${marca}-pago-${p.id}` } });
};
// (Los pedidos se arman abajo, después de la lata de AUD-56.)

// ── AUD-60: saldo de puntos negativo ────────────────────────────────────────
//
// La forma que dejaba el cruce, con los movimientos que escribían la venta, el
// canje y la anulación: +100 de la venta, −100 del canje y −90 de la anulación
// (lo que no le quedaba). El parecido es el mismo cliente sin la anulación,
// en 0, y el `cliente` de arriba, con saldo positivo.
{
  const movimiento = (clienteId, direccion, tipo, puntos, nota) =>
    c.clientePuntoMovimiento.create({ data: { grupoId: grupo.id, localId: mini.id, clienteId, direccion, tipo, puntos, nota } });
  const negativo = await c.cliente.create({ data: { grupoId: grupo.id, localId: mini.id, nombre: `${marca}-negativo` } });
  await movimiento(negativo.id, "CREDITO", "ACREDITACION", 100, "Venta #1");
  await movimiento(negativo.id, "DEBITO", "CANJE", 100, "Venta #2");
  await movimiento(negativo.id, "DEBITO", "AJUSTE", 90, "Anulación de venta #1");
  espera("AUD-60", `cliente ${negativo.id}`);
  const enCero = await c.cliente.create({ data: { grupoId: grupo.id, localId: mini.id, nombre: `${marca}-en-cero` } });
  await movimiento(enCero.id, "CREDITO", "ACREDITACION", 100, "Venta #3");
  await movimiento(enCero.id, "DEBITO", "CANJE", 100, "Venta #4");
}

// ── AUD-56: renglón congelado con costo 0 ───────────────────────────────────

const lata = await producto(mini.id, "LATA");
{
  const v = await venta(mini.id, 3000);
  const d = await detalle(v.id, lata, "LATA", { cantidad: 3, cantidadStock: 3, precioCosto: 0 });
  espera("AUD-56", `renglón ${d.id} de la venta ${v.id}`);
  // Parecidos: la misma venta anulada, y un servicio (que no tiene costo de stock).
  const anulada = await venta(mini.id, 3000, { anuladaEn: hace(60) });
  await detalle(anulada.id, lata, "LATA", { cantidad: 3, cantidadStock: 3, precioCosto: 0 });
  const servicio = await venta(mini.id, 1000);
  await detalle(servicio.id, lata, "CARGA SUBE", { cantidad: 1, cantidadStock: 1, precioCosto: 0, esServicio: true });
}
// Contraprueba (2026-12-21): sin el filtro de "debía tener costo" el chicle
// entra como caso, y sin `valorizar` la lata da $ 2.700: rojo las dos.
// La ficha de la lata sube DESPUÉS de la venta: la ganancia inflada es la del
// costo de ese momento ($ 600 × 3), no la del de hoy ($ 900 × 3). El trigger de
// la ficha lo anota en el libro de costos, como en producción.
await c.productoBase.update({ where: { id: lata.baseId }, data: { precio_costo: 900 } });
// Parecido: un producto que NO tenía costo cuando se vendió. Su 0 era verdad,
// aunque hoy tenga costo: no es un caso.
const chicle = await producto(mini.id, "CHICLE", { precio_costo: 0 });
{
  const v = await venta(mini.id, 1000);
  await detalle(v.id, chicle, "CHICLE", { cantidad: 2, cantidadStock: 2, precioCosto: 0 });
  await c.productoBase.update({ where: { id: chicle.baseId }, data: { precio_costo: 300 } });
}

// Los pedidos de AUD-57 (las piezas están arriba, en su sección).
// Contraprueba (2026-12-21): con la ventana en 5 minutos el de tres minutos
// entra como caso, y sin la firma de los renglones entra el de otra cantidad:
// rojo las dos.
{
  const prov = await c.proveedor.create({ data: { nombre: `${marca}-distribuidora` } });
  const a = await pedidoCon(prov.id, 900);
  const b = await pedidoCon(prov.id, 860);
  await recibidoYPagado(a);
  await recibidoYPagado(b);
  espera("AUD-57", `pedidos #${a.id} y #${b.id}`);
  // Parecidos. Otra cantidad, a 20 s del segundo: es otro carrito.
  await pedidoCon(prov.id, 840, { cantidad: 3 });
  // El mismo carrito en el depósito, a 10 s: otra ubicación.
  await pedidoCon(prov.id, 850, { localId: dep.id });
  // Un nacido de factura (sin renglones) a 5 s del primero: otro origen.
  await pedidoCon(prov.id, 895, { renglones: false, nacidoDeFactura: true, estado: "ENVIADO" });
  // El mismo carrito a tres minutos, de otro proveedor para no encadenarse.
  const otro = await c.proveedor.create({ data: { nombre: `${marca}-mayorista` } });
  await pedidoCon(otro.id, 600);
  await pedidoCon(otro.id, 420);
}

// ── AUD-58: pedido al depósito duplicado ────────────────────────────────────
//
// La forma que dejaba: dos pedidos del mini al depósito con el mismo renglón a
// 30 s, y el depósito preparó y despachó los dos. Los parecidos que no lo son:
// otra cantidad a 10 s del segundo (otro pedido), el mismo renglón para otro
// local a 5 s (otro par), y el mismo renglón a tres minutos en un tercer local
// para no encadenarse con los de arriba.
// Contraprueba (2026-12-21): con la ventana en 5 minutos entra el de tres
// minutos, y sin la firma de los renglones entra el de otra cantidad: rojo las
// dos.
{
  const pedidoAlDeposito = async (destinoId, segundos, { cantidad = 4, estado = "Borrador", preparado = null } = {}) => {
    const p = await c.posTransferencia.create({ data: { origenId: dep.id, destinoId, usuarioId: usuario.id, estado, createdAt: hace(segundos) } });
    await c.posTransferenciaDetalle.create({
      data: { posTransferenciaId: p.id, productoId: bolsa.productoLocalId, sugerido: cantidad, unidadSugerida: "UNIDAD", preparado, revisadoEn: preparado === null ? null : new Date() },
    });
    return p;
  };
  const a = await pedidoAlDeposito(mini.id, 900, { estado: "Enviado", preparado: 4 });
  const b = await pedidoAlDeposito(mini.id, 870, { estado: "Enviado", preparado: 4 });
  espera("AUD-58", `pedidos al depósito #${a.id} y #${b.id}`);
  await pedidoAlDeposito(mini.id, 860, { cantidad: 5 });
  const vecino = await c.local.create({ data: { nombre: `${marca}-vecino` } });
  await pedidoAlDeposito(vecino.id, 895);
  const lejano = await c.local.create({ data: { nombre: `${marca}-lejano` } });
  await pedidoAlDeposito(lejano.id, 600, { estado: "Solicitado" });
  await pedidoAlDeposito(lejano.id, 420);
}

// ── S-01: la bolsa de 78 (ficha 2210) y su tránsito ─────────────────────────

// La ficha con el número de la de producción: las dos consultas la buscan así.
const b2210 = await c.productoBase.create({ data: { id: 2210, grupoId: grupo.id, nombre: `${marca}-BOLSA X78`, precio_costo: 7800, precio_venta: 9000, unidad_medida: "pack", factor_pack: 78 } });
const pl2210Dep = await c.productoLocal.create({ data: { localId: dep.id, baseId: b2210.id, nombre: `${marca}-BOLSA X78`, activo: true } });
const pl2210Mini = await c.productoLocal.create({ data: { localId: mini.id, baseId: b2210.id, nombre: `${marca}-BOLSA X78`, activo: true } });
const lomo = await producto(mini.id, "LOMO");
{
  // El renglón de la #588 como lo teme el informe: salió 1 bolsa de 78 y se leyó "0 + 1 suelta".
  const t = await c.transferencia.create({ data: { origenId: dep.id, destinoId: mini.id, estado: "Recibida", fechaEnvio: hace(7200), fechaRecepcion: hace(3600) } });
  const d = await c.transferenciaDetalle.create({ data: { transferenciaId: t.id, productoId: pl2210Mini.id, cantidad: 1, presentacionEnvio: "PACK", cantidadPresentada: 1, sueltasEnviadas: 0, factorPresentacion: 78, recibido: 0, recibidoUnidadesSueltas: 1 } });
  espera("S-01 remitos del 2210", `remito ${t.id} renglón ${d.id}`);
  // Parecido: un remito igual de otro producto.
  const otro = await c.transferencia.create({ data: { origenId: dep.id, destinoId: mini.id, estado: "Recibida" } });
  await c.transferenciaDetalle.create({ data: { transferenciaId: otro.id, productoId: lomo.productoLocalId, cantidad: 1, recibido: 0 } });

  // Tránsito: el depósito tiene 2 bolsas en camino y un solo remito abierto de 1.
  const abierto = await c.transferencia.create({ data: { origenId: dep.id, destinoId: mini.id, estado: "Enviada", fechaEnvio: hace(600) } });
  await c.transferenciaDetalle.create({ data: { transferenciaId: abierto.id, productoId: pl2210Mini.id, cantidad: 1, presentacionEnvio: "PACK", cantidadPresentada: 1, sueltasEnviadas: 0, factorPresentacion: 78 } });
  const s = await c.stockLocal.create({ data: { localId: dep.id, productoId: pl2210Dep.id, cantidad: 0, enTransito: 156 } });
  espera("S-01 tránsito del 2210 sin documento", `stock ${s.id}`);
  // Parecido: el mini, sin tránsito ni remitos que salgan de él.
  await c.stockLocal.create({ data: { localId: mini.id, productoId: pl2210Mini.id, cantidad: 0, enTransito: 0 } });
}

// ── S-03: lo que viaja hacia un local que no confirma la recepción ─────────

const kiosco = await c.local.create({ data: { nombre: `${marca}-kiosco`, noConfirmaRecepcion: true } });
const lomoKiosco = await c.productoLocal.create({ data: { localId: kiosco.id, baseId: lomo.baseId, nombre: `${marca}-LOMO`, activo: true } });
{
  const t = await c.transferencia.create({ data: { origenId: dep.id, destinoId: kiosco.id, estado: "Enviada", fechaEnvio: hace(86400) } });
  await c.transferenciaDetalle.create({ data: { transferenciaId: t.id, productoId: lomoKiosco.id, cantidad: 4 } });
  espera("S-03", `transferencia ${t.id}`);
  // Parecidos: la misma al mini (que confirma) y una al kiosco ya recibida.
  const alMini = await c.transferencia.create({ data: { origenId: dep.id, destinoId: mini.id, estado: "Enviada" } });
  await c.transferenciaDetalle.create({ data: { transferenciaId: alMini.id, productoId: lomo.productoLocalId, cantidad: 4 } });
  const recibida = await c.transferencia.create({ data: { origenId: dep.id, destinoId: kiosco.id, estado: "Recibida" } });
  await c.transferenciaDetalle.create({ data: { transferenciaId: recibida.id, productoId: lomoKiosco.id, cantidad: 4, recibido: 4 } });
}

// ── LA CORRIDA, COMO SE VA A CORRER ─────────────────────────────────────────

const salida = path.join(mkdtempSync(path.join(os.tmpdir(), "danos-")), "danos.json");
const corrida = spawnSync(process.execPath, [path.join(RAIZ, "scripts/medir-danos-auditoria.mjs"), "--json", salida], {
  cwd: RAIZ, env: { ...process.env }, encoding: "utf8", timeout: 120_000,
});
// Si el script no corrió, no hay JSON que leer: se corta acá diciendo por qué,
// con la salida en error para que el rojo llegue a la corrida.
const requerir = (t, cond, d = "") => { if (!cond) { process.exitCode = 1; throw new Error(`requisito: ${t} — ${d}`); } };
requerir("el script de medición termina bien", corrida.status === 0, `${corrida.status} ${corrida.stderr.slice(-1500)}`);
const { resultados } = JSON.parse(readFileSync(salida, "utf8"));
const de = (clave) => resultados.find((r) => r.clave === clave);
const costoDe = async (productoLocalId) => {
  const pl = await c.productoLocal.findUnique({ where: { id: productoLocalId }, include: { base: true, local: true } });
  const r = costoPorUnidadFisica({ costoBase: pl.base.precio_costo, costoLocal: pl.precio_costo, producto: pl.base, esDeposito: pl.local.es_deposito });
  return r.estado === "CONOCIDO" ? r.costoPorUnidadFisica : null;
};

test("el script corre de punta a punta, en LECTURA, y escribe el JSON", () => {
  assert.equal(corrida.status, 0, corrida.stderr.slice(-1500));
  assert.match(corrida.stdout, /RESUMEN \(ordenado por pesos\)/);
  assert.equal(resultados.length, MEDICIONES.length);
  assert.deepEqual(resultados.filter((r) => r.error).map((r) => `${r.clave}: ${r.error}`), []);
});

test("encuentra exactamente los casos armados: uno por defecto, ninguno de los parecidos", () => {
  const encontrado = Object.fromEntries(resultados.map((r) => [r.clave, [...new Set(r.filas.map((f) => f.caso))].sort()]));
  const pedido = Object.fromEntries([...esperado].map(([k, v]) => [k, [...v].sort()]));
  assert.deepEqual(encontrado, pedido);
  for (const [clave, casos] of esperado) assert.equal(casos.length, 1, `${clave} tiene su caso armado`);
});

test("cada caso queda en su ubicación, con sus unidades y su plata", async () => {
  const filas = (clave) => de(clave).filas.map((f) => ({ ubicacion: f.ubicacion, unidades: f.unidades, pesos: f.pesos }));
  // AUD-31: dos lados, el depósito con diez de más y el mini con diez de menos.
  assert.deepEqual(de("AUD-31").filas.map((f) => [f.ubicacion, f.productoLocal, f.unidades]).sort(), [[dep.id, bolsa.productoLocalId, 10], [mini.id, bolsaMini.id, -10]].sort());
  assert.deepEqual(filas("AUD-41"), [{ ubicacion: mini.id, unidades: null, pesos: 100 }]);
  assert.deepEqual(filas("AUD-23 pago"), [{ ubicacion: mini.id, unidades: null, pesos: 300 }]);
  assert.deepEqual(filas("AUD-23 ajuste"), [{ ubicacion: mini.id, unidades: null, pesos: 200 }]);
  assert.deepEqual(filas("AUD-24"), [{ ubicacion: mini.id, unidades: null, pesos: 150 }]);
  assert.deepEqual(filas("AUD-55"), [{ ubicacion: dep.id, unidades: null, pesos: 5000 }]);
  // El stock, valorizado con el costo de hoy de esa fila.
  for (const [clave, p, unidades] of [["AUD-26", yerba, 5], ["AUD-21", pila, -1], ["AUD-22", vela, 10], ["AUD-22b", fosforo, -10]]) {
    const costo = await costoDe(p.productoLocalId);
    assert.notEqual(costo, null, `${clave}: la fila tiene costo`);
    assert.deepEqual(filas(clave), [{ ubicacion: mini.id, unidades, pesos: Math.round(unidades * costo * 100) / 100 }], clave);
    assert.equal(de(clave).pesos, Math.round(Math.abs(unidades * costo) * 100) / 100, `${clave}: el total suma valores absolutos`);
  }
  // Las de las sospechas (2026-12-20): unidades físicas, valorizadas igual.
  // AUD-56: al costo del momento de la venta ($ 600), no al de hoy ($ 900).
  assert.deepEqual(filas("AUD-56"), [{ ubicacion: mini.id, unidades: 3, pesos: 1800 }], "AUD-56: la ganancia inflada, al costo de la venta");
  assert.equal(de("AUD-56").alCostoDeHoy, 0, "AUD-56: la lata tenía libro de costos");
  assert.deepEqual(de("AUD-56").porUbicacion.map((u) => [u.ubicacion, u.casos, u.pesos]), [[`${marca}-mini`, 1, 1800]]);
  for (const [clave, ubicacion, pl, unidades] of [["S-01 tránsito del 2210 sin documento", dep.id, pl2210Dep.id, 78], ["S-03", kiosco.id, lomoKiosco.id, 4]]) {
    const costo = await costoDe(pl);
    assert.notEqual(costo, null, `${clave}: la fila tiene costo`);
    assert.deepEqual(filas(clave), [{ ubicacion, unidades, pesos: Math.round(unidades * costo * 100) / 100 }], clave);
  }
  // El renglón de la #588 temido: salió 1 bolsa de 78, se leyó 1 suelta: 77 de faltante, sin pesos.
  assert.deepEqual(filas("S-01 remitos del 2210"), [{ ubicacion: mini.id, unidades: 77, pesos: null }]);
  assert.equal(de("AUD-42 desde el arreglo").puntos, 50);
  assert.equal(de("AUD-42 historia").puntos, 20);
  assert.equal(de("AUD-42 historia").pesos, null);
  // El saldo, con su signo, y de qué movimiento salió.
  assert.equal(de("AUD-60").puntos, -90);
  assert.equal(de("AUD-60").pesos, null);
  assert.equal(de("AUD-60").filas[0].detalle.ultimoDebitoNota, "Anulación de venta #1");
  // Los dos recibidos y pagados: el total del segundo es lo que pudo entrar dos veces.
  assert.deepEqual(filas("AUD-57"), [{ ubicacion: mini.id, unidades: null, pesos: 5000 }]);
  const par = de("AUD-57").filas[0].detalle;
  assert.deepEqual([par.losDosRecibidos, par.losDosPagados, par.segundosEntreUnoYOtro, par.primero.estado, par.segundo.estado], [true, true, 40, "RECIBIDO", "RECIBIDO"]);
  // El pedido al depósito: sin plata, con su estado y si el depósito preparó y envió los dos.
  assert.deepEqual(filas("AUD-58"), [{ ubicacion: mini.id, unidades: null, pesos: null }]);
  const dup = de("AUD-58").filas[0].detalle;
  assert.deepEqual(
    [dup.losDosPreparados, dup.losDosEnviados, dup.segundosEntreUnoYOtro, dup.renglones, dup.mismaPersona, dup.primero.estado, dup.segundo.estado, dup.deposito],
    [true, true, 30, 1, true, "Enviado", "Enviado", dep.id],
  );
});

test("el resumen ordena por pesos, con los que no tienen plata al final", () => {
  const resumen = corrida.stdout.slice(corrida.stdout.indexOf("RESUMEN"));
  const orden = resumen.split("\n").slice(2).filter(Boolean).map((l) => l.split(/\s{2,}/)[0]).filter((k) => esperado.has(k));
  const conPlata = resultados.filter((r) => r.pesos !== null).sort((a, b) => b.pesos - a.pesos).map((r) => r.pesos);
  assert.deepEqual(orden.slice(0, conPlata.length).map((k) => de(k).pesos), conPlata);
  assert.ok(orden.slice(conPlata.length).every((k) => de(k).pesos === null));
});

// ── QUE NO PUEDE ESCRIBIR ───────────────────────────────────────────────────

// Un INSERT válido: si fallara por otra cosa, el rechazo de abajo no probaría nada.
const escribir = (tx) => tx.$executeRawUnsafe(`INSERT INTO "Grupo" ("nombre", "updatedAt") VALUES ('${marca}-no-deberia', now())`);

test("dentro de la transacción de lectura, una escritura falla con 25006 y no deja nada", async () => {
  await assert.rejects(() => enLecturaSola(c, escribir), (e) => /read-only transaction|25006/.test(`${e.code} ${e.meta?.code} ${e.message}`));
  assert.equal(await c.grupo.count({ where: { nombre: `${marca}-no-deberia` } }), 0);
});

test("contraprueba: la misma escritura en una transacción común sí entra (y se deshace)", async () => {
  const DESHACER = new Error("deshacer");
  await assert.rejects(() => c.$transaction(async (tx) => {
    assert.equal(await escribir(tx), 1);
    throw DESHACER;
  }), (e) => e === DESHACER);
  assert.equal(await c.grupo.count({ where: { nombre: `${marca}-no-deberia` } }), 0);
});

test.after(() => c.$disconnect());
