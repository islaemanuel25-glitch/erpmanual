// lib/pos-ventas/ventaEnEspera.js
//
// LA VENTA EN ESPERA DEL POS: LO QUE NO ES DE NINGUNA RUTA.
//
// Una venta en espera es un carrito armado afuera de la caja —hoy solo desde
// el chat, con la herramienta MCP `armar_carrito_pos`— que espera que una caja
// de esa ubicación lo retome. Guarda productos y cantidades, NUNCA precios: el
// precio de cada renglón lo pone `pos-ventas/buscar-producto` en el momento en
// que se mira o se retoma, como si el cajero lo buscara recién.
//
// Las cuentas son las del carrito del POS y de ningún otro lado: los renglones
// se pasan por `posVentaReducer` (ADD_ITEM, la misma acción que el buscador del
// POS) y el total es `sumarSubtotales`, el subtotal que muestra la caja. Así el
// total que ve la hoja "Ventas en espera" y el que ve la caja al retomarla son
// el mismo número por construcción.
//
// Puro: no toca la base. Lo importa también la pantalla del POS, así que no
// trae nada de Node (la huella, que usa `node:crypto`, está en
// `ventaEnEsperaServidor.js`).

import { ActionTypes, initialState, posVentaReducer } from "@/app/modulos/pos-ventas/reducer/posVentaReducer";
import { subtotalLinea, sumarSubtotales } from "@/lib/pos-ventas/lineaPorImporte";
import { rotuloDeLoPedido } from "@/lib/pedidos/preparacionDelPedido";
import { mensajeProductoInactivo } from "@/lib/pos-ventas/productoInactivo";

/** De dónde vino una venta en espera. Hoy solo del chat. */
export const ORIGEN_VENTA_EN_ESPERA = Object.freeze({ CHAT: "CHAT" });

/** El texto de la etiqueta de cada origen, en la hoja del POS. */
export const TEXTO_ORIGEN = Object.freeze({ [ORIGEN_VENTA_EN_ESPERA.CHAT]: "Desde el chat" });

/** Lo que recibe la segunda caja que intenta retomar la misma venta en espera. */
export const ERROR_YA_RETOMADA = "Ya la retomó otra caja.";

/**
 * Lo que recibe la caja que retoma —o descarta (2026-12-05)— una venta que el
 * chat editó en ese momento.
 */
export const ERROR_EDITADA_AL_RETOMAR = "La venta cambió recién desde el chat: volvé a abrirla para ver cómo quedó.";

/** La pregunta antes de pisar un carrito con productos. */
export const PREGUNTA_REEMPLAZAR_CARRITO =
  "El carrito de esta caja tiene productos. ¿Reemplazarlo por la venta en espera? Lo que está en el carrito se saca.";

/**
 * La pregunta antes de descartar una venta en espera (2026-12-05): con la
 * misma confirmación del POS que la de reemplazar el carrito. Descartar no se
 * deshace.
 */
export const PREGUNTA_DESCARTAR_VENTA_EN_ESPERA =
  "¿Descartar esta venta en espera? Se borra y no se puede recuperar.";

/** El aviso de la hoja: lo que se ve no es un precio guardado. */
export const TEXTO_PRECIOS_AL_RETOMAR = "Los precios se vuelven a tomar del POS al retomarla.";

/**
 * El texto del chip de la barra de arriba del POS ("En espera · 2"), o null si
 * la ubicación no tiene ninguna: entonces el chip no se dibuja.
 */
export const textoDelChip = (ventas = []) => (ventas?.length > 0 ? `En espera · ${ventas.length}` : null);

/** ¿Hay que preguntar antes de retomar? Sí si el carrito tiene productos: no se mezclan, se reemplaza. */
export const hayQuePreguntarAntesDeRetomar = (carrito = []) => (carrito?.length ?? 0) > 0;

/** ¿El producto se pesa en el POS de esta ubicación? Es la pregunta de `handleAgregar`. */
export const sePesaEnElPos = (producto) => producto?.unidadMedida === "kg";

/** Un servicio de importe variable se carga tecleando el importe en la caja: no entra en una venta en espera. */
export const esServicioDeImporte = (producto) =>
  producto?.esServicioImporteVariable === true || producto?.modalidad === "IMPORTE_VARIABLE";

/**
 * ¿El POS carga esta cantidad de este producto? Por peso, kilos con hasta tres
 * decimales (los gramos del `ModalPesoKg`); todo lo demás, enteros desde 1 en
 * la presentación de salida de la ubicación (en un local, unidades).
 *
 * @returns {{ ok: true } | { ok: false, motivo: string }}
 */
