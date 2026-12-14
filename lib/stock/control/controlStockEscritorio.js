// lib/stock/control/controlStockEscritorio.js
//
// LAS CUENTAS DE LA VISTA DE ESCRITORIO DEL CONTROL DE STOCK, sin React.
//
// La vista de escritorio (`components/stock_locales/control/ControlStockEscritorio.jsx`)
// no tiene reglas propias: usa `useControlStock` y los mismos endpoints que el
// celular. Lo que vive acá es lo que la computadora MUESTRA y el celular no.
//
// ── DOS DIFERENCIAS, CADA UNA CON SU RÓTULO (2026-12-14) ───────────────────
//
// Un producto contado tiene una diferencia HISTÓRICA: lo contado contra el
// stock que había AL CONTAR (`conteo.sistema`, `conteo.diferencia`). Es la que
// dicen la columna DIFERENCIA, el filtro "Con diferencia" (`sigueEnElChip`, y en
// el servidor `listadoDelControl`) y el informe. El stock de AHORA puede ser
// otro —entró o salió mercadería después— y eso no la cambia.
//
// Al escribir una cantidad —contar uno nuevo o corregir—, la previa compara lo
// escrito contra el stock ACTUAL, y lo dice: "Contra stock actual 38: sobra 1".
//
// Antes el panel mostraba siempre la segunda, aun sin haber escrito nada: con
// la 361 LATA X24 (24 al contar, 24 contadas, 38 hoy) decía "24 de 38 · faltan
// 14" mientras la tabla decía 0. Era el mismo dato medido contra dos stocks.
//
// Puro: lo leen la pantalla y sus candados.

import { aPesos, valorEnCentavos } from "../libro/valorDelStock.js";
import { VISTA_CONTROL, diferenciaDe, textoCantidad, textoDeLaDiferencia, textoNumero } from "./controlStock.js";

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
 * LA DIFERENCIA HISTÓRICA de un contado, en texto y tono: la MISMA en la tabla
 * y en el panel. Null sin conteo.
 */
export function diferenciaAlContar(conteo, unidadFisica) {
  if (!conteo) return null;
  const { tono } = textoDeLaDiferencia(conteo.diferencia, unidadFisica);
  return { valor: Number(conteo.diferencia), texto: textoCantidad(conteo.diferencia, unidadFisica), tono };
}

/** "sobra 1 un", "faltan 14 un", "coincide": lo escrito contra el stock actual. */
export function textoContraActual(diferencia, unidadFisica) {
  const d = Number(diferencia);
  if (d === 0) return "coincide";
  const n = Math.abs(d);
  const verbo = d > 0 ? (n === 1 ? "sobra" : "sobran") : n === 1 ? "falta" : "faltan";
  return `${verbo} ${textoCantidad(n, unidadFisica)}`;
}

/** Cómo está el panel. */
export const MODO_PANEL = Object.freeze({
  /** Sin contar y sin nada escrito. */
  SIN_CONTAR: "sin_contar",
  /** Contado, sin tocar: lo que quedó guardado. */
  LECTURA: "lectura",
  /** Algo escrito —uno nuevo o "Corregir"—: contra el stock actual. */
  EDITANDO: "editando",
});

/**
 * LO QUE DICE EL PANEL: siempre tres renglones rotulados, para que nada se
 * mueva al pasar de un modo a otro, y la diferencia con la que se calcula la
 * plata.
 *
 * @param {object} p
 * @param {object} p.item         el ítem del listado (`stock`, `conteo`)
 * @param {number|null} p.escrito el total escrito, o null
 * @param {boolean} p.editando    hay algo escrito sin aceptar, o se tocó el campo
 * @param {string} p.unidadFisica
 * @returns {{ modo, renglones: Array<{rotulo, valor, tono}>, diferencia: number|null }}
 */
export function lecturaDelPanel({ item, escrito = null, editando = false, unidadFisica }) {
  const stock = Number(item?.stock ?? 0);
  const conteo = item?.conteo ?? null;
  const cantidad = (n) => textoCantidad(n, unidadFisica);
  if (editando && escrito != null) {
    const diferencia = diferenciaDe({ sistema: stock, contado: escrito });
    const { tono } = textoDeLaDiferencia(diferencia, unidadFisica);
    return {
      modo: MODO_PANEL.EDITANDO,
      diferencia,
      renglones: [
        { rotulo: "Stock actual", valor: cantidad(stock), tono: null },
        { rotulo: "Ingresado", valor: cantidad(escrito), tono: null },
        { rotulo: `Contra stock actual ${textoNumero(stock)}`, valor: textoContraActual(diferencia, unidadFisica), tono },
      ],
    };
  }
  if (conteo) {
    const d = diferenciaAlContar(conteo, unidadFisica);
    return {
      modo: MODO_PANEL.LECTURA,
      diferencia: d.valor,
      renglones: [
        { rotulo: "Stock al contar", valor: cantidad(conteo.sistema), tono: null },
        { rotulo: "Contado", valor: cantidad(conteo.total), tono: null },
        { rotulo: "Diferencia", valor: d.texto, tono: d.tono },
      ],
    };
  }
  return {
    modo: MODO_PANEL.SIN_CONTAR,
    diferencia: null,
    renglones: [
      { rotulo: "Stock actual", valor: cantidad(stock), tono: null },
      { rotulo: "Contado", valor: "—", tono: null },
      { rotulo: "Diferencia", valor: "—", tono: null },
    ],
  };
}

/**
 * LA COLUMNA STOCK SISTEMA, sin ambigüedad: de un contado, el stock AL CONTAR
 * —el de su diferencia— y debajo el actual; de uno sin contar, el actual.
 */
export function stockDeLaFila(item, unidadFisica) {
  const stock = Number(item?.stock ?? 0);
  const conteo = item?.conteo ?? null;
  if (conteo) {
    return { valor: Number(conteo.sistema), texto: textoCantidad(conteo.sistema, unidadFisica), nota: `al contar · actual ${textoNumero(stock)}` };
  }
  return { valor: stock, texto: textoCantidad(stock, unidadFisica), nota: "actual" };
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
 * LA REVISIÓN DE LO CONTADO, diciendo QUÉ compara: el stock actual contra lo
 * contado más lo que entró y salió después. No es la diferencia al contar —esa
 * es la de "Con diferencia"—, y el texto lo separa para que no se lean como
 * contradictorias. `conDiferencia` es el número del filtro.
 */
export function textoRevisionAlDia(revisados, conDiferencia) {
  if (revisados === 0) return "Todavía no hay nada contado para revisar.";
  const cuantos = revisados === 1 ? "1 contado" : `${revisados} contados`;
  const aparte =
    conDiferencia > 0
      ? ` Las diferencias al contar son otra cosa: están en "Con diferencia" (${conDiferencia}).`
      : "";
  return `Revisé ${cuantos}: el stock actual es lo contado más lo que entró y salió después. No hay nada para corregir.${aparte}`;
}

/** El rótulo de la revisión cuando hay algo para corregir. */
export const TITULO_REVISION_A_CORREGIR = "EL STOCK ACTUAL NO ES LO CONTADO MÁS LO QUE PASÓ DESPUÉS";

/**
 * El vecino de `actual` en la lista que se ve: `paso` −1 es el anterior, +1 el
 * siguiente. Sin `actual` en la lista, el siguiente es el primero.
 */
export function vecinoEnLaLista(items = [], actual = null, paso = 1) {
  const i = actual ? items.findIndex((x) => x.id === actual.id) : -1;
  if (i < 0) return paso > 0 ? items[0] ?? null : null;
  return items[i + paso] ?? null;
}
