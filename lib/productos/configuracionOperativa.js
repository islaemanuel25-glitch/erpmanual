// lib/productos/configuracionOperativa.js
//
// LA CONFIGURACIÓN OPERATIVA DE UN PRODUCTO: UNA SOLA FUNCIÓN DE REGLAS
// (2026-12-15).
//
// ── POR QUÉ EXISTE ─────────────────────────────────────────────────────────
//
// La Mozzarella Paladini (3749) se creó por el chat con "kg" y quedó con compra
// por BULTO y sin peso de referencia. Kilo + compra por bulto es la ficha del
// trozado y el pan: la cantidad del papel cuenta CAJONES ENTEROS
// (`kilosQueFacturaElRenglon`), así que la recepción #1079 no aceptaba los
// 14,13 kg del papel. Nadie lo rechazó al crearla porque cada camino —el
// formulario, la ruta de alta, la de edición, el MCP— validaba un pedazo
// distinto, o nada.
//
// Esta es la única definición de qué combinaciones de unidad, factor, modos y
// pesos son compatibles. La usan el alta y la edición del ERP (las rutas que
// usa el formulario), `crear_producto` y `cambiar_configuracion_operativa` del
// MCP, y el chequeo de salud que lista las fichas que hoy no cumplen.
//
// ── DE DÓNDE SALEN LAS REGLAS ─────────────────────────────────────────────
//
// No se inventó ninguna. Cada una dice de dónde viene:
//
//   · lo que el formulario ya exige (`validate` de FormProducto: factor en pack
//     y cajón; "Por pieza / barra" solo con Kg; el peso de la bolsa);
//   · lo que las rutas ya exigen (`piezaFijaFueraDeKilo`, `validarModoPedido`,
//     los sueltos que no van en kg);
//   · lo que hacen los productos por kilo que FUNCIONAN en el circuito entero
//     con decimales —Queso Cremoso Cremac (2086), mozzarella tremblay (2888),
//     la bolsa de peso (`fichaDeBolsaDePesoFijo`)—: los tres compran por
//     PIEZA con peso de referencia, no tienen factor, piden por UNIDAD y
//     envían SOLO_UNIDAD. Es lo que `esProductoFiambre` y
//     `elDepositoCuentaPorKilo` necesitan para que la recepción lea kilos.
//
// Módulo puro: sin React y sin Prisma.

import { fichaDeBolsaDePesoFijo, piezaFijaFueraDeKilo, TEXTO_PIEZA_FIJA_FUERA_DE_KILO } from "../conversiones/stock.js";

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

export const UNIDADES = Object.freeze(["unidad", "pack", "cajon", "kg"]);
export const MODOS = Object.freeze({
  modoCompraProveedor: Object.freeze(["BULTO", "UNIDAD"]),
  modoVentaDeposito: Object.freeze(["PESO", "PIEZA"]),
  modoStock: Object.freeze(["BULTO", "UNIDAD"]),
  modoPedido: Object.freeze(["BULTO", "UNIDAD"]),
  modoEnvio: Object.freeze(["SOLO_BULTO", "MIXTO", "SOLO_UNIDAD"]),
});

/** Las reglas, con su texto. La clave es estable: los candados y el chequeo la leen. */
export const REGLA = Object.freeze({
  UNIDAD_INVALIDA: "unidad_invalida",
  MODO_INVALIDO: "modo_invalido",
  FACTOR_EN_PACK: "factor_en_pack",
  FACTOR_EN_KILO: "factor_en_kilo",
  FACTOR_EN_UNIDAD: "factor_en_unidad",
  PIEZA_SIN_KILO: "compra_por_pieza_sin_kilo",
  PIEZA_SIN_PESO: "compra_por_pieza_sin_peso",
  KILO_POR_BULTO: "kilo_comprado_por_bulto",
  PIEZA_FIJA_FUERA_DE_KILO: "pieza_fija_fuera_de_kilo",
  ENVIO_EN_BULTOS_POR_KILO: "envio_en_bultos_por_kilo",
  PESO_INVALIDO: "peso_invalido",
});

