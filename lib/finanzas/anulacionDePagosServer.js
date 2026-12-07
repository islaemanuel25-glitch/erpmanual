// lib/finanzas/anulacionDePagosServer.js
//
// LAS PIEZAS DE SERVIDOR DE ANULAR PAGOS Y GASTOS (tanda 9, 2026-12-06). Todo
// lo que toca Prisma vive acá; la decisión y las palabras viven en
// `anulacionDePagos.js`, que es puro.
//
// UNA SOLA FORMA PARA LOS TRES CASOS —un pago a proveedor, un pago de un
// gasto, un gasto entero con todos sus pagos—: se leen los pagos, se arma el
// PLAN (qué se anula, cómo queda el saldo, qué ingreso se registra en qué
// turno, el ajuste del cierre si ese turno está cerrado, el aviso de
// Tesorería) y, para escribir, se vuelve a armar ADENTRO de la transacción con
// las filas bloqueadas. La vista previa y la escritura usan el mismo plan: lo
// que se mostró es lo que se hace, y si algo cambió en el medio se rechaza.
//
// Las piezas de caja son las de anular una venta, no una copia:
// `ajusteDelCierrePorEfectivo`, `leerFilasDelCierre`, `escribirAjusteDelCierre`,
// `leerVerificacionDeLaCaja`, `avisoDeTesoreria`, `bloquearTurno`.

import { bloquearTurno } from "@/lib/caja/cierreRelevoServer";
import { desdeCentavos } from "@/lib/caja/efectivoEsperado";
import { registrarEnBitacora } from "@/lib/auditoria/interceptor";
import {
  ajusteDelCierrePorEfectivo,
  escribirAjusteDelCierre,
  leerFilasDelCierre,
  leerVerificacionDeLaCaja,
  validarMotivoAnulacion,
} from "@/lib/pos-ventas/reversionVenta";
import { avisoDeTesoreria, campoDeTesoreriaEnBitacora } from "@/lib/pos-ventas/avisosDeLaAnulacion";
import { money } from "@/lib/proveedores/listas/presentacion";
import { origenDelMovimiento } from "@/lib/caja/origenDelMovimiento";

import { estadoDeCuenta } from "./pagosProveedores";
import {
  CODIGOS_ANULAR_PAGO,
  ERROR_FALTA_MOTIVO,
  ERROR_OTRA_UBICACION,
  STATUS_POR_CODIGO_PAGO,
  TIPO_PAGO,
  compensacionesPorTurno,
  motivoDelIngresoCompensatorio,
  renglonDelSaldo,
  renglonesDeLaCaja,
  veredictoAnulacionDePagos,
} from "./anulacionDePagos";

// ── LO QUE SE LEE ─────────────────────────────────────────────────────────

/** Los campos del turno que leen `estadoDelTurno` y el ajuste del cierre. */
const SELECT_TURNO_DEL_PAGO = {
  id: true,
  localId: true,
  cierre: true,
  cierreEnPreparacionEn: true,
  anuladoEn: true,
  montoEsperadoEfectivo: true,
  montoRealEfectivo: true,
  diferenciaEfectivo: true,
  totalVentasEfectivo: true,
  totalVentasDigital: true,
  cantidadVentas: true,
};

const SELECT_PAGO_A_ANULAR = {
  id: true,
  monto: true,
  medio: true,
  fecha: true,
  turnoId: true,
  cajaMovimientoId: true,
  anuladoEn: true,
  localOrigenId: true,
  turno: { select: SELECT_TURNO_DEL_PAGO },
};

const SELECT_PAGO_PROVEEDOR_A_ANULAR = {
  ...SELECT_PAGO_A_ANULAR,
  cuentaId: true,
  cuenta: {
    select: {
      id: true,
      grupoId: true,
      localGastoId: true,
      total: true,
      pedidoProveedorId: true,
      proveedor: { select: { nombre: true } },
      // Los VIGENTES: son los que hacen el saldo de hoy.
      pagos: { where: { anuladoEn: null }, select: { id: true, monto: true } },
    },
  },
};

const SELECT_GASTO_A_ANULAR = {
  id: true,
  grupoId: true,
  localId: true,
  total: true,
  concepto: true,
  anuladoEn: true,
  consumoPersonal: { select: { id: true } },
  categoria: { select: { nombre: true } },
  pagos: { where: { anuladoEn: null }, select: SELECT_PAGO_A_ANULAR, orderBy: { id: "asc" } },
};

