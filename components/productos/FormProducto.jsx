"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import SunmiPanel from "@/components/sunmi/SunmiPanel";
import SunmiSection from "@/components/sunmi/SunmiSection";
import SunmiCard from "@/components/sunmi/SunmiCard";
import SunmiToggle from "@/components/sunmi/SunmiToggle";
import SunmiEscanerCodigoBarra, { MENSAJES_SIN_CAMARA, hayEscanerDisponible } from "@/components/sunmi/SunmiEscanerCodigoBarra";
import { formatearMoneda, lineaDeEquivalencia } from "@/lib/moneda";
import SunmiInput from "@/components/sunmi/SunmiInput";
import SunmiSelectAdv, { SunmiSelectOption } from "@/components/sunmi/SunmiSelectAdv";
import SunmiSelectConCrearRapido from "@/components/sunmi/SunmiSelectConCrearRapido";
import SunmiButton from "@/components/sunmi/SunmiButton";
import SunmiLinkButton from "@/components/sunmi/SunmiLinkButton";
import SunmiToggleEstado from "@/components/sunmi/SunmiToggleEstado";
import SunmiSolapas from "@/components/sunmi/SunmiSolapas";
import VoiceFieldButton from "@/components/productos/VoiceFieldButton";
import SeccionCodigosProveedor from "@/components/productos/SeccionCodigosProveedor";
import CargarFotoProducto from "@/components/productos/CargarFotoProducto";
import { costoPorKiloDeLaBolsa, defaultModoEnvio, fichaDeBolsaDePesoFijo } from "@/lib/conversiones/stock";
import {
  precioDesdeMargen,
  margenEfectivoDe,
} from "@/lib/precios/precioDesdeMargen";
import { redondear100 } from "@/lib/precios/redondeo";
import { motivoDeAltaSinGanancia, textoDeLaPropuesta } from "@/lib/precios/reglaPropuesta";
import { etiquetaEscalaPrecio } from "@/lib/precios/escalaPrecio";
import {
  MAX_CODIGO_BARRA,
  alEscribirCodigoBarra,
  paraMostrarCodigoBarra,
} from "@/lib/productos/codigoBarra";
import {
  REGLA_MARGEN,
  REGLA_RECARGO,
  precioDesdeRecargoUnidad,
  recargoDesdePrecio,
  costoUnitarioDesde,
} from "@/lib/precios/recargoFijoUnidad";
import useVersionGuard from "@/hooks/useVersionGuard";
import AvisoVersionNueva from "@/components/version/AvisoVersionNueva";
import AvisoCambioDeEscala from "@/components/productos/AvisoCambioDeEscala";
import AvisoCodigoDeCaja from "@/components/productos/AvisoCodigoDeCaja";
import { useUser } from "@/app/context/UserContext";

