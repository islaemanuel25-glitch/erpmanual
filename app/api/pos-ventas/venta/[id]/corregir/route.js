// app/api/pos-ventas/venta/[id]/corregir/route.js
//
// POST — APLICA la corrección COMPLETA de una venta (Fase B). RECALCULA todo en
// el backend (no confía en revisar) y ejecuta TODO en UNA transacción con:
//   · bloqueo consultivo por venta (`tomarBloqueo`, espacio VENTA)
//   · lock de stock (FOR UPDATE) en orden estable
//   · reversión + reaplicación de stock (delta neto)
//   · reemplazo de VentaDetalle / VentaDetalleComponente / VentaPago
//   · ajuste de cuenta corriente y puntos con movimientos COMPENSATORIOS
//   · VentaCorreccion (COMPLETA, antes/después) + bitácora compacta
// Regla central: SOLO con turno ORIGINAL abierto. Rollback total ante cualquier error.

import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { ESPACIO_DE_BLOQUEO, tomarBloqueo } from "@/lib/bloqueos/claveDeBloqueo";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { getGrupoIdDeLocal } from "@/lib/grupos";
import { getConfigLocalEfectiva } from "@/lib/config/local";
import { validarMotivo, estadoVentanaCorreccion, esVentaFiada } from "@/lib/pos-ventas/correccion";
import { evaluarCorreccion, cuentaDeLaVentaCorregida } from "@/lib/pos-ventas/motorCorreccion";
import { planConsumoVenta } from "@/lib/combos/planConsumoVenta";
import { preservarSubtotalOriginal } from "@/lib/pos-ventas/lineaPorImporte";
import { round2 } from "@/lib/pos-ventas/pagos";
import { mediosDelLocal } from "@/lib/pos-ventas/mediosCobroServidor";
import { comisionesDeMedios } from "@/lib/pos-ventas/mediosCobro";
import { resolverTenders } from "@/lib/pos-ventas/modalidadesDeMedio";
import { recargosDelLocal } from "@/lib/ofertas/servidor";
import { enBetaCorreccionCompleta, COD_FLAG_OFF, MSG_FLAG_OFF } from "@/lib/pos-ventas/correccionBeta";
import { bloqueoCorreccion } from "@/lib/ventas-internas/integracionVenta";
import { clienteDeLaCorreccion } from "@/lib/pos-ventas/clienteDeLaCorreccion";
import {
  cargarVentaOriginal, estadoTurnoCorreccion, detallesParaMotor, resolverLineasCorregidas,
  lockStockActual, aplicarDeltaStock, ajustarCuentaCorriente, ajustarPuntosCorreccion, puntosVigentesDeLaVenta,
  subtotalElegiblePuntos, cargarMapsProductos, enriquecerReconstruccion,
  mensajeBloqueoTurno,
} from "@/lib/pos-ventas/correccionCompletaServer";
import { reconstruirConsumoOriginal } from "@/lib/pos-ventas/motorCorreccion";
import { acreditarPuntosDeLaVenta } from "@/lib/pos-ventas/puntosPendientes";
import { bloquearStockDeLosProductos } from "@/lib/combos/ventaConsumo";
import { declararOrigenDeStock, ORIGEN_STOCK } from "@/lib/stock/libro/libroStock";
import { registrarEnBitacora } from "@/lib/auditoria/interceptor";
import { camposDeLaCorreccion } from "@/lib/auditoria/camposDeBitacora";
import { CANAL, origenDelMovimiento } from "@/lib/caja/origenDelMovimiento";

const j = (b, s = 200) => NextResponse.json(b, { status: s });

function snapshotVenta(venta, { detalles, pagos, cliente, total }) {
  return {
    ventaId: venta.id, numero: venta.numero, clienteId: cliente ?? null, total: String(total),
    detalles: detalles.map((d) => ({ productoBaseId: d.productoBaseId, nombre: d.nombre, cantidad: Number(d.cantidad), precio: Number(d.precio), subtotal: Number(d.subtotal ?? Number(d.precio) * Number(d.cantidad)) })),
    pagos: pagos.map((p) => ({ medio: p.medio, monto: Number(p.monto) })),
  };
}

