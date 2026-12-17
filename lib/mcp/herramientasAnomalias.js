// lib/mcp/herramientasAnomalias.js
//
// consultar_anomalias_operativas (2026-12-17): LA VISTA DETALLADA DE LOS
// DETECTORES DE ANOMALÍAS. Solo lectura.
//
// No es un segundo motor de auditoría: corre los mismos detectores que
// ejecutar_chequeos_salud muestra como chequeos (`lib/anomalias/detectores.js`),
// con el período, los filtros y los umbrales de la llamada, y devuelve cada
// anomalía con su evidencia, su origen y la corrección sugerida (solo texto).
//
// ── PERMISOS Y UBICACIONES, COMO LA PANTALLA ───────────────────────────────
//
// Cada ubicación pasa por la ruta del Valor del Stock
// (`/api/stock_locales/diario/resumen`) corrida como el usuario: `stock.ver`,
// fuera del operador, y un no administrador solo su local. Esa respuesta dice
// qué ubicación es y si es depósito. La empresa completa
// (`todasLasUbicaciones`) es solo para administrador, y recorre las ubicaciones
// del selector de local (`enCadaUbicacion`).

import { z } from "zod";

import { GET as rutaValorDelStock } from "@/app/api/stock_locales/diario/resumen/route";
import { DETECTORES, TIPOS_DE_ANOMALIA } from "@/lib/anomalias/detectores";
import { ESTADO_ANOMALIA, GRAVEDADES } from "@/lib/anomalias/anomalia";
import { NOMBRES_DE_UMBRALES, UMBRALES, umbralesDeLaLlamada } from "@/lib/anomalias/umbrales";
import { ANOMALIAS_POR_PAGINA, consultarAnomalias } from "@/lib/anomalias/consultar";
import { sesionDelUsuario } from "@/lib/mcp/rutaDelErp";
import { conUbicacionesAfuera, enCadaUbicacion } from "@/lib/mcp/enCadaUbicacion";
import { localIdOpcional } from "@/lib/mcp/herramientasDeshacer";
import { fecha } from "@/lib/mcp/herramientasMedioPago";
import { ERROR_EMPRESA_SOLO_ADMIN } from "@/lib/mcp/herramientasStockValorizado";

export const ANOMALIAS_POR_PAGINA_MAXIMO = 200;

/** Una ubicación por la ruta de la pantalla: permiso, cuál es y si es depósito. */
async function ubicacionComoLaPantalla(consultar) {
  const r = await consultar(rutaValorDelStock, "/api/stock_locales/diario/resumen", { unidad: "DIA" });
  if (r.status !== 200 || !r.datos?.ok) return { respuesta: r };
  return { ubicacion: { id: r.datos.local.id, nombre: r.datos.local.nombre, esDeposito: r.datos.local.esDeposito === true } };
}

const esquemaDeUmbrales = z
  .object(Object.fromEntries(NOMBRES_DE_UMBRALES.map((k) => [k, z.number().positive().optional()])))
  .strict()
  .optional()
  .describe(`Umbrales para esta llamada, por nombre (los que no se pasan quedan en su valor por defecto): ${NOMBRES_DE_UMBRALES.map((k) => `${k}=${UMBRALES[k]}`).join(", ")}. Importes en pesos; "veces" es un cociente.`);

