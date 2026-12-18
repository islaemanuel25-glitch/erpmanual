// LOS RENGLONES DE VENTA CON EL COSTO DIVIDIDO DOS VECES POR EL PACK (INC-0016).
//
// Una sola selección para las tres cosas que la necesitan: la auditoría de
// solo lectura (`scripts/auditoria/costo-doble-conversion.mjs`), el generador
// de la migración que repara (`scripts/correcciones/generarReparacionCostoDividido.mjs`)
// y sus candados. Nadie más decide qué renglón está mal ni cuánto tenía que costar.
//
// ── EL CRITERIO ─────────────────────────────────────────────────────────────
//
// Es el del chequeo `costo_multiplicado_por_pack`: se corre `ventasContraElLibro`
// (`detectoresCostos.js`), la misma función, con el mismo contexto y los mismos
// umbrales, y de cada grupo que marca por el factor del pack se bajan sus
// renglones con la misma cuenta (`round(precioCosto × cantidad ÷ cantidadStock, 2)`).
// Un renglón es REPARABLE si además:
//
//   · es de una venta interna (tiene transferencia);
//   · la venta pasó por la corrección económica de la recepción
//     (`VentaCorreccion` RECEPCION_TRANSFERENCIA), que es donde nació el defecto;
//   · su costo congelado por unidad de stock es el del libro ÷ el factor, al
//     centavo (`firmaExacta`). La tolerancia se mide en la escala guardada —el
//     costo que se ve—: multiplicar 251,11 por 15 da 3.766,65 y no 3.766,67,
//     porque el centavo del redondeo se multiplica con él.
//
// El costo correcto es el del Libro de Costos del DÍA DE LA VENTA (`dia` del
// detector), nunca el vigente de hoy. Fuente: `FUENTE_DEL_COSTO.LIBRO`.
//
// ── LOS DÍAS SIN LIBRO (Emanuel, 2026-12-17) ────────────────────────────────
//
// El libro empieza el 30/09/2026 y el defecto ya estaba en septiembre. Para un
// renglón EXPUESTO a la causa —de una venta interna corregida por la recepción,
// de un producto con pack, y cuyo renglón original, el que guarda
// `snapshotAntes` de la corrección, estaba vendido en unidades
// (`cantidadStock ÷ cantidad` distinto del factor)— de un día sin costo en el
// libro, la segunda fuente es el PRECIO de una venta al costo: en una venta
// `COSTO_PURO` lo cobrado ES el costo. Es el error si el costo congelado por
// unidad de stock × el factor es el precio cobrado por unidad de stock
// (`subtotal ÷ cantidadStock`), al centavo; el costo correcto es ese precio en
// la escala del renglón y la ganancia, cero. Fuente:
// `FUENTE_DEL_COSTO.VENTA_AL_COSTO`.
//
// Se mide por unidad de stock, como el detector, y no campo contra campo: el
// renglón de bultos que partía la corrección vieja quedaba con el precio y el
// costo DE LA UNIDAD y la cantidad en bultos ("2 packs a $ 3.750"), así que
// `precioCosto × factor` contra `precio` no coincidía nunca ahí, estando roto.
//
// Uno expuesto de un día sin libro que no es `COSTO_PURO`, o cuyo costo no es
// ni el precio ni el precio ÷ factor, no se repara y no aborta: va a
// `sinFuente`. Uno `COSTO_PURO` cuyo costo ya es el precio está bien y no se
// lista.
//
// ── LA SEGUNDA FIRMA: CANTIDAD EN UNIDADES CON COSTO POR BULTO (INC-0017) ───
//
// La venta 15234 (#1164, 07/09/2026): renglones vendidos por bulto que la
// corrección de la recepción dejó con la CANTIDAD en unidades y el precio y el
// costo del bulto —el remito viejo salía en UNIDAD sin presentación y la
// recepción le daba factor 1—, con ganancia subtotal − cantidad × costo del
// bulto. Philips 20 común: 20 a $ 54.594, subtotal $ 109.188, −$ 982.692.
//
// Firma (`tieneLaFirmaDeCantidadEnUnidades`): venta interna corregida por la
// recepción, cantidad = cantidadStock, subtotal = cantidad ÷ factor × precio y
// costo por unidad de stock ÷ factor = lo cobrado por unidad de stock, al
// centavo. El factor es el de la FECHA DE LA VENTA: el del renglón original
// congelado en `snapshotAntes` de la corrección, y si el libro tiene ese día,
// el suyo tiene que coincidir. Sin factor de la fecha, con dos, con uno que el
// libro contradice, o en una venta que no fue al costo: `sinFuente`, sin
// reparar y sin abortar. Reparable: costo por unidad de stock = el precio del
// renglón llevado a la unidad (lo cobrado ÷ la cantidad), ganancia cero, fuente
// `FUENTE_DEL_COSTO.PRECIO_DEL_RENGLON`. Cada renglón y cada sin fuente dice
// su `firma` (`FIRMA`).
//
// ── LO QUE HACE ABORTAR UNA REPARACIÓN ──────────────────────────────────────
//
//   · `comerciales`: un renglón de una venta comercial con cualquiera de las dos
//     firmas. La
//     causa es de la recepción, que una venta comercial no tiene: si aparece,
//     el criterio está encontrando otra cosa y no se repara nada a ciegas.
//   · `fueraDelDetector`: un renglón expuesto, con costo en el libro y con la
//     firma, que el detector no marcó. Las dos lecturas tienen que coincidir.

