// lib/stock/libro/origenesDeStock.js
//
// LOS NOMBRES DEL LIBRO HISTÓRICO FÍSICO DE STOCK, SIN NADA DE SERVIDOR.
//
// Salió de `libroStock.js` el 2026-12-07, tal cual estaba. La pantalla de
// Control de stock y la de Stock diario los usan en el navegador (por
// `controlStock.js` y `stockDiarioApi.js`), y `libroStock.js` escribe: declara
// el origen en la transacción y la anota en la prueba del MCP, que usa
// `node:async_hooks`. Cuando `libroStock.js` empezó a importar eso, `next build`
// se cortó. `libroStock.js` re-exporta todo esto: quien escribe sigue
// importando de ahí; lo que llega al navegador importa de acá. El candado es
// `scripts/soloServidorFueraDelNavegador.test.mjs`.
//
// El SQL no puede importar estos nombres, así que `libroStock.test.mjs` exige
// que la migración diga exactamente lo mismo.

import { TZ_AR } from "../../fechas/formatearFechaHora.js";
import { FORMA_DEL_ORIGEN } from "../../libros/formaDelOrigen.js";

/** La zona con la que la base calcula el día argentino de cada movimiento. */
export const ZONA_DEL_LIBRO = TZ_AR;

/** Las configuraciones de PostgreSQL que lee el trigger. */
export const CONFIG_ORIGEN = "erpazul.stock_origen";
export const CONFIG_ORIGEN_REF = "erpazul.stock_origen_ref";

/** Lo que el trigger escribe cuando nadie declaró un origen. */
export const SIN_ORIGEN = "SIN_ORIGEN";

/** El origen de las filas del punto cero. */
export const ORIGEN_ACTIVACION = "ACTIVACION_DEL_LIBRO";

/**
 * POR QUÉ CAMBIÓ EL STOCK: un origen por cada operación que escribe `StockLocal`.
 *
 * La referencia es el id del DOCUMENTO que explica el movimiento, en texto. El
 * origen dice de qué tabla es, así que no lleva prefijo. Está dicha al lado de
 * cada uno; si dice "sin referencia", va vacía a propósito.
 *
 * Una misma transacción puede escribir movimientos de documentos distintos —una
 * venta interna consume por VENTA y reserva tránsito por TRANSFERENCIA_ENVIO—.
 * Por eso se declara antes de CADA tramo, no una vez por transacción.
 */
