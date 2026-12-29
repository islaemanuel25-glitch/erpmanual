// lib/precios/reglaDeLaUbicacion.js
//
// QUÉ REGLA DE PRECIO VALE EN UNA UBICACIÓN: LA SUYA, O LA DEL DEPÓSITO SI LO SIGUE.
//
// ── LA REGLA (la fijó Emanuel, 2026-12-29) ─────────────────────────────────
//
//   1. El costo de un producto lo da el dueño de la ficha y llega a todas las
//      ubicaciones, tengan el costo que tengan.
//   2. Si un local tocó su % (o su recargo fijo por unidad), vale siempre el
//      suyo: nada de lo que haga el depósito se lo pisa.
//   3. Si nunca lo tocó, sigue al depósito: el mismo % o recargo, y el mismo
//      precio cuando el del depósito cambia.
//   4. Una fila nueva nace siguiendo al depósito.
//
// ── CÓMO SE GUARDA ─────────────────────────────────────────────────────────
//
// `ProductoLocal` con `margen` null, `reglaPrecio` MARGEN_PORCENTUAL y
// `recargoFijoUnidad` null es "sigue al depósito". Cualquier otra cosa es la
// regla propia del local; un 0 % cargado también (y no recalcula nada: es un
// precio puesto a mano, `hayReglaAutomatica`).
//
// "El depósito" es la fila de la ubicación DUEÑA de la ficha
// (`localPropietarioDelCosto`): el depósito para sus productos, el local que lo
// creó para los suyos. Esa fila no sigue a nadie.
//
// Módulo puro: sin base y sin React. Lo que hay que leer de la base para
// llamarlo está en `filaDelDeposito.js`.

import { ventaSegunRegla } from "./ventaSegunRegla.js";
import { REGLA_MARGEN, REGLA_RECARGO, recargoDesdePrecio } from "./recargoFijoUnidad.js";
import { precioDeLaUbicacion } from "./precioDeLaUbicacion.js";
import { redondear100 } from "./redondeo.js";
import { mismoCosto } from "../productos/propiedadCosto.js";
import { fichaConVenta } from "../productos/formularioDeProducto.js";

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const numero = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
/** Un precio de verdad: el cero es "no le pusieron uno" (`precioDeLaUbicacion`). */
const precio = (v) => numero(v) || null;

/** Lo más que entra en `margen`, que es Decimal(6,2). */
const MARGEN_MAXIMO = 9999.99;

/** Los tres campos de `ProductoLocal` que dicen la regla de una ubicación. */
export const SELECT_REGLA = Object.freeze({ margen: true, reglaPrecio: true, recargoFijoUnidad: true });

/** Lo que `filaNuevaDeUbicacion` lee de la ficha. */
export const SELECT_FICHA_PARA_UBICACION = Object.freeze({
  id: true, precio_costo: true, precio_venta: true, margen: true, es_combo: true, modalidad: true, creadoEnLocalId: true,
});

/** Una fila que sigue al depósito, tal como se guarda. */
export const SIGUE_AL_DEPOSITO = Object.freeze({ margen: null, reglaPrecio: REGLA_MARGEN, recargoFijoUnidad: null });

/** ¿Esta fila sigue al depósito? Sin fila también: hereda todo de la ficha. */
export function sigueAlDeposito(fila) {
  if (!fila) return true;
  return numero(fila.margen) === null && fila.reglaPrecio !== REGLA_RECARGO && numero(fila.recargoFijoUnidad) === null;
}

/**
 * Un combo y un servicio de importe variable no tienen un depósito que seguir: su
 * precio es el suyo y siguen como siempre.
 */
export const noSigueANadie = (ficha) => ficha?.es_combo === true || ficha?.modalidad === "IMPORTE_VARIABLE";

/**
 * LA REGLA QUE VALE EN UNA UBICACIÓN.
 *
 * @param {object} p.ficha  la `ProductoBase` (`margen`, `es_combo`, `modalidad`).
 * @param {object|null} p.fila   su `ProductoLocal` (`SELECT_REGLA`), o null.
 * @param {object|null} p.duena  la `ProductoLocal` del dueño de la ficha. Puede
 *        ser la misma fila. Solo importa si va por recargo fijo.
 * @returns {{reglaPrecio: string, margen: *, recargoFijoUnidad: *}} tal cual las columnas.
 */
export function reglaQueVale({ ficha, fila = null, duena = null }) {
  const margen = fila?.margen ?? ficha?.margen ?? null;
  const deQuien = sigueAlDeposito(fila) && !noSigueANadie(ficha) ? duena : fila;
  if (deQuien?.reglaPrecio === REGLA_RECARGO) {
    return { reglaPrecio: REGLA_RECARGO, margen, recargoFijoUnidad: deQuien.recargoFijoUnidad ?? null };
  }
  return { reglaPrecio: REGLA_MARGEN, margen, recargoFijoUnidad: null };
}