import { ventasContraElLibro } from "./detectoresCostos.js";
import { contextoDeAnomalias, hoyParaAnomalias } from "./contexto.js";
import { ubicacionesPorId } from "./chequeos.js";
import { UMBRALES } from "./umbrales.js";
import { TIPO_CORRECCION_RECEPCION } from "../transferencias/correccionEconomica.js";
import { FUENTE_DEL_COSTO, VENTA_AL_COSTO, FIRMA } from "./fuenteDelCosto.js";

/** Un centavo, en la escala guardada del costo por unidad de stock. */
export const TOLERANCIA_DE_LA_FIRMA = 0.01;

export { FUENTE_DEL_COSTO, VENTA_AL_COSTO, FIRMA };

const r2 = (n) => Math.round(Number(n) * 100) / 100;

/** Si el costo congelado por unidad es el del libro dividido por el factor, al centavo. */
export const tieneLaFirma = ({ costoPorUnidadDelLibro, factor, costoPorUnidadCongelado }) =>
  factor > 1 && Math.abs(r2(costoPorUnidadDelLibro / factor) - r2(costoPorUnidadCongelado)) <= TOLERANCIA_DE_LA_FIRMA;

/**
 * INC-0017: la cantidad en unidades con el precio y el costo del bulto. El
 * subtotal es el de los bultos —cantidad ÷ factor × precio— y el costo por
 * unidad de stock, ÷ el factor, es lo cobrado por unidad de stock. Las dos
 * cosas al centavo.
 */
export function tieneLaFirmaDeCantidadEnUnidades({ cantidad, cantidadStock, precio, subtotal, precioCosto, factor }) {
  const q = Number(cantidad);
  const s = Number(cantidadStock);
  if (!(factor > 1) || !(q > 0) || q !== s) return false;
  const congelado = r2((Number(precioCosto) * q) / s);
  return (
    Math.abs(r2((q * Number(precio)) / factor) - Number(subtotal)) <= TOLERANCIA_DE_LA_FIRMA &&
    Math.abs(r2(congelado / factor) - r2(Number(subtotal) / s)) <= TOLERANCIA_DE_LA_FIRMA
  );
}

/**
 * Lo que el renglón tenía que tener: el costo del libro del día, llevado a la
 * escala de SU cantidad —por bulto si es el de bultos, por unidad si es el de
 * sueltas—, como lo deja hoy `lineasCorregidasDeProducto`; y la ganancia contra
 * ese costo, en centavos, como la calcula la corrección.
 */
export function costoReparado({ costoPorUnidadDelLibro, cantidad, cantidadStock, subtotal }) {
  const precioCosto = r2((costoPorUnidadDelLibro * Number(cantidadStock)) / Number(cantidad));
  const ganancia = (Math.round(Number(subtotal) * 100) - Math.round(precioCosto * Number(cantidad) * 100)) / 100;
  return { precioCosto, ganancia };
}

