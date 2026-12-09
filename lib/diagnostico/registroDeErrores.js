// lib/diagnostico/registroDeErrores.js
//
// EL REGISTRO DE LAS EXCEPCIONES QUE NADIE ESPERABA (2026-12-08).
//
// Cuando producción falla, lo único que queda es "Error interno" en la pantalla
// y un renglón en el log del contenedor, que nadie lee desde el celular. Esto
// lo deja en `ErrorDelSistema`, agrupable por huella, para leerlo con
// `consultar_errores_sistema`.
//
// ── DE DÓNDE ENTRA ─────────────────────────────────────────────────────────
//
//   1. Lo que una ruta atrapa en su `catch` general y anota con
//      `console.error(…, err)`. Son más de doscientas rutas y ninguna pasa por
//      un envoltorio común, así que se escucha ese `console.error`: cualquier
//      llamada que lleve un `Error` adentro se registra
//      (`instalarCapturaDeConsola`, desde `instrumentation.js`). Un aviso sin
//      `Error` —"no se pudo registrar la llamada"— no es una excepción y no entra.
//   2. Lo que se ESCAPA de una ruta, una acción o una página: `onRequestError`
//      de `instrumentation.js`.
//   3. Lo que revienta adentro de una herramienta del MCP: su `catch`, en
//      `lib/mcp/servidorMcp.js`, lo registra con la herramienta.
//
// Un mismo error no se registra dos veces: el que ya entró queda marcado.
//
// ── LO QUE NO PUEDE PASAR ──────────────────────────────────────────────────
//
// Que el registro rompa la operación. `registrarError` no tira nunca, corta a
// los 2 segundos si la base no contesta y, si falla, avisa con el
// `console.error` ORIGINAL (no el escuchado: eso sería un círculo).
//
// ── LO QUE NO SE GUARDA ────────────────────────────────────────────────────
//
// Contraseñas, tokens, cookies y cuerpos: el mensaje y la pila pasan por
// `taparTexto`, y de la ruta se guarda el camino sin la consulta.

import { createHash } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { taparTexto } from "./sensible.js";
import { empresaDeLaLlamada, empresaDelUsuario } from "./empresa.js";

export const ORIGEN_ERROR = Object.freeze({ PANTALLA: "PANTALLA", POS: "POS", MCP: "MCP", SERVIDOR: "SERVIDOR" });

/** Cuántos días se conserva un error. */
export const DIAS_ERRORES = 90;
const DIA_MS = 24 * 60 * 60 * 1000;
const MAX_MENSAJE = 2000;
const MAX_PILA = 4000;
const RENGLONES_PILA = 15;
const TOPE_ESCRITURA_MS = 2000;
/** Como mucho, tantos registros por minuto y por proceso: una tormenta no tumba la base. */
export const MAXIMO_POR_MINUTO = 60;

// El contexto de la herramienta del MCP que está corriendo, para que un error
// atrapado por una ruta que ella llamó quede con su nombre. Anclado en
// globalThis por lo mismo que el de la auditoría (`lib/auditoria/contexto.js`).
const als = globalThis.__diagnosticoALS || (globalThis.__diagnosticoALS = new AsyncLocalStorage());

/** Corre `fn` con el contexto de diagnóstico (`{ origen, herramienta, usuarioId, operacionId }`). */
export const conContextoDeDiagnostico = (ctx, fn) => als.run({ ...ctx }, fn);
export const contextoDeDiagnostico = () => als.getStore() ?? null;

const yaRegistrados = new WeakSet();
const consolaOriginal = console.error.bind(console);

/** El camino de una ruta sin la consulta: `/api/x?token=…` → `/api/x`. */
export function soloElCamino(ruta) {
  if (!ruta) return null;
  return String(ruta).split("?")[0].split("#")[0].slice(0, 300) || null;
}

/** Los números y los ids de un camino no separan errores: `/api/venta/12/anular` → `/api/venta/:id/anular`. */
const caminoGenerico = (ruta) => (ruta ? ruta.replace(/\/\d+(?=\/|$)/g, "/:id").replace(/\/[0-9a-f-]{20,}(?=\/|$)/gi, "/:id") : "");

/**
 * El mensaje sin lo que cambia de una vez a la otra —números, ids, textos entre
 * comillas—, para que el mismo error con otro producto tenga la misma huella.
 */