function parseVoiceNumber(text) {
  if (text === null || text === undefined) return null;
  const cleaned = String(text)
    .replace(/[^\d,.\-]/g, "")
    .replace(/\.(?=\d{3}\b)/g, "")
    .replace(",", ".");
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function parseVoiceCodigoBarra(text) {
  return String(text || "").replace(/\D+/g, "");
}

/**
 * Envuelve subárboles de campos MAESTROS. Cuando `locked`, los deshabilita:
 * combina fieldset[disabled] (inputs/botones nativos → teclado + mouse) con
 * pointer-events:none (toggles/selects basados en <div>, que el fieldset no
 * alcanza). Cuando NO está bloqueado, devuelve los hijos tal cual (sin envoltorio)
 * para no alterar el layout ni provocar remontes. Definido a nivel de módulo para
 * mantener identidad estable (no remontar los inputs en cada tecla).
 */
function MaestroLock({ locked, children }) {
  if (!locked) return <>{children}</>;
  return (
    <fieldset
      disabled
      aria-disabled="true"
      style={{ pointerEvents: "none", opacity: 0.55, minWidth: 0, border: 0, margin: 0, padding: 0 }}
    >
      {children}
    </fieldset>
  );
}

/* ============================================================
   LA FORMA CELULAR (2026-12-02)
   ============================================================

   Figma uKqV9nKnR7pfzNfi6wTWbx, página "Productos": 130:448 (editar), 130:565
   (nuevo) y 130:680 (editar con las plegadas abiertas). Solo debajo de `md`, y
   solo cuando la página la pide con `formaCelular`: las altas que abren otras
   pantallas en un modal (recepción, lista, papel) no la piden y quedan igual.

   ── UN SOLO JUEGO DE CAMPOS ──────────────────────────────────────────────
   Cada campo se escribe UNA vez, con su estado y su manejador, y los dos
   acomodos —el de escritorio de siempre y el del celular— usan ese mismo
   elemento. Lo que cambia entre los dos es el orden, las secciones y, en
   algunos campos, el rótulo del diseño. Nunca se monta más de un acomodo.

   ── POR QUÉ NO PARPADEA ──────────────────────────────────────────────────
   Las dos páginas devuelven `null` hasta tener el contexto y no montan el
   formulario hasta tener los catálogos: nada de esto sale del servidor. Y la
   página elige con `useDesdeMd`, que es `null` hasta saber el ancho, así que
   no se monta ninguna forma hasta saber cuál va.

   ── LAS SECCIONES Y A QUÉ SECCIÓN VA CADA CAMPO QUE SE VALIDA ────────────
   Si al guardar falla un campo que está en una sección plegada, la sección se
   abre sola y la pantalla baja hasta el campo. La clave es el `fieldKey` del
   campo, que es lo que `validar` informa junto con el mensaje. */
export const SECCIONES_CELULAR = Object.freeze({
  DATOS: "datos",
  PRECIOS: "precios",
  STOCK: "stock",
  VENTAS: "ventas",
  OTROS: "otros",
});

/** Las que arrancan abiertas, como en el diseño. */
export const SECCIONES_ABIERTAS_AL_ENTRAR = Object.freeze([SECCIONES_CELULAR.DATOS, SECCIONES_CELULAR.PRECIOS]);

/** Lo que dice la línea gris de cada sección plegada. Textos del frame 130:448/130:680. */
export const RESUMEN_DE_SECCION = Object.freeze({
  [SECCIONES_CELULAR.DATOS]: "Nombre, código, categoría, proveedor, tipo de venta",
  [SECCIONES_CELULAR.PRECIOS]: "Costo, margen y venta de este local",
  [SECCIONES_CELULAR.STOCK]: "Área física, cómo se pide y cómo sale del depósito",
  [SECCIONES_CELULAR.VENTAS]: "Modalidad, venta suelta, peso, volumen e IVA",
  [SECCIONES_CELULAR.OTROS]: "Otros códigos, descripción y vencimiento",
});

/** A qué sección del celular va cada campo que `validar` puede señalar. */
export const SECCION_DEL_CAMPO = Object.freeze({
  nombre: SECCIONES_CELULAR.DATOS,
  unidad_medida: SECCIONES_CELULAR.DATOS,
  factor_pack: SECCIONES_CELULAR.DATOS,
  pesoDeLaBolsa: SECCIONES_CELULAR.DATOS,
  proveedor_id: SECCIONES_CELULAR.DATOS,
  precio_costo: SECCIONES_CELULAR.PRECIOS,
  precio_venta: SECCIONES_CELULAR.PRECIOS,
  modoCompraProveedor: SECCIONES_CELULAR.STOCK,
  recargoServicioDefaultPct: SECCIONES_CELULAR.VENTAS,
  recargoServicioPct: SECCIONES_CELULAR.VENTAS,
});

/** Cuántos proveedores se ven de entrada: los que ya tiene cargados, o uno. */
export function proveedoresVisiblesAlEntrar(form) {
  if (form?.proveedor3_id !== "" && form?.proveedor3_id != null) return 3;
  if (form?.proveedor2_id !== "" && form?.proveedor2_id != null) return 2;
  return 1;
}

/** Lo lee `Field` para dibujar el rótulo del diseño en el celular. */
const FormaCelular = createContext(false);

/* ============================================================
   FOCUS ORDER — Enter avanza al siguiente campo
   ============================================================ */
const FOCUS_ORDER = [
  "nombre", "codigo_barra", "codigo_barra_secundario", "sku", "descripcion",
  "categoria_id", "area_fisica_id",
  "proveedor_id", "proveedor2_id", "proveedor3_id",
  "unidad_medida", "factor_pack", "sueltos_por_unidad", "nombre_unidad", "nombre_bulto", "peso_kg", "volumen_ml",
  "precio_costo", "margen", "precio_venta", "precio_venta_suelto", "iva_porcentaje",
  "precio_sugerido", "fecha_vencimiento", "imagen_url",
  "redondeo_100", "es_combo", "activo",
  "modo_pedido", "modo_envio",
];

/**
 * FormProducto — formulario reutilizable para crear/editar producto.
 *
 * Props:
 *  - initialData: objeto con datos del producto (null/undefined = nuevo vacío;
 *      sin `id` = alta precargada, la de "Crear producto" en la recepción)
 *  - catalogos: { CATEGORIAS, PROVEEDORES, AREAS }
 *  - onSubmit(payload): callback con payload listo para API
 *  - onCancel(): callback para cancelar
 *  - submitLabel: texto del botón (default según initialData)
 *  - puedeEditarCosto: si false, el precio de costo se muestra solo-lectura y NO
 *      se envía (producto del depósito editado desde un local). El backend igual
 *      revalida. Default true (alta y productos propios del local).
 */
export default function FormProducto({
  initialData = null,
  catalogos,
  onSubmit,
  onCancel,
  submitLabel,
  enableVoiceInputs = false,
  onCatalogoCreado,
  puedeEditarCosto = true,
  // false cuando el local NO es dueño del producto (producto de depósito visto desde
  // un local): la FICHA MAESTRA se bloquea y solo quedan editables los campos locales
  // (precio de venta, margen, estado y recargo del local). Default true (alta y
  // productos propios). El backend revalida (defensa en profundidad).
  puedeEditarBase = true,
  // true cuando se edita el producto DENTRO de un local (no depósito): se edita el
  // OVERRIDE por local del recargo. false (alta o edición en depósito/base): se edita
  // el recargo POR DEFECTO del producto base. Evita mostrar un campo que la API ignora.
  editandoOverrideLocal = false,
  // El código del proveedor del renglón, en el alta que se abre desde la
  // recepción: se muestra fijo. Null en el alta de Productos, que no cambia.
  codigoProveedorAlCrear = null,
  // Solo en el alta que se abre desde un renglón de una lista de precios
  // (`AltaDesdeLaLista`): lo que se dibuja arriba del costo —la pregunta "El
  // precio de la lista es… por la caja / por unidad"— y el costo que sale de la
  // respuesta. Se pone en el campo como si se tipeara, sin reiniciar el
  // formulario: lo demás que ya se cargó no se pierde. Null en el alta de
  // Productos, que no cambia.
  antesDelCosto = null,
  costoSugerido = null,
  // Los rótulos y ayudas de los dos campos de costo, en el alta desde una lista:
  // `{ costo, ayudaCosto, unitario, ayudaUnitario }` ("Costo * (por caja)",
  // "Costo por unidad"). Null: los de siempre.
  textosDelCosto = null,
  // Solo en el alta desde el comprobante (`AltaDesdeElPapel`): la bolsa de peso
  // fijo que se vende por kilo, como el MANI CON CASCARA X2KG. `{ pesoSugeridoKg,
  // costoBolsa }`. Con "Kg" elegido aparece UN campo, el peso de la bolsa, que
  // arma la ficha (`fichaDeBolsaDePesoFijo`) y saca el costo del kilo del de la
  // bolsa. Null en el alta de Productos, que no cambia.
  bolsaDePeso = null,
  // ── EL FACTOR PACK EN VIVO (2026-11-18) ───────────────────────────────
  // Solo en las altas desde el papel y desde la lista. `onFactorPack(n)` avisa
  // cada cambio del Factor pack, para que la pregunta "Por la caja de N" y su
  // costo lo sigan. `opcionesDeFactor` son los packs para tocar debajo del
  // campo —los de una lata: 24 / 16 / 6 / 4—. Null en el alta de Productos,
  // que no cambia.
  onFactorPack = null,
  opcionesDeFactor = null,
  // La forma del celular (2026-12-02). La pide la página de alta y la de
  // edición debajo de `md`; nadie más. Ver "LA FORMA CELULAR" arriba.
  formaCelular = false,
}) {
  // Bloqueo de ficha maestra: producto de depósito editado desde un local no dueño.
  const soloLocal = !puedeEditarBase;
  const scrollRef = useRef(null);

  // Crear categorías/proveedores/áreas (entidades globales) es solo para admin: el
  // backend exige requireAdmin. Para no-admin ocultamos el "+ Nuevo" (puede seguir
  // seleccionando existentes) y NO usamos productos.crear como autorización indirecta.
  const { perfil } = useUser();

  // Guard de versión. `puedeGuardar()` consulta /api/version SIEMPRE, sin
  // reutilizar el chequeo oportunista de visibilidad.
  const { versionNueva, verificando: verificandoVersion, puedeGuardar } = useVersionGuard();
  const esAdmin = Array.isArray(perfil?.permisos) && perfil.permisos.includes("*");
  // El alta rápida de proveedor sigue al permiso, igual que la ruta que la
  // atiende (`proveedores.crear`); categoría y área física siguen con admin.
  const puedeCrearProveedor = esAdmin || (Array.isArray(perfil?.permisos) && perfil.permisos.includes("proveedores.crear"));

  const toNum = (v) => {
    if (v === "" || v === null || v === undefined) return "";
    const n = Number(v);
    return Number.isFinite(n) ? n : "";
  };

  // El redondeo a 100 vive en lib/precios/redondeo.js (redondear100):
  // una sola regla para el form, las compras y la propagación depósito→locales.
  // Acá solo queda el redondeo a centavos, que es de PERSISTENCIA (Decimal(12,2)).
  const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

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

  const [form, setForm] = useState(() => {
    const initial = initialData || { unidad_medida: "unidad", redondeo_100: true };
    const modoPedido = calcularModoPedidoDefault(initial);
    return camelToForm({ ...initial, modo_pedido: modoPedido });
  });

  // "+ Se vende más chico" (tercer nivel de empaque): cerrado por defecto, y
  // abierto si el producto ya tiene el dato.
  const [masChicoAbierto, setMasChicoAbierto] = useState(() => Number(form.sueltos_por_unidad) > 1);
  const tieneSueltos = Number(form.sueltos_por_unidad) > 1;

  // ── LO QUE SOLO USA LA FORMA CELULAR ──────────────────────────────────────
  // Qué secciones están abiertas. "Otros datos" arranca abierta si se llegó con
  // el ancla de los códigos del proveedor (la conciliación de listas trae ahí).
  const [abiertas, setAbiertas] = useState(() => {
    const inicial = Object.fromEntries(
      Object.values(SECCIONES_CELULAR).map((s) => [s, SECCIONES_ABIERTAS_AL_ENTRAR.includes(s)])
    );
    if (typeof window !== "undefined" && window.location.hash === "#codigos-proveedor") inicial[SECCIONES_CELULAR.OTROS] = true;
    return inicial;
  });
  const alternarSeccion = (s) => setAbiertas((p) => ({ ...p, [s]: !p[s] }));
  // Proveedor 2 y 3 aparecen con "+ Agregar otro proveedor"; los cargados, de entrada.
  const [proveedoresVisibles, setProveedoresVisibles] = useState(() => proveedoresVisiblesAlEntrar(form));
  // Qué código se está escaneando: null, "codigo_barra" o "codigo_barra_secundario".
  const [escaneando, setEscaneando] = useState(null);

  useEffect(() => {
    const initial = initialData || { unidad_medida: "unidad", redondeo_100: true };
    const modoPedido = calcularModoPedidoDefault(initial);
    const inicial = camelToForm({ ...initial, modo_pedido: modoPedido });
    setForm(inicial);
    // Un margen que ya trae la precarga cuenta como elegido; si no trae, la
    // ganancia propuesta vuelve a ponerse sobre el formulario nuevo.
    margenElegido.current = inicial.margen !== "";
    if (!initialData?.id && !margenElegido.current && propuestaRef.current) aplicarMargen(propuestaRef.current.margen);
    setMasChicoAbierto(Number(inicial.sueltos_por_unidad) > 1);
    setProveedoresVisibles(proveedoresVisiblesAlEntrar(inicial));
    setTimeout(() => scrollRef.current?.scrollTo(0, 0), 30);
  }, [initialData]);

  const setField = (k, v) => setForm((p) => ({ ...p, [k]: v }));

  // ========================================================================
  // Creación rápida de catálogos (categoría / área física / proveedor)
  // ========================================================================
  const crearCatalogo = async (tipo, payload, campoDestino) => {
    const url =
      tipo === "categoria"
        ? "/api/categorias/crear"
        : tipo === "area_fisica"
        ? "/api/areas-fisicas/crear"
        : tipo === "proveedor"
        ? "/api/proveedores/crear"
        : null;
    if (!url) throw new Error("Tipo de catálogo no soportado");

    const res = await fetch(url, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    let data = null;
    try {
      data = await res.json();
    } catch {}
    if (!res.ok || !data?.ok || !data?.item) {
      throw new Error(data?.error || `Error al crear ${tipo}`);
    }

    setField(campoDestino, Number(data.item.id));
    onCatalogoCreado?.(tipo, data.item);
    return data.item;
  };

  const setNumber = (key, val) => {
    if (val === "") return setField(key, "");
    const n = Number(val);
    if (Number.isFinite(n) && n >= 0) setField(key, n);
  };

  const applyFactorPackValue = (raw) => {
    const val = String(raw ?? "");
    if (val === "") {
      setForm((p) => ({ ...p, factor_pack: "", modo_pedido: "UNIDAD" }));
      return;
    }
    const n = Number(val);
    if (!Number.isFinite(n) || n < 0) return;
    let modoPedido = form.modo_pedido;
    if (!n || n <= 1) {
      modoPedido = "UNIDAD";
    } else if (!form.modo_pedido || form.modo_pedido === "") {
      modoPedido = "BULTO";
    }
    setForm((p) => ({ ...p, factor_pack: n, modo_pedido: modoPedido }));
  };

  const onChangeCosto = (val) => {
    if (val === "") return setForm((p) => ({ ...p, precio_costo: "" }));
    const pc = Number(val);
    if (!Number.isFinite(pc) || pc < 0) return;
    setForm((p) => {
      // Sin margen configurado no hay regla automática: se cambia el costo y el
      // precio de venta cargado a mano queda como está.
      const r = precioDesdeMargen({
        costo: pc,
        margenConfigurado: Number(p.margen) > 0 ? p.margen : null,
        redondeo100: p.redondeo_100,
      });
      if (!r.aplica) return { ...p, precio_costo: pc };
      return { ...p, precio_costo: pc, precio_venta: round2(r.precioFinal) };
    });
  };

  // ── LA BOLSA DE PESO FIJO (alta desde el comprobante, 2026-11-17) ────────
  //
  // Con un peso válido, la ficha queda como la del maní y el costo es el del
  // kilo: costo de la bolsa ÷ lo que pesa. Sin peso válido solo se guarda lo
  // tipeado: la validación pide el peso al guardar.
  const aplicarBolsaDePeso = (pesoKg) => {
    const ficha = fichaDeBolsaDePesoFijo(pesoKg);
    if (!ficha) {
      setField("pesoReferenciaKg", pesoKg === "" ? "" : Number(pesoKg));
      return;
    }
    setForm((p) => ({ ...p, ...ficha }));
    const porKilo = costoPorKiloDeLaBolsa({ costoBolsa: bolsaDePeso?.costoBolsa, pesoKg: ficha.pesoReferenciaKg });
    if (porKilo !== null) onChangeCosto(porKilo);
  };

  // Dejar "Kg" deshace la ficha de la bolsa: la venta por pieza del depósito no
  // puede quedar puesta en un producto por unidad (Mogul Gusanitos, 2026-11-16),
  // y el costo vuelve a ser el de la bolsa, como lo dice el papel.
  const deshacerBolsaDePeso = () => {
    setForm((p) => ({ ...p, pesoEsFijo: false, modoVentaDeposito: "PESO", pesoReferenciaKg: "" }));
    const costoBolsa = bolsaDePeso?.costoBolsa;
    if (costoBolsa !== null && costoBolsa !== undefined) onChangeCosto(costoBolsa);
  };

  // Cada cambio del Factor pack, a quien abrió el alta: la pregunta y su costo
  // se rearman con el pack nuevo.
  useEffect(() => {
    onFactorPack?.(form.factor_pack === "" ? null : Number(form.factor_pack));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.factor_pack]);

  // El costo que trae la respuesta de la pregunta, cada vez que cambia. Queda
  // editable: es lo mismo que tipearlo.
  useEffect(() => {
    if (costoSugerido === null || costoSugerido === undefined) return;
    onChangeCosto(costoSugerido);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [costoSugerido]);

  // ── LA GANANCIA PROPUESTA DEL ALTA (Emanuel, 2026-11-18) ─────────────────
  //
  // Un alta no se guarda sin ganancia (`motivoDeAltaSinGanancia`). Si nadie
  // eligió margen, se precarga el más usado de la categoría y el proveedor
  // (`reglaPropuestaParaElAlta`); si no hay de dónde, el formulario lo dice y
  // pide elegirlo. Lo que la persona escribe —margen o venta— no se pisa.
  const esAlta = !initialData?.id;
  const margenElegido = useRef(false);
  const [propuesta, setPropuesta] = useState(null);
  const [propuestaCargada, setPropuestaCargada] = useState(false);
  // La misma propuesta, para el reinicio del formulario cuando cambia la precarga.
  const propuestaRef = useRef(null);
  propuestaRef.current = propuesta;
  useEffect(() => {
    if (!esAlta) return undefined;
    let vivo = true;
    const qs = new URLSearchParams();
    if (form.categoria_id) qs.set("categoriaId", String(form.categoria_id));
    if (form.proveedor_id) qs.set("proveedorId", String(form.proveedor_id));
    fetch(`/api/productos/regla-propuesta?${qs.toString()}`, { credentials: "include", cache: "no-store" })
      .then((r) => r.json().then((d) => ({ r, d })))
      .then(({ r, d }) => {
        if (!vivo) return;
        if (!r.ok || !d?.ok) console.error(`productos/regla-propuesta: ${d?.error ?? r.status}`);
        setPropuesta(d?.ok ? d.propuesta ?? null : null);
        setPropuestaCargada(true);
      })
      .catch((e) => {
        if (!vivo) return;
        console.error(`productos/regla-propuesta: ${e?.message}`);
        setPropuesta(null);
        setPropuestaCargada(true);
      });
    return () => {
      vivo = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [esAlta, form.categoria_id, form.proveedor_id]);

  useEffect(() => {
    if (!esAlta || margenElegido.current || !propuesta) return;
    aplicarMargen(propuesta.margen);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [propuesta]);

  const onChangeMargen = (val) => {
    margenElegido.current = true;
    aplicarMargen(val);
  };

  const aplicarMargen = (val) => {
    if (val === "") return setForm((p) => ({ ...p, margen: "" }));
    const m = Number(val);
    if (!Number.isFinite(m)) return; // margen negativo es válido (no se persiste "-" suelto)
    setForm((p) => {
      const pc = Number(p.precio_costo) || 0;
      // Venta derivada del margen (permite margen negativo → venta < costo).
      // No se redondea al tipear: el redondeo a 100 se difiere al blur y al
      // guardar, y cuando ocurre YA NO reescribe este margen.
      const r = precioDesdeMargen({ costo: pc, margenConfigurado: m, redondeo100: false });
      const pv = pc > 0 && r.aplica ? Math.max(0, round2(r.precioBase)) : 0;
      return { ...p, margen: m, precio_venta: pv };
    });
  };

  const onChangeVenta = (val) => {
    margenElegido.current = true;
    if (val === "") return setForm((p) => ({ ...p, precio_venta: "" }));
    const pv = Number(val);
    if (!Number.isFinite(pv) || pv < 0) return; // no precio negativo; venta baja o 0 permitido
    setForm((p) => {
      const pc = Number(p.precio_costo) || 0;
      // Margen puede quedar negativo (venta < costo); punto decimal interno (-99.58).
      // No se redondea al tipear para no pisar la escritura del usuario.
      const m = pc > 0 ? Number(((pv / pc - 1) * 100).toFixed(2)) : 0;
      return { ...p, precio_venta: pv, margen: m };
    });
  };

  // Redondeo a múltiplos de 100 diferido al blur: mantiene redondeo_100 sin
  // impedir escribir valores intermedios en Venta/Margen.
  //
  // SOLO toca precio_venta. Antes también reescribía `margen` con el margen
  // EFECTIVO del precio redondeado: escribir 30 y salir del campo lo convertía
  // en 33,33, y a partir de ahí todo recálculo por costo salía del 33,33. El
  // margen configurado es un dato del usuario, no una consecuencia del redondeo.
  const aplicarRedondeoVenta = () => {
    setForm((p) => {
      if (!p.redondeo_100) return p;
      const pv = Number(p.precio_venta);
      if (!Number.isFinite(pv) || pv <= 0) return p;
      const pvR = redondear100(pv);
      if (pvR === pv) return p;
      return { ...p, precio_venta: pvR };
    });
  };

  // Margen EFECTIVO: solo informativo. Se deriva del precio final que se va a
  // guardar (ya redondeado) y nunca entra al payload ni al campo Margen.
  const margenEfectivoInfo = (() => {
    const pc = Number(form.precio_costo);
    let pv = Number(form.precio_venta);
    if (!Number.isFinite(pv)) return null;
    if (form.redondeo_100 && pv > 0) pv = redondear100(pv);
    return margenEfectivoDe(pc, pv);
  })();

  const showPreciosRef =
    ["pack", "cajon"].includes(form.unidad_medida) && Number(form.factor_pack) > 1;
  const factorPackPrecios = Number(form.factor_pack) || 1;

  const toPrecioUnitarioRef = (precioBulto) => {
    if (precioBulto === "" || precioBulto === null || precioBulto === undefined)
      return "";
    const b = Number(precioBulto);
    if (!Number.isFinite(b)) return "";
    return Number((b / factorPackPrecios).toFixed(2));
  };

  const onChangeCostoUnitarioRef = (val) => {
    if (val === "") return onChangeCosto("");
    const ref = Number(val);
    if (!Number.isFinite(ref) || ref < 0) return;
    const bulto = Math.round(ref * factorPackPrecios * 100) / 100;
    onChangeCosto(bulto);
  };

  const onChangeVentaUnitarioRef = (val) => {
    if (val === "") return onChangeVenta("");
    const ref = Number(val);
    if (!Number.isFinite(ref) || ref < 0) return;
    const bulto = Math.round(ref * factorPackPrecios * 100) / 100;
    onChangeVenta(bulto);
  };

  // ── REGLA DE PRECIO ────────────────────────────────────────────────────────
  // Dos formas de llegar al precio de venta. La de siempre es el margen; la nueva
  // suma pesos fijos al costo UNITARIO. La elección es de ESTA ubicación.
  const porRecargo = form.reglaPrecio === REGLA_RECARGO;

  /** Recalcula la venta desde el recargo. El recargo guardado NO se toca acá. */
  const recalcularVentaPorRecargo = (recargo, costo = form.precio_costo) => {
    const r = precioDesdeRecargoUnidad({
      costo,
      recargoFijoUnidad: recargo,
      unidadMedida: form.unidad_medida,
      factorPack: form.factor_pack,
      redondeo100: form.redondeo_100,
    });
    return r.aplica ? r.precioVenta : "";
  };

  const onChangeRecargo = (val) => {
    setForm((p) => ({
      ...p,
      recargoFijoUnidad: val === "" ? "" : Number(val),
      precio_venta: val === "" ? p.precio_venta : recalcularVentaPorRecargo(val, p.precio_costo),
    }));
  };

  /** El usuario escribió un precio a mano: de ahí se deduce el recargo. Es el ÚNICO
      camino por el que el recargo guardado cambia. */
  const onChangeVentaConRecargo = (val) => {
    setForm((p) => {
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
    });
  };

  const onChangeRegla = (val) => {
    setForm((p) => {
      if (val === REGLA_RECARGO) {
        // Al entrar en modo recargo se propone el recargo que ya tiene el precio
        // actual, para no cambiarle el precio al usuario solo por cambiar de modo.
        const propuesto =
          p.recargoFijoUnidad !== "" && p.recargoFijoUnidad !== null && p.recargoFijoUnidad !== undefined
            ? p.recargoFijoUnidad
            : recargoDesdePrecio({
                precioVenta: p.precio_venta,
                costo: p.precio_costo,
                unidadMedida: p.unidad_medida,
                factorPack: p.factor_pack,
              });
        return { ...p, reglaPrecio: REGLA_RECARGO, recargoFijoUnidad: propuesto ?? "" };
      }
      return { ...p, reglaPrecio: REGLA_MARGEN };
    });
  };

  const costoUnitarioMostrado = costoUnitarioDesde(
    form.precio_costo,
    form.unidad_medida,
    form.factor_pack
  );

  // El texto sale de `lib/precios/escalaPrecio.js`, que es de donde lo lee ahora
  // también la tarjeta del catálogo. Estaba escrito acá y sólo acá, y la tarjeta
  // rotulaba "/ un" fijo sobre el mismo número: dos pantallas afirmando cosas
  // distintas sobre el mismo dato. Los paréntesis los pone esta pantalla porque
  // son de su formato de etiqueta, no de la escala.
  const labelEscalaPrecio = `(${etiquetaEscalaPrecio(form.unidad_medida)})`;

  // Servicio de importe variable: el importe se carga en el POS. No controla stock,
  // no usa lista de precios / margen ni redondeo.
  const esServicio = form.modalidad === "IMPORTE_VARIABLE";

  // Devuelve `null` o `{ error, campo }`: el mensaje de siempre y el `fieldKey`
  // del campo que falla, para que la forma celular pueda abrir su sección.
  const validar = () => {
    if (!String(form.nombre).trim()) return { error: "Completá el nombre.", campo: "nombre" };

    // Servicio de importe variable: no requiere unidad, precio ni stock.
    if (esServicio) {
      const r = form.recargoServicioDefaultPct;
      if (r !== "" && (!Number.isFinite(Number(r)) || Number(r) < 0 || Number(r) > 100))
        return { error: "El recargo por defecto debe estar entre 0 y 100.", campo: "recargoServicioDefaultPct" };
      const ro = form.recargoServicioPct;
      if (ro !== "" && (!Number.isFinite(Number(ro)) || Number(ro) < 0 || Number(ro) > 100))
        return { error: "El recargo por local debe estar entre 0 y 100.", campo: "recargoServicioPct" };
      return null;
    }

    if (!form.unidad_medida) return { error: "Seleccioná unidad.", campo: "unidad_medida" };

    if (["pack", "cajon"].includes(form.unidad_medida)) {
      if (!form.factor_pack || Number(form.factor_pack) <= 0)
        return { error: "Definí un factor de pack válido (>0).", campo: "factor_pack" };
    }

    if (form.precio_costo === "" || !Number.isFinite(Number(form.precio_costo)))
      return { error: "Precio costo inválido.", campo: "precio_costo" };

    if (form.precio_venta === "" || !Number.isFinite(Number(form.precio_venta)))
      return { error: "Precio venta inválido.", campo: "precio_venta" };

    if (form.modoCompraProveedor === "UNIDAD" && form.unidad_medida !== "kg")
      return {
        error: "Modo compra 'Por pieza / barra' solo aplica a productos con tipo de venta Kg.",
        campo: "modoCompraProveedor",
      };

    if (bolsaDePeso && form.unidad_medida === "kg" && !(Number(form.pesoReferenciaKg) > 0))
      return { error: "Poné cuánto pesa la bolsa, en kilos.", campo: "pesoDeLaBolsa" };

    // Validar proveedores no repetidos
    const provs = [form.proveedor_id, form.proveedor2_id, form.proveedor3_id]
      .filter((v) => v !== "" && v !== null && v !== undefined)
      .map(Number);
    const unique = new Set(provs);
    if (unique.size !== provs.length)
      return { error: "Los proveedores no pueden repetirse.", campo: "proveedor_id" };

    return null;
  };

  /**
   * En el celular: abre la sección del campo que falló y baja hasta él. En
   * escritorio no hace nada —todo está a la vista y la pantalla queda como era—.
   * El desplazamiento espera un ciclo: la sección recién abierta todavía no
   * montó el campo.
   */
  const revelarCampo = (campo) => {
    if (!formaCelular || !campo) return;
    const seccion = SECCION_DEL_CAMPO[campo];
    if (seccion) setAbiertas((p) => (p[seccion] ? p : { ...p, [seccion]: true }));
    setTimeout(() => {
      scrollRef.current
        ?.querySelector(`[data-field="${campo}"]`)
        ?.scrollIntoView?.({ block: "center", behavior: "smooth" });
    }, 0);
  };

  // Barrera de versión: si esta pestaña quedó con un bundle anterior a un
  // deploy, el submit se cancela ANTES de construir y enviar el payload. Un
  // bundle viejo puede calcular precios con reglas que ya no existen —pasó de
  // verdad con el margen— y el servidor solo persiste lo que recibe.
  // ── EL AVISO DE CAMBIO DE ESCALA ────────────────────────────────────────
  //
  // Cuando cambia la unidad de medida, el factor de pack o el modo de pieza
  // fija, el precio guardado queda con el número viejo y el significado nuevo.
  // Pasó con la pechuga el 2026-08-01 y nadie se enteró hasta que la tarjeta
  // mostró 110.700.
  //
  // El aviso NO convierte nada: muestra en qué quedaría cada ubicación y deja
  // que la persona decida. Guardar sigue guardando exactamente lo que se editó.
  const [avisoEscala, setAvisoEscala] = useState(null);
  const [escalaConfirmada, setEscalaConfirmada] = useState(false);

  // Al tocar cualquiera de los campos de escala, el aviso vuelve a preguntarse:
  // una confirmación vieja no puede autorizar un cambio distinto.
  useEffect(() => {
    setEscalaConfirmada(false);
    setAvisoEscala(null);
  }, [form.unidad_medida, form.factor_pack, form.pesoEsFijo, form.modoVentaDeposito, form.pesoReferenciaKg]);

  // ── LO QUE EL SERVIDOR SABE DEL CÓDIGO DE CAJA ──────────────────────────
  //
  // La cuenta —de catorce a trece— la hace el propio aviso sin preguntar nada.
  // Lo que se pide acá son las tres cosas que no se pueden calcular: si el código
  // de la unidad ya lo tiene otro producto, si el campo secundario está libre
  // para guardar el de catorce, y si alguien más vio ese trece en una lista de
  // proveedor.
  //
  // Se pide UNA vez al abrir la ficha y no en cada tecla: lo que se consulta es
  // el código GUARDADO, no el que se está escribiendo. Recalcularlo mientras
  // alguien tipea mostraría un "ya lo tiene otro producto" sobre un código a
  // medio escribir.
  const [datosCodigoCaja, setDatosCodigoCaja] = useState(null);
  useEffect(() => {
    const id = initialData?.id;
    if (!id) return undefined;
    let vivo = true;
    (async () => {
      try {
        const res = await fetch(`/api/productos/codigo-de-caja?productoBaseId=${id}`, {
          credentials: "include",
          cache: "no-store",
        });
        const data = await res.json().catch(() => null);
        if (!vivo) return;
        // DEGRADA SIN ROMPER, PERO NO EN SILENCIO: igual que el aviso de escala.
        // Sin respuesta el aviso se queda diciendo "buscando" y NO ofrece el
        // botón, que es lo correcto: no se propone un código sin saber si está
        // libre.
        if (!res.ok || !data?.ok) {
          console.error(
            `productos/codigo-de-caja: no se pudo revisar (id=${id} status=${res.status}): ${data?.error ?? "sin detalle"}`
          );
          return;
        }
        setDatosCodigoCaja(data);
      } catch (e) {
        console.error(`productos/codigo-de-caja: no se pudo consultar (id=${id}): ${e?.message}`);
      }
    })();
    return () => {
      vivo = false;
    };
  }, [initialData?.id]);

  /**
   * EL BOTÓN DEL AVISO: completa los dos campos y no guarda nada.
   *
   * El código de la unidad va al principal y el de catorce al secundario, salvo
   * que el secundario ya tenga otra cosa — ahí NO se pisa, y el aviso ya se lo
   * dijo a quien está mirando antes de que apretara. Guardar sigue siendo el
   * Guardar de siempre, con su validación de unicidad.
   */
  const usarCodigoDeUnidad = ({ unidad, caja, secundarioOcupado }) => {
    setForm((p) => ({
      ...p,
      codigo_barra: unidad,
      codigo_barra_secundario: secundarioOcupado ? p.codigo_barra_secundario : caja,
    }));
  };

  const consultarAvisoDeEscala = async () => {
    // Solo en edición: un producto nuevo no tiene precio viejo que quede mal.
    if (!initialData?.id) return null;
    try {
      const res = await fetch("/api/productos/aviso-escala", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: initialData.id,
          despues: {
            unidad_medida: form.unidad_medida,
            factor_pack: form.factor_pack === "" ? null : Number(form.factor_pack),
            pesoReferenciaKg: form.pesoReferenciaKg === "" ? null : Number(form.pesoReferenciaKg),
            pesoEsFijo: form.pesoEsFijo,
            modoVentaDeposito: form.modoVentaDeposito,
            // Va SÍ o SÍ: el predicado compartido exige `modoCompraProveedor` en
            // "UNIDAD" para considerar un producto de pieza fija. Sin este campo
            // el aviso no se dispararía nunca — la defensa escrita e inalcanzable.
            modoCompraProveedor: form.modoCompraProveedor,
          },
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        // DEGRADA SIN ROMPER, PERO NO EN SILENCIO: no poder calcular el aviso no
        // puede impedir guardar un producto. Queda el rastro para que se sepa que
        // esa vez nadie fue avisado.
        console.error(
          `productos/aviso-escala: no se pudo calcular el aviso (id=${initialData.id} status=${res.status}): ${data?.error ?? "sin detalle"}`
        );
        return null;
      }
      return data.aviso ?? null;
    } catch (e) {
      console.error(
        `productos/aviso-escala: no se pudo consultar el aviso (id=${initialData.id}): ${e?.message}`
      );
      return null;
    }
  };

  const handleSubmit = async () => {
    const fallo = validar();
    if (fallo) {
      revelarCampo(fallo.campo);
      return alert(fallo.error);
    }

    if (!(await puedeGuardar())) return; // el aviso ya quedó visible

    if (!escalaConfirmada) {
      const aviso = await consultarAvisoDeEscala();
      if (aviso) {
        setAvisoEscala(aviso);
        return; // no se guarda todavía: la persona tiene que verlo
      }
    }

    const p = form;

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

    // Un alta sin ganancia no se manda: la misma pregunta que hace la ruta, con
    // el precio ya redondeado como se va a guardar.
    if (esAlta) {
      const sinGanancia = motivoDeAltaSinGanancia({
        precioCosto: payload.precio_costo,
        precioVenta: payload.precio_venta,
        margen: payload.margen,
        modalidad: payload.modalidad,
      });
      if (sinGanancia) return alert(sinGanancia.error);
    }

    onSubmit(payload);
  };

  /* ============================================================
     ENTER → SIGUIENTE CAMPO
     ============================================================ */
  const handleFormKeyDown = (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();

    const fieldEl = e.target.closest("[data-field]");
    if (!fieldEl) return;

    const currentKey = fieldEl.dataset.field;
    const idx = FOCUS_ORDER.indexOf(currentKey);
    if (idx === -1) return;

    const container = scrollRef.current;
    if (!container) return;

    // Buscar el siguiente campo focuseable (saltar disabled)
    for (let i = idx + 1; i < FOCUS_ORDER.length; i++) {
      const nextEl = container.querySelector(`[data-field="${FOCUS_ORDER[i]}"]`);
      if (!nextEl) continue;

      const focusable = nextEl.querySelector(
        "input:not(:disabled), button:not(:disabled), [tabindex='0']"
      );
      if (focusable) {
        focusable.focus();
        return;
      }
    }
  };

  const label = submitLabel || (initialData ? "Guardar cambios" : "Crear producto");

  // ========================================================================
  // LOS CAMPOS, UNA VEZ CADA UNO
  // ========================================================================
  //
  // Los dos acomodos de abajo usan estos mismos elementos. `celular` solo cambia
  // el rótulo del diseño donde difiere y suma lo que el diseño agrega al campo
  // (Escanear, la equivalencia del pack, el precio por unidad); con `celular`
  // en false cada uno es exactamente el de antes.
  const celular = formaCelular;
  const puedeEscanear = celular && hayEscanerDisponible();

  const botonEscanear = (campo) =>
    puedeEscanear && (
      <SunmiButton color="slate" type="button" onClick={() => setEscaneando(campo)} className="shrink-0">
        Escanear
      </SunmiButton>
    );

  const avisoSoloLocal = soloLocal && (
    <div className="rounded-lg border sunmi-border sunmi-state-warning px-3 py-2 text-[12px] sunmi-text-accent">
      Este producto es administrado por el depósito. En tu local solo podés
      editar el <strong>precio de venta</strong>, el <strong>margen</strong>,
      el <strong>estado</strong> y el recargo del local. La ficha maestra
      (nombre, códigos, categoría, proveedores, medidas, etc.) está bloqueada.
    </div>
  );

  const campoNombre = (
    <Field label="Nombre *" fieldKey="nombre">
      <div className="flex items-center gap-2">
        <div className="flex-1 min-w-0">
          <SunmiInput value={form.nombre} onChange={(e) => setField("nombre", e.target.value)} />
        </div>
        {enableVoiceInputs && (
          <VoiceFieldButton
            fieldName="nombre"
            label="Dictar nombre"
            onResult={(t) => {
              const v = String(t || "").trim();
              if (v) setField("nombre", v);
            }}
          />
        )}
      </div>
    </Field>
  );

  /* ── EL AVISO VA ARRIBA DE LOS DOS CAMPOS ────────────────────
     Porque habla de los dos: el principal tiene el código de la caja
     y el secundario es adonde va a parar. Ponerlo abajo lo dejaría
     después del campo que propone cambiar, y quien baja escribiendo
     el código ya lo pasó de largo. El componente devuelve `null`
     cuando el código no es de catorce, así que en los 2.635
     productos restantes esta línea no dibuja nada. */
  const avisoCodigoCaja = (
    <AvisoCodigoDeCaja
      codigoBarra={initialData?.codigo_barra ?? initialData?.codigoBarra ?? null}
      modo="ficha"
      datos={datosCodigoCaja}
      onUsarUnidad={usarCodigoDeUnidad}
    />
  );

  const campoCodigoBarra = (
    <Field label={celular ? "Código de barras" : "Código barras"} fieldKey="codigo_barra">
      <div className="flex items-center gap-2">
        <div className="flex-1 min-w-0">
          {/* `maxLength` frena el tecleo y recorta el pegado en el
              navegador. `alEscribirCodigoBarra` es la misma regla en
              JavaScript, y cubre lo que maxLength no ve: el dictado por
              voz y cualquier camino que escriba el estado sin pasar por
              el teclado. El valor se muestra SIN recortar, para no
              mutilar los códigos largos que ya están guardados. */}
          <SunmiInput
            value={paraMostrarCodigoBarra(form.codigo_barra)}
            maxLength={MAX_CODIGO_BARRA}
            onChange={(e) =>
              setField("codigo_barra", alEscribirCodigoBarra(e.target.value, form.codigo_barra))
            }
          />
        </div>
        {botonEscanear("codigo_barra")}
        {enableVoiceInputs && (
          <VoiceFieldButton
            fieldName="codigo_barra"
            label="Dictar código de barras"
            onResult={(t) => {
              const v = parseVoiceCodigoBarra(t);
              if (v) setField("codigo_barra", alEscribirCodigoBarra(v, form.codigo_barra));
            }}
          />
        )}
      </div>
    </Field>
  );

  const campoCodigoSecundario = (
    <Field label={celular ? "Código de barras secundario" : "Código barras secundario"} fieldKey="codigo_barra_secundario">
      {celular ? (
        <div className="flex items-center gap-2">
          <div className="flex-1 min-w-0">{inputCodigoSecundario()}</div>
          {botonEscanear("codigo_barra_secundario")}
        </div>
      ) : (
        inputCodigoSecundario()
      )}
      <p className="text-xs text-slate-500 mt-1">
        Opcional. Identifica al mismo producto que el principal.
      </p>
    </Field>
  );
  function inputCodigoSecundario() {
    return (
      <SunmiInput
        value={paraMostrarCodigoBarra(form.codigo_barra_secundario)}
        maxLength={MAX_CODIGO_BARRA}
        onChange={(e) =>
          setField(
            "codigo_barra_secundario",
            alEscribirCodigoBarra(e.target.value, form.codigo_barra_secundario)
          )
        }
      />
    );
  }

  const campoSku = (
    <Field label="SKU" fieldKey="sku">
      <div className="flex items-center gap-2">
        <div className="flex-1 min-w-0">
          <SunmiInput value={form.sku} onChange={(e) => setField("sku", e.target.value)} />
        </div>
        {enableVoiceInputs && (
          <VoiceFieldButton
            fieldName="sku"
            label="Dictar SKU"
            onResult={(t) => {
              const v = String(t || "").trim();
              if (v) setField("sku", v);
            }}
          />
        )}
      </div>
    </Field>
  );

  const campoDescripcion = (
    <Field label="Descripción" fieldKey="descripcion" colSpan>
      <div className="flex items-center gap-2">
        <div className="flex-1 min-w-0">
          <SunmiInput value={form.descripcion} onChange={(e) => setField("descripcion", e.target.value)} />
        </div>
        {enableVoiceInputs && (
          <VoiceFieldButton
            fieldName="descripcion"
            label="Dictar descripción"
            onResult={(t) => {
              const v = String(t || "").trim();
              if (v) setField("descripcion", v);
            }}
          />
        )}
      </div>
    </Field>
  );

  const campoCodigoPropio = (
    <Field label={celular ? "Código propio de esta ubicación" : "Código propio (opcional)"} fieldKey="codigo_barra_propio">
      <div className="flex items-center gap-2">
        <div className="flex-1 min-w-0">
          <SunmiInput
            value={paraMostrarCodigoBarra(form.codigo_barra_propio)}
            placeholder="Agregar código propio"
            maxLength={MAX_CODIGO_BARRA}
            onChange={(e) =>
              setField(
                "codigo_barra_propio",
                alEscribirCodigoBarra(e.target.value, form.codigo_barra_propio)
              )
            }
          />
        </div>
        {String(form.codigo_barra_propio || "").trim() !== "" && (
          <SunmiButton color="red" type="button" onClick={() => setField("codigo_barra_propio", "")}>
            Quitar
          </SunmiButton>
        )}
      </div>
      <p className="text-xs sunmi-text-muted mt-1">
        Este código funciona solamente en esta ubicación y no modifica los
        códigos generales del producto.
      </p>
    </Field>
  );

  const campoModalidad = (
    <Field label="Modalidad del producto" fieldKey="modalidad">
      <SunmiSelectAdv
        value={form.modalidad}
        onChange={(v) =>
          setField("modalidad", v === "IMPORTE_VARIABLE" ? "IMPORTE_VARIABLE" : "NORMAL")
        }
      >
        <SunmiSelectOption value="NORMAL">Producto normal</SunmiSelectOption>
        <SunmiSelectOption value="IMPORTE_VARIABLE">
          Servicio de importe variable
        </SunmiSelectOption>
      </SunmiSelectAdv>
    </Field>
  );

  /* Recargo POR DEFECTO (producto base): alta o edición en depósito/base. */
  const campoRecargoDefault = esServicio && !editandoOverrideLocal && (
    <Field label="Recargo por defecto (%)" fieldKey="recargoServicioDefaultPct">
      <SunmiInput
        type="number"
        step="0.01"
        min="0"
        max="100"
        value={form.recargoServicioDefaultPct}
        onWheel={(e) => e.target.blur()}
        onChange={(e) => setNumber("recargoServicioDefaultPct", e.target.value)}
      />
      <p className="text-xs text-slate-500 mt-1">
        Recargo aplicado sobre el importe cargado en el POS (0 a 100).
      </p>
    </Field>
  );

  /* Recargo OVERRIDE por local: solo al editar el producto dentro de un local. */
  const campoRecargoLocal = esServicio && editandoOverrideLocal && (
    <Field label="Recargo de este local (%)" fieldKey="recargoServicioPct">
      <SunmiInput
        type="number"
        step="0.01"
        min="0"
        max="100"
        value={form.recargoServicioPct}
        onWheel={(e) => e.target.blur()}
        onChange={(e) => setNumber("recargoServicioPct", e.target.value)}
      />
      <p className="text-xs text-slate-500 mt-1">
        Override de este local. Vacío = usar el recargo por defecto del producto
        {form.recargoServicioDefaultPct !== "" && form.recargoServicioDefaultPct != null
          ? ` (${form.recargoServicioDefaultPct}%)`
          : ""}
        .
      </p>
    </Field>
  );

  const notaServicio = esServicio && (
    <p className={celular ? "text-xs sunmi-text-muted" : "text-xs sunmi-text-muted mt-4"}>
      El importe se ingresa en el POS al vender. Este servicio no controla stock,
      no usa lista de precios ni margen, y no aplica redondeo.
    </p>
  );

  const campoCategoria = (
    <Field label="Categoría" fieldKey="categoria_id">
      <SunmiSelectConCrearRapido
        puedeCrear={esAdmin}
        value={form.categoria_id === "" ? "" : String(form.categoria_id)}
        onChange={(v) =>
          setField("categoria_id", v === "" ? "" : Number(v))
        }
        items={catalogos.CATEGORIAS || []}
        tituloModal="Crear categoría"
        campos={[{ key: "nombre", label: "Nombre", requerido: true }]}
        onCrear={(payload) => crearCatalogo("categoria", payload, "categoria_id")}
      />
    </Field>
  );

  const campoArea = (
    <Field label="Área física" fieldKey="area_fisica_id">
      <SunmiSelectConCrearRapido
        puedeCrear={esAdmin}
        value={form.area_fisica_id === "" ? "" : String(form.area_fisica_id)}
        onChange={(v) =>
          setField("area_fisica_id", v === "" ? "" : Number(v))
        }
        items={catalogos.AREAS || []}
        tituloModal="Crear área física"
        campos={[
          { key: "nombre", label: "Nombre", requerido: true },
          { key: "descripcion", label: "Descripción" },
          { key: "tipo", label: "Tipo" },
        ]}
        onCrear={(payload) =>
          crearCatalogo("area_fisica", payload, "area_fisica_id")
        }
      />
    </Field>
  );

  // Los tres proveedores son el mismo campo sobre otra columna. En el celular
  // el primero se rotula "Proveedor", como en el diseño.
  const campoProveedor = (n) => {
    const clave = n === 1 ? "proveedor_id" : `proveedor${n}_id`;
    return (
      <Field label={celular && n === 1 ? "Proveedor" : `Proveedor ${n}`} fieldKey={clave}>
        <SunmiSelectConCrearRapido
          puedeCrear={puedeCrearProveedor}
          value={form[clave] === "" ? "" : String(form[clave])}
          onChange={(v) =>
            setField(clave, v === "" ? "" : Number(v))
          }
          items={catalogos.PROVEEDORES || []}
          tituloModal="Crear proveedor"
          campos={[
            { key: "nombre", label: "Nombre", requerido: true },
            { key: "telefono", label: "Teléfono", type: "tel" },
            { key: "email", label: "Email", type: "email" },
            { key: "cuit", label: "CUIT" },
            { key: "direccion", label: "Dirección" },
          ]}
          onCrear={(payload) =>
            crearCatalogo("proveedor", payload, clave)
          }
        />
      </Field>
    );
  };

  /* Solo en el alta precargada desde la recepción: el código que el
     proveedor le da al producto, fijo. Lo guarda el vínculo al crear. */
  const campoCodigoProveedorAlCrear = codigoProveedorAlCrear && !initialData?.id && (
    <Field label="Código del proveedor" fieldKey="codigo_proveedor">
      <SunmiInput value={codigoProveedorAlCrear} readOnly disabled />
      <p className="text-xs sunmi-text-muted mt-1">Se guarda como código interno al crear</p>
    </Field>
  );

  /* CÓDIGOS INTERNOS POR PROVEEDOR — identificación del producto por proveedor,
     junto al resto de datos principales. Solo en producto existente. */
  const bloqueCodigosProveedor = initialData?.id && (
    // El ancla la usa la conciliación de listas para traer directo acá a
    // quien necesita cargarle el código del proveedor a un producto.
    <div id="codigos-proveedor" className="scroll-mt-20">
      <MaestroLock locked={soloLocal}>
        <SeccionCodigosProveedor
          productoBaseId={initialData.id}
          proveedores={catalogos?.PROVEEDORES || []}
          proveedoresSugeridos={[form.proveedor_id, form.proveedor2_id, form.proveedor3_id]}
        />
      </MaestroLock>
    </div>
  );

  const campoTipoVenta = (
    <Field label="Tipo de venta *" fieldKey="unidad_medida">
      <SunmiSelectAdv
        value={form.unidad_medida}
        onChange={(v) => {
          setForm((p) => {
            let modoPedido = p.modo_pedido;
            if (v === "unidad" || !p.factor_pack || p.factor_pack <= 1) {
              modoPedido = "UNIDAD";
            } else if (!p.modo_pedido || p.modo_pedido === "") {
              modoPedido = "BULTO";
            }
            let modoEnvio = p.modo_envio;
            // Alta es no tener `id`: un alta precargada desde la
            // recepción sigue el default igual que una vacía.
            if (!initialData?.id || !p.modo_envio) {
              modoEnvio = defaultModoEnvio(v);
            }
            // Si cambia de kg a otro, resetear modoCompraProveedor
            let modoCompra = p.modoCompraProveedor;
            if (v !== "kg" && modoCompra === "UNIDAD") {
              modoCompra = "BULTO";
            }
            return { ...p, unidad_medida: v, modo_pedido: modoPedido, modo_envio: modoEnvio, modoCompraProveedor: modoCompra };
          });
          if (bolsaDePeso) {
            if (v === "kg") aplicarBolsaDePeso(form.pesoReferenciaKg || bolsaDePeso.pesoSugeridoKg || "");
            else if (form.unidad_medida === "kg") deshacerBolsaDePeso();
          }
        }}
      >
        <SunmiSelectOption value="unidad">Unidad</SunmiSelectOption>
        <SunmiSelectOption value="pack">Pack</SunmiSelectOption>
        <SunmiSelectOption value="cajon">Cajón</SunmiSelectOption>
        <SunmiSelectOption value="kg">Kg</SunmiSelectOption>
      </SunmiSelectAdv>
      <p className="text-xs text-slate-500 mt-1">
        {form.unidad_medida === "kg"
          ? "Se vende por peso en el POS (ej: fiambre, queso, carne)."
          : form.unidad_medida === "unidad"
          ? "Se vende por unidad en el POS."
          : "Se vende por bulto (pack/cajón) en el POS."}
      </p>
    </Field>
  );

  const campoPesoBolsa = bolsaDePeso && form.unidad_medida === "kg" && (
    <Field label="Peso de la bolsa (kg) *" fieldKey="pesoDeLaBolsa">
      <SunmiInput
        type="number"
        step="0.001"
        min="0"
        inputMode="decimal"
        value={form.pesoReferenciaKg}
        onChange={(e) => aplicarBolsaDePeso(e.target.value)}
      />
      <p className="text-xs sunmi-text-muted mt-1">
        El depósito la maneja por bolsa y los locales la venden por kilo. El costo del kilo sale del de la bolsa ÷ este peso.
      </p>
    </Field>
  );

  // "1 pack = 8 un", del formateador de las tarjetas. Solo en el celular.
  const equivalenciaDelPack = celular && showPreciosRef
    ? lineaDeEquivalencia({ precio: null, factor: Number(form.factor_pack), unidad: form.unidad_medida })
    : null;

  const campoFactorPack = (
    <Field label="Factor pack" fieldKey="factor_pack">
      <div className="flex items-center gap-2">
        <div className="flex-1 min-w-0">
          <SunmiInput
            type="number"
            value={form.factor_pack}
            onWheel={(e) => e.target.blur()}
            onChange={(e) => applyFactorPackValue(e.target.value)}
          />
        </div>
        {enableVoiceInputs && (
          <VoiceFieldButton
            fieldName="factor_pack"
            label="Dictar factor pack"
            onResult={(t) => {
              const n = parseVoiceNumber(t);
              if (n !== null && n >= 0) applyFactorPackValue(n);
            }}
          />
        )}
      </div>
      {equivalenciaDelPack && (
        <p data-equivalencia-pack className="text-sm2 sunmi-text-muted">
          {equivalenciaDelPack}
        </p>
      )}
      {/* Los packs posibles para tocar —los de una lata: 24 / 16 / 6 / 4—,
          con el que tiene el campo marcado. Solo si quien abre el alta
          los pasa (2026-11-18). */}
      {Array.isArray(opcionesDeFactor) && opcionesDeFactor.length > 0 && (
        <div className="mt-2">
          <SunmiSolapas
            etiqueta="Unidades por pack"
            opciones={opcionesDeFactor.map((n) => ({ valor: String(n), texto: String(n) }))}
            valor={String(form.factor_pack)}
            onCambiar={(v) => applyFactorPackValue(v)}
          />
        </div>
      )}
      {/* Tercer nivel de empaque: cartón → atado → suelto. Va adentro del
          campo del factor para no mover la grilla de la ficha: cerrado,
          lo único nuevo es el enlace. Un producto por kilo no se vende
          más chico (el servidor lo rechaza). */}
      {form.unidad_medida !== "kg" &&
        (masChicoAbierto ? (
          <>
            <Field label="Sueltos por unidad" fieldKey="sueltos_por_unidad">
              <SunmiInput
                type="number"
                value={form.sueltos_por_unidad}
                onWheel={(e) => e.target.blur()}
                onChange={(e) => setNumber("sueltos_por_unidad", e.target.value)}
              />
            </Field>
            <Field label="Nombre de la unidad" fieldKey="nombre_unidad">
              <SunmiInput
                value={form.nombre_unidad}
                placeholder="atado"
                onChange={(e) => setField("nombre_unidad", e.target.value)}
              />
            </Field>
            <Field label="Nombre del bulto" fieldKey="nombre_bulto">
              <SunmiInput
                value={form.nombre_bulto}
                placeholder="cartón"
                onChange={(e) => setField("nombre_bulto", e.target.value)}
              />
            </Field>
          </>
        ) : (
          <SunmiLinkButton onClick={() => setMasChicoAbierto(true)}>+ Se vende más chico</SunmiLinkButton>
        ))}
    </Field>
  );

  const campoPeso = (
    <Field label="Peso del producto (kg)" fieldKey="peso_kg">
      <div className="flex items-center gap-2">
        <div className="flex-1 min-w-0">
          <SunmiInput
            type="number"
            value={form.peso_kg}
            onWheel={(e) => e.target.blur()}
            onChange={(e) => setNumber("peso_kg", e.target.value)}
          />
        </div>
        {enableVoiceInputs && (
          <VoiceFieldButton
            fieldName="peso_kg"
            label="Dictar peso en kg"
            onResult={(t) => {
              const n = parseVoiceNumber(t);
              if (n !== null && n >= 0) setField("peso_kg", n);
            }}
          />
        )}
      </div>
      <p className="text-xs text-slate-500 mt-1">
        Peso neto del producto o bulto (informativo).
      </p>
    </Field>
  );

  const campoVolumen = (
    <Field label="Volumen (ml)" fieldKey="volumen_ml">
      <div className="flex items-center gap-2">
        <div className="flex-1 min-w-0">
          <SunmiInput
            type="number"
            value={form.volumen_ml}
            onWheel={(e) => e.target.blur()}
            onChange={(e) => setNumber("volumen_ml", e.target.value)}
          />
        </div>
        {enableVoiceInputs && (
          <VoiceFieldButton
            fieldName="volumen_ml"
            label="Dictar volumen en ml"
            onResult={(t) => {
              const n = parseVoiceNumber(t);
              if (n !== null && n >= 0) setField("volumen_ml", n);
            }}
          />
        )}
      </div>
    </Field>
  );

  /* Fila 1: Costo (+ costo unitario ref. en pack/cajón) */
  const campoCosto = (
    <Field label={textosDelCosto?.costo ?? `Costo * ${labelEscalaPrecio}`} fieldKey="precio_costo">
      {puedeEditarCosto ? (
        <div className="flex items-center gap-2">
          <div className="flex-1 min-w-0">
            <SunmiInput
              type="number"
              value={form.precio_costo}
              onWheel={(e) => e.target.blur()}
              onChange={(e) => onChangeCosto(e.target.value)}
            />
            {textosDelCosto?.ayudaCosto && (
              <p className="text-xs sunmi-text-muted mt-1">{textosDelCosto.ayudaCosto}</p>
            )}
          </div>
          {enableVoiceInputs && (
            <VoiceFieldButton
              fieldName="precio_costo"
              label="Dictar precio de costo"
              onResult={(t) => {
                const n = parseVoiceNumber(t);
                if (n !== null && n >= 0) onChangeCosto(n);
              }}
            />
          )}
        </div>
      ) : (
        <>
          <SunmiInput type="number" value={form.precio_costo} readOnly disabled />
          <p className="text-xs sunmi-text-muted mt-1">
            El costo lo administra el depósito. Podés editar el resto (precio de venta, margen, etc.).
          </p>
        </>
      )}
    </Field>
  );

  /* Regla de precio de ESTA ubicación. Margen es el default y deja todo
     como estaba; recargo fijo suma pesos al costo unitario. */
  const campoRegla = (
    <Field label="Regla de precio" fieldKey="reglaPrecio" colSpan>
      <SunmiSelectAdv value={form.reglaPrecio} onChange={onChangeRegla}>
        <option value="MARGEN_PORCENTUAL">Margen porcentual</option>
        <option value="RECARGO_FIJO_UNIDAD">Recargo fijo por unidad</option>
      </SunmiSelectAdv>
      <p className="text-xs sunmi-text-muted mt-1">
        {porRecargo
          ? "El precio sale del costo por unidad más un monto fijo en pesos. No se usa el margen."
          : "El precio sale del costo más un porcentaje. Es el comportamiento de siempre."}
      </p>
    </Field>
  );

  const camposDelRecargo = porRecargo && (
    <>
      <Field label="Costo unitario ref." fieldKey="recargo_costo_unitario">
        <SunmiInput type="number" value={costoUnitarioMostrado ?? ""} readOnly disabled />
        <p className="text-xs text-slate-500 mt-1">
          {showPreciosRef
            ? `Costo del bulto ÷ ${factorPackPrecios} uds.`
            : "El producto se vende por unidad: el costo unitario es el costo."}
        </p>
      </Field>

      <Field label="Recargo por unidad $" fieldKey="recargoFijoUnidad">
        <SunmiInput
          type="number"
          value={form.recargoFijoUnidad}
          onWheel={(e) => e.target.blur()}
          onChange={(e) => onChangeRecargo(e.target.value)}
        />
        <p className="text-xs sunmi-text-muted mt-1">
          Se suma a cada unidad. El monto guardado no cambia cuando sube el costo:
          solo lo modifica una edición manual del precio.
        </p>
      </Field>
    </>
  );

  /* Fila 2: Margen % (fila propia cuando hay refs) */
  const campoMargen = !porRecargo && (
    <Field label="Margen %" fieldKey="margen" colSpan={showPreciosRef}>
      <SunmiInput
        type="number"
        value={form.margen}
        onWheel={(e) => e.target.blur()}
        onChange={(e) => onChangeMargen(e.target.value)}
        onBlur={aplicarRedondeoVenta}
      />
      {/* Margen EFECTIVO: consecuencia del redondeo, no un dato editable.
          Va en texto muted y con etiqueta propia para que no se lea como
          un segundo campo de margen. No viaja en el payload. */}
      <p className="text-xs sunmi-text-muted mt-1">
        Margen efectivo tras redondeo:{" "}
        <span className="tabular-nums">
          {margenEfectivoInfo === null
            ? "—"
            : `${margenEfectivoInfo.toLocaleString("es-AR", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}%`}
        </span>
      </p>
      {/* La ganancia propuesta del alta: de dónde sale, o que hay que elegirla. */}
      {esAlta && !esServicio && propuestaCargada && (
        <p className="text-xs sunmi-text-muted mt-1" data-regla-propuesta>
          {textoDeLaPropuesta(propuesta)}
        </p>
      )}
    </Field>
  );

  // "Por unidad: $2.340,00" debajo de la venta, en el celular, cuando hay pack.
  const ventaPorUnidad =
    celular && showPreciosRef && form.precio_venta !== "" ? toPrecioUnitarioRef(form.precio_venta) : "";

  /* Fila 3: Venta (+ venta unitario ref. en pack/cajón) */
  const campoVenta = (
    <Field label={celular ? `Venta * ${labelEscalaPrecio} · este local` : `Venta * ${labelEscalaPrecio}`} fieldKey="precio_venta">
      <div className="flex items-center gap-2">
        <div className="flex-1 min-w-0">
          <SunmiInput
            type="number"
            value={form.precio_venta}
            onWheel={(e) => e.target.blur()}
            // En modo recargo, escribir el precio a mano recalcula el recargo;
            // es el único camino por el que ese monto cambia.
            onChange={(e) =>
              porRecargo ? onChangeVentaConRecargo(e.target.value) : onChangeVenta(e.target.value)
            }
            onBlur={porRecargo ? undefined : aplicarRedondeoVenta}
          />
        </div>
        {enableVoiceInputs && (
          <VoiceFieldButton
            fieldName="precio_venta"
            label="Dictar precio de venta"
            onResult={(t) => {
              const n = parseVoiceNumber(t);
              if (n !== null && n >= 0) onChangeVenta(n);
            }}
          />
        )}
      </div>
      {ventaPorUnidad !== "" && (
        <p data-venta-por-unidad className="text-sm2 sunmi-text-muted">
          Por unidad: {formatearMoneda(ventaPorUnidad)}
        </p>
      )}
    </Field>
  );

  /* El precio del suelto de ESTA ubicación (tercer nivel de empaque):
     solo si el producto se vende más chico. Vacío = el POS no
     ofrece el suelto acá. */
  const campoVentaSuelto = tieneSueltos && (
    <Field label="Venta suelto" fieldKey="precio_venta_suelto">
      <SunmiInput
        type="number"
        value={form.precio_venta_suelto}
        onWheel={(e) => e.target.blur()}
        onChange={(e) => setNumber("precio_venta_suelto", e.target.value)}
      />
    </Field>
  );

  const campoIva = (
    <Field label="IVA %" fieldKey="iva_porcentaje">
      <SunmiInput
        type="number"
        value={form.iva_porcentaje}
        onWheel={(e) => e.target.blur()}
        onChange={(e) => setNumber("iva_porcentaje", e.target.value)}
      />
    </Field>
  );

  const campoPrecioSugerido = (
    <Field label="Precio sugerido" fieldKey="precio_sugerido">
      <SunmiInput
        type="number"
        value={form.precio_sugerido}
        onWheel={(e) => e.target.blur()}
        onChange={(e) => setNumber("precio_sugerido", e.target.value)}
      />
    </Field>
  );

  const campoVencimiento = (
    <Field label={celular ? "Fecha de vencimiento" : "Fecha vencimiento"} fieldKey="fecha_vencimiento">
      <SunmiInput
        type="date"
        value={form.fecha_vencimiento}
        onChange={(e) => setField("fecha_vencimiento", e.target.value)}
      />
    </Field>
  );

  // Redondeo, Activo y el promedio en recepción: el MISMO manejador para el
  // interruptor de escritorio (`SunmiToggleEstado`) y el del celular
  // (`SunmiToggle` con su rótulo, como en el diseño).
  const onCambiarRedondeo = (v) => {
    setForm((p) => {
      const next = { ...p, redondeo_100: v };
      if (v && Number(p.precio_venta) > 0) {
        next.precio_venta = redondear100(Number(p.precio_venta));
      }
      return next;
    });
  };
  const onCambiarActivo = (v) => setField("activo", v);
  const onCambiarPromedio = (v) => setField("actualizaPromedioPorRecepcion", v);

  const campoModoPedido = (
    <Field label="Modo de pedido" fieldKey="modo_pedido">
      <SunmiSelectAdv
        value={form.modo_pedido || "BULTO"}
        onChange={(v) => setField("modo_pedido", v)}
        disabled={
          form.unidad_medida === "unidad" ||
          !form.factor_pack ||
          form.factor_pack <= 1
        }
      >
        <SunmiSelectOption value="BULTO">Por bulto</SunmiSelectOption>
        <SunmiSelectOption value="UNIDAD">Por unidad</SunmiSelectOption>
      </SunmiSelectAdv>
      {(form.unidad_medida === "unidad" ||
        !form.factor_pack ||
        form.factor_pack <= 1) && (
        <p className="text-xs text-slate-500 mt-1">
          Solo disponible para pack/cajón con factor &gt; 1
        </p>
      )}
    </Field>
  );

  const campoModoEnvio = (
    <Field label={celular ? "Cómo sale (depósito → locales)" : "Cómo sale (depósito→locales)"} fieldKey="modo_envio">
      <SunmiSelectAdv
        value={form.modo_envio || defaultModoEnvio(form.unidad_medida)}
        onChange={(v) => setField("modo_envio", v)}
      >
        <SunmiSelectOption value="SOLO_BULTO">Bulto (cajón/pack)</SunmiSelectOption>
        <SunmiSelectOption value="SOLO_UNIDAD">Unidad</SunmiSelectOption>
      </SunmiSelectAdv>
      <p className="text-xs text-slate-500 mt-1">
        Bulto: local pide solo bultos completos. Unidad: pide por unidad.
      </p>
    </Field>
  );

  const campoModoCompra = (
    <Field label="Modo compra proveedor" fieldKey="modoCompraProveedor">
      <SunmiSelectAdv
        value={form.modoCompraProveedor || "BULTO"}
        onChange={(v) => setField("modoCompraProveedor", v)}
        disabled={form.unidad_medida !== "kg"}
      >
        <SunmiSelectOption value="BULTO">Por kg</SunmiSelectOption>
        <SunmiSelectOption value="UNIDAD">Por pieza / barra</SunmiSelectOption>
      </SunmiSelectAdv>
      {form.unidad_medida !== "kg" && (
        <p className="text-xs text-amber-500 mt-1">
          &quot;Por pieza / barra&quot; solo disponible para productos con tipo de venta Kg.
        </p>
      )}
      {form.unidad_medida === "kg" && form.modoCompraProveedor === "UNIDAD" && (
        <p className="text-xs text-slate-500 mt-1">
          Se pide por piezas al proveedor, pero el stock se lleva en kg.
        </p>
      )}
    </Field>
  );

  const campoPesoReferencia = (
    <Field label="Peso referencia por pieza (kg)" fieldKey="pesoReferenciaKg">
      <SunmiInput
        type="number"
        step="0.001"
        min="0"
        value={form.pesoReferenciaKg}
        onWheel={(e) => e.target.blur()}
        onChange={(e) => setNumber("pesoReferenciaKg", e.target.value)}
        placeholder="ej: 4.5"
      />
      <p className="text-xs text-slate-500 mt-1">
        Ejemplo: mortadela pesa 4.5 kg por pieza.
      </p>
    </Field>
  );

  const campoPesoFijo = (
    <div data-field="pesoEsFijo" tabIndex={0} className="flex flex-col gap-1.5 outline-none focus:ring-1 focus:ring-amber-400/50 rounded-md p-1 -m-1">
      <label className="text-[12px] sunmi-label">Peso fijo / variable</label>
      <SunmiToggleEstado
        value={form.pesoEsFijo}
        onChange={(v) => setField("pesoEsFijo", v)}
      />
      <p className="text-xs text-slate-500 mt-1">
        {form.pesoEsFijo
          ? "Fijo: cada pieza pesa siempre lo mismo (ej: mortadela)."
          : "Variable: el peso varía entre piezas (ej: salame)."}
      </p>
    </div>
  );

  const campoModoVentaDeposito = (
    <Field label="Modo de venta en depósito" fieldKey="modoVentaDeposito">
      <SunmiSelectAdv
        value={form.modoVentaDeposito || "PESO"}
        onChange={(v) => setField("modoVentaDeposito", v)}
      >
        <SunmiSelectOption value="PESO">Por peso (kg)</SunmiSelectOption>
        <SunmiSelectOption value="PIEZA">Por pieza</SunmiSelectOption>
      </SunmiSelectAdv>
      <p className="text-xs text-slate-500 mt-1">
        {form.modoVentaDeposito === "PIEZA"
          ? "El depósito maneja stock y vende por pieza. El local recibe en kg."
          : "El depósito maneja stock y vende por kg (se pesa al vender)."}
      </p>
    </Field>
  );

  const avisoVersion = <AvisoVersionNueva visible={versionNueva} />;

  const avisoEscalaAntesDeGuardar = (
    <AvisoCambioDeEscala
      aviso={avisoEscala}
      onGuardarIgual={() => {
        setEscalaConfirmada(true);
        setAvisoEscala(null);
        // Se vuelve a llamar al submit ya con la confirmación puesta, para
        // que pase por las MISMAS validaciones. Saltear a `onSubmit` acá
        // dejaría un camino de guardado sin el guard de versión.
        setTimeout(() => handleSubmit(), 0);
      }}
      onCancelar={() => setAvisoEscala(null)}
    />
  );

  // ========================================================================
  // EL ACOMODO DEL CELULAR
  // ========================================================================
  //
  // De arriba hacia abajo, el del diseño: la foto, Datos principales y Precios
  // abiertas, Stock y configuración, Configuración de ventas y Otros datos
  // plegadas, y el pie fijo. Los campos que la ficha maestra bloquea van dentro
  // de `MaestroLock`, igual que en escritorio; los del local, afuera.
  if (celular) {
    const bloqueado = (contenido) => (
      <MaestroLock locked={soloLocal}>
        <div className="flex flex-col gap-4">{contenido}</div>
      </MaestroLock>
    );
    const seccion = (clave, titulo, contenido) => (
      <SunmiSection
        plegable
        title={titulo}
        abierta={abiertas[clave]}
        onAlternar={() => alternarSeccion(clave)}
        resumen={RESUMEN_DE_SECCION[clave]}
      >
        {contenido}
      </SunmiSection>
    );

    return (
      <FormaCelular.Provider value={true}>
        <div ref={scrollRef} onKeyDown={handleFormKeyDown} className="flex flex-col gap-3" data-forma="celular">
          {avisoSoloLocal}

          {/* LA FOTO: miniatura y un botón. La url no se ofrece en el celular. */}
          <SunmiCard className="p-3 shadow-none backdrop-blur-none">
            <MaestroLock locked={soloLocal}>
              <div data-field="imagen_url">
                <CargarFotoProducto
                  forma="bloque"
                  productoBaseId={initialData?.id}
                  valor={form.imagen_url}
                  onCambio={(url) => setField("imagen_url", url)}
                />
              </div>
            </MaestroLock>
          </SunmiCard>

          {seccion(
            SECCIONES_CELULAR.DATOS,
            "Datos principales",
            <>
              {bloqueado(
                <>
                  {campoNombre}
                  {avisoCodigoCaja}
                  {campoCodigoBarra}
                  {campoCategoria}
                  {campoProveedor(1)}
                  {proveedoresVisibles >= 2 && campoProveedor(2)}
                  {proveedoresVisibles >= 3 && campoProveedor(3)}
                  {proveedoresVisibles < 3 && (
                    <div>
                      <SunmiLinkButton onClick={() => setProveedoresVisibles((n) => Math.min(3, n + 1))}>
                        + Agregar otro proveedor
                      </SunmiLinkButton>
                    </div>
                  )}
                  {!esServicio && (
                    <>
                      {campoTipoVenta}
                      {campoPesoBolsa}
                      {campoFactorPack}
                    </>
                  )}
                </>
              )}
              <div data-field="activo">
                <SunmiToggle value={form.activo} onChange={onCambiarActivo} label="Activo" />
              </div>
            </>
          )}

          {!esServicio &&
            seccion(
              SECCIONES_CELULAR.PRECIOS,
              "Precios",
              <>
                {antesDelCosto}
                {campoCosto}
                {campoRegla}
                {camposDelRecargo}
                {campoMargen}
                {campoVenta}
                <MaestroLock locked={soloLocal}>
                  <div data-field="redondeo_100">
                    <SunmiToggle value={form.redondeo_100} onChange={onCambiarRedondeo} label="Redondeo a $100" />
                  </div>
                </MaestroLock>
              </>
            )}

          {seccion(
            SECCIONES_CELULAR.STOCK,
            "Stock y configuración",
            bloqueado(
              <>
                {campoArea}
                {!esServicio && (
                  <>
                    {campoModoPedido}
                    {campoModoEnvio}
                    {campoModoCompra}
                    {form.modoCompraProveedor === "UNIDAD" && (
                      <>
                        {campoPesoReferencia}
                        {campoPesoFijo}
                        {campoModoVentaDeposito}
                        <div data-field="actualizaPromedioPorRecepcion">
                          <SunmiToggle
                            value={form.actualizaPromedioPorRecepcion}
                            onChange={onCambiarPromedio}
                            label="Actualizar promedio en recepción"
                          />
                        </div>
                      </>
                    )}
                  </>
                )}
              </>
            )
          )}

          {seccion(
            SECCIONES_CELULAR.VENTAS,
            "Configuración de ventas",
            <>
              {bloqueado(
                <>
                  {campoModalidad}
                  {campoRecargoDefault}
                </>
              )}
              {campoRecargoLocal}
              {notaServicio}
              {!esServicio && campoVentaSuelto}
              {bloqueado(
                <>
                  {!esServicio && (
                    <>
                      {campoPeso}
                      {campoVolumen}
                    </>
                  )}
                  {campoIva}
                </>
              )}
            </>
          )}

          {seccion(
            SECCIONES_CELULAR.OTROS,
            "Otros datos",
            <>
              {bloqueado(
                <>
                  {campoCodigoSecundario}
                  {campoSku}
                </>
              )}
              {initialData?.id && campoCodigoPropio}
              {campoCodigoProveedorAlCrear && bloqueado(campoCodigoProveedorAlCrear)}
              {bloqueCodigosProveedor}
              {bloqueado(
                <>
                  {campoDescripcion}
                  {campoPrecioSugerido}
                  {campoVencimiento}
                </>
              )}
            </>
          )}
        </div>

        {/* EL PIE FIJO: siempre a la vista, con los avisos que hay que leer
            antes de guardar arriba de los dos botones. Se pega abajo del
            contenedor que scrollea, que es el `<main>` del shell. */}
        <div data-pie-fijo className="sticky bottom-0 -mx-4 mt-3 flex flex-col gap-2 px-4 py-2.5 sunmi-card-surface border-x-0 border-b-0">
          {avisoVersion}
          {avisoEscalaAntesDeGuardar}
          <div className="grid grid-cols-2 gap-2">
            <SunmiButton color="slate" onClick={onCancel} className="w-full">
              Cancelar
            </SunmiButton>
            <SunmiButton color="primary" onClick={handleSubmit} disabled={verificandoVersion || versionNueva} className="w-full">
              {verificandoVersion ? "Verificando…" : label}
            </SunmiButton>
          </div>
        </div>

        <SunmiEscanerCodigoBarra
          abierto={escaneando !== null}
          onCerrar={() => setEscaneando(null)}
          onCodigo={(codigo) => {
            const campo = escaneando;
            setEscaneando(null);
            if (campo) setField(campo, alEscribirCodigoBarra(String(codigo ?? ""), form[campo]));
          }}
          onSinCamara={(motivo) => {
            setEscaneando(null);
            alert(MENSAJES_SIN_CAMARA[motivo] || "No se pudo abrir la cámara.");
          }}
          ayuda="Apuntá al código de barras del producto."
        />
      </FormaCelular.Provider>
    );
  }

  return (
    <>
      <div
        ref={scrollRef}
        onKeyDown={handleFormKeyDown}
        className="mx-auto w-full max-w-5xl space-y-5"
      >
        {avisoSoloLocal}

        {/* IDENTIDAD */}
        <Section title="Identidad">
          <MaestroLock locked={soloLocal}>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {campoNombre}

            {avisoCodigoCaja}

            {campoCodigoBarra}

            {campoCodigoSecundario}

            {campoSku}

            {campoDescripcion}
          </div>
          </MaestroLock>
        </Section>

        {/* CÓDIGO PROPIO DE ESTA UBICACIÓN — tercer código, editable SIEMPRE por el
            local activo (incluso cuando la ficha maestra está bloqueada). No modifica
            los dos códigos generales de la base. Solo en producto existente. */}
        {initialData?.id && (
          <Section title="Código propio de esta ubicación">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {campoCodigoPropio}
            </div>
          </Section>
        )}

        {/* MODALIDAD — producto normal vs servicio de importe variable */}
        <Section title="Modalidad">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <MaestroLock locked={soloLocal}>
            {campoModalidad}

            {campoRecargoDefault}
            </MaestroLock>

            {campoRecargoLocal}
          </div>

          {notaServicio}
        </Section>

        {/* CATÁLOGOS */}
        <Section title="Catálogos">
          <MaestroLock locked={soloLocal}>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {campoCategoria}

            {campoArea}
          </div>
          </MaestroLock>
        </Section>

        {/* PROVEEDORES */}
        <Section title="Proveedores">
          <MaestroLock locked={soloLocal}>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {campoProveedor(1)}

            {campoProveedor(2)}

            {campoProveedor(3)}

            {campoCodigoProveedorAlCrear}
          </div>
          </MaestroLock>
        </Section>

        {bloqueCodigosProveedor}

        {/* VENTA EN LOCAL + PRECIOS — ocultos para servicios de importe variable */}
        {!esServicio && (
        <>
        <Section title="Venta en local">
          <MaestroLock locked={soloLocal}>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {campoTipoVenta}

            {campoPesoBolsa}

            {campoFactorPack}

            {campoPeso}

            {campoVolumen}
          </div>
          </MaestroLock>
        </Section>

        {/* PRECIOS — orden lógico: costo → margen → venta */}
        <Section title="Precios">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Arriba del costo, lo que mande el alta desde una lista. */}
            {antesDelCosto && <div className="md:col-span-2">{antesDelCosto}</div>}
            {/* Fila 1: Costo (+ costo unitario ref. en pack/cajón) */}
            {campoCosto}

            {/* El costo unitario depende del PACK, no de quién mira la ficha.
                Estaba condicionado además a `puedeEditarCosto`, así que en un local
                sobre un producto del depósito desaparecía: se veía el costo del bulto
                en solo lectura pero no su costo por unidad, y había que dividir a mano.
                No se ocultaba nada sensible —es una división del número que ya está a
                la vista— y la venta unitaria de acá abajo nunca tuvo esa condición.
                Ahora se muestra siempre que haya pack, y cuando el costo no es editable
                se presenta en solo lectura igual que el campo de costo de arriba. */}
            {showPreciosRef && (
              <Field label={textosDelCosto?.unitario ?? "Costo unitario ref."} fieldKey="precio_costo_unitario_ref">
                {puedeEditarCosto ? (
                  <SunmiInput
                    type="number"
                    value={toPrecioUnitarioRef(form.precio_costo)}
                    onWheel={(e) => e.target.blur()}
                    onChange={(e) => onChangeCostoUnitarioRef(e.target.value)}
                  />
                ) : (
                  <SunmiInput
                    type="number"
                    value={toPrecioUnitarioRef(form.precio_costo)}
                    readOnly
                    disabled
                  />
                )}
                <p className="text-xs text-slate-500 mt-1">
                  {textosDelCosto?.ayudaUnitario ?? <>Referencia: costo del bulto ÷ {factorPackPrecios} uds.</>}
                </p>
              </Field>
            )}

            {campoRegla}

            {camposDelRecargo}

            {campoMargen}

            {campoVenta}

            {campoVentaSuelto}

            {showPreciosRef && (
              <Field label="Venta unitario ref." fieldKey="precio_venta_unitario_ref">
                <SunmiInput
                  type="number"
                  value={toPrecioUnitarioRef(form.precio_venta)}
                  onWheel={(e) => e.target.blur()}
                  onChange={(e) => onChangeVentaUnitarioRef(e.target.value)}
                />
                <p className="text-xs text-slate-500 mt-1">
                  Referencia: venta del bulto ÷ {factorPackPrecios} uds.
                </p>
              </Field>
            )}
          </div>
        </Section>
        </>
        )}

        {/* DATOS FISCALES — IVA no participa en el cálculo de precios */}
        <Section title="Datos fiscales">
          <MaestroLock locked={soloLocal}>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {campoIva}
          </div>
          </MaestroLock>
        </Section>

        {/* OTROS */}
        <Section title="Otros">
          <MaestroLock locked={soloLocal}>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {campoPrecioSugerido}

            {campoVencimiento}

            {/* ── LA FOTO: CARGAR ES LO PRINCIPAL, LA URL ES LO SECUNDARIO ──
                Hasta acá lo único que había era el campo de la url, y desde el
                celular —que es donde se cargan los productos— eso no se puede
                completar: hay que tener la foto ya subida en otro lado.

                El campo NO se saca, porque sigue sirviendo para una foto que ya
                está en algún lado. Baja de lugar y lo dice. */}
            <Field label="Foto del producto" fieldKey="imagen_url" colSpan>
              <CargarFotoProducto
                productoBaseId={initialData?.id}
                valor={form.imagen_url}
                onCambio={(url) => setField("imagen_url", url)}
              />
            </Field>

            <Field label="Imagen URL (opcional, si ya está en otro lado)" fieldKey="imagen_url" colSpan>
              <SunmiInput
                value={form.imagen_url}
                onChange={(e) => setField("imagen_url", e.target.value)}
              />
            </Field>
          </div>
          </MaestroLock>
        </Section>

        {/* OPCIONES */}
        <Section title="Opciones">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {!esServicio && (
            <MaestroLock locked={soloLocal}>
            <div data-field="redondeo_100" tabIndex={0} className="flex flex-col gap-1.5 outline-none focus:ring-1 focus:ring-amber-400/50 rounded-md p-1 -m-1">
              <label className="text-[12px] sunmi-label">Redondeo a $100</label>
              <SunmiToggleEstado
                value={form.redondeo_100}
                onChange={onCambiarRedondeo}
              />
            </div>
            </MaestroLock>
            )}

            {/* El toggle "Es combo" se removió: los combos se crean/editan por su
                flujo propio (+ Combo). El alta/edición normal nunca cambia es_combo. */}

            <div data-field="activo" tabIndex={0} className="flex flex-col gap-1.5 outline-none focus:ring-1 focus:ring-amber-400/50 rounded-md p-1 -m-1">
              <label className="text-[12px] sunmi-label">Activo</label>
              <SunmiToggleEstado
                value={form.activo}
                onChange={onCambiarActivo}
              />
            </div>
          </div>
        </Section>

        {/* REPOSICIÓN AUTOMÁTICA + COMPRA A PROVEEDOR — no aplican a servicios */}
        {!esServicio && (
        <>
        <Section title="Reposición automática">
          <MaestroLock locked={soloLocal}>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {campoModoPedido}

            {campoModoEnvio}
          </div>
          </MaestroLock>
        </Section>

        {/* COMPRA A PROVEEDOR */}
        <Section title={
          <span className="flex items-center gap-2">
            Compra a proveedor
            {form.modoCompraProveedor === "UNIDAD" && (
              <span className="px-1.5 py-0.5 text-[9px] font-bold uppercase rounded bg-red-600 text-white leading-none">
                Fiambre
              </span>
            )}
          </span>
        }>
          <MaestroLock locked={soloLocal}>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {campoModoCompra}

            {form.modoCompraProveedor === "UNIDAD" && (
              <>
                {campoPesoReferencia}

                {campoPesoFijo}

                {campoModoVentaDeposito}

                <div data-field="actualizaPromedioPorRecepcion" tabIndex={0} className="flex flex-col gap-1.5 outline-none focus:ring-1 focus:ring-amber-400/50 rounded-md p-1 -m-1">
                  <label className="text-[12px] sunmi-label">Actualizar promedio en recepción</label>
                  <SunmiToggleEstado
                    value={form.actualizaPromedioPorRecepcion}
                    onChange={onCambiarPromedio}
                  />
                  <p className="text-xs text-slate-500 mt-1">
                    Al recibir mercadería, recalcular peso promedio con los kg reales.
                  </p>
                </div>
              </>
            )}
          </div>
          </MaestroLock>
        </Section>
        </>
        )}
      </div>

      <div className="mx-auto w-full max-w-5xl mt-4 pt-4 border-t border-slate-800 space-y-3">
        {avisoVersion}

        {/* Va acá, pegado al de versión y arriba del botón, porque es la misma
            clase de aviso: algo que hay que leer ANTES de guardar. */}
        {avisoEscalaAntesDeGuardar}

        <div className="flex justify-end gap-2">
          <SunmiButton color="cyan" onClick={onCancel}>
            Cancelar
          </SunmiButton>

          {/* Bloqueado mientras se verifica (evita el doble clic) y mientras
              haya versión nueva sin recargar. */}
          <SunmiButton onClick={handleSubmit} disabled={verificandoVersion || versionNueva}>
            {verificandoVersion ? "Verificando…" : label}
          </SunmiButton>
        </div>
      </div>
    </>
  );
}

/* ============================================================
   SUBCOMPONENTES LOCALES
   ============================================================ */

/** Sección visual — panel con fondo diferenciado y borde visible */
function Section({ title, children }) {
  return (
    <SunmiPanel className="ring-2 ring-inset sunmi-ring shadow-sm">
      <div className="flex items-center pb-2 mb-3 border-b sunmi-divider">
        <h3 className="text-[13px] sunmi-section-title">{title}</h3>
      </div>
      {children}
    </SunmiPanel>
  );
}

/** Campo con label — data-field permite Enter→next. En la forma celular el
    rótulo es el del diseño: 13 px, medio, gris del tema, sin margen propio. */
function Field({ label, children, colSpan, fieldKey }) {
  const celular = useContext(FormaCelular);
  return (
    <div
      data-field={fieldKey}
      className={colSpan ? "md:col-span-2 flex flex-col gap-1.5" : "flex flex-col gap-1.5"}
    >
      <label className={celular ? "text-sm3 font-medium sunmi-text-muted" : "text-[12px] sunmi-label mb-1 block"}>{label}</label>
      {children}
    </div>
  );
}
