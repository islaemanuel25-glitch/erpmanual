// lib/productos/historial/lineaDeTiempo.js
//
// LA LÍNEA DE TIEMPO DE UN PRODUCTO, SIN NADA DE SERVIDOR.
//
// La lee `historialDelProductoServer.js` de cada módulo —la ficha y su
// Bitácora, las compras, los códigos del proveedor, las ventas, las
// transferencias, los controles y ajustes, el libro de costos y la historia del
// precio— y la arma acá. La usa `consultar_historial_producto` del MCP.
//
// ── EL STOCK SALE DEL LIBRO, Y DE NINGÚN OTRO LADO ─────────────────────────
//
// Cada evento que movió stock lleva lo que movió (`stock`, por ubicación), y
// eso NO se calcula desde el documento —la cantidad de la venta, la recibida de
// la transferencia—: es la suma de las filas del libro histórico de stock
// (`MovimientoStock`) que ese documento escribió. Cada fila del libro cae en
// UN evento y en uno solo: la de un documento que se reconoce, en el evento de
// ese documento; la que no, en un evento propio ("movimiento de stock"). Por
// construcción, la suma de la línea de tiempo de una ubicación es la suma del
// libro de esa ubicación, y el cuadre compara eso con `StockLocal`: si no
// cierra, falta una fila en el libro o la cadena se cortó, y eso es una falla
// que se informa, no algo que se disimula.
//
// Las cantidades del libro son UNIDADES FÍSICAS (las de `StockLocal.cantidad`).
// Las sumas se hacen en milésimas enteras: el libro guarda tres decimales.

import { fechaArgentinaISO } from "../../fechas/rangoArgentina.js";

/** Los tipos de evento de la línea de tiempo. */
export const TIPO = Object.freeze({
  FICHA_CREADA: "ficha_creada",
  FICHA_MODIFICADA: "ficha_modificada",
  CAMBIO_PRESENTACION: "cambio_presentacion",
  PEDIDO_PROVEEDOR: "pedido_proveedor",
  RECEPCION: "recepcion",
  RECEPCION_ANULADA: "recepcion_anulada",
  CODIGO_PROVEEDOR: "codigo_proveedor",
  CODIGO_CORREGIDO: "codigo_corregido",
  CODIGO_SURTIDO: "codigo_surtido",
  VENTAS: "ventas",
  VENTAS_ANULADAS: "ventas_anuladas",
  CONSUMO_PERSONAL: "consumo_personal",
  TRANSFERENCIA_CREADA: "transferencia_creada",
  TRANSFERENCIA_ENVIADA: "transferencia_enviada",
  TRANSFERENCIA_RECIBIDA: "transferencia_recibida",
  TRANSFERENCIA_CANCELADA: "transferencia_cancelada",
  CONTEO: "conteo",
  DIFERENCIA_CONTROL: "diferencia_control",
  AJUSTE_MANUAL: "ajuste_manual",
  COSTO: "costo",
  PRECIO_VENTA: "precio_venta",
  MOVIMIENTO_STOCK: "movimiento_stock",
  // Unificar duplicados (2026-12-08): en el principal dice a quiénes absorbió;
  // en un duplicado, en quién se unificó. Lleva lo que movió el libro con el
  // origen UNIFICACION (o DESHACER_UNIFICACION), que no es compra, venta ni conteo.
  UNIFICACION: "unificacion",
  UNIFICACION_DESHECHA: "unificacion_deshecha",
});

/** Las familias por las que se filtra ("tipos de movimiento"). */
export const CATEGORIA = Object.freeze({
  FICHA: "ficha",
  COMPRAS: "compras",
  CODIGOS: "codigos",
  VENTAS: "ventas",
  TRANSFERENCIAS: "transferencias",
  AJUSTES: "ajustes",
  PRECIOS: "precios",
  STOCK: "stock",
});

