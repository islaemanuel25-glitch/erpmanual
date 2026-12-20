// lib/anomalias/detectoresCompras.js
//
// LOS DETECTORES DE ANOMALÍAS DE COMPRAS Y TRANSFERENCIAS, y los dos del libro
// de stock que miran el documento de cada movimiento (2026-12-17, tanda 2).
// Solo lectura.
//
// Ninguno calcula por su cuenta lo que ya calcula una pantalla:
//   · el importe de una transferencia es el del remito (`importeDeDetalle`) y
//     el de lo recibido el que paga el local (`importeRecibidoDeLinea`), con el
//     select de la cuenta del período (`SELECT_TRANSFERENCIA_DE_LA_CUENTA`);
//   · si una línea difiere es `lecturaFisicaDeLinea` + `difiereLinea`, lo mismo
//     que cuenta el tablero de Transferencias;
//   · si un comprobante cierra es el veredicto de HOY de la verificación
//     (`conElVeredictoDeHoy`, sobre el mismo select que la lista de
//     comprobantes) leído con `cierreDelPapel`;
//   · la identidad de un comprobante es `claveIdentidad`;
//   · los movimientos del libro y su efecto en pesos son los del contexto.
//
// REGLAS DEL NEGOCIO QUE DECIDEN QUÉ NO ES ANOMALÍA (Emanuel, 2026-12-17):
//   · Dos operaciones del mismo importe NO son duplicadas por eso solo.
//     Duplicado = misma punta (proveedor o local), MISMOS renglones o MISMO
//     comprobante, en una ventana corta. Si una de las dos se anuló o canceló,
//     queda resuelta: la corrección va en el mismo incidente.
//   · Varias transferencias por día al mismo local, y varias compras al mismo
//     proveedor el mismo día, son lo normal.
//   · Los locales con la opción "no confirma la recepción" (hoy Mini el 7 y
//     Minimarket ayala): una pendiente ahí es informativa (el chequeo
//     transferencias_sin_recibir), nunca anomalía.
//   · El local paga lo que RECIBIÓ: una diferencia ya contada en una recepción
//     cerrada no es anomalía. Solo lo es la que quedó en una recepción
//     empezada y sin cerrar.
//   · Un comprobante sin número es válido, y "SIN_TOTAL" no es un error de
//     lectura: solo cuenta el que la verificación dice que NO cierra.

import { Prisma } from "@prisma/client";

import { anomalia, CLASE, ESTADO_ANOMALIA, FAMILIA, USUARIO_SIN_DATO_LIBRO } from "./anomalia.js";
import { cantidad, pesos } from "./formato.js";
import { enElPeriodo, horasEntre, instantesDelPeriodo, ubicacionDe, ubicacionesDelContexto } from "./alcanceDelPeriodo.js";
import { SELECT_TRANSFERENCIA_DE_LA_CUENTA } from "@/lib/transferencias/cuentaDelPeriodoServer";
import { ESTADOS_PENDIENTES_DE_RECEPCION } from "@/lib/transferencias/criterioDeCuenta";
import { aCentavos, desdeCentavos, ESTADOS_NO_OPERATIVOS, importeDeDetalle, importeEnviadoDeLinea, importeRecibidoDeLinea } from "@/lib/transferencias/agregadosPeriodo";
import { origenEsDepositoDe } from "@/lib/transferencias/costoTransferencia";
import { difiereLinea, lecturaFisicaDeLinea } from "@/lib/transferencias/lineasConDiferencia";
import { conElVeredictoDeHoy, ESTADOS_QUE_SE_RECALCULAN } from "@/lib/compras-proveedor/comprobante/lecturaGuardada";
import { QUE_TRAER_DE_CADA_HOJA } from "@/lib/compras-proveedor/comprobante/fusionarHojas";
import { RENGLON_VIGENTE } from "@/lib/compras-proveedor/recepcion/renglonDividido";
import { cierreDelPapel } from "@/lib/compras-proveedor/comprobante/cierreDelPapel";
import { claveIdentidad } from "@/lib/compras-proveedor/comprobante/identidad";
import { ESTADO_PEDIDO_RECEPCION_ANULADA } from "@/lib/compras-proveedor/anularRecepcion";
import { ownerLocalIdDePedido } from "@/lib/compras/scope";
import { ORIGEN_STOCK, ORIGENES_CON_REFERENCIA, SIN_ORIGEN } from "@/lib/stock/libro/origenesDeStock";
import { deMilesimas } from "@/lib/stock/libro/stockDiario";
import { aPesos } from "@/lib/stock/libro/valorDelStock";

export const TIPO_COMPRAS = Object.freeze({
  TRANSFERENCIA_DUPLICADA: "transferencia_posiblemente_duplicada",
  RECEPCION_DUPLICADA: "recepcion_posiblemente_duplicada",
  DIFERENCIA_SIN_RESOLVER: "transferencia_diferencia_sin_resolver",
  COMPROBANTE_NO_CIERRA: "comprobante_no_cierra",
  TRANSFERENCIA_PENDIENTE: "transferencia_pendiente_vieja",
  MOVIMIENTO_DUPLICADO: "stock_movimiento_duplicado",
  MOVIMIENTO_SIN_COMPROBANTE: "stock_movimiento_sin_comprobante",
});

const ahora = () => new Date();
const instanteDeTransferencia = (t) => t.fechaEnvio ?? t.createdAt;
const esOperativa = (t) => !ESTADOS_NO_OPERATIVOS.includes(t.estado);
const usuarioId = (id, rol) => (id ? { id, rol } : { sinDato: true, motivo: "El registro no guarda quién lo hizo." });

/** Lo que la transferencia dice que salió: producto, cantidad y unidad. Sin los agregados al recibir. */
function firmaDeTransferencia(t) {
  return t.detalle
    .filter((d) => !d.agregadoEnRecepcion)
    .map((d) => `${d.productoId}:${Number(d.cantidad)}:${d.unidadEnviada ?? ""}`)
    .sort()
    .join("|");
}

/** Lo que la recepción dice que entró: producto y cantidades recibidas. */
function firmaDeRecepcion(p) {
  return p.detalles
    .filter((d) => d.cantidadRecibida !== null || d.kgRecibidos !== null || d.unidadesSueltas !== null)
    .map((d) => `${d.productoLocalId}:${Number(d.cantidadRecibida ?? 0)}:${Number(d.kgRecibidos ?? 0)}:${d.unidadesSueltas ?? 0}`)
    .sort()
    .join("|");
}

