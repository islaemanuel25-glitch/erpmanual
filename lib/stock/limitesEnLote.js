// lib/stock/limitesEnLote.js
//
// LOS LÍMITES DE STOCK (MÍNIMO Y MÁXIMO) DE VARIOS PRODUCTOS JUNTOS (2026-12-09).
//
// Lo usa `configurar_limites_stock` del MCP, por `/api/stock_locales/limites/lote`.
// Es lo mismo que "Límites" de Stock locales y Stock depósito
// (`components/stock_locales/ModalLimites.jsx` → `ajustar` con `modo:
// "limites"`), producto por producto, con sus MISMAS piezas:
//
//   · la escala en que se escribe el límite y su conversión a la unidad de la
//     fila: `limiteParaEnviar` (bultos → unidades en el depósito pack, y
//     "unidades" → sueltos con el tercer nivel de empaque), e
//     `interpretarLimiteDeUnaCarga` del lado de la ruta;
//   · qué se guarda: `interpretarLimite` y `valorAGuardar` —lo que no vino no se
//     toca; el cero es un valor configurado—, y `esConfiguracion` para sellar
//     `limitesConfiguradosAt`;
//   · la validación de la pieza: `motivoCantidadNoAdmitida`.
//
// ── EN QUÉ UNIDAD SE GUARDA ─────────────────────────────────────────────────
//
// En la de `StockLocal.cantidad`, porque los límites se comparan contra ella:
// unidades para un pack o un cajón (también en el depósito), kilos para lo que
// se pesa, piezas para el peso fijo del depósito y sueltos con el tercer nivel.
// No se cambia: es la que ya usan el modal, las cards y los filtros.
//
// ── CÓMO SE ESCRIBE DESDE EL CHAT ───────────────────────────────────────────
//
//   · DEPÓSITO, pack o cajón: `bultos` + `sueltas` (bultos × factor + sueltas).
//   · DEPÓSITO, producto sin pack: va en sueltas. Cajas o bultos para él NO se
//     interpretan (antes valían 1 cada uno): el producto se rechaza con
//     `motivoSinPack` y el lote no se aplica hasta que se corrija.
//   · LOCAL: `cantidad`, en unidades (en kilos si se pesa).
//   · Lo que se pesa o se cuenta en piezas: `cantidad`, en esa unidad.
//
// Lo que el modal no hace y el chat sí: rechazar un máximo menor que el mínimo
// (pedido explícito de la tanda). Se compara contra el valor que queda, también
// el del límite que no se manda. Un producto rechazado frena el lote entero.
//
// Puro: no conoce Prisma.

import { fromUnidades } from "../conversiones/stock.js";
import { sueltosParaCongelar } from "../conversiones/stock.js";
import { esPackDeposito } from "./presentacion.js";
import { unidadFisicaDeItem } from "./presentacion.js";
import { UNIDAD_FISICA_STOCK, motivoCantidadNoAdmitida } from "./escalaFisica.js";
import { textoDeStock } from "./control/controlStock.js";
import { ACCION_LIMITE, esConfiguracion, interpretarLimite, interpretarLimiteDeUnaCarga, limiteParaEnviar, valorAGuardar } from "./limites.js";

/** Cuántos productos entran en una llamada. */
export const MAX_PRODUCTOS_LIMITES = 500;

/**
 * El tope de la transacción, explícito: 500 productos son 500 filas bloqueadas
 * y 500 escrituras. Medido en `scripts/pruebas-db/topesDeTransaccion.mjs`.
 */
export const OPCIONES_TX_LIMITES = Object.freeze({ maxWait: 10_000, timeout: 30_000 });

export const ACCION_BITACORA_LIMITES = "stock.limites";
export const ACCION_BITACORA_DESHACER_LIMITES = "stock.limites.deshacer";
export const ENTIDAD_BITACORA_LIMITES = "Límites de stock";

