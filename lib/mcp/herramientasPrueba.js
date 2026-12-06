// lib/mcp/herramientasPrueba.js
//
// LAS TRES HERRAMIENTAS DE LA SESIÓN DE PRUEBA (2026-12-06).
//
// Iniciar, consultar y cerrar. La lógica vive en `lib/mcp/pruebaErp.js`; acá
// está lo que lee el chat: qué es una prueba, en qué orden se usa y para qué
// NO se usa. La reversión llega en la tanda siguiente (`revertir_prueba_erp`).
//
// Están en una lista aparte de HERRAMIENTAS_ESCRITURA a propósito: no son
// escrituras del negocio, no aceptan `sesionPrueba` (gestionan la prueba misma:
// `gestionaPrueba`) y su permiso —el del Admin— no tiene que sumarse a los que
// deciden si un usuario puede escribir con el MCP (`PERMISOS_DE_ESCRITURA`).

import { z } from "zod";
import { abrirPrueba, cerrarPrueba, consultarPrueba, PERMISO_PRUEBA_ERP } from "@/lib/mcp/pruebaErp";

const CIRCUITO =
  "Circuito de una prueba: 1) iniciar_prueba_erp; 2) operar con las herramientas que escriben pasándoles sesionPrueba con el id de la prueba (desde esta misma conexión se anota igual aunque no lo pases); " +
  "3) consultar_prueba_erp para ver qué quedó anotado; 4) revertir (todavía no existe: llega con revertir_prueba_erp); 5) cerrar_prueba_erp. ";

const NO_SE_USA =
  "Una prueba NO es un simulacro: cada escritura se hace de verdad en el ERP y la prueba solo la anota para poder revertirla. " +
  "No la uses para pagos reales, comprobantes fiscales ni ninguna operación con efectos fuera del ERP (un pago hecho, un comprobante emitido o un aviso enviado no se revierten desde el ERP). ";

const sesionPrueba = z.number().int().positive().optional();

export const HERRAMIENTAS_PRUEBA = [
  {
    nombre: "iniciar_prueba_erp",
    titulo: "Iniciar una sesión de prueba",
    permiso: PERMISO_PRUEBA_ERP,
    gestionaPrueba: true,
    destructiva: false,
    descripcion:
      "Abre una sesión de prueba identificable (id, usuario, conexión, ubicación, motivo y fecha de inicio) y devuelve su id. Desde ahí, todo lo que escriban las herramientas en esa prueba queda anotado: qué herramienta, con qué argumentos, qué contestó, y cada fila creada o tocada con su estado anterior. " +
      CIRCUITO +
      NO_SE_USA +
      "Un usuario tiene una sola prueba abierta a la vez. Pide permiso de administrador.",
    argumentos: {
      motivo: z.string().min(3).max(500).describe("Para qué es la prueba, en una frase (queda en la prueba y en la Bitácora)."),
      localId: z.number().int().positive().optional().describe("Ubicación donde se va a probar, si es una sola. Por defecto la del usuario."),
    },
    ejecutar: (a, _consultar, ctx) =>
      abrirPrueba(ctx.db, { usuario: ctx.usuario, clienteId: ctx.clienteId, localId: a.localId ?? null, motivo: a.motivo }),
  },
  {
    nombre: "consultar_prueba_erp",
    titulo: "Ver lo anotado en una sesión de prueba",
    gestionaPrueba: true,
    descripcion:
      "Lista lo que quedó anotado en una prueba tuya, en orden: por cada llamada, la herramienta, los argumentos, el resultado, las filas de la Bitácora y de los libros de stock, costos y precios que escribió, y cada fila creada, editada o borrada con su estado anterior. Solo lectura. " +
      "Sin sesionPrueba, la prueba abierta, o si no hay ninguna, la última. " +
      CIRCUITO,
    argumentos: { sesionPrueba: sesionPrueba.describe("Id de la prueba. Por defecto la abierta, o la última.") },
    ejecutar: (a, _consultar, ctx) => consultarPrueba(ctx.db, { usuario: ctx.usuario, sesionPrueba: a.sesionPrueba ?? null }),
  },
  {
    nombre: "cerrar_prueba_erp",
    titulo: "Cerrar una sesión de prueba",
    permiso: PERMISO_PRUEBA_ERP,
    gestionaPrueba: true,
    destructiva: false,
    descripcion:
      "Cierra una prueba tuya: desde ahí no se anota nada nuevo en ella, y una escritura que la nombre en sesionPrueba se rechaza sin hacerse. NO revierte nada: lo que se hizo sigue en el ERP. " +
      CIRCUITO,
    argumentos: { sesionPrueba: sesionPrueba.describe("Id de la prueba. Por defecto la abierta.") },
    ejecutar: (a, _consultar, ctx) => cerrarPrueba(ctx.db, { usuario: ctx.usuario, sesionPrueba: a.sesionPrueba ?? null }),
  },
];
