// lib/mcp/dosPasos.js
//
// LAS HERRAMIENTAS DE DOS PASOS, PUBLICADAS COMO DOS HERRAMIENTAS (2026-12-07).
//
// Hasta acá cada escritura de dos pasos era UNA herramienta: sin confirmacionId
// previsualizaba, con él aplicaba. Al cliente se la anunciaba entera como
// destructiva, y el intermediario de ChatGPT pide permiso para una herramienta
// destructiva ANTES de correrla: frenaba también la previsualización, que no
// escribe nada. La persona tenía que aprobar a ciegas para poder ver qué iba a
// pasar.
//
// Ahora, de cada una se publican dos:
//
//   · `previsualizar_<nombre>`, de SOLO LECTURA: corre exactamente la
//     previsualización de siempre —la MISMA función, llamada sin
//     confirmacionId— y devuelve el confirmacionId. La confirmación se guarda a
//     nombre de la herramienta que aplica (`ctx.herramienta` es `<nombre>`), así
//     que ese id solo sirve para ella;
//   · `<nombre>`, que aplica, con el confirmacionId OBLIGATORIO.
//
// La lógica de previsualizar sigue siendo una sola: la herramienta de siempre.
// Acá no se previsualiza nada, se publica.
//
// ¿Cuáles son de dos pasos? Las que declaran el argumento `confirmacionId`: es
// la marca que ya tenían todas, y derivarla de ahí hace que una herramienta
// nueva de dos pasos quede separada sola, sin una lista que mantener.
//
// Módulo puro: sin Prisma.

import { z } from "zod";

/** El prefijo de la herramienta que previsualiza. */
export const PREFIJO_PREVISUALIZAR = "previsualizar_";

/** El nombre de la herramienta que previsualiza a `nombre`. */
export const nombreDePrevisualizacion = (nombre) => `${PREFIJO_PREVISUALIZAR}${nombre}`;

/** ¿Es una herramienta de dos pasos, tal como está escrita (antes de separarla)? */
export const esDeDosPasos = (h) => Boolean(h?.argumentos?.confirmacionId) && !h.previsualizaPara && !h.aplicaDosPasos;

/** ¿Es la herramienta que aplica de un par separado? */
export const esEjecucionDeDosPasos = (h) => Boolean(h?.aplicaDosPasos);

/** El texto del error cuando se llama a aplicar sin confirmacionId. */
export const faltaConfirmacion = (nombre) =>
  `Falta el confirmacionId: previsualizá primero con ${nombreDePrevisualizacion(nombre)}, mostrale al usuario lo que devuelve y, si está de acuerdo, llamá a ${nombre} con los MISMOS argumentos y ese confirmacionId. No se cambió nada.`;

/** El texto del rechazo cuando el confirmacionId lo dio la previsualización de OTRA herramienta. */
export const confirmacionDeOtra = (nombre, otra) =>
  `Ese confirmacionId lo dio ${nombreDePrevisualizacion(otra)} y solo sirve para ${otra}. Para ${nombre}, previsualizá con ${nombreDePrevisualizacion(nombre)}. No se cambió nada.`;

const sinConfirmacion = (argumentos) => {
  const { confirmacionId: _fuera, ...resto } = argumentos;
  return resto;
};

/** La herramienta que previsualiza: la misma, sin confirmacionId, de solo lectura. */
export function previsualizacionDe(h) {
  const nombre = nombreDePrevisualizacion(h.nombre);
  return {
    ...h,
    nombre,
    titulo: `Previsualizar: ${h.titulo}`,
    descripcion:
      `PASO 1 DE 2, SOLO LECTURA: previsualiza ${h.nombre} y no escribe nada en el ERP. Devuelve qué pasaría y un confirmacionId que solo sirve para ${h.nombre} (una vez, durante 10 minutos, y mientras lo previsualizado siga igual). ` +
      `Mostrale al usuario lo que devuelve; si está de acuerdo, el paso 2 es ${h.nombre} con los MISMOS argumentos y ese confirmacionId. ` +
      `Lo que abajo se describe como "sin confirmacionId" es esta herramienta. ` +
      h.descripcion,
    argumentos: sinConfirmacion(h.argumentos),
    previsualizaPara: h.nombre,
    destructiva: false,
    aplicaDosPasos: false,
    // La misma función de siempre, sin confirmacionId: previsualiza. Lo que
    // devuelve dice cuál es el paso 2, con su nombre de ahora.
    ejecutar: async (args, consultar, ctx) => {
      const r = await h.ejecutar({ ...args, confirmacionId: undefined }, consultar, ctx);
      if (r?.datos?.confirmacionId) {
        return { ...r, datos: { ...r.datos, siguientePaso: `Para aplicar: ${h.nombre} con los MISMOS argumentos y este confirmacionId.` } };
      }
      return r;
    },
  };
}

/** La herramienta que aplica: la misma, con el confirmacionId obligatorio. */
export function ejecucionDe(h) {
  return {
    ...h,
    descripcion:
      `PASO 2 DE 2: aplica lo que mostró ${nombreDePrevisualizacion(h.nombre)}. EXIGE el confirmacionId que devolvió ${nombreDePrevisualizacion(h.nombre)} —de esa herramienta y no de otra, de un solo uso, vence a los 10 minutos—; sin él no hace nada. ` +
      `Llamala solo después de mostrarle la previsualización al usuario y de que esté de acuerdo, con los MISMOS argumentos. ` +
      h.descripcion,
    argumentos: {
      ...h.argumentos,
      confirmacionId: z
        .string()
        .min(10)
        .max(200)
        .describe(
          `El confirmacionId que devolvió ${nombreDePrevisualizacion(h.nombre)} para estos mismos argumentos. Obligatorio: sin él, primero previsualizá.`
        ),
    },
    aplicaDosPasos: true,
  };
}

/** Las herramientas como se publican: cada una de dos pasos, separada en dos. */
export function separarDosPasos(herramientas) {
  return herramientas.flatMap((h) => (esDeDosPasos(h) ? [previsualizacionDe(h), ejecucionDe(h)] : [h]));
}
