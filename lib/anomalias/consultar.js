// lib/anomalias/consultar.js
//
// LA VISTA DETALLADA DE LOS DETECTORES: lo que devuelve
// consultar_anomalias_operativas (2026-12-17). Solo lectura.
//
// Corre los MISMOS detectores que ejecutar_chequeos_salud, con los umbrales y
// el período de la llamada, y devuelve todas las anomalías —pendientes y
// resueltas— filtradas, con los totales por tipo, gravedad y estado sobre TODO
// lo filtrado y la lista paginada.
//
// Todo en UNA transacción de solo lectura y REPEATABLE READ: las cantidades,
// los costos y las ventas son del mismo momento, y Postgres rechaza cualquier
// escritura. Cada detector va en su propio SAVEPOINT: si uno falla, se informa
// y los demás siguen.

import { Prisma } from "@prisma/client";

import { DETECTORES } from "./detectores.js";
import { enHoraArgentina, ESTADO_ANOMALIA, GRAVEDADES, sinInternos } from "./anomalia.js";
import { umbralesCambiados } from "./umbrales.js";
import { contextoDeAnomalias, diasDelPeriodo, historiaDeUbicacion, hoyParaAnomalias, periodoDeAnomalias } from "./contexto.js";
import { CHEQUEOS } from "@/lib/diagnostico/chequeosDeSalud";
import { productoDelProveedorWhere } from "@/lib/proveedores/listas/cargaErp";

export const ANOMALIAS_POR_PAGINA = 50;
export const TOPE_CONSULTA_ANOMALIAS_MS = 120_000;

const ORDEN_GRAVEDAD = new Map(GRAVEDADES.map((g, i) => [g, i]));

// ── SE CALCULA UNA VEZ Y SE PAGINA SOBRE ESO ────────────────────────────────
//
// Correr los detectores es lo caro (el motor del Valor del Stock, ubicación por
// ubicación); filtrar y paginar no. Pedir la página 2 volvía a calcular todo.
// Ahora el resultado de los mismos parámetros —ubicaciones, período, hoy,
// umbrales, tipo y grupo— se guarda EN LA MEMORIA DEL PROCESO por cinco
// minutos: las páginas siguientes y los otros filtros salen de ahí. Nada va a
// la base. Lo que cambie en esos cinco minutos aparece en la próxima cuenta, y
// la respuesta dice cuándo se calculó. Un resultado con algún detector caído
// no se guarda: la próxima llamada lo vuelve a intentar.
export const VIGENCIA_CALCULO_MS = 5 * 60_000;
const CALCULOS_GUARDADOS = 50;
const calculos = new Map();

function calculoGuardado(clave) {
  const e = calculos.get(clave);
  if (!e) return null;
  if (Date.now() - e.en >= VIGENCIA_CALCULO_MS) {
    calculos.delete(clave);
    return null;
  }
  return e;
}

function guardarCalculo(clave, valor) {
  calculos.delete(clave);
  calculos.set(clave, { en: Date.now(), valor });
  while (calculos.size > CALCULOS_GUARDADOS) calculos.delete(calculos.keys().next().value);
}

/** Para las pruebas: olvidar lo calculado. */
export function olvidarCalculosDeAnomalias() {
  calculos.clear();
}

// Sin la empresa: la cuenta depende de las ubicaciones, no del grupo (el único
// chequeo que lee, stock_vs_libro, mira los locales). Con el grupo en la clave,
// los chequeos y la consulta de las mismas ubicaciones no se encontraban.
const claveDelCalculo = ({ ubicaciones, desde, hasta, hoy, umbrales, tipo }) =>
  JSON.stringify([ubicaciones.map((u) => u.id).sort((a, b) => a - b), desde, hasta, hoy, Object.entries(umbrales).sort(([a], [b]) => a.localeCompare(b)), tipo ?? null]);

// Los cálculos que están corriendo, por clave: dos llamadas con los mismos
// parámetros al mismo tiempo esperan la misma cuenta, no hacen dos.
const enCurso = new Map();

