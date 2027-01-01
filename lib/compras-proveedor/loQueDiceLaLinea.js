// LO QUE LA RECEPCIÓN DICE DE UNA LÍNEA, SIN DECIR CÓMO SE DIBUJA.
//
// Salió de `TarjetaLineaFactura.jsx` el 2026-12-30, tal cual estaba, cuando la
// computadora pasó a dibujar los productos en una tabla: la tarjeta del celular
// y la fila de la tabla dicen lo mismo porque lo leen de acá. Ninguna de las
// dos decide un aviso, un tono ni un número por su cuenta.
//
// Módulo puro.

import { enBultosYUnidades, enPacks, numeroEscrito } from "@/lib/compras-proveedor/cantidadesEnTexto";
import { formatearKgExacto, formatearMoneda } from "@/lib/moneda";
import { cuantoSeValoriza } from "@/lib/compras-proveedor/gananciaDelDeposito";
import { renglonesDeLaTarjeta } from "@/lib/compras-proveedor/tarjetaDeRecepcion";
import { DECISION_DE_PRECIO, decisionVigente, textoDeDecision } from "@/lib/compras-proveedor/decisionDePrecio";
import {
  AVISO_NO_DA_EL_PAPEL,
  AVISO_PAPEL_CORRIDO,
  ESTADO_LINEA,
  bultoDelPapelSinBultoEnLaFicha,
  cantidadEnEscalaDelPedido,
  cantidadFueConvertida,
  cuadraConElPapel,
  diferenciaDeCantidad,
  escalaSinDeducir,
  estadoDeLinea,
  frenoYaDecidido,
  loQueNoCuadra,
  quedoEnBultos,
  precioDistintoDentroDeLaVariacion,
  unidadesConSueltas,
} from "@/lib/compras-proveedor/estadoDeLineaFacturada";

/** En la tabla de la computadora el botón de al lado ya dice "Elegir producto". */
export const TEXTO_SIN_PRODUCTO_CORTO = "Todavía no se sabe qué producto es.";
export const TEXTO_SIN_PRODUCTO = `${TEXTO_SIN_PRODUCTO_CORTO} Tocá Corregir para elegirlo.`;
export const TEXTO_NO_PEDIDO = "El proveedor lo facturó y no estaba en el pedido.";

/** ¿Completan bultos justos, sin sueltas? 7 ÷ 12 × 12 no da 7 exacto. */
const sonJustas = (unidades, factor) => (Math.round(unidades * 1000) / 1000) % factor === 0;

/**
 * Una cantidad al lado de otra que ya dice la presentación: "1", "6 u". Con
 * bultos y sueltas juntos el bulto va con su nombre, "1 PACK x24 y 6 u": "4 u de
 * 2" o "2 y 1 u" se leían como otra cosa. Y los kilos, con "kg".
 */
const enCorto = (unidades, factor, { enKilos = false, justas = sonJustas(unidades, factor) } = {}) =>
  enKilos ? formatearKgExacto(unidades) : justas ? enBultosYUnidades({ unidades, factor }) : enPacks(unidades, factor);

/** "falta 1", "sobra 6 u", "falta 1 PACK x24 y 6 u", "sobra 1,5 kg". */
const textoDeLoQueFalta = (unidades, factor, comoSeDice) =>
  `${unidades > 0 ? "falta" : "sobra"} ${enCorto(Math.abs(unidades), factor, comoSeDice)}`;

/** El factor si la fila se cuenta en bultos, y 1 si no. */
const porBulto = (fila) => (quedoEnBultos(fila) && Number(fila?.factorPack) > 1 ? Number(fila.factorPack) : 1);

/** Lo pedido: "3", "6 u", "1 PACK x24 y 6 u", "5 kg". */
export function loPedidoEnNumeros(fila) {
  const factor = fila?.unidadPedido === "BULTO" && Number(fila?.factorPack) > 1 ? Number(fila.factorPack) : 1;
  return enCorto(Number(fila?.cantidadPedida) * factor, factor, { enKilos: fila?.recibeEnKilos === true });
}

/**
 * "contaste 4 · falta 1", solo si se contó distinto del papel; con el producto
 * en varios renglones, de cuántas: "contaste 20 u de 24 u · falta 4 u".
 */
export function textoDeLoContado(fila) {
  const c = fila?.loContado;
  // El papel no dice los kilos y alguien los cargó: no hay con qué comparar.
  if (c?.enKilos && c.papel === null) return `contaste ${formatearKgExacto(c.entro)}`;
  if (!c?.faltan) return null;
  const factor = porBulto(fila);
  // Los tres números de la misma forma: con una suelta en uno, todos con nombre.
  const comoSeDice = { enKilos: c.enKilos === true, justas: [c.entro, c.papel].every((n) => sonJustas(n, factor)) };
  const contaste = `contaste ${enCorto(c.entro, factor, comoSeDice)}${c.renglones > 1 ? ` de ${enCorto(c.papel, factor, comoSeDice)}` : ""}`;
  return `${contaste} · ${textoDeLoQueFalta(c.faltan, factor, comoSeDice)}`;
}

