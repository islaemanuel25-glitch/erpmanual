// lib/anomalias/detectoresStock.js
//
// LOS DETECTORES DE ANOMALÍAS DE STOCK (2026-12-17). Solo lectura.
//
// Cada uno es una función del contexto (`contexto.js`) que devuelve anomalías
// armadas con `anomalia(...)`. Ninguno calcula stock, costo ni conversión por
// su cuenta: las cantidades son las del libro de stock, los pesos los del motor
// del Valor del Stock (`valorDelPeriodo` y `efectosDeLasPartes`), las
// anomalías de conversión las que ya marca ese motor (las mismas de
// consultar_auditoria_stock), y la diferencia contra el libro la del chequeo
// `stock_vs_libro`, que se reusa tal cual.
//
// Reglas del negocio que deciden qué NO es anomalía:
//   · Vender sin stock en un local está permitido: un negativo chico no es
//     anomalía; solo el grande en pesos o el que dura muchos días.
//   · Un ajuste que entra en la escala de siempre no es anomalía, aunque haya.

import { anomalia, CLASE, ESTADO_ANOMALIA, FAMILIA, GRAVEDAD, USUARIO_SIN_DATO_LIBRO } from "./anomalia.js";
import { cantidad, correccionDelMovimiento, pesos, unidadDe, veces } from "./formato.js";
import { deMilesimas } from "@/lib/stock/libro/stockDiario";
import { aPesos, valorEnCentavos } from "@/lib/stock/libro/valorDelStock";
import { movimientosConOrigenResuelto } from "@/lib/stock/libro/origenResuelto";
import { CATEGORIA, categoriaDelOrigen } from "@/lib/stock/libro/explicacionDelValor";
import { TEXTO_ANOMALIA } from "@/lib/mcp/herramientasAuditoriaStock";
import { ORIGEN_STOCK } from "@/lib/stock/libro/origenesDeStock";
import { limiteEnLaEscalaDeCarga } from "@/lib/stock/limites";
import { esPackDeposito } from "@/lib/stock/presentacion";
import { sueltosParaCongelar } from "@/lib/conversiones/stock";
import { ventasDeCombosConError, ventasDeCombosEntre } from "./combosVendidos.js";
import { movimientoDeLaFila, SIN_VALOR } from "./contexto.js";

export const TIPO_STOCK = Object.freeze({
  MOVIMIENTO_DESPROPORCIONADO: "stock_movimiento_desproporcionado",
  SOBRE_MAXIMO: "stock_sobre_maximo",
  NEGATIVO: "stock_negativo_significativo",
  CONVERSION: "stock_error_de_conversion",
  AJUSTE_EXCESIVO: "stock_ajuste_excesivo",
  DIFERENCIA_INVENTARIO: "stock_diferencia_de_inventario",
  CONTRA_EL_LIBRO: "stock_distinto_del_libro",
});

/** Las anomalías de conversión que son una contradicción de la ficha, no una sospecha. */
const CONVERSION_COMPROBADA = new Set(["KG_CON_FACTOR", "BULTO_SIN_FACTOR"]);

const ubicacionDe = (u) => ({ id: u.id, nombre: u.nombre, esDeposito: u.esDeposito === true });
const productoDeCadena = (c, nombre = null) => ({ id: c?.productoBaseId ?? null, productoLocalId: c?.productoLocalId ?? null, nombre: c?.identidad?.nombre ?? nombre });

/** Un movimiento del libro, como origen de una anomalía. */
function origenDelMovimiento(m) {
  return {
    clave: `mov:${m.id}`,
    tipo: "movimiento del libro de stock",
    movimientoId: m.id,
    origen: m.origen,
    causa: categoriaDelOrigen(m.origen),
    comprobante: m.origenRef ?? null,
    instante: m.instante,
    dia: m.dia,
  };
}

/**
 * LOS ORÍGENES QUE CORRIGEN: un ajuste, un conteo o una anulación. Una venta o
 * una compra posterior no "corrige" nada aunque mueva lo mismo al revés: es
 * otra operación, y si es anómala tiene su propia anomalía.
 */
export const ORIGENES_QUE_CORRIGEN = Object.freeze([
  ORIGEN_STOCK.AJUSTE_MANUAL,
  ORIGEN_STOCK.AJUSTE_POR_CONTROL,
  ORIGEN_STOCK.ANULACION_VENTA,
  ORIGEN_STOCK.CORRECCION_VENTA,
  ORIGEN_STOCK.ANULACION_RECEPCION,
  ORIGEN_STOCK.TRANSFERENCIA_CANCELACION,
]);

/**
 * El primer movimiento POSTERIOR de cada uno que lo corrige: del mismo
 * producto, de un origen que corrige, en sentido contrario y por
 * `fraccionQueLoRevierte` o más de su cantidad. Puede caer después del
 * período: se busca en el libro entero. Devuelve id → el que lo corrige.
 */
async function correctores(ctx, u, movs) {
  if (!movs.length) return new Map();
  const ids = movs.map((m) => m.id);
  const pls = movs.map((m) => m.productoLocalId);
  const instantes = movs.map((m) => m.instante);
  const deltas = movs.map((m) => String(deMilesimas(m.delta)));
  const origenes = [...ORIGENES_QUE_CORRIGEN];
  const filas = await ctx.db.$queryRaw`
    SELECT p."id" AS "movId", r."id", r."origen", r."origenRef", to_char(r."instante", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "instante",
           to_char(r."dia", 'YYYY-MM-DD') AS "dia", r."anterior"::text AS "anterior", r."posterior"::text AS "posterior"
    FROM unnest(${ids}::int[], ${pls}::int[], ${instantes}::timestamp[], ${deltas}::numeric[]) AS p("id", "productoLocalId", "instante", "delta")
    JOIN LATERAL (
      SELECT r."id", r."origen", r."origenRef", r."instante", r."dia",
             coalesce(r."cantidadAnterior", 0) AS "anterior", coalesce(r."cantidadPosterior", 0) AS "posterior"
      FROM "MovimientoStock" r
      WHERE r."localId" = ${u.id} AND r."productoLocalId" = p."productoLocalId" AND r."instante" > p."instante"
        AND r."tipo"::text <> 'ESTADO_INICIAL' AND r."origen"::text = ANY(${origenes}::text[])
        AND sign(coalesce(r."cantidadPosterior", 0) - coalesce(r."cantidadAnterior", 0)) = -sign(p."delta")
        AND abs(coalesce(r."cantidadPosterior", 0) - coalesce(r."cantidadAnterior", 0)) >= ${ctx.umbrales.fraccionQueLoRevierte} * abs(p."delta")
      ORDER BY r."instante", r."id" LIMIT 1
    ) r ON true`;
  return new Map(
    filas.map((f) => [
      Number(f.movId),
      { id: Number(f.id), origen: f.origen, origenRef: f.origenRef ?? null, instante: f.instante, dia: f.dia, anterior: Number(f.anterior), posterior: Number(f.posterior) },
    ])
  );
}

/** Un corrector, como evidencia: el movimiento y de dónde a dónde llevó el stock. */
const evidenciaDelCorrector = (k) => ({
  movimientoId: k.id,
  origen: k.origen,
  comprobante: k.origenRef,
  instante: k.instante,
  dia: k.dia,
  antes: k.anterior,
  despues: k.posterior,
});

/** Cuántas veces la mediana de su producto movió. Null si el historial no alcanza para decirlo. */
const vecesSuEscala = (U, m, h) => (h && h.n >= U.movimientoMinimoDeHistorial && h.mediana > 0 ? Math.abs(deMilesimas(m.delta)) / h.mediana : null);

/**
 * De unos movimientos, los que son anómalos por sí mismos: los
 * desproporcionados (fuera de los ajustes, que tienen su detector) y los
 * ajustes grandes.
 */
async function anomalosEntre(ctx, u, movs) {
  const U = ctx.umbrales;
  const candidatos = movs.filter(
    (m) => categoriaDelOrigen(m.origen) !== CATEGORIA.AJUSTES && (m.efecto === null || Math.abs(aPesos(m.efecto)) >= U.movimientoImpactoMinimo)
  );
  const hist = await historialDeMovimientos(ctx, u, candidatos);
  const desproporcionados = [];
  for (const m of candidatos) {
    const h = hist.get(m.id) ?? { n: 0, mediana: null, mayor: null };
    const razon = vecesSuEscala(U, m, h);
    const conHistorial = razon !== null;
    // Sin historial solo queda el impacto, y un costo prestado del día de la
    // corrección no alcanza para decirlo: el alta de un stock grande antes de
    // la historia valorizable no es un error.
    const fuera = conHistorial ? razon >= U.movimientoVecesLaMediana : m.efecto !== null && !m.costoDeLaCorreccion && Math.abs(aPesos(m.efecto)) >= U.impactoCritico;
    if (fuera) desproporcionados.push({ m, h, razon, conHistorial });
  }
  const ajustes = movs.filter((m) => categoriaDelOrigen(m.origen) === CATEGORIA.AJUSTES && m.efecto !== null && Math.abs(aPesos(m.efecto)) >= U.ajusteImpactoMinimo);
  return { desproporcionados, ajustes };
}

/** Los anómalos del período. Una vez por ubicación. */
export function movimientosAnomalos(ctx, u) {
  return ctx.una(`anomalos|${u.id}`, async () => anomalosEntre(ctx, u, await ctx.movimientos(u)));
}

/** Los movimientos de unos productos anteriores al período, tal cual están en el libro: sin costo ni efecto. */
async function anterioresSinValor(ctx, u, productos) {
  const { desdeValorizado } = (await ctx.motor(u)).alcance ?? {};
  if (!desdeValorizado || !productos.size) return [];
  const filas = await ctx.db.$queryRaw`
    SELECT m."id", m."productoLocalId", m."productoBaseId", m."tipo"::text AS "tipo", m."origen", m."origenRef",
           m."cantidadAnterior"::text AS "cantidadAnterior", m."cantidadPosterior"::text AS "cantidadPosterior",
           to_char(m."instante", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "instante", to_char(m."dia", 'YYYY-MM-DD') AS "dia"
    FROM ${movimientosConOrigenResuelto()} m
    WHERE m."localId" = ${u.id} AND m."productoLocalId" = ANY(${[...productos]}::int[]) AND m."dia" < ${desdeValorizado}::date
      AND m."tipo"::text <> 'ESTADO_INICIAL' AND coalesce(m."cantidadPosterior", 0) <> coalesce(m."cantidadAnterior", 0)`;
  return filas.map((f) => movimientoDeLaFila(f, SIN_VALOR));
}

