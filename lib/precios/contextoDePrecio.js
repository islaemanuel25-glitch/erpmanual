// lib/precios/contextoDePrecio.js
//
// QUIÉN, POR QUÉ Y EN QUÉ OPERACIÓN CAMBIÓ UN PRECIO (tanda 10, 2026-12-06).
//
// La historia del precio de venta (`PrecioVentaVersion`) y el libro de costos
// los escriben triggers, que ven el antes y el después pero no quién ni por
// qué. Eso se lo deja quien escribe en tres configuraciones locales a la
// transacción, el mismo mecanismo que `declararOrigenDeCosto`
// (`lib/libros/origenDeTransaccion.js`):
//
//   · `erpazul.precio_usuario`    el usuario que hizo el cambio;
//   · `erpazul.precio_origen`     por dónde entró (`ORIGEN_PRECIO`);
//   · `erpazul.precio_operacion`  la operación que agrupa lo que hizo una misma
//                                 acción: es lo que se le pasa al deshacer.
//
// El origen del COSTO sigue siendo el de `declararOrigenDeCosto`: una compra
// sigue siendo COMPRA_PROVEEDOR en el libro de costos. Este origen es el del
// precio de venta; si nadie lo declara, el trigger usa el del costo.
//
// Como el de costos, una declaración mal hecha se DESCARTA y se avisa: la
// escritura sigue. El precio no se puede caer por su metadata.

import { randomUUID } from "node:crypto";

import { motivoDeClienteInvalido } from "../libros/origenDeTransaccion.js";
import { anotarTransaccionDePrueba } from "../auditoria/pruebaEnCurso.js";

export const CONFIG_PRECIO_USUARIO = "erpazul.precio_usuario";
export const CONFIG_PRECIO_ORIGEN = "erpazul.precio_origen";
export const CONFIG_PRECIO_OPERACION = "erpazul.precio_operacion";

/** Lo que escribe el trigger cuando nadie declaró ni el origen del precio ni el del costo. */
export const SIN_ORIGEN_PRECIO = "SIN_ORIGEN";

/**
 * Por dónde entró un cambio de precio. Uno por escritor que declara:
 *   · PANTALLA y MCP: el editor de producto, según quién lo llamó.
 *   · MASIVO: Actualización de precios (`/api/productos/precios/apply`).
 *   · LISTA_PROVEEDOR: aplicar una lista de proveedor.
 *   · RECALCULO_MARGEN: la venta que recalcula `propagarCostoALocales` al
 *     cambiar un costo desde el editor.
 *   · DESHACER: `deshacer_cambio_precio`, que escribe por el editor.
 */
export const ORIGEN_PRECIO = Object.freeze({
  PANTALLA: "PANTALLA",
  MCP: "MCP",
  MASIVO: "MASIVO",
  LISTA_PROVEEDOR: "LISTA_PROVEEDOR",
  RECALCULO_MARGEN: "RECALCULO_MARGEN",
  DESHACER: "DESHACER",
  // Anular una recepción confirmada: la venta vuelve con el costo
  // (`anularRecepcionServer.js`). Operación `anulacionrecepcion:<pedido>`.
  ANULACION_RECEPCION: "ANULACION_RECEPCION",
  // Cambiar la presentación de un producto y su deshacer (2026-12-08,
  // `cambioDePresentacionServer.js`). Operación `presentacion:<uuid>`.
  CAMBIO_PRESENTACION: "CAMBIO_PRESENTACION",
  // Unificar productos duplicados y deshacerlo (2026-12-08,
  // `unificacionServer.js`). Operación `unificacion:<uuid>`.
  UNIFICACION: "UNIFICACION",
  // La migración `20261229150000_regla_del_deposito`: qué locales siguen el % del
  // depósito. Sin operación: no se deshace desde el chat.
  REGLA_DEL_DEPOSITO: "REGLA_DEL_DEPOSITO",
});

const VALIDOS = new Set(Object.values(ORIGEN_PRECIO));

/** La forma de una operación: `prefijo:resto`, sin espacios, hasta 100 caracteres. */
export const FORMA_DE_OPERACION = /^[a-z]{3,20}:[A-Za-z0-9-]{1,79}$/;