export const CATEGORIA_DEL_TIPO = Object.freeze({
  [TIPO.FICHA_CREADA]: CATEGORIA.FICHA,
  [TIPO.FICHA_MODIFICADA]: CATEGORIA.FICHA,
  [TIPO.CAMBIO_PRESENTACION]: CATEGORIA.AJUSTES,
  [TIPO.PEDIDO_PROVEEDOR]: CATEGORIA.COMPRAS,
  [TIPO.RECEPCION]: CATEGORIA.COMPRAS,
  [TIPO.RECEPCION_ANULADA]: CATEGORIA.COMPRAS,
  [TIPO.CODIGO_PROVEEDOR]: CATEGORIA.CODIGOS,
  [TIPO.CODIGO_CORREGIDO]: CATEGORIA.CODIGOS,
  [TIPO.CODIGO_SURTIDO]: CATEGORIA.CODIGOS,
  [TIPO.VENTAS]: CATEGORIA.VENTAS,
  [TIPO.VENTAS_ANULADAS]: CATEGORIA.VENTAS,
  [TIPO.CONSUMO_PERSONAL]: CATEGORIA.VENTAS,
  [TIPO.TRANSFERENCIA_CREADA]: CATEGORIA.TRANSFERENCIAS,
  [TIPO.TRANSFERENCIA_ENVIADA]: CATEGORIA.TRANSFERENCIAS,
  [TIPO.TRANSFERENCIA_RECIBIDA]: CATEGORIA.TRANSFERENCIAS,
  [TIPO.TRANSFERENCIA_CANCELADA]: CATEGORIA.TRANSFERENCIAS,
  [TIPO.CONTEO]: CATEGORIA.AJUSTES,
  [TIPO.DIFERENCIA_CONTROL]: CATEGORIA.AJUSTES,
  [TIPO.AJUSTE_MANUAL]: CATEGORIA.AJUSTES,
  [TIPO.COSTO]: CATEGORIA.PRECIOS,
  [TIPO.PRECIO_VENTA]: CATEGORIA.PRECIOS,
  [TIPO.MOVIMIENTO_STOCK]: CATEGORIA.STOCK,
  [TIPO.UNIFICACION]: CATEGORIA.FICHA,
  [TIPO.UNIFICACION_DESHECHA]: CATEGORIA.FICHA,
});

/** Los orígenes del libro de stock cuyo movimiento cae en el alta de la ficha. */
const ORIGENES_DEL_ALTA = new Set(["ALTA_PRODUCTO", "ALTA_PRODUCTO_DESDE_STOCK", "IMPORTACION_PRODUCTOS", "IMPORTACION_STOCK"]);

/** Las claves de los eventos que se arman desde el documento. Las mismas que usa el servidor. */
export const clave = Object.freeze({
  ficha: () => "ficha_creada",
  bitacora: (id) => `bitacora:${id}`,
  presentacion: (bitacoraId) => `presentacion:${bitacoraId}`,
  pedido: (pedidoId) => `pedido:${pedidoId}`,
  recepcion: (pedidoId) => `recepcion:${pedidoId}`,
  recepcionAnulada: (pedidoId) => `recepcion_anulada:${pedidoId}`,
  vinculo: (id) => `vinculo:${id}`,
  surtido: (id) => `surtido:${id}`,
  ventas: (localId, dia) => `ventas:${localId}:${dia}`,
  ventasAnuladas: (localId, dia) => `ventas_anuladas:${localId}:${dia}`,
  transferenciaCreada: (id) => `transferencia_creada:${id}`,
  transferenciaEnviada: (id) => `transferencia_enviada:${id}`,
  transferenciaRecibida: (id) => `transferencia_recibida:${id}`,
  transferenciaCancelada: (id) => `transferencia_cancelada:${id}`,
  ajuste: (auditoriaStockId) => `ajuste:${auditoriaStockId}`,
  diferencia: (id) => `diferencia:${id}`,
  version: (campo, version) => `${campo}:${version}`,
  movimiento: (id) => `stock:${id}`,
  // Por la referencia del libro de esa escritura (`unificacion:<uuid>`), que es
  // la que llevan sus filas de MovimientoStock.
  unificacion: (referencia) => `unificacion:${referencia}`,
  unificacionDeshecha: (referencia) => `unificacion_deshecha:${referencia}`,
  // Un evento de un producto que el principal absorbió: su clave propia, para
  // que no se junte con la del principal (las ventas de un día, por ejemplo).
  absorbido: (productoId, claveDelEvento) => `absorbido:${productoId}:${claveDelEvento}`,
});

/**
 * EN QUÉ EVENTO CAE UNA FILA DEL LIBRO. `m.clave`, si el servidor ya la
 * resolvió (un conteo, que se reconoce por su fila de AuditoriaStock; un cambio
 * de presentación, por su fila de la Bitácora); si no, por su origen y su
 * referencia. Null: no se reconoce el documento, y va en un evento propio.
 */