const PREFIJO_OPERACION = "limites:";
/** La operación de la Bitácora: "limites:N", con N el id de su fila. */
export const operacionDeLimites = (bitacoraId) => `${PREFIJO_OPERACION}${bitacoraId}`;
/** El id de la fila de una operación: "limites:12" o 12. */
export function idDeOperacionLimites(operacion) {
  const m = /^(?:limites:)?(\d+)$/.exec(String(operacion ?? "").trim());
  return m ? Number(m[1]) : null;
}

export const MOTIVO_CAMBIO_LIMITES =
  "Los límites o los productos cambiaron desde la previsualización: no se cambió nada. Previsualizá de nuevo.";

const hay = (v) => v !== undefined && v !== null;

/** La escala del modal para este ítem (la de `ModalLimites`). */
export function escalaDelItem(item, esDeposito) {
  return {
    usarBultos: esPackDeposito(item, esDeposito),
    factorPack: Number(item.factorPack || 1),
    sueltosPorUnidad: sueltosParaCongelar({ sueltos_por_unidad: item.sueltosPorUnidad, unidad_medida: item.unidadMedida }),
  };
}

/** Cómo se escribe un límite de este producto en esta ubicación, para el chat. */
export function comoSeEscribeElLimite(item, esDeposito) {
  const escala = escalaDelItem(item, esDeposito);
  if (escala.usarBultos) return `en bultos (de ${escala.factorPack}) y sueltas: mandá 'bultos' y 'sueltas'`;
  const u = unidadFisicaDeItem(item, esDeposito);
  if (u === UNIDAD_FISICA_STOCK.KG) return "en kilos: mandá 'cantidad'";
  if (u === UNIDAD_FISICA_STOCK.PIEZA) return "en piezas: mandá 'cantidad'";
  if (esDeposito) return "en sueltas (no tiene pack): mandá 'sueltas' o 'cantidad'";
  return "en unidades: mandá 'cantidad'";
}

/**
 * El motivo de rechazo cuando vienen cajas o bultos para un producto que no
 * tiene pack. Lo comparten los límites y `contar_stock`: el mismo caso, el
 * mismo texto.
 */
export function motivoSinPack(item, esDeposito, { enCantidad = false } = {}) {
  const nombre = item.nombre ?? `#${item.baseId}`;
  const u = unidadFisicaDeItem(item, esDeposito);
  if (u === UNIDAD_FISICA_STOCK.KG) return `«${nombre}» no tiene pack: va en kilos, mandá 'cantidad'.`;
  if (u === UNIDAD_FISICA_STOCK.PIEZA) return `«${nombre}» no tiene pack: va en piezas, mandá 'cantidad'.`;
  if (esDeposito && !enCantidad) return `«${nombre}» no tiene pack: mandalo en sueltas.`;
  return `«${nombre}» no tiene pack: mandalo en unidades, con 'cantidad'.`;
}

/**
 * UN LÍMITE TAL COMO VINO, LLEVADO A LA UNIDAD DE LA FILA.
 *
 * @param {undefined|{bultos?:number, sueltas?:number, cantidad?:number}} limite
 * @returns {{ sinCambio: true } | { ok: true, valor: number } | { ok: false, motivo: string }}
 */
