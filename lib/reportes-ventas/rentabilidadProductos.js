// lib/reportes-ventas/rentabilidadProductos.js
//
// LO QUE GANÓ CADA PRODUCTO EN UN PERÍODO, Y LAS TRES LISTAS DE LA SECCIÓN DE
// PRODUCTOS DEL REPORTE DE VENTAS (2026-12-02).
//
// ── POR QUÉ CAMBIÓ EL MARGEN ──────────────────────────────────────────────
//
// Antes el margen de un producto era (venta − costo) / venta, con la venta y la
// ganancia de cada línea tal como las guarda `VentaDetalle`. Eso deja afuera
// todo lo que el ERP guarda en la VENTA y no en la línea: el descuento, el
// recargo por forma de pago y la comisión del procesador. Por eso la suma de
// las ganancias de los productos no cerraba con la Ganancia neta del resumen,
// que sí resta comisiones.
//
// Ahora, por producto:
//   lo cobrado = su venta − su parte del descuento + su parte del recargo
//   ganancia   = lo cobrado − su parte de la comisión − su costo
//   margen     = ganancia / lo cobrado
//
// ── CÓMO GUARDA EL ERP CADA COSA (verificado en código) ───────────────────
//
//   · La línea (`VentaDetalle.subtotal`) es precio × cantidad, con la oferta ya
//     aplicada y SIN descuento ni recargo (`lib/ofertas/motorVenta.js`).
//   · El descuento va en `Venta.descuento` (automático + manual + puntos) y se
//     calcula solo sobre la mercadería: los servicios no reciben descuento
//     (`baseElegibleDescuento`). Por eso acá se reparte solo entre las líneas
//     que no son servicio.
//   · El recargo va APARTE, en `Venta.recargoPagoImporte`, sobre el total ya
//     descontado: `total = subtotal − descuento + recargo`.
//   · La comisión se congela por pago en `VentaPago.comision`, y su suma en
//     `Venta.comisionBancaria`. Existe `VentaDetalle.comisionLinea`, pero se
//     prorratea contra el total CON recargo, así que con recargo no suma la
//     comisión de la venta: no sirve para cerrar contra el resumen.
//   · `Venta.gananciaNeta` = neto recibido − costo = total − comisión − costo.
//
// Lo que se reparte —descuento, recargo y comisión— va en proporción a lo que
// pesó cada línea en su venta. Una venta mixta trae su comisión total en
// `comisionBancaria` y se reparte igual.
//
// ── LO QUE NO CIERRA, Y POR QUÉ ───────────────────────────────────────────
//
// Corregir una venta (`app/api/pos-ventas/venta/[id]/corregir/route.js`)
// rearma el total como subtotal − descuento, sin recargo, y guarda la ganancia
// neta como subtotal − costo − comisión, sin restar el descuento. Por eso:
//   · el recargo de una venta corregida es CERO aunque `recargoPagoImporte`
//     conserve el de antes de corregir;
//   · en una corregida con descuento, la suma de acá da el descuento MENOS que
//     la ganancia neta del resumen. Es la diferencia ya conocida
//     (docs/modulos/reportes-ventas.md).
//
// Sin Prisma adentro: suma lo que le pasen.

const n = (v) => Number(v) || 0;
const redondear = (v) => Math.round((v + Number.EPSILON) * 100) / 100;

/** Cuántos productos muestra cada lista. */
export const MAX_POR_LISTA = 20;

/** Los tres órdenes del selector, como viajan en la URL. */
export const ORDEN_PRODUCTOS = Object.freeze({
  VENDIDOS: "vendidos",
  MENOS_MARGEN: "menos-margen",
  MAS_MARGEN: "mas-margen",
});

/**
 * El recargo cobrado de verdad.
 *
 * En una venta corregida no se puede leer `recargoPagoImporte`, que conserva el
 * de antes de corregir. Se lee del total: lo que el total tiene de más sobre
 * subtotal − descuento. Una corrección COMPLETA rearma el total sin recargo y
 * eso da cero (ver arriba); una corrección SIMPLE —cliente, observaciones,
 * referencia— también marca `corregida` pero no toca el total, y eso conserva
 * el recargo que se cobró. Hasta el 2026-12-03 toda corregida daba cero, y una
 * venta con crédito corregida por la simple perdía su recargo en la ganancia
 * de los productos (medido con la caja: 5.300 de subtotal, 5.830 cobrados,
 * recargo contado 0). Los tres campos vienen en `SELECT_RESUMEN_VENTA`.
 */
export function recargoDeLaVenta(venta) {
  if (venta?.corregida) {
    const sobrante = redondear(n(venta.total) - n(venta.subtotal) + n(venta.descuento));
    return sobrante > 0 ? sobrante : 0;
  }
  return n(venta?.recargoPagoImporte);
}

