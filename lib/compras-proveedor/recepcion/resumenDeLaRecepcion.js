// lib/compras-proveedor/recepcion/resumenDeLaRecepcion.js
//
// CÓMO QUEDÓ CADA RENGLÓN DE UNA RECEPCIÓN, DICHO PARA QUIEN LA PREPARA.
//
// Lo usan las dos herramientas del MCP que escriben una recepción:
// `preparar_recepcion_factura` (por `comprobantes/desde-datos`) y
// `dividir_renglon_recepcion` (por `comprobantes/dividir-renglon`). Vivía
// adentro de la primera ruta; se mudó acá para que la segunda diga lo mismo con
// las mismas cuentas, y no con unas parecidas.
//
// Sale de la conciliación, que es lo que muestra Recibir mercadería: no hay un
// segundo cálculo de factor, de unidades ni de precio.
//
// Módulo puro: sin Prisma.

import { decisionDeCostoSugerida } from "@/lib/compras-proveedor/decisionDeCostoSugerida";
import { costoQueProponeElPrecio } from "@/lib/compras-proveedor/costoConRegalo";
import { textoDelRegalo } from "@/lib/compras-proveedor/tarjetaDeRecepcion";
import { ORIGEN_VINCULO } from "@/lib/compras-proveedor/comprobante/vinculo";

/** Más de esto de diferencia contra el costo del ERP, el renglón queda marcado. */
const DIFERENCIA_QUE_SE_MARCA_PCT = 10;

export const redondear = (v, d = 2) =>
  v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 10 ** d) / 10 ** d;

/**
 * Un renglón por fila: el producto, el factor, las cantidades en unidades y en
 * bultos, el costo por unidad y por bulto, y la diferencia contra el costo del
 * ERP. Un renglón SURTIDO (`surtido.js`) viene marcado `DIVIDIR_SURTIDO`, con
 * sus variedades como candidatas; una PARTE de un renglón dividido dice de cuál
 * renglón del papel salió (`parteDe`).
 */
