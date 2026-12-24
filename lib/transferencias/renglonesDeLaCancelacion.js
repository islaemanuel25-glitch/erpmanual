// lib/transferencias/renglonesDeLaCancelacion.js
//
// QUÉ RENGLONES DEVUELVE AL ORIGEN CANCELAR UNA TRANSFERENCIA, CUÁLES CREAN SU
// FILA EN EL ORIGEN Y CUÁLES SALTEA.
//
// Lo usan las tres puntas: la cancelación (`cancelarRemito`, que corren el botón
// de cancelar y la recepción confirmada con todo en 0), la vista previa de la
// pantalla (el GET de `app/api/transferencias/cancelar`) y la de la herramienta
// cancelar_transferencia del MCP. Una sola regla: si se escribiera aparte, lo
// que se avisa y lo que se hace se separarían el día que una cambie.
//
// Se saltea un renglón:
//   · sin cantidad enviada (nada que devolver: las líneas agregadas en la
//     recepción, por ejemplo);
//   · cuya cantidad física no se puede leer del snapshot (`fisicasEnviadasDe`
//     devuelve null): la cancelación devuelve stock y no puede inventar cuánto.
//
// ── EL PRODUCTO QUE NO ESTÁ EN EL ORIGEN YA NO SE SALTEA ───────────────────
//
// Hasta la tanda 8 del relevamiento (2026-12-07) también se salteaba —en
// silencio en la pantalla— el renglón cuyo producto no existía en el origen: no
// había fila donde devolverlo, así que la mercadería no volvía a ningún lado.
// Ahora se crea la fila con el alta de la recepción
// (`asegurarProductoEnElLocal`) y la mercadería vuelve. `creaEnElOrigen` dice
// qué falta: el producto entero, o solo su fila de stock (un ProductoLocal sin
// StockLocal, que antes se comía la devolución sin avisar porque el
// `updateMany` no encontraba fila).

import { fisicasEnviadasDe } from "@/lib/transferencias/recepcionUI";
import { basesDeLosDetalles, productosDelLocalPorBase } from "@/lib/transferencias/recepcionServidor";

/** Lo que cada renglón necesita para decidir, y para crear la fila si falta. */
export const SELECT_DETALLE_DE_LA_CANCELACION = {
  id: true,
  cantidad: true,
  recibido: true,
  recibidoUnidadesSueltas: true,
  unidadEnviada: true,
  sueltosPorUnidadCongelado: true,
  producto: {
    select: {
      precio_costo: true,
      precio_venta: true,
      margen: true,
      base: { select: { id: true, nombre: true, factor_pack: true, precio_costo: true, precio_venta: true, margen: true } },
    },
  },
};

export const MOTIVO_SALTEO = Object.freeze({
  SIN_CANTIDAD: "SIN_CANTIDAD",
  CANTIDAD_ILEGIBLE: "CANTIDAD_ILEGIBLE",
});

export const TEXTO_SALTEO = Object.freeze({
  [MOTIVO_SALTEO.SIN_CANTIDAD]: "no se envió cantidad: no hay nada que devolver",
  [MOTIVO_SALTEO.CANTIDAD_ILEGIBLE]: "no se puede saber cuántas unidades salieron, así que no se devuelve nada al origen",
});

/** Qué falta en el origen para poder devolver el renglón. */
export const CREA_EN_EL_ORIGEN = Object.freeze({
  PRODUCTO: "PRODUCTO",
  STOCK: "STOCK",
});

export const TEXTO_CREA_EN_EL_ORIGEN = Object.freeze({
  [CREA_EN_EL_ORIGEN.PRODUCTO]: "el producto no existe en el origen: se crea, con su fila de stock, como al recibir, y la mercadería vuelve ahí",
  [CREA_EN_EL_ORIGEN.STOCK]: "el producto no tiene fila de stock en el origen: se crea, como al recibir, y la mercadería vuelve ahí",
});

/** Los productos del remito en el origen, con su fila de stock, en una sola lectura. */
export const productosEnElOrigen = (db, t) => productosDelLocalPorBase(db, t.origenId, basesDeLosDetalles(t.detalle));

/**
 * @param t   `{ detalle: [SELECT_DETALLE_DE_LA_CANCELACION] }`
 * @param {Map<number, object>} enElOrigen  los de `productosEnElOrigen`. El
 *   detalle apunta al ProductoLocal del DESTINO; el del origen sale por baseId.
 * @returns `[{ detalleId, baseId, nombre, unidades, productoOrigenId,
 *   creaEnElOrigen: CREA_EN_EL_ORIGEN|null, saltea: MOTIVO_SALTEO|null, producto }]`
 */
export function renglonesDeLaCancelacion(t, enElOrigen) {
  const salida = [];
  for (const d of t.detalle ?? []) {
    const base = d.producto?.base ?? {};
    const renglon = {
      detalleId: d.id,
      baseId: base.id ?? null,
      nombre: base.nombre ?? null,
      unidades: null,
      productoOrigenId: null,
      creaEnElOrigen: null,
      saltea: null,
      producto: d.producto ?? null,
    };
    salida.push(renglon);
    if (Number(d.cantidad || 0) <= 0) {
      renglon.saltea = MOTIVO_SALTEO.SIN_CANTIDAD;
      continue;
    }
    // Con el N CONGELADO al despachar (tercer nivel de empaque): el origen
    // descontó factor × N por bulto, y es eso lo que vuelve. Null = 1.
    const unidades = fisicasEnviadasDe(d, { sueltosPorUnidad: d.sueltosPorUnidadCongelado });
    if (unidades == null || unidades <= 0) {
      renglon.saltea = MOTIVO_SALTEO.CANTIDAD_ILEGIBLE;
      continue;
    }
    renglon.unidades = unidades;
    const productoOrigen = enElOrigen.get(base.id);
    if (!productoOrigen) {
      renglon.creaEnElOrigen = CREA_EN_EL_ORIGEN.PRODUCTO;
      continue;
    }
    renglon.productoOrigenId = productoOrigen.id;
    if (productoOrigen.stock.length === 0) renglon.creaEnElOrigen = CREA_EN_EL_ORIGEN.STOCK;
  }
  return salida;
}

/**
 * Los renglones en palabras, para la vista previa: lo que crea su fila en el
 * origen y lo que no vuelve. Lo que vuelve normalmente ya lo dice el resumen.
 */
export function avisosDeLosRenglones(renglones = []) {
  const avisos = [];
  for (const r of renglones) {
    const nombre = r.nombre ?? `renglón #${r.detalleId}`;
    if (r.creaEnElOrigen) avisos.push(`${nombre}: ${TEXTO_CREA_EN_EL_ORIGEN[r.creaEnElOrigen]} (${r.unidades} u.).`);
    else if (r.saltea && r.saltea !== MOTIVO_SALTEO.SIN_CANTIDAD) avisos.push(`${nombre}: ${TEXTO_SALTEO[r.saltea]}.`);
  }
  return avisos;
}
