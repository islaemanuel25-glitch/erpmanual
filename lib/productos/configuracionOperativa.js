// lib/productos/configuracionOperativa.js
//
// LA CONFIGURACIÓN OPERATIVA DE UN PRODUCTO: UNA SOLA FUNCIÓN DE REGLAS
// (2026-12-15).
//
// ── LA REGLA DE EMANUEL ────────────────────────────────────────────────────
//
// Cómo es cada producto —por kilo, por pieza, por bulto, peso fijo o
// variable, cómo se compra, se envía y se vende— lo decide QUIEN LO CREA, y
// queda guardado en la ficha. El sistema respeta esa configuración: no la
// reclasifica ni la marca como error. Comprar y enviar por bulto y vender por
// kilo en el local es la conversión, y es válido (la bolsa sellada de chisitos
// de 400 g).
//
// ── QUÉ HAY ACÁ, Y QUÉ NO ─────────────────────────────────────────────────
//
// EXACTAMENTE la validación que ya hacían el formulario de alta y edición y
// sus rutas antes del 2026-12-15, juntada en un lugar para que la usen igual
// el formulario (`validar` de FormProducto), las rutas de alta y edición,
// `crear_producto` y `cambiar_configuracion_operativa`. Ni una regla más:
//
//   · un pack o un cajón necesita su factor (el formulario);
//   · la compra "Por pieza / barra" es solo para Kg (el formulario);
//   · la venta por pieza del depósito es solo para Kg (las rutas,
//     `piezaFijaFueraDeKilo`);
//   · el modo de pedido se normaliza como lo hacían las rutas
//     (`modoPedidoValido`, que eran dos copias de `validarModoPedido`).
//
// El 2026-12-15 se le habían agregado reglas propias —kilo comprado por bulto,
// envío en bultos de un kilo, peso de referencia obligatorio, factor en kilo—
// y un molde "por kilo" que decidía la configuración en lugar de quien crea
// el producto. Se sacaron: el defecto de la Mozzarella Paladini no era una
// configuración incompatible, era que `crear_producto` no armaba la ficha
// como el formulario.
//
// Módulo puro: sin React y sin Prisma.

import { piezaFijaFueraDeKilo, TEXTO_PIEZA_FIJA_FUERA_DE_KILO } from "../conversiones/stock.js";

/** Los campos de la configuración operativa, con su columna en `ProductoBase`. */
export const COLUMNA_DE_CAMPO = Object.freeze({
  unidadMedida: "unidad_medida",
  factorPack: "factor_pack",
  modoCompraProveedor: "modoCompraProveedor",
  modoVentaDeposito: "modoVentaDeposito",
  modoStock: "modo_stock",
  modoPedido: "modo_pedido",
  modoEnvio: "modo_envio",
  pesoEsFijo: "pesoEsFijo",
  pesoReferenciaKg: "pesoReferenciaKg",
  pesoPromedioKg: "pesoPromedioKg",
});
export const CAMPOS_OPERATIVOS = Object.freeze(Object.keys(COLUMNA_DE_CAMPO));

/** Cómo se nombra cada campo en un mensaje. */
export const ROTULO_DE_CAMPO = Object.freeze({
  unidadMedida: "Tipo de venta",
  factorPack: "Factor del pack",
  modoCompraProveedor: "Compra al proveedor",
  modoVentaDeposito: "Venta en el depósito",
  modoStock: "Stock",
  modoPedido: "Pedido",
  modoEnvio: "Envío",
  pesoEsFijo: "Peso fijo",
  pesoReferenciaKg: "Peso de referencia (kg)",
  pesoPromedioKg: "Peso promedio (kg)",
});

/** Los valores que ofrece el formulario en cada selector (los enums de la base). */
export const UNIDADES = Object.freeze(["unidad", "pack", "cajon", "kg"]);
export const MODOS = Object.freeze({
  modoCompraProveedor: Object.freeze(["BULTO", "UNIDAD"]),
  modoVentaDeposito: Object.freeze(["PESO", "PIEZA"]),
  modoStock: Object.freeze(["BULTO", "UNIDAD"]),
  modoPedido: Object.freeze(["BULTO", "UNIDAD"]),
  modoEnvio: Object.freeze(["SOLO_BULTO", "MIXTO", "SOLO_UNIDAD"]),
});

/** Las reglas. La clave es estable: los candados la leen. */
export const REGLA = Object.freeze({
  FACTOR_EN_PACK: "factor_en_pack",
  PIEZA_SIN_KILO: "compra_por_pieza_sin_kilo",
  PIEZA_FIJA_FUERA_DE_KILO: "pieza_fija_fuera_de_kilo",
});

