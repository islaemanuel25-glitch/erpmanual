// "✓ COINCIDE" EN RECIBIR MERCADERÍA: UN TOQUE, UN PEDIDO, Y SOLO ESE RENGLÓN.
//
// ── POR QUÉ ESTÁ ACÁ Y NO EN LA PANTALLA (2026-12-15) ─────────────────────
//
// Emanuel: "al tocar Coincide tarda y a veces la pantalla queda colgada".
// Medido con una recepción de 65 renglones con los códigos de la Arcor #1085:
// sobre un renglón con el precio por decidir —una baja dentro de la variación,
// o un precio ya decidido— el toque mandaba TRES pedidos seguidos: aceptar el
// precio, marcar el renglón y volver a traer la conciliación ENTERA (160 KB,
// las 65 filas, que además se volvían a dibujar). La tarjeta no respondía
// hasta que volvía el primero, el botón no quedaba ocupado —un segundo toque
// mandaba todo otra vez— y si algo fallaba el error se perdía: nadie leía lo
// que devolvía el toque.
//
// Ahora la decisión de precio viaja con la marca en `marcar-revisada`, que
// devuelve solo las filas de ese renglón. El recálculo completo, el macheo y
// el ensayo del cierre quedan para abrir, recalcular y confirmar.
//
// La coordinación vive acá, sin React, para que el candado la EJERZA: un solo
// pedido por toque, ninguno mientras otro del mismo renglón está en curso, y
// lo puesto en la pantalla vuelve atrás si el pedido falla.

import { DECISION_DE_PRECIO, decisionVigente } from "@/lib/compras-proveedor/decisionDePrecio";
import {
  bajaQueDejaElTuyo,
  cantidadEnEscalaDelPedido,
  hayDiferenciaDePrecio,
  unidadesFisicasDeLaFactura,
} from "@/lib/compras-proveedor/estadoDeLineaFacturada";
import { kilosDelCierre, unidadesDeLosRenglones } from "@/lib/compras-proveedor/cierreDeRecepcion";
import { claveDeFila } from "@/lib/compras-proveedor/comprobante/filasDeConciliacion";

export const NO_SE_PUDO_GUARDAR = "No se pudo guardar.";

/**
 * Qué precio decide el toque, o null si no decide ninguno.
 *
 * ── SI EL PRECIO YA ESTABA DECIDIDO, ESTE TOQUE LO APLICA ─────────────────
 * La tarjeta dice "Ya decidido · $X" y ofrece el tilde, así que el precio no
 * entra solo: entra porque alguien decidió ese número una vez y lo está
 * confirmando ahora. Sin esto, una línea con decisión de aceptar quedaría en
 * verde y la mercadería entraría al costo viejo en silencio.
 *
 * ── UNA BAJA DENTRO DE LA VARIACIÓN: EL TILDE ES "DEJAR EL MÍO" ───────────
 * La tarjeta ofrece "✓ Coincide" sin decisión tomada (`bajaQueDejaElTuyo`), así
 * que el toque la toma: queda el precio más alto, y queda guardado, igual que
 * si se hubiera elegido en Corregir.
 */
export function decisionDelCoincide(fila) {
  if (hayDiferenciaDePrecio(fila) && decisionVigente(fila)?.decision === DECISION_DE_PRECIO.ACEPTA_FACTURA) {
    return DECISION_DE_PRECIO.ACEPTA_FACTURA;
  }
  return bajaQueDejaElTuyo(fila) ? DECISION_DE_PRECIO.DEJA_EL_MIO : null;
}