/** El precio que da una regla con un costo, en centavos, o null si no da ninguno. */
export function precioDeLaRegla({ ficha, regla, costo }) {
  const r = ventaSegunRegla({
    costo,
    reglaPrecio: regla.reglaPrecio,
    recargoFijoUnidad: regla.recargoFijoUnidad,
    margenLocal: regla.margen,
    unidadMedida: ficha.unidad_medida,
    factorPack: ficha.factor_pack,
    redondeo100: ficha.redondeo_100 === true,
  });
  return r.aplica && r.precioVenta !== null ? round2(r.precioVenta) : null;
}

/**
 * ¿El precio que mandaron es el que ya tenía? El formulario redondea a 100 al
 * guardar: ese redondeo tampoco lo decidió nadie.
 */
export function esElMismoPrecio({ ficha, venta, precioActual }) {
  if (mismoCosto(venta, precioActual)) return true;
  return ficha.redondeo_100 === true && precio(precioActual) !== null && mismoCosto(venta, redondear100(Number(precioActual)));
}

/** La regla que corresponde a un precio puesto a mano: la cuenta de la pantalla de editar. */
function reglaDeUnPrecio({ ficha, reglaPrecio, venta, costo }) {
  if (reglaPrecio === REGLA_RECARGO) {
    const recargoFijoUnidad = recargoDesdePrecio({
      precioVenta: venta,
      costo,
      unidadMedida: ficha.unidad_medida,
      factorPack: ficha.factor_pack,
    });
    return { reglaPrecio, recargoFijoUnidad };
  }
  const { margen } = fichaConVenta({ precio_costo: numero(costo) }, Number(venta));
  return {
    reglaPrecio: REGLA_MARGEN,
    margen: Math.max(-MARGEN_MAXIMO, Math.min(MARGEN_MAXIMO, margen)),
    recargoFijoUnidad: null,
  };
}

/**
 * ¿QUIEN GUARDA TOCÓ LA REGLA DE ESTA UBICACIÓN?
 *
 * Compara lo que manda contra lo que vale hoy, porque la pantalla reenvía
 * también lo que nadie tocó:
 *
 *   · mandó un %, una regla o un recargo distinto del que vale → es ése;
 *   · mandó un precio distinto del que tiene, que tampoco es el que da su regla
 *     → el % (o el recargo) de ese precio;
 *   · si no → null: su regla no se escribe, y el que seguía lo sigue.
 *
 * Vale para un local y para el dueño de la ficha.
 *
 * @param {object} p.ficha    `unidad_medida`, `factor_pack`, `redondeo_100`,
 *        `es_combo`, `modalidad`.
 * @param {object} p.vigente  la regla que vale hoy (`reglaQueVale`).
 * @param {object} p.pedido   lo que mandó: `margen`, `reglaPrecio`,
 *        `recargoFijoUnidad` y `precio_venta`. Lo vacío es "no lo mandó".
 * @param {*} p.precioActual  el precio que tiene hoy la ubicación; null cuando el
 *        precio mandado lo puso alguien aunque sea el mismo (una masiva o una
 *        importación del dueño).
 * @param {*} p.costo         el costo con el que se vende desde ahora.
 * @param {boolean} [p.seguia]  la fila seguía al depósito. Si pasa a un recargo
 *        propio, se le anota también el %: la historia del precio guarda el
 *        margen y no la regla, y ese null → % es lo que le dice al deshacer que
 *        antes seguía.
 * @returns {null | {reglaPrecio, recargoFijoUnidad, margen?}} lo que se escribe
 *          en la fila; sin `margen`, el que tenga se deja como está.
 */
export function reglaQueQueda({ seguia = false, ...p }) {
  const regla = reglaPedida(p);
  return seguia && regla?.reglaPrecio === REGLA_RECARGO ? { ...regla, margen: numero(p.vigente.margen) ?? 0 } : regla;
}

function reglaPedida({ ficha, vigente, pedido, precioActual, costo }) {
  const reglaPrecio = pedido.reglaPrecio ?? vigente.reglaPrecio;
  const cambiaDeRegla = reglaPrecio !== vigente.reglaPrecio;
  const venta = precio(pedido.precio_venta);

  if (reglaPrecio === REGLA_RECARGO) {
    const mandado = numero(pedido.recargoFijoUnidad);
    if (mandado !== null && (cambiaDeRegla || !mismoCosto(mandado, vigente.recargoFijoUnidad))) {
      return { reglaPrecio, recargoFijoUnidad: mandado };
    }
  } else {
    const mandado = numero(pedido.margen);
    // El formulario manda 0 donde no hay %: no tener y tener cero no recalculan ninguno.
    if (mandado !== null && (cambiaDeRegla || !mismoCosto(mandado, vigente.margen ?? 0))) {
      return { reglaPrecio, margen: mandado, recargoFijoUnidad: null };
    }
  }
  // En un combo, tener % es calcularse solo: un precio puesto a mano no le pone uno.
  if (noSigueANadie(ficha)) return null;
  if (cambiaDeRegla) return venta === null ? null : reglaDeUnPrecio({ ficha, reglaPrecio, venta, costo });

  if (venta === null || esElMismoPrecio({ ficha, venta, precioActual })) return null;
  if (mismoCosto(venta, precioDeLaRegla({ ficha, regla: vigente, costo }))) return null;
  return reglaDeUnPrecio({ ficha, reglaPrecio, venta, costo });
}

