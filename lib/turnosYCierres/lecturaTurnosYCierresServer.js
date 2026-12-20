// lib/turnosYCierres/lecturaTurnosYCierresServer.js
//
// EL LECTOR DE "TURNOS Y CIERRES": hace las consultas y le pasa las filas al
// armado puro (lecturaTurnosYCierres.js). Solo lee.
//
// QUÉ CAJAS ENTRAN AL PERÍODO, con el criterio de Tesorería: una caja con turno
// operativo entra ENTERA por su fecha operativa —la que fijó su apertura—,
// aunque haya cruzado la medianoche. Una caja anterior al turno operativo (sin
// fecha) entra por el día de su apertura. Las anuladas no entran: no tuvieron
// plata ni conteo.
//
// Cada caja se lee COMPLETA —todas sus ventas y movimientos, no solo los del
// rango—, porque el esperado y la diferencia son de la caja entera. Eso es lo
// que la cuenta de Auditoría POS no hacía con una caja que empezaba antes del
// rango.
//
// Las consultas son un número fijo, no una por caja.

import { whereVentaComercial } from "../ventas/filtroVentaComercial.js";
import { fechaArgentinaISO, getRangoArgentina, hoyArgentinaISO } from "../fechas/rangoArgentina.js";
import { fechaOperativaParaGuardar } from "../caja/turnoOperativo.js";
import { turnosOperativosDelLocal } from "../caja/turnoOperativoServer.js";
import { clasificarMovimientos } from "../finanzas/movimientosDeCaja.js";
import { vinculosDeMovimientos } from "../finanzas/movimientosDeCajaServer.js";
import { SELECT_RESUMEN_VENTA } from "../reportes-ventas/resumenVentas.js";
import { whereCajasDelAlcance } from "./alcance.js";
import {
  ENTIDAD_EN_LA_BITACORA,
  RESULTADO_CAJA,
  armarMisCajas,
  armarTurnosYCierres,
  arqueosDeCaja,
  datosDelComprobanteZ,
  listaDeVentasDeLaCaja,
  movimientosDeLaCaja,
  resumenDeCaja,
  resumenVentasSinCaja,
} from "./lecturaTurnosYCierres.js";

export const SELECT_CAJA = Object.freeze({
  id: true,
  localId: true,
  vendedorId: true,
  operadorId: true,
  apertura: true,
  cierre: true,
  cierreEnPreparacionEn: true,
  anuladoEn: true,
  montoInicial: true,
  montoEsperadoEfectivo: true,
  montoRealEfectivo: true,
  diferenciaEfectivo: true,
  retiroCierreMovimientoId: true,
  turnoOperativoId: true,
  fechaOperativa: true,
  turnoOperativo: { select: { nombre: true, orden: true } },
  operador: { select: { nombre: true } },
  vendedor: { select: { nombre: true } },
  cerradoPor: { select: { nombre: true } },
});

// `fecha`, para la primera y la última venta de cada caja (`horarioDeVentas`).
const SELECT_VENTA = Object.freeze({ ...SELECT_RESUMEN_VENTA, turnoId: true, fecha: true });

// La lista de ventas de UNA caja: todas, también anuladas e internas, con lo que
// las marca. Lo que `lineasPagoTicket` necesita para nombrar el medio.
const SELECT_VENTA_DE_LA_LISTA = Object.freeze({
  id: true,
  numero: true,
  fecha: true,
  total: true,
  formaPago: true,
  esFiado: true,
  anuladaEn: true,
  pagos: { select: { medio: true, monto: true } },
  transferencia: { select: { id: true } },
});

const SELECT_MOVIMIENTO = Object.freeze({
  id: true,
  turnoId: true,
  tipo: true,
  monto: true,
  motivo: true,
  // Qué se pagó, para la ganancia. La plata no lo mira.
  tipoEgreso: true,
  // Por dónde entró, guardado al crearlo (2026-12-07). Null en los de antes.
  origen: true,
  createdAt: true,
  // Lo que se MUESTRA de un pago sale de sus relaciones, como en Tesorería: el
  // proveedor de la cuenta o el gasto. La clase la decide el vínculo.
  pagoProveedor: { select: { cuenta: { select: { proveedor: { select: { nombre: true } } } } } },
  pagoGasto: { select: { gasto: { select: { concepto: true, categoria: { select: { nombre: true } } } } } },
});