/**
 * LOS PARES DUPLICADOS DE UNA LISTA, por firma y ventana: dentro de cada grupo
 * (misma punta y misma firma), cada uno contra el anterior si cayó dentro de
 * la ventana. Tres iguales seguidas son dos pares, cada una contra la previa.
 */
function paresDuplicados(filas, { clave, instante, ventanaHoras }) {
  const grupos = new Map();
  for (const f of filas) {
    const k = clave(f);
    if (!k) continue;
    if (!grupos.has(k)) grupos.set(k, []);
    grupos.get(k).push(f);
  }
  const pares = [];
  for (const g of grupos.values()) {
    g.sort((a, b) => new Date(instante(a)) - new Date(instante(b)) || a.id - b.id);
    for (let i = 1; i < g.length; i += 1) {
      if (horasEntre(instante(g[i]), instante(g[i - 1])) <= ventanaHoras) pares.push([g[i - 1], g[i]]);
    }
  }
  return pares;
}

// ── TRANSFERENCIAS ──────────────────────────────────────────────────────────

/** Las transferencias que llegan a las ubicaciones del contexto, con lo que pide la cuenta del período. */
const SELECT_TRANSFERENCIA = Object.freeze({
  ...SELECT_TRANSFERENCIA_DE_LA_CUENTA,
  origenId: true,
  creadaPor: true,
  canceladaEn: true,
  posTransferenciaId: true,
  updatedAt: true,
  detalle: { select: { ...SELECT_TRANSFERENCIA_DE_LA_CUENTA.detalle.select, id: true, fechaRecepcion: true } },
});

const transferenciaEnEvidencia = (t) => ({
  transferenciaId: t.id,
  estado: t.estado,
  origen: t.origen?.nombre ?? null,
  destino: t.destino?.nombre ?? null,
  enviadaEn: instanteDeTransferencia(t),
  renglones: t.detalle.filter((d) => !d.agregadoEnRecepcion).length,
  pedidoDelLocal: t.posTransferenciaId ?? null,
});

async function detectarTransferenciasDuplicadas(ctx) {
  const U = ctx.umbrales;
  const periodo = instantesDelPeriodo(ctx, { margenHoras: U.transferenciaDuplicadaHoras });
  const ubic = ubicacionesDelContexto(ctx);
  const filas = await ctx.db.transferencia.findMany({
    where: {
      destinoId: { in: [...ubic.keys()] },
      OR: [{ fechaEnvio: { gte: periodo.piso, lte: periodo.fechaFin } }, { fechaEnvio: null, createdAt: { gte: periodo.piso, lte: periodo.fechaFin } }],
    },
    select: SELECT_TRANSFERENCIA,
    orderBy: { id: "asc" },
  });
  const pares = paresDuplicados(filas, {
    clave: (t) => {
      const firma = firmaDeTransferencia(t);
      return firma ? `${t.origenId}|${t.destinoId}|${firma}` : null;
    },
    instante: instanteDeTransferencia,
    ventanaHoras: U.transferenciaDuplicadaHoras,
  });
  const out = [];
  for (const [original, duplicada] of pares) {
    if (!enElPeriodo(instanteDeTransferencia(duplicada), periodo)) continue;
    const vivas = [original, duplicada].filter(esOperativa);
    if (!vivas.length) continue;
    const resuelta = vivas.length < 2;
    const importe = importeDeDetalle(duplicada.detalle, { origenEsDeposito: origenEsDepositoDe(duplicada) });
    const horas = Math.round(horasEntre(instanteDeTransferencia(duplicada), instanteDeTransferencia(original)) * 10) / 10;
    out.push(
      anomalia(
        {
          tipo: TIPO_COMPRAS.TRANSFERENCIA_DUPLICADA,
          familia: FAMILIA.TRANSFERENCIAS,
          clase: CLASE.EVENTO,
          estado: resuelta ? ESTADO_ANOMALIA.RESUELTA : ESTADO_ANOMALIA.PENDIENTE,
          ubicacion: ubicacionDe(ubic.get(duplicada.destinoId)),
          fecha: instanteDeTransferencia(duplicada),
          usuario: usuarioId(duplicada.creadaPor, "creó la transferencia"),
          esperado: { transferencias: 1 },
          registrado: { transferencias: 2, mismosRenglones: true, horasEntreLasDos: horas },
          impacto: resuelta ? 0 : importe,
          evidencia: {
            original: transferenciaEnEvidencia(original),
            duplicada: transferenciaEnEvidencia(duplicada),
            importeEnviadoDeLaDuplicada: importe,
            ...(resuelta ? { impactoBruto: importe, corregidaCon: `la cancelación de la transferencia ${vivas[0].id === original.id ? duplicada.id : original.id}` } : {}),
          },
          origen: { clave: `transferencia:${original.id}+${duplicada.id}`, tipo: "transferencia", transferenciaId: duplicada.id, transferenciaOriginalId: original.id },
          explicacion: resuelta
            ? `Las transferencias ${original.id} y ${duplicada.id} (${original.origen?.nombre} → ${original.destino?.nombre}) tenían los mismos renglones con ${horas} h de diferencia; una ya está cancelada, así que quedó una sola.`
            : `Las transferencias ${original.id} y ${duplicada.id} (${original.origen?.nombre} → ${original.destino?.nombre}) tienen los mismos ${transferenciaEnEvidencia(duplicada).renglones} renglones, con las mismas cantidades, y salieron con ${horas} h de diferencia. Varias transferencias por día son normales; dos idénticas tan seguidas pueden ser la misma cargada dos veces (${pesos(importe)}).`,
          correccion: resuelta
            ? { herramienta: null, texto: "Nada: una de las dos ya se canceló." }
            : { herramienta: "cancelar_transferencia", texto: `Si es la misma mercadería cargada dos veces, previsualizar_cancelar_transferencia y cancelar_transferencia sobre la ${duplicada.id} (mientras no esté recibida). Si eran dos envíos de verdad, no hay nada que corregir.` },
        },
        U
      )
    );
  }
  return out;
}

