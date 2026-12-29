// lib/precios/origenDeCosto.js
//
// POR QUÉ CAMBIÓ UN COSTO: EL CONTRATO DE ORÍGENES PARA EL LIBRO DE COSTOS.
//
// El Libro de Costos lo escriben triggers sobre `ProductoBase`, `ProductoLocal`
// y `Local` (`prisma/migrations/20260929120000_libro_costos`), que ven QUÉ
// costo quedó pero no POR QUÉ. El porqué lo declara cada escritor que lo puede
// declarar sin cambiar su estructura, y el trigger lo lee de estas
// configuraciones —`libro_costo_origen()`—. Hasta que el libro se active, nadie
// las lee: declarar no cambia ni un valor ni una escritura.
//
// El mecanismo es el del libro físico —`lib/libros/origenDeTransaccion.js`—, con
// sus propias configuraciones para que un origen de stock y uno de costo
// declarados en la misma transacción no se pisen.
//
// ── LA DIFERENCIA CON EL LIBRO FÍSICO, Y ES A PROPÓSITO ────────────────────
//
// `declararOrigenDeStock` RECHAZA una declaración mal hecha. Ésta la DESCARTA y
// avisa por consola: la escritura sigue y queda como SIN_ORIGEN. El origen es
// metadata, y una compra o una lista de proveedor no se pueden caer por su
// metadata. Que un escritor declare bien lo prueban los candados, no la
// producción.
//
// ── LA LISTA ES CERRADA ────────────────────────────────────────────────────
//
// A diferencia del libro físico, acá no vale cualquier identificador: vale uno
// de `ORIGEN_COSTO`. Cada uno sale de un escritor que existe hoy —el censo está
// en `origenDeCosto.test.mjs`, y se pone rojo si aparece uno nuevo sin
// clasificar—. Un nombre nuevo se agrega junto con su escritor, nunca antes.
//
// ── QUÉ SE CENSA ───────────────────────────────────────────────────────────
//
// Todo lo que el Libro va a versionar, no solo `precio_costo`: altas, cambios y
// bajas de ProductoBase —costo y escala: factor de pack, unidad, peso de
// referencia, peso fijo, modos de compra y de venta, combo— y de ProductoLocal
// —costo, y a qué local o base pertenece—; el cambio de `Local.es_deposito`; y
// la baja de un Grupo, que arrastra en cascada a sus ProductoBase. El censo con
// cada escritor clasificado está en `origenDeCosto.test.mjs`.
//
// ── LO QUE QUEDA SIN_ORIGEN, Y POR QUÉ ─────────────────────────────────────
//
// Escriben con el cliente raíz y sin transacción, y ahí un `set_config` local
// muere antes de la escritura. Declarar exigiría envolverlos en una
// transacción, y eso cambia su atomicidad o su estructura: hoy una falla a mitad
// deja lo que ya se escribió. No se envuelven para conseguir metadata.
//
//   - el autocompletado de ProductoLocal faltantes al listar stock
//     (`app/api/stock_locales/listar/route.js`);
//   - el cambio de depósito a local o al revés (`app/api/locales/[id]/route.js`,
//     PUT): un solo `local.update` suelto;
//   - la baja de un grupo (`app/api/grupos/[id]/route.js`, DELETE): la cascada
//     de la base borra sus ProductoBase sin ProductoLocal —con alguno, la
//     restricción de la clave la hace fallar—.
//
// El editor de producto estuvo en esta lista hasta el 2026-12-06: escribía con
// el cliente raíz. Desde la tanda 10 cada una de sus escrituras de precio va en
// su propia transacción —una sentencia sola ya era atómica; la propagación del
// costo, que son varias, pasa a ser todo o nada— y declara EDICION_PRODUCTO (o
// DESHACER_CAMBIO_PRECIO), con el usuario y la operación de
// `declararContextoDePrecio`. Sin eso la historia del precio no sabría quién
// cambió un precio desde la pantalla, que es el caso más común.
//
// `propagarCostoALocales` y `actualizarCostoRealProducto` no declaran: heredan
// el origen de quien los llama. Por eso la propagación del editor queda
// EDICION_PRODUCTO y la de una compra queda COMPRA_PROVEEDOR.

// Relativo y no con `@/`: lo importan piezas que también corren sin el cargador
// de alias, como `lib/combos/service.js`.
import { motivoDeClienteInvalido, escribirOrigenEnTransaccion } from "../libros/origenDeTransaccion.js";

