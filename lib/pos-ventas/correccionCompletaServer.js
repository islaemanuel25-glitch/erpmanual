// lib/pos-ventas/correccionCompletaServer.js
//
// Helpers de SERVIDOR (con Prisma) para la corrección COMPLETA de ventas (Fase B).
// Comparten la MISMA lógica de resolución de líneas que `crear` (combos vía
// cargarComposicionParaVenta, servicios vía calcularServicio, baseStock idéntico)
// para que reversión/reaplicación tengan paridad exacta con la venta original.
//
// Regla de negocio DEFINITIVA: la corrección completa SOLO procede con el turno
// ORIGINAL abierto. Sin turno / turno no verificable / cerrado → fail-closed.

import { cargarComposicionParaVenta } from "@/lib/combos/ventaConsumo.js";
import {
  calcularServicio,
  resolverRecargoServicioPct,
  validarImporteServicio,
} from "@/lib/pos-ventas/servicios.js";
import { estadoDelTurno, ESTADO_TURNO } from "@/lib/caja/cierreRelevo.js";
import { MODO_SUELTO, TEXTO_SUELTO, costoDeUnSuelto, motivoParaNoVenderSuelto } from "@/lib/pos-ventas/lineaSuelta.js";
import { unidadDelBulto } from "@/lib/unidades/reglaDeUnidades";
import { esFiambreFijoEnUbicacion } from "@/lib/conversiones/stock.js";
import { puntosDeLaVentaPorCliente } from "@/lib/pos-ventas/avisosDeLaAnulacion";

export const COD_TURNO_CERRADO = "turno_cerrado_no_corregible";
export const MSG_TURNO_CERRADO = "La venta no puede corregirse porque el turno original ya está cerrado.";
export const COD_TURNO_EN_CIERRE = "turno_en_cierre_no_corregible";
export const MSG_TURNO_EN_CIERRE =
  "La venta no puede corregirse porque el turno original ya tomó el corte de cierre: el esperado de caja quedó congelado.";

/** El mensaje de un bloqueo por turno, o null si el código no es de turno. */
export function mensajeBloqueoTurno(codigo) {
  if (codigo === COD_TURNO_CERRADO) return MSG_TURNO_CERRADO;
  if (codigo === COD_TURNO_EN_CIERRE) return MSG_TURNO_EN_CIERRE;
  return null;
}

// --- Carga de la venta original (con consumo congelado) ---------------------
export async function cargarVentaOriginal(db, ventaId) {
  return db.venta.findUnique({
    where: { id: ventaId },
    include: {
      // `productoBase.sueltos_por_unidad` es el N de HOY: el consumo congelado se
      // devuelve convertido del N de la venta a éste (tercer nivel de empaque).
      // Lo mismo por componente de combo (tanda 9).
      detalles: {
        include: {
          componentes: { include: { productoBase: { select: { sueltos_por_unidad: true } } } },
          productoBase: { select: { sueltos_por_unidad: true } },
        },
      },
      pagos: true,
      cliente: { select: { id: true, nombre: true } },
      // Las tres columnas que lee `estadoDelTurno`: sin `cierreEnPreparacionEn`
      // un turno con el corte tomado se leería ABIERTO.
      turno: { select: { id: true, cierre: true, cierreEnPreparacionEn: true, anuladoEn: true } },
      local: { select: { id: true, nombre: true, es_deposito: true } },
      // Remito generado por esta venta (venta interna). Alimenta el bloqueo
      // temporal de bloqueoCorreccion: mientras la sincronización no exista, una
      // venta con transferencia vinculada no se puede corregir.
      transferencia: { select: { id: true, estado: true } },
    },
  });
}

// --- Estado del turno ORIGINAL (fail-closed) --------------------------------
export function estadoTurnoCorreccion(venta) {
  if (!venta.turnoId) return { turnoAbierto: false, turnoId: null, motivoBloqueo: "sin_turno_original" };
  if (!venta.turno) return { turnoAbierto: false, turnoId: venta.turnoId, motivoBloqueo: "turno_no_verificable" };
  // "Abierto" es el estado canónico del turno, no `cierre == null`: un turno con
  // el corte de cierre tomado todavía no tiene `cierre`, pero su esperado de caja
  // y su frontera de ventas ya quedaron congelados. Corregir ahí reescribiría
  // pagos y stock que el corte ya no va a ver.
  const estado = estadoDelTurno(venta.turno);
  if (estado === ESTADO_TURNO.ABIERTO) return { turnoAbierto: true, turnoId: venta.turnoId, motivoBloqueo: null };
  const motivoBloqueo = estado === ESTADO_TURNO.CIERRE_EN_PREPARACION ? COD_TURNO_EN_CIERRE : COD_TURNO_CERRADO;
  return { turnoAbierto: false, turnoId: venta.turnoId, motivoBloqueo };
}

