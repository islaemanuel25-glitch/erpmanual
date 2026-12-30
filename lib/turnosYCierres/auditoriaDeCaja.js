// lib/turnosYCierres/auditoriaDeCaja.js
//
// LA AUDITORÍA DE UNA CAJA: quién hizo qué y qué se cambió. Funciones PURAS: no
// consultan Prisma ni dependen de Next. La lectura que las alimenta es
// `leerAuditoriaDeCaja` (auditoriaDeCajaServer.js) y la usa `consultar_auditoria_caja`
// del MCP; ninguna pantalla la pide.
//
// ── NO HAY UNA SEGUNDA CUENTA ──────────────────────────────────────────────
//
// Los números de caja salen de lo que ya calculó otro:
//   · el esperado, el contado y la diferencia de la caja son los de
//     `resumenDeCaja` —la misma cuenta que Turnos y cierres, `consultar_caja` y
//     el arqueo—;
//   · los movimientos y su origen son los de `movimientosDeLaCaja`;
//   · los arqueos y el cierre, tal como se guardaron, con el tramo de
//     `arqueosDeCaja`;
//   · la verificación de Tesorería, como la da `formatoDeVerificacion`, con su
//     diferencia del ACTO entero: no se reparte entre las cajas;
//   · lo que una anulación le hizo al cierre ya guardado es el rastro que la
//     propia anulación dejó en `impactoCaja.cierreDelTurnoOriginal`.
// Lo único que se calcula acá es cuánto movió el esperado una corrección que no
// lo dejó escrito, y con la misma función que arma el esperado
// (`desglosarVentas`) sobre las fotos de antes y después de la venta.
//
// ── EL ORIGEN NO SE INVENTA ────────────────────────────────────────────────
//
// La Bitácora anota de dónde salió un gasto o un pago a proveedor (chat o
// pantalla, que incluye el POS). De la apertura, los cortes, los arqueos, la
// verificación de Tesorería o una corrección no anota el origen: esos eventos
// dicen "sin dato" (`ORIGEN_SIN_DATO`), nunca "pantalla" por descarte.

import { aCentavos, desdeCentavos, desglosarVentas } from "../caja/efectivoEsperado.js";
import { ORIGEN_GUARDADO, TIPO_MOVIMIENTO_CAJA, arqueosDeCaja, nombreDeCaja } from "./lecturaTurnosYCierres.js";

/** Lo que dice el origen cuando la Bitácora no lo registró. */
export const ORIGEN_SIN_DATO = "sin dato";

/** Qué es cada evento de la línea de tiempo. */
export const TIPO_EVENTO_AUDITORIA = Object.freeze({
  APERTURA: "apertura",
  RELEVO: "relevo",
  CORTE: "corte",
  CORTE_CANCELADO: "corte_cancelado",
  ARQUEO: "arqueo",
  RETIRO: "retiro",
  RETIRO_CANCELADO: "retiro_cancelado",
  INGRESO: "ingreso",
  COBRO_FIADO: "cobro_fiado",
  PAGO_PROVEEDOR: "pago_proveedor",
  GASTO: "gasto",
  PAGO_ANULADO: "pago_anulado",
  ENTREGA_AL_CERRAR: "entrega_al_cerrar",
  CIERRE: "cierre",
  CIERRE_SIN_CONTEO: "cierre_sin_conteo",
  VERIFICACION_TESORERIA: "verificacion_tesoreria",
  VERIFICACION_ANULADA: "verificacion_anulada",
  CAJA_ANULADA: "caja_anulada",
});

/** Qué es cada renglón de la sección de correcciones. */
export const TIPO_CORRECCION_AUDITORIA = Object.freeze({ ANULACION: "anulacion", CORRECCION: "correccion" });

