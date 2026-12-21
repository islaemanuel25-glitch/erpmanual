// lib/anomalias/detectoresCostos.js
//
// LOS DETECTORES DE ANOMALÍAS DE COSTOS Y PRECIOS (2026-12-17). Solo lectura.
//
// Ningún costo se calcula de nuevo:
//   · El costo de cada día por unidad física es el del motor del Valor del
//     Stock (`costoCongeladoPorDia` sobre el Libro de Costos), el mismo con que
//     se valoriza el stock. Comparar día contra día por unidad física es lo que
//     hace que un cambio de presentación que se compensa (el bulto cuesta el
//     doble y trae el doble) NO sea un salto.
//   · El precio de venta por unidad física es `ventaPorUnidadFisica`, la regla
//     de consultar_stock_valorizado.
//   · El costo histórico de una venta es el que la venta congeló
//     (`VentaDetalle.precioCosto`), en la escala en que se vendió.
//   · El costo de un combo es el de `getCombo` (`lib/combos`), el de la pantalla
//     de combos.
//
// Pagar una compra o una transferencia no toca ningún costo: no es anomalía de
// costo, y ningún detector mira pagos.

import { Prisma } from "@prisma/client";

import { anomalia, CLASE, ESTADO_ANOMALIA, FAMILIA, GRAVEDAD } from "./anomalia.js";
import { cantidad, pesos, unidadDe, veces } from "./formato.js";
import { deMilesimas } from "@/lib/stock/libro/stockDiario";
import { TEXTO_SIN_COSTO, ventaPorUnidadFisica } from "@/lib/mcp/herramientasStockValorizado";
import { recetasConError, ventasDeCombosConError } from "./combosVendidos.js";
import { movimientosAnomalos } from "./detectoresStock.js";
import { aPesos } from "@/lib/stock/libro/valorDelStock";

export const TIPO_COSTOS = Object.freeze({
  POR_PACK: "costo_multiplicado_por_pack",
  SALTO: "costo_salto_desproporcionado",
  STOCK_SIN_COSTO: "stock_sin_costo",
  VENTA_SIN_COSTO: "venta_sin_costo",
  VENTA_BAJO_COSTO: "venta_por_debajo_del_costo",
  MARGEN_NEGATIVO: "precio_por_debajo_del_costo",
  COSTO_HISTORICO: "costo_historico_inconsistente",
  COMBO: "combo_receta_incorrecta",
});

const ubicacionDe = (u) => ({ id: u.id, nombre: u.nombre, esDeposito: u.esDeposito === true });
const r2 = (n) => Math.round(n * 100) / 100;

/** Los nombres de los usuarios, por id. */
async function nombresDeUsuarios(db, ids) {
  const unicos = [...new Set(ids.filter((x) => x !== null && x !== undefined).map(Number))];
  if (!unicos.length) return new Map();
  return new Map((await db.usuario.findMany({ where: { id: { in: unicos } }, select: { id: true, nombre: true } })).map((x) => [x.id, x.nombre]));
}

/**
 * El precio de venta y el costo de HOY por unidad física de un producto de la
 * ubicación, con las piezas de siempre. `null` si alguno falta.
 */
async function margenDeHoy(ctx, u, productoLocalId) {
  const c = (await ctx.cadenasDeHoy(u)).get(productoLocalId) ?? null;
  const pl = (await ctx.fichas(u)).get(productoLocalId) ?? null;
  if (!c || !pl || !c.valor.completa || !(c.valor.costoFinal > 0)) return null;
  const venta = ventaPorUnidadFisica({ pl, esDeposito: u.esDeposito === true, unidadDelLibro: c.valor.unidadFisica });
  if (!(venta.precio > 0)) return null;
  return { precio: venta.precio, costo: c.valor.costoFinal, unidad: c.valor.unidadFisica, cantidad: deMilesimas(c.valor.cantidadFinal), c, pl };
}

// ════════════════════════════════════════════════════════════════════════════
// Las ventas del período, agrupadas una vez por ubicación
// ════════════════════════════════════════════════════════════════════════════

/**
 * Los renglones de venta del período (no anuladas, sin servicios), agrupados
 * por producto, día y la cifra que se mira. El día es el del reloj del libro
 * (`libro_stock_dia`), el mismo que el de los movimientos y los costos.
 */
//
// UNA SOLA LECTURA POR UBICACIÓN (AUD-52 y AUD-53, 2026-12-20). Eran tres
// consultas —sin costo, bajo costo, con costo— que leían cada una las mismas
// ventas; y filtrar solo por `libro_stock_dia(v.fecha)`, que no usa ningún
// índice, recorría TODAS las ventas del local desde el principio. Ahora los
// renglones del período se leen una vez (`renglones`, materializado) y las
// tres agrupaciones salen de ahí, con las mismas columnas, condiciones y orden
// que tenían. El filtro por el día del libro sigue siendo el que decide; el
// rango por `v.fecha` solo acota la lectura con el índice (localId, fecha):
// el día argentino D cae entero entre D-1 y D+2 en UTC con cualquier huso de
// menos de un día, así que el margen nunca deja afuera una venta del período.
const GRUPOS_DE_VENTAS = ["sinCosto", "bajoCosto", "conCosto"];
const COLUMNAS_COMUNES = ["renglones", "cantidad", "subtotal", "primerRenglon", "ventas", "numeros", "vendedores", "conOferta", "primera"];
const COLUMNAS_DEL_GRUPO = { sinCosto: [], bajoCosto: ["precio", "precioCosto", "diferencia"], conCosto: ["costoPorUnidad", "cantidadStock"] };