/**
 * Recorre las ubicaciones y devuelve los renglones marcados (con libro o con
 * el precio de la venta al costo), los expuestos sin fuente de costo y el
 * control contra el detector. Solo lee: el `db` puede ser un
 * cliente en nivel LECTURA.
 *
 * @param {object} db
 * @param {{ desde?: string|null, hasta?: string|null, localId?: number|null }} opciones
 */
export async function renglonesDelCostoDividido(db, { desde = null, hasta = null, localId = null } = {}) {
  const hoy = await hoyParaAnomalias(db);
  const [{ primera }] = await db.$queryRaw`
    SELECT to_char(min("libro_stock_dia"(v."fecha")), 'YYYY-MM-DD') AS "primera" FROM "Venta" v`;
  const periodo = { desde: desde ?? primera ?? hoy, hasta: hasta ?? hoy, hoy };
  const ids = localId ? [localId] : (await db.local.findMany({ select: { id: true } })).map((l) => l.id);
  const ubicaciones = await ubicacionesPorId(db, ids);
  const ctx = contextoDeAnomalias(db, { ubicaciones, desde: periodo.desde, hasta: periodo.hasta, hoy, umbrales: UMBRALES });

  const renglones = [];
  const porUbicacion = [];
  const sinFuente = [];
  const fueraDelDetector = [];
  for (const u of ubicaciones) {
    const v = await ctx.motor(u);
    const marcados = (await ventasContraElLibro(ctx, u)).filter((x) => x.pack);
    const contadosPorElDetector = marcados.reduce((a, x) => a + Number(x.f.renglones), 0);
    let bajados = 0;
    for (const { f, pl, c, dia, registrado, pack } of marcados) {
      // Los renglones de ESE grupo del detector: misma ubicación, producto, día
      // del libro y costo por unidad de stock, con los mismos filtros.
      const filas = await db.$queryRaw`
        SELECT d."id" AS "ventaDetalleId", v."id" AS "ventaId", v."numero",
               to_char(v."fecha", 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "fecha",
               d."nombre", d."cantidad"::text AS "cantidad", d."cantidadStock"::text AS "cantidadStock",
               d."precio"::text AS "precio", d."precioCosto"::text AS "precioCosto",
               d."subtotal"::text AS "subtotal", d."ganancia"::text AS "ganancia", d."tipoPrecioAplicado",
               t."id" AS "transferenciaId", ld."nombre" AS "destino",
               EXISTS (SELECT 1 FROM "VentaCorreccion" vc WHERE vc."ventaId" = v."id" AND vc."tipo" = ${TIPO_CORRECCION_RECEPCION}) AS "corregidaPorRecepcion"
        FROM "VentaDetalle" d
        JOIN "Venta" v ON v."id" = d."ventaId"
        LEFT JOIN "Transferencia" t ON t."ventaId" = v."id"
        LEFT JOIN "Local" ld ON ld."id" = t."destinoId"
        WHERE v."localId" = ${u.id} AND v."anuladaEn" IS NULL AND d."esServicio" = false
          AND d."productoLocalId" = ${pl} AND d."cantidad" > 0 AND d."precioCosto" > 0 AND d."cantidadStock" > 0
          AND to_char("libro_stock_dia"(v."fecha"), 'YYYY-MM-DD') = ${f.dia}
          AND round(d."precioCosto" * d."cantidad" / d."cantidadStock", 2) = ${String(f.costoPorUnidad)}::numeric
        ORDER BY v."id", d."id"`;
      bajados += filas.length;
      for (const x of filas) {
        const cantidad = Number(x.cantidad);
        const cantidadStock = Number(x.cantidadStock);
        const subtotal = Number(x.subtotal);
        const tipo = x.transferenciaId ? "interna" : "comercial";
        const corregidaPorRecepcion = x.corregidaPorRecepcion === true;
        const firmaExacta = tieneLaFirma({ costoPorUnidadDelLibro: dia.costo, factor: pack, costoPorUnidadCongelado: registrado });
        const conCantidadEnUnidades = tieneLaFirmaDeCantidadEnUnidades({
          cantidad, cantidadStock, precio: x.precio, subtotal, precioCosto: x.precioCosto, factor: pack,
        });
        renglones.push({
          firma: firmaExacta ? FIRMA.DOBLE_DIVISION : conCantidadEnUnidades ? FIRMA.CANTIDAD_EN_UNIDADES : null,
          ubicacion: u.nombre,
          ubicacionId: u.id,
          fecha: x.fecha,
          dia: f.dia,
          ventaId: Number(x.ventaId),
          numero: Number(x.numero),
          ventaDetalleId: Number(x.ventaDetalleId),
          productoLocalId: pl,
          productoBaseId: c.productoBaseId,
          producto: c.identidad?.nombre ?? x.nombre,
          tipo,
          destino: x.destino ?? null,
          transferenciaId: x.transferenciaId ?? null,
          corregidaPorRecepcion,
          tipoPrecioAplicado: x.tipoPrecioAplicado,
          factorDelPack: pack,
          cantidad,
          cantidadStock,
          precio: Number(x.precio),
          precioCosto: Number(x.precioCosto),
          subtotal,
          ganancia: Number(x.ganancia),
          costoPorUnidadCongelado: registrado,
          fuenteDelCosto: FUENTE_DEL_COSTO.LIBRO,
          costoPorUnidadDelLibro: r2(dia.costo),
          costoPorUnidadDeLaVenta: null,
          costoCorrectoDelRenglon: r2((dia.costo * cantidadStock) / cantidad),
          firmaExacta,
          reparable: tipo === "interna" && corregidaPorRecepcion && firmaExacta,
          despues: costoReparado({ costoPorUnidadDelLibro: dia.costo, cantidad, cantidadStock, subtotal }),
          impacto: r2((dia.costo - registrado) * cantidadStock),
        });
      }
    }

    // ── INC-0017: la cantidad en unidades con el costo del bulto ──────────
    //
    // Los renglones de ventas internas corregidas por la recepción con la
    // cantidad igual a la de stock, con o sin libro. El factor es el de la
    // FECHA DE LA VENTA y lo da la propia venta: el renglón original, congelado
    // en `snapshotAntes` de la corrección, vendido en bultos —`cantidadStock ÷
    // cantidad`—. La ficha de hoy puede tener otro (la Super Pancho Paladini
    // pasó de 24 a 6 el 30/09). Si el libro tiene ese día, su factor tiene que
    // coincidir.
    const deCantidadEnUnidades = new Set();
    const candidatos = await db.$queryRaw`
      SELECT d."id" AS "ventaDetalleId", v."id" AS "ventaId", v."numero", d."productoLocalId", d."productoBaseId",
             to_char(v."fecha", 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "fecha",
             to_char("libro_stock_dia"(v."fecha"), 'YYYY-MM-DD') AS "dia", b."factor_pack" AS "factorDeLaFicha",
             d."nombre", b."nombre" AS "producto", d."cantidad"::text AS "cantidad", d."cantidadStock"::text AS "cantidadStock",
             d."precio"::text AS "precio", d."precioCosto"::text AS "precioCosto",
             d."subtotal"::text AS "subtotal", d."ganancia"::text AS "ganancia", d."tipoPrecioAplicado",
             t."id" AS "transferenciaId", ld."nombre" AS "destino",
             (SELECT array_agg(DISTINCT round((o->>'cantidadStock')::numeric / (o->>'cantidad')::numeric, 3)::text)
                FROM "VentaCorreccion" vc, jsonb_array_elements(vc."snapshotAntes"->'detalles') o
               WHERE vc."ventaId" = v."id" AND vc."tipo" = ${TIPO_CORRECCION_RECEPCION}
                 AND (o->>'productoBaseId')::int = d."productoBaseId"
                 AND (o->>'cantidad')::numeric > 0 AND (o->>'cantidadStock') IS NOT NULL
                 AND (o->>'cantidadStock')::numeric > (o->>'cantidad')::numeric) AS "factoresDeLaVenta"
      FROM "VentaDetalle" d
      JOIN "Venta" v ON v."id" = d."ventaId"
      JOIN "ProductoLocal" pl ON pl."id" = d."productoLocalId"
      JOIN "ProductoBase" b ON b."id" = pl."baseId"
      JOIN "Transferencia" t ON t."ventaId" = v."id"
      LEFT JOIN "Local" ld ON ld."id" = t."destinoId"
      WHERE v."localId" = ${u.id} AND v."anuladaEn" IS NULL AND d."esServicio" = false
        AND d."cantidad" > 0 AND d."cantidad" = d."cantidadStock" AND d."precio" > 0 AND d."precioCosto" > 0
        AND "libro_stock_dia"(v."fecha") BETWEEN ${periodo.desde}::date AND ${periodo.hasta}::date
        AND EXISTS (SELECT 1 FROM "VentaCorreccion" vc WHERE vc."ventaId" = v."id" AND vc."tipo" = ${TIPO_CORRECCION_RECEPCION})
      ORDER BY v."id", d."id"`;
    for (const e of candidatos) {
      const cantidad = Number(e.cantidad);
      const cantidadStock = Number(e.cantidadStock);
      const subtotal = Number(e.subtotal);
      const firmaCon = (factor) =>
        tieneLaFirmaDeCantidadEnUnidades({ cantidad, cantidadStock, precio: e.precio, subtotal, precioCosto: e.precioCosto, factor });
      const factores = (e.factoresDeLaVenta ?? []).map(Number).filter((f) => f > 1);
      const base = {
        ubicacion: u.nombre, firma: FIRMA.CANTIDAD_EN_UNIDADES, ventaId: Number(e.ventaId), numero: Number(e.numero),
        ventaDetalleId: Number(e.ventaDetalleId), dia: e.dia, fecha: e.fecha, producto: e.producto ?? e.nombre, destino: e.destino ?? null,
        tipoPrecioAplicado: e.tipoPrecioAplicado, precioCosto: Number(e.precioCosto), precio: Number(e.precio),
      };
      const sinFuenteCon = (motivo) => {
        sinFuente.push({ ...base, motivo });
        deCantidadEnUnidades.add(base.ventaDetalleId);
      };
      if (factores.length !== 1) {
        // Sin el renglón original en bultos no hay factor de la fecha; con dos,
        // no se sabe cuál. Se lista solo si tiene la forma con el de la ficha
        // o con alguno de los dos.
        const posibles = factores.length ? factores : [Number(e.factorDeLaFicha)];
        if (posibles.some(firmaCon)) {
          sinFuenteCon(factores.length ? `el renglón original tiene más de un factor (${factores.join(", ")})` : "sin el factor de la fecha de la venta");
        }
        continue;
      }
      const [factor] = factores;
      if (!firmaCon(factor)) continue;
      const delLibro = (await ctx.costosPorDia(u, Number(e.productoLocalId))).get(e.dia)?.base?.factorPack;
      if (Number(delLibro) > 0 && Number(delLibro) !== factor) {
        sinFuenteCon(`el factor del libro de ese día (${delLibro}) no es el de la venta (${factor})`);
        continue;
      }
      if (e.tipoPrecioAplicado !== VENTA_AL_COSTO) {
        sinFuenteCon(`no es una venta al costo (${e.tipoPrecioAplicado ?? "sin tipo"})`);
        continue;
      }
      // El precio del renglón es el del bulto y la venta fue al costo: el costo
      // por unidad de stock es lo cobrado por unidad de stock.
      const precioPorUnidad = subtotal / cantidadStock;
      const precioCosto = r2((precioPorUnidad * cantidadStock) / cantidad);
      deCantidadEnUnidades.add(base.ventaDetalleId);
      // Si el detector ya lo había bajado (un día con libro), queda esta lectura.
      const i = renglones.findIndex((r) => r.ventaDetalleId === base.ventaDetalleId);
      if (i > -1) renglones.splice(i, 1);
      renglones.push({
        ...base,
        ubicacionId: u.id,
        productoLocalId: Number(e.productoLocalId),
        productoBaseId: Number(e.productoBaseId),
        tipo: "interna",
        transferenciaId: Number(e.transferenciaId),
        corregidaPorRecepcion: true,
        factorDelPack: factor,
        cantidad,
        cantidadStock,
        subtotal,
        ganancia: Number(e.ganancia),
        costoPorUnidadCongelado: r2((Number(e.precioCosto) * cantidad) / cantidadStock),
        fuenteDelCosto: FUENTE_DEL_COSTO.PRECIO_DEL_RENGLON,
        costoPorUnidadDelLibro: null,
        costoPorUnidadDeLaVenta: Math.round(precioPorUnidad * 10000) / 10000,
        costoCorrectoDelRenglon: precioCosto,
        firmaExacta: true,
        reparable: true,
        // Venta al costo: lo cobrado es el costo, ganancia cero.
        despues: { precioCosto, ganancia: 0 },
        impacto: r2(Number(e.ganancia)),
      });
    }

    // ── Los expuestos a la causa, con o sin libro ──────────────────────────
    const marcadosIds = new Set(renglones.filter((r) => r.ubicacionId === u.id).map((r) => r.ventaDetalleId));
    const expuestos = await db.$queryRaw`
      SELECT d."id" AS "ventaDetalleId", v."id" AS "ventaId", v."numero", d."productoLocalId", d."productoBaseId",
             to_char(v."fecha", 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "fecha",
             to_char("libro_stock_dia"(v."fecha"), 'YYYY-MM-DD') AS "dia", b."factor_pack" AS "factor",
             round(d."precioCosto" * d."cantidad" / d."cantidadStock", 2)::text AS "costoPorUnidad",
             d."nombre", b."nombre" AS "producto", d."cantidad"::text AS "cantidad", d."cantidadStock"::text AS "cantidadStock",
             d."precio"::text AS "precio", d."precioCosto"::text AS "precioCosto",
             d."subtotal"::text AS "subtotal", d."ganancia"::text AS "ganancia", d."tipoPrecioAplicado",
             t."id" AS "transferenciaId", ld."nombre" AS "destino"
      FROM "VentaDetalle" d
      JOIN "Venta" v ON v."id" = d."ventaId"
      JOIN "ProductoLocal" pl ON pl."id" = d."productoLocalId"
      JOIN "ProductoBase" b ON b."id" = pl."baseId"
      JOIN "Transferencia" t ON t."ventaId" = v."id"
      LEFT JOIN "Local" ld ON ld."id" = t."destinoId"
      WHERE v."localId" = ${u.id} AND v."anuladaEn" IS NULL AND d."esServicio" = false
        AND d."cantidad" > 0 AND d."precioCosto" > 0 AND d."cantidadStock" > 0
        AND b."factor_pack" > 1
        AND "libro_stock_dia"(v."fecha") BETWEEN ${periodo.desde}::date AND ${periodo.hasta}::date
        AND EXISTS (
          SELECT 1 FROM "VentaCorreccion" vc, jsonb_array_elements(vc."snapshotAntes"->'detalles') o
          WHERE vc."ventaId" = v."id" AND vc."tipo" = ${TIPO_CORRECCION_RECEPCION}
            AND (o->>'productoBaseId')::int = d."productoBaseId"
            AND (o->>'cantidad')::numeric > 0 AND (o->>'cantidadStock') IS NOT NULL
            AND (o->>'cantidadStock')::numeric / (o->>'cantidad')::numeric <> b."factor_pack")
      ORDER BY v."id", d."id"`;
    for (const e of expuestos) {
      // Un renglón de la firma del INC-0017 no es de esta causa: su costo es
      // del bulto, no dividido. Ya está decidido arriba.
      if (deCantidadEnUnidades.has(Number(e.ventaDetalleId))) continue;
      const costos = await ctx.costosPorDia(u, Number(e.productoLocalId));
      const libro = costos.get(e.dia)?.costo;
      const base = { ubicacion: u.nombre, ventaId: Number(e.ventaId), ventaDetalleId: Number(e.ventaDetalleId), dia: e.dia };
      if (!(libro > 0)) {
        // ── Día sin libro: la venta al costo, o a la lista sin fuente ─────────
        const factor = Number(e.factor);
        const cantidad = Number(e.cantidad);
        const cantidadStock = Number(e.cantidadStock);
        const subtotal = Number(e.subtotal);
        const congelado = Number(e.costoPorUnidad);
        // Lo cobrado por unidad de stock, sin redondear: el costo en una venta al costo.
        const precioPorUnidad = subtotal / cantidadStock;
        const alCosto = e.tipoPrecioAplicado === VENTA_AL_COSTO;
        if (alCosto && Math.abs(r2(precioPorUnidad) - congelado) <= TOLERANCIA_DE_LA_FIRMA) continue; // ya está bien
        if (!alCosto || !tieneLaFirma({ costoPorUnidadDelLibro: precioPorUnidad, factor, costoPorUnidadCongelado: congelado })) {
          sinFuente.push({
            ...base, firma: FIRMA.DOBLE_DIVISION, numero: Number(e.numero), fecha: e.fecha, producto: e.producto ?? e.nombre, destino: e.destino ?? null,
            tipoPrecioAplicado: e.tipoPrecioAplicado, precioCosto: Number(e.precioCosto), precio: Number(e.precio),
            motivo: alCosto ? "el costo no es el precio ÷ el factor" : `no es una venta al costo (${e.tipoPrecioAplicado ?? "sin tipo"})`,
          });
          continue;
        }
        const precioCosto = r2((precioPorUnidad * cantidadStock) / cantidad);
        renglones.push({
          firma: FIRMA.DOBLE_DIVISION,
          ubicacion: u.nombre,
          ubicacionId: u.id,
          fecha: e.fecha,
          dia: e.dia,
          ventaId: Number(e.ventaId),
          numero: Number(e.numero),
          ventaDetalleId: Number(e.ventaDetalleId),
          productoLocalId: Number(e.productoLocalId),
          productoBaseId: Number(e.productoBaseId),
          producto: e.producto ?? e.nombre,
          tipo: "interna",
          destino: e.destino ?? null,
          transferenciaId: Number(e.transferenciaId),
          corregidaPorRecepcion: true,
          tipoPrecioAplicado: e.tipoPrecioAplicado,
          factorDelPack: factor,
          cantidad,
          cantidadStock,
          precio: Number(e.precio),
          precioCosto: Number(e.precioCosto),
          subtotal,
          ganancia: Number(e.ganancia),
          costoPorUnidadCongelado: congelado,
          fuenteDelCosto: FUENTE_DEL_COSTO.VENTA_AL_COSTO,
          costoPorUnidadDelLibro: null,
          costoPorUnidadDeLaVenta: Math.round(precioPorUnidad * 10000) / 10000,
          costoCorrectoDelRenglon: precioCosto,
          firmaExacta: true,
          reparable: true,
          // En una venta al costo lo cobrado es el costo: ganancia cero.
          despues: { precioCosto, ganancia: 0 },
          impacto: r2(Number(e.ganancia)),
        });
        continue;
      }
      const firma = tieneLaFirma({ costoPorUnidadDelLibro: libro, factor: Number(e.factor), costoPorUnidadCongelado: Number(e.costoPorUnidad) });
      if (firma && !marcadosIds.has(base.ventaDetalleId)) fueraDelDetector.push({ ...base, costoPorUnidadDelLibro: r2(libro), costoPorUnidadCongelado: Number(e.costoPorUnidad) });
    }

    porUbicacion.push({
      ubicacion: u.nombre,
      alcance: { desde: v.alcance?.desdeValorizado ?? null, hasta: v.alcance?.hastaValorizado ?? null },
      productosMarcados: new Set(marcados.map((x) => x.pl)).size,
      renglonesDelDetector: contadosPorElDetector,
      renglonesBajados: bajados,
      coincide: contadosPorElDetector === bajados,
    });
  }
  return { periodo, porUbicacion, renglones, sinFuente, fueraDelDetector };
}

