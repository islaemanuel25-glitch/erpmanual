// lib/mcp/herramientasEscritura.js
//
// LAS HERRAMIENTAS DE ESCRITURA DEL MCP.
//
// El criterio es el mismo de las de lectura (`herramientas.js`): cada una corre
// adentro del servidor LA MISMA RUTA del ERP que usa la pantalla equivalente,
// como el usuario dueño del token. La validación, la transacción, el permiso,
// el aislamiento por empresa y local, la propagación de costos y la Bitácora
// son los de esa ruta. Acá no se escribe ninguna regla de negocio.
//
// Lo que sí se hace acá es lo que en la pantalla hace el FORMULARIO antes de
// llamar a la ruta, y se hace con las MISMAS piezas que usa el formulario:
//
//   · Productos: la ruta de editar recibe la ficha ENTERA. Se lee con
//     `/api/productos/obtener`, se traduce con `fichaDelFormulario`, se cambia
//     con `fichaConCosto` / `fichaConMargen` / `fichaConVenta` /
//     `fichaConVentaPorRecargo` —lo que pasa en el formulario al tipear— y se
//     manda con `pedidoDeGuardado` (lib/productos/formularioDeProducto.js).
//   · Costos y precios de varios productos: la previsualización y la
//     aplicación de Actualización de precios (`/api/productos/precios/…`), en
//     dos pasos con id de confirmación (`confirmaciones.js`).
//   · Pedido a proveedor: el motor de macheo de "Crear borrador desde archivo"
//     (`prepararLineasImportadas`), el criterio de renglón listo (`lineaLista`)
//     y el armado del cuerpo (`consolidarLineasImportadas`), contra
//     `/api/compras-proveedor/crear`.
//   · Recepción de una factura: "Llegó algo sin pedido" de Recibir mercadería
//     (`/api/compras-proveedor/crear` con `nacidoDeFactura`), la factura
//     guardada por el camino de después de la lectura
//     (`/api/compras-proveedor/comprobantes/desde-datos`) y el vínculo de la
//     hoja de la recepción (`/api/compras-proveedor/comprobantes/vincular`).
//
// `permiso` es el mismo que exige la ruta. El servidor lo revisa antes de
// correr la herramienta para contestar claro; la ruta lo vuelve a revisar.

import { z } from "zod";

import { GET as rutaProductoObtener } from "@/app/api/productos/obtener/route";
import { POST as rutaProductoCrear } from "@/app/api/productos/crear/route";
import { PUT as rutaProductoEditar } from "@/app/api/productos/editar/[id]/route";
import { GET as rutaReglaPropuesta } from "@/app/api/productos/regla-propuesta/route";
import { POST as rutaPreciosPreview } from "@/app/api/productos/precios/preview/route";
import { POST as rutaPreciosApply } from "@/app/api/productos/precios/apply/route";
import { GET as rutaComprasProductos } from "@/app/api/compras-proveedor/productos/route";
import { GET as rutaComprasReceta } from "@/app/api/compras-proveedor/recetas/obtener/route";
import { POST as rutaComprasCrear } from "@/app/api/compras-proveedor/crear/route";
import { POST as rutaComprasAnular } from "@/app/api/compras-proveedor/anular/[id]/route";
import { POST as rutaComprobanteDesdeDatos } from "@/app/api/compras-proveedor/comprobantes/desde-datos/route";
import { POST as rutaComprobanteVincular } from "@/app/api/compras-proveedor/comprobantes/vincular/route";
import { POST as rutaDividirRenglon, DELETE as rutaDeshacerDivision } from "@/app/api/compras-proveedor/comprobantes/dividir-renglon/route";
import { GET as rutaProveedoresListar } from "@/app/api/proveedores/listar/route";
import { GET as rutaPedidosCatalogo } from "@/app/api/pedidos/catalogo/route";
import { POST as rutaPedidosCargarLista } from "@/app/api/pedidos/cargar-lista/route";
import { cantidadQueLaPantallaCarga, comoSeTomo as comoSeTomoEnPedido, huellasDeLaLista, porQueNoSeCarga } from "@/lib/pedidos/listaDelChat";
import { GET as rutaPrepararOpciones } from "@/app/api/pos-transferencias/opciones/route";
import { GET as rutaPrepararSolicitados } from "@/app/api/pos-transferencias/solicitados/route";
import { GET as rutaPrepararDetalle } from "@/app/api/pos-transferencias/detalle/route";
import { POST as rutaPrepararEditar } from "@/app/api/pos-transferencias/detalle/editar/route";
import { GET as rutaPrepararBuscar } from "@/app/api/pos-transferencias/buscarProductos/route";
import { NO_HAY, estaRevisada, vaCompleto } from "@/lib/pedidos/revisionDeLinea";
import { FILTRO_PREPARAR, esAgregada, lineasVisibles, pidioEnUnidades, rotuloDeLoPedido, sePesa } from "@/lib/pedidos/preparacionDelPedido";
import { detalleDelPedido, renglonDelDetalle } from "@/lib/mcp/pedidoDelDeposito";
import { GET as rutaPosBuscarProducto } from "@/app/api/pos-ventas/buscar-producto/route";
import { GET as rutaClientesBuscar } from "@/app/api/clientes/buscar/route";
import { GET as rutaVentasEnEsperaLeer, POST as rutaVentaEnEsperaCrear } from "@/app/api/pos-ventas/en-espera/route";
import { PATCH as rutaVentaEnEsperaEditar } from "@/app/api/pos-ventas/en-espera/[id]/route";
import {
  ERROR_VENTA_CAMBIO,
  carritoDeLaVentaEnEspera,
  cantidadQueElPosCarga,
  comoLaCuentaElPos,
  esServicioDeImporte,
  renglonDeLaVenta,
  renglonesEditados,
} from "@/lib/pos-ventas/ventaEnEspera";
import { ventaEnDetalle, ventaPedida } from "@/lib/mcp/ventaEnEsperaDelChat";
import { estaInactivo, mensajeProductoInactivo } from "@/lib/pos-ventas/productoInactivo";
import { subtotalLinea } from "@/lib/pos-ventas/lineaPorImporte";
import { cuerpoDeVa, estadoEnTexto } from "@/lib/pedidos/preparacionEscritorio";
import { LEIDO, TEXTO_CODIGO_DESCONOCIDO, cantidadInicial, cuerpoDelCambio, loElegido, queEsLoLeido, rotuloDeLaCantidad } from "@/lib/pedidos/cambiarPorOtro";
import { GET as rutaStockListar } from "@/app/api/stock_locales/listar/route";
import { GET as rutaControlEstado } from "@/app/api/stock_locales/control/route";
import { POST as rutaControlAbrir } from "@/app/api/stock_locales/control/abrir/route";
import { PUT as rutaControlConteos } from "@/app/api/stock_locales/control/conteos/route";
import { FILTRO_CONTROL, PERMISO_CONTAR_CONTROL, PERMISO_GESTIONAR_CONTROL, RUTA_CONTROL_STOCK } from "@/lib/stock/control/controlStock";
import { puedeOperarSinOperador } from "@/lib/operador-exencion";
import { datosDeRecorte, textoDeRecorte } from "@/lib/mcp/recorte";
import { buscarEnElControl, camposDeStock, mismoConteo, productoDelControl, renglonDeLaPrevia, textoDeDiferencia, totalDelRenglon } from "@/lib/mcp/conteoDelChat";
import { GET as rutaGastosCategorias } from "@/app/api/finanzas/gastos/categorias/route";
import { GET as rutaGastosListar, POST as rutaGastoCrear } from "@/app/api/finanzas/gastos/route";
import { ERROR_OPERAR_EN_LA_UBICACION_DEL_GASTO } from "@/lib/finanzas/gastosServer";
import { GET as rutaTurnosOperativos } from "@/app/api/finanzas/pagos-proveedores/turnos-operativos/route";
import { PERMISO_REGISTRAR_GASTOS } from "@/lib/finanzas/gastos";
import { PERMISO_REGISTRAR_PAGOS, ROTULO_ESTADO_CUENTA, medioTocaLaCaja } from "@/lib/finanzas/pagosProveedores";
import { GET as rutaCuentasPorPagar } from "@/app/api/finanzas/pagos-proveedores/route";
import { POST as rutaPagoProveedor } from "@/app/api/finanzas/pagos-proveedores/[cuentaId]/pagos/route";
import {
  FORMA_DE_PAGO_PROVEEDOR,
  cuentaParaElChat,
  cuentasDichas,
  cuentasEnOrdenDeLaPantalla,
  cuerpoDeLaImputacion,
  dondeImpactaElPago,
  fechaDelPago,
  imputar,
  medioDelPago,
  motivoDePagarDeMas,
  proveedorDelPago,
  proveedoresDeLasCuentas,
  queFaltaDelPago,
} from "@/lib/mcp/pagoProveedorDelChat";
import { GET as rutaListaProveedores } from "@/app/api/proveedores/listas/proveedores/route";
import { POST as rutaListaDesdeDatos } from "@/app/api/proveedores/listas/desde-datos/route";
import { GET as rutaListaDetalle } from "@/app/api/proveedores/listas/[id]/route";
import { POST as rutaListaVincular } from "@/app/api/proveedores/listas/[id]/filas/[filaId]/vincular/route";
import { GET as rutaListaCandidatos } from "@/app/api/proveedores/listas/[id]/filas/[filaId]/candidatos/route";
import { POST as rutaListaSeleccion } from "@/app/api/proveedores/listas/[id]/seleccion/route";
import { POST as rutaListaAplicar } from "@/app/api/proveedores/listas/[id]/aplicar/route";
import { MODO_PRECIO_VENTA_DEFAULT } from "@/lib/proveedores/listas/aplicacion";
import { ESTADO_EN_EL_CHAT, aprobablesDe, elegirAprobados, esDeSurtido, filaParaElChat, resolucionesDeLaLista, resumenDeLaLista } from "@/lib/mcp/listaDePreciosDelChat";
import { calcularEsperadoDeTurno } from "@/lib/caja/arqueoServer";
import { aCentavos, desdeCentavos } from "@/lib/caja/efectivoEsperado";
import { hoyArgentinaISO } from "@/lib/fechas/rangoArgentina";
import { hashear } from "@/lib/mcp/oauth";
import { clavesDelPedidoDelChat, pedidoDelTramoAnterior } from "@/lib/mcp/claveDelPedidoDelChat";
import { numeroEscrito } from "@/lib/compras-proveedor/cantidadesEnTexto";
import { SOLO_ENTERAS } from "@/lib/compras-proveedor/importacion/cantidad";
import {
  FORMA_DE_PAGO,
  cajaDelGasto,
  categoriaDelGasto,
  cuerpoDelGastoDictado,
  dondeImpacta,
  medioDeLaForma,
  mismosGastos,
  queFaltaDelGasto,
} from "@/lib/mcp/gastoDelChat";

import {
  bultoDelUnitario,
  fichaConCosto,
  fichaConFactor,
  fichaConMargen,
  fichaConUnidad,
  fichaConVenta,
  fichaConVentaPorRecargo,
  fichaDelFormulario,
  fichaTienePrecioPorBulto,
  pedidoDeGuardado,
  unitarioDelBulto,
} from "@/lib/productos/formularioDeProducto";
import { REGLA_RECARGO } from "@/lib/precios/recargoFijoUnidad";
import { checkPerm } from "@/lib/authorize";
import { sesionDelUsuario } from "@/lib/mcp/rutaDelErp";
import { MAX_CODIGO_BARRA, alEscribirCodigoBarra } from "@/lib/productos/codigoBarra";
import { escalaDeLaRecetaDeImpuestos, prepararLineasImportadas, recalcularLineaConProducto } from "@/lib/compras-proveedor/importacion/prepararLineas";
import { baseDeProducto } from "@/lib/compras-proveedor/importacion/merge";
import { naturalezaLinea } from "@/lib/compras-proveedor/calculoPedido";
import { consolidarLineasImportadas, lineaLista } from "@/lib/compras-proveedor/importacion/payload";
import { ORIGEN_PRECIO } from "@/lib/compras-proveedor/importacion/precios";
import {
  MOTIVO_CONFIRMACION,
  consumirConfirmacion,
  crearConfirmacion,
  jsonEstable,
  mismaPrevisualizacion,
  mismosArgumentos,
  mismosCuerpos,
} from "@/lib/mcp/confirmaciones";
import {
  DESTRUCTIVA,
  HERRAMIENTAS_DESHACER,
  confirmacionId as confirmacionIdDeshacer,
  enDosPasos as enDosPasosDeshacer,
  localIdOpcional,
} from "@/lib/mcp/herramientasDeshacer";
import { GET as rutaDeshacerPrevia, POST as rutaDeshacerAplicar } from "@/app/api/productos/precios/deshacer/route";
import { huellaDeUnItem, huellaDelDeshacer } from "@/lib/precios/historialDePrecios";
import { operacionDeshacer } from "@/lib/precios/contextoDePrecio";
import { HERRAMIENTAS_ANULACION } from "@/lib/mcp/herramientasAnulacion";
import { HERRAMIENTAS_CODIGOS_PROVEEDOR } from "@/lib/mcp/herramientasCodigosProveedor";
import { HERRAMIENTAS_REPROCESO_MACHEO } from "@/lib/mcp/herramientasReprocesoMacheo";
import { HERRAMIENTAS_EDICION_RENGLON } from "@/lib/mcp/herramientasEdicionRenglon";
import { HERRAMIENTAS_PRESENTACION } from "@/lib/mcp/herramientasPresentacion";
import { HERRAMIENTAS_STOCK_ESCRITURA, limite as limiteDeStock } from "@/lib/mcp/herramientasStock";
import { HERRAMIENTAS_COMPRAS_ESCRITURA } from "@/lib/mcp/herramientasCompras";
import { POST as rutaLimitesLote } from "@/app/api/stock_locales/limites/lote/route";
import { HERRAMIENTAS_UNIFICACION } from "@/lib/mcp/herramientasUnificacion";
import { HERRAMIENTAS_CONFIGURACION } from "@/lib/mcp/herramientasConfiguracion";
import { textoDeLosErrores, validarConfiguracionOperativa } from "@/lib/productos/configuracionOperativa";

/**
 * LA FICHA DE UN ALTA, COMO LA ARMA EL FORMULARIO (2026-12-15).
 *
 * Los mismos pasos que una persona en "Nuevo producto", con las mismas
 * cuentas: el formulario vacío (`fichaDelFormulario` con lo que abre la
 * pantalla), los datos, el tipo de venta (`fichaConUnidad`), el factor
 * (`fichaConFactor`, que la pantalla solo muestra en pack y cajón) y después
 * cada selector de configuración que se indique, tal cual. Lo que no se
 * indica queda como lo deja el formulario.
 *
 * Antes nacía de `fichaDelFormulario` con el tipo de venta y el factor de una,
 * que es la forma de un alta PRECARGADA, no la de una persona: con un pack,
 * el formulario deja el pedido por unidad —elige el tipo de venta antes que
 * el factor— y el chat lo dejaba por bulto.
 */
export function fichaComoElFormulario(a) {
  let ficha = fichaDelFormulario({ unidad_medida: "unidad", redondeo_100: true });
  ficha = {
    ...ficha,
    nombre: a.nombre,
    codigo_barra: a.codigoBarra ?? "",
    codigo_barra_secundario: a.codigoBarraSecundario ?? "",
    sku: a.sku ?? "",
    categoria_id: a.categoriaId ?? "",
    proveedor_id: a.proveedorId ?? "",
  };
  const unidad = a.unidadMedida ?? "unidad";
  ficha = fichaConUnidad(ficha, unidad, { esAlta: true });
  if ((unidad === "pack" || unidad === "cajon") && a.factorPack !== undefined) ficha = fichaConFactor(ficha, a.factorPack);
  const selectores = {
    modoCompraProveedor: a.modoCompraProveedor,
    modo_pedido: a.modoPedido,
    modo_envio: a.modoEnvio,
    modoVentaDeposito: a.modoVentaDeposito,
    pesoReferenciaKg: a.pesoReferenciaKg,
    pesoEsFijo: a.pesoEsFijo,
  };
  for (const [campo, valor] of Object.entries(selectores)) if (valor !== undefined) ficha = { ...ficha, [campo]: valor };
  return ficha;
}

// ── ANOTACIONES ────────────────────────────────────────────────────────────
//
// No son de solo lectura: Claude y ChatGPT le piden confirmación al usuario
// antes de correrlas. `destructiveHint` en las que pisan datos que ya existían
// (costos, precios, la ficha); crear algo nuevo no destruye nada.

export const ANOTACIONES_ESCRITURA = Object.freeze({
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
});
export const ANOTACIONES_ESCRITURA_DESTRUCTIVA = Object.freeze({ ...ANOTACIONES_ESCRITURA, destructiveHint: true });

// ── ARGUMENTOS QUE SE REPITEN ──────────────────────────────────────────────

const localId = z
  .number()
  .int()
  .positive()
  .optional()
  .describe(
    "Id del local o depósito donde se hace el cambio (sale de listar_ubicaciones). Opcional: sin él, el local del usuario. " +
      "Un usuario que no es administrador solo puede escribir en su propio local."
  );
const productoId = z.number().int().positive().describe("Id del producto (el baseId que devuelven buscar_productos y ver_producto).");
const POR_UNIDAD_EN_UN_LOCAL =
  "EN UN LOCAL los importes son POR UNIDAD (los locales venden por unidad), aunque el producto sea un pack o un cajón: la herramienta los pasa sola al bulto que guarda la ficha. " +
  "En el depósito son por bulto, como la ficha. La respuesta trae el antes y el después por unidad y por bulto: revisalos.";
const importe = (que) => z.number().min(0).describe(`${que}, en pesos.`);
const confirmacionId = z
  .string()
  .min(10)
  .max(200)
  .optional()
  .describe(
    "Sin este campo la herramienta SOLO PREVISUALIZA: devuelve qué cambia, producto por producto, y un confirmacionId. " +
      "Para aplicar, mostrale los cambios al usuario y, si está de acuerdo, llamá otra vez con los MISMOS argumentos y ese confirmacionId (vence a los 10 minutos)."
  );

// ── POR UNIDAD EN UN LOCAL, POR BULTO EN EL DEPÓSITO ───────────────────────
//
// Un pack o un cajón guarda costo y venta POR BULTO, en el depósito y en cada
// local. Pero los locales venden por unidad, y en un local el precio se dice
// por unidad: el 2026-12-04 el chat mandó $1.400 para la 9 DE ORO CLASICAS
// (pack ×24) en un local, la herramienta lo guardó como precio del pack, y la
// unidad quedó a $58 con margen −94 %. En un local, entonces, lo que manda el
// chat se toma por unidad y se pasa al bulto con la cuenta del formulario
// (`bultoDelUnitario`); en el depósito queda como la ficha. Un porcentaje no
// tiene escala y no se toca.

/** La escala de una ficha o de un renglón de la previsualización, en campos del formulario. */
const escalaDe = (it) => ({ unidad_medida: it.unidad_medida ?? it.unidadMedida, factor_pack: it.factor_pack ?? it.factorPack });

/** El importe que dio el chat, en la escala que guarda la ficha. */
export function importeParaLaFicha(escala, importe, { esLocal }) {
  return esLocal && fichaTienePrecioPorBulto(escala) ? bultoDelUnitario(escala, importe) : importe;
}

/** Un importe guardado (por bulto en un pack), dicho por unidad y por bulto. */
function porUnidadYBulto(escala, guardado) {
  if (guardado === null || guardado === undefined || guardado === "") return { unidad: null, bulto: null };
  const n = Number(guardado);
  return fichaTienePrecioPorBulto(escala) ? { unidad: unitarioDelBulto(escala, n), bulto: n } : { unidad: n, bulto: n };
}

/** El costo y la venta de una ficha, por unidad y por bulto, para que el chat vea al toque si algo quedó mal. */
export function preciosDeLaFicha(item) {
  if (!item) return null;
  const escala = escalaDe(item);
  const costo = porUnidadYBulto(escala, item.precioCosto);
  const venta = porUnidadYBulto(escala, item.precioVenta);
  return {
    unidadesPorBulto: fichaTienePrecioPorBulto(escala) ? Number(escala.factor_pack) : 1,
    costoPorUnidad: costo.unidad,
    costoPorBulto: costo.bulto,
    ventaPorUnidad: venta.unidad,
    ventaPorBulto: venta.bulto,
  };
}

/** Un renglón de la previsualización masiva, con el antes y el después por unidad y por bulto. */
function conUnidadYBulto(it) {
  const escala = escalaDe(it);
  const costoAntes = it.costoAnterior ?? it.precioCosto;
  const costoDespues = it.costoNuevo ?? it.precioCosto;
  return {
    ...it,
    unidadesPorBulto: fichaTienePrecioPorBulto(escala) ? Number(escala.factor_pack) : 1,
    costoAntes: porUnidadYBulto(escala, costoAntes),
    costoDespues: porUnidadYBulto(escala, costoDespues),
    ventaAntes: porUnidadYBulto(escala, it.ventaAnterior),
    ventaDespues: porUnidadYBulto(escala, it.ventaNueva),
  };
}

/** ¿La herramienta corre en un local? Un administrador sin ubicación da false y la ruta rechaza. */
async function correEnUnLocal(ctx) {
  return (await ctx.esDeposito?.()) === false;
}

// ── LEER Y GUARDAR LA FICHA, COMO LA PANTALLA DE EDITAR ────────────────────

/** Lo que se muestra de una ficha para decir qué cambió. */
const CAMPOS_VISIBLES = [
  "nombre",
  "descripcion",
  "sku",
  "codigoBarra",
  "codigoBarraSecundario",
  "codigoBarraPropio",
  "categoriaId",
  "proveedorId",
  "proveedor2Id",
  "proveedor3Id",
  "precioCosto",
  "precioVenta",
  "margen",
  "reglaPrecio",
  "recargoFijoUnidad",
  "activo",
];

const comparable = (v) => (v === null || v === undefined || v === "" ? null : typeof v === "number" || /^-?\d+(\.\d+)?$/.test(String(v)) ? Number(v) : v);

/** Los campos que cambiaron entre dos lecturas de `/api/productos/obtener`. */
export function cambiosEntre(antes = {}, despues = {}) {
  const cambios = [];
  for (const campo of CAMPOS_VISIBLES) {
    const a = comparable(antes[campo]);
    const d = comparable(despues[campo]);
    if (a !== d) cambios.push({ campo, antes: a, despues: d });
  }
  return cambios;
}

async function leerProducto(consultar, id) {
  const r = await consultar(rutaProductoObtener, "/api/productos/obtener", { id });
  if (r.status !== 200 || !r.datos?.ok) return { respuesta: r };
  return { item: r.datos.item, puedeEditarCosto: r.datos.puedeEditarCosto !== false, puedeEditarBase: r.datos.puedeEditarBase !== false };
}

/**
 * Lee la ficha, le aplica `cambiar` —que trabaja sobre los campos del
 * formulario— y la guarda por la ruta de editar. Devuelve qué cambió, leído de
 * nuevo de la base después de guardar.
 *
 * `opciones` viaja al contexto de la ruta: el `motivo` a la Bitácora y la
 * `operacionDePrecio` de un deshacer a la historia del precio
 * (`deshacer_cambio_precio`).
 */
async function editarFicha(consultar, id, cambiar, { motivo = null, operacionDePrecio = null } = {}) {
  const leido = await leerProducto(consultar, id);
  if (leido.respuesta) return leido.respuesta;
  const ficha = fichaDelFormulario(leido.item);
  const resultado = cambiar(ficha, leido);
  if (resultado?.rechazo) return resultado.rechazo;
  const cuerpo = pedidoDeGuardado(resultado.ficha, { puedeEditarCosto: leido.puedeEditarCosto });
  const guardado = await consultar(rutaProductoEditar, `/api/productos/editar/${id}`, {}, {
    params: { id: String(id) },
    metodo: "PUT",
    cuerpo,
    ...(motivo ? { motivo } : {}),
    ...(operacionDePrecio ? { operacionDePrecio } : {}),
  });
  if (guardado.status !== 200 || !guardado.datos?.ok) return guardado;
  const releido = await leerProducto(consultar, id);
  const despues = releido.item ?? null;
  return {
    status: 200,
    datos: {
      ok: true,
      producto: { id, nombre: despues?.nombre ?? leido.item.nombre },
      cambios: despues ? cambiosEntre(leido.item, despues) : [],
      precios: { antes: preciosDeLaFicha(leido.item), despues: preciosDeLaFicha(despues) },
      ...(resultado.importe ? { importe: resultado.importe } : {}),
      ficha: despues,
    },
  };
}

/** Cómo se tomó el importe del chat, dicho en la respuesta. */
const comoSeTomo = (ficha, esLocal) =>
  esLocal && fichaTienePrecioPorBulto(ficha)
    ? `Tomado POR UNIDAD (en un local) y guardado por bulto de ${Number(ficha.factor_pack)}.`
    : fichaTienePrecioPorBulto(ficha)
    ? `Tomado por bulto de ${Number(ficha.factor_pack)} (en el depósito).`
    : "Tomado tal cual: el producto no tiene bulto que convertir.";

const rechazo = (status, error) => ({ rechazo: { status, datos: { ok: false, error } } });

// ── EL TOPE DEL CÓDIGO DE BARRAS ───────────────────────────────────────────
//
// El servidor NO valida el largo, a propósito (lib/productos/codigoBarra.js):
// el tope de 16 lo pone el formulario al escribir, con `alEscribirCodigoBarra`,
// y deja seguir editando un código viejo más largo siempre que no crezca. El
// chat pasa por la misma función: si la pantalla no habría dejado escribir el
// código, el chat tampoco lo manda.
const CAMPOS_DE_CODIGO = ["codigo_barra", "codigo_barra_secundario", "codigo_barra_propio"];

/** El primer código que el formulario no habría dejado escribir, o null. */
export function codigoQueNoEntra(nueva, anterior = {}) {
  for (const campo of CAMPOS_DE_CODIGO) {
    const propuesto = nueva[campo] ?? "";
    if (propuesto === (anterior[campo] ?? "")) continue;
    if (alEscribirCodigoBarra(propuesto, anterior[campo] ?? "") !== String(propuesto)) {
      return `El código de barras puede tener hasta ${MAX_CODIGO_BARRA} caracteres ("${propuesto}" tiene ${String(propuesto).length}).`;
    }
  }
  return null;
}

// ── DOS PASOS: PREVISUALIZAR Y APLICAR ─────────────────────────────────────

/** Solo lo que cambia, en la forma que entiende `apply`. */
function itemsQueCambian(items = []) {
  return items
    .map((it) => ({
      productoBaseId: it.productoBaseId,
      nombre: it.nombre,
      codigoBarra: it.codigoBarra ?? null,
      costoAnterior: it.costoAnterior ?? it.precioCosto,
      costoNuevo: it.costoNuevo ?? it.precioCosto,
      ventaAnterior: it.ventaAnterior,
      ventaNueva: it.ventaNueva,
      alertas: it.alertas ?? [],
      ...(it.estado ? { estado: it.estado } : {}),
      unidadMedida: it.unidadMedida ?? null,
      factorPack: it.factorPack ?? null,
    }))
    .filter((it) => Math.abs(Number(it.costoNuevo) - Number(it.costoAnterior)) >= 0.005 || Math.abs(Number(it.ventaNueva) - Number(it.ventaAnterior)) >= 0.005);
}

/**
 * El esqueleto de las dos herramientas masivas. `pedido(a, ayudas)` arma los
 * cuerpos de previsualizar y aplicar con los argumentos del chat; el resto —el
 * id, la comparación, el rechazo— es igual para las dos.
 *
 * `ayudas.esLocal` dice si los importes del chat son por unidad, y
 * `ayudas.productosDelProveedor(id)` trae los productos del proveedor con su
 * escala y su costo, de la misma previsualización sin cambios: con eso se pasan
 * al bulto, producto por producto, los importes que el chat dio por unidad.
 */
