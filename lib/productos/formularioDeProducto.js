// lib/productos/formularioDeProducto.js
//
// LA FICHA DE PRODUCTO, DE LA RUTA AL FORMULARIO Y DEL FORMULARIO A LA RUTA.
//
// Puro. Son las dos traducciones que hacía `FormProducto` adentro y que ahora
// usa también el servidor MCP para editar un producto desde el chat:
//
//   · `fichaDelFormulario`: lo que devuelve `/api/productos/obtener` (camelCase)
//     a los campos del formulario (snake_case, con "" donde no hay dato);
//   · `pedidoDeGuardado`: los campos del formulario al cuerpo que recibe
//     `PUT /api/productos/editar/[id]` o `POST /api/productos/crear`.
//
// ── POR QUÉ SALIERON DEL COMPONENTE ────────────────────────────────────────
//
// La ruta de editar recibe la ficha ENTERA: el formulario reenvía los valores que
// leyó y los que la persona cambió, y lo que no viaja no se toca (2026-12-31). Para
// que un cambio hecho desde el chat escriba exactamente lo mismo que el mismo
// cambio hecho en la pantalla, el chat tiene que armar el cuerpo con la MISMA
// traducción, no con una parecida escrita al lado (CLAUDE.md, regla 1). Se
// movieron tal cual estaban, carácter por carácter. De lo que se tipea en el
// formulario se movió solo el CÁLCULO —qué campos cambian al escribir un costo,
// un margen o una venta (`fichaCon…`)—; los `onChange` se quedaron en el
// componente.

import { defaultModoEnvio } from "../conversiones/stock.js";
import { redondear100 } from "../precios/redondeo.js";
import { precioDesdeMargen } from "../precios/precioDesdeMargen.js";
import { recargoDesdePrecio } from "../precios/recargoFijoUnidad.js";

// El redondeo a centavos, que es de PERSISTENCIA (Decimal(12,2)). El de 100
// vive en lib/precios/redondeo.js.
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/**
 * Los campos del formulario después de cambiar el COSTO, como al tipearlo.
 * `pc` ya es un número válido mayor o igual a cero.
 */
export function fichaConCosto(p, pc) {
  // Sin margen configurado no hay regla automática: se cambia el costo y el
  // precio de venta cargado a mano queda como está.
  const r = precioDesdeMargen({
    costo: pc,
    margenConfigurado: Number(p.margen) > 0 ? p.margen : null,
    redondeo100: p.redondeo_100,
  });
  if (!r.aplica) return { ...p, precio_costo: pc };
  return { ...p, precio_costo: pc, precio_venta: round2(r.precioFinal) };
}

/**
 * Los campos del formulario después de cambiar el MARGEN, como al tipearlo.
 * `m` ya es un número finito (puede ser negativo).
 */
export function fichaConMargen(p, m) {
  const pc = Number(p.precio_costo) || 0;
  // Venta derivada del margen (permite margen negativo → venta < costo).
  // No se redondea al tipear: el redondeo a 100 se difiere al blur y al
  // guardar, y cuando ocurre YA NO reescribe este margen.
  const r = precioDesdeMargen({ costo: pc, margenConfigurado: m, redondeo100: false });
  const pv = pc > 0 && r.aplica ? Math.max(0, round2(r.precioBase)) : 0;
  return { ...p, margen: m, precio_venta: pv };
}

/**
 * Los campos del formulario después de escribir la VENTA en modo margen.
 * `pv` ya es un número válido mayor o igual a cero.
 */
export function fichaConVenta(p, pv) {
  const pc = Number(p.precio_costo) || 0;
  // Margen puede quedar negativo (venta < costo); punto decimal interno (-99.58).
  // No se redondea al tipear para no pisar la escritura del usuario.
  const m = pc > 0 ? Number(((pv / pc - 1) * 100).toFixed(2)) : 0;
  return { ...p, precio_venta: pv, margen: m };
}

