// lib/anomalias/combosVendidos.js
//
// LAS RECETAS DE COMBO MAL CARGADAS Y LO QUE SUS VENTAS DESCONTARON (2026-12-17).
// Solo lectura.
//
// UNA CAUSA, UN INCIDENTE. Un combo con un componente en gramos cargado como
// kilos (TARTA PROMO: Barra Tremblay ×150 kg) descuenta 150 kg de barra en cada
// venta. Esos descuentos son movimientos desproporcionados del componente, y
// salían aparte como "gramos cargados como kilos" en la venta (en pruebas: 150,
// 150 y 300 kg de BARRA TREMBLAY en Ayala). La causa es la receta: van adentro
// del incidente del combo, con su impacto sumado, y no salen solos.
//
// Vive aparte de los dos archivos de detectores porque los dos lo leen: el de
// stock para no sacar esos movimientos (ni el negativo que abrieron), y el de
// costos para sumarlos al combo.

import { getCombo } from "@/lib/combos/service";

/**
 * Las recetas de combo de las ubicaciones con un error: el costo muy por
 * encima del precio, o un componente por kilo con una cantidad que parece de
 * gramos. El costo y los componentes son los de `getCombo`, el de la pantalla
 * de combos. Una vez por llamada.
 */
export function recetasConError(ctx) {
  return ctx.una("recetasConError", async () => {
    const U = ctx.umbrales;
    const out = [];
    const ids = ctx.ubicaciones.map((u) => u.id);
    const combos = await ctx.db.productoLocal.findMany({
      where: { localId: { in: ids }, base: { es_combo: true }, combosComoCombo: { some: {} } },
      select: { id: true, localId: true, base: { select: { id: true, grupoId: true } } },
      orderBy: { id: "asc" },
    });
    for (const k of combos) {
      const u = ctx.ubicaciones.find((x) => x.id === k.localId);
      let dto;
      try {
        dto = await getCombo({ prisma: ctx.db, grupoId: k.base.grupoId, localId: k.localId, productoLocalId: k.id });
      } catch {
        continue;
      }
      const unidades = new Map(
        (await ctx.db.productoBase.findMany({ where: { id: { in: dto.componentes.map((x) => x.componenteBaseId).filter(Boolean) } }, select: { id: true, unidad_medida: true } })).map((b) => [b.id, b.unidad_medida])
      );
      const gramos = dto.componentes.filter((x) => unidades.get(x.componenteBaseId) === "kg" && x.cantidad >= U.comboKilosQueParecenGramos);
      const precio = Number(dto.precio_venta);
      const razon = precio > 0 ? dto.costoTotal / precio : null;
      const caro = razon !== null && razon >= U.comboCostoSobrePrecio;
      if (!caro && !gramos.length) continue;
      out.push({ u, dto, unidades, gramos, precio, razon, comprobada: razon !== null && razon >= U.comboCostoSobrePrecioComprobado });
    }
    return out;
  });
}

/**
 * Los movimientos de VENTA del período de una ubicación que son el descuento
 * de un componente de un combo con la receta mal cargada: id del movimiento →
 * la receta y la venta. Se reconocen como los reconoce la venta del POS: el
 * movimiento lleva el id de la venta (`origenRef`) y la venta congeló ese
 * componente en `VentaDetalleComponente`, en una línea del combo.
 */
export function ventasDeCombosConError(ctx, u) {
  return ctx.una(`ventasDeCombosConError|${u.id}`, async () => ventasDeCombosEntre(ctx, u, await ctx.movimientos(u)));
}

/** Lo mismo entre los movimientos que se le pasan, sean o no del período. */
export async function ventasDeCombosEntre(ctx, u, movs) {
  const recetas = (await recetasConError(ctx)).filter((r) => r.u.id === u.id);
  if (!recetas.length) return new Map();
  const porBase = new Map(recetas.map((r) => [r.dto.baseId, r]));
  const ventas = movs.filter((m) => m.origen === "VENTA" && /^\d+$/.test(m.origenRef ?? ""));
  if (!ventas.length) return new Map();
  const filas = await ctx.db.$queryRaw`
    SELECT p."id" AS "movId", d."ventaId", d."productoBaseId" AS "comboBaseId", vc."cantidad"::text AS "cantidad"
    FROM unnest(${ventas.map((m) => m.id)}::int[], ${ventas.map((m) => Number(m.origenRef))}::int[], ${ventas.map((m) => m.productoLocalId)}::int[]) AS p("id", "ventaId", "productoLocalId")
    JOIN "VentaDetalle" d ON d."ventaId" = p."ventaId" AND d."productoBaseId" = ANY(${[...porBase.keys()]}::int[])
    JOIN "VentaDetalleComponente" vc ON vc."ventaDetalleId" = d."id" AND vc."productoLocalId" = p."productoLocalId"`;
  return new Map(filas.map((f) => [Number(f.movId), { receta: porBase.get(Number(f.comboBaseId)), ventaId: Number(f.ventaId), cantidadDelCombo: Number(f.cantidad) }]));
}
