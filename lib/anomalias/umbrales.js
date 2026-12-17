// lib/anomalias/umbrales.js
//
// LOS UMBRALES DE LOS DETECTORES DE ANOMALÍAS, TODOS ACÁ (2026-12-17).
//
// Ningún detector escribe un número suelto: lee el umbral por su nombre de
// `umbralesDeLaLlamada(...)`. Los valores por defecto son éstos; quien llama
// puede pasar otros (la herramienta del MCP los acepta en `umbrales`), y la
// respuesta dice con cuáles se corrió.
//
// Los importes son PESOS y los "veces" son cocientes (5 = cinco veces más o
// cinco veces menos). Un umbral que no existe se rechaza diciendo cuáles sí:
// un nombre mal escrito no puede correr en silencio con el valor por defecto.

export const UMBRALES = Object.freeze({
  // El período que miran las anomalías de EVENTO si no se pide otro.
  diasPorDefecto: 7,

  // La gravedad sale del impacto en pesos (valor absoluto).
  impactoCritico: 10_000_000,
  impactoAlto: 1_000_000,
  impactoMedio: 100_000,

  // Un movimiento del libro de stock fuera de escala para ESE producto en ESA
  // ubicación: tantas veces la mediana de sus movimientos anteriores.
  movimientoVecesLaMediana: 20,
  movimientoDiasDeHistorial: 90,
  movimientoMinimoDeHistorial: 5,
  movimientoImpactoMinimo: 100_000,

  // Un movimiento que otro posterior del mismo producto devolvió en esta
  // proporción o más deja la anomalía resuelta.
  fraccionQueLoRevierte: 0.8,

  // Vender sin stock en un local está permitido: solo cuenta el negativo
  // grande en pesos o el que dura muchos días.
  negativoImpactoMinimo: 200_000,
  negativoDiasPersistente: 15,

  // Un ajuste o un conteo que movió esto o más en pesos.
  ajusteImpactoMinimo: 300_000,

  // Stock sobre el máximo configurado, con este margen (0,1 = 10 % arriba).
  sobreMaximoMargen: 0.1,

  // Un costo por unidad que se multiplicó o se dividió por esto de un día al
  // siguiente. Lo usa también consultar_auditoria_stock entre las dos puntas.
  saltoDeCostoVeces: 5,
  // Un salto igual al factor del pack, con esta tolerancia, es costo de bulto
  // aplicado a la unidad (o al revés).
  costoPorPackTolerancia: 0.05,

  // Vender, o tener el precio, por debajo del costo: es error comprobado
  // cuando el costo es tantas veces el precio o más.
  bajoCostoComprobadoVeces: 5,

  // El costo que congeló la venta contra el costo del Libro de Costos ese día.
  costoHistoricoVeces: 2,

  // Recetas de combo.
  comboCostoSobrePrecio: 1.5,
  comboCostoSobrePrecioComprobado: 10,
  comboKilosQueParecenGramos: 20,

  // ── Compras y transferencias (tanda 2) ──
  // Dos transferencias del mismo depósito al mismo local con los MISMOS
  // renglones dentro de estas horas. Varias por día con renglones distintos
  // son lo normal.
  transferenciaDuplicadaHoras: 6,
  // Dos recepciones del mismo proveedor en la misma ubicación con el mismo
  // comprobante o los mismos renglones dentro de estas horas.
  recepcionDuplicadaHoras: 48,
  // Una transferencia enviada y sin recibir hace más de estos días (salvo en
  // los locales que no confirman la recepción, donde es lo normal).
  transferenciaPendienteDias: 3,
  // Una recepción de transferencia empezada, con diferencias, y quieta hace
  // más de estas horas.
  diferenciaSinResolverHoras: 24,
  // El mismo documento aplicado dos veces al mismo producto: dos movimientos
  // iguales escritos en transacciones distintas, entre 1 segundo y esto.
  movimientoDuplicadoSegundos: 600,

  // ── Finanzas (tanda 2) ──
  // La diferencia de caja (cierre o verificación de efectivo) desde la que
  // cuenta, en pesos.
  cajaDiferenciaMinima: 1_000,
  // Dos pagos del mismo importe a la misma compra o al mismo gasto dentro de
  // estas horas.
  pagoDuplicadoHoras: 2,
  // Dos gastos iguales (local, categoría e importe) con el MISMO COMPROBANTE
  // dentro de estos días.
  gastoDuplicadoDias: 3,
  // Dos gastos iguales por beneficiario y concepto, sin comprobante en común,
  // solo son duplicado posible si caen el mismo día o a menos de estas horas.
  // En días distintos son un pago que se repite (Emanuel, 2026-12-17).
  gastoDuplicadoHoras: 12,
  // Una SERIE RECURRENTE (sueldo diario, gasto fijo diario): el mismo gasto en
  // al menos estos días distintos, mirando estos días alrededor, con un
  // intervalo regular —el más largo entre dos días seguidos no pasa de esta
  // cantidad de veces el más corto—. Dos del mismo día dentro de una serie sí
  // son anomalía, media y a revisar.
  gastoSerieMinima: 3,
  gastoSerieDiasAlrededor: 7,
  gastoSerieIntervaloTolerancia: 2,
  // Un ingreso manual a la caja, sin venta ni pago detrás, desde este importe.
  dineroSinOrigenMinimo: 50_000,
  // Una venta cuyos cobros no suman su total por esto o más, en pesos.
  cobroDiferenciaMinima: 1,
  // Una caja abierta hace más de estas horas.
  turnoAbiertoHoras: 24,
  // Una entrega de efectivo sin verificar hace más de estos días.
  verificacionPendienteDias: 3,
});