// Los movimientos de caja que entran a la línea de tiempo, con su tipo de evento.
// El cambio inicial es la apertura, las ventas van resumidas y las ventas fuera
// del esperado están en la sección de correcciones: no son eventos acá.
const EVENTO_DEL_MOVIMIENTO = Object.freeze({
  [TIPO_MOVIMIENTO_CAJA.INGRESO]: TIPO_EVENTO_AUDITORIA.INGRESO,
  [TIPO_MOVIMIENTO_CAJA.COBRO_FIADO]: TIPO_EVENTO_AUDITORIA.COBRO_FIADO,
  [TIPO_MOVIMIENTO_CAJA.RETIRO]: TIPO_EVENTO_AUDITORIA.RETIRO,
  [TIPO_MOVIMIENTO_CAJA.PAGO_PROVEEDOR]: TIPO_EVENTO_AUDITORIA.PAGO_PROVEEDOR,
  [TIPO_MOVIMIENTO_CAJA.GASTO]: TIPO_EVENTO_AUDITORIA.GASTO,
  [TIPO_MOVIMIENTO_CAJA.PAGO_ANULADO]: TIPO_EVENTO_AUDITORIA.PAGO_ANULADO,
  [TIPO_MOVIMIENTO_CAJA.ENTREGA_AL_CERRAR]: TIPO_EVENTO_AUDITORIA.ENTREGA_AL_CERRAR,
  [TIPO_MOVIMIENTO_CAJA.OTRO]: TIPO_EVENTO_AUDITORIA.RETIRO,
});

// Los `tipo` de VentaCorreccion que escriben las rutas de hoy.
const TIPO_ANULACION = "ANULACION";
const TIPO_SIMPLE = "SIMPLE";
const TIPO_RECEPCION = "RECEPCION_TRANSFERENCIA";