export function limiteEnStock(limite, item, esDeposito) {
  if (limite === undefined || limite === null) return { sinCambio: true };
  const nombre = item.nombre ?? `#${item.baseId}`;
  const escala = escalaDelItem(item, esDeposito);
  const unidadFisica = unidadFisicaDeItem(item, esDeposito);
  const comoVa = () => `«${nombre}» ${esDeposito ? "en el depósito" : "en el local"} va ${comoSeEscribeElLimite(item, esDeposito)}.`;
  const noValido = (n) => !Number.isFinite(Number(n)) || Number(n) < 0;
  const enBultos = hay(limite.bultos) || hay(limite.sueltas);

  if (!enBultos && !hay(limite.cantidad)) return { ok: false, motivo: `Falta el valor del límite: ${comoVa()}` };
  if (enBultos && hay(limite.cantidad)) return { ok: false, motivo: `Vino en bultos y en cantidad a la vez: ${comoVa()}` };
  if ([limite.bultos, limite.sueltas, limite.cantidad].filter(hay).some(noValido)) {
    return { ok: false, motivo: `Un límite es un número de cero para arriba: ${comoVa()}` };
  }

  // Cajas o bultos para un producto sin pack: no se asume que un bulto vale 1
  // (2026-12-09, error de las pruebas reales). Se rechaza con el motivo y,
  // como un máximo menor que el mínimo, frena el lote hasta que se corrija.
  if (hay(limite.bultos) && !esPackDeposito(item, true)) return { ok: false, motivo: motivoSinPack(item, esDeposito) };

  let valor;
  if (escala.usarBultos) {
    if (!enBultos) return { ok: false, motivo: comoVa() };
    if (![limite.bultos, limite.sueltas].filter(hay).every((n) => Number.isInteger(Number(n)))) {
      return { ok: false, motivo: `Bultos y sueltas van enteros: ${comoVa()}` };
    }
    // `limiteParaEnviar` es lo que manda el modal por los bultos: el embudo,
    // con el tercer nivel si lo hay. Las sueltas ya están en la unidad de la fila.
    valor = limiteParaEnviar(Number(limite.bultos ?? 0), escala) + Number(limite.sueltas ?? 0);
  } else if (enBultos) {
    // Sin pack solo llegan acá las sueltas (los bultos se rechazaron arriba), y
    // solo en el depósito y en unidades.
    if (!esDeposito || unidadFisica !== UNIDAD_FISICA_STOCK.UNIDAD || escala.sueltosPorUnidad) return { ok: false, motivo: comoVa() };
    valor = Number(limite.sueltas ?? 0);
  } else {
    // Una cantidad: con el tercer nivel, el modal la manda como unidades y la
    // ruta la lleva a sueltos; si no, va tal cual.
    const enviado = limiteParaEnviar(Number(limite.cantidad), { ...escala, usarBultos: false });
    const r = interpretarLimiteDeUnaCarga(enviado, { sueltos_por_unidad: item.sueltosPorUnidad, unidad_medida: item.unidadMedida });
    if (r.error) return { ok: false, motivo: `«${nombre}»: ${r.error}` };
    valor = r.valor;
  }
  if (unidadFisica !== UNIDAD_FISICA_STOCK.KG && !Number.isInteger(valor)) {
    return { ok: false, motivo: `«${nombre}» no admite decimales: ${comoVa()}` };
  }
  const pieza = motivoCantidadNoAdmitida(valor, unidadFisica);
  if (pieza) return { ok: false, motivo: `«${nombre}»: ${pieza}` };
  // Dos decimales: los de `StockLocal.stockMin/stockMax` (Decimal 12,2). Con
  // tres, lo que queda en la Bitácora no sería lo que guardó la base y el
  // deshacer creería que alguien lo cambió después.
  return { ok: true, valor: Math.round(valor * 100) / 100 };
}

/** Un límite guardado en las dos escalas: bultos y sueltas, y unidades de la fila. */
export function limiteEnLasDosEscalas(valor, item, esDeposito) {
  if (valor === null || valor === undefined) return null;
  const escala = escalaDelItem(item, esDeposito);
  const unidadFisica = unidadFisicaDeItem(item, esDeposito);
  const unidad = unidadFisica === UNIDAD_FISICA_STOCK.KG ? "kg" : unidadFisica === UNIDAD_FISICA_STOCK.PIEZA ? "pzs" : escala.sueltosPorUnidad ? "sueltos" : "un";
  const n = Number(valor);
  // El texto, del único formateador de stock del chat; el número como lo
  // escribía (sin separador de miles), para que un positivo se vea igual.
  const partirAbs = (abs) => fromUnidades({ unidades: abs, factorPack: escala.factorPack, sueltosPorUnidad: escala.sueltosPorUnidad });
  if (!escala.usarBultos) return { unidades: n, texto: textoDeStock(n, { unidad, numero: String }) };
  const { bultos, sueltas } = partirAbs(Math.abs(n));
  return { unidades: n, bultos, sueltas, texto: textoDeStock(n, { partes: partirAbs, unidad, numero: String }) };
}

