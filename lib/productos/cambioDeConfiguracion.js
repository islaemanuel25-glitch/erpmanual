// lib/productos/cambioDeConfiguracion.js
//
// CAMBIAR LA CONFIGURACIÓN OPERATIVA DE UN PRODUCTO EXISTENTE: EL PLAN
// (2026-12-15). Puro: la foto la arma `cambioDeConfiguracionServer.js`.
//
// La configuración operativa es cómo se compra, se guarda, se pide, se envía y
// se vende un producto (los campos de `CAMPOS_OPERATIVOS`). Las reglas de qué
// combinación es compatible son UNA, `validarConfiguracionOperativa`; acá se
// decide lo que depende del estado del producto:
//
//   · Pasar de kilo a otra cosa, o al revés, cambia qué significa el número del
//     stock (kilos contra unidades). Con stock distinto de cero en alguna
//     ubicación, o con algo pendiente que lo nombre, se rechaza diciendo qué
//     hacer: contar el stock a cero, o cambiar_presentacion si lo que cambia es
//     el factor. Sin stock ni pendientes, se permite.
//   · Dentro de una misma familia (por peso, o por unidad/pack/cajón) el stock
//     no cambia de significado: se permite, avisando de lo pendiente, porque
//     una recepción preparada o una transferencia se va a leer con la
//     configuración nueva.
//   · El factor del pack y el paso entre unidad, pack y cajón NO van por acá:
//     son `cambiar_presentacion`, que sabe qué hacer con el stock, el costo y
//     el precio.
//
// El deshacer es el mismo plan, con los valores de antes, y solo si cada campo
// sigue como lo dejó el cambio.

import { createHash } from "node:crypto";

import { defaultModoEnvio } from "../conversiones/stock.js";
import { estable } from "../proveedores/identidad/correccionDeCodigos.js";
import { puedeEditarBaseProducto } from "./propiedadCosto.js";
import {
  CAMPOS_OPERATIVOS,
  ROTULO_DE_CAMPO,
  configuracionDeLaFicha,
  configuracionPorKilo,
  textoDeLosErrores,
  validarConfiguracionOperativa,
} from "./configuracionOperativa.js";

export const RESULTADO = Object.freeze({ CAMBIA: "cambia", SIN_CAMBIO: "sin_cambio", BLOQUEADA: "bloqueada" });
export const AL_DESHACER = Object.freeze({ VUELVE: "vuelve", CAMBIO: "cambio_despues", YA_ESTA: "ya_estaba" });

export const TEXTO_CONFIGURACION = Object.freeze({
  NO_EXISTE: "No existe en tu empresa.",
  NO_ES_DUENO:
    "La ficha la administra el depósito (o el local que creó el producto): cambiá la configuración desde ahí, con su localId.",
  SERVICIO: "Es un servicio de importe variable: no tiene compra, stock ni envío que configurar.",
  COMBO: "Es un combo: su stock sale de sus componentes, no tiene configuración operativa propia.",
  FACTOR:
    "El factor del pack no cambia por acá: eso es cambiar_presentacion, que sabe qué hacer con el stock, el costo y el precio de cada ubicación.",
  ENTRE_UNIDADES:
    "Pasar entre unidad, pack y cajón es cambiar la presentación: usá cambiar_presentacion, que ajusta el stock, el costo y el precio.",
  SIN_CAMBIO: "Ya tiene esa configuración: no hay nada que cambiar.",
});

/** Los campos que la herramienta acepta cambiar. */
export const CAMPOS_CAMBIABLES = Object.freeze(CAMPOS_OPERATIVOS);

const sha = (texto) => createHash("sha256").update(texto).digest("hex");
const esNada = (v) => v === null || v === undefined;
const mismoValor = (a, b) => {
  if (esNada(a) && esNada(b)) return true;
  if (esNada(a) || esNada(b)) return false;
  if (typeof a === "number" || typeof b === "number") return Number(a) === Number(b);
  return a === b;
};

/** Un valor, como se lee en un mensaje. */
export function textoDelValor(v) {
  if (esNada(v)) return "—";
  if (v === true) return "sí";
  if (v === false) return "no";
  if (typeof v === "number") return String(v).replace(".", ",");
  return String(v);
}

