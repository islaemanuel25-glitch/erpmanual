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

/** El comprobante de una recepción: qué se borraría y cómo está su pedido. */
export function huellaDelComprobante(comprobante, { estadoDelPedido = null, divisiones = [], surtidos = [] } = {}) {
  return {
    comprobante: comprobante.id,
    estado: comprobante.estado,
    estadoDelPedido,
    lineas: comprobante._count?.lineas ?? 0,
    vinculadas: comprobante.lineasVinculadas ?? 0,
    fotos: comprobante.fotos ?? 0,
    divisiones: divisiones.map((d) => [d.lineaId, ...d.partes]),
    surtidos: surtidos.map((s) => s.id),
  };
}

const plural = (k, uno, muchos) => `${k} ${k === 1 ? uno : muchos}`;

/**
 * QUÉ PASA CON LOS RENGLONES DIVIDIDOS Y LOS SURTIDOS AL BORRAR EL COMPROBANTE.
 *
 * Lo que hace HOY la ruta de borrar (`comprobantes/borrar/[id]`), sin
 * arreglarlo: el renglón del papel y sus partes son líneas del comprobante y se
 * van por cascada. Pero el surtido que la división anotó
 * (`CodigoProveedorSurtido`, `creadoPorLineaId` sin clave foránea) NO se borra:
 * queda apuntando a un renglón que ya no existe, con los vínculos de código que
 * dio de baja todavía de baja, y "deshacer la división" ya no lo puede sacar.
 *
 * @param divisiones `[{ lineaId, texto, partes: [id] }]` los renglones divididos del comprobante
 * @param surtidos   `[{ id, codigoInterno, candidatos: [id], vinculosDesactivados: [id] }]` los que creó esa división
 * @returns {{ divididos: string|null, surtidos: string|null }} null donde no hay nada que decir
 */
export function avisoDeLaDivision({ divisiones = [], surtidos = [] } = {}) {
  const divididos = divisiones.length
    ? `Tiene ${plural(divisiones.length, "renglón dividido", "renglones divididos")} en partes ` +
      `(${divisiones.map((d) => `"${d.texto}" en ${d.partes.length}`).join(", ")}): el renglón del papel y sus partes se borran con el comprobante.`
    : null;
  const huerfanos = surtidos.length
    ? `ATENCIÓN: la división dejó anotado como SURTIDO del proveedor ${surtidos.length === 1 ? "el código" : "los códigos"} ` +
      `${surtidos.map((s) => `"${s.codigoInterno}" (${plural((s.candidatos ?? []).length, "variedad", "variedades")})`).join(", ")}. ` +
      `Borrar el comprobante NO lo borra: queda huérfano. La próxima factura de ese proveedor con ese código va a pedir que se divida otra vez` +
      (surtidos.some((s) => (s.vinculosDesactivados ?? []).length)
        ? `, y ${surtidos.reduce((a, s) => a + (s.vinculosDesactivados ?? []).length, 0) === 1 ? "el vínculo de código que la división dio de baja sigue" : "los vínculos de código que la división dio de baja siguen"} de baja`
        : "") +
      `. Después de borrar, deshacer la división ya no lo puede sacar. Si no querés que quede, primero deshacé la división (deshacer_division_renglon) y después borrá el comprobante.`
    : null;
  return { divididos, surtidos: huerfanos };
}