export function claveDelMovimiento(m) {
  if (m.clave) return m.clave;
  const ref = m.origenRef;
  switch (m.origen) {
    case "VENTA":
    case "CORRECCION_VENTA":
      return clave.ventas(m.localId, m.dia);
    case "ANULACION_VENTA":
      return clave.ventasAnuladas(m.localId, m.dia);
    case "COMPRA_PROVEEDOR":
      return ref ? clave.recepcion(ref) : null;
    case "ANULACION_RECEPCION":
      return ref ? clave.recepcionAnulada(ref) : null;
    case "TRANSFERENCIA_ENVIO":
      return ref ? clave.transferenciaEnviada(ref) : null;
    case "TRANSFERENCIA_RECEPCION":
      return ref ? clave.transferenciaRecibida(ref) : null;
    case "TRANSFERENCIA_CANCELACION":
      return ref ? clave.transferenciaCancelada(ref) : null;
    case "AJUSTE_MANUAL":
      return ref ? clave.ajuste(ref) : null;
    case "UNIFICACION":
      return ref ? clave.unificacion(ref) : null;
    case "DESHACER_UNIFICACION":
      return ref ? clave.unificacionDeshecha(ref) : null;
    default:
      return ORIGENES_DEL_ALTA.has(m.origen) ? clave.ficha() : null;
  }
}

/** Un decimal del libro (texto, número o Decimal) en milésimas enteras. Null queda null. */
export function enMilesimas(v) {
  if (v === null || v === undefined) return null;
  return Math.round(Number(v) * 1000);
}
const deMilesimas = (n) => (n === null || n === undefined ? null : n / 1000);

/**
 * LO QUE MUEVE UNA FILA DEL LIBRO, en milésimas: posterior − anterior, con la
 * inexistencia en cero —un ALTA no tiene anterior, una BAJA no tiene
 * posterior—. El ESTADO_INICIAL es el punto de partida que el libro observó al
 * activarse: lo que había, y por eso entra entero.
 */
export function deltaDelMovimiento(m) {
  const d = (ant, pos) => (enMilesimas(pos) ?? 0) - (enMilesimas(ant) ?? 0);
  return { cantidad: d(m.cantidadAnterior, m.cantidadPosterior), enTransito: d(m.enTransitoAnterior, m.enTransitoPosterior) };
}

const TEXTO_DEL_ORIGEN = Object.freeze({
  ESTADO_INICIAL: "Estado inicial del libro de stock (lo que había al empezar a registrar)",
  SIN_ORIGEN: "Movimiento de stock sin origen declarado",
  CONSUMO_PERSONAL: "Consumo del personal",
});

/** El evento que nace de una fila del libro cuyo documento no se reconoce. */
function eventoDelMovimiento(m, ubicacion) {
  const texto = m.tipo === "ESTADO_INICIAL" ? TEXTO_DEL_ORIGEN.ESTADO_INICIAL : TEXTO_DEL_ORIGEN[m.origen] ?? `Movimiento de stock (${m.origen})`;
  return {
    clave: clave.movimiento(m.id),
    // Lo que se lleva el personal no tiene documento que se lea acá: cada
    // movimiento es su propio evento, con la referencia a su ConsumoPersonal.
    tipo: m.origen === "CONSUMO_PERSONAL" ? TIPO.CONSUMO_PERSONAL : TIPO.MOVIMIENTO_STOCK,
    instante: aISO(m.instante),
    dia: m.dia,
    localId: m.localId,
    ubicacion: ubicacion ?? null,
    descripcion: texto,
    datos: { movimientoId: m.id, tipoDelLibro: m.tipo, origen: m.origen, origenRef: m.origenRef ?? null },
    stock: [],
  };
}

export const aISO = (v) => (v instanceof Date ? v.toISOString() : v == null ? null : String(v));

/** El día argentino de un instante. */
export const diaDe = (instante) => (instante ? fechaArgentinaISO(new Date(instante)) : null);

/**
 * JUNTA LOS EVENTOS DE LOS MÓDULOS CON LAS FILAS DEL LIBRO.
 *
 * @param eventos      los armados desde cada documento (`stock` vacío).
 * @param movimientos  las filas del libro de las ubicaciones que se miran, con
 *                     `dia` en AAAA-MM-DD y, si el servidor la resolvió, `clave`.
 * @param ubicaciones  Map localId → nombre.
 * @returns los eventos, cada uno con `stock`: `[{ localId, ubicacion, unidades,
 *   enTransito, movimientos }]` —lo que sus filas del libro movieron en cada
 *   ubicación, en unidades físicas—.
 */
