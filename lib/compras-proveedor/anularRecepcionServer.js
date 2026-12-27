// lib/compras-proveedor/anularRecepcionServer.js
//
// ANULAR UNA RECEPCIÓN CONFIRMADA: EL PLAN Y LA ESCRITURA (2026-12-07).
//
// Las reglas están en `anularRecepcion.js`. Acá:
//
//   · `planDeAnulacionDeRecepcion(db, …)` lee todo lo que la anulación haría
//     y no escribe nada: es la vista previa (GET de la ruta, primer paso del
//     MCP) y lo que la escritura vuelve a leer adentro de su transacción;
//   · `anularRecepcion(tx, …)` lo aplica, en UNA transacción que abre la ruta.
//
// ── POR QUÉ LOS COSTOS NO PASAN POR EL EDITOR DE PRODUCTO ─────────────────
//
// `deshacer_cambio_precio` escribe producto por producto por la ruta del
// editor, y cada escritura del editor es su propia transacción
// (`escritorDePrecio`). Acá todo tiene que ser una sola: stock, costos, deuda,
// facturas y pedido, o nada. Y lo que el editor no puede hacer —escribir el
// NULL de una ubicación que heredaba de la ficha— es justo lo que deshace la
// propagación de una compra, que le escribe un costo propio a TODAS las
// ubicaciones. Por eso se escriben los valores que guardó el libro de costos
// para antes del cierre, campo por campo y NULL incluido: son los que dejó el
// editor (con su margen, su redondeo y su regla) antes de la recepción, no un
// recálculo. Es la misma restauración del deshacer —el antes de la historia y
// la herencia— dentro de una transacción.

import { pedidoEnAlcance, ownerLocalIdDePedido } from "@/lib/compras/scope";
import { registrarEnBitacora } from "@/lib/auditoria/interceptor";
import { anularCuentaDelPedido } from "@/lib/compras-proveedor/anularCuentaDelPedido";
import { declararOrigenDeCosto, ORIGEN_COSTO } from "@/lib/precios/origenDeCosto";
import { ORIGEN_PRECIO, declararContextoDePrecio, operacionAnulacionDeRecepcion } from "@/lib/precios/contextoDePrecio";
import { restauracionesDeTransacciones } from "@/lib/precios/historialDePrecios";
import { declararOrigenDeStock, ORIGEN_STOCK } from "@/lib/stock/libro/libroStock";
import { leerSueltosDeEntonces } from "@/lib/stock/libro/sueltosDeEntonces";
import { deshacerDivisionesDelComprobante, divisionesQueDeshaceBorrar } from "@/lib/compras-proveedor/recepcion/dividirRenglon";
import {
  ESTADO_PEDIDO_RECEPCION_ANULADA,
  TEXTO_COSTO_SALTEADO,
  bloqueoDeLaAnulacion,
  huellaDeLaAnulacionDeRecepcion,
  ingresosDelLibro,
} from "@/lib/compras-proveedor/anularRecepcion";
import { mismaHuella } from "@/lib/mcp/deshacerDelChat";

/**
 * EL PLAN CAMBIÓ DESDE LA VISTA PREVIA (2026-12-07). Se rechaza con 409 y este
 * código: quien confirmó vio otro stock, otro costo u otra deuda, y lo que se
 * aprobó no es lo que se haría.
 */
export const CODIGO_PLAN_CAMBIO = "PLAN_CAMBIO";
export const ERROR_PLAN_CAMBIO =
  "La recepción cambió desde la vista previa (stock, costos, deuda o facturas). No se anuló nada: mirá la vista previa de nuevo y confirmá otra vez.";

/**
 * La huella del plan como viaja por JSON: los `Decimal` de Prisma pasan a su
 * texto, igual que en la vista previa que se mandó a quien confirma.
 */
export const huellaComoViaja = (plan) => JSON.parse(JSON.stringify(huellaDeLaAnulacionDeRecepcion(plan)));

