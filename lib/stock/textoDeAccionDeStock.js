// lib/stock/textoDeAccionDeStock.js
//
// CADA ACCIÓN DE `AuditoriaStock`, EN PALABRAS. Una sola lista.
//
// La leen el historial del producto y la "Actividad reciente" del Panel. Antes
// la tenía solo el historial, y con las acciones del Control de stock nada más:
// el Panel mostraba "Stock: CONTROL_CONTEO (20 → 18)".
//
// Las claves salen de donde se definen las acciones, así que una nueva que no
// tenga texto la ve el candado (`textoDeAccionDeStock.test.mjs`).

import { ACCION_AUDITORIA_AJUSTE, TIPO_AJUSTE } from "@/lib/stock/ajusteManual";
import { ACCION_AUDITORIA_CONTROL } from "@/lib/stock/control/controlStock";
import { ACCIONES_RECEPCION } from "@/lib/transferencias/recepcion";

/** Cambiar el mínimo y el máximo: no mueve cantidad. */
export const ACCION_LIMITES = "LIMITES";

const DEL_CONTROL = Object.freeze({
  [ACCION_AUDITORIA_CONTROL.CONTEO]: "Conteo aceptado en el Control de stock",
  [ACCION_AUDITORIA_CONTROL.RECUENTO]: "Recuento en el Control de stock (reemplaza el conteo anterior)",
  [ACCION_AUDITORIA_CONTROL.CORRECCION]: "Corrección de un conteo del Control de stock",
  [ACCION_AUDITORIA_CONTROL.CORRECCION_REVISION]: "Corrección en la revisión del Control de stock",
  [ACCION_AUDITORIA_CONTROL.BORRADO]: "Conteo borrado en el Control de stock (el stock vuelve)",
  [ACCION_AUDITORIA_CONTROL.PUESTO_EN_CERO]: "Puesto en cero al terminar el Control de stock (nadie lo contó)",
  [ACCION_AUDITORIA_CONTROL.PUESTO_EN_CERO_DESHECHO]:
    "Se deshizo la puesta en cero de un Control de stock terminado (el stock vuelve)",
});

export const TEXTO_DE_ACCION_DE_STOCK = Object.freeze({
  ...DEL_CONTROL,
  [ACCION_AUDITORIA_AJUSTE[TIPO_AJUSTE.SUMAR]]: "Ajuste manual de stock (se sumó)",
  [ACCION_AUDITORIA_AJUSTE[TIPO_AJUSTE.RESTAR]]: "Ajuste manual de stock (se restó)",
  [ACCION_AUDITORIA_AJUSTE[TIPO_AJUSTE.FIJAR]]: "Ajuste manual de stock (se puso la cantidad)",
  [ACCIONES_RECEPCION.FALTANTE]: "Faltó al recibir una transferencia (vuelve al que la mandó)",
  [ACCIONES_RECEPCION.EXCEDENTE]: "Llegó de más en una transferencia (se descuenta al que la mandó)",
  [ACCIONES_RECEPCION.AGREGADO]: "Llegó sin estar en el remito de una transferencia (se descuenta al que la mandó)",
  [ACCION_LIMITES]: "Cambio del mínimo y el máximo de stock",
});

/** ¿La escribió el Control de stock? */
export const esDelControlDeStock = (accion) => Object.hasOwn(DEL_CONTROL, accion);

/** El texto de una acción; de una que ya no se usa, uno general, nunca el código. */
export const textoDeAccionDeStock = (accion) =>
  Object.hasOwn(TEXTO_DE_ACCION_DE_STOCK, accion) ? TEXTO_DE_ACCION_DE_STOCK[accion] : "Cambio de stock";