/** Las líneas de una transferencia cuya cantidad contada difiere de la enviada. */
function lineasQueDifieren(t) {
  return t.detalle.filter((d) => difiereLinea(lecturaFisicaDeLinea(d).diferencia));
}

/** Las recepciones empezadas y sin cerrar con diferencias, por id: las lee también el de pendientes. */
const recepcionesConDiferencia = (ctx) =>
  ctx.una("transferencias|recibiendo", async () => {
    const filas = await ctx.db.transferencia.findMany({
      where: { destinoId: { in: ctx.ubicaciones.map((u) => u.id) }, estado: "Recibiendo" },
      select: SELECT_TRANSFERENCIA,
      orderBy: { id: "asc" },
    });
    return new Map(filas.map((t) => [t.id, { t, lineas: lineasQueDifieren(t) }]).filter(([, x]) => x.lineas.length > 0));
  });

async function detectarDiferenciasSinResolver(ctx) {
  const U = ctx.umbrales;
  const ubic = ubicacionesDelContexto(ctx);
  const out = [];
  for (const { t, lineas } of (await recepcionesConDiferencia(ctx)).values()) {
    const ultimo = [t.updatedAt, ...t.detalle.map((d) => d.fechaRecepcion).filter(Boolean)].reduce((a, b) => (new Date(b) > new Date(a) ? b : a));
    // Una recepción que se está contando ahora tiene diferencias a medio cargar.
    if (horasEntre(ahora(), ultimo) < U.diferenciaSinResolverHoras) continue;
    const origenEsDeposito = origenEsDepositoDe(t);
    // La diferencia es la de `diferenciaDeLinea` (negativa es falta), en
    // unidades físicas; en pesos, valorizada al precio por unidad con que la
    // línea salió (su importe enviado sobre sus unidades enviadas). Lo enviado
    // y lo recibido en pesos van al lado, preguntados, nunca restados a mano.
    const detalle = lineas.map((d) => {
      const f = lecturaFisicaDeLinea(d);
      const importeEnviado = importeEnviadoDeLinea(d, { origenEsDeposito });
      const valorDeLaDiferenciaC = f.enviada ? Math.round((aCentavos(importeEnviado) * f.diferencia) / f.enviada) : 0;
      return { productoLocalId: d.productoId, producto: d.producto?.base?.nombre ?? d.producto?.nombre ?? null, enviada: f.enviada, recibida: f.recibida, diferencia: f.diferencia, importeEnviado, importeRecibido: importeRecibidoDeLinea(d, { origenEsDeposito }), _c: valorDeLaDiferenciaC };
    });
    const impacto = desdeCentavos(detalle.reduce((s, d) => s + d._c, 0));
    const horas = Math.round(horasEntre(ahora(), ultimo));
    out.push(
      anomalia(
        {
          tipo: TIPO_COMPRAS.DIFERENCIA_SIN_RESOLVER,
          familia: FAMILIA.TRANSFERENCIAS,
          clase: CLASE.ESTADO,
          estado: ESTADO_ANOMALIA.PENDIENTE,
          ubicacion: ubicacionDe(ubic.get(t.destinoId)),
          fecha: ultimo,
          usuario: usuarioId(t.creadaPor, "creó la transferencia"),
          esperado: { lineasQueCoinciden: t.detalle.length },
          registrado: { lineasQueDifieren: lineas.length, estado: t.estado },
          impacto,
          evidencia: { ...transferenciaEnEvidencia(t), horasSinMovimiento: horas, lineas: detalle.map(({ _c, ...d }) => d) },
          origen: { clave: `transferencia:${t.id}`, tipo: "transferencia", transferenciaId: t.id },
          explicacion: `La recepción de la transferencia ${t.id} (${t.origen?.nombre} → ${t.destino?.nombre}) se empezó y quedó sin cerrar hace ${horas} h con ${lineas.length} línea(s) contadas distinto de lo enviado (${pesos(impacto)} entre lo recibido y lo enviado). Mientras no se cierre, ni el stock ni lo que el local paga toman lo contado.`,
          correccion: { herramienta: null, texto: "Terminar la recepción en Transferencias: confirmar lo contado (lo recibido es lo que se paga) o corregir el conteo si se cargó mal." },
        },
        U
      )
    );
  }
  return out;
}

async function detectarTransferenciasPendientes(ctx) {
  const U = ctx.umbrales;
  const ubic = ubicacionesDelContexto(ctx);
  // En los locales que no confirman la recepción, una pendiente es lo normal.
  // Lo dice la opción del local (`Local.noConfirmaRecepcion`), no su nombre.
  const ids = ctx.ubicaciones.map((u) => u.id);
  const noConfirman = await ctx.db.local.findMany({ where: { id: { in: ids }, noConfirmaRecepcion: true }, select: { id: true } });
  const sinConfirmar = new Set(noConfirman.map((l) => l.id));
  const destinos = ids.filter((id) => !sinConfirmar.has(id));
  if (!destinos.length) return [];
  const limite = new Date(ahora().getTime() - U.transferenciaPendienteDias * 86_400_000);
  const filas = await ctx.db.transferencia.findMany({
    where: {
      destinoId: { in: destinos },
      estado: { in: [...ESTADOS_PENDIENTES_DE_RECEPCION] },
      OR: [{ fechaEnvio: { lt: limite } }, { fechaEnvio: null, createdAt: { lt: limite } }],
    },
    select: SELECT_TRANSFERENCIA,
    orderBy: { id: "asc" },
  });
  // La recepción empezada con diferencias ya es su propia anomalía: una causa, un incidente.
  const conDiferencia = await recepcionesConDiferencia(ctx);
  const out = [];
  for (const t of filas) {
    if (conDiferencia.has(t.id)) continue;
    const enviada = instanteDeTransferencia(t);
    const dias = Math.floor(horasEntre(ahora(), enviada) / 24);
    const importe = importeDeDetalle(t.detalle, { origenEsDeposito: origenEsDepositoDe(t) });
    out.push(
      anomalia(
        {
          tipo: TIPO_COMPRAS.TRANSFERENCIA_PENDIENTE,
          familia: FAMILIA.TRANSFERENCIAS,
          clase: CLASE.ESTADO,
          estado: ESTADO_ANOMALIA.PENDIENTE,
          ubicacion: ubicacionDe(ubic.get(t.destinoId)),
          fecha: enviada,
          usuario: usuarioId(t.creadaPor, "creó la transferencia"),
          esperado: { recibidaAntesDeDias: U.transferenciaPendienteDias },
          registrado: { estado: t.estado, diasSinRecibir: dias },
          impacto: importe,
          notaImpacto: "El importe enviado: es lo que el local todavía no reconoció.",
          evidencia: transferenciaEnEvidencia(t),
          origen: { clave: `transferencia:${t.id}`, tipo: "transferencia", transferenciaId: t.id },
          explicacion: `La transferencia ${t.id} (${t.origen?.nombre} → ${t.destino?.nombre}, ${pesos(importe)}) está "${t.estado}" hace ${dias} días. Este local confirma sus recepciones, así que debería estar recibida.`,
          correccion: { herramienta: null, texto: "Recibirla en el local (Transferencias). Si la mercadería nunca salió, previsualizar_cancelar_transferencia y cancelar_transferencia." },
        },
        U
      )
    );
  }
  return out;
}

