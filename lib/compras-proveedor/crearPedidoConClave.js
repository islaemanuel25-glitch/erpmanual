// lib/compras-proveedor/crearPedidoConClave.js
//
// CREAR UN PEDIDO A PROVEEDOR CON LA CLAVE DE SU INTENTO (AUD-57, 2026-12-21).
//
// Un doble toque, o un reintento después de una respuesta que se perdió,
// creaba otro pedido. El común nacía BORRADOR; el nacido de una factura nacía
// ENVIADO, o sea listo para recibir: dos ENVIADO de la misma mercadería se
// podían recibir los dos, y cada recepción suma stock y deuda.
//
// El patrón es el de AUD-23, AUD-24 y AUD-26: la pantalla manda una clave por
// intento y la repite en el reintento; la clave es única por ubicación
// (`@@unique([creadoEnLocalId, idempotencyKey])`); un envío con una clave ya
// usada devuelve el pedido ya creado, sin escribir; y "¿es el mismo intento?"
// lo decide `veredictoDeReintento` (lib/caja/retiroDinero.js): mismo proveedor,
// misma persona, mismo origen y la misma huella de lo pedido. Si algo difiere
// es otro pedido con la clave repetida, y se rechaza.
//
// Todos los caminos que crean un pedido pasan por acá: la ruta
// `compras-proveedor/crear` —el carrito, "Llegó algo sin pedido", "Crear
// borrador desde archivo" y las dos herramientas del chat, que la llaman— y
// "Pagar" del POS (`lib/caja/pagarDesdeElPosServer.js`).

import { createHash } from "node:crypto";
import { REINTENTO, validarIdempotencyKey, veredictoDeReintento } from "@/lib/caja/retiroDinero";

/** Una pantalla abierta desde antes del arreglo no manda la clave. */
export const TEXTO_SIN_CLAVE =
  "Falta la clave del pedido: esta pantalla quedó de una versión anterior. " +
  "Recargá la página y volvé a guardar el pedido. No se creó nada.";

export const TEXTO_CLAVE_EN_CONFLICTO =
  "Ese pedido ya se creó con otros datos. Recargá la página y revisá los " +
  "pedidos antes de volver a crearlo. No se creó nada.";

export const CODIGO_SIN_CLAVE = "idempotency_requerida";
export const CODIGO_CLAVE_EN_CONFLICTO = "idempotency_conflicto";

/** Valida la clave del envío con la regla de siempre (no vacía, a lo sumo 120). */
export function claveDelPedido(valor) {
  return validarIdempotencyKey(valor, { de: "del pedido" });
}

/**
 * La huella de lo que se pidió. Los renglones se ordenan por producto: el
 * mismo pedido armado en otro orden es el mismo pedido. Un costo vacío y uno
 * ausente son lo mismo (los dos se guardan null).
 */
export function huellaDelPedido({ proveedorId, nacidoDeFactura = false, notas = null, items = [] }) {
  const costo = (v) => (v === null || v === undefined || v === "" ? null : Number(v));
  const renglones = (items || [])
    .map((it) => [Number(it.productoLocalId), Number(it.cantidad || 1), it.unidad || "BULTO", costo(it.precioCosto)])
    .sort((a, b) => a[0] - b[0]);
  const texto = JSON.stringify([Number(proveedorId), nacidoDeFactura === true, notas || null, renglones]);
  return createHash("sha256").update(texto).digest("hex");
}

/** Un rechazo por clave repetida con otro contenido. */
export class ClaveDelPedidoEnConflicto extends Error {
  constructor() {
    super(TEXTO_CLAVE_EN_CONFLICTO);
    this.status = 409;
    this.code = CODIGO_CLAVE_EN_CONFLICTO;
  }
}

/** Lo que se compara entre el envío y el pedido ya creado con esa clave. */
function datosDelIntento({ proveedorId, creadoPorId, nacidoDeFactura, huella }) {
  return {
    proveedorId: Number(proveedorId),
    creadoPorId: creadoPorId ?? null,
    nacidoDeFactura: nacidoDeFactura === true,
    huellaDelPedido: huella,
  };
}

