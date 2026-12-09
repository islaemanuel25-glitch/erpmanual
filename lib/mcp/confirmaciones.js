// lib/mcp/confirmaciones.js
//
// LAS ESCRITURAS DE DOS PASOS DEL MCP: PREVISUALIZAR Y APLICAR.
//
// Lo que toca más de un producto no se escribe en una sola llamada. Primero se
// previsualiza —la misma ruta de previsualización que usa la pantalla de
// actualización de precios— y se devuelve qué cambia, producto por producto,
// con un id de confirmación. Después se aplica con ese id.
//
// ── QUÉ GARANTIZA EL ID ────────────────────────────────────────────────────
//
//   · que lo que se aplica es lo que la persona vio: se guarda la
//     previsualización, y al aplicar se previsualiza DE NUEVO y se compara. Si
//     el costo o el precio de un solo producto cambió en el medio, se rechaza y
//     hay que previsualizar otra vez;
//   · que vence: diez minutos (`VIGENCIA.CONFIRMACION`);
//   · que se usa una vez: se marca usada en la misma escritura que la valida;
//   · que es de quien la pidió: mismo usuario, mismo cliente, misma herramienta.
//
// En la base se guarda el hash del id, nunca el id: igual que los tokens.

import { generarSecreto, hashear } from "@/lib/mcp/oauth";
import { VIGENCIA } from "@/lib/mcp/config";

/** Por qué se rechaza una confirmación, dicho para el chat. */
export const MOTIVO_CONFIRMACION = Object.freeze({
  // "No se cambió nada" en las cuatro (2026-12-09): la confirmación se mira
  // ANTES de escribir, en cualquier herramienta, y quien lee el rechazo tiene
  // que saber que no quedó nada a medias.
  FALTA: "Falta el confirmacionId: primero previsualizá y después aplicá con el id que devuelve la previsualización. No se cambió nada.",
  DESCONOCIDA: "El confirmacionId no existe o no es de esta conexión. No se cambió nada: previsualizá de nuevo.",
  VENCIDA: "El confirmacionId venció (dura 10 minutos). No se cambió nada: previsualizá de nuevo.",
  USADA: "Ese confirmacionId ya se usó. No se cambió nada: previsualizá de nuevo.",
  CAMBIO: "Los datos cambiaron desde la previsualización. No se aplicó nada: previsualizá de nuevo y revisá los cambios.",
});

const centavos = (n) => (n === null || n === undefined || n === "" || !Number.isFinite(Number(n)) ? null : Math.round(Number(n) * 100));

/**
 * La huella de una previsualización: lo que tiene que seguir igual para que
 * aplicar sea aplicar lo que se vio. Producto por producto, en centavos.
 */
export function huellaDePrevisualizacion(items = []) {
  return [...items]
    .map((it) => [
      Number(it.productoBaseId),
      centavos(it.costoAnterior ?? it.precioCosto),
      centavos(it.costoNuevo ?? it.precioCosto),
      centavos(it.ventaAnterior),
      centavos(it.ventaNueva),
    ])
    .sort((a, b) => a[0] - b[0]);
}

/**
 * Un JSON con las claves ordenadas y sin los `undefined`. Los argumentos se
 * guardan en una columna `jsonb`, que reordena las claves: compararlos con un
 * `JSON.stringify` común daría distinto aunque fueran los mismos.
 */
export function jsonEstable(valor) {
  const normal = (v) => {
    if (Array.isArray(v)) return v.map(normal);
    if (v && typeof v === "object") {
      const out = {};
      for (const k of Object.keys(v).sort()) if (v[k] !== undefined) out[k] = normal(v[k]);
      return out;
    }
    return v;
  };
  return JSON.stringify(normal(valor));
}

/** ¿Los argumentos de aplicar son los de la previsualización (sin el id)? */
export function mismosArgumentos(guardados, actuales) {
  return jsonEstable({ ...guardados, confirmacionId: undefined }) === jsonEstable({ ...actuales, confirmacionId: undefined });
}