export const TEXTO_REGLA = Object.freeze({
  [REGLA.UNIDAD_INVALIDA]: `El tipo de venta tiene que ser uno de: ${UNIDADES.join(", ")}.`,
  [REGLA.FACTOR_EN_PACK]: "Un pack o un cajón necesita su factor: cuántas unidades trae, un número entero de 2 o más.",
  [REGLA.FACTOR_EN_KILO]:
    "Un producto por kilo no tiene factor de pack: el kilo no se parte en unidades. Sacá el factor; si en realidad se vende por pack o cajón, eso es cambiar_presentacion.",
  [REGLA.FACTOR_EN_UNIDAD]: "Un producto por unidad no tiene factor de pack. Si viene en packs, el tipo de venta es pack o cajón.",
  [REGLA.PIEZA_SIN_KILO]: "La compra por pieza o barra es solo para productos por kilo (es la regla del formulario).",
  [REGLA.PIEZA_SIN_PESO]:
    "Un producto por kilo que se compra por pieza o barra necesita el peso de referencia: cuánto pesa más o menos una pieza, en kilos. Sin él la recepción no puede leer los kilos del papel.",
  [REGLA.KILO_POR_BULTO]:
    "Un producto por kilo con compra por bulto se recibe en bultos ENTEROS: la recepción no acepta kilos con decimales (14,13 kg no entra). Para comprarlo por peso: compra por pieza con peso de referencia, como el queso cremoso o la mozzarella tremblay.",
  [REGLA.PIEZA_FIJA_FUERA_DE_KILO]: TEXTO_PIEZA_FIJA_FUERA_DE_KILO,
  [REGLA.ENVIO_EN_BULTOS_POR_KILO]: "Un producto por kilo se envía por unidad (SOLO_UNIDAD): no tiene bulto que mandar entero.",
  [REGLA.PESO_INVALIDO]: "Los pesos van en kilos, mayores que cero.",
});

const num = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
};

/**
 * LA CONFIGURACIÓN DE UNA FICHA, con los nombres de esta función. Acepta la
 * fila de Prisma (`unidad_medida`, `factor_pack`…) o la forma del chat.
 */