/** Un rechazo con su código y status, listo para la ruta. */
export class ErrorAnulacionDePago extends Error {
  constructor(codigo, mensaje) {
    super(mensaje);
    this.name = "ErrorAnulacionDePago";
    this.code = codigo;
    this.status = STATUS_POR_CODIGO_PAGO[codigo] ?? 409;
  }
}

const centavos = (v) => Math.round(Number(v) * 100);
const quitar = (pagos, ids) => pagos.filter((p) => !ids.includes(p.id));

// ── EL PLAN ───────────────────────────────────────────────────────────────

/**
 * El plan de anular `pagos`. Lee lo que hace falta de las cajas (cierre
 * grabado, verificación de Tesorería) y no escribe nada.
 *
 * @returns {Promise<{anulable:boolean, codigo, motivoBloqueo, plan}>}
 */
async function armarPlan(db, { tipo, ubicacionId, localOperativoId, pagos, total, vigentes, puedeTurnoCerrado, gastoEntero = false, proveedorNombre = null, bloqueoPrevio = null }) {
  const pagoIds = pagos.map((p) => p.id);
  const saldoAntes = estadoDeCuenta({ total, pagos: vigentes }).saldo;
  const saldoDespues = gastoEntero ? 0 : estadoDeCuenta({ total, pagos: quitar(vigentes, pagoIds) }).saldo;
  const base = {
    tipo,
    gastoEntero,
    pagos: pagos.map((p) => ({ id: p.id, monto: Number(p.monto), medio: p.medio, fecha: p.fecha, turnoId: p.turnoId, salioDeUnaCaja: p.cajaMovimientoId != null })),
    saldoAntes,
    saldoDespues,
    cajas: [],
    renglones: [],
  };
  const no = (codigo, error) => ({ anulable: false, codigo, motivoBloqueo: error, plan: base });

  if (bloqueoPrevio) return no(bloqueoPrevio.codigo, bloqueoPrevio.error);
  if (Number(localOperativoId) !== Number(ubicacionId)) return no(CODIGOS_ANULAR_PAGO.OTRA_UBICACION, ERROR_OTRA_UBICACION);

  const veredicto = veredictoAnulacionDePagos(pagos, { puedeTurnoCerrado });
  if (!veredicto.puede) return no(veredicto.codigo, veredicto.error);

  const turnos = new Map(pagos.filter((p) => p.turno).map((p) => [p.turnoId, p.turno]));
  for (const c of compensacionesPorTurno(veredicto.cajas)) {
    let ajuste = null;
    if (c.turnoCerrado) {
      const { corte, arqueoFinal } = await leerFilasDelCierre(db, c.turnoId);
      // El esperado SUBE por lo que el ingreso compensa: "menos" negativo. Las
      // ventas del turno no se tocan.
      ajuste = ajusteDelCierrePorEfectivo({
        turnoIdEsperado: c.turnoId,
        de: "del pago",
        turno: turnos.get(c.turnoId),
        corte,
        arqueoFinal,
        menosEsperadoCentavos: -c.montoCentavos,
      });
      if (!ajuste.ok) return no(CODIGOS_ANULAR_PAGO.CIERRE_NO_COINCIDE, ajuste.error);
    }
    const verificacion = await leerVerificacionDeLaCaja(db, c.turnoId);
    const tesoreria = avisoDeTesoreria({
      verificacion,
      cierre: ajuste?.cierre ?? null,
      arqueo: { contabaEnArqueo: true, deltaEfectivo: desdeCentavos(c.montoCentavos) },
    });
    base.cajas.push({
      turnoId: c.turnoId,
      turnoCerrado: c.turnoCerrado,
      monto: desdeCentavos(c.montoCentavos),
      pagoIds: c.pagoIds,
      cierre: ajuste ? ajuste.cierre : null,
      filas: ajuste ? ajuste.filas : [],
      tesoreria,
      renglones: renglonesDeLaCaja({ turnoId: c.turnoId, turnoCerrado: c.turnoCerrado, montoCentavos: c.montoCentavos, ajuste }),
    });
  }

  const r = [];
  if (gastoEntero) {
    r.push(pagos.length ? `Se anula el gasto y sus ${pagos.length === 1 ? "un pago" : `${pagos.length} pagos`}. Nada se borra: todo queda marcado como anulado.` : "Se anula el gasto, que no tiene pagos. Nada se borra: queda marcado como anulado.");
  } else {
    const p = pagos[0];
    r.push(`Se anula el pago #${p.id} de ${money(p.monto)}. No se borra: queda marcado como anulado.`);
  }
  r.push(renglonDelSaldo({ tipo, proveedorNombre, saldoAntes, saldoDespues, gastoAnulado: gastoEntero }));
  if (!base.cajas.length) r.push(pagos.length ? "Ningún pago salió de una caja: no se registra ningún movimiento de caja." : "No hay movimiento de caja que compensar.");
  for (const c of base.cajas) {
    r.push(...c.renglones);
    if (c.tesoreria?.aviso) r.push(c.tesoreria.aviso);
  }
  base.renglones = r;
  return { anulable: true, codigo: CODIGOS_ANULAR_PAGO.OK, motivoBloqueo: null, plan: base };
}