// Los arqueos y el cierre de la caja, para la lectura del cajón (`cajon`). Los
// mismos campos que leía el detalle; `turnoId` para repartirlos por caja.
const SELECT_ARQUEO = Object.freeze({
  id: true,
  turnoId: true,
  tipo: true,
  fechaHora: true,
  efectivoContado: true,
  efectivoRetirado: true,
  diferencia: true,
});

const SELECT_CONSUMO = Object.freeze({
  id: true,
  turnoId: true,
  totalCosto: true,
  createdAt: true,
  // Quién consumió: el empleado; en un consumo registrado por el código de
  // antes de Empleados que el relleno no alcanzó, su operador.
  empleado: { select: { nombre: true } },
  operador: { select: { nombre: true } },
  lineas: { select: { id: true } },
});

/** La fila de Turno con los nombres planos que usa el armado. */
export function planoDeCaja(t) {
  return {
    ...t,
    turnoOperativoNombre: t.turnoOperativo?.nombre ?? null,
    turnoOperativoOrden: t.turnoOperativo?.orden ?? null,
    operadorNombre: t.operador?.nombre ?? null,
    vendedorNombre: t.vendedor?.nombre ?? null,
    cerradoPorNombre: t.cerradoPor?.nombre ?? null,
  };
}

/**
 * QUÉ CAJAS ENTRAN AL PERÍODO, como condición de Prisma: por fecha operativa,
 * o —sin ella— por el instante de la apertura. Sin anuladas.
 */
export function whereCajasDelPeriodo({ fechaInicio, fechaFin }) {
  const dias = {
    gte: fechaOperativaParaGuardar(fechaArgentinaISO(fechaInicio)),
    lte: fechaOperativaParaGuardar(fechaArgentinaISO(fechaFin)),
  };
  return {
    anuladoEn: null,
    OR: [{ fechaOperativa: dias }, { fechaOperativa: null, apertura: { gte: fechaInicio, lte: fechaFin } }],
  };
}

/**
 * LAS VENTAS SIN CAJA del período: comerciales —sin anuladas ni internas—, del
 * local, sin turno, por su instante. Es la consulta que tenía el aviso de
 * Auditoría POS (`auditoria-pos-ventas/turnos/sin-turno`, borrada el
 * 2026-11-01) con el filtro de venta comercial.
 */
export function whereVentasSinCaja({ localId, fechaInicio, fechaFin }) {
  return whereVentaComercial({ localId, turnoId: null, fecha: { gte: fechaInicio, lte: fechaFin } });
}

/** Ventas, movimientos y arqueos de un conjunto de cajas, con los movimientos ya clasificados. */
async function hechosDeCajas(db, ids) {
  if (!ids.length) return { ventas: [], movimientos: [], consumos: [], arqueos: [] };
  const [ventas, movimientos, consumos, arqueos] = await Promise.all([
    db.venta.findMany({
      // El MISMO criterio que el esperado del cierre: sin anuladas ni internas.
      where: whereVentaComercial({ turnoId: { in: ids } }),
      select: SELECT_VENTA,
      orderBy: { id: "asc" },
    }),
    db.cajaMovimiento.findMany({ where: { turnoId: { in: ids } }, select: SELECT_MOVIMIENTO, orderBy: { id: "asc" } }),
    // El consumo del personal: no es venta ni movimiento, resta en el resultado.
    db.consumoPersonal.findMany({ where: { turnoId: { in: ids } }, select: SELECT_CONSUMO, orderBy: { id: "asc" } }),
    // Los arqueos y el cierre: la tarjeta del trabajador los muestra como los
    // retiros del cajón, cada uno con la diferencia de su tramo.
    db.arqueoCaja.findMany({ where: { turnoId: { in: ids } }, select: SELECT_ARQUEO, orderBy: { fechaHora: "asc" } }),
  ]);
  const vinculos = await vinculosDeMovimientos(db, movimientos.map((m) => m.id));
  const planos = movimientos.map(({ pagoProveedor, pagoGasto, ...m }) => ({
    ...m,
    proveedorNombre: pagoProveedor?.cuenta?.proveedor?.nombre ?? null,
    gastoConcepto: pagoGasto?.gasto?.concepto ?? null,
    gastoCategoria: pagoGasto?.gasto?.categoria?.nombre ?? null,
  }));
  return { ventas, movimientos: clasificarMovimientos(planos, vinculos), consumos, arqueos };
}