export function cantidadQueElPosCarga(producto, cantidad) {
  const n = Number(cantidad);
  if (!Number.isFinite(n) || n <= 0) return { ok: false, motivo: "La cantidad tiene que ser mayor que cero." };
  if (sePesaEnElPos(producto)) {
    return Math.abs(Math.round(n * 1000) - n * 1000) < 1e-6
      ? { ok: true }
      : { ok: false, motivo: "Se pesa: el POS carga kilos con hasta tres decimales (gramos)." };
  }
  return Number.isInteger(n) ? { ok: true } : { ok: false, motivo: "El POS carga este producto en cantidades enteras. Preguntale al usuario cuántas." };
}

/**
 * La cantidad dicha como la cuenta el POS de esa ubicación: "5 UNIDAD",
 * "2 PACK x10" en el depósito si sale por bulto, "1,250 KG" si se pesa. Es
 * `rotuloDeLoPedido`, el texto de las cantidades de los pedidos, con la
 * presentación de salida que el POS le pone al producto (`modoSalidaDefault`).
 */
export function comoLaCuentaElPos(producto, cantidad) {
  return rotuloDeLoPedido({
    sugerido: Number(cantidad),
    unidadSugerida: producto?.modoSalidaDefault === "BULTO" ? "BULTO" : "UNIDAD",
    unidadMedida: producto?.unidadMedida,
    factorPack: producto?.factorPack,
  });
}

/** El mismo producto dos veces suma: un renglón por producto, en el orden en que apareció. */
export function juntarRenglones(renglones = []) {
  const porProducto = new Map();
  for (const r of renglones) {
    const id = Number(r.productoLocalId);
    const previo = porProducto.get(id);
    const cantidad = Math.round(((previo?.cantidad ?? 0) + Number(r.cantidad)) * 1000) / 1000;
    porProducto.set(id, { ...(previo ?? r), productoLocalId: id, cantidad });
  }
  return [...porProducto.values()];
}

/**
 * EL CARRITO DE LA CAJA CON LA VENTA EN ESPERA ADENTRO, armado con la acción
 * del buscador del POS (ADD_ITEM con su cantidad), sobre un carrito vacío.
 * ADD_ITEM pone cada producto arriba de todo, así que se agregan del último al
 * primero y el carrito queda en el orden de la lista.
 *
 * @param {{ producto: object, cantidad: number }[]} renglones `producto` como lo devuelve `buscar-producto`.
 * @returns {object[]} las líneas del carrito.
 */
export function carritoDeLaVentaEnEspera(renglones = []) {
  let estado = { ...initialState, carrito: [] };
  for (const { producto, cantidad } of [...renglones].reverse()) {
    estado = posVentaReducer(estado, { type: ActionTypes.ADD_ITEM, payload: { producto, cantidadInicial: Number(cantidad) } });
  }
  return estado.carrito;
}

/**
 * LA VENTA EN ESPERA COMO LA VEN LA HOJA DEL POS Y EL CHAT, con los precios
 * que el POS les pone ahora.
 *
 * @param {{ id, localId, clienteId, origen, autorId, creadoEn, renglones: { productoLocalId, cantidad }[] }} venta
 * @param {Map<number, object>} productos los de `buscar-producto`, por `productoLocalId`.
 * @param {{ local?: string, cliente?: { id, nombre } | null, autor?: string }} nombres
 */
export function vistaDeLaVentaEnEspera(venta, productos, { local = null, cliente = null, autor = null } = {}) {
  const conPrecio = [];
  const renglones = [];
  for (const r of [...(venta.renglones ?? [])].sort((a, b) => (a.orden ?? 0) - (b.orden ?? 0))) {
    const producto = productos.get(Number(r.productoLocalId));
    const cantidad = Number(r.cantidad);
    if (!producto) {
      // El producto ya no está en esta ubicación: se dice, no se inventa un precio.
      renglones.push({ productoLocalId: Number(r.productoLocalId), producto: null, cantidad, comoSeTomo: null, precio: null, subtotal: null, falta: true });
      continue;
    }
    if (producto.inactivo) {
      // Se apagó después de armarla (una unificación, una baja): se nombra y no
      // entra al total, porque no se va a vender. Retomarla se rechaza.
      renglones.push({
        productoLocalId: producto.productoLocalId,
        productoId: producto.productoBaseId,
        producto: producto.nombre,
        cantidad,
        comoSeTomo: null,
        precio: null,
        subtotal: null,
        inactivo: true,
        aviso: mensajeProductoInactivo({ productoBaseId: producto.productoBaseId, nombre: producto.nombre }),
      });
      continue;
    }
    const [linea] = carritoDeLaVentaEnEspera([{ producto, cantidad }]);
    conPrecio.push(linea);
    renglones.push({
      productoLocalId: producto.productoLocalId,
      productoId: producto.productoBaseId,
      producto: producto.nombre,
      cantidad,
      comoSeTomo: comoLaCuentaElPos(producto, cantidad),
      precio: linea.precio,
      subtotal: subtotalLinea(linea),
    });
  }
  return {
    id: venta.id,
    localId: venta.localId,
    local,
    cliente: cliente ? { id: cliente.id, nombre: cliente.nombre } : null,
    origen: venta.origen,
    etiqueta: TEXTO_ORIGEN[venta.origen] ?? venta.origen,
    autor,
    creadoEn: venta.creadoEn instanceof Date ? venta.creadoEn.toISOString() : venta.creadoEn,
    renglones,
    productos: renglones.length,
    total: sumarSubtotales(conPrecio),
    // La que hay que mandar para editarla (`editar_venta_en_espera`).
    version: venta.version ?? 1,
  };
}