/**
 * Los campos del formulario después de escribir la VENTA en modo recargo fijo
 * por unidad: de ahí se deduce el recargo, que es el ÚNICO camino por el que el
 * recargo guardado cambia. `val` es lo tipeado ("" deja el recargo como está).
 */
export function fichaConVentaPorRecargo(p, val) {
  const nuevoRecargo =
    val === ""
      ? p.recargoFijoUnidad
      : recargoDesdePrecio({
          precioVenta: val,
          costo: p.precio_costo,
          unidadMedida: p.unidad_medida,
          factorPack: p.factor_pack,
        });
  return { ...p, precio_venta: val === "" ? "" : Number(val), recargoFijoUnidad: nuevoRecargo ?? p.recargoFijoUnidad };
}

// ── EL TIPO DE VENTA Y EL FACTOR (2026-12-15) ──────────────────────────────
//
// Lo que el formulario hace con la ficha al elegir el tipo de venta y al
// cargar el factor. Vivía en los `onChange` de `FormProducto`; se sacó tal cual
// para que `crear_producto` arme la ficha con las MISMAS cuentas, en el mismo
// orden que una persona en la pantalla —primero el tipo de venta, después el
// factor— y no con un molde propio. Así nació la diferencia: el chat armaba un
// alta distinta de la del formulario con los mismos datos.

/**
 * Los campos del formulario después de elegir el TIPO DE VENTA `v`.
 * `esAlta`: el formulario no tiene `id` (un alta precargada también lo es).
 */
export function fichaConUnidad(p, v, { esAlta }) {
  let modoPedido = p.modo_pedido;
  if (v === "unidad" || !p.factor_pack || p.factor_pack <= 1) {
    modoPedido = "UNIDAD";
  } else if (!p.modo_pedido || p.modo_pedido === "") {
    modoPedido = "BULTO";
  }
  let modoEnvio = p.modo_envio;
  if (esAlta || !p.modo_envio) {
    modoEnvio = defaultModoEnvio(v);
  }
  // Si cambia de kg a otro, resetear modoCompraProveedor
  let modoCompra = p.modoCompraProveedor;
  if (v !== "kg" && modoCompra === "UNIDAD") {
    modoCompra = "BULTO";
  }
  return { ...p, unidad_medida: v, modo_pedido: modoPedido, modo_envio: modoEnvio, modoCompraProveedor: modoCompra };
}

/**
 * Los campos del formulario después de cargar el FACTOR del pack. Lo que no es
 * un número válido no cambia nada, como en la pantalla.
 */
export function fichaConFactor(p, raw) {
  const val = String(raw ?? "");
  if (val === "") return { ...p, factor_pack: "", modo_pedido: "UNIDAD" };
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return p;
  let modoPedido = p.modo_pedido;
  if (!n || n <= 1) {
    modoPedido = "UNIDAD";
  } else if (!p.modo_pedido || p.modo_pedido === "") {
    modoPedido = "BULTO";
  }
  return { ...p, factor_pack: n, modo_pedido: modoPedido };
}

// ── EL BULTO Y SU UNIDAD ───────────────────────────────────────────────────
//
// Un pack o un cajón guarda el costo y la venta POR BULTO. El formulario muestra
// al lado los campos "unitario ref." y convierte en los dos sentidos: el bulto
// dividido el factor para mostrarlo, y lo tipeado como unitario por el factor
// para guardarlo. Esas tres cuentas vivían adentro de `FormProducto`; se sacaron
// tal cual para que el MCP, que en un local recibe el precio POR UNIDAD, lo pase
// al bulto con la misma cuenta que la pantalla y no con una parecida.

/** ¿La ficha guarda sus precios por bulto, con un factor que convertir? */
export function fichaTienePrecioPorBulto(p) {
  return ["pack", "cajon"].includes(p.unidad_medida) && Number(p.factor_pack) > 1;
}

