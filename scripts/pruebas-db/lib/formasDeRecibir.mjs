// CÓMO SE RECIBE CADA PRODUCTO, Y CONTARLO EN LA HOJA DE CORREGIR.
//
// Lo usan `loContadoEntra.mjs` y `loContadoConRegaloYKilos.mjs`. Sobre la entrega
// de `entregaPreparada.mjs` (`E`): las cinco formas de comprar y contar, lo que
// tiene que entrar de cada una, y la comprobación de lo que quedó en la base.

import { igual, json, ok, requerir } from "./entregaPreparada.mjs";

export const num = (v) => (v == null ? null : Number(v));

export function formasDeRecibir(E) {
  const { c, renglon, MOTIVO_DIFERENCIA } = E;
  const motivoDe = (contadas, papel) => (contadas === papel ? null : contadas < papel ? MOTIVO_DIFERENCIA.FALTANTE : MOTIVO_DIFERENCIA.SOBRANTE);
  /** La hoja no ofrece "Sobrante": lo que llega de más va con "Otro" y su detalle. */
  const motivoEnLaHoja = (contadas, papel) => (contadas > papel ? MOTIVO_DIFERENCIA.OTRO : motivoDe(contadas, papel));

  /** Cómo se recibe cada uno: lo que suma al stock cada pieza o bulto contado. */
  const FORMAS = {
    "por unidad": { ficha: { factor: 1, ficha: { modoCompraProveedor: "BULTO" } }, suma: 1 },
    // Una ficha de antes de que el formulario lo prohibiera: compra "por pieza"
    // sin ser por kilo. Es donde contar 8 de 10 entraba 10.
    "por unidad, con la compra por pieza": { ficha: { factor: 1, ficha: { unidad_medida: "unidad", modoCompraProveedor: "UNIDAD" } }, suma: 1 },
    "por bulto": { ficha: { factor: 12 }, suma: 12 },
    "por pieza": { ficha: { factor: 1, ficha: { unidad_medida: "kg", modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 4.5, pesoEsFijo: true, modoVentaDeposito: "PIEZA" } }, suma: 1, precio: 27000, kilos: 4.5 },
    // 10 piezas y sus kilos en la columna: 41, que no son los 40 de la ficha. Con
    // otras piezas y sin pesar, lo que pesa cada una en ese papel.
    "por kilo": { ficha: { factor: 1, enKilos: true, ficha: { pesoReferenciaKg: 4 } }, suma: 4.1, precio: 24600, columna: 4.1, sinPapel: 4 },
  };

  const COSTO = 6000;
  /** @param papel  `[cantidad, precio]` por renglón */
  async function entrega(f, papel) {
    const p = await E.producto({ costo: COSTO, margenes: { dep: 30, local: 40 }, ...f.ficha });
    const viene = f.ficha.factor > 1 ? { enQueViene: "bulto", unidadesPorBulto: f.ficha.factor } : undefined;
    const P = await E.preparar(papel.map(([cuantos, precio]) => renglon(p, cuantos, precio ?? f.precio ?? COSTO, viene)));
    if (f.columna) for (const [i, [cuantos]] of papel.entries()) await c.comprobanteLinea.update({ where: { id: P.lineas[i].id }, data: { pesoKg: Math.round(cuantos * f.columna * 100) / 100 } });
    return { p, P };
  }

  const entranDe = (f, contadas) => Math.round(contadas * f.suma * 100) / 100;
  /** Lo dicho por el chat: con otras piezas que las del papel, pide cuánto pesaron. */
  const PESADO = 4.2;
  const dicho = (f, contadas, papel) => {
    const motivo = motivoDe(contadas, papel);
    const kilos = f.columna && contadas > 0 && contadas !== papel ? Math.round(contadas * PESADO * 100) / 100 : null;
    return {
      renglones: [{ renglon: 1, cantidad: contadas, ...(motivo ? { motivo } : {}), ...(kilos ? { kilos } : {}) }],
      entran: kilos ?? entranDe(f, contadas),
    };
  };

  /** Contar en Corregir: los bultos o las piezas, y los kilos solo si se pesaron. */
  async function contarEnCorregir(P, contadas, papel, { i = 0, kilos, sueltas = null } = {}) {
    const motivo = motivoEnLaHoja(contadas + (sueltas ? 0.5 : 0), papel);
    const { guardado, visto } = await E.enLaHoja(P, async (h) => {
      await h.contar(contadas, sueltas);
      if (kilos !== undefined) await h.escribir("Kilos", kilos);
      if (motivo) await h.tocar(motivo);
      if (motivo === MOTIVO_DIFERENCIA.OTRO) await h.escribir("Qué pasó", "vinieron de más");
      const entra = h.entra();
      await h.tocar("✓ Revisado y seguir");
      return { entra, texto: h.texto() };
    }, i);
    requerir("la hoja guarda", guardado !== null, visto.texto.slice(-300));
    return { ...guardado, entra: visto.entra };
  }

  async function comprobar(t, { p, P }, r, { entran, recibida, motivo, costo = COSTO, deuda = P.total }) {
    if (!r.ok) return ok(t, false, (r.texto ?? json(r)).slice(0, 600));
    const d = await E.detalleDe(P);
    const q = await E.loQueQuedo(p, P);
    igual(t, { entran: q.entran, recibida: recibida === undefined ? undefined : num(d.cantidadRecibida), motivo: d.motivoPrincipal, costo: q.costo, deuda: q.deuda }, { entran, recibida, motivo, costo, deuda });
  }

  return { COSTO, FORMAS, motivoDe, motivoEnLaHoja, entrega, entranDe, dicho, contarEnCorregir, comprobar };
}