/** Lo que recibe quien edita o retoma una venta que cambió desde que la leyó. */
export const ERROR_VENTA_CAMBIO = "La venta cambió, volvé a consultarla.";

/** Lo que recibe quien edita una venta que ya no está en espera. */
export const ERROR_YA_NO_ESTA_EN_ESPERA =
  "Esa venta ya no está en espera: la retomó una caja (desde ahí es un carrito, que se cobra en esa caja) o se descartó.";

/**
 * QUÉ RENGLÓN DE LA VENTA ES el que nombra el chat para quitarlo o cambiarle la
 * cantidad: por `productoId` (el que devuelve la consulta), o por el texto
 * dentro de los nombres de la venta. Uno solo es claro; varios o ninguno vuelve
 * pendiente con los renglones de la venta como candidatos.
 *
 * @param {{ productoId?: number, texto?: string }} pedido
 * @param {{ productoLocalId, productoId, producto, cantidad, comoSeTomo }[]} renglones los de la vista.
 * @returns {{ renglon: object } | { pendiente: string, candidatos: object[] }}
 */
export function renglonDeLaVenta({ productoId = null, texto = null } = {}, renglones = []) {
  const candidato = (r) => ({ productoId: r.productoId ?? null, nombre: r.producto, cantidad: r.cantidad, comoSeTomo: r.comoSeTomo });
  const todos = renglones.map(candidato);
  if (productoId) {
    const r = renglones.find((x) => x.productoId === Number(productoId));
    return r ? { renglon: r } : { pendiente: `El producto ${productoId} no está en esta venta en espera.`, candidatos: todos };
  }
  const t = String(texto ?? "").trim().toLowerCase();
  if (!t) return { pendiente: "Falta qué producto de la venta (productoId o texto).", candidatos: todos };
  const exactos = renglones.filter((x) => String(x.producto ?? "").trim().toLowerCase() === t);
  if (exactos.length === 1) return { renglon: exactos[0] };
  const parecidos = renglones.filter((x) => String(x.producto ?? "").toLowerCase().includes(t));
  if (parecidos.length === 1) return { renglon: parecidos[0] };
  if (parecidos.length === 0) return { pendiente: `«${texto}» no está en esta venta en espera.`, candidatos: todos };
  return { pendiente: `«${texto}» coincide con ${parecidos.length} productos de la venta. Preguntale al usuario cuál es.`, candidatos: parecidos.map(candidato) };
}

/**
 * LA LISTA DE LA VENTA DESPUÉS DE EDITARLA, con los productos ya resueltos:
 * primero se quitan, después se cambian cantidades, y al final se agrega (el
 * repetido suma, como al crearla). Puro: lo que se guarda lo decide la ruta.
 *
 * @param {{ productoLocalId: number, cantidad: number }[]} actuales
 * @param {{ quitar?: number[], cambiar?: { productoLocalId, cantidad }[], agregar?: { productoLocalId, cantidad }[] }} ops
 */
export function renglonesEditados(actuales = [], { quitar = [], cambiar = [], agregar = [] } = {}) {
  const fuera = new Set(quitar.map(Number));
  const nuevaCantidad = new Map(cambiar.map((c) => [Number(c.productoLocalId), Number(c.cantidad)]));
  const quedan = actuales
    .filter((r) => !fuera.has(Number(r.productoLocalId)))
    .map((r) => ({
      productoLocalId: Number(r.productoLocalId),
      cantidad: nuevaCantidad.get(Number(r.productoLocalId)) ?? Number(r.cantidad),
    }));
  return juntarRenglones([...quedan, ...agregar.map((a) => ({ productoLocalId: Number(a.productoLocalId), cantidad: Number(a.cantidad) }))]);
}
