// lib/caja/pagarDesdeElPosServer.js
//
// "PAGAR" DESDE EL POS: el cajero paga con el efectivo de SU caja abierta, y
// cada pago queda registrado en el módulo que le corresponde. No hay un camino
// de egreso propio: cada tipo entra por la puerta que ya existe, y todas
// terminan en `resolverSalidaDelPago` —el lock del turno, la condición de turno
// operativo y UN `CajaMovimiento` RETIRO, ahora con su tipo—.
//
//   · Proveedor ......... la compra "nacida de factura" + su cuenta con el pago
//                         inicial en efectivo: `crearCuentaPorPagarDesdeCompra`
//                         → `registrarPagoProveedor`. Queda por cargar en Compras.
//   · Sueldo ............ un Gasto de la categoría Sueldos —sueldo, adelanto,
//                         aguinaldo o vacaciones—, de un empleado del local,
//                         pagado entero: `crearGasto` → `registrarPagoGasto`.
//   · Gasto ............. un Gasto de la categoría elegida, pagado entero.
//   · Al depósito ....... `resolverSalidaDelPago` con tipo Al depósito.
//   · Retiro del dueño .. `resolverSalidaDelPago` con tipo Retiro del dueño.
//
// Ninguno supera el efectivo de la caja (2026-10-16): los cinco piden
// `hastaElEfectivoDelTurno`, y `resolverSalidaDelPago` lo lee con el turno
// tomado, justo antes de crear el RETIRO, y rechaza con 409.
//
// Recibe `tx`: quien llama abrió la transacción y YA tomó y validó el turno
// (`bloquearTurno` + `rechazoDelTurno`), igual que "Caja +/−". Un rechazo de
// acá se lanza antes de escribir y vuelve atrás todo.

import { leerImporte } from "@/lib/finanzas/pagosProveedores";
import { desdeCentavos } from "@/lib/caja/efectivoEsperado";
import { REINTENTO, validarIdempotencyKey, veredictoDeReintento } from "@/lib/caja/retiroDinero";
import { crearPedidoEnTransaccion } from "@/lib/compras-proveedor/crearPedidoConClave";
import { hoyArgentinaISO } from "@/lib/fechas/rangoArgentina";
import { TIPO_EGRESO, CATEGORIA_SUELDOS, esTipoEgreso } from "@/lib/caja/tipoEgreso";
import { MEDIO_EFECTIVO, resolverSalidaDelPago } from "@/lib/finanzas/salidaDelPago";
import { crearCuentaPorPagarDesdeCompra, ErrorPagoProveedor } from "@/lib/finanzas/pagosProveedoresServer";
import { crearGasto, ErrorGasto } from "@/lib/finanzas/gastosServer";
import { datosDePedidoNacidoDeFactura } from "@/lib/compras-proveedor/compraPorCargar";
import { ERROR_EMPLEADO_SUELDO } from "@/lib/finanzas/sueldos";

export class ErrorPagarDesdeElPos extends Error {
  constructor(mensaje, status = 400) {
    super(mensaje);
    this.name = "ErrorPagarDesdeElPos";
    this.status = status;
  }
}

/** Los rechazos de las puertas de Finanzas también son de la persona. */
export const esRechazoDePagar = (e) =>
  e instanceof ErrorPagarDesdeElPos || e instanceof ErrorPagoProveedor || e instanceof ErrorGasto;

export const ERROR_TIPO = "Elegí qué vas a pagar.";
export const ERROR_PROVEEDOR = "Elegí el proveedor.";
/** Lo lanza `crearGasto`, la regla única de sueldos. */
export const ERROR_EMPLEADO = ERROR_EMPLEADO_SUELDO;
export const ERROR_CATEGORIA = "Elegí la categoría.";
export const ERROR_SIN_CATEGORIA_SUELDOS = "No existe la categoría de gasto Sueldos.";
export const ERROR_SIN_DEPOSITO = "No se encontró el depósito del grupo.";

export const ERROR_CLAVE_CON_OTROS_DATOS =
  "Ese pago ya se registró con otros datos. Cerrá y volvé a abrir Pagar.";

export const MOTIVO_AL_DEPOSITO = "Pago al depósito";
export const MOTIVO_RETIRO_DUENO = "Retiro del dueño";

/** Lo que no depende de la base: tipo, monto y clave. */
export function leerPedidoDePago(body = {}) {
  if (!esTipoEgreso(body.tipo)) return { error: ERROR_TIPO };
  const importe = leerImporte(body.monto);
  if (importe.error) return { error: importe.error };
  const clave = validarIdempotencyKey(body.idempotencyKey, { de: "del pago" });
  if (!clave.valido) return { error: clave.error };
  return { tipo: body.tipo, monto: desdeCentavos(importe.centavos), clave: clave.clave };
}