function ventasDelPeriodo(ctx, u) {
  return ctx.una(`ventas|${u.id}`, async () => {
    const agregados = Prisma.sql`count(*)::int AS "renglones", sum(r."cantidad")::text AS "cantidad", sum(r."subtotal")::text AS "subtotal",
             min(r."id") AS "primerRenglon", (array_agg(DISTINCT r."ventaId"))[1:20] AS "ventas", (array_agg(DISTINCT r."numero"))[1:20] AS "numeros",
             array_agg(DISTINCT r."vendedorId") AS "vendedores", bool_or(r."ofertaId" IS NOT NULL) AS "conOferta",
             to_char(min(r."fecha"), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "primera"`;
    const filas = await ctx.db.$queryRaw`
      WITH "renglones" AS MATERIALIZED (
        SELECT d."id", d."productoLocalId", d."productoBaseId", d."cantidad", d."subtotal", d."precio", d."precioCosto", d."sinCosto", d."cantidadStock", d."ofertaId",
               v."id" AS "ventaId", v."numero", v."vendedorId", v."fecha", to_char("libro_stock_dia"(v."fecha"), 'YYYY-MM-DD') AS "dia"
        FROM "VentaDetalle" d JOIN "Venta" v ON v."id" = d."ventaId"
        WHERE v."localId" = ${u.id} AND v."anuladaEn" IS NULL AND d."esServicio" = false AND d."productoLocalId" IS NOT NULL AND d."cantidad" > 0
          AND v."fecha" >= (${ctx.desde}::date - 1)::timestamp AND v."fecha" < (${ctx.hasta}::date + 2)::timestamp
          AND "libro_stock_dia"(v."fecha") BETWEEN ${ctx.desde}::date AND ${ctx.hasta}::date
      )
      SELECT * FROM (
        SELECT 0 AS "grupo", r."productoLocalId", r."productoBaseId", r."dia",
               NULL::text AS "precio", NULL::text AS "precioCosto", NULL::text AS "diferencia", NULL::text AS "costoPorUnidad", NULL::text AS "cantidadStock",
               ${agregados}
        -- SIN COSTO: la marca que escribe el servidor desde AUD-56, o un 0 de
        -- antes (cuando el 0 era la única señal).
        FROM "renglones" r WHERE r."sinCosto" OR r."precioCosto" = 0
        GROUP BY r."productoLocalId", r."productoBaseId", r."dia"
        UNION ALL
        SELECT 1, r."productoLocalId", r."productoBaseId", r."dia",
               r."precio"::text, r."precioCosto"::text, sum((r."precio" - r."precioCosto") * r."cantidad")::text, NULL::text, NULL::text,
               ${agregados}
        FROM "renglones" r WHERE r."precioCosto" > 0 AND r."precio" < r."precioCosto"
        GROUP BY r."productoLocalId", r."productoBaseId", r."dia", r."precio", r."precioCosto"
        UNION ALL
        SELECT 2, r."productoLocalId", r."productoBaseId", r."dia",
               NULL::text, NULL::text, NULL::text, round(r."precioCosto" * r."cantidad" / r."cantidadStock", 2)::text, sum(r."cantidadStock")::text,
               ${agregados}
        FROM "renglones" r WHERE r."precioCosto" > 0 AND r."cantidadStock" > 0
        GROUP BY r."productoLocalId", r."productoBaseId", r."dia", round(r."precioCosto" * r."cantidad" / r."cantidadStock", 2)
      ) g
      ORDER BY g."grupo", g."dia", g."productoLocalId"`;
    // Cada fila vuelve a tener la forma que tenía en su consulta: las mismas
    // columnas, en el mismo orden.
    const grupos = { sinCosto: [], bajoCosto: [], conCosto: [] };
    for (const f of filas) {
      const g = GRUPOS_DE_VENTAS[f.grupo];
      const fila = { productoLocalId: f.productoLocalId, productoBaseId: f.productoBaseId, dia: f.dia };
      for (const k of [...COLUMNAS_DEL_GRUPO[g], ...COLUMNAS_COMUNES]) fila[k] = f[k];
      grupos[g].push(fila);
    }
    const { sinCosto, bajoCosto, conCosto } = grupos;
    const usuarios = await nombresDeUsuarios(ctx.db, [...sinCosto, ...bajoCosto].flatMap((f) => f.vendedores ?? []));
    return { sinCosto, bajoCosto, conCosto, usuarios };
  });
}

const vendedoresDe = (f, usuarios) => {
  const ids = (f.vendedores ?? []).map(Number);
  return ids.length ? { vendedores: ids.map((id) => ({ id, nombre: usuarios.get(id) ?? null })) } : { sinDato: true, motivo: "La venta no tiene vendedor." };
};
const origenDeVentas = (clave, f) => ({ clave, tipo: "ventas del día", dia: f.dia, ventas: (f.ventas ?? []).map(Number), tickets: (f.numeros ?? []).map(Number), renglones: f.renglones, primerRenglon: Number(f.primerRenglon) });

// ════════════════════════════════════════════════════════════════════════════
// Saltos de costo y costo por pack
// ════════════════════════════════════════════════════════════════════════════

/** ¿El cociente es el factor del pack (o su inverso), con la tolerancia? */
const esElPack = (r, factores, tol) => factores.find((f) => Math.abs(r / f - 1) <= tol || Math.abs(r * f - 1) <= tol) ?? null;

/** La clasificación de un cociente de costos: pack, salto o nada. */
function clasificarSalto(r, factores, U) {
  const f = esElPack(r, factores, U.costoPorPackTolerancia);
  if (f) return { tipo: TIPO_COSTOS.POR_PACK, factor: f };
  if (r >= U.saltoDeCostoVeces || r <= 1 / U.saltoDeCostoVeces) return { tipo: TIPO_COSTOS.SALTO };
  return null;
}

/**
 * UN SALTO Y SU CORRECCIÓN SON UN INCIDENTE. Si un cambio posterior de la misma
 * cadena devuelve el costo a la escala de antes del salto —el cociente contra
 * el costo de antes ya no es ni pack ni salto—, ese cambio no es otra
 * anomalía: es la corrección del primero. Marca `esCorreccion` en el que
 * corrige y `corregidoCon` en el corregido. Los hallados vienen en orden,
 * cadena por cadena.
 */
function marcarCorrecciones(hallados, U) {
  hallados.forEach((h1, i) => {
    if (h1.esCorreccion) return;
    for (const h2 of hallados.slice(i + 1)) {
      if (h2.u.id !== h1.u.id || h2.c.productoLocalId !== h1.c.productoLocalId) continue;
      if (h2.esCorreccion || h2.despues.unidadFisica !== h1.antes.unidadFisica || Math.sign(Math.log(h2.r)) === Math.sign(Math.log(h1.r))) continue;
      const factores = [...new Set([...h1.factores, ...h2.factores])];
      if (clasificarSalto(h2.despues.costo / h1.antes.costo, factores, U) !== null) continue;
      h2.esCorreccion = true;
      h1.corregidoCon = h2;
      break;
    }
  });
}

/** Los cambios de costo por unidad física del período, día contra día, de cada cadena. */
function cambiosDeCosto(ctx) {
  return ctx.una("cambiosDeCosto", async () => {
    const U = ctx.umbrales;
    const hallados = [];
    for (const u of ctx.ubicaciones) {
      const v = await ctx.motor(u);
      for (const c of v.cadenas) {
        const dias = await ctx.costosPorDia(u, c.productoLocalId);
        let prev = null;
        for (const [dia, x] of dias) {
          if (prev && prev.costo > 0 && x.costo > 0 && prev.unidadFisica === x.unidadFisica && prev.costo !== x.costo) {
            const factores = [...new Set([prev.base?.factorPack, x.base?.factorPack].map(Number).filter((n) => n > 1))];
            const r = x.costo / prev.costo;
            const cl = clasificarSalto(r, factores, U);
            if (cl) {
              // La versión que lo produjo: la de la ubicación o la de su base que cambió.
              const cambio = x.base?.version !== prev.base?.version ? { tabla: "base", v: x.base } : { tabla: "ubicacion", v: x.ubicacion };
              hallados.push({ u, c, dia, antes: prev, despues: x, r, factores, ...cl, cambio });
            }
          }
          prev = x;
        }
      }
    }
    marcarCorrecciones(hallados, U);
    // Quién y de dónde: una consulta por tabla.
    const ids = (t) => hallados.filter((h) => h.cambio.tabla === t && h.cambio.v?.version).map((h) => String(h.cambio.v.version));
    const meta = new Map();
    const idsBase = ids("base");
    const idsUbic = ids("ubicacion");
    if (idsBase.length) {
      for (const f of await ctx.db.$queryRaw`SELECT "version"::text AS "version", "usuarioId", "origen", "origenRef", "operacion" FROM "CostoBaseVersion" WHERE "version" = ANY(${idsBase}::bigint[])`) meta.set(`base:${f.version}`, f);
    }
    if (idsUbic.length) {
      for (const f of await ctx.db.$queryRaw`SELECT "version"::text AS "version", "usuarioId", "origen", "origenRef", "operacion" FROM "CostoUbicacionVersion" WHERE "version" = ANY(${idsUbic}::bigint[])`) meta.set(`ubicacion:${f.version}`, f);
    }
    const usuarios = await nombresDeUsuarios(ctx.db, [...meta.values()].map((m) => m.usuarioId));
    const conMeta = new Map(
      hallados.map((h) => {
        const m = meta.get(`${h.cambio.tabla}:${h.cambio.v?.version}`) ?? null;
        return [h, { ...h, meta: m, usuario: m?.usuarioId ? { id: m.usuarioId, nombre: usuarios.get(m.usuarioId) ?? null } : null }];
      })
    );
    for (const h of conMeta.values()) if (h.corregidoCon) h.corregidoCon = conMeta.get(h.corregidoCon);
    return [...conMeta.values()];
  });
}

