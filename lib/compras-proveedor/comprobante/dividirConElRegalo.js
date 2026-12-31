// EL RENGLÓN PAGO, CON SU COSTO DIVIDIDO POR LO QUE VINO GRATIS.
//
// Corre después de `leerElRegaloComoElPago` —que lee el regalo en la escala del
// pago— y de `juntarElMismoProducto` —que deja los pagos de varios papeles en
// un renglón—. En qué viene el renglón ya quedó decidido con el precio pago;
// acá solo se agrega `precio.costoConRegalo`, con la cuenta de
// `costoConRegalo.js`, y se vuelve a clasificar la diferencia sobre ese costo.
//
// Los renglones siguen separados: el pago lleva el costo y el regalo lleva
// `delPago`, para poder decir a cuánto queda el producto.
//
// No propone costo, y marca todo el producto en `sinJuntar`, si un regalo no se
// sabe en qué viene. Con los pagos en escalas distintas ya vienen marcados y se
// marca también el regalo. Un regalo sin pago al lado queda como estaba.
//
// Módulo puro: sin Prisma, sin React y sin red.

import { decisionDePrecio } from "@/lib/compras-proveedor/comprobante/aceptarPrecio";
import { plataDelRenglon } from "@/lib/compras-proveedor/comprobante/juntarElMismoProducto";
import { LECTURA_FIAMBRE, lecturaElegida } from "@/lib/compras-proveedor/comprobante/unidadPorPrecio";
import { dividirElCosto } from "@/lib/compras-proveedor/costoConRegalo";
import { clasificarDiferenciaCosto, umbralesDelProveedor } from "@/lib/compras-proveedor/fronteraCosto";

const num = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const redondeo = (n) => Math.round(n * 1000) / 1000;
const suma = (lista) => redondeo(lista.reduce((a, b) => a + b, 0));

const esRegalo = (l) => l?.precio?.bonificado === true;
const enKilos = (l) => l?.precio?.porKilo === true;
const kilosDe = (l) => num(l?.precio?.kilos) ?? num(l?.pesoKg) ?? num(l?.peso);

/** ¿Este pago ya tiene costo y se sabe en qué viene? */
const tieneCosto = (l) => num(l?.precio?.precioAEscribir) !== null && l?.unidad?.requiereDecision !== true && plataDelRenglon(l) !== null;

/** Cuántas unidades del producto trae cada una de lo que factura el renglón pago. */
function unidadesPorCantidad(pago) {
  const u = pago?.unidad;
  if (u?.fiambrePorPieza === true) {
    // Leído por kilo, la cantidad del papel son kilos y lo que se cuenta, piezas.
    return u.lecturaDelFiambre === LECTURA_FIAMBRE.POR_KILO ? 1 / Number(u.pesoPorPiezaKg) : 1;
  }
  return num(u?.unidadesPorFacturada) ?? 1;
}

/** Cuántas unidades cuesta `precioAEscribir`: las del bulto, o una. */
function unidadesPorCosto(pago, unidades) {
  if (pago?.unidad?.fiambrePorPieza === true) return 1;
  const bultos = num(lecturaElegida(pago?.unidad)?.bultos);
  return bultos !== null && bultos > 0 ? redondeo(unidades / bultos) : 1;
}

/** Lo que una persona contó de la línea y quedó guardado, en unidades o en kilos. */
function contadoEnLaBase(det, { kilos }) {
  const recibida = num(det?.cantidadRecibida);
  if (kilos) return num(det?.kgRecibidos) ?? (det?.recibeEnKilos === true ? recibida : null);
  const fisicas = num(det?.unidadesFisicas);
  if (fisicas !== null || recibida === null) return fisicas;
  return recibida * (det?.unidad === "BULTO" ? num(det?.factorPack) ?? 1 : 1) + (num(det?.unidadesSueltas) ?? 0);
}

/**
 * @param analizados  los papeles con sus renglones, ya juntados
 * @param sinJuntar   los ids que `juntarElMismoProducto` no pudo juntar
 * @param detalles    las líneas del pedido, con lo contado (`aplanarDetalles`)
 * @param entran      `{ detalleId: { unidades, kilos } }`: lo que se está por
 *                    recibir, si no es lo guardado —el cierre y el chat—. Un
 *                    valor en null es "nadie lo contó"
 * @returns `{ analizados, sinJuntar }`
 */