const enOrden = (a, b) => new Date(a.instante) - new Date(b.instante) || a.id - b.id;

/** Lo que movió un corrector, en milésimas como los movimientos del libro. */
const deltaDelCorrector = (k) => Math.round((k.posterior - k.anterior) * 1000);

/** El costo y el efecto de un corrector, al costo de SU día, caiga donde caiga. */
const valorDelCorrector = (ctx, u, m, k) =>
  ctx.valorDelMovimiento(u, { id: k.id, productoLocalId: m.productoLocalId, dia: k.dia, delta: deltaDelCorrector(k) });

/** ¿Un ajuste que baja un stock de más de cero a cero o apenas más? */
const bajaACasiNada = (U, m) => m.delta < 0 && m.anterior > 0 && m.posterior >= 0 && m.posterior <= (1 - U.fraccionQueLoRevierte) * Math.abs(m.delta);

/**
 * De unos productos, los que tienen algo ANTES del período que puede cambiar lo
 * que se informa: un movimiento que corrige alguno del período o de después
 * —salvo que con el historial ya se sepa que no es anómalo—, o un ajuste del
 * período que puede ser la corrección de un inflado, y hay que saber si la
 * entrada ya tenía la suya. Se decide sin costos: valorizar los días de antes es
 * otra corrida del motor, y casi siempre no hace falta.
 */
async function productosConPasado(ctx, u, previos, ajustesDelPeriodo) {
  const U = ctx.umbrales;
  const { desdeValorizado } = (await ctx.motor(u)).alcance;
  const halla = await correctores(ctx, u, previos);
  const corregidosDespues = previos.filter((m) => halla.has(m.id) && halla.get(m.id).dia >= desdeValorizado);
  const esAjuste = (m) => categoriaDelOrigen(m.origen) === CATEGORIA.AJUSTES;
  const hist = await historialDeMovimientos(ctx, u, corregidosDespues.filter((m) => !esAjuste(m)));
  return new Set(
    [...corregidosDespues.filter((m) => esAjuste(m) || (vecesSuEscala(U, m, hist.get(m.id)) ?? Infinity) >= U.movimientoVecesLaMediana), ...ajustesDelPeriodo.filter((m) => bajaACasiNada(U, m))].map((m) => m.productoLocalId)
  );
}

/**
 * Los movimientos de los productos con algún anómalo en el período, desde el
 * principio del libro hasta el fin del período, valorizados cada uno al costo
 * de su día. De los que no tienen nada antes que importe
 * (`productosConPasado`) van solo los del período. El que no tiene costo ese
 * día (es anterior a la historia valorizable, por ejemplo) y tiene quién lo
 * corrija va al costo del día de la corrección, marcado `costoDeLaCorreccion`.
 */
async function movimientosDelLibro(ctx, u, delPeriodo) {
  const productos = new Set([...delPeriodo.desproporcionados.map((d) => d.m), ...delPeriodo.ajustes].map((m) => m.productoLocalId));
  if (!productos.size) return [];
  const { primerDia } = (await ctx.motor(u)).alcance;
  const previos = await anterioresSinValor(ctx, u, productos);
  const conPasado = await productosConPasado(ctx, u, previos, delPeriodo.ajustes);
  const movs = [
    ...previos.filter((m) => m.dia < primerDia && conPasado.has(m.productoLocalId)),
    ...(await ctx.movimientosAnteriores(u, conPasado)),
    ...(await ctx.movimientos(u)).filter((m) => productos.has(m.productoLocalId)),
  ].sort(enOrden);
  const valores = new Map();
  for (const m of movs) if (m.efecto === null) valores.set(m.id, await ctx.valorDelMovimiento(u, m));
  const sinCosto = movs.filter((m) => valores.get(m.id)?.efecto === null);
  const halla = await correctores(ctx, u, sinCosto);
  for (const m of sinCosto) {
    const k = halla.get(m.id);
    const { costo } = k ? await valorDelCorrector(ctx, u, m, k) : SIN_VALOR;
    if (costo !== null) valores.set(m.id, { costo, efecto: valorEnCentavos(m.delta, costo), costoDeLaCorreccion: true });
  }
  return movs.map((m) => (valores.has(m.id) ? { ...m, ...valores.get(m.id) } : m));
}

/**
 * LOS INCIDENTES: un movimiento anómalo y el que lo corrigió son UNA anomalía,
 * no dos. El corrector (un ajuste, un conteo o una anulación que devuelve el
 * stock a su escala) deja de ser anomalía propia; el original lleva el
 * corrector en la evidencia y el impacto NETO: lo que quedó sin compensar
 * entre los dos. Queda resuelto, salvo que un ajuste manual se haya pasado o
 * se haya quedado corto (`quedaSinCompensar`).
 *
 * LOS PARES NO DEPENDEN DEL RANGO (2026-12-22). Se arman sobre los movimientos
 * anómalos del libro desde el principio y hasta el fin del período, de los
 * productos con algún anómalo en el período. Con los del período solo, una
 * corrección cuyo error quedaba antes salía como un ajuste excesivo pendiente
 * (Bahía lomito de atún: el conteo 6 del 15/12 y el ajuste 17965 del 16/12), y
 * en una cadena error → corrección → nuevo error, el nuevo pasaba por
 * corrector de la corrección. Los pares se arman del más viejo al más nuevo:
 * quien ya corrigió a uno no es además el error que corrige el siguiente.
 *
 * También cuenta como corrección el ajuste o conteo que CIERRA un negativo
 * —lo lleva de menos de cero a cero o apenas más—: es el final del episodio de
 * negativo, no otro exceso.
 *
 * Devuelve `corregido` (id del anómalo → su corrector), `esCorreccion` (id de
 * los correctores), `cierraNegativo` (id de los cierres), `ajustesDelLibro`
 * (los ajustes anómalos de esos productos, de todo el libro), `abrio`
 * (producto → el movimiento que abrió el negativo con el que empezó el
 * período) y lo que se informa en el período: `desproporcionados` y `ajustes`,
 * los anómalos que cayeron adentro y los de antes cuya corrección cayó adentro.
 */
function incidentes(ctx, u) {
  return ctx.una(`incidentes|${u.id}`, async () => {
    const U = ctx.umbrales;
    const delPeriodo = await movimientosAnomalos(ctx, u);
    const libro = await movimientosDelLibro(ctx, u, delPeriodo);
    // Los del período ya están clasificados: solo se miran los de antes y los
    // que recién ahora tienen un valor (movimientosDelLibro los devuelve en otro
    // objeto).
    const sinCambios = new Set(await ctx.movimientos(u));
    const yaVistos = new Set(libro.filter((m) => sinCambios.has(m)));
    const nuevos = await anomalosEntre(ctx, u, libro.filter((m) => !yaVistos.has(m)));
    const desproporcionados = [...nuevos.desproporcionados, ...delPeriodo.desproporcionados.filter(({ m }) => yaVistos.has(m))].sort((a, b) => enOrden(a.m, b.m));
    const ajustes = [...nuevos.ajustes, ...delPeriodo.ajustes.filter((m) => yaVistos.has(m))].sort(enOrden);
    const anomalos = [...desproporcionados.map((d) => d.m), ...ajustes].sort(enOrden);
    const halla = await correctores(ctx, u, anomalos);
    const corregido = new Map();
    const esCorreccion = new Set();
    for (const m of anomalos) {
      // El que ya corrigió a uno anterior es parte de ese incidente.
      if (esCorreccion.has(m.id)) continue;
      const k = halla.get(m.id);
      if (!k || esCorreccion.has(k.id)) continue;
      corregido.set(m.id, k);
      esCorreccion.add(k.id);
    }
    const cierraNegativo = new Set();
    for (const m of [...libro, ...(await ctx.movimientos(u))]) {
      if (!ORIGENES_QUE_CORRIGEN.includes(m.origen) || !(m.anterior < 0) || m.posterior < 0) continue;
      if (m.posterior <= (1 - U.fraccionQueLoRevierte) * Math.abs(m.delta)) cierraNegativo.add(m.id);
    }
    const adentro = await enElPeriodo(ctx, u);
    const abrio = new Map();
    for (const m of libro) if (!adentro(m) && m.anterior >= 0 && m.posterior < 0) abrio.set(m.productoLocalId, m);
    const seInforma = (m) => adentro(m) || (corregido.has(m.id) && adentro(corregido.get(m.id)));
    // Lo que descontó un combo mal cargado es del incidente del combo.
    const anteriores = desproporcionados.filter(({ m }) => !adentro(m) && seInforma(m)).map(({ m }) => m);
    const delCombo = await ventasDeCombosEntre(ctx, u, anteriores);
    return {
      corregido,
      esCorreccion,
      cierraNegativo,
      ajustesDelLibro: ajustes,
      abrio,
      desproporcionados: desproporcionados.filter(({ m }) => seInforma(m) && !delCombo.has(m.id)),
      ajustes: ajustes.filter(seInforma),
    };
  });
}

/** ¿El movimiento cae en los días valorizados del período? */
async function enElPeriodo(ctx, u) {
  const { desdeValorizado, hastaValorizado } = (await ctx.motor(u)).alcance ?? {};
  return (m) => Boolean(desdeValorizado) && m.dia >= desdeValorizado && m.dia <= hastaValorizado;
}