/**
 * ¿Los cuerpos que se van a mandar son los que se previsualizaron? Sin la clave
 * del intento, que nace al confirmar. Con `jsonEstable`: lo guardado vuelve de
 * un `jsonb` con las claves reordenadas, y con `JSON.stringify` ninguna
 * confirmación coincidía nunca (lo encontró la prueba de `registrar_gasto`).
 */
export function mismosCuerpos(a = [], b = []) {
  const huella = (cuerpos) => cuerpos.map(({ idempotencyKey, ...resto }) => jsonEstable(resto));
  return JSON.stringify(huella(a)) === JSON.stringify(huella(b));
}

/** ¿Las dos previsualizaciones dicen lo mismo? */
export function mismaPrevisualizacion(a, b) {
  return JSON.stringify(huellaDePrevisualizacion(a)) === JSON.stringify(huellaDePrevisualizacion(b));
}

/** Guarda una previsualización y devuelve el id que la confirma. */
export async function crearConfirmacion(db, { usuarioId, clienteId, herramienta, localId, argumentos, previsualizacion, ahora = new Date() }) {
  const id = generarSecreto();
  const venceEn = new Date(ahora.getTime() + VIGENCIA.CONFIRMACION * 1000);
  await db.mcpConfirmacion.create({
    data: {
      idHash: hashear(id),
      usuarioId,
      clienteId: clienteId ?? null,
      herramienta,
      localId: localId ?? null,
      argumentos,
      previsualizacion,
      venceEn,
    },
  });
  return { id, venceEn };
}

/**
 * ¿Para qué herramienta se creó este id? Null si no existe o no es de este
 * usuario y esta conexión. Solo lee: no lo consume. Lo usa el servidor para
 * rechazar, antes de correr nada, un id que dio la previsualización de OTRA
 * herramienta (`lib/mcp/dosPasos.js`).
 */
export async function herramientaDeLaConfirmacion(db, { id, usuarioId, clienteId }) {
  if (!id) return null;
  const c = await db.mcpConfirmacion.findUnique({ where: { idHash: hashear(String(id)) }, select: { herramienta: true, usuarioId: true, clienteId: true } });
  if (!c || c.usuarioId !== usuarioId || (c.clienteId ?? null) !== (clienteId ?? null)) return null;
  return c.herramienta;
}

/**
 * Valida un id de confirmación y lo marca usado en la misma escritura.
 * @returns {{ ok:true, confirmacion } | { ok:false, error }}
 */
export async function consumirConfirmacion(db, { id, usuarioId, clienteId, herramienta, ahora = new Date() }) {
  if (!id) return { ok: false, error: MOTIVO_CONFIRMACION.FALTA };
  const confirmacion = await db.mcpConfirmacion.findUnique({ where: { idHash: hashear(String(id)) } });
  if (
    !confirmacion ||
    confirmacion.usuarioId !== usuarioId ||
    (confirmacion.clienteId ?? null) !== (clienteId ?? null) ||
    confirmacion.herramienta !== herramienta
  ) {
    return { ok: false, error: MOTIVO_CONFIRMACION.DESCONOCIDA };
  }
  if (confirmacion.usadaEn) return { ok: false, error: MOTIVO_CONFIRMACION.USADA };
  if (confirmacion.venceEn <= ahora) return { ok: false, error: MOTIVO_CONFIRMACION.VENCIDA };
  // La condición va en el `where`: dos aplicaciones simultáneas con el mismo id
  // no pueden pasar las dos.
  const marcada = await db.mcpConfirmacion.updateMany({
    where: { id: confirmacion.id, usadaEn: null, venceEn: { gt: ahora } },
    data: { usadaEn: ahora },
  });
  if (marcada.count !== 1) return { ok: false, error: MOTIVO_CONFIRMACION.USADA };
  return { ok: true, confirmacion };
}