// ── COMPRAS ─────────────────────────────────────────────────────────────────

const pedidoEnEvidencia = (p) => ({
  pedidoId: p.id,
  estado: p.estado,
  proveedor: p.proveedor?.nombre ?? null,
  recibidoEn: p.fechaRecibido,
  totalReal: p.totalReal === null ? null : Number(p.totalReal),
  nroFactura: p.nroFactura ?? null,
  renglones: p.detalles.length,
  recepcionAnuladaEn: p.recepcionAnuladaEn ?? null,
});

async function detectarRecepcionesDuplicadas(ctx) {
  const U = ctx.umbrales;
  const periodo = instantesDelPeriodo(ctx, { margenHoras: U.recepcionDuplicadaHoras });
  const ubic = ubicacionesDelContexto(ctx);
  const ids = [...ubic.keys()];
  const filas = (
    await ctx.db.pedidoProveedor.findMany({
      where: {
        estado: { in: ["RECIBIDO", ESTADO_PEDIDO_RECEPCION_ANULADA] },
        fechaRecibido: { gte: periodo.piso, lte: periodo.fechaFin },
        OR: [{ creadoEnLocalId: { in: ids } }, { creadoEnLocalId: null, depositoId: { in: ids } }],
      },
      select: {
        id: true,
        proveedorId: true,
        depositoId: true,
        creadoEnLocalId: true,
        estado: true,
        fechaRecibido: true,
        totalReal: true,
        nroFactura: true,
        recepcionAnuladaEn: true,
        creadoPorId: true,
        proveedor: { select: { nombre: true } },
        detalles: { select: { productoLocalId: true, cantidadRecibida: true, kgRecibidos: true, unidadesSueltas: true } },
      },
      orderBy: { id: "asc" },
    })
  ).filter((p) => ubic.has(ownerLocalIdDePedido(p)));
  if (filas.length < 2) return [];
  // La identidad del papel: proveedor, punto de venta y número. Un papel sin número no tiene identidad (y es válido).
  const papeles = await ctx.db.comprobanteProveedor.findMany({
    where: { pedidoId: { in: filas.map((p) => p.id) }, estado: { not: "ANULADO" } },
    select: { pedidoId: true, proveedorId: true, puntoVenta: true, numero: true },
  });
  const identidades = new Map();
  for (const c of papeles) {
    const k = claveIdentidad(c);
    if (!k) continue;
    if (!identidades.has(c.pedidoId)) identidades.set(c.pedidoId, new Set());
    identidades.get(c.pedidoId).add(k);
  }
  const instante = (p) => p.fechaRecibido;
  const porComprobante = [];
  for (const p of filas) for (const k of identidades.get(p.id) ?? []) porComprobante.push({ ...p, _k: `${ownerLocalIdDePedido(p)}|${k}` });
  const pares = new Map();
  for (const [a, b] of paresDuplicados(porComprobante, { clave: (p) => p._k, instante, ventanaHoras: U.recepcionDuplicadaHoras })) {
    if (a.id !== b.id) pares.set(`${a.id}+${b.id}`, { a, b, mismoComprobante: true });
  }
  for (const [a, b] of paresDuplicados(filas, {
    clave: (p) => {
      const firma = firmaDeRecepcion(p);
      return firma ? `${ownerLocalIdDePedido(p)}|${p.proveedorId}|${firma}` : null;
    },
    instante,
    ventanaHoras: U.recepcionDuplicadaHoras,
  })) {
    const k = `${a.id}+${b.id}`;
    pares.set(k, { a, b, mismoComprobante: pares.get(k)?.mismoComprobante === true, mismosRenglones: true });
  }
  const out = [];
  for (const { a: original, b: duplicada, mismoComprobante, mismosRenglones = false } of pares.values()) {
    if (!enElPeriodo(duplicada.fechaRecibido, periodo)) continue;
    const vivas = [original, duplicada].filter((p) => p.estado !== ESTADO_PEDIDO_RECEPCION_ANULADA);
    if (!vivas.length) continue;
    const resuelta = vivas.length < 2;
    const importe = duplicada.totalReal === null ? null : Number(duplicada.totalReal);
    const horas = Math.round(horasEntre(duplicada.fechaRecibido, original.fechaRecibido) * 10) / 10;
    const por = [mismoComprobante ? "el mismo comprobante" : null, mismosRenglones ? "los mismos renglones recibidos" : null].filter(Boolean).join(" y ");
    out.push(
      anomalia(
        {
          tipo: TIPO_COMPRAS.RECEPCION_DUPLICADA,
          familia: FAMILIA.COMPRAS,
          clase: CLASE.EVENTO,
          estado: resuelta ? ESTADO_ANOMALIA.RESUELTA : ESTADO_ANOMALIA.PENDIENTE,
          // El mismo papel recibido dos veces es un error; los mismos renglones, una sospecha.
          comprobada: mismoComprobante,
          ubicacion: ubicacionDe(ubic.get(ownerLocalIdDePedido(duplicada))),
          fecha: duplicada.fechaRecibido,
          usuario: usuarioId(duplicada.creadoPorId, "creó el pedido"),
          esperado: { recepciones: 1 },
          registrado: { recepciones: 2, mismoComprobante, mismosRenglones, horasEntreLasDos: horas },
          impacto: resuelta ? 0 : importe,
          impactoSinDato: "La compra duplicada no tiene total.",
          evidencia: {
            original: pedidoEnEvidencia(original),
            duplicada: pedidoEnEvidencia(duplicada),
            ...(resuelta ? { impactoBruto: importe, corregidaCon: `la anulación de la recepción del pedido ${vivas[0].id === original.id ? duplicada.id : original.id}` } : {}),
          },
          origen: { clave: `recepcion:${original.id}+${duplicada.id}`, tipo: "recepción de compra", pedidoId: duplicada.id, pedidoOriginalId: original.id },
          explicacion: resuelta
            ? `Los pedidos ${original.id} y ${duplicada.id} de ${original.proveedor?.nombre} se recibieron con ${por} (${horas} h de diferencia); una de las dos recepciones ya se anuló.`
            : `Los pedidos ${original.id} y ${duplicada.id} de ${original.proveedor?.nombre} se recibieron en la misma ubicación con ${por}, con ${horas} h de diferencia. Varias compras al mismo proveedor el mismo día son normales; ${mismoComprobante ? "el mismo papel recibido dos veces no" : "dos recepciones idénticas tan seguidas pueden ser la misma cargada dos veces"} (${pesos(importe)} de más en stock y en deuda).`,
          correccion: resuelta
            ? { herramienta: null, texto: "Nada: una de las dos recepciones ya se anuló." }
            : { herramienta: "anular_recepcion", texto: `Si es la misma mercadería, previsualizar_anular_recepcion y anular_recepcion sobre el pedido ${duplicada.id} (saca el stock que ingresó y anula su deuda; con pagos hechos, primero anular_pago_proveedor). Si fueron dos compras de verdad, no hay nada que corregir.` },
        },
        U
      )
    );
  }
  return out;
}

