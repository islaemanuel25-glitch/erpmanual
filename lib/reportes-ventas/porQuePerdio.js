// lib/reportes-ventas/porQuePerdio.js
//
// QUÉ PASÓ Y POR QUÉ, EN UN PRODUCTO QUE DEJÓ PÉRDIDA EN EL PERÍODO.
//
// Se arma acá, en el servidor; la pantalla solo lo muestra. Lee lo mismo que
// `rentabilidadProductos.js` —el reparto de descuento, recargo y comisión de
// cada venta entre sus líneas, con `repartirVenta`, sin escribir otro— y le
// suma tres cosas que el ERP guarda:
//
//   · la oferta de la línea: `VentaDetalle.ofertaId` / `ofertaNombre`, snapshot
//     que sobrevive a que la oferta se borre;
//   · el precio de lista al vender: `VentaDetalle.precioNormal`, "lo que habría
//     costado sin la oferta". La caja no tiene forma de cambiar el precio de una
//     línea a mano —el reducer del POS no tiene esa acción—, así que sin oferta
//     el precio cobrado ES el de lista;
//   · el historial de costos: el Libro de Costos, con el instante y el día
//     argentino de cada cambio. Solo tiene historia desde su activación. Se lee
//     SOLO `CostoBaseVersion`, la ficha: la caja congela el costo de la línea
//     desde `ProductoBase.precio_costo` (`lib/pos-ventas/mapasDeProductos.js`)
//     y nunca desde el costo propio del local, así que un cambio en
//     `CostoUbicacionVersion` no explica ninguna venta.
//
// LO QUE NO EXISTE Y POR ESO NO SE OFRECE: "el precio se cambió a mano en la
// caja". No hay acción que lo haga ni columna que lo guarde.
//
// ── EL QUÉ, el primero que se cumpla, solo si la ganancia es negativa ─────
//
//   1. DEBAJO DEL COSTO: el precio promedio cobrado por unidad —con el
//      descuento restado, sin el recargo— es menor que el costo promedio.
//   2. DESCUENTO: sin el descuento repartido, la ganancia daba cero o más.
//   3. COMISIÓN: sin la comisión repartida (con el recargo), daba cero o más.
//
// "Descuento y comisión juntos" no está, y no por olvido: si no es (1), lo
// cobrado sin recargo ya cubre el costo, así que la ganancia sin comisión es
// por lo menos el recargo, que nunca es negativo. (3) siempre alcanza, y un
// cuarto caso sería una rama que no corre nunca.
//
// ── EL PORQUÉ DE "DEBAJO DEL COSTO", línea por línea ──────────────────────
//
// Cada línea vendida por debajo del costo tiene a lo sumo una causa, en este
// orden: oferta, subió el costo, costo mal cargado. Se nombra la que junta más
// plata perdida y, si hay otras causas, "y otras".
//
// El historial de costos está en la escala de la FICHA (el bulto, el kilo), y
// el costo de la línea en la de la VENTA (la unidad, si se vendió suelta). No
// se convierte con la escala: se usa la proporción entre el costo de la línea y
// el costo del libro vigente al vender, que es la misma conversión que hizo la
// caja ese día.

import { repartirVenta, recargoDeLaVenta } from "./rentabilidadProductos.js";
import { tendersParaAgregar, normalizarMedio, etiquetaMedio } from "../pos-ventas/pagos.js";

const n = (v) => Number(v) || 0;

/**
 * Cuántas veces más alto tiene que ser el costo de la venta que el costo de hoy
 * —o que el precio de lista de ese día— para decir que estaba mal cargado. El
 * doble: un aumento de verdad no duplica un costo de un día para el otro, y un
 * cero de más o una coma corrida lo multiplica por diez. Por lo mismo, un
 * "aumento" del doble o más no se informa como aumento.
 */
export const UMBRAL_COSTO_SOSPECHOSO = 2;

export const QUE_PERDIDA = Object.freeze({
  DEBAJO_DEL_COSTO: "debajo-del-costo",
  DESCUENTO: "descuento",
  COMISION: "comision",
});

export const CAUSA_DEBAJO_DEL_COSTO = Object.freeze({
  OFERTA: "oferta",
  SUBIO_EL_COSTO: "subio-el-costo",
  COSTO_MAL_CARGADO: "costo-mal-cargado",
});

