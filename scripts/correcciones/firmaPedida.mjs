// QUÉ FIRMA PIDE EL OPERADOR AL GENERADOR Y A LA REVERSIÓN DE LA REPARACIÓN DE COSTO.
//
// `--firma doble-division` es el INC-0016; `--firma cantidad-en-unidades`, el
// INC-0017. Sin `--firma`, todas. Una sola tabla para los dos scripts, así el
// nombre de la carpeta y las fuentes que se revierten no se escriben dos veces.

import { FIRMA, FUENTE_DEL_COSTO } from "../../lib/anomalias/fuenteDelCosto.js";

const PEDIDAS = Object.freeze({
  "doble-division": { firma: FIRMA.DOBLE_DIVISION, sufijo: "dividido_por_el_pack" },
  "cantidad-en-unidades": { firma: FIRMA.CANTIDAD_EN_UNIDADES, sufijo: "cantidad_en_unidades" },
});

/** Las fuentes con que se repara cada firma: lo que la reversión filtra. */
export const FUENTES_DE_LA_FIRMA = Object.freeze({
  [FIRMA.DOBLE_DIVISION]: [FUENTE_DEL_COSTO.LIBRO, FUENTE_DEL_COSTO.VENTA_AL_COSTO],
  [FIRMA.CANTIDAD_EN_UNIDADES]: [FUENTE_DEL_COSTO.PRECIO_DEL_RENGLON],
});

/** `{ firma, sufijo }` de `--firma <nombre>`, o null si no se pidió. Un nombre desconocido aborta. */
export function firmaPedida(args) {
  const i = args.indexOf("--firma");
  if (i === -1) return null;
  const nombre = args[i + 1];
  const pedida = PEDIDAS[nombre];
  if (!pedida) throw new Error(`--firma desconocida: ${nombre ?? "(vacía)"}. Valen: ${Object.keys(PEDIDAS).join(", ")}`);
  return pedida;
}