/** Los pagos cuya única fila es el movimiento de caja: su clave vive ahí. */
const SOLO_MOVIMIENTO = [TIPO_EGRESO.AL_DEPOSITO, TIPO_EGRESO.RETIRO_DUENO];

/**
 * EL MISMO INTENTO, OTRA VEZ, de "Al depósito" y "Retiro del dueño": el pago ya
 * registrado con esta clave en este turno, o null si no hay. Los otros tipos
 * encuentran su reintento en su propia tabla y acá dan null.
 *
 * Va antes de `rechazoDelTurno`: si la caja se cerró entre el pago y el
 * reintento, el pago ya entró y eso es lo que hay que contestar. `usuarioId`
 * entra en la comparación, como en Caja +/−: la clave solo devuelve lo
 * registrado a quien lo registró.
 *
 * @throws {ErrorPagarDesdeElPos} 409 si la clave ya se usó con otros datos
 */
export async function pagoYaRegistrado(db, { tipo, monto, clave, turnoId, session }) {
  if (!SOLO_MOVIMIENTO.includes(tipo)) return null;
  const previo = await db.cajaMovimiento.findUnique({
    where: { turnoId_idempotencyKey: { turnoId, idempotencyKey: clave } },
    select: { id: true, tipo: true, tipoEgreso: true, monto: true, usuarioId: true },
  });
  const veredicto = veredictoDeReintento(previo, { tipo: "RETIRO", tipoEgreso: tipo, monto, usuarioId: session.id });
  if (veredicto === REINTENTO.NUEVO) return null;
  if (veredicto === REINTENTO.CONFLICTO) throw new ErrorPagarDesdeElPos(ERROR_CLAVE_CON_OTROS_DATOS, 409);
  return { tipo, cajaMovimientoId: previo.id, repetido: true };
}

/**
 * REGISTRA UN PAGO DESDE LA CAJA. El turno ya está tomado y validado, y
 * `pagoYaRegistrado` ya dijo que no es un reintento.
 *
 * @param {object} tx
 * @param {object} args
 * @param {string} args.tipo  uno de `TIPO_EGRESO`
 * @param {string} args.monto  ya leído (`leerPedidoDePago`)
 * @param {string} args.clave  la clave de idempotencia del intento
 * @param {number} args.turnoId
 * @param {number} args.localId  la ubicación que opera y de la que sale la plata
 * @param {number} args.grupoId
 * @param {object} args.session
 * @param {object} args.body  el resto: proveedorId, empleadoId, modalidad, categoriaId
 * @returns {Promise<{ tipo:string, cajaMovimientoId:number|null, pedidoProveedorId?:number, gastoId?:number, repetido:boolean }>}
 */
