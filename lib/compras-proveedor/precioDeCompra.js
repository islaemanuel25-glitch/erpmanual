// CUÁNTO VALE LO QUE ENTRA, AL PRECIO DE COMPRA QUE YA TIENE EL ERP (2027-01-01).
//
// Dos preguntas, y cada una se contesta una sola vez para la fila de la
// recepción, la hoja de cierre, la deuda, `totalFactura` y el chat:
//
//   · `precioDeCompraDeLaLinea`: a qué precio se compra y en qué escala está.
//   · `importeDeLoQueEntra`: ese precio por lo que entra al stock.
//
// ── DE DÓNDE SALE ─────────────────────────────────────────────────────────
//
// Sin factura, el total a pagar se escribía a mano y Emanuel no lo sabe: una
// compra de $4.585.412 quedó debiendo $1. Y donde se sumaba solo, se sumaba mal:
// 10 salames de 4 kg a $6.000 el kilo valían $60.000, y 72 botellas en una línea
// por unidad con el precio del pack de 6, $6.480.000 en vez de $1.080.000.
//
// Módulo puro: sin React y sin Prisma.

import { aCentavos } from "@/lib/caja/efectivoEsperado";
import { elDepositoCuentaPorKilo, factorBulto, seMideEnKilos, seRecibeEnKilos } from "@/lib/conversiones/stock";
import { comoViene, costoEnLaUnidad, escalaDelCosto } from "@/lib/unidades/reglaDeUnidades";
import { loQueEntraEnElCierre } from "./lecturaDelCierre";

const num = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Por qué no se sabe a qué precio se compra. */
export const FALTA_PRECIO = Object.freeze({
  SIN_COSTO: "SIN_COSTO",
  SIN_ESCALA: "SIN_ESCALA",
});

/**
 * ¿EL STOCK DE ESTA LÍNEA ENTRA POR PESO? Lo que se compra por pieza y se mide
 * en kilos, siempre; lo demás que el depósito cuenta por kilo, solo si alguien
 * cargó los kilos.
 */
export const entraPorPeso = (base, hayKilos) =>
  (base?.modoCompraProveedor === "UNIDAD" && seMideEnKilos(base)) || (elDepositoCuentaPorKilo(base) && hayKilos === true);

/** La ficha que hace falta para la cuenta, en números: viaja al navegador. */
const fichaDeLaCuenta = (base) => ({
  factor_pack: num(base?.factor_pack),
  modoCompraProveedor: base?.modoCompraProveedor ?? null,
  modoVentaDeposito: base?.modoVentaDeposito ?? null,
  unidad_medida: base?.unidad_medida ?? null,
  pesoReferenciaKg: num(base?.pesoReferenciaKg),
  pesoPromedioKg: num(base?.pesoPromedioKg),
  pesoEsFijo: base?.pesoEsFijo === true,
});

/**
 * ¿ESTE PRECIO ES UN COSTO QUE EL PRODUCTO TUVO? Entonces nadie lo escribió: lo
 * copió el ERP al armar el pedido, entero o llevado a la unidad de la línea.
 */
function salioDelCosto({ precio, unidad, base, costos }) {
  const { naturaleza } = comoViene(base);
  return costos.some(({ costo, factorPack }) => {
    const c = num(costo);
    if (c === null) return false;
    if (Math.abs(precio - c) <= 0.011) return true;
    const factor = Math.max(1, num(factorPack) ?? 1);
    // Lo copiado por unidad se guardó redondeado: el centavo se multiplica.
    return naturaleza === "PACK" && unidad === "UNIDAD" && Math.abs(precio * factor - c) <= 0.0051 * factor + 0.01;
  });
}

/**
 * A QUÉ PRECIO SE COMPRA UNA LÍNEA DEL PEDIDO.
 *
 * El costo de HOY del producto: el pedido guarda el del día en que se armó. Si
 * una persona escribió otro en esa línea, vale ése. Nada guarda quién lo
 * escribió, pero el Libro de Costos tiene todos los que tuvo el producto: un
 * precio que no fue ninguno lo escribió alguien. Si el libro no llega hasta el
 * día del pedido, no se supone y queda el costo.
 *
 * La escala la contesta `escalaDelCosto`, como al escribir el costo.
 *
 * @param precio   el de la línea
 * @param base     la ficha, con `precio_costo`
 * @param costos   `[{ costo, factorPack, desde }]`: los que tuvo el producto
 * @param creada   cuándo se cargó la línea
 * @param manda    el de la línea vale siempre: trajo papel, o es un pedido recibido
 * @returns `{ costo, falta, unidad, base }`: el costo del BULTO —o del kilo—, o
 *   null y por qué falta
 */