/**
 * Lo que tiene que seguir igual entre la vista previa y la confirmación: qué
 * pagos, sus importes, el saldo, en qué turnos y con qué esperado. Lo usa la
 * herramienta MCP como huella.
 */
export function huellaDelPlan(previa) {
  const p = previa?.plan ?? {};
  return {
    anulable: previa?.anulable === true,
    tipo: p.tipo,
    gastoEntero: p.gastoEntero === true,
    pagos: (p.pagos ?? []).map((x) => [x.id, x.monto, x.turnoId]),
    saldoAntes: p.saldoAntes,
    cajas: (p.cajas ?? []).map((c) => [c.turnoId, c.turnoCerrado, c.monto, c.cierre?.esperadoAntes ?? null, c.tesoreria?.verificacionId ?? null]),
  };
}

// ── PAGO A PROVEEDOR ──────────────────────────────────────────────────────

async function leerPagoProveedor(db, pagoId) {
  const id = Number(pagoId);
  if (!Number.isInteger(id) || id <= 0) return null;
  return db.pagoProveedor.findUnique({ where: { id }, select: SELECT_PAGO_PROVEEDOR_A_ANULAR });
}

/**
 * LA VISTA PREVIA de anular un pago a proveedor. Lectura ajena (otro grupo o
 * fuera del alcance de VER) es "no encontrado": la decide quien llama con
 * `enAlcance(cuenta)`.
 */
export async function previaAnulacionPagoProveedor(db, { pagoId, localOperativoId, puedeTurnoCerrado = false, enAlcance = () => true }) {
  const pago = await leerPagoProveedor(db, pagoId);
  if (!pago || !enAlcance(pago.cuenta)) throw new ErrorAnulacionDePago(CODIGOS_ANULAR_PAGO.AUSENTE, "No se encontró el pago.");
  const previa = await armarPlan(db, {
    tipo: TIPO_PAGO.PROVEEDOR,
    ubicacionId: pago.cuenta.localGastoId,
    localOperativoId,
    pagos: [pago],
    total: pago.cuenta.total,
    vigentes: pago.cuenta.pagos,
    puedeTurnoCerrado,
    proveedorNombre: pago.cuenta.proveedor?.nombre ?? null,
  });
  return {
    ...previa,
    pago: { id: pago.id, monto: Number(pago.monto), medio: pago.medio, fecha: pago.fecha, turnoId: pago.turnoId, anuladoEn: pago.anuladoEn },
    cuenta: {
      id: pago.cuenta.id,
      compra: pago.cuenta.pedidoProveedorId,
      proveedor: pago.cuenta.proveedor?.nombre ?? null,
      localId: pago.cuenta.localGastoId,
      total: Number(pago.cuenta.total),
    },
  };
}