export const ORIGEN_STOCK = Object.freeze({
  // El consumo de una venta del POS. Referencia: Venta.id.
  VENTA: "VENTA",
  // La corrección completa de una venta. Referencia: VentaCorreccion.id.
  CORRECCION_VENTA: "CORRECCION_VENTA",
  // La anulación de una venta, que devuelve lo consumido. Referencia: el
  // VentaCorreccion de tipo ANULACION.
  ANULACION_VENTA: "ANULACION_VENTA",
  // Lo que se lleva el personal: sale del stock como una venta, pero no es
  // una venta. Referencia: ConsumoPersonal.id.
  CONSUMO_PERSONAL: "CONSUMO_PERSONAL",
  // La recepción de un pedido a proveedor. Referencia: PedidoProveedor.id.
  COMPRA_PROVEEDOR: "COMPRA_PROVEEDOR",
  // La anulación de esa recepción (2026-12-07): sale del stock exactamente lo
  // que la recepción ingresó. Referencia: PedidoProveedor.id, el mismo de la
  // recepción que se anula.
  ANULACION_RECEPCION: "ANULACION_RECEPCION",
  // El envío de una transferencia: descuento y tránsito del origen.
  // Referencia: Transferencia.id.
  TRANSFERENCIA_ENVIO: "TRANSFERENCIA_ENVIO",
  // La recepción: el destino suma, el origen libera el tránsito y ajusta la
  // diferencia. Referencia: Transferencia.id.
  TRANSFERENCIA_RECEPCION: "TRANSFERENCIA_RECEPCION",
  // La cancelación de una transferencia enviada. Referencia: Transferencia.id.
  TRANSFERENCIA_CANCELACION: "TRANSFERENCIA_CANCELACION",
  // Sumar, restar o fijar desde Stock Locales. Referencia: AuditoriaStock.id,
  // que tiene la causa y el detalle.
  AJUSTE_MANUAL: "AJUSTE_MANUAL",
  // El Control de stock: cada conteo, su corrección o su borrado, y los
  // productos que nadie contó y quedan en cero al terminar. Referencia:
  // ControlStock.id. La fila de cada producto está en AuditoriaStock, con el
  // mismo `controlStockId`.
  AJUSTE_POR_CONTROL: "AJUSTE_POR_CONTROL",
  // La fila que se crea en cero para poder configurar mínimo y máximo. Sin
  // referencia: los límites no mueven cantidad, y su AuditoriaStock se escribe
  // con los valores que devuelve la base, después de la fila.
  LIMITES_STOCK: "LIMITES_STOCK",
  // Alta de un producto desde el módulo de productos. Sin referencia, como en
  // el Libro de Costos.
  ALTA_PRODUCTO: "ALTA_PRODUCTO",
  // Alta de un producto desde stock. Sin referencia. La ruta se borró el
  // 2026-12-27: nadie lo declara más, queda porque el historial lo lee.
  ALTA_PRODUCTO_DESDE_STOCK: "ALTA_PRODUCTO_DESDE_STOCK",
  // Las filas en cero que el listado de Stock Locales completa para los
  // productos que no tenían. Referencia: el id del local.
  ALTA_AL_LISTAR_STOCK: "ALTA_AL_LISTAR_STOCK",
  // Importar productos desde planilla. Sin referencia.
  IMPORTACION_PRODUCTOS: "IMPORTACION_PRODUCTOS",
  // Importar productos desde stock. Sin referencia. También solo del historial
  // (2026-12-27).
  IMPORTACION_STOCK: "IMPORTACION_STOCK",
  // Promover un producto exclusivo al depósito. Referencia: ProductoBase.id.
  PROMOCION_A_DEPOSITO: "PROMOCION_A_DEPOSITO",
  // Las filas que un local hereda del depósito. Referencia: el id del local.
  HERENCIA_DEL_DEPOSITO: "HERENCIA_DEL_DEPOSITO",
  // Eliminar un producto. Referencia: ProductoBase.id.
  ELIMINACION_PRODUCTO: "ELIMINACION_PRODUCTO",
  // El reset operativo del administrador. Referencia: el id del usuario.
  RESET_OPERATIVO: "RESET_OPERATIVO",
  // Cargar, cambiar o vaciar los sueltos por unidad de un producto (tercer
  // nivel de empaque): la misma mercadería pasa a contarse en otra escala, y
  // el stock, el tránsito y los límites se multiplican o se dividen. No es un
  // movimiento de mercadería. Referencia: ProductoBase.id.
  CAMBIO_DE_ESCALA: "CAMBIO_DE_ESCALA",
  // Cambiar el factor del pack o la unidad de un producto (2026-12-08): solo
  // escribe stock una CORRECCIÓN que conserva los bultos —los bultos enteros
  // pasan a valer el factor nuevo—, y su deshacer. No es una entrada, una
  // salida ni una diferencia de conteo. Referencia: ProductoBase.id.
  CAMBIO_PRESENTACION: "CAMBIO_PRESENTACION",
  // Unificar productos duplicados (2026-12-08): en cada ubicación sale del
  // duplicado y entra al principal la misma cantidad; neto cero en la empresa.
  // No es compra, venta ni diferencia de conteo. Referencia: la operación de la
  // unificación (el uuid que guarda la Bitácora).
  UNIFICACION: "UNIFICACION",
  // Deshacerla: el principal devuelve a cada duplicado lo que recibió.
  // Referencia: la operación del deshacer.
  DESHACER_UNIFICACION: "DESHACER_UNIFICACION",
});

/**
 * LOS ORÍGENES QUE NOMBRAN SU DOCUMENTO en `origenRef`, cada uno con la tabla
 * de ese documento cuando hay una (null: la referencia es un id que no es de un
 * documento, como el local de un alta al listar o la operación de una
 * unificación). Los que no están acá van sin referencia a propósito (los
 * límites, las altas, las importaciones). Lo lee el detector de movimientos
 * sin comprobante (`lib/anomalias/detectoresCompras.js`).
 */