/**
 * Qué se repara y por qué no se puede. `motivos` vacío = se puede generar la
 * reparación; con algo adentro, no se escribe nada. `sinFuente` no aborta: se
 * informa y no se repara.
 */
export function seleccionDeLaReparacion({ porUbicacion, renglones, sinFuente, fueraDelDetector }) {
  const reparar = renglones.filter((r) => r.reparable);
  const comerciales = renglones.filter((r) => r.tipo === "comercial" && r.firma);
  const motivos = [];
  if (comerciales.length) motivos.push(`${comerciales.length} renglón(es) de venta comercial con la firma: ${comerciales.map((r) => `venta ${r.ventaId} renglón ${r.ventaDetalleId}`).join(", ")}`);
  if (fueraDelDetector.length) motivos.push(`${fueraDelDetector.length} renglón(es) con la firma que el detector no marcó: ${fueraDelDetector.map((r) => `venta ${r.ventaId} renglón ${r.ventaDetalleId}`).join(", ")}`);
  const descuadradas = porUbicacion.filter((u) => !u.coincide);
  if (descuadradas.length) motivos.push(`el detector y los renglones bajados no coinciden en: ${descuadradas.map((u) => u.ubicacion).join(", ")}`);
  return { reparar, comerciales, motivos, sinFuente };
}
