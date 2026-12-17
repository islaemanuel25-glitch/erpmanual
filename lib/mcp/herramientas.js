// lib/mcp/herramientas.js
//
// LAS HERRAMIENTAS DE LECTURA DEL MCP. Las de escritura están en
// `herramientasEscritura.js`.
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
import { GET as rutaCatalogoProveedor } from "@/app/api/productos/catalogo-proveedor/route";
import { GET as rutaCodigosVinculos } from "@/app/api/proveedores/codigos-vinculos/route";
import { TAMANIO_PAGINA_MAXIMO, TAMANIO_PAGINA_POR_DEFECTO } from "@/lib/productos/catalogoDelProveedor";
import { preciosDeLaFicha } from "@/lib/mcp/herramientasEscritura";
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
import { GET as rutaHistorialPrecios } from "@/app/api/productos/historial-precios/route";
import { GET as rutaPedidosOpciones } from "@/app/api/pos-transferencias/opciones/route";
import { GET as rutaPedidosSolicitados } from "@/app/api/pos-transferencias/solicitados/route";
import { GET as rutaPedidoDetalle } from "@/app/api/pos-transferencias/detalle/route";
import { GET as rutaPedidosHistorial } from "@/app/api/pedidos/historial/route";
import { GET as rutaVentasEnEspera } from "@/app/api/pos-ventas/en-espera/route";
import { GET as rutaTurnosYCierres } from "@/app/api/turnos-y-cierres/route";
import { GET as rutaMovimientosDeCaja } from "@/app/api/turnos-y-cierres/cajas/[id]/movimientos/route";
import { CLAVE_OTRO_FINANZAS } from "@/lib/finanzas/periodoFinanciero";
import { hoyArgentinaISO } from "@/lib/fechas/rangoArgentina";
import { TIPO_MOVIMIENTO_CAJA } from "@/lib/turnosYCierres/lecturaTurnosYCierres";
import { ERROR_TIPO_SIN_TURNO, cajaPasaFiltros, cajasDeLaRespuesta, detalleDeCajaParaElChat, listaDeCajasParaElChat, recorteDeMisCajas } from "@/lib/mcp/cajaDelChat";
import { GET as rutaAuditoriaDeCaja } from "@/app/api/turnos-y-cierres/cajas/[id]/auditoria/route";
import {
  MAX_CAJAS_AUDITADAS,
  TIPOS_DE_EVENTO_FILTRABLES,
  auditoriaParaElChat,
  errorDemasiadasCajas,
} from "@/lib/mcp/auditoriaCajaDelChat";
import { avanceDeLasLineas } from "@/lib/pedidos/preparacionDelPedido";
import { ventaDeLaLista, ventaEnDetalle, ventaPedida } from "@/lib/mcp/ventaEnEsperaDelChat";
import { RENGLONES_POR_PAGINA_MAXIMO, RENGLONES_POR_PAGINA_POR_DEFECTO, detalleDeVentaPaginado, pideDetallePaginado } from "@/lib/mcp/detalleDeVentaDelChat";
import { ETAPA, detalleDelPedido, pedidoDeLaListaDelDeposito, pedidoDeLaListaDelLocal } from "@/lib/mcp/pedidoDelDeposito";
import { GET as rutaHistorialProducto } from "@/app/api/productos/historial/route";
import { historialParaElChat, productoDeLaBusqueda } from "@/lib/mcp/historialDelChat";
import { CATEGORIA as CATEGORIA_HISTORIAL, EVENTOS_POR_PAGINA, EVENTOS_POR_PAGINA_MAXIMO } from "@/lib/productos/historial/lineaDeTiempo";
import { HERRAMIENTAS_DIAGNOSTICO } from "@/lib/mcp/herramientasDiagnostico";
import { HERRAMIENTAS_STOCK_LECTURA } from "@/lib/mcp/herramientasStock";
import { HERRAMIENTAS_COMPRAS_LECTURA } from "@/lib/mcp/herramientasCompras";
import { HERRAMIENTAS_MEDIO_PAGO } from "@/lib/mcp/herramientasMedioPago";
import { HERRAMIENTAS_RECEPCION_PREPARADA } from "@/lib/mcp/herramientasRecepcionPreparada";
import { datosDeRecorte } from "@/lib/mcp/recorte";
import { MAX_UBICACIONES, conUbicacionesAfuera, enCadaUbicacion } from "@/lib/mcp/enCadaUbicacion";
import { HERRAMIENTAS_STOCK_VALORIZADO } from "@/lib/mcp/herramientasStockValorizado";
import { HERRAMIENTAS_AUDITORIA_STOCK } from "@/lib/mcp/herramientasAuditoriaStock";
import { HERRAMIENTAS_ANOMALIAS } from "@/lib/mcp/herramientasAnomalias";
import {
  MAX_LOCALES_A_COMPARAR,
  bloquesDelLocal,
  periodoAnterior,
  periodoDelPedido,
  pideLoNuevo,
  totalDeLosLocales,
  variacionContra,
} from "@/lib/mcp/resumenFinancieroDelChat";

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
const hora = z.string().regex(/^\d{1,2}:\d{2}$/);
const fecha = (que) =>z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe(`${que}, en formato AAAA-MM-DD (hora de Argentina).`);

const localOpcionalTodas = z
  .number()
  .int()
  .positive()
  .optional()
  .describe(
    "Id del local o depósito (sale de listar_ubicaciones). Opcional: sin él, se consulta en TODAS las ubicaciones que el usuario puede ver " +
      "y se devuelve el costo y el precio de cada una."
  );

// El recorrido de las ubicaciones vive en `enCadaUbicacion.js` (2026-12-16):
// consultar_stock_valorizado lo usa también. Se reexporta lo que se leía de acá.
export { MAX_UBICACIONES, conUbicacionesAfuera };

/**
 * CUÁNTOS COINCIDÍAN en el buscador del POS, que devuelve solo los más
 * parecidos (`coincidencias` y `mostrados`, 2026-12-10). Con varias
 * ubicaciones, la que más encontró.
 */
export function coincidenciasDeLaBusqueda(respuestas) {
  return Math.max(0, ...respuestas.map((d) => Number(d?.coincidencias ?? d?.items?.length ?? 0) || 0));
}

/** La respuesta de una búsqueda con lo que quedó afuera dicho, si quedó algo. */
export function conLoQueQuedoAfuera(datos, coincidencias, mostrados) {
  const recorte = datosDeRecorte(coincidencias, mostrados, { que: "productos" });
  return recorte ? { ...datos, recorte } : datos;
}