async function detectarComprobantesQueNoCierran(ctx) {
  const U = ctx.umbrales;
  const periodo = instantesDelPeriodo(ctx);
  const ubic = ubicacionesDelContexto(ctx);
  const filas = await ctx.db.comprobanteProveedor.findMany({
    where: { localOperativoId: { in: [...ubic.keys()] }, createdAt: { gte: periodo.fechaInicio, lte: periodo.fechaFin }, estado: { notIn: ["ANULADO", "PENDIENTE_LECTURA"] } },
    select: { id: true, estado: true, diferenciaCentavos: true, localOperativoId: true, pedidoId: true, proveedorId: true, tipo: true, puntoVenta: true, numero: true, totalLeido: true, createdAt: true, usuarioId: true, proveedor: { select: { nombre: true } } },
    orderBy: { id: "asc" },
  });
  // El veredicto de HOY, como la lista de comprobantes: la misma puerta sobre lo guardado.
  const aJuzgar = filas.filter((c) => ESTADOS_QUE_SE_RECALCULAN.includes(c.estado)).map((c) => c.id);
  const deHoy = new Map(
    (aJuzgar.length
      ? await ctx.db.comprobanteProveedor.findMany({
          where: { id: { in: aJuzgar } },
          select: { ...QUE_TRAER_DE_CADA_HOJA, explicacionLeida: true, lineas: { where: RENGLON_VIGENTE, orderBy: { orden: "asc" } } },
        })
      : []
    ).map((p) => [p.id, conElVeredictoDeHoy(p)])
  );
  const juzgados = filas.map((c) => {
    const h = deHoy.get(c.id);
    return h ? { ...c, estado: h.estado, diferenciaCentavos: h.diferenciaCentavos } : c;
  });
  const noCierran = juzgados.filter((c) => cierreDelPapel(c.estado).cierra === false);
  if (!noCierran.length) return [];
  // El papel de una compra anulada ya no cuenta.
  const pedidos = new Map(
    (await ctx.db.pedidoProveedor.findMany({ where: { id: { in: noCierran.map((c) => c.pedidoId).filter(Boolean) } }, select: { id: true, estado: true } })).map((p) => [p.id, p])
  );
  const out = [];
  for (const c of noCierran) {
    const pedido = c.pedidoId ? pedidos.get(c.pedidoId) : null;
    if (pedido?.estado === ESTADO_PEDIDO_RECEPCION_ANULADA) continue;
    const diferencia = c.diferenciaCentavos === null || c.diferenciaCentavos === undefined ? null : c.diferenciaCentavos / 100;
    const cierre = cierreDelPapel(c.estado);
    const nombre = c.numero ? `${c.tipo ?? ""} ${c.puntoVenta ?? ""}-${c.numero}`.trim() : `sin número (id ${c.id})`;
    const recibido = pedido?.estado === "RECIBIDO";
    out.push(
      anomalia(
        {
          tipo: TIPO_COMPRAS.COMPROBANTE_NO_CIERRA,
          familia: FAMILIA.COMPRAS,
          clase: CLASE.EVENTO,
          estado: ESTADO_ANOMALIA.PENDIENTE,
          // DIFIERE: la suma no da el total impreso. MAL_LEIDO: la lectura no es confiable; revisar.
          comprobada: c.estado === "DIFIERE",
          ubicacion: ubicacionDe(ubic.get(c.localOperativoId)),
          fecha: c.createdAt,
          usuario: usuarioId(c.usuarioId, "cargó el comprobante"),
          esperado: { cierraContraSuTotal: true },
          registrado: { estado: c.estado, diferencia, totalImpreso: c.totalLeido === null ? null : Number(c.totalLeido) },
          impacto: diferencia,
          impactoSinDato: "La verificación no dejó la diferencia en pesos.",
          evidencia: { comprobanteId: c.id, comprobante: nombre, proveedor: c.proveedor?.nombre ?? null, pedidoId: c.pedidoId ?? null, estadoDelPedido: pedido?.estado ?? null, motivo: cierre.motivo ?? null },
          origen: { clave: `comprobante:${c.id}`, tipo: "comprobante de proveedor", comprobanteId: c.id, pedidoId: c.pedidoId ?? null },
          explicacion: `El comprobante ${nombre} de ${c.proveedor?.nombre ?? "su proveedor"} no cierra contra su total impreso (${c.estado}${diferencia === null ? "" : `, diferencia ${pesos(diferencia)}`}): es el mismo veredicto que muestra la verificación del comprobante.`,
          correccion: recibido
            ? { herramienta: null, texto: "La compra ya se recibió con este papel: revisarlo en Compras (la segunda revisión de los recibidos sin cerrar) y, si el costo quedó mal, corregirlo." }
            : { herramienta: "editar_renglon_recepcion", texto: "Revisar los renglones contra el papel (consultar_recepcion_preparada) y corregir el que esté mal con previsualizar_editar_renglon_recepcion y editar_renglon_recepcion antes de recibir." },
        },
        U
      )
    );
  }
  return out;
}