/**
 * LA CUENTA DE LOS DETECTORES, GUARDADA. La usan las dos herramientas —
 * consultar_anomalias_operativas y los chequeos de anomalías de
 * ejecutar_chequeos_salud—, con la MISMA clave para los mismos parámetros: lo
 * que calculó una lo reusa la otra durante cinco minutos.
 *
 * @returns {Promise<{ calculo, en: number, reusado: boolean }>}
 */
export async function calculoDeAnomalias(tx, { ubicaciones, desde, hasta, hoy, umbrales, tipo = null }) {
  const clave = claveDelCalculo({ ubicaciones, desde, hasta, hoy, umbrales, tipo });
  const guardado = calculoGuardado(clave);
  if (guardado) return { calculo: guardado.valor, en: guardado.en, reusado: true };
  if (enCurso.has(clave)) {
    const r = await enCurso.get(clave);
    return { ...r, reusado: true };
  }
  const promesa = (async () => {
    const calculo = await calcular(tx, { ubicaciones, desde, hasta, hoy, umbrales, tipo });
    const en = Date.now();
    if (!calculo.detectores.some((d) => d.fallo)) guardarCalculo(clave, calculo);
    return { calculo, en, reusado: false };
  })();
  enCurso.set(clave, promesa);
  try {
    return await promesa;
  } finally {
    enCurso.delete(clave);
  }
}

/**
 * @param {object} db  el cliente de Prisma.
 * @param {object} args
 * @param {Array<{id:number,nombre:string,esDeposito:boolean}>} args.ubicaciones  las que el usuario puede ver, ya decididas.
 * @param {object} args.umbrales  los de `umbralesDeLaLlamada`.
 * @param {{tipo?, gravedad?, productoId?, proveedorId?, estado?, soloComprobadas?}} args.filtros
 * @param {string[]|null} args.familias  las que el usuario puede ver (sus permisos,
 *   `familiasConPermiso`); null: todas. Se aplica ANTES de los totales: lo que no
 *   puede ver no se cuenta. La cuenta guardada es la misma para todos.
 */
export async function consultarAnomalias(db, { ubicaciones, fechaDesde = null, fechaHasta = null, umbrales, filtros = {}, pagina = 1, tamanioPagina = ANOMALIAS_POR_PAGINA, grupoId = null, familias = null }) {
  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      const hoy = await hoyParaAnomalias(tx);
      const { desde, hasta } = periodoDeAnomalias({ desde: fechaDesde, hasta: fechaHasta, hoy, umbrales });
      if (hasta > hoy) return { error: `fechaHasta (${hasta}) es posterior a hoy (${hoy}).` };
      if (desde > hasta) return { error: `fechaDesde (${desde}) es posterior a fechaHasta (${hasta}).` };

      const { calculo, en, reusado } = await calculoDeAnomalias(tx, { ubicaciones, desde, hasta, hoy, umbrales, tipo: filtros.tipo ?? null });
      const calculadoEn = new Date(en);
      const { historia } = calculo;
      const puedeVer = (familia) => familias === null || familias.includes(familia);
      const detectores = calculo.detectores.filter((d) => puedeVer(d.familia));
      let lista = calculo.anomalias.filter((a) => puedeVer(a.familia));

      if (filtros.gravedad) lista = lista.filter((a) => a.gravedad === filtros.gravedad);
      if (filtros.estado) lista = lista.filter((a) => a.estado === filtros.estado);
      if (filtros.soloComprobadas) lista = lista.filter((a) => a.comprobada);
      if (filtros.productoId) lista = lista.filter((a) => a.productoId === filtros.productoId);
      if (filtros.proveedorId) {
        const delProveedor = new Set(
          (await tx.productoBase.findMany({ where: { ...productoDelProveedorWhere(filtros.proveedorId), ...(grupoId ? { grupoId } : {}) }, select: { id: true } })).map((b) => b.id)
        );
        lista = lista.filter((a) => delProveedor.has(a.productoId));
      }

      const contar = (campo, valores) => Object.fromEntries(valores.map((v) => [v, lista.filter((a) => a[campo] === v).length]));
      const tipos = [...new Set(DETECTORES.filter((d) => puedeVer(d.familia)).map((d) => d.tipo))];

      const desdeItem = (pagina - 1) * tamanioPagina;
      return {
        periodo: { desde, hasta, hoy, dias: diasDelPeriodo(desde, hasta), porDefecto: !fechaDesde && !fechaHasta },
        calculo: {
          calculadoEn: enHoraArgentina(calculadoEn),
          reusado,
          vigenteHasta: enHoraArgentina(new Date(calculadoEn.getTime() + VIGENCIA_CALCULO_MS)),
          nota: "Los detectores corren una vez por combinación de ubicaciones, período, umbrales y tipo; las páginas, los demás filtros y los chequeos de ejecutar_chequeos_salud con los mismos parámetros salen de esa cuenta durante 5 minutos.",
        },
        historia,
        umbralesCambiados: umbralesCambiados(umbrales),
        totales: {
          anomalias: lista.length,
          porTipo: Object.fromEntries(Object.entries(contar("tipo", tipos)).filter(([, n]) => n > 0)),
          porGravedad: contar("gravedad", GRAVEDADES),
          porEstado: contar("estado", Object.values(ESTADO_ANOMALIA)),
          comprobadas: lista.filter((a) => a.comprobada).length,
          aRevisar: lista.filter((a) => !a.comprobada).length,
        },
        detectores,
        anomalias: lista.slice(desdeItem, desdeItem + tamanioPagina).map(sinInternos),
        pagina,
        tamanioPagina,
        paginas: Math.max(1, Math.ceil(lista.length / tamanioPagina)),
      };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: TOPE_CONSULTA_ANOMALIAS_MS, maxWait: 10_000 }
  );
}