const num = (v) => (v == null ? null : Number(v));
const plata = (v) => (v == null ? null : desdeCentavos(aCentavos(v)));
const despuesDe = (instante, limite) => instante != null && limite != null && new Date(instante) > new Date(limite);
const fmt = (v) => `$${desdeCentavos(aCentavos(v)).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function autor(usuario, operador) {
  return { usuario: usuario ?? null, operador: operador ?? null };
}

/**
 * Lo que una corrección le hizo al efectivo esperado de la caja.
 *
 * `delta` en null es "no se sabe", y lo dice `explicacion`: no se completa con
 * cero. La anulación dejó escrito su efecto (`impactoCaja.deltaEfectivo`); la
 * simple no toca pagos; la de una recepción es de una venta interna, que el
 * esperado deja afuera; el resto se mide con la misma función del esperado sobre
 * los pagos de las fotos de antes y después.
 */
export function efectoEnElEsperado(c) {
  const tipo = String(c?.tipo || "");
  if (tipo === TIPO_ANULACION) {
    const impacto = c.impactoCaja || {};
    if (impacto.contabaEnArqueo === false) {
      return { delta: 0, explicacion: "La venta no entraba al esperado: anularla no lo mueve." };
    }
    if (impacto.deltaEfectivo == null) return { delta: null, explicacion: "La anulación no dejó escrito su efecto en la caja." };
    return { delta: plata(impacto.deltaEfectivo), explicacion: "Sale del esperado el efectivo de la venta anulada." };
  }
  if (tipo === TIPO_SIMPLE) return { delta: 0, explicacion: "La corrección simple no toca pagos ni total." };
  if (tipo === TIPO_RECEPCION) {
    return { delta: 0, explicacion: "Es una venta interna (con remito): el esperado la deja afuera." };
  }
  const antes = c?.snapshotAntes?.pagos;
  const despues = c?.snapshotDespues?.pagos;
  if (!Array.isArray(antes) || !Array.isArray(despues)) {
    return { delta: null, explicacion: "La corrección no guardó los pagos de antes y después." };
  }
  const delta = desglosarVentas([{ pagos: despues }]).efectivoCentavos - desglosarVentas([{ pagos: antes }]).efectivoCentavos;
  return {
    delta: desdeCentavos(delta),
    explicacion: delta === 0 ? "El efectivo cobrado no cambió." : "Cambió el efectivo cobrado de la venta.",
  };
}

/** Una corrección o anulación de una venta, como la ve la auditoría de ESTA caja. */
export function correccionDeLaCaja(c, { caja, usuarios = new Map(), operadores = new Map(), numeros = new Map(), origenDeAnulacion = new Map() }) {
  const esAnulacion = c.tipo === TIPO_ANULACION;
  const cierre = c.impactoCaja?.cierreDelTurnoOriginal ?? null;
  const efecto = efectoEnElEsperado(c);
  const posterior = despuesDe(c.createdAt, caja.cierre);
  return {
    id: c.id,
    cajaId: caja.id,
    caja: nombreDeCaja(caja),
    tipo: esAnulacion ? TIPO_CORRECCION_AUDITORIA.ANULACION : TIPO_CORRECCION_AUDITORIA.CORRECCION,
    tipoEnElErp: c.tipo,
    ventaId: c.ventaId,
    venta: numeros.get(c.ventaId) ?? null,
    instante: c.createdAt,
    // `VentaCorreccion.operadorId` es el operador de la VENTA (así lo escriben
    // anular, corregir y corregir-simple), no el de quien corrigió: ése no queda
    // registrado, y el autor no lo inventa.
    autor: autor(usuarios.get(c.usuarioId), null),
    operadorDeLaVenta: operadores.get(c.operadorId) ?? null,
    // El que guardó la corrección al crearse (`VentaCorreccion.origen`,
    // 2026-12-07). De antes de la columna: la anulación, el que ya leyó la
    // lista de movimientos; una corrección, sin dato (una venta puede tener
    // varias y la Bitácora no dice cuál es cuál).
    origen: ORIGEN_GUARDADO[c.origen] ?? (esAnulacion ? origenDeAnulacion.get(c.ventaId) : null) ?? ORIGEN_SIN_DATO,
    motivo: c.motivo ?? null,
    totalAntes: plata(c.totalAnterior),
    totalDespues: plata(c.totalNuevo),
    diferencia: plata(c.diferencia),
    turnoDeLaVenta: c.turnoIdOriginal ?? null,
    turnoDondeImpacta: c.turnoIdCorreccion ?? null,
    turnoCerradoAlCorregir: c.turnoCerrado === true,
    posteriorAlCierre: posterior,
    esperado: efecto,
    cierreAjustado: cierre
      ? {
          turnoId: cierre.turnoId ?? null,
          esperadoAntes: num(cierre.esperadoAntes),
          esperadoDespues: num(cierre.esperadoDespues),
          contado: num(cierre.contado),
          diferenciaAntes: num(cierre.diferenciaAntes),
          diferenciaDespues: num(cierre.diferenciaDespues),
        }
      : null,
  };
}

// Los eventos que escribe el cierre mismo.
const DEL_CIERRE = new Set([TIPO_EVENTO_AUDITORIA.CIERRE, TIPO_EVENTO_AUDITORIA.CIERRE_SIN_CONTEO, TIPO_EVENTO_AUDITORIA.ENTREGA_AL_CERRAR]);

/**
 * LOS NÚMEROS DEL CIERRE COMO ERAN AL GUARDARSE. Una anulación con el turno
 * cerrado reescribe el esperado y la diferencia del turno, del corte y del
 * arqueo FINAL, y deja en `impactoCaja.cierreDelTurnoOriginal.filas` el antes y
 * el después de cada campo. El valor al momento es el `antes` de la PRIMERA
 * anulación que tocó ese campo; lo que vale hoy va aparte, en `ajustadoDespues`,
 * con las correcciones que lo cambiaron.
 */
export function valoresAlMomento(correcciones = [], cajaId) {
  const porFila = new Map();
  const ordenadas = [...correcciones].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt) || a.id - b.id);
  for (const c of ordenadas) {
    const cierre = c.impactoCaja?.cierreDelTurnoOriginal;
    if (!cierre || Number(cierre.turnoId) !== Number(cajaId)) continue;
    for (const f of cierre.filas || []) {
      const clave = `${f.entidad}:${f.id}`;
      const previa = porFila.get(clave) || { antes: {}, correcciones: [] };
      for (const [campo, valor] of Object.entries(f.antes || {})) if (!(campo in previa.antes)) previa.antes[campo] = valor;
      previa.correcciones.push(c.id);
      porFila.set(clave, previa);
    }
  }
  const alMomento = (entidad, id, campo, actual) => {
    const fila = porFila.get(`${entidad}:${id}`);
    return fila && campo in fila.antes ? fila.antes[campo] : actual;
  };
  const ajusteDe = (entidad, id, hoy) => {
    const fila = porFila.get(`${entidad}:${id}`);
    if (!fila) return {};
    return {
      ajustadoDespues: {
        ...Object.fromEntries(Object.entries(hoy).map(([k, v]) => [k, plata(v)])),
        porCorrecciones: fila.correcciones,
      },
    };
  };
  return { alMomento, ajusteDe };
}

/** ¿La corrección cambió algún número de la caja? */
function cambioNumeros(c) {
  return (
    (c.diferencia != null && aCentavos(c.diferencia) !== 0) ||
    (c.esperado.delta != null && aCentavos(c.esperado.delta) !== 0) ||
    c.cierreAjustado != null
  );
}

/**
 * El turno que abrió mientras otro cortaba: el relevo. Es la primera apertura
 * de otra caja del local entre el corte y el fin de ese corte (confirmado,
 * cerrado sin conteo o cancelado; si sigue abierto, sin fin).
 */
export function relevoDelCorte(corte, aperturas = []) {
  const desde = new Date(corte.corteEn);
  const finCrudo = corte.confirmadoEn ?? corte.cerradoSinConteoEn ?? corte.canceladoEn ?? null;
  const hasta = finCrudo == null ? null : new Date(finCrudo);
  const relevo = [...aperturas]
    .filter((t) => t.id !== corte.turnoId)
    .sort((a, b) => new Date(a.apertura) - new Date(b.apertura) || a.id - b.id)
    .find((t) => new Date(t.apertura) >= desde && (hasta == null || new Date(t.apertura) <= hasta));
  return relevo ? { cajaId: relevo.id, caja: nombreDeCaja(relevo), instante: relevo.apertura } : null;
}

/**
 * Arma la auditoría de una caja.
 *
 * @param {object} h
 * @param {object} h.caja          la caja plana (`planoDeCaja`)
 * @param {object} h.detalle       `resumenDeCaja` de esa caja
 * @param {object} h.movimientos   lo que devuelve `leerMovimientosDeLaCaja`
 * @param {Array}  h.arqueos       ArqueoCaja crudos con `usuarioNombre`, `operadorNombre`, `realizadoPorNombre`
 * @param {Array}  h.cortes        CierrePreparacion crudos de la caja
 * @param {Array}  h.retirosCancelados  RetiroPreparacion cancelados
 * @param {Array}  h.correcciones  VentaCorreccion de la caja (por turno original o de impacto)
 * @param {Array|null} h.verificaciones  `formatoDeVerificacion` de cada una, o null sin permiso de Tesorería
 * @param {Array}  h.aperturasDelLocal  otras cajas del local abiertas desde el primer corte (para el relevo)
 * @param {object|null} h.relevaA  la caja que esta relevó al abrir, si la hubo
 */
export function armarAuditoriaDeCaja({
  caja,
  detalle,
  movimientos = { movimientos: [] },
  arqueos = [],
  cortes = [],
  retirosCancelados = [],
  correcciones = [],
  verificaciones = null,
  aperturasDelLocal = [],
  relevaA = null,
  usuarios = new Map(),
  operadores = new Map(),
  numeros = new Map(),
}) {
  const nombre = nombreDeCaja(caja);
  const eventos = [];
  const evento = (e) =>
    eventos.push({
      cajaId: caja.id,
      caja: nombre,
      origen: ORIGEN_SIN_DATO,
      ...e,
      // Lo que escribe el propio cierre (su conteo y su entrega) se guarda unos
      // milisegundos después del instante del cierre: no es un cambio posterior.
      posteriorAlCierre: !DEL_CIERRE.has(e.tipo) && despuesDe(e.instante, caja.cierre),
    });
  const { alMomento, ajusteDe } = valoresAlMomento(correcciones, caja.id);
  // Venta → origen de su anulación, de los renglones que ya armó la lista de movimientos.
  const origenDeAnulacion = new Map(
    (movimientos.movimientos || []).filter((m) => m.tipo === TIPO_MOVIMIENTO_CAJA.VENTA_ANULADA && m.origen).map((m) => [m.id, m.origen])
  );

  evento({
    tipo: relevaA ? TIPO_EVENTO_AUDITORIA.RELEVO : TIPO_EVENTO_AUDITORIA.APERTURA,
    instante: caja.apertura,
    autor: autor(caja.vendedorNombre, caja.operadorNombre),
    concepto: relevaA
      ? `Abrió la caja con ${fmt(caja.montoInicial)} de cambio, relevando a ${relevaA.caja} (caja #${relevaA.cajaId}) que estaba cerrando`
      : `Abrió la caja con ${fmt(caja.montoInicial)} de cambio`,
    importe: plata(caja.montoInicial),
    ...(relevaA ? { relevaA } : {}),
  });

  for (const c of cortes) {
    const relevadoPor = relevoDelCorte(c, aperturasDelLocal);
    const esperadoCorte = alMomento("CierrePreparacion", c.id, "efectivoEsperadoCorte", c.efectivoEsperadoCorte);
    const forzado = c.forzadoPorUsuarioId != null ? ` Forzado por ${usuarios.get(c.forzadoPorUsuarioId) ?? `usuario #${c.forzadoPorUsuarioId}`}.` : "";
    evento({
      tipo: TIPO_EVENTO_AUDITORIA.CORTE,
      instante: c.corteEn,
      autor: autor(usuarios.get(c.iniciadoPorUsuarioId), operadores.get(c.iniciadoPorOperadorId)),
      concepto:
        `Corte de caja: se congeló el esperado en ${fmt(esperadoCorte)} y la caja dejó de vender` +
        (relevadoPor ? `; la relevó ${relevadoPor.caja} (caja #${relevadoPor.cajaId})` : "") +
        "." +
        forzado,
      esperado: plata(esperadoCorte),
      relevadoPor,
      ...ajusteDe("CierrePreparacion", c.id, { esperado: c.efectivoEsperadoCorte }),
    });
    if (c.canceladoEn) {
      evento({
        tipo: TIPO_EVENTO_AUDITORIA.CORTE_CANCELADO,
        instante: c.canceladoEn,
        autor: autor(usuarios.get(c.canceladoPorUsuarioId), null),
        concepto: `Se canceló el corte y la caja volvió a operar (reapertura)${c.motivoCancelacion ? `: ${c.motivoCancelacion}` : ""}`,
      });
    }
    if (c.cerradoSinConteoEn) {
      evento({
        tipo: TIPO_EVENTO_AUDITORIA.CIERRE_SIN_CONTEO,
        instante: c.cerradoSinConteoEn,
        autor: autor(usuarios.get(c.cerradoSinConteoPorUsuarioId), null),
        concepto: `Cerró la caja sin contar${c.motivoCierreSinConteo ? `: ${c.motivoCierreSinConteo}` : ""}`,
        esperado: plata(esperadoCorte),
      });
    }
  }

  // Los arqueos y el cierre, tal como se guardaron. El retiro de un arqueo es
  // también un movimiento de caja: va UNA vez, acá, con el movimiento nombrado.
  // Con los valores que tenían al guardarse: una anulación posterior reescribe
  // el esperado y la diferencia del arqueo FINAL, y eso va aparte.
  const arqueosAlMomento = arqueos.map((a) => ({
    ...a,
    efectivoEsperado: alMomento("ArqueoCaja", a.id, "efectivoEsperado", a.efectivoEsperado),
    diferencia: alMomento("ArqueoCaja", a.id, "diferencia", a.diferencia),
  }));
  const actual = new Map(arqueos.map((a) => [a.id, a]));
  const tramos = new Map(arqueosDeCaja(arqueosAlMomento).map((a) => [a.id, a.tramo]));
  const movimientoDeArqueo = new Set();
  // El retiro con arqueo se cuenta desde el arqueo, pero el origen lo guardó su
  // movimiento de caja (`CajaMovimiento.origen`): se toma de ahí.
  const origenDelMovimientoDeCaja = new Map(
    (movimientos.movimientos || []).filter((m) => EVENTO_DEL_MOVIMIENTO[m.tipo] && m.origen).map((m) => [m.id, m.origen])
  );
  for (const a of arqueosAlMomento) {
    if (a.cajaMovimientoRetiroId != null) movimientoDeArqueo.add(a.cajaMovimientoRetiroId);
    const final = a.tipo === "FINAL";
    const retirado = num(a.efectivoRetirado);
    const quien = autor(a.realizadoPorNombre ?? a.usuarioNombre, a.operadorNombre);
    const cuentas = {
      esperado: plata(a.efectivoEsperado),
      contado: plata(a.efectivoContado),
      diferencia: plata(a.diferencia),
      diferenciaDelTramo: tramos.get(a.id) ?? null,
    };
    if (final) {
      evento({
        tipo: TIPO_EVENTO_AUDITORIA.CIERRE,
        instante: a.fechaHora,
        autor: quien,
        concepto: `Cerró la caja: esperado ${fmt(a.efectivoEsperado)}, contado ${fmt(a.efectivoContado)}, diferencia ${fmt(a.diferencia)}`,
        ...cuentas,
        ...ajusteDe("ArqueoCaja", a.id, { esperado: actual.get(a.id).efectivoEsperado, diferencia: actual.get(a.id).diferencia }),
      });
    } else {
      evento({
        tipo: retirado == null ? TIPO_EVENTO_AUDITORIA.ARQUEO : TIPO_EVENTO_AUDITORIA.RETIRO,
        instante: a.fechaHora,
        autor: quien,
        concepto:
          retirado == null
            ? `Arqueo: contó ${fmt(a.efectivoContado)} contra ${fmt(a.efectivoEsperado)} esperado`
            : `Retiro con arqueo: retiró ${fmt(retirado)}; diferencia acumulada ${fmt(a.diferencia)}`,
        importe: retirado,
        arqueoId: a.id,
        movimientoId: a.cajaMovimientoRetiroId ?? null,
        origen: (a.cajaMovimientoRetiroId != null && origenDelMovimientoDeCaja.get(a.cajaMovimientoRetiroId)) || ORIGEN_SIN_DATO,
        ...cuentas,
      });
    }
  }
  // Una caja cerrada sin arqueo FINAL (cierre viejo o sin conteo): el cierre es
  // el que quedó en el turno.
  const huboSinConteo = cortes.some((c) => c.cerradoSinConteoEn);
  if (caja.cierre && !arqueos.some((a) => a.tipo === "FINAL") && !huboSinConteo) {
    evento({
      tipo: TIPO_EVENTO_AUDITORIA.CIERRE,
      instante: caja.cierre,
      autor: autor(caja.cerradoPorNombre, null),
      concepto: "Cerró la caja (sin arqueo final guardado)",
      esperado: plata(alMomento("Turno", caja.id, "montoEsperadoEfectivo", caja.montoEsperadoEfectivo)),
      contado: plata(caja.montoRealEfectivo),
      diferencia: plata(alMomento("Turno", caja.id, "diferenciaEfectivo", caja.diferenciaEfectivo)),
      ...ajusteDe("Turno", caja.id, { esperado: caja.montoEsperadoEfectivo, diferencia: caja.diferenciaEfectivo }),
    });
  }

  for (const r of retirosCancelados) {
    evento({
      tipo: TIPO_EVENTO_AUDITORIA.RETIRO_CANCELADO,
      instante: r.canceladoEn,
      autor: autor(usuarios.get(r.canceladoPorUsuarioId), null),
      concepto: `Se abandonó un retiro sin mover plata${r.motivoCancelacion ? `: ${r.motivoCancelacion}` : ""}`,
    });
  }

  for (const m of movimientos.movimientos || []) {
    const tipo = EVENTO_DEL_MOVIMIENTO[m.tipo];
    if (!tipo || movimientoDeArqueo.has(m.id)) continue;
    evento({
      tipo,
      instante: m.instante,
      autor: autor(m.autor, null),
      origen: m.origen ?? ORIGEN_SIN_DATO,
      concepto: m.concepto,
      importe: m.importe,
      signoEnElEsperado: m.signo,
      movimientoId: m.id,
    });
  }

  const tesoreria = verificaciones == null ? null : verificaciones.map((v) => verificacionDeLaCaja(v, caja.id, operadores));
  for (const v of tesoreria || []) {
    const conjunto = v.cantidadDeCajas > 1 ? ` (el conteo es de ${v.cantidadDeCajas} cajas juntas)` : "";
    evento({
      tipo: TIPO_EVENTO_AUDITORIA.VERIFICACION_TESORERIA,
      instante: v.verificadaEn,
      autor: v.verificadaPor,
      concepto: `Tesorería verificó el efectivo: declarado ${fmt(v.declaradoTotal)}, contado ${fmt(v.verificado)}, diferencia ${fmt(v.diferencia)}${conjunto}`,
      importe: v.declaradoDeEstaCaja,
      esperado: v.declaradoTotal,
      contado: v.verificado,
      diferencia: v.diferencia,
      verificacionId: v.verificacionId,
    });
    if (v.anuladaEn) {
      evento({
        tipo: TIPO_EVENTO_AUDITORIA.VERIFICACION_ANULADA,
        instante: v.anuladaEn,
        autor: v.anuladaPor,
        concepto: `Se anuló la verificación de Tesorería #${v.verificacionId}${v.motivoAnulacion ? `: ${v.motivoAnulacion}` : ""}`,
        verificacionId: v.verificacionId,
      });
    }
  }

  if (caja.anuladoEn) {
    evento({ tipo: TIPO_EVENTO_AUDITORIA.CAJA_ANULADA, instante: caja.anuladoEn, autor: autor(null, null), concepto: "Se anuló la caja" });
  }

  const lineaDeTiempo = eventos
    .map((e, i) => ({ e, i }))
    .sort((a, b) => new Date(a.e.instante) - new Date(b.e.instante) || a.i - b.i)
    .map(({ e }) => e);

  const filasCorreccion = [...correcciones]
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt) || a.id - b.id)
    .map((c) => correccionDeLaCaja(c, { caja, usuarios, operadores, numeros, origenDeAnulacion }));

  const posterioresAlCierre = [
    ...lineaDeTiempo
      .filter((e) => e.posteriorAlCierre && e.signoEnElEsperado != null && e.signoEnElEsperado !== 0)
      .map((e) => ({ clase: "movimiento", cajaId: caja.id, caja: nombre, tipo: e.tipo, instante: e.instante, autor: e.autor, concepto: e.concepto, importe: e.importe })),
    ...filasCorreccion
      .filter((c) => c.posteriorAlCierre && cambioNumeros(c))
      .map((c) => ({
        clase: c.tipo,
        cajaId: caja.id,
        caja: nombre,
        tipo: c.tipo,
        instante: c.instante,
        autor: c.autor,
        concepto: `${c.tipo === TIPO_CORRECCION_AUDITORIA.ANULACION ? "Anulación" : "Corrección"} de la venta #${c.venta ?? c.ventaId}${c.motivo ? `: ${c.motivo}` : ""}`,
        importe: c.diferencia,
        esperado: c.esperado,
        cierreAjustado: c.cierreAjustado,
      })),
  ].sort((a, b) => new Date(a.instante) - new Date(b.instante));

  const diferencias = diferenciasDeLaCaja({ caja, detalle, tesoreria });

  return {
    caja: {
      id: caja.id,
      nombre,
      operadorId: caja.operadorId ?? null,
      estado: detalle?.estado ?? null,
      apertura: caja.apertura,
      cierre: caja.cierre ?? null,
    },
    lineaDeTiempo,
    correcciones: filasCorreccion,
    posterioresAlCierre,
    diferencias,
    tesoreriaVisible: verificaciones != null,
  };
}