// ── EL LIBRO DE STOCK CONTRA SUS DOCUMENTOS ─────────────────────────────────

/** Los orígenes cuyo documento mueve cada producto una sola vez, y lo que los anula. */
const DOCUMENTOS_DE_UNA_VEZ = Object.freeze({
  [ORIGEN_STOCK.COMPRA_PROVEEDOR]: ORIGEN_STOCK.ANULACION_RECEPCION,
  [ORIGEN_STOCK.TRANSFERENCIA_ENVIO]: ORIGEN_STOCK.TRANSFERENCIA_CANCELACION,
  [ORIGEN_STOCK.TRANSFERENCIA_RECEPCION]: ORIGEN_STOCK.TRANSFERENCIA_CANCELACION,
});

const productoDeFicha = (pl, m) => ({ id: pl?.base?.id ?? m.productoBaseId ?? null, productoLocalId: m.productoLocalId, nombre: pl?.base?.nombre ?? null });

async function detectarMovimientosDuplicados(ctx) {
  const U = ctx.umbrales;
  const out = [];
  for (const u of ctx.ubicaciones) {
    const movs = await ctx.movimientos(u);
    const candidatos = movs.filter((m) => DOCUMENTOS_DE_UNA_VEZ[m.origen] && m.origenRef && m.delta !== 0);
    if (candidatos.length < 2) continue;
    const anulados = new Set(movs.filter((m) => Object.values(DOCUMENTOS_DE_UNA_VEZ).includes(m.origen)).map((m) => `${m.productoLocalId}|${m.origen}|${m.origenRef}`));
    const grupos = new Map();
    for (const m of candidatos) {
      const k = `${m.productoLocalId}|${m.origen}|${m.origenRef}|${m.delta}`;
      if (!grupos.has(k)) grupos.set(k, []);
      grupos.get(k).push(m);
    }
    const fichas = await ctx.fichas(u);
    for (const g of grupos.values()) {
      g.sort((a, b) => new Date(a.instante) - new Date(b.instante) || a.id - b.id);
      for (let i = 1; i < g.length; i += 1) {
        const [primero, segundo] = [g[i - 1], g[i]];
        const segundos = horasEntre(segundo.instante, primero.instante) * 3600;
        // Menos de un segundo es la misma escritura (dos renglones del mismo
        // producto en una transacción); más que la ventana, otra operación.
        if (segundos < 1 || segundos > U.movimientoDuplicadoSegundos) continue;
        const resuelta = anulados.has(`${segundo.productoLocalId}|${DOCUMENTOS_DE_UNA_VEZ[segundo.origen]}|${segundo.origenRef}`);
        const efecto = segundo.efecto === null ? null : aPesos(segundo.efecto);
        const pl = fichas.get(segundo.productoLocalId);
        out.push(
          anomalia(
            {
              tipo: TIPO_COMPRAS.MOVIMIENTO_DUPLICADO,
              familia: FAMILIA.STOCK,
              clase: CLASE.EVENTO,
              estado: resuelta ? ESTADO_ANOMALIA.RESUELTA : ESTADO_ANOMALIA.PENDIENTE,
              ubicacion: ubicacionDe(u),
              producto: productoDeFicha(pl, segundo),
              fecha: segundo.instante,
              usuario: USUARIO_SIN_DATO_LIBRO,
              esperado: { movimientosDelDocumento: 1, cantidad: deMilesimas(segundo.delta) },
              registrado: { movimientosDelDocumento: 2, cantidadTotal: deMilesimas(segundo.delta * 2) },
              impacto: resuelta ? 0 : efecto,
              evidencia: { documento: `${segundo.origen} ${segundo.origenRef}`, movimientos: [primero.id, segundo.id], segundosEntreLosDos: Math.round(segundos), ...(resuelta ? { impactoBruto: efecto, corregidoCon: `la anulación del documento ${segundo.origenRef}` } : {}) },
              origen: { clave: `mov:${segundo.id}`, tipo: "movimiento del libro de stock", movimientoId: segundo.id, movimientoOriginalId: primero.id, origen: segundo.origen, comprobante: segundo.origenRef, instante: segundo.instante, dia: segundo.dia },
              explicacion: `El documento ${segundo.origen} ${segundo.origenRef} movió ${cantidad(deMilesimas(segundo.delta))} de este producto dos veces, en dos escrituras separadas por ${Math.round(segundos)} s. Un documento mueve cada producto una vez: la segunda puede ser un reintento que se aplicó de nuevo.`,
              correccion: resuelta
                ? { herramienta: null, texto: "Nada: el documento ya se anuló." }
                : { herramienta: "contar_stock", texto: "Contar el producto y dejarlo en lo que hay de verdad con previsualizar_contar_stock y contar_stock; y revisar el documento en su pantalla." },
            },
            U
          )
        );
      }
    }
  }
  return out;
}

// ── LA CORRECCIÓN QUE NOMBRA A SU VENTA (AUD-01, 2026-12-18) ────────────────
//
// CORRECCION_VENTA y ANULACION_VENTA nombran un VentaCorreccion, y la app lo
// cumple desde que existe el origen (`corregir/route.js`, `reversionVenta.js`).
// Pero el 2026-11-16 una corrección hecha a mano sobre la base de producción
// —Bitácora 7827 a 7840, «Corrección directa autorizada por Emanuel», sin
// usuario— escribió quince movimientos del 2210 con el id de la VENTA: no hay
// VentaCorreccion detrás, y el detector los daba por "el documento no existe".
//
// No se tocan los movimientos —el libro es inmutable—: se acepta la venta como
// documento SOLO si existe y contiene el producto del movimiento (en una línea
// o como componente de un combo). Una venta que no lo contiene, o un id que no
// es ni corrección ni venta, sigue siendo anomalía.
const ORIGENES_QUE_PUEDEN_NOMBRAR_LA_VENTA = new Set([ORIGEN_STOCK.CORRECCION_VENTA, ORIGEN_STOCK.ANULACION_VENTA]);
export const REFERENCIA_ES_LA_VENTA = "la referencia es la venta, no la corrección";
const VENTAS_CON_PRODUCTO = "ventaConProducto";
const claveVentaProducto = (ventaId, productoBaseId) => `${ventaId}|${productoBaseId}`;

