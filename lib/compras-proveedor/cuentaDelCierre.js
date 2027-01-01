// LA CUENTA DEL CIERRE: QUÉ TOTAL SE PROPONE Y QUÉ LE FALTA (2027-01-01).
//
// Lo que se debe lo dicen las boletas que traen total. Lo que nadie facturó con
// un total se calcula: lo que entra, a su precio de compra
// (`precioDeCompra.js`). La usan la hoja de cierre, el servidor y el chat con
// los mismos datos —la conciliación y lo que se está por recibir—, así que el
// número que se ve es el que el servidor vuelve a sacar.
//
// Una boleta que no cierra contra su total no fija la deuda: se propone el más
// razonable de sus dos números y lo confirma una persona.
//
// Lo que no se puede valuar no se suma callado: queda en `faltan`, por nombre.
//
// Módulo puro: sin React y sin Prisma.

import { aCentavos, desdeCentavos } from "@/lib/caja/efectivoEsperado";
import { formatearMoneda } from "@/lib/moneda";
import { enumerar } from "@/lib/stock/presentacion";
import { numeroEscrito } from "./cantidadesEnTexto";
import { PAPEL, papelDelPedido } from "./papelDelPedido";
import { importeDeLoQueEntra } from "./precioDeCompra";

/** Una boleta de la que no se sabe nada: sin leer, o leída sin ningún renglón. */
export const BOLETA_SIN_PRODUCTOS = "una boleta sin productos leídos";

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
  // La que trae total y no cierra propone uno de sus dos números (`elMasCercano`).
  const sinTotal = new Set(grupos.filter(({ comprobante: p }) => p.totalAPagar == null && !p.noCierra).map((g) => g.comprobante.id));
  if (!sinTotal.size) return { lineas: [], faltan: [] };
  const porLinea = new Map();
  const faltan = [];
  for (const g of grupos) {
    const filas = (g.filas ?? []).filter((f) => f?.noVino !== true && !noEsProducto(f));
    if (sinTotal.has(g.comprobante?.id) && !filas.length && !sinPapel.length) faltan.push(BOLETA_SIN_PRODUCTOS);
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
 * CUÁL DE LOS DOS NÚMEROS DE UNA BOLETA QUE NO CIERRA SE PROPONE: el que está
 * más cerca de lo recibido a precio de compra (2027-01-01).
 *
 * La 759 decía $913.000 y sus productos sumaban $5.679.200. Se compara con lo
 * que entró de los productos que trae solo ella. Sin nada con qué comparar, el
 * impreso. Propuesto no es aceptado: siempre lo confirma una persona.
 */
function elMasCercano(grupo, { dice, suman }, valuar) {
  const solo = (f) => papelesDelRenglon(grupo, f).every((id) => id === grupo.comprobante.id);
  const suyas = (grupo.filas ?? []).filter((f) => f?.pedidoDetalleId != null && f.noVino !== true && f.bonificado !== true && !noEsProducto(f) && solo(f));
  const recibido = [...new Map(suyas.map((f) => [f.pedidoDetalleId, f])).values()].reduce((a, f) => a + (valuar(f) ?? 0), 0);
  const lejos = (pesos) => Math.abs(aCentavos(pesos) - recibido);
  return suman !== null && recibido > 0 && lejos(suman) < lejos(dice) ? suman : dice;
}

/**
 * @param grupos          los de la conciliación, con `comprobante.totalAPagar`
 *                        y `comprobante.noCierra`
 * @param sinComprobante  las líneas del pedido que ningún papel trae
 * @param entra           lo que se manda a recibir: `{ recibidos, sueltas,
 *                        fisicas, kgRecibidos }`, por línea del pedido
 * @param marcadas        las líneas que llegaron sin papel junto con boletas:
 *                        suman a lo que dicen ellas, por lo que entra
 * @returns `{ totales, sinPapel, sinPapelCentavos, propuesto, faltan, noCierran,
 *   importes, sinBoletas, nadaLeido }`: `totales` el de cada papel; `sinPapel`, las marcadas
 *   con lo que entra de cada una, y lo que suman; `propuesto` en centavos, o null
 *   si no hay nada con qué calcular o no hace falta; `noCierran`, los dos números
 *   de cada boleta que no cierra y el que se propone; `importes`, lo que se valuó
 *   de cada línea; `nadaLeido`, que no hay ningún papel con renglones leídos:
 *   es para lo que se escribe, no para decidir qué se exige
 */
export function cuentaDelCierre({ grupos = [], sinComprobante = [], entra = {}, marcadas = [] } = {}) {
  const papeles = (grupos ?? []).filter((g) => g?.comprobante);
  const totales = papeles.map((g) => g.comprobante.totalAPagar ?? null);
  const importes = {};
  const faltan = [];
  const entraDe = ({ compra, pedidoDetalleId: id }) =>
    importeDeLoQueEntra(compra, {
      cantidad: entra.recibidos?.[id],
      sueltas: entra.sueltas?.[id],
      fisicas: entra.fisicas?.[id],
      kilos: entra.kgRecibidos?.[id],
    });
  const valuar = (l) => entraDe(l).centavos;
  /** Lo que suman estas líneas, y las que no se pueden valuar. */
  const sumar = (lineas) =>
    lineas.reduce((a, l) => {
      const centavos = valuar(l);
      if (centavos === null) faltan.push(l.nombre || "un producto");
      else importes[l.pedidoDetalleId] = centavos;
      return a + (centavos ?? 0);
    }, 0);

  // Sin ninguna boleta, todo llegó sin papel y nada suma aparte.
  const aparte = new Set(papeles.length ? marcadas : []);
  const sinPapel = (sinComprobante ?? [])
    .filter((d) => aparte.has(d.pedidoDetalleId))
    .map((d) => ({ ...d, nombre: d.producto, entra: entraDe(d), cantidad: entra.recibidos?.[d.pedidoDetalleId] ?? 0, sueltas: entra.sueltas?.[d.pedidoDetalleId] ?? 0 }));
  const sinPapelCentavos = sumar(sinPapel);

  const noCierran = papeles
    .filter((g) => g.comprobante.noCierra)
    .map((g) => ({ ...g.comprobante.noCierra, propone: elMasCercano(g, g.comprobante.noCierra, valuar) }));
  // Ninguno subido, o solo fotos sin leer: lo que se dice no puede salir de ellas.
  const nadaLeido = papelDelPedido({ conciliacion: { grupos: papeles } }) !== PAPEL.CON_PAPEL;
  const cuenta = { totales, sinPapel, sinPapelCentavos, noCierran, importes, sinBoletas: papeles.length === 0, nadaLeido };
  const loDicenLasBoletas = papeles.length > 0 && totales.every((t) => t != null);
  if (loDicenLasBoletas && !faltan.length) return { ...cuenta, propuesto: null, faltan };

  const queValuar = loDicenLasBoletas ? { lineas: [], faltan: [] } : lineasSinTotal({ grupos: papeles, sinComprobante: sinComprobante ?? [], entra, marcadas: aparte });
  faltan.push(...queValuar.faltan);
  const deLasBoletas = [...totales, ...noCierran.map((b) => b.propone)].reduce((a, t) => a + (t == null ? 0 : aCentavos(t)), 0);
  const suma = deLasBoletas + sinPapelCentavos + sumar(queValuar.lineas);
  // Un cero no es una propuesta: no se sabe ningún precio, o no entró nada.
  return { ...cuenta, propuesto: suma > 0 ? suma : null, faltan: [...new Set(faltan)] };
}

/**
 * CUÁNTO ENTRA DE LO QUE LLEGÓ SIN PAPEL: "3 bultos, 6 unidades y 40 kg
 * estimados". Lo que va por kilo se dice en kilos y no en bultos (2027-01-01).
 *
 * @param productos  los `sinPapel` de la cuenta
 */
export function textoDeLoQueEntraSinPapel(productos = []) {
  const suma = { bultos: 0, unidades: 0, kilos: 0 };
  let estimados = false;
  for (const { compra, entra, cantidad, sueltas } of productos) {
    if (entra.kilos !== null) {
      suma.kilos += entra.kilos;
      estimados ||= entra.estimados;
      continue;
    }
    const enBultos = compra?.unidad !== "UNIDAD" && Number(compra?.base?.factor_pack) > 1;
    suma[enBultos ? "bultos" : "unidades"] += Number(cantidad) || 0;
    suma.unidades += Number(sueltas) || 0;
  }
  const con = (n, [uno, varios]) => (n > 0 ? [`${numeroEscrito(n)} ${n === 1 ? uno : varios}`] : []);
  return enumerar([
    ...con(suma.bultos, ["bulto", "bultos"]),
    ...con(suma.unidades, ["unidad", "unidades"]),
    ...con(suma.kilos, estimados ? ["kg estimado", "kg estimados"] : ["kg", "kg"]),
  ]);
}

/** "La boleta dice $913.000,00 y sus productos suman $5.679.200,00." */
const textoDeLaQueNoCierra = ({ dice, suman }) =>
  suman === null || suman === dice
    ? `La boleta dice ${formatearMoneda(dice)}, pero falta un dato de sus productos.`
    : `La boleta dice ${formatearMoneda(dice)} y sus productos suman ${formatearMoneda(suman)}.`;

/**
 * DE DÓNDE SALE EL TOTAL, al lado del campo y en el chat. Con una boleta que no
 * cierra, primero sus dos números.
 *
 * @param calculado  false cuando alguien escribió otro: ahí se muestra el que
 *                   había calculado el ERP, para comparar
 */
export function textoDelTotal(cuenta, { calculado = true } = {}) {
  const faltan = cuenta.faltan.length ? `${enumerar(cuenta.faltan)}: no se sabe su precio` : null;
  if (cuenta.propuesto === null) {
    const pide = cuenta.nadaLeido
      ? `${cuenta.sinBoletas ? "Llegó sin factura." : "La foto no se leyó."} Escribí lo que le vas a pagar al proveedor por esta mercadería.`
      : "Alguna factura no trae total impreso. Escribí el total del papel, con IVA y percepciones.";
    return faltan ? `${pide} ${faltan}.` : pide;
  }
  const noCierran = (cuenta.noCierran ?? []).map((b) => `${textoDeLaQueNoCierra(b)} `).join("");
  if (!calculado) return `${noCierran}Calculado: ${formatearMoneda(desdeCentavos(cuenta.propuesto))}${faltan ? `, sin ${enumerar(cuenta.faltan)}` : ""}.`;
  if (faltan) return `${noCierran}Falta ${faltan}. Poné el total y confirmalo.`;
  if (noCierran) return `${noCierran}Mirá la foto y confirmá el total.`;
  return cuenta.nadaLeido
    ? "Calculado con lo que contaste, a tu precio de compra. Si te cobró otra cosa, cambialo."
    : "Lo que dicen las boletas con total, más lo recibido de las otras a tu precio de compra. Si te cobró otra cosa, cambialo.";
}
