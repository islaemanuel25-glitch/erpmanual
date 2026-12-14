// lib/stock/control/controlStockEscritorio.js
//
// LAS CUENTAS DE LA VISTA DE ESCRITORIO DEL CONTROL DE STOCK, sin React.
//
// La vista de escritorio (`components/stock_locales/control/ControlStockEscritorio.jsx`)
// no tiene reglas propias: usa `useControlStock` y los mismos endpoints que el
// celular. Lo que vive acá es lo que la computadora MUESTRA y el celular no:
// la diferencia que va a quedar ANTES de aceptar, y cuánta plata es.
//
// Puro: lo leen la pantalla y sus candados.

import { aPesos, valorEnCentavos } from "../libro/valorDelStock.js";
import { VISTA_CONTROL, diferenciaDe, textoDeLaDiferencia, textoNumero } from "./controlStock.js";

/** El rótulo del botón que cierra el control: el mismo que en el celular. */
export const TEXTO_TERMINAR_CONTROL = "Terminar control";

/**
 * Lo que dibuja la vista de escritorio: el control abierto, en su lista. Sin
 * control, terminar, el informe y los máximos son las vistas del celular,
 * centradas como siempre.
 */
export function vaEnEscritorio(c) {
  return !c?.cargando && Boolean(c?.estado?.control) && c?.vista === VISTA_CONTROL.INICIO;
}

/**
 * LO QUE VA A QUEDAR SI SE ACEPTA LO ESCRITO, con la cuenta del servidor
 * (`diferenciaDelConteo`): cada conteo se mide contra el stock VIVO de su
 * instante y la diferencia es la suma de lo que el control ajustó. Así un
 * recuento no muestra una diferencia que el servidor no va a guardar.
 *
 *   · sin nada escrito: lo que ya quedó —el conteo guardado— o, sin contar, el
 *     stock del sistema solo;
 *   · con algo escrito: la diferencia previa más (escrito − stock de ahora), y el
 *     sistema es contado − diferencia, como en la tarjeta.
 *
 * @param {object} p
 * @param {object} p.item      el ítem del listado (`stock`, `conteo`)
 * @param {number|null} p.escrito  el total escrito, o null si no hay nada
 * @returns {{ sistema:number, contado:number|null, diferencia:number|null }}
 */
export function previaDelConteo({ item, escrito = null }) {
  const conteo = item?.conteo ?? null;
  const stock = Number(item?.stock ?? 0);
  if (escrito == null) {
    if (conteo) return { sistema: Number(conteo.sistema), contado: Number(conteo.total), diferencia: Number(conteo.diferencia) };
    return { sistema: stock, contado: null, diferencia: null };
  }
  const diferencia = diferenciaDe({ sistema: stock - Number(conteo?.diferencia ?? 0), contado: escrito });
  return { sistema: diferenciaDe({ sistema: diferencia, contado: escrito }), contado: Number(escrito), diferencia };
}

/** "9 de 12 · faltan 3 un", "12 de 12 · coincide". Null sin nada contado. */
export function textoDeLaPrevia({ sistema, contado, diferencia }, unidadFisica) {
  if (contado == null || diferencia == null) return null;
  const d = textoDeLaDiferencia(diferencia, unidadFisica);
  const texto = d.texto.charAt(0).toLowerCase() + d.texto.slice(1);
  return { texto: `${textoNumero(contado)} de ${textoNumero(sistema)} · ${texto}`, tono: d.tono };
}

/**
 * CUÁNTA PLATA ES UNA DIFERENCIA, con el costo que contesta
 * `control/productos` y el redondeo del Valor del Stock: la misma cuenta que
 * `valorDeLaDiferencia` hace en el informe. Sin costo, null —no cero—.
 */
export function importeDeLaDiferencia(diferencia, costoUnitario) {
  if (diferencia == null || costoUnitario == null) return null;
  return aPesos(valorEnCentavos(Math.round(Number(diferencia) * 1000), Number(costoUnitario)));
}

/**
 * EL FALTANTE HASTA AHORA: la plata de los faltantes de lo contado en este
 * control, del informe de diferencias (`totales.faltante`). Null si quien mira
 * no ve costos o el informe todavía no llegó.
 */
export function faltanteDelInforme(informe) {
  const f = informe?.totales?.faltante;
  return f == null ? null : Number(f);
}

/**
 * El vecino de `actual` en la lista que se ve: `paso` −1 es el anterior, +1 el
 * siguiente. Sin `actual` en la lista, el siguiente es el primero.
 */
export function vecinoEnLaLista(items = [], actual = null, paso = 1) {
  const i = actual ? items.findIndex((x) => x.id === actual.id) : -1;
  if (i < 0) return paso > 0 ? items[0] ?? null : null;
  return items[i + paso] ?? null;
}