/**
 * Lo que el toque pone en la pantalla para la línea del pedido, por mapa.
 *
 * El fiambre de peso variable que viene en kilos (Das #255: "10,94 × 9.375,87"
 * son kilos): lo que el tilde confirma es ese peso; las piezas no las dice el
 * papel y no se inventan.
 *
 * Lo demás, EN LA ESCALA DEL PEDIDO —`fila.cantidad` es lo crudo del papel, 80
 * unidades, y guardarlo como recibido metería diez veces lo que llegó—, y las
 * unidades que entran dichas, igual que al guardar la hoja: sin ellas el cierre
 * deducía la escala de la línea del pedido (#253, el Gancia).
 *
 * ── Y DE TODOS LOS RENGLONES DE ESA LÍNEA DEL PEDIDO (2026-12-30) ─────────
 *
 * Dos renglones que no se juntaron (`sinJuntar`) van a la misma línea, y cada
 * mapa tiene un solo lugar para los dos: poner lo de uno perdía el otro.
 *
 * @param renglones  todos los del papel; se usan los de la línea de `fila`
 */
export function loQuePoneElCoincide(fila, renglones = [fila]) {
  const suyos = renglones.filter((f) => f?.pedidoDetalleId === fila?.pedidoDetalleId && f?.noVino !== true);
  if (fila?.cantidadEnKilos === true) {
    const kilos = kilosDelCierre({ filas: suyos })[fila.pedidoDetalleId];
    return kilos > 0 ? { kgRecibidos: kilos } : {};
  }
  const enUnidades = suyos.filter((f) => f.cantidadEnKilos !== true);
  const puesto = { recibidos: enUnidades.reduce((a, f) => a + (Number(cantidadEnEscalaDelPedido(f)) || 0), 0) };
  if (unidadesFisicasDeLaFactura(fila) !== null) puesto.fisicas = unidadesDeLosRenglones(enUnidades);
  return puesto;
}

/**
 * Las filas que devolvió el toque, cada una en el lugar de la suya; las demás,
 * las MISMAS (mismo objeto): no se vuelve a dibujar lo que no cambió.
 */
export function reemplazarFilas(conciliacion, filas) {
  if (!conciliacion || !Array.isArray(filas) || !filas.length) return conciliacion;
  const porLinea = new Map(filas.map((f) => [f.lineaId, f]));
  return {
    ...conciliacion,
    grupos: (conciliacion.grupos ?? []).map((g) => ({
      ...g,
      filas: (g.filas ?? []).map((f) => porLinea.get(f.lineaId) ?? f),
    })),
  };
}

/**
 * Un toque de "✓ Coincide".
 *
 * @param fila        la fila de la tarjeta
 * @param renglones   todos los del papel, por si otro va a la misma línea
 * @param enCurso     un Set de `claveDeFila` con un toque en curso; vive en la
 *                    pantalla (un `useRef`) y es lo que frena el doble toque
 * @param ocupar      (clave, ocupado) → la pantalla deja el botón ocupado
 * @param poner       (pedidoDetalleId, puesto) → lo escribe en la pantalla y
 *                    devuelve con qué volver atrás
 * @param devolver    (pedidoDetalleId, loQueHabia) → vuelve atrás
 * @param marcar      (fila, decision) → EL pedido, el único; `{ ok, error, … }`
 * @param avisar      (texto) → muestra el error
 *
 * Devuelve `{ salio: false }` si no mandó nada, o `{ salio: true, ok, decision,
 * respuesta }`.
 */
export async function tocarCoincide(fila, { renglones, enCurso, ocupar, poner, devolver, marcar, avisar }) {
  if (!fila?.pedidoDetalleId) return { salio: false };
  const clave = claveDeFila(fila);
  if (enCurso.has(clave)) return { salio: false };
  enCurso.add(clave);
  ocupar?.(clave, true);
  const det = fila.pedidoDetalleId;
  try {
    const decision = decisionDelCoincide(fila);
    const loQueHabia = poner(det, loQuePoneElCoincide(fila, renglones));
    let respuesta;
    try {
      respuesta = await marcar(fila, decision);
    } catch (e) {
      respuesta = { ok: false, error: e?.message };
    }
    if (!respuesta?.ok) {
      devolver(det, loQueHabia);
      avisar?.(respuesta?.error || NO_SE_PUDO_GUARDAR);
      return { salio: true, ok: false, decision, respuesta };
    }
    return { salio: true, ok: true, decision, respuesta };
  } finally {
    enCurso.delete(clave);
    ocupar?.(clave, false);
  }
}
