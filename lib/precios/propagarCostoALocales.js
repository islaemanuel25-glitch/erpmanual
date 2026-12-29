// lib/precios/propagarCostoALocales.js
//
// LO QUE EL DUEÑO DE LA FICHA CAMBIA, LLEVADO A TODAS LAS UBICACIONES DEL
// PRODUCTO: el costo siempre, y el precio según la regla de cada una.
//
// La usan todos los caminos que escriben de a un producto: guardar la ficha,
// recibir una compra, la actualización masiva e importar. Aplicar una lista de
// proveedor escribe en lote y usa la misma cuenta (`ventasDeLasUbicaciones`).
//
//   · El costo llega a todas las ubicaciones, tengan el que tengan: un local no
//     puede cargar el costo de un producto del depósito, así que uno distinto es
//     uno viejo.
//   · El precio lo decide `ventasDeLasUbicaciones` (`reglaDeLaUbicacion.js`): la
//     regla propia, o el precio del depósito si lo sigue. Sin una regla que dé un
//     precio NO se toca, y se devuelve aparte para que el llamador pueda avisar si
//     quedó por debajo del costo.
//   · Nunca se reconstruye un margen dividiendo precio por costo: un margen
//     reconstruido y guardado con dos decimales arrastra un error que el redondeo
//     hacia arriba amplifica a $100 (130 × 3,8462 = 500,006 → 600).

import { ventasDeLasUbicaciones } from "./reglaDeLaUbicacion.js";
import { cambioElPrecioEfectivo } from "../productos/revisionDePrecio.js";
import { mismoCosto } from "../productos/propiedadCosto.js";

/**
 * Lleva a todas las ubicaciones del producto lo que cambió su dueño.
 *
 * Se llama ANTES o DESPUÉS de escribir la ficha: no la lee. Lo que era y lo que
 * queda vienen en los argumentos.
 *
 * @param db     cliente Prisma o transacción.
 * @param {object} p.ficha  `SELECT_FICHA_PARA_PROPAGAR`: `precio_costo` y
 *        `precio_venta` como ESTABAN, el resto como QUEDA.
 * @param {number|string} p.costo  el costo maestro que queda, en la unidad de la
 *        ficha. Sin un costo mayor que cero, el de las ubicaciones no se toca.
 * @param {number|null} p.duenoLocalId  `localPropietarioDelCosto`.
 * @param {object|null} [p.reglaDelDueno]  lo que queda en la fila del dueño si
 *        cambió su regla (`reglaQueQueda`); se escribe acá, con su precio.
 * @param {number|null} [p.ventaDelDueno]  el precio que puso el dueño, si puso uno.
 * @param {*} [p.ventaDeLaFicha]  el precio que queda en la ficha.
 * @param {boolean} [p.cambioElDueno]  cambió la regla o el precio del dueño.
 * @param {boolean} [p.conPrecios]  false: llega el costo y no se mueve ningún precio.
 * @param {boolean} [p.sinBajar]  la masiva: si el costo no baja, el precio tampoco.
 * @param {Date|null} [p.revisadoEn]  marca revisado el precio que cambia.
 * @param {object[]|null} [p.ubicacionesLeidas]  las ubicaciones ya leídas con
 *        `UBICACIONES_SELECT` (el cierre de una recepción las lee de una vez).
 *
 * @returns {{actualizadas: object[], sinMargen: object[]}} `sinMargen` trae las
 *   ubicaciones a las que no se les movió el precio, con el dato de si quedaron
 *   por debajo del costo.
 */
export async function propagarCostoALocales(
  db,
  {
    ficha,
    costo,
    duenoLocalId,
    reglaDelDueno = null,
    ventaDelDueno = null,
    ventaDeLaFicha,
    cambioElDueno = false,
    conPrecios = true,
    sinBajar = false,
    revisadoEn = null,
    ubicacionesLeidas = null,
  }
) {
  const costoNum = Number(costo);
  const hayCosto = Number.isFinite(costoNum) && costoNum > 0;
  if (!hayCosto && !cambioElDueno) return { actualizadas: [], sinMargen: [] };

  const leidas = ubicacionesLeidas ?? (await db.productoLocal.findMany({ where: { baseId: Number(ficha.id) }, select: UBICACIONES_SELECT }));
  const esDuena = (f) => duenoLocalId != null && Number(f.localId) === Number(duenoLocalId);
  const filas = reglaDelDueno ? leidas.map((f) => (esDuena(f) ? { ...f, ...reglaDelDueno } : f)) : leidas;

  const ventas = conPrecios
    ? ventasDeLasUbicaciones({
        ficha,
        filas,
        duenoLocalId,
        costoAnterior: ficha.precio_costo,
        costoNuevo: hayCosto ? costoNum : ficha.precio_costo,
        ventaDeLaFicha,
        ventaDelDueno,
        cambioElDueno,
        sinBajar,
      })
    : new Map();

  const actualizadas = [];
  const sinMargen = [];
  for (const fila of filas) {
    const data = {};
    if (hayCosto && !mismoCosto(fila.precio_costo, costoNum)) data.precio_costo = costoNum;
    if (reglaDelDueno && esDuena(fila)) Object.assign(data, reglaDelDueno);
    const venta = ventas.get(fila.id);
    if (venta !== undefined && !mismoCosto(fila.precio_venta, venta)) data.precio_venta = venta;
    if (revisadoEn && venta !== undefined && cambioElPrecioEfectivo({ overrideAnterior: fila.precio_venta, baseAnterior: ficha.precio_venta, nuevo: venta })) {
      data.precioRevisadoAt = revisadoEn;
    }
    if (Object.keys(data).length) await db.productoLocal.update({ where: { id: fila.id }, data });

    const vigente = fila.precio_venta == null ? null : Number(fila.precio_venta);
    if (venta !== undefined) {
      actualizadas.push({ localId: fila.localId, precioAnterior: vigente, precioNuevo: venta });
    } else {
      // La situación peligrosa: sin una regla que dé un precio no se recalcula, y el
      // precio puede quedar por debajo del costo nuevo. No se pisa un precio manual
      // en silencio, pero el llamador tiene que poder verlo.
      sinMargen.push({ localId: fila.localId, precioVenta: vigente, bajoCosto: hayCosto && vigente != null && vigente < costoNum });
    }
  }
  return { actualizadas, sinMargen };
}

/** Lo que la propagación lee de la ficha. */
export const SELECT_FICHA_PARA_PROPAGAR = Object.freeze({
  id: true, precio_costo: true, precio_venta: true, margen: true, redondeo_100: true,
  unidad_medida: true, factor_pack: true, es_combo: true, modalidad: true, creadoEnLocalId: true,
});

/** Lo que la propagación lee de cada ubicación del producto. */
export const UBICACIONES_SELECT = Object.freeze({
  id: true, localId: true, margen: true, precio_costo: true, precio_venta: true,
  reglaPrecio: true, recargoFijoUnidad: true,
});
