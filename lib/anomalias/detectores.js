// lib/anomalias/detectores.js
//
// EL REGISTRO DE LOS DETECTORES DE ANOMALÍAS (2026-12-17).
//
// Un solo motor: cada detector de esta lista es un chequeo de
// ejecutar_chequeos_salud (`lib/anomalias/chequeos.js` los convierte) y
// consultar_anomalias_operativas es su vista detallada. No hay otro.
//
// La tanda 2 suma COMPRAS, TRANSFERENCIAS y FINANZAS agregando su archivo de
// detectores acá: la forma de la anomalía (`anomalia.js`), el contexto, los
// umbrales, los chequeos y la herramienta no cambian.
//
// Un detector es:
//   { tipo, familia, descripcion, reutiliza, resuelve, chequeo?, detectar(ctx) }
// `chequeo`, si está, es el chequeo de ejecutar_chequeos_salud que YA es este
// detector: no se agrega otro con el mismo contenido.

import { DETECTORES_STOCK } from "./detectoresStock.js";
import { DETECTORES_COSTOS } from "./detectoresCostos.js";
import { DETECTORES_COMPRAS } from "./detectoresCompras.js";
import { DETECTORES_FINANZAS } from "./detectoresFinanzas.js";

export const DETECTORES = Object.freeze([...DETECTORES_STOCK, ...DETECTORES_COSTOS, ...DETECTORES_COMPRAS, ...DETECTORES_FINANZAS]);

export const TIPOS_DE_ANOMALIA = Object.freeze(DETECTORES.map((d) => d.tipo));
