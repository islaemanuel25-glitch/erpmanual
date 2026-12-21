// lib/compras-proveedor/claveDelIntento.js
//
// LA CLAVE DEL INTENTO DE CREAR UN PEDIDO, DEL LADO DE LA PANTALLA (AUD-57).
// Puro: sin React ni red.
//
// Es la forma del modal de ajuste de stock (AUD-26): la clave se reusa solo si
// se vuelve a mandar EXACTAMENTE el mismo cuerpo —el reintento después de un
// error de red o de un doble toque—; si el cuerpo cambió, es otro intento y
// lleva otra clave. Después de un pedido creado se olvida.
//
// `intento` es el objeto que la pantalla guarda (un `useRef().current`):
// `{ firma, clave }`.

import { nuevaClaveDePago } from "@/lib/finanzas/pagosProveedores";

/** El intento vacío, para arrancar y para olvidar después de crear. */
export const INTENTO_VACIO = Object.freeze({ firma: null, clave: null });

/**
 * La clave para mandar `cuerpo`, y el intento como queda. Mismo cuerpo que el
 * intento anterior → la misma clave; otro → una nueva.
 */
export function claveParaElEnvio(intento, cuerpo, prefijo = "pedido") {
  const firma = JSON.stringify(cuerpo);
  if (intento?.firma === firma && intento?.clave) return { clave: intento.clave, intento };
  const nuevo = { firma, clave: nuevaClaveDePago(prefijo) };
  return { clave: nuevo.clave, intento: nuevo };
}