/** Las operaciones, con el prefijo que dice quién las escribió. */
export const operacionDelEditor = () => `editor:${randomUUID()}`;
export const operacionDeshacer = () => `deshacer:${randomUUID()}`;
export const operacionAnulacionDeRecepcion = (pedidoId) => `anulacionrecepcion:${Number(pedidoId)}`;
export const operacionDelMasivo = (precioUpdateId) => `masivo:${precioUpdateId}`;
export const operacionDeLaLista = (importacionId) => `lista:${importacionId}`;

/** ¿Es una operación que escribió `deshacer_cambio_precio`? */
export const esOperacionDeshacer = (op) => typeof op === "string" && /^deshacer:[0-9a-f-]{36}$/.test(op);

/**
 * El contexto de una escritura del editor de producto.
 *
 * `origenDelPedido` es el de la Bitácora (`getStore().origen`): "MCP" cuando
 * la ruta la corre el chat (`llamarRuta`), null desde la pantalla. Es el mismo
 * valor que `ORIGEN_PRECIO.MCP`, a propósito.
 *
 * `operacionDePrecio` la pone en el contexto `deshacer_cambio_precio`
 * (`conAuditoriaPropia`): solo vale si tiene la forma de una operación de
 * deshacer y si el pedido entró por el chat. Una pantalla no la puede mandar:
 * no viaja en el cuerpo.
 */
export function contextoDelEditor({ usuarioId = null, origenDelPedido = null, operacionDePrecio = null } = {}) {
  const esChat = origenDelPedido === ORIGEN_PRECIO.MCP;
  const deshacer = esChat && esOperacionDeshacer(operacionDePrecio) ? operacionDePrecio : null;
  return {
    usuarioId: Number.isInteger(Number(usuarioId)) && Number(usuarioId) > 0 ? Number(usuarioId) : null,
    origen: deshacer ? ORIGEN_PRECIO.DESHACER : esChat ? ORIGEN_PRECIO.MCP : ORIGEN_PRECIO.PANTALLA,
    operacion: deshacer ?? operacionDelEditor(),
  };
}

/** Por qué esta declaración no sirve, o null. */
export function motivoDeContextoInvalido({ origen, operacion = null, usuarioId = null } = {}) {
  if (!VALIDOS.has(origen)) return `El origen de precio tiene que ser uno de ORIGEN_PRECIO: recibí ${JSON.stringify(origen)}`;
  if (operacion !== null && !FORMA_DE_OPERACION.test(String(operacion))) {
    return `La operación tiene que tener la forma prefijo:resto: recibí ${JSON.stringify(operacion)}`;
  }
  if (usuarioId !== null && !(Number.isInteger(Number(usuarioId)) && Number(usuarioId) > 0)) {
    return `El usuario tiene que ser un id positivo: recibí ${JSON.stringify(usuarioId)}`;
  }
  return null;
}

/**
 * Le dice a los triggers quién, por dónde y en qué operación van a cambiar
 * precios y costos en ESTA transacción. Va con el `tx` de
 * `prisma.$transaction`, antes de escribir.
 *
 * @param {object} tx
 * @param {{ origen: string, operacion?: string|null, usuarioId?: number|null }} contexto
 * @returns {Promise<boolean>} si quedó declarado
 */
export async function declararContextoDePrecio(tx, contexto = {}) {
  const motivo = motivoDeClienteInvalido(tx, "declararContextoDePrecio") ?? motivoDeContextoInvalido(contexto);
  if (motivo) {
    console.warn(`[contextoDePrecio] no se declaró: ${motivo}`);
    return false;
  }
  const usuario = contexto.usuarioId == null ? "" : String(Number(contexto.usuarioId));
  const operacion = contexto.operacion == null ? "" : String(contexto.operacion);
  await tx.$queryRaw`
    SELECT set_config(${CONFIG_PRECIO_ORIGEN}, ${contexto.origen}, true),
           set_config(${CONFIG_PRECIO_OPERACION}, ${operacion}, true),
           set_config(${CONFIG_PRECIO_USUARIO}, ${usuario}, true)
  `;
  // Adentro de una prueba del MCP, la transacción queda anotada para encontrar
  // la historia de precios que escribió (ver `escribirOrigenEnTransaccion`).
  await anotarTransaccionDePrueba(tx);
  return true;
}
