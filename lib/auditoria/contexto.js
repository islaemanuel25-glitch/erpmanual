// lib/auditoria/contexto.js
//
// Canal de propagación del contexto del request (usuario, operador, local) hasta
// el interceptor de escrituras de Prisma (lib/auditoria/interceptor.js).
//
// No existe middleware global ni AsyncLocalStorage previo en el proyecto: el
// contexto se resuelve en helpers centrales (lib/auth.js, lib/grupos.js,
// lib/operador.js) que se invocan al inicio de cada handler. Sembramos el store
// desde ESOS helpers con `enterWith`, de forma incremental (el orden y la
// presencia de cada dimensión varían entre endpoints). El interceptor lo lee al
// momento de la escritura; si falta (script, contexto no sembrado) graba autor
// null (fail-open).

import { AsyncLocalStorage } from "node:async_hooks";

// ALS anclado en globalThis: en dev, Turbopack puede evaluar este módulo en más
// de un bundle (route handlers vs interceptor de Prisma). Sin este anclaje, el
// helper de auth sembraría en una instancia y el interceptor leería de otra
// (contexto perdido → autor null). El global garantiza UNA sola instancia.
const als = globalThis.__auditoriaALS || (globalThis.__auditoriaALS = new AsyncLocalStorage());

/**
 * Siembra/mergea el contexto de auditoría en el store del request actual.
 * Idempotente: el primer llamado crea el store (enterWith), los siguientes
 * mutan el mismo objeto. Ignora claves con valor null/undefined para no pisar
 * un dato ya resuelto con un null posterior.
 *
 * @param {{usuarioId?:number|null, operadorId?:number|null, operadorNombre?:string|null, localId?:number|null, grupoId?:number|null, esAdmin?:boolean}} parcial
 */
export function seedAuditoria(parcial) {
  if (!parcial || typeof parcial !== "object") return;
  let store = als.getStore();
  if (!store) {
    store = {};
    als.enterWith(store);
  }
  for (const [k, v] of Object.entries(parcial)) {
    if (v !== undefined && v !== null) store[k] = v;
  }
  return store;
}

/**
 * Corre `fn` con un store de auditoría PROPIO, vacío, que la ruta llena al
 * pedir la sesión.
 *
 * Lo usa el servidor MCP (`lib/mcp/rutaDelErp.js`), que corre varias rutas del
 * ERP adentro de UN mismo pedido HTTP. Sin esto, la primera ruta haría
 * `enterWith` sobre el contexto del MCP y las siguientes escribirían en ese
 * mismo store: un solo `after()`, un solo buffer, y la Bitácora juntaría dos
 * acciones distintas en una fila. Con un store por ruta, cada una registra su
 * flush y su autor como si fuera un pedido del navegador.
 */
export function conAuditoriaPropia(fn, { origen = null, motivo = null, operacionDePrecio = null, prueba = null, operacionId = null, operacionPendiente = null } = {}) {
  // `origen` queda en la fila de la Bitácora ("MCP"): la ruta no lo sabe, lo
  // sabe quien la llama. `motivo` también (2026-12-05): lo que el usuario
  // dijo en el chat al deshacer algo, cuando la ruta no pide motivo. Se suma
  // como un campo más a la MISMA fila que la ruta escribe (`conMotivo` del
  // interceptor), no a una segunda. `operacionDePrecio` (2026-12-06): la
  // operación `deshacer:…` que el editor de producto declara a la historia
  // del precio (`contextoDelEditor`). `prueba` (2026-12-06): la captura de
  // la sesión de prueba del MCP en curso (`lib/auditoria/pruebaEnCurso.js`);
  // con ella el interceptor anota cada fila que la ruta escribe. Es el MISMO
  // objeto para todas las rutas de una llamada a una herramienta.
  // `operacionId` (2026-12-10): la fila de la Bitácora que escribió la
  // herramienta del MCP para una operación que corre varias rutas (editar un
  // pedido renglón por renglón, confirmar una recepción): cada fila que la
  // ruta escriba —la suya y la del flush— queda colgada de ésa, como los
  // efectos de un masivo.
  // `operacionPendiente` (2026-12-15): la MISMA fila, pero sin escribir. La
  // escribe la ruta adentro de su transacción (`escribirOperacionPendiente`
  // del interceptor), así que si la ruta rechaza o se cae a mitad, no queda.
  // Antes la herramienta la escribía por su cuenta antes de llamar a la ruta,
  // y la #1074 de la prueba de Emanuel quedó con una operación "hecha" que no
  // había hecho nada.
  return als.run(
    {
      ...(origen ? { origen } : {}),
      ...(motivo ? { motivo } : {}),
      ...(operacionDePrecio ? { operacionDePrecio } : {}),
      ...(prueba ? { prueba } : {}),
      ...(operacionId ? { bitacoraOperacionId: Number(operacionId) } : {}),
      ...(operacionPendiente ? { operacionPendiente } : {}),
    },
    fn
  );
}

/**
 * Devuelve el contexto de auditoría del request actual, o null si no fue
 * sembrado (p.ej. escrituras de scripts que usan otro PrismaClient).
 */
export function getAuditoriaCtx() {
  return als.getStore() || null;
}

/**
 * Devuelve el store crudo del request actual (donde el interceptor acumula el
 * buffer de escrituras para agrupar una acción de negocio en una sola fila).
 */
export function getStore() {
  return als.getStore() || null;
}
