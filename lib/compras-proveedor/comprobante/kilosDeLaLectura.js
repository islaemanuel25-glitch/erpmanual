// EN QUÉ RENGLONES DE UNA LECTURA LA CANTIDAD SON KILOS, CON LO GUARDADO.
//
// La lectura sola no lo sabe: 41 kg de salame y 41 alfajores son el mismo
// número. Lo contesta el producto, y cuál es está en los renglones guardados
// del comprobante. Lo usan las pantallas que dibujan "así lo entendió" con una
// lectura que ya está en la base: el papel que no cierra y la receta propuesta.

import { RENGLON_VIGENTE } from "../recepcion/renglonDividido.js";
import { conLosKilosMarcados } from "./pruebaDeExplicacion.js";

/** Lo que miran `kilosQueFacturaElRenglon` y los predicados de la ficha. */
const FICHA = {
  unidad_medida: true,
  factor_pack: true,
  precio_costo: true,
  modoCompraProveedor: true,
  modoVentaDeposito: true,
  pesoEsFijo: true,
  pesoReferenciaKg: true,
};

/**
 * @param lectura        la que se va a dibujar
 * @param comprobanteId  el papel de la que salió, ya comprobado que es de esta
 *                       ubicación
 * @returns la lectura con `enKilos` en esos renglones
 */
export async function lecturaConSusKilos(db, lectura, comprobanteId) {
  const guardados = await db.comprobanteLinea.findMany({
    where: { comprobanteId, productoLocalId: { not: null }, ...RENGLON_VIGENTE },
    select: { orden: true, textoCrudo: true, productoLocalId: true },
  });
  if (!guardados.length) return lectura;
  const locales = await db.productoLocal.findMany({
    where: { id: { in: guardados.map((g) => g.productoLocalId) } },
    select: { id: true, base: { select: FICHA } },
  });
  const ficha = new Map(locales.map((l) => [l.id, l.base]));
  return conLosKilosMarcados(lectura, (linea, i) => {
    // La lectura recién hecha no trae el orden: es el lugar, como al guardarla.
    // Y el texto tiene que ser el mismo, por si el papel se volvió a leer.
    const orden = Number(linea?.orden ?? i + 1);
    const g = guardados.find((x) => x.orden === orden && x.textoCrudo === linea?.descripcion);
    return g ? ficha.get(g.productoLocalId) ?? null : null;
  });
}