/**
 * EL PRECIO DE CADA UBICACIÓN CUANDO EL DUEÑO CAMBIÓ EL COSTO, SU REGLA O SU
 * PRECIO. Lo usan todos los caminos: la ficha, una recepción, una lista de
 * proveedor, la actualización masiva e importar.
 *
 *   · cambió el costo: con regla propia, el de su regla con el costo nuevo; el
 *     que sigue al depósito, el precio que le quedó a la fila del depósito. Sin
 *     regla en ninguno de los dos, no se mueve;
 *   · cambió solo la regla o el precio del dueño: el que lo sigue pasa a tener
 *     ese precio, suba o baje, y al que tiene la suya no se le toca nada;
 *   · con `sinBajar` (listas y masiva), si el costo no baja el precio tampoco.
 *
 * @param {object} p.ficha  la ficha: `margen` como QUEDA; `precio_venta` como
 *        ESTABA (es el precio de hoy de una fila sin precio propio).
 * @param {object[]} p.filas  las `ProductoLocal` del producto, con `id`,
 *        `localId`, `precio_venta` y `SELECT_REGLA`; la del dueño, con su regla
 *        como queda.
 * @param {number|null} p.duenoLocalId   `localPropietarioDelCosto`.
 * @param {*} p.ventaDeLaFicha  el precio que queda en la ficha.
 * @param {number|null} [p.ventaDelDueno]  el precio que puso el dueño. Sin él,
 *        el de su regla si cambió el costo.
 * @param {boolean} [p.cambioElDueno]  el dueño cambió su regla o su precio.
 * @returns {Map<number, number>} id de la fila → precio nuevo. La que no está,
 *          no cambia.
 */
export function ventasDeLasUbicaciones({
  ficha,
  filas,
  duenoLocalId,
  costoAnterior,
  costoNuevo,
  ventaDeLaFicha = ficha.precio_venta,
  ventaDelDueno = null,
  cambioElDueno = false,
  sinBajar = false,
}) {
  const ventas = new Map();
  const cambiaCosto = !mismoCosto(costoAnterior, costoNuevo);
  if (!cambiaCosto && !cambioElDueno) return ventas;

  const duena = filas.find((f) => duenoLocalId != null && Number(f.localId) === Number(duenoLocalId)) ?? null;
  const noBaja = sinBajar && cambiaCosto && !(Number(costoNuevo) < Number(costoAnterior));
  const hoy = (f) => precio(precioDeLaUbicacion(ficha.precio_venta, f.precio_venta));
  const poner = (f, venta) => {
    if (venta === null || (noBaja && hoy(f) !== null && venta < hoy(f))) return;
    ventas.set(f.id, venta);
  };
  const deSuRegla = (f) => precioDeLaRegla({ ficha, regla: reglaQueVale({ ficha, fila: f, duena }), costo: costoNuevo });

  if (duena) {
    if (precio(ventaDelDueno) !== null) ventas.set(duena.id, round2(ventaDelDueno));
    else if (cambiaCosto) poner(duena, deSuRegla(duena));
  }
  const ventaDelDeposito = duena ? ventas.get(duena.id) ?? hoy(duena) : precio(ventaDeLaFicha);
  const pusoPrecio = cambioElDueno || precio(ventaDelDueno) !== null;

  for (const f of filas) {
    if (f === duena) continue;
    if (sigueAlDeposito(f) && !noSigueANadie(ficha)) {
      // Sin una regla del depósito que dé un precio, el costo nuevo no le mueve el
      // suyo, y a quien lo sigue tampoco.
      if (pusoPrecio || deSuRegla(f) !== null) poner(f, ventaDelDeposito);
    } else if (cambiaCosto) poner(f, deSuRegla(f));
  }
  return ventas;
}

/**
 * LA FILA NUEVA DE UN PRODUCTO EN UNA UBICACIÓN, por cualquier camino que la cree.
 *
 * La del dueño nace con el % de la ficha. La de otra ubicación nace siguiendo al
 * depósito, con su costo y su precio: su % pasa a ser suyo recién cuando lo
 * cambia. Un combo o un servicio nace como siempre, con el % de la ficha.
 *
 * @param {object} p.ficha  con los campos de `SELECT_FICHA_PARA_UBICACION`.
 * @param {object|null} p.duena  la fila del dueño, si ya existe.
 */
export function filaNuevaDeUbicacion({ ficha, localId, duenoLocalId, duena = null, activo = true }) {
  const esDuena = duenoLocalId != null && Number(localId) === Number(duenoLocalId);
  const conSuMargen = esDuena || noSigueANadie(ficha);
  return {
    localId: Number(localId),
    baseId: ficha.id,
    precio_costo: ficha.precio_costo,
    precio_venta: conSuMargen ? ficha.precio_venta : precioDeLaUbicacion(ficha.precio_venta, duena?.precio_venta),
    ...SIGUE_AL_DEPOSITO,
    margen: conSuMargen ? ficha.margen ?? null : null,
    activo,
  };
}