export function precioDeCompraDeLaLinea({ precio, unidad, base, costos = [], creada = null, variacionPct = null, manda = false } = {}) {
  const deLaLinea = num(precio);
  const deHoy = num(base?.precio_costo);
  const sale = (costo, falta = null) => ({ costo, falta, unidad: unidad ?? null, base: fichaDeLaCuenta(base) });

  const delDia = creada == null ? null : new Date(creada).getTime();
  const elLibroLlega = delDia !== null && costos.some((c) => new Date(c.desde).getTime() <= delDia);
  const loEscribieron =
    deLaLinea > 0 &&
    (manda || (elLibroLlega && !salioDelCosto({ precio: deLaLinea, unidad, base, costos: [...costos, { costo: deHoy, factorPack: base?.factor_pack }] })));
  if (!loEscribieron && deHoy > 0) return sale(deHoy);
  if (!(deLaLinea > 0)) return sale(null, FALTA_PRECIO.SIN_COSTO);

  const escala = escalaDelCosto({ costo: deLaLinea, unidad, base, costoActual: deHoy, variacionPct });
  if (escala.requiereDecision && !manda) return sale(null, FALTA_PRECIO.SIN_ESCALA);
  return sale(costoEnLaUnidad({ costo: deLaLinea, de: escala.unidad ?? unidad, a: "BULTO", base }));
}

/** El precio de compra llevado a la unidad en que está la línea del pedido, o null. */
export const precioEnLaLinea = (compra) =>
  compra?.costo == null
    ? null
    : costoEnLaUnidad({ costo: compra.costo, de: "BULTO", a: compra.unidad === "UNIDAD" ? "UNIDAD" : "BULTO", base: compra.base });

/**
 * Los kilos que se pagan de un producto que se mide en kilos, y si son
 * estimados. Sin pesar son los que entran al stock (`kilosEstimados`); lo que
 * solo se recibe en kilos ya los trae en la cantidad y no se multiplica.
 */
function kilosQueSePagan(base, { unidades, kilos }) {
  return { kilos: kilos ?? unidades, estimados: base.modoCompraProveedor === "UNIDAD" && !seRecibeEnKilos(base) };
}

/**
 * LO QUE ENTRA DE UNA LÍNEA, POR SU PRECIO DE COMPRA.
 *
 * Lo que entra es lo mismo que entra al stock (`loQueEntraEnElCierre`): las
 * sueltas se pagan, y los kilos pesados mandan sobre los estimados.
 *
 * @param compra  lo que devolvió `precioDeCompraDeLaLinea`
 * @param entra   `{ cantidad, sueltas, fisicas, kilos }` de esa línea
 * @returns `{ centavos, kilos, estimados }`: `centavos` en null si no se sabe el
 *   precio, y 0 si no entró nada; `kilos` solo en lo que se mide en kilos
 */
export function importeDeLoQueEntra(compra, { cantidad = null, sueltas = null, fisicas = null, kilos = null } = {}) {
  const base = compra?.base;
  if (!base) return { centavos: null, kilos: null, estimados: false };
  const enKilos = seMideEnKilos(base);
  const nada = { centavos: 0, kilos: enKilos ? 0 : null, estimados: false };
  const pesados = num(kilos) > 0 && entraPorPeso(base, true);
  const contadas = (num(cantidad) ?? 0) > 0 || (num(sueltas) ?? 0) > 0;
  // Contar cero es que no llegó; sin contar, solo los kilos dicen que llegó algo.
  if (!contadas && (num(cantidad) !== null || !pesados)) return nada;

  const ID = "linea";
  const de = (v) => ({ [ID]: v });
  const entran = loQueEntraEnElCierre({
    detalles: [{ id: ID, unidad: compra.unidad, producto: { base } }],
    recibidos: de(cantidad), sueltas: de(sueltas), fisicas: de(fisicas), kgRecibidos: pesados ? de(kilos) : {},
  })[ID];

  if (enKilos) {
    const sale = pesados ? { kilos: num(kilos), estimados: false } : kilosQueSePagan(base, entran);
    return { ...sale, centavos: compra.costo == null || sale.kilos === null ? null : aCentavos(sale.kilos * compra.costo) };
  }
  if (compra.costo == null || entran.unidades === null) return { centavos: null, kilos: null, estimados: false };
  const porCosto = comoViene(base).naturaleza === "PACK" || compra.unidad !== "UNIDAD" ? factorBulto(base) : 1;
  return { centavos: aCentavos((entran.unidades * compra.costo) / porCosto), kilos: null, estimados: false };
}
