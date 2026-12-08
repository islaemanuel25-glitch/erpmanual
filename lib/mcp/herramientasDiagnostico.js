// lib/mcp/herramientasDiagnostico.js
//
// LAS HERRAMIENTAS DE DIAGNÓSTICO DEL MCP (2026-12-08): SOLO LECTURA Y SOLO
// ADMINISTRADOR.
//
//   · consultar_errores_sistema — lo que falló en el servidor, agrupado.
//   · consultar_llamadas_mcp    — cómo le fue a cada llamada del chat.
//   · ejecutar_chequeos_salud   — la lista fija de chequeos de los datos.
//
// No tienen `permiso` porque no escriben (con él se registrarían como
// escritura y caerían en las sesiones de prueba): el chequeo de administrador
// está adentro de cada una, antes de leer nada. Ninguna acepta SQL: los filtros
// son campos con su tipo, y los chequeos se eligen por nombre de una lista fija.
//
// ── LA EMPRESA ─────────────────────────────────────────────────────────────
//
// La empresa es el `Grupo`, y sale de la ubicación del usuario
// (`lib/diagnostico/empresa.js`), nunca de un argumento. Los dos registros la
// guardan en `grupoId` y los chequeos filtran por ella: un administrador no ve
// nada de otra empresa. Sin empresa, no se ve nada.

import { z } from "zod";
import { empresaDeLaUbicacion } from "@/lib/diagnostico/empresa";
import { sesionDelUsuario } from "@/lib/mcp/rutaDelErp";
import { getRangoArgentina, hoyArgentinaISO, fechaArgentinaISO } from "@/lib/fechas/rangoArgentina";
import { ORIGEN_ERROR } from "@/lib/diagnostico/registroDeErrores";
import { consultarErrores, MAX_GRUPOS } from "@/lib/diagnostico/consultaDeErrores";
import { ESTADO_LLAMADA, MAX_LLAMADAS, consultarLlamadas } from "@/lib/diagnostico/llamadasMcp";
import { NOMBRES_DE_CHEQUEOS, ejecutarChequeos } from "@/lib/diagnostico/chequeosDeSalud";

export const ERROR_SOLO_ADMIN = "Solo un administrador puede usar las herramientas de diagnóstico.";

export const ERROR_SIN_EMPRESA = "No se sabe de qué empresa es el usuario (su ubicación no está en ninguna): el diagnóstico no muestra nada.";

/** La respuesta de rechazo si el usuario no es administrador; null si lo es. */
export function rechazoSiNoEsAdmin(usuario) {
  return sesionDelUsuario(usuario).esAdmin ? null : { status: 403, datos: { ok: false, error: ERROR_SOLO_ADMIN } };
}

/**
 * Lo primero de cada herramienta: que sea administrador, y de qué empresa.
 * Devuelve `{ rechazo }` o `{ grupoId }`; todo lo que se lee después se acota
 * a esa empresa.
 */
export async function accesoAlDiagnostico(ctx) {
  const rechazo = rechazoSiNoEsAdmin(ctx.usuario);
  if (rechazo) return { rechazo };
  const grupoId = await empresaDeLaUbicacion(ctx.db, ctx.usuario?.localId ?? null);
  if (grupoId === null) return { rechazo: { status: 409, datos: { ok: false, error: ERROR_SIN_EMPRESA } } };
  return { grupoId };
}

const fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "AAAA-MM-DD");

/** El período pedido, en días de Argentina. Por defecto, los últimos 7. */
export function periodoPedido({ desde = null, hasta = null }, ahora = new Date()) {
  const h = hasta ?? hoyArgentinaISO();
  const d = desde ?? fechaArgentinaISO(new Date(ahora.getTime() - 6 * 24 * 60 * 60 * 1000));
  const { fechaInicio, fechaFin } = getRangoArgentina(d, h);
  return { desde: d, hasta: h, inicio: fechaInicio, fin: fechaFin };
}