/** ANULA un pago a proveedor, en la transacción de quien llama. */
export async function anularPagoProveedor(tx, { pagoId, localOperativoId, puedeTurnoCerrado = false, usuarioId, motivo, enAlcance = () => true }) {
  const vm = validarMotivoAnulacion(motivo);
  if (!vm.ok) throw new ErrorAnulacionDePago(CODIGOS_ANULAR_PAGO.MOTIVO_AUSENTE, ERROR_FALTA_MOTIVO);
  const primero = await leerPagoProveedor(tx, pagoId);
  if (!primero || !enAlcance(primero.cuenta)) throw new ErrorAnulacionDePago(CODIGOS_ANULAR_PAGO.AUSENTE, "No se encontró el pago.");

  // La cuenta primero —el mismo candado que `registrarPagoProveedor`—, después
  // el turno —el de los movimientos y el cierre—. Y se vuelve a leer todo.
  await tx.$queryRaw`SELECT id FROM "CuentaPorPagarProveedor" WHERE id = ${primero.cuentaId} FOR UPDATE`;
  if (primero.turnoId) await bloquearTurno(tx, primero.turnoId);

  const previa = await previaAnulacionPagoProveedor(tx, { pagoId, localOperativoId, puedeTurnoCerrado, enAlcance });
  if (!previa.anulable) throw new ErrorAnulacionDePago(previa.codigo, previa.motivoBloqueo);

  const pago = await leerPagoProveedor(tx, pagoId);
  const escrito = await escribirAnulacion(tx, {
    modelo: tx.pagoProveedor,
    tipo: TIPO_PAGO.PROVEEDOR,
    plan: previa.plan,
    pagos: [pago],
    usuarioId,
    motivo: vm.motivo,
    motivoDelIngreso: (p) => motivoDelIngresoCompensatorio({ tipo: TIPO_PAGO.PROVEEDOR, pagoId: p.id, proveedorNombre: pago.cuenta.proveedor?.nombre }),
  });
  await registrarEnBitacora(tx, {
    accion: "pago_proveedor.anular",
    entidad: "Pago a proveedor",
    entidadId: pago.id,
    entidadNombre: `Pago a proveedor #${pago.id}`,
    localId: pago.cuenta.localGastoId,
    grupoId: pago.cuenta.grupoId,
    cambios: [
      {
        entidad: "Pago a proveedor",
        nombre: `Pago #${pago.id}`,
        id: pago.id,
        campos: [
          { label: "Proveedor", antes: null, despues: pago.cuenta.proveedor?.nombre ?? null },
          { label: "Compra", antes: null, despues: `#${pago.cuenta.pedidoProveedorId}` },
          ...camposDeLaAnulacion({ plan: previa.plan, motivo: vm.motivo, escrito }),
        ],
      },
    ],
  });
  return { ...previa, aplicado: true, ingresos: escrito.ingresos };
}

// ── GASTO ENTERO, O UN PAGO DE UN GASTO ───────────────────────────────────

async function leerGasto(db, gastoId) {
  const id = Number(gastoId);
  if (!Number.isInteger(id) || id <= 0) return null;
  return db.gasto.findUnique({ where: { id }, select: SELECT_GASTO_A_ANULAR });
}

async function leerPagoDeGasto(db, pagoId) {
  const id = Number(pagoId);
  if (!Number.isInteger(id) || id <= 0) return null;
  return db.pagoGasto.findUnique({ where: { id }, select: { ...SELECT_PAGO_A_ANULAR, gastoId: true } });
}

/**
 * LA VISTA PREVIA de anular un gasto entero (sin `pagoId`) o UN pago suyo
 * (con `pagoId`, que tiene que ser de ese gasto).
 */