/** "Compra al proveedor: BULTO → UNIDAD; Peso de referencia (kg): — → 4,3". */
export const textoDeLosCampos = (campos = []) =>
  campos.map((c) => `${c.label}: ${textoDelValor(c.antes)} → ${textoDelValor(c.despues)}`).join("; ");

/** Los pendientes que nombran al producto, como frases. */
function pendientesDelProducto(documentos = {}) {
  const d = documentos ?? {};
  const frases = [];
  for (const t of d.transferencias ?? []) frases.push(`transferencia #${t.id} sin recibir (${t.origen ?? "?"} → ${t.destino ?? "?"}, ${t.estado})`);
  for (const r of d.recepciones ?? []) frases.push(`recepción preparada del pedido #${r.pedidoId}`);
  for (const p of d.pedidosProveedor ?? []) frases.push(`pedido a proveedor #${p.id} abierto (${p.estado})`);
  for (const p of d.pedidosDeposito ?? []) frases.push(`pedido al depósito #${p.id} abierto${p.local ? ` de ${p.local}` : ""} (${p.estado})`);
  for (const v of d.ventasEnEspera ?? []) frases.push(`venta en espera #${v.id} en ${v.local}`);
  return frases;
}

/** La foto de un producto, en la forma que entra a la huella. */
function fotoDelProducto(prod) {
  const d = prod?.documentos ?? {};
  const ids = (xs) => (xs ?? []).map((x) => [x.id, x.estado ?? null]);
  return {
    base: prod ? configuracionDeLaFicha(prod.base) : null,
    ubicaciones: (prod?.ubicaciones ?? []).map((u) => ({ localId: u.localId, stock: u.stock })),
    documentos: {
      transferencias: ids(d.transferencias),
      pedidosDeposito: ids(d.pedidosDeposito),
      pedidosProveedor: ids(d.pedidosProveedor),
      recepciones: ids(d.recepciones),
      ventasEnEspera: ids(d.ventasEnEspera),
    },
  };
}

/**
 * LA CONFIGURACIÓN PROPUESTA: la de hoy con los cambios encima. Al cambiar de
 * familia se parte de un molde, como hace el formulario al cambiar el tipo de
 * venta: a kilo, `configuracionPorKilo`; desde kilo, la compra por bulto y la
 * venta del depósito por peso, que son las de un producto por unidad.
 */
export function configuracionPropuesta(antes, cambios) {
  const a = configuracionDeLaFicha(antes);
  const unidadNueva = cambios.unidadMedida ?? a.unidadMedida;
  const aKilo = unidadNueva === "kg" && a.unidadMedida !== "kg";
  const desdeKilo = a.unidadMedida === "kg" && unidadNueva !== "kg";
  let base = a;
  if (aKilo) {
    base = configuracionPorKilo({
      pesoReferenciaKg: cambios.pesoReferenciaKg ?? a.pesoReferenciaKg,
      pesoEsFijo: cambios.pesoEsFijo ?? false,
    });
  } else if (desdeKilo) {
    base = {
      ...a,
      unidadMedida: unidadNueva,
      factorPack: unidadNueva === "unidad" ? 1 : null,
      modoCompraProveedor: "BULTO",
      modoVentaDeposito: "PESO",
      pesoEsFijo: false,
      modoPedido: null,
      modoEnvio: defaultModoEnvio(unidadNueva),
    };
  }
  const propuesta = { ...base };
  for (const k of CAMPOS_OPERATIVOS) if (cambios[k] !== undefined) propuesta[k] = cambios[k];
  return { propuesta, cambiaDeFamilia: aKilo || desdeKilo };
}

/**
 * EL PLAN de un cambio de configuración de un producto.
 *
 * @param p.productoId
 * @param p.cambios            los campos a cambiar (nombres de `CAMPOS_OPERATIVOS`)
 * @param p.producto           `{ base, ubicaciones: [{ localId, local, stock }], documentos }` o null
 * @param p.operandoEnLocalId  desde dónde se opera
 * @param p.depositoLocalId    el depósito de la empresa
 * @returns `{ productoId, nombre, resultado, texto, errores, campos, antes, despues, ubicaciones, avisos, cambiaDeFamilia, huella }`
 */