async function saltosDeCosto(ctx, tipo) {
  const U = ctx.umbrales;
  const out = [];
  // La corrección de un salto es parte de ese incidente, no otra anomalía.
  for (const h of (await cambiosDeCosto(ctx)).filter((x) => x.tipo === tipo && !x.esCorreccion)) {
    const { u, c } = h;
    const unidad = unidadDe(h.despues.unidadFisica);
    const q = deMilesimas(c.valor.cantidadFinal) ?? 0;
    const bruto = q * (h.despues.costo - h.antes.costo);
    const k = h.corregidoCon ?? null;
    // Corregido: lo que quedó del salto después de la corrección.
    const impacto = k ? q * (k.despues.costo - h.antes.costo) : bruto;
    // ¿Sigue hoy? El costo de hoy contra el de antes del cambio, con la misma regla.
    const hoy = (await ctx.cadenasDeHoy(u)).get(c.productoLocalId)?.valor ?? null;
    const sigue = k ? false : hoy && hoy.costoFinal > 0 && hoy.unidadFisica === h.antes.unidadFisica ? clasificarSalto(hoy.costoFinal / h.antes.costo, h.factores, U)?.tipo === tipo : true;
    const esPack = tipo === TIPO_COSTOS.POR_PACK;
    const nombre = c.identidad?.nombre ?? "El producto";
    out.push(
      anomalia(
        {
          tipo,
          familia: FAMILIA.COSTOS,
          clase: CLASE.EVENTO,
          comprobada: false,
          gravedadMinima: esPack && !k ? GRAVEDAD.MEDIA : GRAVEDAD.BAJA,
          ubicacion: ubicacionDe(u),
          producto: { id: c.productoBaseId, productoLocalId: c.productoLocalId, nombre: c.identidad?.nombre ?? null },
          fecha: h.cambio.v?.instante ?? null,
          usuario: h.usuario ?? { sinDato: true, motivo: "La versión del costo no guarda usuario (la escribió un proceso o una carga sin sesión)." },
          esperado: { unidad, costoPorUnidadAntes: h.antes.costo },
          registrado: { unidad, costoPorUnidadDespues: h.despues.costo, costoDeHoy: hoy?.costoFinal ?? null },
          impacto,
          notaImpacto: k
            ? "Neto: lo que quedó del salto después de la corrección (el costo corregido contra el de antes), por el stock al final del período. El bruto está en la evidencia."
            : "El cambio de costo por el stock de este producto al final del período: lo que se movió el valor del stock por el costo.",
          evidencia: {
            veces: r2(h.r),
            ...(esPack ? { factorDelPack: h.factor } : {}),
            desdeElDia: h.dia,
            versionAnterior: h.antes[h.cambio.tabla]?.version ?? null,
            ...(k
              ? {
                  corregidoCon: { tabla: k.cambio.tabla, version: k.cambio.v?.version ?? null, instante: k.cambio.v?.instante ?? null, dia: k.dia, costoPorUnidad: k.despues.costo, origen: k.meta?.origen ?? null, operacion: k.meta?.operacion ?? null },
                  impactoBruto: bruto,
                }
              : {}),
          },
          origen: {
            clave: `costo-${h.cambio.tabla}:${h.cambio.v?.version}`,
            tipo: h.cambio.tabla === "base" ? "versión de costo de la ficha" : "versión de costo de la ubicación",
            version: h.cambio.v?.version ?? null,
            instante: h.cambio.v?.instante ?? null,
            origen: h.meta?.origen ?? null,
            comprobante: h.meta?.origenRef ?? null,
            operacion: h.meta?.operacion ?? null,
          },
          explicacion:
            `${nombre} en ${u.nombre}: el costo por ${unidad === "kg" ? "kilo" : unidad === "piezas" ? "pieza" : "unidad"} pasó de ${pesos(h.antes.costo)} a ${pesos(h.despues.costo)} ` +
            `(${veces(h.r)} veces) desde el ${h.dia}.` +
            (esPack ? ` Es justo el factor del pack (${h.factor}): parece el costo del bulto aplicado a la unidad, o al revés.` : "") +
            (k
              ? ` El ${k.dia} se corrigió a ${pesos(k.despues.costo)}: queda resuelto, y con el stock de ${cantidad(q)} ${unidad} lo que quedó son ${pesos(impacto)} (sin corregir habrían sido ${pesos(bruto)}).`
              : ` Con el stock de ${cantidad(q)} ${unidad}, mueve ${pesos(impacto)} el valor del stock.`),
          correccion: {
            herramienta: "deshacer_cambio_precio",
            texto: `Si el costo nuevo está mal: consultar_historial_precios para ver la operación${h.meta?.operacion ? ` (${h.meta.operacion})` : ""} y deshacerla con previsualizar_deshacer_cambio_precio y deshacer_cambio_precio, o cargar el costo bien con cambiar_costo.`,
          },
          estado: sigue ? ESTADO_ANOMALIA.PENDIENTE : ESTADO_ANOMALIA.RESUELTA,
        },
        U
      )
    );
  }
  return out;
}

// ════════════════════════════════════════════════════════════════════════════

async function stockSinCosto(ctx) {
  const U = ctx.umbrales;
  const out = [];
  for (const u of ctx.ubicaciones) {
    for (const c of (await ctx.cadenasDeHoy(u)).values()) {
      const val = c.valor;
      if (val.completa || !val.cantidadFinal) continue;
      const motivo = val.faltante?.motivo ?? "SIN_MOTIVO";
      const q = deMilesimas(val.cantidadFinal);
      out.push(
        anomalia(
          {
            tipo: TIPO_COSTOS.STOCK_SIN_COSTO,
            familia: FAMILIA.COSTOS,
            clase: CLASE.ESTADO,
            comprobada: true,
            gravedad: q > 0 ? GRAVEDAD.MEDIA : GRAVEDAD.BAJA,
            ubicacion: ubicacionDe(u),
            producto: { id: c.productoBaseId, productoLocalId: c.productoLocalId, nombre: c.identidad?.nombre ?? null },
            fecha: null,
            usuario: { sinDato: true, motivo: "Es cómo está la ficha hoy." },
            esperado: { costo: "un costo mayor que cero" },
            registrado: { stock: q, unidad: unidadDe(val.unidadFisica), motivo, texto: TEXTO_SIN_COSTO[motivo] ?? motivo, faltaDesde: val.faltante?.dia ?? null },
            impacto: null,
            impactoSinDato: "Sin costo no se sabe cuánto vale: no está en ningún total del Valor del Stock (no es cero).",
            evidencia: { marcadoPor: "el motor del Valor del Stock (el grupo sinCosto de consultar_stock_valorizado)" },
            origen: { clave: `sin-costo:${motivo}`, tipo: "ficha del producto", productoLocalId: c.productoLocalId },
            explicacion: `${c.identidad?.nombre ?? "El producto"} en ${u.nombre} tiene ${cantidad(q)} ${unidadDe(val.unidadFisica)} de stock y no se puede valorizar: ${TEXTO_SIN_COSTO[motivo] ?? motivo}`,
            correccion: { herramienta: "cambiar_costo", texto: "Cargarle el costo con cambiar_costo (o revisar su unidad con ver_producto si el motivo es la conversión)." },
            estado: ESTADO_ANOMALIA.PENDIENTE,
          },
          U
        )
      );
    }
  }
  return out;
}