export function armarLineaDeTiempo({ eventos = [], movimientos = [], ubicaciones = new Map() }) {
  const porClave = new Map();
  for (const e of eventos) {
    if (porClave.has(e.clave)) continue;
    porClave.set(e.clave, { ...e, stock: [] });
  }
  const acumulado = new Map(); // clave → Map(localId → { cantidad, enTransito, movimientos })
  for (const m of movimientos) {
    let k = claveDelMovimiento(m);
    if (!k || !porClave.has(k)) {
      const propio = eventoDelMovimiento(m, ubicaciones.get(m.localId));
      // Una fila de un documento reconocible cuyo documento no apareció (un
      // pedido borrado, por ejemplo) queda sola, con su origen a la vista.
      k = propio.clave;
      porClave.set(k, propio);
    }
    const { cantidad, enTransito } = deltaDelMovimiento(m);
    if (!acumulado.has(k)) acumulado.set(k, new Map());
    const enUbicacion = acumulado.get(k);
    const a = enUbicacion.get(m.localId) ?? { cantidad: 0, enTransito: 0, movimientos: 0 };
    a.cantidad += cantidad;
    a.enTransito += enTransito;
    a.movimientos += 1;
    enUbicacion.set(m.localId, a);
  }
  for (const [k, enUbicacion] of acumulado) {
    porClave.get(k).stock = [...enUbicacion].map(([localId, a]) => ({
      localId,
      ubicacion: ubicaciones.get(localId) ?? null,
      unidades: deMilesimas(a.cantidad),
      enTransito: deMilesimas(a.enTransito),
      movimientos: a.movimientos,
    }));
  }
  return [...porClave.values()];
}

/**
 * EL CUADRE DE UNA UBICACIÓN: la suma de lo que movió la línea de tiempo
 * contra el stock de hoy.
 *
 * @param eventos      la línea de tiempo entera (sin filtrar).
 * @param movimientos  las filas del libro de esa ubicación, por `id`.
 * @param stock        `{ cantidad, enTransito }` de `StockLocal`, o null si no hay fila.
 */
export function cuadreDelStock({ localId, eventos = [], movimientos = [], stock = null }) {
  let suma = 0;
  let sumaTransito = 0;
  for (const e of eventos) {
    for (const s of e.stock ?? []) {
      if (s.localId !== localId) continue;
      suma += enMilesimas(s.unidades) ?? 0;
      sumaTransito += enMilesimas(s.enTransito) ?? 0;
    }
  }
  // La cadena: cada fila tiene que empezar donde terminó la anterior.
  const cortes = [];
  let previa = null;
  const deLaUbicacion = movimientos.filter((x) => x.localId === localId);
  for (const m of [...deLaUbicacion].sort((a, b) => a.productoLocalId - b.productoLocalId || a.id - b.id)) {
    if (previa && m.tipo !== "ESTADO_INICIAL" && m.productoLocalId === previa.productoLocalId) {
      const esperaba = previa.tipo === "BAJA" ? null : enMilesimas(previa.cantidadPosterior);
      const empieza = m.tipo === "ALTA" ? null : enMilesimas(m.cantidadAnterior);
      if (esperaba !== empieza) cortes.push({ movimientoId: m.id, esperaba: deMilesimas(esperaba), empieza: deMilesimas(empieza) });
    }
    previa = m;
  }
  const actual = enMilesimas(stock?.cantidad ?? 0);
  const actualTransito = enMilesimas(stock?.enTransito ?? 0);
  const cierra = suma === actual && sumaTransito === actualTransito;
  return {
    localId,
    sumaDeMovimientos: deMilesimas(suma),
    stockActual: deMilesimas(actual),
    cierra,
    diferencia: deMilesimas(actual - suma),
    sumaEnTransito: deMilesimas(sumaTransito),
    enTransitoActual: deMilesimas(actualTransito),
    diferenciaEnTransito: deMilesimas(actualTransito - sumaTransito),
    cortesEnElLibro: cortes,
    movimientosDelLibro: deLaUbicacion.length,
  };
}

/**
 * LA HISTORIA DE UN PRODUCTO ABSORBIDO, MARCADA. Cada evento lleva
 * `absorbidoDe` y su clave propia (`clave.absorbido`), así no se junta con uno
 * del principal que tenga la misma (las ventas del mismo día), y la
 * descripción dice de quién es.
 */
export function marcarAbsorbido(eventos, { productoId, nombre, operacion }) {
  const de = { productoId, nombre: nombre ?? null, operacion: operacion ?? null };
  return eventos.map((e) => ({
    ...e,
    clave: clave.absorbido(productoId, e.clave),
    absorbidoDe: de,
    descripcion: `[absorbido: #${productoId} ${nombre ?? ""}] ${e.descripcion}`.replace(" ]", "]"),
  }));
}

