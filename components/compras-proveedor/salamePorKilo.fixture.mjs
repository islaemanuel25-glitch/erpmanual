// UN FIAMBRE QUE SE PIDE POR PIEZA Y SE CUENTA POR KILO, EN LAS FILAS DE LA RECEPCIÓN.
//
// Las filas salen de la cadena real —`analizarLineas` → `filasDeConciliacion`—,
// con las columnas que la ruta de conciliación le pide a la base.

import { filasDeConciliacion } from "@/lib/compras-proveedor/comprobante/filasDeConciliacion";
import { analizarLineas, aplanarDetalles } from "@/lib/compras-proveedor/comprobante/analisisDeComprobante";

export const SALAME = {
  id: 9101, nombre: "Salame", factor_pack: null, precio_costo: 6000, unidad_medida: "kg", modoVentaDeposito: "PESO",
  modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 4, pesoEsFijo: false, pesoPromedioKg: null,
};

/** @param renglones  `[{ cantidad, pesoKg, neto }]`, todos del mismo producto */
export function filasDelSalame(renglones, { ficha = SALAME, pedidas = 10, unidad = "UNIDAD" } = {}) {
  const detalles = aplanarDetalles([{
    id: 1, cantidad: pedidas, unidad, precioCosto: ficha.precio_costo, cantidadRecibida: null, unidadesSueltas: null, kgRecibidos: null,
    motivoPrincipal: null, motivoDetalle: null, producto: { id: 11, baseId: ficha.id, base: ficha },
  }]);
  const lineas = renglones.map(({ cantidad, pesoKg = null, neto }, i) => ({
    id: 100 + i, orden: i + 1, textoCrudo: "SALAME", codigoProveedor: null, cantidad, pesoKg, netoUnitario: neto,
    subtotalImpreso: Math.round(cantidad * neto * 100) / 100, costoFinalRenglon: Math.round(cantidad * neto * 100) / 100,
    internoUnitario: null, subtotalCorregido: null, bonificacionPct: null, ivaPct: null, unidadElegida: null, enQueViene: "unidad",
    pedidoDetalleId: 1, productoLocalId: 11, precioPedidoPrevio: null, revisadoEnRecepcion: false, revisadoEnRecepcionAt: null,
  }));
  const comprobante = { id: 7, estado: "LEIDO", proveedor: { id: 5, nombre: "Fiambres", umbralRevisarPct: null, umbralSospechaBajaPct: null }, lineas };
  const contexto = {
    datos: [], catalogo: [ficha], catalogoNormalizado: [{ productoBaseId: ficha.id, nombre: ficha.nombre }],
    nombrePorBase: new Map([[ficha.id, ficha.nombre]]), datosPorBase: new Map([[ficha.id, ficha]]), decisionPorBase: new Map(),
  };
  const { grupos } = filasDeConciliacion({ comprobantes: [{ ...comprobante, lineas: analizarLineas({ comprobante, contexto, detallesPlanos: detalles, porProductoLocal: new Map([[11, { baseId: ficha.id }]]) }) }], detalles });
  // La ruta agrega la variación del proveedor a cada fila: sin receta, el 10 %.
  return grupos[0].filas.map((f) => ({ ...f, variacionNormalPct: 10 }));
}
