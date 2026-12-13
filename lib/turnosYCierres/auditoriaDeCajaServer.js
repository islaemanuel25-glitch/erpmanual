// lib/turnosYCierres/auditoriaDeCajaServer.js
//
// LOS HECHOS DE LA AUDITORÍA DE UNA CAJA, leídos de la base. Solo lee: no
// escribe nada, ni en la Bitácora. El armado es puro y vive en auditoriaDeCaja.js.
//
// Recibe la caja ya resuelta por `cajaDelModulo` —el mismo permiso y el mismo
// alcance que el detalle de Turnos y cierres— y reusa las lecturas que ya
// existen: los movimientos de `leerMovimientosDeLaCaja` (sobre los mismos hechos
// del detalle) y las verificaciones con el `SELECT_VERIFICACION` de Tesorería.
// Lo que lee aparte es lo que ninguna lectura traía: los cortes del cierre con
// relevo, los retiros abandonados, los autores de cada arqueo y las correcciones
// de las ventas.

import { formatoDeVerificacion, verificacionesDeLaCaja } from "../tesoreria/verificacionEfectivoLectura.js";
import { leerMovimientosDeLaCaja, planoDeCaja } from "./lecturaTurnosYCierresServer.js";
import { nombreDeCaja } from "./lecturaTurnosYCierres.js";
import { armarAuditoriaDeCaja } from "./auditoriaDeCaja.js";

const SELECT_CORTE = Object.freeze({
  id: true,
  turnoId: true,
  iniciadoPorUsuarioId: true,
  iniciadoPorOperadorId: true,
  iniciadoEn: true,
  corteEn: true,
  estado: true,
  efectivoEsperadoCorte: true,
  confirmadoEn: true,
  canceladoEn: true,
  canceladoPorUsuarioId: true,
  motivoCancelacion: true,
  cerradoSinConteoEn: true,
  cerradoSinConteoPorUsuarioId: true,
  motivoCierreSinConteo: true,
  forzadoPorUsuarioId: true,
});

const SELECT_ARQUEO = Object.freeze({
  id: true,
  tipo: true,
  fechaHora: true,
  efectivoEsperado: true,
  efectivoContado: true,
  diferencia: true,
  efectivoRetirado: true,
  cajaMovimientoRetiroId: true,
  usuario: { select: { nombre: true } },
  operador: { select: { nombre: true } },
  realizadoPor: { select: { nombre: true } },
});

// Sin `diffProductos` ni `impactoStock`: la auditoría de caja no los muestra.
const SELECT_CORRECCION = Object.freeze({
  id: true,
  ventaId: true,
  tipo: true,
  motivo: true,
  usuarioId: true,
  operadorId: true,
  turnoIdOriginal: true,
  turnoIdCorreccion: true,
  turnoCerrado: true,
  totalAnterior: true,
  totalNuevo: true,
  diferencia: true,
  snapshotAntes: true,
  snapshotDespues: true,
  impactoCaja: true,
  // Por dónde entró (2026-12-07); null en las de antes de la columna.
  origen: true,
  createdAt: true,
});

const SELECT_APERTURA = Object.freeze({
  id: true,
  apertura: true,
  operador: { select: { nombre: true } },
  vendedor: { select: { nombre: true } },
});

const ids = (lista) => [...new Set(lista.filter((v) => v != null))];

/**
 * ¿Esta caja abrió mientras otra del local estaba en su corte? Ése es el relevo.
 *
 * Un corte resuelto (confirmado, cerrado sin conteo o cancelado) releva a las
 * cajas que abrieron entre el corte y su resolución. Un corte SIN resolver no
 * tiene fin, y antes relevaba a todas las cajas que abrían después, para
 * siempre: el de la #1451 de Ayala (30/11, nunca confirmado) aparecía en cada
 * caja nueva del local. Regla (2026-12-13): un corte sin resolver releva solo
 * a la PRIMERA caja del local que abrió después de él. Si entre el corte y esta
 * apertura ya abrió otra caja del local, no hay relevo.
 *
 * "Otra caja que abrió antes" es la última apertura del local anterior a ésta
 * (a igual instante, la de id menor), sin las anuladas, igual que las aperturas
 * del local de la auditoría. El corte sin resolver tiene que ser POSTERIOR a esa
 * apertura.
 */
export async function leerCorteQueReleva(db, caja) {
  const anterior = await db.turno.findFirst({
    where: {
      localId: caja.localId,
      id: { not: caja.id },
      anuladoEn: null,
      OR: [{ apertura: { lt: caja.apertura } }, { apertura: caja.apertura, id: { lt: caja.id } }],
    },
    orderBy: [{ apertura: "desc" }, { id: "desc" }],
    select: { apertura: true },
  });
  return db.cierrePreparacion.findFirst({
    where: {
      localId: caja.localId,
      turnoId: { not: caja.id },
      corteEn: { lte: caja.apertura },
      OR: [
        { confirmadoEn: { gte: caja.apertura } },
        { cerradoSinConteoEn: { gte: caja.apertura } },
        { canceladoEn: { gte: caja.apertura } },
        {
          confirmadoEn: null,
          cerradoSinConteoEn: null,
          canceladoEn: null,
          ...(anterior && { corteEn: { gt: anterior.apertura } }),
        },
      ],
    },
    orderBy: { corteEn: "desc" },
    select: { turnoId: true, turno: { select: { id: true, ...SELECT_APERTURA } } },
  });
}