export const HERRAMIENTAS_ANOMALIAS = [
  {
    nombre: "consultar_anomalias_operativas",
    titulo: "Anomalías operativas de stock y de costos",
    descripcion:
      "Detecta anomalías operativas de STOCK (movimiento fuera de escala para el producto, stock sobre el máximo, negativo grande o que dura —el negativo chico de un local no cuenta: vender sin stock está permitido; el que ya estaba al empezar el período y no creció va resumido en una sola anomalía de gravedad baja por ubicación—, error de conversión unidad/bulto/kilo, ajuste o conteo con impacto excesivo —y si parece cargado sin coma, lo dice—, stock distinto de su libro) " +
      "y de COSTOS Y PRECIOS (costo multiplicado por el pack, salto de costo, stock sin costo, ventas sin costo, ventas por debajo del costo, precio por debajo del costo, costo histórico de la venta inconsistente, recetas de combo mal cargadas). " +
      "Son los mismos detectores que ejecutar_chequeos_salud muestra como chequeos; ésta es su vista detallada. Cada anomalía trae: id estable (la misma anomalía, el mismo id), tipo, gravedad (crítica, alta, media, baja, por el impacto en pesos), si es error comprobado o posible anomalía a revisar, " +
      "ubicación, producto, fecha, usuario si el registro lo guarda (el libro de stock no lo guarda: sin dato), valor esperado y registrado, impacto económico estimado, evidencia, el movimiento o registro de origen con su comprobante, explicación, corrección sugerida (solo texto, con la herramienta que la haría) y estado: pendiente si sigue hoy, resuelta si ya no. " +
      "Un movimiento o costo anómalo y el ajuste, conteo, anulación o cambio que lo corrigió son UNA anomalía: resuelta, con la corrección en la evidencia y el impacto neto (lo que quedó sin compensar). Las fechas van en hora de Argentina (-03:00). " +
      `Las de evento miran el período (por defecto los últimos ${UMBRALES.diasPorDefecto} días); las de estado (stock sobre máximo, sin costo, conversión, recetas, precio bajo costo de hoy) se miran como están hoy. La valorización en pesos arranca donde arrancan los libros: antes, 'sin historial suficiente'. ` +
      "Totales por tipo, gravedad y estado sobre todo lo filtrado; la lista va paginada, de la más grave a la menos; los detectores corren una vez y las páginas siguientes y los otros filtros reusan esa cuenta por 5 minutos (calculo.calculadoEn lo dice). Una ubicación (la del usuario o localId) o la empresa completa (todasLasUbicaciones, solo administrador). Solo lectura: no corrige nada.",
    argumentos: {
      fechaDesde: fecha("Primer día del período").optional(),
      fechaHasta: fecha("Último día del período, incluido (por defecto hoy)").optional(),
      todasLasUbicaciones: z.boolean().optional().describe("true: la empresa completa, todas las ubicaciones a la vista. Solo administrador."),
      tipo: z.enum(TIPOS_DE_ANOMALIA).optional().describe(`Solo un tipo: ${DETECTORES.map((d) => d.tipo).join(", ")}.`),
      gravedad: z.enum(GRAVEDADES).optional().describe("Solo las de esta gravedad."),
      estado: z.enum(Object.values(ESTADO_ANOMALIA)).optional().describe("pendiente (sigue hoy) o resuelta (ya no se cumple). Sin él, las dos."),
      soloComprobadas: z.boolean().optional().describe("true: solo los errores comprobados, sin las posibles anomalías a revisar."),
      productoId: z.number().int().positive().optional().describe("Solo las de este producto (el id de la ficha, el de buscar_productos)."),
      proveedorId: z.number().int().positive().optional().describe("Solo las de productos de este proveedor (cualquiera de sus tres proveedores)."),
      umbrales: esquemaDeUmbrales,
      pagina: z.number().int().min(1).optional().describe("Número de página, desde 1."),
      tamanioPagina: z.number().int().min(1).max(ANOMALIAS_POR_PAGINA_MAXIMO).optional().describe(`Anomalías por página (por defecto ${ANOMALIAS_POR_PAGINA}, máximo ${ANOMALIAS_POR_PAGINA_MAXIMO}).`),
      localId: localIdOpcional,
    },
    usaLocal: true,
    maxElementos: ANOMALIAS_POR_PAGINA_MAXIMO,
    ejecutar: async (a, consultar, ctx) => {
      const u = umbralesDeLaLlamada(a.umbrales ?? null);
      if (u.error) return { status: 400, datos: { ok: false, error: u.error } };
      if (a.fechaDesde && a.fechaHasta && a.fechaHasta < a.fechaDesde) {
        return { status: 400, datos: { ok: false, error: `fechaHasta (${a.fechaHasta}) es anterior a fechaDesde (${a.fechaDesde}).` } };
      }

      const empresa = a.todasLasUbicaciones === true;
      const ubicaciones = [];
      let afuera = [];
      if (empresa) {
        if (!sesionDelUsuario(ctx.usuario).esAdmin) return { status: 403, datos: { ok: false, error: ERROR_EMPRESA_SOLO_ADMIN } };
        const rec = await enCadaUbicacion(consultar, ctx, async (c) => {
          const p = await ubicacionComoLaPantalla(c);
          if (p.respuesta) return p.respuesta;
          ubicaciones.push(p.ubicacion);
          return { status: 200, datos: { ok: true } };
        });
        if (rec.respuesta) return rec.respuesta;
        afuera = rec.afuera;
      } else {
        const p = await ubicacionComoLaPantalla(consultar);
        if (p.respuesta) return p.respuesta;
        ubicaciones.push(p.ubicacion);
      }

      const r = await consultarAnomalias(ctx.db, {
        ubicaciones,
        fechaDesde: a.fechaDesde ?? null,
        fechaHasta: a.fechaHasta ?? null,
        umbrales: u.umbrales,
        filtros: { tipo: a.tipo, gravedad: a.gravedad, estado: a.estado, soloComprobadas: a.soloComprobadas === true, productoId: a.productoId, proveedorId: a.proveedorId },
        pagina: a.pagina ?? 1,
        tamanioPagina: a.tamanioPagina ?? ANOMALIAS_POR_PAGINA,
      });
      if (r.error) return { status: 400, datos: { ok: false, error: r.error } };
      const datos = {
        ok: true,
        alcance: empresa ? "toda la empresa (las ubicaciones a la vista)" : ubicaciones[0].nombre,
        ubicaciones,
        ...r,
        nota: "Solo lectura: ninguna anomalía se corrige ni se marca. La corrección sugerida es texto; la herramienta que nombra pide su propia confirmación.",
      };
      return { status: 200, datos: conUbicacionesAfuera(datos, afuera) };
    },
  },
];
