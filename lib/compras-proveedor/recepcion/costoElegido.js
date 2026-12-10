// lib/compras-proveedor/recepcion/costoElegido.js
//
// UN COSTO ESCRITO A MANO AL CONFIRMAR UNA RECEPCIÓN (2026-12-10).
//
// La hoja de Corregir ofrece dos precios: el del papel y el que ya tenía el
// ERP. `confirmar_recepcion` del MCP agrega un tercero, un monto que dice la
// persona, y lo manda en `costosElegidos` de `recibir/[id]` —la pantalla no lo
// manda, como `costosAceptados`—. Entra en la MISMA transacción que el resto
// del cierre, así que `anular_recepcion` lo vuelve atrás con lo demás.
//
// Lo que la pantalla impide del todo se impide igual: un costo que se mueve
// más de lo que un precio puede moverse de una compra a otra
// (`CAMBIO_PLAUSIBLE_PCT`, el 35 % con que la tarjeta frena una escala que no
// se deduce: "un costo que salta así nunca puede entrar") no entra escrito a
// mano. Si el papel lo dice, se elige "papel", que pasa por los controles de
// la lectura (`saltoDePrecioAceptable`).
//
// Puro: lo usan la ruta y la previsualización del MCP, con el mismo número.

import { CAMBIO_PLAUSIBLE_PCT } from "@/lib/compras-proveedor/comprobante/unidadPorPrecio";
import { formatearMoneda } from "@/lib/moneda";

/**
 * ¿Puede entrar este costo escrito a mano contra el que tiene hoy la ficha?
 *
 * @param costo     el elegido, en la escala del costo maestro (por bulto de la ficha, o por kilo)
 * @param anterior  el costo maestro de hoy
 * @returns `{ puede, cambioPct, porque }`
 */
export function costoElegidoPuedeEntrar({ costo, anterior } = {}) {
  const c = Number(costo);
  if (!Number.isFinite(c) || !(c > 0)) return { puede: false, cambioPct: null, porque: "El costo elegido tiene que ser un número mayor que cero." };
  const a = Number(anterior);
  // Sin costo anterior no hay contra qué medir el salto: es el primer costo.
  if (!Number.isFinite(a) || !(a > 0)) return { puede: true, cambioPct: null, porque: null };
  const cambioPct = ((c - a) / a) * 100;
  if (Math.abs(cambioPct) > CAMBIO_PLAUSIBLE_PCT) {
    return {
      puede: false,
      cambioPct,
      porque:
        `${formatearMoneda(c)} contra ${formatearMoneda(a)} es un ${Math.round(Math.abs(cambioPct))} % ${cambioPct < 0 ? "menos" : "más"}: ` +
        `un costo escrito a mano no puede moverse más del ${CAMBIO_PLAUSIBLE_PCT} %, como en la pantalla. Si el papel lo cobra así, elegí el del papel.`,
    };
  }
  return { puede: true, cambioPct, porque: null };
}

/**
 * Los costos elegidos que viajan en el cuerpo de `recibir`, leídos: un mapa de
 * línea del pedido a costo. Lo que no es un número mayor que cero se rechaza
 * con el id de la línea, no se descarta callado.
 *
 * @returns `{ elegidos: Map<number, number>, malos: number[] }`
 */
export function leerCostosElegidos(crudo) {
  const elegidos = new Map();
  const malos = [];
  if (crudo && typeof crudo === "object" && !Array.isArray(crudo)) {
    for (const [k, v] of Object.entries(crudo)) {
      const id = Number(k);
      const costo = Number(v);
      if (!Number.isFinite(id)) continue;
      if (!Number.isFinite(costo) || !(costo > 0)) malos.push(id);
      else elegidos.set(id, costo);
    }
  }
  return { elegidos, malos };
}