export const ORIGENES_CON_REFERENCIA = Object.freeze({
  [ORIGEN_STOCK.VENTA]: "venta",
  [ORIGEN_STOCK.CORRECCION_VENTA]: "ventaCorreccion",
  [ORIGEN_STOCK.ANULACION_VENTA]: "ventaCorreccion",
  [ORIGEN_STOCK.CONSUMO_PERSONAL]: "consumoPersonal",
  [ORIGEN_STOCK.COMPRA_PROVEEDOR]: "pedidoProveedor",
  [ORIGEN_STOCK.ANULACION_RECEPCION]: "pedidoProveedor",
  [ORIGEN_STOCK.TRANSFERENCIA_ENVIO]: "transferencia",
  [ORIGEN_STOCK.TRANSFERENCIA_RECEPCION]: "transferencia",
  [ORIGEN_STOCK.TRANSFERENCIA_CANCELACION]: "transferencia",
  [ORIGEN_STOCK.AJUSTE_MANUAL]: "auditoriaStock",
  [ORIGEN_STOCK.AJUSTE_POR_CONTROL]: "controlStock",
  [ORIGEN_STOCK.ALTA_AL_LISTAR_STOCK]: null,
  [ORIGEN_STOCK.PROMOCION_A_DEPOSITO]: null,
  [ORIGEN_STOCK.HERENCIA_DEL_DEPOSITO]: null,
  [ORIGEN_STOCK.ELIMINACION_PRODUCTO]: null,
  [ORIGEN_STOCK.RESET_OPERATIVO]: null,
  [ORIGEN_STOCK.CAMBIO_DE_ESCALA]: null,
  [ORIGEN_STOCK.CAMBIO_PRESENTACION]: null,
  [ORIGEN_STOCK.UNIFICACION]: null,
  [ORIGEN_STOCK.DESHACER_UNIFICACION]: null,
});

export const TIPO_MOVIMIENTO = Object.freeze({
  ESTADO_INICIAL: "ESTADO_INICIAL",
  ALTA: "ALTA",
  CAMBIO: "CAMBIO",
  BAJA: "BAJA",
});

/**
 * Los triggers sin los cuales el libro deja de ser confiable. El verificador se
 * pone rojo si falta uno o si está deshabilitado.
 */
export const TRIGGERS_OBLIGATORIOS = Object.freeze([
  { tabla: "StockLocal", nombre: "StockLocal_libro" },
  { tabla: "ProductoBase", nombre: "ProductoBase_libro_reinterpretacion" },
  { tabla: "Local", nombre: "Local_libro_reinterpretacion" },
  { tabla: "MovimientoStock", nombre: "MovimientoStock_inmutable" },
  { tabla: "ReinterpretacionDeStock", nombre: "ReinterpretacionDeStock_inmutable" },
]);

/**
 * Los campos que cambian QUÉ SIGNIFICA `StockLocal.cantidad` sin cambiar el
 * número. Relevados en la auditoría de la etapa 1.c.2 leyendo
 * `lib/conversiones/stock.js` (`esFiambreFijo`) y quién escribe cada uno. Qué
 * combinación reinterpreta de verdad lo sigue decidiendo `esFiambreFijo`: la
 * base solo deja constancia de que el campo cambió.
 *
 * `sueltos_por_unidad` entró con `20261103230000_tercer_nivel_empaque`: con 20
 * sueltos por unidad la columna pasa a contar sueltos. La lista vigente del
 * trigger es la de la ÚLTIMA migración que lo crea, no la del libro original.
 */
export const CAMPOS_QUE_REINTERPRETAN = Object.freeze({
  ProductoBase: Object.freeze([
    "unidad_medida",
    "modoVentaDeposito",
    "pesoReferenciaKg",
    "modoCompraProveedor",
    "pesoEsFijo",
    "sueltos_por_unidad",
  ]),
  Local: Object.freeze(["es_deposito"]),
});

const RESERVADOS = new Set([SIN_ORIGEN, ORIGEN_ACTIVACION]);

// `declararOrigenDeStock` acepta cualquier identificador bien formado —las
// pruebas contra la base declaran los suyos, como PRUEBA_CARRERA—. Que la
// aplicación use SOLO los de `ORIGEN_STOCK` lo exige el censo, que lee cada
// llamada: una declaración que no nombra `ORIGEN_STOCK.X` se pone roja ahí.

/**
 * Un origen es un identificador en MAYÚSCULAS, y no uno de los que escribe el
 * propio libro. Devuelve el motivo del rechazo, o null si sirve.
 */
export function motivoDeOrigenInvalido(origen) {
  if (typeof origen !== "string" || !FORMA_DEL_ORIGEN.test(origen)) {
    return `El origen de stock tiene que ser un identificador en mayúsculas (A-Z, 0-9, _): recibí ${JSON.stringify(origen)}`;
  }
  if (RESERVADOS.has(origen)) {
    return `"${origen}" lo escribe el propio libro y no se declara`;
  }
  return null;
}
