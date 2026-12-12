// lib/mcp/herramientasMedioPago.js
//
// ANALIZAR LAS VENTAS POR MEDIO DE PAGO DESDE EL CHAT (2026-12-12). Solo lee.
//
// Como `consultar_ventas`, corre la ruta del ERP como el usuario:
// `/api/reportes-ventas/medio-pago`, con el permiso `reportes.ver` y la regla
// de locales del reporte general (`lib/reportes-ventas/alcanceDelReporte.js`).
// El cálculo es `lib/reportes-ventas/ventasPorMedioPago.js`.
//
// El local se elige acá y no en el armazón (`usaLocal: false`) porque además
// de un id acepta "todos", que el armazón no sabe elegir. Un id se elige con la
// MISMA regla (`ctx.enUbicacion`, que es `elegirUbicacion`).

import { z } from "zod";

import { GET as rutaMedioPago } from "@/app/api/reportes-ventas/medio-pago/route";
import { GET as rutaLocalesOpciones } from "@/app/api/locales/opciones/route";
import { sesionDelUsuario } from "@/lib/mcp/rutaDelErp";
import { AGRUPACIONES, DIAS_SEMANA, LIMITE_MAXIMO, LIMITE_POR_DEFECTO, ORDENES } from "@/lib/reportes-ventas/ventasPorMedioPago";
import { MEDIOS_PAGO } from "@/lib/pos-ventas/pagos";

const hora = z.string().regex(/^\d{1,2}:\d{2}$/);
const fecha = (que) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe(`${que}, en formato AAAA-MM-DD (hora de Argentina).`);
const dia = z.enum(Object.keys(DIAS_SEMANA));

/** Los argumentos de la herramienta como los parámetros de la ruta. */
export function parametrosDeLaRuta(a) {
  return {
    fechaDesde: a.desde,
    fechaHasta: a.hasta,
    agrupacion: a.agrupacion,
    inicioSemana: a.inicioSemana,
    diasSemana: a.diasSemana?.join(","),
    franjas: a.franjas?.map((f) => `${f.desde}-${f.hasta}`).join(","),
    mediosPago: a.mediosPago?.join(","),
    productoId: a.productoId,
    categoriaId: a.categoriaId,
    orden: a.orden,
    limite: a.limite,
    page: a.pagina,
  };
}

export const HERRAMIENTAS_MEDIO_PAGO = [
  {
    nombre: "analizar_ventas_por_medio_pago",
    titulo: "Analizar ventas por medio de pago",
    descripcion:
      "Ventas por medio de pago, franja horaria, período (día, semana o mes) y local, con los criterios de Reportes de ventas: " +
      "por producto, cantidad, tickets, importe bruto, costo histórico, comisiones, neto recibido, ganancia neta y % de rentabilidad " +
      "(top N por combinación). Además: participación de cada medio, ticket promedio, facturación por franja, productos con ganancia " +
      "negativa después de comisiones, comparación entre locales y entre períodos, y un control de que los totales por medio cierran " +
      "contra los totales sin separar. Sin anuladas ni ventas internas; el consumo del personal no es venta. Un pago mixto se reparte " +
      "por la proporción de cada pago y su cantidad va entera al medio de mayor importe. tipoReal \"no registrado\" significa que el " +
      "pago no guardó si fue QR, débito o crédito: no se infiere. Solo lee.",
    argumentos: {
      localId: z
        .union([z.number().int().positive(), z.literal("todos")])
        .optional()
        .describe(
          "Id del local (sale de listar_ubicaciones), o \"todos\" (solo administrador: los locales de su grupo). " +
            "Sin él, el local del usuario. Un usuario que no es administrador solo puede consultar su propio local."
        ),
      desde: fecha("Primer día"),
      hasta: fecha("Último día"),
      agrupacion: z.enum(AGRUPACIONES).optional().describe("Período de cada fila: dia, semana o mes. Por defecto semana."),
      inicioSemana: dia.optional().describe("Con qué día empieza la semana. Por defecto lunes (el negocio usa domingo en otras pantallas)."),
      diasSemana: z.array(dia).max(7).optional().describe("Solo estos días de la semana (por ejemplo [\"sabado\", \"domingo\"])."),
      franjas: z
        .array(z.object({ desde: hora, hasta: hora }).strict())
        .max(12)
        .optional()
        .describe(
          "Franjas horarias de cada día, HH:MM, hora de Argentina; el hasta no se incluye. \"00:00\" o \"24:00\" como hasta es el fin del día " +
            "(16:00–00:00). Un hasta menor que el desde cruza la medianoche. No pueden pisarse. Sin franjas, el día entero; con franjas, " +
            "las ventas fuera de todas quedan afuera."
        ),
      mediosPago: z
        .array(z.enum(MEDIOS_PAGO.map((m) => m.toLowerCase())))
        .optional()
        .describe("Solo estos medios de pago."),
      productoId: z.number().int().positive().optional().describe("Solo este producto (el baseId)."),
      categoriaId: z.number().int().positive().optional().describe("Solo los productos de esta categoría."),
      orden: z.enum(ORDENES).optional().describe("Cómo se elige el top de cada combinación: cantidad (por defecto), facturacion o ganancia."),
      limite: z
        .number()
        .int()
        .min(1)
        .max(LIMITE_MAXIMO)
        .optional()
        .describe(`Cuántos productos por combinación de local, período, franja y medio. Por defecto ${LIMITE_POR_DEFECTO}.`),
      pagina: z.number().int().min(1).optional().describe("Página de las filas de productos, desde 1. Por defecto 1."),
    },
    usaLocal: false,
    ejecutar: async (a, consultar, ctx) => {
      const parametros = parametrosDeLaRuta(a);
      if (a.localId === "todos") {
        if (!sesionDelUsuario(ctx.usuario).esAdmin) {
          return { status: 403, datos: { ok: false, error: "Solo un administrador puede pedir todos los locales." } };
        }
        // La ruta toma "todos" del grupo del local del contexto: el propio
        // del administrador o, si no tiene, la primera ubicación que ve.
        let desde = ctx.usuario?.localId;
        if (!desde) {
          const opciones = await consultar(rutaLocalesOpciones, "/api/locales/opciones");
          desde = opciones.datos?.items?.[0]?.id;
          if (!desde) return { status: 404, datos: { ok: false, error: "No hay ubicaciones para consultar." } };
        }
        const en = await ctx.enUbicacion(desde);
        if (!en.ok) return { status: en.status, datos: { ok: false, error: en.error } };
        return en.consultar(rutaMedioPago, "/api/reportes-ventas/medio-pago", { ...parametros, alcance: "todos" });
      }
      if (a.localId) {
        const en = await ctx.enUbicacion(a.localId);
        if (!en.ok) return { status: en.status, datos: { ok: false, error: en.error } };
        return en.consultar(rutaMedioPago, "/api/reportes-ventas/medio-pago", parametros);
      }
      return consultar(rutaMedioPago, "/api/reportes-ventas/medio-pago", parametros);
    },
  },
];
