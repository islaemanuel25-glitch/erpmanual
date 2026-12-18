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
// La empresa es el `Grupo`. Los dos registros la guardan en `grupoId` y los
// chequeos filtran por ella: nadie ve nada de una empresa a la que no llega.
//
// De cuál, lo decide `resolverEmpresa` (`lib/diagnostico/empresa.js`): si el
// usuario llega a una sola, ésa sin pedir nada; si llega a varias —el
// administrador sin ubicación—, la del `localId` que pase, validado contra las
// suyas; un local ajeno se rechaza sin decir nada de su empresa. Hasta el
// 2026-12-09 salía solo de la ubicación, y el administrador sin ubicación
// recibía un "no se sabe de qué empresa" que pedía un dato que el esquema no
// aceptaba (`additionalProperties`). El error que pide algo lo nombra con
// `ARGUMENTO_EMPRESA`, que es la clave del esquema: no pueden separarse.

import { z } from "zod";
import { MOTIVO_SIN_EMPRESA, resolverEmpresa } from "@/lib/diagnostico/empresa";
import { sesionDelUsuario } from "@/lib/mcp/rutaDelErp";
import { getRangoArgentina, hoyArgentinaISO, fechaArgentinaISO } from "@/lib/fechas/rangoArgentina";
import { ORIGEN_ERROR } from "@/lib/diagnostico/registroDeErrores";
import { consultarErrores, MAX_GRUPOS } from "@/lib/diagnostico/consultaDeErrores";
import { ESTADO_LLAMADA, MAX_LLAMADAS, consultarLlamadas } from "@/lib/diagnostico/llamadasMcp";
import { periodoDeLosChequeosDeAnomalias } from "@/lib/anomalias/chequeos";
import { UMBRALES as UMBRALES_DE_ANOMALIAS } from "@/lib/anomalias/umbrales";
import {
  ESTADOS_DE_REGISTRO,
  FILTRO,
  FILTROS_POR_CHEQUEO,
  NOMBRES_DE_CHEQUEOS,
  NOMBRES_DE_FILTROS,
  TAMANIO_PAGINA_MAXIMO,
  TAMANIO_PAGINA_POR_DEFECTO,
  ejecutarChequeos,
} from "@/lib/diagnostico/chequeosDeSalud";

export const ERROR_SOLO_ADMIN = "Solo un administrador puede usar las herramientas de diagnóstico.";

export const ERROR_SIN_EMPRESA = "No se sabe de qué empresa es el usuario (su ubicación no está en ninguna): el diagnóstico no muestra nada.";

/** El nombre del argumento que elige la empresa: el error lo nombra, y el esquema lo tiene. */
export const ARGUMENTO_EMPRESA = "localId";

export const ERROR_ELEGIR_EMPRESA =
  `Tenés acceso a más de una empresa y no se sabe cuál revisar: llamá otra vez pasando ${ARGUMENTO_EMPRESA} con el id de un local de esa empresa (los ids salen de listar_ubicaciones). ` +
  "El local solo elige la empresa: el diagnóstico es de toda ella. Si el id es de un depósito que abastece a varias empresas, pasá el de un local.";

export const ERROR_EMPRESA_AJENA = `Ese ${ARGUMENTO_EMPRESA} no es de una ubicación a la que tengas acceso. Los ids salen de listar_ubicaciones.`;

/**
 * El argumento de las tres: elige la empresa por uno de sus locales. Opcional:
 * sin él, la única empresa a la que el usuario llega.
 */
const localIdDeLaEmpresa = z
  .number()
  .int()
  .positive()
  .optional()
  .describe(
    "Id de un local (sale de listar_ubicaciones) para elegir DE QUÉ EMPRESA es el diagnóstico, si tenés acceso a más de una. Opcional: sin él, la única a la que tenés acceso. Solo elige la empresa: lo que se lee es de toda ella."
  );

/** La respuesta de rechazo si el usuario no es administrador; null si lo es. */
export function rechazoSiNoEsAdmin(usuario) {
  return sesionDelUsuario(usuario).esAdmin ? null : { status: 403, datos: { ok: false, error: ERROR_SOLO_ADMIN } };
}

const RECHAZO_POR_MOTIVO = {
  [MOTIVO_SIN_EMPRESA.AJENA]: { status: 403, error: ERROR_EMPRESA_AJENA },
  [MOTIVO_SIN_EMPRESA.ELEGIR]: { status: 409, error: ERROR_ELEGIR_EMPRESA },
  // 404 y no 409: un 409 que habla de la ubicación hace que el armazón agregue
  // "pasá localId" (`mensajeDeError`), y acá ningún local lo arregla.
  [MOTIVO_SIN_EMPRESA.NINGUNA]: { status: 404, error: ERROR_SIN_EMPRESA },
};

/**
 * Lo primero de cada herramienta: que sea administrador, y de qué empresa
 * (`resolverEmpresa`: el `localId` pedido, o la única a la que llega).
 * Devuelve `{ rechazo }` o `{ grupoId }`; todo lo que se lee después se acota
 * a esa empresa.
 */
