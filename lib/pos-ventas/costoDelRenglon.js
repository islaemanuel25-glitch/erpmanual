// lib/pos-ventas/costoDelRenglon.js
//
// EL COSTO QUE CONGELA UN RENGLÓN DE VENTA (AUD-56).
//
// ── LA REGLA (decidida por Emanuel, 2026-12-21) ─────────────────────────────
//
// El costo de cada renglón lo pone SIEMPRE el servidor, desde la ficha del
// producto en esa ubicación en el momento de la venta. El costo que manda el
// POS no se lee nunca. Si la ficha no tiene costo, el renglón queda marcado
// SIN COSTO (`VentaDetalle.sinCosto`), nunca con un 0 que parece real.
//
// Antes lo ponía el cliente: `ventaConsumo` congelaba `item.precioCosto` si era
// un número mayor o igual a 0, y `Number(null)` es 0. El POS manda 0 cuando el
// producto llegó al carrito sin costo (`posVentaReducer`, `?? 0`), así que esos
// renglones se congelaban con costo 0 aunque la ficha lo tuviera, y la ganancia
// y el costo de lo vendido salían mal.
//
// ── POR QUÉ NO HAY NINGUNA CONVERSIÓN NUEVA ─────────────────────────────────
//
// Un renglón dice su cantidad en la escala en que se cobra (bultos, unidades,
// kilos, piezas o sueltos) y `cantidadStock` en la de `StockLocal`. Las dos las
// decide `cantidadParaStockNormal`, la misma que descuenta el stock. Lo que vale
// UNA unidad de stock en la venta ya lo decide `costoUnitarioComponente`
// (`lib/combos/costo.js`, su cuenta sin redondear es `valorDeUnaUnidadDeStock`):
// es lo que congela cada componente de un combo, en
// la misma venta, con el mismo predicado de pieza que el consumo
// (`esFiambreFijo`). El costo del renglón es esas dos cosas juntas:
//
//     costo por unidad que se cobra = valor de una unidad de stock
//                                     × unidades de stock que descuenta una
//
// Así un bulto de 78 vendido como bulto cuesta el bulto entero y vendido por
// unidad cuesta el bulto ÷ 78: el factor se aplica una sola vez, donde lo aplica
// el consumo, y lo que la venta resta de ganancia es exactamente lo que el
// stock pierde de valor. Un producto suelto en un combo y en un renglón cuesta
// lo mismo por unidad de stock.
//
// El costo efectivo de la ubicación lo decide `precioDeLaUbicacion`, como en
// todo el ERP: el de `ProductoLocal` manda salvo que esté vacío o en 0, porque
// un 0 no es un precio. Si el efectivo no es mayor que 0, SIN COSTO.

import { valorDeUnaUnidadDeStock } from "../combos/costo.js";
import { precioDeLaUbicacion } from "../precios/precioDeLaUbicacion.js";
import { cantidadParaStockNormal } from "./consumoStock.js";

function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

/**
 * El costo por unidad que se cobra de un renglón NORMAL (no combo ni servicio).
 *
 * @param {object}  p
 * @param {*}       p.costoBase   `ProductoBase.precio_costo` de la ficha.
 * @param {*}       [p.costoLocal] `ProductoLocal.precio_costo` de esta ubicación.
 * @param {object}  p.baseStock   la escala del producto, la de `cargarMapasDeProductos`.
 * @param {boolean} p.esDeposito
 * @param {number}  p.cantidad    la cantidad del renglón, en la escala en que se cobra.
 * @param {string}  [p.modoVentaLinea]
 * @returns {{ costoUnitario: number, sinCosto: boolean }}
 */
export function costoDelRenglon({ costoBase, costoLocal = null, baseStock = {}, esDeposito, cantidad, modoVentaLinea } = {}) {
  const deposito = esDeposito === true;
  const efectivo = Number(precioDeLaUbicacion(costoBase, costoLocal));
  if (!(Number.isFinite(efectivo) && efectivo > 0)) return { costoUnitario: 0, sinCosto: true };

  // `baseStock` trae el factor como `factorPack`; la ficha, como `factor_pack`.
  const base = { ...baseStock, factor_pack: baseStock.factor_pack ?? baseStock.factorPack, precio_costo: efectivo };
  // Sin redondear: se redondea una sola vez, el costo del renglón.
  const valor = valorDeUnaUnidadDeStock({ base, productoLocal: null, esDeposito: deposito });

  // Cuántas unidades de stock descuenta UNA de las que se cobran. Se le pregunta
  // al consumo con la cantidad real del renglón y se divide, en vez de con 1, para
  // que no haya un camino de cálculo distinto del que descuenta.
  const cant = Number(cantidad);
  const unidadesDeStock = cant > 0
    ? cantidadParaStockNormal({ cantidadVenta: cant, esDeposito: deposito, baseStock, modoVentaLinea }) / cant
    : cantidadParaStockNormal({ cantidadVenta: 1, esDeposito: deposito, baseStock, modoVentaLinea });

  return { costoUnitario: round2(valor * unidadesDeStock), sinCosto: false };
}

/**
 * ¿Un combo queda SIN COSTO? Su costo ya lo pone el servidor desde los
 * componentes (`cargarComposicionParaVenta`); si a alguno le falta, el costo del
 * combo es un número que no cuenta todo, y el renglón se marca igual que uno
 * normal sin costo. El número se congela como siempre: no se inventa el que falta.
 *
 * @param {Array<{ costoUnitario: number }>} componentes
 */
export function comboSinCosto(componentes = []) {
  return componentes.some((c) => !(Number(c.costoUnitario) > 0));
}

/**
 * El costo de un renglón que YA EXISTÍA en una venta que se corrige: el que se
 * congeló al vender, leído del renglón original en la base —no del editor—, en
 * la escala del renglón corregido.
 *
 * La corrección borra los renglones y los vuelve a crear, así que sin esto un
 * renglón que nadie tocó tomaría el costo de HOY. Con `cantidadStock` del
 * original se sabe lo que valía una unidad de stock entonces y se lleva a la
 * escala nueva (si se pasó de bulto a unidad, por ejemplo). Un renglón viejo sin
 * `cantidadStock` (anterior a que se congelara el consumo) conserva su costo tal
 * cual: no hay de dónde saber su escala.
 *
 * @param {object} p
 * @param {object} p.original   el `VentaDetalle` original: `precioCosto`, `cantidad`, `cantidadStock`, `sinCosto`.
 * @param {number} p.cantidad   la cantidad del renglón corregido.
 * @param {number|null} p.cantidadStock  lo que descuenta el renglón corregido, en la escala de stock.
 * @returns {{ costoUnitario: number, sinCosto: boolean }}
 */
export function costoDelRenglonCongelado({ original, cantidad, cantidadStock } = {}) {
  const costo = Number(original?.precioCosto);
  const sinCosto = original?.sinCosto === true || !(costo > 0);
  if (sinCosto) return { costoUnitario: 0, sinCosto: true };
  const cantOrig = Number(original?.cantidad);
  const stockOrig = Number(original?.cantidadStock);
  const cant = Number(cantidad);
  const stockNuevo = Number(cantidadStock);
  if (!(cantOrig > 0 && stockOrig > 0 && cant > 0 && stockNuevo > 0)) return { costoUnitario: round2(costo), sinCosto: false };
  const valorDeUnaUnidadDeStock = (costo * cantOrig) / stockOrig;
  return { costoUnitario: round2(valorDeUnaUnidadDeStock * (stockNuevo / cant)), sinCosto: false };
}
