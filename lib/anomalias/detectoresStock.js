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

/** Un movimiento en unidades, como evidencia: cuál es y de dónde a dónde llevó el stock. */
const evidenciaDelMovimiento = (k) => ({
  movimientoId: k.id,
  origen: k.origen,
  comprobante: k.origenRef,
  instante: k.instante,
  dia: k.dia,
  antes: k.anterior,
  despues: k.posterior,
});

const esAjuste = (m) => categoriaDelOrigen(m.origen) === CATEGORIA.AJUSTES;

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
    (m) => !esAjuste(m) && (m.efecto === null || Math.abs(aPesos(m.efecto)) >= U.movimientoImpactoMinimo)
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
  const ajustes = movs.filter((m) => esAjuste(m) && m.efecto !== null && Math.abs(aPesos(m.efecto)) >= U.ajusteImpactoMinimo);
  return { desproporcionados, ajustes };
}

/** Los anómalos del período. Una vez por ubicación. */
export function movimientosAnomalos(ctx, u) {
  return ctx.una(`anomalos|${u.id}`, async () => anomalosEntre(ctx, u, await ctx.movimientos(u)));
}

/** Los movimientos de unos productos de afuera del período, tal cual están en el libro: sin costo ni efecto. */
async function deAfueraSinValor(ctx, u, productos) {
  const { desdeValorizado, hastaValorizado } = (await ctx.motor(u)).alcance ?? {};
  if (!desdeValorizado || !productos.size) return { previos: [], posteriores: [] };
  const filas = await ctx.db.$queryRaw`
    SELECT m."id", m."productoLocalId", m."productoBaseId", m."tipo"::text AS "tipo", m."origen", m."origenRef",
           m."cantidadAnterior"::text AS "cantidadAnterior", m."cantidadPosterior"::text AS "cantidadPosterior",
           to_char(m."instante", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "instante", to_char(m."dia", 'YYYY-MM-DD') AS "dia"
    FROM ${movimientosConOrigenResuelto()} m
    WHERE m."localId" = ${u.id} AND m."productoLocalId" = ANY(${[...productos]}::int[])
      AND (m."dia" < ${desdeValorizado}::date OR m."dia" > ${hastaValorizado}::date)
      AND m."tipo"::text <> 'ESTADO_INICIAL' AND coalesce(m."cantidadPosterior", 0) <> coalesce(m."cantidadAnterior", 0)`;
  const movs = filas.map((f) => movimientoDeLaFila(f, SIN_VALOR));
  return { previos: movs.filter((m) => m.dia < desdeValorizado), posteriores: movs.filter((m) => m.dia > hastaValorizado) };
}

const enOrden = (a, b) => new Date(a.instante) - new Date(b.instante) || a.id - b.id;

/** Lo que movió un corrector, en milésimas como los movimientos del libro. */
const deltaDelCorrector = (k) => Math.round((k.posterior - k.anterior) * 1000);

/** El costo y el efecto de un corrector, al costo de SU día, caiga donde caiga. */
const valorDelCorrector = (ctx, u, m, k) =>
  ctx.valorDelMovimiento(u, { id: k.id, productoLocalId: m.productoLocalId, dia: k.dia, delta: deltaDelCorrector(k) });

/** Un movimiento del libro (en milésimas) con la forma de un corrector (en unidades). */
const enUnidades = (m) => ({ id: m.id, origen: m.origen, origenRef: m.origenRef ?? null, instante: m.instante, dia: m.dia, anterior: deMilesimas(m.anterior), posterior: deMilesimas(m.posterior) });

/** ¿Baja un stock de más de cero a cero o apenas más? */
const bajaACasiNada = (U, m) => m.delta < 0 && m.anterior > 0 && m.posterior >= 0 && m.posterior <= (1 - U.fraccionQueLoRevierte) * Math.abs(m.delta);

/**
 * ¿ESTE MOVIMIENTO SACÓ UN STOCK INFLADO? Baja a casi nada, con historial
 * suficiente, un saldo fuera de la escala del producto
 * (`movimientoVecesLaMediana` veces la mediana de sus movimientos). `saldo`, en
 * milésimas, es el stock que se mira: el que tenía o, si el movimiento además
 * corrige errores, el que quedaba sin contarlos. Sin historial no se puede
 * decir que estuviera inflado.
 */