export const NOMBRES_DE_UMBRALES = Object.freeze(Object.keys(UMBRALES));

/** Los que son una proporción y no pueden pasar de 1. */
const PROPORCIONES = new Set(["fraccionQueLoRevierte", "costoPorPackTolerancia"]);
/** Los que tienen que ser enteros. */
const ENTEROS = new Set(["diasPorDefecto", "movimientoDiasDeHistorial", "movimientoMinimoDeHistorial", "negativoDiasPersistente", "transferenciaPendienteDias", "gastoDuplicadoDias", "gastoSerieMinima", "gastoSerieDiasAlrededor", "verificacionPendienteDias"]);

/**
 * Los umbrales de una llamada: los por defecto, pisados por los pedidos.
 * Devuelve `{ umbrales }` o `{ error }`; nunca corre con un nombre desconocido.
 */
export function umbralesDeLaLlamada(pedidos = null) {
  const p = pedidos ?? {};
  const desconocidos = Object.keys(p).filter((k) => !NOMBRES_DE_UMBRALES.includes(k));
  if (desconocidos.length) return { error: `No existe el umbral ${desconocidos.join(", ")}. Los que hay: ${NOMBRES_DE_UMBRALES.join(", ")}.` };
  for (const [k, v] of Object.entries(p)) {
    if (v === undefined || v === null) continue;
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return { error: `El umbral ${k} tiene que ser un número mayor que cero.` };
    if (PROPORCIONES.has(k) && v > 1) return { error: `El umbral ${k} es una proporción: va de 0 a 1.` };
    if (ENTEROS.has(k) && !Number.isInteger(v)) return { error: `El umbral ${k} va entero.` };
  }
  const umbrales = { ...UMBRALES, ...Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined && v !== null)) };
  if (!(umbrales.impactoCritico > umbrales.impactoAlto && umbrales.impactoAlto > umbrales.impactoMedio)) {
    return { error: "Los umbrales de impacto van en orden: impactoCritico > impactoAlto > impactoMedio." };
  }
  return { umbrales: Object.freeze(umbrales) };
}

/** Los umbrales que se cambiaron respecto de los por defecto: lo que la respuesta repite. */
export const umbralesCambiados = (u) => Object.fromEntries(NOMBRES_DE_UMBRALES.filter((k) => u[k] !== UMBRALES[k]).map((k) => [k, u[k]]));