/**
 * @param fila            la fila de la conciliación
 * @param sinPedidoPrevio  nació de una factura: no hay pedido con qué comparar
 */
export function loQueDiceLaLinea(fila, { sinPedidoPrevio = false } = {}) {
  const estado = estadoDeLinea(fila);
  const renglones = renglonesDeLaTarjeta(fila);
  const sinProducto = estado === ESTADO_LINEA.SIN_VINCULAR;
  const noPedida = estado === ESTADO_LINEA.NO_PEDIDO;

  // El papel vino en otra escala que el pedido y se convirtió: se dice lo que
  // el papel dice. Con el bulto del papel la cantidad ya lo cuenta.
  const convertida = cantidadFueConvertida(fila) && !bultoDelPapelSinBultoEnLaFicha(fila);
  const faltan = sinPedidoPrevio ? null : diferenciaDeCantidad(fila);
  const cantidad = cantidadEnEscalaDelPedido(fila);
  const factor = porBulto(fila);
  const contado = textoDeLoContado(fila);
  const conSueltas = unidadesConSueltas(fila);

  // Lo que ya se decidió dejar deja de ser una alerta (el porqué largo, en la
  // tarjeta).
  const dejaSuPrecio =
    estado !== ESTADO_LINEA.COINCIDE &&
    fila?.decisionPrecio?.decision === DECISION_DE_PRECIO.DEJA_EL_MIO &&
    (frenoYaDecidido(fila) || decisionVigente(fila) != null) &&
    renglones.erp != null;

  const corrida = fila?.corridaSospechada === true;
  const noCuadra = loQueNoCuadra(fila);

  return {
    renglones,
    sinProducto,
    noPedida,
    /** "✓ Coincide" se ofrece solo cuando no hay nada que decidir. */
    coincide: !noPedida && !sinProducto && estado === ESTADO_LINEA.COINCIDE,
    /** Cuánto dice el papel, con su presentación: lo que va en la tarjeta ya revisada. */
    cantidad:
      cantidad === null
        ? "—"
        : fila?.recibeEnKilos === true || fila?.cantidadEnKilos === true
          ? formatearKgExacto(cantidad)
          : fila?.sinPapel === true && fila.porKilo === true
          ? formatearKgExacto(cuantoSeValoriza(fila))
          : conSueltas !== null
          ? enPacks(conSueltas, Number(fila.factorPack))
          : enPacks(cantidad * factor, factor),
    elPapelDice: convertida ? `el papel dice ${numeroEscrito(fila?.cantidad)} u` : null,
    // Lo contado distinto manda: "falta 1" contra lo pedido, al lado de lo que se
    // contó, se leería como lo mismo y son dos cuentas.
    contado,
    diferencia: contado ?? (faltan ? textoDeLoQueFalta(faltan * factor, factor, { enKilos: fila?.recibeEnKilos === true }) : null),
    /** Los avisos de advertencia, en el orden en que se leen. */
    advertencias: [
      corrida ? AVISO_PAPEL_CORRIDO : null,
      !corrida && (noCuadra?.que === "ELEGIR" || noCuadra?.otroProducto === true) && !frenoYaDecidido(fila)
        ? noCuadra.texto
        : null,
      !corrida && !escalaSinDeducir(fila) && cuadraConElPapel(fila) === false ? AVISO_NO_DA_EL_PAPEL : null,
    ].filter(Boolean),
    dejaSuPrecio,
    textoDejaSuPrecio: dejaSuPrecio
      ? `${textoDeDecision(DECISION_DE_PRECIO.DEJA_EL_MIO)} · ${formatearMoneda(renglones.erp.importe)} / ${renglones.erp.unidad}`
      : null,
    /** Por qué no hay números que comparar, o null. */
    todavia: sinProducto ? TEXTO_SIN_PRODUCTO : noPedida && !sinPedidoPrevio ? TEXTO_NO_PEDIDO : null,
    /** "peligro", "aviso" o null. */
    tono:
      noPedida && !sinPedidoPrevio
        ? "peligro"
        : estado === ESTADO_LINEA.COINCIDE || dejaSuPrecio || precioDistintoDentroDeLaVariacion(fila)
          ? null
          : "aviso",
  };
}

/** Lo que dice el botón de "✓ Coincide" para quien no lo ve. */
export const etiquetaDeCoincide = (fila) =>
  fila?.sinPapel === true
    ? `Llegó lo pedido de ${fila?.producto || "este producto"}`
    : `Aceptar lo que dice la factura para ${fila?.producto || "este producto"}`;