/**
 * LA CORRECCIÓN NO ES EL PROBLEMA. Un ajuste o conteo que baja un stock
 * inflado a casi nada (de 1.650 a 90, cuando lo habitual es mover de a 10) no
 * es una anomalía crítica en sí: es el final de un error anterior. El error es
 * la ENTRADA que infló el stock. Son los que `incidentes` no empareja porque
 * entre la entrada y la corrección se movió stock y el ajuste no llega a
 * `fraccionQueLoRevierte` de lo que entró.
 *
 * Es corrección de un inflado si: baja (de más de cero a cero o apenas más,
 * con la misma proporción que un cierre de negativo), no corrige a otro ya
 * hallado, y el stock que tenía estaba fuera de la escala del
 * producto (`movimientoVecesLaMediana` veces la mediana de sus movimientos, con
 * historial suficiente). Sin historial no se puede decir que estuviera inflado:
 * sigue siendo un ajuste, como antes.
 *
 * La entrada es la más grande de las positivas ANTERIORES de ese producto en el
 * libro entero, si es desproporcionada con la misma regla. Si cae en la historia
 * valorizable, el incidente es ella; si es anterior, o no hay ninguna (el stock
 * vino así del estado inicial), es una corrección de origen desconocido.
 *
 * Una entrada tiene UNA corrección: si ya la corrigió otro ajuste, o ella misma
 * corrigió a otro, el de ahora es un ajuste como cualquiera. Por eso se miran
 * los ajustes de todo el libro y no solo los del período, igual que los pares.
 *
 * Devuelve id del ajuste → { m, entrada | null, h }.
 */
function correccionesDeInflado(ctx, u) {
  return ctx.una(`inflados|${u.id}`, async () => {
    const U = ctx.umbrales;
    const inc = await incidentes(ctx, u);
    const bajan = inc.ajustesDelLibro.filter(
      (m) => !inc.esCorreccion.has(m.id) && !inc.cierraNegativo.has(m.id) && !inc.corregido.has(m.id) && bajaACasiNada(U, m)
    );
    const hist = await historialDeMovimientos(ctx, u, bajan);
    const inflados = bajan.filter((m) => {
      const h = hist.get(m.id);
      return h && h.n >= U.movimientoMinimoDeHistorial && h.mediana > 0 && deMilesimas(m.anterior) >= U.movimientoVecesLaMediana * h.mediana;
    });
    if (!inflados.length) return new Map();
    const filas = await ctx.db.$queryRaw`
      SELECT p."id" AS "ajusteId", e."id", e."origen", e."origenRef", to_char(e."instante", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "instante",
             to_char(e."dia", 'YYYY-MM-DD') AS "dia", e."anterior"::text AS "anterior", e."posterior"::text AS "posterior"
      FROM unnest(${inflados.map((m) => m.id)}::int[], ${inflados.map((m) => m.productoLocalId)}::int[], ${inflados.map((m) => m.instante)}::timestamp[]) AS p("id", "productoLocalId", "instante")
      JOIN LATERAL (
        SELECT e."id", e."origen", e."origenRef", e."instante", e."dia",
               coalesce(e."cantidadAnterior", 0) AS "anterior", coalesce(e."cantidadPosterior", 0) AS "posterior"
        FROM "MovimientoStock" e
        WHERE e."localId" = ${u.id} AND e."productoLocalId" = p."productoLocalId" AND e."instante" < p."instante"
          AND e."tipo"::text <> 'ESTADO_INICIAL' AND coalesce(e."cantidadPosterior", 0) > coalesce(e."cantidadAnterior", 0)
        ORDER BY coalesce(e."cantidadPosterior", 0) - coalesce(e."cantidadAnterior", 0) DESC, e."instante" DESC, e."id" DESC LIMIT 1
      ) e ON true`;
    const entradas = new Map(filas.map((f) => [Number(f.ajusteId), { id: Number(f.id), origen: f.origen, origenRef: f.origenRef ?? null, instante: f.instante, dia: f.dia, anterior: Number(f.anterior), posterior: Number(f.posterior) }]));
    // El primer día valorizable de la ubicación, no el del período pedido.
    const desde = (await ctx.motor(u)).alcance?.primerDia ?? null;
    const out = new Map();
    const yaCorregidas = new Set();
    for (const m of inflados.sort(enOrden)) {
      const h = hist.get(m.id);
      const e = entradas.get(m.id) ?? null;
      const desproporcionada = e && e.posterior - e.anterior >= U.movimientoVecesLaMediana * h.mediana;
      const valorizable = e && desde !== null && e.dia >= desde;
      if (desproporcionada && (yaCorregidas.has(e.id) || inc.corregido.has(e.id) || inc.esCorreccion.has(e.id))) continue;
      if (desproporcionada) yaCorregidas.add(e.id);
      out.set(m.id, { m, entrada: desproporcionada && valorizable ? e : null, entradaAnterior: desproporcionada && !valorizable ? e : null, h, desde });
    }
    return out;
  });
}

/** Las entradas que infló un stock y ya tienen su corrección: salen por ahí, no por sí mismas. */
const entradasDeInflado = async (ctx, u) => new Set([...(await correccionesDeInflado(ctx, u)).values()].map((x) => x.entrada?.id).filter(Boolean));

/**
 * El impacto neto de un incidente, en pesos: el efecto del anómalo más el de
 * su corrector, cada uno al costo de su día.
 */
async function impactoNeto(ctx, u, m, k) {
  if (m.efecto === null) return null;
  const { efecto } = await valorDelCorrector(ctx, u, m, k);
  return efecto === null ? null : aPesos(m.efecto) + aPesos(efecto);
}

/**
 * UNA "CORRECCIÓN" MANUAL QUE NO CORRIGE. Un ajuste manual que deja sin
 * compensar más de lo que se le perdona (1 − `fraccionQueLoRevierte` del
 * original) y por `ajusteImpactoMinimo` o más en pesos: el incidente es uno
 * solo, pero sigue pendiente por el neto. Si no, un error de +200 taparía un
 * ajuste de −2.000. Un conteo es la verdad del estante: resuelve siempre.
 */
function quedaSinCompensar(U, delta, k, neto) {
  if (k.origen !== ORIGEN_STOCK.AJUSTE_MANUAL || neto === null || Math.abs(neto) < U.ajusteImpactoMinimo) return false;
  // El margen es por la resta con decimales: 1 − 0,8 no da 0,2 justo.
  return Math.abs(delta + deltaDelCorrector(k)) > (1 - U.fraccionQueLoRevierte) * Math.abs(delta) + 1e-6;
}

const NOTA_NETO = "Neto: lo que quedó sin compensar entre el movimiento y el que lo corrigió. El bruto está en la evidencia.";
const notaDelNeto = (m) =>
  m.costoDeLaCorreccion ? `${NOTA_NETO} El día del movimiento no tiene un costo con que valorizarlo: va al costo del día de la corrección.` : NOTA_NETO;

/** El final de la explicación de un incidente que una corrección manual no cerró. */
function textoSinCompensar(delta, k, unidad, neto) {
  const resto = delta + deltaDelCorrector(k);
  return (
    ` Lo quiso corregir ${k.origen}${k.origenRef ? ` ${k.origenRef}` : ""} el ${k.dia} (de ${cantidad(k.anterior)} a ${cantidad(k.posterior)} ${unidad}), pero la corrección ` +
    `${Math.sign(resto) === Math.sign(delta) ? "quedó corta" : "se pasó"} por ${cantidad(Math.abs(deMilesimas(resto)))} ${unidad}: sigue pendiente, con ${pesos(neto)} netos sin compensar.`
  );
}

/** El final de la explicación de un incidente corregido. */
const textoCorregido = (k, unidad, neto) =>
  ` Lo corrigió ${k.origen}${k.origenRef ? ` ${k.origenRef}` : ""} el ${k.dia} (de ${cantidad(k.anterior)} a ${cantidad(k.posterior)} ${unidad}): ` +
  `queda resuelto, con ${neto === null ? "un neto sin dato" : `${pesos(neto)} netos`}.`;

/** La escala de los movimientos ANTERIORES de cada producto: mediana, mayor y cuántos. */
async function historialDeMovimientos(ctx, u, movs) {
  if (!movs.length) return new Map();
  const ids = movs.map((m) => m.id);
  const pls = movs.map((m) => m.productoLocalId);
  const instantes = movs.map((m) => m.instante);
  const filas = await ctx.db.$queryRaw`
    SELECT p."id" AS "movId", count(h."id")::int AS "n",
           (percentile_cont(0.5) WITHIN GROUP (ORDER BY abs(coalesce(h."cantidadPosterior", 0) - coalesce(h."cantidadAnterior", 0))))::text AS "mediana",
           max(abs(coalesce(h."cantidadPosterior", 0) - coalesce(h."cantidadAnterior", 0)))::text AS "mayor",
           max(abs(coalesce(h."cantidadPosterior", 0)))::text AS "mayorSaldo"
    FROM unnest(${ids}::int[], ${pls}::int[], ${instantes}::timestamp[]) AS p("id", "productoLocalId", "instante")
    LEFT JOIN "MovimientoStock" h
      ON h."localId" = ${u.id} AND h."productoLocalId" = p."productoLocalId"
     AND h."instante" < p."instante" AND h."instante" >= p."instante" - make_interval(days => ${ctx.umbrales.movimientoDiasDeHistorial}::int)
     AND h."tipo"::text <> 'ESTADO_INICIAL' AND coalesce(h."cantidadPosterior", 0) <> coalesce(h."cantidadAnterior", 0)
    GROUP BY p."id"`;
  const num = (x) => (x === null ? null : Number(x));
  return new Map(filas.map((f) => [Number(f.movId), { n: f.n, mediana: num(f.mediana), mayor: num(f.mayor), mayorSaldo: num(f.mayorSaldo) }]));
}

/**
 * Por cuánto se divide una cantidad de un ajuste para ver si se cargó sin la
 * coma (9.900 por 9,900) o en la unidad equivocada (gramos por kilos). Fijos:
 * no son un umbral, son las posiciones de la coma.
 */
export const FACTORES_SIN_COMA = Object.freeze([10, 100, 1000]);

/**
 * ¿El SALDO que dejó un ajuste, dividido por 10, 100 o 1.000, cae en la escala
 * habitual del producto (su mayor movimiento o su mayor saldo de los días
 * anteriores) y sin dividir no? Devuelve el factor más chico que lo explica, o
 * null. Sin historial no se dice nada.
 *
 * Se mira el saldo y NO lo que movió: un conteo que cancela un negativo grande
 * mueve mucho y deja un saldo normal (de −1.116 a 300), y eso no es una carga
 * sin coma. Lo raro es quedar con 9.900 kg de algo que nunca pasó de 13.
 * `delta` se acepta y no se usa: la forma del llamado no cambia.
 */