/**
 * EL PLAN: por producto, qué tiene, qué queda y si se puede. Cada producto trae
 * sus límites pedidos (`minimo`, `maximo`: undefined si no se mandó) y su fila
 * de hoy (`stockMin`, `stockMax`: null si no hay).
 *
 * @param {Array<{ item: object, minimo?: object, maximo?: object }>} pedidos
 * @returns {{ productos: object[], rechazados: number, cambian: number, huella: string }}
 */
export function planDeLimites(pedidos, { esDeposito }) {
  const productos = pedidos.map(({ item, minimo, maximo }) => {
    const base = { productoId: item.baseId, productoLocalId: item.id, nombre: item.nombre };
    const min = limiteEnStock(minimo, item, esDeposito);
    const max = limiteEnStock(maximo, item, esDeposito);
    const motivos = [min, max].filter((r) => r.ok === false).map((r) => r.motivo);
    const antes = { minimo: item.stockMin ?? null, maximo: item.stockMax ?? null };
    if (motivos.length) return { ...base, rechazado: true, motivo: motivos.join(" "), antes: dosEscalas(antes, item, esDeposito) };

    const pedidoMin = min.sinCambio ? interpretarLimite(undefined) : { accion: ACCION_LIMITE.FIJAR, valor: min.valor };
    const pedidoMax = max.sinCambio ? interpretarLimite(undefined) : { accion: ACCION_LIMITE.FIJAR, valor: max.valor };
    const despues = { minimo: valorAGuardar(pedidoMin, antes.minimo), maximo: valorAGuardar(pedidoMax, antes.maximo) };
    if (despues.minimo !== null && despues.maximo !== null && despues.maximo < despues.minimo) {
      const d = dosEscalas(despues, item, esDeposito);
      return {
        ...base,
        rechazado: true,
        motivo: `«${item.nombre}»: el máximo (${d.maximo.texto}) quedaría menor que el mínimo (${d.minimo.texto})${min.sinCambio || max.sinCambio ? ", contando el que ya tenía" : ""}.`,
        antes: dosEscalas(antes, item, esDeposito),
      };
    }
    const cambia = despues.minimo !== antes.minimo || despues.maximo !== antes.maximo;
    return {
      ...base,
      rechazado: false,
      cambia,
      // Lo que se escribe, en la unidad de la fila; `configura` sella la marca.
      escritura: { minimo: despues.minimo, maximo: despues.maximo, configura: esConfiguracion(pedidoMin, pedidoMax) },
      antes: dosEscalas(antes, item, esDeposito),
      despues: dosEscalas(despues, item, esDeposito),
    };
  });
  const rechazados = productos.filter((p) => p.rechazado).length;
  const cambian = productos.filter((p) => !p.rechazado && p.cambia).length;
  return { productos, rechazados, cambian, huella: huellaDeLimites(productos) };
}

const dosEscalas = ({ minimo, maximo }, item, esDeposito) => ({
  minimo: limiteEnLasDosEscalas(minimo, item, esDeposito),
  maximo: limiteEnLasDosEscalas(maximo, item, esDeposito),
});

/**
 * Lo que tiene que seguir igual entre previsualizar y aplicar: qué productos,
 * qué tenían y qué van a tener. Si alguien tocó un límite en el medio, cambia.
 */