export async function previaAnulacionGasto(db, { gastoId, pagoId = null, localOperativoId, puedeTurnoCerrado = false, enAlcance = () => true }) {
  const gasto = await leerGasto(db, gastoId);
  if (!gasto || !enAlcance(gasto)) throw new ErrorAnulacionDePago(CODIGOS_ANULAR_PAGO.AUSENTE, "No se encontró el gasto.");

  let pagos = gasto.pagos;
  let bloqueoPrevio = null;
  if (pagoId != null) {
    const pago = await leerPagoDeGasto(db, pagoId);
    if (!pago || pago.gastoId !== gasto.id) throw new ErrorAnulacionDePago(CODIGOS_ANULAR_PAGO.AUSENTE, `No se encontró el pago #${pagoId} en el gasto #${gasto.id}.`);
    pagos = [pago];
  }
  if (gasto.anuladoEn) {
    bloqueoPrevio = { codigo: CODIGOS_ANULAR_PAGO.GASTO_YA_ANULADO, error: `El gasto #${gasto.id} ya está anulado, con sus pagos.` };
  } else if (gasto.consumoPersonal) {
    // El gasto del consumo del personal no tiene pagos ni salió plata: es
    // mercadería, y la caja lo lee de `ConsumoPersonal`. Anularlo dejaría la
    // caja y Finanzas diciendo cosas distintas.
    bloqueoPrevio = { codigo: CODIGOS_ANULAR_PAGO.GASTO_DE_CONSUMO, error: "Este gasto nació de un consumo del personal: no salió plata, salió mercadería, y no se anula desde Gastos." };
  }

  const previa = await armarPlan(db, {
    tipo: TIPO_PAGO.GASTO,
    ubicacionId: gasto.localId,
    localOperativoId,
    pagos,
    total: gasto.total,
    vigentes: gasto.pagos,
    puedeTurnoCerrado,
    gastoEntero: pagoId == null,
    bloqueoPrevio,
  });
  return {
    ...previa,
    gasto: {
      id: gasto.id,
      concepto: gasto.concepto,
      categoria: gasto.categoria?.nombre ?? null,
      localId: gasto.localId,
      total: Number(gasto.total),
      anuladoEn: gasto.anuladoEn,
    },
  };
}

/** ANULA un gasto entero o un pago suyo, en la transacción de quien llama. */
export async function anularGasto(tx, { gastoId, pagoId = null, localOperativoId, puedeTurnoCerrado = false, usuarioId, motivo, enAlcance = () => true }) {
  const vm = validarMotivoAnulacion(motivo);
  if (!vm.ok) throw new ErrorAnulacionDePago(CODIGOS_ANULAR_PAGO.MOTIVO_AUSENTE, ERROR_FALTA_MOTIVO);
  const primero = await leerGasto(tx, gastoId);
  if (!primero || !enAlcance(primero)) throw new ErrorAnulacionDePago(CODIGOS_ANULAR_PAGO.AUSENTE, "No se encontró el gasto.");

  // El gasto primero —el candado de `registrarPagoGasto`—, después cada turno
  // de sus pagos en orden: dos anulaciones que comparten turnos no se cruzan.
  await tx.$queryRaw`SELECT id FROM "Gasto" WHERE id = ${primero.id} FOR UPDATE`;
  const turnos = [...new Set(primero.pagos.map((p) => p.turnoId).filter((t) => t != null))].sort((a, b) => a - b);
  if (pagoId != null) {
    const p = await leerPagoDeGasto(tx, pagoId);
    if (p?.turnoId != null && !turnos.includes(p.turnoId)) turnos.push(p.turnoId);
  }
  for (const t of turnos) await bloquearTurno(tx, t);

  const previa = await previaAnulacionGasto(tx, { gastoId, pagoId, localOperativoId, puedeTurnoCerrado, enAlcance });
  if (!previa.anulable) throw new ErrorAnulacionDePago(previa.codigo, previa.motivoBloqueo);

  const gasto = await leerGasto(tx, gastoId);
  const pagos = pagoId != null ? [await leerPagoDeGasto(tx, pagoId)] : gasto.pagos;
  const escrito = await escribirAnulacion(tx, {
    modelo: tx.pagoGasto,
    tipo: TIPO_PAGO.GASTO,
    plan: previa.plan,
    pagos,
    usuarioId,
    motivo: vm.motivo,
    motivoDelIngreso: (p) => motivoDelIngresoCompensatorio({ tipo: TIPO_PAGO.GASTO, pagoId: p.id, gastoId: gasto.id, concepto: gasto.concepto }),
  });
  const ahora = escrito.ahora;
  if (pagoId == null) {
    await tx.gasto.update({
      where: { id: gasto.id },
      data: { anuladoEn: ahora, anuladoPorId: usuarioId, motivoAnulacion: vm.motivo },
    });
  }
  await registrarEnBitacora(tx, {
    accion: pagoId == null ? "gasto.anular" : "gasto.anular_pago",
    entidad: "Gasto",
    entidadId: gasto.id,
    entidadNombre: `Gasto #${gasto.id}`,
    localId: gasto.localId,
    grupoId: gasto.grupoId,
    cambios: [
      {
        entidad: "Gasto",
        nombre: `Gasto #${gasto.id}`,
        id: gasto.id,
        campos: [
          { label: "Concepto", antes: null, despues: gasto.concepto },
          ...(pagoId == null ? [{ label: "Gasto", antes: money(gasto.total), despues: "Anulado" }] : []),
          ...camposDeLaAnulacion({ plan: previa.plan, motivo: vm.motivo, escrito }),
        ],
      },
    ],
  });
  return { ...previa, aplicado: true, ingresos: escrito.ingresos };
}

