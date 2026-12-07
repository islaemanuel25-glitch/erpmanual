// lib/mcp/auditoriaCajaDelChat.js
//
// LA AUDITORÍA DE CAJA, como la devuelve `consultar_auditoria_caja`. Puro: junta
// las auditorías que mandó la ruta (una por caja), aplica los filtros, pagina la
// línea de tiempo y arma el resumen con `resumenDeAuditorias`. No hace cuentas de
// caja: los números son los de la ruta, que son los de Turnos y cierres.

import { RUTA_TURNOS_Y_CIERRES, urlDeCaja } from "@/lib/turnosYCierres/pantallaTurnosYCierres";
import {
  TIPO_CORRECCION_AUDITORIA,
  TIPO_EVENTO_AUDITORIA,
  resumenDeAuditorias,
} from "@/lib/turnosYCierres/auditoriaDeCaja";
import { paginar } from "@/lib/mcp/cajaDelChat";

/** Cuántos eventos de la línea de tiempo por página. */
export const EVENTOS_POR_PAGINA = 50;

/** Cuántas cajas audita una sola consulta por rango: más que eso, se pide achicar. */
export const MAX_CAJAS_AUDITADAS = 40;

/** Los tipos por los que se puede filtrar: los eventos y las dos clases de corrección. */
export const TIPOS_DE_EVENTO_FILTRABLES = Object.freeze([
  ...Object.values(TIPO_EVENTO_AUDITORIA),
  ...Object.values(TIPO_CORRECCION_AUDITORIA),
]);

export function errorDemasiadasCajas(cantidad) {
  return `El período tiene ${cantidad} cajas y la auditoría revisa hasta ${MAX_CAJAS_AUDITADAS} por consulta: achicá las fechas, filtrá por operador o pedí una caja con turnoId.`;
}

/** ¿La caja auditada pasa los filtros de caja? */
export function auditoriaPasaFiltros(a, { operadorId, soloConDiferencia, soloPosterioresAlCierre } = {}) {
  if (operadorId != null && a.caja?.operadorId !== operadorId) return false;
  if (soloConDiferencia && !a.diferencias?.conDiferencia) return false;
  if (soloPosterioresAlCierre && !(a.posterioresAlCierre || []).length) return false;
  return true;
}

/**
 * La respuesta de la herramienta.
 *
 * @param {Array} auditorias  lo que devolvió la ruta de auditoría, una por caja
 * @param {object} filtros    `tipoEvento` filtra la línea de tiempo y las
 *   correcciones (un tipo de evento deja las correcciones afuera, y al revés);
 *   `soloPosterioresAlCierre` deja solo lo que pasó después del cierre.
 */
export function auditoriaParaElChat(
  auditorias,
  { local, desde, hasta, turnoId, operadorId, tipoEvento, soloConDiferencia, soloPosterioresAlCierre, pagina = 1, origen } = {}
) {
  const cajas = (auditorias || []).filter((a) => auditoriaPasaFiltros(a, { operadorId, soloConDiferencia, soloPosterioresAlCierre }));
  const esCorreccion = Object.values(TIPO_CORRECCION_AUDITORIA).includes(tipoEvento);
  const pasaTipo = (tipo, deCorreccion) => !tipoEvento || (deCorreccion === esCorreccion && tipo === tipoEvento);
  const pasaCierre = (x) => !soloPosterioresAlCierre || x.posteriorAlCierre === true;

  const eventos = cajas
    .flatMap((a) => a.lineaDeTiempo || [])
    .filter((e) => pasaTipo(e.tipo, false) && pasaCierre(e))
    .map((e, i) => ({ e, i }))
    .sort((x, y) => new Date(x.e.instante) - new Date(y.e.instante) || x.i - y.i)
    .map(({ e }) => e);
  const correcciones = cajas
    .flatMap((a) => a.correcciones || [])
    .filter((c) => pasaTipo(c.tipo, true) && pasaCierre(c))
    .sort((x, y) => new Date(x.instante) - new Date(y.instante));
  const posterioresAlCierre = cajas
    .flatMap((a) => a.posterioresAlCierre || [])
    .filter((p) => !tipoEvento || p.tipo === tipoEvento)
    .sort((x, y) => new Date(x.instante) - new Date(y.instante));
  const p = paginar(eventos, pagina, EVENTOS_POR_PAGINA);
  // Sin ninguna caja auditada no se sabe si la sesión ve Tesorería: va en null.
  const auditadas = auditorias || [];
  const tesoreriaVisible = auditadas.length ? auditadas.some((a) => a.tesoreriaVisible) : null;

  return {
    ok: true,
    local: local ?? null,
    ...(turnoId ? { turnoId } : { periodo: { desde, hasta } }),
    resumen: resumenDeAuditorias(cajas),
    lineaDeTiempo: p.items,
    totalEventos: p.total,
    pagina: p.pagina,
    totalPaginas: p.totalPaginas,
    correcciones,
    posterioresAlCierre,
    diferencias: cajas.map((a) => a.diferencias),
    tesoreriaVisible,
    nota:
      "origen: 'chat', 'pantalla' o 'POS', el que guardó cada movimiento de caja al crearse; en los de antes de guardarlo, el de la Bitácora para el alta de un gasto o un pago a proveedor y para su anulación —cada una con el suyo— ('pantalla' ahí incluye el POS); la anulación de una venta, el de su fila de la Bitácora; el resto dice 'sin dato'. " +
      "La diferencia de una verificación de Tesorería es del conteo entero: si cubre varias cajas, no se reparte. " +
      "esperado.delta en null quiere decir que la corrección no dejó cómo saberlo." +
      (tesoreriaVisible === false ? " Sin permiso para ver Tesorería (tesoreria.ver): las verificaciones no se muestran." : ""),
    link: `${origen ?? ""}${turnoId ? urlDeCaja(turnoId) : RUTA_TURNOS_Y_CIERRES}`,
  };
}