/**
 * EL CUADRE DEL PRINCIPAL CON LO QUE ABSORBIÓ, en una ubicación. Cada producto
 * cierra contra su propio stock (el absorbido quedó en cero, con su salida de
 * unificación en el libro), y la suma de todos contra la suma de sus stocks:
 * la salida del duplicado y la entrada del principal se cancelan, así que lo
 * que el principal tiene hoy es todo lo que los dos movieron alguna vez.
 *
 * @param principal  `{ productoId, nombre, cuadre }`.
 * @param absorbidos `[{ productoId, nombre, cuadre }]`.
 */
export function cuadreConAbsorbidos(principal, absorbidos = []) {
  const todos = [{ ...principal, absorbido: false }, ...absorbidos.map((a) => ({ ...a, absorbido: true }))];
  const suma = todos.reduce((a, p) => a + (enMilesimas(p.cuadre.sumaDeMovimientos) ?? 0), 0);
  const actual = todos.reduce((a, p) => a + (enMilesimas(p.cuadre.stockActual) ?? 0), 0);
  return {
    localId: principal.cuadre.localId,
    sumaDeMovimientos: deMilesimas(suma),
    stockActual: deMilesimas(actual),
    diferencia: deMilesimas(actual - suma),
    cierra: suma === actual && todos.every((p) => p.cuadre.cierra && !p.cuadre.cortesEnElLibro.length),
    productos: todos.map((p) => ({
      productoId: p.productoId,
      nombre: p.nombre ?? null,
      absorbido: p.absorbido,
      sumaDeMovimientos: p.cuadre.sumaDeMovimientos,
      stockActual: p.cuadre.stockActual,
      cierra: p.cuadre.cierra && !p.cuadre.cortesEnElLibro.length,
    })),
  };
}

/** El texto del cuadre, para que el chat lo diga tal cual. */
export function textoDelCuadre(c, nombre) {
  const donde = nombre ?? `ubicación ${c.localId}`;
  if (c.cierra && !c.cortesEnElLibro.length) {
    return `${donde}: la suma de los movimientos (${c.sumaDeMovimientos}) cierra con el stock actual (${c.stockActual}).`;
  }
  const partes = [];
  if (c.diferencia !== 0) {
    partes.push(`la suma de los movimientos da ${c.sumaDeMovimientos} y el stock actual es ${c.stockActual}: diferencia de ${c.diferencia} unidades sin movimiento que la explique`);
  }
  if (c.diferenciaEnTransito !== 0) {
    partes.push(`en tránsito la suma da ${c.sumaEnTransito} y hay ${c.enTransitoActual}: diferencia de ${c.diferenciaEnTransito}`);
  }
  if (c.cortesEnElLibro.length) partes.push(`la cadena del libro se corta ${c.cortesEnElLibro.length} vez/veces (una fila no empieza donde terminó la anterior)`);
  return `${donde}: NO CIERRA — ${partes.join("; ")}.`;
}

/**
 * JUNTA LAS RESPUESTAS DE VARIAS UBICACIONES. Lo general —la ficha, los
 * códigos, el costo de la ficha— viene en todas y queda una vez; un evento que
 * movió stock en dos ubicaciones (una transferencia) junta lo de cada una.
 */
export function unirEventos(listas) {
  const porClave = new Map();
  for (const lista of listas) {
    for (const e of lista) {
      const ya = porClave.get(e.clave);
      if (!ya) {
        porClave.set(e.clave, { ...e, stock: [...(e.stock ?? [])] });
        continue;
      }
      for (const s of e.stock ?? []) if (!ya.stock.some((x) => x.localId === s.localId)) ya.stock.push(s);
    }
  }
  return [...porClave.values()];
}

/** De lo más nuevo a lo más viejo; a igual instante, por clave para que la página sea estable. */
export function ordenar(eventos) {
  return [...eventos].sort((a, b) => {
    const ia = a.instante ?? "";
    const ib = b.instante ?? "";
    if (ia !== ib) return ia < ib ? 1 : -1;
    return a.clave < b.clave ? -1 : a.clave > b.clave ? 1 : 0;
  });
}

/**
 * LOS FILTROS: días (argentinos, inclusive), familias y ubicación. Un evento
 * con ubicación de otra no pasa; uno general (sin ubicación) sí, salvo que
 * sus movimientos de stock sean todos de otra.
 */