/**
 * Cada línea de una venta con su parte de lo que la venta guarda entera.
 *
 * @param {{descuento?, recargoPagoImporte?, corregida?, comisionBancaria?, detalles?: Array}} venta
 * @returns {Array<{nombre, cantidad, venta, costo, descuento, recargo, comision, cobrado, ganancia}>}
 */
export function repartirVenta(venta) {
  const detalles = venta?.detalles || [];
  const pesoTotal = detalles.reduce((a, d) => a + n(d.subtotal), 0);
  const pesoMercaderia = detalles.reduce((a, d) => a + (d.esServicio ? 0 : n(d.subtotal)), 0);
  const descuento = n(venta?.descuento);
  const recargo = recargoDeLaVenta(venta);
  const comision = n(venta?.comisionBancaria);
  // Si la venta fuera solo de servicios y aun así trajera descuento, se reparte
  // entre todas: mejor un reparto aproximado que un descuento que desaparece.
  const baseDescuento = pesoMercaderia > 0 ? pesoMercaderia : pesoTotal;

  return detalles.map((d) => {
    const subtotal = n(d.subtotal);
    const cantidad = n(d.cantidad);
    const peso = pesoTotal > 0 ? subtotal / pesoTotal : 0;
    const entraEnDescuento = pesoMercaderia > 0 ? !d.esServicio : true;
    const parteDescuento = entraEnDescuento && baseDescuento > 0 ? (descuento * subtotal) / baseDescuento : 0;
    const parteRecargo = recargo * peso;
    const parteComision = comision * peso;
    const costo = n(d.precioCosto) * cantidad;
    const cobrado = subtotal - parteDescuento + parteRecargo;
    return {
      nombre: d.nombre,
      cantidad,
      venta: subtotal,
      costo,
      descuento: parteDescuento,
      recargo: parteRecargo,
      comision: parteComision,
      cobrado,
      ganancia: cobrado - parteComision - costo,
    };
  });
}

/**
 * Lo que ganó cada producto en el período, agrupado por nombre como el ranking
 * de siempre. `ventas` cuenta en cuántas ventas distintas apareció.
 */
export function rentabilidadPorProducto(ventas = []) {
  const porNombre = new Map();
  for (const v of ventas) {
    const vistosEnEstaVenta = new Set();
    for (const l of repartirVenta(v)) {
      let p = porNombre.get(l.nombre);
      if (!p) {
        p = { nombre: l.nombre, cantidad: 0, totalVenta: 0, totalCosto: 0, descuento: 0, recargo: 0, comision: 0, cobrado: 0, ganancia: 0, ventas: 0 };
        porNombre.set(l.nombre, p);
      }
      p.cantidad += l.cantidad;
      p.totalVenta += l.venta;
      p.totalCosto += l.costo;
      p.descuento += l.descuento;
      p.recargo += l.recargo;
      p.comision += l.comision;
      p.cobrado += l.cobrado;
      p.ganancia += l.ganancia;
      if (!vistosEnEstaVenta.has(l.nombre)) {
        vistosEnEstaVenta.add(l.nombre);
        p.ventas += 1;
      }
    }
  }
  return [...porNombre.values()].map((p) => ({
    nombre: p.nombre,
    cantidad: p.cantidad,
    totalVenta: redondear(p.totalVenta),
    totalCosto: redondear(p.totalCosto),
    descuento: redondear(p.descuento),
    recargo: redondear(p.recargo),
    comision: redondear(p.comision),
    cobrado: redondear(p.cobrado),
    ganancia: redondear(p.ganancia),
    // En por ciento, sin redondear: cada pantalla lo escribe a su manera.
    margen: p.cobrado > 0 ? (p.ganancia / p.cobrado) * 100 : null,
    ventas: p.ventas,
  }));
}

const porNombre = (a, b) => String(a.nombre).localeCompare(String(b.nombre), "es");

/**
 * Las tres listas del selector.
 *   · vendidos: los de más total vendido, de mayor a menor (la de siempre).
 *   · menos margen / más margen: entre TODOS los productos del período, sin los
 *     que se vendieron en una sola venta ni los que no cobraron nada. Con
 *     menos margen, el negativo (venta a pérdida) queda primero solo por ser el
 *     más chico.
 */
export function listasDeProductos(productos = [], max = MAX_POR_LISTA) {
  const vendidos = [...productos].sort((a, b) => b.totalVenta - a.totalVenta || porNombre(a, b)).slice(0, max);
  const conMargen = productos.filter((p) => p.ventas > 1 && p.margen != null);
  const menosMargen = [...conMargen].sort((a, b) => a.margen - b.margen || porNombre(a, b)).slice(0, max);
  const masMargen = [...conMargen].sort((a, b) => b.margen - a.margen || porNombre(a, b)).slice(0, max);
  return {
    [ORDEN_PRODUCTOS.VENDIDOS]: vendidos,
    [ORDEN_PRODUCTOS.MENOS_MARGEN]: menosMargen,
    [ORDEN_PRODUCTOS.MAS_MARGEN]: masMargen,
  };
}