/** Las configuraciones de PostgreSQL que va a leer el trigger del Libro de Costos. */
export const CONFIG_COSTO_ORIGEN = "erpazul.costo_origen";
export const CONFIG_COSTO_ORIGEN_REF = "erpazul.costo_origen_ref";

/**
 * Lo que va a escribir el trigger cuando nadie declaró. Es un valor válido e
 * informativo: el costo quedó registrado igual, lo que falta es la causa.
 */
export const SIN_ORIGEN_COSTO = "SIN_ORIGEN";

/**
 * Los orígenes, uno por escritor real. La referencia que acompaña a cada uno
 * está dicha al lado; si no se dice, va vacía.
 */
export const ORIGEN_COSTO = Object.freeze({
  // Cierre de la recepción de un pedido a proveedor: el costo real que decidió
  // el dueño, su propagación a las ubicaciones y el ProductoLocal que se crea
  // cuando compra un local. Referencia: el id del pedido.
  COMPRA_PROVEEDOR: "COMPRA_PROVEEDOR",
  // Anular esa recepción (2026-12-07): los costos que escribió vuelven al
  // valor que tenían antes, sacado del libro. Referencia: el id del pedido.
  ANULACION_RECEPCION: "ANULACION_RECEPCION",
  // Aplicar una lista de proveedor. Referencia: el id de la importación.
  LISTA_PROVEEDOR_APLICAR: "LISTA_PROVEEDOR_APLICAR",
  // Revertir una lista de proveedor aplicada. Referencia: el id de la importación.
  LISTA_PROVEEDOR_REVERTIR: "LISTA_PROVEEDOR_REVERTIR",
  // Actualización masiva de precios desde productos.
  ACTUALIZACION_MASIVA_PRECIOS: "ACTUALIZACION_MASIVA_PRECIOS",
  // Importar productos desde planilla (altas y actualizaciones).
  IMPORTACION_PRODUCTOS: "IMPORTACION_PRODUCTOS",
  // Importar productos desde stock. La ruta se borró el 2026-12-27: nadie lo
  // declara más, queda porque el historial lo lee.
  IMPORTACION_STOCK: "IMPORTACION_STOCK",
  // Alta de un producto desde el módulo de productos.
  ALTA_PRODUCTO: "ALTA_PRODUCTO",
  // Alta de un producto desde stock. También solo del historial (2026-12-27).
  ALTA_PRODUCTO_DESDE_STOCK: "ALTA_PRODUCTO_DESDE_STOCK",
  // Alta y edición de combos: su costo es la suma de los componentes. La
  // edición lleva de referencia el id del ProductoLocal del combo.
  COMBO_ALTA: "COMBO_ALTA",
  COMBO_EDICION: "COMBO_EDICION",
  // El ProductoLocal del destino que se crea al ENVIAR una transferencia.
  // Referencia: `venta:<id>` o `pos:<id>`, según de dónde salga.
  ALTA_POR_TRANSFERENCIA_ENVIO: "ALTA_POR_TRANSFERENCIA_ENVIO",
  // El ProductoLocal del destino que se crea al CONFIRMAR una recepción.
  // Referencia: el id de la transferencia.
  ALTA_POR_TRANSFERENCIA_RECEPCION: "ALTA_POR_TRANSFERENCIA_RECEPCION",
  // El ProductoLocal del ORIGEN que se crea al CANCELAR un remito cuyo
  // producto ya no estaba ahí (tanda 8, 2026-12-07): el mismo alta que la
  // recepción, para que la mercadería vuelva. Referencia: el id de la
  // transferencia.
  ALTA_POR_TRANSFERENCIA_CANCELACION: "ALTA_POR_TRANSFERENCIA_CANCELACION",
  // Los ProductoLocal que un local hereda del depósito de su grupo.
  // Referencia: el id del local que hereda.
  HERENCIA_DEL_DEPOSITO: "HERENCIA_DEL_DEPOSITO",
  // Promover un producto exclusivo al depósito: las ubicaciones que se crean.
  // Referencia: el id del ProductoBase.
  PROMOCION_A_DEPOSITO: "PROMOCION_A_DEPOSITO",
  // Eliminar un producto: la BAJA de sus ProductoLocal y de su ProductoBase.
  // Referencia: el id del ProductoBase.
  ELIMINACION_PRODUCTO: "ELIMINACION_PRODUCTO",
  // El reset operativo del administrador: la BAJA de todos los ProductoLocal y
  // ProductoBase. Referencia: el id del usuario que lo ejecutó.
  RESET_OPERATIVO: "RESET_OPERATIVO",
  // Cargar, cambiar o vaciar los sueltos por unidad (tercer nivel de empaque):
  // la versión de la ficha cambia de escala, no de costo. Referencia: el id del
  // ProductoBase.
  CAMBIO_DE_ESCALA: "CAMBIO_DE_ESCALA",
  // El editor de producto (2026-12-06): la ficha, la alineación del dueño, el
  // override de un local y la propagación del costo, cada escritura en su
  // propia transacción. Si entró por la pantalla o por el chat lo dice el
  // origen del PRECIO (`ORIGEN_PRECIO`, `contextoDePrecio.js`).
  EDICION_PRODUCTO: "EDICION_PRODUCTO",
  // `deshacer_cambio_precio` escribe por el mismo editor; ahí el costo queda
  // con este origen y la operación `deshacer:…`.
  DESHACER_CAMBIO_PRECIO: "DESHACER_CAMBIO_PRECIO",
  // Cambiar el factor del pack o la unidad de un producto, y su deshacer
  // (2026-12-08): la ficha cambia de presentación y el costo se reescribe para
  // conservar el valor por unidad (o el del bulto). Referencia: el id del
  // ProductoBase.
  CAMBIO_PRESENTACION: "CAMBIO_PRESENTACION",
  // Unificar productos duplicados y deshacerlo (2026-12-08): el principal
  // toma el costo elegido (convertido por unidad a su factor), y al deshacer
  // vuelve el suyo. Referencia: el id del ProductoBase principal.
  UNIFICACION: "UNIFICACION",
  // Cambiar la configuración operativa de un producto —unidad, compra, venta
  // en el depósito, stock, pedido, envío, peso— y su deshacer (2026-12-15,
  // `cambioDeConfiguracionServer.js`). No toca el costo, pero el Libro
  // versiona esas columnas, así que la versión nueva tiene que decir de dónde
  // salió. Referencia: el id del ProductoBase.
  CAMBIO_CONFIGURACION: "CAMBIO_CONFIGURACION",
  // La migración `20261229150000_regla_del_deposito`: el costo viejo de un local
  // pasa al de la ficha. Lo declara el SQL, una sola vez; acá queda porque el
  // historial lo lee. Referencia: el nombre de la migración.
  REGLA_DEL_DEPOSITO: "REGLA_DEL_DEPOSITO",
});

