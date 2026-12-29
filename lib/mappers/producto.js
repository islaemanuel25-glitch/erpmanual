// lib/mappers/producto.js

import { precioDeLaUbicacion } from "../precios/precioDeLaUbicacion.js";
import { reglaQueVale } from "../precios/reglaDeLaUbicacion.js";

/**
 * Un nombre de la unidad o del bulto (tercer nivel de empaque): texto
 * recortado, null si vino vacío —la columna no admite texto vacío—, undefined si
 * no vino.
 */
export function interpretarNombreDeEscalon(crudo) {
  if (crudo === undefined) return undefined;
  const t = crudo === null ? "" : String(crudo).trim();
  return t === "" ? null : t;
}

function toNum(v) {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isNaN(n) ? null : n;
}

/** ============================================================
 *  MERGE BASE + LOCAL → UI
 *
 *  `delDeposito` es la fila del depósito cuando el producto va por recargo fijo
 *  (`recargosDelDeposito`): el local que lo sigue muestra ese recargo.
 *  ============================================================ */
export function mergeBaseLocalToUi(base = {}, local = null, delDeposito = null) {
  if (!base) return null;
  const regla = reglaQueVale({ ficha: base, fila: local, duena: delDeposito });

  const pick = (global, override) => {
    if (override === null || override === undefined) return global;
    return override;
  };

  return {
    id: base.id,
    baseId: base.id,
    localProductoId: local?.id ?? null,
    localId: local?.localId ?? null,
    creadoEnLocalId: base.creadoEnLocalId ?? null, // origen (Regla A: define si se puede "subir al depósito")

    nombre: pick(base.nombre, local?.nombre),
    descripcion: pick(base.descripcion, local?.descripcion),
    sku: base.sku ?? null,
    codigoBarra: base.codigo_barra ?? null,
    codigoBarraSecundario: base.codigo_barra_secundario ?? null,
    // Código propio de ESTA ubicación (ProductoLocal). Tercer código independiente:
    // no reemplaza a los dos globales. null si el override no existe o no tiene código.
    codigoBarraPropio: local?.codigo_barra_propio ?? null,

    categoriaId: base.categoria_id ?? null,
    proveedorId: base.proveedor_id ?? null,
    proveedor2Id: base.proveedor2_id ?? null,
    proveedor3Id: base.proveedor3_id ?? null,
    areaFisicaId: base.area_fisica_id ?? null,

    unidadMedida: base.unidad_medida,
    factorPack: base.factor_pack,
    modoPedido: base.modo_pedido ?? "BULTO",
    modoEnvio: base.modo_envio ?? (base.unidad_medida === "cajon" ? "SOLO_BULTO" : "MIXTO"),
    modoStock: base.modo_stock ?? "BULTO",

    pesoKg: toNum(base.peso_kg),
    volumenMl: toNum(base.volumen_ml),

    modoCompraProveedor: base.modoCompraProveedor ?? "BULTO",
    pesoReferenciaKg: toNum(base.pesoReferenciaKg),
    pesoEsFijo: base.pesoEsFijo ?? false,
    modoVentaDeposito: base.modoVentaDeposito ?? "PESO",
    pesoPromedioKg: toNum(base.pesoPromedioKg),
    actualizaPromedioPorRecepcion: base.actualizaPromedioPorRecepcion ?? true,

    // Tercer nivel de empaque: cuántos sueltos trae la unidad y cómo se llaman
    // la unidad y el bulto (ficha), y el precio del suelto de ESTA ubicación.
    sueltosPorUnidad: base.sueltos_por_unidad ?? null,
    nombreUnidad: base.nombre_unidad ?? null,
    nombreBulto: base.nombre_bulto ?? null,
    precioVentaSuelto: toNum(local?.precio_venta_suelto),

    // ── LOS PRECIOS NO USAN `pick`, USAN EL CRITERIO COMPARTIDO ────────────
    //
    // `pick` solo mira NULO, así que un cero guardado en la fila del local
    // ganaba sobre el precio del depósito y se mostraba $0,00. El módulo de
    // stock ya caía a la base en ese caso, así que las dos pantallas mostraban
    // números distintos para el mismo producto. Ahora las dos preguntan en el
    // mismo lugar: un cero no es un precio, es que no le pusieron uno.
    //
    // EL MARGEN NO USA ESE CRITERIO, y no es un olvido: un margen de CERO sí es un
    // valor cargado —"vendé esto al costo"— y no una ausencia. Con la regla y el
    // recargo, lo contesta `reglaQueVale`: lo del local, o lo del depósito si lo
    // sigue.
    precioCosto: toNum(precioDeLaUbicacion(base.precio_costo, local?.precio_costo)),
    precioVenta: toNum(precioDeLaUbicacion(base.precio_venta, local?.precio_venta)),
    margen: toNum(regla.margen),
    reglaPrecio: regla.reglaPrecio,
    recargoFijoUnidad: toNum(regla.recargoFijoUnidad),

    precioSugerido: toNum(base.precio_sugerido),
    ivaPorcentaje: toNum(base.iva_porcentaje),
    fechaVencimiento: base.fecha_vencimiento ?? null,

    redondeo100: base.redondeo_100 ?? true,
    activo: pick(base.activo, local?.activo),

    imagenUrl: base.imagen_url ?? null,
    esCombo: base.es_combo ?? false,

    // Servicios de importe variable: modalidad (base) + recargo default (base) +
    // override por local.
    modalidad: base.modalidad ?? "NORMAL",
    recargoServicioDefaultPct: toNum(base.recargoServicioDefaultPct),
    recargoServicioPct: toNum(local?.recargoServicioPct),

    createdAt: base.createdAt ?? null,
    updatedAt: base.updatedAt ?? null,
  };
}

