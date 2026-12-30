// LO QUE LA RECEPCIÓN DICE DE UNA LÍNEA, SIN DECIR CÓMO SE DIBUJA.
//
// Salió de `TarjetaLineaFactura.jsx` el 2026-12-30, tal cual estaba, cuando la
// computadora pasó a dibujar los productos en una tabla: la tarjeta del celular
// y la fila de la tabla dicen lo mismo porque lo leen de acá. Ninguna de las
// dos decide un aviso, un tono ni un número por su cuenta.
//
// Módulo puro.

import { formatearMoneda } from "@/lib/moneda";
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
  precioDistintoDentroDeLaVariacion,
} from "@/lib/compras-proveedor/estadoDeLineaFacturada";

/** En la tabla de la computadora el botón de al lado ya dice "Elegir producto". */
export const TEXTO_SIN_PRODUCTO_CORTO = "Todavía no se sabe qué producto es.";
export const TEXTO_SIN_PRODUCTO = `${TEXTO_SIN_PRODUCTO_CORTO} Tocá Corregir para elegirlo.`;
export const TEXTO_NO_PEDIDO = "El proveedor lo facturó y no estaba en el pedido.";

/** 6, no "6.000". */
export function cantidadLimpia(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return "—";
  return Number.isInteger(v) ? String(v) : String(Number(v.toFixed(3)));
}

/**
 * @param fila             la fila de la conciliación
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
    cantidad: cantidadEnEscalaDelPedido(fila),
    convertida,
    elPapelDice: convertida ? `el papel dice ${cantidadLimpia(fila?.cantidad)} u` : null,
    diferencia:
      faltan != null && faltan !== 0
        ? faltan > 0
          ? `falta ${cantidadLimpia(faltan)}`
          : `sobra ${cantidadLimpia(-faltan)}`
        : null,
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