export function dividirConElRegalo({ analizados = [], sinJuntar = new Set(), detalles = [], entran = null }) {
  const porDetalle = new Map();
  for (const c of analizados) {
    for (const l of c.lineas ?? []) {
      if (l?.pedidoDetalleId == null || l?.envase === true) continue;
      if (!porDetalle.has(l.pedidoDetalleId)) porDetalle.set(l.pedidoDetalleId, []);
      porDetalle.get(l.pedidoDetalleId).push({ c, l });
    }
  }
  const detallePorId = new Map(detalles.map((d) => [d.id, d]));
  const marcados = new Set(sinJuntar);
  const cambios = new Map();

  for (const [detalleId, grupo] of porDetalle) {
    const regalos = grupo.filter(({ l }) => esRegalo(l));
    const pagos = grupo.filter(({ l }) => !esRegalo(l) && l.noVino !== true);
    if (!regalos.length || !pagos.length) continue;
    const vinieron = regalos.filter(({ l }) => l.noVino !== true);
    const kilos = pagos.every(({ l }) => enKilos(l));

    // Dos pagos que siguen separados son dos escalas. Por kilo no hay escala:
    // cada uno trae sus kilos y se suman.
    if (pagos.length > 1 && !kilos) {
      for (const { l } of [...pagos, ...vinieron]) marcados.add(l.id);
      continue;
    }
    // Sin costo del pago todavía —hay que elegir en qué viene, faltan los
    // kilos— no hay qué dividir: se divide cuando lo tenga.
    if (!pagos.every(({ l }) => tieneCosto(l))) continue;

    const [{ c: papel, l: pago }] = pagos;
    const porCantidad = kilos ? 1 : unidadesPorCantidad(pago);
    const medida = (l) => (kilos ? kilosDe(l) : redondeo(num(l.cantidad) * porCantidad));
    const seSabe = ({ l }) => plataDelRenglon(l) !== null && medida(l) > 0 && (kilos || l.unidad != null);
    if (!vinieron.every(seSabe) || !pagos.every(({ l }) => medida(l) > 0)) {
      for (const { l } of [...pagos, ...vinieron]) marcados.add(l.id);
      continue;
    }

    const pagas = suma(pagos.map(({ l }) => medida(l)));
    const regalo = suma(vinieron.map(({ l }) => medida(l)));
    const det = detallePorId.get(detalleId);
    const dicho = entran?.[detalleId];
    const loContoAlguien = grupo.some(({ l }) => l.noVino !== true && l.revisadoEnRecepcion === true);
    const entraron = dicho ? num(kilos ? dicho.kilos : dicho.unidades) : loContoAlguien ? contadoEnLaBase(det, { kilos }) : null;
    const costoConRegalo = dividirElCosto({
      plata: [...pagos, ...vinieron].reduce((a, { l }) => a + plataDelRenglon(l), 0),
      pagas,
      regalo,
      regaloDelPapel: suma(regalos.map(({ l }) => medida(l) || 0)),
      costoDelPago: pagos.length > 1 ? null : num(pago.precio.precioAEscribir),
      unidadesPorCosto: kilos ? 1 : unidadesPorCosto(pago, medida(pago)),
      porCantidad,
      enKilos: kilos,
      entraron,
    });
    const { costo } = costoConRegalo;
    for (const { l } of pagos) {
      const { costoAnterior } = l.precio;
      const clasificacion = clasificarDiferenciaCosto({ costoAnterior, costoNuevo: costo, umbrales: umbralesDelProveedor(papel.proveedor) });
      cambios.set(l.id, {
        ...l,
        precio: { ...l.precio, clasificacion, decision: decisionDePrecio({ clasificacion, costoAnterior, costoNuevo: costo }), costoConRegalo },
      });
      marcados.delete(l.id);
    }
    for (const { l } of vinieron) cambios.set(l.id, { ...l, delPago: costoConRegalo });
  }

  if (!cambios.size) return { analizados, sinJuntar: marcados };
  return {
    analizados: analizados.map((c) => ({ ...c, lineas: (c.lineas ?? []).map((l) => cambios.get(l.id) ?? l) })),
    sinJuntar: marcados,
  };
}