/**
 * El pedido ya creado con esta clave en esta ubicación, o null si no hay.
 * Lanza `ClaveDelPedidoEnConflicto` si la clave se usó para otro pedido.
 */
export async function pedidoYaCreadoConLaClave(db, { localId, idempotencyKey, datos, include }) {
  const previo = await db.pedidoProveedor.findUnique({
    where: { creadoEnLocalId_idempotencyKey: { creadoEnLocalId: Number(localId), idempotencyKey } },
  });
  const veredicto = veredictoDeReintento(previo, datosDelIntento(datos));
  if (veredicto === REINTENTO.NUEVO) return null;
  if (veredicto === REINTENTO.CONFLICTO) throw new ClaveDelPedidoEnConflicto();
  return include ? db.pedidoProveedor.findUnique({ where: { id: previo.id }, include }) : previo;
}

/**
 * Crea el pedido dentro de una transacción ya abierta, o devuelve el que esa
 * clave ya creó. `data` es lo de siempre de `pedidoProveedor.create` —sin
 * clave ni huella, que las pone esta función—; `items` son los renglones tal
 * como llegaron, para la huella.
 *
 * Devuelve `{ pedido, yaCreado }`.
 */
export async function crearPedidoEnTransaccion(tx, { idempotencyKey, items = [], data, include }) {
  const huella = huellaDelPedido({ proveedorId: data.proveedorId, nacidoDeFactura: data.nacidoDeFactura, notas: data.notas, items });
  const datos = { proveedorId: data.proveedorId, creadoPorId: data.creadoPorId, nacidoDeFactura: data.nacidoDeFactura, huella };
  const previo = await pedidoYaCreadoConLaClave(tx, { localId: data.creadoEnLocalId, idempotencyKey, datos, include });
  if (previo) return { pedido: previo, yaCreado: true };
  const pedido = await tx.pedidoProveedor.create({
    data: { ...data, idempotencyKey, huellaDelPedido: huella },
    ...(include ? { include } : {}),
  });
  return { pedido, yaCreado: false };
}

const esChoqueDeLaClave = (e) =>
  e?.code === "P2002" && [].concat(e?.meta?.target ?? []).some((c) => String(c).includes("idempotencyKey"));

/**
 * Lo mismo, abriendo la transacción. `despuesDeCrear(tx, pedido)` corre en la
 * misma transacción, solo si el pedido se creó recién.
 *
 * DOS ENVÍOS A LA VEZ con la misma clave: los dos ven que no hay pedido y los
 * dos intentan crearlo; el índice único deja entrar a uno y al otro le tira
 * P2002, que revierte su transacción entera. Ese segundo relee con la clave y
 * contesta lo que contestaría un reintento: el mismo pedido, o el rechazo si
 * el contenido era otro.
 */
export async function crearPedidoConClave(prisma, { idempotencyKey, items = [], data, include, despuesDeCrear = null, opcionesTx }) {
  try {
    return await prisma.$transaction(async (tx) => {
      const r = await crearPedidoEnTransaccion(tx, { idempotencyKey, items, data, include });
      if (!r.yaCreado && despuesDeCrear) await despuesDeCrear(tx, r.pedido);
      return r;
    }, opcionesTx);
  } catch (e) {
    if (!esChoqueDeLaClave(e)) throw e;
    const huella = huellaDelPedido({ proveedorId: data.proveedorId, nacidoDeFactura: data.nacidoDeFactura, notas: data.notas, items });
    const datos = { proveedorId: data.proveedorId, creadoPorId: data.creadoPorId, nacidoDeFactura: data.nacidoDeFactura, huella };
    const previo = await pedidoYaCreadoConLaClave(prisma, { localId: data.creadoEnLocalId, idempotencyKey, datos, include });
    if (!previo) throw e;
    return { pedido: previo, yaCreado: true };
  }
}