export function planificarCambioDeConfiguracion({ productoId, cambios = {}, producto, operandoEnLocalId = null, depositoLocalId = null }) {
  const id = Number(productoId);
  const salida = (resto) => {
    const plan = {
      productoId: id,
      nombre: producto?.base?.nombre ?? null,
      errores: [],
      campos: [],
      ubicaciones: (producto?.ubicaciones ?? []).map((u) => ({
        localId: u.localId,
        local: u.local,
        stock: u.stock ? Number(u.stock.cantidad ?? 0) : null,
        enTransito: u.stock ? Number(u.stock.enTransito ?? 0) : null,
      })),
      avisos: [],
      cambiaDeFamilia: false,
      ...resto,
    };
    plan.huella = sha(
      estable({
        productoId: id,
        cambios,
        operandoEnLocalId,
        depositoLocalId,
        foto: fotoDelProducto(producto),
        resultado: plan.resultado,
        campos: plan.campos,
      })
    );
    return plan;
  };
  const bloqueada = (texto, extra = {}) => salida({ resultado: RESULTADO.BLOQUEADA, texto, ...extra });

  if (!producto?.base) return bloqueada(TEXTO_CONFIGURACION.NO_EXISTE);
  const { base } = producto;
  if (!puedeEditarBaseProducto(operandoEnLocalId, base.creadoEnLocalId, depositoLocalId)) return bloqueada(TEXTO_CONFIGURACION.NO_ES_DUENO);
  if (base.modalidad === "IMPORTE_VARIABLE") return bloqueada(TEXTO_CONFIGURACION.SERVICIO);
  if (base.es_combo) return bloqueada(TEXTO_CONFIGURACION.COMBO);

  const antes = configuracionDeLaFicha(base);
  const unidadNueva = cambios.unidadMedida ?? antes.unidadMedida;
  const familiaAntes = antes.unidadMedida === "kg";
  const familiaDespues = unidadNueva === "kg";
  if (!familiaAntes && !familiaDespues && unidadNueva !== antes.unidadMedida) return bloqueada(TEXTO_CONFIGURACION.ENTRE_UNIDADES);
  // El factor solo entra cuando se cambia de familia: es parte de la ficha nueva.
  if (cambios.factorPack !== undefined && familiaAntes === familiaDespues && !mismoValor(cambios.factorPack, antes.factorPack)) {
    return bloqueada(TEXTO_CONFIGURACION.FACTOR);
  }

  const { propuesta, cambiaDeFamilia } = configuracionPropuesta(antes, cambios);
  const reglas = validarConfiguracionOperativa(propuesta);
  if (!reglas.ok) return bloqueada(textoDeLosErrores(reglas.errores), { errores: reglas.errores });
  const despues = { ...reglas.normalizada };
  // Dentro de la familia el factor queda como está: un kilo con factor 1 (la
  // bolsa de peso) no pasa a null por normalizar.
  if (!cambiaDeFamilia) despues.factorPack = antes.factorPack;

  const campos = CAMPOS_OPERATIVOS.filter((k) => !mismoValor(antes[k], despues[k])).map((k) => ({
    campo: k,
    label: ROTULO_DE_CAMPO[k],
    antes: antes[k],
    despues: despues[k],
  }));
  if (!campos.length) return salida({ resultado: RESULTADO.SIN_CAMBIO, texto: TEXTO_CONFIGURACION.SIN_CAMBIO, antes, despues });

  const pendientes = pendientesDelProducto(producto.documentos);
  if (cambiaDeFamilia) {
    const conStock = (producto.ubicaciones ?? []).filter(
      (u) => u.stock && (Number(u.stock.cantidad ?? 0) !== 0 || Number(u.stock.enTransito ?? 0) !== 0)
    );
    const motivos = [];
    if (conStock.length) {
      motivos.push(
        `tiene stock en ${conStock
          .map((u) => `${u.local} (${textoDelValor(Number(u.stock.cantidad ?? 0))}${Number(u.stock.enTransito ?? 0) ? `, ${textoDelValor(Number(u.stock.enTransito))} en tránsito` : ""})`)
          .join(", ")}`
      );
    }
    if (pendientes.length) motivos.push(`tiene pendiente: ${pendientes.join("; ")}`);
    if (motivos.length) {
      const de = familiaAntes ? "kilos" : "unidades";
      const a = familiaAntes ? "unidades" : "kilos";
      return bloqueada(
        `Pasar de ${familiaAntes ? "kilo" : antes.unidadMedida} a ${unidadNueva} cambia qué significa el stock (de ${de} a ${a}), y el producto ${motivos.join(" y ")}. ` +
          "Primero cerrá lo pendiente (recibí o cancelá las transferencias, confirmá o borrá las recepciones, cerrá los pedidos y las ventas en espera) y dejá el stock en cero en cada ubicación con contar_stock; si lo que en realidad cambió es el factor del pack, es cambiar_presentacion.",
        { campos, antes, despues, cambiaDeFamilia }
      );
    }
  }

  const avisos = pendientes.length
    ? [`Lo pendiente se va a leer con la configuración nueva: ${pendientes.join("; ")}.`]
    : [];
  return salida({
    resultado: RESULTADO.CAMBIA,
    texto: `${base.nombre}: ${textoDeLosCampos(campos)}.`,
    campos,
    antes,
    despues,
    avisos,
    cambiaDeFamilia,
  });
}