const sacoUnInflado = (U, m, h, saldo = m.anterior) =>
  bajaACasiNada(U, m) && Boolean(h) && h.n >= U.movimientoMinimoDeHistorial && h.mediana > 0 && deMilesimas(saldo) >= U.movimientoVecesLaMediana * h.mediana;

/** ¿Lo que queda sin compensar pasa de lo que se le perdona a una corrección? En milésimas; el margen es por los decimales de 1 − 0,8. */
const pasaDeLoPerdonado = (U, debia, resto) => Math.abs(resto) > (1 - U.fraccionQueLoRevierte) * Math.abs(debia) + 1e-6;

/**
 * De unos productos, los que tienen algo AFUERA del período que puede cambiar
 * lo que se informa adentro:
 *   · un movimiento de antes, o un anómalo del período, cuyo corrector cae del
 *     otro lado de un borde: entre los dos puede haber más errores del grupo;
 *   · una corrección manual que se pasó: lo que sobró lo pudo arreglar otro
 *     movimiento, y uno de los dos está adentro y el otro no;
 *   · un ajuste que puede ser la corrección de un inflado.
 * Los de antes no cuentan si con el historial ya se sabe que no son anómalos.
 * Se decide sin costos: valorizar los días de afuera es otra corrida del motor,
 * y casi siempre no hace falta.
 */
async function productosConAfuera(ctx, u, { previos, posteriores, delPeriodo }) {
  const U = ctx.umbrales;
  const { desdeValorizado, hastaValorizado } = (await ctx.motor(u)).alcance;
  const corrige = (m) => ORIGENES_QUE_CORRIGEN.includes(m.origen);
  const corrigenAdentro = new Set((await ctx.movimientos(u)).filter(corrige).map((m) => m.productoLocalId));
  const corrigenDespues = new Set(posteriores.filter(corrige).map((m) => m.productoLocalId));
  const anomalos = [...delPeriodo.desproporcionados.map((d) => d.m), ...delPeriodo.ajustes];
  const halla = await correctores(ctx, u, [...previos, ...anomalos]);
  const sePaso = (m, k) => k.origen === ORIGEN_STOCK.AJUSTE_MANUAL && Math.sign(m.delta + deltaDelCorrector(k)) !== Math.sign(m.delta) && pasaDeLoPerdonado(U, m.delta, m.delta + deltaDelCorrector(k));
  const deAntes = previos.filter((m) => {
    const k = halla.get(m.id);
    return k && (k.dia >= desdeValorizado || (sePaso(m, k) && corrigenAdentro.has(m.productoLocalId)));
  });
  const deAdentro = anomalos.filter((m) => {
    const k = halla.get(m.id);
    return k && (k.dia > hastaValorizado || (sePaso(m, k) && corrigenDespues.has(m.productoLocalId)));
  });
  const entraron = new Set(anomalos.filter((m) => m.delta > 0).map((m) => m.productoLocalId));
  const bajan = [...delPeriodo.ajustes, ...posteriores.filter((m) => esAjuste(m) && entraron.has(m.productoLocalId))].filter((m) => bajaACasiNada(U, m));
  const hist = await historialDeMovimientos(ctx, u, [...deAntes.filter((m) => !esAjuste(m)), ...bajan]);
  return new Set(
    [
      ...deAntes.filter((m) => esAjuste(m) || (vecesSuEscala(U, m, hist.get(m.id)) ?? Infinity) >= U.movimientoVecesLaMediana),
      ...deAdentro,
      ...bajan.filter((m) => sacoUnInflado(U, m, hist.get(m.id))),
    ].map((m) => m.productoLocalId)
  );
}

/**
 * Los movimientos de los productos que en el período tienen algún anómalo o
 * algún movimiento de un origen que corrige, valorizados cada uno al costo de
 * su día. Los que tienen algo afuera que importe (`productosConAfuera`) van con
 * el libro entero, para que un incidente sea el mismo en cualquier rango; los
 * demás, solo con lo del período. El que no tiene costo ese día (es anterior a
 * la historia valorizable, por ejemplo) y tiene quién lo corrija va al costo
 * del día de la corrección, marcado `costoDeLaCorreccion`.
 */