// --- Detalles originales en la forma que consume el motor puro ---------------
export function detallesParaMotor(venta) {
  return venta.detalles.map((d) => ({
    id: d.id,
    productoBaseId: d.productoBaseId,
    nombre: d.nombre,
    esServicio: d.esServicio === true,
    productoLocalId: d.productoLocalId ?? null,
    cantidadStock: d.cantidadStock != null ? Number(d.cantidadStock) : null,
    // Tercer nivel de empaque: el N con que se descontó y el de hoy. El motor
    // devuelve el consumo convertido entre los dos. Null = 1.
    sueltosPorUnidadCongelado: d.sueltosPorUnidadCongelado ?? null,
    sueltosHoy: d.productoBase?.sueltos_por_unidad ?? null,
    cantidad: Number(d.cantidad),
    precio: Number(d.precio),
    precioCosto: Number(d.precioCosto),
    subtotal: Number(d.subtotal),
    componentes: (d.componentes || []).map((c) => ({
      productoBaseId: c.productoBaseId,
      productoLocalId: c.productoLocalId ?? null,
      cantidad: Number(c.cantidad),
      sueltosPorUnidadCongelado: c.sueltosPorUnidadCongelado ?? null,
      sueltosHoy: c.productoBase?.sueltos_por_unidad ?? null,
    })),
  }));
}

// Flag legacy por línea original (para la UI: qué línea bloquearía la corrección).
export function flagsLegacyPorLinea(detallesMotor, reconstruir) {
  return detallesMotor.map((d) => {
    const r = reconstruir(d);
    return { detalleId: d.id, ambiguo: r.ambigua === true, motivo: r.ambigua ? r.motivo : null };
  });
}

// ENRIQUECE las líneas LEGACY (cantidadStock null) con el contexto necesario para
// que reconstruirConsumoOriginal (motor puro) decida de forma determinística o
// marque ambiguo: esDeposito, factor_pack, modo_envio, costoBulto, pieza fiambre,
// productoLocalId resuelto por (localId, baseId), y la modalidad confirmada por el
// admin (si vino en el request). Muta y devuelve el mismo array detMotor.
// `confirmaciones`: [{ origenDetalleId|detalleId, modalidad }].
export async function enriquecerReconstruccion(db, venta, detMotor, confirmaciones = []) {
  const esDeposito = venta.local?.es_deposito === true;
  const legacy = detMotor.filter((d) => !d.esServicio && (d.componentes || []).length === 0 && d.cantidadStock == null);
  const confPorDetalle = new Map((confirmaciones || []).map((c) => [Number(c.origenDetalleId ?? c.detalleId), c.modalidad]));
  if (!legacy.length) return detMotor;

  const baseIds = [...new Set(legacy.map((d) => d.productoBaseId))];
  const { infoMap } = await cargarMapsProductos(db, baseIds);
  const pls = await db.productoLocal.findMany({
    where: { localId: venta.localId, baseId: { in: baseIds } },
    select: { id: true, baseId: true },
  });
  const plPorBase = new Map(pls.map((p) => [p.baseId, p.id]));

  for (const d of legacy) {
    const info = infoMap[d.productoBaseId] || {};
    d.esDeposito = esDeposito;
    d.reconFactorPack = Math.max(1, Number(info.factor_pack) || 1);
    d.reconModoEnvio = info.modo_envio || null;
    d.reconCostoBulto = info.precio_costo != null ? Number(info.precio_costo) : null;
    // El mismo predicado que la venta (`cantidadParaStockNormal`, AUD-31): una
    // bolsa por unidad con "pieza" cargado no se reconstruye como pieza.
    d.reconEsPiezaFiambre = esFiambreFijoEnUbicacion(info, esDeposito === true);
    d.productoLocalIdResuelto = plPorBase.get(d.productoBaseId) ?? null;
    d.modalidadConfirmada = confPorDetalle.get(Number(d.id)) || null;
  }
  return detMotor;
}

