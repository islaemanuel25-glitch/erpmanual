// lib/diagnostico/llamadasMcp.js
//
// EL REGISTRO DE LLAMADAS DEL MCP, LEÍDO PARA DIAGNOSTICAR (2026-12-08).
//
// Cada llamada a una herramienta ya dejaba su fila en `McpLlamada`
// (`registrarLlamada`, en `lib/mcp/servidorMcp.js`): quién, qué herramienta,
// argumentos, duración y el error. Le faltaba decir CÓMO terminó sin tener que
// leer el texto —bien, con error, o rechazada por permiso o por la
// confirmación de dos pasos— y borrarse sola. Las dos cosas viven acá.
//
// ── LO QUE SE BORRA A LOS 30 DÍAS, Y LO QUE NO ─────────────────────────────
//
// Las de más de 30 días, salvo las que anotó una sesión de prueba
// (`PruebaErpRegistro.mcpLlamadaId`): de esos argumentos y de esa respuesta
// sale cómo revertirla (`lib/mcp/reversionDePrueba.js`), y borrarlos dejaría
// la prueba sin forma de volverse atrás. Lo que la llamada escribió en el
// negocio queda igual en la Bitácora, que no se borra.

import { MOTIVO_CONFIRMACION } from "@/lib/mcp/confirmaciones";

export const ESTADO_LLAMADA = Object.freeze({
  BIEN: "BIEN",
  ERROR: "ERROR",
  RECHAZADA_PERMISO: "RECHAZADA_PERMISO",
  RECHAZADA_CONFIRMACION: "RECHAZADA_CONFIRMACION",
});

/** Cuántos días se conserva una llamada. */
export const DIAS_LLAMADAS = 30;
const DIA_MS = 24 * 60 * 60 * 1000;
const MOTIVOS_DE_CONFIRMACION = Object.values(MOTIVO_CONFIRMACION);

/**
 * Cómo terminó una llamada. `rechazo` lo pone `correrHerramienta` cuando la
 * frenó él mismo (permiso, confirmación ausente o de otra herramienta); si no,
 * se mira la respuesta: un 403 es permiso, y un error que empieza con uno de
 * los motivos de `confirmaciones.js` (vencida, usada, desconocida, cambió) es
 * de la confirmación.
 */
export function estadoDeLaLlamada({ ok, status = null, error = null, rechazo = null }) {
  if (rechazo) return rechazo;
  if (ok) return ESTADO_LLAMADA.BIEN;
  if (status === 401 || status === 403) return ESTADO_LLAMADA.RECHAZADA_PERMISO;
  const texto = String(error ?? "");
  if (MOTIVOS_DE_CONFIRMACION.some((m) => texto.startsWith(m))) return ESTADO_LLAMADA.RECHAZADA_CONFIRMACION;
  return ESTADO_LLAMADA.ERROR;
}

/** Borra las llamadas de más de `DIAS_LLAMADAS` días que ninguna prueba anotó. Devuelve cuántas. */
export async function borrarLlamadasViejas(db, ahora = new Date()) {
  const corte = new Date(ahora.getTime() - DIAS_LLAMADAS * DIA_MS);
  return db.$executeRaw`
    DELETE FROM "McpLlamada" m
    WHERE m."creadoEn" < ${corte}
      AND NOT EXISTS (SELECT 1 FROM "PruebaErpRegistro" r WHERE r."mcpLlamadaId" = m."id")
  `;
}

let ultimaLimpieza = 0;
const LIMPIEZA_CADA_MS = 60 * 60 * 1000;

/** La dispara como mucho una vez por hora y por proceso. No espera ni falla. */
export function borrarLlamadasViejasSiToca(db, ahora = Date.now()) {
  if (ahora - ultimaLimpieza < LIMPIEZA_CADA_MS) return false;
  ultimaLimpieza = ahora;
  borrarLlamadasViejas(db, new Date(ahora)).catch((e) => console.warn("[mcp] no se pudieron borrar las llamadas viejas:", e?.message ?? e));
  return true;
}