/** Una verificación de Tesorería mirada desde una caja: cuánto de lo declarado era de ella. */
export function verificacionDeLaCaja(v, cajaId, operadores = new Map()) {
  const propias = (v.entregas || []).filter((e) => e.turnoId === cajaId);
  const declaradoC = propias.reduce((s, e) => s + aCentavos(e.montoDeclarado), 0);
  return {
    verificacionId: v.id,
    vigente: v.vigente === true,
    verificadaEn: v.verificadaEn,
    verificadaPor: autor(v.verificadaPor?.nombre, v.verificadaPorOperadorId == null ? null : operadores.get(v.verificadaPorOperadorId) ?? null),
    declaradoDeEstaCaja: desdeCentavos(declaradoC),
    declaradoTotal: plata(v.importeDeclarado),
    verificado: plata(v.importeVerificado),
    diferencia: plata(v.diferencia),
    cantidadDeCajas: v.cantidadDeCajas ?? 1,
    diferenciaEsDeEstaCaja: (v.cantidadDeCajas ?? 1) === 1,
    observacion: v.observacion ?? null,
    anuladaEn: v.anuladaEn ?? null,
    anuladaPor: autor(v.anuladaPor?.nombre, null),
    motivoAnulacion: v.motivoAnulacion ?? null,
  };
}