/**
 * La lectura de un local en un período, para quien ve el local entero.
 *
 * @param {object} db
 * @param {{localId:number, fechaInicio:Date, fechaFin:Date, alcance:string, identidad:object}} args
 */
export async function leerTurnosYCierres(db, args) {
  const filas = await filasDeTurnosYCierres(db, args);
  const armado = armarTurnosYCierres({ localId: args.localId, ...filas });
  const historial = await historialDelMes(db, { ...args, cajas: filas.cajas });
  const personaDe = new Map(filas.cajas.map((c) => [c.id, personaDeCaja(c)]));
  return {
    ...armado,
    grupos: armado.grupos.map((g) => ({
      ...g,
      cajas: g.cajas.map((c) => ({ ...c, historialDelMes: historial.get(personaDe.get(c.id)) || { faltas: 0, sobras: 0 } })),
    })),
    ventasSinCaja: resumenVentasSinCaja(filas.ventasSinCaja),
  };
}

/** Quién es la caja: su operador, o la cuenta cuando no tiene. */
export function personaDeCaja(c) {
  return c.operadorId != null ? `op:${c.operadorId}` : `cuenta:${c.vendedorId}`;
}

/** El mes en curso, de su día 1 a hoy, en días argentinos. */
export function rangoDelMesEnCurso(hoy = hoyArgentinaISO()) {
  return getRangoArgentina(`${hoy.slice(0, 7)}-01`, hoy);
}

/**
 * EL HISTORIAL DEL MES de cada persona que aparece en la lectura: cuántas de
 * sus cajas CERRADAS del mes en curso faltaron y cuántas sobraron.
 *
 * La diferencia es la CALCULADA —`resumenDeCaja`, lo contado contra el
 * esperado—, la misma que muestra cada caja, y no la guardada: por eso se leen
 * los hechos de esas cajas y no solo la columna. Una consulta por cosa, no una
 * por caja. Mismo alcance que la lectura.
 */
export async function historialDelMes(db, { localId, alcance, identidad, cajas = [], hoy }) {
  const historial = new Map();
  const operadores = [...new Set(cajas.map((c) => c.operadorId).filter((v) => v != null))];
  const cuentas = [...new Set(cajas.filter((c) => c.operadorId == null).map((c) => c.vendedorId).filter((v) => v != null))];
  if (!operadores.length && !cuentas.length) return historial;

  const quienes = [];
  if (operadores.length) quienes.push({ operadorId: { in: operadores } });
  if (cuentas.length) quienes.push({ operadorId: null, vendedorId: { in: cuentas } });
  const delMes = await db.turno.findMany({
    where: {
      AND: [
        whereCajasDelAlcance({ localId, alcance, identidad }),
        whereCajasDelPeriodo(rangoDelMesEnCurso(hoy)),
        { cierre: { not: null } },
        { OR: quienes },
      ],
    },
    select: SELECT_CAJA,
    orderBy: { id: "asc" },
  });
  const { ventas, movimientos } = await hechosDeCajas(db, delMes.map((c) => c.id));
  const porCaja = (filas) =>
    filas.reduce((m, f) => m.set(f.turnoId, [...(m.get(f.turnoId) || []), f]), new Map());
  const ventasPorCaja = porCaja(ventas);
  const movsPorCaja = porCaja(movimientos);
  for (const fila of delMes) {
    const caja = planoDeCaja(fila);
    const r = resumenDeCaja({ caja, ventas: ventasPorCaja.get(caja.id) || [], movimientos: movsPorCaja.get(caja.id) || [] });
    const quien = personaDeCaja(caja);
    const h = historial.get(quien) || { faltas: 0, sobras: 0 };
    if (r.resultado === RESULTADO_CAJA.FALTA) h.faltas += 1;
    if (r.resultado === RESULTADO_CAJA.SOBRA) h.sobras += 1;
    historial.set(quien, h);
  }
  return historial;
}

