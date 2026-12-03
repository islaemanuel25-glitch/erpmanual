// lib/mcp/herramientas.js
//
// LAS HERRAMIENTAS DEL MCP. TODAS DE SOLO LECTURA EN ESTA TANDA.
//
// Cada una es la traducción de los argumentos del chat a la MISMA ruta del ERP
// que usa la pantalla equivalente, y nada más: el permiso, el local, el grupo y
// el cálculo los decide esa ruta (ver `rutaDelErp.js`). Si la ruta contesta
// "sin permiso", la herramienta contesta "sin permiso" y no los datos.
//
// Lo único que se agrega acá es lo que el chat necesita y la pantalla no:
//   · las descripciones, en castellano, escritas para que el modelo elija bien;
//   · el tope de tamaño de la respuesta (`acotar`, en `resultado.js`), para que
//     una lista larga no ahogue la conversación. Las rutas ya paginan; esto es
//     el seguro.
//
// El grupo/empresa NUNCA es un argumento: sale del usuario del token. El local
// sí, opcional, y se valida con la regla del ERP antes de consultar.

import { z } from "zod";

import { GET as rutaLocalesOpciones } from "@/app/api/locales/opciones/route";
import { GET as rutaBuscarProducto } from "@/app/api/pos-ventas/buscar-producto/route";
import { GET as rutaProductoObtener } from "@/app/api/productos/obtener/route";
import { GET as rutaStockListar } from "@/app/api/stock_locales/listar/route";
import { GET as rutaVentasGeneral } from "@/app/api/reportes-ventas/general/route";
import { GET as rutaVentasListado } from "@/app/api/reportes-ventas/listado/route";
import { GET as rutaVentaDetalle } from "@/app/api/reportes-ventas/detalle/[id]/route";
import { GET as rutaComprasListar } from "@/app/api/compras-proveedor/listar/route";
import { GET as rutaCompraObtener } from "@/app/api/compras-proveedor/obtener/route";
import { GET as rutaTransferenciasListar } from "@/app/api/transferencias/listar/route";
import { GET as rutaTransferenciaDetalle } from "@/app/api/transferencias/detalle/route";
import { GET as rutaTableroFinanzas } from "@/app/api/finanzas/tablero/route";
import { GET as rutaBitacora } from "@/app/api/auditoria/listar/route";

// ── LOS ARGUMENTOS QUE SE REPITEN ──────────────────────────────────────────

const localId = z
  .number()
  .int()
  .positive()
  .optional()
  .describe(
    "Id del local o depósito a consultar (sale de listar_ubicaciones). Opcional: sin él se usa el local del usuario. " +
      "Un usuario que no es administrador solo puede consultar su propio local."
  );
const pagina = z.number().int().min(1).optional().describe("Número de página, desde 1. Por defecto 1.");
const fecha = (que) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe(`${que}, en formato AAAA-MM-DD (hora de Argentina).`);

/** Lo que se declara de cada herramienta de esta tanda: lee, no borra, no sale del ERP. */
export const ANOTACIONES_SOLO_LECTURA = Object.freeze({
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
});

// ── LAS HERRAMIENTAS ───────────────────────────────────────────────────────
//
// `ejecutar(args, consultar)`: `consultar(handler, ruta, parametros, opciones)`
// corre la ruta como el usuario, con el local ya validado, y devuelve
// `{ status, datos }`. Lo arma `servidorMcp.js`.