export function mensajeGenerico(mensaje) {
  return String(mensaje ?? "")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<id>")
    .replace(/(["'«`])(?:(?!\1).){0,200}\1|«[^»]{0,200}»/g, "<texto>")
    .replace(/\d+([.,]\d+)?/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500);
}

/**
 * La huella: dónde (la herramienta, o la ruta sin ids), qué clase de error y el
 * mensaje sin lo variable. NO usa la pila: en producción el código está
 * empaquetado y los nombres de archivo cambian con cada imagen, así que el
 * mismo error tendría una huella por despliegue.
 */
export function huellaDelError({ tipo = null, mensaje = "", ruta = null, herramienta = null }) {
  const donde = herramienta ? `mcp:${herramienta}` : caminoGenerico(soloElCamino(ruta));
  return createHash("sha256").update(`${donde}|${tipo ?? ""}|${mensajeGenerico(mensaje)}`).digest("hex").slice(0, 32);
}

/** De dónde vino, con lo que se sabe del pedido. */
export function origenDelPedido({ ruta = null, referer = null, enMcp = false } = {}) {
  if (enMcp || soloElCamino(ruta) === "/api/mcp") return ORIGEN_ERROR.MCP;
  if (!ruta) return ORIGEN_ERROR.SERVIDOR;
  let desde = "";
  try {
    desde = referer ? new URL(referer).pathname : "";
  } catch {
    desde = "";
  }
  if (desde.startsWith("/modulos/pos-") || String(ruta).startsWith("/api/pos-")) return ORIGEN_ERROR.POS;
  return ORIGEN_ERROR.PANTALLA;
}

const comoError = (e) => (e instanceof Error ? e : new Error(typeof e === "string" ? e : (() => { try { return JSON.stringify(e); } catch { return String(e); } })()));

/** La fila que se guarda, ya tapada. Pura: la prueban los candados. */
export function filaDelError(error, { origen = ORIGEN_ERROR.SERVIDOR, ruta = null, herramienta = null, metodo = null, usuarioId = null, operacionId = null, contexto = null } = {}) {
  const e = comoError(error);
  const tipo = e.name && e.name !== "Error" ? e.name : e.constructor?.name && e.constructor.name !== "Error" ? e.constructor.name : "Error";
  const mensajeCrudo = [contexto, e.message].filter(Boolean).join(" — ") || "(sin mensaje)";
  const mensaje = taparTexto(mensajeCrudo).slice(0, MAX_MENSAJE);
  const pila = e.stack ? taparTexto(String(e.stack).split("\n").slice(0, RENGLONES_PILA).join("\n")).slice(0, MAX_PILA) : null;
  const camino = soloElCamino(ruta);
  return {
    origen,
    ruta: camino,
    herramienta: herramienta ?? null,
    metodo: metodo ? String(metodo).toUpperCase().slice(0, 10) : null,
    usuarioId: Number.isInteger(Number(usuarioId)) && Number(usuarioId) > 0 ? Number(usuarioId) : null,
    operacionId: operacionId ? taparTexto(String(operacionId)).slice(0, 200) : null,
    tipo,
    mensaje,
    pila,
    // La huella sale del mensaje de la excepción, no del texto de quien la anotó.
    huella: huellaDelError({ tipo, mensaje: taparTexto(e.message ?? ""), ruta: camino, herramienta }),
  };
}

let ventana = { inicio: 0, cuenta: 0 };
let ultimaLimpieza = 0;
const LIMPIEZA_CADA_MS = 60 * 60 * 1000;

/** Para los candados: vuelve a habilitar la ventana y la limpieza. */
export function reiniciarRegistro() {
  ventana = { inicio: 0, cuenta: 0 };
  ultimaLimpieza = 0;
}

/** ¿Este error ya se registró? */
export const yaSeRegistro = (e) => e instanceof Object && yaRegistrados.has(e);

/** Borra lo que tiene más de `DIAS_ERRORES` días. Devuelve cuántas filas. */
export async function borrarErroresViejos(db, ahora = new Date()) {
  const r = await db.errorDelSistema.deleteMany({ where: { creadoEn: { lt: new Date(ahora.getTime() - DIAS_ERRORES * DIA_MS) } } });
  return r.count;
}

/**
 * Guarda un error. NUNCA tira: devuelve el id, o null si no se guardó (tope por
 * minuto, base caída, lo que sea). La operación que lo pidió responde igual.
 */
export async function registrarError(db, error, ctx = {}) {
  try {
    if (error instanceof Object) {
      if (yaRegistrados.has(error)) return null;
      yaRegistrados.add(error);
    }
    const ahora = Date.now();
    if (ahora - ventana.inicio > 60_000) ventana = { inicio: ahora, cuenta: 0 };
    if (++ventana.cuenta > MAXIMO_POR_MINUTO) return null;
    const fila = filaDelError(error, ctx);
    // La empresa sale del usuario; sin usuario (un pedido sin sesión, el
    // arranque) queda sin empresa, y la consulta la muestra marcada así. En
    // una llamada del MCP manda la que eligió con localId, con la misma regla
    // que la llamada (`empresaDeLaLlamada`).
    const guardar = (async () => {
      const grupoId = Number.isInteger(ctx.grupoId)
        ? ctx.grupoId
        : ctx.empresa
          ? await empresaDeLaLlamada(db, ctx.empresa)
          : await empresaDelUsuario(db, fila.usuarioId);
      return db.errorDelSistema.create({ data: { ...fila, grupoId }, select: { id: true } });
    })();
    const tope = new Promise((_, rechazar) => setTimeout(() => rechazar(new Error("la base no contestó a tiempo")), TOPE_ESCRITURA_MS).unref?.());
    const { id } = await Promise.race([guardar, tope]);
    if (ahora - ultimaLimpieza > LIMPIEZA_CADA_MS) {
      ultimaLimpieza = ahora;
      borrarErroresViejos(db).catch((e) => consolaOriginal("[diagnostico] no se pudieron borrar los errores viejos:", e?.message ?? e));
    }
    return id;
  } catch (e) {
    consolaOriginal("[diagnostico] no se pudo registrar el error:", e?.message ?? e);
    return null;
  }
}

/** Lo que se sabe del pedido en curso: la auditoría, las cabeceras que puso `proxy.js` y el MCP. */
async function contextoDelPedido(leerAuditoria) {
  const mcp = contextoDeDiagnostico();
  const auditoria = (() => {
    try {
      return leerAuditoria?.() ?? null;
    } catch {
      return null;
    }
  })();
  let cabeceras = null;
  try {
    const { headers } = await import("next/headers");
    cabeceras = await headers();
  } catch {
    cabeceras = null; // fuera de un pedido: el arranque, una tarea suelta
  }
  const ruta = cabeceras?.get(CABECERA_RUTA) ?? null;
  return {
    origen: mcp?.origen ?? origenDelPedido({ ruta, referer: cabeceras?.get("referer") ?? null, enMcp: auditoria?.origen === "MCP" }),
    ruta,
    metodo: cabeceras?.get(CABECERA_METODO) ?? null,
    herramienta: mcp?.herramienta ?? null,
    usuarioId: mcp?.usuarioId ?? auditoria?.usuarioId ?? null,
    operacionId: mcp?.operacionId ?? null,
    empresa: mcp?.empresa ?? null,
  };
}

/** Las cabeceras con las que `proxy.js` le pasa a la ruta su camino y su método. */
export const CABECERA_RUTA = "x-erp-ruta";
export const CABECERA_METODO = "x-erp-metodo";

let instalada = false;

/**
 * Escucha `console.error`: si lleva un `Error`, lo registra con el contexto del
 * pedido. Lo escrito en la consola sale igual que siempre, primero.
 * `db()` devuelve el cliente; se pide tarde para no cargar Prisma al instalar.
 */
export function instalarCapturaDeConsola({ db, leerAuditoria = null }) {
  if (instalada) return false;
  instalada = true;
  console.error = (...args) => {
    consolaOriginal(...args);
    try {
      const error = args.find((a) => a instanceof Error);
      if (!error || yaRegistrados.has(error)) return;
      const contexto = args.filter((a) => typeof a === "string").join(" ").slice(0, 300) || null;
      contextoDelPedido(leerAuditoria)
        .then(async (ctx) => registrarError(await db(), error, { ...ctx, contexto }))
        .catch((e) => consolaOriginal("[diagnostico] no se pudo registrar el error:", e?.message ?? e));
    } catch (e) {
      consolaOriginal("[diagnostico] no se pudo registrar el error:", e?.message ?? e);
    }
  };
  return true;
}
