// lib/mcp/herramientasAuditoriaStock.js
//
// LA AUDITORÍA DEL STOCK DE UNA UBICACIÓN ENTRE DOS FECHAS (2026-12-16).
//
// De solo lectura. Es la misma historia que Finanzas → Valor del Stock y que el
// Stock Diario, contada para el chat. Ningún número se calcula de nuevo:
//
//   · El permiso, la ubicación y el período los decide la ruta del Valor del
//     Stock (`/api/stock_locales/diario/resumen`), corrida como el usuario:
//     `stock.ver`, fuera del operador, y un no administrador solo su local. Sus
//     totales —inicial, final, variación y sus tres partes— son los de la
//     respuesta, tal cual.
//   · Por producto, el mismo motor (`valorDelPeriodo`) para el mismo período: la
//     cantidad y el costo por unidad física al abrir y al cerrar, y la variación
//     partida como la parte el motor: por CANTIDAD (`fisico`: lo que se movió, a
//     su costo congelado) y por COSTO (`revalorizacion`, el cambio de costo de
//     lo que había, y `reexpresion`, el cambio de la unidad en que se lee). Lo
//     que quede de la variación fuera de esas partes es "no explicado" y se
//     informa: no se reparte.
//   · Las causas son las categorías de "¿Por qué cambió?" (`explicacionApi`), y
//     el detalle de cada una —movimiento por movimiento, con su origen, su día y
//     su comprobante— sale de la ruta de esa pantalla
//     (`/api/stock_locales/diario/movimientos?categoria=`), como la de un
//     producto (`?productoLocalId=`).
//   · Antes del primer día valorizable no hay historia en pesos: lo dice el
//     motor (`alcance`) y se repite, no se adivina un valor inicial.
//
// El libro de stock no guarda quién hizo cada movimiento: el usuario va como
// "sin dato", nunca inventado desde la operación.
//
// Nunca se suman cantidades de productos distintos: los totales son en pesos.

import { z } from "zod";

import { GET as rutaValorDelStock } from "@/app/api/stock_locales/diario/resumen/route";
import { GET as rutaMovimientos } from "@/app/api/stock_locales/diario/movimientos/route";
import { GET as rutaTransferencias } from "@/app/api/stock_locales/diario/transferencias/route";
import { valorDelPeriodo } from "@/lib/stock/libro/valorDelStockServer";
import { deMilesimas, PAGINA } from "@/lib/stock/libro/stockDiario";
import { aPesos } from "@/lib/stock/libro/valorDelStock";
import { CATEGORIA, TEXTOS_DE_CATEGORIA } from "@/lib/stock/libro/explicacionDelValor";
import { TEXTO_SIN_COSTO } from "@/lib/mcp/herramientasStockValorizado";
import { paginaDeLista } from "@/lib/mcp/herramientasStock";
import { localIdOpcional } from "@/lib/mcp/herramientasDeshacer";
import { fecha } from "@/lib/mcp/herramientasMedioPago";
import { UMBRALES } from "@/lib/anomalias/umbrales";

export const PRODUCTOS_POR_PAGINA = 50;
export const CUANTOS_EN_EL_TOP = 10;

/**
 * Un costo que se multiplicó o se dividió por esto entre las dos puntas, se
 * señala. Es el mismo umbral del detector de saltos de costo: vive en
 * `lib/anomalias/umbrales.js`, con los demás.
 */
export const SALTO_DE_COSTO = UMBRALES.saltoDeCostoVeces;

export const TEXTO_USUARIO_SIN_DATO = "El libro de stock no guarda quién hizo cada movimiento: el usuario se ve en la operación de origen (la venta, la recepción, la transferencia, el conteo).";

/** Qué dice cada anomalía de conversión del motor, para el chat. */
export const TEXTO_ANOMALIA = Object.freeze({
  KG_CON_FACTOR: "Producto por kilo con factor de pack cargado: el factor se ignora.",
  UNIDAD_CON_FACTOR: "Producto por unidad con factor mayor a 1: el costo puede estar cargado por bulto y aplicado a la unidad.",
  BULTO_SIN_FACTOR: "Pack o cajón sin factor: el bulto se toma como una unidad.",
  PIEZA_EN_PRODUCTO_NO_KG: "Marcado por pieza sin ser por kilo.",
  PIEZA_COMPRADA_POR_BULTO: "Pieza comprada por bulto: revisar la conversión del costo.",
  PIEZA_NO_RECONOCIDA_POR_ESCRITORES: "Pieza que la carga de costos no reconoce: revisar la conversión.",
});