export async function accesoAlDiagnostico(ctx, args = {}) {
  const rechazo = rechazoSiNoEsAdmin(ctx.usuario);
  if (rechazo) return { rechazo };
  const r = await resolverEmpresa(ctx.db, {
    localId: ctx.usuario?.localId ?? null,
    esAdmin: true,
    localIdPedido: args?.[ARGUMENTO_EMPRESA] ?? null,
  });
  if (r.grupoId !== undefined) return { grupoId: r.grupoId };
  const { status, error } = RECHAZO_POR_MOTIVO[r.motivo];
  return { rechazo: { status, datos: { ok: false, error } } };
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
      [ARGUMENTO_EMPRESA]: localIdDeLaEmpresa,
    },
    ejecutar: async (a, _consultar, ctx) => {
      const { rechazo, grupoId } = await accesoAlDiagnostico(ctx, a);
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
      [ARGUMENTO_EMPRESA]: localIdDeLaEmpresa,
    },
    ejecutar: async (a, _consultar, ctx) => {
      const { rechazo, grupoId } = await accesoAlDiagnostico(ctx, a);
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
      "Solo administrador. Corre una lista FIJA de chequeos de los datos, cada uno en una transacción de solo lectura y con su tope de tiempo (el que se pasa se corta y se informa, y los demás siguen). " +
      "SIN chequeo devuelve el RESUMEN de todos: por cada uno su estado (OK, PROBLEMAS, INFORMATIVO, CORTADO o FALLO), totalRegistros, productosUnicos (null si no es de productos), vigentes e históricos donde aplica, sus filtros y qué herramienta lo resuelve. " +
      `CON chequeo devuelve su DETALLE paginado: registros, totalRegistros, totalPaginas, productosUnicos, pagina (desde 1) y tamanioPagina (por defecto ${TAMANIO_PAGINA_POR_DEFECTO}, hasta ${TAMANIO_PAGINA_MAXIMO}); una página fuera de rango vuelve vacía con los totales. ` +
      "Los filtros van solo con chequeo, y cada uno admite los suyos (un filtro que no admite se rechaza diciendo cuáles sí): " +
      NOMBRES_DE_CHEQUEOS.map((n) => `${n} (${FILTROS_POR_CHEQUEO[n].length ? FILTROS_POR_CHEQUEO[n].join(", ") : "sin filtros"})`).join("; ") +
      ". desde y hasta son días de Argentina (AAAA-MM-DD) sobre la fecha del registro. ubicacionId filtra por una ubicación de la empresa (sale de listar_ubicaciones); localId solo elige la empresa. " +
      "costos_fuera_de_rango: cada costo trae el costo de hoy en esa ubicación y su estado, vigente si el costo de hoy también queda fuera del rango (mismo criterio) o histórico si ya se corrigió. " +
      "transferencias_sin_recibir es informativo: hay locales que a propósito no reciben en el sistema (la opción del local \"no confirma la recepción\"). " +
      `Los chequeos de anomalías miran los últimos ${UMBRALES_DE_ANOMALIAS.diasPorDefecto} días hasta hoy, el mismo período que consultar_anomalias_operativas usa por defecto, y la respuesta lo dice en periodoDeLasAnomalias. No escribe nada.`,
    // Una página entera tiene que llegar entera: el armazón recorta las listas
    // a 50 si la herramienta no declara otro tope.
    maxElementos: TAMANIO_PAGINA_MAXIMO,
    argumentos: {
      chequeo: z.enum(NOMBRES_DE_CHEQUEOS).optional().describe("Uno solo, por su nombre: devuelve su detalle paginado. Sin esto, el resumen de todos."),
      pagina: z.number().int().min(1).optional().describe("Con chequeo: qué página del detalle, desde 1. Por defecto 1."),
      tamanioPagina: z.number().int().min(1).max(TAMANIO_PAGINA_MAXIMO).optional().describe(`Con chequeo: registros por página, de 1 a ${TAMANIO_PAGINA_MAXIMO}. Por defecto ${TAMANIO_PAGINA_POR_DEFECTO}.`),
      [FILTRO.PROVEEDOR]: z.number().int().positive().optional().describe("Con chequeo, si lo admite: solo los de este proveedor."),
      [FILTRO.PRODUCTO]: z.number().int().positive().optional().describe("Con chequeo, si lo admite: solo los de este producto (el id de la ficha)."),
      [FILTRO.UBICACION]: z.number().int().positive().optional().describe("Con chequeo, si lo admite: solo los de esta ubicación (local o depósito de la empresa; sale de listar_ubicaciones)."),
      [FILTRO.DESDE]: fecha.optional().describe("Con chequeo, si lo admite: desde este día, inclusive (AAAA-MM-DD, Argentina)."),
      [FILTRO.HASTA]: fecha.optional().describe("Con chequeo, si lo admite: hasta este día, inclusive (AAAA-MM-DD, Argentina)."),
      [FILTRO.ESTADO]: z.enum(ESTADOS_DE_REGISTRO).optional().describe("Con chequeo, si lo admite (costos_fuera_de_rango): vigente o histórico."),
      [ARGUMENTO_EMPRESA]: localIdDeLaEmpresa,
    },
    ejecutar: async (a, _consultar, ctx) => {
      const { rechazo, grupoId } = await accesoAlDiagnostico(ctx, a);
      if (rechazo) return rechazo;
      const filtros = Object.fromEntries(NOMBRES_DE_FILTROS.map((k) => [k, a[k]]));
      const r = await ejecutarChequeos(ctx.db, { grupoId, nombre: a.chequeo ?? null, filtros, pagina: a.pagina ?? null, tamanioPagina: a.tamanioPagina ?? null });
      // Qué período miraron los chequeos de anomalías, dicho en la respuesta:
      // el mismo que consultar_anomalias_operativas usa por defecto, así las
      // dos no dan números distintos sin explicarlo.
      return r.ok ? { status: 200, datos: { ...r, periodoDeLasAnomalias: await periodoDeLosChequeosDeAnomalias(ctx.db) } } : { status: 400, datos: r };
    },
  },
];