/**
 * LOS CAMPOS DE UNA FILA DE LA BITÁCORA: los de esta herramienta y los de la
 * migración que corrigió la Mozzarella Paladini, que tienen la misma forma.
 */
export function cambioDeLaBitacora(fila) {
  const c = (Array.isArray(fila?.cambios) ? fila.cambios : [])[0] ?? null;
  if (!c) return null;
  const productoId = Number(c.productoId ?? fila.entidadId);
  const campos = (Array.isArray(c.campos) ? c.campos : []).filter((x) => CAMPOS_OPERATIVOS.includes(x?.campo));
  if (!Number.isInteger(productoId) || productoId <= 0 || !campos.length) return null;
  return { productoId, nombre: c.nombre ?? fila.entidadNombre ?? null, campos };
}

/**
 * EL PLAN DEL DESHACER: vuelve cada campo a su valor de antes, solo si TODOS
 * siguen como los dejó el cambio. Lo demás —el dueño, la compatibilidad, el
 * stock y los pendientes al cambiar de familia— lo decide el mismo plan que
 * un cambio.
 */
export function planDeDeshacerConfiguracion({ cambio, producto, operandoEnLocalId = null, depositoLocalId = null }) {
  const plan = (cambios) => planificarCambioDeConfiguracion({ productoId: cambio.productoId, cambios, producto, operandoEnLocalId, depositoLocalId });
  if (!producto?.base) return { ...plan({}), decision: AL_DESHACER.CAMBIO };
  const hoy = configuracionDeLaFicha(producto.base);
  const yaEsta = cambio.campos.every((c) => mismoValor(hoy[c.campo], c.antes));
  if (yaEsta) return { ...plan({}), decision: AL_DESHACER.YA_ESTA, texto: `${producto.base.nombre}: ya tiene la configuración de antes del cambio.` };
  const distintos = cambio.campos.filter((c) => !mismoValor(hoy[c.campo], c.despues));
  if (distintos.length) {
    return {
      ...plan({}),
      decision: AL_DESHACER.CAMBIO,
      resultado: RESULTADO.BLOQUEADA,
      texto: `${producto.base.nombre}: la configuración cambió después (${distintos
        .map((c) => `${c.label ?? ROTULO_DE_CAMPO[c.campo]} hoy es ${textoDelValor(hoy[c.campo])}, el cambio la dejó en ${textoDelValor(c.despues)}`)
        .join("; ")}). No se deshace: si hace falta, cambiala con cambiar_configuracion_operativa.`,
    };
  }
  const p = plan(Object.fromEntries(cambio.campos.map((c) => [c.campo, c.antes])));
  if (p.resultado === RESULTADO.BLOQUEADA) {
    return { ...p, decision: AL_DESHACER.CAMBIO, texto: `No se puede volver a la configuración de antes: ${p.texto}` };
  }
  return { ...p, decision: AL_DESHACER.VUELVE };
}