/**
 * @param {object} db
 * @param {object} leida  lo que devuelve `leerDetalleDeCaja` (vía `cajaDelModulo`)
 * @param {{ verTesoreria: boolean }} opciones  sin permiso de Tesorería, no se leen las verificaciones
 */
export async function leerAuditoriaDeCaja(db, leida, { verTesoreria = false } = {}) {
  const { caja, detalle } = leida;
  const [movimientos, cortes, retirosCancelados, arqueos, correcciones, verificaciones, cortaba] = await Promise.all([
    leerMovimientosDeLaCaja(db, leida),
    db.cierrePreparacion.findMany({ where: { turnoId: caja.id }, orderBy: { id: "asc" }, select: SELECT_CORTE }),
    db.retiroPreparacion.findMany({
      where: { turnoId: caja.id, canceladoEn: { not: null } },
      orderBy: { id: "asc" },
      select: { id: true, iniciadoPorUsuarioId: true, iniciadoPorOperadorId: true, canceladoEn: true, canceladoPorUsuarioId: true, motivoCancelacion: true },
    }),
    db.arqueoCaja.findMany({ where: { turnoId: caja.id }, orderBy: [{ fechaHora: "asc" }, { id: "asc" }], select: SELECT_ARQUEO }),
    db.ventaCorreccion.findMany({
      where: { OR: [{ turnoIdOriginal: caja.id }, { turnoIdCorreccion: caja.id }] },
      orderBy: { id: "asc" },
      select: SELECT_CORRECCION,
    }),
    verTesoreria ? verificacionesDeLaCaja(db, caja.id) : null,
    leerCorteQueReleva(db, caja),
  ]);

  const primerCorte = cortes.length ? cortes.map((c) => new Date(c.corteEn)).sort((a, b) => a - b)[0] : null;
  const usuariosIds = ids([
    ...cortes.flatMap((c) => [c.iniciadoPorUsuarioId, c.canceladoPorUsuarioId, c.cerradoSinConteoPorUsuarioId, c.forzadoPorUsuarioId]),
    ...retirosCancelados.map((r) => r.canceladoPorUsuarioId),
    ...correcciones.map((c) => c.usuarioId),
  ]);
  const operadoresIds = ids([
    ...cortes.map((c) => c.iniciadoPorOperadorId),
    ...correcciones.map((c) => c.operadorId),
    ...(verificaciones || []).map((v) => v.verificadaPorOperadorId),
  ]);
  const ventasIds = ids(correcciones.map((c) => c.ventaId));

  const [usuarios, operadores, ventas, aperturasDelLocal] = await Promise.all([
    usuariosIds.length ? db.usuario.findMany({ where: { id: { in: usuariosIds } }, select: { id: true, nombre: true } }) : [],
    operadoresIds.length ? db.operadorLocal.findMany({ where: { id: { in: operadoresIds } }, select: { id: true, nombre: true } }) : [],
    ventasIds.length ? db.venta.findMany({ where: { id: { in: ventasIds } }, select: { id: true, numero: true } }) : [],
    primerCorte
      ? db.turno.findMany({
          where: { localId: caja.localId, id: { not: caja.id }, anuladoEn: null, apertura: { gte: primerCorte } },
          orderBy: [{ apertura: "asc" }, { id: "asc" }],
          take: 20,
          select: SELECT_APERTURA,
        })
      : [],
  ]);

  const releva = cortaba?.turno ? planoDeCaja(cortaba.turno) : null;
  return armarAuditoriaDeCaja({
    caja,
    detalle,
    movimientos,
    arqueos: arqueos.map((a) => ({
      ...a,
      usuarioNombre: a.usuario?.nombre ?? null,
      operadorNombre: a.operador?.nombre ?? null,
      realizadoPorNombre: a.realizadoPor?.nombre ?? null,
    })),
    cortes,
    retirosCancelados,
    correcciones,
    verificaciones: verificaciones == null ? null : verificaciones.map(formatoDeVerificacion),
    aperturasDelLocal: aperturasDelLocal.map(planoDeCaja),
    relevaA: releva ? { cajaId: releva.id, caja: nombreDeCaja(releva) } : null,
    usuarios: new Map(usuarios.map((u) => [u.id, u.nombre])),
    operadores: new Map(operadores.map((o) => [o.id, o.nombre])),
    numeros: new Map(ventas.map((v) => [v.id, v.numero])),
  });
}