export function cargaSinComa({ posterior }, h) {
  if (!h || h.n < 1) return null;
  const escala = Math.max(h.mayor ?? 0, h.mayorSaldo ?? 0);
  if (!(escala > 0)) return null;
  const valor = Math.abs(posterior);
  if (!(valor > escala)) return null;
  const factor = FACTORES_SIN_COMA.find((f) => valor / f <= escala);
  return factor ? { que: "saldo", valor, factor, seria: Math.round((valor / factor) * 1000) / 1000, escala } : null;
}

// ════════════════════════════════════════════════════════════════════════════

async function movimientosDesproporcionados(ctx) {
  const U = ctx.umbrales;
  const out = [];
  for (const u of ctx.ubicaciones) {
    const v = await ctx.motor(u);
    const cadenas = new Map(v.cadenas.map((c) => [c.productoLocalId, c]));
    // Los ajustes y conteos son de su propio detector: un movimiento, una anomalía.
    const inc = await incidentes(ctx, u);
    const inflaron = await entradasDeInflado(ctx, u);
    const desproporcionados = inc.desproporcionados.filter(({ m }) => !inflaron.has(m.id));
    // Una causa, un incidente: lo que descontó la venta de un combo mal cargado
    // va adentro de la anomalía del combo (detectoresCostos, recetasDeCombo).
    const delCombo = await ventasDeCombosConError(ctx, u);
    for (const { m, h, razon, conHistorial } of desproporcionados.filter(({ m }) => !delCombo.has(m.id))) {
      const c = cadenas.get(m.productoLocalId);
      const unidad = unidadDe(c?.valor?.unidadFisica);
      const delta = deMilesimas(m.delta);
      const bruto = m.efecto === null ? null : aPesos(m.efecto);
      const rev = inc.corregido.get(m.id) ?? null;
      const impacto = rev ? await impactoNeto(ctx, u, m, rev) : bruto;
      const abierto = rev !== null && quedaSinCompensar(U, m.delta, rev, impacto);
      // Kilos con la escala de gramos: mil veces lo de siempre, y dividido por
      // mil entra en lo que este producto mueve.
      const gramos = c?.valor?.unidadFisica === "KG" && conHistorial && Math.abs(delta) / 1000 <= Math.max(h.mayor ?? 0, h.mediana * U.movimientoVecesLaMediana);
      const corr = abierto ? correccionDelMovimiento(rev.origen, rev.origenRef) : correccionDelMovimiento(m.origen, m.origenRef);
      out.push(
        anomalia(
          {
            tipo: TIPO_STOCK.MOVIMIENTO_DESPROPORCIONADO,
            familia: FAMILIA.STOCK,
            clase: CLASE.EVENTO,
            comprobada: false,
            ubicacion: ubicacionDe(u),
            producto: productoDeCadena(c),
            fecha: m.instante,
            usuario: USUARIO_SIN_DATO_LIBRO,
            esperado: conHistorial
              ? { unidad, medianaDeSusMovimientos: h.mediana, mayorMovimientoAnterior: h.mayor, movimientosMirados: h.n, dias: U.movimientoDiasDeHistorial }
              : { sinHistorialSuficiente: true, motivo: `Tiene ${h.n} movimientos en los ${U.movimientoDiasDeHistorial} días anteriores: no alcanza para decir cuánto mueve normalmente. Se marca por el impacto en pesos.` },
            registrado: { unidad, cantidad: delta, antes: deMilesimas(m.anterior), despues: deMilesimas(m.posterior), costoDelDia: m.costo },
            impacto,
            impactoSinDato: "El producto no tenía costo ese día: no se sabe cuánto movió en pesos.",
            ...(rev ? { notaImpacto: notaDelNeto(m) } : {}),
            evidencia: {
              ...(razon !== null ? { vecesLaMediana: Math.round(razon * 100) / 100 } : {}),
              ...(gramos ? { posibleCargaEnGramos: `Dividido por mil serían ${cantidad(delta / 1000)} kg, que sí está en la escala de este producto.` } : {}),
              ...(rev ? { corregidoCon: evidenciaDelCorrector(rev), impactoBruto: bruto } : {}),
            },
            origen: origenDelMovimiento(m),
            explicacion:
              `${c?.identidad?.nombre ?? "El producto"} en ${u.nombre}: el ${m.dia} ${delta > 0 ? "entraron" : "salieron"} ${cantidad(Math.abs(delta))} ${unidad} de una vez ` +
              `(de ${cantidad(deMilesimas(m.anterior))} a ${cantidad(deMilesimas(m.posterior))}), por ${m.origen}${m.origenRef ? ` ${m.origenRef}` : ""}. ` +
              (conHistorial ? `Es ${veces(razon)} veces lo que mueve normalmente (mediana ${cantidad(h.mediana)} ${unidad}). ` : "No tiene historial suficiente para comparar. ") +
              (bruto === null ? "Sin costo ese día: no se sabe cuánto es en pesos." : `A costo del día son ${pesos(bruto)} en el valor del stock.`) +
              (gramos ? " Parece una cantidad en gramos cargada como kilos." : "") +
              (abierto ? textoSinCompensar(m.delta, rev, unidad, impacto) : rev ? textoCorregido(rev, unidad, impacto) : ""),
            correccion: corr,
            estado: rev && !abierto ? ESTADO_ANOMALIA.RESUELTA : ESTADO_ANOMALIA.PENDIENTE,
          },
          U
        )
      );
    }
    out.push(...(await entradasQueInflaron(ctx, u, TIPO_STOCK.MOVIMIENTO_DESPROPORCIONADO)));
  }
  return out;
}

/** El tipo con que sale un movimiento anómalo, según su origen. */
const tipoDelMovimiento = (m) =>
  categoriaDelOrigen(m.origen) !== CATEGORIA.AJUSTES ? TIPO_STOCK.MOVIMIENTO_DESPROPORCIONADO : esConteo(m) ? TIPO_STOCK.DIFERENCIA_INVENTARIO : TIPO_STOCK.AJUSTE_EXCESIVO;

/**
 * La entrada que infló un stock que después un ajuste bajó a casi nada: el
 * incidente es ella, con ese ajuste como corrección (`correccionesDeInflado`),
 * si alguno de los dos cayó en el período. Con el tipo que tiene la entrada en
 * cualquier rango, y cada detector saca las del suyo.
 */
async function entradasQueInflaron(ctx, u, tipo) {
  const U = ctx.umbrales;
  const out = [];
  const cadenas = new Map((await ctx.motor(u)).cadenas.map((c) => [c.productoLocalId, c]));
  const adentro = await enElPeriodo(ctx, u);
  for (const { m: k, entrada: e, h } of (await correccionesDeInflado(ctx, u)).values()) {
    if (!e) continue;
    if (tipoDelMovimiento(e) !== tipo || !(adentro(e) || adentro(k))) continue;
    const c = cadenas.get(k.productoLocalId);
    const unidad = unidadDe(c?.valor?.unidadFisica);
    const entro = e.posterior - e.anterior;
    const delta = Math.round(entro * 1000);
    const corrector = { id: k.id, origen: k.origen, origenRef: k.origenRef ?? null, instante: k.instante, dia: k.dia, anterior: deMilesimas(k.anterior), posterior: deMilesimas(k.posterior) };
    const propio = await ctx.valorDelMovimiento(u, { id: e.id, productoLocalId: k.productoLocalId, dia: e.dia, delta });
    const m = propio.efecto !== null || k.costo === null ? propio : { costo: k.costo, efecto: valorEnCentavos(delta, k.costo), costoDeLaCorreccion: true };
    const impacto = m.efecto === null || k.efecto === null ? null : aPesos(m.efecto) + aPesos(k.efecto);
    const abierto = quedaSinCompensar(U, delta, corrector, impacto);
    out.push(
      anomalia(
        {
          tipo,
          familia: FAMILIA.STOCK,
          clase: CLASE.EVENTO,
          comprobada: false,
          ubicacion: ubicacionDe(u),
          producto: productoDeCadena(c),
          fecha: e.instante,
          usuario: USUARIO_SIN_DATO_LIBRO,
          esperado: { unidad, medianaDeSusMovimientos: h.mediana, movimientosMirados: h.n, dias: U.movimientoDiasDeHistorial },
          registrado: { unidad, cantidad: entro, antes: e.anterior, despues: e.posterior, costoDelDia: m.costo },
          impacto,
          impactoSinDato: "El producto no tenía costo ni ese día ni el de la corrección: no se sabe cuánto es en pesos.",
          notaImpacto: notaDelNeto(m),
          evidencia: { inflóElStock: true, vecesLaMediana: Math.round((entro / h.mediana) * 100) / 100, corregidoCon: evidenciaDelCorrector(corrector), impactoBruto: aPesos(m.efecto) },
          origen: origenDelMovimiento(e),
          explicacion:
            `${c?.identidad?.nombre ?? "El producto"} en ${u.nombre}: el ${e.dia} entraron ${cantidad(entro)} ${unidad} de una vez (de ${cantidad(e.anterior)} a ${cantidad(e.posterior)}), ` +
            `por ${e.origen}${e.origenRef ? ` ${e.origenRef}` : ""}: ${veces(entro / h.mediana)} veces lo que mueve normalmente (mediana ${cantidad(h.mediana)} ${unidad}). Esa entrada infló el stock.` +
            (abierto ? textoSinCompensar(delta, corrector, unidad, impacto) : textoCorregido(corrector, unidad, impacto)),
          correccion: abierto ? correccionDelMovimiento(k.origen, k.origenRef) : correccionDelMovimiento(e.origen, e.origenRef),
          estado: abierto ? ESTADO_ANOMALIA.PENDIENTE : ESTADO_ANOMALIA.RESUELTA,
        },
        U
      )
    );
  }
  return out;
}