export const HERRAMIENTAS = [
  {
    nombre: "listar_ubicaciones",
    titulo: "Listar locales y depósitos",
    descripcion:
      "Lista los locales y depósitos que el usuario puede consultar, con su id y si es depósito. " +
      "Usala primero cuando haga falta indicar un local en otra herramienta.",
    argumentos: {},
    usaLocal: false,
    ejecutar: (_a, consultar) => consultar(rutaLocalesOpciones, "/api/locales/opciones"),
  },
  {
    nombre: "buscar_productos",
    titulo: "Buscar productos",
    descripcion:
      "Busca productos como el buscador del POS: por nombre, código de barras o código interno (SKU). " +
      "Devuelve hasta 10 resultados con precio de venta y stock en el local. " +
      "Para la ficha completa de uno, usá ver_producto con su baseId.",
    argumentos: {
      texto: z.string().min(1).max(200).describe("Lo que se busca: parte del nombre, un código de barras o un código interno."),
      localId,
    },
    usaLocal: true,
    ejecutar: (a, consultar) => consultar(rutaBuscarProducto, "/api/pos-ventas/buscar-producto", { q: a.texto }),
  },
  {
    nombre: "ver_producto",
    titulo: "Ver la ficha de un producto",
    descripcion:
      "La ficha de un producto en una ubicación: datos generales, códigos, costo, precio de venta, margen y proveedores, " +
      "tal como la muestra Productos. El costo y el precio son los de la ubicación consultada.",
    argumentos: {
      productoId: z.number().int().positive().describe("Id del producto (el baseId que devuelve buscar_productos)."),
      localId,
    },
    usaLocal: true,
    ejecutar: (a, consultar) => consultar(rutaProductoObtener, "/api/productos/obtener", { id: a.productoId }),
  },
  {
    nombre: "consultar_stock",
    titulo: "Consultar stock",
    descripcion:
      "El stock de un local o del depósito, como la pantalla de Stock: cantidad, mínimo y máximo por producto, de a 25 por página. " +
      "Se puede buscar por texto y filtrar.",
    argumentos: {
      texto: z.string().max(200).optional().describe("Buscar por nombre o código."),
      filtro: z
        .enum(["con_stock", "sin_stock", "faltantes", "negativo"])
        .optional()
        .describe("con_stock: solo con unidades; sin_stock: en cero; faltantes: bajo el mínimo; negativo: stock negativo."),
      localId,
      pagina,
    },
    usaLocal: true,
    ejecutar: (a, consultar) =>
      consultar(rutaStockListar, "/api/stock_locales/listar", {
        q: a.texto,
        page: a.pagina,
        conStock: a.filtro === "con_stock" ? "true" : undefined,
        sinStock: a.filtro === "sin_stock" ? "true" : undefined,
        faltantes: a.filtro === "faltantes" ? "true" : undefined,
        negativo: a.filtro === "negativo" ? "true" : undefined,
      }),
  },
  {
    nombre: "consultar_ventas",
    titulo: "Consultar ventas",
    descripcion:
      "Las ventas de un rango de fechas, como Reportes de ventas: totales del período (venta, costo, ganancia, por forma de pago) " +
      "y el listado de ventas paginado. Con ventaId devuelve el detalle de esa venta.",
    argumentos: {
      desde: fecha("Primer día").optional(),
      hasta: fecha("Último día").optional(),
      ventaId: z.number().int().positive().optional().describe("Id de una venta para ver su detalle (productos, pagos)."),
      localId,
      pagina,
    },
    usaLocal: true,
    ejecutar: async (a, consultar) => {
      if (a.ventaId) return consultar(rutaVentaDetalle, `/api/reportes-ventas/detalle/${a.ventaId}`, {}, { params: { id: String(a.ventaId) } });
      if (!a.desde || !a.hasta) return { status: 400, datos: { ok: false, error: "Indicá desde y hasta (AAAA-MM-DD), o un ventaId." } };
      const fechas = { fechaDesde: a.desde, fechaHasta: a.hasta };
      const totales = await consultar(rutaVentasGeneral, "/api/reportes-ventas/general", fechas);
      if (totales.status !== 200) return totales;
      const listado = await consultar(rutaVentasListado, "/api/reportes-ventas/listado", { ...fechas, page: a.pagina });
      if (listado.status !== 200) return listado;
      return { status: 200, datos: { ok: true, totales: totales.datos, listado: listado.datos } };
    },
  },
  {
    nombre: "consultar_compras",
    titulo: "Consultar pedidos a proveedor",
    descripcion:
      "Los pedidos a proveedor (compras), como el módulo de Compras: lista paginada con proveedor, estado y total. " +
      "Con pedidoId devuelve el pedido con su detalle de productos.",
    argumentos: {
      pedidoId: z.number().int().positive().optional().describe("Id de un pedido para ver su detalle."),
      estado: z.enum(["BORRADOR", "CONFIRMADO", "ENVIADO", "RECIBIDO", "ANULADO"]).optional().describe("Filtrar por estado."),
      proveedorId: z.number().int().positive().optional().describe("Filtrar por proveedor."),
      desde: fecha("Desde").optional(),
      hasta: fecha("Hasta").optional(),
      localId,
      pagina,
    },
    usaLocal: true,
    ejecutar: (a, consultar) =>
      a.pedidoId
        ? consultar(rutaCompraObtener, "/api/compras-proveedor/obtener", { id: a.pedidoId })
        : consultar(rutaComprasListar, "/api/compras-proveedor/listar", {
            estado: a.estado,
            proveedorId: a.proveedorId,
            fechaDesde: a.desde,
            fechaHasta: a.hasta,
            page: a.pagina,
          }),
  },
  {
    nombre: "consultar_transferencias",
    titulo: "Consultar transferencias",
    descripcion:
      "Las transferencias de mercadería entre el depósito y los locales, como el módulo de Transferencias: lista paginada " +
      "con origen, destino, estado e importe. Con transferenciaId devuelve el detalle con sus productos.",
    argumentos: {
      transferenciaId: z.number().int().positive().optional().describe("Id de una transferencia para ver su detalle."),
      estado: z
        .enum(["Pendiente", "Enviada", "Recibiendo", "Recibida", "Cancelando", "Cancelada"])
        .optional()
        .describe("Filtrar por estado."),
      desde: fecha("Desde").optional(),
      hasta: fecha("Hasta").optional(),
      localId,
      pagina,
    },
    usaLocal: true,
    ejecutar: (a, consultar) =>
      a.transferenciaId
        ? consultar(rutaTransferenciaDetalle, "/api/transferencias/detalle", { id: a.transferenciaId })
        : consultar(rutaTransferenciasListar, "/api/transferencias/listar", {
            estado: a.estado,
            fechaDesde: a.desde,
            fechaHasta: a.hasta,
            page: a.pagina,
          }),
  },
  {
    nombre: "consultar_resumen_financiero",
    titulo: "Resumen financiero",
    descripcion:
      "El Resumen financiero de Finanzas, con el mismo cálculo: ventas, costo, ganancia, comisiones, gastos y movimientos " +
      "de un día, una semana o un mes. Desde el depósito sin destinoLocalId devuelve la lista de locales para elegir.",
    argumentos: {
      periodo: z.enum(["DIA", "SEMANA", "MES"]).optional().describe("Unidad del período. Por defecto DIA."),
      desplazamiento: z
        .number()
        .int()
        .max(0)
        .min(-60)
        .optional()
        .describe("0 es el período en curso, -1 el anterior, -2 el previo, etc. Por defecto 0."),
      destinoLocalId: z.number().int().positive().optional().describe("Desde el depósito: el local cuyo resumen se quiere ver."),
      localId,
    },
    usaLocal: true,
    ejecutar: (a, consultar) =>
      consultar(rutaTableroFinanzas, "/api/finanzas/tablero", {
        unidad: a.periodo,
        desplazamiento: a.desplazamiento,
        destino: a.destinoLocalId,
      }),
  },
  {
    nombre: "consultar_bitacora",
    titulo: "Consultar la bitácora de auditoría",
    descripcion:
      "La bitácora de auditoría: quién hizo qué cambio, cuándo y dónde. Requiere el permiso auditoria.ver. " +
      "Paginada, de la más nueva a la más vieja.",
    argumentos: {
      desde: fecha("Desde").optional(),
      hasta: fecha("Hasta").optional(),
      entidad: z.string().max(100).optional().describe("Filtrar por entidad (por ejemplo ProductoBase, Venta)."),
      accion: z.string().max(100).optional().describe("Filtrar por acción (por ejemplo creado, editado, eliminado)."),
      usuarioId: z.number().int().positive().optional().describe("Filtrar por usuario."),
      filtroLocalId: z.number().int().positive().optional().describe("Filtrar por local."),
      pagina,
      tamanioPagina: z.number().int().min(5).max(50).optional().describe("Filas por página, de 5 a 50. Por defecto 25."),
    },
    usaLocal: false,
    ejecutar: (a, consultar) =>
      consultar(rutaBitacora, "/api/auditoria/listar", {
        desde: a.desde,
        hasta: a.hasta,
        entidad: a.entidad,
        accion: a.accion,
        usuarioId: a.usuarioId,
        localId: a.filtroLocalId,
        page: a.pagina,
        pageSize: a.tamanioPagina,
      }),
  },
];