// ── LA ESCRITURA, IGUAL PARA LOS DOS TIPOS ────────────────────────────────

/**
 * Marca cada pago, registra el ingreso que compensa cada retiro en el turno
 * donde pasó el pago, y ajusta los cierres ya grabados. Recibe el plan YA
 * rearmado adentro de la transacción, con las filas bloqueadas.
 */
async function escribirAnulacion(tx, { modelo, plan, pagos, usuarioId, motivo, motivoDelIngreso }) {
  const ahora = new Date();
  const ingresos = [];
  for (const p of pagos) {
    let movimientoAnulacionId = null;
    if (p.cajaMovimientoId != null) {
      // El INGRESO va en el turno del pago, abierto o cerrado: es la regla del
      // dueño. Sin `tipoEgreso`: no es un egreso. La clase PAGO_ANULADO sale
      // del vínculo (`movimientoAnulacionId`), nunca de este motivo.
      const mov = await tx.cajaMovimiento.create({
        // Su propio origen: el de quien ANULA, no el de quien pagó.
        data: { turnoId: p.turnoId, usuarioId, tipo: "INGRESO", monto: p.monto, motivo: motivoDelIngreso(p), origen: origenDelMovimiento() },
        select: { id: true, turnoId: true, monto: true },
      });
      movimientoAnulacionId = mov.id;
      ingresos.push({ cajaMovimientoId: mov.id, turnoId: mov.turnoId, monto: Number(mov.monto), pagoId: p.id });
    }
    // `updateMany` con `anuladoEn: null`: si otro lo anuló en el medio, no se
    // pisa su autoría — y se rechaza.
    const r = await modelo.updateMany({
      where: { id: p.id, anuladoEn: null },
      data: { anuladoEn: ahora, anuladoPorId: usuarioId, motivoAnulacion: motivo, movimientoAnulacionId },
    });
    if (r.count !== 1) throw new ErrorAnulacionDePago(CODIGOS_ANULAR_PAGO.YA_ANULADO, `El pago #${p.id} ya está anulado.`);
  }
  for (const c of plan.cajas) {
    if (c.turnoCerrado) await escribirAjusteDelCierre(tx, { filas: c.filas }, c.turnoId);
  }
  return { ahora, ingresos };
}

/** Los renglones de la Bitácora: los de la vista previa, con los ids escritos. */
function camposDeLaAnulacion({ plan, motivo, escrito }) {
  const campos = [];
  for (const p of plan.pagos) {
    campos.push({
      label: `Pago #${p.id}`,
      antes: `${money(p.monto)} · ${String(p.medio).toLowerCase()}${p.turnoId ? ` · Caja #${p.turnoId}` : ""}`,
      despues: "Anulado",
    });
  }
  campos.push({ label: "Saldo", antes: money(plan.saldoAntes), despues: money(plan.saldoDespues) });
  for (const i of escrito.ingresos) {
    campos.push({ label: `Ingreso en Caja #${i.turnoId}`, antes: null, despues: `${money(i.monto)} (compensa el pago #${i.pagoId}, movimiento #${i.cajaMovimientoId})` });
  }
  for (const c of plan.cajas) {
    if (c.cierre) {
      campos.push({ label: `Esperado del cierre de Caja #${c.turnoId}`, antes: money(c.cierre.esperadoAntes), despues: money(c.cierre.esperadoDespues) });
      if (c.cierre.contado != null) {
        campos.push({ label: `Diferencia del cierre de Caja #${c.turnoId}`, antes: money(c.cierre.diferenciaAntes), despues: money(c.cierre.diferenciaDespues) });
      }
    }
    if (c.tesoreria) campos.push(campoDeTesoreriaEnBitacora(c.tesoreria));
  }
  campos.push({ label: "Motivo", antes: null, despues: motivo });
  return campos;
}
