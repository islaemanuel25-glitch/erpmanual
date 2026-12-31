// CÓMO SE ORDENA LO QUE SE RECIBE, PARA LA LISTA DEL CELULAR Y PARA LA TABLA
// DE LA COMPUTADORA.
//
// Salió de `ListaDeLaFactura.jsx` el 2026-12-30, cuando la computadora pasó a
// tener su propia composición: qué renglón está revisado, qué parte abre un
// renglón dividido y qué va al final de la lista son lo mismo en las dos.
//
// Módulo puro.

import { numeroEscrito } from "@/lib/compras-proveedor/cantidadesEnTexto";
import { claveDeFila } from "@/lib/compras-proveedor/comprobante/filasDeConciliacion";
import { sePuedeDividir } from "@/lib/compras-proveedor/recepcion/renglonDividido";
import { totalDeLaLinea } from "@/lib/compras-proveedor/tarjetaDeRecepcion";

/** Lo que se tocó en la pantalla manda sobre lo que trajo la base. */
export const filaRevisada = (fila, revisadas = {}) => revisadas?.[claveDeFila(fila)] ?? fila?.revisada === true;

/**
 * ¿Esta fila es la primera parte visible de un renglón dividido? Entonces va
 * antes el renglón del papel: `{ lineaId, renglon, partes, abierta }`. `abierta`
 * dice si todavía se puede modificar o deshacer. Null en cualquier otra.
 */
export function divisionQueAbre(visibles, i, { filas, sinPedidoPrevio = false }) {
  const f = visibles[i];
  const lineaId = f?.divididaDeId;
  if (lineaId == null || !f.renglonOriginal) return null;
  if (visibles.slice(0, i).some((g) => g.divididaDeId === lineaId)) return null;
  return {
    lineaId,
    renglon: f.renglonOriginal,
    partes: filas.filter((g) => g.divididaDeId === lineaId),
    abierta: sinPedidoPrevio && f.correccionDelPapel != null,
  };
}

/** "Dividir renglón": quién lo ofrece y en cuál es lo único que se puede hacer. */
export const ofreceDividir = (fila, { sinPedidoPrevio = false } = {}) => sePuedeDividir(fila, { sinPedidoPrevio });

/**
 * LO QUE NO ES MERCADERÍA, AL FINAL Y POR GRUPO: `{ titulo, renglones }`, cada
 * renglón con su `rotulo` y su `valor` —o su `texto`, cuando no suma—. Un grupo
 * sin renglones no va.
 */
export function gruposDelFinal(noSonProductos = []) {
  const conCantidad = (f, porDefecto) => ({
    clave: claveDeFila(f),
    rotulo: `${f.textoCrudo ?? porDefecto} · ${numeroEscrito(f.cantidad)}`,
    valor: f.subtotal,
    texto: null,
  });
  const esEnvase = (f) => !f.cargo && !f.cargoAparte && !f.descuento && !f.cambio;
  return [
    { titulo: "Cargos repartidos en el costo", van: (f) => f.cargo, renglon: (f) => conCantidad(f, "Cargo") },
    { titulo: "Cargos aparte, fuera del costo", van: (f) => f.cargoAparte, renglon: (f) => conCantidad(f, "Cargo") },
    { titulo: "Descuentos repartidos en el costo", van: (f) => f.descuento, renglon: (f) => conCantidad(f, "Descuento") },
    {
      titulo: "Cambios de mercadería",
      van: (f) => f.cambio,
      renglon: (f) => ({ clave: claveDeFila(f), rotulo: f.textoCrudo ?? "Cambio", valor: 0, texto: "Cambio · no suma" }),
    },
    { titulo: "Envases", van: esEnvase, renglon: (f) => conCantidad(f, "Envase") },
  ]
    .map(({ titulo, van, renglon }) => ({ titulo, renglones: noSonProductos.filter(van).map(renglon) }))
    .filter((g) => g.renglones.length > 0);
}

export const SIN_RESULTADOS = "No hay productos que coincidan con este filtro.";
export const TITULO_SIN_FACTURA = "Llegó sin factura";
export const BAJADA_CONTAR_SIN_FACTURA = "Contá lo que llegó. El costo es el del pedido.";

/** Qué es cada fila de la tabla de la computadora. */
export const FILA = Object.freeze({ TITULO: "TITULO", DIVISION: "DIVISION", LINEA: "LINEA", RESTO: "RESTO", VACIO: "VACIO" });

/**
 * LAS FILAS DE LA TABLA DE LA COMPUTADORA, EN ORDEN.
 *
 * Los productos como vienen en el papel; antes de los de cada factura, su
 * título, solo si hay más de una; antes de las partes de un renglón dividido,
 * el renglón; y al final, lo que no es mercadería.
 *
 * @param facturaDe  (fila) => `{ clave, nombre }` de su factura, o null
 */
export function filasDeLaTabla({
  visibles = [],
  filas = visibles,
  noSonProductos = [],
  sinPedidoPrevio = false,
  facturaDe = () => null,
}) {
  const varias = new Set(filas.map((f) => facturaDe(f)?.clave).filter((c) => c != null)).size > 1;
  const salida = [];
  let anterior = null;
  visibles.forEach((f, i) => {
    const factura = varias ? facturaDe(f) : null;
    if (factura && factura.clave !== anterior) {
      salida.push({ tipo: FILA.TITULO, clave: `factura-${factura.clave}`, texto: factura.nombre });
      anterior = factura.clave;
    }
    const division = divisionQueAbre(visibles, i, { filas, sinPedidoPrevio });
    if (division) salida.push({ tipo: FILA.DIVISION, clave: `division-${division.lineaId}`, division });
    salida.push({ tipo: FILA.LINEA, clave: claveDeFila(f), fila: f });
  });
  // Ningún producto pasa el filtro, pero abajo quedan envases o cargos: la tabla
  // no está vacía y el mensaje va en una fila.
  if (visibles.length === 0 && noSonProductos.length > 0) salida.push({ tipo: FILA.VACIO, clave: "vacio" });
  for (const grupo of gruposDelFinal(noSonProductos)) {
    salida.push({ tipo: FILA.TITULO, clave: `grupo-${grupo.titulo}`, texto: grupo.titulo });
    for (const r of grupo.renglones) salida.push({ tipo: FILA.RESTO, clave: `resto-${r.clave}`, renglon: r });
  }
  return salida;
}

/** Lo que suman los totales de las filas, sin arrastrar el error del decimal. */
export const sumaDeLosTotales = (filas = []) =>
  filas.reduce((suma, f) => suma + Math.round((totalDeLaLinea(f) ?? 0) * 100), 0) / 100;

/** "12,3 %", con su signo y el menos tipográfico. */
export const textoDelPorcentaje = (pct) => `${pct < 0 ? "−" : ""}${Math.abs(pct).toFixed(1).replace(".", ",")} %`;

/** "(12,3 %)", o "" si no hay porcentaje. */
export const porcentajeEntreParentesis = (pct) => (pct != null ? `(${textoDelPorcentaje(pct)})` : "");
