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
 *
 *  LO QUE NO VINO NO SE TOCA (2026-12-31): un campo ausente queda `undefined`, y
 *  Prisma no lo escribe. Solo se vacía lo que se manda vacío a propósito. Antes
 *  lo ausente era null, y guardar la ficha borraba el peso promedio, que el
 *  formulario no manda: lo calculan las recepciones.
 *  ============================================================ */
export function splitUiToDb(payload = {}) {
  /** El campo, si vino: tal cual, o como lo deje `leer`. */
  const siVino = (campo, leer = (v) => v) => (payload[campo] === undefined ? undefined : leer(payload[campo]));
  const id = (v) => (v ? Number(v) : null);

  const baseData = {
    nombre: siVino("nombre"),
    descripcion: siVino("descripcion"),
    sku: siVino("sku"),
    codigo_barra: siVino("codigo_barra"),
    codigo_barra_secundario: siVino("codigo_barra_secundario"),

    categoria_id: siVino("categoria_id", id),
    proveedor_id: siVino("proveedor_id", id),
    proveedor2_id: siVino("proveedor2_id", id),
    proveedor3_id: siVino("proveedor3_id", id),
    area_fisica_id: siVino("area_fisica_id", id),

    unidad_medida: payload.unidad_medida,
    factor_pack: siVino("factor_pack"),
    modo_pedido: siVino("modo_pedido", (v) => v ?? "BULTO"),
    modo_envio: siVino("modo_envio", (v) => v ?? (payload.unidad_medida === "cajon" ? "SOLO_BULTO" : "MIXTO")),
    modo_stock: siVino("modo_stock", (v) => v ?? "BULTO"),

    peso_kg: siVino("peso_kg"),
    volumen_ml: siVino("volumen_ml"),

    modoCompraProveedor: siVino("modoCompraProveedor", (v) => v ?? "BULTO"),
    pesoReferenciaKg: siVino("pesoReferenciaKg"),
    pesoEsFijo: siVino("pesoEsFijo", Boolean),
    modoVentaDeposito: siVino("modoVentaDeposito", (v) => v || "PESO"),
    pesoPromedioKg: siVino("pesoPromedioKg"),
    actualizaPromedioPorRecepcion: siVino("actualizaPromedioPorRecepcion", (v) => v ?? true),

    precio_costo: siVino("precio_costo"),
    precio_venta: siVino("precio_venta"),
    margen: siVino("margen"),

    precio_sugerido: siVino("precio_sugerido"),
    iva_porcentaje: siVino("iva_porcentaje"),

    fecha_vencimiento: siVino("fecha_vencimiento", (v) => (v ? new Date(v) : null)),

    redondeo_100: siVino("redondeo_100", Boolean),
    activo: siVino("activo", (v) => v ?? true),

    imagen_url: siVino("imagen_url"),
    es_combo: siVino("es_combo", Boolean),

    // Servicios de importe variable (validación de rango en la ruta server-side).
    modalidad: siVino("modalidad", (v) => (v === "IMPORTE_VARIABLE" ? "IMPORTE_VARIABLE" : "NORMAL")),
    recargoServicioDefaultPct: siVino("recargoServicioDefaultPct"),

    // Tercer nivel de empaque: los nombres de la unidad y del bulto. Vacío = sin
    // nombre (null). Los sueltos por unidad NO van acá: cambian qué significa el
    // stock y se guardan aparte, con su reinterpretación
    // (`lib/productos/cambioDeEscala.js`).
    nombre_unidad: interpretarNombreDeEscalon(payload.nombre_unidad),
    nombre_bulto: interpretarNombreDeEscalon(payload.nombre_bulto),
  };

  // 🔥 Override local
  const localData = {
    precio_costo: baseData.precio_costo,
    precio_venta: baseData.precio_venta,
    margen: baseData.margen,
    activo: baseData.activo,
    // Override por local del recargo del servicio (null = heredar base).
    recargoServicioPct: siVino("recargoServicioPct"),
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