/**
 * Lo caro: correr los detectores, una vez por anomalía (sin repetidas) y en el
 * orden de la respuesta. Lo que devuelve es lo que se guarda.
 */
async function calcular(tx, { ubicaciones, desde, hasta, hoy, umbrales, tipo }) {
  const ctx = contextoDeAnomalias(tx, { ubicaciones, desde, hasta, hoy, umbrales });
  // El detector que ya es un chequeo lee los registros de ese chequeo, tal cual.
  const localIds = ubicaciones.map((u) => u.id);
  ctx.registrosDeChequeo = (nombre) =>
    ctx.una(`chequeo|${nombre}`, async () => {
      const c = CHEQUEOS.find((x) => x.nombre === nombre);
      return (await c.correr(tx, { localIds, ahora: new Date() })).registros ?? [];
    });

  const corridos = tipo ? DETECTORES.filter((d) => d.tipo === tipo) : DETECTORES;
  const detectores = [];
  let todas = [];
  for (const d of corridos) {
    await tx.$executeRaw`SAVEPOINT detector`;
    try {
      const r = await d.detectar(ctx);
      await tx.$executeRaw`RELEASE SAVEPOINT detector`;
      detectores.push({ tipo: d.tipo, familia: d.familia, encontradas: r.length, reutiliza: d.reutiliza });
      todas = todas.concat(r);
    } catch (e) {
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT detector`;
      // Lo que tira un servicio adentro (por ejemplo el motor del Valor del
      // Stock sobre un costo roto) no es un argumento que falte: se dice
      // cuál detector no corrió y los demás siguen.
      detectores.push({ tipo: d.tipo, familia: d.familia, fallo: `Este detector no se pudo correr (no es un problema de los argumentos de esta herramienta); los demás sí. Detalle: ${String(e?.message ?? e).slice(0, 300)}` });
    }
  }

  // La misma anomalía la puede ver más de un camino de un detector: una vez.
  const porId = new Map();
  for (const a of todas) if (!porId.has(a.id)) porId.set(a.id, a);
  const anomalias = [...porId.values()].sort((a, b) => ORDEN_GRAVEDAD.get(a.gravedad) - ORDEN_GRAVEDAD.get(b.gravedad) || b._orden - a._orden || a.id.localeCompare(b.id));

  const historia = [];
  for (const u of ubicaciones) historia.push(historiaDeUbicacion(await ctx.motor(u), u));
  return { detectores, anomalias, historia };
}
