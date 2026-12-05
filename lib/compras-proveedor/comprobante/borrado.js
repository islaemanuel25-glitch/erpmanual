// lib/compras-proveedor/comprobante/borrado.js
//
// BORRAR UN COMPROBANTE, Y POR QUÉ NO ES LO MISMO QUE ANULARLO.
//
// ── LAS DOS SON DISTINTAS Y LAS DOS EXISTEN ────────────────────────────────
//
// BORRAR se lleva todo: la fila, sus líneas y la foto del volumen. Es para el
// que sobra — la foto repetida, la que salió movida, la que se subió al pedido
// equivocado. No deja rastro porque no hay nada que rastrear: nunca significó
// nada.
//
// ANULAR deja el comprobante y lo marca. Es para el que YA MOVIÓ ALGO. Un
// comprobante confirmado escribió costos en una recepción, y esos costos ya
// están en productos que se venden. Borrarlo dejaría esos números sin ninguna
// explicación: alguien mirando un costo raro dentro de tres meses buscaría de
// dónde salió y no encontraría nada.
//
// Por eso la regla no es una preferencia: **lo que ya movió algo no se borra.**
//
// ── LA PREGUNTA ES EL ESTADO DEL PEDIDO, NO UNA MARCA DEL COMPROBANTE ──────
//
// La primera versión preguntaba por `ComprobanteProveedor.confirmadoEn`, y esa
// columna no la escribe nadie: recibir pasa el PEDIDO a RECIBIDO y no toca el
// comprobante. La guarda estaba escrita y nunca se activaba, así que por la ruta
// se podía borrar la factura de una compra ya recibida (relevamiento sobre
// 76987ee). Lo que de verdad dice "esto ya sumó stock, escribió costos y abrió
// la deuda" es que el pedido esté RECIBIDO: es la misma transacción
// (`recibir/[id]`). Es el mismo criterio que ya usan `corregir/[id]` y
// `desde-datos`.
//
// ── LO QUE SE PIERDE HAY QUE DECIRLO ANTES ─────────────────────────────────
//
// Un comprobante con veinte líneas leídas y ocho vinculadas a mano es media hora
// de trabajo de alguien. Borrarlo es legítimo, pero no se hace sin que la
// persona sepa qué se lleva puesto. El texto lo dice con números, no con un
// "esta acción no se puede deshacer" genérico que nadie lee.

export const MOTIVO_NO_BORRAR = Object.freeze({
  PEDIDO_RECIBIDO:
    "Este comprobante es de una compra que ya se recibió: la recepción ya sumó el stock, " +
    "escribió los costos y abrió la deuda con el proveedor. No se puede borrar, porque esos " +
    "números quedarían sin de dónde salieron.",
  NO_EXISTE: "Ese comprobante ya no está. Puede que lo haya borrado otra persona.",
});

/**
 * ¿Se puede borrar?
 *
 * El estado del pedido va aparte porque la pantalla llama a esta función con el
 * comprobante de la lista y sin el pedido: sin estado responde como antes, y la
 * pantalla ya esconde el botón fuera de la recepción. El freno de verdad lo pone
 * la ruta, que lee el estado con el pedido bloqueado.
 *
 * @param comprobante     el comprobante, o null si no existe
 * @param estadoDelPedido el `estado` de su PedidoProveedor, si tiene
 */
export function sePuedeBorrar(comprobante, estadoDelPedido = null) {
  if (!comprobante) return { ok: false, motivo: MOTIVO_NO_BORRAR.NO_EXISTE };
  if (estadoDelPedido === "RECIBIDO") return { ok: false, motivo: MOTIVO_NO_BORRAR.PEDIDO_RECIBIDO };
  return { ok: true };
}

/**
 * Cómo se nombra un comprobante: "A 0011-00794708". Sacada tal cual del panel
 * de comprobantes (`PanelComprobantes.jsx`) el 2026-12-05, cuando la
 * herramienta `borrar_recepcion_preparada` tuvo que nombrarlo igual.
 */
export function identidadDelComprobante(c) {
  if (!c.numero) return "Sin número todavía";
  // Un remito o presupuesto trae su número sin punto de venta: va tal cual.
  return `${c.tipo ?? ""} ${c.puntoVenta ? `${c.puntoVenta}-` : ""}${c.numero}`.trim();
}

/** Un plural que no queda "1 líneas". */
const plural = (n, singular, muchos) => `${n} ${n === 1 ? singular : muchos}`;

/**
 * Qué se va a perder, dicho con números.
 *
 * @param lineas      cuántas líneas leídas tiene
 * @param vinculadas  cuántas de ésas ya están vinculadas a una línea del pedido
 * @param fotos       cuántos archivos quedan en el volumen
 * @param identidad   "A 0011-00794708" o null si todavía no se leyó
 */
export function textoDeBorrado({ lineas = 0, vinculadas = 0, fotos = 0, identidad = null } = {}) {
  const partes = [];
  partes.push(identidad ? `Vas a borrar el comprobante ${identidad}.` : "Vas a borrar este comprobante.");

  const seVa = [];
  if (lineas > 0) seVa.push(plural(lineas, "producto leído", "productos leídos"));
  if (fotos > 0) seVa.push(plural(fotos, "foto", "fotos"));
  if (seVa.length) partes.push(`Se van sus ${seVa.join(" y sus ")}.`);
  else partes.push("Todavía no tiene nada leído.");

  // EL AVISO DEL TRABAJO A MANO VA APARTE Y CON SU NÚMERO. Es lo único que no se
  // puede volver a obtener apretando "Leer": vincular lo hizo una persona.
  const aviso =
    vinculadas > 0
      ? `${plural(vinculadas, "producto ya está vinculado", "productos ya están vinculados")} al pedido. ` +
        `Ese trabajo se pierde: volver a leer el comprobante no lo recupera, hay que vincular de nuevo.`
      : null;

  partes.push("No se puede deshacer.");

  return { texto: partes.join(" "), aviso, hayTrabajoAMano: vinculadas > 0 };
}
