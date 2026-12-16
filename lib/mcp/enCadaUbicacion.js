// lib/mcp/enCadaUbicacion.js
//
// RECORRER LAS UBICACIONES QUE EL USUARIO PUEDE VER, una por una, con la misma
// regla del ERP que elige un `localId`. Vivía adentro de `herramientas.js`; se
// mudó tal cual (2026-12-16) para que consultar_stock_valorizado lo use sin
// importar `herramientas.js`, que la importa a ella.

import { GET as rutaLocalesOpciones } from "@/app/api/locales/opciones/route";

/** Hasta cuántas ubicaciones se recorren sin local. */
export const MAX_UBICACIONES = 30;

/**
 * Corre `fn(consultarDeEsaUbicacion, ubicacion)` en cada ubicación que el
 * usuario puede ver —la lista de `/api/locales/opciones`, la misma del selector
 * de local— y devuelve las que contestaron bien. Si ninguna contestó bien,
 * devuelve la primera respuesta mala: es la que dice qué falta.
 */
export async function enCadaUbicacion(consultar, ctx, fn) {
  const opciones = await consultar(rutaLocalesOpciones, "/api/locales/opciones");
  if (opciones.status !== 200 || !opciones.datos?.ok) return { respuesta: opciones };
  const buenas = [];
  let primeraMala = null;
  const todas = opciones.datos.items || [];
  // Las que quedan afuera del tope se dicen (2026-12-10): antes se cortaban en silencio.
  const afuera = todas.slice(MAX_UBICACIONES).map((u) => ({ localId: u.id, ubicacion: u.nombre }));
  for (const u of todas.slice(0, MAX_UBICACIONES)) {
    const en = await ctx.enUbicacion(u.id);
    if (!en.ok) continue;
    const r = await fn(en.consultar, u);
    if (r.status === 200 && r.datos?.ok !== false) buenas.push({ ubicacion: u, datos: r.datos });
    else primeraMala ??= r;
  }
  if (!buenas.length) return { respuesta: primeraMala ?? { status: 404, datos: { ok: false, error: "No hay ubicaciones para consultar." } } };
  return { buenas, afuera };
}

/**
 * Lo que una consulta sin local NO miró, dicho en la respuesta: cuántas
 * ubicaciones quedaron afuera del tope y cuáles, para pedirlas con localId.
 */
export function conUbicacionesAfuera(datos, afuera = []) {
  if (!afuera.length) return datos;
  return {
    ...datos,
    ubicacionesSinMirar: {
      cantidad: afuera.length,
      aviso: `Se miraron las primeras ${MAX_UBICACIONES} ubicaciones y quedaron afuera ${afuera.length}: para esas, pasá su localId.`,
      ubicaciones: afuera,
    },
  };
}