/**
 * Esperado contra contado al cierre —los números de `resumenDeCaja`, los mismos
 * de Turnos y cierres y del arqueo— y contra la verificación de Tesorería.
 */
export function diferenciasDeLaCaja({ caja, detalle, tesoreria }) {
  const diferencia = detalle?.diferencia ?? null;
  const vigentes = (tesoreria || []).filter((v) => v.vigente);
  const conDiferencia =
    (diferencia != null && aCentavos(diferencia) !== 0) || vigentes.some((v) => aCentavos(v.diferencia) !== 0);
  return {
    cajaId: caja.id,
    caja: nombreDeCaja(caja),
    estado: detalle?.estado ?? null,
    esperado: detalle?.efectivo?.teniaQueHaber ?? null,
    contado: detalle?.efectivo?.contado ?? null,
    diferencia,
    diferenciaGuardada: detalle?.diferenciaGuardada ?? null,
    coincideConGuardada: detalle?.coincideConGuardada ?? null,
    tesoreria:
      tesoreria == null
        ? null
        : vigentes.map((v) => ({
            verificacionId: v.verificacionId,
            declaradoDeEstaCaja: v.declaradoDeEstaCaja,
            declaradoTotal: v.declaradoTotal,
            verificado: v.verificado,
            diferencia: v.diferencia,
            cantidadDeCajas: v.cantidadDeCajas,
            diferenciaEsDeEstaCaja: v.diferenciaEsDeEstaCaja,
          })),
    conDiferencia,
  };
}