const VALIDOS = new Set(Object.values(ORIGEN_COSTO));

/** Por qué este origen no sirve, o null si es uno del contrato. */
export function motivoDeOrigenDeCostoInvalido(origen) {
  if (!VALIDOS.has(origen)) {
    return `El origen de costo tiene que ser uno de ORIGEN_COSTO: recibí ${JSON.stringify(origen)}`;
  }
  return null;
}

/**
 * Le dice al futuro trigger del Libro de Costos por qué van a cambiar costos en
 * ESTA transacción. Va con el `tx` de `prisma.$transaction`, antes de escribir.
 *
 * NUNCA lanza por una declaración mal hecha: la descarta, avisa y devuelve
 * false, y la escritura sigue como SIN_ORIGEN. Un error de la base sí se
 * propaga, como el de cualquier otra sentencia de la transacción.
 *
 * @param {object} tx
 * @param {{ origen: string, referencia?: string|number|null }} declaracion
 * @returns {Promise<boolean>} si quedó declarado
 */
export async function declararOrigenDeCosto(tx, { origen, referencia = null } = {}) {
  const motivo = motivoDeClienteInvalido(tx, "declararOrigenDeCosto") ?? motivoDeOrigenDeCostoInvalido(origen);
  if (motivo) {
    console.warn(`[origenDeCosto] no se declaró, queda ${SIN_ORIGEN_COSTO}: ${motivo}`);
    return false;
  }
  await escribirOrigenEnTransaccion(tx, {
    claveOrigen: CONFIG_COSTO_ORIGEN,
    claveReferencia: CONFIG_COSTO_ORIGEN_REF,
    origen,
    referencia,
  });
  return true;
}