async function sobreElMaximo(ctx) {
  const U = ctx.umbrales;
  const ids = ctx.ubicaciones.map((u) => u.id);
  const filas = await ctx.db.$queryRaw`
    SELECT s."id", s."localId", s."productoId" AS "productoLocalId", s."cantidad"::text AS "cantidad", s."stockMax"::text AS "maximo",
           (SELECT to_char(max(m."instante"), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') FROM "MovimientoStock" m WHERE m."stockLocalId" = s."id") AS "ultimo"
    FROM "StockLocal" s
    WHERE s."localId" = ANY(${ids}::int[]) AND s."stockMax" > 0 AND s."cantidad" > s."stockMax" * ${1 + U.sobreMaximoMargen}
    ORDER BY s."id"`;
  const out = [];
  for (const f of filas) {
    const u = ctx.ubicaciones.find((x) => x.id === f.localId);
    const c = (await ctx.cadenasDeHoy(u)).get(Number(f.productoLocalId)) ?? null;
    const pl = (await ctx.fichas(u)).get(Number(f.productoLocalId)) ?? null;
    const q = Number(f.cantidad);
    const max = Number(f.maximo);
    const costo = c?.valor?.costoFinal ?? null;
    const unidad = unidadDe(c?.valor?.unidadFisica);
    // EL MÁXIMO EN LA UNIDAD EN QUE SE ESCRIBIÓ. La pantalla de límites
    // (ModalLimites) pide bultos y los pasa a unidades solo en el depósito con
    // pack o cajón (`esPackDeposito`, su misma condición); ahí lo guardado ya
    // está en la unidad del stock. En cualquier otro lado guarda el número tal
    // cual, sin decir en qué va: si hay factor, alguien pudo escribir bultos
    // (50 cajitas de 20 para 1.000 sobres). Si con el máximo en bultos el stock
    // entra, no se puede decir que esté sobre el máximo.
    const ficha = { unidadMedida: pl?.base?.unidad_medida ?? "unidad", factorPack: Number(pl?.base?.factor_pack ?? 1) || 1 };
    const escala = { usarBultos: esPackDeposito(ficha, u.esDeposito === true), factorPack: ficha.factorPack, sueltosPorUnidad: sueltosParaCongelar({ sueltos_por_unidad: pl?.base?.sueltos_por_unidad, unidad_medida: ficha.unidadMedida }) };
    const enPantalla = limiteEnLaEscalaDeCarga(max, escala);
    const ambiguo = !escala.usarBultos && !escala.sueltosPorUnidad && ficha.factorPack > 1;
    const enBultos = ambiguo && q <= max * ficha.factorPack * (1 + U.sobreMaximoMargen);
    if (enBultos) {
      out.push(maximoEnBultos(ctx, { f, u, c, pl, q, max, enPantalla, factor: ficha.factorPack, unidad }));
      continue;
    }
    const impacto = costo === null ? null : (q - max) * costo;
    out.push(
      anomalia(
        {
          tipo: TIPO_STOCK.SOBRE_MAXIMO,
          familia: FAMILIA.STOCK,
          clase: CLASE.ESTADO,
          comprobada: false,
          ubicacion: ubicacionDe(u),
          producto: { id: pl?.base?.id ?? c?.productoBaseId ?? null, productoLocalId: Number(f.productoLocalId), nombre: pl?.base?.nombre ?? c?.identidad?.nombre ?? null },
          fecha: f.ultimo,
          usuario: USUARIO_SIN_DATO_LIBRO,
          esperado: { unidad, maximoConfigurado: max },
          registrado: { unidad, stock: q, deMas: Math.round((q - max) * 1000) / 1000 },
          impacto,
          notaImpacto: "Lo que vale, a costo de hoy, lo que sobra por encima del máximo.",
          evidencia: { margenDelUmbral: U.sobreMaximoMargen },
          origen: { clave: `stock-local:${f.id}`, tipo: "fila de stock", stockLocalId: f.id, ultimoMovimiento: f.ultimo },
          explicacion: `${pl?.base?.nombre ?? "El producto"} en ${u.nombre} tiene ${cantidad(q)} ${unidad} y el máximo configurado es ${cantidad(max)}: sobran ${cantidad(q - max)}${impacto === null ? "" : `, ${pesos(impacto)} a costo`}.`,
          correccion: { herramienta: "configurar_limites_stock", texto: "Si el máximo quedó viejo, previsualizar_configurar_limites_stock y configurar_limites_stock. Si sobra mercadería, revisar el último ingreso con consultar_auditoria_stock y, si fue un error de carga, corregirlo en su origen." },
          estado: ESTADO_ANOMALIA.PENDIENTE,
        },
        U
      )
    );
  }
  return out;
}

/**
 * Un máximo que, leído en bultos, deja el stock adentro: no es "sobre el
 * máximo", es un máximo que probablemente se cargó en bultos donde la pantalla
 * lo guarda en unidades sin decirlo. Gravedad baja: lo que falta es aclarar el
 * límite, no hay mercadería de más que se sepa.
 */
function maximoEnBultos(ctx, { f, u, c, pl, q, max, enPantalla, factor, unidad }) {
  const U = ctx.umbrales;
  const nombre = pl?.base?.nombre ?? c?.identidad?.nombre ?? "El producto";
  return anomalia(
    {
      tipo: TIPO_STOCK.SOBRE_MAXIMO,
      familia: FAMILIA.STOCK,
      clase: CLASE.ESTADO,
      comprobada: false,
      gravedad: GRAVEDAD.BAJA,
      ubicacion: ubicacionDe(u),
      producto: { id: pl?.base?.id ?? c?.productoBaseId ?? null, productoLocalId: Number(f.productoLocalId), nombre: pl?.base?.nombre ?? c?.identidad?.nombre ?? null },
      fecha: f.ultimo,
      usuario: USUARIO_SIN_DATO_LIBRO,
      esperado: { unidad, maximoConfigurado: max, maximoEnLaPantalla: enPantalla, siFueraEnBultos: max * factor, factorDelPack: factor },
      registrado: { unidad, stock: q },
      impacto: null,
      impactoSinDato: "Si el máximo está en bultos no sobra nada; si está en unidades, sobra. No se sabe cuál de los dos es.",
      evidencia: { posibleMaximoEnBultos: true, margenDelUmbral: U.sobreMaximoMargen },
      origen: { clave: `stock-local:${f.id}`, tipo: "fila de stock", stockLocalId: f.id, ultimoMovimiento: f.ultimo },
      explicacion:
        `${nombre} en ${u.nombre} tiene ${cantidad(q)} ${unidad} y el máximo guardado es ${cantidad(max)}. Máximo posiblemente cargado en bultos: ` +
        `la pantalla de límites lo guarda tal cual en esta ubicación, y ${cantidad(max)} bultos de ${cantidad(factor)} son ${cantidad(max * factor)} ${unidad}, con lo que el stock entra.`,
      correccion: { herramienta: "configurar_limites_stock", texto: `Aclarar el máximo en unidades del stock: si eran ${cantidad(max)} bultos, cargar ${cantidad(max * factor)} con previsualizar_configurar_limites_stock y configurar_limites_stock.` },
      estado: ESTADO_ANOMALIA.PENDIENTE,
    },
    U
  );
}

const diasEntre = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** Los movimientos del período de cada cadena, en el orden en que pasaron. */
const movimientosPorCadena = (ctx, u) =>
  ctx.una(`porCadena|${u.id}`, async () => {
    const r = new Map();
    for (const m of await ctx.movimientos(u)) {
      if (!r.has(m.productoLocalId)) r.set(m.productoLocalId, []);
      r.get(m.productoLocalId).push(m);
    }
    for (const ms of r.values()) ms.sort((a, b) => new Date(a.instante) - new Date(b.instante) || a.id - b.id);
    return r;
  });

/**
 * LOS EPISODIOS DE NEGATIVO DEL PERÍODO, cadena por cadena. Uno empieza con el
 * negativo que ya había al abrir el período (HEREDADO) o con el movimiento que
 * cruzó de cero o más a negativo, y termina con el que volvió a cero o más.
 * Cantidades en milésimas; `costo` es el del momento del negativo más bajo.
 * Las cantidades al abrir son las del motor del Valor del Stock.
 */
function episodiosDeNegativo(ctx, u) {
  return ctx.una(`negativos|${u.id}`, async () => {
    const v = await ctx.motor(u);
    if (!v.alcance?.desdeValorizado) return [];
    const porCadena = await movimientosPorCadena(ctx, u);
    const negativosHoy = new Set(
      (await ctx.db.stockLocal.findMany({ where: { localId: u.id, cantidad: { lt: 0 } }, select: { productoId: true } })).map((s) => s.productoId)
    );
    const episodios = [];
    for (const c of v.cadenas) {
      const inicio = c.valor?.cantidadInicial ?? 0;
      const ms = porCadena.get(c.productoLocalId) ?? [];
      if (inicio >= 0 && !ms.some((m) => m.posterior < 0)) continue;
      const cerrar = (ep, cierre) => {
        const abierto = !cierre;
        episodios.push({ ...ep, c, cierre: cierre ?? null, hasta: cierre ? cierre.dia : ctx.hasta, sigue: abierto && negativosHoy.has(c.productoLocalId) });
      };
      // `neto`: la suma del efecto en pesos de los movimientos del episodio, del
      // que lo abrió al que lo cerró. Es lo que quedó sin compensar cuando lo
      // cierra una corrección; null si alguno no tiene costo.
      let ep = inicio < 0 ? { heredado: true, inicio, minimo: inicio, costo: c.valor?.costoInicial ?? null, cruce: null, crecio: null, neto: 0 } : null;
      for (const m of ms) {
        const abre = !ep && m.posterior < 0;
        if (abre) ep = { heredado: false, inicio: 0, minimo: m.posterior, costo: m.costo, cruce: m, crecio: null, neto: 0 };
        if (ep) ep.neto = ep.neto === null || m.efecto === null ? null : ep.neto + aPesos(m.efecto);
        if (!abre && ep && m.posterior < ep.minimo) {
          // Un heredado que bajó de donde estaba al abrir: CRECIÓ en el período.
          if (ep.heredado && !ep.crecio) ep.crecio = m;
          ep.minimo = m.posterior;
          ep.costo = m.costo ?? ep.costo;
        }
        if (ep && m.posterior >= 0) {
          cerrar(ep, m);
          ep = null;
        }
      }
      if (ep) cerrar(ep, null);
    }
    return episodios;
  });
}