async function ventasSinCosto(ctx) {
  const U = ctx.umbrales;
  const out = [];
  for (const u of ctx.ubicaciones) {
    const { sinCosto, usuarios } = await ventasDelPeriodo(ctx, u);
    for (const f of sinCosto) {
      const pl = (await ctx.fichas(u)).get(Number(f.productoLocalId)) ?? null;
      const hoy = (await ctx.cadenasDeHoy(u)).get(Number(f.productoLocalId))?.valor ?? null;
      const tieneCostoHoy = hoy ? hoy.completa && hoy.costoFinal > 0 : Number(pl?.precio_costo ?? pl?.base?.precio_costo ?? 0) > 0;
      out.push(
        anomalia(
          {
            tipo: TIPO_COSTOS.VENTA_SIN_COSTO,
            familia: FAMILIA.COSTOS,
            clase: CLASE.EVENTO,
            comprobada: true,
            gravedad: GRAVEDAD.BAJA,
            ubicacion: ubicacionDe(u),
            producto: { id: Number(f.productoBaseId), productoLocalId: Number(f.productoLocalId), nombre: pl?.base?.nombre ?? null },
            fecha: f.primera,
            usuario: vendedoresDe(f, usuarios),
            esperado: { costo: "el costo del producto al vender" },
            registrado: { costoCongelado: 0, renglones: f.renglones, cantidad: Number(f.cantidad), vendido: Number(f.subtotal) },
            impacto: null,
            impactoSinDato: "Sin costo la ganancia de esas ventas no se sabe: los reportes la cuentan como si todo fuera ganancia.",
            evidencia: { tieneCostoHoy },
            origen: origenDeVentas(`ventas-sin-costo:${f.productoLocalId}:${f.dia}`, f),
            explicacion: `${pl?.base?.nombre ?? "El producto"} se vendió en ${u.nombre} el ${f.dia} sin costo (${f.renglones} renglones, ${pesos(Number(f.subtotal))}): la ganancia de esas ventas está inflada.${tieneCostoHoy ? " Hoy ya tiene costo." : " Hoy sigue sin costo."}`,
            correccion: { herramienta: "cambiar_costo", texto: "Cargarle el costo con cambiar_costo para que las ventas que vienen lo congelen. Las ya hechas quedan con el costo que tenían." },
            estado: tieneCostoHoy ? ESTADO_ANOMALIA.RESUELTA : ESTADO_ANOMALIA.PENDIENTE,
          },
          U
        )
      );
    }
  }
  return out;
}

async function ventasBajoCosto(ctx) {
  const U = ctx.umbrales;
  const out = [];
  for (const u of ctx.ubicaciones) {
    const { bajoCosto, usuarios } = await ventasDelPeriodo(ctx, u);
    for (const f of bajoCosto) {
      const pl = (await ctx.fichas(u)).get(Number(f.productoLocalId)) ?? null;
      const precio = Number(f.precio);
      const costo = Number(f.precioCosto);
      const m = await margenDeHoy(ctx, u, Number(f.productoLocalId));
      const sigue = m ? m.precio < m.costo : true;
      const comprobada = precio > 0 ? costo / precio >= U.bajoCostoComprobadoVeces : true;
      out.push(
        anomalia(
          {
            tipo: TIPO_COSTOS.VENTA_BAJO_COSTO,
            familia: FAMILIA.COSTOS,
            clase: CLASE.EVENTO,
            comprobada,
            ubicacion: ubicacionDe(u),
            producto: { id: Number(f.productoBaseId), productoLocalId: Number(f.productoLocalId), nombre: pl?.base?.nombre ?? null },
            fecha: f.primera,
            usuario: vendedoresDe(f, usuarios),
            esperado: { precioMinimo: costo, nota: "El costo congelado en la venta, en la misma escala en que se vendió." },
            registrado: { precio, costo, renglones: f.renglones, cantidad: Number(f.cantidad), conOferta: f.conOferta === true },
            impacto: Number(f.diferencia),
            notaImpacto: "Lo que se perdió en esas ventas: (precio − costo) × cantidad.",
            evidencia: { costoSobrePrecio: precio > 0 ? r2(costo / precio) : null, ...(m ? { hoy: { precioPorUnidad: m.precio, costoPorUnidad: m.costo } } : {}) },
            origen: origenDeVentas(`ventas-bajo-costo:${f.productoLocalId}:${f.dia}:${f.precio}:${f.precioCosto}`, f),
            explicacion:
              `${pl?.base?.nombre ?? "El producto"} se vendió en ${u.nombre} el ${f.dia} a ${pesos(precio)} con costo ${pesos(costo)} (${f.renglones} renglones): se perdieron ${pesos(-Number(f.diferencia))}.` +
              (comprobada ? ` El costo es ${veces(costo / precio)} veces el precio: es un error de precio o de costo, no un descuento.` : f.conOferta ? " Tenía oferta: puede ser una promoción a pérdida." : "") +
              (sigue ? " Hoy el precio sigue por debajo del costo." : " Hoy el precio ya está por encima del costo."),
            correccion: { herramienta: "cambiar_precio_venta", texto: sigue ? "Poner el precio por encima del costo con cambiar_precio_venta, o corregir el costo con cambiar_costo si el que está mal es él." : "Ya está corregido: las ventas hechas quedan como se cobraron." },
            estado: sigue ? ESTADO_ANOMALIA.PENDIENTE : ESTADO_ANOMALIA.RESUELTA,
          },
          U
        )
      );
    }
  }
  return out;
}

/**
 * EL PRECIO POR DEBAJO DEL COSTO. Dos caminos que dan el mismo id para lo mismo:
 *   · hoy: el precio de hoy por unidad física menor que el costo de hoy →
 *     pendiente, y su origen es el último cambio de precio o de costo;
 *   · en el período: un cambio de precio que lo sacó de debajo del costo →
 *     resuelta, y su origen es la versión de precio que lo había puesto ahí.
 */
