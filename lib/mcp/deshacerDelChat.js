// lib/mcp/deshacerDelChat.js
//
// LO QUE DICEN LAS HERRAMIENTAS DE DESHACER ANTES DE TOCAR NADA.
//
// Las cuatro herramientas de `herramientasDeshacer.js` corren la MISMA ruta del
// botón de la pantalla. Acá van las piezas puras que arman su previsualización:
// la huella del estado que se mostró —lo que tiene que seguir igual para que
// confirmar sea confirmar lo que se vio— y los avisos. Puro: no consulta nada.

import { jsonEstable } from "@/lib/mcp/confirmaciones";

/** ¿El estado de hoy es el que se mostró en la previsualización? */
export function mismaHuella(guardada, actual) {
  return jsonEstable(guardada ?? null) === jsonEstable(actual ?? null);
}

const n = (v) => (v === null || v === undefined || v === "" ? null : Number(v));

/** La venta en espera: su versión (la sube cada edición) y sus renglones. */
export function huellaDeLaVentaEnEspera(venta) {
  return {
    venta: venta.id,
    version: venta.version,
    renglones: (venta.renglones ?? []).map((r) => [r.productoLocalId ?? null, n(r.cantidad)]),
  };
}

/** El pedido a proveedor: estado, líneas, facturas vivas y pagos. */
export function huellaDelPedidoProveedor(pedido, { facturas = [], pagos = 0 } = {}) {
  return {
    pedido: pedido.id,
    estado: pedido.estado,
    lineas: (pedido.detalles ?? []).map((d) => [d.id, n(d.cantidad), n(d.precioCosto), d.unidad ?? null]),
    facturas: facturas.map((c) => [c.id, c.estado]),
    pagos: Number(pagos) || 0,
  };
}

/** El pedido al depósito: estado, líneas como las ve el depósito y lo por aceptar. */
export function huellaDelPedidoAlDeposito(encabezado, detalles = [], { empezado = false, porAceptar = [] } = {}) {
  return {
    pedido: encabezado.id,
    estado: encabezado.estado,
    empezado: Boolean(empezado),
    lineas: detalles.map((d) => [
      d.detalleId,
      n(d.sugerido),
      d.unidadSugerida ?? null,
      n(d.preparado),
      d.revisadoEn ? new Date(d.revisadoEn).toISOString() : null,
    ]),
    porAceptar: porAceptar.map((p) => [p.productoLocalId ?? null, n(p.agregar), p.unidad ?? null]),
  };
}

/** El comprobante de una recepción: qué se borraría, cómo está su pedido y qué se deshace. */
export function huellaDelComprobante(comprobante, { estadoDelPedido = null, divisiones = [], surtidos = [] } = {}) {
  return {
    comprobante: comprobante.id,
    estado: comprobante.estado,
    estadoDelPedido,
    lineas: comprobante._count?.lineas ?? 0,
    vinculadas: comprobante.lineasVinculadas ?? 0,
    fotos: comprobante.fotos ?? 0,
    divisiones: divisiones.map((d) => [d.lineaId, ...d.partes]),
    surtidos: surtidos.map((s) => [s.id, s.borrar === true, ...(s.reactivar ?? []), "|", ...(s.sigueUsandolo ?? [])]),
  };
}

const plural = (k, uno, muchos) => `${k} ${k === 1 ? uno : muchos}`;

/** Qué le pasa a un surtido al deshacer las divisiones, en criollo. */
function destinoDelSurtido(s) {
  const nombre = `el surtido "${s.codigoInterno}" (${plural((s.candidatos ?? []).length, "variedad", "variedades")})`;
  const vinculos = (s.reactivar ?? []).length
    ? `, y ${s.reactivar.length === 1 ? "vuelve a estar activo el vínculo de código que la división había dado de baja" : `vuelven a estar activos los ${s.reactivar.length} vínculos de código que la división había dado de baja`}`
    : "";
  if (s.borrar) return `${nombre} se borra, porque nació con la división${vinculos}`;
  if ((s.sigueUsandolo ?? []).length) return `${nombre} queda, porque lo sigue usando otro renglón dividido (${s.sigueUsandolo.join(", ")})`;
  return `${nombre} queda, porque ya era surtido antes de dividir${vinculos}`;
}

/**
 * QUÉ DIVISIONES DESHACE BORRAR EL COMPROBANTE, Y QUÉ LE PASA A CADA SURTIDO.
 *
 * Desde la tanda 6 del relevamiento la ruta de borrar deshace las divisiones
 * antes de borrar, con la misma función que el botón de deshacer
 * (`deshacerDivisionesDelComprobante`). Lo que sale acá lo calcula esa misma
 * regla (`divisionesQueDeshaceBorrar`): no se decide nada, se dice.
 *
 * @param divisiones `[{ lineaId, texto, partes: [id] }]` los renglones divididos del comprobante
 * @param surtidos   `[{ id, codigoInterno, candidatos, borrar, reactivar: [id], sigueUsandolo: [id] }]`
 * @returns {string|null} null si no tiene renglones divididos
 */
export function avisoDeLaDivision({ divisiones = [], surtidos = [] } = {}) {
  if (!divisiones.length) return null;
  return (
    `Antes de borrar se deshace${divisiones.length === 1 ? " la división de 1 renglón" : `n las divisiones de ${divisiones.length} renglones`} ` +
    `(${divisiones.map((d) => `"${d.texto}", en ${d.partes.length} partes`).join("; ")}), como el botón de deshacer.` +
    (surtidos.length ? ` Con eso, ${surtidos.map(destinoDelSurtido).join("; ")}.` : "")
  );
}