/** ============================================================
 *  UI → DB  (split)
 *  ============================================================ */
export function splitUiToDb(payload = {}) {
  const baseData = {
    nombre: payload.nombre ?? null,
    descripcion: payload.descripcion ?? null,
    sku: payload.sku ?? null,
    codigo_barra: payload.codigo_barra ?? null,
    codigo_barra_secundario: payload.codigo_barra_secundario ?? null,

    categoria_id: payload.categoria_id ? Number(payload.categoria_id) : null,
    proveedor_id: payload.proveedor_id ? Number(payload.proveedor_id) : null,
    proveedor2_id: payload.proveedor2_id ? Number(payload.proveedor2_id) : null,
    proveedor3_id: payload.proveedor3_id ? Number(payload.proveedor3_id) : null,
    area_fisica_id: payload.area_fisica_id ? Number(payload.area_fisica_id) : null,

    unidad_medida: payload.unidad_medida,
    factor_pack: payload.factor_pack ?? null,
    modo_pedido: payload.modo_pedido ?? "BULTO",
    modo_envio: payload.modo_envio ?? (payload.unidad_medida === "cajon" ? "SOLO_BULTO" : "MIXTO"),
    modo_stock: payload.modo_stock ?? "BULTO",

    peso_kg: payload.peso_kg ?? null,
    volumen_ml: payload.volumen_ml ?? null,

    modoCompraProveedor: payload.modoCompraProveedor ?? "BULTO",
    pesoReferenciaKg: payload.pesoReferenciaKg ?? null,
    pesoEsFijo: Boolean(payload.pesoEsFijo ?? false),
    modoVentaDeposito: payload.modoVentaDeposito || "PESO",
    pesoPromedioKg: payload.pesoPromedioKg ?? null,
    actualizaPromedioPorRecepcion: payload.actualizaPromedioPorRecepcion ?? true,

    precio_costo: payload.precio_costo ?? null,
    precio_venta: payload.precio_venta ?? null,
    margen: payload.margen ?? null,

    precio_sugerido: payload.precio_sugerido ?? null,
    iva_porcentaje: payload.iva_porcentaje ?? null,

    fecha_vencimiento: payload.fecha_vencimiento
      ? new Date(payload.fecha_vencimiento)
      : null,

    redondeo_100: Boolean(payload.redondeo_100),
    activo: payload.activo ?? true,

    imagen_url: payload.imagen_url ?? null,
    es_combo: Boolean(payload.es_combo),

    // Servicios de importe variable (validación de rango en la ruta server-side).
    modalidad: payload.modalidad === "IMPORTE_VARIABLE" ? "IMPORTE_VARIABLE" : "NORMAL",
    recargoServicioDefaultPct: payload.recargoServicioDefaultPct ?? null,

    // Tercer nivel de empaque: los nombres de la unidad y del bulto. undefined =
    // el cliente no los maneja y no se tocan; vacío = sin nombre (null). Los
    // sueltos por unidad NO van acá: cambian qué significa el stock y se guardan
    // aparte, con su reinterpretación (`lib/productos/cambioDeEscala.js`).
    nombre_unidad: interpretarNombreDeEscalon(payload.nombre_unidad),
    nombre_bulto: interpretarNombreDeEscalon(payload.nombre_bulto),
  };

  // 🔥 Override local
  const localData = {
    precio_costo: payload.precio_costo ?? null,
    precio_venta: payload.precio_venta ?? null,
    margen: payload.margen ?? null,
    activo: payload.activo ?? true,
    // Override por local del recargo del servicio (null = heredar base).
    recargoServicioPct: payload.recargoServicioPct ?? null,
    // Regla de precio POR UBICACIÓN. undefined = el cliente no la maneja y no se
    // toca (compat con clientes viejos); null en recargoFijoUnidad = modo margen.
    reglaPrecio: payload.reglaPrecio ?? undefined,
    recargoFijoUnidad:
      payload.recargoFijoUnidad === "" || payload.recargoFijoUnidad === undefined
        ? undefined
        : payload.recargoFijoUnidad,
    // El precio del suelto de ESTA ubicación. undefined = no se toca; vacío =
    // sin precio (null): el POS no ofrece el suelto.
    precio_venta_suelto:
      payload.precio_venta_suelto === undefined
        ? undefined
        : payload.precio_venta_suelto === "" || payload.precio_venta_suelto === null
          ? null
          : Number(payload.precio_venta_suelto),
  };

  return { baseData, localData };
}