export function huellaDeLimites(productos) {
  return JSON.stringify(
    [...productos]
      .map((p) => [p.productoLocalId, p.rechazado ? "R" : "", p.antes?.minimo?.unidades ?? null, p.antes?.maximo?.unidades ?? null, p.despues?.minimo?.unidades ?? null, p.despues?.maximo?.unidades ?? null])
      .sort((a, b) => a[0] - b[0])
  );
}

/** Lo que queda en la Bitácora de cada producto: antes y después, en la unidad de la fila. */
export function cambioParaLaBitacora(p, configurado = undefined) {
  return {
    entidad: "StockLocal",
    nombre: p.nombre,
    id: String(p.productoLocalId),
    productoId: p.productoId,
    minimo: { antes: p.antes.minimo?.unidades ?? null, despues: p.escritura.minimo },
    maximo: { antes: p.antes.maximo?.unidades ?? null, despues: p.escritura.maximo },
    // `limitesConfiguradosAt` antes y después, en ISO (o null): el deshacer lo
    // devuelve exactamente al valor que tenía (2026-12-09). Sin él —filas
    // viejas— el deshacer no lo toca.
    ...(configurado ? { configurado: { antes: configurado.antes ?? null, despues: configurado.despues ?? null } } : {}),
    campos: [
      { label: "Stock mínimo", antes: p.antes.minimo?.texto ?? null, despues: p.despues.minimo?.texto ?? null },
      { label: "Stock máximo", antes: p.antes.maximo?.texto ?? null, despues: p.despues.maximo?.texto ?? null },
    ],
  };
}

/**
 * DESHACER: por producto de la operación, si sus límites siguen siendo los que
 * dejó (vuelven a los de antes) o alguien los cambió después (no se toca).
 *
 * @param {object[]} cambios  los de la fila de la Bitácora (`cambioParaLaBitacora`)
 * @param {Map<number, {stockMin: number|null, stockMax: number|null, configurado?: string|null}>} filas  hoy, por productoLocalId
 */
export function planDelDeshacer(cambios, filas) {
  const vuelven = [];
  const noSeTocan = [];
  for (const c of cambios) {
    const id = Number(c.id);
    const hoy = filas.get(id) ?? { stockMin: null, stockMax: null, configurado: null };
    // La marca de "límites configurados" es parte del estado: si la operación
    // la anotó, también tiene que seguir como la dejó, y vuelve a la de antes.
    const conMarca = Boolean(c.configurado);
    const marcaHoy = hoy.configurado ?? null;
    const igual = hoy.stockMin === c.minimo.despues && hoy.stockMax === c.maximo.despues && (!conMarca || marcaHoy === c.configurado.despues);
    const yaEstaba = hoy.stockMin === c.minimo.antes && hoy.stockMax === c.maximo.antes && (!conMarca || marcaHoy === c.configurado.antes);
    if (yaEstaba) continue;
    if (!igual) {
      noSeTocan.push({ productoLocalId: id, nombre: c.nombre, motivo: `«${c.nombre}»: alguien cambió sus límites después (hoy mínimo ${hoy.stockMin ?? "sin límite"}, máximo ${hoy.stockMax ?? "sin límite"}); no se toca.` });
      continue;
    }
    vuelven.push({
      productoLocalId: id,
      nombre: c.nombre,
      productoId: c.productoId,
      de: { minimo: c.minimo.despues, maximo: c.maximo.despues, ...(conMarca ? { configurado: c.configurado.despues } : {}) },
      a: { minimo: c.minimo.antes, maximo: c.maximo.antes, ...(conMarca ? { configurado: c.configurado.antes } : {}) },
    });
  }
  const huella = JSON.stringify(
    vuelven.map((v) => [v.productoLocalId, v.de.minimo, v.de.maximo, v.a.minimo, v.a.maximo, v.de.configurado ?? "-", v.a.configurado ?? "-"]).sort((a, b) => a[0] - b[0])
  );
  return { vuelven, noSeTocan, huella };
}