/** El precio de una unidad, desde el del bulto. "" si no hay número. */
export function unitarioDelBulto(p, precioBulto) {
  if (precioBulto === "" || precioBulto === null || precioBulto === undefined) return "";
  const b = Number(precioBulto);
  if (!Number.isFinite(b)) return "";
  return Number((b / (Number(p.factor_pack) || 1)).toFixed(2));
}

/** El precio del bulto, desde el de una unidad. `unitario` ya es un número. */
export function bultoDelUnitario(p, unitario) {
  return Math.round(unitario * (Number(p.factor_pack) || 1) * 100) / 100;
}

const toNum = (v) => {
  if (v === "" || v === null || v === undefined) return "";
  const n = Number(v);
  return Number.isFinite(n) ? n : "";
};

const camelToForm = (o = {}) => ({
  nombre: o.nombre ?? "",
  descripcion: o.descripcion ?? "",
  sku: o.sku ?? "",
  codigo_barra: o.codigo_barra ?? o.codigoBarra ?? "",
  codigo_barra_secundario: o.codigo_barra_secundario ?? o.codigoBarraSecundario ?? "",
  codigo_barra_propio: o.codigo_barra_propio ?? o.codigoBarraPropio ?? "",
  categoria_id: o.categoria_id ?? o.categoriaId ?? "",
  proveedor_id: o.proveedor_id ?? o.proveedorId ?? "",
  proveedor2_id: o.proveedor2_id ?? o.proveedor2Id ?? "",
  proveedor3_id: o.proveedor3_id ?? o.proveedor3Id ?? "",
  area_fisica_id: o.area_fisica_id ?? o.areaFisicaId ?? "",
  unidad_medida: o.unidad_medida ?? o.unidadMedida ?? "unidad",
  factor_pack: toNum(o.factor_pack ?? o.factorPack ?? ""),
  // Tercer nivel de empaque: "se vende más chico".
  sueltos_por_unidad: toNum(o.sueltos_por_unidad ?? o.sueltosPorUnidad ?? ""),
  nombre_unidad: o.nombre_unidad ?? o.nombreUnidad ?? "",
  nombre_bulto: o.nombre_bulto ?? o.nombreBulto ?? "",
  precio_venta_suelto: toNum(o.precio_venta_suelto ?? o.precioVentaSuelto ?? ""),
  peso_kg: toNum(o.peso_kg ?? o.pesoKg ?? ""),
  volumen_ml: toNum(o.volumen_ml ?? o.volumenMl ?? ""),
  precio_costo: toNum(o.precio_costo ?? o.precioCosto ?? ""),
  precio_venta: toNum(o.precio_venta ?? o.precioVenta ?? ""),
  margen: toNum(o.margen ?? ""),
  // Estos dos llegan en camelCase desde /api/productos/obtener (precioSugerido,
  // ivaPorcentaje). Sin el fallback se leían como vacíos y el form los reenviaba
  // en null: al dueño le BORRABA el valor cargado, y a un local sobre un producto
  // del depósito le hacía rebotar el guardado con "no podés modificar la ficha
  // maestra" —bloqueando de hecho su propio precio de venta.
  precio_sugerido: toNum(o.precio_sugerido ?? o.precioSugerido ?? ""),
  iva_porcentaje: toNum(o.iva_porcentaje ?? o.ivaPorcentaje ?? ""),
  // Regla de precio de esta ubicación. Sin dato → la de siempre.
  reglaPrecio: o.reglaPrecio ?? o.regla_precio ?? "MARGEN_PORCENTUAL",
  recargoFijoUnidad: toNum(o.recargoFijoUnidad ?? o.recargo_fijo_unidad ?? ""),
  fecha_vencimiento:
    o.fecha_vencimiento
      ? String(o.fecha_vencimiento).split("T")[0]
      : o.fechaVencimiento
      ? String(o.fechaVencimiento).split("T")[0]
      : "",
  redondeo_100: Boolean(o.redondeo_100 ?? o.redondeo100 ?? true),
  activo: Boolean(o.activo ?? true),
  imagen_url: o.imagen_url ?? o.imagenUrl ?? "",
  es_combo: Boolean(o.es_combo ?? o.esCombo ?? false),
  // Servicios de importe variable (carga de colectivo / carga virtual)
  modalidad: o.modalidad === "IMPORTE_VARIABLE" ? "IMPORTE_VARIABLE" : "NORMAL",
  recargoServicioDefaultPct: toNum(o.recargoServicioDefaultPct ?? o.recargo_servicio_default_pct ?? ""),
  recargoServicioPct: toNum(o.recargoServicioPct ?? o.recargo_servicio_pct ?? ""),
  modo_pedido: o.modo_pedido ?? o.modoPedido ?? null,
  modo_envio: o.modo_envio ?? o.modoEnvio ?? defaultModoEnvio(o.unidad_medida ?? o.unidadMedida ?? "unidad"),
  modo_stock: o.modo_stock ?? o.modoStock ?? null,
  modoCompraProveedor: o.modoCompraProveedor ?? o.modo_compra_proveedor ?? "BULTO",
  pesoReferenciaKg: toNum(o.pesoReferenciaKg ?? o.peso_referencia_kg ?? ""),
  pesoEsFijo: Boolean(o.pesoEsFijo ?? o.peso_es_fijo ?? false),
  modoVentaDeposito: o.modoVentaDeposito ?? o.modo_venta_deposito ?? "PESO",
  actualizaPromedioPorRecepcion: o.actualizaPromedioPorRecepcion ?? o.actualiza_promedio_por_recepcion ?? true,
});

