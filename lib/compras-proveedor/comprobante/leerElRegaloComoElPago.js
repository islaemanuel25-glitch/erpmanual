// EL REGALO SE LEE EN LA MISMA ESCALA QUE EL PAGO DE SU PRODUCTO.
//
// ── EL CASO (2026-12-30) ──────────────────────────────────────────────────
//
// El papel trae el mismo producto en dos renglones: 48 pagas y 12 de regalo, de
// un producto en bultos de 12. En qué viene un renglón lo decide su precio
// contra el costo (`deducirUnidad`), y un regalo no tiene precio: quedaba sin
// leer, con el número crudo en la unidad de la línea del pedido. Las 48 daban 4
// bultos y las 12 se leían como 12 bultos más: entraban 192 y habían llegado 60.
//
// Si el mismo papel dice en qué viene el producto cuando lo cobra, el regalo
// viene igual. Acá se le pone esa lectura, con la cantidad del regalo.
//
// Lo demás del regalo no cambia: sigue sin precio propio y en su renglón. El
// que lleva el costo es el pago, dividido por las unidades pagas y las de
// regalo (`dividirConElRegalo`), y para eso hace falta esta lectura. Un regalo
// sin pago al lado sigue sin lectura, como siempre, y no toca el costo.
//
// Es la única cuenta. La usan la conciliación —de donde leen la pantalla,
// "✓ Coincide", el cierre y el MCP— y la siembra del pedido.
//
// Módulo puro: sin React y sin Prisma.

import { lecturasPosibles } from "./unidadPorPrecio.js";

const idDeLinea = (l) => l?.pedidoDetalleId ?? l?.pedidoDetalle?.id ?? null;

/** ¿Van a la misma línea del pedido? Antes de sembrar no hay línea: es el producto. */
function vanALaMismaLinea(a, b) {
  const [x, y] = [idDeLinea(a), idDeLinea(b)];
  if (x != null && y != null) return x === y;
  return a?.productoBaseId != null && a.productoBaseId === b?.productoBaseId;
}

const esRegalo = (l) => l?.precio?.bonificado === true && l?.precio?.cantidadEnKilos !== true && l?.unidad == null;
const esPagoLeido = (l) => l?.unidad != null && l.unidad.requiereDecision !== true && l?.precio?.bonificado !== true;
const claveDeLectura = (l) => `${l.unidad.unidad}|${l.unidad.unidadesPorFacturada ?? ""}`;

/**
 * La lectura del pago que le toca a este regalo, o null. Primero la de su mismo
 * papel; si no hay, la de los otros. Con dos lecturas distintas no se elige.
 */
function lecturaDelPago(regalo, comprobante, comprobantes) {
  const pagosDe = (cs) =>
    cs.flatMap((c) => c?.lineas ?? []).filter((l) => esPagoLeido(l) && vanALaMismaLinea(regalo, l));
  const delPapel = pagosDe([comprobante]);
  const pagos = delPapel.length ? delPapel : pagosDe(comprobantes);
  return new Set(pagos.map(claveDeLectura)).size === 1 ? pagos[0].unidad : null;
}

/**
 * @param comprobantes  los papeles con sus líneas ya analizadas (`analizarLineas`)
 * @param factorDe      (productoBaseId) => cuántas unidades trae el bulto en la
 *                      ficha, el mismo número con que se leyó el renglón pago
 * @returns los mismos papeles, con los regalos leídos. Lo que no cambia es el
 *          mismo objeto.
 */
export function leerElRegaloComoElPago(comprobantes = [], { factorDe = () => null } = {}) {
  return comprobantes.map((c) => {
    if (!(c?.lineas ?? []).some(esRegalo)) return c;
    return {
      ...c,
      lineas: c.lineas.map((l) => {
        const pago = esRegalo(l) ? lecturaDelPago(l, c, comprobantes) : null;
        if (!pago) return l;
        return {
          ...l,
          unidad: {
            unidad: pago.unidad,
            unidadesPorFacturada: pago.unidadesPorFacturada,
            requiereDecision: false,
            comoElPago: true,
            ...(pago.fiambrePorPieza === true ? { fiambrePorPieza: true, pesoPorPiezaKg: pago.pesoPorPiezaKg } : {}),
            lecturas: lecturasPosibles({
              cantidad: l.cantidad,
              precioFinal: 0,
              factorPack: pago.fiambrePorPieza === true ? null : factorDe(l.productoBaseId),
              unidadesPorFacturada: pago.unidadesPorFacturada,
            }),
          },
        };
      }),
    };
  });
}