export function filtrar(eventos, { desde = null, hasta = null, categorias = null, localId = null } = {}) {
  const fams = categorias?.length ? new Set(categorias) : null;
  return eventos.filter((e) => {
    if (desde && (!e.dia || e.dia < desde)) return false;
    if (hasta && (!e.dia || e.dia > hasta)) return false;
    if (fams && !fams.has(CATEGORIA_DEL_TIPO[e.tipo])) return false;
    if (localId) {
      const deStock = (e.stock ?? []).map((s) => s.localId);
      const ubicaciones = [e.localId, ...(e.datos?.ubicaciones ?? []), ...deStock].filter((x) => x != null);
      if (ubicaciones.length && !ubicaciones.includes(localId)) return false;
    }
    return true;
  });
}

const sumar = (xs) => Math.round(xs.reduce((a, x) => a + (Number(x) || 0) * 1000, 0)) / 1000;
const sumarPesos = (xs) => Math.round(xs.reduce((a, x) => a + (Number(x) || 0) * 100, 0)) / 100;
const unidadesDe = (e) => sumar((e.stock ?? []).map((s) => s.unidades));

/**
 * LOS TOTALES DEL RANGO: cuántos eventos de cada tipo y, para ventas, compras y
 * transferencias, las cantidades sumadas. Sobre la lista ya filtrada, antes de
 * paginar.
 */
export function totales(eventos) {
  const porTipo = {};
  for (const e of eventos) porTipo[e.tipo] = (porTipo[e.tipo] ?? 0) + 1;
  const de = (t) => eventos.filter((e) => e.tipo === t);
  const ventas = de(TIPO.VENTAS);
  const anuladas = de(TIPO.VENTAS_ANULADAS);
  return {
    eventos: eventos.length,
    porTipo,
    ventas: {
      ventas: ventas.reduce((a, e) => a + (e.datos?.ventas ?? 0), 0),
      cantidad: sumar(ventas.map((e) => e.datos?.cantidad)),
      importe: sumarPesos(ventas.map((e) => e.datos?.importe)),
      unidadesDeStock: -sumar(ventas.map(unidadesDe)),
      anuladas: {
        ventas: ventas.reduce((a, e) => a + (e.datos?.anuladas?.ventas ?? 0), 0),
        cantidad: sumar(ventas.map((e) => e.datos?.anuladas?.cantidad)),
        importe: sumarPesos(ventas.map((e) => e.datos?.anuladas?.importe)),
        unidadesDevueltasAlStock: sumar(anuladas.map(unidadesDe)),
      },
    },
    compras: {
      pedidos: de(TIPO.PEDIDO_PROVEEDOR).length,
      cantidadPedida: sumar(de(TIPO.PEDIDO_PROVEEDOR).map((e) => e.datos?.cantidadPedida)),
      recepciones: de(TIPO.RECEPCION).length,
      unidadesRecibidas: sumar(de(TIPO.RECEPCION).map(unidadesDe)),
      recepcionesAnuladas: de(TIPO.RECEPCION_ANULADA).length,
      unidadesAnuladas: -sumar(de(TIPO.RECEPCION_ANULADA).map(unidadesDe)),
    },
    transferencias: {
      enviadas: de(TIPO.TRANSFERENCIA_ENVIADA).length,
      cantidadEnviada: sumar(de(TIPO.TRANSFERENCIA_ENVIADA).map((e) => e.datos?.cantidadEnviada)),
      recibidas: de(TIPO.TRANSFERENCIA_RECIBIDA).length,
      cantidadRecibida: sumar(de(TIPO.TRANSFERENCIA_RECIBIDA).map((e) => e.datos?.cantidadRecibida)),
      canceladas: de(TIPO.TRANSFERENCIA_CANCELADA).length,
    },
  };
}

export const EVENTOS_POR_PAGINA = 50;
export const EVENTOS_POR_PAGINA_MAXIMO = 200;

/** Una página de la lista ya ordenada. */
export function paginar(eventos, { pagina = 1, tamanio = EVENTOS_POR_PAGINA } = {}) {
  const t = Math.min(EVENTOS_POR_PAGINA_MAXIMO, Math.max(1, tamanio));
  const totalPaginas = Math.max(1, Math.ceil(eventos.length / t));
  const p = Math.max(1, pagina);
  return { pagina: p, tamanioPagina: t, totalPaginas, total: eventos.length, eventos: eventos.slice((p - 1) * t, p * t) };
}