async function enDosPasos(a, consultar, ctx, pedido) {
  const conLocal = (cuerpo) => (ctx.localId ? { ...cuerpo, localId: ctx.localId } : cuerpo);
  const productosDelProveedor = async (proveedorId) => {
    const r = await consultar(rutaPreciosPreview, "/api/productos/precios/preview", {}, {
      metodo: "POST",
      cuerpo: conLocal({ proveedorId, metodo: "MANUAL", pricingMode: "KEEP_VENTA" }),
    });
    if (r.status !== 200 || !r.datos?.ok) return { respuesta: r };
    return { porId: new Map((r.datos.items || []).map((it) => [Number(it.productoBaseId), it])) };
  };
  const { preview, apply, respuesta } = await pedido(a, { esLocal: await correEnUnLocal(ctx), productosDelProveedor });
  if (respuesta) return respuesta;
  if (preview.error) return { status: 400, datos: { ok: false, error: preview.error } };

  const previsualizar = async () => {
    const r = await consultar(rutaPreciosPreview, "/api/productos/precios/preview", {}, { metodo: "POST", cuerpo: conLocal(preview.cuerpo) });
    if (r.status !== 200 || !r.datos?.ok) return { respuesta: r };
    return { items: itemsQueCambian(r.datos.items), resumen: r.datos.summary ?? null, aviso: r.datos.hint ?? null };
  };

  if (!a.confirmacionId) {
    const p = await previsualizar();
    if (p.respuesta) return p.respuesta;
    if (!p.items.length) {
      return { status: 200, datos: { ok: true, aplicado: false, cambios: [], mensaje: p.aviso || "Con estos criterios no cambia ningún producto." } };
    }
    const { id, venceEn } = await crearConfirmacion(ctx.db, {
      usuarioId: ctx.usuario.id,
      clienteId: ctx.clienteId,
      herramienta: ctx.herramienta,
      localId: ctx.localId,
      argumentos: JSON.parse(jsonEstable({ ...a, confirmacionId: undefined })),
      previsualizacion: p.items,
    });
    return {
      status: 200,
      datos: {
        ok: true,
        aplicado: false,
        previsualizacion: true,
        cantidad: p.items.length,
        cambios: p.items.map(conUnidadYBulto),
        resumen: p.resumen,
        confirmacionId: id,
        venceEn: venceEn.toISOString(),
        mensaje:
          "Todavía NO se cambió nada. Mostrale al usuario estos cambios; si está de acuerdo, llamá de nuevo con los mismos argumentos y este confirmacionId.",
      },
    };
  }

  const consumo = await consumirConfirmacion(ctx.db, {
    id: a.confirmacionId,
    usuarioId: ctx.usuario.id,
    clienteId: ctx.clienteId,
    herramienta: ctx.herramienta,
  });
  if (!consumo.ok) return { status: 409, datos: { ok: false, error: consumo.error } };
  if ((consumo.confirmacion.localId ?? null) !== (ctx.localId ?? null)) {
    return { status: 409, datos: { ok: false, error: MOTIVO_CONFIRMACION.CAMBIO } };
  }
  // Los argumentos tienen que ser los de la previsualización: con otros, la
  // previsualización nueva sería de otra cosa y se compararía contra nada.
  if (!mismosArgumentos(consumo.confirmacion.argumentos ?? {}, a)) {
    return { status: 409, datos: { ok: false, error: MOTIVO_CONFIRMACION.CAMBIO } };
  }
  const p = await previsualizar();
  if (p.respuesta) return p.respuesta;
  if (!mismaPrevisualizacion(p.items, consumo.confirmacion.previsualizacion)) {
    return { status: 409, datos: { ok: false, error: MOTIVO_CONFIRMACION.CAMBIO } };
  }
  const items = p.items.map(({ productoBaseId, costoAnterior, costoNuevo, ventaAnterior, ventaNueva }) => ({
    productoBaseId,
    costoAnterior,
    costoNuevo,
    ventaAnterior,
    ventaNueva,
  }));
  const r = await consultar(rutaPreciosApply, "/api/productos/precios/apply", {}, { metodo: "POST", cuerpo: conLocal({ ...apply, items }) });
  if (r.status !== 200 || !r.datos?.ok) return r;
  return { status: 200, datos: { ok: true, aplicado: true, cantidad: items.length, cambios: p.items.map(conUnidadYBulto), ...r.datos } };
}

// ── PEDIDO A PROVEEDOR ─────────────────────────────────────────────────────

const UNIDADES_DEL_PAPEL = { bulto: "BULTO", unidad: "UNIDAD", kg: "KG" };

/**
 * LOS RENGLONES DEL CHAT, PREPARADOS COMO LOS DE "CREAR BORRADOR DESDE ARCHIVO".
 *
 * La escala del precio de cada renglón (pedido #910) la decide
 * `prepararLineasImportadas` con `escalaDelPrecioDelRenglon`, la misma regla
 * que usa la pantalla: el `precioPor` que dice quien llama, la receta si una
 * persona la respondió, o la lectura por precio que fijó la cantidad. Acá solo
 * se traducen los renglones y se prepara de a uno, porque el subtotal puede
 * venir en unos y en otros no.
 *
 * Y si el renglón trae subtotal, viaja: es lo único que deja que
 * `verificarImporteDeLinea` compare cantidad × precio contra el papel y frene
 * una lectura mala en vez de cerrar siempre.
 */
export function prepararRenglonesDelPedido({ renglones = [], productos = [], facturaPorReceta = null }) {
  return renglones.map((r, i) => {
    const hayColumnaSubtotal = r.subtotal !== undefined && r.subtotal !== null;
    const [linea] = prepararLineasImportadas({
      lineas: [
        {
          codigo: r.codigo ?? null,
          descripcion: r.descripcion,
          cantidad: r.cantidad,
          unidad: r.unidad ? UNIDADES_DEL_PAPEL[r.unidad] : null,
          precioUnitario: r.precio ?? null,
          precioPor: r.precioPor ?? null,
          subtotal: r.subtotal ?? null,
          bonificacionPct: null,
        },
      ],
      productos,
      facturaPor: facturaPorReceta,
      hayColumnaSubtotal,
      cantidadEn: null,
    });
    return { ...linea, id: `linea-${i + 1}`, hayColumnaSubtotal };
  });
}

/** Un producto del catálogo, para mostrarlo como candidato. */
const candidato = (p) =>
  p && {
    productoId: p.baseId,
    nombre: p.nombre,
    codigoBarra: p.codigo_barra ?? null,
    costo: p.precio_costo !== undefined && p.precio_costo !== null ? Number(p.precio_costo) : null,
  };

/**
 * La cantidad con coma no se redondea: se pregunta. Con `productoId` el renglón
 * quedaba confirmado y 3,5 kg se guardaban como 4 sin avisar (2027-01-02).
 */
const cantidadConComa = (renglon) => !Number.isInteger(renglon.cantidad);

/**
 * El chat ya dijo "kg" y eso alcanza: el producto va en kilos, o todavía no se
 * sabe cuál es y lo que falta es elegirlo. En un pack los kilos no dicen cuántos
 * bultos son, y la pregunta sigue.
 */
const yaDijoKilos = (renglon, producto) =>
  renglon.unidad === "kg" && (!producto || ["KG", "FIAMBRE"].includes(naturalezaLinea(baseDeProducto(producto))));

/**
 * Qué le falta a un renglón para estar listo, dicho para el chat.
 *
 * @param producto  el del catálogo, o undefined si todavía no se sabe cuál es
 */
function queFalta(linea, renglon, producto) {
  const faltas = [];
  const conComa = cantidadConComa(renglon);
  if (conComa) {
    faltas.push(
      `cantidad: ${SOLO_ENTERAS} El papel dice ${numeroEscrito(renglon.cantidad)}: preguntale al usuario qué entero va y mandalo en 'cantidad'` +
        (renglon.subtotal !== undefined ? ", sin 'subtotal', que es el de la cantidad con coma" : "") +
        // En kilos, el único que se guarda en UNIDAD es el que se pide por pieza.
        (renglon.unidad === "kg" && linea.unidadPedido === "UNIDAD" ? ". Este producto se pide por pieza: el entero son piezas, no kilos" : "")
    );
  }
  if (!linea.productoLocalId) faltas.push("producto: no coincide con un código ni un vínculo confirmado; elegí uno de los candidatos (productoId)");
  // Con coma, lo que había que revisar del producto era la cantidad: ya está dicho.
  else if (!linea.confirmada && !conComa) faltas.push(`producto: ${linea.motivoRevision || "hay que confirmarlo"} (pasá productoId para confirmarlo)`);
  if (linea.productoLocalId && !linea.precioConfirmado) {
    faltas.push(`precio: el del papel (${linea.precioPapel}) difiere del sistema (${linea.precioSistema}); indicá usarPrecio "papel" o "sistema"`);
  }
  if (linea.papelRequiereRevision) faltas.push(`precio del papel: ${linea.papelMotivoRevision || "no se pudo resolver"}`);
  if (linea.requiereConfirmacionDeUnidad || (linea.preguntaUnidadPapel && !yaDijoKilos(renglon, producto))) faltas.push("unidad: indicá si la cantidad del papel es por bulto, unidad o kg (campo unidad)");
  if (linea.coherencia?.bloquea && !conComa) faltas.push("importe: la cantidad por el precio no da el importe del papel; revisá la cantidad o la unidad");
  return faltas;
}

// ── LAS HERRAMIENTAS ───────────────────────────────────────────────────────
//
// `ejecutar(args, consultar, ctx)`: `consultar(handler, ruta, parametros,
// { params, metodo, cuerpo })` corre la ruta como el usuario, con el local ya
// validado. `ctx` trae `usuario`, `clienteId`, `db`, `localId` y `herramienta`.

// ── EL PEDIDO DEL LOCAL AL DEPÓSITO, DESDE UNA LISTA DEL CHAT ─────────────
//
// Cada renglón se busca con el catálogo de Pedidos (`/api/pedidos/catalogo`),
// que es el buscador de la pantalla: nombre, código de barras, código interno,
// solo lo que ese local le puede pedir al depósito. Acá no se busca de otra
// forma ni se elige: si la búsqueda no da UN producto claro, el renglón vuelve
// pendiente con los candidatos.

/** Cuántos candidatos vuelven con un renglón pendiente. */
const CANDIDATOS_POR_RENGLON = 10;
/** Cuántos candidatos vuelven con un renglón pendiente del pedido a proveedor. */
const CANDIDATOS_DEL_PEDIDO_PROVEEDOR = 5;
/** El proveedor de una factura, buscado por nombre o CUIT. */
const PROVEEDORES_POR_PAGINA = 10;
const PAGINAS_DE_PROVEEDORES_MAXIMAS = 50;

/** Un producto del catálogo, como lo ve el chat. */
const candidatoDelCatalogo = (it) => ({
  productoId: it.baseId,
  nombre: it.nombre,
  codigoBarra: it.codigoBarra,
  codigoInterno: it.sku,
  // Cómo cuenta el − / + de la pantalla para este producto: "1 PACK x10", "1 UNIDAD".
  seCuentaDeA: comoSeTomoEnPedido(it, 1),
});

/**
 * Qué producto es cada renglón, con lo que contestó el catálogo. No elige: un
 * producto CLARO es el único resultado, o el único cuyo código es exactamente
 * el texto (un código escaneado), o el `productoId` que mandó el chat si está
 * entre los resultados de ese texto (es como se resuelve un pendiente).
 *
 * @returns {{ producto: object } | { pendiente: string, candidatos: object[] }}
 */
export function productoDelRenglon({ texto, productoId = null }, { items = [], total = 0 }) {
  const candidatos = items.slice(0, CANDIDATOS_POR_RENGLON).map(candidatoDelCatalogo);
  const recorte = textoDeRecorte(Math.max(Number(total) || 0, items.length), candidatos.length, { que: "productos" });
  if (productoId) {
    const elegido = items.find((it) => it.baseId === productoId);
    const mirados = total > items.length ? ` Se miraron ${items.length} de los ${total} resultados.` : "";
    return elegido
      ? { producto: elegido }
      : { pendiente: `El producto ${productoId} no aparece buscando «${texto}» en lo que este local le pide al depósito.${mirados} Elegí uno de los candidatos.${recorte}`, candidatos };
  }
  const t = String(texto ?? "").trim();
  const porCodigo = items.filter((it) => [it.codigoBarra, it.codigoBarraSecundario, it.sku].some((c) => c && String(c) === t));
  if (porCodigo.length === 1) return { producto: porCodigo[0] };
  if (total === 1 && items.length === 1) return { producto: items[0] };
  if (total === 0) return { pendiente: `No encontré «${texto}» en lo que este local le pide al depósito.`, candidatos: [] };
  return { pendiente: `«${texto}» coincide con ${total} productos. Preguntale al usuario cuál es.${recorte}`, candidatos };
}

// ── EL CARRITO DEL POS DESDE EL CHAT ──────────────────────────────────────
//
// `armar_carrito_pos` busca cada producto con el buscador del POS de la
// ubicación (`/api/pos-ventas/buscar-producto`, el de la caja), el cliente con
// el del POS (`/api/clientes/buscar`, el de "Elegir cliente") y crea la venta
// en espera con `/api/pos-ventas/en-espera`. Las cantidades y los precios son
// los del carrito de la caja (`lib/pos-ventas/ventaEnEspera.js`).

/** Un producto del POS, como lo ve el chat para elegir. */
const candidatoDelPos = (it) => ({
  productoId: it.productoBaseId,
  nombre: it.nombre,
  codigoBarra: it.codigoBarra || null,
  precio: it.precioVenta,
  // Cómo cuenta el POS de esta ubicación ese producto: "1 UNIDAD", "1,000 KG".
  seCuentaDeA: comoLaCuentaElPos(it, 1),
});

/**
 * Qué producto del POS es un renglón, con lo que devolvió el buscador de la
 * caja para su texto. Claro: el código exacto, o el único resultado. Lo demás
 * vuelve pendiente con los candidatos: la IA no elige.
 *
 * @returns {{ producto: object } | { pendiente: string, candidatos: object[] }}
 */
export function productoDelPos({ texto, productoId = null }, items = [], { local = "esta ubicación", coincidencias = items.length } = {}) {
  // El buscador de la caja devuelve los 10 más parecidos y dice cuántos coincidían.
  const hay = Math.max(Number(coincidencias) || 0, items.length);
  const candidatos = items.slice(0, CANDIDATOS_POR_RENGLON).map(candidatoDelPos);
  const recorte = textoDeRecorte(hay, candidatos.length, { que: "productos" });
  if (productoId) {
    const elegido = items.find((it) => it.productoBaseId === productoId);
    const mirados = hay > items.length ? ` El buscador de la caja trae los ${items.length} más parecidos de ${hay}: buscalo por su nombre completo o su código.` : "";
    return elegido
      ? { producto: elegido }
      : { pendiente: `El producto ${productoId} no aparece buscando «${texto}» en el POS de ${local}.${mirados} Elegí uno de los candidatos.${recorte}`, candidatos };
  }
  const t = String(texto ?? "").trim();
  const porCodigo = items.filter((it) => [it.codigoBarra, it.codigoBarraSecundario, it.codigoBarraPropio].some((c) => c && String(c) === t));
  if (porCodigo.length === 1) return { producto: porCodigo[0] };
  if (items.length === 1) return { producto: items[0] };
  if (items.length === 0) return { pendiente: `No encontré «${texto}» en el POS de ${local}.`, candidatos: [] };
  return { pendiente: `«${texto}» coincide con ${hay} productos del POS. Preguntale al usuario cuál es.${recorte}`, candidatos };
}

/** Un cliente del POS, como lo ve el chat para elegir. */
const candidatoCliente = (c) => ({
  clienteId: c.id,
  nombre: c.nombre,
  documento: c.documento || null,
  telefono: c.telefono || null,
  localPropio: c.localVinculado?.nombre || null,
});

/**
 * Qué cliente es el que dijo el usuario, con lo que devolvió el buscador de
 * clientes del POS. Claro: el documento, el teléfono, el email, el nombre o el
 * nombre del local propio que representa, exactos de uno solo, o el único
 * resultado.
 *
 * @returns {{ cliente: object } | { pendiente: string, candidatos: object[] }}
 */
export function clienteDelTexto(texto, items = [], { total = items.length } = {}) {
  const hay = Math.max(Number(total) || 0, items.length);
  const t = String(texto ?? "").trim().toLowerCase();
  const exactos = items.filter((c) =>
    [c.documento, c.telefono, c.email, c.nombre, c.localVinculado?.nombre].some((v) => v && String(v).trim().toLowerCase() === t)
  );
  if (exactos.length === 1) return { cliente: exactos[0] };
  if (items.length === 1) return { cliente: items[0] };
  if (items.length === 0) return { pendiente: `No encontré el cliente «${texto}» en el POS de esta ubicación.`, candidatos: [] };
  const candidatos = items.slice(0, CANDIDATOS_POR_RENGLON).map(candidatoCliente);
  return {
    pendiente: `«${texto}» coincide con ${hay} clientes. Preguntale al usuario cuál y llamá de nuevo con su clienteId.${textoDeRecorte(hay, candidatos.length, { que: "clientes" })}`,
    candidatos,
  };
}

/** Un producto resuelto con su cantidad, con el precio y el subtotal del carrito de la caja. */
function renglonDelCarrito(producto, cantidad) {
  const [linea] = carritoDeLaVentaEnEspera([{ producto, cantidad }]);
  return {
    producto: { productoId: producto.productoBaseId, nombre: producto.nombre },
    cantidad,
    comoSeTomo: comoLaCuentaElPos(producto, cantidad),
    precio: linea.precio,
    subtotal: subtotalLinea(linea),
  };
}

/**
 * EL CLIENTE QUE DIJO EL USUARIO, con el buscador de "Elegir cliente" del POS
 * (`/api/clientes/buscar`). Con `clienteId` (el que eligió entre candidatos),
 * ese. Lo usan `armar_carrito_pos` y `editar_venta_en_espera`: el mismo
 * buscador y la misma regla de candidatos.
 *
 * @returns {Promise<{ cliente } | { pendiente: { texto, motivo, candidatos } } | { respuesta }>}
 */
async function clienteDelBuscadorDelPos(consultar, { cliente, clienteId }) {
  if (clienteId) return { cliente: { id: clienteId } };
  const b = await consultar(rutaClientesBuscar, "/api/clientes/buscar", { q: cliente });
  if (b.status !== 200 || !b.datos?.ok) return { respuesta: b };
  const c = clienteDelTexto(cliente, b.datos.items ?? [], { total: b.datos.total });
  if (c.pendiente) return { pendiente: { texto: cliente, motivo: c.pendiente, candidatos: c.candidatos } };
  return { cliente: c.cliente };
}

/**
 * QUÉ PRODUCTO ES CADA RENGLÓN DICHO POR EL USUARIO, con el buscador de la
 * caja (`/api/pos-ventas/buscar-producto`) y los precios de ese cliente. Cada
 * uno vuelve "listo" (con su `_producto`), "excluido" o "pendiente" con el
 * motivo y los candidatos: la IA no elige. Lo usan `armar_carrito_pos` y
 * `editar_venta_en_espera` (para agregar).
 *
 * @returns {Promise<{ salida: object[] } | { respuesta }>}
 */
async function renglonesDelBuscadorDelPos(consultar, renglones, { clienteId = null, local, db = null, localId = null }) {
  const salida = [];
  // El buscador de la caja no devuelve inactivos. Si el chat pide uno por su
  // productoId (un duplicado ya unificado, una baja), se dice cuál es y por qué
  // no entra, en vez de "no aparece".
  const inactivoPedido = async (r) => {
    if (!r.productoId || !db || !localId) return null;
    const pl = await db.productoLocal.findFirst({
      where: { localId: Number(localId), baseId: Number(r.productoId) },
      select: { activo: true, base: { select: { activo: true, nombre: true } } },
    });
    return pl && estaInactivo(pl) ? mensajeProductoInactivo({ productoBaseId: r.productoId, nombre: pl.base?.nombre }) : null;
  };
  for (const r of renglones) {
    const base = { texto: r.texto, cantidadPedida: r.cantidad };
    if (r.excluir) {
      salida.push({ ...base, estado: "excluido" });
      continue;
    }
    const b = await consultar(rutaPosBuscarProducto, "/api/pos-ventas/buscar-producto", { q: r.texto, clienteId: clienteId ?? undefined });
    if (b.status !== 200 || !b.datos?.ok) return { respuesta: b };
    const p = productoDelPos(r, b.datos.items ?? [], { local, coincidencias: b.datos.coincidencias });
    if (p.pendiente) {
      const inactivo = await inactivoPedido(r);
      salida.push({ ...base, estado: "pendiente", motivo: inactivo ?? p.pendiente, candidatos: inactivo ? [] : p.candidatos });
      continue;
    }
    if (esServicioDeImporte(p.producto)) {
      salida.push({ ...base, estado: "pendiente", motivo: `«${p.producto.nombre}» se cobra tecleando el importe en la caja: no entra en una venta en espera. Excluilo.`, candidatos: [] });
      continue;
    }
    const cantidad = cantidadQueElPosCarga(p.producto, r.cantidad);
    if (!cantidad.ok) {
      salida.push({ ...base, estado: "pendiente", motivo: cantidad.motivo, candidatos: [candidatoDelPos(p.producto)] });
      continue;
    }
    salida.push({ ...base, estado: "listo", _producto: p.producto, ...renglonDelCarrito(p.producto, r.cantidad) });
  }
  return { salida };
}

// ── PREPARAR EL PEDIDO DE UN LOCAL EN EL DEPÓSITO ─────────────────────────
//
// `preparar_pedido_deposito` hace lo que hace la pantalla "Depósito — preparar
// pedido" (`components/pos-transferencias/PrepararPedidoCelular.jsx` y
// `PrepararPedidoEscritorio.jsx`) con las MISMAS piezas: qué renglón es
// (`lineasVisibles`, el buscador de la pantalla sobre las líneas del pedido),
// qué se manda por cada botón (`vaCompleto`, `cuerpoDeVa`, `NO_HAY`,
// "volver a pendiente", y para el reemplazo `queEsLoLeido` /
// `cantidadInicial` / `cuerpoDelCambio` de la hoja "Cambiar por otro") y la
// misma ruta para guardar (`detalle/editar`). No llama a `enviar`: eso lo toca
// el usuario en el ERP.

/** Las acciones de un renglón, con el botón de la pantalla que es cada una. */
export const ACCION_PREPARAR = Object.freeze({
  VA_COMPLETO: "va_completo",
  CORREGIR: "corregir",
  NO_HAY: "no_hay",
  REEMPLAZAR: "reemplazar",
  DESMARCAR: "desmarcar",
});

/**
 * El pedido pendiente de preparar de un local, entre los que lista
 * `solicitados` para este depósito. No elige: con más de uno vuelve la lista.
 * @returns {{ posId: number } | { respuesta: { status: number, datos: object } }}
 */
export function pedidoPendienteDelLocal(items = [], localId) {
  const delLocal = (items ?? []).filter((s) => s.destinoId === localId);
  if (delLocal.length === 1) return { posId: delLocal[0].id };
  if (!delLocal.length) return { respuesta: { status: 404, datos: { ok: false, error: "Ese local no tiene pedidos pendientes de preparar en tu depósito." } } };
  return {
    respuesta: {
      status: 200,
      datos: {
        ok: true,
        elegirPedido: true,
        pedidos: delLocal.map((s) => ({ pedido: s.id, local: s.destinoNombre, deposito: s.origenNombre, solicitado: s.solicitadoAt, renglones: s.itemCount, preparados: s.revisados })),
        mensaje: `${delLocal[0].destinoNombre} tiene ${delLocal.length} pedidos pendientes de preparar. Preguntale al usuario cuál y llamá de nuevo con 'pedido'. No se preparó nada.`,
      },
    },
  };
}

/** Un renglón del pedido, como lo ve el chat para elegir. */
const renglonComoCandidato = (l) => ({
  productoId: l.baseId,
  nombre: l.productoNombre,
  codigoBarra: l.codigoBarra || null,
  pidio: esAgregada(l) ? null : rotuloDeLoPedido(l),
  estado: estadoEnTexto(l) ?? "Pendiente",
});

/**
 * Qué renglón del pedido es. Con `productoId`, el renglón de ese producto (si
 * además vino texto, tiene que aparecer buscando ese texto). Con texto, el
 * buscador de la pantalla sobre las líneas del pedido (`lineasVisibles`): un
 * código exacto deja ese renglón, si no, los que tienen el texto en el nombre.
 * No elige: más de uno vuelve pendiente con los candidatos.
 */
export function renglonDelPedido({ texto, productoId = null }, lineas = []) {
  const t = String(texto ?? "").trim();
  const hallados = t ? lineasVisibles(lineas, { filtro: FILTRO_PREPARAR.TODOS, texto: t }) : [];
  const candidatos = (ls) => ls.slice(0, CANDIDATOS_POR_RENGLON).map(renglonComoCandidato);
  if (productoId) {
    const universo = t ? hallados : lineas;
    const delProducto = universo.filter((l) => l.baseId === productoId);
    if (delProducto.length === 1) return { linea: delProducto[0] };
    const lista = delProducto.length ? delProducto : hallados;
    const recorte = textoDeRecorte(lista.length, Math.min(lista.length, CANDIDATOS_POR_RENGLON), { que: "renglones" });
    return {
      pendiente: (t ? `El producto ${productoId} no aparece en este pedido buscando «${t}». Elegí uno de los candidatos.` : `El producto ${productoId} no está en este pedido.`) + recorte,
      candidatos: candidatos(lista),
    };
  }
  if (!t) return { pendiente: "Falta el texto o el productoId del renglón.", candidatos: [] };
  if (hallados.length === 1) return { linea: hallados[0] };
  if (!hallados.length) return { pendiente: `«${t}» no está en este pedido.`, candidatos: [] };
  const recorte = textoDeRecorte(hallados.length, Math.min(hallados.length, CANDIDATOS_POR_RENGLON), { que: "renglones" });
  return { pendiente: `«${t}» coincide con ${hallados.length} renglones del pedido. Preguntale al usuario cuál es.${recorte}`, candidatos: candidatos(hallados) };
}

/**
 * Lo que manda a `detalle/editar` el botón de la pantalla para esta acción, o
 * `{ pendiente }` si con lo que vino no se puede, o `{ nada: true }` si es
 * desmarcar algo que ya estaba pendiente. El reemplazo no va acá: necesita el
 * buscador (`cuerpoDelReemplazo`).
 */
export function cuerpoDeLaAccion(linea, { accion, cantidad, peso }) {
  switch (accion) {
    case ACCION_PREPARAR.VA_COMPLETO:
      if (esAgregada(linea)) return { pendiente: "Este renglón lo agregó el depósito: no hay pedido que completar. Usá corregir con la cantidad." };
      // Pedido en unidades y por peso la pantalla no tiene "va completo": se pesa.
      if (pidioEnUnidades(linea)) return { pendiente: `Pidió ${rotuloDeLoPedido(linea)} de un producto que se carga por peso: no hay "va completo", se pesa. Mandá corregir con el peso en kilos.` };
      return { cuerpo: vaCompleto(linea) };
    case ACCION_PREPARAR.CORREGIR: {
      if (sePesa(linea)) {
        if (peso == null) return { pendiente: "Este producto se carga por peso: mandá el peso en kilos (hasta tres decimales)." };
        const cuerpo = cuerpoDeVa(linea, String(peso));
        return cuerpo ? { cuerpo } : { pendiente: "El peso va en kilos, con hasta tres decimales." };
      }
      if (cantidad == null) return { pendiente: `Falta la cantidad, en la presentación del renglón (${rotuloDeLoPedido({ ...linea, sugerido: 1 })}).` };
      // El campo de la pantalla para un renglón sin decidir: en bultos si se
      // pidió en bultos, en unidades si no. Así la cantidad del chat se toma
      // siempre en la presentación en que la pantalla muestra el renglón.
      const cuerpo = cuerpoDeVa({ ...linea, revisadoEn: null, preparado: 0, reemplazo: null }, String(cantidad));
      return cuerpo ? { cuerpo } : { pendiente: "La cantidad va entera, en la presentación del renglón." };
    }
    case ACCION_PREPARAR.NO_HAY:
      return { cuerpo: NO_HAY };
    case ACCION_PREPARAR.DESMARCAR:
      return estaRevisada(linea) ? { cuerpo: { pendiente: true } } : { nada: true };
    default:
      return { pendiente: `Acción desconocida: ${accion}.` };
  }
}

/**
 * Qué manda la hoja "Cambiar por otro" con lo que contestó el buscador de la
 * pantalla (`buscarProductos`) para el texto del reemplazo. La regla de
 * candidatos es la de la hoja (`queEsLoLeido`): un código exacto es ese
 * producto; un texto escrito que encontró productos es una lista para elegir,
 * aunque sea de uno, y se elige con `productoId`.
 */