// El mismo formato que el resto de la lista del celular (y que el frame de
// Figma): "$ 2.000,00".
const pesos = (v) =>
  `$ ${(Math.round(n(v) * 100) / 100).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** "2026-11-28" → "28/11". */
function diaCorto(dia) {
  const [, m, d] = String(dia).slice(0, 10).split("-");
  return `${d}/${m}`;
}

const ms = (v) => (v instanceof Date ? v.getTime() : new Date(v).getTime());

/**
 * La historia del costo de una ficha: un punto por cada vez que cambió. Las
 * versiones que no tocan el costo (un cambio de escala, de modo) se saltan.
 *
 * @param {Array<{instante, dia, precioCosto, tipo, version}>} versiones  de la ficha
 * @returns {Array<{instante:number, dia:string, costo:number}>}
 */
export function cadenaDeCosto(versiones = []) {
  const ordenadas = [...versiones].sort(
    (a, b) => ms(a.instante) - ms(b.instante) || Number(BigInt(a.version) - BigInt(b.version)),
  );
  const puntos = [];
  for (const v of ordenadas) {
    if (v.tipo === "BAJA" || v.precioCosto == null) continue;
    const costo = n(v.precioCosto);
    const ultimo = puntos[puntos.length - 1];
    if (ultimo && ultimo.costo === costo) continue;
    const dia = v.dia instanceof Date ? v.dia.toISOString().slice(0, 10) : String(v.dia).slice(0, 10);
    puntos.push({ instante: ms(v.instante), dia, costo });
  }
  return puntos;
}

/**
 * La causa de UNA línea vendida por debajo del costo, o null si no se sabe.
 *
 * @param {{precioCosto:number, precioLista:number, conOferta:boolean, fecha}} linea
 * @param {Array<{instante, dia, costo}>|undefined} cadena  `cadenaDeCosto` de su ficha
 */
export function causaDeLaLinea(linea, cadena) {
  if (linea.conOferta) return { causa: CAUSA_DEBAJO_DEL_COSTO.OFERTA, clave: CAUSA_DEBAJO_DEL_COSTO.OFERTA };

  const costoVenta = n(linea.precioCosto);
  const puntos = cadena || [];
  const cuando = ms(linea.fecha);
  let i = -1;
  for (let k = 0; k < puntos.length; k++) if (puntos[k].instante <= cuando) i = k;
  // Del libro a la escala de la venta: la proporción de ese día.
  const vigente = i >= 0 ? puntos[i].costo : 0;
  const escala = vigente > 0 && costoVenta > 0 ? costoVenta / vigente : null;

  if (i > 0 && escala != null) {
    const antes = puntos[i - 1].costo;
    const aumentoCreible = antes > 0 && vigente > antes && vigente < antes * UMBRAL_COSTO_SOSPECHOSO;
    if (aumentoCreible && n(linea.precioLista) < costoVenta) {
      return {
        causa: CAUSA_DEBAJO_DEL_COSTO.SUBIO_EL_COSTO,
        clave: `${CAUSA_DEBAJO_DEL_COSTO.SUBIO_EL_COSTO}:${puntos[i].dia}`,
        dia: puntos[i].dia,
        desde: antes * escala,
        hasta: costoVenta,
      };
    }
  }

  const hoy = puntos.length > 0 && escala != null ? puntos[puntos.length - 1].costo * escala : null;
  const contraHoy = hoy != null && hoy > 0 && costoVenta > hoy * UMBRAL_COSTO_SOSPECHOSO;
  const contraLista = n(linea.precioLista) > 0 && costoVenta > n(linea.precioLista) * UMBRAL_COSTO_SOSPECHOSO;
  if (contraHoy || contraLista) {
    return {
      causa: CAUSA_DEBAJO_DEL_COSTO.COSTO_MAL_CARGADO,
      clave: CAUSA_DEBAJO_DEL_COSTO.COSTO_MAL_CARGADO,
      // Solo se dice cuánto es hoy si el libro lo sabe.
      hoy: hoy != null && hoy > 0 ? hoy : null,
    };
  }
  return null;
}

function textoDeCausa(c) {
  if (c.causa === CAUSA_DEBAJO_DEL_COSTO.OFERTA) return "se vendió en oferta";
  if (c.causa === CAUSA_DEBAJO_DEL_COSTO.SUBIO_EL_COSTO) {
    return `subió el costo el ${diaCorto(c.dia)} (de ${pesos(c.desde)} a ${pesos(c.hasta)}) y el precio no se actualizó`;
  }
  return c.hoy != null ? `el costo cargado parece mal: hoy el costo es ${pesos(c.hoy)}` : "el costo cargado parece mal";
}

/**
 * Las líneas de las ventas con lo que hace falta para explicar, agrupadas por
 * nombre de producto (el mismo agrupamiento que `rentabilidadPorProducto`).
 */
function lineasPorProducto(ventas) {
  const porNombre = new Map();
  for (const v of ventas) {
    const repartidas = repartirVenta(v);
    const detalles = v.detalles || [];
    const pesoTotal = detalles.reduce((a, d) => a + n(d.subtotal), 0);
    const tenders = tendersParaAgregar(v);
    const recargo = recargoDeLaVenta(v);
    const medioDelRecargo = normalizarMedio(v.recargoPagoMedio) || (tenders[0] && tenders[0].medio) || null;
    repartidas.forEach((l, idx) => {
      const d = detalles[idx];
      const peso = pesoTotal > 0 ? n(d.subtotal) / pesoTotal : 0;
      const comisionPorMedio = new Map();
      for (const t of tenders) {
        if (!(t.comision > 0)) continue;
        comisionPorMedio.set(t.medio, (comisionPorMedio.get(t.medio) || 0) + t.comision * peso);
      }
      const linea = {
        ...l,
        ventaId: v.id,
        fecha: v.fecha,
        productoBaseId: d.productoBaseId ?? null,
        precioCosto: n(d.precioCosto),
        precioLista: d.precioNormal != null ? n(d.precioNormal) : n(d.precio),
        conOferta: d.ofertaId != null || Boolean(d.ofertaNombre),
        comisionPorMedio,
        recargoMedio: recargo > 0 ? medioDelRecargo : null,
      };
      if (!porNombre.has(l.nombre)) porNombre.set(l.nombre, []);
      porNombre.get(l.nombre).push(linea);
    });
  }
  return porNombre;
}

function porqueDebajoDelCosto(lineas, cadenas) {
  const grupos = new Map();
  for (const l of lineas) {
    const cobradoSinRecargo = l.venta - l.descuento;
    if (!(cobradoSinRecargo < l.costo)) continue;
    const causa = causaDeLaLinea(l, l.productoBaseId != null ? cadenas.get(l.productoBaseId) : undefined);
    if (!causa) continue;
    const perdida = l.costo - cobradoSinRecargo;
    const g = grupos.get(causa.clave);
    if (!g) grupos.set(causa.clave, { causa, perdida, mayor: perdida });
    else {
      g.perdida += perdida;
      if (perdida > g.mayor) {
        g.mayor = perdida;
        g.causa = causa;
      }
    }
  }
  if (grupos.size === 0) return null;
  const elegido = [...grupos.values()].sort((a, b) => b.perdida - a.perdida)[0];
  return textoDeCausa(elegido.causa) + (grupos.size > 1 ? " y otras" : "");
}

function porqueComision(lineas) {
  const porMedio = new Map();
  for (const l of lineas) {
    for (const [medio, com] of l.comisionPorMedio) {
      const m = porMedio.get(medio) || { comision: 0, recargo: 0 };
      m.comision += com;
      porMedio.set(medio, m);
    }
    if (l.recargoMedio && l.recargo > 0) {
      const m = porMedio.get(l.recargoMedio) || { comision: 0, recargo: 0 };
      m.recargo += l.recargo;
      porMedio.set(l.recargoMedio, m);
    }
  }
  const [medio, m] = [...porMedio.entries()].filter(([, x]) => x.comision > 0).sort((a, b) => b[1].comision - a[1].comision)[0] || [];
  if (!medio) return null;
  const nombre = etiquetaMedio(medio);
  return m.recargo > 0 ? `el recargo de ${nombre} no cubre la comisión` : `se cobró con ${nombre} sin recargo`;
}

function porqueDescuento(lineas) {
  const ventas = new Set(lineas.filter((l) => l.descuento > 0).map((l) => l.ventaId));
  if (ventas.size === 0) return null;
  return `se aplicaron descuentos en ${ventas.size} ${ventas.size === 1 ? "venta" : "ventas"}`;
}

/**
 * El qué de un producto, o null si no dejó pérdida.
 * @param {{ganancia, totalVenta, descuento, comision, totalCosto, cantidad}} p  de `rentabilidadPorProducto`
 */
export function queLePaso(p) {
  if (!(n(p.ganancia) < 0)) return null;
  const cantidad = n(p.cantidad);
  if (cantidad > 0 && (n(p.totalVenta) - n(p.descuento)) / cantidad < n(p.totalCosto) / cantidad) {
    return QUE_PERDIDA.DEBAJO_DEL_COSTO;
  }
  if (n(p.ganancia) + n(p.descuento) >= 0) return QUE_PERDIDA.DESCUENTO;
  return QUE_PERDIDA.COMISION;
}

/**
 * La explicación de cada producto con pérdida, por nombre.
 *
 * @param {Array} ventas  las del período, con `fecha`, `recargoPagoMedio`, `pagos` y
 *   los detalles con `productoBaseId`, `precioNormal`, `ofertaId`, `ofertaNombre`
 * @param {Array} productos  de `rentabilidadPorProducto`
 * @param {Map<number, Array>} cadenas  `cadenaDeCosto` por `productoBaseId`
 * @returns {Map<string, {que:string, porque:string|null, texto:string}>}
 */
export function explicarPerdidas(ventas = [], productos = [], cadenas = new Map()) {
  const conPerdida = productos.filter((p) => queLePaso(p) != null);
  const out = new Map();
  if (conPerdida.length === 0) return out;
  const lineas = lineasPorProducto(ventas);
  for (const p of conPerdida) {
    const que = queLePaso(p);
    const suyas = lineas.get(p.nombre) || [];
    let titulo;
    let porque;
    if (que === QUE_PERDIDA.DEBAJO_DEL_COSTO) {
      const cantidad = n(p.cantidad);
      titulo = `Vendido debajo del costo (precio ${pesos((n(p.totalVenta) - n(p.descuento)) / cantidad)}, costo ${pesos(n(p.totalCosto) / cantidad)})`;
      porque = porqueDebajoDelCosto(suyas, cadenas);
    } else if (que === QUE_PERDIDA.DESCUENTO) {
      titulo = "El descuento se comió la ganancia";
      porque = porqueDescuento(suyas);
    } else {
      titulo = "La comisión se comió la ganancia";
      porque = porqueComision(suyas);
    }
    out.set(p.nombre, { que, porque, texto: porque ? `${titulo}: ${porque}.` : `${titulo}.` });
  }
  return out;
}

/**
 * Qué fichas hay que pedirle al libro: solo las de líneas vendidas por debajo
 * del costo y sin oferta, en productos que dejaron pérdida. Con oferta la causa
 * ya está dicha y el libro no cambia nada.
 *
 * @returns {number[]} ids de ProductoBase
 */
export function fichasAConsultar(ventas = [], productos = []) {
  const nombres = new Set(productos.filter((p) => queLePaso(p) === QUE_PERDIDA.DEBAJO_DEL_COSTO).map((p) => p.nombre));
  const fichas = new Set();
  if (nombres.size === 0) return [];
  for (const v of ventas) {
    const repartidas = repartirVenta(v);
    (v.detalles || []).forEach((d, idx) => {
      const l = repartidas[idx];
      if (!nombres.has(l.nombre) || d.productoBaseId == null) return;
      if (d.ofertaId != null || d.ofertaNombre) return;
      if (!(l.venta - l.descuento < l.costo)) return;
      fichas.add(d.productoBaseId);
    });
  }
  return [...fichas];
}

/**
 * Las cadenas de costo de cada ficha, con las versiones que devolvió el libro.
 * Una ficha sin ninguna versión no tiene cadena: el libro no sabe.
 *
 * @param {Array<{productoBaseId}>} versiones  de `CostoBaseVersion`
 * @returns {Map<number, Array>}  por `productoBaseId`
 */
export function cadenasDesdeElLibro(versiones = []) {
  const porFicha = new Map();
  for (const v of versiones) {
    if (!porFicha.has(v.productoBaseId)) porFicha.set(v.productoBaseId, []);
    porFicha.get(v.productoBaseId).push(v);
  }
  const cadenas = new Map();
  for (const [productoBaseId, suyas] of porFicha) {
    const cadena = cadenaDeCosto(suyas);
    if (cadena.length > 0) cadenas.set(productoBaseId, cadena);
  }
  return cadenas;
}