async function movimientosDelLibro(ctx, u, delPeriodo) {
  const adentro = await ctx.movimientos(u);
  const corrigen = adentro.filter((m) => ORIGENES_QUE_CORRIGEN.includes(m.origen));
  const productos = new Set([...delPeriodo.desproporcionados.map((d) => d.m), ...delPeriodo.ajustes, ...corrigen].map((m) => m.productoLocalId));
  if (!productos.size) return [];
  const { primerDia } = (await ctx.motor(u)).alcance;
  const { previos, posteriores } = await deAfueraSinValor(ctx, u, productos);
  const conAfuera = await productosConAfuera(ctx, u, { previos, posteriores, delPeriodo });
  const deEsos = (movs) => new Set(movs.map((m) => m.productoLocalId).filter((p) => conAfuera.has(p)));
  const movs = [
    ...previos.filter((m) => m.dia < primerDia && conAfuera.has(m.productoLocalId)),
    ...(await ctx.movimientosDeAfuera(u, "antes", deEsos(previos))),
    ...adentro.filter((m) => productos.has(m.productoLocalId)),
    ...(await ctx.movimientosDeAfuera(u, "despues", deEsos(posteriores))),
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
 * UNA "CORRECCIÓN" MANUAL QUE NO CORRIGE. Un ajuste manual que deja sin
 * compensar más de lo que se le perdona (1 − `fraccionQueLoRevierte` de lo que
 * tenía que corregir: la suma del grupo) y por `ajusteImpactoMinimo` o más en
 * pesos: el incidente es uno solo, pero sigue pendiente por el neto. Si no, un
 * error de +200 taparía un ajuste de −2.000. Un conteo es la verdad del
 * estante: resuelve siempre.
 */
function quedaSinCompensar(U, debia, k, neto) {
  if (k.origen !== ORIGEN_STOCK.AJUSTE_MANUAL || neto === null || Math.abs(neto) < U.ajusteImpactoMinimo) return false;
  return pasaDeLoPerdonado(U, debia, debia + deltaDelCorrector(k));
}

/**
 * CÓMO TERMINA UN INCIDENTE: los errores, el corrector que los cierra y en qué
 * queda. Si el corrector manual se pasó, igual queda resuelto cuando:
 *   · lo que sacó de más era un stock que ya venía inflado (`sacoUnInflado`
 *     sobre lo que había sin contar los errores); o
 *   · lo que sobró ya lo corrigió un movimiento posterior, con la misma regla
 *     de `correctores`: pasa a ser parte del incidente y, si a su vez es manual
 *     y no cierra, se lo mira igual.
 * `tomado(id)` dice si un movimiento ya es de otro incidente. Devuelve
 * { errores, correcciones, bruto, neto, abierto, debia, resto, inflado }: lo que
 * tenía que corregir el último corrector y lo que quedó, en milésimas; los
 * pesos, la suma de cada movimiento al costo de su día.
 */
async function cerrarIncidente(ctx, u, errores, corrector, tomado) {
  const U = ctx.umbrales;
  const { productoLocalId } = errores[0];
  const sumar = (a, efecto) => (a === null || efecto === null ? null : a + aPesos(efecto));
  const bruto = errores.reduce((a, m) => sumar(a, m.efecto), 0);
  const correcciones = [];
  let k = corrector;
  let neto = bruto;
  let debia = 0;
  let resto = errores.reduce((a, m) => a + m.delta, 0);
  const fin = (abierto, inflado = false) => ({ errores, correcciones, bruto, neto, abierto, debia, resto, inflado });
  for (;;) {
    correcciones.push(k);
    debia = resto;
    resto += deltaDelCorrector(k);
    neto = sumar(neto, (await valorDelCorrector(ctx, u, errores[0], k)).efecto);
    if (!quedaSinCompensar(U, debia, k, neto)) return fin(false);
    // Se quedó corta.
    if (Math.sign(resto) === Math.sign(debia)) return fin(true);
    const m = { id: k.id, productoLocalId, instante: k.instante, anterior: Math.round(k.anterior * 1000), posterior: Math.round(k.posterior * 1000), delta: deltaDelCorrector(k) };
    if (sacoUnInflado(U, m, (await historialDeMovimientos(ctx, u, [m])).get(m.id), m.anterior - debia)) return fin(false, true);
    const siguiente = (await correctores(ctx, u, [{ ...m, delta: resto }])).get(m.id);
    if (!siguiente || tomado(siguiente.id)) return fin(true);
    k = siguiente;
  }
}

/** Todos los movimientos de un incidente: los errores y las correcciones. */
const partesDe = (i) => [...i.errores, ...i.correcciones];

/**
 * LOS INCIDENTES: uno o varios movimientos anómalos y lo que los corrigió son
 * UNA anomalía, no varias. El corrector (un ajuste, un conteo o una anulación
 * que devuelve el stock a su escala) deja de ser anomalía propia; el primer
 * error lleva a los demás y al corrector en la evidencia, y el impacto NETO: lo
 * que quedó sin compensar entre todos. Cómo queda lo decide `cerrarIncidente`.
 *
 * UN CORRECTOR CIERRA UN GRUPO (2026-12-23). Es el del primer error, y se lleva
 * además los otros ajustes anómalos del mismo signo que quedaron en el medio y
 * que nadie corrigió antes, en orden y solo si sumar cada uno acerca a cero lo
 * que queda sin compensar. En Mini unidas se cargó cuatro veces el mismo
 * ingreso y se volvió atrás con un solo ajuste: emparejando de a uno, tres
 * quedaban pendientes para siempre y el primero salía como corregido de más.
 * Con +400, +300 y −400, el +300 no entra: sigue pendiente.
 *
 * LOS INCIDENTES NO DEPENDEN DEL RANGO (2026-12-22). Se arman con el libro
 * entero de los productos que lo necesitan (`movimientosDelLibro`), no con los
 * movimientos del período: una corrección cuyo error quedaba antes salía como
 * un ajuste excesivo pendiente (Bahía lomito de atún: el conteo 6 del 15/12 y
 * el ajuste 17965 del 16/12). Se arman del más viejo al más nuevo: quien ya es
 * parte de uno no es además el error de otro.
 *
 * También cuenta como corrección el ajuste o conteo que CIERRA un negativo
 * —lo lleva de menos de cero a cero o apenas más—: es el final del episodio de
 * negativo, no otro exceso ni un error que haya que corregir.
 *
 * Devuelve `parteDe` (id de un movimiento → su incidente), `cierraNegativo` (id
 * de los cierres), `ajustesDelLibro` (los ajustes anómalos de esos productos),
 * `abrio` (producto → el movimiento que abrió el negativo con el que empezó el
 * período) y lo que se informa en el período: `desproporcionados` y `ajustes`,
 * los anómalos sueltos que cayeron adentro y el primer error de cada incidente
 * con algún movimiento adentro.
 */
function incidentes(ctx, u) {
  return ctx.una(`incidentes|${u.id}`, async () => {
    const U = ctx.umbrales;
    const delPeriodo = await movimientosAnomalos(ctx, u);
    const libro = await movimientosDelLibro(ctx, u, delPeriodo);
    // Los del período ya están clasificados: solo se miran los de afuera y los
    // que recién ahora tienen un valor (movimientosDelLibro los devuelve en otro
    // objeto).
    const sinCambios = new Set(await ctx.movimientos(u));
    const yaVistos = new Set(libro.filter((m) => sinCambios.has(m)));
    const nuevos = await anomalosEntre(ctx, u, libro.filter((m) => !yaVistos.has(m)));
    const desproporcionados = [...nuevos.desproporcionados, ...delPeriodo.desproporcionados.filter(({ m }) => yaVistos.has(m))].sort((a, b) => enOrden(a.m, b.m));
    const ajustes = [...nuevos.ajustes, ...delPeriodo.ajustes.filter((m) => yaVistos.has(m))].sort(enOrden);
    const cierraNegativo = new Set();
    for (const m of libro) {
      if (!ORIGENES_QUE_CORRIGEN.includes(m.origen) || !(m.anterior < 0) || m.posterior < 0) continue;
      if (m.posterior <= (1 - U.fraccionQueLoRevierte) * Math.abs(m.delta)) cierraNegativo.add(m.id);
    }
    const anomalos = [...desproporcionados.map((d) => d.m), ...ajustes].filter((m) => !cierraNegativo.has(m.id)).sort(enOrden);
    const halla = await correctores(ctx, u, anomalos);
    // La venta de un combo mal cargado es del incidente del combo: no se lleva
    // a los ajustes que siguen.
    const delCombo = await ventasDeCombosEntre(ctx, u, desproporcionados.map(({ m }) => m));
    const parteDe = new Map();
    const tomado = (id) => parteDe.has(id);
    for (const m of anomalos) {
      // El que ya es parte de uno anterior no abre otro.
      if (tomado(m.id)) continue;
      const k = halla.get(m.id);
      if (!k || tomado(k.id)) continue;
      const errores = [m];
      let resto = m.delta + deltaDelCorrector(k);
      for (const e of delCombo.has(m.id) ? [] : anomalos) {
        if (e.productoLocalId !== m.productoLocalId || !esAjuste(e) || Math.sign(e.delta) !== Math.sign(m.delta)) continue;
        if (enOrden(e, m) <= 0 || enOrden(e, k) >= 0 || tomado(e.id)) continue;
        // Ya lo corrigió otro antes que este corrector.
        const suyo = halla.get(e.id);
        if (suyo && !tomado(suyo.id) && enOrden(suyo, k) < 0) continue;
        if (Math.abs(resto + e.delta) >= Math.abs(resto)) continue;
        errores.push(e);
        resto += e.delta;
      }
      const i = await cerrarIncidente(ctx, u, errores, k, (id) => tomado(id) || errores.some((e) => e.id === id));
      for (const x of partesDe(i)) parteDe.set(x.id, i);
    }
    const adentro = await enElPeriodo(ctx, u);
    const abrio = new Map();
    const { desdeValorizado } = (await ctx.motor(u)).alcance ?? {};
    for (const m of libro) if (m.dia < desdeValorizado && m.anterior >= 0 && m.posterior < 0) abrio.set(m.productoLocalId, m);
    const seInforma = (m) => {
      const i = parteDe.get(m.id);
      return i ? i.errores[0].id === m.id && partesDe(i).some(adentro) : adentro(m) && !cierraNegativo.has(m.id);
    };
    return {
      parteDe,
      cierraNegativo,
      ajustesDelLibro: ajustes,
      abrio,
      desproporcionados: desproporcionados.filter(({ m }) => seInforma(m)),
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
 * Es corrección de un inflado si `sacoUnInflado` y no es parte de un incidente
 * ya hallado. Sin historial no se puede decir que estuviera inflado: sigue
 * siendo un ajuste, como antes.
 *
 * La entrada es la más grande de las positivas ANTERIORES de ese producto en el
 * libro entero, si es desproporcionada con la misma regla. Si cae en la historia
 * valorizable, el incidente es ella; si es anterior, o no hay ninguna (el stock
 * vino así del estado inicial), es una corrección de origen desconocido.
 *
 * Una entrada tiene UNA corrección: si ya la corrigió otro ajuste, o ella misma
 * es parte de otro incidente, el de ahora es un ajuste como cualquiera. Por eso
 * se miran los ajustes de todo el libro y no solo los del período.
 *
 * Devuelve `porAjuste` (id del ajuste → { m, entrada | null, h }) y `parteDe`
 * (id → el incidente de la entrada, para los movimientos de los que la tienen).
 */
function correccionesDeInflado(ctx, u) {
  return ctx.una(`inflados|${u.id}`, async () => {
    const U = ctx.umbrales;
    const inc = await incidentes(ctx, u);
    const porAjuste = new Map();
    const parteDe = new Map();
    const bajan = inc.ajustesDelLibro.filter((m) => !inc.parteDe.has(m.id) && !inc.cierraNegativo.has(m.id) && bajaACasiNada(U, m));
    const hist = await historialDeMovimientos(ctx, u, bajan);
    const inflados = bajan.filter((m) => sacoUnInflado(U, m, hist.get(m.id)));
    if (!inflados.length) return { porAjuste, parteDe };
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
    const tomado = (id) => inc.parteDe.has(id) || parteDe.has(id);
    for (const m of inflados.sort(enOrden)) {
      const h = hist.get(m.id);
      const e = entradas.get(m.id) ?? null;
      const desproporcionada = e && e.posterior - e.anterior >= U.movimientoVecesLaMediana * h.mediana;
      const valorizable = e && desde !== null && e.dia >= desde;
      if (desproporcionada && tomado(e.id)) continue;
      const entrada = desproporcionada && valorizable ? e : null;
      porAjuste.set(m.id, { m, entrada, entradaAnterior: desproporcionada && !valorizable ? e : null, h, desde });
      if (!desproporcionada) continue;
      const error = { ...e, productoLocalId: m.productoLocalId, delta: Math.round((e.posterior - e.anterior) * 1000) };
      const propio = await ctx.valorDelMovimiento(u, error);
      const valor = propio.efecto !== null || m.costo === null ? propio : { costo: m.costo, efecto: valorEnCentavos(error.delta, m.costo), costoDeLaCorreccion: true };
      // Una entrada anterior a la historia valorizable no se informa, pero ya
      // tiene su corrección.
      if (!entrada) parteDe.set(e.id, null);
      else {
        const i = await cerrarIncidente(ctx, u, [{ ...error, ...valor }], enUnidades(m), tomado);
        for (const x of partesDe(i)) parteDe.set(x.id, i);
      }
    }
    return { porAjuste, parteDe };
  });
}

const NOTA_NETO = "Neto: lo que quedó sin compensar entre el movimiento y el que lo corrigió. El bruto está en la evidencia.";
const notaDelNeto = (i) =>
  i.errores.some((m) => m.costoDeLaCorreccion) ? `${NOTA_NETO} El día del movimiento no tiene un costo con que valorizarlo: va al costo del día de la corrección.` : NOTA_NETO;

/** Un movimiento en unidades, en una explicación: cuál es, cuándo y de dónde a dónde llevó el stock. */
const contado = (k, unidad) => `${k.origen}${k.origenRef ? ` ${k.origenRef}` : ""} el ${k.dia} (de ${cantidad(k.anterior)} a ${cantidad(k.posterior)} ${unidad})`;

/** El final de la explicación de un incidente: los otros errores, quién los corrigió y en qué quedó. */
function textoDelIncidente(i, unidad) {
  const otros = i.errores.slice(1);
  const siguieron = otros.length
    ? ` Le ${otros.length === 1 ? "siguió otro ajuste" : `siguieron otros ${otros.length} ajustes`} en el mismo sentido: ${otros.map((m) => contado(enUnidades(m), unidad)).join(", ")}; ` +
      `entre todos, ${cantidad(deMilesimas(i.errores.reduce((a, m) => a + m.delta, 0)))} ${unidad}${i.bruto === null ? "" : ` y ${pesos(i.bruto)}`}.`
    : "";
  const quienes = i.correcciones.map((k) => contado(k, unidad)).join(" y después ");
  const sobro = `${cantidad(Math.abs(deMilesimas(i.resto)))} ${unidad}`;
  if (i.abierto) {
    const como = Math.sign(i.resto) === Math.sign(i.debia) ? "quedó corta" : "se pasó";
    return `${siguieron} Lo quiso corregir ${quienes}, pero la corrección ${como} por ${sobro}: sigue pendiente, con ${pesos(i.neto)} netos sin compensar.`;
  }
  return (
    `${siguieron} Lo corrigió ${quienes}: queda resuelto, con ${i.neto === null ? "un neto sin dato" : `${pesos(i.neto)} netos`}.` +
    (i.inflado ? ` Los ${sobro} que sacó de más ya venían inflados de antes.` : "")
  );
}

/** Lo que un incidente suma a la evidencia de su primer error. */
const evidenciaDelIncidente = (i) => ({
  corregidoCon: evidenciaDelMovimiento(i.correcciones[0]),
  ...(i.correcciones.length > 1 ? { tambienCorregidoCon: i.correcciones.slice(1).map(evidenciaDelMovimiento) } : {}),
  ...(i.errores.length > 1 ? { otrosErrores: i.errores.slice(1).map((m) => evidenciaDelMovimiento(enUnidades(m))) } : {}),
  ...(i.inflado ? { sacoStockQueYaVeniaInflado: Math.abs(deMilesimas(i.resto)) } : {}),
  impactoBruto: i.bruto,
});

/** Qué hacer con un incidente que quedó pendiente: revisar su última corrección. */
const correccionDelIncidente = (i) => {
  const k = i.correcciones[i.correcciones.length - 1];
  return correccionDelMovimiento(k.origen, k.origenRef);
};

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
    const inflados = await correccionesDeInflado(ctx, u);
    const desproporcionados = inc.desproporcionados.filter(({ m }) => !inflados.parteDe.has(m.id));
    // Una causa, un incidente: lo que descontó la venta de un combo mal cargado
    // va adentro de la anomalía del combo (detectoresCostos, recetasDeCombo).
    const delCombo = await ventasDeCombosEntre(ctx, u, desproporcionados.map(({ m }) => m));
    for (const { m, h, razon, conHistorial } of desproporcionados.filter(({ m }) => !delCombo.has(m.id))) {
      const c = cadenas.get(m.productoLocalId);
      const unidad = unidadDe(c?.valor?.unidadFisica);
      const delta = deMilesimas(m.delta);
      const bruto = m.efecto === null ? null : aPesos(m.efecto);
      const rev = inc.parteDe.get(m.id) ?? null;
      const abierto = rev?.abierto === true;
      // Kilos con la escala de gramos: mil veces lo de siempre, y dividido por
      // mil entra en lo que este producto mueve.
      const gramos = c?.valor?.unidadFisica === "KG" && conHistorial && Math.abs(delta) / 1000 <= Math.max(h.mayor ?? 0, h.mediana * U.movimientoVecesLaMediana);
      const corr = abierto ? correccionDelIncidente(rev) : correccionDelMovimiento(m.origen, m.origenRef);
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
            impacto: rev ? rev.neto : bruto,
            impactoSinDato: "El producto no tenía costo ese día: no se sabe cuánto movió en pesos.",
            ...(rev ? { notaImpacto: notaDelNeto(rev) } : {}),
            evidencia: {
              ...(razon !== null ? { vecesLaMediana: Math.round(razon * 100) / 100 } : {}),
              ...(gramos ? { posibleCargaEnGramos: `Dividido por mil serían ${cantidad(delta / 1000)} kg, que sí está en la escala de este producto.` } : {}),
              ...(rev ? evidenciaDelIncidente(rev) : {}),
            },
            origen: origenDelMovimiento(m),
            explicacion:
              `${c?.identidad?.nombre ?? "El producto"} en ${u.nombre}: el ${m.dia} ${delta > 0 ? "entraron" : "salieron"} ${cantidad(Math.abs(delta))} ${unidad} de una vez ` +
              `(de ${cantidad(deMilesimas(m.anterior))} a ${cantidad(deMilesimas(m.posterior))}), por ${m.origen}${m.origenRef ? ` ${m.origenRef}` : ""}. ` +
              (conHistorial ? `Es ${veces(razon)} veces lo que mueve normalmente (mediana ${cantidad(h.mediana)} ${unidad}). ` : "No tiene historial suficiente para comparar. ") +
              (bruto === null ? "Sin costo ese día: no se sabe cuánto es en pesos." : `A costo del día son ${pesos(bruto)} en el valor del stock.`) +
              (gramos ? " Parece una cantidad en gramos cargada como kilos." : "") +
              (rev ? textoDelIncidente(rev, unidad) : ""),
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
  !esAjuste(m) ? TIPO_STOCK.MOVIMIENTO_DESPROPORCIONADO : esConteo(m) ? TIPO_STOCK.DIFERENCIA_INVENTARIO : TIPO_STOCK.AJUSTE_EXCESIVO;

/**
 * La entrada que infló un stock que después un ajuste bajó a casi nada: el
 * incidente es ella, con ese ajuste como corrección (`correccionesDeInflado`),
 * si alguno de sus movimientos cayó en el período. Con el tipo que tiene la entrada en
 * cualquier rango, y cada detector saca las del suyo.
 */
async function entradasQueInflaron(ctx, u, tipo) {
  const U = ctx.umbrales;
  const out = [];
  const cadenas = new Map((await ctx.motor(u)).cadenas.map((c) => [c.productoLocalId, c]));
  const adentro = await enElPeriodo(ctx, u);
  const { porAjuste, parteDe } = await correccionesDeInflado(ctx, u);
  for (const { m: k, entrada: e, h } of porAjuste.values()) {
    if (!e) continue;
    const i = parteDe.get(e.id);
    if (tipoDelMovimiento(e) !== tipo || !partesDe(i).some(adentro)) continue;
    const c = cadenas.get(k.productoLocalId);
    const unidad = unidadDe(c?.valor?.unidadFisica);
    const entro = e.posterior - e.anterior;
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
          registrado: { unidad, cantidad: entro, antes: e.anterior, despues: e.posterior, costoDelDia: i.errores[0].costo },
          impacto: i.neto,
          impactoSinDato: "El producto no tenía costo ni ese día ni el de la corrección: no se sabe cuánto es en pesos.",
          notaImpacto: notaDelNeto(i),
          evidencia: { inflóElStock: true, vecesLaMediana: Math.round((entro / h.mediana) * 100) / 100, ...evidenciaDelIncidente(i) },
          origen: origenDelMovimiento(e),
          explicacion:
            `${c?.identidad?.nombre ?? "El producto"} en ${u.nombre}: el ${e.dia} entraron ${cantidad(entro)} ${unidad} de una vez (de ${cantidad(e.anterior)} a ${cantidad(e.posterior)}), ` +
            `por ${e.origen}${e.origenRef ? ` ${e.origenRef}` : ""}: ${veces(entro / h.mediana)} veces lo que mueve normalmente (mediana ${cantidad(h.mediana)} ${unidad}). Esa entrada infló el stock.` +
            textoDelIncidente(i, unidad),
          correccion: i.abierto ? correccionDelIncidente(i) : correccionDelMovimiento(e.origen, e.origenRef),
          estado: i.abierto ? ESTADO_ANOMALIA.PENDIENTE : ESTADO_ANOMALIA.RESUELTA,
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
      // Lo abrió un movimiento de un incidente: es ese incidente, que ya sale una
      // vez, con su neto. El que lo abrió antes del período cuenta si el
      // incidente se informa en éste. Queda aparte solo el que abrió una
      // corrección dada por buena que terminó en negativo: nadie más lo cuenta.
      const abrio = e.cruce ?? inc.abrio.get(e.c.productoLocalId) ?? null;
      const suyo = abrio ? inc.parteDe.get(abrio.id) : null;
      if (suyo && partesDe(suyo).some(adentro) && (suyo.abierto || suyo.errores.some((x) => x.id === abrio.id) || suyo.correcciones[suyo.correcciones.length - 1].posterior >= 0)) continue;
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
        if (!e.crecio || inc.parteDe.has(e.crecio.id) || delCombo.has(e.crecio.id) || impactoCrecimiento === null || Math.abs(impactoCrecimiento) < U.negativoImpactoMinimo) {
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
    // La corrección de un inflado con su entrada hallada es parte del incidente
    // de esa entrada, que sale por entradasQueInflaron.
    const propios = inc.ajustes.filter((m) => esConteo(m) === conteos && !inflados.parteDe.has(m.id));
    const hist = await historialDeMovimientos(ctx, u, propios);
    for (const m of propios) {
      const c = cadenas.get(m.productoLocalId);
      const unidad = unidadDe(c?.valor?.unidadFisica);
      const delta = deMilesimas(m.delta);
      const bruto = aPesos(m.efecto);
      const rev = inc.parteDe.get(m.id) ?? null;
      const abierto = rev?.abierto === true;
      const coma = cargaSinComa({ posterior: deMilesimas(m.posterior), delta }, hist.get(m.id));
      const textoComa = coma
        ? ` Posible carga sin coma o con unidad equivocada: ${coma.que === "saldo" ? "el saldo que dejó" : "lo que movió"} (${cantidad(coma.valor)} ${unidad}) dividido por ${cantidad(coma.factor)} ` +
          `serían ${cantidad(coma.seria)} ${unidad}, que sí está en la escala de este producto (hasta ${cantidad(coma.escala)} ${unidad} en sus movimientos anteriores).`
        : "";
      // Bajó un stock inflado y no se halló en la historia valorizable la
      // entrada que lo infló: no se inventa la causa. Gravedad media, resuelta.
      const inflado = inflados.porAjuste.get(m.id) ?? null;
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
            impacto: rev ? rev.neto : bruto,
            ...(rev ? { notaImpacto: notaDelNeto(rev) } : conteo ? { notaImpacto: "Informativo: lo que decía el sistema contra lo que se contó, a costo. No es una pérdida que el conteo haya causado." } : {}),
            evidencia: {
              ...(conteo ? { diferenciaDeInventario: true } : {}),
              ...(coma ? { posibleCargaSinComa: { ...coma, texto: textoComa.trim() } } : {}),
              ...(rev ? evidenciaDelIncidente(rev) : {}),
              ...(inflado
                ? {
                    correccionDeStockInflado: {
                      origen: "desconocido",
                      medianaDeSusMovimientos: inflado.h.mediana,
                      ...(inflado.entradaAnterior ? { entradaAnteriorALaHistoria: evidenciaDelMovimiento(inflado.entradaAnterior), historiaValorizableDesde: inflado.desde } : { sinEntradaEnElLibro: true }),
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
              (rev ? textoDelIncidente(rev, unidad) : ""),
            correccion: abierto
              ? correccionDelIncidente(rev)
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