async function preciosBajoCosto(ctx) {
  const U = ctx.umbrales;
  const out = [];
  for (const u of ctx.ubicaciones) {
    const fichas = await ctx.fichas(u);
    const vistos = new Set();

    // Hoy.
    const debajo = [];
    for (const c of (await ctx.cadenasDeHoy(u)).values()) {
      const pl = fichas.get(c.productoLocalId);
      if (!pl || pl.activo === false || pl.base?.activo === false || pl.base?.es_combo) continue;
      const m = await margenDeHoy(ctx, u, c.productoLocalId);
      if (m && m.precio < m.costo) debajo.push(m);
    }
    const pls = debajo.map((m) => m.pl.id);
    const bases = debajo.map((m) => m.pl.base.id);
    const ultimoPrecio = new Map();
    const ultimoCosto = new Map();
    if (pls.length) {
      for (const f of await ctx.db.$queryRaw`
        SELECT DISTINCT ON (x."pl") x.* FROM (
          SELECT p."productoLocalId" AS "pl", v."version"::text AS "version", to_char(v."instante", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "instante", v."usuarioId", v."origen", v."operacion", v."precioDespues"::text AS "precio", v."instante" AS "orden"
          FROM unnest(${pls}::int[], ${bases}::int[]) AS p("productoLocalId", "productoBaseId")
          JOIN "PrecioVentaVersion" v ON (v."localId" = ${u.id} AND v."productoLocalId" = p."productoLocalId") OR (v."localId" IS NULL AND v."productoBaseId" = p."productoBaseId")
        ) x ORDER BY x."pl", x."orden" DESC, x."version" DESC`) ultimoPrecio.set(Number(f.pl), f);
      for (const f of await ctx.db.$queryRaw`
        SELECT DISTINCT ON (x."pl") x.* FROM (
          SELECT p."productoLocalId" AS "pl", 'ubicacion' AS "tabla", c."version"::text AS "version", to_char(c."instante", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "instante", c."usuarioId", c."origen", c."operacion", c."instante" AS "orden"
          FROM unnest(${pls}::int[]) AS p("productoLocalId") JOIN "CostoUbicacionVersion" c ON c."localId" = ${u.id} AND c."productoLocalId" = p."productoLocalId"
          UNION ALL
          SELECT p."productoLocalId", 'base', c."version"::text, to_char(c."instante", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), c."usuarioId", c."origen", c."operacion", c."instante"
          FROM unnest(${pls}::int[], ${bases}::int[]) AS p("productoLocalId", "productoBaseId") JOIN "CostoBaseVersion" c ON c."productoBaseId" = p."productoBaseId"
        ) x ORDER BY x."pl", x."orden" DESC, x."version" DESC`) ultimoCosto.set(Number(f.pl), f);
    }
    const usuarios = await nombresDeUsuarios(ctx.db, [...ultimoPrecio.values(), ...ultimoCosto.values()].map((f) => f.usuarioId));
    for (const m of debajo) {
      const p = ultimoPrecio.get(m.pl.id) ?? null;
      const c = ultimoCosto.get(m.pl.id) ?? null;
      // Lo que lo dejó debajo: el último de los dos cambios.
      const porCosto = c && (!p || c.instante > p.instante);
      const o = porCosto ? c : p;
      const clave = o ? (porCosto ? `costo-${c.tabla}:${c.version}` : `precio:${p.version}`) : `ficha:${m.pl.id}`;
      vistos.add(clave);
      const comprobada = m.costo / m.precio >= U.bajoCostoComprobadoVeces;
      const impacto = m.cantidad > 0 ? m.cantidad * (m.precio - m.costo) : 0;
      out.push(
        precioBajoCostoAnomalia(ctx, u, {
          m,
          comprobada,
          impacto,
          clave,
          fecha: o?.instante ?? null,
          usuario: o?.usuarioId ? { id: o.usuarioId, nombre: usuarios.get(o.usuarioId) ?? null } : null,
          origen: o ? { tipo: porCosto ? "cambio de costo" : "cambio de precio", version: o.version, instante: o.instante, origen: o.origen, operacion: o.operacion ?? null } : { tipo: "ficha del producto" },
          estado: ESTADO_ANOMALIA.PENDIENTE,
        })
      );
    }

    // En el período: los cambios de precio que lo sacaron de debajo del costo.
    const versiones = await ctx.db.$queryRaw`
      SELECT v."version"::text AS "version", v."productoBaseId", v."productoLocalId", v."localId", to_char(v."dia", 'YYYY-MM-DD') AS "dia",
             to_char(v."instante", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "instante", v."precioAntes"::text AS "precioAntes", v."precioDespues"::text AS "precioDespues"
      FROM "PrecioVentaVersion" v
      WHERE v."dia" BETWEEN ${ctx.desde}::date AND ${ctx.hasta}::date AND v."precioAntes" IS NOT NULL AND v."precioDespues" IS NOT NULL
        AND (v."localId" = ${u.id} OR (v."localId" IS NULL AND v."productoBaseId" IN (SELECT "baseId" FROM "ProductoLocal" WHERE "localId" = ${u.id} AND "precio_venta" IS NULL)))
      ORDER BY v."instante", v."version"`;
    const cadenas = new Map((await ctx.motor(u)).cadenas.map((c) => [c.productoLocalId, c]));
    for (const v of versiones) {
      const pl = v.productoLocalId ? fichas.get(Number(v.productoLocalId)) : [...fichas.values()].find((x) => x.baseId === Number(v.productoBaseId) && x.precio_venta === null);
      if (!pl || pl.base?.es_combo || !cadenas.has(pl.id)) continue;
      const costoDelDia = (await ctx.costosPorDia(u, pl.id)).get(v.dia) ?? null;
      if (!(costoDelDia?.costo > 0)) continue;
      const enEsaEscala = (precio) => {
        const otro = v.localId ? { ...pl, precio_venta: precio } : { ...pl, base: { ...pl.base, precio_venta: precio } };
        return ventaPorUnidadFisica({ pl: otro, esDeposito: u.esDeposito === true, unidadDelLibro: costoDelDia.unidadFisica }).precio;
      };
      const antes = enEsaEscala(v.precioAntes);
      const despues = enEsaEscala(v.precioDespues);
      if (!(antes > 0 && despues > 0 && antes < costoDelDia.costo && despues >= costoDelDia.costo)) continue;
      // La versión que lo había puesto debajo: la anterior del mismo alcance.
      const [previa] = await ctx.db.$queryRaw`
        SELECT x."version"::text AS "version", to_char(x."instante", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "instante", x."usuarioId", x."origen", x."operacion"
        FROM "PrecioVentaVersion" x
        WHERE x."productoBaseId" = ${Number(v.productoBaseId)} AND x."localId" IS NOT DISTINCT FROM ${v.localId === null ? null : Number(v.localId)}::int
          AND x."productoLocalId" IS NOT DISTINCT FROM ${v.productoLocalId === null ? null : Number(v.productoLocalId)}::int AND x."version" < ${v.version}::bigint
        ORDER BY x."version" DESC LIMIT 1`;
      const clave = previa ? `precio:${previa.version}` : `precio-inicial:${pl.id}`;
      if (vistos.has(clave)) continue;
      vistos.add(clave);
      const { bajoCosto } = await ventasDelPeriodo(ctx, u);
      const perdidas = bajoCosto.filter((f) => Number(f.productoLocalId) === pl.id && f.dia <= v.dia && (!previa || f.dia >= previa.instante.slice(0, 10)));
      const usuarios2 = await nombresDeUsuarios(ctx.db, [previa?.usuarioId]);
      out.push(
        precioBajoCostoAnomalia(ctx, u, {
          m: { pl, precio: antes, costo: costoDelDia.costo, unidad: costoDelDia.unidadFisica, cantidad: null, c: cadenas.get(pl.id) },
          comprobada: costoDelDia.costo / antes >= U.bajoCostoComprobadoVeces,
          impacto: perdidas.length ? perdidas.reduce((a, f) => a + Number(f.diferencia), 0) : null,
          impactoSinDato: "No hubo ventas a ese precio en el período mirado.",
          notaImpacto: "Lo que se perdió en las ventas a ese precio dentro del período mirado.",
          clave,
          fecha: previa?.instante ?? null,
          usuario: previa?.usuarioId ? { id: previa.usuarioId, nombre: usuarios2.get(previa.usuarioId) ?? null } : null,
          origen: previa ? { tipo: "cambio de precio", version: previa.version, instante: previa.instante, origen: previa.origen, operacion: previa.operacion ?? null } : { tipo: "precio inicial del producto" },
          corregidoCon: { version: v.version, instante: v.instante, precioNuevo: Number(v.precioDespues) },
          estado: ESTADO_ANOMALIA.RESUELTA,
        })
      );
    }
  }
  return out;
}

