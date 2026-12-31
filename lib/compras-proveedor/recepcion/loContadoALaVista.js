// LO CONTADO, PUESTO EN LAS FILAS QUE DIBUJA LA RECEPCIÓN (2026-12-31).
//
// Con factura, un renglón contado distinto del papel seguía mostrando solo lo
// del papel: "5 · $48.000,00" con 4 contados. Lo contado vive en los mapas de
// la pantalla, por línea del pedido, y las filas son del papel: acá se juntan,
// en cada dibujo, así que al guardar un renglón cambia sin volver a pedir nada.
//
// Qué es un conteo lo decide `laContoAlguien`, la misma pregunta del cierre: un
// "✓ Coincide" o la cantidad pedida con la que arranca la pantalla no lo son.
//
// Módulo puro.

import { laContoAlguien, renglonesDeLaLinea, unidadesDeLosRenglones } from "@/lib/compras-proveedor/cierreDeRecepcion";
import { contadoEnUnidades, filaConLoContado } from "@/lib/compras-proveedor/costoConRegalo";

const redondeo = (n) => Math.round(n * 1000) / 1000;

/** Los kilos que dice el papel de estos renglones; null si a alguno le faltan. */
const kilosDelPapel = (renglones) =>
  renglones.every((f) => Number(f.peso) > 0) ? renglones.reduce((a, f) => a + Number(f.peso), 0) : null;

/**
 * LO CONTADO DE LA LÍNEA DE ESTA FILA, contra lo que dicen sus renglones.
 *
 * @returns null si nadie la contó o no se puede comparar —falta saber en qué
 *   viene, o los kilos—, o `{ entro, papel, faltan, enKilos, renglones }`: en
 *   unidades, o en kilos lo que se mide por kilo. `faltan` negativo es que sobra.
 */
export function loContadoDeLaFila(fila, { kilosPorDefecto = {}, ...lleva }) {
  if (fila?.pedidoDetalleId == null || fila.sinPapel === true || fila.noVino === true) return null;
  const id = fila.pedidoDetalleId;
  const renglones = renglonesDeLaLinea(fila, lleva.filas);
  if (!laContoAlguien({ ...lleva, id, renglones })) return null;
  const kilos = lleva.kgRecibidos?.[id];
  const linea = {
    cantidadRecibida: lleva.recibidos?.[id],
    unidadesSueltas: lleva.sueltas?.[id],
    unidadesFisicas: lleva.fisicas?.[id],
    // La estimación con la que abre la pantalla no la pesó nadie.
    kgRecibidos: id in kilosPorDefecto && Number(kilosPorDefecto[id]) === Number(kilos) ? null : kilos,
    unidad: fila.unidadPedido,
    factorPack: fila.factorPack,
  };
  const comparar = (enKilos) => {
    const entro = contadoEnUnidades(linea, { kilos: enKilos });
    const papel = enKilos ? kilosDelPapel(renglones) : unidadesDeLosRenglones(renglones);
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
  if (loContado ? loContado.enKilos !== Boolean(cuenta.enKilos) : laContoAlguien({ ...lleva, id: fila.pedidoDetalleId, renglones: renglonesDeLaLinea(fila, lleva.filas) })) return fila;
  return { ...fila, [campo]: filaConLoContado({ costoConRegalo: cuenta }, loContado?.entro ?? null).costoConRegalo };
}

/**
 * Las filas de la pantalla, cada una con lo que se contó de su línea y con el
 * costo que le toca a eso.
 *
 * @param lleva  lo que lleva la pantalla: los mapas, y `filas` con la marca de
 *               revisada que se ve
 */
export const filasConLoContado = (filas, lleva) =>
  filas.map((fila) => {
    const loContado = loContadoDeLaFila(fila, lleva);
    return { ...conElCostoDeLoContado(fila, loContado, lleva), loContado };
  });