// Mapea el resultado de reconstruirConsumoOriginal al estado que consume la UI de
// una línea original. estado: "congelado" | "reconstruido" | "ambiguo".
export function estadoReconstruccionUI(r) {
  if (r.ambigua) {
    return { estado: "ambiguo", motivo: r.motivo, modalidadesPosibles: r.modalidadesPosibles || null, recomendada: r.recomendada || null };
  }
  if (r.reconstruccion === "CONGELADO" || r.reconstruccion === "COMBO" || r.reconstruccion === "SERVICIO") {
    return { estado: "congelado", reconstruccion: r.reconstruccion };
  }
  const cantidadFisica = Array.isArray(r.consumo) && r.consumo.length ? r.consumo.reduce((a, c) => a + Number(c.cantidad), 0) : null;
  return { estado: "reconstruido", reconstruccion: r.reconstruccion, modalidad: r.modalidad || null, cantidadFisica };
}

// --- Maps de productos (idéntico a crear) -----------------------------------
export async function cargarMapsProductos(db, productoBaseIds) {
  const ids = [...new Set(productoBaseIds.map(Number).filter(Boolean))];
  const productosBase = ids.length
    ? await db.productoBase.findMany({
        where: { id: { in: ids } },
        select: {
          id: true, precio_costo: true, factor_pack: true, modoVentaDeposito: true,
          pesoReferenciaKg: true, modo_envio: true, unidad_medida: true, es_combo: true,
          modalidad: true, recargoServicioDefaultPct: true, nombre: true, categoria_id: true,
          // Los lee `esFiambreFijoEnUbicacion` (vía `cantidadParaStockNormal` y la
          // reconstrucción legacy): sin ellos ninguna pieza fija se lee como pieza.
          modoCompraProveedor: true, pesoEsFijo: true,
          // Tercer nivel de empaque: lo mismo que pide `cargarMapasDeProductos`.
          sueltos_por_unidad: true,
        },
      })
    : [];
  const costosMap = {}, baseStockMap = {}, productosBaseMap = {}, infoMap = {};
  for (const p of productosBase) {
    const factorPack = Math.max(1, Number(p.factor_pack) || 1);
    costosMap[p.id] = { costoBulto: Number(p.precio_costo) || 0, factorPack };
    productosBaseMap[p.id] = { es_combo: p.es_combo === true };
    baseStockMap[p.id] = {
      modoVentaDeposito: p.modoVentaDeposito || "PESO",
      pesoReferenciaKg: Number(p.pesoReferenciaKg || 0),
      modoCompraProveedor: p.modoCompraProveedor || null,
      pesoEsFijo: p.pesoEsFijo ?? null,
      factorPack,
      modo_envio: p.modo_envio || null,
      unidad_medida: p.unidad_medida || "unidad",
      sueltos_por_unidad: p.sueltos_por_unidad ?? null,
    };
    infoMap[p.id] = p;
  }
  return { costosMap, baseStockMap, productosBaseMap, infoMap };
}