export const HERRAMIENTAS_DIAGNOSTICO = [
  {
    nombre: "consultar_errores_sistema",
    titulo: "Consultar los errores del sistema",
    descripcion:
      "Solo administrador. Los errores que nadie esperaba del servidor del ERP (rutas de la API, acciones del servidor y herramientas del MCP), AGRUPADOS por huella: el mismo error repetido es una línea con su cantidad, la primera y la última vez, los usuarios a los que les pasó y un ejemplo completo (el más reciente: origen, ruta o herramienta, método, mensaje y pila recortada). " +
      "Filtra por rango de fechas (AAAA-MM-DD, días de Argentina; por defecto los últimos 7), por ruta (contiene), por herramienta y por origen (PANTALLA, POS, MCP o SERVIDOR). Los datos sensibles vienen tapados (***). Se conservan 90 días. Solo lectura.",
    argumentos: {
      desde: fecha.optional().describe("Desde este día, inclusive (AAAA-MM-DD). Por defecto, hace 6 días."),
      hasta: fecha.optional().describe("Hasta este día, inclusive (AAAA-MM-DD). Por defecto, hoy."),
      ruta: z.string().min(1).max(200).optional().describe("Solo los de las rutas que contienen este texto, por ejemplo /api/pos-ventas."),
      herramienta: z.string().min(1).max(100).optional().describe("Solo los de esta herramienta del MCP."),
      origen: z.enum(Object.values(ORIGEN_ERROR)).optional().describe("Solo los de este origen."),
      limite: z.number().int().min(1).max(MAX_GRUPOS).optional().describe(`Cuántos grupos, los más repetidos primero (por defecto 20, hasta ${MAX_GRUPOS}).`),
    },
    ejecutar: async (a, _consultar, ctx) => {
      const { rechazo, grupoId } = await accesoAlDiagnostico(ctx);
      if (rechazo) return rechazo;
      const p = periodoPedido(a);
      const r = await consultarErrores(ctx.db, { grupoId, desde: p.inicio, hasta: p.fin, ruta: a.ruta ?? null, herramienta: a.herramienta ?? null, origen: a.origen ?? null, limite: a.limite });
      return { status: 200, datos: { ok: true, periodo: { desde: p.desde, hasta: p.hasta }, ...r } };
    },
  },
  {
    nombre: "consultar_llamadas_mcp",
    titulo: "Consultar las llamadas del MCP",
    descripcion:
      "Solo administrador. Las llamadas a las herramientas de este servidor MCP: herramienta, usuario, cuándo, duración, resultado (BIEN, ERROR, RECHAZADA_PERMISO o RECHAZADA_CONFIRMACION), el mensaje de error y los argumentos resumidos con lo sensible tapado. " +
      "Además, las 10 más lentas del período y las herramientas que más fallan (llamadas, fallidas, porcentaje y duración promedio). Filtra por rango de fechas (AAAA-MM-DD, por defecto los últimos 7 días), herramienta y resultado. Se conservan 30 días. Solo lectura.",
    argumentos: {
      desde: fecha.optional().describe("Desde este día, inclusive (AAAA-MM-DD). Por defecto, hace 6 días."),
      hasta: fecha.optional().describe("Hasta este día, inclusive (AAAA-MM-DD). Por defecto, hoy."),
      herramienta: z.string().min(1).max(100).optional().describe("Solo las de esta herramienta."),
      resultado: z.enum(Object.values(ESTADO_LLAMADA)).optional().describe("Solo las que terminaron así."),
      limite: z.number().int().min(1).max(MAX_LLAMADAS).optional().describe(`Cuántas llamadas listar, las más nuevas primero (por defecto 50, hasta ${MAX_LLAMADAS}).`),
    },
    ejecutar: async (a, _consultar, ctx) => {
      const { rechazo, grupoId } = await accesoAlDiagnostico(ctx);
      if (rechazo) return rechazo;
      const p = periodoPedido(a);
      const r = await consultarLlamadas(ctx.db, { grupoId, desde: p.inicio, hasta: p.fin, herramienta: a.herramienta ?? null, estado: a.resultado ?? null, limite: a.limite });
      return { status: 200, datos: { ok: true, periodo: { desde: p.desde, hasta: p.hasta }, ...r } };
    },
  },
  {
    nombre: "ejecutar_chequeos_salud",
    titulo: "Ejecutar los chequeos de salud del ERP",
    descripcion:
      "Solo administrador. Corre una lista FIJA de chequeos de los datos, cada uno en una transacción de solo lectura y con su tope de tiempo (el que se pasa se corta y se informa, y los demás siguen): " +
      NOMBRES_DE_CHEQUEOS.join(", ") +
      ". Todos, o uno por nombre. Cada uno devuelve su estado (OK, PROBLEMAS, INFORMATIVO, CORTADO o FALLO), la cantidad de casos, hasta 50 ejemplos y qué herramienta lo resuelve. " +
      "transferencias_sin_recibir es informativo: hay locales que a propósito no reciben en el sistema y el ERP no tiene una marca que lo diga. No escribe nada.",
    argumentos: {
      chequeo: z.enum(NOMBRES_DE_CHEQUEOS).optional().describe("Uno solo, por su nombre. Sin esto, todos."),
    },
    ejecutar: async (a, _consultar, ctx) => {
      const { rechazo, grupoId } = await accesoAlDiagnostico(ctx);
      if (rechazo) return rechazo;
      const r = await ejecutarChequeos(ctx.db, { grupoId, nombre: a.chequeo ?? null });
      return r.ok ? { status: 200, datos: r } : { status: 400, datos: r };
    },
  },
];