/**
 * Las filas tal como salen de la base, ANTES de armar. Es lo que reciben los
 * candados como fixture (`filasReales.fixture.json`): la forma del dato de
 * prueba es la del dato real porque es el mismo lector.
 *
 * `conVentasSinCaja: false` (AUD-53, 2026-12-20) no lee las ventas que no son
 * de ninguna caja y devuelve `ventasSinCaja` vacío. Es para quien solo mira las
 * cajas (el detector de diferencias de caja de anomalías), que antes leía todas
 * las ventas sin caja del período de cada local para no usarlas.
 */
export async function filasDeTurnosYCierres(db, { localId, fechaInicio, fechaFin, alcance, identidad, conVentasSinCaja = true }) {
  const [cajas, turnosDelLocal, sinCaja] = await Promise.all([
    db.turno.findMany({
      where: { ...whereCajasDelAlcance({ localId, alcance, identidad }), ...whereCajasDelPeriodo({ fechaInicio, fechaFin }) },
      select: SELECT_CAJA,
      orderBy: { id: "asc" },
    }),
    turnosOperativosDelLocal(db, localId),
    conVentasSinCaja
      ? db.venta.findMany({
          where: whereVentasSinCaja({ localId, fechaInicio, fechaFin }),
          select: { id: true, numero: true, fecha: true, total: true },
          orderBy: { fecha: "desc" },
        })
      : [],
  ]);
  const { ventas, movimientos, consumos, arqueos } = await hechosDeCajas(db, cajas.map((c) => c.id));
  return { cajas: cajas.map(planoDeCaja), ventas, movimientos, consumos, arqueos, turnosDelLocal, ventasSinCaja: sinCaja };
}

/** Cuántas cajas anteriores ve un cajero. */
export const LIMITE_MIS_CAJAS = 30;

/** Las cajas de un cajero: solo las suyas, la de hoy y las anteriores. */
export async function leerMisCajas(db, { localId, alcance, identidad, hoy = hoyArgentinaISO() }) {
  const where = { ...whereCajasDelAlcance({ localId, alcance, identidad }), anuladoEn: null };
  const cajas = await db.turno.findMany({
    where,
    select: SELECT_CAJA,
    orderBy: [{ apertura: "desc" }, { id: "desc" }],
    take: LIMITE_MIS_CAJAS,
  });
  const { ventas, movimientos, consumos, arqueos } = await hechosDeCajas(db, cajas.map((c) => c.id));
  // Cuántas tiene en total (2026-12-10): las más viejas que el tope no se ven,
  // y el chat tiene que poder decirlo. La pantalla no lo lee.
  const totalDeCajas = cajas.length < LIMITE_MIS_CAJAS ? cajas.length : await db.turno.count({ where });
  return { ...armarMisCajas({ cajas: cajas.map(planoDeCaja), ventas, movimientos, consumos, arqueos, hoy }), totalDeCajas, cajasMostradas: cajas.length };
}

/**
 * TODAS las ventas de una caja, en orden de hora, para "Ventas de la Caja #N".
 * Sin el filtro comercial a propósito: la lista muestra también las anuladas y
 * las internas, marcadas (`listaDeVentasDeLaCaja`). Los totales del pie NO
 * salen de acá sino del resumen de la caja, que sí usa el filtro comercial.
 * El alcance lo decide quien llama, con la caja ya resuelta.
 */