export function resumenDeLaRecepcion({ conciliacion, comprobanteId, porBarra = new Map() }) {
  // `analizados` son los papeles del pedido, cada uno con sus renglones ya analizados.
  const papel = (conciliacion?.analizados ?? []).find((c) => Number(c.id) === Number(comprobanteId));
  const lineas = [...(papel?.lineas ?? [])].sort((a, b) => a.orden - b.orden);
  return lineas.map((l) => {
    const unidad = l.unidad ?? null;
    const factorPack = Number(unidad?.factorPack) > 0 ? Number(unidad.factorPack) : null;
    const unidadesPorFacturada = Number(unidad?.unidadesPorFacturada) > 0 ? Number(unidad.unidadesPorFacturada) : null;
    const cantidad = l.cantidad != null ? Number(l.cantidad) : null;
    const unidades = cantidad != null && unidadesPorFacturada ? cantidad * unidadesPorFacturada : null;
    const costoPorBulto = costoQueProponeElPrecio(l.precio);
    const costoErp = l.precio?.costoAnterior != null ? Number(l.precio.costoAnterior) : null;
    const decision = decisionDeCostoSugerida({ papel: costoPorBulto, tuyo: costoErp, factorPack });
    const diferenciaPct = decision.diferenciaPct != null ? redondear(decision.diferenciaPct, 1) : null;
    const factorDudoso = l.productoBaseId != null && (unidad?.requiereDecision === true || unidad?.unidad === "NO_SE_PUEDE_DECIDIR");
    const barra = porBarra.get(l.orden) ?? null;
    const surtido = l.origen === ORIGEN_VINCULO.SURTIDO;

    const pendiente = [];
    // Un surtido no tiene producto porque se divide, no porque falte buscarlo.
    // Y un cargo, un envase, un descuento o un cambio no son producto: no se
    // busca ninguno (`analizarLineas` los marca con `envase: true`).
    if (surtido) pendiente.push("DIVIDIR_SURTIDO");
    else if (l.productoBaseId == null && l.envase !== true) pendiente.push("SIN_PRODUCTO");
    if (factorDudoso) pendiente.push("FACTOR_DUDOSO");
    if (diferenciaPct != null && Math.abs(diferenciaPct) > DIFERENCIA_QUE_SE_MARCA_PCT) pendiente.push("DIFERENCIA_DE_COSTO");

    const candidatos = [
      ...(barra ? [{ productoId: barra.productoBaseId, nombre: barra.nombre, porque: "mismo código de barras" }] : []),
      ...(l.candidatos ?? []).map((c) => ({ productoId: c.productoBaseId, nombre: c.nombre ?? null })),
    ]
      .filter((c, i, todos) => c.productoId != null && todos.findIndex((o) => o.productoId === c.productoId) === i)
      // Las variedades de un surtido van todas: son las partes posibles.
      .slice(0, surtido ? undefined : 5);

    return {
      renglon: l.orden,
      lineaId: l.id,
      descripcion: l.textoCrudo ?? null,
      producto: l.productoBaseId != null ? { productoId: l.productoBaseId, nombre: l.nombreDelProducto ?? null } : null,
      vinculadoPor: l.origen ?? null,
      // POR QUÉ quedó sin producto, si la cascada lo dice (lectura corrida, dos
      // productos para un código…). Sin esto, la #1006 de Pritty volvía con el
      // candidato por código y producto null, sin una palabra (2026-12-10).
      problema: l.problema ?? null,
      // Vinculado por el código, pero el papel no dice lo que se aprendió para
      // ese código (Arcor #1085, 2026-12-16): para revisar, sin frenar nada.
      revisar: l.difiereDeLoAprendido?.texto ?? null,
      // Lo que no es mercadería se dice: 'cargo' (se repartió en el costo),
      // 'cargoAparte' (entra por su importe, sin tocar costos), 'envase',
      // 'descuento' o 'cambio'. Null para la mercadería.
      noEsMercaderia: l.cargo ? "cargo" : l.cargoAparte ? "cargoAparte" : l.descuento ? "descuento" : l.cambio ? "cambio" : l.envase ? "envase" : null,
      factor: {
        unidadesPorBultoDeLaFicha: factorPack,
        unidadesPorCadaCosaDelPapel: unidadesPorFacturada,
        lectura: unidad?.unidad ?? null,
        dudoso: factorDudoso,
        porque: unidad?.motivo ?? unidad?.porque ?? null,
      },
      cantidadDelPapel: cantidad,
      cantidadEnUnidades: redondear(unidades, 3),
      cantidadEnBultos: unidades != null && factorPack ? redondear(unidades / factorPack, 3) : null,
      costoPorUnidad: costoPorBulto != null && factorPack ? redondear(costoPorBulto / factorPack) : null,
      costoPorBulto: redondear(costoPorBulto),
      // "5 pagas + 1 de regalo → queda …": de dónde sale ese costo.
      ...(textoDelRegalo(l.precio) ? { costoConRegalo: textoDelRegalo(l.precio) } : {}),
      subtotalDelPapel: l.subtotalImpreso != null ? Number(l.subtotalImpreso) : null,
      costoFinalDelRenglon: l.costoFinalRenglon != null ? Number(l.costoFinalRenglon) : null,
      costoDelErpPorBulto: redondear(costoErp),
      diferenciaContraElErpPct: diferenciaPct,
      // El precio del papel no pisa el costo solo: se propone y viene marcado
      // el más alto. Decide Emanuel al confirmar.
      precioPropuesto: decision.elMasAlto ? { marcado: decision.elMasAlto === "papel" ? "papel" : "erp", hayQueElegir: decision.exigeElegir === true } : null,
      // Un surtido: hay que dividirlo con `dividir_renglon_recepcion`.
      surtido,
      // Una parte de un renglón dividido: el renglón del papel de donde salió.
      parteDe: l.divididaDeId != null ? { lineaId: l.divididaDeId, ...(l.renglonOriginal ?? {}) } : null,
      pendiente,
      candidatos,
    };
  });
}