export async function pagarDesdeElPos(tx, args) {
  const { tipo, monto, clave, turnoId, localId, grupoId, session, body = {} } = args;
  // `hastaElEfectivoDelTurno`: no más de lo que hay en la caja
  // (`registrarPagoProveedor` → `resolverSalidaDelPago`).
  const pagoEnEfectivo = { monto, medio: MEDIO_EFECTIVO, turnoId, localOrigenId: localId, idempotencyKey: clave, hastaElEfectivoDelTurno: true };

  if (tipo === TIPO_EGRESO.PROVEEDOR) {
    const proveedorId = Number(body.proveedorId);
    const proveedor = Number.isInteger(proveedorId) && proveedorId > 0
      ? await tx.proveedor.findUnique({ where: { id: proveedorId }, select: { id: true, activo: true } })
      : null;
    if (!proveedor || proveedor.activo === false) throw new ErrorPagarDesdeElPos(ERROR_PROVEEDOR);

    // EL MISMO INTENTO, OTRA VEZ. La clave viaja al pago inicial; el turno ya
    // está tomado, así que un segundo envío espera al primero y lo encuentra
    // acá, antes de crear otra compra.
    const previo = await tx.pagoProveedor.findFirst({
      where: { idempotencyKey: clave, turnoId, cuenta: { localGastoId: localId } },
      select: { cajaMovimientoId: true, cuenta: { select: { pedidoProveedorId: true } } },
    });
    if (previo) {
      return {
        tipo,
        cajaMovimientoId: previo.cajaMovimientoId,
        pedidoProveedorId: previo.cuenta.pedidoProveedorId,
        repetido: true,
      };
    }

    const deposito = await tx.grupoDeposito.findFirst({ where: { grupoId }, select: { localId: true } });
    if (!deposito) throw new ErrorPagarDesdeElPos(ERROR_SIN_DEPOSITO);
    // El pedido nace con su clave por la misma pieza que todos los demás
    // (AUD-57). El reintento ya lo atajó `previo`, arriba; la clave agrega el
    // índice único: dos envíos que se cruzaran sin el turno tomado chocan en él
    // en vez de dejar dos pedidos ENVIADO de la misma compra.
    const { pedido, yaCreado } = await crearPedidoEnTransaccion(tx, {
      idempotencyKey: `pos-pago-${clave}`,
      data: {
        grupoId,
        depositoId: deposito.localId,
        creadoEnLocalId: localId,
        proveedorId,
        creadoPorId: session.id,
        ...datosDePedidoNacidoDeFactura(),
      },
    });
    // Con el pago y el pedido en la misma transacción, un pedido con esta
    // clave y sin su pago no puede existir: si apareciera, no se le cuelga
    // una segunda cuenta.
    if (yaCreado) throw new Error(`El pedido #${pedido.id} ya existe con la clave de este pago y sin su pago.`);
    const { pago } = await crearCuentaPorPagarDesdeCompra(tx, {
      pedidoProveedorId: pedido.id,
      localGastoId: localId,
      // Lo que se pagó. Al recibir la compra, la cuenta toma el total real.
      total: monto,
      usuarioId: session.id,
      localOperativoId: localId,
      pagoInicial: pagoEnEfectivo,
    });
    return { tipo, cajaMovimientoId: pago.cajaMovimientoId, pedidoProveedorId: pedido.id, repetido: false };
  }

  if (tipo === TIPO_EGRESO.SUELDO || tipo === TIPO_EGRESO.GASTO) {
    let categoriaId;
    let concepto;
    let empleadoId = null;
    let modalidadSueldo = null;
    if (tipo === TIPO_EGRESO.SUELDO) {
      // El empleado —de Empleados y no de Operadores: quien cobra un sueldo
      // puede no manejar la caja— y la modalidad los valida `crearGasto`, la
      // misma regla que un sueldo pagado desde Finanzas: activo, del local de
      // la caja, y con su modalidad. Concepto y beneficiario los pone él.
      const sueldos = await tx.categoriaGasto.findUnique({ where: { nombre: CATEGORIA_SUELDOS }, select: { id: true } });
      if (!sueldos) throw new ErrorPagarDesdeElPos(ERROR_SIN_CATEGORIA_SUELDOS);
      categoriaId = sueldos.id;
      empleadoId = body.empleadoId;
      modalidadSueldo = body.modalidad;
    } else {
      const id = Number(body.categoriaId);
      const categoria = Number.isInteger(id) && id > 0
        ? await tx.categoriaGasto.findUnique({ where: { id }, select: { id: true, nombre: true, activo: true } })
        : null;
      if (!categoria || !categoria.activo || categoria.nombre === CATEGORIA_SUELDOS) {
        throw new ErrorPagarDesdeElPos(ERROR_CATEGORIA);
      }
      categoriaId = categoria.id;
      concepto = categoria.nombre;
    }
    const { gasto, pago, repetido } = await crearGasto(tx, {
      grupoId,
      localId,
      localOperativoId: localId,
      categoriaId,
      concepto,
      total: monto,
      fecha: hoyArgentinaISO(),
      empleadoId,
      modalidadSueldo,
      idempotencyKey: clave,
      session,
      // `desdeElPos` también pone el tope: no más de lo que hay en la caja
      // (`registrarPagoGasto` → `resolverSalidaDelPago`).
      desdeElPos: true,
      pagoInicial: { monto, medio: MEDIO_EFECTIVO, turnoId },
    });
    return { tipo, cajaMovimientoId: pago?.cajaMovimientoId ?? null, gastoId: gasto.id, repetido: Boolean(repetido) };
  }

  // Al depósito y retiro del dueño: solo la salida del cajón, con su tipo. El
  // reintento ya lo atajó `pagoYaRegistrado`, que la ruta llama con el turno
  // tomado; la clave queda en el movimiento para que el próximo lo encuentre.
  const { cajaMovimientoId } = await resolverSalidaDelPago(tx, {
    medio: MEDIO_EFECTIVO,
    turnoId,
    localOrigenId: localId,
    usuarioId: session.id,
    monto,
    motivo: tipo === TIPO_EGRESO.AL_DEPOSITO ? MOTIVO_AL_DEPOSITO : MOTIVO_RETIRO_DUENO,
    tipoEgreso: tipo,
    // No más de lo que hay en la caja.
    hastaElEfectivoDelTurno: true,
    idempotencyKey: clave,
    crearError: (mensaje, status) => new ErrorPagarDesdeElPos(mensaje, status),
  });
  return { tipo, cajaMovimientoId, repetido: false };
}