/**
 * EL NEGATIVO COMO ANOMALÍA DEL PERÍODO. Vender sin stock en un local está
 * permitido, así que:
 *   · un negativo que ya estaba al abrir el período y no creció adentro
 *     (HEREDADO) no es anomalía del período: van todos juntos, UNA anomalía de
 *     gravedad baja por ubicación, con la lista en la evidencia;
 *   · es anomalía propia el que nació en el período —grande en pesos o que
 *     dura— y el heredado que creció adentro por encima del umbral, medido por
 *     lo que creció.
 */
async function negativosSignificativos(ctx) {
  const U = ctx.umbrales;
  const out = [];
  for (const u of ctx.ubicaciones) {
    const fichas = await ctx.fichas(u);
    const inc = await incidentes(ctx, u);
    const heredados = [];
    const delCombo = await ventasDeCombosConError(ctx, u);
    const adentro = await enElPeriodo(ctx, u);
    for (const e of await episodiosDeNegativo(ctx, u)) {
      // Lo abrió (o lo agrandó) un movimiento anómalo que después se corrigió:
      // es ese incidente, que ya sale una vez, resuelto y con su neto.
      if (e.cruce && inc.corregido.has(e.cruce.id)) continue;
      // Lo mismo si lo abrió antes del período y la corrección cayó adentro.
      const loAbrio = e.heredado ? inc.corregido.get(inc.abrio.get(e.c.productoLocalId)?.id) : null;
      if (loAbrio && adentro(loAbrio)) continue;
      // Lo abrió la venta de un combo mal cargado: es el incidente del combo.
      if (e.cruce && delCombo.has(e.cruce.id)) continue;
      const pl = fichas.get(e.c.productoLocalId) ?? null;
      const unidad = unidadDe(e.c.valor?.unidadFisica);
      const nombre = pl?.base?.nombre ?? e.c.identidad?.nombre ?? null;
      const conCosto = e.costo !== null && e.costo !== undefined;
      const minimo = deMilesimas(e.minimo);

      if (e.heredado) {
        const crecio = deMilesimas(e.minimo - e.inicio);
        const impactoCrecimiento = conCosto ? crecio * e.costo : null;
        if (!e.crecio || inc.corregido.has(e.crecio.id) || delCombo.has(e.crecio.id) || impactoCrecimiento === null || Math.abs(impactoCrecimiento) < U.negativoImpactoMinimo) {
          heredados.push({ e, pl, unidad, nombre });
          continue;
        }
        out.push(
          anomalia(
            {
              tipo: TIPO_STOCK.NEGATIVO,
              familia: FAMILIA.STOCK,
              clase: e.sigue ? CLASE.ESTADO : CLASE.EVENTO,
              comprobada: false,
              ubicacion: ubicacionDe(u),
              producto: { id: pl?.base?.id ?? e.c.productoBaseId ?? null, productoLocalId: e.c.productoLocalId, nombre },
              fecha: e.crecio.instante,
              usuario: USUARIO_SIN_DATO_LIBRO,
              esperado: { unidad, negativoAlEmpezarElPeriodo: deMilesimas(e.inicio), nota: "Vender sin stock está permitido en los locales: el negativo que ya estaba no es del período; se marca lo que creció adentro." },
              registrado: { unidad, negativoMasBajo: minimo, crecioEnElPeriodo: crecio, ...(e.sigue ? {} : { volvioACeroOMasEl: e.hasta }) },
              impacto: impactoCrecimiento,
              notaImpacto: "Lo que creció el negativo dentro del período, a su costo.",
              evidencia: { umbralEnPesos: U.negativoImpactoMinimo, ...(e.cierre ? { loCerro: origenDelMovimiento(e.cierre) } : {}) },
              origen: { ...origenDelMovimiento(e.crecio), tipo: "movimiento que agrandó un negativo que ya estaba" },
              explicacion:
                `${nombre ?? "El producto"} en ${u.nombre} ya estaba en ${cantidad(deMilesimas(e.inicio))} ${unidad} al empezar el período y bajó hasta ${cantidad(minimo)} ` +
                `(lo agrandó ${e.crecio.origen}${e.crecio.origenRef ? ` ${e.crecio.origenRef}` : ""} el ${e.crecio.dia}): ${pesos(impactoCrecimiento)} más de negativo.` +
                (e.sigue ? "" : ` Volvió a cero o más el ${e.hasta}.`),
              correccion: { herramienta: "contar_stock", texto: "Cargar la entrada que falta (la recepción o la transferencia que no se registró) o, si el stock real es otro, previsualizar_contar_stock y contar_stock." },
              estado: e.sigue ? ESTADO_ANOMALIA.PENDIENTE : ESTADO_ANOMALIA.RESUELTA,
            },
            U
          )
        );
        continue;
      }

      const dias = diasEntre(e.cruce.dia, e.sigue ? ctx.hoy : e.hasta);
      const impacto = conCosto ? minimo * e.costo : null;
      const grande = impacto !== null && Math.abs(impacto) >= U.negativoImpactoMinimo;
      const largo = dias >= U.negativoDiasPersistente;
      if (!grande && !largo) continue;
      const porque = [grande ? `es grande en pesos (${pesos(impacto)})` : null, largo ? `dura ${dias} días` : null].filter(Boolean).join(" y ");
      // Lo cerró una corrección (un conteo o un ajuste que lo dejó en cero o
      // apenas más): el incidente es uno, y su impacto es el neto del episodio.
      const corregido = e.cierre && inc.cierraNegativo.has(e.cierre.id);
      out.push(
        anomalia(
          {
            tipo: TIPO_STOCK.NEGATIVO,
            familia: FAMILIA.STOCK,
            clase: e.sigue ? CLASE.ESTADO : CLASE.EVENTO,
            comprobada: false,
            ubicacion: ubicacionDe(u),
            producto: { id: pl?.base?.id ?? e.c.productoBaseId ?? null, productoLocalId: e.c.productoLocalId, nombre },
            fecha: e.cruce.instante,
            usuario: USUARIO_SIN_DATO_LIBRO,
            esperado: { unidad, stockMinimoRazonable: 0, nota: "Vender sin stock está permitido en los locales: se marca solo el negativo grande en pesos o el que dura." },
            registrado: { unidad, negativoMasBajo: minimo, diasNegativo: dias, ...(e.sigue ? { stockAhora: minimo } : { volvioACeroOMasEl: e.hasta }) },
            impacto: corregido ? e.neto : impacto,
            notaImpacto: corregido
              ? "Neto: lo que movieron en pesos los movimientos del episodio, del que lo dejó negativo a la corrección que lo cerró. El bruto está en la evidencia."
              : "El negativo más bajo, a su costo: lo que el stock debe en pesos.",
            evidencia: {
              umbralEnPesos: U.negativoImpactoMinimo,
              umbralEnDias: U.negativoDiasPersistente,
              ...(e.cierre ? { loCerro: origenDelMovimiento(e.cierre) } : {}),
              ...(corregido ? { corregidoCon: origenDelMovimiento(e.cierre), impactoBruto: impacto } : {}),
            },
            origen: { ...origenDelMovimiento(e.cruce), tipo: "movimiento que lo dejó negativo" },
            explicacion:
              `${nombre ?? "El producto"} en ${u.nombre} ${e.sigue ? "está" : "estuvo"} en negativo desde el ${e.cruce.dia}` +
              ` (lo dejó así ${e.cruce.origen}${e.cruce.origenRef ? ` ${e.cruce.origenRef}` : ""}), hasta ${cantidad(minimo)} ${unidad}` +
              `${e.sigue ? "" : `, y volvió a cero o más el ${e.hasta}`}. Se marca porque ${porque}.` +
              (corregido ? ` Lo cerró ${e.cierre.origen}${e.cierre.origenRef ? ` ${e.cierre.origenRef}` : ""}: queda resuelto, con ${e.neto === null ? "un neto sin dato" : `${pesos(e.neto)} netos`}.` : ""),
            correccion: { herramienta: "contar_stock", texto: "Cargar la entrada que falta (la recepción o la transferencia que no se registró) o, si el stock real es otro, previsualizar_contar_stock y contar_stock." },
            estado: e.sigue ? ESTADO_ANOMALIA.PENDIENTE : ESTADO_ANOMALIA.RESUELTA,
          },
          U
        )
      );
    }
    if (heredados.length) out.push(resumenDeHeredados(ctx, u, heredados));
  }
  return out;
}

/** Cuántos productos de la lista de heredados van en la evidencia: el resto se cuenta. */
export const HEREDADOS_EN_LA_LISTA = 300;