/** Los resultados de buscar en cada ubicación, juntados por producto. */
export function juntarBusquedas(buenas) {
  const porProducto = new Map();
  for (const { ubicacion, datos } of buenas) {
    for (const it of datos.items || []) {
      const clave = it.productoBaseId;
      if (!porProducto.has(clave)) {
        porProducto.set(clave, { productoBaseId: clave, nombre: it.nombre, codigoBarra: it.codigoBarra ?? null, ubicaciones: [] });
      }
      porProducto.get(clave).ubicaciones.push({
        localId: ubicacion.id,
        ubicacion: ubicacion.nombre,
        esDeposito: ubicacion.esDeposito === true,
        precioCosto: it.precioCosto ?? null,
        precioVenta: it.precioVenta ?? null,
        stock: it.stock ?? null,
      });
    }
  }
  return [...porProducto.values()];
}

/** Las fichas de cada ubicación, como una ficha general más el costo y el precio de cada una. */
export function juntarFichas(buenas) {
  const general = buenas[0].datos.item;
  return {
    ok: true,
    producto: general,
    ubicaciones: buenas.map(({ ubicacion, datos }) => ({
      localId: ubicacion.id,
      ubicacion: ubicacion.nombre,
      esDeposito: ubicacion.esDeposito === true,
      precioCosto: datos.item?.precioCosto ?? null,
      precioVenta: datos.item?.precioVenta ?? null,
      margen: datos.item?.margen ?? null,
      reglaPrecio: datos.item?.reglaPrecio ?? null,
      recargoFijoUnidad: datos.item?.recargoFijoUnidad ?? null,
      activo: datos.item?.activo ?? null,
      puedeEditarCosto: datos.puedeEditarCosto !== false,
    })),
  };
}

/**
 * Un producto del catálogo del proveedor, como lo recibe el chat. El costo y la
 * venta, por unidad y por bulto con la MISMA cuenta que las respuestas de
 * cambiar_costo y cambiar_precio_venta (`preciosDeLaFicha`), sobre la ficha que
 * da ver_producto en esa ubicación. El `sku` va aparte de los códigos del
 * proveedor: es el código propio del ERP.
 */
export function productoDelCatalogo({ ficha, categoria, stock, codigosProveedor, descripcionesProveedor }) {
  const precios = preciosDeLaFicha(ficha);
  return {
    id: ficha.baseId,
    nombre: ficha.nombre,
    categoria,
    codigoBarra: ficha.codigoBarra,
    codigoBarraSecundario: ficha.codigoBarraSecundario,
    sku: ficha.sku,
    codigosProveedor,
    descripcionesProveedor,
    unidadMedida: ficha.unidadMedida,
    unidadesPorBulto: precios.unidadesPorBulto,
    costoPorUnidad: precios.costoPorUnidad,
    costoPorBulto: precios.costoPorBulto,
    ventaPorUnidad: precios.ventaPorUnidad,
    ventaPorBulto: precios.ventaPorBulto,
    margen: ficha.margen,
    stock,
    activo: ficha.activo,
  };
}