export function cuerpoDelReemplazo(linea, { texto, productoId = null, cantidad, peso }, items = [], { coincidencias = items.length } = {}) {
  if (esAgregada(linea)) return { pendiente: "Este renglón lo agregó el depósito: no hay pedido que cambiar por otro." };
  const candidatos = items.slice(0, CANDIDATOS_POR_RENGLON).map((p) => ({ productoId: p.baseId, nombre: p.nombre, codigoBarra: p.codigoBarra || null }));
  const hay = Math.max(Number(coincidencias) || 0, items.length);
  const recorte = textoDeRecorte(hay, candidatos.length, { que: "productos" });
  let leido;
  if (productoId) {
    const elegido = items.find((p) => p.baseId === productoId);
    if (!elegido) return { pendiente: `El producto ${productoId} no aparece buscando «${texto}» en el catálogo del depósito. Elegí uno de los candidatos.${recorte}`, candidatos };
    leido = loElegido(linea, elegido);
  } else {
    leido = queEsLoLeido(linea, items, texto);
  }
  if (leido.tipo === LEIDO.MISMO) return { cuerpo: vaCompleto(linea), esElMismo: true };
  if (leido.tipo === LEIDO.DESCONOCIDO) return { pendiente: /^\d+$/.test(String(texto).trim()) ? `${TEXTO_CODIGO_DESCONOCIDO}.` : `No encontré «${texto}» en el catálogo del depósito.`, candidatos: [] };
  if (leido.tipo === LEIDO.VARIOS) return { pendiente: `«${texto}» encontró ${hay} producto(s) en el catálogo del depósito: confirmá con el usuario cuál va y mandá su productoId.${recorte}`, candidatos };
  const inicial = cantidadInicial(linea, leido.producto);
  const escrito = inicial.porKilo ? peso : cantidad ?? inicial.valor;
  const cuerpo = escrito == null || escrito === "" ? null : cuerpoDelCambio(leido.producto, inicial, String(escrito));
  if (!cuerpo) {
    return {
      pendiente: inicial.porKilo
        ? `${leido.producto.nombre} se carga por peso: mandá el peso en kilos (hasta tres decimales).`
        : `La cantidad que va de ${leido.producto.nombre} va entera y mayor que 0, en ${rotuloDeLaCantidad(inicial).toLowerCase()}.`,
    };
  }
  return { cuerpo, producto: leido.producto };
}

/** ¿El renglón ya quedó exactamente como lo dejaría este cuerpo? Marcar lo mismo dos veces no escribe. */
export function yaQuedaAsi(linea, cuerpo) {
  if (cuerpo.pendiente === true) return !estaRevisada(linea);
  if (!estaRevisada(linea)) return false;
  if ((linea.reemplazo?.productoLocalId ?? null) !== (cuerpo.reemplazoProductoId ?? null)) return false;
  if (Number(linea.preparado || 0) === 0 && cuerpo.preparado === 0) return true;
  return Number(linea.preparado || 0) === Number(cuerpo.preparado) && linea.unidadPreparada === cuerpo.unidadPreparada;
}

/**
 * CÓMO QUEDA CADA CAJA, con el cálculo del ERP: el efectivo esperado de ahora
 * (`calcularEsperadoDeTurno`, el del arqueo y del tope de "Pagar"), menos lo
 * que sale en este registro. Cada elemento trae `_turno` (o null) e `importe`.
 * La usan `registrar_gasto` y `registrar_pago_proveedor`.
 */
async function comoQuedanLasCajas(listos, db) {
  const cajas = new Map();
  for (const s of listos.filter((x) => x._turno)) {
    if (!cajas.has(s._turno.id)) {
      const t = await db.turno.findUnique({ where: { id: s._turno.id }, select: { id: true, montoInicial: true } });
      const { efectivoEsperado } = await calcularEsperadoDeTurno(t, db);
      cajas.set(s._turno.id, { turnoId: s._turno.id, quien: s._turno.quien ?? null, efectivoAhora: efectivoEsperado, sale: 0 });
    }
    cajas.get(s._turno.id).sale += aCentavos(s.importe);
  }
  return [...cajas.values()].map((c) => ({
    turnoId: c.turnoId,
    quien: c.quien,
    efectivoEsperadoAhora: c.efectivoAhora,
    saleEnEsteRegistro: desdeCentavos(c.sale),
    efectivoEsperadoDespues: desdeCentavos(aCentavos(c.efectivoAhora) - c.sale),
  }));
}

/** ¿El renglón de contar_stock trae una cantidad contada? Sin ella, es de solo límites. */
export const tieneCantidad = (r) => [r.cantidad, r.bultos, r.sueltas, r.kg].some((v) => v !== undefined && v !== null);

