// ANULAR UN PEDIDO QUE NO VA A LLEGAR, DICHO CON NÚMEROS.
//
// ── EL CASO (Emanuel, 2026-10-22) ─────────────────────────────────────────
//
// En "Recibir mercadería" quedaban pedidos esperando con cero productos y sin
// factura —Golosimax #261 y Secco #256, nacidos de "Llegó algo sin pedido"— y
// desde el celular no había cómo sacarlos: el botón de anular solo existía en
// los estados de antes de enviar.
//
// Anular no borra nada: el pedido queda ANULADO y sale de la lista, que solo
// muestra los ENVIADO. Las facturas que tenga subidas se anulan con él (lo hace
// la ruta): si no, su archivo y su CAE seguirían chocando como repetidos contra
// la misma factura subida en otro pedido, y el aviso mandaría a buscarla a un
// pedido que ya no existe para nadie.
//
// Módulo puro: sin React, sin Prisma y sin red.

/** Los estados desde los que se anula. Es la regla que ya tenía la ruta. */
export function sePuedeAnular(estado) {
  return estado !== "RECIBIDO" && estado !== "ANULADO";
}

const plural = (n, uno, muchos) => `${n} ${n === 1 ? uno : muchos}`;

// ── UN PEDIDO CON PAGOS NO SE ANULA (relevamiento sobre 76987ee) ──────────
//
// "Pagar → Proveedor" del POS (`lib/caja/pagarDesdeElPosServer.js`) crea un
// pedido ENVIADO con su cuenta por pagar y un pago en efectivo que ya salió del
// cajón (un RETIRO del turno). Anular marcaba el pedido y nada más: la deuda, el
// pago y el retiro seguían vivos colgando de una compra anulada. Lo mismo vale
// para cualquier pedido cuya cuenta ya tenga un pago cargado desde Finanzas.
//
// Con pagos vigentes, la anulación del pedido frena. El retiro de caja de un
// pago es su `cajaMovimientoId`, así que contar los pagos de la cuenta del
// pedido cubre también el retiro. Desde la tanda 9 (2026-12-06) la salida
// existe: anular el pago (`anular_pago_proveedor`, o la ruta de Finanzas), que
// compensa la caja. Lo que se cuenta son los pagos NO anulados.

export const MOTIVO_NO_ANULAR = Object.freeze({
  TIENE_PAGOS: (n) =>
    `Este pedido ${n === 1 ? "tiene un pago registrado" : `tiene ${n} pagos registrados`} al proveedor, ` +
    `y esa plata ya salió (si fue en efectivo, de la caja del turno). Anulá primero el pago: ` +
    `mientras ${n === 1 ? "esté" : "estén"}, el pedido no se anula.`,
});

/**
 * ¿Los pagos de la cuenta del pedido frenan la anulación?
 *
 * @param cantidadDePagos  cuántos `PagoProveedor` tiene su cuenta por pagar (0 si no tiene cuenta)
 * @returns el motivo para no anular, o null si no frena
 */
export function frenoPorPagos(cantidadDePagos) {
  const n = Number(cantidadDePagos) || 0;
  return n > 0 ? MOTIVO_NO_ANULAR.TIENE_PAGOS(n) : null;
}

/** Por qué no se anuló, de lo que contestó la ruta; `null` si no contestó. */
export function porQueNoSeAnulo(respuesta) {
  if (!respuesta) return "Se cortó la conexión: el pedido quedó como estaba.";
  return respuesta.queHacer || respuesta.error || "No se pudo anular el pedido.";
}

/**
 * Qué se dice antes de anular.
 *
 * @param pedidoId   el número del pedido
 * @param proveedor  el nombre, o null
 * @param productos  cuántas líneas tiene el pedido
 * @param facturas   cuántas facturas tiene subidas (sin contar las anuladas)
 * @param estado     el del pedido: uno CONFIRMADO todavía no está en Recibir
 *                   mercadería, así que no se dice que sale de ahí
 * @returns `{ texto, aviso }`: el aviso va aparte, en ámbar, y solo si hay
 *          facturas, que es lo único que se pierde de verdad
 */
export function textoDeAnular({ pedidoId, proveedor = null, productos = 0, facturas = 0, estado = "ENVIADO" } = {}) {
  const partes = [];
  partes.push(`Vas a anular el pedido #${pedidoId}${proveedor ? ` de ${proveedor}` : ""}.`);
  partes.push(productos > 0 ? `Tiene ${plural(productos, "producto", "productos")}.` : "No tiene ningún producto.");
  partes.push(`No se borra nada: queda anulado${estado === "ENVIADO" ? " y sale de Recibir mercadería" : ""}.`);
  const aviso =
    facturas > 0
      ? `Tiene ${plural(facturas, "factura subida", "facturas subidas")}: se ` +
        `${facturas === 1 ? "anula" : "anulan"} con el pedido. Si la mercadería llega igual, ` +
        `hay que subir${facturas === 1 ? "la" : "las"} de nuevo en otro pedido.`
      : null;
  return { texto: partes.join(" "), aviso };
}