const num = (v) => (v === null || v === undefined ? null : Number(v));

export const ERROR_RECEPCION_NO_ENCONTRADA = "No hay una recepción (pedido a proveedor) con ese número en tu empresa.";
export const ERROR_RECEPCION_DE_OTRA_UBICACION =
  "Esa recepción es de otra ubicación: se anula desde la ubicación que la recibió. Un local no anula en otro.";

/** Un rechazo de la regla, con su status. */
export class ErrorAnularRecepcion extends Error {
  constructor(mensaje, status = 400, codigo = null) {
    super(mensaje);
    this.status = status;
    this.codigo = codigo;
  }
}

const SELECT_PEDIDO = {
  id: true,
  grupoId: true,
  estado: true,
  depositoId: true,
  creadoEnLocalId: true,
  fechaRecibido: true,
  nroFactura: true,
  totalReal: true,
  recepcionAnuladaEn: true,
  proveedor: { select: { id: true, nombre: true } },
  cuentaPorPagar: {
    select: {
      id: true,
      total: true,
      anuladaEn: true,
      pagos: { where: { anuladoEn: null }, select: { id: true, monto: true } },
    },
  },
  compraConSaldo: { select: { id: true } },
  detalles: { select: { id: true, stockIngresado: true } },
};

/**
 * Lo que la recepción ingresó al stock, del libro: el movimiento que anotó el
 * trigger con origen COMPRA_PROVEEDOR y la referencia del pedido.
 */
function movimientosDeLaRecepcion(db, pedidoId) {
  return db.movimientoStock.findMany({
    where: { origen: ORIGEN_STOCK.COMPRA_PROVEEDOR, origenRef: String(pedidoId) },
    select: { id: true, stockLocalId: true, localId: true, productoLocalId: true, productoBaseId: true, instante: true, cantidadAnterior: true, cantidadPosterior: true },
    orderBy: { id: "asc" },
  });
}

/** Las transacciones que escribieron costo o precio por esta recepción. */
async function transaccionesDeCosto(db, pedidoId) {
  const donde = { origen: ORIGEN_COSTO.COMPRA_PROVEEDOR, origenRef: String(pedidoId) };
  const [base, ubicacion] = await Promise.all([
    db.costoBaseVersion.findMany({ where: donde, select: { txid: true }, distinct: ["txid"] }),
    db.costoUbicacionVersion.findMany({ where: donde, select: { txid: true }, distinct: ["txid"] }),
  ]);
  return [...new Set([...base, ...ubicacion].map((f) => String(f.txid)))];
}

/**
 * Lo que pasó DESPUÉS con esa mercadería y queda como está: los movimientos
 * del libro sobre las mismas filas de stock, posteriores al de la recepción.
 * Ventas y transferencias se nombran por número; lo demás se cuenta por origen.
 */
async function efectosQueQuedan(db, { ingresos, ultimoMovimientoId, pedidoId, nombreDe }) {
  if (!ingresos.length) return { ventas: [], transferencias: [], otros: [], porProducto: [] };
  const despues = await db.movimientoStock.findMany({
    where: {
      stockLocalId: { in: ingresos.map((i) => i.stockLocalId) },
      id: { gt: ultimoMovimientoId },
      NOT: { origen: ORIGEN_STOCK.ANULACION_RECEPCION, origenRef: String(pedidoId) },
    },
    select: { stockLocalId: true, productoLocalId: true, origen: true, origenRef: true },
    orderBy: { id: "asc" },
  });
  const ventas = new Set();
  const transferencias = new Set();
  const otros = new Map();
  const porProducto = new Map();
  for (const m of despues) {
    const p = porProducto.get(m.productoLocalId) ?? { producto: nombreDe(m.productoLocalId), ventas: new Set(), transferencias: new Set(), otros: 0 };
    porProducto.set(m.productoLocalId, p);
    if (m.origen === ORIGEN_STOCK.VENTA && m.origenRef) {
      ventas.add(m.origenRef);
      p.ventas.add(m.origenRef);
    } else if (m.origen === ORIGEN_STOCK.TRANSFERENCIA_ENVIO && m.origenRef) {
      transferencias.add(m.origenRef);
      p.transferencias.add(m.origenRef);
    } else {
      otros.set(m.origen, (otros.get(m.origen) ?? 0) + 1);
      p.otros += 1;
    }
  }
  const numeros = (s) => [...s].map(Number).sort((a, b) => a - b);
  return {
    ventas: numeros(ventas),
    transferencias: numeros(transferencias),
    otros: [...otros].map(([origen, movimientos]) => ({ origen, movimientos })),
    porProducto: [...porProducto.values()].map((p) => ({ producto: p.producto, ventas: numeros(p.ventas), transferencias: numeros(p.transferencias), otrosMovimientos: p.otros })),
  };
}