/**
 * El resumen de varias auditorías. Una verificación que cubre varias cajas se
 * suma UNA vez: su diferencia es del acto, no de cada caja.
 */
export function resumenDeAuditorias(auditorias = []) {
  const correcciones = auditorias.flatMap((a) => a.correcciones);
  const vistas = new Map();
  for (const a of auditorias) for (const v of a.diferencias.tesoreria || []) vistas.set(v.verificacionId, v);
  const sumaC = auditorias.reduce((s, a) => s + (a.diferencias.diferencia == null ? 0 : aCentavos(a.diferencias.diferencia)), 0);
  const tesoreriaC = [...vistas.values()].reduce((s, v) => s + aCentavos(v.diferencia), 0);
  return {
    cajas: auditorias.length,
    correcciones: correcciones.filter((c) => c.tipo === TIPO_CORRECCION_AUDITORIA.CORRECCION).length,
    anulaciones: correcciones.filter((c) => c.tipo === TIPO_CORRECCION_AUDITORIA.ANULACION).length,
    cambiosPosterioresAlCierre: auditorias.reduce((s, a) => s + a.posterioresAlCierre.length, 0),
    cajasConDiferencia: auditorias.filter((a) => a.diferencias.conDiferencia).length,
    sumaDiferenciasAlCierre: desdeCentavos(sumaC),
    sumaDiferenciasTesoreria: auditorias.some((a) => a.tesoreriaVisible) ? desdeCentavos(tesoreriaC) : null,
  };
}
