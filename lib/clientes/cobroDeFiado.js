// lib/clientes/cobroDeFiado.js
//
// CON QUÉ SE COBRA UN FIADO. Puro: lo usan el formulario y el servidor.
//
// Son los medios del POS menos el fiado —cobrar un fiado con fiado no es
// cobrar—: Tesorería suma cada cobro a lo cobrado de su medio, así que tienen
// que ser los mismos y llamarse igual.

import { MEDIOS_SIN_COBRO } from "../caja/efectivoEsperado.js";
import { MEDIO_LABEL, ORDEN_MEDIO, etiquetaMedio } from "../pos-ventas/pagos.js";

/** `{ valor, texto }`, en el orden con el que el ERP muestra los medios. */
export const MEDIOS_DE_COBRO_DE_FIADO = Object.freeze(
  ORDEN_MEDIO.filter((m) => !MEDIOS_SIN_COBRO.has(m)).map((m) => Object.freeze({ valor: m, texto: MEDIO_LABEL[m] }))
);

export const ERROR_FALTA_MEDIO = "Elegí con qué te pagó.";

export const esMedioDeCobroDeFiado = (medio) => MEDIOS_DE_COBRO_DE_FIADO.some((m) => m.valor === medio);

/**
 * Con qué se cobró y si entró a la caja, para la lista de la cuenta corriente.
 * Null si no hay medio: no es un cobro, o es de antes de guardarlo.
 */
export const textoDelCobro = ({ medio, entroALaCaja } = {}) =>
  medio ? `${etiquetaMedio(medio)} · ${entroALaCaja ? "entró a la caja" : "no entró a la caja"}` : null;
