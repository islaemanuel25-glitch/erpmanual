// LA CUENTA DEL CIERRE: QUÉ TOTAL SE PROPONE Y QUÉ LE FALTA (2027-01-01).
//
// Lo que se debe lo dicen las boletas que traen total. Lo que nadie facturó con
// un total se calcula: lo que entra, a su precio de compra
// (`precioDeCompra.js`). La usan la hoja de cierre, el servidor y el chat con
// los mismos datos —la conciliación y lo que se está por recibir—, así que el
// número que se ve es el que el servidor vuelve a sacar.
//
// Lo que no se puede valuar no se suma callado: queda en `faltan`, por nombre.
//
// Módulo puro: sin React y sin Prisma.

import { aCentavos, desdeCentavos } from "@/lib/caja/efectivoEsperado";
import { formatearMoneda } from "@/lib/moneda";
import { enumerar } from "@/lib/stock/presentacion";
import { importeDeLoQueEntra } from "./precioDeCompra";

/** Los renglones del papel que se pagan y no son un producto. */
const noEsProducto = (f) => f?.envase === true || f?.cargo === true || f?.descuento === true || f?.cambio === true;

/** De qué papeles sale un renglón: el suyo, o todos los que se juntaron en él. */
const papelesDelRenglon = (grupo, fila) =>
  Array.isArray(fila?.papeles) && fila.papeles.length ? fila.papeles.map((p) => p.comprobanteId) : [grupo.comprobante?.id];

/**
 * LAS LÍNEAS QUE HAY QUE VALUAR: las que ningún total cubre.
 *
 * Sin ningún papel son todas. Con papeles sin total, lo que traen ésos y lo que
 * se recibe sin estar en ninguno —la foto que no se pudo leer—, menos lo que se
 * marcó "Llegó sin papel", que suma aparte. Un producto que también está en una
 * boleta con total no se separa: se dice que falta.
 */
function lineasSinTotal({ grupos, sinComprobante, entra, marcadas }) {
  const delPedido = sinComprobante
    .filter((d) => !marcadas.has(d.pedidoDetalleId))
    .map((d) => ({ ...d, nombre: d.producto }));
  if (!grupos.length) return { lineas: delPedido, faltan: [] };

  const seRecibe = ({ pedidoDetalleId: id }) => Number(entra.recibidos?.[id]) > 0 || Number(entra.sueltas?.[id]) > 0;
  const sinPapel = delPedido.filter(seRecibe);
  const sinTotal = new Set(grupos.filter((g) => g.comprobante?.totalAPagar == null).map((g) => g.comprobante?.id));
  const porLinea = new Map();
  const faltan = [];
  for (const g of grupos) {
    const filas = (g.filas ?? []).filter((f) => f?.noVino !== true && !noEsProducto(f));
    if (sinTotal.has(g.comprobante?.id) && !filas.length && !sinPapel.length) faltan.push("una boleta sin productos leídos");
    for (const f of filas) {
      const papeles = papelesDelRenglon(g, f);
      if (f.pedidoDetalleId == null) {
        // Está en el papel y no entra a ningún producto: se paga igual.
        if (papeles.some((id) => sinTotal.has(id)) && f.bonificado !== true) faltan.push(f.producto || f.textoCrudo || "un renglón sin producto");
        continue;
      }
      const junto = porLinea.get(f.pedidoDetalleId) ?? { fila: f, papeles: [], regalados: 0, renglones: 0 };
      junto.papeles.push(...papeles);
      junto.renglones += 1;
      if (f.bonificado === true) junto.regalados += 1;
      porLinea.set(f.pedidoDetalleId, junto);
    }
  }

  const lineas = [...sinPapel];
  for (const { fila, papeles, regalados, renglones } of porLinea.values()) {
    if (!papeles.some((id) => sinTotal.has(id)) || regalados === renglones) continue;
    const nombre = fila.producto || fila.textoCrudo || "un producto";
    // Parte pagada en otra boleta, o parte de regalo: lo que entró no dice cuánto es.
    if (regalados > 0 || papeles.some((id) => !sinTotal.has(id))) faltan.push(nombre);
    else lineas.push({ ...fila, nombre });
  }
  return { lineas, faltan };
}