/** Los negativos heredados de una ubicación, en UNA anomalía de gravedad baja. */
function resumenDeHeredados(ctx, u, heredados) {
  const U = ctx.umbrales;
  const fila = ({ e, pl, unidad, nombre }) => {
    const alInicio = deMilesimas(e.inicio);
    const valor = e.costo === null || e.costo === undefined ? null : Math.round(alInicio * e.costo * 100) / 100;
    return {
      productoId: pl?.base?.id ?? e.c.productoBaseId ?? null,
      productoLocalId: e.c.productoLocalId,
      nombre,
      unidad,
      alEmpezar: alInicio,
      valor,
      ...(e.sigue ? { sigue: true } : { volvioACeroOMasEl: e.hasta, loCerro: e.cierre ? `${e.cierre.origen}${e.cierre.origenRef ? ` ${e.cierre.origenRef}` : ""}` : null }),
    };
  };
  const filas = heredados.map(fila).sort((a, b) => Math.abs(b.valor ?? 0) - Math.abs(a.valor ?? 0));
  const total = filas.reduce((s, f) => s + (f.valor ?? 0), 0);
  const sinCosto = filas.filter((f) => f.valor === null).length;
  const siguen = filas.filter((f) => f.sigue).length;
  const desde = ctx.desde;
  return anomalia(
    {
      tipo: TIPO_STOCK.NEGATIVO,
      familia: FAMILIA.STOCK,
      clase: CLASE.ESTADO,
      comprobada: false,
      gravedad: GRAVEDAD.BAJA,
      ubicacion: ubicacionDe(u),
      producto: null,
      fecha: null,
      usuario: USUARIO_SIN_DATO_LIBRO,
      esperado: { nota: "Vender sin stock está permitido en los locales: el negativo que ya estaba al empezar el período y no creció no es una anomalía del período." },
      registrado: { productos: filas.length, siguenEnNegativo: siguen, volvieronACeroOMas: filas.length - siguen, sinCosto },
      impacto: total,
      notaImpacto: "Lo que debían esos productos en pesos al empezar el período, a su costo.",
      evidencia: {
        lista: filas.slice(0, HEREDADOS_EN_LA_LISTA),
        ...(filas.length > HEREDADOS_EN_LA_LISTA ? { masProductos: filas.length - HEREDADOS_EN_LA_LISTA, nota: `Van los ${HEREDADOS_EN_LA_LISTA} de más valor; el resto se ve con consultar_stock_valorizado.` } : {}),
      },
      origen: { clave: `negativo-heredado:${u.id}`, tipo: "resumen de los negativos heredados de la ubicación" },
      explicacion:
        `${filas.length} ${filas.length === 1 ? "producto" : "productos"} de ${u.nombre} ya estaban en negativo al empezar el período (${desde}) y no crecieron dentro de él: ${pesos(total)} a costo` +
        `${sinCosto ? ` (${sinCosto} sin costo, no sumados)` : ""}. ${siguen} siguen en negativo hoy. No son anomalías del período: vender sin stock está permitido.`,
      correccion: { herramienta: "contar_stock", texto: "Cuando se cuente cada producto, contar_stock lo deja en lo que hay de verdad. No hace falta corregirlos de a uno por esta lista." },
      estado: siguen ? ESTADO_ANOMALIA.PENDIENTE : ESTADO_ANOMALIA.RESUELTA,
    },
    U
  );
}

const CORRECCION_CONVERSION = Object.freeze({
  KG_CON_FACTOR: { herramienta: "cambiar_presentacion", texto: "Un producto por kilo no tiene pack: sacarle el factor con previsualizar_cambiar_presentacion y cambiar_presentacion (o editar_producto), o, si de verdad se vende por bulto, cambiar su unidad." },
  BULTO_SIN_FACTOR: { herramienta: "cambiar_presentacion", texto: "Cargarle cuántas unidades trae el bulto con previsualizar_cambiar_presentacion y cambiar_presentacion." },
});
const CORRECCION_CONVERSION_GENERAL = { herramienta: "cambiar_presentacion", texto: "Revisar la presentación con ver_producto y corregirla con previsualizar_cambiar_presentacion y cambiar_presentacion." };

async function erroresDeConversion(ctx) {
  const U = ctx.umbrales;
  const out = [];
  for (const u of ctx.ubicaciones) {
    for (const c of (await ctx.cadenasDeHoy(u)).values()) {
      const val = c.valor;
      for (const codigo of val.anomaliasDeCosto ?? []) {
        const comprobada = CONVERSION_COMPROBADA.has(codigo);
        const impacto = val.completa ? aPesos(val.final) : null;
        out.push(
          anomalia(
            {
              tipo: TIPO_STOCK.CONVERSION,
              familia: FAMILIA.STOCK,
              clase: CLASE.ESTADO,
              comprobada,
              gravedadMinima: comprobada ? GRAVEDAD.MEDIA : GRAVEDAD.BAJA,
              ubicacion: ubicacionDe(u),
              producto: productoDeCadena(c),
              fecha: null,
              usuario: { sinDato: true, motivo: "Es cómo está cargada la ficha hoy: quién la cargó se ve con consultar_historial_producto." },
              esperado: { coherencia: "La unidad, el pack y el modo de compra de la ficha dicen lo mismo." },
              registrado: { anomalia: codigo, texto: TEXTO_ANOMALIA[codigo] ?? codigo, unidadDelStock: unidadDe(val.unidadFisica), costoPorUnidad: val.costoFinal },
              impacto,
              impactoSinDato: "No tiene costo hoy: no se sabe cuánto vale el stock en juego.",
              notaImpacto: "El valor de hoy del stock de este producto: lo que queda mal valorizado si la conversión está mal.",
              evidencia: { cantidadHoy: deMilesimas(val.cantidadFinal), marcadoPor: "el motor del Valor del Stock (el mismo aviso de consultar_auditoria_stock)" },
              origen: { clave: `conversion:${codigo}`, tipo: "ficha del producto", productoLocalId: c.productoLocalId, anomalia: codigo },
              explicacion: `${c.identidad?.nombre ?? "El producto"} en ${u.nombre}: ${TEXTO_ANOMALIA[codigo] ?? codigo}${impacto === null ? "" : ` Su stock vale hoy ${pesos(impacto)} con esa conversión.`}`,
              correccion: CORRECCION_CONVERSION[codigo] ?? CORRECCION_CONVERSION_GENERAL,
              estado: ESTADO_ANOMALIA.PENDIENTE,
            },
            U
          )
        );
      }
    }
  }
  return out;
}

/**
 * UN CONTEO FÍSICO ES LA VERDAD DEL ESTANTE: nunca es el error. Si hay un
 * error, está en lo que hizo que el sistema dijera otra cosa antes. Por eso un
 * conteo del Control de stock (AJUSTE_POR_CONTROL) no es un "ajuste excesivo":
 * es una diferencia de inventario, baja y resuelta —el conteo ya dejó el stock
 * bien—, con los pesos como información. La única excepción es el saldo que
 * dejó con forma de carga sin coma o unidad equivocada: ahí se revisa si el
 * conteo se cargó bien, y recién ahí deshacer_conteo es una opción.
 */
const esConteo = (m) => m.origen === ORIGEN_STOCK.AJUSTE_POR_CONTROL;

async function diferenciasDeInventario(ctx) {
  return ajustesExcesivos(ctx, { conteos: true });
}

async function ajustesExcesivos(ctx, { conteos = false } = {}) {
  const U = ctx.umbrales;
  const out = [];
  for (const u of ctx.ubicaciones) {
    const cadenas = new Map((await ctx.motor(u)).cadenas.map((c) => [c.productoLocalId, c]));
    const inc = await incidentes(ctx, u);
    const inflados = await correccionesDeInflado(ctx, u);
    const inflaron = await entradasDeInflado(ctx, u);
    // La corrección de un inflado con su entrada hallada es parte del incidente
    // de esa entrada, y la entrada sale por ahí (entradasQueInflaron).
    const ajustes = inc.ajustes.filter((m) => !inflaron.has(m.id));
    const propios = ajustes.filter((m) => esConteo(m) === conteos && !inc.esCorreccion.has(m.id) && !inc.cierraNegativo.has(m.id) && !inflados.get(m.id)?.entrada);
    const hist = await historialDeMovimientos(ctx, u, propios);
    // El que corrige a otro, o cierra un negativo, es parte de ese incidente.
    for (const m of propios) {
      const c = cadenas.get(m.productoLocalId);
      const unidad = unidadDe(c?.valor?.unidadFisica);
      const delta = deMilesimas(m.delta);
      const bruto = aPesos(m.efecto);
      const rev = inc.corregido.get(m.id) ?? null;
      const impacto = rev ? await impactoNeto(ctx, u, m, rev) : bruto;
      const abierto = rev !== null && quedaSinCompensar(U, m.delta, rev, impacto);
      const coma = cargaSinComa({ posterior: deMilesimas(m.posterior), delta }, hist.get(m.id));
      const textoComa = coma
        ? ` Posible carga sin coma o con unidad equivocada: ${coma.que === "saldo" ? "el saldo que dejó" : "lo que movió"} (${cantidad(coma.valor)} ${unidad}) dividido por ${cantidad(coma.factor)} ` +
          `serían ${cantidad(coma.seria)} ${unidad}, que sí está en la escala de este producto (hasta ${cantidad(coma.escala)} ${unidad} en sus movimientos anteriores).`
        : "";
      // Bajó un stock inflado y no se halló en la historia valorizable la
      // entrada que lo infló: no se inventa la causa. Gravedad media, resuelta.
      const inflado = inflados.get(m.id) ?? null;
      const textoInflado = inflado
        ? ` Es una corrección de stock inflado de origen desconocido: tenía ${cantidad(deMilesimas(m.anterior))} ${unidad} cuando lo habitual de este producto es mover ${cantidad(inflado.h.mediana)} ${unidad} (mediana), ` +
          (inflado.entradaAnterior
            ? `y la entrada más grande que lo explica (${inflado.entradaAnterior.origen}${inflado.entradaAnterior.origenRef ? ` ${inflado.entradaAnterior.origenRef}` : ""} del ${inflado.entradaAnterior.dia}) es anterior a la historia valorizable${inflado.desde ? ` (desde el ${inflado.desde})` : ""}.`
            : "y en el libro no hay ninguna entrada que lo explique: ya estaba así desde el estado inicial.") +
          " El ajuste dejó el stock bien."
        : "";
      // El conteo: diferencia de inventario. A revisar solo con forma de carga
      // sin coma; si no, la diferencia es real y el conteo ya la dejó bien.
      const conteo = esConteo(m);
      const aRevisar = conteo && coma !== null;
      const gravedadDelConteo = aRevisar || inflado ? GRAVEDAD.MEDIA : GRAVEDAD.BAJA;
      const textoConteo = !conteo || abierto
        ? ""
        : aRevisar
          ? " Revisá si el conteo se cargó bien: el saldo que dejó no está en la escala de este producto."
          : inflado
            ? ""
            : " Es una diferencia de inventario: el conteo es lo que había en el estante y ya dejó el stock bien. Si hubo un error, está en lo que hizo que el sistema dijera otra cosa antes.";
      const correccionDelConteo = aRevisar
        ? {
            herramienta: "deshacer_conteo",
            texto: `Revisá si el conteo${m.origenRef ? ` ${m.origenRef}` : ""} se cargó bien. Si se cargó mal (sin coma o en otra unidad), previsualizar_deshacer_conteo y deshacer_conteo, y volver a contar. Si estuvo bien, no hay nada que corregir.`,
          }
        : {
            herramienta: null,
            texto: "Nada que corregir: el conteo es la verdad del estante y ya dejó el stock bien. Para saber qué hizo que el sistema dijera otra cosa antes, consultar_auditoria_stock del producto.",
          };
      out.push(
        anomalia(
          {
            tipo: conteo ? TIPO_STOCK.DIFERENCIA_INVENTARIO : TIPO_STOCK.AJUSTE_EXCESIVO,
            familia: FAMILIA.STOCK,
            clase: CLASE.EVENTO,
            comprobada: false,
            ...(abierto ? {} : conteo ? { gravedad: gravedadDelConteo } : inflado ? { gravedad: GRAVEDAD.MEDIA } : {}),
            ubicacion: ubicacionDe(u),
            producto: productoDeCadena(c),
            fecha: m.instante,
            usuario: USUARIO_SIN_DATO_LIBRO,
            esperado: { unidad, impactoMaximoEsperado: U.ajusteImpactoMinimo },
            registrado: { unidad, cantidad: delta, antes: deMilesimas(m.anterior), despues: deMilesimas(m.posterior), costoDelDia: m.costo },
            impacto,
            ...(rev ? { notaImpacto: notaDelNeto(m) } : conteo ? { notaImpacto: "Informativo: lo que decía el sistema contra lo que se contó, a costo. No es una pérdida que el conteo haya causado." } : {}),
            evidencia: {
              ...(conteo ? { diferenciaDeInventario: true } : {}),
              ...(coma ? { posibleCargaSinComa: { ...coma, texto: textoComa.trim() } } : {}),
              ...(rev ? { corregidoCon: evidenciaDelCorrector(rev), impactoBruto: bruto } : {}),
              ...(inflado
                ? {
                    correccionDeStockInflado: {
                      origen: "desconocido",
                      medianaDeSusMovimientos: inflado.h.mediana,
                      ...(inflado.entradaAnterior ? { entradaAnteriorALaHistoria: evidenciaDelCorrector(inflado.entradaAnterior), historiaValorizableDesde: inflado.desde } : { sinEntradaEnElLibro: true }),
                    },
                  }
                : {}),
            },
            origen: origenDelMovimiento(m),
            explicacion:
              `${c?.identidad?.nombre ?? "El producto"} en ${u.nombre}: el ${m.dia} un ${m.origen === "AJUSTE_POR_CONTROL" ? "conteo" : "ajuste"} lo llevó de ${cantidad(deMilesimas(m.anterior))} a ${cantidad(deMilesimas(m.posterior))} ${unidad}, ${pesos(bruto)} en el valor del stock.` +
              textoComa +
              textoConteo +
              textoInflado +
              (abierto ? textoSinCompensar(m.delta, rev, unidad, impacto) : rev ? textoCorregido(rev, unidad, impacto) : ""),
            correccion: abierto
              ? correccionDelMovimiento(rev.origen, rev.origenRef)
              : conteo
              ? correccionDelConteo
              : inflado
                ? { herramienta: null, texto: "Nada que corregir: el ajuste dejó el stock bien. Si se quiere saber de dónde vino el inflado, consultar_auditoria_stock del producto." }
                : correccionDelMovimiento(m.origen, m.origenRef),
            estado: abierto ? ESTADO_ANOMALIA.PENDIENTE : conteo ? (aRevisar && !rev ? ESTADO_ANOMALIA.PENDIENTE : ESTADO_ANOMALIA.RESUELTA) : rev || inflado ? ESTADO_ANOMALIA.RESUELTA : ESTADO_ANOMALIA.PENDIENTE,
          },
          U
        )
      );
    }
    out.push(...(await entradasQueInflaron(ctx, u, conteos ? TIPO_STOCK.DIFERENCIA_INVENTARIO : TIPO_STOCK.AJUSTE_EXCESIVO)));
  }
  return out;
}