// --- Resolución server-authoritative de las líneas corregidas ---------------
// Devuelve líneas en el shape EXACTO de planConsumoVenta, conservando
// `origenDetalleId` para que el motor pueda clasificar preservada/modificada.
// lineasEditor: [{ origenDetalleId?, productoBaseId, cantidad, precio, precioCosto?,
//                  modoVentaLinea?, importeServicio? }]
export async function resolverLineasCorregidas(db, { localId, esDeposito, lineasEditor }) {
  const baseIds = lineasEditor.map((l) => l.productoBaseId);
  const { costosMap, baseStockMap, infoMap } = await cargarMapsProductos(db, baseIds);

  // ProductoLocal por base (fila de stock del local).
  const pls = await db.productoLocal.findMany({
    where: { localId, baseId: { in: [...new Set(baseIds.map(Number))] } },
    select: {
      id: true, baseId: true, activo: true, recargoServicioPct: true,
      // Para una línea SUELTA: si la ubicación tiene precio de suelto y su costo.
      precio_venta_suelto: true, precio_costo: true,
    },
  });
  const plPorBase = new Map(pls.map((p) => [p.baseId, p]));

  const out = [];
  for (const l of lineasEditor) {
    const baseId = Number(l.productoBaseId);
    const info = infoMap[baseId];
    const pl = plPorBase.get(baseId);
    if (!info || !pl) {
      const e = new Error(`Producto ${l.productoBaseId} no encontrado en este local.`);
      e.status = 400; e.code = "producto_no_en_local";
      throw e;
    }

    // SERVICIO de importe variable (server-authoritative).
    if (info.modalidad === "IMPORTE_VARIABLE") {
      const v = validarImporteServicio(l.importeServicio ?? l.precio);
      if (!v.valido) { const e = new Error(v.error || "Importe de servicio inválido."); e.status = 400; e.code = "importe_servicio_invalido"; throw e; }
      const pct = resolverRecargoServicioPct(pl.recargoServicioPct, info.recargoServicioDefaultPct);
      const s = calcularServicio(v.importe, pct);
      out.push({
        tipo: "SERVICIO", origenDetalleId: l.origenDetalleId ?? null,
        productoBaseId: baseId, productoLocalId: pl.id, nombre: info.nombre,
        cantidad: 1, precio: s.precioFinal, costoUnitario: s.precioCosto,
        servicio: { importeBaseServicio: s.importeBase, recargoServicioPct: s.recargoPct, recargoServicioImporte: s.recargoImporte, precioFinal: s.precioFinal, precioCosto: s.precioCosto },
      });
      continue;
    }

    if (info.es_combo === true) {
      if (pl.activo !== true) { const e = new Error(`El combo "${info.nombre}" está desactivado.`); e.status = 400; e.code = "combo_desactivado"; throw e; }
      const { componentes, costoUnitarioCombo } = await cargarComposicionParaVenta(db, {
        localId, comboProductoLocalId: pl.id, comboNombre: info.nombre, esDeposito,
      });
      out.push({
        tipo: "COMBO", origenDetalleId: l.origenDetalleId ?? null,
        productoBaseId: baseId, comboProductoLocalId: pl.id, nombre: info.nombre,
        cantidad: Number(l.cantidad), precio: Number(l.precio), costoUnitario: costoUnitarioCombo, componentes,
      });
      continue;
    }

    // SUELTA (tercer nivel de empaque): las mismas reglas que en crear
    // (`lineaSuelta.js`) para quién la puede vender, y el costo del suelto lo pone
    // el servidor. El precio queda el del editor, como en toda línea corregida
    // (la corrección no resuelve la lista del cliente).
    if (l.modoVentaLinea === MODO_SUELTO) {
      const motivo = motivoParaNoVenderSuelto({ esDeposito, base: info, precioVentaSuelto: pl.precio_venta_suelto });
      if (motivo) { const e = new Error(`${info.nombre}: ${TEXTO_SUELTO[motivo]}`); e.status = 400; e.code = motivo; throw e; }
      out.push({
        tipo: "NORMAL", origenDetalleId: l.origenDetalleId ?? null,
        productoBaseId: baseId, productoLocalId: pl.id, nombre: info.nombre,
        cantidad: Number(l.cantidad), precio: Number(l.precio),
        costoUnitario: costoDeUnSuelto({ base: info, costoLocal: pl.precio_costo }) ?? 0,
        baseStock: baseStockMap[baseId], modoVentaLinea: MODO_SUELTO,
      });
      continue;
    }

    // NORMAL. Costo: cliente (si válido) o fallback bulto/factor (igual que crear).
    const { costoBulto, factorPack } = costosMap[baseId] || { costoBulto: 0, factorPack: 1 };
    const costoClient = Number(l.precioCosto);
    // El respaldo, con el conversor de la pieza única (tanda 14).
    const costoUnitario = Number.isFinite(costoClient) && costoClient >= 0 ? costoClient : unidadDelBulto({ precio: costoBulto, factor: factorPack });
    out.push({
      tipo: "NORMAL", origenDetalleId: l.origenDetalleId ?? null,
      productoBaseId: baseId, productoLocalId: pl.id, nombre: info.nombre,
      cantidad: Number(l.cantidad), precio: Number(l.precio), costoUnitario,
      baseStock: baseStockMap[baseId], modoVentaLinea: l.modoVentaLinea || "NORMAL",
    });
  }
  return out;
}

// --- Stock actual por productoLocalId ---------------------------------------
export async function leerStockActual(db, localId, productoLocalIds) {
  const ids = [...new Set(productoLocalIds.filter((x) => x != null))];
  if (!ids.length) return {};
  const filas = await db.stockLocal.findMany({
    where: { localId, productoId: { in: ids } },
    select: { productoId: true, cantidad: true },
  });
  const m = {};
  for (const f of filas) m[f.productoId] = Number(f.cantidad);
  return m;
}