/** Lo que se declara de cada herramienta de lectura: lee, no borra, no sale del ERP. */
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
      "Con localId devuelve hasta 10 resultados con costo, precio de venta y stock en ese local. " +
      "Sin localId busca en todas las ubicaciones que el usuario puede ver y junta, por producto, el costo, el precio y el stock de cada una. " +
      "Para la ficha completa de uno, usá ver_producto con su baseId.",
    argumentos: {
      texto: z.string().min(1).max(200).describe("Lo que se busca: parte del nombre, un código de barras o un código interno."),
      localId: localOpcionalTodas,
    },
    usaLocal: true,
    ejecutar: async (a, consultar, ctx) => {
      const buscar = (c) => c(rutaBuscarProducto, "/api/pos-ventas/buscar-producto", { q: a.texto });
      if (a.localId) {
        const r = await buscar(consultar);
        if (r.status !== 200 || r.datos?.ok === false) return r;
        return { ...r, datos: conLoQueQuedoAfuera(r.datos, coincidenciasDeLaBusqueda([r.datos]), Number(r.datos.mostrados ?? r.datos.items?.length ?? 0)) };
      }
      const { respuesta, buenas, afuera } = await enCadaUbicacion(consultar, ctx, buscar);
      if (respuesta) return respuesta;
      const items = juntarBusquedas(buenas);
      const coincidencias = coincidenciasDeLaBusqueda(buenas.map((b) => b.datos));
      return { status: 200, datos: conUbicacionesAfuera(conLoQueQuedoAfuera({ ok: true, items }, coincidencias, items.length), afuera) };
    },
  },
  {
    nombre: "ver_producto",
    titulo: "Ver la ficha de un producto",
    descripcion:
      "La ficha de un producto: datos generales, códigos, costo, precio de venta, margen y proveedores, tal como la muestra Productos. " +
      "Con localId, el costo y el precio de esa ubicación; sin localId, la ficha más el costo y el precio de cada ubicación que el usuario puede ver.",
    argumentos: {
      productoId: z.number().int().positive().describe("Id del producto (el baseId que devuelve buscar_productos)."),
      localId: localOpcionalTodas,
    },
    usaLocal: true,
    ejecutar: async (a, consultar, ctx) => {
      const obtener = (c) => c(rutaProductoObtener, "/api/productos/obtener", { id: a.productoId });
      if (a.localId) return obtener(consultar);
      const { respuesta, buenas, afuera } = await enCadaUbicacion(consultar, ctx, obtener);
      if (respuesta) return respuesta;
      return { status: 200, datos: conUbicacionesAfuera(juntarFichas(buenas), afuera) };
    },
  },
  {
    nombre: "listar_productos_proveedor",
    titulo: "Listar el catálogo de un proveedor",
    descripcion:
      "Baja el catálogo completo de un proveedor en una ubicación, de a páginas de hasta 200, para compararlo contra sus listas de precios " +
      "por el código del proveedor y por el código de barras. Trae los productos que tienen al proveedor como principal o secundario y los que " +
      "el ERP ya vinculó a ese proveedor al recibir facturas o procesar listas, sin repetir. Por producto: id (el baseId de las demás herramientas), " +
      "nombre, categoría, códigos de barras, sku (el código interno PROPIO del ERP, que no es del proveedor), codigosProveedor (los códigos de " +
      "ESE proveedor tal como están guardados y, en formasSinPrefijo, la forma sin el prefijo que el papel no imprime, como el 10 de Arcor; " +
      "surtido marca un código que reparte varias variedades), descripcionesProveedor, unidad, unidades por bulto, costo y venta por unidad y " +
      "por bulto, margen, stock y si está activo, en esa ubicación. Solo lee.",
    argumentos: {
      proveedorId: z.number().int().positive().optional().describe("Id del proveedor. Si no lo sabés, pasá proveedor con su nombre."),
      proveedor: z
        .string()
        .min(1)
        .max(120)
        .optional()
        .describe("Nombre del proveedor, o parte. Si coincide con varios, la respuesta trae los candidatos para elegir por proveedorId."),
      localId,
      incluirSinStock: z.boolean().optional().describe("Incluir los que no tienen stock en esa ubicación. Por defecto sí."),
      incluirInactivos: z.boolean().optional().describe("Incluir los productos inactivos. Por defecto no."),
      pagina,
      tamanioPagina: z
        .number()
        .int()
        .min(1)
        .max(TAMANIO_PAGINA_MAXIMO)
        .optional()
        .describe(`Productos por página, hasta ${TAMANIO_PAGINA_MAXIMO}. Por defecto ${TAMANIO_PAGINA_POR_DEFECTO}.`),
    },
    usaLocal: true,
    // La página entera viaja: es para compararla afuera, no para leerla acá.
    maxElementos: TAMANIO_PAGINA_MAXIMO,
    ejecutar: async (a, consultar) => {
      const r = await consultar(rutaCatalogoProveedor, "/api/productos/catalogo-proveedor", {
        proveedorId: a.proveedorId,
        proveedor: a.proveedorId ? undefined : a.proveedor,
        incluirSinStock: a.incluirSinStock === undefined ? undefined : String(a.incluirSinStock),
        incluirInactivos: a.incluirInactivos === undefined ? undefined : String(a.incluirInactivos),
        pagina: a.pagina,
        tamanioPagina: a.tamanioPagina,
      });
      if (r.status !== 200 || !r.datos?.ok) {
        // Un nombre ambiguo trae los candidatos: el error solo no le alcanza al modelo para elegir.
        if (r.datos?.candidatos?.length) {
          const lista = r.datos.candidatos.map((p) => `${p.nombre} (proveedorId ${p.id})`).join("; ");
          return { status: r.status, datos: { ...r.datos, error: `${r.datos.error} Candidatos: ${lista}.` } };
        }
        return r;
      }
      const { productos, ...resto } = r.datos;
      return { status: 200, datos: { ...resto, productos: productos.map(productoDelCatalogo) } };
    },
  },
  {
    nombre: "consultar_codigos_proveedor",
    titulo: "Consultar los códigos de un proveedor vinculados a un producto",
    descripcion:
      "Los vínculos del motor de macheo entre los códigos de un proveedor y los productos del ERP, para un producto (productoId) o para un código: " +
      "también los dados de baja. Por vínculo: el código tal como está guardado y, en formasSinPrefijo, la forma sin el prefijo que el papel no imprime " +
      "(como el 10 de Arcor) según el motor; o el texto, si el vínculo es por texto y no por código; el producto; si está activo; quién lo dio de alta " +
      "(una persona o el motor al aplicar una lista o un papel) y en qué listas y facturas del proveedor aparece ese código. Los surtidos (un código " +
      "que reparte varias variedades) vienen marcados con sus variedades. No incluye el sku ni los códigos de barras del producto: eso es ver_producto. " +
      "Para corregirlos, corregir_codigo_proveedor. Solo lee.",
    argumentos: {
      proveedorId: z.number().int().positive().optional().describe("Id del proveedor. Si no lo sabés, pasá proveedor con su nombre."),
      proveedor: z.string().min(1).max(120).optional().describe("Nombre del proveedor, o parte. Si coincide con varios, la respuesta trae los candidatos."),
      productoId: z.number().int().positive().optional().describe("Id del producto (el baseId de las demás herramientas)."),
      codigo: z.string().min(1).max(60).optional().describe("Un código del proveedor, como lo imprime el papel o como está guardado: encuentra también el guardado con prefijo."),
      localId,
    },
    usaLocal: true,
    ejecutar: async (a, consultar) => {
      const r = await consultar(rutaCodigosVinculos, "/api/proveedores/codigos-vinculos", {
        proveedorId: a.proveedorId,
        proveedor: a.proveedorId ? undefined : a.proveedor,
        productoId: a.productoId,
        codigo: a.codigo,
      });
      if (r.status !== 200 && r.datos?.candidatos?.length) {
        const lista = r.datos.candidatos.map((p) => `${p.nombre} (proveedorId ${p.id})`).join("; ");
        return { status: r.status, datos: { ...r.datos, error: `${r.datos.error} Candidatos: ${lista}.` } };
      }
      return r;
    },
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
      "Las ventas de un rango de fechas, como Reportes de ventas: totales del período (venta, costo, ganancia, por forma de pago), " +
      "totales por operario (quien tenía el PIN en el POS) y por turno de caja, y el listado de ventas paginado con el operario de cada una. " +
      "Se puede filtrar por franja horaria de cada día (hora de Argentina) y por operario. Con ventaId devuelve el detalle de esa venta. " +
      `El detalle llega recortado a ${RENGLONES_POR_PAGINA_MAXIMO} renglones: con ventaId, pagina, tamanioPagina (hasta ${RENGLONES_POR_PAGINA_MAXIMO}) y productoId (el id de la ficha) lo paginan y filtran, ` +
      "y venta.paginaDelDetalle dice totalRenglones (con el filtro), totalRenglonesDeLaVenta y totalPaginas.",
    argumentos: {
      desde: fecha("Primer día").optional(),
      hasta: fecha("Último día").optional(),
      horaDesde: hora.optional().describe("Desde qué hora de cada día, HH:MM, hora de Argentina (por ejemplo 14:00)."),
      horaHasta: hora
        .optional()
        .describe("Hasta qué hora de cada día, HH:MM, sin incluirla (18:00 llega a 17:59). Si es menor que horaDesde, la franja cruza la medianoche."),
      operadorId: z.number().int().positive().optional().describe("Solo las ventas de este operario (el operador.id que trae cada venta)."),
      ventaId: z.number().int().positive().optional().describe("Id de una venta para ver su detalle (productos, pagos)."),
      localId,
      pagina: pagina.describe("Número de página, desde 1. Por defecto 1. Con ventaId, la página de renglones del detalle."),
      tamanioPagina: z
        .number()
        .int()
        .min(1)
        .max(RENGLONES_POR_PAGINA_MAXIMO)
        .optional()
        .describe(`Con ventaId: renglones del detalle por página, de 1 a ${RENGLONES_POR_PAGINA_MAXIMO}. Por defecto ${RENGLONES_POR_PAGINA_POR_DEFECTO}.`),
      productoId: z.number().int().positive().optional().describe("Con ventaId: solo los renglones de este producto (el id de la ficha)."),
    },
    usaLocal: true,
    ejecutar: async (a, consultar) => {
      if (a.ventaId) {
        const r = await consultar(rutaVentaDetalle, `/api/reportes-ventas/detalle/${a.ventaId}`, {}, { params: { id: String(a.ventaId) } });
        // Sin pagina, tamanioPagina ni productoId, la respuesta de siempre.
        if (r.status !== 200 || !pideDetallePaginado(a)) return r;
        return { ...r, datos: detalleDeVentaPaginado(r.datos, { pagina: a.pagina, tamanioPagina: a.tamanioPagina, productoId: a.productoId }) };
      }
      if (!a.desde || !a.hasta) return { status: 400, datos: { ok: false, error: "Indicá desde y hasta (AAAA-MM-DD), o un ventaId." } };
      const fechas = {
        fechaDesde: a.desde,
        fechaHasta: a.hasta,
        horaDesde: a.horaDesde,
        horaHasta: a.horaHasta,
        operadorId: a.operadorId,
      };
      const totales = await consultar(rutaVentasGeneral, "/api/reportes-ventas/general", { ...fechas, desglose: "operario" });
      if (totales.status !== 200) return totales;
      const listado = await consultar(rutaVentasListado, "/api/reportes-ventas/listado", { ...fechas, page: a.pagina });
      if (listado.status !== 200) return listado;
      // Las listas de productos son un top (2026-12-10): se dice de cuántos.
      const top = datosDeRecorte(totales.datos?.productosDistintos, totales.datos?.topProductos?.length ?? 0, { que: "productos vendidos", cuales: "primeros de cada lista", consejo: "" });
      return { status: 200, datos: { ok: true, totales: totales.datos, listado: listado.datos, ...(top ? { recorteDeProductos: top } : {}) } };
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
    ejecutar: async (a, consultar) => {
      if (a.transferenciaId) return consultar(rutaTransferenciaDetalle, "/api/transferencias/detalle", { id: a.transferenciaId });
      // Los totales del período (el barrido entero) solo en la página 1: las
      // demás traen sus filas y nada más (2026-12-13).
      const paginaPedida = a.pagina ?? 1;
      const r = await consultar(rutaTransferenciasListar, "/api/transferencias/listar", {
        estado: a.estado,
        fechaDesde: a.desde,
        fechaHasta: a.hasta,
        page: paginaPedida,
        totales: paginaPedida === 1 ? 1 : undefined,
      });
      if (r.status !== 200 || !r.datos?.ok) return r;
      // Los más transferidos son un top (2026-12-10): se dice de cuántos.
      const top = datosDeRecorte(r.datos.productosDistintos, r.datos.productosMasTransferidos?.length ?? 0, { que: "productos transferidos", cuales: "de más importe", consejo: "" });
      return top ? { ...r, datos: { ...r.datos, recorteDeProductos: top } } : r;
    },
  },
  {
    nombre: "consultar_resumen_financiero",
    titulo: "Resumen financiero",
    descripcion:
      "El Resumen financiero de Finanzas, con el mismo cálculo: ventas, costo, ganancia, comisiones, gastos y movimientos " +
      "de un día, una semana o un mes. Desde el depósito sin destinoLocalId devuelve la lista de locales para elegir. " +
      "Con fechaDesde/fechaHasta (un rango cualquiera), localIds (varios locales) o compararConAnterior (el período anterior de igual largo), contesta en bloques separados: " +
      "resultadoEconomico (Ventas − Costo de lo vendido = Ganancia bruta − Comisiones − Gastos por tipo: sueldos, consumo del personal y otros = Resultado), " +
      "flujoDeDinero (informativo, no resta del Resultado: pagos a proveedores, pago al depósito y lo pendiente, compras del local, deuda con proveedores, caja con los retiros sin clasificar) " +
      "y faltantes (ventas sin costo con importe y productos, días sin ventas). Un local que no vende por el sistema dice que no tiene ventas registradas, no un resultado cero.",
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
      fechaDesde: fecha("Primer día de un rango cualquiera (en vez de periodo)").optional(),
      fechaHasta: fecha("Último día del rango").optional(),
      localIds: z
        .array(z.number().int().positive())
        .min(1)
        .max(MAX_LOCALES_A_COMPARAR)
        .optional()
        .describe(`Varios locales para compararlos (ids de listar_ubicaciones), hasta ${MAX_LOCALES_A_COMPARAR}. Un usuario de un local solo puede pedir el suyo.`),
      compararConAnterior: z.boolean().optional().describe("true: compara contra el período anterior de igual largo."),
      localId,
    },
    usaLocal: true,
    ejecutar: async (a, consultar, ctx) => {
      // Sin nada de lo nuevo, la misma llamada de siempre y la misma respuesta.
      if (!pideLoNuevo(a)) {
        return consultar(rutaTableroFinanzas, "/api/finanzas/tablero", {
          unidad: a.periodo,
          desplazamiento: a.desplazamiento,
          destino: a.destinoLocalId,
        });
      }
      if (a.fechaDesde != null && a.periodo) return { status: 400, datos: { ok: false, error: "Pedí el período con periodo o con fechaDesde/fechaHasta, no con los dos." } };
      if (a.fechaDesde != null && a.fechaHasta != null && a.fechaHasta < a.fechaDesde) {
        return { status: 400, datos: { ok: false, error: `fechaHasta (${a.fechaHasta}) es anterior a fechaDesde (${a.fechaDesde}).` } };
      }
      // Un local, con la ruta de la pantalla y su alcance: por `destino` (el
      // depósito o un administrador eligen local así) y, si eso no lo deja, desde
      // esa misma ubicación, con la regla del ERP que elige un localId.
      const deUnLocal = async (localPedido, periodo) => {
        const params = { ...periodo, destino: localPedido ?? undefined, desglose: 1 };
        let r = await consultar(rutaTableroFinanzas, "/api/finanzas/tablero", params);
        if (localPedido && r.status === 403) {
          const en = await ctx.enUbicacion(localPedido);
          if (en.ok) r = await en.consultar(rutaTableroFinanzas, "/api/finanzas/tablero", { ...periodo, desglose: 1 });
        }
        return r;
      };
      const pedidos = a.localIds?.length ? a.localIds : [a.destinoLocalId ?? null];
      const locales = [];
      for (const l of pedidos) {
        const r = await deUnLocal(l, periodoDelPedido(a));
        if (r.status !== 200 || !r.datos?.ok) return r;
        // Desde el depósito sin local: la lista para elegir, como siempre.
        if (r.datos.vista !== "UN_LOCAL") return r;
        const bloques = bloquesDelLocal(r.datos);
        if (a.compararConAnterior) {
          const ant = await deUnLocal(l ?? r.datos.local.id, periodoAnterior(r.datos.periodo.rango));
          if (ant.status !== 200 || !ant.datos?.ok) return ant;
          bloques.contraElAnterior = variacionContra(bloques, bloquesDelLocal(ant.datos));
        }
        locales.push(bloques);
      }
      return {
        status: 200,
        datos: { ok: true, locales, ...(locales.length > 1 ? { totalDeLosLocales: totalDeLosLocales(locales) } : {}) },
      };
    },
  },
  {
    nombre: "consultar_caja",
    titulo: "Consultar cajas, cierres y movimientos de caja",
    descripcion:
      "Los turnos de caja (una caja por operador) y sus cierres, como Turnos y cierres, con los mismos números: el efectivo esperado es el del arqueo " +
      "(las ventas anuladas y las internas que generaron una transferencia quedan afuera). " +
      "Sin turnoId: la lista de cajas del período (por defecto hoy), cada una con apertura y cierre (cuándo y quién), si está abierta o cerrada, " +
      "efectivo inicial, esperado, contado y diferencia, y lo vendido por forma de pago; se filtra por operadorId y por turnoOperativoId (Mañana, Tarde…). " +
      "Con turnoId (el número de la caja): sus movimientos uno por uno —cambio inicial, ventas resumidas por forma de pago con la cantidad, ingresos, retiros, " +
      "pagos a proveedores, gastos, la entrega del cierre y las ventas anuladas, internas o corregidas— con hora, autor, importe, concepto, " +
      "el signo con que entra al esperado y de dónde salió (chat, pantalla o POS, guardado en el movimiento; en los de antes, de la Bitácora si lo registra); se filtra por tipo. " +
      "Un local ve sus cajas; un cajero, solo las suyas. Esta herramienta no cambia nada.",
    argumentos: {
      desde: fecha("Primer día").optional(),
      hasta: fecha("Último día").optional(),
      turnoId: z.number().int().positive().optional().describe("El número de una caja (turnoId de la lista) para ver sus movimientos."),
      operadorId: z.number().int().positive().optional().describe("Solo las cajas de este operador (operadorId de la lista)."),
      turnoOperativoId: z.number().int().positive().optional().describe("Solo las cajas de este turno operativo (turnoOperativoId de la lista)."),
      tipo: z
        .enum(Object.values(TIPO_MOVIMIENTO_CAJA))
        .optional()
        .describe("Con turnoId: solo los movimientos de este tipo."),
      localId,
      pagina,
    },
    usaLocal: true,
    ejecutar: async (a, consultar, ctx) => {
      if (a.turnoId) {
        const id = String(a.turnoId);
        const r = await consultar(rutaMovimientosDeCaja, `/api/turnos-y-cierres/cajas/${id}/movimientos`, {}, { params: { id } });
        if (r.status !== 200 || !r.datos?.ok) return r;
        return { status: 200, datos: detalleDeCajaParaElChat(r.datos, { tipo: a.tipo, pagina: a.pagina, origen: ctx.raizPublica }) };
      }
      if (a.tipo) return { status: 400, datos: { ok: false, error: ERROR_TIPO_SIN_TURNO } };
      const hoy = hoyArgentinaISO();
      const desde = a.desde ?? a.hasta ?? hoy;
      const hasta = a.hasta ?? a.desde ?? hoy;
      const r = await consultar(rutaTurnosYCierres, "/api/turnos-y-cierres", { unidad: CLAVE_OTRO_FINANZAS, desde, hasta });
      if (r.status !== 200 || !r.datos?.ok) return r;
      return {
        status: 200,
        datos: listaDeCajasParaElChat(r.datos, {
          desde,
          hasta,
          operadorId: a.operadorId,
          turnoOperativoId: a.turnoOperativoId,
          pagina: a.pagina,
          origen: ctx.raizPublica,
        }),
      };
    },
  },
  {
    nombre: "consultar_auditoria_caja",
    titulo: "Auditoría de caja: quién hizo qué y qué se cambió",
    descripcion:
      "La auditoría de una caja (turnoId) o de las cajas de un período (por defecto hoy): quién hizo qué y qué se cambió. " +
      "Devuelve un resumen (correcciones, anulaciones, cambios posteriores al cierre, cajas con diferencia y suma de diferencias); " +
      "la línea de tiempo —apertura (o relevo de otra caja que estaba cerrando), cortes y su cancelación (reapertura), arqueos y retiros, ingresos, gastos, " +
      "pagos a proveedores, cierre, y la verificación de efectivo de Tesorería (quién, cuándo, cuánto contó y la diferencia)— con hora, autor (usuario y operador " +
      "si existe) y origen (chat, pantalla o POS, el que guardó el movimiento; en los de antes, el de la Bitácora si lo registra; si no, 'sin dato'); las correcciones y anulaciones de ventas de esas cajas " +
      "(venta, quién, cuándo, motivo, total antes y después, en qué turno impactó —también con el turno cerrado— y cuánto movió el esperado); " +
      "lo que cambió después del cierre, aparte; y por caja el esperado contra lo contado al cierre y contra Tesorería, con los mismos números que " +
      "consultar_caja y el arqueo. Se filtra por operador, tipo de evento, solo con diferencia y solo cambios posteriores al cierre. " +
      "Pide los permisos de Turnos y cierres; la verificación de Tesorería, además el de ver Tesorería. Un local ve lo suyo. Esta herramienta no cambia nada.",
    argumentos: {
      desde: fecha("Primer día").optional(),
      hasta: fecha("Último día").optional(),
      turnoId: z.number().int().positive().optional().describe("El número de una caja (turnoId de consultar_caja) para auditar solo esa."),
      operadorId: z.number().int().positive().optional().describe("Solo las cajas de este operador."),
      turnoOperativoId: z.number().int().positive().optional().describe("Solo las cajas de este turno operativo (Mañana, Tarde…)."),
      tipoEvento: z
        .enum(TIPOS_DE_EVENTO_FILTRABLES)
        .optional()
        .describe("Solo eventos de este tipo; 'anulacion' y 'correccion' filtran la sección de correcciones."),
      soloConDiferencia: z.boolean().optional().describe("Solo las cajas con diferencia al cierre o en la verificación de Tesorería."),
      soloPosterioresAlCierre: z.boolean().optional().describe("Solo lo que pasó después del cierre de cada caja."),
      localId,
      pagina,
    },
    usaLocal: true,
    ejecutar: async (a, consultar, ctx) => {
      const filtros = {
        operadorId: a.operadorId,
        tipoEvento: a.tipoEvento,
        soloConDiferencia: a.soloConDiferencia,
        soloPosterioresAlCierre: a.soloPosterioresAlCierre,
        pagina: a.pagina,
        origen: ctx.raizPublica,
      };
      const auditar = (id) =>
        consultar(rutaAuditoriaDeCaja, `/api/turnos-y-cierres/cajas/${id}/auditoria`, {}, { params: { id: String(id) } });
      if (a.turnoId) {
        const r = await auditar(a.turnoId);
        if (r.status !== 200 || !r.datos?.ok) return r;
        return { status: 200, datos: auditoriaParaElChat([r.datos], { ...filtros, local: r.datos.local, turnoId: a.turnoId }) };
      }
      const hoy = hoyArgentinaISO();
      const desde = a.desde ?? a.hasta ?? hoy;
      const hasta = a.hasta ?? a.desde ?? hoy;
      const r = await consultar(rutaTurnosYCierres, "/api/turnos-y-cierres", { unidad: CLAVE_OTRO_FINANZAS, desde, hasta });
      if (r.status !== 200 || !r.datos?.ok) return r;
      const cajas = cajasDeLaRespuesta(r.datos).filter((c) =>
        cajaPasaFiltros(c, { desde, hasta, operadorId: a.operadorId, turnoOperativoId: a.turnoOperativoId })
      );
      if (cajas.length > MAX_CAJAS_AUDITADAS) return { status: 400, datos: { ok: false, error: errorDemasiadasCajas(cajas.length) } };
      const auditorias = [];
      for (const c of cajas) {
        const una = await auditar(c.id);
        if (una.status !== 200 || !una.datos?.ok) return una;
        auditorias.push(una.datos);
      }
      const recorte = recorteDeMisCajas(r.datos);
      const datos = auditoriaParaElChat(auditorias, { ...filtros, local: r.datos.local, desde, hasta });
      return { status: 200, datos: recorte ? { ...datos, recorte } : datos };
    },
  },
  {
    // Tanda 10 (2026-12-06): la historia del costo y del precio de venta. Lo
    // que muestra es lo que necesita deshacer_cambio_precio: la operación.
    nombre: "consultar_historial_precios",
    titulo: "Consultar el historial de costo y precio de un producto",
    descripcion:
      "Los cambios de costo y de precio de venta de un producto en una ubicación, del más nuevo al más viejo: el general (la ficha) y el de esa ubicación. " +
      "Cada cambio trae el antes, el después, quién, cuándo, por dónde entró (PANTALLA, MCP, MASIVO, LISTA_PROVEEDOR, RECALCULO_MARGEN, DESHACER, o el de una compra) y la operación que lo agrupa: " +
      "esa operación es la que se le pasa a deshacer_cambio_precio. Los importes son los guardados (por bulto en un pack o cajón). Los cambios anteriores al 2026-12-06 no tienen quién ni operación.",
    argumentos: {
      productoId: z.number().int().positive().describe("Id del producto (el baseId que devuelven buscar_productos y ver_producto)."),
      localId,
    },
    usaLocal: true,
    ejecutar: (a, consultar) => consultar(rutaHistorialPrecios, "/api/productos/historial-precios", { productoId: a.productoId }),
  },
  {
    // 2026-12-08: todo lo que le pasó a un producto, en una sola línea de tiempo.
    nombre: "consultar_historial_producto",
    titulo: "Consultar el historial completo de un producto",
    descripcion:
      "Todo lo que le pasó a un producto, en UNA línea de tiempo de lo más nuevo a lo más viejo: el alta de la ficha y sus modificaciones (Bitácora); " +
      "pedidos a proveedor y recepciones —confirmadas y anuladas— con factura, proveedor, cantidad, presentación y costo; los códigos del proveedor " +
      "(vínculos del motor de macheo, correcciones y surtidos, con la descripción aprendida); las ventas por día y ubicación con cantidad e importe, las anuladas aparte; " +
      "transferencias enviadas, recibidas y canceladas con origen, destino, cantidades y estado; conteos del Control de stock (aceptados, recuentos, borrados, " +
      "puestos en cero), sus diferencias, ajustes manuales y cambios de presentación; los cambios de costo y de precio de venta con su origen; y el stock actual " +
      "por ubicación, en unidades y en bultos. Cada evento que movió stock trae lo que movió en cada ubicación, sacado del libro de stock. " +
      "Sin filtro de fecha, la respuesta compara la suma de esos movimientos con el stock actual de cada ubicación y, si no cierra, dice la diferencia: " +
      "eso es una falla del ERP para revisar. Si el producto absorbió duplicados (unificar_productos), trae también la historia de cada uno, marcada " +
      "con absorbidoDe, y el cuadre de cada producto y de todos juntos (conAbsorbidos). El producto va por productoId o por 'producto' (nombre o código de barras; si hay varios, devuelve los candidatos). " +
      "Sin localId, todas las ubicaciones que el usuario puede ver; un local solo ve lo suyo. Filtros: fechas, tipos y página; los totales son del rango filtrado. " +
      "Solo lee: no cambia nada.",
    argumentos: {
      productoId: z.number().int().positive().optional().describe("Id del producto (el baseId de buscar_productos). Si no lo sabés, pasá 'producto'."),
      producto: z
        .string()
        .min(1)
        .max(200)
        .optional()
        .describe("Nombre (o parte) o código de barras del producto. Si coincide con varios, la respuesta trae los candidatos para elegir por productoId."),
      localId: localOpcionalTodas,
      desde: fecha("Primer día del rango").optional(),
      hasta: fecha("Último día del rango").optional(),
      tipos: z
        .array(z.enum(Object.values(CATEGORIA_HISTORIAL)))
        .min(1)
        .optional()
        .describe(
          "Solo estas familias: ficha (alta y cambios), compras (pedidos y recepciones), codigos (del proveedor), ventas, transferencias, " +
            "ajustes (conteos, diferencias, ajustes manuales y cambios de presentación), precios (costo y precio de venta), stock (otros movimientos del libro)."
        ),
      pagina,
      tamanioPagina: z
        .number()
        .int()
        .min(1)
        .max(EVENTOS_POR_PAGINA_MAXIMO)
        .optional()
        .describe(`Eventos por página, hasta ${EVENTOS_POR_PAGINA_MAXIMO}. Por defecto ${EVENTOS_POR_PAGINA}.`),
    },
    usaLocal: true,
    maxElementos: EVENTOS_POR_PAGINA_MAXIMO,
    ejecutar: async (a, consultar, ctx) => {
      if (a.desde && a.hasta && a.desde > a.hasta) return { status: 400, datos: { ok: false, error: "'desde' es posterior a 'hasta'." } };
      let productoId = a.productoId;
      if (!productoId) {
        if (!a.producto) return { status: 400, datos: { ok: false, error: "Indicá el producto: productoId, o 'producto' con su nombre o código de barras." } };
        const buscar = (c) => c(rutaBuscarProducto, "/api/pos-ventas/buscar-producto", { q: a.producto });
        let items;
        let coincidencias;
        if (a.localId) {
          const r = await buscar(consultar);
          if (r.status !== 200 || r.datos?.ok === false) return r;
          items = juntarBusquedas([{ ubicacion: { id: a.localId }, datos: r.datos }]);
          coincidencias = coincidenciasDeLaBusqueda([r.datos]);
        } else {
          const { respuesta, buenas } = await enCadaUbicacion(consultar, ctx, buscar);
          if (respuesta) return respuesta;
          items = juntarBusquedas(buenas);
          coincidencias = coincidenciasDeLaBusqueda(buenas.map((b) => b.datos));
        }
        const elegido = productoDeLaBusqueda(items, a.producto, { coincidencias });
        if (elegido.error) return { status: elegido.status, datos: { ok: false, error: elegido.error, candidatos: elegido.candidatos } };
        productoId = elegido.productoId;
      }

      const leer = (c) => c(rutaHistorialProducto, "/api/productos/historial", { productoId });
      let buenas;
      let afuera = [];
      if (a.localId) {
        const r = await leer(consultar);
        if (r.status !== 200 || !r.datos?.ok) return r;
        buenas = [{ datos: r.datos }];
      } else {
        const todas = await enCadaUbicacion(consultar, ctx, leer);
        if (todas.respuesta) return todas.respuesta;
        buenas = todas.buenas;
        afuera = todas.afuera;
      }
      return { status: 200, datos: conUbicacionesAfuera(historialParaElChat(buenas.map((b) => b.datos), a), afuera) };
    },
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
  {
    nombre: "consultar_pedidos_deposito",
    titulo: "Consultar los pedidos de los locales al depósito",
    descripcion:
      "Los pedidos que los locales le mandaron al depósito (módulo Pedidos / 'Depósito — preparar pedido'). " +
      "Sin 'pedido': la lista, de los más nuevos a los más viejos, paginada; por defecto los PENDIENTES del depósito (enviados por el local y todavía sin enviar al local: nuevos y en preparación), con su porcentaje preparado y si ya está listo para 'Enviar al local'. " +
      "Con 'pedido' (su número): el detalle renglón por renglón —producto, lo que pidió en la presentación de la pantalla ('2 PACK x10', '3 UNIDAD', '2,000 KG'), el stock del depósito, el estado (pendiente, preparado, corregido, no_hay, reemplazado, agregado), lo que va y qué depósito lo resolvió—, los totales, el porcentaje y si está listo para enviar. " +
      "El depósito ve los pedidos de todos sus locales; un local solo los suyos. " +
      "CIRCUITO: consultá el pedido, prepará con preparar_pedido_deposito usando el 'productoId' de cada renglón tal cual, y volvé a consultar (preparar ya devuelve el detalle con esta misma forma). Esta herramienta no cambia nada.",
    argumentos: {
      pedido: z.number().int().positive().optional().describe("Número del pedido para ver su detalle completo."),
      localQuePidio: z.number().int().positive().optional().describe("Filtrar la lista por el local que pidió (id de listar_ubicaciones)."),
      estado: z
        .enum(["pendientes", "nuevo", "en_preparacion", "listo_para_enviar", "enviado", "cancelado", "todos"])
        .optional()
        .describe(
          "Filtrar la lista. Por defecto 'pendientes'. 'nuevo', 'en_preparacion' y 'listo_para_enviar' son partes de los pendientes. " +
            "'enviado', 'cancelado' y 'todos' son del historial de un local: el depósito ve sus pedidos ya enviados en consultar_transferencias."
        ),
      pagina,
    },
    usaLocal: false,
    ejecutar: async (a, consultar, ctx) => {
      // Quién consulta: la misma pregunta que la pantalla de preparar.
      const opciones = await consultar(rutaPedidosOpciones, "/api/pos-transferencias/opciones");
      if (opciones.status !== 200 || !opciones.datos?.ok) return opciones;
      const esLocal = opciones.datos.modo === "local";
      const leerDetalle = (posId) => consultar(rutaPedidoDetalle, "/api/pos-transferencias/detalle", { posId });

      if (a.pedido) {
        const d = await leerDetalle(a.pedido);        if (d.status !== 200 || !d.datos?.ok) return d;
        return { status: 200, datos: { ok: true, detalle: detalleDelPedido(d.datos.item, { origen: ctx.raizPublica, esLocal }) } };
      }

      const estado = a.estado ?? "pendientes";
      const pasa = (p) => FILTRO_DE_PREPARACION[estado]?.(p) ?? true;
      const paginaPedida = a.pagina ?? 1;

      if (!esLocal) {
        if (!(estado in FILTRO_DE_PREPARACION)) {
          return {
            status: 400,
            datos: { ok: false, error: "La pantalla del depósito lista los pedidos pendientes. Los que ya se enviaron al local están en consultar_transferencias." },
          };
        }
        const sol = await consultar(rutaPedidosSolicitados, "/api/pos-transferencias/solicitados");
        if (sol.status !== 200 || !sol.datos?.ok) return sol;
        const todos = (sol.datos.items ?? [])
          .filter((s) => !a.localQuePidio || s.destinoId === a.localQuePidio)
          .map((s) => pedidoDeLaListaDelDeposito(s, { origen: ctx.raizPublica }))
          .filter(pasa);
        const totalPaginas = Math.max(1, Math.ceil(todos.length / PEDIDOS_POR_PAGINA));
        return {
          status: 200,
          datos: {
            ok: true,
            pedidos: todos.slice((paginaPedida - 1) * PEDIDOS_POR_PAGINA, paginaPedida * PEDIDOS_POR_PAGINA),
            total: todos.length,
            pagina: paginaPedida,
            totalPaginas,
          },
        };
      }

      // Un local: su historial, con el avance de los que el depósito está preparando.
      if (a.localQuePidio && a.localQuePidio !== opciones.datos.local?.id) {
        return { status: 403, datos: { ok: false, error: "Un local solo ve sus propios pedidos." } };
      }
      const h = await consultar(rutaPedidosHistorial, "/api/pedidos/historial", { estado: ESTADO_DEL_HISTORIAL[estado], page: paginaPedida });
      if (h.status !== 200 || !h.datos?.ok) return h;
      const pedidos = [];
      for (const it of h.datos.items ?? []) {
        let avance = null;
        if (it.estado === "Solicitado") {
          const d = await leerDetalle(it.posId);
          if (d.status === 200 && d.datos?.ok) avance = avanceDeLasLineas(d.datos.item.detalles ?? []);
        }
        const p = pedidoDeLaListaDelLocal(it, avance, { origen: ctx.raizPublica });
        if (pasa(p)) pedidos.push(p);
      }
      return { status: 200, datos: { ok: true, pedidos, total: h.datos.total, pagina: h.datos.page, totalPaginas: h.datos.totalPages } };
    },
  },
  {
    nombre: "listar_ventas_en_espera",
    titulo: "Listar las ventas en espera del POS de una ubicación",
    descripcion:
      "Las ventas en espera del POS Ventas de una ubicación (las que deja el chat con armar_carrito_pos y todavía no retomó ni descartó ninguna caja): " +
      "número, cliente (o 'sin cliente'), origen, autor, hora, cuántos productos y el total con los precios del POS de ahora —lo mismo que muestra el botón 'En espera' del POS—, de la más nueva a la más vieja. " +
      "Para ver los productos de una, consultar_venta_en_espera con su número. Esta herramienta no cambia nada.",
    argumentos: {
      localId: z.number().int().positive().describe("Id de la ubicación cuyo POS se consulta (sale de listar_ubicaciones)."),
    },
    usaLocal: true,
    ejecutar: async (_a, consultar) => {
      const r = await consultar(rutaVentasEnEspera, "/api/pos-ventas/en-espera");
      if (r.status !== 200 || !r.datos?.ok) return r;
      return { status: 200, datos: { ok: true, ubicacion: r.datos.local, cantidad: r.datos.cantidad, ventas: r.datos.items.map(ventaDeLaLista) } };
    },
  },
  {
    nombre: "consultar_venta_en_espera",
    titulo: "Ver una venta en espera del POS",
    descripcion:
      "El detalle de una venta en espera del POS de una ubicación, por su número: cliente, cada producto con su cantidad como la cuenta el POS de esa ubicación ('5 UNIDAD', '2 PACK x10', '0,250 KG'), el precio y el subtotal de ahora, el total, y la VERSIÓN. " +
      "La versión hay que mandarla tal cual a editar_venta_en_espera: si la venta cambió desde entonces, la edición se rechaza. " +
      "Si el número no está en espera en esa ubicación (ya se retomó, se descartó o no es de ahí), lo dice y devuelve las que sí están. Esta herramienta no cambia nada.",
    argumentos: {
      localId: z.number().int().positive().describe("Id de la ubicación (sale de listar_ubicaciones)."),
      venta: z.number().int().positive().describe("Número de la venta en espera (el que devuelve listar_ventas_en_espera o armar_carrito_pos)."),
    },
    usaLocal: true,
    ejecutar: async (a, consultar) => {
      const r = await consultar(rutaVentasEnEspera, "/api/pos-ventas/en-espera");
      if (r.status !== 200 || !r.datos?.ok) return r;
      const p = ventaPedida(r.datos.items, a.venta, { local: r.datos.local });
      if (!p.venta) return p;
      return { status: 200, datos: { ok: true, venta: ventaEnDetalle(p.venta) } };
    },
  },
  ...HERRAMIENTAS_DIAGNOSTICO,
  // El Control de stock y su historial, de solo lectura (2026-12-09).
  ...HERRAMIENTAS_STOCK_LECTURA,
  // Pedidos a proveedor, faltantes contra el mínimo y la cuenta corriente con
  // un proveedor, de solo lectura (2026-12-10): `herramientasCompras.js`.
  ...HERRAMIENTAS_COMPRAS_LECTURA,
  // Ventas por medio de pago, franja, período y local (2026-12-12):
  // `herramientasMedioPago.js`.
  ...HERRAMIENTAS_MEDIO_PAGO,
  // Una recepción preparada, renglón por renglón, de solo lectura (2026-12-16).
  ...HERRAMIENTAS_RECEPCION_PREPARADA,
  // El stock valorizado a costo y a venta, con el total igual al "Ahora" de
  // Finanzas → Valor del Stock (2026-12-16).
  ...HERRAMIENTAS_STOCK_VALORIZADO,
  // Por qué cambió el stock valorizado entre dos fechas, con la historia del
  // Valor del Stock y del Stock Diario (2026-12-16).
  ...HERRAMIENTAS_AUDITORIA_STOCK,
  // La vista detallada de los detectores de anomalías operativas, los mismos
  // que ejecutar_chequeos_salud corre como chequeos (2026-12-17).
  ...HERRAMIENTAS_ANOMALIAS,
];

/** Cuántos pedidos por página devuelve la lista del depósito (la ruta no pagina). */
export const PEDIDOS_POR_PAGINA = 20;

/** Los filtros que son partes de los pendientes, sobre un pedido de la lista. */
const FILTRO_DE_PREPARACION = Object.freeze({
  pendientes: () => true,
  nuevo: (p) => p.preparacion === ETAPA.NUEVO,
  en_preparacion: (p) => p.preparacion === ETAPA.EN_PREPARACION,
  listo_para_enviar: (p) => p.preparacion === ETAPA.LISTO,
});

/** El estado del historial del local que corresponde a cada filtro. */
const ESTADO_DEL_HISTORIAL = Object.freeze({
  pendientes: "Solicitado",
  nuevo: "Solicitado",
  en_preparacion: "Solicitado",
  listo_para_enviar: "Solicitado",
  enviado: "Enviado",
  cancelado: "Cancelado",
  todos: undefined,
});