/**
 * @param grupos          los de la conciliación, con `comprobante.totalAPagar`
 * @param sinComprobante  las líneas del pedido que ningún papel trae
 * @param entra           lo que se manda a recibir: `{ recibidos, sueltas,
 *                        fisicas, kgRecibidos }`, por línea del pedido
 * @param marcadas        las líneas que llegaron sin papel junto con boletas
 * @param sinPapelCentavos lo que suman ésas
 * @returns `{ totales, sinPapelCentavos, propuesto, faltan, importes, sinBoletas }`:
 *   `totales` el de cada papel; `propuesto` en centavos, o null si no hay nada
 *   con qué calcular o no hace falta; `importes`, lo que se valuó de cada línea
 */
export function cuentaDelCierre({ grupos = [], sinComprobante = [], entra = {}, marcadas = [], sinPapelCentavos = 0 } = {}) {
  const papeles = (grupos ?? []).filter((g) => g?.comprobante);
  const totales = papeles.map((g) => g.comprobante.totalAPagar ?? null);
  const cuenta = { totales, sinPapelCentavos, propuesto: null, faltan: [], importes: {}, sinBoletas: papeles.length === 0 };
  if (papeles.length && totales.every((t) => t != null)) return cuenta;

  const { lineas, faltan } = lineasSinTotal({ grupos: papeles, sinComprobante: sinComprobante ?? [], entra, marcadas: new Set(marcadas) });
  let suma = totales.reduce((a, t) => a + (t == null ? 0 : aCentavos(t)), 0) + sinPapelCentavos;
  for (const l of lineas) {
    const id = l.pedidoDetalleId;
    const { centavos } = importeDeLoQueEntra(l.compra, {
      cantidad: entra.recibidos?.[id],
      sueltas: entra.sueltas?.[id],
      fisicas: entra.fisicas?.[id],
      kilos: entra.kgRecibidos?.[id],
    });
    if (centavos === null) faltan.push(l.nombre || "un producto");
    else {
      cuenta.importes[id] = centavos;
      suma += centavos;
    }
  }
  // Un cero no es una propuesta: no se sabe ningún precio, o no entró nada.
  return { ...cuenta, propuesto: suma > 0 ? suma : null, faltan: [...new Set(faltan)] };
}

/**
 * DE DÓNDE SALE EL TOTAL, al lado del campo y en el chat.
 *
 * @param calculado  false cuando alguien escribió otro: ahí se muestra el que
 *                   había calculado el ERP, para comparar
 */
export function textoDelTotal(cuenta, { calculado = true } = {}) {
  const faltan = cuenta.faltan.length ? `${enumerar(cuenta.faltan)}: no se sabe su precio` : null;
  if (cuenta.propuesto === null) {
    const pide = cuenta.sinBoletas
      ? "Llegó sin factura. Escribí lo que le vas a pagar al proveedor por esta mercadería."
      : "Alguna factura no trae total impreso. Escribí el total del papel, con IVA y percepciones.";
    return faltan ? `${pide} ${faltan}.` : pide;
  }
  if (!calculado) return `Calculado: ${formatearMoneda(desdeCentavos(cuenta.propuesto))}${faltan ? `, sin ${enumerar(cuenta.faltan)}` : ""}.`;
  if (faltan) return `Falta ${faltan}. Poné el total y confirmalo.`;
  return cuenta.sinBoletas
    ? "Calculado con lo que contaste, a tu precio de compra. Si te cobró otra cosa, cambialo."
    : "Lo que dicen las boletas con total, más lo recibido de las otras a tu precio de compra. Si te cobró otra cosa, cambialo.";
}