const calcularModoPedidoDefault = (data) => {
  if (!data) return "BULTO";
  const unidad = data.unidad_medida ?? data.unidadMedida ?? "unidad";
  const factor = data.factor_pack ?? data.factorPack ?? null;
  if (unidad === "unidad" || !factor || factor <= 1) {
    return "UNIDAD";
  }
  return data.modo_pedido ?? data.modoPedido ?? "BULTO";
};

/** La ficha que devuelve la ruta (o la precarga de un alta), como campos del formulario. */
export function fichaDelFormulario(inicial) {
  const modoPedido = calcularModoPedidoDefault(inicial);
  return camelToForm({ ...inicial, modo_pedido: modoPedido });
}

/**
 * El cuerpo que se manda a la ruta, desde los campos del formulario.
 *
 * `puedeEditarCosto` es el que devuelve `/api/productos/obtener`: con false, el
 * costo no viaja (el producto es del depósito y lo edita un local).
 */
export function pedidoDeGuardado(p, { puedeEditarCosto = true } = {}) {
  // Servicio de importe variable: el importe se carga en el POS. No controla stock,
  // no usa lista de precios / margen ni redondeo.
  const esServicio = p.modalidad === "IMPORTE_VARIABLE";

  let precioVentaOut = Number(p.precio_venta);
  if (p.redondeo_100 && precioVentaOut > 0)
    precioVentaOut = redondear100(precioVentaOut);

  const payload = {
    nombre: p.nombre,
    descripcion: p.descripcion || null,
    sku: p.sku || null,
    codigo_barra: p.codigo_barra || null,
    codigo_barra_secundario: p.codigo_barra_secundario || null,
    // Código propio de esta ubicación (ProductoLocal). Siempre se envía cuando el
    // form lo gestiona (edición): "" → el backend lo normaliza a null. El backend
    // lo aplica al ProductoLocal operante, independiente de los globales.
    codigo_barra_propio: p.codigo_barra_propio ?? "",
    categoria_id: p.categoria_id ? Number(p.categoria_id) : null,
    proveedor_id: p.proveedor_id ? Number(p.proveedor_id) : null,
    proveedor2_id: p.proveedor2_id ? Number(p.proveedor2_id) : null,
    proveedor3_id: p.proveedor3_id ? Number(p.proveedor3_id) : null,
    area_fisica_id: p.area_fisica_id ? Number(p.area_fisica_id) : null,
    unidad_medida: p.unidad_medida,
    factor_pack:
      p.unidad_medida === "unidad"
        ? 1
        : p.factor_pack === ""
        ? null
        : Number(p.factor_pack),
    peso_kg: p.peso_kg === "" ? null : Number(p.peso_kg),
    volumen_ml: p.volumen_ml === "" ? null : Number(p.volumen_ml),
    precio_costo: Number(p.precio_costo),
    precio_venta: precioVentaOut,
    // se elimina abajo si el costo no es editable (producto del depósito)
    margen: p.margen === "" ? null : Number(p.margen),
    precio_sugerido: p.precio_sugerido === "" ? null : Number(p.precio_sugerido),
    iva_porcentaje: p.iva_porcentaje === "" ? null : Number(p.iva_porcentaje),
    fecha_vencimiento: p.fecha_vencimiento
      ? new Date(p.fecha_vencimiento).toISOString()
      : null,
    redondeo_100: Boolean(p.redondeo_100),
    activo: Boolean(p.activo),
    imagen_url: p.imagen_url || null,
    es_combo: Boolean(p.es_combo),
    modalidad: esServicio ? "IMPORTE_VARIABLE" : "NORMAL",
    recargoServicioDefaultPct: esServicio
      ? (p.recargoServicioDefaultPct === "" ? 0 : Number(p.recargoServicioDefaultPct))
      : null,
    recargoServicioPct: esServicio
      ? (p.recargoServicioPct === "" ? null : Number(p.recargoServicioPct))
      : null,
    // Regla de precio de esta ubicación. El recargo viaja solo en su modo; en modo
    // margen va null para que el backend lo limpie.
    reglaPrecio: p.reglaPrecio || "MARGEN_PORCENTUAL",
    recargoFijoUnidad:
      p.reglaPrecio === "RECARGO_FIJO_UNIDAD"
        ? (p.recargoFijoUnidad === "" ? null : Number(p.recargoFijoUnidad))
        : null,
    modo_pedido: p.modo_pedido || "BULTO",
    modo_envio: p.modo_envio || defaultModoEnvio(p.unidad_medida),
    modo_stock: p.modo_stock || "BULTO",
    modoCompraProveedor: p.modoCompraProveedor || "BULTO",
    pesoReferenciaKg: p.pesoReferenciaKg === "" ? null : Number(p.pesoReferenciaKg),
    // La venta por pieza del depósito solo vale por kilo (Mogul Gusanitos,
    // 2026-11-16): en cualquier otro tipo de venta se manda apagada, y el
    // servidor rechaza lo que llegue prendido (`piezaFijaFueraDeKilo`).
    pesoEsFijo: p.unidad_medida === "kg" ? Boolean(p.pesoEsFijo) : false,
    modoVentaDeposito: p.unidad_medida === "kg" ? p.modoVentaDeposito || "PESO" : "PESO",
    actualizaPromedioPorRecepcion: p.actualizaPromedioPorRecepcion !== false,
    // Tercer nivel de empaque. Vacío = sin sueltos: el backend lo lleva a null,
    // y si el producto tenía el dato, lo vacía con su reinterpretación.
    sueltos_por_unidad: p.sueltos_por_unidad === "" ? null : Number(p.sueltos_por_unidad),
    nombre_unidad: p.nombre_unidad ?? "",
    nombre_bulto: p.nombre_bulto ?? "",
    precio_venta_suelto: p.precio_venta_suelto === "" ? null : Number(p.precio_venta_suelto),
  };

  // Servicio de importe variable: no maneja precio, margen ni redondeo. Se envían
  // valores neutros para no romper NOT NULL en la base (el importe se define en el POS).
  if (esServicio) {
    payload.precio_costo = 0;
    payload.precio_venta = 0;
    payload.margen = null;
    payload.redondeo_100 = false;
  }

  // Costo administrado por el depósito (producto de depósito editado desde un
  // local): no enviar el costo. El backend igual lo bloquea (defensa en profundidad).
  if (!puedeEditarCosto) delete payload.precio_costo;

  return payload;
}