function precioBajoCostoAnomalia(ctx, u, x) {
  const { m } = x;
  const unidad = unidadDe(m.unidad);
  const nombre = m.pl.base?.nombre ?? m.c?.identidad?.nombre ?? "El producto";
  const resuelta = x.estado === ESTADO_ANOMALIA.RESUELTA;
  return anomalia(
    {
      tipo: TIPO_COSTOS.MARGEN_NEGATIVO,
      familia: FAMILIA.COSTOS,
      clase: resuelta ? CLASE.EVENTO : CLASE.ESTADO,
      comprobada: x.comprobada,
      ubicacion: ubicacionDe(u),
      producto: { id: m.pl.base?.id ?? null, productoLocalId: m.pl.id, nombre: m.pl.base?.nombre ?? null },
      fecha: x.fecha,
      usuario: x.usuario ?? { sinDato: true, motivo: "El cambio no guarda usuario, o el precio es el de la carga inicial." },
      esperado: { unidad, precioMinimo: m.costo },
      registrado: { unidad, precio: m.precio, costo: m.costo, ...(m.cantidad !== null ? { stock: m.cantidad } : {}) },
      impacto: x.impacto,
      impactoSinDato: x.impactoSinDato,
      notaImpacto: x.notaImpacto ?? "El stock de hoy vendido a ese precio: lo que se perdería (si el costo está mal, es lo que el stock está sobrevaluado).",
      evidencia: { costoSobrePrecio: r2(m.costo / m.precio), ...(x.corregidoCon ? { corregidoCon: x.corregidoCon } : {}) },
      origen: { clave: x.clave, ...x.origen },
      explicacion:
        `${nombre} en ${u.nombre} ${resuelta ? "tuvo" : "tiene"} el precio (${pesos(m.precio)} por ${unidad === "kg" ? "kilo" : unidad === "piezas" ? "pieza" : "unidad"}) por debajo del costo (${pesos(m.costo)}).` +
        (x.comprobada ? ` El costo es ${veces(m.costo / m.precio)} veces el precio: uno de los dos está mal cargado.` : "") +
        (resuelta ? ` Se corrigió el ${x.corregidoCon.instante.slice(0, 10)} a ${pesos(x.corregidoCon.precioNuevo)}.` : ""),
      correccion: resuelta
        ? { herramienta: null, texto: "Ya está corregido. Las ventas a ese precio quedan como se cobraron (las lista venta_por_debajo_del_costo)." }
        : x.comprobada
          ? { herramienta: "cambiar_costo", texto: "El costo parece mal cargado (muchas veces el precio): mirarlo con consultar_historial_precios y corregirlo con cambiar_costo o deshacer_cambio_precio; si el que está mal es el precio, cambiar_precio_venta." }
          : { herramienta: "cambiar_precio_venta", texto: "Poner un precio por encima del costo con cambiar_precio_venta." },
      estado: x.estado,
    },
    ctx.umbrales
  );
}

// El primer día de la tabla de costos posterior a `dia`. La tabla va en días
// crecientes (`costosPorDia`); sus días se listan una vez por tabla y se buscan
// por bisección (AUD-53, 2026-12-20): armar la lista de nuevo por cada renglón
// de venta del período era la mitad del tiempo de `ventasContraElLibro`.
const DIAS_DE_LA_TABLA = new WeakMap();
function diaSiguienteCon(costos, dia) {
  if (!DIAS_DE_LA_TABLA.has(costos)) DIAS_DE_LA_TABLA.set(costos, [...costos.keys()]);
  const dias = DIAS_DE_LA_TABLA.get(costos);
  let [a, z] = [0, dias.length];
  while (a < z) {
    const m = (a + z) >> 1;
    if (dias[m] > dia) z = m;
    else a = m + 1;
  }
  return dias[a];
}

/**
 * EL COSTO QUE CONGELÓ LA VENTA CONTRA EL DEL LIBRO DE COSTOS. Por producto y
 * día: el costo por unidad de stock de la venta (`precioCosto × cantidad ÷
 * cantidadStock`) contra el del motor ese día y el siguiente (un cambio de costo
 * del día puede haber entrado en la venta antes del corte). Se marca solo si
 * está lejos de los dos.
 */
/**
 * LAS VENTAS COMPARADAS CON EL LIBRO, EN LA MISMA UNIDAD. Los dos costos van
 * por unidad de `StockLocal.cantidad`: el del libro es el de
 * `costoPorUnidadFisica` (por el motor), y el de la venta es lo que congeló el
 * renglón dividido por lo que descontó del stock (`precioCosto × cantidad /
 * cantidadStock`), que es la misma unidad. Una sola lectura para los dos
 * detectores que miran esto: el de costo histórico y el de costo por pack.
 *
 * `pack` es el factor cuando los dos difieren justo por el factor del pack (de
 * la ficha o de la versión del costo de ese día): eso es un costo por pack, y
 * lo dice UN detector, el de costo multiplicado por el pack, no el de costo
 * histórico.
 *
 * Exportada para `scripts/auditoria/costo-doble-conversion.mjs`, que la corre
 * tal cual sobre todo el historial: así el script y el chequeo cuentan las
 * mismas filas con el mismo criterio, y no hay una segunda copia que se aparte.
 */
export function ventasContraElLibro(ctx, u) {
  return ctx.una(`ventasContraElLibro|${u.id}`, async () => {
    const U = ctx.umbrales;
    const lejos = (a, b) => !(b > 0) || a / b >= U.costoHistoricoVeces || a / b <= 1 / U.costoHistoricoVeces;
    const { conCosto } = await ventasDelPeriodo(ctx, u);
    const cadenas = new Map((await ctx.motor(u)).cadenas.map((c) => [c.productoLocalId, c]));
    const fichas = await ctx.fichas(u);
    const out = [];
    for (const f of conCosto) {
      const pl = Number(f.productoLocalId);
      if (!cadenas.has(pl)) continue;
      const costos = await ctx.costosPorDia(u, pl);
      const dia = costos.get(f.dia) ?? null;
      const siguiente = diaSiguienteCon(costos, f.dia);
      const otro = siguiente ? costos.get(siguiente) : null;
      if (!(dia?.costo > 0)) continue;
      const registrado = Number(f.costoPorUnidad);
      if (!lejos(registrado, dia.costo) || (otro?.costo > 0 && !lejos(registrado, otro.costo))) continue;
      const factores = [...new Set([fichas.get(pl)?.base?.factor_pack, dia.base?.factorPack].map(Number).filter((n) => n > 1))];
      const pack = esElPack(registrado / dia.costo, factores, U.costoPorPackTolerancia);
      out.push({ f, pl, c: cadenas.get(pl), dia, otro, registrado, pack });
    }
    return out;
  });
}