/**
 * EL PLAN, SIN ESCRIBIR. Tira `ErrorAnularRecepcion` si la recepción no existe
 * o es de otra ubicación; lo que la regla no deja hacer vuelve en `bloqueo`,
 * con todo lo demás igual, para que la vista previa lo muestre.
 */
export async function planDeAnulacionDeRecepcion(db, { pedidoId, grupoId, localId }) {
  const id = Number(pedidoId);
  const pedido = Number.isInteger(id) && id > 0 ? await db.pedidoProveedor.findUnique({ where: { id }, select: SELECT_PEDIDO }) : null;
  if (!pedido || Number(pedido.grupoId) !== Number(grupoId)) throw new ErrorAnularRecepcion(ERROR_RECEPCION_NO_ENCONTRADA, 404);
  if (!pedidoEnAlcance(pedido, { grupoId, localId })) throw new ErrorAnularRecepcion(ERROR_RECEPCION_DE_OTRA_UBICACION, 403);

  // ── EL STOCK ─────────────────────────────────────────────────────────────
  const movimientos = await movimientosDeLaRecepcion(db, id);
  const sueltosDe = await leerSueltosDeEntonces(db, movimientos.map((m) => m.productoBaseId));
  const ingresos = ingresosDelLibro(movimientos.map((m) => ({ ...m, ...sueltosDe(m.productoBaseId, m.instante) })));
  const ingresoDeclarado = pedido.detalles.some((d) => Number(d.stockIngresado ?? 0) !== 0);
  const conLibro = movimientos.length > 0 || !ingresoDeclarado;
  const filas = ingresos.length
    ? await db.stockLocal.findMany({
        where: { id: { in: ingresos.map((i) => i.stockLocalId) } },
        select: { id: true, cantidad: true, producto: { select: { id: true, nombre: true, base: { select: { id: true, nombre: true } } } } },
      })
    : [];
  const filaDe = new Map(filas.map((f) => [f.id, f]));
  const nombrePorProductoLocal = new Map(filas.map((f) => [f.producto?.id, f.producto?.base?.nombre ?? f.producto?.nombre ?? null]));
  const nombreDe = (plId) => nombrePorProductoLocal.get(plId) ?? `Producto #${plId}`;
  const stock = ingresos.map((i) => {
    const actual = Number(filaDe.get(i.stockLocalId)?.cantidad ?? 0);
    const queda = Math.round((actual - i.ingreso) * 1000) / 1000;
    return { stockLocalId: i.stockLocalId, localId: i.localId, productoLocalId: i.productoLocalId, producto: nombreDe(i.productoLocalId), actual, sale: i.ingreso, queda, negativo: queda < 0 };
  });

  // ── LOS COSTOS ───────────────────────────────────────────────────────────
  const txids = await transaccionesDeCosto(db, id);
  const restauracion = await restauracionesDeTransacciones(db, { txids, grupoId });
  const costos = {
    items: restauracion.items,
    salteados: restauracion.salteados.map((s) => ({ ...s, texto: TEXTO_COSTO_SALTEADO[s.motivo] ?? s.texto })),
  };

  // ── LA DEUDA ─────────────────────────────────────────────────────────────
  const c = pedido.cuentaPorPagar;
  const deuda = c
    ? { cuentaId: c.id, total: Number(c.total), pagosVigentes: c.pagos.length, anulada: c.anuladaEn != null, compraConSaldo: pedido.compraConSaldo?.id ?? null }
    : null;

  // ── LAS FACTURAS Y SUS DIVISIONES ────────────────────────────────────────
  const facturas = await db.comprobanteProveedor.findMany({
    where: { pedidoId: id, grupoId: pedido.grupoId, estado: { not: "ANULADO" } },
    select: { id: true, estado: true, tipo: true, puntoVenta: true, numero: true },
    orderBy: { id: "asc" },
  });
  const divisiones = [];
  for (const f of facturas) {
    const { divisiones: ds } = await divisionesQueDeshaceBorrar(db, { comprobanteId: f.id });
    for (const d of ds) divisiones.push({ comprobanteId: f.id, lineaId: d.lineaId, texto: d.texto, partes: d.partes });
  }

  const ultimoMovimientoId = movimientos.length ? movimientos.at(-1).id : 0;
  const efectos = await efectosQueQuedan(db, { ingresos, ultimoMovimientoId, pedidoId: id, nombreDe });

  return {
    pedido: {
      id: pedido.id,
      estado: pedido.estado,
      recepcionAnuladaEn: pedido.recepcionAnuladaEn ? pedido.recepcionAnuladaEn.toISOString() : null,
      proveedor: pedido.proveedor?.nombre ?? null,
      factura: pedido.nroFactura ?? null,
      recibido: pedido.fechaRecibido ? pedido.fechaRecibido.toISOString() : null,
      ubicacionId: ownerLocalIdDePedido(pedido),
      quedaEn: ESTADO_PEDIDO_RECEPCION_ANULADA,
    },
    bloqueo: bloqueoDeLaAnulacion({ pedido, pagosVigentes: deuda?.pagosVigentes ?? 0, conLibro, noEnteros: ingresos.filter((i) => i.noEntero).map((i) => nombreDe(i.productoLocalId)) }),
    stock,
    costos,
    deuda,
    facturas,
    divisiones,
    efectos,
  };
}