export function configuracionDeLaFicha(base = {}) {
  const b = base ?? {};
  const de = (camel, col) => (b[camel] !== undefined ? b[camel] : b[col]);
  const decimal = (v) => (v === null || v === undefined ? null : Number(v));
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
 * EL MOLDE DE UN PRODUCTO POR KILO, como los que funcionan (2086, 2888): se
 * compra por pieza con peso de referencia, se guarda y se vende por peso, se
 * pide y se envía por unidad, sin factor.
 *
 * Con peso variable (el queso, la mozzarella) el depósito lo cuenta por peso,
 * como los dos moldes. Con peso fijo es la ficha de la bolsa de peso.
 *
 * @param pesoReferenciaKg  cuánto pesa más o menos una pieza o barra
 * @param pesoEsFijo        true si cada pieza pesa siempre lo mismo (mortadela)
 */
export function configuracionPorKilo({ pesoReferenciaKg = null, pesoEsFijo = false } = {}) {
  // Peso fijo es la bolsa de peso (el maní, la mortadela): esa ficha ya existe
  // y funciona, así que se usa tal cual (`fichaDeBolsaDePesoFijo`).
  const conPesoFijo = pesoEsFijo === true;
  const bolsa = conPesoFijo ? fichaDeBolsaDePesoFijo(pesoReferenciaKg) : null;
  if (bolsa) return { ...configuracionDeLaFicha(bolsa), factorPack: null, pesoPromedioKg: null };
  return {
    unidadMedida: "kg",
    factorPack: null,
    modoCompraProveedor: "UNIDAD",
    modoVentaDeposito: "PESO",
    modoStock: "BULTO",
    modoPedido: "UNIDAD",
    modoEnvio: "SOLO_UNIDAD",
    pesoEsFijo: pesoEsFijo === true,
    pesoReferenciaKg: pesoReferenciaKg === null || pesoReferenciaKg === undefined ? null : Number(pesoReferenciaKg),
    pesoPromedioKg: null,
  };
}

/**
 * ¿ES COMPATIBLE ESTA CONFIGURACIÓN? Rechaza lo que no anda en el circuito
 * (comprar, recibir, guardar, transferir, vender) y normaliza lo que el ERP ya
 * normalizaba en silencio (el pedido por unidad sin bulto, el factor de 1 en
 * unidad). El envío por defecto NO lo pone: lo sigue poniendo quien llama.
 *
 * @param conf  la configuración completa —la de hoy con los cambios encima—,
 *              con los nombres de `CAMPOS_OPERATIVOS`
 * @returns `{ ok, errores: [{ regla, campos, texto }], normalizada }`
 */
export function validarConfiguracionOperativa(conf = {}) {
  const c = { ...configuracionDeLaFicha(conf) };
  const errores = [];
  const falla = (regla, campos) => errores.push({ regla, campos, texto: TEXTO_REGLA[regla] });

  if (!UNIDADES.includes(c.unidadMedida)) {
    falla(REGLA.UNIDAD_INVALIDA, ["unidadMedida"]);
    return { ok: false, errores, normalizada: c };
  }
  for (const [campo, validos] of Object.entries(MODOS)) {
    if (c[campo] !== null && !validos.includes(c[campo])) {
      errores.push({ regla: REGLA.MODO_INVALIDO, campos: [campo], texto: `${ROTULO_DE_CAMPO[campo]} tiene que ser uno de: ${validos.join(", ")}.` });
    }
  }
  for (const campo of ["pesoReferenciaKg", "pesoPromedioKg"]) {
    const v = num(c[campo]);
    if (v !== null && !(v > 0)) falla(REGLA.PESO_INVALIDO, [campo]);
  }
  const factor = num(c.factorPack);
  const kilo = c.unidadMedida === "kg";

  // ── EL FACTOR ─────────────────────────────────────────────────────────
  if (c.unidadMedida === "pack" || c.unidadMedida === "cajon") {
    if (!(Number.isInteger(factor) && factor >= 2)) falla(REGLA.FACTOR_EN_PACK, ["unidadMedida", "factorPack"]);
  } else if (factor !== null && factor > 1) {
    falla(kilo ? REGLA.FACTOR_EN_KILO : REGLA.FACTOR_EN_UNIDAD, ["unidadMedida", "factorPack"]);
  } else {
    // Lo que el formulario manda (1 en unidad) y lo que guardan los de kilo (nada).
    c.factorPack = kilo ? null : 1;
  }

  // ── LA COMPRA ─────────────────────────────────────────────────────────
  if (c.modoCompraProveedor === "UNIDAD" && !kilo) falla(REGLA.PIEZA_SIN_KILO, ["unidadMedida", "modoCompraProveedor"]);
  if (kilo && c.modoCompraProveedor === "UNIDAD" && !(num(c.pesoReferenciaKg) > 0)) {
    falla(REGLA.PIEZA_SIN_PESO, ["modoCompraProveedor", "pesoReferenciaKg"]);
  }
  if (kilo && c.modoCompraProveedor === "BULTO") falla(REGLA.KILO_POR_BULTO, ["unidadMedida", "modoCompraProveedor"]);

  // ── LA VENTA POR PIEZA DEL DEPÓSITO ───────────────────────────────────
  if (piezaFijaFueraDeKilo({ unidad_medida: c.unidadMedida, modoVentaDeposito: c.modoVentaDeposito, pesoEsFijo: c.pesoEsFijo })) {
    falla(REGLA.PIEZA_FIJA_FUERA_DE_KILO, ["unidadMedida", "modoVentaDeposito", "pesoEsFijo"]);
  }

  // ── PEDIDO Y ENVÍO ────────────────────────────────────────────────────
  // El pedido por bulto sin bulto se normaliza como siempre lo hicieron las
  // rutas (`modoPedidoValido`, que eran dos copias de `validarModoPedido`).
  c.modoPedido = modoPedidoValido(c.modoPedido, c.unidadMedida, kilo ? null : factor);
  // Un kilo no tiene bulto: mandarlo SOLO en bultos no tiene sentido. MIXTO
  // no se rechaza porque, sin bulto, se comporta como por unidad, y la ruta
  // de alta lo ponía por defecto.
  if (kilo && c.modoEnvio === "SOLO_BULTO") falla(REGLA.ENVIO_EN_BULTOS_POR_KILO, ["unidadMedida", "modoEnvio"]);

  return { ok: errores.length === 0, errores, normalizada: c };
}

/**
 * EL MODO DE PEDIDO QUE VALE: sin bulto (unidad, kilo o factor de 1) se pide
 * por unidad; con bulto, lo pedido o BULTO. Eran dos copias iguales de
 * `validarModoPedido`, en la ruta de alta y en la de edición.
 */
export function modoPedidoValido(modoPedido, unidadMedida, factorPack) {
  if (unidadMedida === "unidad" || !factorPack || factorPack <= 1) return "UNIDAD";
  if (modoPedido === "BULTO" || modoPedido === "UNIDAD") return modoPedido;
  return "BULTO";
}

/** Los errores en una frase, para una respuesta. */
export const textoDeLosErrores = (errores = []) => errores.map((e) => e.texto).join(" ");

/** ¿Es la misma familia? Kilo contra todo lo demás. */
export const esKilo = (conf) => configuracionDeLaFicha(conf).unidadMedida === "kg";

/** Los campos que difieren entre dos configuraciones. */
export function camposQueCambian(antes, despues) {
  const a = configuracionDeLaFicha(antes);
  const d = configuracionDeLaFicha(despues);
  return CAMPOS_OPERATIVOS.filter((k) => {
    const x = a[k];
    const y = d[k];
    if ((x === null || x === undefined) && (y === null || y === undefined)) return false;
    if (typeof x === "number" || typeof y === "number") return Number(x) !== Number(y) || x === null || y === null;
    return x !== y;
  });
}