async function costosHistoricos(ctx) {
  const U = ctx.umbrales;
  const out = [];
  for (const u of ctx.ubicaciones) {
    // La diferencia justo por el factor del pack es del detector de costo por pack.
    for (const { f, pl, c, dia, otro, registrado } of (await ventasContraElLibro(ctx, u)).filter((x) => !x.pack)) {
      const q = Number(f.cantidadStock);
      const unidad = unidadDe(dia.unidadFisica);
      out.push(
        anomalia(
          {
            tipo: TIPO_COSTOS.COSTO_HISTORICO,
            familia: FAMILIA.COSTOS,
            clase: CLASE.EVENTO,
            comprobada: false,
            ubicacion: ubicacionDe(u),
            producto: { id: c.productoBaseId, productoLocalId: pl, nombre: c.identidad?.nombre ?? null },
            fecha: f.primera,
            usuario: { sinDato: true, motivo: "El costo lo congela el sistema al vender, no una persona." },
            esperado: { unidad, costoPorUnidadDelLibro: dia.costo, ...(otro?.costo > 0 && otro.costo !== dia.costo ? { costoPorUnidadDespuesDelCorte: otro.costo } : {}) },
            registrado: { unidad, costoPorUnidadDeLaVenta: registrado, renglones: f.renglones, cantidad: q },
            impacto: (dia.costo - registrado) * q,
            notaImpacto: "Cuánto está mal medida la ganancia de esas ventas: (costo del libro − costo congelado) × cantidad.",
            evidencia: { veces: r2(registrado / dia.costo) },
            origen: origenDeVentas(`ventas-costo:${pl}:${f.dia}:${f.costoPorUnidad}`, f),
            explicacion: `${c.identidad?.nombre ?? "El producto"} en ${u.nombre}: las ventas del ${f.dia} congelaron un costo de ${pesos(registrado)} por ${unidad === "kg" ? "kilo" : "unidad"} y el Libro de Costos dice ${pesos(dia.costo)} (${veces(registrado / dia.costo)} veces). La ganancia de esas ventas está mal medida.`,
            correccion: { herramienta: null, texto: "No hay herramienta que cambie el costo de una venta hecha: mirar la conversión del producto (ver_producto) por si las próximas ventas van a congelar lo mismo." },
            estado: ESTADO_ANOMALIA.PENDIENTE,
          },
          U
        )
      );
    }
  }
  return out;
}

/**
 * EL COSTO POR PACK QUE SE VE EN LAS VENTAS. El detector de costo por pack
 * miraba solo los cambios del libro de un día al otro, así que un costo que ya
 * estaba mal por el factor antes del período —o un producto "unidad" con
 * factor, cuyo libro no divide y cuyo POS sí— no aparecía nunca. Acá: las
 * ventas cuyo costo congelado, en la unidad del stock, difiere del libro de
 * ese día justo por el factor del pack. Uno por producto, con sus días.
 */
async function packEnVentas(ctx) {
  const U = ctx.umbrales;
  const out = [];
  for (const u of ctx.ubicaciones) {
    const porProducto = new Map();
    for (const x of (await ventasContraElLibro(ctx, u)).filter((y) => y.pack)) {
      if (!porProducto.has(x.pl)) porProducto.set(x.pl, []);
      porProducto.get(x.pl).push(x);
    }
    for (const [pl, xs] of porProducto) {
      const { c, dia, pack } = xs[0];
      const ultimo = xs[xs.length - 1];
      const unidad = unidadDe(dia.unidadFisica);
      const q = xs.reduce((s, x) => s + Number(x.f.cantidadStock), 0);
      const impacto = r2(xs.reduce((s, x) => s + (x.dia.costo - x.registrado) * Number(x.f.cantidadStock), 0));
      const hoy = (await ctx.cadenasDeHoy(u)).get(pl)?.valor ?? null;
      const sigue = !(hoy?.costoFinal > 0) || esElPack(ultimo.registrado / hoy.costoFinal, [pack], U.costoPorPackTolerancia) !== null;
      const nombre = c.identidad?.nombre ?? "El producto";
      out.push(
        anomalia(
          {
            tipo: TIPO_COSTOS.POR_PACK,
            familia: FAMILIA.COSTOS,
            clase: CLASE.EVENTO,
            comprobada: false,
            gravedadMinima: sigue ? GRAVEDAD.MEDIA : GRAVEDAD.BAJA,
            ubicacion: ubicacionDe(u),
            producto: { id: c.productoBaseId, productoLocalId: pl, nombre: c.identidad?.nombre ?? null },
            fecha: xs[0].f.primera,
            usuario: { sinDato: true, motivo: "El costo lo congela el sistema al vender, no una persona." },
            esperado: { unidad, costoPorUnidadDelLibro: r2(dia.costo) },
            registrado: { unidad, costoPorUnidadDeLaVenta: xs[0].registrado, dias: xs.map((x) => x.f.dia), renglones: xs.reduce((s, x) => s + x.f.renglones, 0), cantidad: q },
            impacto,
            notaImpacto: "Cuánto está mal medida la ganancia de esas ventas: (costo del libro − costo congelado) × cantidad, en la unidad del stock.",
            evidencia: { factorDelPack: pack, veces: r2(xs[0].registrado / dia.costo), deLasVentas: true, costoDeHoy: hoy?.costoFinal ?? null },
            origen: { clave: `pack-venta:${pl}`, tipo: "ventas del período", dias: xs.map((x) => x.f.dia), ventas: [...new Set(xs.flatMap((x) => (x.f.ventas ?? []).map(Number)))].slice(0, 20) },
            explicacion:
              `${nombre} en ${u.nombre}: las ventas ${xs.length === 1 ? `del ${xs[0].f.dia}` : `de ${xs.length} días`} congelaron ${pesos(xs[0].registrado)} por ${unidad === "kg" ? "kilo" : "unidad"} ` +
              `y el Libro de Costos dice ${pesos(dia.costo)}: es justo el factor del pack (${pack}). Uno de los dos es el costo del bulto aplicado a la unidad, o al revés.`,
            correccion: { herramienta: "cambiar_presentacion", texto: "Revisar con ver_producto la unidad de medida, el factor del pack y el costo cargado, y corregir la presentación (previsualizar_cambiar_presentacion y cambiar_presentacion) o el costo (cambiar_costo)." },
            estado: sigue ? ESTADO_ANOMALIA.PENDIENTE : ESTADO_ANOMALIA.RESUELTA,
          },
          U
        )
      );
    }
  }
  return out;
}

/**
 * LAS RECETAS DE COMBO. El costo y los componentes son los de `getCombo`, el
 * de la pantalla de combos. Se marca el costo muy por encima del precio, y un
 * componente por kilo con una cantidad que parece de gramos.
 *
 * UNA CAUSA, UN INCIDENTE: los descuentos desproporcionados que hicieron las
 * ventas de ese combo (150 kg de barra por tarta) van adentro, en la
 * evidencia, con su impacto sumado. El detector de movimientos ya no los saca.
 */
