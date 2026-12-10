// lib/mcp/cajaDelChat.js
//
// LO QUE `consultar_caja` LE DEVUELVE AL CHAT, armado con lo que ya mandan las
// rutas de Turnos y cierres. Puro: no consulta nada y no calcula plata. Cada
// número es uno que la ruta ya trae —el esperado es `efectivo.teniaQueHaber`,
// el de `resumenDeCaja`, que es el cálculo del arqueo—; acá solo se elige qué
// mostrar, se filtra y se pagina.

import { ESTADO_TURNO } from "@/lib/caja/cierreRelevo";
import { RUTA_TURNOS_Y_CIERRES, urlDeCaja } from "@/lib/turnosYCierres/pantallaTurnosYCierres";

/** Cuántas cajas por página tiene la lista, y cuántos movimientos el detalle. */
export const CAJAS_POR_PAGINA = 20;
export const MOVIMIENTOS_POR_PAGINA = 50;

/** El estado de la caja, en criollo. */
export const ESTADO_DE_CAJA_EN_EL_CHAT = Object.freeze({
  [ESTADO_TURNO.ABIERTO]: "abierta",
  [ESTADO_TURNO.CIERRE_EN_PREPARACION]: "cerrando",
  [ESTADO_TURNO.CERRADO]: "cerrada",
  [ESTADO_TURNO.ANULADO]: "anulada",
});

export const ERROR_TIPO_SIN_TURNO = "El tipo de movimiento filtra el detalle de una caja: indicá también turnoId.";

/**
 * LAS CAJAS QUE MANDÓ LA RUTA, en una sola lista y con su día. Quien ve el local
 * recibe los turnos (`grupos`) con sus cajas; un cajero recibe las suyas
 * (`hoy` y `anteriores`), que ya traen el día.
 */
export function cajasDeLaRespuesta(datos) {
  if (datos?.vista === "MIS_CAJAS") return [...(datos.hoy || []), ...(datos.anteriores || [])];
  return (datos?.grupos || []).flatMap((g) => (g.cajas || []).map((c) => ({ ...c, dia: g.dia })));
}

/** Una caja (turno de un operador) para el chat: quién, cuándo y su efectivo. */
export function cajaParaElChat(c, { origen } = {}) {
  return {
    turnoId: c.id,
    caja: c.nombre,
    operadorId: c.operadorId ?? null,
    turno: c.turno,
    turnoOperativoId: c.turnoOperativoId ?? null,
    dia: c.dia ?? null,
    estado: ESTADO_DE_CAJA_EN_EL_CHAT[c.estado] || c.estado,
    apertura: { instante: c.apertura, quien: c.nombre },
    cierre: c.cierre ? { instante: c.cierre, quien: c.nombre, cuentaQueConfirmo: c.cerradaPor ?? null } : null,
    efectivo: {
      inicial: c.efectivo?.cambioInicial ?? 0,
      esperado: c.efectivo?.teniaQueHaber ?? 0,
      contado: c.efectivo?.contado ?? null,
      diferencia: c.diferencia ?? null,
    },
    formasDePago: (c.cobrado?.medios || []).map((m) => ({ medio: m.etiqueta, importe: m.monto, esFiado: m.esFiado === true })),
    tickets: c.metricas?.tickets ?? 0,
    link: `${origen ?? ""}${urlDeCaja(c.id)}`,
  };
}

/** ¿La caja pasa los filtros de la lista? */
export function cajaPasaFiltros(c, { desde, hasta, operadorId, turnoOperativoId } = {}) {
  if (desde && (!c.dia || c.dia < desde)) return false;
  if (hasta && (!c.dia || c.dia > hasta)) return false;
  if (operadorId != null && c.operadorId !== operadorId) return false;
  if (turnoOperativoId != null && c.turnoOperativoId !== turnoOperativoId) return false;
  return true;
}

/** Una página de una lista, con sus contadores. */
export function paginar(lista, pagina = 1, porPagina) {
  const totalPaginas = Math.max(1, Math.ceil(lista.length / porPagina));
  return { items: lista.slice((pagina - 1) * porPagina, pagina * porPagina), total: lista.length, pagina, totalPaginas };
}

/**
 * LAS CAJAS QUE UN CAJERO NO VE (2026-12-10): con alcance de sus propias cajas,
 * el ERP le muestra las últimas 30 y las más viejas no llegan. Si quedaron
 * afuera, se dice cuántas y que un rango más viejo vuelve vacío por eso.
 */
export function recorteDeMisCajas(datos) {
  const total = Number(datos?.totalDeCajas ?? 0);
  const mostradas = Number(datos?.cajasMostradas ?? 0);
  if (!(total > mostradas)) return null;
  return {
    mostradas,
    quedaronAfuera: total - mostradas,
    aviso: `Se miraron tus ${mostradas} cajas más nuevas de ${total}: quedaron afuera ${total - mostradas} más viejas, y un período anterior a ésas vuelve vacío por eso.`,
  };
}

/** La lista de cajas del período, filtrada y paginada. */
export function listaDeCajasParaElChat(datos, { desde, hasta, operadorId, turnoOperativoId, pagina = 1, origen } = {}) {
  const cajas = cajasDeLaRespuesta(datos)
    .filter((c) => cajaPasaFiltros(c, { desde, hasta, operadorId, turnoOperativoId }))
    .sort((a, b) => new Date(a.apertura) - new Date(b.apertura) || a.id - b.id)
    .map((c) => cajaParaElChat(c, { origen }));
  const p = paginar(cajas, pagina, CAJAS_POR_PAGINA);
  const recorte = recorteDeMisCajas(datos);
  return {
    ok: true,
    local: datos.local,
    periodo: { desde, hasta },
    cajas: p.items,
    total: p.total,
    pagina: p.pagina,
    totalPaginas: p.totalPaginas,
    ...(recorte ? { recorte } : {}),
    link: `${origen ?? ""}${RUTA_TURNOS_Y_CIERRES}`,
  };
}

/** El detalle de una caja con sus movimientos, filtrados por tipo y paginados. */
export function detalleDeCajaParaElChat(datos, { tipo, pagina = 1, origen } = {}) {
  const movimientos = (datos.movimientos || []).filter((m) => !tipo || m.tipo === tipo);
  const p = paginar(movimientos, pagina, MOVIMIENTOS_POR_PAGINA);
  return {
    ok: true,
    local: datos.local,
    caja: cajaParaElChat({ ...datos.caja, dia: datos.caja?.fechaOperativa ? String(datos.caja.fechaOperativa).slice(0, 10) : null }, { origen }),
    esperado: datos.esperado,
    cuadra: datos.cuadra,
    movimientos: p.items,
    total: p.total,
    pagina: p.pagina,
    totalPaginas: p.totalPaginas,
    nota:
      "signo: +1 suma al efectivo esperado, -1 resta, 0 no entra (ventas por otros medios, la entrega del cierre, ventas anuladas, internas o corregidas). " +
      "origen: 'chat', 'pantalla' o 'POS', el que guardó cada movimiento de caja al crearse; en los de antes de guardarlo, el de la Bitácora para el alta de un gasto o un pago a proveedor y para su anulación —cada una con el suyo— ('pantalla' ahí incluye el POS); una venta anulada, el de su anulación en la Bitácora; sin dato, null.",
    link: `${origen ?? ""}${urlDeCaja(datos.caja?.id)}`,
  };
}