/** Los textos son los que ya mostraban el formulario y las rutas, letra por letra. */
export const TEXTO_REGLA = Object.freeze({
  [REGLA.FACTOR_EN_PACK]: "Definí un factor de pack válido (>0).",
  [REGLA.PIEZA_SIN_KILO]: "Modo compra 'Por pieza / barra' solo aplica a productos con tipo de venta Kg.",
  [REGLA.PIEZA_FIJA_FUERA_DE_KILO]: TEXTO_PIEZA_FIJA_FUERA_DE_KILO,
});

/**
 * LA CONFIGURACIÓN DE UNA FICHA, con los nombres de esta función. Acepta la
 * fila de Prisma o el formulario (`unidad_medida`, `factor_pack`…) o la forma
 * del chat (`unidadMedida`…).
 */
export function configuracionDeLaFicha(base = {}) {
  const b = base ?? {};
  const de = (camel, col) => (b[camel] !== undefined ? b[camel] : b[col]);
  const decimal = (v) => (v === null || v === undefined || v === "" ? null : Number(v));
  return {
    unidadMedida: de("unidadMedida", "unidad_medida") ?? null,
    factorPack: decimal(de("factorPack", "factor_pack")),
    modoCompraProveedor: de("modoCompraProveedor", "modo_compra_proveedor") ?? "BULTO",
    modoVentaDeposito: de("modoVentaDeposito", "modo_venta_deposito") ?? "PESO",
    modoStock: de("modoStock", "modo_stock") ?? "BULTO",
    modoPedido: de("modoPedido", "modo_pedido") ?? null,
    modoEnvio: de("modoEnvio", "modo_envio") ?? null,
    pesoEsFijo: Boolean(de("pesoEsFijo", "peso_es_fijo") ?? false),
    pesoReferenciaKg: decimal(de("pesoReferenciaKg", "peso_referencia_kg")),
    pesoPromedioKg: decimal(de("pesoPromedioKg", "peso_promedio_kg")),
  };
}

/** La configuración en columnas de `ProductoBase`, para escribirla. */
export function columnasDeLaConfiguracion(conf) {
  const out = {};
  for (const campo of CAMPOS_OPERATIVOS) if (conf[campo] !== undefined) out[COLUMNA_DE_CAMPO[campo]] = conf[campo];
  return out;
}

/**
 * ¿LA ACEPTA EL FORMULARIO? Las reglas de arriba, y el modo de pedido
 * normalizado como lo guardan las rutas. Nada más.
 *
 * @param ficha  la fila, el formulario o la forma del chat
 * @returns `{ ok, errores: [{ regla, campos, texto }], normalizada }`
 */
export function validarConfiguracionOperativa(ficha = {}) {
  const c = configuracionDeLaFicha(ficha);
  const errores = [];
  const falla = (regla, campos) => errores.push({ regla, campos, texto: TEXTO_REGLA[regla] });

  // El formulario: `!form.factor_pack || Number(form.factor_pack) <= 0`.
  if (c.unidadMedida === "pack" || c.unidadMedida === "cajon") {
    if (!c.factorPack || c.factorPack <= 0) falla(REGLA.FACTOR_EN_PACK, ["unidadMedida", "factorPack"]);
  }
  // El formulario: compra por pieza fuera de Kg.
  if (c.modoCompraProveedor === "UNIDAD" && c.unidadMedida !== "kg") {
    falla(REGLA.PIEZA_SIN_KILO, ["unidadMedida", "modoCompraProveedor"]);
  }
  // Las rutas: la venta por pieza del depósito fuera de kilo.
  if (piezaFijaFueraDeKilo({ unidad_medida: c.unidadMedida, modoVentaDeposito: c.modoVentaDeposito, pesoEsFijo: c.pesoEsFijo })) {
    falla(REGLA.PIEZA_FIJA_FUERA_DE_KILO, ["unidadMedida", "pesoEsFijo", "modoVentaDeposito"]);
  }

  const normalizada = { ...c, modoPedido: modoPedidoValido(c.modoPedido, c.unidadMedida, c.factorPack) };
  return { ok: errores.length === 0, errores, normalizada };
}

/**
 * EL MODO DE PEDIDO QUE VALE: sin bulto (unidad, o factor de 1 o ninguno) se
 * pide por unidad; con bulto, lo pedido o BULTO. Eran dos copias iguales de
 * `validarModoPedido`, en la ruta de alta y en la de edición.
 */
export function modoPedidoValido(modoPedido, unidadMedida, factorPack) {
  if (unidadMedida === "unidad" || !factorPack || factorPack <= 1) return "UNIDAD";
  if (modoPedido === "BULTO" || modoPedido === "UNIDAD") return modoPedido;
  return "BULTO";
}

/** Los errores en una frase, para una respuesta. */
export const textoDeLosErrores = (errores = []) => errores.map((e) => e.texto).join(" ");

/** La columna del campo que una respuesta señala: el último de la primera regla. */
export const campoDelError = (errores = []) => COLUMNA_DE_CAMPO[errores[0]?.campos.at(-1)] ?? null;