async function recetasDeCombo(ctx) {
  const U = ctx.umbrales;
  const out = [];
  for (const { u, dto, unidades, gramos, precio, razon, comprobada } of await recetasConError(ctx)) {
    const delCombo = await ventasDeCombosConError(ctx, u);
    const { desproporcionados } = await movimientosAnomalos(ctx, u);
    const ventas = desproporcionados.filter(({ m }) => delCombo.get(m.id)?.receta?.dto?.productoLocalId === dto.productoLocalId).map(({ m }) => m);
    const deLaReceta = precio > 0 ? precio - dto.costoTotal : null;
    const deLasVentas = ventas.length && ventas.every((m) => m.efecto !== null) ? ventas.reduce((s, m) => s + aPesos(m.efecto), 0) : ventas.length ? null : 0;
    const impacto = deLaReceta === null || deLasVentas === null ? deLaReceta : r2(deLaReceta + deLasVentas);
    const nombres = new Map(dto.componentes.map((x) => [x.componenteProductoLocalId, x.nombre]));
    const textoVentas = ventas.length
      ? ` Sus ventas descontaron de más: ${ventas.map((m) => `${cantidad(Math.abs(deMilesimas(m.delta)))} de ${nombres.get(m.productoLocalId) ?? "un componente"} el ${m.dia}`).join("; ")}` +
        (deLasVentas === null ? "." : `, ${pesos(deLasVentas)} en el valor del stock.`)
      : "";
    out.push(
      anomalia(
        {
          tipo: TIPO_COSTOS.COMBO,
          familia: FAMILIA.COSTOS,
          clase: CLASE.ESTADO,
          comprobada,
          gravedadMinima: comprobada ? GRAVEDAD.ALTA : GRAVEDAD.MEDIA,
          ubicacion: ubicacionDe(u),
          producto: { id: dto.baseId, productoLocalId: dto.productoLocalId, nombre: dto.nombre },
          fecha: ventas[0]?.instante ?? null,
          usuario: { sinDato: true, motivo: "La receta del combo no guarda quién la cargó: se ve en la Bitácora (consultar_bitacora)." },
          esperado: { costoMaximo: r2(precio), nota: "Un combo cuesta menos que su precio." },
          registrado: { precio, costo: dto.costoTotal, componentes: dto.componentes.map((x) => ({ nombre: x.nombre, cantidad: x.cantidad, unidad: unidades.get(x.componenteBaseId) ?? null, costoUnitario: x.costoUnitario, costoLinea: x.costoLinea })) },
          impacto,
          notaImpacto: ventas.length
            ? "Por cada combo, precio − costo de la receta, más lo que descontaron del stock, a costo del día, las ventas del período que salieron desproporcionadas por esa receta. Los dos están separados en la evidencia."
            : "Por cada combo: precio − costo de la receta. Con esa receta, cada venta descuenta del stock lo que dice la receta.",
          evidencia: {
            ...(razon !== null ? { costoSobrePrecio: r2(razon) } : {}),
            ...(gramos.length ? { cantidadesQueParecenGramos: gramos.map((x) => ({ nombre: x.nombre, cantidad: x.cantidad, seriaEnKilos: x.cantidad / 1000 })) } : {}),
            ...(ventas.length
              ? {
                  impactoDeLaReceta: deLaReceta,
                  impactoDeLasVentas: deLasVentas,
                  ventasQueDescontaronDeMas: ventas.map((m) => ({
                    movimientoId: m.id,
                    productoLocalId: m.productoLocalId,
                    componente: nombres.get(m.productoLocalId) ?? null,
                    cantidad: deMilesimas(m.delta),
                    dia: m.dia,
                    instante: m.instante,
                    ventaId: delCombo.get(m.id)?.ventaId ?? null,
                    impacto: m.efecto === null ? null : aPesos(m.efecto),
                  })),
                }
              : {}),
          },
          origen: { clave: `receta:${dto.productoLocalId}`, tipo: "receta del combo", productoLocalId: dto.productoLocalId },
          explicacion:
            `El combo ${dto.nombre} en ${u.nombre} cuesta ${pesos(dto.costoTotal)} por su receta y se vende a ${pesos(precio)}` +
            (razon !== null ? ` (${veces(razon)} veces el precio).` : ".") +
            (gramos.length ? ` ${gramos.map((x) => `${x.nombre} va por ${cantidad(x.cantidad)} kg`).join("; ")}: parecen gramos cargados como kilos.` : "") +
            (comprobada ? " La receta está mal cargada." : "") +
            textoVentas,
          correccion: { herramienta: null, texto: "Corregir la receta en Productos → Combos (el chat no tiene herramienta para editar combos): las cantidades de los componentes por kilo van en kilos (150 g = 0,150)." },
          estado: ESTADO_ANOMALIA.PENDIENTE,
        },
        U
      )
    );
  }
  return out;
}

export const DETECTORES_COSTOS = Object.freeze([
  {
    tipo: TIPO_COSTOS.POR_PACK,
    familia: FAMILIA.COSTOS,
    descripcion:
      "El costo por unidad se multiplicó o se dividió justo por el factor del pack de un día al otro, o las ventas congelaron un costo que difiere del libro justo por ese factor: costo del bulto aplicado a la unidad, o al revés.",
    reutiliza: "El costo por unidad física de cada día del motor del Valor del Stock (Libro de Costos), con el factor de la versión de la ficha, y el costo que congelaron las ventas en la misma unidad.",
    resuelve: "deshacer_cambio_precio, cambiar_costo o cambiar_presentacion.",
    detectar: async (ctx) => [...(await saltosDeCosto(ctx, TIPO_COSTOS.POR_PACK)), ...(await packEnVentas(ctx))],
  },
  {
    tipo: TIPO_COSTOS.SALTO,
    familia: FAMILIA.COSTOS,
    descripcion: "Un salto de costo por unidad desproporcionado de un día al otro (por defecto, 5 veces o más, para arriba o para abajo). Un cambio de presentación que se compensa no es salto.",
    reutiliza: "El costo por unidad física de cada día del motor del Valor del Stock (Libro de Costos) y el usuario de su versión.",
    resuelve: "deshacer_cambio_precio o cambiar_costo.",
    detectar: (ctx) => saltosDeCosto(ctx, TIPO_COSTOS.SALTO),
  },
  {
    tipo: TIPO_COSTOS.STOCK_SIN_COSTO,
    familia: FAMILIA.COSTOS,
    descripcion: "Productos con stock que no se pueden valorizar porque no tienen costo.",
    reutiliza: "El motor del Valor del Stock (el grupo sinCosto de consultar_stock_valorizado).",
    resuelve: "cambiar_costo.",
    detectar: stockSinCosto,
  },
  {
    tipo: TIPO_COSTOS.VENTA_SIN_COSTO,
    familia: FAMILIA.COSTOS,
    descripcion: "Ventas que congelaron costo cero: su ganancia está inflada.",
    reutiliza: "Las ventas con su costo histórico (VentaDetalle.precioCosto).",
    resuelve: "cambiar_costo.",
    detectar: ventasSinCosto,
  },
  {
    tipo: TIPO_COSTOS.VENTA_BAJO_COSTO,
    familia: FAMILIA.COSTOS,
    descripcion: "Ventas a un precio por debajo del costo que congelaron (por producto, día y precio).",
    reutiliza: "Las ventas con su costo histórico (VentaDetalle.precioCosto) y, para el estado, el precio y el costo de hoy por unidad física.",
    resuelve: "cambiar_precio_venta o cambiar_costo.",
    detectar: ventasBajoCosto,
  },
  {
    tipo: TIPO_COSTOS.MARGEN_NEGATIVO,
    familia: FAMILIA.COSTOS,
    descripcion: "El precio de venta por debajo del costo (margen negativo): hoy, o hasta un cambio de precio del período que lo corrigió.",
    reutiliza: "El historial de precios (PrecioVentaVersion), el de costos (Libro de Costos, por el motor del Valor del Stock) y el precio por unidad física de consultar_stock_valorizado.",
    resuelve: "cambiar_precio_venta o cambiar_costo.",
    detectar: preciosBajoCosto,
  },
  {
    tipo: TIPO_COSTOS.COSTO_HISTORICO,
    familia: FAMILIA.COSTOS,
    descripcion: "El costo que congeló la venta muy lejos del costo del Libro de Costos de ese día (por defecto, el doble o la mitad).",
    reutiliza: "Las ventas con su costo histórico y el costo de cada día del motor del Valor del Stock.",
    resuelve: "Ninguna herramienta cambia una venta hecha: revisar la conversión del producto.",
    detectar: costosHistoricos,
  },
  {
    tipo: TIPO_COSTOS.COMBO,
    familia: FAMILIA.COSTOS,
    descripcion: "Recetas de combo con cantidades incorrectas: componente por kilo cargado en gramos, o el costo del combo muy por encima de su precio.",
    reutiliza: "El costo del combo de lib/combos (getCombo, el de la pantalla de combos).",
    resuelve: "Productos → Combos.",
    detectar: recetasDeCombo,
  },
]);