const textoDelStock = (s) => `${s.producto}: sale ${s.sale}, queda ${s.queda}${s.negativo ? " (NEGATIVO: esa mercadería ya salió)" : ""}`;
const textoDeValores = (v) => `costo ${v.costo ?? "hereda"} · venta ${v.venta ?? "hereda"}`;

/**
 * ANULA, dentro de la transacción `tx` que abrió quien llama. Bloquea el
 * pedido, la cuenta, las fichas y las filas de stock, vuelve a leer el plan y
 * lo aplica entero o tira.
 *
 * `huellaAprobada` es la huella de la vista previa que vio quien confirma
 * (`huella` del GET). Si viene, el plan releído CON EL PEDIDO BLOQUEADO tiene
 * que dar la misma: si no, no se escribe nada y se pide previsualizar de nuevo.
 * Comparar antes de bloquear —como hacía el MCP solo— deja abierta la ventana
 * entre esa lectura y el `FOR UPDATE`: una venta o un costo en el medio y se
 * anulaba un plan que nadie aprobó.
 *
 * @returns el plan aplicado
 */
export async function anularRecepcion(tx, { pedidoId, grupoId, localId, usuarioId, motivo, huellaAprobada }) {
  const id = Number(pedidoId);
  await tx.$queryRaw`SELECT id FROM "PedidoProveedor" WHERE id = ${id} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "CuentaPorPagarProveedor" WHERE "pedidoProveedorId" = ${id} FOR UPDATE`;
  // Las fichas y después el stock, por id: el orden de `cambiarSueltosPorUnidad`.
  // Con las filas tomadas, un cambio de sueltos o una venta esperan, y lo que
  // lee el plan es lo que hay al escribir. El Libro no cambia: se puede leer antes.
  const movimientos = await movimientosDeLaRecepcion(tx, id);
  if (movimientos.length) {
    await tx.$queryRaw`SELECT id FROM "ProductoBase" WHERE id = ANY(${movimientos.map((m) => m.productoBaseId)}) ORDER BY id FOR NO KEY UPDATE`;
    await tx.$queryRaw`SELECT id FROM "StockLocal" WHERE id = ANY(${movimientos.map((m) => m.stockLocalId)}) ORDER BY id FOR UPDATE`;
  }
  const plan = await planDeAnulacionDeRecepcion(tx, { pedidoId: id, grupoId, localId });
  if (plan.bloqueo) throw new ErrorAnularRecepcion(plan.bloqueo.texto, 409, plan.bloqueo.codigo);
  if (huellaAprobada !== undefined && huellaAprobada !== null && !mismaHuella(huellaAprobada, huellaComoViaja(plan))) {
    throw new ErrorAnularRecepcion(ERROR_PLAN_CAMBIO, 409, CODIGO_PLAN_CAMBIO);
  }

  // El porqué, para los tres libros: lo que cambia en esta transacción es de
  // la anulación de ESTA recepción.
  await declararOrigenDeStock(tx, { origen: ORIGEN_STOCK.ANULACION_RECEPCION, referencia: String(id) });
  await declararOrigenDeCosto(tx, { origen: ORIGEN_COSTO.ANULACION_RECEPCION, referencia: id });
  await declararContextoDePrecio(tx, { origen: ORIGEN_PRECIO.ANULACION_RECEPCION, operacion: operacionAnulacionDeRecepcion(id), usuarioId });

  // 1. EL STOCK: sale lo que entró, aunque quede en negativo.
  for (const s of plan.stock) {
    await tx.stockLocal.update({ where: { id: s.stockLocalId }, data: { cantidad: { decrement: s.sale } } });
  }

  // 2. LOS COSTOS: los valores de antes, ficha y ubicaciones, NULL incluido.
  for (const item of plan.costos.items) {
    if (Object.keys(item.base.data).length) await tx.productoBase.update({ where: { id: item.productoId }, data: item.base.data });
    for (const u of item.ubicaciones) {
      if (Object.keys(u.data).length) await tx.productoLocal.update({ where: { id: u.productoLocalId }, data: u.data });
    }
  }

  // 3. LA DEUDA: la cuenta queda anulada (sin pagos vigentes: lo frenó el plan).
  const ahora = new Date();
  //    La misma puerta que anular el pedido (`anularCuentaDelPedido`).
  if (plan.deuda && !plan.deuda.anulada) {
    const deuda = await anularCuentaDelPedido(tx, { pedidoId: id, usuarioId, motivo, ahora });
    if (deuda.pagosVigentes) throw new ErrorAnularRecepcion(`La cuenta del pedido #${id} tiene pagos vigentes: no se anula.`, 409);
  }

  // 4. LAS DIVISIONES, con las facturas todavía vigentes: deshacer mira los
  //    renglones de comprobantes no anulados para saber qué surtido sigue en uso.
  for (const f of plan.facturas) {
    await deshacerDivisionesDelComprobante(tx, { comprobanteId: f.id, pedidoId: id, localId, grupoId });
  }
  if (plan.facturas.length) {
    await tx.comprobanteProveedor.updateMany({ where: { id: { in: plan.facturas.map((f) => f.id) } }, data: { estado: "ANULADO" } });
  }

  // 5. EL PEDIDO: anulado, con la anulación de la recepción.
  await tx.pedidoProveedor.update({
    where: { id },
    data: {
      estado: ESTADO_PEDIDO_RECEPCION_ANULADA,
      fechaAnulado: ahora,
      recepcionAnuladaEn: ahora,
      recepcionAnuladaPorId: usuarioId ?? null,
      motivoAnulacionRecepcion: motivo,
    },
  });

  // 6. LA BITÁCORA, una fila, en la misma transacción. Los `update` del
  //    pedido, de la ficha y de las ubicaciones los bufferea el interceptor:
  //    esta fila los cuenta y el flush no los repite (`absorbe`). Las
  //    divisiones escriben la suya, sobre su comprobante.
  const nombre = `Pedido #${id}`;
  await registrarEnBitacora(tx, {
    accion: "compra.anular_recepcion",
    entidad: "Pedido",
    entidadId: id,
    entidadNombre: nombre,
    localId: localId ?? plan.pedido.ubicacionId ?? null,
    grupoId,
    absorbe: ["PedidoProveedor", "ProductoBase", "ProductoLocal", "ComprobanteProveedor"],
    cambios: [
      {
        entidad: "Pedido",
        nombre,
        id: String(id),
        campos: [
          { label: "Estado", antes: plan.pedido.estado, despues: ESTADO_PEDIDO_RECEPCION_ANULADA },
          { label: "Recepción", antes: "Confirmada", despues: "Anulada" },
          { label: "Motivo", antes: null, despues: motivo },
          ...plan.stock.map((s) => ({ label: `Stock · ${s.producto}`, antes: String(s.actual), despues: String(s.queda) })),
          ...plan.costos.items.map((i) => ({ label: `Costo · ${i.nombre}`, antes: textoDeValores(i.base.ahora), despues: textoDeValores(i.base.vuelveA) })),
          ...plan.costos.salteados.map((s) => ({ label: `Costo · ${s.nombre}`, antes: null, despues: `No se toca: ${s.texto}` })),
          ...(plan.deuda && !plan.deuda.anulada ? [{ label: `Cuenta por pagar #${plan.deuda.cuentaId}`, antes: String(plan.deuda.total), despues: "Anulada" }] : []),
          ...plan.facturas.map((f) => ({
            label: `Factura #${f.id}${f.numero ? ` · ${[f.tipo, f.puntoVenta, f.numero].filter(Boolean).join(" ")}` : ""}`,
            antes: f.estado,
            despues: "ANULADO",
          })),
        ],
      },
    ],
  });

  return plan;
}