export async function leerVentasDeLaCaja(db, cajaId) {
  const filas = await db.venta.findMany({
    where: { turnoId: cajaId },
    select: SELECT_VENTA_DE_LA_LISTA,
    orderBy: [{ fecha: "asc" }, { id: "asc" }],
  });
  return listaDeVentasDeLaCaja(filas);
}

/**
 * Una caja con su detalle y los datos de su comprobante Z. Devuelve null si no
 * existe; el alcance lo decide quien llama, con la fila que viene en `caja`.
 */
export async function leerDetalleDeCaja(db, cajaId) {
  const fila = await db.turno.findUnique({
    where: { id: cajaId },
    select: {
      ...SELECT_CAJA,
      efectivoRetiradoCierre: true,
      fondoDejadoCierre: true,
      destinoRetiroCierre: true,
      recibidoPorCierre: true,
      observaciones: true,
      local: { select: { nombre: true } },
    },
  });
  if (!fila) return null;
  // Los arqueos salen de la MISMA lectura que la tarjeta del turno.
  const { ventas, movimientos, consumos, arqueos } = await hechosDeCajas(db, [fila.id]);
  const caja = planoDeCaja(fila);
  return {
    caja,
    detalle: resumenDeCaja({ caja, ventas, movimientos, consumos, arqueos }),
    arqueos: arqueosDeCaja(arqueos),
    z: datosDelComprobanteZ({ caja, ventas, movimientos }),
    // Las filas de las que salió el detalle, para `leerMovimientosDeLaCaja`:
    // los movimientos se arman sobre los MISMOS hechos, sin volver a leerlos.
    hechos: { ventas, movimientos },
  };
}

// Las ventas que pasaron en la caja y el esperado deja afuera, con lo que hace
// falta para nombrarlas: el medio (`lineasPagoTicket`) y quién las hizo.
const SELECT_VENTA_FUERA_DEL_ESPERADO = Object.freeze({
  id: true,
  numero: true,
  fecha: true,
  total: true,
  formaPago: true,
  esFiado: true,
  anuladaEn: true,
  anuladaPorId: true,
  corregida: true,
  ultimaCorreccionId: true,
  pagos: { select: { medio: true, monto: true } },
  transferencia: { select: { id: true } },
  operador: { select: { nombre: true } },
  vendedor: { select: { nombre: true } },
});

/**
 * LOS MOVIMIENTOS DE UNA CAJA, con su signo en el esperado, su autor y —donde
 * la Bitácora lo registra— por dónde entraron. Se arma sobre los hechos que ya
 * leyó `leerDetalleDeCaja`; acá solo se agrega quién y desde dónde. Solo lee.
 *
 * @param {object} leida  lo que devuelve `leerDetalleDeCaja`
 */