// --- Lock de stock (FOR UPDATE) en orden estable → sin deadlock --------------
// Bloquea las filas StockLocal involucradas y devuelve el stock actual bajo lock.
export async function lockStockActual(tx, localId, productoLocalIds) {
  const ids = [...new Set(productoLocalIds.filter((x) => x != null))].sort((a, b) => a - b);
  const stock = {};
  for (const pl of ids) {
    const rows = await tx.$queryRaw`
      SELECT cantidad FROM "StockLocal"
      WHERE "localId" = ${localId} AND "productoId" = ${pl}
      FOR UPDATE`;
    stock[pl] = rows && rows.length ? Number(rows[0].cantidad || 0) : 0;
  }
  return stock;
}

// --- Aplicar delta neto de stock (una escritura por productoLocalId) ---------
export async function aplicarDeltaStock(tx, localId, deltaStockFilas) {
  for (const f of [...deltaStockFilas].sort((a, b) => a.productoLocalId - b.productoLocalId)) {
    if (!f.delta) continue;
    await tx.stockLocal.updateMany({
      where: { localId, productoId: f.productoLocalId },
      data: { cantidad: { increment: f.delta } }, // delta = stock a SUMAR (revert − consumo)
    });
  }
}

// --- Saldo de puntos de un cliente (derivado del ledger) --------------------
async function saldoPuntos(tx, { clienteId, localId, grupoId }) {
  const agg = await tx.clientePuntoMovimiento.groupBy({
    by: ["direccion"], where: { clienteId, localId, grupoId }, _sum: { puntos: true },
  });
  let credito = 0, debito = 0;
  for (const r of agg) {
    if (r.direccion === "CREDITO") credito = Number(r._sum.puntos || 0);
    if (r.direccion === "DEBITO") debito = Number(r._sum.puntos || 0);
  }
  return credito - debito;
}

// --- Ajuste de CUENTA CORRIENTE por corrección (movimientos compensatorios) --
// No borra movimientos anteriores. Usa correccionId para distinguir.
//   · fiada antes → reversa CREDITO (tipo AJUSTE) al cliente anterior por totalAnterior.
//   · fiada después → DEBITO (tipo VENTA) al cliente nuevo por totalNuevo.
export async function ajustarCuentaCorriente(tx, {
  correccionId, grupoId, localId, ventaId, numero, userId,
  esFiadoAntes, esFiadoDespues, clienteAntes, clienteDespues, totalAnterior, totalNuevo,
}) {
  const movimientos = [];
  if (esFiadoAntes && clienteAntes) {
    const m = await tx.movimientoCuenta.create({
      data: {
        grupoId, localId, clienteId: clienteAntes, tipo: "AJUSTE", direccion: "CREDITO",
        monto: totalAnterior, ventaId, correccionId, userId: userId || null,
        nota: `Reversa por corrección de venta #${numero}`,
      },
    });
    movimientos.push({ id: m.id, tipo: "reversa", clienteId: clienteAntes, direccion: "CREDITO", monto: totalAnterior });
  }
  if (esFiadoDespues && clienteDespues) {
    const m = await tx.movimientoCuenta.create({
      data: {
        grupoId, localId, clienteId: clienteDespues, tipo: "VENTA", direccion: "DEBITO",
        monto: totalNuevo, ventaId, correccionId, userId: userId || null,
        nota: `Corrección de venta #${numero}`,
      },
    });
    movimientos.push({ id: m.id, tipo: "debito", clienteId: clienteDespues, direccion: "DEBITO", monto: totalNuevo });
  }
  return movimientos;
}

// --- Ajuste de PUNTOS por corrección (fail-closed en saldo negativo) --------
// Devuelve { movimientos } o lanza error puntos_insuficientes_para_corregir.
// --- Los puntos VIGENTES de una venta para un cliente -----------------------
// Lo que la venta le deja sumado HOY a ese cliente: la acreditación del alta
// más los ajustes de cada corrección anterior (sin los canjes, que la
// corrección no toca). Es el `puntosOriginal` de una corrección.
//
// Hasta el 2026-12-06 la corrección leía solo la ACREDITACION del alta
// (`correccionId: 0`): una segunda corrección de la misma venta ajustaba
// contra el número original y descuadraba los puntos. La lectura es la misma
// que usa la anulación (`puntosDeLaVentaPorCliente`).
export async function puntosVigentesDeLaVenta(tx, { ventaId, clienteId }) {
  if (!clienteId) return 0;
  const movimientos = await tx.clientePuntoMovimiento.findMany({
    where: { ventaId, clienteId },
    select: { clienteId: true, direccion: true, tipo: true, puntos: true },
  });
  return puntosDeLaVentaPorCliente(movimientos).get(clienteId)?.sumados ?? 0;
}