/** Para los candados. */
export function reiniciarLimpiezaDeLlamadas() {
  ultimaLimpieza = 0;
}

/** Hasta cuántas llamadas devuelve la consulta. */
export const MAX_LLAMADAS = 100;

/**
 * Las llamadas de un período, con las más lentas y las herramientas que más
 * fallan. `desde` y `hasta` son instantes (Date). Solo lectura.
 */
export async function consultarLlamadas(db, { grupoId, desde, hasta, herramienta = null, estado = null, limite = 50 }) {
  // Solo las de la empresa del administrador; las de antes de la columna
  // (NULL) no se sabe de quién son y no se muestran.
  if (!Number.isInteger(grupoId)) throw new Error("consultarLlamadas necesita la empresa del usuario");
  const where = {
    grupoId,
    creadoEn: { gte: desde, lte: hasta },
    ...(herramienta ? { herramienta } : {}),
    ...(estado ? { estado } : {}),
  };
  const tope = Math.min(Math.max(1, Number(limite) || 50), MAX_LLAMADAS);
  const select = { id: true, creadoEn: true, usuarioId: true, clienteId: true, herramienta: true, argumentos: true, ok: true, estado: true, error: true, duracionMs: true };
  const [total, filas, lentas, porHerramienta] = await Promise.all([
    db.mcpLlamada.count({ where }),
    db.mcpLlamada.findMany({ where, orderBy: { id: "desc" }, take: tope, select }),
    db.mcpLlamada.findMany({ where: { ...where, duracionMs: { not: null } }, orderBy: [{ duracionMs: "desc" }, { id: "desc" }], take: 10, select }),
    db.mcpLlamada.groupBy({ by: ["herramienta", "ok"], where, _count: { _all: true }, _avg: { duracionMs: true } }),
  ]);
  const usuarioIds = [...new Set([...filas, ...lentas].map((f) => f.usuarioId))];
  const nombres = new Map(
    (usuarioIds.length ? await db.usuario.findMany({ where: { id: { in: usuarioIds } }, select: { id: true, nombre: true } }) : []).map((u) => [u.id, u.nombre])
  );
  const vista = (f) => ({
    id: f.id,
    cuando: f.creadoEn.toISOString(),
    herramienta: f.herramienta,
    usuario: { id: f.usuarioId, nombre: nombres.get(f.usuarioId) ?? null },
    // Las filas de antes de esta columna no la tienen: se deduce de `ok`.
    resultado: f.estado ?? (f.ok ? ESTADO_LLAMADA.BIEN : ESTADO_LLAMADA.ERROR),
    duracionMs: f.duracionMs,
    error: f.error,
    argumentos: f.argumentos,
  });
  const herramientas = new Map();
  for (const g of porHerramienta) {
    const h = herramientas.get(g.herramienta) ?? { herramienta: g.herramienta, llamadas: 0, fallidas: 0, sumaMs: 0 };
    h.llamadas += g._count._all;
    if (!g.ok) h.fallidas += g._count._all;
    h.sumaMs += (g._avg.duracionMs ?? 0) * g._count._all;
    herramientas.set(g.herramienta, h);
  }
  const conFallas = [...herramientas.values()]
    .filter((h) => h.fallidas > 0)
    .map((h) => ({ herramienta: h.herramienta, llamadas: h.llamadas, fallidas: h.fallidas, porcentajeFallidas: Math.round((h.fallidas / h.llamadas) * 1000) / 10, duracionPromedioMs: Math.round(h.sumaMs / h.llamadas) }))
    .sort((a, b) => b.fallidas - a.fallidas || b.porcentajeFallidas - a.porcentajeFallidas || a.herramienta.localeCompare(b.herramienta));
  const queMasFallan = conFallas.slice(0, 10);
  // Es un top 10: se dice cuántas herramientas fallaron en total (2026-12-10).
  return { total, mostradas: filas.length, llamadas: filas.map(vista), masLentas: lentas.map(vista), queMasFallan, herramientasConFallas: conFallas.length };
}