/** Qué ids existen de cada tabla de documento, para los movimientos dados. */
export async function documentosQueExisten(db, movs) {
  const porTabla = new Map();
  for (const m of movs) {
    const tabla = ORIGENES_CON_REFERENCIA[m.origen];
    const id = Number(m.origenRef);
    if (!tabla || !Number.isInteger(id) || id <= 0) continue;
    if (!porTabla.has(tabla)) porTabla.set(tabla, new Set());
    porTabla.get(tabla).add(id);
  }
  // Si existe, por la clave primaria y nada más (AUD-53, 2026-12-20): con
  // `findMany({ id: { in } })` y miles de ids Postgres recorría la tabla entera
  // —todas las ventas de todos los locales, una vez por ubicación—. Preguntar
  // por cada id contra el índice de la clave no lee las filas.
  const existen = new Map();
  for (const [tabla, ids] of porTabla) {
    const nombre = Prisma.raw(`"${tabla[0].toUpperCase()}${tabla.slice(1)}"`);
    const filas = await db.$queryRaw`
      SELECT x."id" FROM unnest(${[...ids]}::int[]) AS x("id")
      WHERE EXISTS (SELECT 1 FROM ${nombre} t WHERE t."id" = x."id")`;
    existen.set(tabla, new Set(filas.map((f) => f.id)));
  }
  // Las correcciones cuya referencia no es un VentaCorreccion: ¿es una venta
  // que contiene el producto del movimiento?
  const ventas = new Set();
  for (const m of movs) {
    if (!ORIGENES_QUE_PUEDEN_NOMBRAR_LA_VENTA.has(m.origen)) continue;
    const id = Number(m.origenRef);
    if (!Number.isInteger(id) || id <= 0) continue;
    if (!existen.get(ORIGENES_CON_REFERENCIA[m.origen])?.has(id)) ventas.add(id);
  }
  const conProducto = new Set();
  if (ventas.size) {
    const ids = [...ventas];
    const lineas = await db.ventaDetalle.findMany({ where: { ventaId: { in: ids } }, select: { ventaId: true, productoBaseId: true } });
    for (const l of lineas) conProducto.add(claveVentaProducto(l.ventaId, l.productoBaseId));
    const componentes = await db.ventaDetalleComponente.findMany({
      where: { ventaDetalle: { ventaId: { in: ids } } },
      select: { productoBaseId: true, ventaDetalle: { select: { ventaId: true } } },
    });
    for (const c of componentes) conProducto.add(claveVentaProducto(c.ventaDetalle.ventaId, c.productoBaseId));
  }
  existen.set(VENTAS_CON_PRODUCTO, conProducto);
  return existen;
}

/**
 * ¿Por qué este movimiento no tiene su documento? null si lo tiene, y
 * REFERENCIA_ES_LA_VENTA si es una corrección que nombra a su venta en vez de
 * a la corrección y esa venta contiene el producto (AUD-01).
 */
export function faltaElDocumento(m, existen) {
  if (m.origen === SIN_ORIGEN) return "sin origen declarado";
  if (!(m.origen in ORIGENES_CON_REFERENCIA)) return null;
  if (!m.origenRef) return "sin referencia al documento";
  const tabla = ORIGENES_CON_REFERENCIA[m.origen];
  if (!tabla) return null;
  const id = Number(m.origenRef);
  if (!Number.isInteger(id) || id <= 0) return "la referencia no es un documento";
  if (existen.get(tabla)?.has(id)) return null;
  if (ORIGENES_QUE_PUEDEN_NOMBRAR_LA_VENTA.has(m.origen) && existen.get(VENTAS_CON_PRODUCTO)?.has(claveVentaProducto(id, m.productoBaseId))) {
    return REFERENCIA_ES_LA_VENTA;
  }
  return "el documento no existe";
}

async function detectarMovimientosSinComprobante(ctx) {
  const U = ctx.umbrales;
  const out = [];
  for (const u of ctx.ubicaciones) {
    const movs = (await ctx.movimientos(u)).filter((m) => m.delta !== 0);
    if (!movs.length) continue;
    const existen = await documentosQueExisten(ctx.db, movs);
    // Una causa, un incidente: los de un mismo origen, motivo y día van juntos.
    const grupos = new Map();
    for (const m of movs) {
      const motivo = faltaElDocumento(m, existen);
      if (!motivo) continue;
      const k = `${m.origen}|${motivo}|${m.dia}`;
      if (!grupos.has(k)) grupos.set(k, { origen: m.origen, motivo, dia: m.dia, movs: [] });
      grupos.get(k).movs.push(m);
    }
    for (const g of grupos.values()) {
      const conPesos = g.movs.filter((m) => m.efecto !== null);
      const impactoBruto = conPesos.length ? conPesos.reduce((s, m) => s + aPesos(m.efecto), 0) : null;
      const productos = [...new Set(g.movs.map((m) => m.productoBaseId))];
      // AUD-01: el documento existe, solo que la referencia es la venta y no
      // la corrección. Queda a la vista como resuelta, con el porqué.
      const resuelta = g.motivo === REFERENCIA_ES_LA_VENTA;
      const impacto = resuelta ? 0 : impactoBruto;
      out.push(
        anomalia(
          {
            tipo: TIPO_COMPRAS.MOVIMIENTO_SIN_COMPROBANTE,
            familia: FAMILIA.STOCK,
            clase: CLASE.EVENTO,
            estado: resuelta ? ESTADO_ANOMALIA.RESUELTA : ESTADO_ANOMALIA.PENDIENTE,
            comprobada: true,
            ubicacion: ubicacionDe(u),
            fecha: g.movs[0].instante,
            usuario: USUARIO_SIN_DATO_LIBRO,
            esperado: { conDocumento: true },
            registrado: { movimientos: g.movs.length, motivo: g.motivo },
            impacto,
            evidencia: { origen: g.origen, dia: g.dia, motivo: g.motivo, productoIds: productos, movimientos: g.movs.slice(0, 50).map((m) => ({ movimientoId: m.id, productoId: m.productoBaseId, cantidad: deMilesimas(m.delta), referencia: m.origenRef })), ...(g.movs.length > 50 ? { movimientosNoListados: g.movs.length - 50 } : {}), ...(resuelta ? { impactoBruto, documento: "Venta" } : {}) },
            origen: { clave: `sin-documento:${g.origen}:${g.motivo}:${g.dia}`, tipo: "movimientos del libro de stock", origen: g.origen, dia: g.dia },
            explicacion: resuelta
              ? `${g.movs.length} movimiento(s) de stock de origen ${g.origen} del ${g.dia} (${productos.length} producto(s)) nombran a la venta y no a una corrección: ${REFERENCIA_ES_LA_VENTA}. La venta existe y contiene el producto, así que el documento está.`
              : `${g.movs.length} movimiento(s) de stock de origen ${g.origen} del ${g.dia} (${productos.length} producto(s), ${pesos(impacto)}) no tienen el documento que los explica: ${g.motivo}. Sin documento no se puede saber qué operación movió la mercadería.`,
            correccion: resuelta
              ? { herramienta: null, texto: "Nada: el documento es la venta nombrada en la referencia." }
              : { herramienta: null, texto: "Buscar en la Bitácora qué operación se hizo ese día en esta ubicación; si el stock quedó mal, contar_stock. Que un movimiento quede sin documento es un defecto del sistema: avisarlo." },
          },
          U
        )
      );
    }
  }
  return out;
}

