// lib/precios/antesEnLaUbicacion.js
//
// EL "ANTES" DE UNA ACTUALIZACIÓN MASIVA, EN LA UBICACIÓN QUE OPERA.
//
// ── EL CASO (2026-12-04) ──────────────────────────────────────────────────
//
// En "mini el 7" la previsualización de Actualización de precios mostró para la
// 9 DE ORO CLASICAS un antes de $30.800 el pack —el precio GENERAL— cuando el
// local la tiene a $33.600: `ver_producto` y `buscar_productos` lo mostraban
// bien. La previsualización leía solo `ProductoBase`.
//
// No era solo lo que se veía. Lo que se APLICA sale de esa previsualización: en
// un local, un producto del depósito recibe en su fila la `ventaNueva`, y con
// "mantener la venta" esa venta nueva era la general. Aplicar le pisaba al local
// su precio propio con el del depósito. Y en un producto propio del local la
// ficha sincroniza su fila solo si coincide con el "antes" que se mandó: con el
// general, el cambio quedaba en la ficha y el local seguía con el suyo.
//
// ── DE DÓNDE SALE EL NÚMERO ───────────────────────────────────────────────
//
// De `mergeBaseLocalToUi`, la misma resolución que arma la ficha de
// `/api/productos/obtener` (la de `ver_producto` y la pantalla de editar): el
// precio del local cuando lo tiene y no es cero, si no el general
// (`precioDeLaUbicacion`), y el margen del local si lo tiene. No se escribe una
// lectura nueva al lado.
//
// ── EN EL DEPÓSITO NO CAMBIA NADA ─────────────────────────────────────────
//
// El depósito es el dueño de la ficha: su "antes" es el general, como siempre.

import { mergeBaseLocalToUi } from "../mappers/producto.js";
import { reglaQueVale } from "./reglaDeLaUbicacion.js";

/** ¿La actualización corre en un local, y no en el depósito ni sin ubicación? */
export function operaEnUnLocal(localId, depositoLocalId) {
  const op = Number(localId);
  if (!Number.isInteger(op) || op <= 0) return false;
  return depositoLocalId === null || depositoLocalId === undefined || op !== Number(depositoLocalId);
}

/**
 * El costo, la venta y la regla de un producto en la ubicación que opera.
 *
 * @param p  la fila de `ProductoBase` (`precio_costo`, `precio_venta`, `margen`),
 *           con `locales` —la fila de `ProductoLocal` de esa ubicación, si hay—
 *           cuando la actualización corre en un local.
 * @param {{ enLocal: boolean, delDeposito?: object|null }}  la fila del depósito
 *          si va por recargo fijo (`recargosDelDeposito`).
 * @returns {{ costo: number, venta: number, margen, reglaPrecio: string, recargoFijoUnidad }}
 *          el margen, tal cual la columna en el depósito y número o null en un local.
 */
export function antesEnLaUbicacion(p, { enLocal, delDeposito = null }) {
  if (!enLocal) {
    const { reglaPrecio, recargoFijoUnidad } = reglaQueVale({ ficha: p, duena: delDeposito });
    return { costo: Number(p.precio_costo), venta: Number(p.precio_venta), margen: p.margen, reglaPrecio, recargoFijoUnidad };
  }
  const ficha = mergeBaseLocalToUi(p, p.locales?.[0] ?? null, delDeposito);
  return {
    costo: Number(ficha.precioCosto),
    venta: Number(ficha.precioVenta),
    margen: ficha.margen,
    reglaPrecio: ficha.reglaPrecio,
    recargoFijoUnidad: ficha.recargoFijoUnidad,
  };
}