export async function leerMovimientosDeLaCaja(db, leida) {
  const { caja, hechos } = leida;
  const ids = hechos.movimientos.map((m) => m.id);
  const [extras, fuera] = await Promise.all([
    ids.length
      ? db.cajaMovimiento.findMany({
          where: { id: { in: ids } },
          select: {
            id: true,
            usuario: { select: { nombre: true } },
            pagoProveedor: { select: { id: true } },
            pagoGasto: { select: { gastoId: true } },
            // El ingreso que compensa un pago anulado: de qué pago es, para el
            // origen de los de antes de la columna (el de SU anulación).
            anulacionDePagoProveedor: { select: { id: true } },
            anulacionDePagoGasto: { select: { gastoId: true } },
          },
        })
      : [],
    db.venta.findMany({
      where: { turnoId: caja.id, OR: [{ anuladaEn: { not: null } }, { corregida: true }, { transferencia: { isNot: null } }] },
      select: SELECT_VENTA_FUERA_DEL_ESPERADO,
      orderBy: { id: "asc" },
    }),
  ]);

  const anuladores = [...new Set(fuera.map((v) => v.anuladaPorId).filter((v) => v != null))];
  const correcciones = fuera.map((v) => v.ultimaCorreccionId).filter((v) => v != null);
  const pagosProveedor = extras
    .flatMap((e) => [e.pagoProveedor?.id, e.anulacionDePagoProveedor?.id])
    .filter((v) => v != null)
    .map(String);
  const gastos = extras
    .flatMap((e) => [e.pagoGasto?.gastoId, e.anulacionDePagoGasto?.gastoId])
    .filter((v) => v != null)
    .map(String);
  const ventasAnuladas = fuera.filter((v) => v.anuladaEn != null).map((v) => String(v.id));
  const enLaBitacora = [];
  if (pagosProveedor.length) enLaBitacora.push({ entidad: ENTIDAD_EN_LA_BITACORA.PAGO_PROVEEDOR, entidadId: { in: pagosProveedor } });
  if (gastos.length) enLaBitacora.push({ entidad: ENTIDAD_EN_LA_BITACORA.GASTO, entidadId: { in: gastos } });
  if (ventasAnuladas.length) enLaBitacora.push({ entidad: ENTIDAD_EN_LA_BITACORA.VENTA, entidadId: { in: ventasAnuladas }, accion: "venta.anular" });

  const [usuarios, filasCorreccion, bitacora] = await Promise.all([
    anuladores.length ? db.usuario.findMany({ where: { id: { in: anuladores } }, select: { id: true, nombre: true } }) : [],
    correcciones.length ? db.ventaCorreccion.findMany({ where: { id: { in: correcciones } }, select: { id: true, usuarioId: true } }) : [],
    enLaBitacora.length
      ? db.auditoriaBitacora.findMany({ where: { OR: enLaBitacora }, select: { entidad: true, entidadId: true, accion: true, origen: true } })
      : [],
  ]);
  const correctores = [...new Set(filasCorreccion.map((c) => c.usuarioId).filter((v) => v != null))];
  const deCorreccion = correctores.length
    ? await db.usuario.findMany({ where: { id: { in: correctores } }, select: { id: true, nombre: true } })
    : [];
  const nombreDe = new Map([...usuarios, ...deCorreccion].map((u) => [u.id, u.nombre]));
  const corrector = new Map(filasCorreccion.map((c) => [c.id, nombreDe.get(c.usuarioId) ?? null]));
  // El origen que guardó la corrección que la anuló (`VentaCorreccion.origen`,
  // 2026-12-07). Por venta y tipo: la anulación no mueve `ultimaCorreccionId`.
  const anulaciones = ventasAnuladas.length
    ? await db.ventaCorreccion.findMany({
        where: { ventaId: { in: ventasAnuladas.map(Number) }, tipo: "ANULACION" },
        select: { ventaId: true, origen: true },
        orderBy: { id: "asc" },
      })
    : [];
  const origenDeLaAnulacion = new Map(anulaciones.map((c) => [c.ventaId, c.origen ?? null]));

  const datosDeMovimientos = new Map(
    extras.map((e) => [
      e.id,
      {
        autor: e.usuario?.nombre ?? null,
        pagoProveedorId: e.pagoProveedor?.id ?? null,
        gastoId: e.pagoGasto?.gastoId ?? null,
        anulaPagoProveedorId: e.anulacionDePagoProveedor?.id ?? null,
        anulaGastoId: e.anulacionDePagoGasto?.gastoId ?? null,
      },
    ])
  );
  const ventasFueraDelEsperado = fuera.map((v) => ({
    ...v,
    autor:
      v.anuladaEn != null
        ? nombreDe.get(v.anuladaPorId) ?? null
        : v.transferencia != null
          ? v.operador?.nombre ?? v.vendedor?.nombre ?? null
          : corrector.get(v.ultimaCorreccionId) ?? null,
    origenGuardado: v.anuladaEn != null ? origenDeLaAnulacion.get(v.id) ?? null : null,
  }));
  return movimientosDeLaCaja({ caja, ventas: hechos.ventas, movimientos: hechos.movimientos, datosDeMovimientos, ventasFueraDelEsperado, bitacora });
}