export const DETECTORES_COMPRAS = Object.freeze([
  {
    tipo: TIPO_COMPRAS.TRANSFERENCIA_DUPLICADA,
    familia: FAMILIA.TRANSFERENCIAS,
    descripcion: "Transferencias posiblemente duplicadas: del mismo origen al mismo local, con los mismos renglones y cantidades, en pocas horas. Varias por día con renglones distintos son normales.",
    reutiliza: "SELECT_TRANSFERENCIA_DE_LA_CUENTA e importeDeDetalle (el importe del remito de Transferencias).",
    resuelve: "cancelar_transferencia sobre la duplicada, si no está recibida.",
    conProductos: false,
    detectar: detectarTransferenciasDuplicadas,
  },
  {
    tipo: TIPO_COMPRAS.RECEPCION_DUPLICADA,
    familia: FAMILIA.COMPRAS,
    descripcion: "Recepciones posiblemente duplicadas: el mismo proveedor en la misma ubicación, con el mismo comprobante o los mismos renglones recibidos, en poco tiempo. Varias compras al mismo proveedor el mismo día son normales.",
    reutiliza: "claveIdentidad (la identidad del comprobante) y el pedido recibido de Compras.",
    resuelve: "anular_recepcion sobre la duplicada.",
    conProductos: false,
    detectar: detectarRecepcionesDuplicadas,
  },
  {
    tipo: TIPO_COMPRAS.DIFERENCIA_SIN_RESOLVER,
    familia: FAMILIA.TRANSFERENCIAS,
    descripcion: "Diferencias entre lo enviado y lo recibido sin resolver: una recepción de transferencia empezada, con líneas contadas distinto, que quedó sin cerrar. Una diferencia ya cerrada en la recepción no es anomalía: el local paga lo recibido.",
    reutiliza: "lecturaFisicaDeLinea y difiereLinea (las diferencias del tablero de Transferencias), importeEnviadoDeLinea e importeRecibidoDeLinea.",
    resuelve: "Terminar la recepción en Transferencias.",
    conProductos: false,
    detectar: detectarDiferenciasSinResolver,
  },
  {
    tipo: TIPO_COMPRAS.COMPROBANTE_NO_CIERRA,
    familia: FAMILIA.COMPRAS,
    descripcion: "Comprobantes de proveedor que no cierran contra su total impreso, con el veredicto de hoy de la verificación del comprobante (DIFIERE o MAL_LEIDO). Un papel sin número o SIN_TOTAL no es error.",
    reutiliza: "conElVeredictoDeHoy (la misma puerta que la lista de comprobantes) y cierreDelPapel.",
    resuelve: "Revisar el papel y corregir el renglón con editar_renglon_recepcion antes de recibir.",
    conProductos: false,
    detectar: detectarComprobantesQueNoCierran,
  },
  {
    tipo: TIPO_COMPRAS.TRANSFERENCIA_PENDIENTE,
    familia: FAMILIA.TRANSFERENCIAS,
    descripcion: "Transferencias enviadas y sin recibir hace más del umbral, en los locales que confirman la recepción. En los que tienen la opción 'no confirma la recepción' (hoy Mini el 7 y Minimarket ayala) quedar 'Enviada' es lo normal: ahí es informativo (transferencias_sin_recibir), no anomalía.",
    reutiliza: "ESTADOS_PENDIENTES_DE_RECEPCION e importeDeDetalle.",
    resuelve: "Recibirla en el local, o cancelar_transferencia si no salió.",
    conProductos: false,
    detectar: detectarTransferenciasPendientes,
  },
  {
    tipo: TIPO_COMPRAS.MOVIMIENTO_DUPLICADO,
    familia: FAMILIA.STOCK,
    descripcion: "Movimientos de stock duplicados: una recepción o una transferencia que movió el mismo producto, por la misma cantidad, dos veces en escrituras separadas.",
    reutiliza: "Los movimientos del libro de stock con su efecto en pesos (el mismo de ¿Por qué cambió?).",
    resuelve: "contar_stock.",
    conProductos: true,
    detectar: detectarMovimientosDuplicados,
  },
  {
    tipo: TIPO_COMPRAS.MOVIMIENTO_SIN_COMPROBANTE,
    familia: FAMILIA.STOCK,
    descripcion: "Movimientos de stock sin comprobante asociado: sin origen declarado, sin referencia al documento que los produjo, o con una referencia a un documento que no existe. Agrupados por origen y día.",
    reutiliza: "Los movimientos del libro de stock y ORIGENES_CON_REFERENCIA.",
    resuelve: "Buscar la operación en la Bitácora y contar_stock si quedó mal.",
    conProductos: false,
    detectar: detectarMovimientosSinComprobante,
  },
]);