export async function POST(req, { params }) {
  let ventaIdForCatch = null;
  let idemForCatch = null;
  try {
    const session = getUsuarioSession(req);
    if (!session) return j({ ok: false, error: "No autenticado" }, 401);
    const perm = checkPerm(session, "ventas.corregir_completa");
    if (!perm.ok) return j({ ok: false, error: perm.error }, perm.status);
    if (!enBetaCorreccionCompleta(session)) return j({ ok: false, error: MSG_FLAG_OFF, code: COD_FLAG_OFF }, 403);

    const { id } = await params;
    const ventaId = Number(id);
    if (!ventaId || Number.isNaN(ventaId)) return j({ ok: false, error: "ID de venta inválido" }, 400);
    ventaIdForCatch = ventaId;

    let body = {};
    try { body = await req.json(); } catch { return j({ ok: false, error: "Cuerpo inválido" }, 400); }

    const vm = validarMotivo(body.motivo);
    if (!vm.ok) return j({ ok: false, error: vm.error, code: vm.code }, 400);
    const idempotencyKey = typeof body.idempotencyKey === "string" ? body.idempotencyKey.trim() : "";
    idemForCatch = idempotencyKey;
    if (!idempotencyKey) return j({ ok: false, error: "Falta idempotencyKey.", code: "idempotency_requerida" }, 400);
    const expectedVersion = Number(body.version);
    if (!Number.isInteger(expectedVersion) || expectedVersion < 0) return j({ ok: false, error: "Falta la versión de la venta.", code: "version_requerida" }, 400);

    // Scope + idempotencia (fast-path fuera de tx).
    const ventaPre = await cargarVentaOriginal(prisma, ventaId);
    if (!ventaPre) return j({ ok: false, error: "Venta no encontrada" }, 404);
    if (!session.esAdmin && ventaPre.localId !== Number(session.localId)) return j({ ok: false, error: "Venta no encontrada" }, 404);

    // Venta interna con remito: la corrección revierte y reaplica el consumo sin
    // saber nada de la transferencia, que quedaría enviada por cantidades que ya no
    // existen. Se bloquea hasta que exista la sincronización.
    const bloqTransf = bloqueoCorreccion(ventaPre);
    if (bloqTransf) return j({ ok: false, error: bloqTransf.error, code: bloqTransf.code }, bloqTransf.status);

    const previa = await prisma.ventaCorreccion.findUnique({ where: { ventaId_idempotencyKey: { ventaId, idempotencyKey } } }).catch(() => null);
    if (previa) return j({ ok: true, yaAplicada: true, correccionId: previa.id, version: previa.versionDespues, diferencia: Number(previa.diferencia) });

    const localId = ventaPre.localId;
    const esDeposito = ventaPre.local?.es_deposito === true;
    const grupoId = await getGrupoIdDeLocal(localId);
    const { allowNegativeStock } = await getConfigLocalEfectiva(localId, grupoId, { esDeposito });

    const lineasEditor = Array.isArray(body.lineas) ? body.lineas : [];
    if (!lineasEditor.length) return j({ ok: false, error: "La venta corregida no tiene líneas.", code: "sin_lineas" }, 400);
    const clienteDespues = body.cliente && body.cliente.id != null ? Number(body.cliente.id) : (body.clienteId != null ? Number(body.clienteId) : null);

    const resultado = await prisma.$transaction(async (tx) => {
      // Bloqueo por venta (se libera al terminar la tx), el mismo que la
      // anulación y en su propio espacio de claves (AUD-59).
      await tomarBloqueo(tx, ESPACIO_DE_BLOQUEO.VENTA, ventaId);

      // Primero el stock, después la escala (AUD-22): la venta original trae la
      // escala de HOY de cada producto y las líneas corregidas se resuelven con
      // ella. Leídas antes de tomar el stock, una corrección que esperaba a un
      // cambio de escala devolvía y descontaba con el N viejo sobre el stock ya
      // convertido. Los productos: los de la venta —con los componentes que
      // consumió— y los del editor. `lockStockActual`, más abajo, vuelve a
      // pedir filas que ya son de esta transacción.
      const detallesDeLaVenta = await tx.ventaDetalle.findMany({
        where: { ventaId },
        select: { productoBaseId: true, productoLocalId: true, componentes: { select: { productoLocalId: true } } },
      });
      await bloquearStockDeLosProductos(tx, {
        localId,
        productoBaseIds: [...detallesDeLaVenta.map((d) => d.productoBaseId), ...lineasEditor.map((l) => l?.productoBaseId)],
        productoLocalIds: detallesDeLaVenta.flatMap((d) => [d.productoLocalId, ...d.componentes.map((c) => c.productoLocalId)]),
      });

      const venta = await cargarVentaOriginal(tx, ventaId);
      // Con la venta tomada: si una anulación entró antes, acá ya se ve.
      const turno = estadoTurnoCorreccion(venta);
      if (turno.motivoBloqueo) { const e = new Error(mensajeBloqueoTurno(turno.motivoBloqueo) ?? "El turno original no puede verificarse."); e.status = 409; e.code = turno.motivoBloqueo; throw e; }
      if ((venta.version ?? 0) !== expectedVersion) { const e = new Error("La venta cambió desde que la abriste."); e.status = 409; e.code = "conflicto_version"; throw e; }
      const ventana = estadoVentanaCorreccion(venta);
      if (ventana.fueraDeVentana) { const e = new Error(`Fuera de la ventana de corrección (${ventana.diasTranscurridos} días).`); e.status = 409; e.code = "fuera_de_ventana"; throw e; }
      const clienteOk = await clienteDeLaCorreccion(tx, { clienteId: clienteDespues, clienteDeLaVenta: venta.clienteId, localId, grupoId });
      if (!clienteOk.ok) { const e = new Error(clienteOk.error); e.status = clienteOk.status; e.code = clienteOk.code; throw e; }

      // Resolver líneas + plan de consumo (server-authoritative).
      //
      // preservarSubtotalOriginal: las líneas que el admin NO tocó conservan el
      // dinero con el que se guardaron. Sin esto, una línea de peso cargada por
      // importe ($2.000 sobre $8.500/kg) se re-derivaría de su peso cuantizado y
      // corregir el CLIENTE de la venta movería el total a $1.997,50. Si el admin
      // sí edita el peso o el precio, la línea vuelve a derivarse (el peso manda).
      const lineasCorregidas = preservarSubtotalOriginal(
        await resolverLineasCorregidas(tx, { localId, esDeposito, lineasEditor, originales: venta.detalles }),
        venta.detalles
      );
      const { lineasComerciales } = planConsumoVenta({ lineas: lineasCorregidas, esDeposito });
      const { infoMap } = await cargarMapsProductos(tx, lineasCorregidas.map((l) => l.productoBaseId));

      const detMotor = detallesParaMotor(venta);
      // Enriquecer legacy con reconstrucción + modalidades confirmadas por el admin.
      await enriquecerReconstruccion(tx, venta, detMotor, body.confirmaciones);

      // Lock de stock de todos los productoLocalId involucrados (originales + nuevos).
      const pls = new Set();
      for (const d of detMotor) { const plO = d.productoLocalId ?? d.productoLocalIdResuelto; if (plO != null) pls.add(plO); for (const c of d.componentes) if (c.productoLocalId != null) pls.add(c.productoLocalId); }
      for (const l of lineasCorregidas) { if (l.tipo === "NORMAL") pls.add(l.productoLocalId); if (l.tipo === "COMBO") for (const c of l.componentes) pls.add(c.productoLocalId); }
      const stockActual = await lockStockActual(tx, localId, [...pls]);

      // ── LA VENTA CORREGIDA SE GUARDA CON LA MISMA CUENTA QUE LA CAJA ───────
      //
      // (2026-12-03) Antes esta ruta hacía su propia cuenta y tenía dos
      // defectos que dejaban plata mal anotada:
      //   · el descuento salía del cuerpo, y la pantalla no lo manda nunca: la
      //     corrección BORRABA el descuento de la venta y el total subía al
      //     subtotal entero;
      //   · el total se armaba sin recargo, pero `recargoPagoPct`,
      //     `recargoPagoImporte` y `totalAntesRecargo` conservaban los de la
      //     venta original: dos datos que se contradecían.
      // Ahora el descuento es el de la venta (la pantalla no lo edita), la
      // condición de cobro de cada pago se resuelve con `resolverTenders` —la
      // de la caja— y el resto de la cuenta es `cuentaDeLaVentaCorregida`, que
      // arma el recargo, el total, la comisión y las ganancias con las piezas
      // de `app/api/pos-ventas/crear/route.js`.
      const descuento = round2(Number(venta.descuento || 0));

      // `mediosDelLocal` compone las tres fuentes —override del local, herencia
      // del grupo, sin configurar— y `comisionesDeMedios` deja fuera del mapa lo
      // que no está configurado, para que la comisión quede pendiente en vez de
      // cobrarse como 0. Igual que en crear.
      const mediosDelPos = await mediosDelLocal(tx, { localId, grupoId });
      const comisionPctPorMedio = comisionesDeMedios(mediosDelPos);
      const recargosPorMedio = await recargosDelLocal(tx, localId);
      const resolucion = resolverTenders({
        medios: mediosDelPos,
        pagos: Array.isArray(body.pagos) ? body.pagos : [],
        recargosPorMedio,
        comisionPctPorMedio,
      });
      if (!resolucion.ok) { const e = new Error(resolucion.error); e.status = 409; e.code = resolucion.motivo; throw e; }

      const cuenta = cuentaDeLaVentaCorregida({ lineasComerciales, descuento, tenders: resolucion.tenders });
      if (cuenta.error) { const e = new Error(cuenta.error); e.status = 400; e.code = cuenta.code; throw e; }
      const subtotalNuevo = cuenta.subtotal;
      const totalNuevo = cuenta.total;
      const pagosConComision = cuenta.pagos;
      const derivado = cuenta.derivado;
      const esFiadoDespues = derivado.esFiado;
      if (esFiadoDespues && !clienteDespues) { const e = new Error("Una venta fiada requiere cliente."); e.status = 400; e.code = "fiado_sin_cliente"; throw e; }

      // Motor: valida stock (bajo lock), legacy y calcula el delta neto.
      const evalr = evaluarCorreccion({
        original: { detalles: detMotor, pagos: venta.pagos.map((p) => ({ medio: p.medio, monto: Number(p.monto) })), clienteId: venta.clienteId ?? null, total: Number(venta.total), esFiado: esVentaFiada(venta) },
        corregido: { lineas: lineasCorregidas, pagos: pagosConComision, clienteId: clienteDespues, descuento, condiciones: resolucion.tenders, bruto: subtotalNuevo },
        esDeposito, stockActual, allowNegative: allowNegativeStock === true,
      });
      if (evalr.bloqueos.length) { const e = new Error("Hay líneas cuyo consumo original no se puede reconstruir."); e.status = 409; e.code = "bloqueo_legacy"; e.bloqueos = evalr.bloqueos; throw e; }
      if (evalr.stockInsuficiente.length) { const e = new Error("Stock insuficiente para aplicar la corrección."); e.status = 409; e.code = "stock_insuficiente"; e.stock = evalr.stockInsuficiente; throw e; }
      if (evalr.sinCambios) { const e = new Error("No hay cambios para aplicar."); e.status = 400; e.code = "sin_cambios"; throw e; }

      // Costos / ganancias: los de `cuentaDeLaVentaCorregida`, como en crear.
      const { costoTotal, gananciaBruta, gananciaNeta } = cuenta;
      const comisionBancaria = derivado.comisionBancaria;

      // VentaCorreccion (fuente) — se crea primero para tener correccionId en los movimientos.
      // Registro de la reconstrucción del consumo histórico (auditoría explícita):
      // por cada línea legacy, cómo se reconstruyó (auto o manual), modalidad,
      // cantidad física y quién la confirmó.
      const reconstruccionLegacy = detMotor
        .filter((d) => !d.esServicio && (d.componentes || []).length === 0 && d.cantidadStock == null)
        .map((d) => {
          const r = reconstruirConsumoOriginal(d);
          return {
            detalleId: d.id, productoBaseId: d.productoBaseId, nombre: d.nombre,
            reconstruccion: r.reconstruccion || (r.ambigua ? "AMBIGUA" : null),
            modalidad: r.modalidad || null,
            cantidadStock: !r.ambigua && r.consumo?.length ? r.consumo.reduce((a, c) => a + Number(c.cantidad), 0) : null,
            confirmadaManualmente: r.reconstruccion === "MANUAL",
            confirmadaPor: r.reconstruccion === "MANUAL" ? (session.id ?? null) : null,
            evidencia: { esDeposito: d.esDeposito, factorPack: d.reconFactorPack, modoEnvio: d.reconModoEnvio, costoBulto: d.reconCostoBulto, precioCostoCongelado: d.precioCosto },
          };
        });

      const snapAntes = {
        ...snapshotVenta(venta, { detalles: venta.detalles, pagos: venta.pagos, cliente: venta.clienteId, total: Number(venta.total) }),
        reconstruccionLegacy: reconstruccionLegacy.length ? reconstruccionLegacy : undefined,
      };
      const snapDespues = snapshotVenta(venta, { detalles: lineasComerciales.map((l) => ({ productoBaseId: l.productoBaseId, nombre: l.nombre, cantidad: l.cantidad, precio: l.precio, subtotal: l.subtotal })), pagos: pagosConComision.map((p) => ({ medio: p.medio, monto: p.monto })), cliente: clienteDespues, total: totalNuevo });
      const totalAnterior = round2(Number(venta.total));
      const diferencia = round2(totalNuevo - totalAnterior);

      // La acreditación del alta que haya quedado pendiente (AUD-42) se
      // escribe ANTES de tocar la venta, con el cliente original: así el ajuste
      // de puntos de abajo corrige contra lo que la venta ganó y no contra cero.
      if (venta.clienteId) await acreditarPuntosDeLaVenta(tx, { ventaId, grupoId });

      const correccion = await tx.ventaCorreccion.create({
        data: {
          ventaId, tipo: "COMPLETA", motivo: vm.motivo, idempotencyKey, origen: origenDelMovimiento(CANAL.POS),
          usuarioId: session.id ?? null, operadorId: venta.operadorId ?? null, localId, grupoId: grupoId ?? null,
          turnoIdOriginal: turno.turnoId, turnoIdCorreccion: turno.turnoId, turnoCerrado: false,
          versionAntes: expectedVersion, versionDespues: expectedVersion + 1,
          totalAnterior, totalNuevo, diferencia,
          snapshotAntes: snapAntes, snapshotDespues: snapDespues,
          diffProductos: evalr.diffProductos, diffPagos: evalr.diffPagos, impactoStock: evalr.deltaStock, impactoCaja: null,
        },
      });
      const correccionId = correccion.id;

      // Aplicar delta de stock (una escritura por productoLocalId), a nombre de
      // la corrección: es su documento, y ya existe.
      await declararOrigenDeStock(tx, { origen: ORIGEN_STOCK.CORRECCION_VENTA, referencia: String(correccionId) });
      await aplicarDeltaStock(tx, localId, evalr.deltaStock);

      // Reemplazar líneas y pagos.
      await tx.ventaDetalle.deleteMany({ where: { ventaId } }); // cascade: VentaDetalleComponente
      await tx.ventaPago.deleteMany({ where: { ventaId } });

      for (const l of lineasComerciales) {
        const esCombo = l.tipo === "COMBO"; const esServicio = l.tipo === "SERVICIO";
        const share = totalNuevo > 0 ? Number(l.subtotal) / totalNuevo : 0;
        // Igual que en crear: con la comisión pendiente no se prorratea un cero
        // estructural por línea. Ver `lib/pos-ventas/comisionPendiente.js`.
        const comisionLinea =
          esServicio || derivado.comisionPendiente ? 0 : round2(comisionBancaria * share);
        const svc = esServicio ? l.servicio : null;
        const detalle = await tx.ventaDetalle.create({
          data: {
            ventaId, productoBaseId: l.productoBaseId, nombre: l.nombre, precio: l.precio, precioCosto: l.costoUnitario,
            // La ficha no tenía costo: SIN COSTO, no un 0 que parece real (AUD-56).
            sinCosto: l.sinCosto === true,
            cantidad: l.cantidad, subtotal: l.subtotal, ganancia: round2(Number(l.subtotal) - Number(l.costoLinea)),
            comisionLinea: comisionLinea > 0 ? comisionLinea : null,
            esServicio, importeBaseServicio: svc ? svc.importeBaseServicio : null, recargoServicioPct: svc ? svc.recargoServicioPct : null, recargoServicioImporte: svc ? svc.recargoServicioImporte : null,
            productoLocalId: l.consumoFisico?.productoLocalId ?? null, cantidadStock: l.consumoFisico?.cantidadStock ?? null,
            // El N con que se recalculó el consumo (tercer nivel de empaque), igual que en crear.
            sueltosPorUnidadCongelado: l.consumoFisico?.sueltosPorUnidadCongelado ?? null,
          },
        });
        if (esCombo && l.componentesCongelables?.length) {
          await tx.ventaDetalleComponente.createMany({ data: l.componentesCongelables.map((c) => ({ ventaDetalleId: detalle.id, productoBaseId: c.productoBaseId, productoLocalId: c.productoLocalId, cantidad: c.cantidad, precioCosto: c.costoUnitario, sueltosPorUnidadCongelado: c.sueltosPorUnidadCongelado ?? null })) });
        }
      }
      // Con la identidad congelada del cobro, como en crear.
      await tx.ventaPago.createMany({
        data: pagosConComision.map((t) => ({
          ventaId, medio: t.medio, monto: t.monto, comisionPct: t.comisionPct, comision: t.comision, neto: t.neto,
          medioCobroLocalId: t.medioCobroLocalId ?? null, medioNombre: t.medioNombre ?? null, procesador: t.procesador ?? null,
          modalidadId: t.modalidadId ?? null, modalidadNombre: t.modalidadNombre ?? null,
        })),
      });

      // Header.
      await tx.venta.update({
        where: { id: ventaId },
        data: {
          clienteId: clienteDespues, subtotal: subtotalNuevo, descuento, total: totalNuevo,
          // El recargo de la venta corregida, entero: si la forma de pago nueva
          // no tiene recargo, todo queda en cero y en null (antes quedaba el
          // de la venta original).
          totalAntesRecargo: cuenta.totalAntesRecargo,
          recargoPagoPct: cuenta.recargoPagoPct,
          recargoPagoImporte: cuenta.recargoPagoImporte,
          recargoPagoMedio: cuenta.recargoPagoMedio,
          recargoPagoMedioCobroLocalId: cuenta.recargoPagoMedioCobroLocalId,
          recargoPagoMedioNombre: cuenta.recargoPagoMedioNombre,
          recargoPagoModalidadId: cuenta.recargoPagoModalidadId,
          recargoPagoModalidadNombre: cuenta.recargoPagoModalidadNombre,
          comisionBancaria, comisionPct: derivado.comisionPct, netoRecibido: derivado.netoRecibido,
          // Se recalcula con la corrección: si la comisión sigue sin
          // configurarse, la venta corregida también queda pendiente.
          comisionPendiente: derivado.comisionPendiente,
          costoTotal, gananciaBruta, gananciaNeta, formaPago: derivado.formaPago, esFiado: esFiadoDespues,
          version: { increment: 1 }, corregida: true, ultimaCorreccionId: correccionId,
        },
      });

      // Cuenta corriente (compensatorios).
      const ccMovs = await ajustarCuentaCorriente(tx, {
        correccionId, grupoId, localId, ventaId, numero: venta.numero, userId: session.id,
        esFiadoAntes: esVentaFiada(venta), esFiadoDespues, clienteAntes: venta.clienteId ?? null, clienteDespues,
        totalAnterior, totalNuevo,
      });

      // Puntos (fail-closed en saldo negativo).
      let puntosMovs = [];
      const puntosConfig = await tx.puntosConfigLocal.findFirst({ where: { localId, activo: true } });
      if (puntosConfig) {
        const puntosPorPeso = puntosConfig.reglasJson?.puntosPorPeso || 0;
        const exclus = puntosConfig.exclusionesJson || {};
        // Contra lo VIGENTE (alta + correcciones anteriores), no contra el alta.
        const puntosOriginal = await puntosVigentesDeLaVenta(tx, { ventaId, clienteId: venta.clienteId ?? null });
        const puntosNuevo = Math.floor(subtotalElegiblePuntos(lineasComerciales, infoMap, exclus) * puntosPorPeso);
        puntosMovs = await ajustarPuntosCorreccion(tx, { correccionId, grupoId, localId, ventaId, numero: venta.numero, userId: session.id, clienteAntes: venta.clienteId ?? null, clienteDespues, puntosOriginal, puntosNuevo });
      }

      await tx.ventaCorreccion.update({ where: { id: correccionId }, data: { impactoCaja: { cuentaCorriente: ccMovs, puntos: puntosMovs, diferencia } } });

      // Bitácora, en la misma transacción: los totales y, renglón por renglón y
      // pago por pago, el antes y el después (2026-12-05: antes solo contaba
      // las líneas). Lo que hace falta para deshacerla entera está en la
      // corrección (`correccionId`).
      await registrarEnBitacora(tx, {
        accion: "venta.corregir_completa", entidad: "Venta", entidadId: ventaId, entidadNombre: `Ticket #${venta.numero}`,
        localId, grupoId: grupoId ?? null,
        cambios: [{ entidad: "Venta", nombre: `Ticket #${venta.numero}`, id: String(ventaId), motivo: vm.motivo, correccionId, campos: [
          { campo: "total", label: "Total", antes: totalAnterior, despues: totalNuevo },
          { campo: "recargoPagoImporte", label: "Recargo", antes: Number(venta.recargoPagoImporte || 0), despues: cuenta.recargoPagoImporte },
          { campo: "lineas", label: "Líneas", antes: `${evalr.clasificacion.preservadas + evalr.clasificacion.modificadas + evalr.clasificacion.eliminadas}`, despues: `${evalr.clasificacion.preservadas + evalr.clasificacion.modificadas + evalr.clasificacion.agregadas}` },
          ...camposDeLaCorreccion(evalr.diffProductos, evalr.diffPagos),
        ] }],
      });

      return { correccionId, version: expectedVersion + 1, totalNuevo, diferencia, impactoStock: evalr.deltaStock, cuentaCorriente: ccMovs, puntos: puntosMovs };
    }, { timeout: 20000 });

    return j({ ok: true, ...resultado });
  } catch (error) {
    // Idempotencia concurrente: unique de (ventaId, idempotencyKey).
    if (error?.code === "P2002" && ventaIdForCatch && idemForCatch) {
      const previa = await prisma.ventaCorreccion.findUnique({ where: { ventaId_idempotencyKey: { ventaId: ventaIdForCatch, idempotencyKey: idemForCatch } } }).catch(() => null);
      if (previa) return j({ ok: true, yaAplicada: true, correccionId: previa.id, version: previa.versionDespues });
      return j({ ok: false, error: "Conflicto de idempotencia." }, 409);
    }
    if (error?.status) return j({ ok: false, error: error.message, code: error.code, bloqueos: error.bloqueos, stock: error.stock }, error.status);
    console.error("Error en venta/corregir:", error);
    return j({ ok: false, error: "Error interno" }, 500);
  }
}