/**
 * Las diferencias entre el stock y su libro son las del chequeo `stock_vs_libro`
 * de ejecutar_chequeos_salud, tal cual: el contexto trae sus registros
 * (`registrosDeChequeo`), no se escribe otra consulta.
 */
async function distintosDelLibro(ctx) {
  const U = ctx.umbrales;
  const ids = new Set(ctx.ubicaciones.map((u) => u.id));
  const registros = (await ctx.registrosDeChequeo("stock_vs_libro")).filter((r) => ids.has(r.ubicacionId));
  const out = [];
  for (const r of registros) {
    const u = ctx.ubicaciones.find((x) => x.id === r.ubicacionId);
    out.push(
      anomalia(
        {
          tipo: TIPO_STOCK.CONTRA_EL_LIBRO,
          familia: FAMILIA.STOCK,
          clase: CLASE.ESTADO,
          comprobada: true,
          gravedad: GRAVEDAD.ALTA,
          ubicacion: ubicacionDe(u),
          producto: { id: r.productoId ?? null, productoLocalId: null, nombre: null },
          fecha: null,
          usuario: { sinDato: true, motivo: "Es una diferencia entre dos tablas, no la operación de alguien." },
          esperado: { stock: "el último saldo de su cadena en el libro de stock" },
          registrado: { regla: r.regla, detalle: r.detalle },
          impacto: null,
          impactoSinDato: "La diferencia es de cantidades entre el stock y su libro: no se valoriza.",
          evidencia: { stockLocalId: r.stockLocalId, chequeo: "stock_vs_libro" },
          origen: { clave: `stock-local:${r.stockLocalId}:${r.regla}`, tipo: "fila de stock", stockLocalId: r.stockLocalId },
          explicacion: `En ${u.nombre}, el stock del producto ${r.productoId ?? "?"} no es lo que dice su libro (${r.regla}). Lo escribe la base con un trigger: es un defecto, no un dato para corregir a mano.`,
          correccion: { herramienta: null, texto: "Ninguna herramienta del chat: avisar con este ejemplo; el detalle completo lo da scripts/verificar-libro-stock.mjs." },
          estado: ESTADO_ANOMALIA.PENDIENTE,
        },
        U
      )
    );
  }
  return out;
}

export const DETECTORES_STOCK = Object.freeze([
  {
    tipo: TIPO_STOCK.MOVIMIENTO_DESPROPORCIONADO,
    familia: FAMILIA.STOCK,
    descripcion: "Un movimiento del libro de stock fuera de escala para ese producto en esa ubicación (muchas veces la mediana de sus movimientos anteriores), con su impacto en pesos.",
    reutiliza: "Libro de stock (movimientos y su historial) y el motor del Valor del Stock (efecto en pesos de cada movimiento, el de ¿Por qué cambió?).",
    resuelve: "Según el origen: anular_recepcion, anular_venta, cancelar_transferencia o contar_stock.",
    detectar: movimientosDesproporcionados,
  },
  {
    tipo: TIPO_STOCK.SOBRE_MAXIMO,
    familia: FAMILIA.STOCK,
    descripcion: "Stock por encima del máximo configurado para el producto en la ubicación.",
    reutiliza: "Los límites de StockLocal (los de configurar_limites_stock) y el costo de hoy del motor del Valor del Stock.",
    resuelve: "configurar_limites_stock si el máximo quedó viejo.",
    detectar: sobreElMaximo,
  },
  {
    tipo: TIPO_STOCK.NEGATIVO,
    familia: FAMILIA.STOCK,
    descripcion: "Stock negativo grande en pesos o que dura muchos días. El negativo chico de un local no es anomalía: vender sin stock está permitido.",
    reutiliza: "Libro de stock (el movimiento que lo dejó negativo y cuándo volvió) y el costo de cada día del motor del Valor del Stock.",
    resuelve: "Cargar la entrada que falta o contar_stock.",
    detectar: negativosSignificativos,
  },
  {
    tipo: TIPO_STOCK.CONVERSION,
    familia: FAMILIA.STOCK,
    descripcion: "Error de conversión unidad / bulto / pieza / kilo en la ficha: el que ya marca la auditoría del stock.",
    reutiliza: "Las anomalías de conversión del motor del Valor del Stock (las mismas de consultar_auditoria_stock).",
    resuelve: "cambiar_presentacion.",
    detectar: erroresDeConversion,
  },
  {
    tipo: TIPO_STOCK.AJUSTE_EXCESIVO,
    familia: FAMILIA.STOCK,
    descripcion: "Un ajuste manual con impacto en pesos excesivo. Los conteos del Control de stock no van acá: son diferencias de inventario.",
    reutiliza: "Libro de stock y el efecto en pesos de cada movimiento del motor del Valor del Stock (la causa Ajustes de ¿Por qué cambió?).",
    resuelve: "contar_stock.",
    detectar: (ctx) => ajustesExcesivos(ctx),
  },
  {
    tipo: TIPO_STOCK.DIFERENCIA_INVENTARIO,
    familia: FAMILIA.STOCK,
    descripcion:
      "Un conteo del Control de stock con una diferencia grande en pesos. El conteo es la verdad del estante: sale baja y resuelta, salvo que el saldo que dejó parezca una carga sin coma o en otra unidad (media, a revisar).",
    reutiliza: "Libro de stock y el efecto en pesos de cada movimiento del motor del Valor del Stock (la causa Ajustes de ¿Por qué cambió?).",
    resuelve: "Nada que corregir; deshacer_conteo solo si el saldo parece una carga sin coma.",
    detectar: diferenciasDeInventario,
  },
  {
    tipo: TIPO_STOCK.CONTRA_EL_LIBRO,
    familia: FAMILIA.STOCK,
    // Ya es un chequeo de ejecutar_chequeos_salud: no se agrega otro.
    chequeo: "stock_vs_libro",
    descripcion: "El stock actual distinto de la suma de su libro de movimientos.",
    reutiliza: "El chequeo stock_vs_libro de ejecutar_chequeos_salud, tal cual (las reglas del verificador del libro).",
    resuelve: "Ninguna herramienta: es un defecto, se avisa.",
    detectar: distintosDelLibro,
  },
]);