const sinDato = (motivo) => ({ sinDato: true, motivo });
const UNIDAD_FISICA = Object.freeze({ UNIDAD: "unidades", KG: "kg", PIEZA: "piezas" });

/** Lo que la variación de un producto (o del total) no explica por cantidad ni por costo. En centavos. */
export const noExplicado = (v) => v.variacion - v.fisico - v.revalorizacion - v.reexpresion;

/** ¿El costo por unidad física se multiplicó o se dividió por SALTO_DE_COSTO o más? */
export function saltoDeCosto(costoInicial, costoFinal) {
  if (!(costoInicial > 0) || !(costoFinal > 0)) return null;
  const r = costoFinal / costoInicial;
  if (r >= SALTO_DE_COSTO || r <= 1 / SALTO_DE_COSTO) return Math.round(r * 100) / 100;
  return null;
}

/**
 * UNA FILA POR PRODUCTO, desde `valorDelPeriodo`. Los importes en CENTAVOS en
 * `_variacion` para ordenar; lo demás ya en pesos.
 */
export function filasDeAuditoria(v) {
  return v.cadenas.map((c) => {
    const val = c.valor;
    const unidad = UNIDAD_FISICA[val.unidadFisica] ?? null;
    const base = {
      productoLocalId: c.productoLocalId,
      productoBaseId: c.productoBaseId,
      nombre: c.identidad?.nombre ?? null,
      unidad,
      cantidadInicial: deMilesimas(val.cantidadInicial),
      cantidadFinal: deMilesimas(val.cantidadFinal),
      ...(val.stockNegativo ? { stockNegativo: true } : {}),
    };
    const anomalias = (val.anomaliasDeCosto ?? []).map((a) => ({ anomalia: a, texto: TEXTO_ANOMALIA[a] ?? a }));
    if (!val.completa) {
      return {
        ...base,
        sinCosto: true,
        valor: sinDato(`${TEXTO_SIN_COSTO[val.faltante?.motivo] ?? `No se pudo valorizar (${val.faltante?.motivo ?? "sin motivo"}).`} Falta desde el ${val.faltante?.dia ?? "?"}.`),
        ...(anomalias.length ? { posibleErrorDeConversion: anomalias } : {}),
        _variacion: null,
      };
    }
    const salto = saltoDeCosto(val.costoInicial, val.costoFinal);
    const conversion = [...anomalias, ...(salto ? [{ anomalia: "SALTO_DE_COSTO", texto: `El costo por ${unidad ?? "unidad"} se multiplicó por ${salto} en el período.` }] : [])];
    const resto = noExplicado(val);
    return {
      ...base,
      costoInicial: val.costoInicial,
      costoFinal: val.costoFinal,
      inicial: aPesos(val.inicial),
      final: aPesos(val.final),
      variacion: aPesos(val.variacion),
      porCantidad: aPesos(val.fisico),
      porCosto: aPesos(val.revalorizacion + val.reexpresion),
      ...(val.reexpresion ? { deEsoPorCambioDeUnidad: aPesos(val.reexpresion) } : {}),
      ...(resto ? { noExplicado: aPesos(resto) } : {}),
      ...(conversion.length ? { posibleErrorDeConversion: conversion } : {}),
      _variacion: val.variacion,
    };
  });
}

const sinInternos = ({ _variacion, ...f }) => f;

/** Los que más subieron y más bajaron, por variación en pesos. Sin los sin costo. */
export function topes(filas, cuantos = CUANTOS_EN_EL_TOP) {
  const con = filas.filter((f) => f._variacion !== null && f._variacion !== 0);
  return {
    masSubieron: con.filter((f) => f._variacion > 0).sort((a, b) => b._variacion - a._variacion).slice(0, cuantos).map(sinInternos),
    masBajaron: con.filter((f) => f._variacion < 0).sort((a, b) => a._variacion - b._variacion).slice(0, cuantos).map(sinInternos),
  };
}

