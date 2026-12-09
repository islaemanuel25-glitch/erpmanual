// lib/mcp/conteoDelChat.js
//
// CONTAR STOCK POR DICTADO: las piezas puras de `contar_stock`.
//
// La herramienta hace lo que hace la pantalla del Control de stock
// (`components/stock_locales/control/`) con sus MISMAS piezas, y estas son las
// que deciden algo sin tocar la base:
//
//   · qué producto es cada renglón, con lo que devolvió el buscador de la
//     pantalla (`/api/stock_locales/listar?control=`, el de la caja: un código
//     del local devuelve SOLO ese producto). Claro: el código exacto, o el
//     único resultado. Lo demás vuelve pendiente con los candidatos: la IA no
//     elige;
//   · qué total dice lo dictado, con los casilleros de la tarjeta
//     (`casillerosDe` y `totalDeCasilleros`): en el depósito, un pack o un
//     cajón se cuenta en bultos + sueltas; si se pesa, en kilos; lo demás, en
//     una cantidad. El total se valida con `validarCantidadContada`, la misma
//     validación de `fijarTotal`;
//   · la diferencia de la previsualización, con `diferenciaDe` contra el stock
//     del sistema DE AHORA: la que se escribe al confirmar la vuelve a medir
//     `fijarTotal` contra el stock de ese instante.

import {
  MODO_CASILLEROS,
  casillerosDe,
  casillerosDesdeTotal,
  diferenciaDe,
  textoCantidad,
  textoDeStock,
  textoDeUnidad,
  totalDeCasilleros,
  validarCantidadContada,
} from "@/lib/stock/control/controlStock";
import { UNIDAD_FISICA_STOCK } from "@/lib/stock/escalaFisica";
import { motivoSinPack } from "@/lib/stock/limitesEnLote";
import { esPackDeposito } from "@/lib/stock/presentacion";

/** Cuántos candidatos vuelven en un renglón pendiente. */
export const CANDIDATOS_DEL_CONTEO = 10;

/** Cómo se cuenta un producto en esta ubicación, dicho para el chat. */
export function comoSeCuenta(casilleros) {
  if (casilleros.modo === MODO_CASILLEROS.DESGLOSE) return `en bultos (de ${casilleros.factorPack}) y sueltas: mandá 'bultos' y 'sueltas'`;
  if (casilleros.unidadFisica === UNIDAD_FISICA_STOCK.KG) return "en kilos: mandá 'kg'";
  if (casilleros.unidadFisica === UNIDAD_FISICA_STOCK.PIEZA) return "en piezas: mandá 'cantidad'";
  return "en unidades: mandá 'cantidad'";
}

/**
 * Un total en el idioma de la tarjeta: "3 bultos + 4 sueltas (40 un)", "1,25 kg",
 * "12 un"; un negativo con el signo una vez adelante, "−2 bultos + 3 sueltas
 * (−27 un)". Pasa por `textoDeStock`, el único formateador de stock del chat.
 */
export function textoDelTotal(total, casilleros) {
  if (casilleros.modo === MODO_CASILLEROS.DESGLOSE) {
    return textoDeStock(total, { partes: (abs) => casillerosDesdeTotal(abs, casilleros), unidad: "un" });
  }
  return textoDeStock(total, { unidad: textoDeUnidad(casilleros.unidadFisica) });
}

/** Un producto del Control de stock, como lo ve el chat para elegir. */
export const candidatoDelControl = (it, esDeposito) => ({
  productoId: it.baseId,
  nombre: it.nombre,
  codigoBarra: it.codigoBarra || null,
  seCuenta: comoSeCuenta(casillerosDe(it, esDeposito)),
});

/**
 * QUÉ PRODUCTO ES UN RENGLÓN, con lo que devolvió el buscador de la pantalla
 * para su texto.
 *
 * @returns {{ producto: object } | { pendiente: string, candidatos: object[] }}
 */
export function productoDelControl({ texto, productoId = null }, items = [], { esDeposito = false, local = "esta ubicación" } = {}) {
  const candidatos = items.slice(0, CANDIDATOS_DEL_CONTEO).map((it) => candidatoDelControl(it, esDeposito));
  if (productoId) {
    const elegido = items.find((it) => it.baseId === productoId);
    return elegido
      ? { producto: elegido }
      : { pendiente: `El producto ${productoId} no aparece buscando «${texto}» en el Control de stock de ${local}. Elegí uno de los candidatos.`, candidatos };
  }
  const t = String(texto ?? "").trim();
  const porCodigo = items.filter((it) => it.codigoBarra && String(it.codigoBarra) === t);
  if (porCodigo.length === 1) return { producto: porCodigo[0] };
  if (items.length === 1) return { producto: items[0] };
  if (items.length === 0) return { pendiente: `No encontré «${texto}» en el Control de stock de ${local}.`, candidatos: [] };
  return { pendiente: `«${texto}» coincide con ${items.length} productos. Preguntale al usuario cuál es y llamá de nuevo con su productoId.`, candidatos };
}