/** Lo que dice la vista previa, renglón por renglón, para quien la lee. */
export function renglonesDeLaAnulacion(plan) {
  const r = [];
  for (const s of plan.stock) r.push(textoDelStock(s));
  for (const i of plan.costos.items) {
    r.push(`${i.nombre}: ${textoDeValores(i.base.ahora)} → ${textoDeValores(i.base.vuelveA)}`);
    for (const u of i.ubicaciones) {
      if (u.vuelveAHeredar.length) r.push(`  ${u.local ?? `Ubicación #${u.localId}`}: vuelve a heredar de la ficha (${u.vuelveAHeredar.join(", ")})`);
    }
  }
  for (const s of plan.costos.salteados) r.push(`${s.nombre}: no se toca. ${s.texto}`);
  if (plan.deuda) r.push(plan.deuda.anulada ? "La cuenta por pagar ya estaba anulada." : `La cuenta por pagar #${plan.deuda.cuentaId} ($${num(plan.deuda.total)}) se anula.`);
  for (const f of plan.facturas) r.push(`La factura #${f.id} pasa a Anulado.`);
  for (const d of plan.divisiones) r.push(`Se deshace la división del renglón #${d.lineaId} (${d.partes.length} partes).`);
  r.push(`El pedido #${plan.pedido.id} queda ${plan.pedido.quedaEn}.`);
  return r;
}