/** El alcance de la historia, dicho para el chat. */
function historia(valor, puntoCero) {
  const desde = valor.primerDiaValorizable;
  const base = { primerDiaValorizable: desde, inicioDelLibro: puntoCero ?? null };
  const motivo = desde
    ? `El valor en pesos se puede reconstruir desde el ${desde}: el libro de stock arrancó el ${puntoCero?.dia ?? "?"} y su primer día, a medias, no cuenta.`
    : "El libro de stock o el de costos no están activos en esta ubicación.";
  if (valor.estado === "NO_DISPONIBLE") return { ...base, sinHistorialSuficiente: true, motivo };
  if (valor.recortado) return { ...base, parcial: true, motivo: `Sin historial suficiente antes del ${desde}: ${motivo} Lo que sigue va del ${valor.desde} al ${valor.hasta}.` };
  return { ...base, completo: true };
}

export const HERRAMIENTAS_AUDITORIA_STOCK = [
  {
    nombre: "consultar_auditoria_stock",
    titulo: "Auditoría del stock entre dos fechas",
    descripcion:
      "Por qué cambió el stock valorizado de una ubicación entre dos fechas: el valor inicial y final, la diferencia partida en variación por cantidad (lo que entró y salió, a su costo) y por costo (cambios de costo de lo que había), " +
      "y lo que quede sin explicar, aparte. Por causa: compras y recepciones, ventas y anulaciones, transferencias enviadas y recibidas, ajustes y conteos del Control de stock, altas y bajas. " +
      "Por producto, con su unidad: cantidad y costo al abrir y al cerrar; los que más subieron y bajaron; los posibles errores de conversión (costo de bulto aplicado a la unidad, saltos de costo de 5 veces o más). " +
      "Con causa o productoLocalId, el detalle movimiento por movimiento (origen, fecha, comprobante), paginado. La misma historia que Finanzas → Valor del Stock y que el Stock Diario. " +
      "Antes del primer día con historia dice 'sin historial suficiente', no inventa un inicio. Solo lectura.",
    argumentos: {
      fechaDesde: fecha("Primer día del período"),
      fechaHasta: fecha("Último día del período, incluido"),
      causa: z.enum(Object.values(CATEGORIA)).optional().describe("Listar los movimientos de una causa: COMPRAS, VENTAS, TRANSFERENCIAS, AJUSTES, ALTAS_Y_BAJAS, OTROS o SIN_CLASIFICAR."),
      productoLocalId: z.number().int().positive().optional().describe("Listar los movimientos de un producto de esta ubicación."),
      pagina: z.number().int().min(1).optional().describe("Número de página (productos, o los movimientos pedidos), desde 1."),
      tamanioPagina: z.number().int().min(1).max(PAGINA.MAXIMO).optional().describe(`Elementos por página (por defecto ${PRODUCTOS_POR_PAGINA}, máximo ${PAGINA.MAXIMO}).`),
      localId: localIdOpcional,
    },
    usaLocal: true,
    maxElementos: PAGINA.MAXIMO,
    ejecutar: async (a, consultar, ctx) => {
      if (a.fechaHasta < a.fechaDesde) {
        return { status: 400, datos: { ok: false, error: `fechaHasta (${a.fechaHasta}) es anterior a fechaDesde (${a.fechaDesde}).` } };
      }
      const periodo = { desde: a.fechaDesde, hasta: a.fechaHasta };
      const r = await consultar(rutaValorDelStock, "/api/stock_locales/diario/resumen", periodo);
      if (r.status !== 200 || !r.datos?.ok) return r;
      const d = r.datos;
      const local = { id: d.local.id, nombre: d.local.nombre, esDeposito: d.local.esDeposito === true };
      const valor = d.valor;
      const hist = historia(valor, d.puntoCero);
      const encabezado = { ok: true, ubicacion: local, periodoPedido: periodo, historia: hist };
      if (valor.inicial === null || valor.inicial === undefined) {
        return { status: 200, datos: { ...encabezado, valor: sinDato(`Sin historial suficiente: ${hist.motivo}`) } };
      }

      const v = await valorDelPeriodo(ctx.db, { localId: local.id, desde: d.periodo.desde, hasta: d.periodo.hasta, esDeposito: local.esDeposito });
      const filas = filasDeAuditoria(v);
      const centavos = (p) => Math.round(p * 100);
      const resto = centavos(valor.variacion) - centavos(valor.fisico) - centavos(valor.revalorizacion) - centavos(valor.reexpresion);
      const sinCosto = filas.filter((f) => f.sinCosto);
      const conversion = filas.filter((f) => f.posibleErrorDeConversion);
      const ex = valor.explicacion;

      const datos = {
        ...encabezado,
        valorizado: { desde: valor.desde, hasta: valor.hasta, estado: valor.estado },
        totales: {
          inicial: valor.inicial,
          final: valor.final,
          diferencia: valor.variacion,
          porCantidad: valor.fisico,
          porCosto: Math.round((valor.revalorizacion + valor.reexpresion) * 100) / 100,
          deEsoPorCambioDeCosto: valor.revalorizacion,
          deEsoPorCambioDeUnidad: valor.reexpresion,
          noExplicado: aPesos(resto),
          cuadra: valor.cuadra,
          nota: "porCantidad + porCosto + noExplicado = diferencia. Son los números de Finanzas → Valor del Stock para estas fechas.",
          productosValorizados: valor.productosValorizados,
          productosConStockNegativo: valor.productosConStockNegativo,
          sinCosto: { productos: sinCosto.length, nota: "No están en ningún total: su variación no se sabe, no es cero." },
          posiblesErroresDeConversion: conversion.length,
        },
        porCausa: ex
          ? {
              cuadra: ex.cuadra,
              total: ex.total,
              nota: "Explica la variación por cantidad. Es capital en mercadería, no plata que entró o salió.",
              causas: ex.categorias
                .filter((c) => c.movimientos > 0)
                .map((c) => ({ causa: c.categoria, rotulo: TEXTOS_DE_CATEGORIA[c.categoria]?.rotulo ?? c.categoria, neto: c.neto, entradas: c.entradas, salidas: c.salidas, movimientos: c.movimientos })),
              sinClasificar: ex.sinClasificar,
            }
          : sinDato("El motor no armó la explicación por causa para este período."),
        transito: valor.transito,
        ...topes(filas),
        posiblesErroresDeConversion: conversion.map(sinInternos),
      };

      if (a.causa || a.productoLocalId) {
        const pag = { page: a.pagina ?? 1, pageSize: a.tamanioPagina ?? PRODUCTOS_POR_PAGINA };
        const params = { desde: d.periodo.desde, hasta: d.periodo.hasta, ...pag, ...(a.causa ? { categoria: a.causa } : { productoLocalId: a.productoLocalId }) };
        const m = await consultar(rutaMovimientos, "/api/stock_locales/diario/movimientos", params);
        if (m.status !== 200 || !m.datos?.ok) return m;
        const movs = m.datos.movimientos;
        datos.movimientos = {
          de: a.causa ? { causa: a.causa } : { productoLocalId: a.productoLocalId },
          ...(a.causa ? { totalDeLaCausa: m.datos.totalDeLaCategoria } : {}),
          usuario: sinDato(TEXTO_USUARIO_SIN_DATO),
          items: movs.items.map((x) => ({
            instante: x.instante,
            dia: x.dia,
            origen: x.origen,
            comprobante: x.origenRef ?? null,
            ...(a.causa
              ? { productoLocalId: x.productoLocalId, nombre: x.nombre, unidad: x.unidad ?? null, cantidad: x.delta, costo: x.costo, efecto: x.efecto }
              : { tipo: x.tipo, cantidad: x.cantidad, clasificacion: x.clasificacion }),
          })),
          pagina: movs.page,
          tamanioPagina: movs.pageSize,
          total: movs.total,
          paginas: movs.totalPages,
        };
        if (a.causa === CATEGORIA.TRANSFERENCIAS) {
          const t = await consultar(rutaTransferencias, "/api/stock_locales/diario/transferencias", { desde: d.periodo.desde, hasta: d.periodo.hasta });
          if (t.status === 200 && t.datos?.ok) datos.movimientos.transferencias = t.datos.transferencias;
        }
      } else {
        const orden = [...filas].sort((x, y) => Math.abs(y._variacion ?? 0) - Math.abs(x._variacion ?? 0));
        const pag = paginaDeLista(orden.map(sinInternos), { pagina: a.pagina, tamanioPagina: a.tamanioPagina ?? PRODUCTOS_POR_PAGINA });
        datos.productos = pag.items;
        datos.pagina = pag.pagina;
        datos.tamanioPagina = pag.tamanioPagina;
        datos.total = pag.total;
        datos.paginas = pag.paginas;
      }
      return { status: 200, datos };
    },
  },
];