/**
 * EL TOTAL QUE DICE UN RENGLÓN, con los casilleros de la tarjeta de ese
 * producto en esta ubicación. Lo dictado tiene que venir en la forma en que la
 * tarjeta lo cuenta: con otra, vuelve el motivo y no se adivina.
 *
 * @returns {{ ok: true, total: number, casilleros } | { ok: false, motivo: string, casilleros }}
 */
export function totalDelRenglon(renglon, item, esDeposito) {
  const casilleros = casillerosDe(item, esDeposito);
  const hay = (v) => v !== undefined && v !== null;
  const falta = (motivo) => ({ ok: false, motivo, casilleros });
  let valores;
  if (casilleros.modo === MODO_CASILLEROS.DESGLOSE) {
    if (hay(renglon.cantidad) || hay(renglon.kg)) return falta(`«${item.nombre}» se cuenta ${comoSeCuenta(casilleros)}.`);
    if (!hay(renglon.bultos) && !hay(renglon.sueltas)) return falta(`Falta cuánto hay de «${item.nombre}»: se cuenta ${comoSeCuenta(casilleros)}.`);
    valores = { bultos: hay(renglon.bultos) ? String(renglon.bultos) : "", sueltas: hay(renglon.sueltas) ? String(renglon.sueltas) : "" };
  } else {
    // Cajas o bultos para un producto sin pack: no se asume nada. Vuelve con
    // `sinPack` y la herramienta no aplica el pedido hasta que se corrija,
    // como un límite rechazado (2026-12-09).
    if (hay(renglon.bultos) && !esPackDeposito(item, true)) return { ...falta(motivoSinPack(item, esDeposito, { enCantidad: true })), sinPack: true };
    const enKilos = casilleros.unidadFisica === UNIDAD_FISICA_STOCK.KG;
    const dicho = enKilos ? renglon.kg : renglon.cantidad;
    const otro = enKilos ? [renglon.cantidad, renglon.bultos, renglon.sueltas] : [renglon.kg, renglon.bultos, renglon.sueltas];
    if (otro.some(hay)) return falta(`«${item.nombre}» se cuenta ${comoSeCuenta(casilleros)}.`);
    if (!hay(dicho)) return falta(`Falta cuánto hay de «${item.nombre}»: se cuenta ${comoSeCuenta(casilleros)}.`);
    valores = { valor: String(dicho) };
  }
  const r = totalDeCasilleros(valores, casilleros);
  if (r.vacio || r.invalido) return falta(`La cantidad de «${item.nombre}» no es válida: se cuenta ${comoSeCuenta(casilleros)}, sin negativos${casilleros.decimales ? "" : " ni decimales"}.`);
  const v = validarCantidadContada(r.total, casilleros.unidadFisica);
  if (!v.ok) return falta(`«${item.nombre}»: ${v.error}`);
  return { ok: true, total: v.cantidad, casilleros };
}

/**
 * UN RENGLÓN DE LA PREVISUALIZACIÓN: el stock del sistema ahora, lo contado y
 * la diferencia contra ese stock. Si ya estaba contado en este control, lo
 * dice: confirmar lo vuelve a contar, como "Aceptar" sobre un contado.
 */
export function renglonDeLaPrevia(item, total, casilleros) {
  const yaContado = item.conteo?.total ?? null;
  const stock = Number(item.stock ?? 0);
  const diferencia = diferenciaDe({ sistema: stock, contado: total });
  return {
    producto: { productoId: item.baseId, nombre: item.nombre, codigoBarra: item.codigoBarra || null },
    contado: total,
    contadoTexto: textoDelTotal(total, casilleros),
    stockSistemaAhora: stock,
    stockSistemaAhoraTexto: textoDelTotal(stock, casilleros),
    diferencia,
    diferenciaTexto: textoDeDiferencia(diferencia, casilleros),
    ...(yaContado !== null ? { yaContado, yaContadoTexto: `ya contado: ${textoDelTotal(yaContado, casilleros)}` } : {}),
  };
}

/** "sobran 2 un", "faltan 1,25 kg", "igual". */
export function textoDeDiferencia(diferencia, casilleros) {
  if (!diferencia) return "igual";
  const unidad = casilleros.modo === MODO_CASILLEROS.DESGLOSE ? UNIDAD_FISICA_STOCK.UNIDAD : casilleros.unidadFisica;
  return `${diferencia > 0 ? "sobran" : "faltan"} ${textoCantidad(Math.abs(diferencia), unidad)}`;
}

/**
 * Lo que tiene que seguir igual entre previsualizar y confirmar: qué producto
 * y qué total. El stock NO: lo que se vendió en el medio lo mide `fijarTotal`
 * contra el stock del instante del conteo, que es la regla de la pantalla.
 */
export function huellaDelConteo(listos = []) {
  return [...listos].map((l) => [Number(l.productoLocalId), Number(l.total)]).sort((a, b) => a[0] - b[0]);
}

export const mismoConteo = (a, b) => JSON.stringify(huellaDelConteo(a)) === JSON.stringify(huellaDelConteo(b));