export const HERRAMIENTAS_ESCRITURA = [
  {
    nombre: "crear_producto",
    titulo: "Crear un producto",
    permiso: "productos.crear",
    destructiva: false,
    descripcion:
      "Da de alta un producto nuevo por la misma ruta y con la misma validación que el alta del ERP (código de barras de hasta 16 caracteres y único en la empresa, proveedores sin repetir, no se crea vendiendo sin ganancia). " +
      "El precio de venta sale del margen, del precio indicado, o si no se indica ninguno, del margen que propone el ERP para la categoría y el proveedor. " +
      "La ficha se arma con las mismas cuentas que el formulario de alta, en el mismo orden que una persona: el tipo de venta, el factor y después la configuración que se indique; lo que no se indica queda con el valor por defecto del formulario. " +
      "Cómo se compra, se envía y se vende lo decide quien crea el producto (por ejemplo, comprar y enviar por bulto y vender por kilo en el local es válido); se valida con las mismas reglas que el formulario. " +
      "Para cambiar después la configuración de un producto existente: previsualizar_cambiar_configuracion_operativa.",
    argumentos: {
      nombre: z.string().min(1).max(200).describe("Nombre del producto."),
      codigoBarra: z.string().max(40).optional().describe("Código de barras principal (hasta 16 caracteres)."),
      codigoBarraSecundario: z.string().max(40).optional().describe("Código de barras secundario."),
      sku: z.string().max(100).optional().describe("Código interno (SKU)."),
      categoriaId: z.number().int().positive().optional().describe("Id de la categoría."),
      proveedorId: z.number().int().positive().optional().describe("Id del proveedor principal."),
      unidadMedida: z.enum(["unidad", "pack", "cajon", "kg"]).optional().describe("Tipo de venta. Por defecto unidad."),
      factorPack: z.number().int().min(2).optional().describe("Unidades por pack o cajón (solo con pack o cajon)."),
      // La configuración que ofrece el formulario, con sus mismas opciones.
      modoCompraProveedor: z
        .enum(["BULTO", "UNIDAD"])
        .optional()
        .describe("Modo compra proveedor, como en el formulario: BULTO ('Por kg' con tipo de venta kg) o UNIDAD ('Por pieza / barra', solo con kg). Por defecto BULTO."),
      modoPedido: z.enum(["BULTO", "UNIDAD"]).optional().describe("Modo de pedido (solo cuenta en pack o cajón con factor mayor que 1)."),
      modoEnvio: z
        .enum(["SOLO_BULTO", "MIXTO", "SOLO_UNIDAD"])
        .optional()
        .describe("Cómo sale del depósito a los locales. Por defecto el del formulario para el tipo de venta."),
      modoVentaDeposito: z.enum(["PESO", "PIEZA"]).optional().describe("Modo de venta en el depósito (PIEZA solo con kg). Por defecto PESO."),
      pesoReferenciaKg: z.number().positive().max(1000).optional().describe("Peso de referencia por pieza, en kilos (ej. 4.3)."),
      pesoEsFijo: z.boolean().optional().describe("Peso fijo: cada pieza pesa siempre lo mismo. Por defecto no."),
      precioCosto: importe("Costo"),
      margen: z.number().gt(-100).optional().describe("Margen en %, sobre el costo."),
      precioVenta: importe("Precio de venta").optional(),
      redondearA100: z
        .boolean()
        .optional()
        .describe("Redondear el precio de venta hacia arriba a múltiplos de 100. Por defecto sí, como el formulario de alta."),
      localId,
    },
    usaLocal: true,
    ejecutar: async (a, consultar) => {
      if (a.margen !== undefined && a.precioVenta !== undefined) {
        return { status: 400, datos: { ok: false, error: "Indicá margen o precioVenta, no los dos." } };
      }
      const ficha0 = fichaComoElFormulario(a);
      // Las mismas reglas que el formulario, con la misma función.
      const reglas = validarConfiguracionOperativa(ficha0);
      if (!reglas.ok) return { status: 400, datos: { ok: false, error: textoDeLosErrores(reglas.errores) } };
      let ficha = ficha0;
      const largo = codigoQueNoEntra(ficha);
      if (largo) return { status: 400, datos: { ok: false, error: largo } };
      // La casilla "redondear a 100" del formulario, tildada por defecto.
      if (a.redondearA100 !== undefined) ficha = { ...ficha, redondeo_100: a.redondearA100 };
      ficha = fichaConCosto(ficha, a.precioCosto);
      if (a.margen !== undefined) ficha = fichaConMargen(ficha, a.margen);
      else if (a.precioVenta !== undefined) ficha = fichaConVenta(ficha, a.precioVenta);
      else {
        // La propuesta que el formulario aplica sola en un alta.
        const r = await consultar(rutaReglaPropuesta, "/api/productos/regla-propuesta", {
          categoriaId: a.categoriaId,
          proveedorId: a.proveedorId,
        });
        const margen = r.datos?.ok ? r.datos.propuesta?.margen : null;
        if (margen === null || margen === undefined) {
          return { status: 400, datos: { ok: false, error: "No hay un margen propuesto para esta categoría y proveedor: indicá margen o precioVenta." } };
        }
        ficha = fichaConMargen(ficha, Number(margen));
      }
      const r = await consultar(rutaProductoCrear, "/api/productos/crear", {}, { metodo: "POST", cuerpo: pedidoDeGuardado(ficha) });
      if (r.status !== 200 || !r.datos?.ok) return r;
      const id = r.datos.item?.id;
      const leido = id ? await leerProducto(consultar, id) : {};
      return { status: 200, datos: { ok: true, producto: leido.item ?? r.datos.item } };
    },
  },
  {
    nombre: "editar_producto",
    titulo: "Editar los datos de un producto",
    permiso: "productos.editar",
    destructiva: true,
    descripcion:
      "Cambia datos y códigos de un producto (nombre, descripción, SKU, códigos de barras, categoría, proveedores, activo) por la misma ruta que la pantalla de editar producto. " +
      "Solo cambia los campos indicados; el resto queda como está. Para costo y precio usá cambiar_costo y cambiar_precio_venta. " +
      "Para cómo se compra, guarda, pide, envía o vende (por peso o no, peso de referencia, modos) usá previsualizar_cambiar_configuracion_operativa; para el factor del pack o el tipo de venta, cambiar_presentacion. " +
      "Un local no puede cambiar la ficha de un producto del depósito: el ERP lo rechaza.",
    argumentos: {
      productoId,
      nombre: z.string().min(1).max(200).optional(),
      descripcion: z.string().max(2000).nullable().optional().describe("null la borra."),
      sku: z.string().max(100).nullable().optional().describe("Código interno. null lo borra."),
      codigoBarra: z.string().max(40).nullable().optional().describe("Código de barras principal (hasta 16 caracteres). null lo borra."),
      codigoBarraSecundario: z.string().max(40).nullable().optional().describe("null lo borra."),
      codigoBarraPropio: z.string().max(40).nullable().optional().describe("Código propio de esta ubicación. null lo borra."),
      categoriaId: z.number().int().positive().nullable().optional(),
      proveedorId: z.number().int().positive().nullable().optional(),
      proveedor2Id: z.number().int().positive().nullable().optional(),
      proveedor3Id: z.number().int().positive().nullable().optional(),
      activo: z.boolean().optional(),
      localId,
    },
    usaLocal: true,
    ejecutar: (a, consultar) => {
      const campos = {
        nombre: "nombre",
        descripcion: "descripcion",
        sku: "sku",
        codigoBarra: "codigo_barra",
        codigoBarraSecundario: "codigo_barra_secundario",
        codigoBarraPropio: "codigo_barra_propio",
        categoriaId: "categoria_id",
        proveedorId: "proveedor_id",
        proveedor2Id: "proveedor2_id",
        proveedor3Id: "proveedor3_id",
        activo: "activo",
      };
      const pedidos = Object.keys(campos).filter((k) => a[k] !== undefined);
      if (!pedidos.length) return { status: 400, datos: { ok: false, error: "No indicaste ningún campo para cambiar." } };
      return editarFicha(consultar, a.productoId, (ficha) => {
        const nueva = { ...ficha };
        // Vacío en el formulario es "": así lo manda la pantalla al borrar.
        for (const k of pedidos) nueva[campos[k]] = a[k] === null ? "" : a[k];
        const largo = codigoQueNoEntra(nueva, ficha);
        if (largo) return rechazo(400, largo);
        return { ficha: nueva };
      });
    },
  },
  {
    nombre: "cambiar_costo",
    titulo: "Cambiar el costo de un producto",
    permiso: "productos.editar",
    destructiva: true,
    descripcion:
      "Cambia el costo de un producto por la ruta de editar producto, que es por donde el ERP lleva el costo a todas las ubicaciones del producto. " +
      "Si el producto tiene margen, el precio de venta se recalcula como en la pantalla; si no, queda el precio cargado. " +
      "El local que tiene su propio margen o recargo vende al precio que da el suyo; el que nunca lo cambió sigue al depósito. " +
      "El costo de un producto del depósito solo lo cambia el depósito. " +
      POR_UNIDAD_EN_UN_LOCAL,
    argumentos: { productoId, precioCosto: importe("Costo nuevo (en un local, por unidad)"), localId },
    usaLocal: true,
    ejecutar: async (a, consultar, ctx) => {
      const esLocal = await correEnUnLocal(ctx);
      return editarFicha(consultar, a.productoId, (ficha, { puedeEditarCosto }) => {
        if (!puedeEditarCosto) {
          return rechazo(403, "El costo de este producto lo administra el depósito: cambialo desde el depósito (localId del depósito).");
        }
        return { ficha: fichaConCosto(ficha, importeParaLaFicha(ficha, a.precioCosto, { esLocal })), importe: comoSeTomo(ficha, esLocal) };
      });
    },
  },
  {
    nombre: "cambiar_precio_venta",
    titulo: "Cambiar el precio de venta de un producto",
    permiso: "productos.editar",
    destructiva: true,
    descripcion:
      "Cambia el precio de venta de un producto por la ruta de editar producto, igual que la pantalla: en modo margen, el precio recalcula el margen (o el margen recalcula el precio); " +
      "en modo recargo fijo por unidad, el precio recalcula el recargo. Se aplica el redondeo a 100 si el producto lo tiene. " +
      "General o por ubicación: con el localId del dueño de la ficha (el depósito, para sus productos) cambia el precio general; con el de un local, el precio de ese local. " +
      POR_UNIDAD_EN_UN_LOCAL,
    argumentos: {
      productoId,
      precioVenta: importe("Precio de venta nuevo (en un local, por unidad)").optional(),
      margen: z.number().gt(-100).optional().describe("O el margen nuevo, en %, del que sale el precio (solo en modo margen)."),
      localId,
    },
    usaLocal: true,
    ejecutar: async (a, consultar, ctx) => {
      if ((a.precioVenta === undefined) === (a.margen === undefined)) {
        return { status: 400, datos: { ok: false, error: "Indicá precioVenta o margen (uno de los dos)." } };
      }
      const esLocal = await correEnUnLocal(ctx);
      return editarFicha(consultar, a.productoId, (ficha) => {
        const venta = a.precioVenta === undefined ? undefined : importeParaLaFicha(ficha, a.precioVenta, { esLocal });
        const importe = venta === undefined ? undefined : comoSeTomo(ficha, esLocal);
        if (ficha.reglaPrecio === REGLA_RECARGO) {
          if (a.margen !== undefined) return rechazo(400, "Este producto se precia con recargo fijo por unidad en esta ubicación: indicá precioVenta.");
          return { ficha: fichaConVentaPorRecargo(ficha, venta), importe };
        }
        if (a.margen !== undefined) return { ficha: fichaConMargen(ficha, a.margen) };
        return { ficha: fichaConVenta(ficha, venta), importe };
      });
    },
  },
  // ── DESHACER UN CAMBIO DE COSTO Y PRECIO (tanda 10, 2026-12-06) ─────────
  //
  // El plan lo arma el servidor (`/api/productos/precios/deshacer`, que lee
  // la historia del precio y el libro de costos de TODAS las ubicaciones); la
  // escritura es el POST de esa misma ruta, producto por producto, que escribe
  // cada fila con el valor que guardó la historia. No pasa por el editor: su
  // propagación del costo pisaba los precios propios de los locales (auditoría
  // sobre 10530898). Los dos pasos y la huella son los de las herramientas de
  // deshacer (`enDosPasos`).
  {
    nombre: "deshacer_cambio_precio",
    titulo: "Deshacer un cambio de costo y precio",
    permiso: "productos.editar",
    destructiva: true,
    descripcion:
      DESTRUCTIVA +
      "Deshace un cambio de costo y precio de venta: uno suelto (una edición de un producto) o una aplicación masiva entera (Actualización de precios, una lista de proveedor). " +
      "El cambio se indica con su operación, la que muestra consultar_historial_precios (por ejemplo masivo:12 o editor:…). " +
      "Cada producto vuelve exactamente al costo, precio de venta y margen que tenía antes, ficha y ubicación por ubicación. Quien administra el costo de la ficha (el depósito o el local que la creó) vuelve la ficha y todas las ubicaciones que el cambio tocó; un local solo vuelve su propio precio. " +
      "Una ubicación que antes heredaba el precio, el margen o el costo de la ficha vuelve a heredarlos, y una que tenía propio vuelve al suyo. Una ubicación que el cambio no tocó (por ejemplo un local creado después) no se toca. " +
      "Si después del cambio alguien volvió a tocar la ficha, ese producto NO se deshace y se informa; si un local se puso después su propio precio, ese local lo conserva y las demás ubicaciones vuelven igual. " +
      "La previsualización muestra, producto por producto y local por local, el valor actual, al que vuelve, las ubicaciones que conservan un cambio posterior y los productos que se saltean. Si entre la previsualización y la confirmación algo cambió, no se aplica y hay que previsualizar de nuevo.",
    argumentos: {
      operacion: z
        .string()
        .min(5)
        .max(100)
        .describe("La operación del cambio, tal como la muestra consultar_historial_precios (masivo:12, editor:…, lista:3)."),
      localId: localIdOpcional,
      motivo: z.string().min(1).max(300).optional().describe("Por qué se deshace, si el usuario lo dice. Opcional: queda en la Bitácora."),
      confirmacionId: confirmacionIdDeshacer,
    },
    usaLocal: true,
    ejecutar: (a, consultar, ctx) =>
      enDosPasosDeshacer(a, ctx, {
        verbo: "deshizo",
        leer: async () => {
          const r = await consultar(rutaDeshacerPrevia, "/api/productos/precios/deshacer", { operacion: a.operacion });
          if (r.status !== 200 || !r.datos?.ok) return { respuesta: r };
          const plan = r.datos;
          const datos = {
            operacion: a.operacion,
            seDeshace: plan.items,
            seSaltean: plan.salteados,
            ...(plan.enOtrasUbicaciones ? { enOtrasUbicaciones: `${plan.enOtrasUbicaciones} producto(s) los cambió esta operación solo en otros locales: no se tocan desde acá.` } : {}),
          };
          // Sin nada que deshacer, el chat recibe solo el texto del error: el
          // porqué de cada salteado tiene que ir adentro, no en `datos`.
          if (!plan.items.length) {
            const porque = [
              ...plan.salteados.map((s) => `${s.nombre ?? `#${s.productoId}`}: ${s.texto}`),
              ...(datos.enOtrasUbicaciones ? [datos.enOtrasUbicaciones] : []),
            ];
            return { prohibido: ["En esta ubicación no hay nada que deshacer de este cambio.", ...porque].join(" "), datos };
          }
          return {
            huella: huellaDelDeshacer(plan),
            datos,
            mensaje: `Volverían ${plan.items.length} producto(s) a su costo y precio anteriores${plan.salteados.length ? `; ${plan.salteados.length} se saltean` : ""}.`,
            plan,
          };
        },
        aplicar: async ({ plan }) => {
          // Una operación para todo el deshacer: así queda en la historia, y se
          // puede consultar y deshacer como cualquier otro cambio.
          const operacionDePrecio = operacionDeshacer();
          const aplicados = [];
          const fallidos = [];
          // Producto por producto, la ruta escribe directo cada fila —la
          // ficha y cada ubicación— con lo que guardó la historia, sin pasar
          // por el editor (que propaga el costo a todas las ubicaciones y pisa
          // los precios propios), y solo si el plan sigue siendo el que se vio.
          for (const item of plan.items) {
            const r = await consultar(rutaDeshacerAplicar, "/api/productos/precios/deshacer", {}, {
              metodo: "POST",
              cuerpo: { operacion: a.operacion, productoId: item.productoId, esperado: huellaDeUnItem(item) },
              motivo: a.motivo,
              operacionDePrecio,
            });
            if (!(r.status === 200 && r.datos?.ok)) {
              fallidos.push({ productoId: item.productoId, nombre: item.nombre, error: r.datos?.error ?? `La ruta contestó ${r.status}.` });
              continue;
            }
            aplicados.push({
              productoId: item.productoId,
              nombre: item.nombre,
              antes: r.datos.antes,
              ahora: r.datos.ahora,
              ubicaciones: r.datos.ubicaciones,
              ...(r.datos.conservan?.length ? { conservan: r.datos.conservan } : {}),
              ...(r.datos.restauradas?.length ? { vuelvenAHeredar: r.datos.restauradas } : {}),
            });
          }
          return {
            status: 200,
            datos: {
              ok: fallidos.length === 0,
              aplicado: aplicados.length > 0,
              operacion: operacionDePrecio,
              deshechos: aplicados,
              ...(fallidos.length ? { fallidos } : {}),
              seSaltean: plan.salteados,
              mensaje:
                `Se deshizo el cambio en ${aplicados.length} producto(s)` +
                (fallidos.length ? `; ${fallidos.length} no se pudieron guardar (ver fallidos)` : "") +
                (plan.salteados.length ? `; ${plan.salteados.length} se saltearon` : "") +
                `. El deshacer quedó en la historia como ${operacionDePrecio}.`,
            },
          };
        },
      }),
  },
  {
    nombre: "actualizar_costos_masivo",
    titulo: "Actualizar costos de varios productos",
    permiso: "productos.editar",
    destructiva: true,
    descripcion:
      "Cambia el costo de varios productos de un proveedor, como Actualización de precios: un aumento (porcentaje o monto) a todos, o costos nuevos producto por producto. " +
      "El precio de venta se recalcula con el margen de cada producto o se mantiene. EN DOS PASOS: sin confirmacionId solo previsualiza. " +
      POR_UNIDAD_EN_UN_LOCAL,
    argumentos: {
      proveedorId: z.number().int().positive().describe("Id del proveedor cuyos productos se actualizan."),
      aumento: z
        .object({ tipo: z.enum(["porcentaje", "monto"]), valor: z.number() })
        .optional()
        .describe("Un aumento para todos los productos del proveedor: porcentaje (10 = +10 %) o monto en pesos (en un local, por unidad). Negativo baja."),
      costos: z
        .array(z.object({ productoId, precioCosto: importe("Costo nuevo (en un local, por unidad)") }))
        .min(1)
        .max(500)
        .optional()
        .describe("O los costos nuevos, producto por producto."),
      precioVenta: z
        .enum(["recalcular_por_margen", "mantener"])
        .optional()
        .describe("recalcular_por_margen (por defecto): la venta sale del margen de cada producto; mantener: la venta queda igual."),
      confirmacionId,
      localId,
    },
    usaLocal: true,
    ejecutar: (a, consultar, ctx) =>
      enDosPasos(a, consultar, ctx, async (_, { esLocal, productosDelProveedor }) => {
        if (!a.aumento === !a.costos) return { preview: { error: "Indicá aumento o costos (uno de los dos)." } };
        const pricingMode = a.precioVenta === "mantener" ? "KEEP_VENTA" : "RECALC_BY_MARGIN";
        // Un porcentaje no tiene escala; en el depósito todo es por bulto, como la ficha.
        const sinConvertir = !esLocal || a.aumento?.tipo === "porcentaje";
        if (sinConvertir) {
          const metodo = a.aumento ? "AUMENTO" : "MANUAL";
          return {
            preview: {
              cuerpo: {
                proveedorId: a.proveedorId,
                metodo,
                pricingMode,
                increase: a.aumento ? { kind: a.aumento.tipo === "monto" ? "ABS" : "PCT", value: a.aumento.valor } : undefined,
                manualEdits: a.costos ? a.costos.map((c) => ({ productoBaseId: c.productoId, costoNuevo: c.precioCosto })) : undefined,
              },
            },
            apply: { proveedorId: a.proveedorId, metodo, pricingMode },
          };
        }
        // En un local, por unidad: cada producto tiene su pack, así que el
        // monto o el costo se pasa al bulto producto por producto y viaja
        // como costos nuevos, producto por producto.
        const { porId, respuesta } = await productosDelProveedor(a.proveedorId);
        if (respuesta) return { respuesta };
        const manualEdits = a.costos
          ? a.costos.map((c) => {
              const it = porId.get(Number(c.productoId));
              return { productoBaseId: c.productoId, costoNuevo: it ? importeParaLaFicha(escalaDe(it), c.precioCosto, { esLocal }) : c.precioCosto };
            })
          : [...porId.values()].map((it) => ({
              productoBaseId: it.productoBaseId,
              costoNuevo: Math.round((Number(it.costoAnterior) + importeParaLaFicha(escalaDe(it), a.aumento.valor, { esLocal })) * 100) / 100,
            }));
        return {
          preview: { cuerpo: { proveedorId: a.proveedorId, metodo: "MANUAL", pricingMode, manualEdits } },
          apply: { proveedorId: a.proveedorId, metodo: "MANUAL", pricingMode },
        };
      }),
  },
  {
    nombre: "actualizar_precios_masivo",
    titulo: "Actualizar precios de venta de varios productos",
    permiso: "productos.editar",
    destructiva: true,
    descripcion:
      "Cambia el precio de venta de varios productos, como Actualización de precios: precios nuevos producto por producto (de un proveedor), " +
      "o un margen para todos los que cumplan los filtros (margen masivo; por defecto solo los que hoy se venden al costo). EN DOS PASOS: sin confirmacionId solo previsualiza. " +
      POR_UNIDAD_EN_UN_LOCAL,
    argumentos: {
      precios: z
        .array(z.object({ productoId, precioVenta: importe("Precio de venta nuevo (en un local, por unidad)") }))
        .min(1)
        .max(500)
        .optional()
        .describe("Los precios nuevos, producto por producto. Requiere proveedorId."),
      proveedorId: z.number().int().positive().optional().describe("Proveedor de los productos (obligatorio con precios; con margen es un filtro)."),
      margen: z
        .object({
          porcentaje: z.number().gt(-100).describe("Margen en %, sobre el costo."),
          redondearA100: z.boolean().optional().describe("Redondear hacia arriba a múltiplos de 100."),
          soloDondeVentaIgualCosto: z.boolean().optional().describe("Por defecto true: solo los que hoy se venden al costo."),
          forzar: z.boolean().optional().describe("Aplicar también a los que ya tienen un precio distinto del costo."),
          categoriaId: z.number().int().positive().optional().describe("Filtrar por categoría."),
          creadosDesde: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Solo productos creados desde esta fecha (AAAA-MM-DD)."),
        })
        .optional()
        .describe("O un margen para todos los productos que cumplan los filtros."),
      confirmacionId,
      localId,
    },
    usaLocal: true,
    ejecutar: (a, consultar, ctx) =>
      enDosPasos(a, consultar, ctx, async (_, { esLocal, productosDelProveedor }) => {
        if (!a.precios === !a.margen) return { preview: { error: "Indicá precios o margen (uno de los dos)." } };
        if (a.precios) {
          if (!a.proveedorId) return { preview: { error: "Con precios producto por producto hace falta proveedorId." } };
          // En un local, por unidad: cada uno se pasa al bulto con su pack.
          let porId = new Map();
          if (esLocal) {
            const leidos = await productosDelProveedor(a.proveedorId);
            if (leidos.respuesta) return { respuesta: leidos.respuesta };
            porId = leidos.porId;
          }
          const venta = (p) => {
            const it = porId.get(Number(p.productoId));
            return it ? importeParaLaFicha(escalaDe(it), p.precioVenta, { esLocal }) : p.precioVenta;
          };
          return {
            preview: {
              cuerpo: {
                proveedorId: a.proveedorId,
                metodo: "MANUAL",
                pricingMode: "SET_VENTA",
                manualEdits: a.precios.map((p) => ({ productoBaseId: p.productoId, ventaNueva: venta(p) })),
              },
            },
            apply: { proveedorId: a.proveedorId, metodo: "MANUAL", pricingMode: "SET_VENTA" },
          };
        }
        const filtros = {};
        if (a.margen.categoriaId) filtros.categoriaId = a.margen.categoriaId;
        if (a.proveedorId) filtros.proveedorId = a.proveedorId;
        if (a.margen.creadosDesde) filtros.creadosDesde = a.margen.creadosDesde;
        return {
          preview: {
            cuerpo: {
              metodo: "MARGEN_MASIVO",
              pricingMode: "SET_VENTA",
              margenPorcentaje: a.margen.porcentaje,
              redondeo: a.margen.redondearA100 ? "CIEN_ARRIBA" : "NINGUNO",
              soloDondeVentaIgualCosto: a.margen.soloDondeVentaIgualCosto !== false,
              forzar: a.margen.forzar === true,
              filtros,
            },
          },
          apply: { metodo: "MARGEN_MASIVO", pricingMode: "SET_VENTA", margenPorcentaje: a.margen.porcentaje, proveedorId: a.proveedorId ?? null },
        };
      }),
  },
  {
    nombre: "crear_pedido_proveedor",
    titulo: "Crear un pedido a proveedor",
    permiso: "compras.crear",
    destructiva: false,
    descripcion:
      "Crea un PEDIDO AL PROVEEDOR (borrador de compra: lo que se le va a pedir) desde los renglones de una lista o un papel de pedido, como 'Crear borrador desde archivo' de Compras. " +
      "NO es para cargar una FACTURA o un REMITO de mercadería que ya llegó: para eso está preparar_recepcion_factura, que deja la recepción preparada en Recibir mercadería. " +
      "Si se vuelve a llamar con exactamente los mismos datos al rato (por ejemplo porque la respuesta no llegó), devuelve el MISMO pedido con yaCreado y no crea otro. " +
      "Cada renglón se resuelve con el motor de macheo del ERP: primero por código del proveedor o vínculo confirmado, la terminación solo para códigos internos y nunca por terminación para un código de barras. " +
      "El pedido va en ENTEROS: una cantidad con coma (3,5 kg) vuelve pendiente y no se redondea, el entero lo elige el usuario. " +
      "Lo que no machea NO se inventa: vuelve como pendiente con candidatos y el pedido no se crea hasta que cada renglón esté resuelto (productoId, usarPrecio, unidad) o excluido (excluir: true). " +
      "ESCALAS: decí siempre en qué está la cantidad (unidad) y en qué está el precio (precioPor). Ejemplo: '5 cajas de 25 a $17.400 la caja' es cantidad 5, unidad 'bulto', precio 17400, precioPor 'bulto'. " +
      "Devuelve el número de pedido, los renglones cargados y el link.",
    argumentos: {
      proveedorId: z.number().int().positive().describe("Id del proveedor."),
      renglones: z
        .array(
          z.object({
            codigo: z.string().max(60).optional().describe("Código del proveedor, si el papel lo trae."),
            descripcion: z.string().min(1).max(300).describe("Descripción tal cual el papel."),
            cantidad: z.number().positive().describe("Cantidad tal cual el papel, en la escala que dice 'unidad'."),
            unidad: z.enum(["bulto", "unidad", "kg"]).optional().describe("En qué está la cantidad del papel: 'bulto' (caja, pack, display cerrado), 'unidad' (cada unidad suelta) o 'kg'."),
            precio: z.number().min(0).optional().describe("Precio del papel para UNA cosa de la escala que dice 'precioPor' (un bulto o una unidad), sin multiplicar por la cantidad."),
            precioPor: z.enum(["bulto", "unidad"]).optional().describe("En qué está el precio: 'bulto' si es lo que vale la caja o el pack, 'unidad' si es lo que vale cada unidad suelta."),
            subtotal: z.number().min(0).optional().describe("Importe del renglón tal cual el papel (cantidad × precio), si lo trae: sirve para controlar que la escala esté bien leída."),
            productoId: z.number().int().positive().optional().describe("Para un pendiente: el producto elegido por el usuario entre los candidatos."),
            usarPrecio: z.enum(["papel", "sistema"]).optional().describe("Para un precio que difiere: cuál usar."),
            excluir: z.boolean().optional().describe("true deja este renglón afuera del pedido."),
          })
        )
        .min(1)
        .max(300),
      notas: z.string().max(1000).optional().describe("Notas del pedido."),
      localId,
    },
    usaLocal: true,
    ejecutar: async (a, consultar, ctx) => {
      const catalogo = await consultar(rutaComprasProductos, "/api/compras-proveedor/productos", { proveedorId: a.proveedorId });
      if (catalogo.status !== 200 || !catalogo.datos?.ok) return catalogo;
      const productos = catalogo.datos.items || [];
      // La receta solo ayuda a interpretar el precio y no bloquea, igual que
      // en la pantalla.
      const receta = await consultar(rutaComprasReceta, "/api/compras-proveedor/recetas/obtener", { proveedorId: a.proveedorId });
      const facturaPorReceta = receta.datos?.ok ? escalaDeLaRecetaDeImpuestos(receta.datos.respuestas) : null;

      const porBase = new Map(productos.map((p) => [Number(p.baseId), p]));
      const preparadas = prepararRenglonesDelPedido({ renglones: a.renglones, productos, facturaPorReceta });

      // Lo que la persona decide en la pantalla, renglón por renglón.
      const errores = [];
      const lineas = preparadas.map((linea, i) => {
        const r = a.renglones[i];
        let l = { ...linea, incluida: r.excluir !== true };
        if (r.productoId) {
          const producto = porBase.get(Number(r.productoId));
          if (!producto)
            errores.push(
              catalogo.datos.recortado
                ? `Renglón ${i + 1}: el producto ${r.productoId} no está entre los ${productos.length} primeros del catálogo de este proveedor, que tiene ${catalogo.datos.total}: quedaron afuera ${catalogo.datos.total - productos.length} y no se pueden pedir por acá.`
                : `Renglón ${i + 1}: el producto ${r.productoId} no está en el catálogo de este proveedor.`
            );
          else
            l = {
              ...l,
              ...recalcularLineaConProducto(l, producto, { facturaPor: l.facturaPor, hayColumnaSubtotal: l.hayColumnaSubtotal }),
              confirmada: true,
              productoElegidoAMano: true,
            };
        }
        if (r.usarPrecio) l = { ...l, origenPrecio: r.usarPrecio === "papel" ? ORIGEN_PRECIO.PAPEL : ORIGEN_PRECIO.SISTEMA, precioConfirmado: true };
        return l;
      });
      if (errores.length) return { status: 400, datos: { ok: false, error: errores.join(" ") } };

      const incluidas = lineas.filter((l) => l.incluida !== false);
      const pendientes = incluidas
        .map((l) => ({ l, i: lineas.indexOf(l) }))
        .filter(({ l, i }) => !lineaLista(l) || cantidadConComa(a.renglones[i]))
        .map(({ l, i }) => {
          const todos = [...new Set([...(l.sugeridos || []), ...(l.candidatos || [])])];
          const candidatos = todos
            .slice(0, CANDIDATOS_DEL_PEDIDO_PROVEEDOR)
            .map((plId) => candidato(productos.find((p) => String(p.productoLocalId) === String(plId))))
            .filter(Boolean);
          const recorte = datosDeRecorte(todos.length, Math.min(todos.length, CANDIDATOS_DEL_PEDIDO_PROVEEDOR), { que: "candidatos" });
          const producto = productos.find((p) => String(p.productoLocalId) === String(l.productoLocalId));
          return {
            renglon: i + 1,
            descripcion: a.renglones[i].descripcion,
            codigo: a.renglones[i].codigo ?? null,
            productoPropuesto: candidato(producto) ?? null,
            falta: queFalta(l, a.renglones[i], producto),
            candidatos,
            ...(recorte ? { recorteDeCandidatos: recorte } : {}),
          };
        });
      if (!incluidas.length) return { status: 400, datos: { ok: false, error: "Todos los renglones quedaron excluidos: no hay nada para pedir." } };
      if (pendientes.length) {
        return {
          status: 200,
          datos: {
            ok: true,
            creado: false,
            pendientes,
            listos: incluidas.length - pendientes.length,
            mensaje:
              "No se creó el pedido: hay renglones sin resolver. Mostrale al usuario los pendientes con sus candidatos y volvé a llamar con TODOS los renglones, " +
              "agregando productoId / usarPrecio / unidad en los pendientes, con la cantidad entera en los que venían con coma, o excluir: true en los que no van.",
          },
        };
      }

      const productosPorId = new Map(productos.map((p) => [String(p.productoLocalId), p]));
      const items = consolidarLineasImportadas({ lineas: incluidas, productosPorId });
      // AUD-57: el mismo pedido pedido otra vez por el chat (la respuesta se
      // perdió y el modelo reintenta) cae en el que ya se creó.
      const claves = clavesDelPedidoDelChat({ usuarioId: ctx?.usuario?.id ?? null, clienteId: ctx?.clienteId ?? null, herramienta: "crear_pedido_proveedor", argumentos: a });
      const delTramoAnterior = await pedidoDelTramoAnterior(ctx?.db, { clave: claves.anterior, usuarioId: ctx?.usuario?.id ?? null });
      let pedido;
      let yaCreado = false;
      if (delTramoAnterior) {
        pedido = delTramoAnterior;
        yaCreado = true;
      } else {
        const r = await consultar(rutaComprasCrear, "/api/compras-proveedor/crear", {}, {
          metodo: "POST",
          cuerpo: { proveedorId: a.proveedorId, items, ...(a.notas ? { notas: a.notas } : {}), idempotencyKey: claves.actual },
        });
        if (r.status !== 200 || !r.datos?.ok) return r;
        pedido = r.datos.item ?? {};
        yaCreado = r.datos.yaCreado === true;
      }
      return {
        status: 200,
        datos: {
          ok: true,
          creado: !yaCreado,
          ...(yaCreado ? { yaCreado: true, mensaje: "Este mismo pedido ya se había creado hace un momento: es el mismo, no se creó otro." } : {}),
          pedidoId: pedido.id,
          numero: pedido.numero ?? pedido.id,
          estado: pedido.estado ?? null,
          link: `${ctx.raizPublica}/modulos/compras-proveedor/nueva?pedidoId=${pedido.id}`,
          renglones: incluidas.map((l) => ({
            descripcionDelPapel: l.textoOriginal,
            producto: candidato(productosPorId.get(String(l.productoLocalId)))?.nombre ?? null,
            productoId: productosPorId.get(String(l.productoLocalId))?.baseId ?? null,
            cantidad: Number(l.cantidadPedido),
            unidad: l.unidadPedido,
            vinculadoPor: l.origenVinculo ?? null,
          })),
        },
      };
    },
  },
  {
    nombre: "preparar_recepcion_factura",
    titulo: "Preparar la recepción de una factura de proveedor",
    permiso: "compras.recibir",
    destructiva: false,
    descripcion:
      "Deja PREPARADA en Recibir mercadería la recepción de una FACTURA o REMITO de un proveedor que el usuario ya recibió, con los datos que leíste del papel (fotos o PDF). " +
      "Es lo mismo que 'Llegó algo sin pedido' y la lectura del papel en el ERP: el mismo motor de macheo, la misma lectura del factor del bulto y la misma decisión de precio. " +
      "NO mueve stock, ni costos, ni deudas, ni plata: el usuario revisa y confirma la recepción a mano en el ERP, con el link que devuelve. " +
      "ANTES de preparar se controla que la suma de los subtotales de los renglones más los impuestos del pie dé el total del comprobante (con un peso de tolerancia, o un centavo por renglón si son más de cien); si no da, no se prepara nada y la respuesta dice dónde no cierra: releé el papel y volvé a llamar. " +
      "Si la misma factura (proveedor y número) ya está preparada, devuelve esa; si ya se confirmó, lo dice y no hace nada. " +
      "EL NÚMERO ES OPCIONAL: hay presupuestos, remitos internos y compras informales sin numeración. Si el papel trae un número, fiscal o no ('N° 456'), mandalo tal cual: se usa y con él se controla el duplicado. Si el papel no trae número, NO lo inventes ni lo completes: dejá 'numero' vacío. " +
      "Sin número, la recepción queda sin número y se identifica por el pedido del ERP ('Pedido #N'), y lo que evita cargarla dos veces es el contenido del papel (proveedor, local, tipo, fecha, total y renglones): " +
      "si se manda otra vez el mismo papel y la recepción sigue preparada, devuelve esa; si ya se confirmó, lo rechaza como duplicado. " +
      "Compras distintas del mismo proveedor el mismo día entran todas. Solo si el usuario te CONFIRMA que es otra compra distinta con exactamente el mismo contenido que una ya cargada, mandá esOtraCompra true; NUNCA lo uses por tu cuenta. " +
      "Los renglones que no se resuelven solos (producto sin coincidencia, factor dudoso, costo que difiere más de 10 % del ERP) NO frenan la preparación: vuelven en 'pendientes' con candidatos. " +
      "Para resolverlos, mostráselos al usuario y llamá OTRA VEZ con los MISMOS datos y 'resoluciones' (renglón y productoId elegido): el vínculo queda guardado para las próximas facturas y listas de ese proveedor. " +
      "La recepción no se puede confirmar en el ERP mientras quede un renglón sin producto. " +
      "SURTIDOS: si un renglón vuelve con 'DIVIDIR_SURTIDO' en sus motivos, ese código del proveedor ya se recibió repartido entre varias variedades (sus candidatos): NO lo resuelvas con 'resoluciones'; preguntale al usuario cuántas unidades vinieron de cada variedad y usá dividir_renglon_recepcion. " +
      "Lo mismo si el usuario te dice que un renglón trajo varias variedades distintas. " +
      "Pide el permiso de recibir mercadería y, como en la pantalla, también el de crear pedidos a proveedor: sin este último el ERP contesta sin permiso. " +
      "ESCALAS, sin ambigüedad: 'cantidad' es lo que dice el papel, en lo que dice 'enQueViene'; 'precioUnitario' es el precio impreso de UNA cosa de esa misma escala (no multiplicado por la cantidad); 'subtotal' es el importe impreso del renglón. " +
      "Ejemplo: '5 cajas de 25 a $17.400 la caja, $87.000' es cantidad 5, enQueViene 'bulto', unidadesPorBulto 25, precioUnitario 17400, subtotal 87000. " +
      "No hace falta adivinar el factor: el ERP prueba las lecturas posibles contra el costo que tiene cargado y se queda con la que menos difiere; si ninguna gana claro, lo marca como factor dudoso.",
    argumentos: {
      proveedorId: z.number().int().positive().optional().describe("Id del proveedor. Si no lo sabés, pasá cuitProveedor o nombreProveedor y la herramienta lo busca."),
      cuitProveedor: z.string().max(20).optional().describe("CUIT del proveedor tal cual el papel, para encontrarlo si no tenés el proveedorId."),
      nombreProveedor: z.string().max(200).optional().describe("Nombre del proveedor tal cual el papel, para encontrarlo si no tenés el proveedorId ni el CUIT."),
      tipo: z.string().max(3).optional().describe("Letra del comprobante: A, B, C, M o E. Vacío si el papel no la trae (remito, presupuesto)."),
      numero: z
        .string()
        .max(30)
        .optional()
        .describe(
          "OPCIONAL. CUALQUIER número que traiga el papel, TAL CUAL está impreso: el fiscal con su punto de venta ('0003-00012345') o el propio de un presupuesto o remito ('N° 456', 'R-0012', '456'). " +
            "No lo reformatees ni le agregues ceros. " +
            "Si el papel no trae número, dejalo vacío: NUNCA lo inventes ni lo completes. " +
            "Sin número, la recepción se identifica por el pedido del ERP y el duplicado se controla por el contenido del papel."
        ),
      puntoVenta: z.string().max(10).optional().describe("Punto de venta, solo si viene separado del número."),
      fecha: z.string().max(10).optional().describe("Fecha del comprobante, AAAA-MM-DD."),
      total: z.number().positive().describe("TOTAL del comprobante, tal cual el pie del papel, en pesos."),
      impuestos: z
        .object({
          iva: z.number().min(0).optional().describe("IVA del pie (la suma de todas las alícuotas), en pesos. Vacío si el papel no lo discrimina (factura B o C, remito)."),
          impuestoInterno: z.number().min(0).optional().describe("Impuesto interno del pie, en pesos, si lo trae."),
          percepciones: z
            .array(z.object({ nombre: z.string().max(100).describe("Como está impresa: 'Perc. IIBB', 'Perc. IVA'."), importe: z.number().describe("En pesos.") }))
            .max(20)
            .optional()
            .describe("Cada percepción del pie."),
          otros: z
            .array(z.object({ nombre: z.string().max(100), importe: z.number().describe("En pesos; negativo si resta (descuento, redondeo a favor).") }))
            .max(20)
            .optional()
            .describe("Cualquier otro concepto del pie entre el subtotal y el total."),
        })
        .optional()
        .describe("Lo que el pie suma a los renglones para llegar al total."),
      renglones: z
        .array(
          z.object({
            codigoProveedor: z.string().max(60).optional().describe("Código del producto del PROVEEDOR, si el papel lo trae. Manda sobre la descripción."),
            codigoBarra: z.string().max(30).optional().describe("Código de barras (EAN), si el papel lo trae. Coincide entero o no coincide."),
            descripcion: z.string().min(1).max(300).describe("Descripción tal cual el papel."),
            cantidad: z.number().positive().describe("Cantidad tal cual el papel, en la escala de 'enQueViene'."),
            enQueViene: z
              .enum(["unidad", "bulto"])
              .optional()
              .describe("En qué está la cantidad: 'bulto' (caja, pack, display, cajón cerrado) o 'unidad' (cada unidad suelta). Vacío si el papel no lo dice."),
            unidadesPorBulto: z.number().int().positive().optional().describe("Cuántas unidades trae el bulto, SOLO si el papel lo imprime (columna UxB, 'x25', 'caja de 12')."),
            precioUnitario: z.number().min(0).optional().describe("Precio impreso de UNA cosa de la escala de 'enQueViene', sin multiplicar por la cantidad."),
            subtotal: z.number().describe("Importe impreso del renglón (cantidad × precio, con su bonificación), en pesos. Negativo solo para un renglón de descuento."),
            alicuotaIva: z.number().min(0).max(100).optional().describe("Alícuota de IVA del renglón (21, 10.5), si el papel la imprime por renglón."),
            impuestoInterno: z.number().min(0).optional().describe("Impuesto interno de ESTE renglón en pesos (el importe del renglón, no por unidad), si el papel lo imprime por renglón."),
            bonificacionPct: z.number().min(0).max(100).optional().describe("Bonificación del renglón en %, si el papel la imprime."),
            queEs: z
              .enum(["mercaderia", "cargo", "cargoAparte", "envase"])
              .optional()
              .describe(
                "Solo para un renglón que NO es mercadería (no se vende ni entra al stock). 'cargo': flete, servicio logístico o envío; su importe se reparte en el costo de la mercadería del papel. 'cargoAparte': otro cargo de la compra (un exhibidor, por ejemplo) que va a la cuenta del proveedor por su importe, sin tocar el costo de ningún producto. 'envase': botellas o cajones de cambio. Vacío o 'mercaderia' para todo lo demás. Si un cargo no es flete ni logística, preguntale al usuario si se reparte en el costo ('cargo') o va aparte ('cargoAparte'); si no sabés si un renglón es mercadería, preguntale también."
              ),
          })
        )
        .min(1)
        .max(300)
        .describe("Todos los renglones del papel, en el orden impreso."),
      resoluciones: z
        .array(
          z.object({
            renglon: z.number().int().positive().describe("Número de renglón, como lo devolvió 'pendientes'."),
            productoId: z.number().int().positive().describe("El producto que eligió el usuario entre los candidatos."),
          })
        )
        .max(300)
        .optional()
        .describe("Segunda llamada: el producto elegido para cada renglón pendiente. Mandá los mismos datos de la factura."),
      esOtraCompra: z
        .boolean()
        .optional()
        .describe(
          "Solo para un papel SIN número con exactamente el mismo contenido que uno ya cargado: true crea una recepción nueva en vez de devolver la existente. " +
            "Mandalo SOLO si el usuario confirmó que es otra compra distinta; nunca por tu cuenta. " +
            "En la segunda llamada con 'resoluciones' no se aplica: esa llamada siempre trabaja sobre la recepción ya preparada."
        ),
      localId,
    },
    usaLocal: true,
    ejecutar: async (a, consultar, ctx) => {
      // ── EL PROVEEDOR ─────────────────────────────────────────────────
      let proveedorId = a.proveedorId ?? null;
      if (!proveedorId) {
        const buscar = a.cuitProveedor ? String(a.cuitProveedor).replace(/\D/g, "") : a.nombreProveedor;
        if (!buscar) return { status: 400, datos: { ok: false, error: "Falta el proveedor: pasá proveedorId, cuitProveedor o nombreProveedor." } };
        // Con CUIT se filtra exacto DESPUÉS de buscar, así que se miran todas
        // las páginas (2026-12-10): con una sola de 10, un CUIT que caía en la
        // undécima decía "no encontré".
        const crudos = [];
        let total = 0;
        for (let page = 1; page <= PAGINAS_DE_PROVEEDORES_MAXIMAS; page += 1) {
          const lista = await consultar(rutaProveedoresListar, "/api/proveedores/listar", { search: buscar, page, pageSize: PROVEEDORES_POR_PAGINA });
          if (lista.status !== 200 || !lista.datos?.ok) return lista;
          crudos.push(...(lista.datos.items ?? []));
          total = Number(lista.datos.total ?? crudos.length) || crudos.length;
          if (!a.cuitProveedor || crudos.length >= total || !(lista.datos.items ?? []).length) break;
        }
        const items = crudos.filter((p) => !a.cuitProveedor || String(p.cuit ?? "").replace(/\D/g, "") === buscar);
        if (items.length !== 1) {
          const recorte = a.cuitProveedor ? null : datosDeRecorte(total, crudos.length, { que: "proveedores" });
          return {
            status: 200,
            datos: {
              ok: false,
              preparada: false,
              error:
                (items.length ? "Hay más de un proveedor con ese dato: elegí uno y llamá otra vez con su proveedorId." : "No encontré ese proveedor: buscalo y llamá con su proveedorId.") +
                (recorte ? ` ${recorte.aviso}` : ""),
              proveedores: items.map((p) => ({ proveedorId: p.id, nombre: p.nombre, cuit: p.cuit ?? null })),
              ...(recorte ? { recorte } : {}),
            },
          };
        }
        proveedorId = items[0].id;
      }

      const datos = {
        tipo: a.tipo ?? null,
        numero: a.numero ?? null,
        puntoVenta: a.puntoVenta ?? null,
        fecha: a.fecha ?? null,
        cuitProveedor: a.cuitProveedor ?? null,
        total: a.total,
        impuestos: a.impuestos ?? {},
        renglones: a.renglones,
      };
      // Con 'resoluciones' se trabaja sobre la recepción ya preparada: ahí
      // esOtraCompra crearía una tercera.
      const esOtraCompra = a.esOtraCompra === true && !(a.resoluciones ?? []).length;
      const desdeDatos = (extra) =>
        consultar(rutaComprobanteDesdeDatos, "/api/compras-proveedor/comprobantes/desde-datos", {}, {
          metodo: "POST",
          cuerpo: { proveedorId, datos, esOtraCompra, ...extra },
        });

      // ── VERIFICAR SIN ESCRIBIR: que cierre y que no esté cargada ─────
      let r = await desdeDatos({ soloVerificar: true });
      if (r.status !== 200 || !r.datos?.ok) return r;
      const yaEstaba = r.datos.yaEstaba === true;

      // ── "LLEGÓ ALGO SIN PEDIDO" Y LA FACTURA EN ÉL ────────────────────
      if (!yaEstaba) {
        // AUD-57: la misma factura mandada otra vez por el chat (reintento, o
        // dos llamadas a la vez) cae en el MISMO pedido nacido de factura, y
        // no deja un segundo pedido ENVIADO listo para recibir.
        const claves = clavesDelPedidoDelChat({
          usuarioId: ctx?.usuario?.id ?? null,
          clienteId: ctx?.clienteId ?? null,
          herramienta: "preparar_recepcion_factura",
          argumentos: { proveedorId, datos, esOtraCompra },
        });
        const crearElPedido = async (idempotencyKey) => {
          const pedido = await consultar(rutaComprasCrear, "/api/compras-proveedor/crear", {}, {
            metodo: "POST",
            cuerpo: { proveedorId, nacidoDeFactura: true, idempotencyKey },
          });
          if (pedido.status !== 200 || !pedido.datos?.ok) return { respuesta: pedido };
          return { creado: { ...pedido.datos.item, yaCreado: pedido.datos.yaCreado === true } };
        };
        const delTramoAnterior = await pedidoDelTramoAnterior(ctx?.db, { clave: claves.anterior, usuarioId: ctx?.usuario?.id ?? null });
        let paso = delTramoAnterior ? { creado: { ...delTramoAnterior, yaCreado: true } } : await crearElPedido(claves.actual);
        if (paso.respuesta) return paso.respuesta;
        // El intento anterior con estos datos falló y anuló su pedido: éste es
        // un intento nuevo, con su propia clave (la misma para sus reintentos).
        if (paso.creado.yaCreado && paso.creado.estado === "ANULADO") {
          paso = await crearElPedido(`${claves.actual}-tras-${paso.creado.id}`);
          if (paso.respuesta) return paso.respuesta;
        }
        const { creado } = paso;
        if (creado.yaCreado) {
          // Otro intento con estos mismos datos ya creó este pedido: o la
          // factura ya entró en él, o está entrando ahora. Nunca se anula: es
          // el pedido del otro intento.
          const otraVez = await desdeDatos({ soloVerificar: true });
          if (otraVez.status !== 200 || !otraVez.datos?.ok) return otraVez;
          if (otraVez.datos.yaEstaba !== true) {
            return {
              status: 409,
              datos: {
                ok: false,
                error: "Esta misma factura se está preparando en otra llamada que todavía no terminó. Esperá un momento y volvé a llamar con los mismos datos: no se creó otro pedido.",
                pedidoId: creado.id,
              },
            };
          }
          r = otraVez;
        } else {
          const pedidoId = creado.id;
          r = await desdeDatos({ pedidoId });
          if (r.status !== 200 || !r.datos?.ok) {
            // El pedido nació vacío para esta factura: si la factura no entró, no
            // queda un pedido vacío colgando.
            await consultar(rutaComprasAnular, `/api/compras-proveedor/anular/${pedidoId}`, {}, { metodo: "POST", params: { id: String(pedidoId) } });
            return r;
          }
        }
      }
      const { pedidoId } = r.datos;

      // ── LO QUE SE RESUELVE: el elegido por el usuario y el código de barras exacto
      const porRenglon = new Map((r.datos.renglones ?? []).map((x) => [x.renglon, x]));
      const aVincular = new Map();
      for (const x of r.datos.renglones ?? []) {
        const barra = x.candidatos?.find((c) => c.porque === "mismo código de barras");
        if (!x.producto && barra) aVincular.set(x.renglon, barra.productoId);
      }
      for (const res of a.resoluciones ?? []) aVincular.set(res.renglon, res.productoId);

      const errores = [];
      for (const [renglon, productoId] of aVincular) {
        const linea = porRenglon.get(renglon);
        if (!linea) {
          errores.push(`Renglón ${renglon}: no existe en esta factura.`);
          continue;
        }
        if (linea.producto?.productoId === productoId) continue;
        const v = await consultar(rutaComprobanteVincular, "/api/compras-proveedor/comprobantes/vincular", {}, {
          metodo: "POST",
          cuerpo: {
            lineaId: linea.lineaId,
            productoBaseId: productoId,
            pedidoId,
            textoCrudo: linea.descripcion,
            codigoProveedor: a.renglones[renglon - 1]?.codigoProveedor ?? null,
          },
        });
        if (v.status !== 200 || !v.datos?.ok) errores.push(`Renglón ${renglon}: ${v.datos?.error ?? "no se pudo vincular"}`);
      }
      if (aVincular.size) {
        // Releer lo que quedó: la recepción de esta llamada es la última preparada con ese papel.
        r = await desdeDatos({ soloVerificar: true, esOtraCompra: false });
        if (r.status !== 200 || !r.datos?.ok) return r;
      }

      const renglones = r.datos.renglones ?? [];
      const pendientes = renglones.filter((x) => x.pendiente.length);
      // Un surtido no se resuelve eligiendo un producto: se divide.
      const surtidos = renglones.filter((x) => x.surtido === true);
      // El número es el del papel o ninguno: sin número, el identificador es el
      // del pedido del ERP y el número queda null (nunca uno inventado).
      const numeroDelPapel = r.datos.numeroDelPapel ?? null;
      const identificadorInterno = `Pedido #${pedidoId}`;
      const comoQuedo =
        (yaEstaba ? "Era una recepción que ya estaba preparada: se devolvió esa, no se creó otra. " : "Recepción nueva. ") +
        (numeroDelPapel ? `Con el número del papel ${numeroDelPapel}. ` : `Sin número en el papel: queda sin número y se identifica como ${identificadorInterno}. `);
      return {
        status: 200,
        datos: {
          ok: true,
          preparada: true,
          // true: esta factura ya estaba preparada de antes y no se creó otra.
          yaEstaba,
          recepcionNueva: !yaEstaba,
          numero: numeroDelPapel,
          usoNumeroDelPapel: numeroDelPapel != null,
          identificadorInterno,
          recepcion: { pedidoId, comprobanteId: r.datos.comprobanteId },
          link: `${ctx.raizPublica}/modulos/compras-proveedor/${pedidoId}`,
          totales: r.datos.totales,
          renglones,
          pendientes: pendientes.map((x) => ({
            renglon: x.renglon,
            lineaId: x.lineaId,
            descripcion: x.descripcion,
            motivos: x.pendiente,
            candidatos: x.candidatos,
            ...(x.surtido ? { hayQueDividir: true, comoSeResuelve: "dividir_renglon_recepcion, con una parte por variedad" } : {}),
          })),
          ...(errores.length ? { erroresAlResolver: errores } : {}),
          mensaje: comoQuedo + (pendientes.length
            ? `Recepción preparada con ${pendientes.length} renglón(es) por resolver. Mostrale al usuario los pendientes y sus candidatos; podés llamar otra vez con 'resoluciones', o resolverlos en el ERP desde el link. Nada se aplica hasta que el usuario confirme la recepción en el ERP.`
            : "Recepción preparada. El usuario la revisa y la confirma en el ERP desde el link: hasta entonces no se movió stock, costos ni deudas.") +
            (surtidos.length
              ? ` ${surtidos.length === 1 ? "El renglón" : "Los renglones"} ${surtidos.map((x) => x.renglon).join(", ")} ${surtidos.length === 1 ? "es un surtido" : "son surtidos"} de varias variedades: NO lo resuelvas con 'resoluciones'. Preguntale al usuario cuántas unidades vinieron de cada variedad y dividilo con dividir_renglon_recepcion (lineaId y una parte por variedad).`
              : ""),
        },
      };
    },
  },
  {
    nombre: "dividir_renglon_recepcion",
    titulo: "Dividir un renglón de una recepción en varias variedades",
    permiso: "compras.recibir",
    // Volver a dividir reemplaza la división anterior.
    destructiva: true,
    descripcion:
      "Divide UN renglón de una recepción preparada (no confirmada) en varias partes, una por variedad, cuando el papel trae en un solo renglón productos que en el ERP son distintos. " +
      "Ejemplo: el papel dice '84 Skyy saborizados a $8.600, $722.400' y llegaron 36 Skyy Raspberry, 36 Skyy Cosmic y 12 Skyy Jungle: se divide en tres partes. " +
      "Usala cuando preparar_recepcion_factura devuelve un renglón con 'DIVIDIR_SURTIDO' en sus motivos (es un surtido: trae las variedades como candidatos), o cuando el usuario te dice que un renglón trajo varias variedades. " +
      "Preguntale al usuario cuántas UNIDADES vinieron de cada variedad: no lo deduzcas. " +
      "Cada parte va con su productoId y su cantidad EN UNIDADES (botellas, latas, paquetes sueltos; no bultos ni cajas). Las cantidades tienen que sumar exactamente las unidades del renglón. " +
      "El importe de cada parte es opcional: sin importe, cada parte va al precio por unidad del papel y la última absorbe el redondeo. Si el usuario dice importes o precios distintos por variedad, mandalos; tienen que sumar el subtotal del renglón (con la tolerancia de redondeo de la recepción). " +
      "Si algo no cierra, no cambia nada y dice por cuánto no cierra. " +
      "Cada parte pasa por la misma conversión a bultos con el factor de SU producto y la misma decisión de precio que un renglón normal (costo del ERP contra el del papel, el más alto marcado, más de 10 % marcado); el usuario decide al confirmar. " +
      "El renglón del papel no se borra: queda marcado como dividido y la factura sigue cerrando contra el papel. El código del renglón queda anotado como surtido del proveedor: la próxima factura no lo ata a ninguna variedad y lo devuelve para dividir. " +
      "Llamarla otra vez sobre el mismo renglón REEMPLAZA la división anterior entera. Para volver atrás, deshacer_division_renglon. " +
      "NO mueve stock, ni costos, ni deudas: eso pasa recién cuando el usuario confirma la recepción en el ERP, con una entrada de stock por parte. No se puede usar sobre una recepción confirmada.",
    argumentos: {
      lineaId: z.number().int().positive().describe("El 'lineaId' del renglón, como lo devolvió preparar_recepcion_factura en 'renglones'."),
      partes: z
        .array(
          z.object({
            productoId: z.number().int().positive().describe("El producto de esta variedad (de los candidatos del renglón, o el que elija el usuario)."),
            cantidad: z.number().positive().describe("Cuántas UNIDADES de esta variedad vinieron (no bultos)."),
            importe: z.number().positive().optional().describe("Importe de esta parte en pesos, solo si el usuario lo dice. Sin él, va al precio por unidad del papel."),
            precioUnitario: z.number().positive().optional().describe("Precio por UNIDAD de esta parte, solo si el usuario lo dice y no dice el importe."),
          })
        )
        .min(2)
        .max(50)
        .describe("Una parte por variedad, al menos dos, cada una con un producto distinto."),
      localId,
    },
    usaLocal: true,
    ejecutar: async (a, consultar, ctx) => {
      const r = await consultar(rutaDividirRenglon, "/api/compras-proveedor/comprobantes/dividir-renglon", {}, {
        metodo: "POST",
        cuerpo: { lineaId: a.lineaId, partes: a.partes },
      });
      if (r.status !== 200 || !r.datos?.ok) return r;
      const d = r.datos;
      return {
        status: 200,
        datos: {
          ...d,
          link: `${ctx.raizPublica}/modulos/compras-proveedor/${d.pedidoId}`,
          mensaje:
            `${d.reemplazoUnaDivision ? "La división anterior se reemplazó. " : ""}Renglón dividido en ${d.partes.length} partes: ` +
            `suman ${d.suma.unidades} unidades y $${d.suma.importe} contra ${d.renglonDelPapel.cantidadEnUnidades} unidades y $${d.renglonDelPapel.subtotal} del papel. ` +
            "Nada se movió todavía: el usuario confirma la recepción en el ERP.",
        },
      };
    },
  },
  {
    nombre: "deshacer_division_renglon",
    titulo: "Deshacer la división de un renglón de una recepción",
    permiso: "compras.recibir",
    destructiva: true,
    descripcion:
      "Deshace lo que hizo dividir_renglon_recepcion sobre un renglón de una recepción preparada (no confirmada): borra las partes y el renglón del papel vuelve a quedar exactamente como estaba antes de dividirlo, junto con el vínculo de código que la división hubiera dado de baja. " +
      "Usala solo si el usuario quiere volver atrás la división entera; para corregir cantidades o variedades, llamá otra vez a dividir_renglon_recepcion, que reemplaza la división. " +
      "No mueve stock, costos ni deudas. No se puede usar sobre una recepción confirmada.",
    argumentos: {
      lineaId: z.number().int().positive().describe("El 'lineaId' del renglón dividido, o el de cualquiera de sus partes."),
      localId,
    },
    usaLocal: true,
    ejecutar: async (a, consultar) =>
      consultar(rutaDeshacerDivision, "/api/compras-proveedor/comprobantes/dividir-renglon", {}, {
        metodo: "DELETE",
        cuerpo: { lineaId: a.lineaId },
      }),
  },
  {
    nombre: "armar_pedido_deposito",
    titulo: "Armar el pedido de un local al depósito desde una lista",
    permiso: "pedidos.editar",
    // Suma y no pisa: lo que carga queda esperando que el local lo acepte.
    destructiva: false,
    descripcion:
      "Carga una lista de productos en el pedido de un LOCAL al depósito (módulo Pedidos del ERP), por ejemplo '5 9 de oro clásica, 3 9 de oro agridulce'. " +
      "NO ENVÍA EL PEDIDO: lo deja cargado y el usuario lo revisa y lo acepta en el ERP, en Pedidos ('Enviar pedido al depósito'; si el pedido ya estaba enviado, 'Sumar productos' y 'Agregar al pedido'). Hasta que lo acepta, al depósito no le llega nada. Decíselo al usuario y pasale el enlace. " +
      "Si el local ya tiene un pedido sin enviar, los productos se suman a ése. Si tiene uno enviado que el depósito todavía no empezó a preparar, se suman a ese mismo pedido pero quedan esperando que el usuario los acepte. Si el depósito ya lo está preparando, no carga nada y lo dice. " +
      "Mandá un renglón por producto con el TEXTO TAL CUAL lo dijo el usuario (nombre, código de barras o código interno) y la cantidad aparte. " +
      "La cantidad se toma como el − / + de la pantalla de Pedidos para ese producto: en bultos si se pide por bulto (5 de un pack de 10 son 5 PACK x10, 50 unidades), en kilos si se pesa y no tiene pieza (5 de un queso a granel son 5,000 KG), en unidades si no. La respuesta dice cómo se tomó cada una ('comoSeTomo'): mostrásela al usuario. Lo que se pide en kilos acepta hasta dos decimales (3,5 kg); lo demás, solo cantidades enteras. " +
      "Si un texto no da UN producto claro, ese renglón vuelve como PENDIENTE con los candidatos y no se carga: NUNCA elijas entre los candidatos por tu cuenta. Mostrale los candidatos al usuario y, cuando él elija, llamá de nuevo con el productoId en ese renglón, o con excluir: true si no lo quiere. " +
      "Los renglones resueltos se cargan aunque haya pendientes. Se puede volver a mandar la lista entera: un renglón que ya se cargó hace menos de 10 minutos en un pedido que sigue sin preparar no se vuelve a sumar, y vuelve como 'ya cargado'. " +
      "Si un producto ya estaba en el pedido, se suma la cantidad, no se repite el producto.",
    argumentos: {
      renglones: z
        .array(
          z.object({
            texto: z.string().min(1).max(200).describe("El producto tal cual lo dijo el usuario: nombre, código de barras o código interno."),
            cantidad: z.number().positive().describe("La cantidad que dijo el usuario, en la presentación en que la pantalla de Pedidos cuenta ese producto. Entera, salvo lo que se pide en kilos, que acepta hasta dos decimales."),
            productoId: z
              .number()
              .int()
              .positive()
              .optional()
              .describe("Solo para resolver un renglón que volvió pendiente: el productoId del candidato que ELIGIÓ EL USUARIO."),
            excluir: z.boolean().optional().describe("true para dejar afuera un renglón pendiente que el usuario no quiere."),
          })
        )
        .min(1)
        .max(100)
        .describe("Un renglón por producto, en el orden en que los dijo el usuario."),
      localId: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(
          "Id del LOCAL que pide (sale de listar_ubicaciones; nunca el depósito). Obligatorio para un administrador. Un usuario de un local solo puede armar el pedido de su local: sin localId, el suyo."
        ),
    },
    usaLocal: true,
    ejecutar: async (a, consultar, ctx) => {
      const sesion = sesionDelUsuario(ctx.usuario);
      if (!a.localId && sesion.esAdmin) {
        return { status: 400, datos: { ok: false, error: "Falta el localId del local que pide: sacalo de listar_ubicaciones y preguntale al usuario cuál, si no lo dijo." } };
      }
      if ((await ctx.esDeposito()) === true) {
        return { status: 400, datos: { ok: false, error: "El depósito no le hace pedidos al depósito. Pasá el localId del local que pide." } };
      }
      const localDelPedido = a.localId ?? ctx.localId ?? ctx.usuario.localId;
      const huellas = huellasDeLaLista(localDelPedido, a.renglones);

      // ── QUÉ PRODUCTO ES CADA RENGLÓN ──────────────────────────────────────
      const salida = [];
      const aCargar = [];
      for (const [i, r] of a.renglones.entries()) {
        const base = { texto: r.texto, cantidadPedida: r.cantidad };
        if (r.excluir) {
          salida.push({ ...base, estado: "excluido" });
          continue;
        }
        const busqueda = await consultar(rutaPedidosCatalogo, "/api/pedidos/catalogo", { q: r.texto, pageSize: 100 });
        if (busqueda.status !== 200 || !busqueda.datos?.ok) return busqueda;
        const r2 = productoDelRenglon(r, busqueda.datos);
        if (r2.pendiente) {
          salida.push({ ...base, estado: "pendiente", motivo: r2.pendiente, candidatos: r2.candidatos });
          continue;
        }
        if (!cantidadQueLaPantallaCarga(r.cantidad, r2.producto)) {
          salida.push({ ...base, estado: "pendiente", motivo: `${porQueNoSeCarga(r2.producto)} Preguntale al usuario cuánto.`, candidatos: [candidatoDelCatalogo(r2.producto)] });
          continue;
        }
        salida.push({ ...base, estado: "cargado", _producto: r2.producto, _huella: huellas[i] });
        aCargar.push({ productoLocalId: r2.producto.productoLocalId, cantidad: r.cantidad, huella: huellas[i] });
      }

      // ── CARGAR LOS RESUELTOS, CON LA RUTA DEL PEDIDO ──────────────────────
      let carga = null;
      if (aCargar.length) {
        const r = await consultar(rutaPedidosCargarLista, "/api/pedidos/cargar-lista", {}, { metodo: "POST", cuerpo: { renglones: aCargar } });
        if (r.status !== 200 || !r.datos?.ok) return r;
        carga = r.datos;
      }
      const porHuella = new Map((carga?.renglones ?? []).map((c) => [c.huella, c]));

      const renglones = salida.map(({ _producto: p, _huella: h, ...s }) => {
        if (!p) return s;
        const c = porHuella.get(h);
        return {
          ...s,
          estado: c.repetido ? "ya cargado" : "cargado",
          producto: { productoId: p.baseId, nombre: p.nombre },
          cantidad: c.agregado,
          comoSeTomo: comoSeTomoEnPedido(p, c.agregado),
          sumadoAUnoExistente: c.yaEstaba,
          ...(c.yaEstaba ? { yaEstabaEnElPedido: comoSeTomoEnPedido(p, c.antes + c.porAceptarAntes), quedaEnElPedido: comoSeTomoEnPedido(p, c.queda) } : {}),
          ...(c.repetido ? { nota: "Ya se había cargado hace un momento con este mismo renglón: no se volvió a sumar." } : {}),
        };
      });
      const pendientes = renglones.filter((r) => r.estado === "pendiente");
      const cargados = renglones.filter((r) => r.estado === "cargado");
      const yaCargados = renglones.filter((r) => r.estado === "ya cargado");

      const estado = !carga
        ? "no se cargó nada"
        : carga.porAceptar
          ? "sumado al pedido enviado, esperando que lo aceptes"
          : "en armado, esperando que lo aceptes";
      const comoAceptar = !carga
        ? ""
        : carga.porAceptar
          ? "El pedido ya estaba enviado: lo sumado no le llega al depósito hasta que el usuario lo acepte en Pedidos → 'Sumar productos' → 'Agregar al pedido'."
          : "No se envió: el usuario lo revisa y lo acepta en Pedidos con 'Enviar pedido al depósito'. Hasta entonces el depósito no ve nada.";

      return {
        status: 200,
        datos: {
          ok: true,
          pedido: carga?.posId ?? null,
          estado,
          link: `${ctx.raizPublica}/modulos/pedidos`,
          renglones,
          pendientes: pendientes.length,
          mensaje:
            `${cargados.length} ${cargados.length === 1 ? "producto cargado" : "productos cargados"}` +
            (yaCargados.length ? ` ahora; ya ${yaCargados.length === 1 ? "estaba" : "estaban"} de hace un momento y no se ${yaCargados.length === 1 ? "volvió" : "volvieron"} a sumar: ${yaCargados.map((r) => `«${r.texto}»`).join(", ")}` : "") +
            (pendientes.length ? `; faltan ${pendientes.length} por resolver con el usuario (${pendientes.map((p) => `«${p.texto}»`).join(", ")})` : "") +
            `. ${comoAceptar}`.trimEnd(),
        },
      };
    },
  },
  {
    nombre: "preparar_pedido_deposito",
    titulo: "Preparar en el depósito el pedido de un local",
    // El de la ruta que guarda lo preparado (`detalle/editar`).
    permiso: "pos_transferencias.enviar",
    // Pisa lo que el depósito ya había decidido en esos renglones.
    destructiva: true,
    descripcion:
      "Prepara en el DEPÓSITO el pedido que hizo un local (pantalla 'Depósito — preparar pedido' del ERP), renglón por renglón, como los botones de la pantalla: " +
      "'va_completo' (va exactamente lo pedido), 'corregir' (va otra cantidad; un producto que se carga por peso se corrige con 'peso' en kilos), 'no_hay' (no va), " +
      "'reemplazar' (va OTRO producto en lugar del pedido, ej. pidieron Poett Verde y va Poett Rosa) y 'desmarcar' (el renglón vuelve a pendiente; en uno reemplazado, deshace el cambio). " +
      "Identificá el pedido con 'pedido' (su número) o con 'localQuePidio' (id del local, de listar_ubicaciones): se toma su pedido pendiente de preparar, y si tiene más de uno vuelve con la lista y no elige. " +
      "Cada renglón se identifica contra los productos DEL PEDIDO, con el TEXTO tal cual lo dijo el usuario (nombre o código de barras) o con el productoId. Si el texto da más de un renglón, ese vuelve PENDIENTE con los candidatos: NUNCA elijas por tu cuenta; preguntale al usuario y llamá de nuevo con el productoId. " +
      "La cantidad de 'corregir' va ENTERA y en la presentación en que la pantalla muestra ese renglón ('pidio' en la respuesta: '2 PACK x10' se corrige en packs, '3 UNIDAD' en unidades). La respuesta dice cómo la tomó ('va'): mostrásela al usuario. " +
      "El reemplazo se busca con el buscador de la pantalla en el catálogo del depósito: un código de barras exacto es ese producto; un nombre vuelve con los candidatos (aunque sea uno) para que el usuario confirme, y se manda de nuevo con su productoId. Sin cantidad va lo pedido, en la presentación del producto que va. " +
      "Dos depósitos de la empresa (frío y mercadería) pueden armar el mismo pedido: cada uno resuelve sus renglones, y el pedido queda listo cuando no queda ninguno sin definir. " +
      "NO ENVÍA EL PEDIDO y no mueve stock: cuando el detalle dice listoParaEnviar, el usuario toca 'Enviar al local' en el ERP, desde el enlace. Decíselo. " +
      "Volver a mandar lo mismo no cambia nada (la acción vuelve como 'ya estaba así'). " +
      "CIRCUITO: antes, consultá el pedido con consultar_pedidos_deposito y usá el 'productoId' de cada renglón tal cual; al terminar, esta herramienta devuelve en 'acciones' qué pasó con cada renglón pedido y en 'detalle' el pedido entero con la MISMA forma que consultar_pedidos_deposito (estado de cada renglón, totales, porcentaje y si está listo).",
    argumentos: {
      pedido: z.number().int().positive().optional().describe("Número del pedido (el de la pantalla, 'Pedido #123')."),
      localQuePidio: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("Sin número de pedido: el id del LOCAL que hizo el pedido (sale de listar_ubicaciones). Se toma su pedido pendiente de preparar."),
      renglones: z
        .array(
          z.object({
            texto: z.string().min(1).max(200).optional().describe("El producto del pedido tal cual lo dijo el usuario: nombre o código de barras."),
            productoId: z.number().int().positive().optional().describe("El productoId del renglón (de los candidatos, o del pedido)."),
            accion: z.enum(["va_completo", "corregir", "no_hay", "reemplazar", "desmarcar"]),
            cantidad: z
              .number()
              .min(0)
              .optional()
              .describe("Con 'corregir': cuánto va, entero, en la presentación del renglón. Con 'reemplazar': cuánto va del otro producto (opcional; sin ella, lo pedido)."),
            peso: z.number().positive().optional().describe("Con 'corregir' o 'reemplazar' de un producto que se carga por peso: los kilos, hasta tres decimales."),
            reemplazo: z
              .object({
                texto: z.string().min(1).max(200).describe("El producto que va, tal cual lo dijo el usuario: nombre o código de barras."),
                productoId: z.number().int().positive().optional().describe("Solo para confirmar un candidato: el productoId que eligió el usuario."),
              })
              .optional()
              .describe("Con 'reemplazar': el producto que va en lugar del pedido."),
          })
        )
        .min(1)
        .max(200)
        .describe("Un renglón por producto del pedido, en el orden en que los dijo el usuario."),
    },
    usaLocal: false,
    ejecutar: async (a, consultar, ctx) => {
      // ── QUIÉN PREPARA: la misma pregunta que la pantalla ────────────────
      const opciones = await consultar(rutaPrepararOpciones, "/api/pos-transferencias/opciones");
      if (opciones.status !== 200 || !opciones.datos?.ok) return opciones;
      const modo = opciones.datos.modo;
      if (modo !== "deposito" && modo !== "admin") {
        return { status: 403, datos: { ok: false, error: "Preparar un pedido es del depósito: tu usuario no es de un depósito." } };
      }

      // ── QUÉ PEDIDO ──────────────────────────────────────────────────────
      let posId = a.pedido ?? null;
      if (!posId) {
        if (!a.localQuePidio) return { status: 400, datos: { ok: false, error: "Falta el número de pedido o el localQuePidio." } };
        const sol = await consultar(rutaPrepararSolicitados, "/api/pos-transferencias/solicitados");
        if (sol.status !== 200 || !sol.datos?.ok) return sol;
        const elegido = pedidoPendienteDelLocal(sol.datos.items, a.localQuePidio);
        if (!elegido.posId) return elegido.respuesta;
        posId = elegido.posId;
      }
      const leer = () => consultar(rutaPrepararDetalle, "/api/pos-transferencias/detalle", { posId });
      const leido = await leer();
      if (leido.status !== 200 || !leido.datos?.ok) return leido;
      const encabezado = leido.datos.item.encabezado;
      if (encabezado.estado !== "Solicitado") {
        return { status: 409, datos: { ok: false, error: `El pedido #${posId} no está para preparar (está ${encabezado.estado}).` } };
      }
      // El depósito que busca el reemplazo, como la hoja: el propio; el admin, el del pedido.
      const depositoId = modo === "deposito" ? opciones.datos.origen?.id : encabezado.origenId;
      let lineas = leido.datos.item.detalles ?? [];

      // ── CADA RENGLÓN, CON EL BOTÓN DE LA PANTALLA ───────────────────────
      const salida = [];
      for (const r of a.renglones) {
        const base = { texto: r.texto ?? null, ...(r.productoId ? { productoIdPedido: r.productoId } : {}), accion: r.accion };
        const cual = renglonDelPedido(r, lineas);
        if (cual.pendiente) {
          salida.push({ ...base, estado: "pendiente", motivo: cual.pendiente, candidatos: cual.candidatos });
          continue;
        }
        const linea = cual.linea;
        let decision;
        if (r.accion === ACCION_PREPARAR.REEMPLAZAR) {
          if (!r.reemplazo?.texto) {
            decision = { pendiente: "Falta el producto que va: 'reemplazo' con su texto." };
          } else {
            const b = await consultar(rutaPrepararBuscar, "/api/pos-transferencias/buscarProductos", { q: r.reemplazo.texto, origenId: depositoId });
            if (b.status !== 200 || !b.datos?.ok) return b;
            decision = cuerpoDelReemplazo(linea, { texto: r.reemplazo.texto, productoId: r.reemplazo.productoId, cantidad: r.cantidad, peso: r.peso }, b.datos.items ?? [], { coincidencias: b.datos.coincidencias });
          }
        } else {
          decision = cuerpoDeLaAccion(linea, r);
        }
        if (decision.pendiente) {
          salida.push({ ...base, estado: "pendiente", producto: { productoId: linea.baseId, nombre: linea.productoNombre }, motivo: decision.pendiente, ...(decision.candidatos ? { candidatos: decision.candidatos } : {}) });
          continue;
        }
        if (decision.nada || yaQuedaAsi(linea, decision.cuerpo)) {
          salida.push({ ...base, estado: "ya estaba así", _detalleId: linea.detalleId });
          continue;
        }
        const g = await consultar(rutaPrepararEditar, "/api/pos-transferencias/detalle/editar", {}, { metodo: "POST", cuerpo: { detalleId: linea.detalleId, ...decision.cuerpo } });
        if (g.status !== 200 || !g.datos?.ok) {
          salida.push({ ...base, estado: "error", producto: { productoId: linea.baseId, nombre: linea.productoNombre }, motivo: g.datos?.error ?? `No se pudo guardar (${g.status}).` });
          continue;
        }
        // Lo que sigue en esta misma llamada ve el renglón como quedó.
        lineas = lineas.map((l) => (l.detalleId === linea.detalleId ? { ...l, ...g.datos.item, modoEnvio: l.modoEnvio } : l));
        salida.push({ ...base, estado: "hecho", ...(decision.esElMismo ? { nota: "Es el mismo producto que pidieron: queda como va completo." } : {}), _detalleId: linea.detalleId });
      }

      // ── CÓMO QUEDÓ EL PEDIDO, LEÍDO DE NUEVO ────────────────────────────
      const final = await leer();
      if (final.status !== 200 || !final.datos?.ok) return final;
      // El estado del pedido va con la forma de consultar_pedidos_deposito (`detalleDelPedido`).
      const detalle = detalleDelPedido(final.datos.item, { origen: ctx.raizPublica });
      const porDetalle = new Map((final.datos.item.detalles ?? []).map((l) => [l.detalleId, l]));
      const acciones = salida.map(({ _detalleId, ...s }) => (_detalleId ? { ...s, renglon: renglonDelDetalle(porDetalle.get(_detalleId)) } : s));
      const sinResolver = acciones.filter((x) => x.estado === "pendiente" || x.estado === "error");
      return {
        status: 200,
        datos: {
          ok: true,
          acciones,
          detalle,
          mensaje:
            `Pedido #${posId} de ${detalle.local ?? "el local"}: ` +
            (sinResolver.length ? `${sinResolver.length} renglón(es) sin resolver acá (mostrale al usuario el motivo y los candidatos). ` : "") +
            (detalle.listoParaEnviar
              ? "No queda nada sin definir: está listo para 'Enviar al local', que lo toca el usuario en el ERP desde el enlace. No se envió ni se movió stock."
              : `Quedan ${detalle.totales.pendientes} renglón(es) sin definir. No se envió ni se movió stock.`),
        },
      };
    },
  },
  {
    nombre: "armar_carrito_pos",
    titulo: "Dejar una venta en espera en el POS de una ubicación",
    // Lo que exige el POS: quien puede vender en esa caja.
    permiso: "pos.usar",
    // Crea y no pisa: la venta en espera la retoma o la descarta una caja.
    destructiva: false,
    descripcion:
      "Arma un carrito del POS Ventas de una ubicación y lo deja como VENTA EN ESPERA, por ejemplo '3 coca 2,25, 1 kilo de queso cremoso, a nombre de Juan Pérez'. " +
      "NO COBRA NI VENDE: no mueve stock, caja ni cuenta corriente, no genera transferencia y no tiene ticket. La retoma una caja de esa ubicación (en el POS, el botón 'En espera' de arriba → la venta → 'Retomar en esta caja') y se cobra como cualquier venta; los precios se vuelven a tomar del POS al retomarla. Decíselo al usuario. " +
      "Mandá un renglón por producto con el TEXTO TAL CUAL lo dijo el usuario (nombre o código de barras) y la cantidad aparte. Los productos se buscan con el buscador del POS de esa ubicación. " +
      "La cantidad es la del carrito del POS de esa ubicación: en un local, unidades (5 son 5 UNIDAD); si se pesa, kilos con hasta tres decimales (1,25 son 1,250 KG); en el depósito, la presentación en que vende ese producto. La respuesta dice cómo se tomó cada una ('comoSeTomo'): mostrásela al usuario. " +
      "Si un texto no da UN producto claro, o la cantidad no la carga el POS, ese renglón vuelve PENDIENTE con los candidatos y NO SE CREA NADA: NUNCA elijas entre los candidatos por tu cuenta. Mostrale los candidatos al usuario y, cuando él elija, llamá de nuevo con la lista entera y el productoId en ese renglón, o con excluir: true si no lo quiere. " +
      "EL CLIENTE: si el usuario nombra a quién es la venta —una persona, un comercio o uno de los LOCALES PROPIOS (por ejemplo 'para mini el 7')—, mandalo SIEMPRE en el campo cliente, tal cual lo dijo: se busca como en 'Elegir cliente' del POS (nombre, documento, teléfono, email, y para un local propio también el nombre del local) y queda guardado en la venta en espera, así la caja la retoma con ese cliente. Solo si el usuario no nombra a nadie va sin cliente (el que pone el POS por defecto). Para cambiarle el cliente o los productos a una venta en espera YA CREADA, no llames a esta de nuevo: usá editar_venta_en_espera. Si el texto del cliente da más de uno o ninguno, vuelve con los candidatos y no crea nada: preguntale al usuario y llamá de nuevo con clienteId. " +
      "El mismo producto dos veces se suma en un renglón. Mandar la misma lista para la misma ubicación y cliente dentro de 10 minutos no crea otra: devuelve la que ya estaba.",
    argumentos: {
      localId: z.number().int().positive().describe("Id de la ubicación cuyo POS va a retomar la venta (sale de listar_ubicaciones)."),
      cliente: z
        .string()
        .min(2)
        .max(120)
        .optional()
        .describe(
          "A quién es la venta, tal cual lo dijo el usuario: nombre, documento, teléfono o email del cliente, o el nombre de uno de los locales propios (ej. 'mini el 7'). Si el usuario nombró un cliente o un local, va acá siempre; si no nombró a nadie, no lo mandes."
        ),
      clienteId: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("Solo para resolver un cliente que volvió con candidatos: el clienteId que ELIGIÓ EL USUARIO."),
      renglones: z
        .array(
          z.object({
            texto: z.string().min(1).max(200).describe("El producto tal cual lo dijo el usuario: nombre o código de barras."),
            cantidad: z.number().positive().describe("La cantidad, como la cuenta el carrito del POS de esa ubicación (en un local, unidades; si se pesa, kilos)."),
            productoId: z
              .number()
              .int()
              .positive()
              .optional()
              .describe("Solo para resolver un renglón que volvió pendiente: el productoId del candidato que ELIGIÓ EL USUARIO."),
            excluir: z.boolean().optional().describe("true para dejar afuera un renglón pendiente que el usuario no quiere."),
          })
        )
        .min(1)
        .max(100)
        .describe("Un renglón por producto, en el orden en que los dijo el usuario."),
    },
    usaLocal: true,
    ejecutar: async (a, consultar, ctx) => {
      const local = (await ctx.enUbicacion(a.localId))?.nombre ?? `la ubicación ${a.localId}`;

      // ── EL CLIENTE, CON EL BUSCADOR DEL POS ──────────────────────────────
      let cliente = null;
      if (a.clienteId || a.cliente) {
        const c = await clienteDelBuscadorDelPos(consultar, a);
        if (c.respuesta) return c.respuesta;
        if (c.pendiente) {
          return {
            status: 200,
            datos: {
              ok: true,
              ventaEnEspera: null,
              ubicacion: local,
              clientePendiente: c.pendiente,
              mensaje: `No se creó nada: ${c.pendiente.motivo}`,
            },
          };
        }
        cliente = c.cliente;
      }

      // ── QUÉ PRODUCTO ES CADA RENGLÓN, CON EL BUSCADOR DE LA CAJA ─────────
      const r = await renglonesDelBuscadorDelPos(consultar, a.renglones, { clienteId: cliente?.id, local, db: ctx.db, localId: a.localId });
      if (r.respuesta) return r.respuesta;
      const salida = r.salida;

      const pendientes = salida.filter((s) => s.estado === "pendiente");
      const resueltos = salida.filter((s) => s.estado === "listo");
      const sinGuion = (s) => Object.fromEntries(Object.entries(s).filter(([k]) => !k.startsWith("_")));

      if (pendientes.length) {
        return {
          status: 200,
          datos: {
            ok: true,
            ventaEnEspera: null,
            ubicacion: local,
            cliente: cliente?.nombre ? { clienteId: cliente.id, nombre: cliente.nombre } : null,
            renglones: salida.map(sinGuion),
            pendientes: pendientes.length,
            mensaje:
              `No se creó nada: faltan ${pendientes.length} renglón(es) por resolver con el usuario (${pendientes.map((x) => `«${x.texto}»`).join(", ")}). ` +
              "Mostrale los motivos y los candidatos, y llamá de nuevo con la lista entera y lo que elija.",
          },
        };
      }
      if (!resueltos.length) {
        return { status: 400, datos: { ok: false, error: "No quedó ningún producto para la venta en espera: todos los renglones están excluidos." } };
      }

      // ── CREARLA, CON LA RUTA DE LA VENTA EN ESPERA ───────────────────────
      const creada = await consultar(rutaVentaEnEsperaCrear, "/api/pos-ventas/en-espera", {}, {
        metodo: "POST",
        cuerpo: {
          localId: a.localId,
          clienteId: cliente?.id ?? null,
          renglones: resueltos.map((s) => ({ productoLocalId: s._producto.productoLocalId, cantidad: s.cantidad })),
        },
      });
      if (creada.status !== 200 || !creada.datos?.ok) return creada;
      const venta = creada.datos.venta;

      return {
        status: 200,
        datos: {
          ok: true,
          ventaEnEspera: venta.id,
          ubicacion: venta.local,
          cliente: venta.cliente ? { clienteId: venta.cliente.id, nombre: venta.cliente.nombre } : null,
          comoRetomarla: `Abrí el POS de ${venta.local} y tocá En espera.`,
          // Por renglón de la venta (el mismo producto dicho dos veces, sumado),
          // con el precio y el subtotal que el POS le pone ahora.
          renglones: venta.renglones.map((x) => ({
            producto: { productoId: x.productoId, nombre: x.producto },
            cantidad: x.cantidad,
            comoSeTomo: x.comoSeTomo,
            precio: x.precio,
            subtotal: x.subtotal,
          })),
          total: venta.total,
          // Cómo se tomó cada renglón de lo que dijo el usuario.
          lista: salida.map((s) => (s.estado === "listo" ? { texto: s.texto, estado: "cargado", producto: s.producto, cantidad: s.cantidad, comoSeTomo: s.comoSeTomo } : sinGuion(s))),
          pendientes: 0,
          ...(creada.datos.repetida ? { nota: "Esta misma lista ya se había dejado en espera hace un momento: no se creó otra." } : {}),
          mensaje:
            `Venta en espera #${venta.id} en ${venta.local}` +
            (venta.cliente ? ` a nombre de ${venta.cliente.nombre}` : "") +
            `: ${venta.productos} producto(s), $${venta.total} con los precios de ahora. Abrí el POS de ${venta.local} y tocá En espera. No se cobró ni se movió stock.`,
        },
      };
    },
  },
  {
    nombre: "editar_venta_en_espera",
    titulo: "Editar una venta en espera del POS",
    // Lo mismo que crearla: quien puede vender en esa caja.
    permiso: "pos.usar",
    // Cambia lo que está, pero no cobra ni mueve nada, y la caja la vuelve a ver antes de retomarla.
    destructiva: false,
    descripcion:
      "Cambia una venta en espera del POS de una ubicación (las que deja armar_carrito_pos), identificada por su número. Combinable en una llamada: " +
      "asignar, cambiar o quitar el CLIENTE; AGREGAR productos; QUITAR productos; CAMBIAR la cantidad de un producto. Se aplica todo o nada, y la venta conserva su número. " +
      "NO COBRA NI VENDE: no mueve stock, caja ni cuenta corriente y no genera transferencia. Los precios no se guardan: el POS los vuelve a tomar al retomarla. " +
      "ANTES: consultá la venta con consultar_venta_en_espera y mandá su 'version' tal cual. Si la venta cambió desde esa versión (la editó otro, o una caja la retomó), se rechaza sin cambiar nada: volvé a consultarla y mostrale al usuario cómo quedó. " +
      "EL CLIENTE se busca como en 'Elegir cliente' del POS (nombre, documento, teléfono, email, o el nombre de uno de los locales propios): mandalo tal cual lo dijo el usuario en 'cliente'; quitarCliente: true lo saca. " +
      "AGREGAR usa el buscador del POS de esa ubicación, como armar_carrito_pos: el texto tal cual y la cantidad aparte; el mismo producto otra vez suma. " +
      "QUITAR y CAMBIAR se refieren a un producto que YA está en la venta: por su productoId (el de la consulta) o por su nombre. " +
      "Las cantidades son las del carrito del POS de esa ubicación: en un local, unidades; si se pesa, kilos con hasta tres decimales; en el depósito, la presentación en que vende ese producto (la consulta dice cómo se toma cada una en 'comoSeTomo'). " +
      "Si el cliente, un producto o el número de la venta no dan UNO claro, vuelve con los candidatos y NO CAMBIA NADA: NUNCA elijas por tu cuenta. Preguntale al usuario y llamá de nuevo con el clienteId o el productoId que elija.",
    argumentos: {
      localId: z.number().int().positive().describe("Id de la ubicación de la venta en espera (sale de listar_ubicaciones)."),
      venta: z.number().int().positive().optional().describe("Número de la venta en espera. Si no lo sabés, sin él vuelve con las de la ubicación para preguntar."),
      version: z.number().int().positive().describe("La 'version' que devolvió consultar_venta_en_espera, tal cual."),
      cliente: z.string().min(2).max(120).optional().describe("El cliente nuevo, tal cual lo dijo el usuario: nombre, documento, teléfono, email, o el nombre de un local propio."),
      clienteId: z.number().int().positive().optional().describe("Solo para resolver un cliente que volvió con candidatos: el clienteId que ELIGIÓ EL USUARIO."),
      quitarCliente: z.boolean().optional().describe("true para dejar la venta sin cliente (el que pone el POS por defecto)."),
      agregar: z
        .array(
          z.object({
            texto: z.string().min(1).max(200).describe("El producto tal cual lo dijo el usuario: nombre o código de barras."),
            cantidad: z.number().positive().describe("La cantidad, como la cuenta el carrito del POS de esa ubicación."),
            productoId: z.number().int().positive().optional().describe("Solo para resolver uno que volvió pendiente: el productoId que ELIGIÓ EL USUARIO."),
          })
        )
        .max(100)
        .optional()
        .describe("Productos para sumar a la venta."),
      quitar: z
        .array(
          z.object({
            productoId: z.number().int().positive().optional().describe("El productoId del renglón, como lo devolvió la consulta."),
            texto: z.string().min(1).max(200).optional().describe("O el nombre del producto como figura en la venta."),
          })
        )
        .max(100)
        .optional()
        .describe("Productos de la venta para sacar."),
      cambiar: z
        .array(
          z.object({
            productoId: z.number().int().positive().optional().describe("El productoId del renglón, como lo devolvió la consulta."),
            texto: z.string().min(1).max(200).optional().describe("O el nombre del producto como figura en la venta."),
            cantidad: z.number().positive().describe("La cantidad nueva, como la cuenta el carrito del POS de esa ubicación."),
          })
        )
        .max(100)
        .optional()
        .describe("Productos de la venta a los que se les cambia la cantidad."),
    },
    usaLocal: true,
    ejecutar: async (a, consultar, ctx) => {
      // ── LA VENTA, COMO LA VE LA HOJA DEL POS ─────────────────────────────
      const lista = await consultar(rutaVentasEnEsperaLeer, "/api/pos-ventas/en-espera");
      if (lista.status !== 200 || !lista.datos?.ok) return lista;
      const local = lista.datos.local;
      const p = ventaPedida(lista.datos.items, a.venta, { local });
      if (!p.venta) return p;
      const venta = p.venta;
      if (venta.version !== a.version) {
        return { status: 409, datos: { ok: false, error: ERROR_VENTA_CAMBIO, venta: ventaEnDetalle(venta) } };
      }
      const sinCambios = !a.cliente && !a.clienteId && !a.quitarCliente && !a.agregar?.length && !a.quitar?.length && !a.cambiar?.length;
      if (sinCambios) return { status: 400, datos: { ok: false, error: "No se pidió ningún cambio: cliente, agregar, quitar o cambiar." } };

      const pendientes = {};
      const noSeCambio = (motivo) => ({
        status: 200,
        datos: { ok: true, editada: false, venta: ventaEnDetalle(venta), ...pendientes, mensaje: `No se cambió nada: ${motivo} Preguntale al usuario y llamá de nuevo.` },
      });

      // ── EL CLIENTE ───────────────────────────────────────────────────────
      let clienteId = venta.cliente?.id ?? null;
      const cambiaCliente = Boolean(a.quitarCliente || a.cliente || a.clienteId);
      if (a.quitarCliente) clienteId = null;
      else if (a.cliente || a.clienteId) {
        const c = await clienteDelBuscadorDelPos(consultar, a);
        if (c.respuesta) return c.respuesta;
        if (c.pendiente) pendientes.clientePendiente = c.pendiente;
        else clienteId = c.cliente.id;
      }

      // ── QUITAR Y CAMBIAR: un producto que ya está en la venta ────────────
      const quitar = [];
      const cambiar = [];
      const renglonesPendientes = [];
      for (const q of a.quitar ?? []) {
        const r = renglonDeLaVenta(q, venta.renglones);
        if (r.pendiente) renglonesPendientes.push({ accion: "quitar", ...q, motivo: r.pendiente, candidatos: r.candidatos });
        else quitar.push(r.renglon.productoLocalId);
      }
      for (const c of a.cambiar ?? []) {
        const r = renglonDeLaVenta(c, venta.renglones);
        if (r.pendiente) renglonesPendientes.push({ accion: "cambiar", ...c, motivo: r.pendiente, candidatos: r.candidatos });
        else cambiar.push({ productoLocalId: r.renglon.productoLocalId, cantidad: c.cantidad });
      }

      // ── AGREGAR: el buscador del POS, con los precios del cliente que queda ─
      const agregados = await renglonesDelBuscadorDelPos(consultar, a.agregar ?? [], { clienteId, local, db: ctx.db, localId: a.localId });
      if (agregados.respuesta) return agregados.respuesta;
      for (const s of agregados.salida.filter((x) => x.estado === "pendiente")) {
        renglonesPendientes.push({ accion: "agregar", texto: s.texto, cantidad: s.cantidadPedida, motivo: s.motivo, candidatos: s.candidatos });
      }
      if (renglonesPendientes.length) pendientes.renglonesPendientes = renglonesPendientes;
      if (pendientes.clientePendiente || renglonesPendientes.length) {
        const motivos = [pendientes.clientePendiente?.motivo, ...renglonesPendientes.map((x) => x.motivo)].filter(Boolean);
        return noSeCambio(motivos.join(" "));
      }

      // ── CÓMO QUEDA, Y GUARDARLA CON LA RUTA DE LA VENTA EN ESPERA ────────
      const actuales = venta.renglones.map((r) => ({ productoLocalId: r.productoLocalId, cantidad: r.cantidad }));
      const agregar = agregados.salida.filter((x) => x.estado === "listo").map((s) => ({ productoLocalId: s._producto.productoLocalId, cantidad: s.cantidad }));
      const renglones = renglonesEditados(actuales, { quitar, cambiar, agregar });
      if (!renglones.length) {
        return {
          status: 400,
          datos: { ok: false, error: "Así la venta quedaría sin productos. Para sacarla entera, se descarta desde el POS (En espera → la venta → Descartar)." },
        };
      }
      const e = await consultar(rutaVentaEnEsperaEditar, `/api/pos-ventas/en-espera/${venta.id}`, {}, {
        metodo: "PATCH",
        cuerpo: { localId: a.localId, version: a.version, renglones, ...(cambiaCliente ? { clienteId } : {}) },
        params: { id: String(venta.id) },
      });
      if (e.status !== 200 || !e.datos?.ok) return e;
      const editada = ventaEnDetalle(e.datos.venta);
      return {
        status: 200,
        datos: {
          ok: true,
          editada: true,
          venta: editada,
          cambios: e.datos.cambios,
          mensaje:
            `Venta en espera #${editada.numero} en ${editada.ubicacion} editada` +
            (editada.cliente?.nombre ? `, a nombre de ${editada.cliente.nombre}` : ", sin cliente") +
            `: ${editada.productos} producto(s), $${editada.total} con los precios de ahora (versión ${editada.version}). Sigue en espera en el POS. No se cobró ni se movió stock.`,
        },
      };
    },
  },

  // ── CONTAR STOCK POR DICTADO, EN EL CONTROL DE STOCK ───────────────────
  //
  // Lo que hace la pantalla "Control de stock" (`components/stock_locales/
  // control/`) con sus mismas rutas: el buscador es el de la pantalla
  // (`/api/stock_locales/listar?control=`), abrir es "Empezar control"
  // (`control/abrir`) y aceptar es el "Aceptar" de la tarjeta (`control/conteos`,
  // `fijarTotal`): mide contra el stock vivo de ese instante y deja el stock en
  // lo contado. Nada se acepta solo: primero previsualiza y devuelve un
  // confirmacionId; con el mismo pedido y ese id, acepta. "Terminar control"
  // no está acá: queda en la pantalla.
  {
    nombre: "contar_stock",
    titulo: "Contar stock en el Control de stock",
    permiso: PERMISO_CONTAR_CONTROL,
    // Corrige el stock en el momento.
    destructiva: true,
    descripcion:
      "Cuenta stock por dictado dentro del CONTROL DE STOCK de una ubicación (menú Stock → Control de stock del ERP). Hay un solo control abierto por ubicación, compartido entre los celulares: los conteos entran ahí. Si no hay ninguno abierto, al confirmar se abre uno, como 'Empezar control' de la pantalla, y la respuesta lo dice. " +
      "DOS PASOS, como las masivas: SIN confirmacionId SOLO PREVISUALIZA y no escribe nada: por producto, el stock del sistema ahora, lo contado y la diferencia, y un confirmacionId que vence a los 10 minutos. Mostraselo al usuario; si está de acuerdo, llamá de nuevo con los MISMOS renglones y ese confirmacionId: cada conteo se acepta como 'Aceptar' en la pantalla, el producto pasa a Contados y el stock queda en lo contado. " +
      "La diferencia (sobran/faltan) se mide contra el stock del sistema EN EL MOMENTO DE CONTAR, no contra el de la apertura: lo que se vendió antes no aparece como faltante. " +
      "Cada producto se busca con el buscador de la pantalla (el de la caja), con el TEXTO tal cual lo dijo el usuario: nombre o código de barras; un código de barras es SOLO ese producto. Si un texto no da UNO claro, vuelve PENDIENTE con los candidatos: NUNCA elijas por tu cuenta; preguntale al usuario y llamá de nuevo con su productoId, o con excluir: true para dejarlo afuera. Se confirma solo lo resuelto. " +
      "CÓMO SE DICTA, como en la tarjeta de la pantalla: en el DEPÓSITO, un pack o un cajón se cuenta en 'bultos' + 'sueltas'; lo que se pesa, en 'kg'; lo demás, en 'cantidad' (en un local siempre una cantidad, o kg si se pesa). Si la forma no es la del producto, el renglón vuelve pendiente diciendo cómo se cuenta. Cajas o bultos para un producto SIN pack no se interpretan: el renglón vuelve rechazado ('no tiene pack') y no se aplica nada del pedido hasta corregirlo. " +
      "Un producto que ya estaba contado en este control dice 'ya contado: …' y confirmar lo REEMPLAZA, como volver a contarlo en la pantalla. " +
      "LÍMITES: cada renglón puede traer además minimo y/o maximo (en el depósito bultos + sueltas, en un local cantidad), con las reglas de configurar_limites_stock; o traer SOLO límites, sin cantidad (entonces no cuenta ni abre control). La previsualización los muestra con antes y después; si alguno se rechaza (por ejemplo, máximo menor que el mínimo) no se aplica nada del pedido. Al confirmar se aplican primero, todos juntos, y la respuesta trae operacionLimites: se deshacen con deshacer_limites_stock, porque deshacer_conteo no los toca. " +
      "Contar en el control exige saber quién cuenta: la pantalla pide el PIN del operario, y desde el chat solo pueden un administrador o el dueño en su propio local. Terminar el control es otra herramienta: finalizar_control_stock.",
    argumentos: {
      localId: z.number().int().positive().describe("Id del local o depósito donde se cuenta (sale de listar_ubicaciones)."),
      renglones: z
        .array(
          z.object({
            texto: z.string().min(1).max(200).describe("El producto tal cual lo dijo el usuario: nombre o código de barras."),
            cantidad: z.number().min(0).optional().describe("Lo contado, para un producto que se cuenta en una cantidad (en un local, unidades)."),
            bultos: z.number().int().min(0).optional().describe("En el DEPÓSITO, para un pack o un cajón: los bultos cerrados contados."),
            sueltas: z.number().int().min(0).optional().describe("En el DEPÓSITO, para un pack o un cajón: las unidades sueltas contadas."),
            kg: z.number().min(0).optional().describe("Para lo que se pesa: los kilos contados, hasta tres decimales."),
            minimo: limiteDeStock.optional().describe("Opcional: el stock MÍNIMO de este producto, con las reglas de configurar_limites_stock."),
            maximo: limiteDeStock.optional().describe("Opcional: el stock MÁXIMO de este producto, con las reglas de configurar_limites_stock."),
            productoId: z.number().int().positive().optional().describe("Solo para resolver uno que volvió pendiente: el productoId que ELIGIÓ EL USUARIO."),
            excluir: z.boolean().optional().describe("true para dejar afuera un renglón que volvió pendiente."),
          })
        )
        .min(1)
        .max(200)
        .describe("Un renglón por producto, en el orden en que los dijo el usuario: la cantidad contada, sus límites, o las dos cosas."),
      motivo: z.string().min(1).max(300).optional().describe("Por qué se cambian los límites, si el usuario lo dice. Si la empresa exige motivo para los límites, es obligatorio cuando algún renglón trae minimo o maximo."),
      confirmacionId,
    },
    usaLocal: true,
    ejecutar: async (a, consultar, ctx) => {
      // ── QUIÉN CUENTA: la regla de `quienEs` de la pantalla ──────────────
      // Sin PIN de operario —el chat no tiene— cuenta la cuenta solo si puede
      // trabajar sin operador: admin, o dueño en su local.
      const sesion = sesionDelUsuario(ctx.usuario);
      if (!puedeOperarSinOperador(sesion, { localId: ctx.localId })) {
        return {
          status: 403,
          datos: {
            ok: false,
            error:
              "Contar en el Control de stock exige saber quién cuenta: en la pantalla se cuenta con el PIN del operario, y desde el chat solo pueden un administrador o el dueño en su propio local.",
          },
        };
      }

      // ── EL CONTROL, como lo lee la pantalla al entrar ───────────────────
      const estado = await consultar(rutaControlEstado, "/api/stock_locales/control");
      if (estado.status !== 200 || !estado.datos?.ok) return estado;
      const ubicacion = estado.datos.local;
      const esDeposito = ubicacion?.es_deposito === true;
      const control = estado.datos.control;
      // Si no hay control abierto y hay algo que contar, se mira más abajo
      // quién puede empezarlo: un pedido de solo límites no lo necesita.

      // ── CADA RENGLÓN, con el buscador de la pantalla ────────────────────
      const salida = [];
      for (const r of a.renglones) {
        const base = { texto: r.texto };
        if (r.excluir) {
          salida.push({ ...base, estado: "excluido" });
          continue;
        }
        const b = await buscarEnElControl((page) => consultar(rutaStockListar, "/api/stock_locales/listar", { q: r.texto, control: FILTRO_CONTROL.TODOS, page }), r);
        if (b.respuesta) return b.respuesta;
        const p = productoDelControl(r, b.items, { esDeposito, local: ubicacion?.nombre, total: b.total });
        if (p.pendiente) {
          salida.push({ ...base, estado: "pendiente", motivo: p.pendiente, candidatos: p.candidatos });
          continue;
        }
        // Límites con el conteo (2026-12-09): un renglón puede traer solo
        // límites, solo la cantidad, o las dos cosas.
        const limites = r.minimo !== undefined || r.maximo !== undefined ? { productoId: p.producto.baseId, minimo: r.minimo, maximo: r.maximo } : null;
        if (!tieneCantidad(r) && limites) {
          salida.push({ ...base, estado: "listo", soloLimites: true, productoLocalId: p.producto.id, _limites: limites, producto: { productoId: p.producto.baseId, nombre: p.producto.nombre, codigoBarra: p.producto.codigoBarra || null } });
          continue;
        }
        const t = totalDelRenglon(r, p.producto, esDeposito);
        if (!t.ok) {
          // Bultos para un producto sin pack: no es un pendiente que se saltea,
          // frena el pedido entero hasta que se corrija.
          salida.push(t.sinPack ? { ...base, estado: "rechazado", motivo: t.motivo, producto: { productoId: p.producto.baseId, nombre: p.producto.nombre } } : { ...base, estado: "pendiente", motivo: t.motivo, candidatos: [] });
          continue;
        }
        salida.push({ ...base, estado: "listo", productoLocalId: p.producto.id, total: t.total, _casilleros: t.casilleros, _limites: limites, ...renglonDeLaPrevia(p.producto, t.total, t.casilleros) });
      }
      // Dos renglones del mismo producto se contradicen: la pantalla tiene un
      // solo total por producto. No se elige cuál vale.
      const vistos = new Map();
      for (const s of salida.filter((x) => x.estado === "listo")) {
        if (vistos.has(s.productoLocalId)) {
          const primero = vistos.get(s.productoLocalId);
          for (const x of [primero, s]) {
            x.estado = "pendiente";
            x.motivo = `«${s.producto.nombre}» está dos veces en el pedido. Mandalo una sola vez, con el total contado.`;
            x.candidatos = [];
          }
        } else vistos.set(s.productoLocalId, s);
      }
      const resueltos = salida.filter((s) => s.estado === "listo");
      // Los que se cuentan; los de solo límites no tocan el control.
      const listos = resueltos.filter((s) => !s.soloLimites);
      const pedidosDeLimites = resueltos.filter((s) => s._limites).map((s) => s._limites);
      const pendientes = salida.filter((s) => s.estado === "pendiente").length;
      const paraElChat = (s) => {
        const { productoLocalId, total, _casilleros, _limites, ...resto } = s;
        return resto;
      };
      const link = `${ctx.raizPublica}${RUTA_CONTROL_STOCK}`;
      const rechazados = salida.filter((s) => s.estado === "rechazado");
      if (rechazados.length) {
        return {
          status: 422,
          datos: {
            ok: false,
            aplicado: false,
            renglones: salida.map(paraElChat),
            rechazados: rechazados.length,
            error: `No se puede aplicar: ${rechazados.length} renglón(es) rechazado(s) y no se aplica nada del pedido hasta corregirlos. ${rechazados.map((s) => s.motivo).join(" ")}`,
          },
        };
      }
      if (!control && !listos.length) {
        // Solo límites: no hace falta control, ni abrirlo.
      } else if (!control && !checkPerm(sesion, PERMISO_GESTIONAR_CONTROL).ok) {
        return {
          status: 409,
          datos: { ok: false, error: `En ${ubicacion?.nombre ?? "esa ubicación"} no hay un control abierto, y tu usuario no puede empezar uno: lo empieza quien gestiona el control, desde la pantalla.` },
        };
      }

      // ── LOS LÍMITES, con las reglas de configurar_limites_stock ─────────
      // La misma ruta y el mismo plan: se previsualizan juntos y, al
      // confirmar, se aplican ANTES que los conteos y todos o ninguno. Si un
      // límite se rechaza, no se aplica nada del pedido.
      const cuerpoLimites = pedidosDeLimites.length ? { productos: pedidosDeLimites } : null;
      let planLimites = null;
      if (cuerpoLimites) {
        const l = await consultar(rutaLimitesLote, "/api/stock_locales/limites/lote", {}, { metodo: "POST", cuerpo: cuerpoLimites });
        if (l.status !== 200 || !l.datos?.ok) return l;
        planLimites = l.datos;
        if (planLimites.rechazados) {
          return {
            status: 422,
            datos: {
              ok: false,
              aplicado: false,
              renglones: salida.map(paraElChat),
              limites: { productos: planLimites.productos, rechazados: planLimites.rechazados },
              error: `No se puede aplicar: ${planLimites.rechazados} límite(s) rechazado(s) y no se aplica nada del pedido. ${planLimites.productos.filter((p) => p.rechazado).map((p) => p.motivo).join(" ")}`,
            },
          };
        }
      }
      const vistaLimites = planLimites ? { productos: planLimites.productos, cambian: planLimites.cambian } : null;

      // ── PASO 1: PREVISUALIZAR, sin escribir nada ────────────────────────
      if (!a.confirmacionId) {
        if (!resueltos.length) {
          return {
            status: 200,
            datos: {
              ok: true,
              aplicado: false,
              renglones: salida.map(paraElChat),
              mensaje: "No quedó ningún producto resuelto para contar: resolvé los pendientes (productoId o excluir) y previsualizá de nuevo. No se escribió nada.",
            },
          };
        }
        const { id, venceEn } = await crearConfirmacion(ctx.db, {
          usuarioId: ctx.usuario.id,
          clienteId: ctx.clienteId,
          herramienta: ctx.herramienta,
          localId: ctx.localId,
          argumentos: JSON.parse(jsonEstable({ ...a, confirmacionId: undefined })),
          // Con límites, además la huella de su plan: si alguien los cambia
          // en el medio, la ruta no aplica nada.
          previsualizacion: planLimites
            ? { conteo: listos.map(({ productoLocalId, total }) => ({ productoLocalId, total })), limites: planLimites.huella }
            : listos.map(({ productoLocalId, total }) => ({ productoLocalId, total })),
        });
        return {
          status: 200,
          datos: {
            ok: true,
            aplicado: false,
            previsualizacion: true,
            ubicacion: ubicacion?.nombre ?? null,
            controlAbierto: control ? { id: control.id, contados: control.contados } : null,
            renglones: salida.map(paraElChat),
            paraContar: listos.length,
            ...(vistaLimites ? { limites: vistaLimites } : {}),
            pendientes,
            confirmacionId: id,
            venceEn: venceEn.toISOString(),
            link,
            mensaje:
              "Todavía NO se contó nada ni se tocó el stock. " +
              (vistaLimites ? `Se cambiarían los límites de ${vistaLimites.cambian} producto(s) (antes y después en 'limites'). ` : "") +
              (control || !listos.length ? "" : `En ${ubicacion?.nombre ?? "esa ubicación"} no hay un control abierto: al confirmar se abre uno, como 'Empezar control' de la pantalla. `) +
              (pendientes ? `Hay ${pendientes} renglón(es) pendiente(s) que no se van a contar. ` : "") +
              "Mostrale al usuario los productos con el stock del sistema, lo contado y la diferencia; si está de acuerdo, llamá de nuevo con los mismos renglones y este confirmacionId. La diferencia final se mide contra el stock del momento en que se confirma.",
          },
        };
      }

      // ── PASO 2: ACEPTAR cada conteo con el "Aceptar" de la pantalla ─────
      const consumo = await consumirConfirmacion(ctx.db, {
        id: a.confirmacionId,
        usuarioId: ctx.usuario.id,
        clienteId: ctx.clienteId,
        herramienta: ctx.herramienta,
      });
      if (!consumo.ok) return { status: 409, datos: { ok: false, error: consumo.error } };
      if ((consumo.confirmacion.localId ?? null) !== (ctx.localId ?? null)) {
        return { status: 409, datos: { ok: false, error: MOTIVO_CONFIRMACION.CAMBIO } };
      }
      // Los mismos renglones, y que digan lo mismo: qué producto y qué total.
      const previa = consumo.confirmacion.previsualizacion ?? [];
      const previaConteo = Array.isArray(previa) ? previa : previa.conteo ?? [];
      const previaLimites = Array.isArray(previa) ? null : previa.limites ?? null;
      if (
        !mismosArgumentos(consumo.confirmacion.argumentos ?? {}, a) ||
        !mismoConteo(listos, previaConteo) ||
        (planLimites?.huella ?? null) !== previaLimites
      ) {
        return { status: 409, datos: { ok: false, error: MOTIVO_CONFIRMACION.CAMBIO } };
      }

      // Primero los límites, todos o ninguno: si la ruta no los aplica, no se
      // cuenta nada.
      let limitesAplicados = null;
      if (cuerpoLimites) {
        const l = await consultar(rutaLimitesLote, "/api/stock_locales/limites/lote", {}, {
          metodo: "POST",
          cuerpo: { ...cuerpoLimites, motivo: a.motivo, aplicar: true, esperado: previaLimites },
          motivo: a.motivo,
        });
        if (l.status !== 200 || !l.datos?.ok) return { status: l.status, datos: { ...(l.datos ?? {}), ok: false, aplicado: false, error: `${l.datos?.error ?? "No se aplicaron los límites."} No se contó nada.` } };
        limitesAplicados = { operacion: l.datos.operacion, cambian: l.datos.cambian, productos: l.datos.productos };
      }

      let abrioControl = false;
      if (!control && listos.length) {
        const ab = await consultar(rutaControlAbrir, "/api/stock_locales/control/abrir", {}, { metodo: "POST", cuerpo: {} });
        // Otro celular lo abrió en el medio: se cuenta en ése, como en la pantalla.
        if (ab.status === 200 && ab.datos?.ok) abrioControl = true;
        else if (ab.status !== 409) return ab;
      }

      const contados = [];
      let resumen = null;
      for (const s of listos) {
        const g = await consultar(rutaControlConteos, "/api/stock_locales/control/conteos", {}, {
          metodo: "PUT",
          cuerpo: { productoLocalId: s.productoLocalId, total: s.total },
        });
        if (g.status !== 200 || !g.datos?.ok) {
          contados.push({ producto: s.producto, contado: s.total, aceptado: false, error: g.datos?.error ?? `El ERP contestó ${g.status}.` });
          continue;
        }
        const item = g.datos.item;
        const c = s._casilleros;
        const sistema = item?.conteo?.sistema ?? null;
        const diferencia = item?.conteo?.diferencia ?? null;
        contados.push({
          producto: s.producto,
          aceptado: true,
          ...camposDeStock("contado", item?.conteo?.total ?? s.total, c),
          ...camposDeStock("stockSistemaAntes", sistema, c),
          ...camposDeStock("stockAhora", item ? Number(item.stock) : null, c),
          diferencia,
          diferenciaTexto: diferencia === null ? null : textoDeDiferencia(diferencia, c),
          ...(s.yaContado !== undefined ? { reemplazoA: s.yaContado } : {}),
        });
        resumen = g.datos.resumen ?? resumen;
      }
      const aceptados = contados.filter((x) => x.aceptado).length;
      return {
        status: 200,
        datos: {
          ok: true,
          aplicado: aceptados > 0 || Boolean(limitesAplicados),
          ubicacion: ubicacion?.nombre ?? null,
          abrioControl,
          controlId: resumen?.controlId ?? control?.id ?? null,
          contados,
          ...(limitesAplicados ? { operacionLimites: limitesAplicados.operacion, limites: limitesAplicados } : {}),
          contadosEnElControl: resumen?.contados ?? null,
          sinContarEnElControl: resumen?.sinContar ?? null,
          pendientes,
          link,
          mensaje:
            (limitesAplicados
              ? `Límites de ${limitesAplicados.cambian} producto(s) cambiados: quedó en la Bitácora como ${limitesAplicados.operacion} (se deshacen con deshacer_limites_stock; deshacer_conteo no los toca). `
              : "") +
            (abrioControl ? `Se abrió un control nuevo en ${ubicacion?.nombre ?? "la ubicación"}. ` : "") +
            (listos.length
              ? `Se aceptaron ${aceptados} de ${listos.length} conteo(s): esos productos pasaron a Contados y su stock quedó en lo contado. ` +
                (aceptados < listos.length ? "Los que dicen 'aceptado: false' no se contaron: decile al usuario por qué. " : "") +
                (resumen ? `En el control van ${resumen.contados} producto(s) contado(s) de ${resumen.total}. ` : "") +
                "El control sigue abierto: se termina en la pantalla o con finalizar_control_stock."
              : ""),
        },
      };
    },
  },

  // ── REGISTRAR GASTOS POR DICTADO (Finanzas → Gastos) ───────────────────
  //
  // Lo que hace "Nuevo gasto" (`components/finanzas/gastos/ModalNuevoGasto.jsx`)
  // con sus mismas rutas: las categorías de `gastos/categorias`, los turnos de
  // `turnos-operativos` (si hay uno solo, ése, como `CamposDeOrigenDelPago`) y
  // el alta con el cuerpo de `cuerpoDelNuevoGasto` en `POST /api/finanzas/gastos`,
  // que registra el gasto, su pago y el retiro de la caja en una transacción
  // (`crearGasto`). El gasto es de la ubicación que se opera: el ERP rechaza
  // otra. Dos pasos: previsualizar sin escribir, y registrar con el id.
  {
    nombre: "registrar_gasto",
    titulo: "Registrar gastos en Finanzas",
    permiso: PERMISO_REGISTRAR_GASTOS,
    // Crea; no pisa nada. Pero saca plata de una caja si es en efectivo.
    destructiva: false,
    descripcion:
      "Registra gastos de una ubicación en Finanzas → Gastos del ERP, como 'Nuevo gasto' de la pantalla. El gasto es de la ubicación donde se registra: el depósito no registra gastos de un local ni un local los de otro, y poder VER otra ubicación no habilita a registrar en ella. " +
      "DOS PASOS: SIN confirmacionId SOLO PREVISUALIZA y no escribe nada: por gasto, la ubicación, la fecha, la categoría, el importe, la forma de pago y dónde impacta (si sale en efectivo, de qué caja y cómo queda su efectivo esperado), y un confirmacionId que vence a los 10 minutos. Mostraselo al usuario; si está de acuerdo, llamá de nuevo con los MISMOS gastos y ese confirmacionId. Reenviar el mismo id no registra dos veces. " +
      "CATEGORÍA: una de las de Gastos (la previsualización las lista si no está clara). Mandá lo que dijo el usuario en 'categoria'; si no da UNA clara, vuelve PENDIENTE con candidatas: NUNCA elijas por tu cuenta ni inventes una categoría (no se crean desde el chat); preguntale y llamá de nuevo con su categoriaId. " +
      "FORMA DE PAGO, obligatoria: 'pendiente' (queda a pagar), o 'efectivo', 'transferencia', 'mercado_pago', 'otro' (se paga el total en el momento). En efectivo sale de una caja abierta de esa ubicación: si hay una sola, ésa; si hay varias, vuelve pendiente con las cajas y se manda turnoId. " +
      "'detalle' es qué fue el gasto (el concepto de la pantalla); sin él, va lo que dijo el usuario para la categoría. La fecha es hoy si no se dice. " +
      "Varios gastos en una llamada: cada uno se valida por separado y se registra solo lo que quedó completo; lo que falta vuelve dicho, gasto por gasto.",
    argumentos: {
      localId: z.number().int().positive().describe("Id del local o depósito donde se registra el gasto (sale de listar_ubicaciones)."),
      gastos: z
        .array(
          z.object({
            categoria: z.string().min(1).max(120).optional().describe("La categoría tal cual la dijo el usuario (ej. 'servicios', 'alquiler')."),
            categoriaId: z.number().int().positive().optional().describe("Solo para resolver una que volvió pendiente: el categoriaId que ELIGIÓ EL USUARIO."),
            importe: z.number().optional().describe("El importe total del gasto, en pesos."),
            formaPago: z.enum(Object.values(FORMA_DE_PAGO)).optional().describe("'pendiente', 'efectivo', 'transferencia', 'mercado_pago' u 'otro'."),
            turnoId: z.number().int().positive().optional().describe("Solo en efectivo con varias cajas abiertas: la caja (turnoId) que eligió el usuario."),
            fecha: z
              .string()
              .regex(/^\d{4}-\d{2}-\d{2}$/)
              .optional()
              .describe("El día del gasto, AAAA-MM-DD. Sin ella, hoy."),
            detalle: z.string().max(200).optional().describe("Qué fue el gasto (el concepto de la pantalla)."),
            comprobante: z.string().max(60).optional().describe("Número de factura o recibo, si lo tiene."),
          })
        )
        .min(1)
        .max(50)
        .describe("Un elemento por gasto, en el orden en que los dijo el usuario."),
      confirmacionId,
    },
    usaLocal: true,
    ejecutar: async (a, consultar, ctx) => {
      // ── DÓNDE SE REGISTRA: lo que la pantalla lee al entrar ─────────────
      // `puedeCrear` y `ubicacionOperada` de `GET /api/finanzas/gastos`: el
      // gasto nace en la ubicación que se opera, y ver otra no alcanza.
      const pantalla = await consultar(rutaGastosListar, "/api/finanzas/gastos", { pageSize: 1 });
      if (pantalla.status !== 200 || !pantalla.datos?.ok) return pantalla;
      const operada = pantalla.datos.ubicacionOperada;
      // Segunda capa: para quien no es administrador, `elegirUbicacion` ya
      // rechazó otra ubicación antes de llegar acá (`/api/contexto-activo/set`).
      if (!pantalla.datos.puedeCrear || Number(operada?.id) !== Number(ctx.localId)) {
        return { status: 403, datos: { ok: false, error: ERROR_OPERAR_EN_LA_UBICACION_DEL_GASTO } };
      }
      const ubicacion = operada.nombre;

      // ── LAS CATEGORÍAS DE LA PANTALLA ───────────────────────────────────
      const cat = await consultar(rutaGastosCategorias, "/api/finanzas/gastos/categorias");
      if (cat.status !== 200 || !cat.datos?.ok) return cat;
      const categorias = cat.datos.categorias ?? [];

      // Las cajas abiertas, solo si algún gasto sale en efectivo: la misma
      // ruta que consulta el formulario, que además rechaza otra ubicación.
      let turnos = null;
      if (a.gastos.some((g) => medioTocaLaCaja(medioDeLaForma(g.formaPago)))) {
        const t = await consultar(rutaTurnosOperativos, "/api/finanzas/pagos-proveedores/turnos-operativos", { origen: ctx.localId });
        if (t.status !== 200 || !t.datos?.ok) return t;
        turnos = t.datos.turnos ?? [];
      }

      // ── CADA GASTO, POR SEPARADO ────────────────────────────────────────
      const hoy = hoyArgentinaISO();
      const salida = [];
      for (const g of a.gastos) {
        const fecha = g.fecha ?? hoy;
        const base = { categoriaDicha: g.categoria ?? null, importe: g.importe ?? null, formaPago: g.formaPago ?? null, fecha };
        const falta = queFaltaDelGasto(g);
        const c = categoriaDelGasto(g, categorias);
        if (falta || c.pendiente) {
          salida.push({ ...base, estado: "pendiente", motivo: [c.pendiente, falta].filter(Boolean).join(" "), candidatos: c.candidatos ?? [] });
          continue;
        }
        let turno = null;
        if (medioTocaLaCaja(medioDeLaForma(g.formaPago))) {
          const caja = cajaDelGasto(g, turnos, { local: ubicacion });
          if (caja.pendiente) {
            salida.push({ ...base, estado: "pendiente", motivo: caja.pendiente, candidatos: caja.candidatos });
            continue;
          }
          turno = caja.turno;
        }
        salida.push({
          ...base,
          estado: "listo",
          categoria: { categoriaId: c.categoria.id, nombre: c.categoria.nombre },
          _turno: turno,
          _cuerpo: cuerpoDelGastoDictado(g, { categoria: c.categoria, turno, fecha, clave: null }),
          dondeImpacta: dondeImpacta(g, turno),
        });
      }
      const listos = salida.filter((s) => s.estado === "listo");
      for (const s of listos) s.detalle = s._cuerpo.concepto;

      const efectivoDeLasCajas = await comoQuedanLasCajas(listos, ctx.db);

      const paraElChat = (s) => {
        const { _turno, _cuerpo, ...resto } = s;
        return resto;
      };
      const link = `${ctx.raizPublica}/modulos/finanzas/gastos`;
      const pendientes = salida.length - listos.length;

      // ── PASO 1: PREVISUALIZAR ───────────────────────────────────────────
      if (!a.confirmacionId) {
        if (!listos.length) {
          return {
            status: 200,
            datos: {
              ok: true,
              aplicado: false,
              ubicacion,
              gastos: salida.map(paraElChat),
              mensaje: "Ningún gasto quedó completo: resolvé lo que falta (dice cuál, gasto por gasto) y previsualizá de nuevo. No se registró nada.",
            },
          };
        }
        const { id, venceEn } = await crearConfirmacion(ctx.db, {
          usuarioId: ctx.usuario.id,
          clienteId: ctx.clienteId,
          herramienta: ctx.herramienta,
          localId: ctx.localId,
          argumentos: JSON.parse(jsonEstable({ ...a, confirmacionId: undefined })),
          previsualizacion: listos.map((s) => s._cuerpo),
        });
        return {
          status: 200,
          datos: {
            ok: true,
            aplicado: false,
            previsualizacion: true,
            ubicacion,
            gastos: salida.map(paraElChat),
            paraRegistrar: listos.length,
            pendientes,
            ...(efectivoDeLasCajas.length ? { efectivoDeLasCajas } : {}),
            confirmacionId: id,
            venceEn: venceEn.toISOString(),
            link,
            mensaje:
              `Todavía NO se registró nada. Se registrarían ${listos.length} gasto(s) en ${ubicacion}. ` +
              (pendientes ? `Hay ${pendientes} gasto(s) incompleto(s) que no se van a registrar. ` : "") +
              "Mostrale al usuario cada gasto y dónde impacta; si está de acuerdo, llamá de nuevo con los mismos gastos y este confirmacionId.",
          },
        };
      }

      // ── PASO 2: REGISTRAR por la ruta de la pantalla ────────────────────
      const consumo = await consumirConfirmacion(ctx.db, {
        id: a.confirmacionId,
        usuarioId: ctx.usuario.id,
        clienteId: ctx.clienteId,
        herramienta: ctx.herramienta,
      });
      if (!consumo.ok) return { status: 409, datos: { ok: false, error: consumo.error } };
      if ((consumo.confirmacion.localId ?? null) !== (ctx.localId ?? null)) {
        return { status: 409, datos: { ok: false, error: MOTIVO_CONFIRMACION.CAMBIO } };
      }
      // Los mismos gastos, y que digan lo mismo: categoría, importe, forma de
      // pago, caja, fecha. Si se cerró la caja o cambió la categoría, no.
      if (!mismosArgumentos(consumo.confirmacion.argumentos ?? {}, a) || !mismosGastos(listos.map((s) => s._cuerpo), consumo.confirmacion.previsualizacion ?? [])) {
        return { status: 409, datos: { ok: false, error: MOTIVO_CONFIRMACION.CAMBIO } };
      }

      // La clave del intento sale de la confirmación: un reenvío que llegara
      // hasta acá caería en el mismo gasto, como un reintento de la pantalla.
      const raiz = `mcp-gasto-${hashear(String(a.confirmacionId)).slice(0, 32)}`;
      const registrados = [];
      for (const [i, s] of listos.entries()) {
        const r = await consultar(rutaGastoCrear, "/api/finanzas/gastos", {}, { metodo: "POST", cuerpo: { ...s._cuerpo, idempotencyKey: `${raiz}-${i}` } });
        if (r.status !== 200 || !r.datos?.ok) {
          registrados.push({ categoria: s.categoria, importe: s.importe, registrado: false, error: r.datos?.error ?? `El ERP contestó ${r.status}.` });
          continue;
        }
        const gasto = r.datos.gasto;
        registrados.push({
          registrado: true,
          numero: gasto.id,
          // `serializarGasto` la trae como { id, nombre, activa }: el nombre, como en la previsualización.
          categoria: gasto.categoria?.nombre ?? s.categoria.nombre,
          concepto: gasto.concepto,
          importe: gasto.total,
          fecha: gasto.fecha,
          estado: gasto.rotuloEstado,
          // "Caja #N · efectivo" como lo dice la lista de Gastos, o dónde se pagó.
          impacto: gasto.salioDeLaCaja ?? dondeImpacta({ formaPago: s.formaPago }, s._turno),
          comprobante: gasto.comprobanteNumero ?? null,
          link: `${ctx.raizPublica}/modulos/finanzas/gastos/${gasto.id}`,
        });
      }
      const hechos = registrados.filter((x) => x.registrado).length;
      return {
        status: 200,
        datos: {
          ok: true,
          aplicado: hechos > 0,
          ubicacion,
          gastos: registrados,
          pendientes,
          link,
          mensaje:
            `Se registraron ${hechos} de ${listos.length} gasto(s) en ${ubicacion}. ` +
            (hechos < listos.length ? "Los que dicen 'registrado: false' no se registraron: decile al usuario por qué. " : "") +
            "Están en Finanzas → Gastos, desde el enlace.",
        },
      };
    },
  },
  {
    nombre: "registrar_pago_proveedor",
    titulo: "Registrar pagos a proveedores",
    permiso: PERMISO_REGISTRAR_PAGOS,
    // Crea pagos; no pisa nada. Pero saca plata de una caja si es en efectivo.
    destructiva: false,
    descripcion:
      "Registra pagos a proveedores de una ubicación en Finanzas → Pagos a proveedores, como 'Registrar pago' de la pantalla. Cada ubicación paga lo suyo: solo se pagan las deudas de la ubicación que se opera, y poder VER otra no habilita a pagar en ella. " +
      "DOS PASOS: SIN confirmacionId SOLO PREVISUALIZA y no escribe nada: por pago, el proveedor, el importe, la forma de pago, a qué cuentas (compras/facturas) se imputa y cuánto queda en cada una, cómo queda el saldo con ese proveedor, y si sale en efectivo, de qué caja y cómo queda su efectivo esperado; y un confirmacionId que vence a los 10 minutos. Mostraselo al usuario; si está de acuerdo, llamá de nuevo con los MISMOS pagos y ese confirmacionId. Reenviar el mismo id no registra dos veces. " +
      "PROVEEDOR: uno de los que tienen cuentas en la ubicación. Mandá lo que dijo el usuario en 'proveedor'; si no da UNO claro, vuelve PENDIENTE con candidatos: NUNCA elijas por tu cuenta; preguntale y llamá de nuevo con su proveedorId. " +
      "IMPUTACIÓN: si el usuario nombra facturas, mandalas en 'comprobantes' (el número tal cual) y se imputa a ésas, en ese orden; si no, se imputa como lista la pantalla las pendientes: vencidas primero, después por vencimiento. Cada cuenta hasta su saldo; la última puede quedar parcial. Si el importe pasa lo que se debe, NO se registra: la pantalla no deja pagar de más ni dejar saldo a favor. " +
      "FORMA DE PAGO, obligatoria: 'efectivo', 'transferencia', 'mercado_pago' u 'otro'. En efectivo sale de una caja abierta de esa ubicación: si hay una sola, ésa; si hay varias, vuelve pendiente con las cajas y se manda turnoId. La fecha es hoy si no se dice (nunca futura; en efectivo, siempre hoy). " +
      "Varios pagos en una llamada: cada uno se valida por separado y se registra solo lo que quedó completo; lo que falta vuelve dicho, pago por pago.",
    argumentos: {
      localId: z.number().int().positive().describe("Id del local o depósito que paga (sale de listar_ubicaciones)."),
      pagos: z
        .array(
          z.object({
            proveedor: z.string().min(1).max(120).optional().describe("El proveedor tal cual lo dijo el usuario."),
            proveedorId: z.number().int().positive().optional().describe("Solo para resolver uno que volvió pendiente: el proveedorId que ELIGIÓ EL USUARIO."),
            importe: z.number().optional().describe("El importe pagado, en pesos."),
            formaPago: z.enum(Object.values(FORMA_DE_PAGO_PROVEEDOR)).optional().describe("'efectivo', 'transferencia', 'mercado_pago' u 'otro'."),
            comprobantes: z.array(z.string().min(1).max(40)).max(20).optional().describe("Los números de factura a los que imputar, si el usuario los dijo."),
            cuentaIds: z.array(z.number().int().positive()).max(20).optional().describe("Solo para resolver un pendiente: las cuentas (cuentaId) que ELIGIÓ EL USUARIO."),
            turnoId: z.number().int().positive().optional().describe("Solo en efectivo con varias cajas abiertas: la caja (turnoId) que eligió el usuario."),
            fecha: z
              .string()
              .regex(/^\d{4}-\d{2}-\d{2}$/)
              .optional()
              .describe("El día del pago, AAAA-MM-DD. Sin ella, hoy."),
            detalle: z.string().max(200).optional().describe("Una nota: n° de operación, comentario."),
          })
        )
        .min(1)
        .max(20)
        .describe("Un elemento por pago, en el orden en que los dijo el usuario."),
      confirmacionId,
    },
    usaLocal: true,
    ejecutar: async (a, consultar, ctx) => {
      // ── LAS CUENTAS DE LA PANTALLA ──────────────────────────────────────
      // La misma lista que carga Pagos a proveedores (todas las solapas). Se
      // pagan solo las de la ubicación que se opera: el depósito VE las de
      // los locales y no las paga (`puedePagarLaCuenta`, que la ruta del
      // pago vuelve a exigir). Para quien no es administrador, elegir otra
      // ubicación ya lo rechazó `elegirUbicacion`.
      const lista = await consultar(rutaCuentasPorPagar, "/api/finanzas/pagos-proveedores", { estado: "TODAS" });
      if (lista.status !== 200 || !lista.datos?.ok) return lista;
      if (!lista.datos.puedeEscribir) return { status: 403, datos: { ok: false, error: "No tenés permiso para registrar pagos a proveedores." } };
      const ubicacion = (await ctx.db.local.findUnique({ where: { id: ctx.localId }, select: { nombre: true } }))?.nombre ?? `#${ctx.localId}`;
      const deAca = (lista.datos.cuentas ?? []).filter((c) => c.localGasto?.id === ctx.localId);
      const proveedores = proveedoresDeLasCuentas(deAca);

      // Las cajas abiertas, solo si algún pago es en efectivo: la ruta del formulario.
      let turnos = null;
      if (a.pagos.some((p) => medioTocaLaCaja(medioDelPago(p.formaPago)))) {
        const t = await consultar(rutaTurnosOperativos, "/api/finanzas/pagos-proveedores/turnos-operativos", { origen: ctx.localId });
        if (t.status !== 200 || !t.datos?.ok) return t;
        turnos = t.datos.turnos ?? [];
      }

      // ── CADA PAGO, POR SEPARADO ─────────────────────────────────────────
      // El saldo de cada cuenta se va descontando: dos pagos al mismo
      // proveedor en la misma llamada no se imputan dos veces a lo mismo.
      const hoy = hoyArgentinaISO();
      const saldoVivo = new Map(deAca.map((c) => [c.id, aCentavos(c.saldo)]));
      const vivas = () => deAca.map((c) => ({ ...c, saldo: desdeCentavos(saldoVivo.get(c.id)) }));
      const salida = [];
      for (const p of a.pagos) {
        const base = { proveedorDicho: p.proveedor ?? null, importe: p.importe ?? null, formaPago: p.formaPago ?? null, fecha: p.fecha ?? hoy };
        const pendiente = (motivo, candidatos = []) => salida.push({ ...base, estado: "pendiente", motivo, candidatos });
        const falta = queFaltaDelPago(p);
        const prov = proveedorDelPago(p, proveedores, { local: ubicacion });
        if (falta || prov.pendiente) {
          pendiente([prov.pendiente, falta].filter(Boolean).join(" "), prov.candidatos ?? []);
          continue;
        }
        const delProveedor = vivas().filter((c) => c.proveedor?.id === prov.proveedor.id);
        const debeAntes = delProveedor.reduce((acc, c) => acc + aCentavos(c.saldo), 0);
        if (debeAntes <= 0) {
          pendiente(`A ${prov.proveedor.nombre} no se le debe nada en ${ubicacion}. No se registra.`);
          continue;
        }
        const dichas = p.comprobantes?.length || p.cuentaIds?.length ? cuentasDichas(p, delProveedor) : { cuentas: cuentasEnOrdenDeLaPantalla(delProveedor, hoy) };
        if (dichas.pendiente) {
          pendiente(dichas.pendiente, dichas.candidatos);
          continue;
        }
        const reparto = imputar(p.importe, dichas.cuentas);
        if (reparto.excede) {
          pendiente(motivoDePagarDeMas({ importe: p.importe, debe: reparto.debe, proveedor: prov.proveedor.nombre }), dichas.cuentas.map(cuentaParaElChat));
          continue;
        }
        const dia = fechaDelPago(p, hoy);
        if (dia.pendiente) {
          pendiente(dia.pendiente);
          continue;
        }
        let turno = null;
        if (medioTocaLaCaja(medioDelPago(p.formaPago))) {
          const caja = cajaDelGasto(p, turnos, { local: ubicacion, que: "el pago" });
          if (caja.pendiente) {
            pendiente(caja.pendiente, caja.candidatos);
            continue;
          }
          turno = caja.turno;
        }
        const imputaciones = reparto.imputaciones.map(({ cuenta, centavos }) => {
          const queda = aCentavos(cuenta.saldo) - centavos;
          saldoVivo.set(cuenta.id, queda);
          return {
            ...cuentaParaElChat(cuenta),
            paga: desdeCentavos(centavos),
            saldoQueda: desdeCentavos(queda),
            quedaPagada: queda === 0,
            _cuerpo: { cuentaId: cuenta.id, ...cuerpoDeLaImputacion(p, { centavos, turno, fecha: dia.fecha }) },
          };
        });
        salida.push({
          ...base,
          estado: "listo",
          proveedor: { proveedorId: prov.proveedor.id, nombre: prov.proveedor.nombre },
          fecha: dia.fecha ?? hoy,
          imputaciones,
          saldoConElProveedor: { antes: desdeCentavos(debeAntes), despues: desdeCentavos(debeAntes - aCentavos(p.importe)) },
          dondeImpacta: dondeImpactaElPago(p, turno),
          _turno: turno,
        });
      }
      const listos = salida.filter((s) => s.estado === "listo");
      const cuerpos = listos.flatMap((s) => s.imputaciones.map((i) => i._cuerpo));
      const efectivoDeLasCajas = await comoQuedanLasCajas(listos, ctx.db);
      const paraElChat = (s) => {
        const { _turno, ...resto } = s;
        return resto.imputaciones ? { ...resto, imputaciones: resto.imputaciones.map(({ _cuerpo, ...i }) => i) } : resto;
      };
      const link = `${ctx.raizPublica}/modulos/finanzas/pagos-proveedores`;
      const pendientes = salida.length - listos.length;

      // ── PASO 1: PREVISUALIZAR ───────────────────────────────────────────
      if (!a.confirmacionId) {
        if (!listos.length) {
          return {
            status: 200,
            datos: {
              ok: true,
              aplicado: false,
              ubicacion,
              pagos: salida.map(paraElChat),
              mensaje: "Ningún pago quedó completo: resolvé lo que falta (dice cuál, pago por pago) y previsualizá de nuevo. No se registró nada.",
            },
          };
        }
        const { id, venceEn } = await crearConfirmacion(ctx.db, {
          usuarioId: ctx.usuario.id,
          clienteId: ctx.clienteId,
          herramienta: ctx.herramienta,
          localId: ctx.localId,
          argumentos: JSON.parse(jsonEstable({ ...a, confirmacionId: undefined })),
          previsualizacion: cuerpos,
        });
        return {
          status: 200,
          datos: {
            ok: true,
            aplicado: false,
            previsualizacion: true,
            ubicacion,
            pagos: salida.map(paraElChat),
            paraRegistrar: listos.length,
            pendientes,
            ...(efectivoDeLasCajas.length ? { efectivoDeLasCajas } : {}),
            confirmacionId: id,
            venceEn: venceEn.toISOString(),
            link,
            mensaje:
              `Todavía NO se registró nada. Se registrarían ${listos.length} pago(s) en ${ubicacion}. ` +
              (pendientes ? `Hay ${pendientes} pago(s) incompleto(s) que no se van a registrar. ` : "") +
              "Mostrale al usuario cada pago, a qué se imputa y cómo queda el saldo; si está de acuerdo, llamá de nuevo con los mismos pagos y este confirmacionId.",
          },
        };
      }

      // ── PASO 2: REGISTRAR por la ruta de la pantalla ────────────────────
      const consumo = await consumirConfirmacion(ctx.db, {
        id: a.confirmacionId,
        usuarioId: ctx.usuario.id,
        clienteId: ctx.clienteId,
        herramienta: ctx.herramienta,
      });
      if (!consumo.ok) return { status: 409, datos: { ok: false, error: consumo.error } };
      if ((consumo.confirmacion.localId ?? null) !== (ctx.localId ?? null)) {
        return { status: 409, datos: { ok: false, error: MOTIVO_CONFIRMACION.CAMBIO } };
      }
      // Los mismos pagos, y que se imputen igual: si entre medio otro pago
      // cambió un saldo, el reparto cambia y no se registra.
      if (!mismosArgumentos(consumo.confirmacion.argumentos ?? {}, a) || !mismosCuerpos(cuerpos, consumo.confirmacion.previsualizacion ?? [])) {
        return { status: 409, datos: { ok: false, error: MOTIVO_CONFIRMACION.CAMBIO } };
      }

      // La clave del intento sale de la confirmación: un reenvío que llegara
      // hasta acá caería en el mismo pago, como un reintento de la pantalla.
      const raiz = `mcp-pago-${hashear(String(a.confirmacionId)).slice(0, 32)}`;
      const registrados = [];
      for (const [i, s] of listos.entries()) {
        const imputados = [];
        let pagado = 0;
        for (const [j, imp] of s.imputaciones.entries()) {
          const { cuentaId, ...cuerpo } = imp._cuerpo;
          const r = await consultar(rutaPagoProveedor, `/api/finanzas/pagos-proveedores/${cuentaId}/pagos`, {}, {
            metodo: "POST",
            cuerpo: { ...cuerpo, idempotencyKey: `${raiz}-${i}-${j}` },
            params: { cuentaId: String(cuentaId) },
          });
          if (r.status !== 200 || !r.datos?.ok) {
            imputados.push({ cuentaId, factura: imp.factura, registrado: false, error: r.datos?.error ?? `El ERP contestó ${r.status}.` });
            continue;
          }
          const { pago, cuenta } = r.datos;
          pagado += aCentavos(pago.monto);
          imputados.push({
            registrado: true,
            numero: pago.id,
            cuentaId,
            compra: cuenta.pedidoProveedorId,
            factura: cuenta.factura,
            pagado: pago.monto,
            saldoQueda: cuenta.saldo,
            estado: ROTULO_ESTADO_CUENTA[cuenta.estado] ?? cuenta.estado,
            link: `${ctx.raizPublica}/modulos/finanzas/pagos-proveedores/${cuentaId}`,
          });
        }
        const turnoDelPago = imputados.find((x) => x.registrado) ? s._turno : null;
        registrados.push({
          proveedor: s.proveedor,
          importe: s.importe,
          registrado: imputados.every((x) => x.registrado),
          imputaciones: imputados,
          saldoConElProveedor: desdeCentavos(aCentavos(s.saldoConElProveedor.antes) - pagado),
          impacto: pagado ? dondeImpactaElPago(s, turnoDelPago) : null,
        });
      }
      const hechos = registrados.filter((x) => x.registrado).length;
      return {
        status: 200,
        datos: {
          ok: true,
          aplicado: registrados.some((x) => x.imputaciones.some((y) => y.registrado)),
          ubicacion,
          pagos: registrados,
          pendientes,
          link,
          mensaje:
            `Se registraron ${hechos} de ${listos.length} pago(s) en ${ubicacion}. ` +
            (hechos < listos.length ? "Lo que dice 'registrado: false' no se registró: decile al usuario por qué. " : "") +
            "Están en Finanzas → Pagos a proveedores, desde el enlace.",
        },
      };
    },
  },
  {
    nombre: "procesar_lista_precios",
    titulo: "Procesar una lista de precios de proveedor",
    // El de "Importar lista" y "Aplicar": el mismo que piden sus rutas.
    permiso: "proveedores.listas",
    // Escribe costos y precios de venta del catálogo, como "Aplicar" del módulo.
    destructiva: true,
    descripcion:
      "Procesa una lista de precios de un proveedor que VOS ya leíste (foto, PDF, planilla), en el módulo Listas de proveedor: el ERP no lee el papel ni llama a ninguna IA, recibe los renglones y sigue igual que una lista subida en 'Importar lista' (el mismo macheo que facturas y boletas, la misma regla de escala unidad/bulto y la configuración del proveedor). " +
      "El precio de la lista NUNCA pisa un costo solo: se propone, el usuario decide, y se aplica solo lo que aprueba. " +
      "DOS PASOS: SIN confirmacionId SOLO PREVISUALIZA: no toca costos ni precios (deja la lista guardada como borrador del módulo) y devuelve, renglón por renglón, el producto encontrado (o PENDIENTE con candidatos, o SURTIDO), el costo actual, el costo de la lista en la escala del producto, la diferencia % con su color (rojo sube, verde baja, gris igual) y si cae dentro de la variación normal de precios del proveedor; un resumen (cuántos suben, bajan, quedan igual, pendientes) y un confirmacionId que vence a los 10 minutos. Mostraselo al usuario. " +
      "Para aplicar: llamá de nuevo con los MISMOS argumentos, ese confirmacionId y 'aprobados': \"todos\" o los productoId que aprobó el usuario. Se aplican por la ruta de 'Aplicar' del módulo (con el recálculo del precio de venta por margen y las reglas de cada ubicación); lo que no se aprueba no cambia. Reenviar el mismo id no aplica dos veces. " +
      "Solo se aprueban las filas 'para_aprobar'. Las que quedan fuera de la variación normal o con la escala dudosa vienen como 'revisar_en_el_modulo': se deciden en el módulo, desde el enlace; NO las apruebes. " +
      "PENDIENTES: NUNCA elijas un producto por tu cuenta. Preguntale al usuario cuál es entre los candidatos y previsualizá de nuevo con 'resoluciones' [{renglon, productoId}]: el vínculo queda guardado para las próximas listas y facturas del proveedor. Un SURTIDO no se ata a ninguna variedad. " +
      "PROVEEDOR: mandá lo que dice el papel en 'proveedor'; si no da UNO claro, vuelve pendiente con candidatos y se manda proveedorId.",
    argumentos: {
      localId: z
        .number()
        .int()
        .positive()
        .describe("Id del depósito o local cuyos productos se actualizan (sale de listar_ubicaciones): normalmente el depósito, o el local dueño de esos productos."),
      proveedor: z.string().min(1).max(120).optional().describe("El proveedor tal cual lo dice la lista."),
      proveedorId: z.number().int().positive().optional().describe("Solo para resolver uno que volvió pendiente: el proveedorId que ELIGIÓ EL USUARIO."),
      fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("La fecha de la lista, AAAA-MM-DD."),
      renglones: z
        .array(
          z.object({
            codigoProveedor: z.string().max(60).optional().describe("El código del proveedor, si el papel lo trae."),
            codigoBarra: z.string().max(40).optional().describe("El código de barras, si el papel lo trae."),
            descripcion: z.string().min(1).max(300).describe("La descripción tal cual está en el papel."),
            presentacion: z.string().max(80).optional().describe("La presentación si el papel la dice (\"12x500\")."),
            unidadesPorBulto: z.number().int().positive().max(9999).optional().describe("Las unidades por bulto, si el papel las dice."),
            precio: z.number().positive().describe("El precio del renglón, en pesos, tal cual el papel."),
          })
        )
        .min(1)
        .max(2000)
        .describe("Un elemento por renglón de la lista, en el orden del papel."),
      resoluciones: z
        .array(z.object({ renglon: z.number().int().positive().describe("El número de renglón (desde 1)."), productoId }))
        .max(200)
        .optional()
        .describe("Solo para resolver pendientes: el renglón y el producto que ELIGIÓ EL USUARIO."),
      confirmacionId,
      aprobados: z
        .union([z.literal("todos"), z.array(productoId).min(1).max(2000)])
        .optional()
        .describe("Solo con confirmacionId: \"todos\" o los productoId que aprobó el usuario."),
    },
    usaLocal: true,
    ejecutar: async (a, consultar, ctx) => {
      const ubicacion = (await ctx.db.local.findUnique({ where: { id: ctx.localId }, select: { nombre: true } }))?.nombre ?? `#${ctx.localId}`;
      const linkDe = (id) => `${ctx.raizPublica}/modulos/proveedores/listas/${id}`;
      const conEscala = (f) =>
        f.escala
          ? {
              ...f,
              unidadesPorBulto: fichaTienePrecioPorBulto(escalaDe(f.escala)) ? Number(f.escala.factorPack) : 1,
              costoActual: porUnidadYBulto(escalaDe(f.escala), f.costoActual),
              costoDeLista: porUnidadYBulto(escalaDe(f.escala), f.costoDeLista),
              ventaActual: porUnidadYBulto(escalaDe(f.escala), f.ventaActual),
              ventaQueQuedaria: porUnidadYBulto(escalaDe(f.escala), f.ventaQueQuedaria),
              escala: undefined,
            }
          : f;

      // ── LA IMPORTACIÓN, LEÍDA COMO LA PANTALLA ──────────────────────────
      // Todas las páginas de `GET /api/proveedores/listas/[id]`.
      const leerLista = async (id) => {
        const filas = [];
        for (let page = 1; ; page++) {
          const r = await consultar(rutaListaDetalle, `/api/proveedores/listas/${id}`, { page, pageSize: 200 }, { params: { id: String(id) } });
          if (r.status !== 200 || !r.datos?.ok) return { rechazo: r };
          filas.push(...(r.datos.filas ?? []));
          if (page >= (r.datos.paginacion?.paginas ?? 1)) return { importacion: r.datos.importacion, filas };
        }
      };
      const paraElChat = (lista, renglonDeFila) =>
        lista.filas
          .map((f) => filaParaElChat(f, { importacion: lista.importacion, renglon: renglonDeFila.get(f.id) ?? null }))
          .sort((x, y) => (x.renglon ?? 1e9) - (y.renglon ?? 1e9));

      // ── PASO 2: APLICAR LO APROBADO, por la ruta de "Aplicar" ───────────
      if (a.confirmacionId) {
        const consumo = await consumirConfirmacion(ctx.db, {
          id: a.confirmacionId,
          usuarioId: ctx.usuario.id,
          clienteId: ctx.clienteId,
          herramienta: ctx.herramienta,
        });
        if (!consumo.ok) return { status: 409, datos: { ok: false, error: consumo.error } };
        if ((consumo.confirmacion.localId ?? null) !== (ctx.localId ?? null) || !mismosArgumentos(consumo.confirmacion.argumentos ?? {}, { ...a, aprobados: undefined })) {
          return { status: 409, datos: { ok: false, error: MOTIVO_CONFIRMACION.CAMBIO } };
        }
        const { importacionId, aprobables, renglonDeFila: pares = [] } = consumo.confirmacion.previsualizacion ?? {};
        const eleccion = elegirAprobados(a.aprobados, aprobables ?? []);
        if (eleccion.error) return { status: 400, datos: { ok: false, error: `${eleccion.error} Previsualizá de nuevo.` } };

        // Lo aprobado tiene que seguir como se mostró: mismo producto, mismo
        // costo de hoy y mismo costo de lista. Si algo cambió, no se aplica nada.
        const lista = await leerLista(importacionId);
        if (lista.rechazo) return lista.rechazo;
        const renglonDeFila = new Map(pares);
        const filas = paraElChat(lista, renglonDeFila);
        const vigentes = new Map(aprobablesDe(filas).map((x) => [x.filaId, x]));
        if (eleccion.filas.some((x) => jsonEstable(vigentes.get(x.filaId) ?? null) !== jsonEstable(x))) {
          return { status: 409, datos: { ok: false, error: MOTIVO_CONFIRMACION.CAMBIO } };
        }

        // Las ventas de la ubicación antes de aplicar, para decir cómo quedaron.
        const ids = [...new Set(eleccion.filas.map((x) => x.productoId))];
        const ventasDeLaUbicacion = async () =>
          new Map(
            (await ctx.db.productoLocal.findMany({ where: { baseId: { in: ids }, localId: ctx.localId }, select: { baseId: true, precio_costo: true, precio_venta: true } })).map((p) => [p.baseId, p])
          );
        const antes = await ventasDeLaUbicacion();

        // Se tilda EXACTAMENTE lo aprobado —el módulo nace con las listas
        // tildadas— y se aplica con el modo de la pantalla.
        const sel = (cuerpo) => consultar(rutaListaSeleccion, `/api/proveedores/listas/${importacionId}/seleccion`, {}, { metodo: "POST", cuerpo, params: { id: String(importacionId) } });
        const ninguno = await sel({ accion: "NINGUNO" });
        if (ninguno.status !== 200 || !ninguno.datos?.ok) return ninguno;
        const marcar = await sel({ accion: "MARCAR", ids: eleccion.filas.map((x) => x.filaId) });
        if (marcar.status !== 200 || !marcar.datos?.ok) return marcar;
        const aplicar = await consultar(rutaListaAplicar, `/api/proveedores/listas/${importacionId}/aplicar`, {}, {
          metodo: "POST",
          cuerpo: { modoPrecioVenta: MODO_PRECIO_VENTA_DEFAULT },
          params: { id: String(importacionId) },
        });
        if (aplicar.status !== 200 || !aplicar.datos?.ok) return aplicar;
        const despues = await ventasDeLaUbicacion();

        const porFila = new Map(filas.map((f) => [f.filaId, f]));
        const aplicados = (aplicar.datos.detalle ?? []).map((d) => {
          const f = porFila.get(d.filaId);
          const escala = escalaDe(f?.escala ?? {});
          const productoId = f?.producto?.productoId ?? null;
          const loc = (m) => (productoId === null ? null : m.get(productoId) ?? null);
          return {
            renglon: f?.renglon ?? null,
            producto: f?.producto ?? { nombre: d.producto },
            aplicado: d.resultado === "APLICADA",
            ...(d.resultado === "APLICADA" ? {} : { motivo: d.textoMotivo }),
            unidadesPorBulto: fichaTienePrecioPorBulto(escala) ? Number(escala.factor_pack) : 1,
            costoAntes: porUnidadYBulto(escala, d.costoAnterior),
            costoDespues: porUnidadYBulto(escala, d.costoNuevo ?? d.costoAnterior),
            ventaAntes: porUnidadYBulto(escala, d.ventaAnterior),
            ventaDespues: porUnidadYBulto(escala, d.ventaNueva),
            ...(loc(antes) || loc(despues)
              ? {
                  enLaUbicacion: {
                    ubicacion,
                    costoAntes: porUnidadYBulto(escala, loc(antes)?.precio_costo),
                    costoDespues: porUnidadYBulto(escala, loc(despues)?.precio_costo),
                    ventaAntes: porUnidadYBulto(escala, loc(antes)?.precio_venta),
                    ventaDespues: porUnidadYBulto(escala, loc(despues)?.precio_venta),
                  },
                }
              : {}),
          };
        });
        const hechos = aplicados.filter((x) => x.aplicado).length;
        return {
          status: 200,
          datos: {
            ok: true,
            aplicado: hechos > 0,
            ubicacion,
            proveedor: aplicar.datos.proveedor,
            aplicados,
            modoPrecioVenta: aplicar.datos.modoPrecioVenta,
            pendientesEnLaLista: aplicar.datos.pendientes ?? 0,
            link: linkDe(importacionId),
            mensaje:
              `Se aplicaron ${hechos} de ${aplicados.length} costo(s) aprobados en ${ubicacion}, con el precio de venta recalculado por margen como en el módulo. ` +
              (hechos < aplicados.length ? "Los que dicen 'aplicado: false' no se aplicaron: decile al usuario por qué. " : "") +
              "Lo que no se aprobó no cambió. La lista queda en el módulo, desde el enlace.",
          },
        };
      }

      // ── PASO 1: PREVISUALIZAR ───────────────────────────────────────────
      // El proveedor, entre los que la ubicación puede importar (la lista de
      // "Importar lista").
      const provs = await consultar(rutaListaProveedores, "/api/proveedores/listas/proveedores", {});
      if (provs.status !== 200 || !provs.datos?.ok) return provs;
      const prov = proveedorDelPago(a, provs.datos.items ?? [], {
        alcance: `a los que se les puede importar una lista en ${ubicacion}`,
        falta: "Falta el proveedor de la lista. Preguntale al usuario de quién es.",
      });
      if (prov.pendiente) {
        return { status: 200, datos: { ok: true, aplicado: false, ubicacion, pendiente: prov.pendiente, candidatos: prov.candidatos, mensaje: "No se procesó la lista: falta resolver el proveedor." } };
      }

      // La lista leída entra al procesamiento del módulo (sin IA en el ERP).
      const imp = await consultar(rutaListaDesdeDatos, "/api/proveedores/listas/desde-datos", {}, {
        metodo: "POST",
        cuerpo: { proveedorId: prov.proveedor.id, fecha: a.fecha, renglones: a.renglones },
      });
      if (imp.status !== 200 || !imp.datos?.ok) return imp;
      const importacionId = imp.datos.importacionId;

      let lista = await leerLista(importacionId);
      if (lista.rechazo) return lista.rechazo;
      const filaIdDe = (l) => new Map(l.filas.map((f) => [f.filaExcel, f.id]));
      const renglonDeFila = new Map((imp.datos.filas ?? []).map(({ filaExcel, renglon }) => [filaIdDe(lista).get(filaExcel), renglon]));
      const filaDelRenglon = new Map([...renglonDeFila].map(([filaId, renglon]) => [renglon, filaId]));

      // ── LOS PENDIENTES QUE RESOLVIÓ EL USUARIO, por "Qué producto es" ───
      // El vínculo queda en la memoria única de macheo (`persistirIdentidad`).
      const vinculadas = [];
      // Un renglón de surtido no se vincula: el motor lo dejó sin variedad.
      const renglonesDeSurtido = lista.filas.filter(esDeSurtido).map((f) => renglonDeFila.get(f.id));
      const { vincular, rechazadas } = resolucionesDeLaLista(a.resoluciones ?? [], filaDelRenglon, renglonesDeSurtido);
      for (const v of vincular) {
        const r = await consultar(rutaListaVincular, `/api/proveedores/listas/${importacionId}/filas/${v.filaId}/vincular`, {}, {
          metodo: "POST",
          cuerpo: { productoBaseId: v.productoId },
          params: { id: String(importacionId), filaId: String(v.filaId) },
        });
        if (r.status !== 200 || !r.datos?.ok) rechazadas.push({ renglon: v.renglon, motivo: r.datos?.error ?? `El ERP contestó ${r.status}.` });
        else vinculadas.push({ renglon: v.renglon, productoId: v.productoId, nombre: r.datos.nombre, mensaje: r.datos.mensaje });
      }
      if (vinculadas.length) {
        lista = await leerLista(importacionId);
        if (lista.rechazo) return lista.rechazo;
      }

      const filas = paraElChat(lista, renglonDeFila);
      // Los candidatos de cada pendiente: los del código ambiguo, o los que
      // ofrece "Qué producto es" por el nombre.
      // Pasado el tope, los pendientes van sin candidatos y SE DICE (2026-12-10):
      // `pendientesSinCandidatos` cuenta cuántos y cada uno lo lleva marcado.
      const MAX_PENDIENTES_CON_CANDIDATOS = 30;
      const CANDIDATOS_POR_PENDIENTE = 8;
      let conCandidatos = 0;
      let pendientesSinCandidatos = 0;
      for (const f of filas) {
        if (f.estado !== ESTADO_EN_EL_CHAT.PENDIENTE) continue;
        if (conCandidatos >= MAX_PENDIENTES_CON_CANDIDATOS) {
          pendientesSinCandidatos += 1;
          f.candidatosSinBuscar = true;
          continue;
        }
        conCandidatos++;
        const cruda = lista.filas.find((x) => x.id === f.filaId);
        let cands = cruda?.candidatos ?? null;
        if (!cands?.length) {
          const c = await consultar(rutaListaCandidatos, `/api/proveedores/listas/${importacionId}/filas/${f.filaId}/candidatos`, {}, { params: { id: String(importacionId), filaId: String(f.filaId) } });
          cands = c.status === 200 && c.datos?.ok ? c.datos.candidatos ?? [] : [];
        }
        f.candidatos = cands.slice(0, CANDIDATOS_POR_PENDIENTE).map((c) => ({ productoId: c.productoBaseId, nombre: c.nombre, costoActual: c.costoActual ?? null, presentacion: c.presentacion ?? null, ...(c.sugerido ? { sugerido: true } : {}) }));
        const recorte = datosDeRecorte(cands.length, f.candidatos.length, { que: "candidatos" });
        if (recorte) f.recorteDeCandidatos = recorte;
      }

      const resumen = resumenDeLaLista(filas, imp.datos);
      const aprobables = aprobablesDe(filas);
      const base = {
        ok: true,
        aplicado: false,
        ubicacion,
        proveedor: { proveedorId: prov.proveedor.id, nombre: prov.proveedor.nombre },
        variacionNormal: { minPct: lista.importacion.aumentoEsperadoMinPct, maxPct: lista.importacion.aumentoEsperadoMaxPct },
        resumen,
        renglones: filas.map(conEscala),
        ...(imp.datos.descartadas?.length ? { descartados: imp.datos.descartadas } : {}),
        ...(vinculadas.length ? { vinculadas } : {}),
        ...(rechazadas.length ? { resolucionesRechazadas: rechazadas } : {}),
        ...(pendientesSinCandidatos
          ? {
              pendientesSinCandidatos: {
                cantidad: pendientesSinCandidatos,
                aviso: `Los candidatos se buscaron para los primeros ${MAX_PENDIENTES_CON_CANDIDATOS} pendientes; quedaron ${pendientesSinCandidatos} sin buscar (marcados con candidatosSinBuscar). Resolvé esos y volvé a llamar: se buscan para los siguientes.`,
              },
            }
          : {}),
        link: linkDe(importacionId),
      };
      if (!aprobables.length) {
        return {
          status: 200,
          datos: {
            ...base,
            mensaje: "Todavía NO se cambió ningún costo, y no hay filas para aprobar desde el chat: resolvé los pendientes (con el usuario) o revisá en el módulo las que lo piden.",
          },
        };
      }
      const { id, venceEn } = await crearConfirmacion(ctx.db, {
        usuarioId: ctx.usuario.id,
        clienteId: ctx.clienteId,
        herramienta: ctx.herramienta,
        localId: ctx.localId,
        argumentos: JSON.parse(jsonEstable({ ...a, confirmacionId: undefined, aprobados: undefined })),
        previsualizacion: { importacionId, aprobables, renglonDeFila: [...renglonDeFila] },
      });
      return {
        status: 200,
        datos: {
          ...base,
          previsualizacion: true,
          confirmacionId: id,
          venceEn: venceEn.toISOString(),
          mensaje:
            `Todavía NO se cambió ningún costo ni precio. Hay ${aprobables.length} costo(s) para aprobar (los 'para_aprobar'). ` +
            "Mostrale al usuario cada uno con su diferencia y si cae en la variación normal; aplicá solo lo que apruebe, llamando de nuevo con los mismos argumentos, este confirmacionId y 'aprobados'.",
        },
      };
    },
  },

  // Deshacer lo que todavía no movió nada (2026-12-05): descartar una venta en
  // espera, anular un pedido a proveedor, cancelar un pedido al depósito y
  // borrar el comprobante de una recepción preparada.
  ...HERRAMIENTAS_DESHACER,
  // Anular lo que ya movió stock o plata, con su compensación (tanda 7):
  // `herramientasAnulacion.js`.
  ...HERRAMIENTAS_ANULACION,
  // Corregir los códigos del proveedor que aprendió el motor de macheo, y
  // deshacer una corrección (2026-12-07): `herramientasCodigosProveedor.js`.
  ...HERRAMIENTAS_CODIGOS_PROVEEDOR,
  // Volver a correr el macheo de una recepción preparada, solo sobre los
  // renglones sin producto (Arcor #1085, 2026-12-16): `herramientasReprocesoMacheo.js`.
  ...HERRAMIENTAS_REPROCESO_MACHEO,
  // Editar en qué factura el proveedor renglones de una recepción preparada,
  // y deshacerlo (DAB #1104, 2026-12-16): `herramientasEdicionRenglon.js`.
  ...HERRAMIENTAS_EDICION_RENGLON,
  // Cambiar el factor del pack y la unidad de productos existentes, y deshacer
  // el cambio (2026-12-08): `herramientasPresentacion.js`.
  ...HERRAMIENTAS_PRESENTACION,
  // Unificar productos duplicados en uno principal, y deshacerlo (2026-12-08):
  // `herramientasUnificacion.js`.
  ...HERRAMIENTAS_UNIFICACION,
  // Cambiar la configuración operativa de un producto (compra, stock, pedido,
  // envío, venta del depósito, pesos), y deshacerlo (2026-12-15):
  // `herramientasConfiguracion.js`.
  ...HERRAMIENTAS_CONFIGURACION,
  // Límites de stock en lote y su deshacer, y terminar el Control de stock
  // (2026-12-09): `herramientasStock.js`.
  ...HERRAMIENTAS_STOCK_ESCRITURA,
  // Editar un pedido a proveedor, confirmarlo y enviarlo, y confirmar una
  // recepción (2026-12-10): `herramientasCompras.js`.
  ...HERRAMIENTAS_COMPRAS_ESCRITURA,
];

/**
 * LOS PERMISOS DEL ERP QUE PIDEN LAS HERRAMIENTAS DE ESCRITURA, sin repetir.
 * Salen de la lista de arriba y de ningún otro lado: una herramienta nueva con
 * otro permiso entra sola. Una herramienta puede pedir uno de varios
 * (`cancelar_pedido_deposito`: el del local o el del depósito).
 */
export const PERMISOS_DE_ESCRITURA = Object.freeze([...new Set(HERRAMIENTAS_ESCRITURA.flatMap((h) => h.permiso ?? []))]);

/**
 * ¿ESTE USUARIO PUEDE ESCRIBIR CON EL MCP? Si tiene alguno de esos permisos, o
 * es administrador ("*"). Es la misma pregunta que hace el servidor antes de
 * correr cada herramienta (`checkPerm` sobre `sesionDelUsuario`), así la
 * pantalla de consentimiento no ofrece editar a quien después no podría.
 */
export function usuarioPuedeEscribir(usuario) {
  if (!usuario) return false;
  const sesion = sesionDelUsuario(usuario);
  return PERMISOS_DE_ESCRITURA.some((p) => checkPerm(sesion, p).ok);
}