// `nota` (opcional) reemplaza el texto de los movimientos: la anulación de una
// venta escribe por acá "Anulación de venta #N" con la misma regla de saldo.
export async function ajustarPuntosCorreccion(tx, {
  correccionId, grupoId, localId, ventaId, numero, userId,
  clienteAntes, clienteDespues, puntosOriginal, puntosNuevo, nota = null,
}) {
  const movimientos = [];
  const mismoCliente = (clienteAntes ?? null) === (clienteDespues ?? null);

  const errNeg = () => { const e = new Error("El cliente no tiene puntos suficientes para aplicar la corrección."); e.status = 409; e.code = "puntos_insuficientes_para_corregir"; return e; };

  if (mismoCliente) {
    if (!clienteDespues) return movimientos; // sin cliente → sin puntos
    const delta = puntosNuevo - puntosOriginal;
    if (delta === 0) return movimientos;
    if (delta < 0) {
      const saldo = await saldoPuntos(tx, { clienteId: clienteDespues, localId, grupoId });
      if (saldo - Math.abs(delta) < 0) throw errNeg();
    }
    const m = await tx.clientePuntoMovimiento.create({
      data: {
        grupoId, localId, clienteId: clienteDespues, direccion: delta > 0 ? "CREDITO" : "DEBITO",
        tipo: "AJUSTE", puntos: Math.abs(delta), ventaId, correccionId, userId: userId || null,
        nota: nota ?? `Ajuste por corrección de venta #${numero}`,
      },
    });
    movimientos.push({ id: m.id, clienteId: clienteDespues, direccion: delta > 0 ? "CREDITO" : "DEBITO", puntos: Math.abs(delta) });
    return movimientos;
  }

  // Cambio de cliente: DEBITO al anterior (todos los puntos originales) + CREDITO al nuevo.
  if (clienteAntes && puntosOriginal > 0) {
    const saldo = await saldoPuntos(tx, { clienteId: clienteAntes, localId, grupoId });
    if (saldo - puntosOriginal < 0) throw errNeg();
    const m = await tx.clientePuntoMovimiento.create({
      data: {
        grupoId, localId, clienteId: clienteAntes, direccion: "DEBITO", tipo: "AJUSTE",
        puntos: puntosOriginal, ventaId, correccionId, userId: userId || null,
        nota: nota ?? `Traslado por corrección (cliente anterior) venta #${numero}`,
      },
    });
    movimientos.push({ id: m.id, clienteId: clienteAntes, direccion: "DEBITO", puntos: puntosOriginal });
  }
  if (clienteDespues && puntosNuevo > 0) {
    const m = await tx.clientePuntoMovimiento.create({
      data: {
        grupoId, localId, clienteId: clienteDespues, direccion: "CREDITO", tipo: "ACREDITACION",
        puntos: puntosNuevo, ventaId, correccionId, userId: userId || null,
        nota: nota ?? `Traslado por corrección (cliente nuevo) venta #${numero}`,
      },
    });
    movimientos.push({ id: m.id, clienteId: clienteDespues, direccion: "CREDITO", puntos: puntosNuevo });
  }
  return movimientos;
}

// Subtotal ELEGIBLE para puntos de un set de líneas comerciales (excluye
// servicios + categorías/productos excluidos), espejo de crear.
export function subtotalElegiblePuntos(lineasComerciales, infoMap, exclusiones = {}) {
  const exclCats = new Set(exclusiones.categoriaIds || []);
  const exclProds = new Set(exclusiones.productoBaseIds || []);
  let s = 0;
  for (const l of lineasComerciales) {
    if (l.tipo === "SERVICIO") continue;
    if (exclProds.has(l.productoBaseId)) continue;
    const catId = infoMap[l.productoBaseId]?.categoria_id;
    if (catId != null && exclCats.has(catId)) continue;
    s += Number(l.precio) * Number(l.cantidad);
  }
  return s;
}
