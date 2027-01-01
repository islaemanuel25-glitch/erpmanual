// LO CONTADO, PUESTO EN LAS FILAS QUE DIBUJA LA RECEPCIÓN (2026-12-31).
//
// Con factura, un renglón contado distinto del papel seguía mostrando solo lo
// del papel: "5 · $48.000,00" con 4 contados. Lo contado vive en los mapas de
// la pantalla, por línea del pedido, y las filas son del papel: acá se juntan,
// en cada dibujo, así que al guardar un renglón cambia sin volver a pedir nada.
//
// Qué es un conteo lo decide `loContadoDeLaLinea`, la misma pregunta con la que
// abre Corregir y la del cierre: un "✓ Coincide" o la cantidad pedida con la que
// arranca la pantalla no lo son; lo pesado sin contar las piezas, donde el papel
// factura los kilos, sí (2027-01-01).
//
// Módulo puro.

import { kilosQueTraeElPapel, loContadoDeLaLinea, renglonesDeLaLinea, unidadesDeLosRenglones } from "@/lib/compras-proveedor/cierreDeRecepcion";
import { contadaEnCero, contadoEnUnidades, filaConLoContado } from "@/lib/compras-proveedor/costoConRegalo";

const redondeo = (n) => Math.round(n * 1000) / 1000;

/**
 * El conteo de la línea de esta fila, o null. Si algún renglón trae los kilos,
 * manda ése: ahí se pesa sin contar piezas.
 *
 * ── CONTADA EN CERO SON CERO KILOS (2027-01-01) ────────────────────────────
 *
 * Al cierre un cero no viaja (`kilosDelCierre`), y sin él la lista se quedaba sin
 * qué comparar: 41 kg del papel y 0 cargados decía «41 kg» y «✓». Se mira acá lo
 * que cargó la persona (`pesados`). Con otro renglón en piezas, 0 kilos sin
 * contarlas no es cero: esas piezas entran igual.
 */
function conteoDeLaLinea(fila, renglones, lleva) {
  const conteo = loContadoDeLaLinea(renglones.find((f) => f.cantidadEnKilos === true) ?? fila, {
    ...lleva,
    kgRecibidos: { ...lleva.pesados, ...lleva.kgRecibidos },
  });
  if (!conteo) return null;
  const enCero = contadaEnCero(conteo) && (conteo.cantidadRecibida !== null || renglones.every((f) => f.cantidadEnKilos === true));
  return { ...conteo, kgRecibidos: enCero ? 0 : conteo.kgRecibidos || null };
}

/**
 * LO CONTADO DE LA LÍNEA DE ESTA FILA, contra lo que dicen sus renglones.
 *
 * @returns null si nadie la contó o no se puede comparar —falta saber en qué
 *   viene, o los kilos—, o `{ entro, papel, faltan, enKilos, renglones }`: en
 *   unidades, o en kilos lo que se mide por kilo. `faltan` negativo es que sobra.
 *   Con los kilos cargados y un papel que no los dice, `papel` y `faltan` van en
 *   null.
 */
export function loContadoDeLaFila(fila, lleva) {
  if (fila?.pedidoDetalleId == null || fila.sinPapel === true || fila.noVino === true) return null;
  const renglones = renglonesDeLaLinea(fila, lleva.filas);
  const conteo = conteoDeLaLinea(fila, renglones, lleva);
  if (!conteo) return null;
  const linea = {
    ...conteo,
    recibeEnKilos: fila.recibeEnKilos,
    unidad: fila.unidadPedido,
    factorPack: fila.factorPack,
  };
  const comparar = (enKilos) => {
    const entro = contadoEnUnidades(linea, { kilos: enKilos });
    // Los kilos que cargó alguien, aunque el papel no diga cuántos son.
    if (enKilos && entro !== null && renglones.some((f) => f.faltanKilos)) return entro === 0 && !fila.recibeEnKilos ? null : { entro, papel: null, faltan: null, enKilos, renglones: renglones.length };
    const papel = enKilos && !fila.recibeEnKilos ? kilosQueTraeElPapel(renglones) : unidadesDeLosRenglones(renglones);
    if (entro === null || papel === null) return null;
    return { entro, papel: redondeo(papel), faltan: redondeo(papel - entro), enKilos, renglones: renglones.length };
  };
  const porKilo = renglones.every((f) => f.porKilo === true) ? comparar(true) : null;
  // Lo facturado en kilos no dice cuántas piezas son: solo se compara en kilos.
  return porKilo ?? (renglones.some((f) => f.cantidadEnKilos === true) ? null : comparar(false));
}

/**
 * El costo con regalo, el que toca con lo contado ahora: divide solo el regalo
 * que entró. La fila trae el de cuando se leyó la conciliación, y contar no la
 * vuelve a pedir. Si alguien contó y no se puede comparar, queda el que vino.
 */
function conElCostoDeLoContado(fila, loContado, lleva) {
  const campo = fila?.costoConRegalo ? "costoConRegalo" : fila?.delPago ? "delPago" : null;
  if (!campo || fila.noVino === true) return fila;
  const cuenta = fila[campo];
  // Sin kilos que entren el cierre no lo mueve: queda el que vino.
  if (cuenta.enKilos && loContado?.entro === 0 && !fila.recibeEnKilos) return fila;
  if (loContado ? loContado.enKilos !== Boolean(cuenta.enKilos) : conteoDeLaLinea(fila, renglonesDeLaLinea(fila, lleva.filas), lleva)) return fila;
  return { ...fila, [campo]: filaConLoContado({ costoConRegalo: cuenta }, loContado?.entro ?? null).costoConRegalo };
}

/**
 * Las filas de la pantalla, cada una con lo que se contó de su línea y con el
 * costo que le toca a eso.
 *
 * @param lleva  lo que lleva la pantalla: los mapas, con los kilos que entran;
 *               `pesados`, los que cargó una persona, también en cero; y `filas`
 *               con la marca de revisada que se ve
 */
export const filasConLoContado = (filas, lleva) =>
  filas.map((fila) => {
    const loContado = loContadoDeLaFila(fila, lleva);
    return { ...conElCostoDeLoContado(fila, loContado, lleva), loContado };
  });
